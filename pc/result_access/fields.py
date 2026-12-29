"""One authoritative catalog of the saved per-surface-point result fields.

A worker ``result.json`` holds the display surface (``points``, ``triangles``,
``face_ids``), per-point fields such as ``displacement`` (vectors) and
``von_mises`` / ``strain`` (scalars), plus optional layer-indicator fields,
and a ``summary``. Fields are detected from the saved shape, not hardcoded,
so available fields always reflect what the result really contains.

``FIELD_CATALOG`` is the single home for each field's display label, unit,
representation, peak basis, coordinate frame, glossary term, and whether the
field can hold not-evaluated placeholder nodes. Every projection of a saved
result (summary, exterior, body peaks) derives its metadata from this catalog
so the labels and units cannot drift between endpoints.
"""

import math

FIELD_CATALOG = {
    "displacement": {
        "id": "displacement",
        "name": "displacement",
        "label": "Movement",
        "unit": "mm",
        "location": "surface_node",
        "peak_basis": "node",
        "coordinate_frame": "study",
        "glossary_term": "movement-field",
        "not_evaluated_possible": False,
    },
    "von_mises": {
        "id": "von_mises",
        "name": "von_mises",
        "label": "Material stress",
        "unit": "MPa",
        "location": "surface_node",
        "peak_basis": "integration point",
        "coordinate_frame": "invariant",
        "glossary_term": "material-stress",
        "not_evaluated_possible": False,
    },
    "strain": {
        "id": "strain",
        "name": "strain",
        "label": "Strain tensor norm",
        "unit": "mm/mm",
        "location": "surface_node",
        "peak_basis": "integration point",
        "coordinate_frame": "invariant",
        "glossary_term": "strain-norm",
        "not_evaluated_possible": False,
    },
    "layer_opening": {
        "id": "layer_opening",
        "name": "layer_opening",
        "label": "Layer opening",
        "unit": "MPa",
        "location": "surface_node",
        "peak_basis": "integration point",
        "coordinate_frame": "layer_frame",
        "glossary_term": "layer-opening",
        "not_evaluated_possible": True,
    },
    "layer_shear": {
        "id": "layer_shear",
        "name": "layer_shear",
        "label": "Layer shear",
        "unit": "MPa",
        "location": "surface_node",
        "peak_basis": "integration point",
        "coordinate_frame": "layer_frame",
        "glossary_term": "layer-shear",
        "not_evaluated_possible": True,
    },
    "layer_demand": {
        "id": "layer_demand",
        "name": "layer_demand",
        "label": "Layer demand",
        "unit": "%",
        "location": "surface_node",
        "peak_basis": "integration point",
        "coordinate_frame": "layer_frame",
        "glossary_term": "layer-demand",
        "not_evaluated_possible": True,
    },
    "yield_demand": {
        "id": "yield_demand",
        "name": "yield_demand",
        "label": "Yield onset",
        "unit": "%",
        "location": "surface_node",
        "peak_basis": "integration point",
        "coordinate_frame": "layer_frame",
        "glossary_term": "yield-onset",
        "not_evaluated_possible": True,
    },
    "plastic_strain": {
        "id": "plastic_strain",
        "name": "plastic_strain",
        "label": "Permanent strain",
        "unit": "%",
        "location": "surface_node",
        "peak_basis": "integration point",
        "coordinate_frame": "invariant",
        "glossary_term": "plasticity",
        "not_evaluated_possible": False,
    },
}

EXTERIOR_FIELD_NAMES = tuple(FIELD_CATALOG)
KNOWN_UNITS = {name: entry["unit"] for name, entry in FIELD_CATALOG.items()}

# Surface structure and metadata are not transferable fields.
_STRUCTURAL_KEYS = {"points", "triangles", "face_ids"}
_META_KEYS = {"summary", "config", "id", "schema_version", "coordinate_frame", "length_unit"}


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _field_kind(sample):
    if _is_number(sample):
        return "scalar"
    if isinstance(sample, list) and len(sample) == 3 and all(_is_number(x) for x in sample):
        return "vector"
    return None


