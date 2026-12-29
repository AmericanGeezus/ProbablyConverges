// Shared result-field decoding for the workspace and compare viewers.
// Backend contract (pc/result_access/exterior.py): `range` is always a
// two-element [min, max] array — a degenerate [v, v] for uniform fields —
// `not_evaluated` lists value positions that are placeholders rather than
// results, and `instance_ranges` maps instance ids to their own [min, max].
// Solver acceptance is mirrored from the backend for honest display tones:
// pc/solver.py fails the built-in solver above 1e-5 relative force or
// residual imbalance, so any saved value passed. pc/calculix.py fails a run
// above 1e-3 relative force imbalance, or above a mode-dependent moment
// tolerance: 1e-5 for pure torque, 5e-3 for shaft-bearing contact, 1e-3
// otherwise. A clamped pure-torque run also allows a bounded moment
// quadrature allowance the summary cannot reconstruct, so the generic bands
// apply there.

const NOT_EVALUATED_FIELDS = new Set([
  'layer_opening',
  'layer_shear',
  'layer_demand',
  'yield_demand',
]);

export const CALCULIX_FORCE_TOLERANCE = 1e-3;
export const CALCULIX_MOMENT_TOLERANCE = 1e-3;
export const CALCULIX_SHAFT_MOMENT_TOLERANCE = 5e-3;

/**
 * Normalize a backend [min, max] range. Uniform fields keep their equal
 * min/max so zero-span display stays honest; anything unusable is null.
 * @param {any} raw
 * @returns {{min: number, max: number}|null}
 */
export function normalizeRange(raw) {
  return Array.isArray(raw) && raw.length === 2
    && Number.isFinite(raw[0]) && Number.isFinite(raw[1])
    ? { min: raw[0], max: raw[1] }
    : null;
}

/**
 * Uint8Array mask (1 = not evaluated) over exterior values, or null when the
 * field carries no not-evaluated placeholder nodes.
 * @param {{not_evaluated?: number[]}} exterior payload for one field
 * @param {string} fieldId
 * @param {number} count value count
 * @returns {Uint8Array|null}
 */
export function notEvaluatedMask(exterior, fieldId, count) {
  const indices = exterior?.not_evaluated;
  if (!NOT_EVALUATED_FIELDS.has(fieldId) || !Array.isArray(indices) || !indices.length) return null;
  const mask = new Uint8Array(count);
  for (const index of indices) if (index >= 0 && index < count) mask[index] = 1;
  return mask;
}

/**
 * Min/max over evaluated values only; returns the caller's fallback when
 * nothing is evaluated.
 * @param {number[]} values
 * @param {Uint8Array|null} mask
 * @param {{min: number, max: number}|null} [fallback]
 * @returns {{min: number, max: number}|null}
 */
export function evaluatedRange(values, mask, fallback = null) {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (mask?.[i] === 1 || !Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return Number.isFinite(min) ? { min, max } : fallback;
}

/**
 * Decode one exterior payload into viewer geometry plus the field's values,
 * not-evaluated mask, and display range. Pass a previously decoded geometry
 * to reuse it for a geometry-less follow-up load.
 * @param {any} payload exterior endpoint response for one field
 * @param {string} fieldId
 * @param {{vectors?: unknown}|null} [previousGeometry] reused decoded geometry
 * @returns {{geometry: object, values: number[], notEvaluated: Uint8Array|null, range: {min: number, max: number}|null}}
 */
export function decodeExteriorField(payload, fieldId, previousGeometry = null) {
  const isDisplacement = fieldId === 'displacement';
  const values = isDisplacement ? payload.values.map((v) => Math.hypot(...v)) : payload.values;
  const notEvaluated = notEvaluatedMask(payload, fieldId, values.length);
  const serverRange = normalizeRange(payload.range);
  // Body ranges (`instance_ranges`) from the backend already skip unevaluated
  // nodes; recompute over evaluated values only when the payload has none.
  const range = notEvaluated && payload.instance_ranges == null
    ? evaluatedRange(values, notEvaluated, serverRange)
    : serverRange;
  const geometry = previousGeometry ?? {
    points: payload.points,
    triangles: payload.triangles,
    face_ids: payload.face_ids,
    bounds: payload.bounds,
    vectors: isDisplacement ? payload.values : payload.displacement ?? null,
  };
  if (!geometry.vectors && (isDisplacement ? payload.values : payload.displacement)) {
    geometry.vectors = isDisplacement ? payload.values : payload.displacement;
  }
  return {
    geometry,
    values,
    notEvaluated,
    range,
  };
}

/**
 * Solver-acceptance limit for one relative equilibrium check, or null when
 * the run's solver saved no mode-dependent limit (the built-in solver rejects
 * anything that would display, so its values always passed acceptance).
 * @param {'force_balance_relative'|'moment_balance_relative'} key
 * @param {{solver?: string, bearing_active_nodes?: number|null}|null} summary
 * @returns {number|null}
 */
export function relativeAcceptance(key, summary) {
  if (typeof summary?.solver !== 'string' || !summary.solver.startsWith('CalculiX')) return null;
  if (key !== 'moment_balance_relative') return CALCULIX_FORCE_TOLERANCE;
  return Number.isFinite(summary.bearing_active_nodes)
    ? CALCULIX_SHAFT_MOMENT_TOLERANCE
    : CALCULIX_MOMENT_TOLERANCE;
}

/**
 * Tone for a relative imbalance: green below the shared noise band, amber
 * for a measurable gap the solver still accepted, red once it exceeds the
 * solver's own acceptance (or the 0.1% display line when no mode limit is
 * known).
 * @param {number} abs absolute relative value
 * @param {number|null} acceptance solver tolerance, null when not applicable
 * @returns {'good'|'warn'|'alert'}
 */
export function relativeCheckTone(abs, acceptance) {
  const alertLine = acceptance ?? 1e-3;
  if (abs > alertLine) return 'alert';
  return abs < 1e-4 ? 'good' : 'warn';
}
