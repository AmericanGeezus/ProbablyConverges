// Stable record contract for result probes: stable probe ids, selected-field
// entries, and legacy-record reading. Pure data helpers — no DOM, no viewer,
// no persistence side effects. Serialization shape is owned here so callers
// and tests can rely on one definition.

/** Shared dark-mode-readable default color pool for point probes and pairs. */
export const PROBE_COLORS = [
  '#f59e0b', // amber
  '#38bdf8', // sky
  '#c084fc', // purple
  '#fb7185', // rose
  '#2dd4bf', // teal
  '#a3e635', // lime
  '#fb923c', // orange
  '#818cf8', // indigo
  '#34d399', // emerald
  '#f472b6', // pink
  '#facc15', // yellow
  '#22d3ee', // cyan
];

/**
 * Choose the next available color from PROBE_COLORS that is not already in
 * `usedColors`. When every default color is in use, returns the least-used
 * color in palette order.
 * @param {Iterable<unknown>} usedColors
 * @returns {string}
 */
export function pickNextProbeColor(usedColors = []) {
  const counts = new Map();
  for (const color of usedColors ?? []) {
    if (typeof color !== 'string' || !color.trim()) continue;
    const key = color.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const candidate of PROBE_COLORS) {
    if (!counts.has(candidate.toLowerCase())) return candidate;
  }
  let best = PROBE_COLORS[0];
  let bestCount = Infinity;
  for (const candidate of PROBE_COLORS) {
    const count = counts.get(candidate.toLowerCase()) ?? 0;
    if (count < bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

/** Field entry value: finite number or null (never 0 as a placeholder). */
export function entryValue(value) {
  return Number.isFinite(value) ? value : null;
}

/**
 * Stable unique id for a serialized point probe.
 * Uses crypto.randomUUID with a time+random fallback for non-secure contexts.
 * @returns {string}
 */
export function newProbeId() {
  if (globalThis.crypto?.randomUUID) {
    try {
      return globalThis.crypto.randomUUID();
    } catch {
      // Non-secure context or unavailable entropy — fall through.
    }
  }
  return `probe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Canonical field key for a field definition or active-field meta:
 * `id ?? name`, or null when neither is a usable string.
 * @param {{ id?: unknown, name?: unknown } | null | undefined} meta
 * @returns {string | null}
 */
export function fieldKey(meta) {
  if (!meta || typeof meta !== 'object') return null;
  if (typeof meta.id === 'string' && meta.id) return meta.id;
  if (typeof meta.name === 'string' && meta.name) return meta.name;
  return null;
}

/**
 * Index available field definitions by canonical key. First definition wins
 * for duplicate keys; label falls back to the key itself.
 * @param {Array<{ id?: unknown, name?: unknown, label?: unknown, unit?: unknown }>} defs
 * @returns {Map<string, { id: string, label: string, unit: string }>}
 */
export function fieldIndex(defs) {
  const map = new Map();
  for (const def of Array.isArray(defs) ? defs : []) {
    const key = fieldKey(def);
    if (!key || map.has(key)) continue;
    map.set(key, {
      id: key,
      label: typeof def.label === 'string' && def.label ? def.label : key,
      unit: typeof def.unit === 'string' ? def.unit : '',
    });
  }
  return map;
}

/**
 * Normalize saved selected-field entries. Unknown fields and missing values
 * stay readable: value becomes null, never 0.
 * @param {unknown} raw
 * @returns {Array<{ field_id: string, value: number | null }>}
 */
export function normalizeFieldEntries(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const fieldId = typeof entry.field_id === 'string' && entry.field_id ? entry.field_id : null;
    if (!fieldId || seen.has(fieldId)) continue;
    seen.add(fieldId);
    out.push({ field_id: fieldId, value: entryValue(entry.value) });
  }
  return out;
}

/**
 * Serialized selected-field entries for a point probe record.
 * @param {Array<{ field_id: string, value: number | null }>} fields
 * @returns {Array<{ field_id: string, value: number | null }>}
 */
export function toFieldRecords(fields) {
  return (Array.isArray(fields) ? fields : []).map((entry) => ({
    field_id: entry.field_id,
    value: entryValue(entry.value),
  }));
}

/** Maximum unique field selections per point probe (pinned and labelled). */
export const MAX_FIELD_SELECTION = 16;

/** Upper bound for a stored probe name so records stay compact. */
export const MAX_PROBE_NAME_LENGTH = 80;

/**
 * Normalize a saved or edited probe name: trimmed text, or null when blank,
 * missing, or not a string. Bounded by MAX_PROBE_NAME_LENGTH.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeProbeName(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, MAX_PROBE_NAME_LENGTH) : null;
}

/**
 * Normalize saved label-field ids.
 * - null/undefined/not an array => null (legacy/default: first pinned field)
 * - array => unique non-empty string ids, at most MAX_FIELD_SELECTION
 *   (an empty array stays [] = explicitly no labelled fields).
 * @param {unknown} raw
 * @returns {string[] | null}
 */
export function normalizeLabelFieldIds(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  const seen = new Set();
  for (const id of raw) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_FIELD_SELECTION) break;
  }
  return out;
}

/**
 * Field ids whose readings belong in the viewer value labels for one probe.
 * An explicit selection is intersected with the pinned fields (unpinned ids
 * have no reading to show); null falls back to the legacy default of the
 * first pinned field.
 * @param {string[] | null} labelFieldIds
 * @param {Array<{ field_id: string }>} fields pinned selected-field entries
 * @returns {string[]}
 */
export function effectiveLabelFieldIds(labelFieldIds, fields) {
  const pinned = Array.isArray(fields) ? fields : [];
  if (!Array.isArray(labelFieldIds)) {
    return pinned.length ? [pinned[0].field_id] : [];
  }
  const pinnedIds = new Set(pinned.map((entry) => entry.field_id));
  return labelFieldIds.filter((id) => pinnedIds.has(id));
}

/**
 * Order-insensitive equality for two label-field selections.
 * @param {string[] | null} a
 * @param {string[] | null} b
 * @returns {boolean}
 */
export function sameLabelFieldIds(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const seen = new Set(a);
  return b.every((id) => seen.has(id));
}

/**
 * Effective display name for one point probe. Paired probes use only the
 * pair-owned name or `Pair <id>`; individual probes use their own name or the
 * default `Point probe N`.
 * @param {{ name?: string | null, pairId?: number | null, pairName?: string | null | undefined }} probe
 * @param {number} index zero-based position in the visible probe list
 * @returns {string}
 */
export function probeDisplayName(probe, index) {
  if (probe?.pairId != null) {
    return probe.pairName ?? `Pair ${probe.pairId}`;
  }
  return probe?.name ?? `Point probe ${index + 1}`;
}

/**
 * User-facing state for the card-header value-label toggle: an explicit
 * text state (`Labels: Off` / `Labels: On`) plus icon and tooltip. Pure
 * vocabulary so the wording and state mapping stay in one testable place.
 * @param {unknown} visible
 * @returns {{ text: string, title: string, icon: string }}
 */
export function labelToggleState(visible) {
  if (visible === true) {
    return {
      text: 'Labels: On',
      title: 'Value labels shown in viewport — click to hide',
      icon: 'eye',
    };
  }
  return {
    text: 'Labels: Off',
    title: 'Value labels hidden in viewport — click to show',
    icon: 'eye-off',
  };
}

/**
 * Reading state for one selected field against the available definitions.
 * - 'unavailable': field is not (or no longer) in the available definitions.
 * - 'unevaluated': field is available but has no finite sampled value.
 * - 'ok': finite reading to format.
 * @param {{ field_id: string, value: number | null }} entry
 * @param {Map<string, unknown>} defsById
 * @returns {'unavailable' | 'unevaluated' | 'ok'}
 */
export function classifyFieldReading(entry, defsById) {
  if (!entry || !defsById?.has(entry.field_id)) return 'unavailable';
  return Number.isFinite(entry.value) ? 'ok' : 'unevaluated';
}
