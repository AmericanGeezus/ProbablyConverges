// Single browser owner for load display units and gravity. The factor catalog
// is the shared contract in web/contracts/load-units.json, read identically by
// pc/units.py. Canonical (solver) quantities stay in N, kg, MPa, N·mm; display
// code converts with canonicalPerDisplay so switching units never changes the
// physics. Older records may omit `load_unit` or use legacy canonical ids such
// as `force_n`, so resolution is tolerant while the choices list stays clean.
import defaultUnits from '../contracts/load-units.json' with { type: 'json' };
import { formatNumber, formatPressureMpa } from '../number-format.js';

/**
 * Supported editable surface-load kinds, in canonical display order. Each
 * kind doubles as its canonical display-unit ID. Self-weight is a separate
 * setup operation rather than an editable surface-load kind.
 */
export const EDITABLE_LOAD_KINDS = Object.freeze(['force', 'mass', 'pressure', 'torque']);

/**
 * Whether `kind` is one of the supported editable surface-load kinds.
 * @param {unknown} kind
 * @returns {boolean}
 */
export function isEditableLoadKind(kind) {
  return EDITABLE_LOAD_KINDS.includes(kind);
}

// Old saved records sometimes carried explicit canonical unit ids. Normalize
// them for display; never expose these aliases in the unit chooser.
const LEGACY_UNIT_ALIASES = {
  force_n: 'force',
  mass_kg: 'mass',
  pressure_mpa: 'pressure',
  torque_nmm: 'torque',
};

function normalizeUnitId(unitId) {
  return typeof unitId === 'string' ? (LEGACY_UNIT_ALIASES[unitId] ?? unitId) : unitId;
}

function entryFromContract(id, contract) {
  const canonicalPerDisplay = Number(contract?.canonical_per_display);
  if (!isEditableLoadKind(contract?.kind) ||
    !Number.isFinite(canonicalPerDisplay) || canonicalPerDisplay <= 0) {
    return null;
  }
  return {
    id,
    kind: contract.kind,
    canonicalPerDisplay,
    perDisplay: 1 / canonicalPerDisplay,
    symbol: contract.symbol,
    label: contract.label,
  };
}

function buildRegistry(contract) {
  const registry = {};
  const units = contract?.load_units;
  if (!units || typeof units !== 'object') return registry;
  for (const [id, entry] of Object.entries(units)) {
    const normalized = entryFromContract(id, entry);
    if (normalized) registry[id] = normalized;
  }
  return registry;
}

const defaultRegistry = buildRegistry(defaultUnits);
let activeRegistry = defaultRegistry;

// Gravity is part of the shared contract, not a fallback literal: a catalog
// without a positive gravity_m_s2 is malformed and fails fast at import time.
const contractGravity = Number(defaultUnits?.gravity_m_s2);
if (!Number.isFinite(contractGravity) || contractGravity <= 0) {
  throw Error('The shared load-units contract must define a positive gravity_m_s2.');
}

/** Standard gravity used to relate object mass to weight-equivalent force. */
export const GRAVITY_M_S2 = contractGravity;

let activeGravity = contractGravity;

/** @returns {number} the currently active standard gravity (m/s²). */
export function getGravityMS2() {
  return activeGravity;
}

/**
 * Refresh the runtime unit catalog from a `/api/capabilities` `units` payload
 * (or a raw contract). A payload that omits the catalog leaves the bundled
 * contract in place; partial payloads update matching units without dropping
 * the rest. Both `canonical_per_display` and `per_display` are accepted.
 * @param {unknown} payload
 * @returns {Object} the active unit registry
 */
