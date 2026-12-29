"""Single owner for solver/feature compatibility rules.

Rules live in ``web/contracts/solver-compatibility.json`` and are evaluated
here and in ``web/workspace/solver-compatibility.js`` with identical
semantics. Hardware/executable availability (``available`` in
``/api/capabilities``) is a separate concern owned by ``pc/calculix.py``;
this module only answers whether a setup's features fit a named solver.
Geometry-dependent checks stay with the server/geometry validators.
"""

import json
from pathlib import Path

CONTRACT_PATH = (
    Path(__file__).resolve().parent.parent / "web" / "contracts" / "solver-compatibility.json"
)

_FEATURE_IDS = (
    "assembly",
    "assembly_contact",
    "assembly_fasteners",
    "unfastened_assembly_contact",
    "screw_mount",
    "offset_load",
    "elastic_supports",
    "point_restraints",
    "pinned_hole_faces",
    "sliding_plane_faces",
    "rigid_stops",
    "prescribed_displacements",
    "interference_fits",
    "torque",
    "large_deflection",
    "plasticity",
    "assembly_plasticity",
    "layer_orientation",
    "print_configuration",
    "assembly_print_plasticity",
)


def _load_contract():
    with CONTRACT_PATH.open(encoding="utf-8") as stream:
        return json.load(stream)


_CONTRACT = _load_contract()


def compatibility_payload():
    """The full contract as served by ``/api/capabilities``."""
    return _CONTRACT


def solver_supports(solver_id):
    """Advertised ``supports`` metadata for one solver (``[]`` if unknown)."""
    solver = _CONTRACT.get("solvers", {}).get(solver_id) or {}
    return list(solver.get("supports", []))


def solver_supports_feature(solver_id, feature_id, rules=None):
    """Whether ``solver_id`` supports ``feature_id`` on its own.

    Derived from the contract's per-feature ``supported_solvers``. A feature
    that is only restricted in combination (e.g. ``torque`` with large
    deflection) is still supported on its own.
    """
    contract = rules if isinstance(rules, dict) and "features" in rules else _CONTRACT
    feature = (contract.get("features") or {}).get(feature_id)
    if not feature:
        return False
    return solver_id in (feature.get("supported_solvers") or [])


def _as_dict(value):
    if value is None:
        return {}
    if hasattr(value, "model_dump"):
        return value.model_dump()
    if isinstance(value, dict):
        return value
    return {}


def _truthy(value):
    return bool(value)


def _print_configuration_of(record):
    record = _as_dict(record)
    if _truthy(record.get("print_configuration")):
        return True
    layer = _as_dict(record.get("layer_orientation"))
    return _truthy(layer.get("print_configuration"))


