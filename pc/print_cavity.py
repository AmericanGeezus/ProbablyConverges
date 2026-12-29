"""Hollowed exports: infill cores built from a body's inner surface loops.

A user may export a printed body shelled inward by its wall thickness. The cavity's
own faces then bound the infill core, so the core volume is created from those faces
and shares them with the wall: the mesh is conformal without offsets or Booleans.
"""

import gmsh
import numpy as np


def _extent(faces):
    boxes = np.array([gmsh.model.getBoundingBox(2, face) for face in faces])
    return float(np.prod(boxes[:, 3:].max(axis=0) - boxes[:, :3].min(axis=0)))


def body_cavities(volume):
    """Face tags of each inner surface loop of a volume (the enclosing loop excluded)."""
    _, surfaces = gmsh.model.occ.getSurfaceLoops(volume)
    surfaces = [[int(face) for face in faces] for faces in surfaces]
    if len(surfaces) < 2:
        return []
    # The enclosing loop spans every inner loop.
    outer = max(range(len(surfaces)), key=lambda index: _extent(surfaces[index]))
    return [faces for index, faces in enumerate(surfaces) if index != outer]


def describe_cavities(volumes):
    """Per body with cavities: their faces, volumes and an estimated CAD wall thickness.

    Temporary core volumes are removed again; their faces stay with the body.
    """
    occ = gmsh.model.occ
    described = {}
    for _, volume in volumes:
        cavities = body_cavities(volume)
        if not cavities:
            continue
        inner = {face for faces in cavities for face in faces}
        area = {
            face: occ.getMass(2, face)
            for _, face in gmsh.model.getBoundary([(3, volume)], oriented=False)
        }
        entries = []
        for faces in cavities:
            core = occ.addVolume([occ.addSurfaceLoop(faces)])
            occ.synchronize()
            entries.append({"faces": faces, "volume_mm3": float(occ.getMass(3, core))})
            occ.remove([(3, core)])
            occ.synchronize()
        inner_area = sum(value for face, value in area.items() if face in inner)
        outer_area = sum(value for face, value in area.items() if face not in inner)
        # A thin uniform wall of thickness t has volume ~ t * mean(outer, inner area).
        described[str(volume)] = {
            "cavities": entries,
            "wall_volume_mm3": float(occ.getMass(3, volume)),
            "wall_thickness_mm": float(occ.getMass(3, volume) / ((outer_area + inner_area) / 2)),
        }
    return described


def fill_cavities(volumes):
    """Create a core volume for every cavity of the given bodies.

    Returns ({core volume: parent body}, {cavity face tags}). Existing entity tags are
    unchanged because no Boolean operation is involved.
    """
    occ = gmsh.model.occ
    parents, faces = {}, set()
    for volume in volumes:
        for loop_faces in body_cavities(volume):
            core = occ.addVolume([occ.addSurfaceLoop(loop_faces)])
            parents[core] = volume
            faces.update(loop_faces)
    occ.synchronize()
    for core, parent in parents.items():
        if gmsh.model.occ.getMass(3, core) <= 0:
            raise ValueError(f"The cavity in body {parent} does not enclose a positive volume.")
    return parents, faces
