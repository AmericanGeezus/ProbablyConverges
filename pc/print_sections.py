"""Solver-side use of saved print configurations: element bins, sections, stress recovery."""

import numpy as np

from .layer_material import layer_stiffness
from .postprocess import tensor_from_voigt
from .print_configuration import (
    FRACTION_STEP,
    WALL_CORRECTION_LEVELS,
    bin_material_constants,
    print_settings_of,
    wall_correction_level,
)
from .print_shell import shell_classification, shell_fractions

LEVELS = int(round(1.0 / FRACTION_STEP))
ORTHO_ORDER = ("D1111", "D1122", "D2222", "D1133", "D2233", "D3333", "D1212", "D1313")


def printed_bodies(config, cell_instances, count):
    """(instance or None, layer snapshot, element mask, build direction) per printed body.

    Both single-body and assembly layer snapshots store the canonical
    `build_direction` unit vector pointing away from the print bed.
    """
    if cell_instances is not None:
        for instance, assignment in config.get("assembly_assignments", {}).items():
            layer = assignment.get("layer_orientation") or {}
            if layer.get("print_configuration"):
                yield int(instance), layer, cell_instances == int(instance), np.asarray(layer["build_direction"], float)
        return
    layer = config.get("layer_orientation") or {}
    if layer.get("print_configuration"):
        yield None, layer, np.ones(count, dtype=bool), np.asarray(layer["build_direction"], float)


def cavity_fill_targets(config):
    """Bodies whose enclosed cavities become infill cores: a set of instances, True (single body) or None."""
    assignments = config.get("assembly_assignments") or {}
    if assignments:
        chosen = set()
        for instance, assignment in assignments.items():
            record = (assignment.get("layer_orientation") or {}).get("print_configuration")
            settings = print_settings_of(record)
            if settings and settings.get("cavity", "infill") == "infill":
                chosen.add(int(instance))
        return chosen or None
    record = (config.get("layer_orientation") or {}).get("print_configuration")
    settings = print_settings_of(record)
    return True if settings and settings.get("cavity", "infill") == "infill" else None


def element_bins(
    points,
    cells,
    config,
    cell_instances,
    progress=lambda message: None,
    *,
    return_wall=False,
):
    """Classify shell fractions and optional bounded near-wall correction bins.

    Shell bins remain 0..LEVELS. Near-wall bins are separate so density, shell volume,
    and printed-stress recovery keep their original meaning. With `return_wall=True`,
    returns `(shell_bins, wall_bins_or_none, stats_by_instance)`.
    """
    bins = None
    wall_bins = None
    wall_stats = {}
    for instance, layer, mask, build in printed_bodies(config, cell_instances, len(cells)):
        if bins is None:
            bins = np.full(len(cells), -1, dtype=int)
        label = "part" if instance is None else f"body {instance}"
        progress(f"Locating perimeters, skins and infill · {label}")
        index = np.flatnonzero(mask)
        record = layer["print_configuration"]
        settings = print_settings_of(record)
        correction = (
            record.get("wall_correction")
            if (settings or {}).get("pattern") == "gyroid"
            else None
        )
        if correction:
            fractions, multipliers, stats = shell_classification(
                points,
                cells[index],
                build,
                record["derived"],
                correction,
            )
            if wall_bins is None:
                wall_bins = np.full(len(cells), WALL_CORRECTION_LEVELS - 1, dtype=int)
            wall_bins[index] = wall_correction_level(multipliers)
            wall_stats[instance] = stats
        else:
            fractions = shell_fractions(points, cells[index], build, record["derived"])
        bins[index] = np.clip(np.rint(fractions * LEVELS), 0, LEVELS).astype(int)
    if return_wall:
        return bins, wall_bins, wall_stats
    return bins


def write_print_sections(line, prefix, element_ids, bins, layer, orientation, wall_bins=None):
    """Write one material section per occupied shell/near-wall bin pair.

    There are at most `(LEVELS + 1) * WALL_CORRECTION_LEVELS` sections for a body.
    The correction scales only the core tensor; shell and skin stiffness stay dense.
    """
    if wall_bins is None:
        pairs = [(int(level), None) for level in np.unique(bins)]
    else:
        pairs = [tuple(map(int, pair)) for pair in np.unique(np.column_stack((bins, wall_bins)), axis=0)]
    for shell_level, wall_level in pairs:
        suffix = f"P{shell_level:02d}"
        if wall_level is not None:
            suffix += f"_W{wall_level}"
        name = f"{prefix}_{suffix}"
        ids = element_ids[(bins == shell_level) & ((wall_bins == wall_level) if wall_bins is not None else True)]
        line(f"*ELSET, ELSET={name}")
        for start in range(0, len(ids), 16):
            line(",".join(map(str, ids[start : start + 16])))
        values = bin_material_constants(
            layer["properties"], print_settings_of(layer["print_configuration"]), shell_level, wall_level
        )
        line(f"*MATERIAL, NAME={name}")
        line("*ELASTIC, TYPE=ORTHO")
        line(",".join(f"{values[key]:.12g}" for key in ORTHO_ORDER))
        line(f"{values['D2323']:.12g},293")
        line(f"*SOLID SECTION, ELSET={name}, MATERIAL={name}, ORIENTATION={orientation}")


def density_factors(config, bins, cell_instances):
    """Per-element mass relative to solid printed material (1 outside printed bodies)."""
    factors = np.ones(len(bins))
    for _, layer, mask, _ in printed_bodies(config, cell_instances, len(bins)):
        infill = layer["print_configuration"]["derived"]["infill_fraction"]
        shell = bins[mask] / LEVELS
        factors[mask] = shell + (1.0 - shell) * infill
    return factors


