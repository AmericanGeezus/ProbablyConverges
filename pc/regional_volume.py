"""Read-only volume-region postprocessing of archived straight-sided C3D10 runs."""

import json
import numpy as np
from scipy.spatial import cKDTree

from .geometry_math import point_triangle_distance_sq
from .quadrature import TET_EDGES

MAX_CLOUD_POINTS = 250000


def integration_point_positions(points, cells, sample_ids):
    """Undeformed C3D10 Gauss locations, in CalculiX point-ID order (gauss3d5).

    Sources: github.com/Dhondtguido/CalculiX/blob/master/src/gauss.f
    and src/shape10tet.f. Shape interpolation uses all ten archived nodes.
    """
    ids = np.asarray(sample_ids)
    if (
        ids.ndim != 2
        or ids.shape[1] != 2
        or not np.isfinite(ids).all()
        or not np.all(ids == np.floor(ids))
    ):
        raise ValueError("Invalid element/integration-point IDs in saved stress samples.")
    element = ids[:, 0].astype(int) - 1
    quadrature = ids[:, 1].astype(int) - 1
    if (
        np.any(element < 0)
        or np.any(element >= len(cells))
        or np.any(quadrature < 0)
        or np.any(quadrature >= 4)
    ):
        raise ValueError("Invalid element/integration-point IDs in saved stress samples.")
    barycentric = np.full((4, 4), (5 - np.sqrt(5)) / 20)
    np.fill_diagonal(barycentric, (5 + 3 * np.sqrt(5)) / 20)
    edges = TET_EDGES
    shape = np.column_stack(
        [barycentric * (2 * barycentric - 1)]
        + [4 * barycentric[:, a] * barycentric[:, b] for a, b in edges]
    )
    return np.einsum("ni,nij->nj", shape[quadrature], points[cells[element]])


def projected_mask(points, triangles, direction, depth, tolerance):
    """Union of triangular prisms, retaining holes in the tessellated footprint."""
    from .frames import min_component_frame

    d = np.asarray(direction, dtype=float)
    length = np.linalg.norm(d)
    if d.shape != (3,) or not np.isfinite(d).all() or not np.isfinite(length) or length < 1e-12:
        raise ValueError("Choose a finite, nonzero projection direction.")
    x, y, d = min_component_frame(d, x_rule="axis_cross_seed")
    basis = np.stack([x, y], axis=1)
    edges = triangles[:, 1:] - triangles[:, :1]
    matrices = np.stack([edges[:, 0], edges[:, 1], np.broadcast_to(d, edges[:, 0].shape)], axis=2)
    areas = np.linalg.norm(np.cross(edges[:, 0], edges[:, 1]), axis=1)
    valid = np.abs(np.linalg.det(matrices)) > np.maximum(areas * 1e-10, 1e-20)
    if not valid.any():
        raise ValueError(
            "The selected face is edge-on to this direction and has no projected footprint. "
            "Rotate the view to look toward the face and use the viewing direction, or choose another axis."
        )
    triangles, matrices = triangles[valid], matrices[valid]
    inverse = np.linalg.inv(matrices)
    projected = triangles @ basis
    centers = projected.mean(axis=1)
    radius = np.linalg.norm(projected - centers[:, None], axis=2).max() + tolerance
    tree = cKDTree(centers)
    pp = points @ basis
    candidates = np.flatnonzero(
        np.all(
            (pp >= projected.min(axis=(0, 1)) - tolerance)
            & (pp <= projected.max(axis=(0, 1)) + tolerance),
            axis=1,
        )
    )
    inside = np.zeros(len(points), dtype=bool)
    for start in range(0, len(candidates), 4096):
        rows = candidates[start : start + 4096]
        neighbors = tree.query_ball_point(pp[rows], radius)
        counts = np.array([len(n) for n in neighbors])
        if not counts.sum():
            continue
        point_ids = np.repeat(rows, counts)
        tri_ids = np.concatenate(neighbors).astype(int)
        coords = np.einsum(
            "nij,nj->ni", inverse[tri_ids], points[point_ids] - triangles[tri_ids, 0]
        )
        hit = (
            (coords[:, 0] >= -1e-8)
            & (coords[:, 1] >= -1e-8)
            & (coords[:, :2].sum(axis=1) <= 1 + 1e-8)
        )
        if depth is not None:
            hit &= (coords[:, 2] >= -tolerance) & (coords[:, 2] <= depth + tolerance)
        inside[point_ids[hit]] = True
    return inside


