// Geometry used by the editor, setup ledger and 3D overlays. Raw CAD stays in
// the model. Motion records (including pin datum and direction) live in study space.
import { yProjectedFrame } from '../frames.js';
import { formatPreciseNumber } from '../number-format.js';
import { moveAxisThroughFrames } from './part-orientation.js';
import { cross, dot, normalizeVector } from '../viewer/reference-transform.js';

const pinCache = new WeakMap();
const clean = (v) => Number(v.toFixed(8));
export const measurement = (v) => formatPreciseNumber(v, 4);

export function axisLabel(axis) {
  if (!axis) return '—';
  const length = Math.hypot(...axis);
  if (!length) return '—';
  const i = axis.findIndex((v) => Math.abs(v / length) > 1 - 1e-10);
  if (i >= 0) return (axis[i] > 0 ? '+' : '−') + 'XYZ'[i];
  return '(' + axis.map((v) => measurement(v / length)).join(', ') + ')';
}

// Single-body CAD faces lack the analytic normal carried by assembly faces.
// Use the mesh winding, so orbiting the camera never flips a saved direction.
export function planeNormal(model, face) {
  if (face?.type !== 'Plane') return null;
  if (face.outward_normal) return face.outward_normal;
  const index = model.face_ids?.indexOf(face.id);
  const tri = model.triangles?.[index];
  if (!tri) return null;
  const [a, b, c] = tri.map((id) => model.points[id]);
  return normalizeVector(
    cross(
      b.map((v, i) => v - a[i]),
      c.map((v, i) => v - a[i]),
    ),
  );
}

// Transform the axis once into CAD space instead of transforming the whole
// mesh every time an input changes. Use only candidate pin faces for limits.
export function pinGeometry(model, fit, orientation) {
  if (
    !model?.points?.length ||
    !model.face_ids?.length ||
    !model.triangles?.length ||
    !fit?.faces?.length ||
    !fit.axis_direction ||
    !fit.axis_origin_mm ||
    !(Math.hypot(...fit.axis_direction) > 1e-12)
  )
    return null;
  const key = JSON.stringify([fit.axis_direction, fit.axis_origin_mm, orientation, fit.faces]);
  const cached = pinCache.get(model);
  if (cached?.key === key) return cached.value;
  const raw = moveAxisThroughFrames(fit, orientation, null);
  const { x, y, axis } = yProjectedFrame(raw.axis_direction);
  const selected = new Set(fit.faces);
  const points = model.points.map((point) => {
    const delta = point.map((v, i) => v - raw.axis_origin_mm[i]);
    return [dot(delta, x), dot(delta, y), dot(delta, axis)];
  });
  let min = Infinity;
  let max = -Infinity;
  let radius = 0;
  const triangles = model.triangles;
  for (let i = 0; i < triangles.length; ++i) {
    if (!selected.has(model.face_ids[i])) continue;
    for (const id of triangles[i]) {
      const [u, v, z] = points[id];
      min = Math.min(min, z);
      max = Math.max(max, z);
      radius = Math.max(radius, Math.hypot(u, v));
    }
  }
  if (!(max > min)) return null;
  const value = {
    points,
    triangles,
    min: clean(min),
    max: clean(max),
    diameter: clean(2 * radius),
  };
  pinCache.set(model, { key, value });
  return value;
}

