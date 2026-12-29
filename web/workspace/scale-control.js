// Pure math helpers and interactive "Levels" scale-window control for the
// Results Scale card. Emits range intents via callbacks; never owns state.

import { paletteSamples } from '../palettes.js';

const HISTOGRAM_BINS = 48;
const MIN_FRAC_GAP = 0.01;

/**
 * Clamp a number into [lo, hi].
 * @param {number} value
 * @param {number} lo
 * @param {number} hi
 */
function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

/**
 * Compute a windowed CSS linear-gradient over [0, 1] where values below
 * lowFrac clamp to the palette's low endpoint, values above highFrac clamp to
 * the high endpoint, and the full palette ramps smoothly in between.
 * @param {Array<{position: number, color: any}>} stops
 * @param {number} lowFrac
 * @param {number} highFrac
 * @param {number} [sampleCount=64]
 */
export function windowedPaletteCss(stops, lowFrac = 0, highFrac = 1, sampleCount = 64) {
  const samples = paletteSamples(stops);
  if (!samples.length) return '';
  const lo = clamp(Number.isFinite(lowFrac) ? lowFrac : 0, 0, 1);
  const hi = clamp(Number.isFinite(highFrac) ? highFrac : 1, lo, 1);
  const firstHex = samples[0].hex;
  const lastHex = samples[samples.length - 1].hex;

  if (hi - lo < 1e-4) {
    const pct = (lo * 100).toFixed(2);
    return `linear-gradient(90deg, ${firstHex} 0%, ${firstHex} ${pct}%, ${lastHex} ${pct}%, ${lastHex} 100%)`;
  }

  const parts = [];
  if (lo > 1e-4) parts.push(`${firstHex} 0%`);
  const steps = Math.max(4, sampleCount);
  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps;
    const sample = samples[Math.round(u * (samples.length - 1))];
    const pct = ((lo + u * (hi - lo)) * 100).toFixed(2);
    parts.push(`${sample.hex} ${pct}%`);
  }
  if (hi < 1 - 1e-4) parts.push(`${lastHex} 100%`);
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}

/**
 * Compute a log-compressed distribution histogram and upper percentile (default
 * P99) for finite field values within [baseMin, baseMax]. Runs in O(N) without
 * allocating a full sorted copy of the field values.
 * @param {ArrayLike<number>|null|undefined} values
 * @param {number} baseMin
 * @param {number} baseMax
 * @param {number} [bins=48]
 * @param {number} [quantile=0.99]
 * @param {Uint8Array|null} [skip] optional mask; entries equal to 1 are not evaluated and ignored
 */
export function computeScaleDistribution(
  values,
  baseMin,
  baseMax,
  bins = HISTOGRAM_BINS,
  quantile = 0.99,
  skip = null,
) {
  const span = baseMax - baseMin;
  if (!values?.length || !Number.isFinite(baseMin) || !Number.isFinite(baseMax) || span <= 0) {
    return { heights: null, percentile: null, count: 0 };
  }
  // Use a finer internal histogram (512 buckets) so the P99 estimate is accurate
  // to ~0.2% of span without sorting potentially millions of values.
  const fineCount = 512;
  const fine = new Uint32Array(fineCount);
  const coarse = new Uint32Array(bins);
  const eps = Math.max(span * 1e-5, 1e-12);
  let total = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (skip?.[i] === 1 || !Number.isFinite(v) || v < baseMin - eps || v > baseMax + eps) continue;
    const t = clamp((v - baseMin) / span, 0, 1);
    const fi = Math.min(fineCount - 1, Math.max(0, Math.floor(t * fineCount)));
    const ci = Math.min(bins - 1, Math.max(0, Math.floor(t * bins)));
    fine[fi] += 1;
    coarse[ci] += 1;
    total += 1;
  }
  if (!total) return { heights: null, percentile: null, count: 0 };

  let maxBin = 0;
  for (let i = 0; i < bins; i += 1) {
    if (coarse[i] > maxBin) maxBin = coarse[i];
  }
  const denom = Math.log1p(maxBin) || 1;
  const heights = Array.from(coarse, (count) => (count > 0 ? Math.log1p(count) / denom : 0));

  const target = Math.ceil(total * clamp(quantile, 0.5, 0.9999));
  const target95 = Math.ceil(total * 0.95);
  let acc = 0;
  let percentile = baseMax;
  let p95 = baseMax;
  let found95 = false;
  let foundQ = false;
  for (let i = 0; i < fineCount; i += 1) {
    acc += fine[i];
    if (!found95 && acc >= target95) {
      p95 = baseMin + ((i + 1) / fineCount) * span;
      found95 = true;
    }
    if (!foundQ && acc >= target) {
      percentile = baseMin + ((i + 1) / fineCount) * span;
      foundQ = true;
    }
    if (found95 && foundQ) break;
  }
  percentile = clamp(percentile, baseMin, baseMax);
  p95 = clamp(p95, baseMin, baseMax);
  return { heights, percentile, p95, count: total };
}

