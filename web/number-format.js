// Display-only numbers: comma groups, decimal point, and the caller's precision.
// Keep serialized values and native number inputs numeric.
const decimalFormats = new Map();

function decimal(value, digits) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const places = Math.max(0, Math.min(20, Math.trunc(digits)));
  if (!decimalFormats.has(places)) decimalFormats.set(places, new Intl.NumberFormat('en-US', {
    useGrouping: true, maximumFractionDigits: places,
  }));
  const result = decimalFormats.get(places).format(value);
  return result === '-0' ? '0' : result;
}

/**
 * Format one measurement within a display floor and decimal ceiling. Values
 * below the floor read as a bounded sign (`<0.01` / `>-0.01`) instead of
 * collapsing to zero, and just-above-floor values expand up to `maxDigits` so
 * `0.04` at one requested place still reads `0.04`, never `0`.
 * @param {number} value
 * @param {number} digits requested decimal places
 * @param {number} maxDigits hardest decimal ceiling and floor exponent
 * @returns {string}
 */
function formatBoundedNumber(value, digits, maxDigits) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const floor = 10 ** -maxDigits;
  if (value !== 0 && Math.abs(value) < floor) {
    return value > 0 ? `<${floor.toFixed(maxDigits)}` : `>-${floor.toFixed(maxDigits)}`;
  }
  let places = Math.max(0, Math.min(digits, maxDigits));
  if (value !== 0 && Math.abs(value) < 10 ** -places) {
    places = Math.min(maxDigits, Math.ceil(-Math.log10(Math.abs(value))));
  }
  return decimal(value, places);
}

/** Ordinary user-facing measurement: at most two decimal places, `0.01` floor. */
export function formatNumber(value, digits = 2) {
  return formatBoundedNumber(value, digits, 2);
}

/**
 * Mesh-quality measurement: at most three decimal places with a `0.001` floor,
 * so shape scores like `0.025` keep the third place that separates decisions.
 */
export function formatMeshQuality(value, digits = 3) {
  return formatBoundedNumber(value, digits, 3);
}

export const formatCount = (value) => decimal(value, 0);

// Diagnostic tolerances and exact supporting evidence can need more precision
// than the ordinary display floor. Keep those values in decimal notation.
export function formatPreciseNumber(value, digits = 6) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const magnitude = Math.abs(value);
  if (magnitude > 0 && magnitude < 1e-20) return value > 0 ? '<0.00000000000000000001' : '>-0.00000000000000000001';
  const places = magnitude > 0 && magnitude < 10 ** -digits
    ? Math.max(digits, Math.ceil(-Math.log10(magnitude)) + 2) : digits;
  return decimal(value, places);
}

/**
 * Small length in millimetres, dropping to micrometres when that keeps the
 * value meaningful at two decimal places (`12.7 µm` instead of `<0.01 mm`).
 * `signed` prefixes positive values with `+`; a floored value never gains one.
 * @param {number} mm
 * @param {{microThreshold?: number, signed?: boolean}} [options]
 * @returns {string}
 */
export function formatSmallLengthMm(mm, { microThreshold = 0.01, signed = false } = {}) {
  if (typeof mm !== 'number' || !Number.isFinite(mm)) return '—';
  if (mm === 0) return '0 mm';
  if (Math.abs(mm) < microThreshold) {
    const um = mm * 1000;
    const text = formatNumber(um);
    return `${signed && um > 0 && !text.startsWith('<') ? '+' : ''}${text} µm`;
  }
  const text = formatNumber(mm);
  return `${signed && mm > 0 && !text.startsWith('<') ? '+' : ''}${text} mm`;
}

/**
 * Pressure in MPa, stepping down to kPa or Pa so small evidence stays readable
 * at two decimal places (`6.89 kPa` for 1 psi rather than `<0.01 MPa`).
 * @param {number} mpa
 * @returns {string}
 */
export function formatPressureMpa(mpa) {
  if (typeof mpa !== 'number' || !Number.isFinite(mpa)) return '—';
  if (mpa === 0) return '0 MPa';
  if (Math.abs(mpa) >= 0.01) return `${formatNumber(mpa)} MPa`;
  if (Math.abs(mpa) >= 1e-5) return `${formatNumber(mpa * 1000)} kPa`;
  return `${formatNumber(mpa * 1e6)} Pa`;
}