def surface_bounds(points):
    """[xmin, ymin, zmin, xmax, ymax, zmax] over saved surface points."""
    bounds = [math.inf, math.inf, math.inf, -math.inf, -math.inf, -math.inf]
    for point in points:
        if not (
            isinstance(point, list)
            and len(point) == 3
            and all(_is_number(value) and math.isfinite(value) for value in point)
        ):
            raise ValueError("The saved result surface points are malformed")
        for axis, coordinate in enumerate(point):
            bounds[axis] = min(bounds[axis], coordinate)
            bounds[axis + 3] = max(bounds[axis + 3], coordinate)
    return bounds


def _unevaluated_indices(result, name, count):
    """Node positions holding layer placeholders rather than results, or None."""
    if not FIELD_CATALOG[name]["not_evaluated_possible"]:
        return None
    unevaluated = result.get("layer_not_evaluated")
    if not isinstance(unevaluated, list) or not unevaluated:
        return None
    return {
        index
        for index in unevaluated
        if isinstance(index, int) and not isinstance(index, bool) and 0 <= index < count
    }


def _field_range(result, name, kind, count):
    """[min, max] over evaluated values (vector magnitudes), or None.

    Per-body layer ranges in the saved summary are computed over evaluated
    nodes only, so their envelope is the run range whenever the body records
    report one; otherwise the saved exterior values are scanned directly. A
    field whose every node is unevaluated has no range at all: None, never a
    fabricated [0, 0].
    """
    summary = result.get("summary")
    summary = summary if isinstance(summary, dict) else {}
    body_ranges = []
    for body in (summary.get("assembly") or {}).get("instances", []):
        if not isinstance(body, dict):
            continue
        saved = (body.get("layer_ranges") or {}).get(name)
        if isinstance(saved, list) and len(saved) == 2 and all(_is_number(v) for v in saved):
            body_ranges.append(saved)
    if body_ranges:
        return [min(r[0] for r in body_ranges), max(r[1] for r in body_ranges)]
    unevaluated = _unevaluated_indices(result, name, count)
    low = high = None
    for position, value in enumerate(result[name]):
        if unevaluated is not None and position in unevaluated:
            continue
        magnitude = (
            math.sqrt(sum(component * component for component in value))
            if kind == "vector"
            else value
        )
        if not _is_number(magnitude) or not math.isfinite(magnitude):
            raise ValueError(f"The saved {name} field contains non-finite values")
        low = magnitude if low is None else min(low, magnitude)
        high = magnitude if high is None else max(high, magnitude)
    return None if low is None else [low, high]


def detect_fields(result):
    """List every saved per-point field with its catalog metadata; never values."""
    points = result.get("points")
    if not isinstance(points, list) or not points:
        return []
    count = len(points)
    fields = []
    for name, value in result.items():
        if name not in FIELD_CATALOG or name in _STRUCTURAL_KEYS or name in _META_KEYS:
            continue
        if not isinstance(value, list) or len(value) != count:
            continue
        kind = _field_kind(value[0]) if value else None
        if kind is None:
            continue
        catalog = FIELD_CATALOG[name]
        fields.append({
            "id": catalog["id"],
            "name": catalog["name"],
            "label": catalog["label"],
            "kind": kind,
            "unit": catalog["unit"],
            "location": catalog["location"],
            "coordinate_frame": catalog["coordinate_frame"],
            "glossary_term": catalog["glossary_term"],
            "range_kind": "magnitude" if kind == "vector" else "value",
            "not_evaluated_possible": catalog["not_evaluated_possible"],
            "range": _field_range(result, name, kind, count),
        })
    return fields


def summary_view(result):
    """Project the saved summary and available exterior fields; no arrays."""
    summary = result.get("summary")
    if not isinstance(summary, dict):
        raise ValueError("The saved result has no summary")
    points = result.get("points")
    triangles = result.get("triangles")
    if not isinstance(points, list) or not isinstance(triangles, list):
        raise ValueError("The saved result has no surface geometry")
    return {
        "schema_version": result.get("schema_version", 1),
        "coordinate_frame": result.get("coordinate_frame", "study"),
        "length_unit": result.get("length_unit", "mm"),
        "summary": summary,
        "exterior": {
            "point_count": len(points),
            "total_triangle_count": len(triangles),
            "bounds": surface_bounds(points) if points else None,
            "fields": detect_fields(result),
        },
    }