def extract_compatibility_features(setup_or_config):
    """Active feature flags from a Pydantic setup, canonical dict, browser
    physical record, or prepared/flat solver config."""
    data = _as_dict(setup_or_config)
    features = {feature_id: False for feature_id in _FEATURE_IDS}
    if not data:
        return features

    analysis = _as_dict(data.get("analysis"))
    large = analysis.get("large_deflection", data.get("large_deflection"))
    features["large_deflection"] = _truthy(large)
    plasticity = analysis.get("plasticity", data.get("plasticity"))
    features["plasticity"] = _truthy(plasticity)

    # Supports: canonical ``supports`` entries and/or prepared flat fields.
    supports = data.get("supports") or []
    elastic = _truthy(data.get("elastic_supports"))
    pinned = _truthy(data.get("pinned_hole_faces"))
    sliding = _truthy(data.get("sliding_plane_faces"))
    rigid_stop = _truthy(data.get("rigid_stops"))
    for entry in supports:
        entry = _as_dict(entry)
        kind = entry.get("kind")
        faces = entry.get("faces") or []
        if kind == "elastic":
            elastic = True
        elif kind == "rigid_stop":
            rigid_stop = True
        elif kind == "pinned_hole":
            pinned = pinned or _truthy(faces)
        elif kind == "sliding_plane":
            sliding = sliding or _truthy(faces)
    features["elastic_supports"] = elastic
    features["pinned_hole_faces"] = pinned
    features["sliding_plane_faces"] = sliding
    features["rigid_stops"] = rigid_stop
    features["prescribed_displacements"] = any(
        _as_dict(entry).get("enabled", True)
        for entry in (data.get("prescribed_displacements") or [])
    )
    features["interference_fits"] = any(
        _as_dict(entry).get("enabled", True)
        for entry in (data.get("interference_fits") or [])
    )

    features["point_restraints"] = _truthy(data.get("point_restraints"))
    features["screw_mount"] = _truthy(data.get("screw_mount"))

    # Loads: canonical loads, prepared surface_loads, browser primary +
    # additional loads, or a flat prepared offset_load / load_kind.
    offset = _truthy(data.get("offset_load"))
    torque = data.get("load_kind") == "torque"
    load_groups = []
    for key in ("loads", "surface_loads", "additional_loads"):
        group = data.get(key)
        if isinstance(group, list):
            load_groups.append(group)
    for group in load_groups:
        for entry in group:
            entry = _as_dict(entry)
            if _truthy(entry.get("offset_load")):
                offset = True
            if entry.get("kind") == "torque":
                torque = True
    features["offset_load"] = offset
    features["torque"] = torque

    assignments = data.get("assembly_assignments") or {}
    if hasattr(assignments, "items"):
        assignment_items = list(assignments.items())
    elif isinstance(assignments, list):
        assignment_items = [(str(i), entry) for i, entry in enumerate(assignments)]
    else:
        assignment_items = []
    connections = data.get("connections") or []
    features["assembly"] = bool(assignment_items) or _truthy(connections)
    features["assembly_contact"] = any(
        _as_dict(entry).get("behavior") == "contact" for entry in connections
    )
    features["assembly_fasteners"] = any(
        _truthy(_as_dict(entry).get("fasteners")) for entry in connections
    )
    features["unfastened_assembly_contact"] = any(
        _as_dict(entry).get("behavior") == "contact"
        and (
            not any(
                _as_dict(fastener).get("receiver_role", "threaded_hole") == "threaded_hole"
                for fastener in (_as_dict(entry).get("fasteners") or ())
            )
            or (_as_dict(_as_dict(_as_dict(entry).get("parameters")).get("fit")).get("gap_mm") or 0) < 0
        )
        for entry in connections
    )

    assembly_plasticity = False
    print_configuration = False
    assembly_print_plasticity = False
    for _, assignment in assignment_items:
        assignment = _as_dict(assignment)
        body_plasticity = _truthy(assignment.get("plasticity"))
        body_print = _print_configuration_of(assignment)
        assembly_plasticity = assembly_plasticity or body_plasticity
        print_configuration = print_configuration or body_print
        assembly_print_plasticity = assembly_print_plasticity or (body_plasticity and body_print)
    features["assembly_plasticity"] = assembly_plasticity
    features["assembly_print_plasticity"] = assembly_print_plasticity

    layer = data.get("layer_orientation")
    features["layer_orientation"] = _truthy(layer)
    if _truthy(layer) and _print_configuration_of({"layer_orientation": layer}):
        print_configuration = True
    if _truthy(data.get("print_configuration")):
        print_configuration = True
    features["print_configuration"] = print_configuration
    return features


def _solver_id(data, solver_id):
    if solver_id:
        return solver_id
    return _as_dict(data).get("solver") or "skfem-static"


def _allowed_solvers(contract, rule):
    if isinstance(rule.get("solvers"), list):
        return rule["solvers"]
    feature = (contract.get("features") or {}).get(rule.get("feature")) or {}
    supported = feature.get("supported_solvers")
    if isinstance(supported, list) and supported:
        return supported
    return [rule["solver"]] if rule.get("solver") else []


def solver_compatibility_issues(setup_or_config, solver_id=None, *, rule_ids=None, features=None, rules=None):
    """Structured issues: ``[{"id": rule_id, "message": str}, ...]``.

    Identical messages from distinct rules (e.g. pinned hole + sliding plane
    faces) are collapsed to the first rule, matching the historical single message.
    """
    contract = rules if isinstance(rules, dict) and "rules" in rules else _CONTRACT
    data = _as_dict(setup_or_config)
    resolved_solver = _solver_id(data, solver_id)
    active = features if features is not None else extract_compatibility_features(data)
    issues = []
    seen_messages = set()
    for rule in contract.get("rules", []):
        rule_id = rule.get("id")
        if rule_ids is not None and rule_id not in rule_ids:
            continue
        rule_type = rule.get("type")
        triggered = False
        if rule_type == "requires_solver":
            triggered = bool(active.get(rule.get("feature"))) and resolved_solver not in _allowed_solvers(contract, rule)
        elif rule_type == "requires_solver_small_deformation":
            triggered = bool(active.get(rule.get("feature"))) and (
                resolved_solver not in _allowed_solvers(contract, rule) or bool(active.get("large_deflection"))
            )
        elif rule_type == "incompatible":
            triggered = all(active.get(feature) for feature in rule.get("features", []))
        if not triggered:
            continue
        message = rule.get("message", "")
        if message in seen_messages:
            continue
        seen_messages.add(message)
        issues.append({"id": rule_id, "message": message})
    return issues


def validate_solver_compatibility(setup_or_config, solver_id=None):
    """Raise ``ValueError`` with the first actionable issue, if any."""
    issues = solver_compatibility_issues(setup_or_config, solver_id)
    if issues:
        raise ValueError(issues[0]["message"])
    return setup_or_config
