"""Post-run interpretation checks; never change loads or solver acceptance."""

import math

import numpy as np

from .print_sections import element_densities
from .structural_setup import study_up_or_legacy
from .units import GRAVITY_M_S2


def self_weight_check(config, volumes, loads, *, cell_instances=None, density_scale=None, print_bins=None):
    """Estimate weight from the same element densities used for gravity.

    Element densities come from the single shared owner
    (pc.print_sections.element_densities) so the reported self-weight cannot
    diverge from the gravity loads applied by either solver. Missing evidence
    (no saved density, an unassigned assembly element, or a missing
    ``cell_instances`` map for an assembly) and non-finite or negative density
    are reported as ``None`` rather than crashing or inventing a mass.

    The force ratio is an attention cue, not a predicted change in stress.
    Opposing applied forces do not cancel; torque is not converted to force.
    """
    density = element_densities(config, len(volumes), cell_instances=cell_instances, print_bins=print_bins)
    if density_scale is not None:
        density = density * density_scale
    if not np.all(np.isfinite(density)) or np.any(density < 0):
        return None
    weight = float(np.dot(density, volumes) * 1e-9 * GRAVITY_M_S2)
    if not math.isfinite(weight) or weight <= 0:
        return None
    forces = [np.asarray(entry.get("resultant_n", [0, 0, 0]), dtype=float)
              for entry in loads if not entry.get("moment_nmm")]
    force = sum(float(np.linalg.norm(vector)) for vector in forces)
    ratio = weight / force if force > 0 else None
    included = bool(config.get("self_weight"))
    up = np.asarray(study_up_or_legacy(config), dtype=float)
    cosine = (sum(abs(float(np.dot(vector, up))) for vector in forces)
              / (force * float(np.linalg.norm(up)))) if force > 0 and np.linalg.norm(up) > 0 else None
    transverse = cosine is not None and cosine < 0.7
    bin_index = sum(ratio >= threshold for threshold in (0.01, 0.1, 0.25, 0.5, 1)) if ratio is not None else None
    escalated = not included and transverse and bin_index is not None and bin_index < 4
    if escalated:
        bin_index += 1
    if not included and bin_index == 0:
        return None
    severity = "info" if included or bin_index is None or bin_index < 2 else "high" if bin_index >= 4 else "warn"
    tier = "included" if included else "uncompared" if bin_index is None else (
        "hidden", "small", "consider", "substantial", "large", "dominant")[bin_index]
    def number(value):
        if value == 0:
            return "0"
        if 0 < value < 0.01:
            return "<0.01"
        if -0.01 < value < 0:
            return ">-0.01"
        formatted = f"{value:,.2f}".rstrip("0").rstrip(".")
        return "0" if formatted in ("-0", "") else formatted
    assignments = config.get("assembly_assignments", {})
    layers = [a.get("layer_orientation") for a in assignments.values()] if assignments else [config.get("layer_orientation")]
    configured = (density_scale is not None or print_bins is not None) and all(
        layer and layer.get("print_configuration") for layer in layers
    )
    density_basis = "shell fraction + infill" if configured else "bulk-density upper bound"
    message = f"Self-weight {'included' if included else 'omitted'}: approximately {number(weight)} N ({density_basis})"
    if ratio is not None:
        message += f", equivalent to {number(100 * ratio)}% of the applied force magnitude."
    else:
        message += ". No applied force magnitude is available for a percentage comparison; torque is not a force."
    if escalated:
        message += " Gravity acts across the applied load direction, so this check is shown one level more prominently."
    if not included:
        if tier == "dominant":
            message += " This weight estimate equals or exceeds the applied force. Include self-weight when evaluating the part under gravity."
        elif tier == "large":
            message += " Include self-weight when evaluating the part under gravity."
        elif tier == "substantial":
            message += " This weight estimate is substantial. Compare a run with self-weight included."
        elif tier == "consider":
            message += " Include self-weight to check its effect."
    return {"id": "self-weight", "category": "model-assumptions", "severity": severity,
            "title": "Self-weight included" if included else "Self-weight omitted",
            "tier": tier, "message": message, "weight_n": weight,
            "applied_force_magnitude_n": force, "ratio": ratio, "included": included,
            "density_basis": density_basis, "gravity_absolute_cosine": cosine,
            "transverse": transverse, "escalated": escalated}


def record_model_check(summary, check):
    summary["notes"][:] = [note for note in summary["notes"] if not (
        note.startswith("Self-weight") or note == "The part's own weight is omitted.")]
    if check is None:
        return
    summary.setdefault("model_checks", []).append(check)
    summary["notes"].append(check["message"])
    if check["severity"] != "info":
        summary["warnings"].append(check["message"])
