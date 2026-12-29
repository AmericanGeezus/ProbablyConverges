"""Return the complete connected exterior and one field within a display budget."""

import math

from .fields import EXTERIOR_FIELD_NAMES, FIELD_CATALOG, KNOWN_UNITS, surface_bounds
from .section import SectionClip

SUPPORTED_FIELDS = EXTERIOR_FIELD_NAMES
DEFAULT_TRIANGLE_BUDGET = 400_000
MAX_TRIANGLES = 1_000_000


class ExteriorBudgetExceeded(ValueError):
    """The full surface would exceed the requested triangle budget."""


NOT_EVALUATED_FIELDS = {
    name for name, entry in FIELD_CATALOG.items() if entry["not_evaluated_possible"]
}


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _validate_surface(points, triangles, face_ids, *, include_geometry):
    if not isinstance(points, list) or not points:
        raise ValueError("The saved result has no surface points")
    if not isinstance(triangles, list) or not triangles or not isinstance(face_ids, list):
        raise ValueError("The saved result has no surface triangles")
    if len(triangles) != len(face_ids):
        raise ValueError("The saved result surface is inconsistent (triangle/face mismatch)")
    return surface_bounds(points) if include_geometry else None


def _full_range(values):
    """[min, max] over all saved surface values; magnitude for vector fields."""
    low = high = None
    for value in values:
        if isinstance(value, list):
            magnitude = math.sqrt(sum(component * component for component in value))
        else:
            magnitude = value
        if not _is_number(magnitude) or not math.isfinite(magnitude):
            raise ValueError("The saved result contains non-finite values")
        low = magnitude if low is None else min(low, magnitude)
        high = magnitude if high is None else max(high, magnitude)
    if low is None:
        raise ValueError("The saved result field is empty")
    return [low, high]


def check_exterior_budget(triangle_count, max_triangles):
    if max_triangles is not None and triangle_count > max_triangles:
        raise ExteriorBudgetExceeded(
            f"The full exterior needs {triangle_count:,} triangles. "
            f"The display budget is {max_triangles:,}."
        )


def _surface_projection(result, max_triangles, include_geometry, face_filter=None, planes=(), region_filter=None):
    if max_triangles is not None:
        if isinstance(max_triangles, bool) or not isinstance(max_triangles, int):
            raise ValueError("max_triangles must be an integer")
        if not 1 <= max_triangles <= MAX_TRIANGLES:
            raise ValueError(f"max_triangles must be between 1 and {MAX_TRIANGLES}")
    points = result.get("points")
    triangles = result.get("triangles")
    face_ids = result.get("face_ids")
    scoped = face_filter is not None or bool(planes) or region_filter is not None
    if not scoped and isinstance(triangles, list):
        check_exterior_budget(len(triangles), max_triangles)
    bounds = _validate_surface(points, triangles, face_ids, include_geometry=include_geometry and not scoped)
    clip = SectionClip(points, planes) if planes else None
    remap = {}
    out_triangles = []
    out_faces = []
    count = 0
    for triangle, face in zip(triangles, face_ids, strict=True):
        if face_filter is not None and face not in face_filter:
            continue
        if not isinstance(triangle, list) or len(triangle) != 3:
            raise ValueError("The saved result surface triangles are malformed")
        for index in triangle:
            if isinstance(index, bool) or not isinstance(index, int) or not 0 <= index < len(points):
                raise ValueError("The saved result surface triangles are malformed")
        if region_filter is not None and not region_filter(points, triangle, face):
            continue
        for visible in clip.triangles(triangle) if clip else (triangle,):
            count += 1
            if max_triangles is not None and count > max_triangles:
                raise ExteriorBudgetExceeded(
                    f"This subsection exceeds the {max_triangles:,}-triangle budget. "
                    "Increase the budget or choose a smaller subsection."
                )
            for index in visible:
                if index not in remap:
                    remap[index] = len(remap)
            if include_geometry:
                out_triangles.append([remap[index] for index in visible])
                if scoped:
                    out_faces.append(face)
    if not count:
        raise ExteriorBudgetExceeded("No exterior triangles fall in this subsection. Choose another region.")
    out_points = [clip.point(index) if clip else points[index] for index in remap] if include_geometry else []
    if include_geometry and scoped:
        bounds = surface_bounds(out_points)
    geometry = (
        {
            "points": out_points,
            "triangles": out_triangles,
            "face_ids": out_faces if scoped else face_ids,
            "bounds": bounds,
        }
        if include_geometry else {}
    )
    return remap.keys(), geometry, count, clip


