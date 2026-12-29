"""Display units are saved independently of the solver's canonical quantities.

The authoritative catalog is ``web/contracts/load-units.json``: the browser and
this module both read the same file, so a unit factor can never drift between
the two sides. Solver inputs stay in canonical units (N, kg, MPa, N·mm).
"""

from __future__ import annotations

import json
from pathlib import Path

_CONTRACT_PATH = Path(__file__).resolve().parent.parent / "web" / "contracts" / "load-units.json"

with _CONTRACT_PATH.open(encoding="utf-8") as _contract_file:
    _CONTRACT = json.load(_contract_file)

_LOAD_UNITS_CONTRACT = _CONTRACT["load_units"]

GRAVITY_M_S2 = _CONTRACT["gravity_m_s2"]

# unit_id -> (kind, canonical_per_display, symbol). Kept as the public tuple
# contract used by callers and tests; the label lives in the shared contract.
LOAD_UNITS = {
    unit_id: (entry["kind"], entry["canonical_per_display"], entry["symbol"])
    for unit_id, entry in _LOAD_UNITS_CONTRACT.items()
}


def units_payload():
    """Unit metadata for the browser's single load-unit table.

    ``LOAD_UNITS`` stores canonical-per-display factors because solver inputs
    stay in N, kg, MPa, and N·mm. Display code needs the reciprocal: how many
    display units one canonical unit represents.
    """
    return {
        "gravity_m_s2": GRAVITY_M_S2,
        "load_units": {
            unit_id: {
                "kind": entry["kind"],
                "per_display": 1 / entry["canonical_per_display"],
                "canonical_per_display": entry["canonical_per_display"],
                "symbol": entry["symbol"],
                "label": entry["label"],
            }
            for unit_id, entry in _LOAD_UNITS_CONTRACT.items()
        },
    }


def load_text(config, multiplied=True):
    unit = LOAD_UNITS.get(config.get("load_unit"))
    if unit is None or unit[0] != config["load_kind"]:
        unit = LOAD_UNITS[config["load_kind"]]
    amount = config["amount"] / unit[1]
    if multiplied:
        amount *= config["multiplier"]
    suffix = " object mass" if unit[0] == "mass" else ""
    return f"{amount:.4g} {unit[2]}{suffix}"
