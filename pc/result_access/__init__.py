"""Bounded, task-specific reads of saved solver results.

The saved ``result.json`` written by the worker stays the authoritative result
artifact on disk; nothing here rewrites it and nothing here serves it whole.

- :func:`summary_view` projects the saved summary plus metadata about which
  per-surface-point fields the result actually contains (names, scalar or
  vector shape, units). No field arrays are returned.
- :func:`exterior_view` returns the connected exterior when it fits the
  display budget and transfers values for one requested field. Geometry and
  displacement vectors are loaded once per opened result.

The worker persists the summary separately. Only requests that need geometry
or field samples read the full ``result.json`` server-side.
"""

from .exterior import exterior_view
from .fields import KNOWN_UNITS, detect_fields, summary_view

__all__ = ["exterior_view", "summary_view", "detect_fields", "KNOWN_UNITS"]
