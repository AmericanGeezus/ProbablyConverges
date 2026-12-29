"""Recover shared product definitions from STEP assemblies."""

import re
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

_OCCURRENCE = re.compile(
    rb"\bNEXT_ASSEMBLY_USAGE_OCCURRENCE\s*\(\s*'(?:[^']|'')*'\s*,"
    rb"\s*'((?:[^']|'')*)'\s*,\s*'(?:[^']|'')*'\s*,\s*#(\d+)\s*,\s*#(\d+)",
    re.IGNORECASE,
)


@lru_cache(maxsize=64)
def _read_occurrences(path: Path, size: int, modified_ns: int):
    return _OCCURRENCE.findall(path.read_bytes())


def shared_product_definitions(path, instances):
    """Identify exact-name groups known to reuse a single source definition.

    Gmsh's imported names must account for every leaf occurrence. Reused
    subassemblies, renamed occurrences, and ambiguous definitions fall back to
    geometric matching.
    """
    try:
        stat = path.stat()
        occurrences = _read_occurrences(path, stat.st_size, stat.st_mtime_ns)
    except OSError:
        return {}
    parents = {parent for _, parent, _ in occurrences}
    subassemblies = [definition for _, _, definition in occurrences if definition in parents]
    nested = set(subassemblies)
    if len(parents - nested) != 1 or len(subassemblies) != len(nested):
        return {}
    leaves = [(name, definition) for name, _, definition in occurrences if definition not in parents]
    if len(leaves) != len(instances):
        return {}
    counts = defaultdict(list)
    names = defaultdict(list)
    for row in instances:
        counts[row["name"]].append(row["id"])
    for name, definition in leaves:
        names[name.decode("ascii", errors="replace").replace("''", "'")].append(definition)
    if set(names) != set(counts) or any(len(names[name]) != len(ids) for name, ids in counts.items()):
        return {}
    return {
        instance: int(names[name][0])
        for name, ids in counts.items()
        if len(set(names[name])) == 1
        for instance in ids
    }