/**
 * Compute included data bounds and exclusion counts for a value-exclusion
 * filter ({ min, max }) in a single zero-copy O(N) scan.
 * Values strictly below filter.min or strictly above filter.max are excluded.
 * @param {ArrayLike<number>|null|undefined} values
 * @param {{min: number, max: number}|null} baseRange
 * @param {{min?: number|null, max?: number|null}|null} filter
 * @param {Uint8Array|null} [skip] optional mask; entries equal to 1 are not evaluated and ignored
 */
export function computeFilteredStats(values, baseRange, filter, skip = null) {
  const minCut = filter && Number.isFinite(filter.min) ? filter.min : null;
  const maxCut = filter && Number.isFinite(filter.max) ? filter.max : null;
  if (!values?.length || !baseRange || (minCut == null && maxCut == null)) {
    return null;
  }
  let totalCount = 0;
  let includedCount = 0;
  let excludedBelow = 0;
  let excludedAbove = 0;
  let incMin = Infinity;
  let incMax = -Infinity;
  const bMin = baseRange.min;
  const bMax = baseRange.max;
  const eps = Math.max(Math.abs(bMax - bMin) * 1e-5, 1e-12);
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (skip?.[i] === 1 || !Number.isFinite(v) || v < bMin - eps || v > bMax + eps) continue;
    totalCount += 1;
    if (minCut != null && v < minCut) {
      excludedBelow += 1;
      continue;
    }
    if (maxCut != null && v > maxCut) {
      excludedAbove += 1;
      continue;
    }
    includedCount += 1;
    if (v < incMin) incMin = v;
    if (v > incMax) incMax = v;
  }
  const includedRange =
    includedCount > 0 && Number.isFinite(incMin) && Number.isFinite(incMax)
      ? { min: incMin, max: incMax }
      : null;
  return {
    totalCount,
    includedCount,
    excludedBelow,
    excludedAbove,
    includedRange,
    minCut,
    maxCut,
  };
}

/**
 * Convert an active [min, max] range into normalized handle fractions [lo, hi]
 * relative to [baseMin, baseMax].
 * @param {{min: number, max: number}|null} active
 * @param {{min: number, max: number}|null} base
 */
export function rangeFractions(active, base) {
  if (!active || !base || base.max <= base.min) return { lo: 0, hi: 1 };
  const span = base.max - base.min;
  const lo = clamp((active.min - base.min) / span, 0, 1);
  const hi = clamp((active.max - base.min) / span, lo, 1);
  return { lo, hi };
}

/**
 * Check whether an active range differs materially from the base physical range.
 * @param {{min: number, max: number}|null} active
 * @param {{min: number, max: number}|null} base
 */
export function isRangeClamped(active, base) {
  if (!active || !base || base.max <= base.min) return false;
  const tol = Math.max((base.max - base.min) * 1e-5, 1e-12);
  return Math.abs(active.min - base.min) > tol || Math.abs(active.max - base.max) > tol;
}

/**
 * Round a slider-derived value to clean precision relative to the full span so
 * dragged endpoints read cleanly without ugly floating-point tails.
 * @param {number} value
 * @param {number} span
 */
export function roundRangeValue(value, span) {
  if (!Number.isFinite(value) || !Number.isFinite(span) || span <= 0) return value;
  const step = Math.pow(10, Math.floor(Math.log10(span)) - 3);
  return Number((Math.round(value / step) * step).toPrecision(6));
}

/**
 * Compute updated range when dragging either the 'min' or 'max' handle to
 * fraction `frac` along [base.min, base.max]. Returns null when snapping back
 * to the full physical range.
 * @param {'min'|'max'} which
 * @param {number} frac
 * @param {{min: number, max: number}} active
 * @param {{min: number, max: number}} base
 */
export function computeHandleRange(which, frac, active, base) {
  const span = base.max - base.min;
  if (!(span > 0)) return null;
  const { lo, hi } = rangeFractions(active, base);
  let nextLo = lo;
  let nextHi = hi;
  if (which === 'min') {
    nextLo = clamp(frac, 0, Math.max(0, hi - MIN_FRAC_GAP));
  } else {
    nextHi = clamp(frac, Math.min(1, lo + MIN_FRAC_GAP), 1);
  }
  const minVal = nextLo <= 1e-4 ? base.min : roundRangeValue(base.min + nextLo * span, span);
  const maxVal = nextHi >= 1 - 1e-4 ? base.max : roundRangeValue(base.min + nextHi * span, span);
  if (maxVal <= minVal) return null;
  const next = { min: minVal, max: maxVal };
  return isRangeClamped(next, base) ? next : null;
}
