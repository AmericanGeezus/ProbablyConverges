"""Geometry and load checks for frictionless rigid-shaft bearing."""

import numpy as np

from .frames import bearing_quarter_planes
from .quadrature import TRI6_SUBTRIANGLES


def validate_bearing_resultant(force, moment, axis, spec=None):
    """Reject loads a frictionless, unretained shaft and shoulder cannot hold."""
    axis = np.asarray(axis, float)
    axis /= np.linalg.norm(axis)
    force, moment = np.asarray(force, float), np.asarray(moment, float)
    axial = float(force @ axis)
    if axial > 1e-7 * max(np.linalg.norm(force), 1):
        raise ValueError(
            f"The load pulls the shaft out of the bore by {axial:.3g} N. "
            "A frictionless shoulder can only push into the part; change the load "
            "or provide a shaft-retention model."
        )
    if abs(moment @ axis) > 1e-5 * max(np.linalg.norm(moment), 1):
        message = "The load would make the shaft spin in the bore. "
        if spec:
            from .offset_load import shaft_rotation_suggestions

            choices = shaft_rotation_suggestions(spec, force)
            if choices:
                message += f"Try setting Arm rotation to {choices[0]:.4f}° or {choices[1]:.4f}°. "
                message += "This turns the whole arm assembly. "
            else:
                message += "Try changing Arm rotation around the bore. "
        message += "To keep its current position, the shaft would need something to resist rotation."
        raise ValueError(message)


def surface_area_weights(points, surface6, planes=(), normal_frame=None):
    """Integrate positive nodal areas over a surface clipped by half-planes.

    Each plane is ``(normal, offset)`` and retains ``normal @ point <= offset``.
    Clipping the four linear subtriangles of each quadratic facet preserves the
    surface's real boundary and does not require cuts through the solid.
    """
    points = np.asarray(points, float)
    weights = np.zeros(len(points))
    integrated_normals = np.zeros((len(points), 3)) if normal_frame is not None else None
    if normal_frame is not None:
        normal_origin, normal_axis = (np.asarray(value, float) for value in normal_frame)
        normal_axis = normal_axis / np.linalg.norm(normal_axis)
    planes = [(np.asarray(n, float), float(d)) for n, d in planes]
    for face in np.asarray(surface6, int):
        for sub in TRI6_SUBTRIANGLES:
            indices = [face[i] for i in sub]
            vertices = points[indices]
            polygon = [(vertices[i], np.eye(3)[i]) for i in range(3)]
            for normal, offset in planes:
                clipped = []
                for i, current in enumerate(polygon):
                    previous = polygon[i - 1]
                    dc, dp = normal @ current[0] - offset, normal @ previous[0] - offset
                    if (dc <= 0) != (dp <= 0):
                        fraction = dp / (dp - dc)
                        clipped.append(
                            tuple(
                                previous[j] + fraction * (current[j] - previous[j]) for j in (0, 1)
                            )
                        )
                    if dc <= 0:
                        clipped.append(current)
                polygon = clipped
                if not polygon:
                    break
            for i in range(1, len(polygon) - 1):
                p0, p1, p2 = polygon[0], polygon[i], polygon[i + 1]
                area = np.linalg.norm(np.cross(p1[0] - p0[0], p2[0] - p0[0])) / 2
                contribution = area * (p0[1] + p1[1] + p2[1]) / 3
                weights[indices] += contribution
                if integrated_normals is not None and area > 0:
                    point = (p0[0] + p1[0] + p2[0]) / 3 - normal_origin
                    radial = point - normal_axis * (point @ normal_axis)
                    magnitude = np.linalg.norm(radial)
                    if magnitude < 1e-9:
                        raise ValueError("Bearing surface must lie away from the bore axis.")
                    integrated_normals[indices] += contribution[:, None] * radial / magnitude
    nodes = np.flatnonzero(weights > 0)
    if not len(nodes):
        raise ValueError("The selected contact region has no surface area.")
    if integrated_normals is not None:
        return nodes, weights[nodes], integrated_normals[nodes]
    return nodes, weights[nodes]


def bore_quarter_planes(origin, axis, rotation_deg):
    """Four quadrants cut by two perpendicular, axis-aligned planes."""
    return bearing_quarter_planes(origin, axis, rotation_deg)


