"""CAD normals for support mechanics, evaluated while the OCC model is open."""

from functools import lru_cache
from threading import RLock

import gmsh
import numpy as np

_cache_lock = RLock()


@lru_cache(maxsize=4)
def _saved_basis(path, modified_ns):
    # File modification time participates in the bounded cache key so a rebuilt
    # preview cannot reuse normals from an earlier surface tessellation.
    from .geometry import opened
    from .storage import read_json

    info = read_json(path)
    points = np.asarray(info["points"])
    triangles, owners = np.asarray(info["triangles"]), np.asarray(info["face_ids"])
    center = (points.min(axis=0) + points.max(axis=0)) / 2
    span = max(np.linalg.norm(np.ptp(points, axis=0)), 1e-12)
    # FastAPI runs synchronous handlers on request threads. Gmsh's default
    # Ctrl+C handler uses signal.signal(), which is main-thread-only in Python.
    # This read-only CAD query must leave signal ownership with the server.
    with opened(path.with_name("model.step"), allow_assembly=True, interruptible=False):
        bases = {face["id"]: restraint_basis(face["id"], points[np.unique(triangles[owners == face["id"]])], center, span)
                 for face in info["faces"] if np.any(owners == face["id"])}
    return bases, {"center": center.tolist(), "span": float(span)}


def with_support_geometry(info, path):
    """Enrich older previews without remeshing or changing saved physical data."""
    if info.get("support_frame") or not info.get("preview_version") or not path.with_name("model.step").is_file():
        return info
    with _cache_lock:
        bases, frame = _saved_basis(path, path.stat().st_mtime_ns)
    return {**info, "support_frame": frame,
            "faces": [{**face, "support_basis": bases[face["id"]]} if face["id"] in bases else face for face in info["faces"]]}


def _normal_samples(face, points, *, omit_cone_apex=False):
    _, uv = gmsh.model.getClosestPoint(2, int(face), np.asarray(points).ravel().tolist())
    normals = np.asarray(gmsh.model.getNormal(int(face), uv)).reshape(-1, 3)
    length = np.linalg.norm(normals, axis=1)
    valid = np.isfinite(length) & (length > 0)
    if not valid.all() and omit_cone_apex and valid.any() and gmsh.model.getType(2, int(face)) == "Cone":
        # At the apex the angular tangent collapses. There is no unique normal
        # to add to the restraint span. Keep the regular samples and positions paired.
        params = np.asarray(uv).reshape(-1, 2)[~valid]
        derivatives = np.asarray(gmsh.model.getDerivative(2, int(face), params.ravel())).reshape(-1, 6)
        if np.all(np.linalg.norm(derivatives[:, :3], axis=1) <= 1e-10):
            return normals[valid] / length[valid, None], valid
    if not valid.all() or not len(normals):
        raise ValueError(f"Cannot evaluate support normals on CAD face {face}.")
    return normals / length[:, None], slice(None)


def cad_normals(face, points):
    # Mesh springs require one normal per supplied position.
    return _normal_samples(face, points)[0]


def restraint_basis(face, points, center, span):
    from .frames import min_component_tangents

    normals, samples = _normal_samples(face, points, omit_cone_apex=True)
    positions = (points[samples] - center) / span
    tangent, bitangent = min_component_tangents(normals)

    def basis(directions):
        rows = np.concatenate([np.column_stack((direction, np.cross(positions, direction))) for direction in directions])
        _, singular, vectors = np.linalg.svd(rows, full_matrices=len(rows) < 6)
        return vectors[:np.count_nonzero(singular > 1e-8)].tolist()

    return {"normal": basis([normals]), "tangent": basis([tangent, bitangent])}


def mesh_support_normals(points, triangles, owners, faces):
    result = {}
    for face in faces:
        corners = points[triangles[owners == face]]
        if not len(corners):
            raise ValueError(f"Compliant support face {face} has no mesh facets.")
        xyz = np.concatenate((corners, (corners + np.roll(corners, -1, axis=1)) / 2), axis=1)
        unique, inverse = np.unique(xyz.reshape(-1, 3), axis=0, return_inverse=True)
        result[face] = cad_normals(face, unique)[inverse].reshape(-1, 6, 3)
    return result
