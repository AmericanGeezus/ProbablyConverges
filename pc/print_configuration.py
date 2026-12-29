"""Homogenized print configuration: perimeter/skin shell and infill core stiffness.

Perimeters and top/bottom skins use the body's printed layer card unchanged. The
infill core is a homogenized transversely isotropic stiffness in the same layer frame,
scaled from that card by pattern and density. Elements are blended between the two
by their shell volume fraction (iso-strain, Voigt mixing). No toolpath geometry or
extra mesh elements are created.

The opt-in gyroid near-wall correction is an empirical wall-support calibration. It
softens only the core contribution near planar and concave perimeters, with a smooth
transition to the baseline stiffness on convex walls and into the core.
"""

from typing import Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .layer_material import layer_compliance, ortho_constants

PRINT_CONFIGURATION_MODEL = "homogenized-shell-core-v2"
FRACTION_STEP = 0.1
WALL_CORRECTION_MODEL = "gyroid-near-wall-v1"
WALL_CORRECTION_MIN_MULTIPLIER = 0.482
WALL_CORRECTION_TAPER_MM = 4.0
WALL_CORRECTION_LEVELS = 4

# Gyroid: whole-tensor knockdown k = coefficient * rho**exponent applied to the printed
# layer stiffness, which keeps its Poisson ratios and anisotropy. Grid: vertical walls
# in two families, stretch-dominated; values follow from the wall geometry below.
PATTERNS = {
    "gyroid": {
        "label": "Gyroid",
        "coefficient": 1.0,
        "exponent": 1.6,
        "basis": "assumed",
        "assumptions": (
            "Gyroid infill is treated as a near-isotropic sheet lattice whose stiffness "
            "scales as density^1.6 times the printed layer stiffness (a sheet-TPMS scaling "
            "estimate between stretch- and bending-dominated behaviour). In-plane pattern "
            "rotation is ignored."
        ),
    },
    "grid": {
        "label": "Grid",
        "basis": "derived",
        "assumptions": (
            "Grid infill is two families of vertical walls carrying load by stretching. "
            "Through-layer modulus = density x printed through-layer modulus; in-plane "
            "modulus = density/3 x printed in-plane modulus (wall stiffness averaged over "
            "in-plane directions, in-plane Poisson ratio 1/3); through-layer shear = "
            "density/2 x printed through-layer shear modulus. Wall bending, nodes and "
            "in-plane pattern rotation are ignored. The wall model is meant for ordinary "
            "infill densities; it does not approach a solid part near 100%."
        ),
    },
}


