"""Exact original-CAD reference elements for composing a part orientation.

Read-only Gmsh/OCC queries against a model's archived STEP source. Planar
faces report id, type and OCC center of mass; cylindrical and conical faces
additionally report their exact axis; straight edges report their exact CAD
vertices and direction. Nothing is approximated: curved edges and other
surface types are omitted, and a face whose axis cannot be verified from
analytic geometry reports ``axis: null``. Coordinates are the model's own
original CAD millimetres, matching ``/api/models/{id}`` preview coordinates.

``query_orientation_elements`` operates on the currently open gmsh model so
tests can build small OCC fixtures in memory; ``read_orientation_elements``
opens a STEP file through the shared single-solid adapter and serializes the
gmsh session. Gmsh sessions are process-global state, so all access is
serialized behind one lock.
"""

import json
import subprocess
import sys
import threading

import numpy as np

_QUERY_LOCK = threading.Lock()


def read_orientation_elements(step_path):
    """Extract reference elements from a STEP file's own original CAD frame.

    OCC/Gmsh installs process signal handlers, which Python permits only on
    the main thread. A synchronous FastAPI endpoint runs on its threadpool,
    so that execution context uses this module's single-purpose subprocess
    interface. Calls from a worker/main thread remain lightweight and direct.
    """
    if threading.current_thread() is not threading.main_thread():
        try:
            process = subprocess.run(
                [sys.executable, "-m", "pc.api.orientation_elements", str(step_path)],
                capture_output=True,
                text=True,
                check=False,
            )
        except OSError as exc:
            raise ValueError("Could not start the CAD orientation-reference reader") from exc
        if process.returncode:
            detail = process.stderr.strip().splitlines()
            raise ValueError(detail[-1] if detail else "CAD orientation-reference reading failed")
        try:
            # Gmsh may precede the one JSON record with ordinary import logs.
            return json.loads(process.stdout.strip().splitlines()[-1])
        except (IndexError, json.JSONDecodeError) as exc:
            raise ValueError("CAD orientation-reference reading returned invalid data") from exc

    import gmsh

    from ..geometry import opened

    with _QUERY_LOCK:
        with opened(step_path, allow_assembly=True):
            return query_orientation_elements()


def _revolution_axis(tag):
    """Exact axis of a cylindrical/conical face from analytic surface normals.

    The normal of a surface of revolution at any point lies in the span of its
    radial direction and its axis, so differences between normals at distinct
    angular positions are exactly perpendicular to the axis. The axis is
    recovered from two independent normal differences and verified against
    every sample; a face that does not verify reports a missing (null) axis
    instead of an estimate.
    """
    import gmsh

    try:
        (u0, v0), (u1, v1) = gmsh.model.getParametrizationBounds(2, tag)
        samples = [(u0 + t * (u1 - u0), v0 + 0.5 * (v1 - v0)) for t in (0.2, 0.5, 0.8)]
        samples += [(u0 + 0.5 * (u1 - u0), v0 + t * (v1 - v0)) for t in (0.25, 0.75)]
        normals = []
        for u, v in samples:
            raw = np.asarray(gmsh.model.getNormal(tag, [u, v]), dtype=float).reshape(-1)
            normals.append(raw)
    except Exception:  # gmsh query failure: report the axis as missing
        return None
    if any(normal.size != 3 or not np.isfinite(normal).all() for normal in normals):
        return None
    differences = [
        difference
        for difference in (normal - normals[0] for normal in normals[1:])
        if np.linalg.norm(difference) > 1e-6
    ]
    axis = None
    for first, second in zip(differences, differences[1:]):
        cross = np.cross(first, second)
        if np.linalg.norm(cross) > 1e-3 * np.linalg.norm(first) * np.linalg.norm(second):
            axis = cross / np.linalg.norm(cross)
            break
    if axis is None:
        return None
    projections = [float(normal @ axis) for normal in normals]
    if max(projections) - min(projections) > 1e-6:
        return None
    from ..frames import canonical_axis_sign

    return canonical_axis_sign(axis).tolist()


def query_orientation_elements():
    """Reference elements of the currently open gmsh model.

    Returns ``{"faces": [...], "edges": [...]}`` sorted by entity id. Faces
    are ``{"id", "type", "center", ["axis"]}`` for Plane/Cylinder/Cone types;
    edges are ``{"id", "type", "endpoints", "direction"}`` for true straight
    lines only.
    """
    import gmsh

    faces = []
    for _, tag in gmsh.model.getEntities(2):
        kind = gmsh.model.getType(2, tag)
        if kind not in ("Plane", "Cylinder", "Cone"):
            continue
        entry = {"id": tag, "type": kind, "center": list(gmsh.model.occ.getCenterOfMass(2, tag))}
        if kind in ("Cylinder", "Cone"):
            entry["axis"] = _revolution_axis(tag)
        faces.append(entry)
    edges = []
    for _, tag in gmsh.model.getEntities(1):
        if gmsh.model.getType(1, tag) != "Line":
            continue
        boundary = gmsh.model.getBoundary([(1, tag)], combined=True, oriented=True)
        vertices = [gmsh.model.getValue(0, item[1], []) for item in boundary if item[0] == 0]
        if len(vertices) != 2:
            continue
        start, end = (np.asarray(vertex, dtype=float) for vertex in vertices)
        step = end - start
        length = float(np.linalg.norm(step))
        if not np.isfinite(length) or length <= 0:
            continue
        edges.append(
            {
                "id": tag,
                "type": "Line",
                "endpoints": [start.tolist(), end.tolist()],
                "direction": (step / length).tolist(),
            }
        )
    return {
        "faces": sorted(faces, key=lambda item: item["id"]),
        "edges": sorted(edges, key=lambda item: item["id"]),
    }


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python -m pc.api.orientation_elements model.step")
    print(json.dumps(read_orientation_elements(sys.argv[1]), allow_nan=False))
