"""Classify mesh elements by perimeters, skins, and optional gyroid wall support.

Each body's printed surface is the boundary of its own tetrahedra, so bonded
interfaces between assembly bodies count as printed surfaces. Perimeters are laid
within each layer, so the wall thickness is measured in the layer plane: a face whose
unit normal m makes cos = m.n with the layer normal n has a perpendicular perimeter
band of wall * sqrt(1 - cos^2), and flat top/bottom faces have none. Skins are found
by crossing the surface within the top and bottom thickness along the build direction.

The experimental near-wall correction uses signed curvature estimated from neighboring
surface facets. Curvature is measured in the printed-layer plane: convex toward the
exterior is positive, planar is zero, and concave is negative. It softens only the core
contribution, leaving perimeter/skin stiffness and density unchanged.
"""

from itertools import product

import numpy as np
from scipy.spatial import cKDTree

from .geometry_math import point_triangle_distance
from .layer_material import layer_frame


def _sample_barycentric(order=3):
    rows = [
        idx for idx in product(range(order + 1), repeat=4) if sum(idx) == order
    ]
    return (np.array(rows, dtype=float) + 0.5) / (order + 2)


def smoothstep(edge0, edge1, value):
    """Hermite smoothstep, including the constant-value edge cases."""
    value = np.asarray(value, dtype=float)
    if edge1 <= edge0:
        return (value >= edge1).astype(float)
    x = np.clip((value - edge0) / (edge1 - edge0), 0.0, 1.0)
    return x * x * (3.0 - 2.0 * x)


SAMPLES = _sample_barycentric(order=3)  # 20 interior points per tetrahedron
CHUNK = 200_000


def boundary_triangles(cells):
    """Corner-index triangles that belong to exactly one of the given tetrahedra."""
    cells = np.asarray(cells)
    faces = np.concatenate([cells[:, [1, 2, 3]], cells[:, [0, 3, 2]], cells[:, [0, 1, 3]], cells[:, [0, 2, 1]]])
    key = np.sort(faces, axis=1)
    _, first, counts = np.unique(key, axis=0, return_index=True, return_counts=True)
    return faces[first[counts == 1]]


