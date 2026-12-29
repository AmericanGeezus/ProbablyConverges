"""Integrate direct surface tractions onto quadratic tetrahedron faces."""

import numpy as np

from .units import GRAVITY_M_S2


def surface_traction(points, facets, load):
    corners = points[facets[:, :3]]
    areas = np.linalg.norm(np.cross(corners[:, 1] - corners[:, 0],
                                    corners[:, 2] - corners[:, 0]), axis=1) / 2
    area = float(areas.sum())
    if area <= 0:
        raise ValueError(f"Load {load['id']} has no meshed surface area.")
    conversion = {"force": 1, "mass": GRAVITY_M_S2, "pressure": area}[load["kind"]]
    direction = np.asarray(load["direction"], float)
    total = direction / np.linalg.norm(direction) * load["amount"] * load["multiplier"] * conversion
    centroid = np.average(corners.mean(axis=1), axis=0, weights=areas)
    return areas, total, centroid


def add_surface_traction(force, facets, areas, total):
    # The integral of each quadratic corner shape function is zero.
    for k in range(3, 6):
        np.add.at(force, facets[:, k], areas[:, None] * total / (3 * areas.sum()))


def surface_torque(points, facets, load):
    """Consistent quadratic nodal forces for a pure moment on the selected surface."""
    corners = points[facets[:, :3]]
    edges = corners[:, 1:] - corners[:, :1]
    areas = np.linalg.norm(np.cross(edges[:, 0], edges[:, 1]), axis=1) / 2
    area = float(areas.sum())
    if area <= 0:
        raise ValueError(f"Torque {load['id']} has no meshed surface area.")

    # Shift before averaging to keep small faces accurate at distant CAD coordinates.
    origin = corners[0, 0]
    offsets = corners - origin
    center = np.average(offsets.mean(axis=1), axis=0, weights=areas)
    offsets -= center
    radius = np.linalg.norm(offsets, axis=2).max()
    positions = offsets / radius
    # Integrate the second moment of area in normalized coordinates. On a
    # linear triangle, E[LiÂ²] = 1/6 and E[Li Lj] = 1/12 for i != j.
    sums = positions.sum(axis=1)
    second_moment = (
        np.einsum("f,fki,fkj->ij", areas, positions, positions)
        + np.einsum("f,fi,fj->ij", areas, sums, sums)
    ) / (12 * area)
    inertia = np.eye(3) * np.trace(second_moment) - second_moment
    if np.linalg.matrix_rank(inertia, tol=1e-12) < 3:
        raise ValueError("The selected torque faces need a wider surface to distribute the moment.")

    axis = np.asarray(load["direction"], float)
    moment = axis / np.linalg.norm(axis) * load["amount"] * load["multiplier"]
    coefficient = np.linalg.solve(inertia, moment) / (area * radius)
    traction = np.cross(coefficient, positions)
    traction_sum = traction.sum(axis=1)
    # Integrate the linear traction times each quadratic shape function.
    nodes, indices = np.unique(facets, return_inverse=True)
    indices = indices.reshape(facets.shape)
    nodal = np.zeros((len(nodes), 3))
    for k in range(3):
        np.add.at(nodal, indices[:, k], areas[:, None] * (3 * traction[:, k] - traction_sum) / 60)
    for k, (i, j) in enumerate(((0, 1), (1, 2), (2, 0)), start=3):
        weights = (traction_sum + traction[:, i] + traction[:, j]) / 15
        np.add.at(nodal, indices[:, k], areas[:, None] * weights)

    force_scale = float(np.linalg.norm(nodal, axis=1).sum())
    actual_moment = np.cross(points[nodes] - origin - center, nodal).sum(axis=0)
    if (
        np.linalg.norm(nodal.sum(axis=0)) > 1e-7 * force_scale
        or np.linalg.norm(actual_moment - moment) > 1e-7 * np.linalg.norm(moment)
    ):
        raise ValueError("Could not balance the requested torque on the selected surface.")
    return nodes, nodal, {
        "id": load["id"], "resultant_n": [0, 0, 0], "moment_nmm": moment.tolist(),
        "centroid_mm": (origin + center).tolist(), "area_mm2": area,
    }, force_scale


def apply_direct_loads(points, facets, owners, loads, force):
    """Accumulate each load on its own quadratic surface patch."""
    surface_force = np.zeros(3)
    torque_force_scale = 0.0
    load_evidence = []
    for entry in loads:
        patch = facets[np.isin(owners, entry["faces"])]
        if entry["kind"] == "torque":
            nodes, nodal, evidence, scale = surface_torque(points, patch, entry)
            force[nodes] += nodal
            load_evidence.append(evidence)
            torque_force_scale += scale
            continue
        weights, resultant, center = surface_traction(points, patch, entry)
        add_surface_traction(force, patch, weights, resultant)
        surface_force += resultant
        load_evidence.append({
            "id": entry["id"], "resultant_n": resultant.tolist(),
            "centroid_mm": center.tolist(), "area_mm2": float(weights.sum()),
        })
    return surface_force, load_evidence, torque_force_scale