class PrintConfiguration(BaseModel):
    """Slicer settings for one printed body, entered with its print-bed face."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    wall_count: int = Field(ge=1, le=20, strict=True)
    line_width_mm: float = Field(gt=0.05, le=3)
    top_layers: int = Field(ge=0, le=100, strict=True)
    bottom_layers: int = Field(ge=0, le=100, strict=True)
    layer_height_mm: float = Field(gt=0.01, le=2)
    infill_percent: float = Field(ge=5, le=100)
    pattern: Literal["gyroid", "grid"]
    # A hollowed export's enclosed cavity is infill unless it is a designed void.
    cavity: Literal["infill", "empty"] = "infill"
    # Experimental empirical calibration for gyroid wall support. Missing in older
    # drafts means off; it is never inferred from geometry or mesh settings.
    near_wall_correction: bool = False

    @model_validator(mode="after")
    def gyroid_only_correction(self):
        if self.near_wall_correction and self.pattern != "gyroid":
            raise ValueError("The near-wall stiffness correction is available for gyroid only.")
        return self


def _as_dict(config):
    return config.model_dump() if hasattr(config, "model_dump") else dict(config)


def print_settings_of(record):
    """Return editable settings from either a bare or evidence-wrapped record."""
    if record is None:
        return None
    if hasattr(record, "model_dump"):
        record = record.model_dump()
    elif not isinstance(record, dict):
        record = dict(record)
    if "settings" in record:
        settings = record["settings"]
        return settings if isinstance(settings, dict) else None
    return record


def shell_thickness(config):
    """Wall, top-skin and bottom-skin thicknesses in mm."""
    config = _as_dict(config)
    return {
        "wall_mm": config["wall_count"] * config["line_width_mm"],
        "top_mm": config["top_layers"] * config["layer_height_mm"],
        "bottom_mm": config["bottom_layers"] * config["layer_height_mm"],
    }


def shell_stiffness(properties):
    """Printed layer stiffness (6x6 Voigt, layer frame, MPa) used for walls and skins."""
    return np.linalg.inv(layer_compliance(properties))


def core_stiffness(properties, config):
    """Homogenized infill stiffness (6x6 Voigt, layer frame, MPa)."""
    config = _as_dict(config)
    rho = config["infill_percent"] / 100.0
    pattern = config["pattern"]
    if pattern == "gyroid":
        spec = PATTERNS["gyroid"]
        return spec["coefficient"] * rho ** spec["exponent"] * shell_stiffness(properties)
    if pattern == "grid":
        core = {
            "e_in_plane_mpa": rho * properties["e_in_plane_mpa"] / 3.0,
            "e_through_mpa": rho * properties["e_through_mpa"],
            "nu_in_plane": 1.0 / 3.0,
            "nu_in_through": properties["nu_in_through"] / 3.0,
            "g_in_through_mpa": rho * properties["g_in_through_mpa"] / 2.0,
        }
        # nu_in_through is scaled with the in-plane modulus so the through-layer
        # contraction under vertical load (nu31 = nu13 * E3 / E1) stays the wall's own.
        return np.linalg.inv(layer_compliance(core))
    raise ValueError(f"Unsupported infill pattern: {pattern}")


def wall_correction_multiplier(level):
    """Core multiplier for a bounded near-wall correction bin.

    Level 0 is full softening at the inner perimeter; the last level is the baseline
    core stiffness. Intermediate levels are linear interpolation of the trial ramp.
    """
    level = int(np.clip(int(level), 0, WALL_CORRECTION_LEVELS - 1))
    fraction = level / (WALL_CORRECTION_LEVELS - 1)
    return WALL_CORRECTION_MIN_MULTIPLIER + (1.0 - WALL_CORRECTION_MIN_MULTIPLIER) * fraction


def wall_correction_level(multiplier):
    """Quantize a continuous core multiplier to the bounded correction bins."""
    multiplier = np.asarray(multiplier, dtype=float)
    fraction = np.clip(
        (multiplier - WALL_CORRECTION_MIN_MULTIPLIER)
        / (1.0 - WALL_CORRECTION_MIN_MULTIPLIER),
        0.0,
        1.0,
    )
    return np.rint(fraction * (WALL_CORRECTION_LEVELS - 1)).astype(int)


def blended_stiffness(shell, core, fraction):
    """Iso-strain (Voigt) blend for an element with the given shell volume fraction."""
    return fraction * shell + (1.0 - fraction) * core


def fraction_bins(fractions, step=FRACTION_STEP):
    """Quantize shell fractions to the saved bin levels (0, step, ..., 1)."""
    levels = int(round(1.0 / step))
    return np.clip(np.rint(np.asarray(fractions) * levels), 0, levels).astype(int)


def bin_constants(properties, config, step=FRACTION_STEP):
    """CalculiX ORTHO constants for each baseline shell-fraction bin."""
    shell = shell_stiffness(properties)
    core = core_stiffness(properties, config)
    levels = int(round(1.0 / step))
    return {
        index: ortho_constants(blended_stiffness(shell, core, index / levels))
        for index in range(levels + 1)
    }


def bin_material_constants(properties, config, shell_level, wall_level=None):
    """ORTHO constants for one shell/near-wall material bin.

    The correction scales only the core tensor. The shell tensor, shell fraction,
    density, and entered infill percentage are unchanged.
    """
    shell_level = int(np.clip(int(shell_level), 0, int(round(1.0 / FRACTION_STEP))))
    shell = shell_stiffness(properties)
    core = core_stiffness(properties, config)
    settings = _as_dict(config)
    if (
        wall_level is not None
        and settings.get("near_wall_correction")
        and settings.get("pattern") == "gyroid"
    ):
        core = core * wall_correction_multiplier(wall_level)
    return ortho_constants(
        blended_stiffness(shell, core, shell_level / int(round(1.0 / FRACTION_STEP)))
    )


def configuration_record(properties, config, cad_cavities=None):
    """Snapshot saved with a run: inputs, derived values, basis and assumptions.

    `cad_cavities` is the preview's description of the body's enclosed cavities
    (hollowed export), recorded with its measured wall thickness.
    """
    config = _as_dict(PrintConfiguration.model_validate(_as_dict(config)))
    spec = PATTERNS[config["pattern"]]
    core = core_stiffness(properties, config)
    compliance = np.linalg.inv(core)
    correction = None
    if config["near_wall_correction"]:
        correction = {
            "model": WALL_CORRECTION_MODEL,
            "enabled": True,
            "minimum_multiplier": WALL_CORRECTION_MIN_MULTIPLIER,
            "taper_depth_mm": WALL_CORRECTION_TAPER_MM,
            "bins": WALL_CORRECTION_LEVELS,
            "curvature_source": "signed in-plane mesh-normal neighborhood",
            "basis": "empirical calibration for wall support",
        }
    cad = None
    if cad_cavities:
        measured = cad_cavities["wall_thickness_mm"]
        wall = config["wall_count"] * config["line_width_mm"]
        cad = {
            "wall_thickness_mm": measured,
            "cavity_volume_mm3": sum(entry["volume_mm3"] for entry in cad_cavities["cavities"]),
            "cavities": len(cad_cavities["cavities"]),
            # A uniform CAD shell is compared with perimeters; skins are classified separately.
            "matches_walls": abs(measured - wall) <= config["line_width_mm"],
        }
    assumptions = (
        "Perimeters and top/bottom skins use the printed layer card. "
        + spec["assumptions"]
        + " Elements are blended by shell volume fraction assuming equal strain in "
        "shell and core; elements much larger than the shell thickness spread its "
        "stiffness inward, which tends to underestimate bending stiffness."
    )
    value_basis = {
        "settings": "user",
        "shell": "borrowed",
        "core": spec["basis"],
        "mixing": "assumed",
    }
    if correction:
        assumptions += (
            " Experimental gyroid wall-support correction: the core tensor is multiplied by "
            f"{WALL_CORRECTION_MIN_MULTIPLIER} at the inner perimeter and ramps to 1 over "
            f"{WALL_CORRECTION_TAPER_MM} mm. Planar and concave walls receive full correction; "
            "convex curvature reduces it smoothly. This is an empirical calibration, not a "
            "toolpath or contact model."
        )
        value_basis["wall_correction"] = "empirical calibration for wall support"
    return {
        "model": PRINT_CONFIGURATION_MODEL,
        "settings": config,
        "cad_cavities": cad,
        **({"wall_correction": correction} if correction else {}),
        "derived": {
            **shell_thickness(config),
            "infill_fraction": config["infill_percent"] / 100.0,
            "core_e_in_plane_mpa": float(1.0 / compliance[0, 0]),
            "core_e_through_mpa": float(1.0 / compliance[2, 2]),
            "core_g_in_through_mpa": float(1.0 / compliance[4, 4]),
            "fraction_step": FRACTION_STEP,
        },
        "value_basis": value_basis,
        "assumptions": assumptions,
    }
