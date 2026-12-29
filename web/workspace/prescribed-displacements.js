// Pure prescribed-displacement helpers. Modes, sign conventions, unit
// conversion, and default coupling mirror pc/prescribed_displacement.py;
// length units reuse web/contracts/contact-fit.json (mm = 1, in = 25.4),
// and angular motion always uses degrees.
import fitContract from '../contracts/contact-fit.json' with { type: 'json' };
import { formatPreciseNumber, formatNumber } from '../number-format.js';

const LENGTH_UNITS = Object.freeze(fitContract.units);

/**
 * One entry per supported mode. `signDescription` is phrased for the maker;
 * `defaultCoupling` and `units` match the canonical validator.
 */
export const PD_MODES = Object.freeze({
  linear: Object.freeze({
    label: 'Linear direction',
    signDescription: 'Positive follows the chosen direction. Negative reverses it.',
    defaultCoupling: 'local',
    units: Object.freeze(['mm', 'in']),
    needsDirection: true,
    needsAxis: false,
  }),
  face_normal: Object.freeze({
    label: 'Perpendicular to face',
    signDescription: 'Positive moves each point away from the solid. Negative moves it inward.',
    defaultCoupling: 'local',
    units: Object.freeze(['mm', 'in']),
    needsDirection: false,
    needsAxis: false,
  }),
  radial: Object.freeze({
    label: 'Radial from axis',
    signDescription: 'Positive moves points away from the axis. Negative moves them toward it.',
    defaultCoupling: 'local',
    units: Object.freeze(['mm', 'in']),
    needsDirection: false,
    needsAxis: true,
  }),
  angular: Object.freeze({
    label: 'Rotation about axis',
    signDescription: 'Positive turns counterclockwise when viewed from the positive end of the axis.',
    defaultCoupling: 'rigid',
    units: Object.freeze(['deg']),
    needsDirection: false,
    needsAxis: true,
  }),
});

const LENGTH_SYMBOLS = { mm: 'mm', in: 'in', deg: '°' };

/** Canonical amount in mm (translation) or deg (rotation), like the Python schema. */
function canonicalAmount(mode, enteredAmount, unit) {
  const value = Number(enteredAmount);
  if (!Number.isFinite(value)) return 0;
  if (mode === 'angular') return value;
  const mmPerUnit = Number(LENGTH_UNITS[unit]?.mm_per_unit);
  return Number.isFinite(mmPerUnit) ? value * mmPerUnit : value;
}

function unitSymbol(unit) {
  return LENGTH_SYMBOLS[unit] ?? unit;
}

/** Allocate the next unused `PD1`, `PD2`, … id. */
function nextPrescribedId(existing) {
  const used = new Set((existing ?? []).map((item) => item?.id));
  let index = 1;
  while (used.has(`PD${index}`)) index += 1;
  return `PD${index}`;
}

/**
 * A new prescribed displacement item in canonical shape
 * (pc/prescribed_displacement.py `PrescribedDisplacement`).
 * @param {Array} [existing] current items, for id allocation
 * @param {string} [mode] one of PD_MODES
 */
export function createPrescribedDisplacement(existing, mode = 'linear') {
  const spec = PD_MODES[mode] ?? PD_MODES.linear;
  const activeMode = PD_MODES[mode] ? mode : 'linear';
  return {
    id: nextPrescribedId(existing),
    name: null,
    mode: activeMode,
    enabled: true,
    faces: [],
    entered_amount: 0,
    unit: activeMode === 'angular' ? 'deg' : 'mm',
    amount: 0,
    direction: spec.needsDirection ? [0, 0, -1] : null,
    axis_origin_mm: spec.needsAxis ? [0, 0, 0] : null,
    axis_direction: spec.needsAxis ? [0, 0, 1] : null,
    coupling: spec.defaultCoupling,
  };
}

/** A full copy with a fresh id and a "copy" name. */
export function duplicatePrescribedDisplacement(items, id) {
  const source = (items ?? []).find((item) => item?.id === id);
  if (!source) return items ?? [];
  const copy = {
    ...source,
    faces: [...(source.faces ?? [])],
    direction: source.direction ? [...source.direction] : null,
    axis_origin_mm: source.axis_origin_mm ? [...source.axis_origin_mm] : null,
    axis_direction: source.axis_direction ? [...source.axis_direction] : null,
    id: nextPrescribedId(items),
    name: source.name ? `${source.name} copy` : null,
  };
  return [...(items ?? []), copy];
}

/**
 * Immutably patch one item. Whenever `entered_amount` or `unit` changes, the
 * canonical `amount` stays in sync (mm for translation, deg for rotation),
 * exactly like `canonical_prescribed_amount` on the server.
 */