export function installUnits(payload) {
  const candidate = payload && typeof payload === 'object'
    ? (payload.units && typeof payload.units === 'object' ? payload.units : payload)
    : null;
  if (!candidate) return activeRegistry;

  const gravity = Number(candidate.gravity_m_s2);
  if (Number.isFinite(gravity) && gravity > 0) activeGravity = gravity;

  const units = candidate.load_units;
  if (units && typeof units === 'object') {
    const next = { ...defaultRegistry };
    for (const [rawId, rawEntry] of Object.entries(units)) {
      const id = normalizeUnitId(rawId);
      const canonicalPerDisplay = Number.isFinite(rawEntry?.canonical_per_display)
        ? rawEntry.canonical_per_display
        : Number.isFinite(rawEntry?.per_display) && rawEntry.per_display > 0
          ? 1 / rawEntry.per_display
          : null;
      const entry = entryFromContract(id, { ...rawEntry, canonical_per_display: canonicalPerDisplay });
      if (entry) next[id] = entry;
    }
    activeRegistry = next;
  }
  return activeRegistry;
}

/** @returns {'force'|'mass'|'pressure'|'torque'|null} */
function readKind(record) {
  const kind = record?.load_kind ?? record?.kind ?? record?.type;
  return isEditableLoadKind(kind) ? kind : null;
}

/** @returns {string|null} */
function readUnitId(record) {
  return normalizeUnitId(record?.load_unit ?? record?.unit ?? null);
}

/**
 * Keep a unit id only when it belongs to `kind`; anything else falls back to
 * the kind's canonical unit. Mirrors the server's saved-load validation.
 * @param {unknown} unitId
 * @param {'force'|'mass'|'pressure'|'torque'} kind
 * @returns {string}
 */
export function loadUnitIdOrFallback(unitId, kind) {
  const id = normalizeUnitId(unitId);
  const unit = activeRegistry[id];
  if (unit && unit.kind === kind) return id;
  return isEditableLoadKind(kind) && activeRegistry[kind] ? kind : 'force';
}

/**
 * Effective display unit for a load record. Accepts either the physical record
 * shape `{ load_kind, load_unit }` or the canonical load-entry shape
 * `{ kind, unit }`, and tolerates legacy unit aliases and missing units.
 * @param {Object} record
 * @returns {{id: string, kind: string, symbol: string, label: string, perDisplay: number, canonicalPerDisplay: number}}
 */
export function loadDisplayUnit(record) {
  const rawId = readUnitId(record);
  const rawUnit = rawId ? activeRegistry[rawId] : null;
  const declaredKind = readKind(record);
  const kind = declaredKind ?? rawUnit?.kind ?? 'force';
  const matchedId = rawId && rawUnit && rawUnit.kind === kind ? rawId : null;
  const id = matchedId ?? (activeRegistry[kind] ? kind : 'force');
  const unit = activeRegistry[id] ?? defaultRegistry.force;
  return {
    id,
    kind: unit.kind,
    symbol: unit.symbol,
    label: unit.label,
    perDisplay: unit.perDisplay,
    canonicalPerDisplay: unit.canonicalPerDisplay,
  };
}

/**
 * Display-unit choices for a load kind, for setup unit selects. Canonical ids
 * only; aliases and cross-kind units never appear. `assembly` gates the rare
 * psi unit exactly as the existing setup drawer did.
 * @param {'force'|'mass'|'pressure'|'torque'} kind
 * @param {boolean} [assembly]
 * @returns {Array<{value: string, label: string}>}
 */
export function loadUnitChoices(kind, assembly = false) {
  return Object.values(activeRegistry)
    .filter((unit) => unit.kind === kind && (assembly || unit.id !== 'pressure_psi'))
    .map((unit) => ({ value: unit.id, label: unit.label }));
}

/**
 * The canonical amount expressed in the record's display unit. Prefers a saved
 * `entered_amount` so an edited value round-trips exactly; older records that
 * lack it convert the canonical `amount` through the display factor.
 * @param {Object} record
 * @returns {number}
 */
export function loadDisplayAmount(record) {
  const entered = record?.entered_amount;
  if (Number.isFinite(entered)) return entered;
  const amount = record?.amount ?? record?.magnitude ?? record?.value;
  if (!Number.isFinite(amount)) return NaN;
  return amount * loadDisplayUnit(record).perDisplay;
}

