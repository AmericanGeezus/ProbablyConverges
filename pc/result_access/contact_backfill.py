"""Backfill integrated contact resultants from saved CalculiX ``study.dat`` files.

This is a maintenance operation over immutable completed results. It changes only
result artifacts, never submitted inputs or solver behavior. Values recovered from
saved solver output are identical to freshly solved values; runs without the required
raw rows receive nullable scalar fields so clients can show them as unavailable.
"""

import argparse
import json
from math import isfinite
from pathlib import Path

from ..assembly_connections import canonical_pair_key
from ..calculix_contact import (
    CONTACT_SCALAR_KEYS,
    contact_results,
    mark_available_scalars,
    mark_unavailable_scalars,
)
from ..storage import DATA, RESULT_SUMMARY_FILE, read_json, write_json

SCALARS_UNAVAILABLE_REASON = "Saved contact scalar rows are unavailable for this run."


def _pair_key(pair):
    """Directed (master, slave) surface names, or the canonical pair key."""
    master, slave = pair.get("master"), pair.get("slave")
    if isinstance(master, str) and isinstance(slave, str):
        return master, slave
    try:
        return canonical_pair_key(pair)
    except (KeyError, TypeError, ValueError):
        return None


def _step_count(result):
    summary = result.get("summary") or {}
    steps = summary.get("step_results")
    if isinstance(steps, list) and steps:
        return len(steps)
    config = result.get("config") or {}
    steps = config.get("steps")
    return len(steps) if isinstance(steps, list) and steps else 1


def _assembly(result):
    return (result.get("summary") or {}).get("assembly") or {}


def _contact_records(assembly):
    return assembly.get("contact_pairs") or assembly.get("preload_contact_pairs") or []


def _saved_scalars(folder, result):
    """Return parsed working/preload maps, or None when raw rows are unavailable."""
    assembly = _assembly(result)
    records = _contact_records(assembly)
    dat = folder / "study.dat"
    if not records or not dat.is_file():
        return None
    try:
        parsed = contact_results(dat, records, _step_count(result))
    except (OSError, ValueError):
        return None
    working = parsed[_step_count(result)]
    preload = parsed[1] if len(parsed) > 1 else []
    return (
        {_pair_key(pair): pair for pair in working},
        {_pair_key(pair): pair for pair in preload},
    )


def _update_pairs(pairs, parsed, unavailable_reason=SCALARS_UNAVAILABLE_REASON):
    changed = False
    nulled = False
    for pair in pairs:
        source = parsed.get(_pair_key(pair)) if parsed else None
        values = {}
        for key in CONTACT_SCALAR_KEYS:
            existing = pair.get(key)
            recovered = source.get(key) if source else None
            value = recovered if isinstance(recovered, (int, float)) and isfinite(recovered) else existing
            values[key] = value if isinstance(value, (int, float)) and isfinite(value) else None
        available = all(values[key] is not None for key in CONTACT_SCALAR_KEYS)
        if available:
            mark_available_scalars(values)
        else:
            # All three scalars come from the same solver rows; when they are
            # unavailable they are unavailable as a set, never physical zero.
            mark_unavailable_scalars(values, unavailable_reason)
        for key, value in values.items():
            if key not in pair or pair.get(key) != value:
                pair[key] = value
                changed = True
                nulled = nulled or value is None
    return changed, nulled


def backfill_run(folder):
    """Update one completed run atomically and return its outcome record."""
    folder = Path(folder)
    result_path = folder / "result.json"
    try:
        result = read_json(result_path)
    except (OSError, ValueError):
        return {"run_id": folder.name, "outcome": "failed", "reason": "result unavailable"}
    assembly = _assembly(result)
    if not assembly.get("contact_pairs") and not assembly.get("preload_contact_pairs"):
        return {"run_id": folder.name, "outcome": "skipped", "reason": "no contact pairs"}

    parsed = _saved_scalars(folder, result)
    working_parsed, preload_parsed = parsed if parsed else ({}, {})
    changed, nulled = _update_pairs(assembly.get("contact_pairs") or [], working_parsed)
    preload_changed, preload_nulled = _update_pairs(
        assembly.get("preload_contact_pairs") or [], preload_parsed
    )
    changed = changed or preload_changed
    nulled = nulled or preload_nulled

    summary_path = folder / RESULT_SUMMARY_FILE
    summary_payload = None
    if summary_path.is_file():
        try:
            summary_payload = read_json(summary_path)
            cached = _assembly(summary_payload)
            cached_changed, cached_nulled = _update_pairs(
                cached.get("contact_pairs") or [], working_parsed
            )
            cached_preload_changed, cached_preload_nulled = _update_pairs(
                cached.get("preload_contact_pairs") or [], preload_parsed
            )
            changed = changed or cached_changed or cached_preload_changed
            nulled = nulled or cached_nulled or cached_preload_nulled
        except (OSError, ValueError):
            summary_payload = None

    if not changed:
        return {"run_id": folder.name, "outcome": "already_current"}
    write_json(result_path, result)
    if summary_payload is not None:
        write_json(summary_path, summary_payload)
    if parsed:
        return {"run_id": folder.name, "outcome": "backfilled"}
    return {"run_id": folder.name, "outcome": "null", "reason": "saved contact rows unavailable"}


def backfill_contact_resultants(data_dir=DATA):
    """Backfill every completed run under ``data_dir/runs`` and return a report."""
    runs = Path(data_dir) / "runs"
    report = {"backfilled": 0, "null": 0, "already_current": 0, "skipped": 0, "failed": 0, "runs": []}
    if not runs.is_dir():
        return report
    for folder in sorted(runs.iterdir()):
        if not folder.is_dir():
            continue
        try:
            status = read_json(folder / "status.json")
        except (OSError, ValueError):
            report["skipped"] += 1
            report["runs"].append({"run_id": folder.name, "outcome": "skipped", "reason": "status unavailable"})
            continue
        if status.get("state") != "complete":
            report["skipped"] += 1
            continue
        outcome = backfill_run(folder)
        report["runs"].append(outcome)
        key = outcome["outcome"]
        if key in ("backfilled", "null", "already_current", "skipped"):
            report[key] += 1
        else:
            report["failed"] += 1
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data_dir", nargs="?", type=Path, default=DATA)
    args = parser.parse_args()
    print(json.dumps(backfill_contact_resultants(args.data_dir), indent=2))


if __name__ == "__main__":
    main()
