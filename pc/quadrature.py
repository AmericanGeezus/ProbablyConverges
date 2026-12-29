"""Canonical quadratic-face and tetrahedral topology and quadrature helpers."""

import numpy as np

# 10-node C3D10 edge connectivity for midpoints 4..9
TET_EDGES = ((0, 1), (1, 2), (0, 2), (0, 3), (1, 3), (2, 3))

# 4 linear subtriangles of a 6-node quadratic triangle face:
# corners 0, 1, 2 and edge midpoints 3=mid(0,1), 4=mid(1,2), 5=mid(2,0)
TRI6_SUBTRIANGLES = ((0, 3, 5), (3, 1, 4), (5, 4, 2), (3, 4, 5))


def quadratic_face_subtriangles(surface6):
    """Subdivide (M, 6) quadratic triangle faces into (4 * M, 3) linear subtriangles."""
    s6 = np.asarray(surface6, dtype=int).reshape(-1, 6)
    if len(s6) == 0:
        return np.empty((0, 3), dtype=int)
    indices = np.array(TRI6_SUBTRIANGLES, dtype=int)
    return s6[:, indices].reshape(-1, 3)


def quadratic_face_subtriangle_areas(points, surface6):
    """Yield (sub_nodes, cross_vectors, areas) for each of the 4 linear subtriangles.

    Parameters:
      points: (N, 3) float array of node coordinates.
      surface6: (M, 6) int array of 6-node face connectivity [0, 1, 2, 3, 4, 5].

    Yields for each of the 4 subtriangles:
      sub_nodes: (M, 3) int array of corner node indices.
      cross_vectors: (M, 3) float array of cross products (p1 - p0) x (p2 - p0).
      areas: (M,) float array of subtriangle areas (0.5 * ||cross_vectors||).
    """
    pts = np.asarray(points, dtype=np.float64)
    s6 = np.asarray(surface6, dtype=int).reshape(-1, 6)
    for indices in TRI6_SUBTRIANGLES:
        sub_nodes = s6[:, list(indices)]
        if len(sub_nodes) == 0:
            yield sub_nodes, np.empty((0, 3), dtype=np.float64), np.empty((0,), dtype=np.float64)
            continue
        v0 = pts[sub_nodes[:, 0]]
        v1 = pts[sub_nodes[:, 1]]
        v2 = pts[sub_nodes[:, 2]]
        cross_vectors = np.cross(v1 - v0, v2 - v0)
        areas = 0.5 * np.linalg.norm(cross_vectors, axis=1)
        yield sub_nodes, cross_vectors, areas