def triangle_distance_squared(points, triangles):
    """Pairwise distance to finite triangles, including edges and vertices."""
    return point_triangle_distance_sq(
        points, triangles[:, 0], triangles[:, 1], triangles[:, 2]
    )


def face_distance_mask(points, triangles, distance, tolerance=1e-8):
    """Shortest-distance band around actual tessellated faces, without a projection axis."""
    if not np.isfinite(distance) or distance <= 0:
        raise ValueError("Enter a positive distance from the selected faces.")
    triangles = np.asarray(triangles, dtype=float)
    if triangles.ndim != 3 or triangles.shape[1:] != (3, 3) or not np.isfinite(triangles).all():
        raise ValueError("The selected faces have no usable surface triangles.")
    area2 = np.linalg.norm(
        np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0]), axis=1
    )
    triangles = triangles[area2 > 1e-20]
    if not len(triangles):
        raise ValueError("The selected faces have no usable surface triangles.")
    limit = distance + tolerance
    centers = triangles.mean(axis=1)
    radius = np.linalg.norm(triangles - centers[:, None], axis=2).max()
    tree = cKDTree(centers)
    candidates = np.flatnonzero(
        np.all(
            (points >= triangles.min(axis=(0, 1)) - limit)
            & (points <= triangles.max(axis=(0, 1)) + limit),
            axis=1,
        )
    )
    selected = np.zeros(len(points), dtype=bool)
    for start in range(0, len(candidates), 2048):
        rows = candidates[start : start + 2048]
        _, nearest = tree.query(points[rows])
        selected[rows] = triangle_distance_squared(points[rows], triangles[nearest]) <= limit**2
        remaining = rows[~selected[rows]]
        neighbors = tree.query_ball_point(points[remaining], limit + radius)
        counts = np.array([len(ids) for ids in neighbors])
        if not counts.sum():
            continue
        point_ids = np.repeat(remaining, counts)
        triangle_ids = np.concatenate(neighbors).astype(int)
        close = triangle_distance_squared(points[point_ids], triangles[triangle_ids]) <= limit**2
        selected[point_ids[close]] = True
    return selected


def inward_direction(tris, ids, cells, centroids):
    # An area-weighted normal gives curved fillets one shared extrusion axis.
    normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    normal = normals.sum(axis=0)
    length = np.linalg.norm(normal)
    if length < max(np.linalg.norm(normals, axis=1).sum() * 1e-6, 1e-12):
        raise ValueError(
            "This face has no single average direction. Use the viewing direction or an X, Y or Z axis."
        )
    normal /= length
    candidates = np.flatnonzero(np.any(cells == ids[0, 0], axis=1))
    adjacent = candidates[np.isin(cells[candidates], ids[0]).sum(axis=1) == 3]
    if not len(adjacent):
        # P2 display faces are subdivided and include edge nodes absent from the
        # linear geometry connectivity. Find the nearest cell attached to a face node.
        vertices = ids[0][ids[0] < int(cells.max()) + 1]
        candidates = np.flatnonzero(np.isin(cells[:, :4], vertices).any(axis=1))
        if not len(candidates):
            raise ValueError(
                "Could not identify material behind this face; choose an explicit direction."
            )
        adjacent = [
            candidates[
                np.linalg.norm(centroids[candidates] - tris[0].mean(axis=0), axis=1).argmin()
            ]
        ]
    if np.dot(centroids[adjacent[0]] - tris[0].mean(axis=0), normal) < 0:
        normal = -normal
    return normal


def face_directions(folder, faces):
    """Resolve guide directions without calculating stresses or selecting a volume."""
    result = json.loads((folder / "result.json").read_text(encoding="utf-8"))
    with np.load(folder / "fields.npz", allow_pickle=False) as data:
        cells = data["cells"]
        points = np.asarray(result.get("points", data["points"]), dtype=float)
    if cells.ndim != 2 or cells.shape[1] not in (4, 10):
        raise ValueError("This view requires saved tetrahedral elements.")
    centroids = points[cells[:, :4]].mean(axis=1)
    triangles = np.asarray(result["triangles"], dtype=int)
    owners = np.asarray(result["face_ids"])
    directions = []
    for face in sorted(set(faces)):
        ids = triangles[owners == face]
        if not len(ids):
            raise ValueError(f"Face {face} is not present in this saved result.")
        directions.append(
            {
                "face": face,
                "direction": inward_direction(points[ids], ids, cells, centroids).tolist(),
            }
        )
    return directions