def bearing_surface(points, surface6, origin, axis, planes=(), quarters=None, rotation_deg=0):
    """Return actual selected mesh nodes, outward radial normals and nodal areas."""
    from .bolt_support import hole_weights

    points = np.asarray(points, float)
    surface6 = np.asarray(surface6, int)
    axis = np.asarray(axis, float)
    axis /= np.linalg.norm(axis)
    if quarters is not None:
        quarters = set(quarters)
        if not quarters or not quarters <= {0, 1, 2, 3}:
            raise ValueError("Select at least one bore quarter.")
        area_weights = np.zeros(len(points))
        area_normals = np.zeros((len(points), 3))
        for index, quarter in enumerate(bore_quarter_planes(origin, axis, rotation_deg)):
            if index not in quarters:
                continue
            try:
                nodes, weights, normals = surface_area_weights(
                    points, surface6, [*planes, *quarter], normal_frame=(origin, axis)
                )
            except ValueError:
                continue
            area_weights[nodes] += weights
            area_normals[nodes] += normals
        nodes = np.flatnonzero(area_weights > 0)
        if not len(nodes):
            raise ValueError("The selected bore quarters contain no surface area.")
        weights = area_weights[nodes]
        magnitude = np.linalg.norm(area_normals[nodes], axis=1)
        if np.any(magnitude < 1e-12):
            raise ValueError("The selected bore region has an ambiguous contact direction.")
        return nodes, area_normals[nodes] / magnitude[:, None], weights
    elif planes:
        nodes, weights = surface_area_weights(points, surface6, planes)
    else:
        nodes, weights = hole_weights(points, surface6)
        tri = points[surface6[:, :3]]
        area = (
            0.5
            * np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1).sum()
        )
        weights *= area
    relative = points[nodes] - np.asarray(origin, float)
    radial = relative - np.outer(relative @ axis, axis)
    magnitude = np.linalg.norm(radial, axis=1)
    if np.any(magnitude < 1e-9):
        raise ValueError("Bearing nodes must lie away from the bore axis.")
    return nodes, radial / magnitude[:, None], weights


def shaft_contact_nodes(
    points,
    bore_facets,
    seat_facets,
    origin,
    axis,
    bore_planes=(),
    seat_planes=(),
    bore_quarters=None,
    bore_rotation_deg=0,
):
    """Prepare contact nodes, push directions and actual selected tributary areas."""
    points = np.asarray(points, float)
    axis = np.asarray(axis, float)
    axis /= np.linalg.norm(axis)
    bore_nodes, bore_normals, bore_areas = bearing_surface(
        points, bore_facets, origin, axis, bore_planes, bore_quarters, bore_rotation_deg
    )
    seat_nodes, seat_areas = surface_area_weights(points, seat_facets, seat_planes)
    triangles = points[np.asarray(seat_facets, int)[:, :3]]
    normals = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
    norm = np.linalg.norm(normals, axis=1)
    if np.any(norm < 1e-12):
        raise ValueError("The shoulder face has a degenerate surface triangle.")
    normals /= norm[:, None]
    normal = normals[0]
    if abs(normal @ axis) < 0.1 or np.any(np.abs(normals @ normal) < 0.999):
        raise ValueError("Choose a flat shoulder face that crosses the shaft direction.")
    if normal @ axis > 0:
        normal = -normal
    nodes = np.r_[bore_nodes, seat_nodes]
    contact_normals = np.vstack((bore_normals, np.tile(normal, (len(seat_nodes), 1))))
    areas = np.r_[bore_areas, seat_areas]
    return nodes, contact_normals, areas, len(bore_nodes)


