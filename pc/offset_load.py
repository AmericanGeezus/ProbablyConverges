"""Geometry and equivalent surface loading for a planar offset assembly."""

import numpy as np

from .cad_features import fit_connected_cylinder
from .frames import y_projected_frame


def bore_frame(model, face_ids):
    """Fit a connected mounting-bore cylinder (delegates to ``pc.cad_features``)."""
    return fit_connected_cylinder(model, face_ids, feature_label="mounting bore")


def assembly_points(spec):
    origin = np.asarray(spec["origin"], dtype=float)
    side, _, axis = y_projected_frame(spec["axis"], spec["rotation_deg"])
    result = [origin]
    turn = 0.0
    for i, length in enumerate(spec["lengths_mm"]):
        if i:
            turn += np.deg2rad(180 - spec["angles_deg"][i - 1]) * spec.get("bend_sides", [1, 1])[i - 1]
        result.append(result[-1] + length * (axis * np.cos(turn) + side * np.sin(turn)))
    return np.asarray(result)


def shaft_rotation_suggestions(spec, force):
    """Return the nearest arm-plane rotations that remove shaft-axis torque."""
    axis = np.asarray(spec["axis"], dtype=float).copy()
    axis /= np.linalg.norm(axis)
    lever = assembly_points(spec)[-1] - np.asarray(spec["origin"], dtype=float)
    lever -= axis * (lever @ axis)
    projected_force = np.asarray(force, dtype=float)
    projected_force = projected_force - axis * (projected_force @ axis)
    if np.linalg.norm(lever) < 1e-9 or np.linalg.norm(projected_force) < 1e-9:
        return []
    delta = np.degrees(np.arctan2(axis @ np.cross(lever, projected_force), lever @ projected_force))
    def normalize(value):
        return (value + 180) % 360 - 180
    changes = sorted((normalize(delta), normalize(delta + 180)), key=abs)
    result = []
    for change in changes:
        angle = normalize(spec["rotation_deg"] + change)
        nearest = round(angle)
        if abs(angle - nearest) < 0.01:
            candidate = {**spec, "rotation_deg": nearest}
            offset = assembly_points(candidate)[-1] - np.asarray(spec["origin"], dtype=float)
            moment = np.cross(offset, force)
            if abs(moment @ axis) <= 1e-5 * max(np.linalg.norm(moment), 1):
                angle = float(nearest)
        result.append(angle)
    return result


def validate_bore_frame(model, face_ids, spec):
    frame = bore_frame(model, face_ids)
    direction = np.asarray(spec["axis"], dtype=float)
    direction /= np.linalg.norm(direction)
    original = np.asarray(frame["axis"])
    if abs(np.dot(direction, original)) < 0.9999:
        raise ValueError("The offset assembly no longer matches the selected bore. Confirm the bore again.")
    index = 1 if np.dot(direction, original) >= 0 else 0
    tolerance = max(frame["radius_mm"] * 0.02, 1e-3)
    if (np.linalg.norm(np.asarray(spec["origin"]) - np.asarray(frame["ends"][index])) > tolerance
        or np.linalg.norm(np.asarray(spec["other_end"]) - np.asarray(frame["ends"][1 - index])) > tolerance):
        raise ValueError("The offset assembly no longer matches the selected bore. Confirm the bore again.")
    return direction


def validate_shaft_shoulder(model, spec):
    """Check that the selected flat shoulder belongs to a bore end."""
    bearing = spec.get("bearing")
    if not bearing:
        return
    faces = {face["id"]: face for face in model["faces"]}
    selected = bearing["seat_faces"]
    if not selected or any(face not in faces or faces[face]["type"] != "Plane" for face in selected):
        raise ValueError("Select flat shoulder faces on the mounting bore.")
    points = np.asarray(model["points"], float)
    triangles = np.asarray(model["triangles"], int)
    owner = np.asarray(model["face_ids"])
    axis = np.asarray(spec["axis"], float)
    axis /= np.linalg.norm(axis)
    endpoints = [np.asarray(spec["origin"]), np.asarray(spec["other_end"])]
    span = np.linalg.norm(endpoints[1] - endpoints[0])
    reference_normal, reference_point = None, None
    for face in selected:
        surface = triangles[owner == face]
        if not len(surface):
            raise ValueError("The selected shoulder face has no preview surface.")
        tri = points[surface[0]]
        normal = np.cross(tri[1] - tri[0], tri[2] - tri[0])
        normal /= np.linalg.norm(normal)
        if abs(normal @ axis) < 0.1:
            raise ValueError("The shoulder face must cross the bore direction.")
        if reference_normal is None:
            reference_normal, reference_point = normal, tri[0]
        elif abs(normal @ reference_normal) < 0.999 or abs((tri[0] - reference_point) @ reference_normal) > max(span * 0.002, 0.05):
            raise ValueError("Shoulder faces must lie in the same plane.")
    distance = min(abs((end - reference_point) @ reference_normal) for end in endpoints)
    if distance > max(span * 0.01, 0.1):
        raise ValueError("Select the shoulder face at one end of the mounting bore.")
    return reference_point.tolist(), reference_normal.tolist()


def offset_surface_forces(points, surface6, spec, total):
    """Area-weighted nodal forces with the requested resultant and moment."""
    from .bolt_support import hole_weights

    nodes, weights = hole_weights(points, surface6)
    origin = np.asarray(spec["origin"], dtype=float)
    end = assembly_points(spec)[-1]
    relative = points[nodes] - origin
    target = np.r_[total, np.cross(end - origin, total)]
    blocks = np.zeros((len(nodes), 6, 3))
    blocks[:, :3, :] = np.eye(3)
    x, y, z = relative.T
    blocks[:, 3:, :] = np.stack((np.zeros_like(x), -z, y, z, np.zeros_like(x), -x, -y, x, np.zeros_like(x)), axis=1).reshape(-1, 3, 3)
    gram = np.einsum("n,nij,nkj->ik", weights, blocks, blocks)
    if np.linalg.matrix_rank(gram) < 6:
        raise ValueError("The selected bore cannot distribute this offset load. Select more of the bore surface.")
    multipliers = np.linalg.solve(gram, target)
    nodal = weights[:, None] * np.einsum("nij,i->nj", blocks, multipliers)
    if not np.allclose(np.einsum("nij,nj->i", blocks, nodal), target, rtol=1e-7, atol=1e-7):
        raise ValueError("Could not balance the offset load on the selected surface.")
    return nodes, nodal, end
