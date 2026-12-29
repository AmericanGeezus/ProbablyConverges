"""Optional pinned bolt-hole support; fixed/wall patches or multiple holes supply rotational restraint."""

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from .quadrature import quadratic_face_subtriangle_areas
from .solver_compatibility import solver_compatibility_issues

_BOLT_RULE_IDS = {
    "elastic-supports-require-calculix-small-deformation",
    "point-restraints-require-calculix-small-deformation",
    "pinned-hole-faces-require-calculix",
    "sliding-plane-faces-require-calculix",
}


def validate_bolt_support(config):
    # Solver/large-deflection compatibility is owned by
    # pc/solver_compatibility.py; face-overlap checks below stay here.
    issues = solver_compatibility_issues(config, rule_ids=_BOLT_RULE_IDS)
    if issues:
        raise ValueError(issues[0]["message"])
    faces = config.get("pinned_hole_faces", [])
    sliding = config.get("sliding_plane_faces", [])
    if not faces and not sliding:
        return
    loaded = config.get("all_load_faces", config.get("load_faces", []))
    if set(faces) & set(config.get("fixed_faces", []) + loaded + sliding) or set(
        sliding
    ) & set(config.get("fixed_faces", []) + loaded):
        raise ValueError("Pinned hole and sliding plane faces must be separate from fixed and loaded faces.")


def split_hole_surfaces(surface6):
    """Split connected selected bore facets into independent supports."""
    if not len(surface6):
        raise ValueError("The coupled bore region is empty.")
    selected = np.unique(surface6)
    ids = np.searchsorted(selected, surface6)
    edges = np.concatenate([ids[:, [0, k]] for k in range(1, 6)])
    graph = coo_matrix(
        (np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(len(selected), len(selected))
    )
    _, labels = connected_components(graph, directed=False, return_labels=True)
    groups = labels[ids[:, 0]]
    return [surface6[groups == label] for label in np.unique(groups)]


def hole_weights(points, surface6):
    """Positive area weights from four linear subtriangles per quadratic face.

    This is a positive surface-average approximation, not the signed consistent
    traction weights of a quadratic triangle. Corner and midside nodes participate.
    """
    if not len(surface6):
        raise ValueError("The coupled bolt-hole region is empty.")
    selected = np.unique(surface6)
    ids = np.searchsorted(selected, surface6)
    edges = np.concatenate(
        [
            ids[:, [0, 3]],
            ids[:, [3, 1]],
            ids[:, [1, 4]],
            ids[:, [4, 2]],
            ids[:, [2, 5]],
            ids[:, [5, 0]],
        ]
    )
    graph = coo_matrix(
        (np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(len(selected), len(selected))
    )
    if connected_components(graph, directed=False, return_labels=False) != 1:
        raise ValueError(
            "Select the split cylinder faces of one connected hole, not separate holes."
        )
    weights = np.zeros(len(points))
    for triangles, _, area in quadratic_face_subtriangle_areas(points, surface6):
        for corner in range(3):
            np.add.at(weights, triangles[:, corner], area / 3)
    nodes = np.flatnonzero(weights > 0)
    if len(nodes) < 3 or weights.sum() <= 0:
        raise ValueError("The coupled bolt-hole region has no usable surface area.")
    return nodes, weights[nodes] / weights.sum()
