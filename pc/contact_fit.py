"""A user-entered fit and its signed normal gap in the solver's units.

The authoritative unit factors and planar/cylindrical fit conventions live in
``web/contracts/contact-fit.json`` and are read identically by
``web/workspace/contact-fit.js``. Positive values leave clearance; negative
values specify interference; ``total`` and ``diametral`` conventions divide by
two to yield the solver's per-side / radial normal gap in millimetres.
"""

from __future__ import annotations

import json
from math import isclose, isfinite
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

CONTRACT_PATH = (
    Path(__file__).resolve().parent.parent / "web" / "contracts" / "contact-fit.json"
)

with CONTRACT_PATH.open(encoding="utf-8") as _contract_file:
    FIT_CONTRACT: dict = json.load(_contract_file)

FIT_UNITS: dict[str, dict] = FIT_CONTRACT["units"]
FIT_CONVENTIONS: dict[str, dict] = FIT_CONTRACT["conventions"]
INITIAL_PENETRATION_TOLERANCE_MM: float = float(
    FIT_CONTRACT["initial_penetration_tolerance_mm"]
)

FitUnit = Literal["mm", "in"]
FitConvention = Literal["per_side", "total", "radial", "diametral"]


def fit_gap_mm(entered_value: float, unit: FitUnit, convention: FitConvention) -> float:
    """Convert an entered fit value into the solver's signed normal gap (mm)."""
    if unit not in FIT_UNITS:
        raise ValueError(f"Unsupported fit unit: {unit!r}")
    if convention not in FIT_CONVENTIONS:
        raise ValueError(f"Unsupported fit convention: {convention!r}")
    value = float(entered_value)
    if not isfinite(value):
        raise ValueError("Entered fit value must be finite.")
    mm_per_unit = float(FIT_UNITS[unit]["mm_per_unit"])
    divisor = float(FIT_CONVENTIONS[convention]["divisor"])
    return value * (mm_per_unit / divisor)


def fit_conventions_for_geometry(*, cylindrical: bool) -> tuple[str, ...]:
    """Return permitted fit conventions for cylindrical or planar interfaces."""
    target = "cylindrical" if cylindrical else "planar"
    return tuple(
        name for name, spec in FIT_CONVENTIONS.items() if spec["geometry"] == target
    )


def validate_fit_for_geometry(fit, *, cylindrical: bool) -> None:
    """Reject a specified fit whose convention does not match planar/cylindrical geometry."""
    if fit is None:
        return
    if isinstance(fit, dict):
        if fit.get("mode") != "specified":
            return
        convention = fit.get("convention")
    elif isinstance(fit, SpecifiedFit):
        convention = fit.convention
    else:
        return
    permitted = fit_conventions_for_geometry(cylindrical=cylindrical)
    if convention not in permitted:
        raise ValueError(
            "Use radial or diametral fit on cylinders, and per-side or total fit for planes."
        )


class AsModeled(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["as_modeled"] = "as_modeled"


class SpecifiedFit(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    mode: Literal["specified"]
    entered_value: float
    unit: FitUnit
    convention: FitConvention
    gap_mm: float

    @model_validator(mode="after")
    def converted(self):
        expected = fit_gap_mm(self.entered_value, self.unit, self.convention)
        if not isclose(expected, self.gap_mm, rel_tol=1e-10):
            raise ValueError("The entered fit does not match its solver gap")
        return self


def specified_fit(
    entered_value: float,
    *,
    unit: FitUnit = "mm",
    convention: FitConvention = "per_side",
) -> SpecifiedFit:
    """Construct a validated ``SpecifiedFit`` with canonical ``gap_mm``."""
    return SpecifiedFit(
        mode="specified",
        entered_value=entered_value,
        unit=unit,
        convention=convention,
        gap_mm=fit_gap_mm(entered_value, unit, convention),
    )


ContactFit = Annotated[AsModeled | SpecifiedFit, Field(discriminator="mode")]
