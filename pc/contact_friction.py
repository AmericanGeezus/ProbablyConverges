"""Physical contact friction models, built-in material-pair presets, and provenance.

The authoritative preset catalog is ``web/contracts/friction-presets.json``,
shared directly with ``web/workspace/assembly-contact.js`` so coefficients,
provenance, and material-pair recommendations stay identical across clients.

Physical scope boundaries:
- Built-in presets carry dimensionless isotropic Coulomb coefficients (``mu``)
  with published/derived/borrowed ``Provenance`` for dry surface pairs.
- Each physical relationship (assembly contact pair, future bolted faying
  interface, etc.) owns its own contact friction selection.
- Wall-clamp trial friction values (0.2 / 0.4 / 0.6) remain wall-clamp-specific
  exploration trials because the external wall counterface is unknown.
- Numerical penalty stick slopes remain solver formulation parameters (OEB-3).
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from .provenance import Provenance

CONTRACT_PATH = (
    Path(__file__).resolve().parent.parent / "web" / "contracts" / "friction-presets.json"
)

with CONTRACT_PATH.open(encoding="utf-8") as _contract_file:
    _CONTRACT = json.load(_contract_file)

FRICTION_UNIT: str = _CONTRACT["unit"]
FRICTION_MODEL: str = _CONTRACT["model"]


class Frictionless(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["frictionless"] = "frictionless"


class CoulombFriction(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    mode: Literal["coulomb"]
    mu: float = Field(gt=0)
    provenance: Provenance


ContactFriction = Annotated[Frictionless | CoulombFriction, Field(discriminator="mode")]


@dataclass(frozen=True)
class FrictionPreset:
    """One built-in dry surface-pair Coulomb friction preset with provenance."""

    id: str
    label: str
    material_pair: tuple[str, str]
    mode: Literal["coulomb"]
    mu: float
    provenance: Provenance
    unit: str = FRICTION_UNIT

    def to_coulomb(self) -> CoulombFriction:
        return CoulombFriction(mode=self.mode, mu=self.mu, provenance=self.provenance)


def _load_presets() -> tuple[FrictionPreset, ...]:
    items = []
    for entry in _CONTRACT["presets"]:
        pair = tuple(sorted(str(item) for item in entry["material_pair"]))
        if len(pair) != 2:
            raise ValueError(f"Friction preset {entry['id']!r} must declare a two-material pair.")
        validated = CoulombFriction(
            mode=entry["mode"],
            mu=entry["mu"],
            provenance=Provenance(**entry["provenance"]),
        )
        items.append(
            FrictionPreset(
                id=entry["id"],
                label=entry["label"],
                material_pair=pair,
                mode=validated.mode,
                mu=validated.mu,
                provenance=validated.provenance,
            )
        )
    return tuple(items)


FRICTION_PRESETS: tuple[FrictionPreset, ...] = _load_presets()
_PRESETS_BY_ID: dict[str, FrictionPreset] = {preset.id: preset for preset in FRICTION_PRESETS}
_PRESET_ID_BY_PAIR: dict[tuple[str, str], str] = {
    preset.material_pair: preset.id for preset in FRICTION_PRESETS
}


def friction_preset_entry(preset_id: str) -> FrictionPreset | None:
    """Return the full ``FrictionPreset`` record for ``preset_id``, or ``None``."""
    return _PRESETS_BY_ID.get(preset_id)


def friction_preset(preset_id: str) -> CoulombFriction | None:
    """Return a validated ``CoulombFriction`` model for ``preset_id``, or ``None``."""
    entry = _PRESETS_BY_ID.get(preset_id)
    return entry.to_coulomb() if entry is not None else None


def material_friction_family(material: dict | None) -> str | None:
    """Classify a material record into a built-in friction material family."""
    if not isinstance(material, dict):
        return None
    text = f"{material.get('id') or ''} {material.get('name') or ''}".lower()
    if not text.strip():
        return None
    if "aluminum" in text or "aluminium" in text or "6061" in text:
        return "aluminum"
    if "steel" in text:
        return "steel"
    if "petg-cf" in text or "petg cf" in text or "carbonfil" in text:
        return "petg-cf"
    if "petg" in text:
        return "petg"
    if "pla" in text:
        return "pla"
    if "asa" in text:
        return "asa"
    if "abs" in text:
        return "abs"
    return None


def recommended_friction_preset_id(material_a: dict | None, material_b: dict | None) -> str | None:
    """Recommend a built-in friction preset ID for a pair of assigned materials."""
    fam_a = material_friction_family(material_a)
    fam_b = material_friction_family(material_b)
    if not fam_a or not fam_b:
        return None
    pair = tuple(sorted((fam_a, fam_b)))
    return _PRESET_ID_BY_PAIR.get(pair)