def tail_contact_nodes(points, surface6, spec):
    """Sample the selected tail face against the extended cylindrical shaft.

    Positive tributary areas use the four linear subtriangles of each C3D10
    surface facet. The face selection excludes unrelated geometry.
    """
    points = np.asarray(points, float)
    surface6 = np.asarray(surface6, int).reshape(-1, 6)
    tail = spec['bearing']['tail']
    axis = np.asarray(spec['axis'], float).copy()
    axis /= np.linalg.norm(axis)
    origin = np.asarray(spec['origin'], float)
    seat = np.asarray(spec['bearing']['seat_point'], float)
    normal = np.asarray(spec['bearing']['seat_normal'], float)
    entrance = origin + axis * ((seat - origin) @ normal) / (axis @ normal)
    bore_end = max(0.0, float((entrance - np.asarray(spec['other_end'])) @ axis))
    radius = float(spec['bearing']['bore_radius_mm'])
    areas = np.zeros(len(points))
    for ids in surface6:
        for local in TRI6_SUBTRIANGLES:
            indices = ids[list(local)]
            tri = points[indices]
            cross = np.cross(tri[1] - tri[0], tri[2] - tri[0])
            double_area = np.linalg.norm(cross)
            if double_area < 1e-14:
                continue
            rel = tri.mean(axis=0) - entrance
            depth = -rel @ axis
            radial = rel + depth * axis
            distance = np.linalg.norm(radial)
            if (depth < bore_end or depth > tail['length_mm'] or distance < 1e-12
                    or distance > radius + tail['capture_mm']
                    or (cross / double_area) @ (radial / distance) >= -0.2):
                continue
            areas[indices] += double_area / 6
    nodes = np.flatnonzero(areas > 0)
    rel = points[nodes] - entrance
    depth = -(rel @ axis)
    radial = rel + np.outer(depth, axis)
    distances = np.linalg.norm(radial, axis=1)
    valid = ((distances > 1e-12) & (distances <= radius + tail['capture_mm'])
             & (depth >= bore_end) & (depth <= tail['length_mm']))
    nodes, radial, distances = nodes[valid], radial[valid], distances[valid]
    normals = radial / distances[:, None]
    gaps = np.maximum(distances - radius, 0)
    overlap = max(0.0, float(radius - distances.min())) if len(distances) else 0.0
    return nodes, normals, areas[nodes], gaps, overlap


def validate_contact_equilibrium(model, bore_faces, spec, force, moment):
    """Check whether the selected preview surfaces can push in balance."""
    from scipy.optimize import linprog

    bearing = spec["bearing"]
    points = np.asarray(model["points"], float)
    owners = np.asarray(model["face_ids"])
    triangles = np.asarray(model["triangles"], int)
    tail = bearing.get('tail')
    selected = np.isin(owners, [*bore_faces, *bearing["seat_faces"], *([tail['face']] if tail else [])])
    triangles, owners = triangles[selected], owners[selected]
    if not len(triangles):
        raise ValueError("The selected shaft contact faces have no preview surface.")
    edges = np.unique(
        np.sort(
            np.concatenate([triangles[:, [0, 1]], triangles[:, [1, 2]], triangles[:, [2, 0]]]),
            axis=1,
        ),
        axis=0,
    )
    edge_ids = {tuple(edge): len(points) + i for i, edge in enumerate(edges)}
    points = np.vstack((points, points[edges].mean(axis=1)))
    facets = np.asarray(
        [
            [a, b, c, *[edge_ids[tuple(sorted(edge))] for edge in ((a, b), (b, c), (c, a))]]
            for a, b, c in triangles
        ]
    )
    nodes, normals, _, _ = shaft_contact_nodes(
        points,
        facets[np.isin(owners, bore_faces)],
        facets[np.isin(owners, bearing["seat_faces"])],
        spec["origin"],
        spec["axis"],
        seat_planes=[
            (plane["normal"], plane["offset"]) for plane in bearing.get("seat_planes", [])
        ],
        bore_quarters=bearing["bore_quarters"],
        bore_rotation_deg=bearing["bore_rotation_deg"],
    )
    if tail:
        tail_nodes, tail_normals, _, _, _ = tail_contact_nodes(
            points, facets[owners == tail['face']], spec
        )
        nodes = np.r_[nodes, tail_nodes]
        normals = np.vstack((normals, tail_normals))
    origin, axis = np.asarray(spec["origin"], float), np.asarray(spec["axis"], float)
    axis /= np.linalg.norm(axis)
    force, moment = np.asarray(force, float), np.asarray(moment, float)
    moment = moment - axis * (moment @ axis)
    length = max(np.linalg.norm(np.asarray(spec["other_end"]) - origin), 1e-3)
    scale = max(np.linalg.norm(force), 1e-12)
    matrix = np.vstack((normals.T, np.cross(points[nodes] - origin, normals).T / length))
    target = np.r_[force / scale, moment / (scale * length)]
    result = linprog(
        np.ones(len(nodes)), A_eq=matrix, b_eq=target, bounds=(0, None), method="highs"
    )
    if result.status == 2:
        raise ValueError(
            "The selected bore quarters and shoulder cannot balance this load with push-only contact. "
            "Select bearing areas on the opposing side of the bore, or adjust the load."
        )
    if not result.success:
        raise ValueError(
            "Could not check shaft contact balance on the preview mesh. Reconfirm the bore and shoulder."
        )
