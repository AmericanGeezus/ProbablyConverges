"""Select bounded views of the saved result exterior."""

import math

from ..geometry_math import point_triangle_distance_sq_scalar


def body_scope(summary, scope):
    assembly = summary.get("assembly") or {}
    bodies = assembly.get("instances", [])
    if scope == "printed":
        return {body["instance_id"] for body in bodies if body.get("layer_normal") is not None}
    if not bodies:
        return set()
    peak = max(bodies, key=lambda body: body["peak_von_mises_mpa"])["instance_id"]
    selected = {peak}
    for connection in assembly.get("connections", []):
        pair = {connection[key]["instance_id"] for key in ("primaryFaceRef", "secondaryFaceRef")}
        if connection["behavior"] == "bonded" and peak in pair:
            selected.update(pair)
    return selected


def body_peaks(result, faces_by_body):
    """Locate saved von Mises peaks, using exterior samples when needed."""
    summary = result.get("summary", {})
    reported = {
        body["instance_id"]: {
            "body": body["instance_id"], "point": body["peak_von_mises_at_mm"],
            "stress_mpa": body["peak_von_mises_mpa"], "basis": "integration point",
        }
        for body in (summary.get("assembly") or {}).get("instances", [])
        if body.get("peak_von_mises_at_mm") is not None
    }
    if faces_by_body and faces_by_body.keys() <= reported.keys():
        return sorted(reported.values(), key=lambda peak: peak["body"])
    if not faces_by_body and summary.get("max_stress_at_mm") is not None:
        return [{"body": 0, "point": summary["max_stress_at_mm"],
                 "stress_mpa": summary["max_von_mises_mpa"],
                 "basis": summary.get("stress_location_basis") or "reported peak"}]
    values = result.get("von_mises")
    if not values:
        return list(reported.values())
    ownership = {face: body for body, faces in faces_by_body.items() for face in faces}
    peaks = {}
    for face, triangle in zip(result["face_ids"], result["triangles"], strict=True):
        body = ownership.get(face) if faces_by_body else 0
        if body is None or body in reported:
            continue
        best = peaks.get(body)
        for node in triangle:
            if best is None or values[node] > values[best]:
                best = node
        peaks[body] = best
    for body, node in peaks.items():
        reported[body] = {"body": body, "point": result["points"][node],
                          "stress_mpa": values[node], "basis": "surface sample"}
    return sorted(reported.values(), key=lambda peak: peak["body"])


def sphere_filter(specs, radius, faces_by_body):
    if not specs or not math.isfinite(radius) or radius <= 0:
        raise ValueError("Choose hotspot bodies and a positive radius in mm.")
    sphere_by_face = {}
    centers = {}
    for spec in specs:
        body, *coordinates = spec.split(":")
        body, center = int(body), tuple(map(float, coordinates))
        if len(center) != 3 or not all(map(math.isfinite, center)) or body in centers:
            raise ValueError("Choose a distinct, finite hotspot center for each body.")
        centers[body] = center
        if faces_by_body and body not in faces_by_body or not faces_by_body and body != 0:
            raise ValueError("The hotspot body is absent from the saved model.")
        for face in faces_by_body.get(body, []):
            sphere_by_face[face] = center
    squared = radius * radius

    def intersects(points, triangle, face):
        center = sphere_by_face.get(face) if faces_by_body else centers.get(0)
        if center is None:
            return False
        first, second, third = (points[node] for node in triangle)
        distance = 0
        for axis, value in enumerate(center):
            a, b, c = first[axis], second[axis], third[axis]
            delta = max(min(a, b, c) - value, value - max(a, b, c), 0)
            distance += delta * delta
            if distance > squared:
                return False
        return triangle_distance_squared(center, (first, second, third)) <= squared

    return intersects


def hotspot_triangle_counts(result, peaks, radius, faces_by_body):
    if not peaks:
        return {}
    specs = [":".join(map(str, (peak["body"], *peak["point"]))) for peak in peaks]
    intersects = sphere_filter(specs, radius, faces_by_body)
    ownership = {face: body for body, faces in faces_by_body.items() for face in faces}
    counts = dict.fromkeys((peak["body"] for peak in peaks), 0)
    points = result["points"]
    for face, triangle in zip(result["face_ids"], result["triangles"], strict=True):
        body = ownership.get(face) if faces_by_body else 0
        if body in counts and intersects(points, triangle, face):
            counts[body] += 1
    return counts


def triangle_distance_squared(point, vertices):
    return point_triangle_distance_sq_scalar(
        point, vertices[0], vertices[1], vertices[2]
    )