def plane_mask(points, planes, tolerance=1e-8):
    """Intersection of included half-spaces; normals point toward retained material."""
    selected = np.ones(len(points), dtype=bool)
    for plane in planes:
        origin = np.asarray(plane["origin"], dtype=float)
        normal = np.asarray(plane["normal"], dtype=float)
        if (
            origin.shape != (3,)
            or normal.shape != (3,)
            or not np.isfinite(origin).all()
            or not np.isfinite(normal).all()
            or np.linalg.norm(normal) < 1e-12
        ):
            raise ValueError("Each plane needs a finite origin and nonzero normal.")
        normal = normal / np.linalg.norm(normal)
        selected &= (points - origin) @ normal >= -tolerance
    return selected


def analyze_volume(
    folder,
    faces,
    depth,
    direction=None,
    flip=False,
    *,
    peak_radius=None,
    face_distance=None,
    planes=None,
    planes_only=False,
    field="von_mises",
):
    result = json.loads((folder / "result.json").read_text(encoding="utf-8"))
    if field not in {
        "von_mises",
        "layer_opening",
        "layer_shear",
        "layer_demand",
        "yield_demand",
        "plastic_strain",
    }:
        raise ValueError("Unsupported saved result field.")
    solver = result["config"]["solver"]
    if not (folder / "fields.npz").exists():
        raise ValueError("Internal analysis requires saved integration-point fields.")
    with np.load(folder / "fields.npz", allow_pickle=False) as data:
        cells = data["cells"].copy()
        raw_points = data["points"].copy()
        shell_fraction = (
            data["element_shell_fraction"].copy() if "element_shell_fraction" in data else None
        )
        if field == "plastic_strain":
            if "peeq_samples" not in data:
                raise ValueError(
                    "This run has no saved permanent-strain samples; enable yielding in setup."
                )
            samples = data["peeq_samples"].copy()
            raw_positions = None
        elif solver == "calculix-static":
            if field != "von_mises" and not result["config"].get("layer_orientation"):
                raise ValueError("This run has no layer indicator fields.")
            samples = data["stress_samples"].copy()
            raw_positions = None
        elif solver == "skfem-static" and result["config"].get("layer_orientation"):
            if (
                "integration_point_stress_mpa" not in data
                or "integration_point_coordinates_mm" not in data
            ):
                raise ValueError(
                    "This older layer-aware run has no saved integration-point tensors; recalculate it for internal inspection."
                )
            tensors = data["integration_point_stress_mpa"].copy()
            raw_positions = data["integration_point_coordinates_mm"].copy()
            if (
                tensors.ndim != 4
                or tensors.shape[0] != len(cells)
                or tensors.shape[2:] != (3, 3)
                or raw_positions.shape != (*tensors.shape[:2], 3)
            ):
                raise ValueError(
                    "Saved integration-point tensors or positions have invalid dimensions."
                )
            count = tensors.shape[1]
            ids = np.column_stack(
                [
                    np.repeat(np.arange(1, len(cells) + 1), count),
                    np.tile(np.arange(1, count + 1), len(cells)),
                ]
            )
            t = tensors.reshape(-1, 3, 3)
            samples = np.column_stack(
                [ids, t[:, 0, 0], t[:, 1, 1], t[:, 2, 2], t[:, 0, 1], t[:, 0, 2], t[:, 1, 2]]
            )
            raw_positions = raw_positions.reshape(-1, 3)
        else:
            raise ValueError(
                "Internal analysis requires a CalculiX run or a layer-aware run with saved integration-point tensors."
            )
    points = np.asarray(result.get("points", raw_points), dtype=float)
    if cells.ndim != 2 or cells.shape[1] not in (4, 10):
        raise ValueError("This view requires saved tetrahedral elements.")
    if not np.isfinite(samples).all() or (
        raw_positions is not None and not np.isfinite(raw_positions).all()
    ):
        raise ValueError("Saved raw stresses contain non-finite values.")
    corners = points[cells[:, :4]]
    centroids = corners.mean(axis=1)
    volumes = np.abs(np.linalg.det(corners[:, 1:] - corners[:, :1])) / 6
    triangles = np.asarray(result["triangles"], dtype=int)
    owners = np.asarray(result["face_ids"])
    tolerance = max(float(np.ptp(points, axis=0).max()) * 1e-8, 1e-8)
    selected = np.zeros(len(cells), dtype=bool)
    projections = []
    region = None
    if planes_only:
        if not planes:
            raise ValueError("Add at least one region plane.")
        selected[:] = True
        region = {"kind": "planes"}
    if peak_radius is not None and face_distance is not None:
        raise ValueError("Choose either a peak radius or a distance around selected faces.")
    if face_distance is not None:
        if not faces:
            raise ValueError("Select the hole or curved faces to inspect material around them.")
        for face in set(faces):
            if not np.any(owners == face):
                raise ValueError(f"Face {face} is not present in this saved result.")
        selected = face_distance_mask(
            centroids, points[triangles[np.isin(owners, faces)]], face_distance, tolerance
        )
        region = {
            "kind": "face_distance",
            "faces": sorted(set(faces)),
            "distance_mm": face_distance,
        }
    if peak_radius is not None:
        if not np.isfinite(peak_radius) or peak_radius <= 0:
            raise ValueError("Enter a positive radius around the saved stress peak.")
        center = np.asarray(result.get("summary", {}).get("max_stress_at_mm", []), dtype=float)
        if center.shape != (3,) or not np.isfinite(center).all():
            raise ValueError("This run has no saved stress-peak location.")
        selected = np.linalg.norm(centroids - center, axis=1) <= peak_radius + tolerance
        region = {"kind": "peak_sphere", "center": center.tolist(), "radius_mm": peak_radius}
    for face in (
        []
        if planes_only or peak_radius is not None or face_distance is not None
        else sorted(set(faces))
    ):
        ids = triangles[owners == face]
        if not len(ids):
            raise ValueError(f"Face {face} is not present in this saved result.")
        tris = points[ids]
        if direction is None:
            normal = inward_direction(tris, ids, cells, centroids)
        else:
            normal = np.array(direction, dtype=float, copy=True)
            length = np.linalg.norm(normal)
            if (
                normal.shape != (3,)
                or not np.isfinite(normal).all()
                or not np.isfinite(length)
                or length < 1e-12
            ):
                raise ValueError("Choose a finite, nonzero projection direction.")
            normal /= length
        if flip:
            normal = -normal
        selected |= projected_mask(centroids, tris, normal, depth, tolerance)
        projections.append(
            {
                "face": face,
                "origin": tris.mean(axis=(0, 1)).tolist(),
                "direction": normal.tolist(),
                "through": depth is None,
                "footprint_span_mm": float(np.linalg.norm(np.ptp(tris.reshape(-1, 3), axis=0))),
            }
        )
    if planes:
        selected &= plane_mask(centroids, planes, tolerance)
        region = {**(region or {"kind": "projection"}), "planes": planes}
    core_excluded = False
    if shell_fraction is not None and field not in ("von_mises", "plastic_strain"):
        # Homogenized infill-only elements are not compared with solid layer references.
        core = shell_fraction == 0
        core_excluded = bool((selected & core).any())
        selected &= ~core
    selected_ids = np.flatnonzero(selected)
    if not len(selected_ids):
        return {
            "stats": None,
            "context_triangles": [],
            "projections": projections,
            "preview": None,
            "region": region,
            "message": (
                "Only infill elements fall inside this region; layer and yield indicators are evaluated in perimeters and skins."
                if core_excluded
                else "No element centers remain inside the plane bounds. Move the planes or widen the region."
                if planes
                else "No element centers fall within this distance of the selected faces. Increase the distance or use a finer saved mesh."
                if face_distance is not None
                else "No element centers fall inside this radius. Increase the radius."
                if peak_radius is not None
                else "No element centers fall inside this footprint. Try a different viewing direction"
                + (
                    " or a greater depth."
                    if depth is not None
                    else "; a very narrow region may need a finer saved mesh."
                )
            ),
        }
    element_ids = samples[:, 0].astype(int) - 1
    if np.any(element_ids < 0) or np.any(element_ids >= len(cells)):
        raise ValueError("Invalid element IDs in saved stress samples.")
    counts = np.bincount(element_ids, minlength=len(cells))
    if np.any(counts == 0) or np.any(counts != counts[0]):
        raise ValueError("Saved integration-point counts must be consistent for each element.")
    chosen = samples[selected[element_ids]]
    eid = chosen[:, 0].astype(int) - 1
    s = chosen[:, 2:]
    from .postprocess import layer_indicators, tensor_from_voigt, von_mises

    if field == "plastic_strain":
        # peeq_samples carry one equivalent plastic strain per integration point.
        vm = chosen[:, 2] * 100  # display as percent
    else:
        vm = von_mises(tensor_from_voigt(s))
    if field not in ("von_mises", "plastic_strain"):
        from .layer_material import PETG_HF_PROPERTIES

        layer = result["config"].get("layer_orientation")
        if not layer:
            raise ValueError("This run has no layer indicator fields.")
        vm = layer_indicators(
            tensor_from_voigt(s), layer["build_direction"], {**PETG_HF_PROPERTIES, **layer.get("properties", {})}, vm
        )[field]
    # scikit-fem's 11-point tetrahedral quadrature has a negative weight.
    # Equal shares per element give meaningful nonnegative percentile weights.
    weights = volumes[eid] / counts[eid]
    order = np.argsort(vm)
    cumulative = np.cumsum(weights[order])
    percentile = lambda q: float(
        vm[order[min(np.searchsorted(cumulative, q * cumulative[-1]), len(order) - 1)]]
    )
    peak = int(vm.argmax())
    p95, p99 = percentile(0.95), percentile(0.99)
    # Keep display payloads bounded, while all samples still contribute to statistics.
    display_ids = np.arange(len(vm))
    if len(display_ids) > MAX_CLOUD_POINTS:
        display_ids = np.unique(
            np.r_[np.linspace(0, len(vm) - 1, MAX_CLOUD_POINTS - 1, dtype=int), peak]
        )
    if raw_positions is None:
        cloud_points = integration_point_positions(points, cells, chosen[display_ids, :2])
        peak_point = integration_point_positions(points, cells, chosen[peak : peak + 1, :2])[0]
    else:
        chosen_positions = raw_positions[selected[element_ids]]
        cloud_points = chosen_positions[display_ids]
        peak_point = chosen_positions[peak]
    context_nodes = np.zeros(len(points), dtype=bool)
    context_nodes[cells[selected_ids].ravel()] = True
    if cells.shape[1] == 4:
        pairs = np.array([[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]])
        edges = np.unique(np.sort(cells[selected_ids][:, pairs].reshape(-1, 2), axis=1), axis=0)
        mids = points[edges].mean(axis=1)
        distances, ids = cKDTree(points).query(mids)
        context_nodes[ids[distances <= tolerance]] = True
    context_triangles = np.flatnonzero(context_nodes[triangles].all(axis=1))
    return {
        "context_triangles": context_triangles.tolist(),
        "stats": {
            "elements": len(selected_ids),
            "integration_points": len(vm),
            "approx_volume_mm3": float(volumes[selected_ids].sum()),
            "field": field,
            "unit": "%" if field in ("layer_demand", "yield_demand", "plastic_strain") else "MPa",
            "weighting": "equal share of each element volume per saved sample"
            if raw_positions is not None
            else "quadrature-weighted volume",
            "min_value": float(vm.min()),
            "mean_value": float(np.average(vm, weights=weights)),
            "max_value": float(vm.max()),
            "p95_value": p95,
            "p99_value": p99,
            **(
                {
                    "min_mpa": float(vm.min()),
                    "mean_mpa": float(np.average(vm, weights=weights)),
                    "max_mpa": float(vm.max()),
                    "p95_mpa": p95,
                    "p99_mpa": p99,
                }
                if field == "von_mises"
                else {}
            ),
            "peak_element": int(eid[peak]) + 1,
            "peak_integration_point": int(chosen[peak, 1]),
            "peak_element_center": centroids[eid[peak]].tolist(),
            "peak_point_mm": peak_point.tolist(),
            **({"infill_only_elements_excluded": True} if core_excluded else {}),
        },
        "projections": projections,
        "region": region,
        "preview": {
            "kind": "integration_points",
            "points": cloud_points.tolist(),
            "values": vm[display_ids].tolist(),
            **({"von_mises_mpa": vm[display_ids].tolist()} if field == "von_mises" else {}),
            "field": field,
            "unit": "%" if field in ("layer_demand", "yield_demand", "plastic_strain") else "MPa",
            "element_ids": chosen[display_ids, 0].astype(int).tolist(),
            "integration_point_ids": chosen[display_ids, 1].astype(int).tolist(),
            "total_points": len(vm),
            "sampled": len(display_ids) < len(vm),
        },
        "selection_rule": (
            "Element centers inside all retained plane half-spaces; all saved integration-point samples of each included element. Boundaries follow whole elements, not exact geometric cuts. Coordinates and volume are undeformed."
            if planes_only
            else "Element center within the specified shortest distance of the selected tessellated face surfaces; all saved integration-point samples of each included element. Coordinates and volume are undeformed."
            if face_distance is not None
            else "Element center within a sphere around the saved whole-part stress marker; all saved integration-point samples of each included element. Coordinates and volume are undeformed."
            if peak_radius is not None
            else "Element center within the actual projected face footprint, "
            + (
                "through the whole part in both directions"
                if depth is None
                else "within the one-sided depth"
            )
            + "; all saved integration-point samples of each included element. Coordinates and volume are undeformed."
        )
        + (
            " Intersected with retained plane half-spaces at element centers."
            if planes and not planes_only
            else ""
        ),
    }