/**
 * Foundation (compliant-support) stiffness pair. Grip-scale values are
 * reported in kPa/mm so `0.02 / 0.006 N/mm³` reads as the meaningful
 * `20 / 6 kPa/mm` at two decimal places.
 * @param {number} normal normal stiffness in N/mm³
 * @param {number} tangential tangential stiffness in N/mm³
 * @returns {{value: string, unit: 'N/mm³' | 'kPa/mm'}}
 */
export function formatFoundationStiffnessPair(normal, tangential) {
  const hasN = typeof normal === 'number' && Number.isFinite(normal);
  const hasT = typeof tangential === 'number' && Number.isFinite(tangential);
  if (!hasN && !hasT) return { value: '— / —', unit: 'N/mm³' };
  const finite = [hasN ? normal : null, hasT ? tangential : null].filter((v) => v !== null);
  const positives = finite.filter((v) => v > 0);
  const maxAbs = Math.max(...finite.map((v) => Math.abs(v)));
  const kpaScale = positives.length > 0 && (maxAbs < 0.1 || Math.min(...positives) < 0.01);
  const scale = kpaScale ? 1000 : 1;
  return {
    value: `${hasN ? formatNumber(normal * scale) : '—'} / ${hasT ? formatNumber(tangential * scale) : '—'}`,
    unit: kpaScale ? 'kPa/mm' : 'N/mm³',
  };
}

// Text controls such as legend limits display grouping while blurred. Native
// number inputs continue to use their existing numeric parsing.
export function parseDisplayNumber(value) {
  const text = String(value).trim();
  if (!text) return NaN;
  if (text.includes(',') && !/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?(?:e[+-]?\d+)?$/i.test(text)) return NaN;
  return Number(text.replaceAll(',', ''));
}

/* ------------------------------------------------------------------ */
/* Durations                                                           */
/* ------------------------------------------------------------------ */

// Every duration formatter accepts one elapsed quantity in seconds and renders
// an em dash for anything that is not a finite nonnegative number. Each exists
// for a distinct reading context; never alias one to another.

/**
 * Compact engineering duration for metric rows: `<0.01 s`, `12.3 s`, `2m 05s`,
 * `1h 02m 05s`. Sub-second values keep one decimal (more when needed to escape
 * the 0.01 display floor); minute and second parts inside a composed unit
 * floor to whole numbers.
 * @param {number} seconds
 * @returns {string}
 */
export function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 0.01) return seconds === 0 ? '0 s' : '<0.01 s';
  if (seconds < 60) return `${formatNumber(seconds, 1)} s`;
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}m ${String(s).padStart(2, '0')}s`;
  }
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
}

/**
 * Human duration in words for runtime rows: `45 seconds`, `2.0 minutes`,
 * `1.2 hours`. Seconds round to whole below a minute; larger units keep one
 * decimal so the value only changes when it meaningfully moves.
 * @param {number} seconds
 * @returns {string}
 */
export function formatDurationWords(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 60) return `${Math.round(seconds)} seconds`;
  if (seconds < 3600) return `${(seconds / 60).toFixed(1)} minutes`;
  return `${(seconds / 3600).toFixed(1)} hours`;
}

/**
 * Zero-padded clock duration (`00:01:30`) for compact ETA columns. Rounds to
 * the nearest whole second.
 * @param {number} seconds
 * @returns {string}
 */
export function formatDurationClock(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  return [hours, minutes, remainder].map((part) => String(part).padStart(2, '0')).join(':');
}

/**
 * ETA range for the solver-progress badge: `Imminent` while under a minute, a
 * single clock when both bounds round to the same value, otherwise
 * `start–end`. Any WAG label is appended by the consumer, never here. A
 * non-finite or reversed pair is not a range and renders as an em dash.
 * @param {number} low
 * @param {number} high
 * @returns {string}
 */
export function formatDurationRange(low, high) {
  if (typeof low !== 'number' || !Number.isFinite(low) || low < 0 ||
    typeof high !== 'number' || !Number.isFinite(high) || high < low) return '—';
  if (high < 60) return 'Imminent';
  const start = formatDurationClock(low);
  const end = formatDurationClock(high);
  return start === end ? start : `${start}–${end}`;
}