def applied_supports_view(result, max_triangles, **scope):
    """Return the solver exterior for the applied fixed support view."""
    support = result.get("summary", {}).get("applied_fixed_supports")
    if not support or not support["face_ids"]:
        raise ValueError("This run has no recorded applied fixed supports.")
    _, geometry, _, _ = _surface_projection(result, max_triangles, True, **scope)
    return geometry


def exterior_view(result, field, max_triangles, *, include_geometry=True, **scope):
    """Return the complete exterior and compactly remap its saved field values."""
    if field not in SUPPORTED_FIELDS:
        raise ValueError(f"Unsupported result field: {field}")
    source_nodes, geometry, triangle_count, clip = _surface_projection(
        result, max_triangles, include_geometry, **scope,
    )
    points = result["points"]
    values = result.get(field)
    if not isinstance(values, list) or len(values) != len(points):
        raise ValueError(f"The saved result has no usable {field} field")
    kind = None
    for sample in values:
        sample_kind = (
            "vector" if isinstance(sample, list) else "scalar" if _is_number(sample) else None
        )
        if sample_kind is None or (
            sample_kind == "vector" and (len(sample) != 3 or not all(_is_number(v) for v in sample))
        ):
            raise ValueError(f"The saved {field} field is malformed")
        if kind is None:
            kind = sample_kind
        elif kind != sample_kind:
            raise ValueError(f"The saved {field} field mixes scalars and vectors")
    summary = result.get("summary")
    if not isinstance(summary, dict):
        raise ValueError("The saved result has no summary")

    displacement = result.get("displacement")
    # Bodies without perimeter/skin elements record no layer range.
    body_ranges = {
        str(body["instance_id"]): body["layer_ranges"][field]
        for body in (summary.get("assembly") or {}).get("instances", [])
        if (body.get("layer_ranges") or {}).get(field) is not None
    }
    # Layer/yield values at infill-only nodes are placeholders, not results.
    unevaluated = None
    if field in NOT_EVALUATED_FIELDS and result.get("layer_not_evaluated"):
        unevaluated = [0.0] * len(points)
        for index in result["layer_not_evaluated"]:
            unevaluated[index] = 1.0
    evaluated = values if unevaluated is None else [v for v, u in zip(values, unevaluated) if not u]
    catalog = FIELD_CATALOG[field]
    payload = {
        "field": field,
        "label": catalog["label"],
        "value_kind": kind,
        "units": KNOWN_UNITS.get(field),
        "location": catalog["location"],
        "coordinate_frame": catalog["coordinate_frame"],
        "glossary_term": catalog["glossary_term"],
        "values": [clip.sample(values, index) if clip else values[index] for index in source_nodes],
        "range": (
            [min(r[0] for r in body_ranges.values()), max(r[1] for r in body_ranges.values())]
            if body_ranges else _full_range(evaluated) if evaluated else [0.0, 0.0]
        ),
        "range_kind": "magnitude" if kind == "vector" else "value",
        "total_triangle_count": triangle_count,
        **geometry,
    }
    if body_ranges:
        payload["instance_ranges"] = body_ranges
    if unevaluated is not None:
        # Positions in `values`; a clipped sample counts if any contributing node is unevaluated.
        payload["not_evaluated"] = [
            position for position, index in enumerate(source_nodes)
            if (clip.sample(unevaluated, index) if clip else unevaluated[index]) > 0
        ]
    if include_geometry and field != "displacement" and isinstance(displacement, list) and len(displacement) == len(points):
        payload["displacement"] = [clip.sample(displacement, index) if clip else displacement[index] for index in source_nodes]
    return payload