class Surface:
    """A body's boundary triangles with search structures built once."""

    def __init__(self, xyz, triangles):
        self.triangles = triangles
        self.corners = xyz[triangles]
        self.centers = self.corners.mean(axis=1)
        self.radii = np.linalg.norm(self.corners - self.centers[:, None], axis=2).max(axis=1)
        self.tree = cKDTree(self.centers)
        self.max_radius = float(self.radii.max()) if len(self.radii) else 0.0
        normals = np.cross(self.corners[:, 1] - self.corners[:, 0], self.corners[:, 2] - self.corners[:, 0])
        self.normals = normals / np.maximum(np.linalg.norm(normals, axis=1), 1e-300)[:, None]
        self.curvature = None
        self._grids = {}

    def estimate_curvature(self, layer_normal):
        """Estimate signed in-layer-plane curvature from neighboring facet normals.

        The projected divergence of outward normals is positive for exterior convex
        walls and negative for concave walls. A cylinder therefore has nonzero curvature
        here even though its curvature along the upright build direction is zero.
        Triangles without usable neighbors retain NaN and trigger baseline fallback.
        """
        if self.curvature is not None:
            return self.curvature
        count = len(self.corners)
        self.curvature = np.full(count, np.nan)
        if count < 2:
            return self.curvature

        # Group edges by their two mesh node IDs, with three rows per triangle.
        triangles = self.triangles
        edges = np.stack(
            [triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]], axis=1
        ).reshape(-1, 2)
        keys = np.sort(edges, axis=1)
        _, inverse, edge_counts = np.unique(
            keys, axis=0, return_inverse=True, return_counts=True
        )
        inverse = np.asarray(inverse).reshape(-1)
        order = np.argsort(inverse, kind="stable")
        starts = np.r_[0, np.cumsum(edge_counts)[:-1]]
        shared = np.flatnonzero(edge_counts == 2)
        if not len(shared):
            return self.curvature
        edge_ids = order[np.column_stack((starts[shared], starts[shared] + 1))]
        pair = edge_ids // 3
        first, second = pair[:, 0], pair[:, 1]

        normal = np.asarray(layer_normal, dtype=float)
        normal = normal / np.linalg.norm(normal)
        delta = self.centers[second] - self.centers[first]
        distance = np.linalg.norm(delta, axis=1)
        tangent = delta - normal[None, :] * (delta @ normal)[:, None]
        tangent -= self.normals[first] * np.einsum("ij,ij->i", tangent, self.normals[first])[:, None]
        tangent_length = np.linalg.norm(tangent, axis=1)
        wall_facets = (
            (np.abs(self.normals[first] @ normal) < 0.999)
            & (np.abs(self.normals[second] @ normal) < 0.999)
        )
        valid = (distance > 1e-12) & (tangent_length > 1e-12) & wall_facets
        if not valid.any():
            return self.curvature
        tangent /= np.maximum(tangent_length[:, None], 1e-300)
        change = self.normals[second] - self.normals[first]
        contribution = np.einsum("ij,ij->i", change, tangent) / np.maximum(distance, 1e-300)

        curvature_sum = np.zeros(count)
        neighbors = np.zeros(count, dtype=int)
        np.add.at(curvature_sum, first[valid], contribution[valid])
        np.add.at(curvature_sum, second[valid], contribution[valid])
        np.add.at(neighbors, first[valid], 1)
        np.add.at(neighbors, second[valid], 1)
        raw = np.full(count, np.nan)
        usable = neighbors > 0
        raw[usable] = curvature_sum[usable] / neighbors[usable]

        # One neighborhood smoothing pass reduces facet-scale noise while preserving
        # the sign of broad planar, convex, and concave regions.
        smooth_sum = np.where(np.isfinite(raw), raw, 0.0)
        smooth_count = np.isfinite(raw).astype(int)
        pair_usable = np.isfinite(raw[first]) & np.isfinite(raw[second])
        np.add.at(smooth_sum, first[pair_usable], raw[second[pair_usable]])
        np.add.at(smooth_sum, second[pair_usable], raw[first[pair_usable]])
        np.add.at(smooth_count, first[pair_usable], 1)
        np.add.at(smooth_count, second[pair_usable], 1)
        self.curvature = np.divide(
            smooth_sum,
            smooth_count,
            out=np.full(count, np.nan),
            where=smooth_count > 0,
        )
        self.curvature[~np.isfinite(self.curvature)] = np.nan
        return self.curvature

    def lower_bound(self, points, cap=np.inf):
        """A lower bound for each point's distance to the surface (inf beyond cap)."""
        nearest, _ = self.tree.query(points, distance_upper_bound=cap + self.max_radius)
        return nearest - self.max_radius

    def within(self, points, distance):
        """True where a point lies within its triangle's band distance (exact).

        `distance` is one band per triangle.
        """
        result = np.zeros(len(points), dtype=bool)
        if distance.max(initial=0) <= 0 or not len(points):
            return result
        reach = float(distance.max()) + self.max_radius
        for start in range(0, len(points), CHUNK):
            chunk = points[start : start + CHUNK]
            pairs = cKDTree(chunk).sparse_distance_matrix(self.tree, reach, output_type="ndarray")
            certain = np.zeros(len(chunk), dtype=bool)
            band = distance[pairs["j"]]
            certain[pairs["i"][pairs["v"] < band]] = True
            result[start : start + len(chunk)] = certain
            keep = ~certain[pairs["i"]] & (pairs["v"] <= band + self.radii[pairs["j"]])
            owner, candidate = pairs["i"][keep], pairs["j"][keep]
            if not len(owner):
                continue
            a, b, c = (self.corners[candidate, k] for k in range(3))
            hit = point_triangle_distance(chunk[owner], a, b, c) < distance[candidate]
            result[start + owner[hit]] = True
        return result

    def perimeter_multipliers(self, points, bands, taper_depth, minimum_multiplier, band_floor=0.0):
        """Core multipliers near perimeter triangles.

        Returns `(multipliers, status)` where status is 0 outside the band or fully
        convex, 1 with usable curvature, and 2 near a wall whose curvature was
        unavailable. Overlapping bands use the smallest multiplier rather than
        stacking corrections.
        """
        multipliers = np.ones(len(points), dtype=float)
        status = np.zeros(len(points), dtype=np.int8)
        active = bands > band_floor
        if not active.any() or not len(points) or self.curvature is None:
            return multipliers, status
        reach = float(bands[active].max()) + float(taper_depth) + self.max_radius
        allowed = np.zeros(len(bands), dtype=bool)
        allowed[active] = True
        for start in range(0, len(points), CHUNK):
            chunk = points[start : start + CHUNK]
            pairs = cKDTree(chunk).sparse_distance_matrix(self.tree, reach, output_type="ndarray")
            keep = allowed[pairs["j"]]
            owner = pairs["i"][keep]
            candidate = pairs["j"][keep]
            if not len(owner):
                continue
            a, b, c = (self.corners[candidate, k] for k in range(3))
            distance = point_triangle_distance(chunk[owner], a, b, c)
            inner_distance = np.maximum(distance - bands[candidate], 0.0)
            near = inner_distance <= taper_depth
            curvature = self.curvature[candidate]
            usable = near & np.isfinite(curvature)
            if usable.any():
                weight = 1.0 - smoothstep(0.0, 1.0, curvature[usable] * taper_depth)
                ramp = 1.0 - inner_distance[usable] / taper_depth
                trial = 1.0 - (1.0 - minimum_multiplier) * weight * ramp
                np.minimum.at(multipliers, owner[usable], trial)
                status[owner[usable]] = 1
            fallback = near & ~np.isfinite(curvature)
            if fallback.any():
                fallback_owner = owner[fallback]
                fallback_owner = fallback_owner[status[fallback_owner] == 0]
                status[fallback_owner] = 2
        return multipliers, status

    def _grid(self, direction):
        key = tuple(np.round(direction, 12))
        if key in self._grids:
            return self._grids[key]
        a1, a2, n = layer_frame(direction)
        frame = np.column_stack((a1, a2, n))
        crossable = np.flatnonzero(np.abs(self.normals @ n) > 1e-9)
        if not len(crossable):
            self._grids[key] = None
            return None
        corners = self.corners[crossable] @ frame
        lo, hi = corners[:, :, :2].min(axis=1), corners[:, :, :2].max(axis=1)
        cell = max(float(np.median((hi - lo).max(axis=1))), 1e-6)
        origin = lo.min(axis=0)
        first = np.floor((lo - origin) / cell).astype(int)
        last = np.floor((hi - origin) / cell).astype(int)
        span = last - first + 1
        width = int(last[:, 1].max()) + 2
        counts = span.prod(axis=1)
        tri = np.repeat(np.arange(len(corners)), counts)
        within = np.arange(counts.sum()) - np.repeat(np.cumsum(counts) - counts, counts)
        row = np.repeat(span[:, 1], counts)
        keys = (np.repeat(first[:, 0], counts) + within // row) * width + (
            np.repeat(first[:, 1], counts) + within % row
        )
        order = np.argsort(keys, kind="stable")
        grid = frame, corners, cell, origin, width, keys[order], tri[order]
        self._grids[key] = grid
        return grid

    def crosses(self, points, direction, length):
        """True where the segment point -> point + length * direction crosses the surface."""
        result = np.zeros(len(points), dtype=bool)
        if length <= 0 or not len(points):
            return result
        grid = self._grid(direction)
        if grid is None:
            return result
        frame, corners, cell, origin, width, keys, tri = grid
        near = np.flatnonzero(self.lower_bound(points, length) < length)
        for start in range(0, len(near), CHUNK):
            index = near[start : start + CHUNK]
            p = points[index] @ frame
            g = np.floor((p[:, :2] - origin) / cell).astype(int)
            valid = (g >= 0).all(axis=1) & (g[:, 1] < width)
            key = g[:, 0] * width + g[:, 1]
            left = np.searchsorted(keys, key, "left")
            lengths = np.where(valid, np.searchsorted(keys, key, "right") - left, 0)
            if not lengths.sum():
                continue
            owner = np.repeat(np.arange(len(p)), lengths)
            offsets = np.arange(lengths.sum()) - np.repeat(np.cumsum(lengths) - lengths, lengths)
            c = corners[tri[np.repeat(left, lengths) + offsets]]
            q = p[owner]
            e1, e2 = c[:, 1, :2] - c[:, 0, :2], c[:, 2, :2] - c[:, 0, :2]
            r = q[:, :2] - c[:, 0, :2]
            det = e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]
            ok = np.abs(det) > 1e-14
            det = np.where(ok, det, 1.0)
            s = (r[:, 0] * e2[:, 1] - r[:, 1] * e2[:, 0]) / det
            t = (e1[:, 0] * r[:, 1] - e1[:, 1] * r[:, 0]) / det
            ok &= (s >= 0) & (t >= 0) & (s + t <= 1)
            height = c[:, 0, 2] + s * (c[:, 1, 2] - c[:, 0, 2]) + t * (c[:, 2, 2] - c[:, 0, 2])
            rise = height - q[:, 2]
            hit = ok & (rise >= 0) & (rise <= length)
            result[index[owner[hit]]] = True
        return result