def material_density(config):
    """Base material density (kg/m3), or NaN when no material density is saved.

    The single-material solver path sources density through this scalar so the
    gravity linear form never carries a per-element array for uniform density.
    """
    value = (config.get("material") or {}).get("density_kg_m3", np.nan)
    return float(value) if value is not None else np.nan


def element_densities(config, count, cell_instances=None, print_bins=None):
    """Density (kg/m3) assigned to each element for gravity loads.

    This is the single authoritative owner of material density assignment and
    applicable print-density scaling: single-material studies use the config
    material density for every element; assembly studies map each instance's
    material density through ``cell_instances == int(instance)``; when
    ``print_bins`` is given the assigned density is scaled by
    ``density_factors(config, print_bins, cell_instances)`` (shell fraction +
    infill on printed bodies, 1.0 elsewhere). Missing or unassigned evidence
    stays NaN so callers detect it instead of inventing a mass.
    """
    density = np.full(count, material_density(config), dtype=float)
    assignments = config.get("assembly_assignments") or {}
    if assignments:
        if cell_instances is None:
            return np.full(count, np.nan, dtype=float)
        cell_instances = np.asarray(cell_instances)
        for instance, assignment in assignments.items():
            density[cell_instances == int(instance)] = material_density(assignment)
    if print_bins is not None:
        density = density * density_factors(config, print_bins, cell_instances)
    return density


def recover_printed_stress(stress_rows, strain_rows, bins, config, cell_instances):
    """Replace stresses in shell-bearing elements with perimeter/skin stress C_shell : strain.

    Shell and core share strain parallel to the printed surface, so the shell stress
    follows from the element strain and the full printed layer stiffness. Core-only
    elements keep their homogenized (smeared) stress. Rows are sorted DAT rows
    (element, point, xx, yy, zz, xy, xz, yz); strains carry tensor shear components.
    """
    stress_rows = stress_rows.copy()
    sample_bins = np.repeat(bins, 4)
    for _, layer, mask, build in printed_bodies(config, cell_instances, len(bins)):
        rows = np.flatnonzero(np.repeat(mask, 4) & (sample_bins > 0))
        if not len(rows):
            continue
        tensor = layer_stiffness(build, layer["properties"])
        sigma = np.einsum("ijkl,nkl->nij", tensor, tensor_from_voigt(strain_rows[rows, 2:]))
        stress_rows[rows, 2:] = np.column_stack(
            [sigma[:, 0, 0], sigma[:, 1, 1], sigma[:, 2, 2], sigma[:, 0, 1], sigma[:, 0, 2], sigma[:, 1, 2]]
        )
    return stress_rows


def print_summary(record, bins, volumes, filled=None, wall_stats=None):
    """Saved per-body evidence: settings, derived values and mesh/shell resolution.

    `filled` is the meshing report for this body's cavity cores, if any were filled.
    `wall_stats` contains runtime curvature/fallback evidence for the opt-in correction.
    """
    shell = bins / LEVELS
    edge = float(np.median(np.cbrt(6 * np.sqrt(2) * volumes)))
    thinnest = min(value for value in (record["derived"][key] for key in ("wall_mm", "top_mm", "bottom_mm")) if value > 0)
    summary = {
        **record,
        "shell_volume_fraction": float((shell * volumes).sum() / volumes.sum()),
        "core_only_element_fraction": float(np.mean(bins == 0)),
        "median_element_edge_mm": edge,
        "element_to_shell_ratio": edge / thinnest,
        "shell_resolution": "hollowed export" if filled else "element blend",
        **({"filled_core_volume_mm3": filled["core_volume_mm3"]} if filled else {}),
    }
    if record.get("wall_correction"):
        summary["wall_correction"] = {
            **record["wall_correction"],
            **(wall_stats or {}),
        }
    return summary


# Disclosure threshold from exploratory shell-placement comparisons, not an error bound.
SUGGEST_HOLLOW_BELOW = 0.6


def print_notes(label, summary):
    """Plain run notes for one printed body's shell resolution and wall correction."""
    notes = []
    cad = summary.get("cad_cavities")
    share = summary["shell_volume_fraction"]
    if summary["shell_resolution"] == "element blend" and share < SUGGEST_HOLLOW_BELOW:
        notes.append(
            f"{label}: dense outer walls and top/bottom skins occupy about {share:.0%} of the "
            "modeled volume; the rest is the infill region. Where a mesh element crosses that "
            "boundary, the model averages their stiffness across the element. This can affect "
            "predicted bending. If bending matters to your comparison, rerun with a finer mesh "
            "and check how much the movement changes."
        )
    if summary["shell_resolution"] == "hollowed export" and cad and not cad["matches_walls"]:
        wall = summary["derived"]["wall_mm"]
        notes.append(
            f"{label}: the hollowed export's wall is about {cad['wall_thickness_mm']:.2f} mm, "
            f"while the print settings give {wall:.2f} mm of perimeters. The exported wall sets "
            "where the infill core starts."
        )
    correction = summary.get("wall_correction")
    if correction:
        notes.append(
            f"{label}: experimental gyroid wall-support correction is enabled. The core is softened "
            f"to {correction['minimum_multiplier']:.3f}× near planar and concave perimeters and "
            f"returns to baseline over {correction['taper_depth_mm']:g} mm. This is an empirical "
            "calibration; convex walls retain more of the baseline stiffness."
        )
        fallback = correction.get("fallback_core_sample_fraction")
        if fallback:
            notes.append(
                f"{label}: curvature was unavailable for {fallback:.1%} of sampled core points near "
                "walls; baseline core stiffness was used for those points."
            )
    return notes
