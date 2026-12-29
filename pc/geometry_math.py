"""Guarded Euclidean and squared point-to-triangle distance calculations."""

import numpy as np


def _segment_distance_sq(p, a, b):
    ab = b - a
    len2 = np.sum(ab * ab, axis=-1)
    valid = len2 > 1e-300
    safe_len2 = np.where(valid, len2, 1.0)
    t = np.clip(np.sum((p - a) * ab, axis=-1) / safe_len2, 0.0, 1.0)
    closest = a + np.where(valid, t, 0.0)[..., None] * ab
    delta = p - closest
    return np.sum(delta * delta, axis=-1)


def point_triangle_distance_sq(points, a, b, c):
    """Vectorized squared Euclidean distance from points to triangles.

    Accepts (N, 3) arrays of points and triangle vertices a, b, c.
    Guards against degenerate triangles (collapsed to point or line segment),
    returning the exact squared distance to the surviving feature without
    emitting NaNs or division-by-zero warnings.
    """
    p = np.asarray(points, dtype=np.float64)
    va = np.asarray(a, dtype=np.float64)
    vb = np.asarray(b, dtype=np.float64)
    vc = np.asarray(c, dtype=np.float64)

    p, va, vb, vc = np.broadcast_arrays(p, va, vb, vc)
    squeeze_scalar = False
    if p.ndim == 1 and p.shape[0] == 3:
        p = p[None, :]
        va = va[None, :]
        vb = vb[None, :]
        vc = vc[None, :]
        squeeze_scalar = True

    ab = vb - va
    ac = vc - va
    ap = p - va

    normal = np.cross(ab, ac)
    norm2 = np.sum(normal * normal, axis=-1)
    valid = norm2 > 1e-300
    safe_norm2 = np.where(valid, norm2, 1.0)

    d00 = np.sum(ab * ab, axis=-1)
    d01 = np.sum(ab * ac, axis=-1)
    d11 = np.sum(ac * ac, axis=-1)
    d20 = np.sum(ap * ab, axis=-1)
    d21 = np.sum(ap * ac, axis=-1)

    v = (d11 * d20 - d01 * d21) / safe_norm2
    w = (d00 * d21 - d01 * d20) / safe_norm2
    inside = valid & (v >= 0.0) & (w >= 0.0) & (v + w <= 1.0)

    plane_sq = (np.sum(ap * normal, axis=-1) ** 2) / safe_norm2

    min_edge_sq = np.minimum(
        np.minimum(_segment_distance_sq(p, va, vb), _segment_distance_sq(p, vb, vc)),
        _segment_distance_sq(p, vc, va),
    )

    result = np.minimum(np.where(inside, plane_sq, np.inf), min_edge_sq)
    result = np.maximum(result, 0.0)
    if squeeze_scalar:
        return result[0]
    return result


def point_triangle_distance(points, a, b, c):
    """Vectorized Euclidean distance from points to triangles."""
    return np.sqrt(np.maximum(point_triangle_distance_sq(points, a, b, c), 0.0))


def _segment_dist_sq_scalar(px, py, pz, sx, sy, sz, ex, ey, ez):
    seg_x = ex - sx
    seg_y = ey - sy
    seg_z = ez - sz
    ps_x = px - sx
    ps_y = py - sy
    ps_z = pz - sz
    len2 = seg_x * seg_x + seg_y * seg_y + seg_z * seg_z
    if len2 > 1e-300:
        t = (ps_x * seg_x + ps_y * seg_y + ps_z * seg_z) / len2
        if t <= 0.0:
            t = 0.0
        elif t >= 1.0:
            t = 1.0
        dx = ps_x - t * seg_x
        dy = ps_y - t * seg_y
        dz = ps_z - t * seg_z
        return dx * dx + dy * dy + dz * dz
    return ps_x * ps_x + ps_y * ps_y + ps_z * ps_z


def point_triangle_distance_sq_scalar(point, a, b, c):
    """Fast pure-Python scalar squared distance from a point to a triangle."""
    px = float(point[0])
    py = float(point[1])
    pz = float(point[2])

    ax = float(a[0])
    ay = float(a[1])
    az = float(a[2])

    bx = float(b[0])
    by = float(b[1])
    bz = float(b[2])

    cx = float(c[0])
    cy = float(c[1])
    cz = float(c[2])

    abx = bx - ax
    aby = by - ay
    abz = bz - az

    acx = cx - ax
    acy = cy - ay
    acz = cz - az

    apx = px - ax
    apy = py - ay
    apz = pz - az

    nx = aby * acz - abz * acy
    ny = abz * acx - abx * acz
    nz = abx * acy - aby * acx
    norm2 = nx * nx + ny * ny + nz * nz

    if norm2 > 1e-300:
        d00 = abx * abx + aby * aby + abz * abz
        d01 = abx * acx + aby * acy + abz * acz
        d11 = acx * acx + acy * acy + acz * acz
        d20 = apx * abx + apy * aby + apz * abz
        d21 = apx * acx + apy * acy + apz * acz

        v = (d11 * d20 - d01 * d21) / norm2
        w = (d00 * d21 - d01 * d20) / norm2

        if v >= 0.0 and w >= 0.0 and (v + w) <= 1.0:
            dot_norm = apx * nx + apy * ny + apz * nz
            return max((dot_norm * dot_norm) / norm2, 0.0)

    e1 = _segment_dist_sq_scalar(px, py, pz, ax, ay, az, bx, by, bz)
    e2 = _segment_dist_sq_scalar(px, py, pz, bx, by, bz, cx, cy, cz)
    e3 = _segment_dist_sq_scalar(px, py, pz, cx, cy, cz, ax, ay, az)
    return min(e1, e2, e3)