export function resolveFit(fit, pin, solved = null) {
  const diameter = fit.pin_outer_diameter_mm ?? solved?.reference_pin_diameter_mm ?? pin?.diameter;
  const gap = fit.fit?.gap_mm ?? solved?.radial_gap_mm;
  const bore = fit.bore_diameter_mm ?? solved?.bore_diameter_mm ?? diameter + 2 * gap;
  const start = fit.engagement_start_mm ?? solved?.engagement_mm?.[0] ?? pin?.min;
  const end = fit.engagement_end_mm ?? solved?.engagement_mm?.[1] ?? pin?.max;
  const direction = fit.axis_direction?.map((v) =>
    fit.insertion_direction === 'negative' ? -v : v,
  );
  const radial = (bore - diameter) / 2;
  const kind = radial < -1e-9 ? 'interference' : radial > 1e-9 ? 'clearance' : 'line to line';
  const span = end - start;
  const tol = pin ? Math.max(0.001, (pin.max - pin.min) * 1e-6) : 0;
  const overlap = pin ? Math.max(0, Math.min(end, pin.max) - Math.max(start, pin.min)) : null;
  const outside = pin && (!overlap || start < pin.min - tol || end > pin.max + tol);
  const full = pin && !outside && Math.abs(overlap - (pin.max - pin.min)) <= tol;
  let issue = '';
  if (!fit.faces?.length) issue = 'Detect the exterior pin faces first.';
  else if (!direction || !(Math.hypot(...direction) > 1e-12) || !fit.axis_origin_mm)
    issue = 'Re-detect the pin to locate its axis.';
  else if (!Number.isFinite(bore) || bore <= 0)
    issue = 'Choose a fit that leaves a positive bore diameter.';
  else if (start != null && end != null && (!Number.isFinite(span) || span <= 0))
    issue = 'Set the engagement end beyond the start.';
  else if (outside)
    issue = `Only ${measurement(overlap)} of ${measurement(span)} mm overlaps the pin. Re-detect the pin or use limits within ${measurement(pin.min)} to ${measurement(pin.max)} mm.`;
  else if (pin && diameter && Math.abs(pin.diameter - diameter) > Math.max(0.001, diameter * 1e-5))
    issue =
      'The detected diameter and pin axis disagree. Re-detect the pin in its current orientation.';
  else if ([fit.friction_mu, fit.static_friction_mu].some((v) => v != null && (!(v >= 0) || v > 2)))
    issue = 'Use friction coefficients between 0 and 2.';
  return {
    diameter,
    bore,
    start,
    end,
    span,
    direction,
    radial,
    kind,
    overlap,
    full,
    outside,
    issue,
  };
}

export function fitOverlay(fit, pin, solved) {
  const { bore, start, end, radial, direction, outside, issue } = resolveFit(fit, pin, solved);
  // Keep a misplaced sleeve visible so the user can see which end overhangs.
  // Validation still blocks confirming and solving an out-of-bounds interval.
  if (
    fit.enabled === false ||
    (issue && !outside) ||
    !Number.isFinite(end - start) ||
    !(end > start && bore > 0 && Number.isFinite(bore)) ||
    !direction ||
    !fit.axis_origin_mm
  )
    return null;
  return {
    id: fit.id,
    name: fit.name,
    axis_direction: fit.axis_direction,
    axis_origin_mm: fit.axis_origin_mm,
    bore_diameter_mm: bore,
    radial_gap_mm: radial,
    engagement_start_mm: start,
    engagement_end_mm: end,
    insertion_direction: direction,
    engaged: solved?.engaged === true,
  };
}

// Keep eligibility independent of visibility. A hidden guide must still be
// available in Setup controls, including for runs with no surface forces.
export function motionOverlays(physical, { model, summary, activeId, editingFit } = {}) {
  const motions = (physical?.prescribed_displacements ?? []).filter((item) => {
    if (item.enabled === false || !item.faces?.length) return false;
    if (item.mode === 'face_normal') return true;
    const direction = item.mode === 'linear' ? item.direction : item.axis_direction;
    return direction && Math.hypot(...direction) > 1e-12 && (item.mode === 'linear' || item.axis_origin_mm);
  }).map((item) => ({ ...item, active: activeId === item.id }));
  const fits = (physical?.interference_fits ?? []).map((item) => {
    // A saved run owns its engagement window. The pressure footprint can be smaller.
    const solved = summary?.interference_fits?.find((row) => row.id === item.id);
    const pin = model ? pinGeometry(model, item, physical.part_orientation) : null;
    const overlay = fitOverlay(item, pin, solved);
    return overlay && { ...overlay, active: Boolean(editingFit) };
  }).filter(Boolean);
  return { motions, fits };
}

export function motionSetupIssue(model, physical) {
  for (const item of physical.prescribed_displacements ?? []) {
    if (!item.faces?.length)
      return `Choose faces for ${item.name || item.id} or remove the empty displacement.`;
    const vector = item.mode === 'linear' ? item.direction : item.axis_direction;
    if (item.mode !== 'face_normal' && (!vector || !(Math.hypot(...vector) > 1e-12)))
      return `Choose a nonzero direction for ${item.name || item.id}.`;
    if (['radial', 'angular'].includes(item.mode) && !item.axis_origin_mm)
      return `Set an axis origin for ${item.name || item.id}.`;
  }
  for (const fit of physical.interference_fits ?? []) {
    if (fit.enabled === false) continue;
    const pin = pinGeometry(model, fit, physical.part_orientation);
    if (!pin && model?.triangles?.length) return 'Re-detect the pin to refresh its exterior faces.';
    const { issue } = resolveFit(fit, pin);
    if (issue) return issue;
  }
  return '';
}
