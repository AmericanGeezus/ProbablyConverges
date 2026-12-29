"""Build a bounded inspection payload from linear tetrahedra."""

import threading

import gmsh
import numpy as np

QUALITY_CUTOFF = 0.20
MARKER_LIMIT = 20_000
TRIANGLE_LIMIT = 100_000
INSPECTION_FILE = "mesh-inspection-shapes.json"
LEGACY_INSPECTION_FILE = "mesh-inspection.json"
_saved_mesh_lock = threading.Lock()


def mesh_inspection_available(folder, state):
    return (folder / INSPECTION_FILE).is_file() or (folder / LEGACY_INSPECTION_FILE).is_file() or (
        state == "complete" and (folder / "mesh.msh").is_file()
    )


def inspection_payload(points, cells, triangles, owners, quality):
    low = np.flatnonzero(quality < QUALITY_CUTOFF)
    count = len(low)
    if count > MARKER_LIMIT:
        values = quality[low]
        low = low[np.argpartition(values, MARKER_LIMIT - 1)[:MARKER_LIMIT]]
    tetrahedra = cells[low]
    centers = points[tetrahedra].mean(axis=1)
    markers = np.column_stack((centers, quality[low]))
    triangle_count = len(triangles)
    if triangle_count > TRIANGLE_LIMIT:
        sample = np.linspace(0, triangle_count, TRIANGLE_LIMIT, endpoint=False, dtype=int)
        triangles, owners = triangles[sample], owners[sample]
    used, indices = np.unique(
        np.concatenate((triangles.ravel(), tetrahedra.ravel())), return_inverse=True
    )
    return {
        "metrics": {
            "elements": len(quality),
            "min_quality": float(quality.min()),
            "median_quality": float(np.median(quality)),
            "low_quality_count": count,
            "quality_cutoff": QUALITY_CUTOFF,
        },
        "surface_triangles": triangle_count,
        "geometry": {
            "points": points[used].tolist(),
            "triangles": indices[:triangles.size].reshape(-1, 3).tolist(),
            "face_ids": owners.tolist(),
        },
        "markers": markers.tolist(),
        "tetrahedra": indices[triangles.size:].reshape(-1, 4).tolist(),
    }


def inspect_saved_mesh(path):
    """Read an older Gmsh artifact without remeshing or modifying the run."""
    with _saved_mesh_lock:
        gmsh.initialize(interruptible=False)
        try:
            gmsh.option.setNumber("General.Terminal", 0)
            gmsh.option.setNumber("General.NumThreads", 1)
            gmsh.open(str(path))
            from .geometry import nodes

            tags, points = nodes()
            elements, cell_nodes = gmsh.model.mesh.getElementsByType(4)
            surface, owners = [], []
            for _, face in gmsh.model.getEntities(2):
                volumes, _ = gmsh.model.getAdjacencies(2, face)
                if len(volumes) != 1:
                    continue
                triangles, triangle_nodes = gmsh.model.mesh.getElementsByType(2, face)
                surface.append(triangle_nodes)
                owners.append(np.full(len(triangles), face))
            if not len(elements) or not surface:
                raise ValueError("The saved mesh lacks tetrahedra or surface triangles.")
            quality = np.asarray(gmsh.model.mesh.getElementQualities(elements, "minSICN"))
            return inspection_payload(
                points,
                np.searchsorted(tags, cell_nodes).reshape(-1, 4),
                np.searchsorted(tags, np.concatenate(surface)).reshape(-1, 3),
                np.concatenate(owners),
                quality,
            )
        finally:
            gmsh.finalize()
