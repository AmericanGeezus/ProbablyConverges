// Shared by Summary, the saved setup receipt and Compare. Only read frozen run data.
import { formatPreciseNumber } from '../number-format.js';
import { PD_MODES } from './prescribed-displacements.js';

function hasMotion(physical) {
  return ['prescribed_displacements', 'interference_fits'].some(key =>
    physical?.[key]?.some(item => item.enabled !== false));
}

// Older normalized snapshots carry a placeholder force with no selected faces.
export function placeholderLoad(p) {
  return hasMotion(p) && !p.offset_load && !p.load_faces?.length &&
    !p.amount && !p.loads?.some(l => l.kind !== 'self_weight');
}

export function motionSetup(physical) {
  const fields = new Map();
  function add(key, label, value, text = String(value)) {
    if (value != null) fields.set(key, { label, value, text });
  }
  function geometry(item, key, title) {
    const faces = [...(item.faces ?? [])].sort((a, b) => a - b);
    add(key + '_faces', title + ' faces', faces, faces.length + ' selected');
    for (const [field, label] of [['direction', 'direction'], ['axis_direction', 'axis'], ['axis_origin_mm', 'origin (mm)']]) {
      const vector = item[field];
      if (vector) add(key + '_' + field, title + ' ' + label, vector, vector.map(x => formatPreciseNumber(x)).join(', '));
    }
  }
  for (const m of physical?.prescribed_displacements ?? []) {
    const title = m.id;
    const key = 'pd_' + m.id;
    add(key + '_name', title + ' label', m.name);
    add(key, title + ' motion', [m.mode, m.coupling, m.enabled !== false],
      (m.enabled === false ? 'Off · ' : '') + (PD_MODES[m.mode]?.label ?? m.mode) +
      (m.coupling === 'rigid' ? ' · Move together' : ' · Local travel'));
    add(key + '_amount', title + (m.mode === 'angular' ? ' angle' : ' travel'), m.amount,
      formatPreciseNumber(m.amount) + (m.mode === 'angular' ? '°' : ' mm'));
    geometry(m, key, title);
  }
  const f = physical?.interference_fits?.[0];
  if (f) {
    add('fit', 'Virtual bore', f.enabled !== false, f.enabled === false ? 'Off' : 'Rigid');
    if (f.fit) add('gap', 'Signed fit', [f.fit.gap_mm, f.fit.convention],
      f.fit.entered_value + ' ' + f.fit.unit + ' · ' + f.fit.convention);
    add('bore', 'Bore diameter', f.bore_diameter_mm, formatPreciseNumber(f.bore_diameter_mm) + ' mm');
    add('pin', 'Pin diameter', f.pin_outer_diameter_mm, formatPreciseNumber(f.pin_outer_diameter_mm) + ' mm');
    const start = f.engagement_start_mm, end = f.engagement_end_mm;
    add('engagement', 'Engagement', [start, end], start == null && end == null ? 'Full length' :
      (start == null ? 'Start' : start + ' mm') + ' → ' + (end == null ? 'end' : end + ' mm'));
    add('push', 'Insertion', f.insertion_direction, f.insertion_direction === 'negative' ? 'Against axis' : 'Along axis');
    add('surfaces', 'Surfaces', f.friction_label);
    add('slide', 'Sliding friction', f.friction_mu);
    add('static', 'Breakaway friction', f.static_friction_mu ?? f.friction_mu);
    geometry(f, 'fit', 'Pin');
  }
  return fields;
}

export function fitValues(fit) {
  if (!fit) return {};
  const derived = fit.derived_estimates ?? {};
  return {
    normal: fit.total_normal_force_n,
    radial: fit.radial_compression_force_n,
    compression: fit.achieved_radial_compression_mm?.mean,
    maxCompression: fit.achieved_radial_compression_mm?.max,
    contraction: fit.inner_bore_contraction_mm,
    area: fit.contact_area_mm2,
    coverage: fit.nominal_bore_area_mm2 > 0 && Number.isFinite(fit.contact_area_mm2)
      ? 100 * fit.contact_area_mm2 / fit.nominal_bore_area_mm2 : null,
    nominal: fit.nominal_bore_area_mean_pressure_mpa,
    patch: fit.active_contact_area_mean_pressure_mpa ?? fit.mean_contact_pressure_mpa,
    peak: fit.max_contact_pressure_mpa,
    pull: derived.estimated_extraction_sliding_force_n,
    release: derived.estimated_extraction_breakaway_force_n,
    twist: derived.estimated_breakaway_torque_nmm,
    turning: derived.estimated_sliding_torque_nmm,
  };
}

export const fitMetrics = [
  ['normal', 'Total normal force', 'N'],
  ['radial', 'Radial force', 'N'],
  ['compression', 'Mean compression', 'mm'],
  ['maxCompression', 'Max compression', 'mm'],
  ['contraction', 'Inner radius loss', 'mm'],
  ['area', 'Contact area', 'mm²'],
  ['coverage', 'Area / full bore', '%'],
  ['nominal', 'Full bore mean', 'MPa'],
  ['patch', 'Active patch mean', 'MPa'],
  ['peak', 'Peak pressure', 'MPa'],
];
export const resistanceMetrics = [
  ['pull', 'Pull · sliding', 'N'],
  ['release', 'Pull · breakaway', 'N'],
  ['twist', 'Twist · breakaway', 'N·mm'],
  ['turning', 'Twist · sliding', 'N·mm'],
];

export function motionMetrics(pd) {
  const angular = pd.mode === 'angular';
  const motion = angular ? '°' : 'mm';
  const effort = angular ? 'N·mm' : 'N';
  const achieved = pd['achieved_displacement_mean_' + (angular ? 'deg' : 'mm')];
  return [
    ['applied', angular ? 'Applied torque' : 'Applied effort', effort, pd.applied_effort],
    ['opposing', 'Opposing reaction', effort, pd.opposing_reaction],
    ['target', 'Requested', motion, pd.amount],
    ['achieved', 'Achieved mean', motion, achieved],
  ];
}

// Never extrapolate to an unsaved unloaded state. Work covers the sampled interval only.
export function motionHistory(pd) {
  const points = pd.curve ?? [];
  if (pd.coupling === 'rigid' && !pd.curve_basis) return null;
  if (points.length < 2 || !points.every(p => Number.isFinite(p.displacement) && Number.isFinite(p.effort))) return null;
  const last = points.at(-1);
  // Older rigid-rotation histories used undeformed moment arms.
  if (Number.isFinite(pd.applied_effort) &&
      Math.abs(last.effort - pd.applied_effort) > 1e-5 * Math.max(1, Math.abs(pd.applied_effort))) return null;
  const scale = pd.mode === 'angular' ? Math.PI / 180 : 1;
  let work = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    work += (b.displacement - a.displacement) * scale * (a.effort + b.effort) / 2;
  }
  const travel = (last.displacement - points[0].displacement) * scale;
  return { points, work, stiffness: Math.abs(travel) > 1e-12 ? (last.effort - points[0].effort) / travel : null };
}
