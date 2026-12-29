"""Resolve saved CAD picks to directional constraints on the solver mesh."""

import numpy as np

from .api.part_orientation import transform_points

AXIS_INDEX = {"X": 0, "Y": 1, "Z": 2}


def restraint_point(restraint, orientation):
    point = np.asarray(restraint["point"], dtype=float)
    return transform_points(point, orientation) if orientation else point


def validate_point_restraints(info, restraints, orientation):
    points = np.asarray(info["points"], dtype=float)
    triangles, owners = np.asarray(info["triangles"]), np.asarray(info["face_ids"])
    flat = {face["id"] for face in info["faces"] if face["type"] == "Plane"}
    tolerance = max(np.linalg.norm(np.ptp(points, axis=0)), 1) * 1e-6
    for restraint in restraints:
        face = restraint["face_id"]
        if face not in flat:
            raise ValueError("Choose a point on a flat face of this model.")
        point = restraint_point(restraint, orientation)
        patch = points[triangles[owners == face]]
        edges = np.roll(patch, -1, axis=1) - patch
        normals = np.cross(edges[:, 0], edges[:, 1])
        lengths = np.linalg.norm(normals, axis=1)
        valid = lengths > 0
        normals = normals[valid] / lengths[valid, None]
        edges, delta = edges[valid], point - patch[valid]
        distance = np.abs(np.einsum("ti,ti->t", delta[:, 0], normals))
        sides = np.einsum("tei,ti->te", np.cross(edges, delta), normals)
        inside = sides >= -tolerance * np.linalg.norm(edges, axis=2)
        if not np.any((distance <= tolerance) & inside.all(axis=1)):
            raise ValueError(f"The selected point is outside face {face}. Pick the point again.")


def resolve_point_restraints(points, facets, owners, restraints, orientation):
    constraints = {}
    for restraint in restraints:
        face = restraint["face_id"]
        nodes = np.unique(facets[owners == face])
        if not len(nodes):
            raise ValueError(f"Point restraint face {face} has no mesh facets.")
        position = restraint_point(restraint, orientation)
        node = int(nodes[np.argmin(np.linalg.norm(points[nodes] - position, axis=1))])
        if node in constraints:
            raise ValueError("Two point restraints resolved to the same node. Pick farther apart or refine the mesh.")
        constraints[node] = sorted(AXIS_INDEX[axis] for axis in restraint["axes"])
    return constraints