def shell_classification(xyz, cells, normal, thickness, correction=None):
    """Return shell fractions, core multipliers, and optional correction evidence.

    `correction` is the immutable near-wall correction record from the run snapshot.
    When absent, the original shell-only classification is unchanged.
    """
    xyz = np.asarray(xyz, dtype=float)
    cells = np.asarray(cells)
    surface = Surface(xyz, boundary_triangles(cells))
    normal = np.asarray(normal, dtype=float)
    reach = max(thickness["wall_mm"], thickness["top_mm"], thickness["bottom_mm"])
    if correction:
        surface.estimate_curvature(normal)
        reach = max(reach, thickness["wall_mm"] + float(correction["taper_depth_mm"]))
    cos = np.clip(surface.normals @ (normal / np.linalg.norm(normal)), -1.0, 1.0)
    walls = thickness["wall_mm"] * np.sqrt(1.0 - cos**2)
    band_floor = max(1e-12, 1e-9 * thickness["wall_mm"]) if correction else 0.0
    fractions = np.zeros(len(cells))
    multipliers = np.ones(len(cells))
    stats = None
    if correction:
        finite = np.isfinite(surface.curvature)
        perimeter = walls > band_floor
        stats = {
            "core_sample_count": 0,
            "wall_band_core_sample_count": 0,
            "fallback_core_sample_count": 0,
            "corrected_core_sample_count": 0,
            "curvature_triangle_count": int((finite & perimeter).sum()),
            "curvature_fallback_triangle_count": int((~finite & perimeter).sum()),
        }

    tet = xyz[cells]
    centers = tet.mean(axis=1)
    size = np.linalg.norm(tet - centers[:, None], axis=2).max(axis=1)
    candidates = np.flatnonzero(surface.lower_bound(centers, reach + size.max()) - size < reach)
    per_chunk = max(1, CHUNK // len(SAMPLES))
    for start in range(0, len(candidates), per_chunk):
        block = candidates[start : start + per_chunk]
        points = np.einsum("sk,ckd->csd", SAMPLES, tet[block]).reshape(-1, 3)
        shell = surface.within(points, walls)
        for direction, length in ((normal, thickness["top_mm"]), (-normal, thickness["bottom_mm"])):
            rest = ~shell
            if rest.any():
                shell[rest] |= surface.crosses(points[rest], direction, length)
        shell = shell.reshape(len(block), len(SAMPLES))
        fractions[block] = shell.mean(axis=1)

        if correction:
            core = ~shell
            sample_multipliers = np.ones_like(shell, dtype=float)
            if core.any():
                trial, status = surface.perimeter_multipliers(
                    points.reshape(-1, 3)[core.ravel()],
                    walls,
                    float(correction["taper_depth_mm"]),
                    float(correction["minimum_multiplier"]),
                    band_floor,
                )
                sample_multipliers[core] = trial
                stats["core_sample_count"] += int(core.sum())
                stats["wall_band_core_sample_count"] += int(np.count_nonzero(status != 0))
                stats["fallback_core_sample_count"] += int(np.count_nonzero(status == 2))
                stats["corrected_core_sample_count"] += int(np.count_nonzero(trial < 1.0 - 1e-9))
            count = core.sum(axis=1)
            total = np.where(core, sample_multipliers, 0.0).sum(axis=1)
            multipliers[block] = np.divide(
                total, count, out=np.ones(len(block)), where=count > 0
            )

    if stats:
        samples = stats["core_sample_count"]
        wall_samples = stats["wall_band_core_sample_count"]
        stats["fallback_core_sample_fraction"] = (
            stats["fallback_core_sample_count"] / wall_samples if wall_samples else 0.0
        )
        stats["corrected_core_sample_fraction"] = (
            stats["corrected_core_sample_count"] / samples if samples else 0.0
        )
    return fractions, multipliers if correction else None, stats


def shell_fractions(xyz, cells, normal, thickness):
    """Shell volume fraction for each tetrahedron of one printed body.

    `cells` are the body's corner-node tetrahedra, `normal` is the unit layer normal
    pointing away from the bed, and `thickness` holds wall/top/bottom values in mm.
    """
    return shell_classification(xyz, cells, normal, thickness)[0]