export function updatePrescribedDisplacement(items, id, patch) {
  if (!patch || typeof patch !== 'object') return items ?? [];
  return (items ?? []).map((item) => {
    if (item?.id !== id) return item;
    const next = { ...item, ...patch };
    if (patch.entered_amount !== undefined || patch.unit !== undefined) {
      next.amount = canonicalAmount(next.mode, next.entered_amount, next.unit);
    }
    if (patch.mode !== undefined) {
      // Mode switches reset motion-specific geometry to that mode's defaults
      // and keep the amount consistent with the new unit family.
      const spec = PD_MODES[next.mode] ?? PD_MODES.linear;
      next.direction = spec.needsDirection ? (next.direction ?? [0, 0, -1]) : null;
      if (spec.needsAxis) {
        if (!next.axis_origin_mm) next.axis_origin_mm = [0, 0, 0];
        if (!next.axis_direction) next.axis_direction = [0, 0, 1];
      } else {
        next.axis_origin_mm = null;
        next.axis_direction = null;
      }
      const allowed = spec.units;
      if (!allowed.includes(next.unit)) next.unit = allowed[0];
      next.amount = canonicalAmount(next.mode, next.entered_amount, next.unit);
    }
    return next;
  });
}

/** Flip `enabled` for one item. */
export function togglePrescribedDisplacement(items, id) {
  return (items ?? []).map((item) =>
    item?.id === id ? { ...item, enabled: item.enabled === false } : item,
  );
}

/** Drop one item by id. */
export function removePrescribedDisplacement(items, id) {
  return (items ?? []).filter((item) => item?.id !== id);
}

/** Entered amount with its unit, e.g. `+0.5 mm`, `-1.25 in`, `10°`. */
export function formatPrescribedAmount(item) {
  const value = Number(item?.entered_amount);
  if (!Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : '';
  const unit = unitSymbol(item?.unit);
  return `${sign}${formatPreciseNumber(value, 4)}${unit === '°' ? '' : ' '}${unit}`;
}

/** Sign explanation for the item's mode, or null for unknown modes. */
export function prescribedSignHint(item) {
  return PD_MODES[item?.mode]?.signDescription ?? null;
}

const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

function numeric(...candidates) {
  for (const value of candidates) {
    if (value === null || value === undefined || value === '') continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function formatSignedLength(mm) {
  return `${mm > 0 ? '+' : ''}${formatNumber(mm, 4)} mm`;
}

function formatRange(low, high, unit) {
  if (low === null && high === null) return null;
  const fmt = (v) => (v === null ? '—' : formatNumber(v, 4));
  return `${fmt(low)} to ${fmt(high)} ${unit}`;
}

function normalizeCurvePoints(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(asRecord(raw).points) ? raw.points : [];
  return list.map((point) => {
    if (Array.isArray(point) && point.length >= 2) {
      return { fraction: Number(point[0]), displacement: Number(point[1]) };
    }
    const rec = asRecord(point);
    const fraction = numeric(rec.fraction, rec.load_fraction, rec.step_fraction, rec.t, rec.x);
    const displacement = numeric(
      rec.displacement, rec.displacement_mm, rec.value, rec.amount, rec.y,
    );
    return fraction !== null && displacement !== null ? { fraction, displacement } : null;
  }).filter(Boolean);
}

/**
 * Per-item reaction table rows from a run's prescribed-displacement result
 * summary. Rows keep `null` (displayed as —) for anything the run did not
 * save; nothing is invented.
 * @param {Object|null} summary result summary with a `prescribed_displacements`
 *   list (or that list directly)
 * @returns {Array<{id: string|null, name: string|null, label: string,
 *   coupling: string|null, unit: string, appliedEffort: number|null,
 *   opposingReaction: number|null, achievedLabel: string|null,
 *   curve: Array<{fraction: number, displacement: number}>}>}
 */
export function prescribedReactionRows(summary) {
  const data = asRecord(summary);
  const items = Array.isArray(data.prescribed_displacements)
    ? data.prescribed_displacements
    : Array.isArray(summary) ? summary : [];
  return items.map((raw) => {
    const entry = asRecord(raw);
    const unit = typeof entry.unit === 'string' && entry.unit ? entry.unit : 'N';
    const applied = numeric(entry.applied_effort, entry.applied_effort_n, entry.effort);
    const opposing = numeric(entry.opposing_reaction, entry.opposing_reaction_n, entry.reaction);
    const low = numeric(
      entry.displacement_min, entry.displacement_min_mm, entry.achieved_min,
      Array.isArray(entry.achieved_displacement_range) ? entry.achieved_displacement_range[0] : null,
    );
    const high = numeric(
      entry.displacement_max, entry.displacement_max_mm, entry.achieved_max,
      Array.isArray(entry.achieved_displacement_range) ? entry.achieved_displacement_range[1] : null,
    );
    const modeLabel = PD_MODES[entry.mode]?.label ?? null;
    const name = typeof entry.name === 'string' && entry.name ? entry.name : null;
    return {
      id: typeof entry.id === 'string' ? entry.id : null,
      name,
      label: name ? `${entry.id ?? ''} · ${name}` : (entry.id ?? null),
      mode: entry.mode ?? null,
      modeLabel,
      coupling: typeof entry.coupling === 'string' ? entry.coupling : null,
      unit,
      appliedEffort: applied,
      opposingReaction: opposing,
      achievedLabel: formatRange(low, high, unit === 'N' ? 'mm' : unit),
      curve: normalizeCurvePoints(entry.curve ?? entry.curve_points ?? entry.history),
    };
  });
}