/**
 * Inverse of loadDisplayAmount: write a display-unit value back into the
 * canonical amount. Non-finite input changes nothing so a half-typed field
 * never corrupts the record.
 * @param {Object} physical
 * @param {number} displayValue
 * @returns {Object}
 */
export function setLoadDisplayAmount(physical, displayValue) {
  if (typeof displayValue !== 'number' || !Number.isFinite(displayValue)) return physical;
  return {
    ...physical,
    amount: displayValue * loadDisplayUnit(physical).canonicalPerDisplay,
    entered_amount: displayValue,
  };
}

/**
 * Switch the display unit within the current load kind. The canonical amount is
 * untouched, so 10 N reads as 2.24809 lbf after switching. A unit id that does
 * not match the record's kind is refused.
 * @param {Object} physical
 * @param {string} unitId
 * @returns {Object}
 */
export function switchLoadUnit(physical, unitId) {
  const id = normalizeUnitId(unitId);
  const unit = activeRegistry[id];
  if (!unit || unit.kind !== readKind(physical) || physical.load_unit === id) return physical;
  return { ...physical, load_unit: id, entered_amount: null };
}

/**
 * Format a load amount with its real unit symbol. In the default (entered)
 * mode a multiplier stays visible (`250 g ×2`) because the stored amount is the
 * per-application value. In total mode the multiplier is applied (`500 g`) for
 * surfaces such as the setup ledger and load summary that report a total.
 * @param {Object} load
 * @param {{total?: boolean, precision?: number, multiplierPrecision?: number, includeMultiplier?: boolean}} [options]
 * @returns {string} formatted text, or '' when the amount is not finite
 */
export function formatLoadAmount(load, {
  total = false,
  precision = null,
  multiplierPrecision = 2,
  includeMultiplier = true,
} = {}) {
  const display = loadDisplayAmount(load);
  if (!Number.isFinite(display)) return '';
  const unit = loadDisplayUnit(load);
  const multiplier = Number.isFinite(load?.multiplier) ? load.multiplier : 1;
  const digits = Number.isFinite(precision) ? precision : 2;
  if (total) return `${formatNumber(display * multiplier, digits)} ${unit.symbol}`;
  const suffix = includeMultiplier && Math.abs(multiplier - 1) > 1e-9
    ? ` ×${formatNumber(multiplier, multiplierPrecision)}`
    : '';
  return `${formatNumber(display, digits)} ${unit.symbol}${suffix}`;
}

/**
 * Human summary of the canonical physical load with explicit total semantics.
 * The record's real display unit leads; a concise canonical equivalent follows
 * where it adds meaning (lbf → N, object weight → N, N·m → N·mm). No safety
 * factor is invented; `amount` stays in canonical units.
 * @param {Object} physical
 * @param {string} [where] Description of the load region.
 * @returns {string}
 */
export function loadSummaryText(physical, where = 'over the loaded faces') {
  const unit = loadDisplayUnit(physical);
  const kind = readKind(physical) ?? unit.kind;
  const multiplier = Number.isFinite(physical?.multiplier) ? physical.multiplier : 1;
  const total = (physical?.amount ?? 0) * multiplier;
  const display = total * unit.perDisplay;
  if (kind === 'torque') {
    const equivalent = unit.id === 'torque_nm' ? ` ≈ ${formatNumber(total)} N·mm` : '';
    return `${formatNumber(display)} ${unit.symbol} total torque${equivalent} (${where})`;
  }
  if (kind === 'pressure') {
    const equivalent = unit.symbol === 'MPa' ? '' : ` ≈ ${formatPressureMpa(total)}`;
    return `${formatNumber(display)} ${unit.symbol}${equivalent} (${where})`;
  }
  if (kind === 'mass') {
    return `${formatNumber(display)} ${unit.symbol} total ≈ ${formatNumber(
      total * activeGravity,
    )} N (${where}, weight-equivalent)`;
  }
  if (unit.symbol === 'N') {
    return `${formatNumber(display)} N total (${where})`;
  }
  return `${formatNumber(display)} ${unit.symbol} total ≈ ${formatNumber(total)} N (${where})`;
}
