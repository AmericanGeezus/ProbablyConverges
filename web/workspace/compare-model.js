import { fitMetrics, fitValues, resistanceMetrics, motionMetrics, motionSetup, placeholderLoad } from './motion-results.js';
import { rigidWallAxisLabel } from './rigid-walls.js';
import { INSERTION_FORCES, insertionForceN } from './interference-fit.js';
import { formatCount, formatFoundationStiffnessPair, formatMeshQuality, formatNumber, formatPreciseNumber } from '../number-format.js';
import { printSettingsOf } from './print-settings.js';
import { pairKey } from './connection-groups.js';
import { compareContactPairEvidence } from './connection-results.js';
import { formatLoadAmount, loadDisplayAmount, loadDisplayUnit } from './load-units.js';

// Pure data and comparison logic for side-by-side study run comparison.
// Scoped strictly to completed runs within a single study.

const NON_COMPARE_FIELDS = new Set(['setup_supports', 'applied_fixed_supports']);

const FIELD_ORDER = [
  'displacement',
  'von_mises',
  'layer_demand',
  'layer_opening',
  'layer_shear',
  'yield_demand',
  'plastic_strain',
];

/**
 * Completed runs belonging to or referenced in a study.
 * @param {any} study
 */
export function completedStudyRuns(study) {
  return (study?.runs ?? []).filter((run) => run && run.state === 'complete');
}

/**
 * Resolve the effective Baseline and Variant run IDs inside one study.
 * Baseline defaults to `study.baseline_run_id` (or the first completed run).
 * Variant defaults to the currently viewed run when it differs from Baseline,
 * otherwise the most recent completed run other than Baseline.
 */
export function resolveComparePair(study, { currentRunId = null, baselineId = null, variantId = null } = {}) {
  const runs = completedStudyRuns(study);
  if (runs.length < 2) return { baselineId: null, variantId: null, runs };

  const valid = new Set(runs.map((r) => r.id));
  const chronological = [...runs].sort((a, b) => String(a.created ?? '').localeCompare(String(b.created ?? '')));
  const defaultBaseline = (study?.baseline_run_id && valid.has(study.baseline_run_id))
    ? study.baseline_run_id
    : chronological[0].id;

  let baseline = baselineId && valid.has(baselineId) ? baselineId : defaultBaseline;
  let variant = variantId && valid.has(variantId) && variantId !== baseline ? variantId : null;

  if (!variant) {
    if (currentRunId && valid.has(currentRunId) && currentRunId !== baseline) {
      variant = currentRunId;
    } else {
      // `study.runs` is ordered newest-first by backend; pick newest != baseline.
      variant = runs.find((r) => r.id !== baseline)?.id ?? null;
    }
  }
  if (!variant || baseline === variant) {
    baseline = defaultBaseline;
    variant = runs.find((r) => r.id !== baseline)?.id ?? null;
  }

  return { baselineId: baseline, variantId: variant, runs };
}

/**
 * Compute fields shared by both runs, plus any fields available in only one run.
 * @param {Array<{id: string, label: string, unit: string}>} baselineFields
 * @param {Array<{id: string, label: string, unit: string}>} variantFields
 */
export function sharedCompareFields(baselineFields = [], variantFields = []) {
  const bMap = new Map(
    baselineFields.filter((f) => f?.id && !NON_COMPARE_FIELDS.has(f.id)).map((f) => [f.id, f]),
  );
  const vMap = new Map(
    variantFields.filter((f) => f?.id && !NON_COMPARE_FIELDS.has(f.id)).map((f) => [f.id, f]),
  );

  const shared = [];
  const onlyBaseline = [];
  const onlyVariant = [];

  for (const [id, field] of bMap) {
    if (vMap.has(id)) shared.push(field);
    else onlyBaseline.push(field);
  }
  for (const [id, field] of vMap) {
    if (!bMap.has(id)) onlyVariant.push(field);
  }

  const rank = (id) => {
    const idx = FIELD_ORDER.indexOf(id);
    return idx === -1 ? 999 : idx;
  };
  shared.sort((a, b) => rank(a.id) - rank(b.id) || a.label.localeCompare(b.label));

  return { shared, onlyBaseline, onlyVariant };
}

/**
 * Compute a unified [min, max] range across Baseline and Variant.
 * @param {{min: number, max: number}|null} baselineRange
 * @param {{min: number, max: number}|null} variantRange
 * @param {'combined'|'baseline'} mode
 */
export function unifiedCompareRange(baselineRange, variantRange, mode = 'combined') {
  const valid = (r) => r && Number.isFinite(r.min) && Number.isFinite(r.max);
  if (mode === 'baseline' && valid(baselineRange)) {
    return { min: baselineRange.min, max: baselineRange.max };
  }
  if (valid(baselineRange) && valid(variantRange)) {
    return {
      min: Math.min(baselineRange.min, variantRange.min),
      max: Math.max(baselineRange.max, variantRange.max),
    };
  }
  if (valid(baselineRange)) return { min: baselineRange.min, max: baselineRange.max };
  if (valid(variantRange)) return { min: variantRange.min, max: variantRange.max };
  return null;
}

const DELTA_DUST = 1e-12;
const qualityFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

function matrixValue(value, meshQuality, count) {
  if (!Number.isFinite(value)) return '—';
  if (count) return formatCount(value);
  if (!meshQuality) return formatNumber(value);
  if (value !== 0 && Math.abs(value) < 0.001) return value < 0 ? '>−0.001' : '<0.001';
  return qualityFormat.format(value === 0 ? 0 : value);
}

function signed(value, text) {
  return value < 0 ? `−${text}` : value > 0 ? `+${text}` : text;
}

function matrixDelta(delta, meshQuality, count) {
  const magnitude = Math.abs(delta);
  const floor = meshQuality ? 0.001 : 0.01;
  if (magnitude > 0 && magnitude < floor - DELTA_DUST) return `<${floor}`;
  // Subtraction can put an exact display step just below the floor.
  const value = magnitude === 0 ? 0 : Math.max(magnitude, floor);
  return signed(delta, matrixValue(value, meshQuality, count));
}

function deltaTooltip(delta, baseline, unit) {
  const suffix = unit === '%' ? 'percentage points' : unit;
  const difference = signed(delta, formatPreciseNumber(Math.abs(delta)));
  const label = `Δ ${difference}${suffix ? ' ' + suffix : ''}`;
  if (baseline === 0) return label;
  const relative = delta / Math.abs(baseline) * 100;
  if (!Number.isFinite(relative)) return label;
  return `${label} · ${signed(relative, formatPreciseNumber(Math.abs(relative), 2))}% relative to baseline`;
}

function metricRow({
  id,
  group,
  label,
  fullLabel = null,
  unit,
  baseVal,
  varVal,
  count = false,
  lowerIsBetter = true,
  fieldId = null,
  isReference = false,
  meshQuality = false,
}) {
  const hasB = Number.isFinite(baseVal);
  const hasV = Number.isFinite(varVal);
  if (!hasB && !hasV) return null;

  const rawDelta = hasB && hasV ? varVal - baseVal : NaN;
  const delta = Math.abs(rawDelta) <= DELTA_DUST ? 0 : rawDelta;
  const shared = isReference && hasB && hasV && Math.abs(rawDelta) < 1e-6;
  const showDelta = !shared && Number.isFinite(delta);
  const differs = isReference && !shared;

  let tone = 'neutral';
  if (!isReference && showDelta && delta !== 0) {
    if (lowerIsBetter === true) tone = delta < 0 ? 'improved' : 'higher';
    else if (lowerIsBetter === false) tone = delta > 0 ? 'improved' : 'higher';
  }

  return {
    id,
    group,
    label,
    fullLabel: fullLabel ?? label,
    unit,
    fieldId,
    isReference,
    shared,
    differs,
    baselineValue: hasB ? baseVal : null,
    variantValue: hasV ? varVal : null,
    baselineText: matrixValue(baseVal, meshQuality, count),
    variantText: shared ? '—' : matrixValue(varVal, meshQuality, count),
    deltaText: showDelta ? matrixDelta(delta, meshQuality, count) : '—',
    deltaTitle: shared ? 'Identical in Baseline and Variant' : (showDelta ? deltaTooltip(delta, baseVal, unit) : ''),
    tone,
  };
}

function extractLayerPeak(summary, key) {
  const direct = summary?.layer_indicators?.[key]?.value;
  if (Number.isFinite(direct)) return direct;
  const instances = summary?.assembly?.instances;
  if (!Array.isArray(instances)) return undefined;
  let best = -Infinity;
  for (const body of instances) {
    const val = body?.layer_peaks?.[key];
    if (Number.isFinite(val) && val > best) best = val;
  }
  return Number.isFinite(best) ? best : undefined;
}

function extractLayerProps(physical) {
  if (physical?.layer_orientation?.properties) return physical.layer_orientation.properties;
  const aa = physical?.assembly_assignments;
  if (!aa || typeof aa !== 'object') return {};
  for (const assignment of Object.values(aa)) {
    if (assignment?.layer_orientation?.properties) return assignment.layer_orientation.properties;
  }
  return {};
}

function arrangementMetrics(a, b) {
  const result = [];
  const fitA = fitValues(a.interference_fits?.[0]), fitB = fitValues(b.interference_fits?.[0]);
  for (const [group, metrics] of [['Seated fit', fitMetrics], ['Seated resistance estimates', resistanceMetrics]]) {
    for (const [key, label, unit] of metrics) {
      // Sub-millimetre fit differences disappear at the ordinary two-place precision.
      const scale = value => unit === 'mm' && Number.isFinite(value) ? value * 1000 : value;
      result.push(metricRow({
        id: 'fit_' + key, group, label, unit: unit === 'mm' ? 'µm' : unit,
        baseVal: scale(fitA[key]), varVal: scale(fitB[key]), lowerIsBetter: null,
      }));
    }
  }
  // Item IDs are local to a setup. Never pair unlike modes or force with torque.
  const indexed = s => new Map((s.prescribed_displacements ?? []).map(pd => [pd.id + '_' + pd.mode, pd]));
  const left = indexed(a), right = indexed(b);
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const pd = left.get(key) ?? right.get(key);
    const group = pd.id + ' · ' + pd.mode.replace('_', ' ');
    const values = item => new Map(item ? motionMetrics(item).map(([id,,, value]) => [id, value]) : []);
    const l = values(left.get(key)), r = values(right.get(key));
    for (const [id, label, unit] of motionMetrics(pd)) result.push(metricRow({
      id: key + '_' + id, group, label, unit, baseVal: l.get(id), varVal: r.get(id), lowerIsBetter: null,
    }));
  }
  return result;
}

/**
 * Build structured comparison rows for the Compare Summary matrix.
 * References live in their own group rows (shared shown once; differing flagged).
 */
export function buildCompareMetrics(baseline, variant) {
  const sB = baseline?.summary ?? {};
  const sV = variant?.summary ?? {};
  const pB = baseline?.receipt?.physical ?? {};
  const pV = variant?.receipt?.physical ?? {};
  const lpB = extractLayerProps(pB);
  const lpV = extractLayerProps(pV);

  const yieldRefB = lpB.yield_mpa ?? pB.material?.strength_mpa ?? null;
  const yieldRefV = lpV.yield_mpa ?? pV.material?.strength_mpa ?? null;

  const rows = [
    metricRow({
      id: 'displacement',
      group: 'Primary response',
      label: 'Movement',
      fullLabel: 'Peak movement',
      unit: 'mm',
      fieldId: 'displacement',
      baseVal: sB.max_displacement_mm,
      varVal: sV.max_displacement_mm,
      lowerIsBetter: sB.prescribed_displacements?.length || sV.prescribed_displacements?.length ? null : true,
    }),
    metricRow({
      id: 'von_mises',
      group: 'Primary response',
      label: 'Stress',
      fullLabel: 'Peak material stress (von Mises)',
      unit: 'MPa',
      fieldId: 'von_mises',
      baseVal: sB.max_von_mises_mpa,
      varVal: sV.max_von_mises_mpa,
      lowerIsBetter: true,
    }),
    metricRow({
      id: 'yield_demand',
      group: 'Primary response',
      label: 'Yield',
      fullLabel: 'Peak yield onset',
      unit: '%',
      fieldId: 'yield_demand',
      baseVal: extractLayerPeak(sB, 'yield_demand'),
      varVal: extractLayerPeak(sV, 'yield_demand'),
      lowerIsBetter: true,
    }),
    metricRow({
      id: 'plastic_strain',
      group: 'Primary response',
      label: 'Strain',
      fullLabel: 'Peak equivalent plastic strain',
      unit: '%',
      fieldId: 'plastic_strain',
      baseVal: sB.max_equivalent_plastic_strain_percent,
      varVal: sV.max_equivalent_plastic_strain_percent,
      lowerIsBetter: true,
    }),
    ...INSERTION_FORCES.map(({ key, label, description }) => metricRow({
      id: key,
      group: 'Insertion force · seated estimates',
      label,
      fullLabel: description,
      unit: 'N',
      baseVal: insertionForceN(sB.interference_fits?.[0], key),
      varVal: insertionForceN(sV.interference_fits?.[0], key),
      lowerIsBetter: null,
    })),
    ...arrangementMetrics(sB, sV),
    metricRow({
      id: 'layer_demand',
      group: 'Layer indicators',
      label: 'Demand',
      fullLabel: 'Peak layer demand',
      unit: '%',
      fieldId: 'layer_demand',
      baseVal: extractLayerPeak(sB, 'layer_demand'),
      varVal: extractLayerPeak(sV, 'layer_demand'),
      lowerIsBetter: true,
    }),
    metricRow({
      id: 'layer_opening',
      group: 'Layer indicators',
      label: 'Opening',
      fullLabel: 'Peak layer opening stress',
      unit: 'MPa',
      fieldId: 'layer_opening',
      baseVal: extractLayerPeak(sB, 'layer_opening'),
      varVal: extractLayerPeak(sV, 'layer_opening'),
      lowerIsBetter: true,
    }),
    metricRow({
      id: 'layer_shear',
      group: 'Layer indicators',
      label: 'Shear',
      fullLabel: 'Peak layer shear stress',
      unit: 'MPa',
      fieldId: 'layer_shear',
      baseVal: extractLayerPeak(sB, 'layer_shear'),
      varVal: extractLayerPeak(sV, 'layer_shear'),
      lowerIsBetter: true,
    }),
    metricRow({
      id: 'ref_yield',
      group: 'References',
      label: 'Yield ref',
      fullLabel: 'Material yield reference',
      unit: 'MPa',
      baseVal: yieldRefB,
      varVal: yieldRefV,
      isReference: true,
    }),
    metricRow({
      id: 'ref_opening',
      group: 'References',
      label: 'Opening ref',
      fullLabel: 'Layer opening strength proxy',
      unit: 'MPa',
      baseVal: lpB.layer_tensile_mpa,
      varVal: lpV.layer_tensile_mpa,
      isReference: true,
    }),
    metricRow({
      id: 'ref_shear',
      group: 'References',
      label: 'Shear ref',
      fullLabel: 'Layer shear reference',
      unit: 'MPa',
      baseVal: lpB.layer_shear_mpa,
      varVal: lpV.layer_shear_mpa,
      isReference: true,
    }),
    metricRow({
      id: 'min_mesh_quality',
      group: 'Mesh & model',
      label: 'Min quality',
      fullLabel: 'Minimum mesh quality',
      unit: '',
      baseVal: sB.min_mesh_quality,
      varVal: sV.min_mesh_quality,
      meshQuality: true,
      lowerIsBetter: null,
    }),
    metricRow({
      id: 'elements',
      group: 'Mesh & model',
      label: 'Tetrahedra',
      fullLabel: 'Tetrahedral element count',
      unit: '',
      baseVal: sB.elements,
      varVal: sV.elements,
      count: true,
      lowerIsBetter: null,
    }),
  ].filter(Boolean);

  return rows;
}

const RAW_DIFF_TOL = 1e-9;

function rawValuesDiffer(a, b) {
  if (a === b) return false;
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isFinite(a) && Number.isFinite(b)) return Math.abs(a - b) > RAW_DIFF_TOL;
    return !(Number.isNaN(a) && Number.isNaN(b));
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length !== b.length || a.some((v, i) => rawValuesDiffer(v, b[i]));
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      if (rawValuesDiffer(a[key], b[key])) return true;
    }
    return false;
  }
  return true;
}

function fmtExactNum(val, unit = '') {
  if (!Number.isFinite(val)) return '—';
  const text = formatPreciseNumber(val, 4);
  return unit ? `${text} ${unit}` : text;
}

function fmtNormal(normal, exact = false) {
  if (!Array.isArray(normal) || normal.length !== 3) return '';
  const fmt = exact ? (n) => formatPreciseNumber(Number(n), 4) : (n) => formatNumber(Number(n), 2);
  return `[${normal.map(fmt).join(', ')}]`;
}

function fmtOrientation(physical, exact = false) {
  const lo = physical?.layer_orientation;
  if (!lo) return 'Isotropic (no print bed)';
  const face = Number.isInteger(lo.face) ? `Face ${lo.face}` : 'Custom axis';
  const build = fmtNormal(lo.build_direction, exact);
  return build ? `${face} · ${build}` : face;
}

function fmtExactLoadAmount(load) {
  const display = loadDisplayAmount(load);
  if (!Number.isFinite(display)) return '';
  const unit = loadDisplayUnit(load);
  const multiplier = Number.isFinite(load?.multiplier) ? load.multiplier : 1;
  const suffix = Math.abs(multiplier - 1) > 1e-9 ? ` ×${formatPreciseNumber(multiplier, 4)}` : '';
  return `${formatPreciseNumber(display, 4)} ${unit.symbol}${suffix}`;
}

function fmtSingleLoad(load, exact = false) {
  if (!load) return 'None';
  const kind = load.load_kind ?? load.kind ?? load.type ?? 'load';
  const faces = Array.isArray(load.load_faces ?? load.faces) ? (load.load_faces ?? load.faces).length : 0;
  const faceStr = faces > 0 ? ` (${formatCount(faces)} face${faces === 1 ? '' : 's'})` : '';
  const amountStr = exact ? fmtExactLoadAmount(load) : formatLoadAmount(load, { multiplierPrecision: 2 });
  const dirVec = fmtNormal(load.direction, exact);
  const dirStr = dirVec ? ` · ${dirVec}` : '';
  return [amountStr, kind].filter(Boolean).join(' ') + faceStr + dirStr || 'Configured';
}

function rawLoadSignature(load) {
  if (!load) return null;
  const faces = Array.isArray(load.load_faces ?? load.faces)
    ? [...new Set((load.load_faces ?? load.faces).map(Number).filter(Number.isFinite))].sort((a, b) => a - b)
    : [];
  return {
    kind: load.load_kind ?? load.kind ?? load.type ?? null,
    unit: load.load_unit ?? load.unit ?? null,
    amount: Number.isFinite(load.amount) ? load.amount : null,
    entered_amount: Number.isFinite(load.entered_amount) ? load.entered_amount : null,
    multiplier: Number.isFinite(load.multiplier) ? load.multiplier : 1,
    direction: Array.isArray(load.direction) ? load.direction.map(Number) : null,
    faces,
  };
}

function rawPrimaryLoad(physical) {
  if (placeholderLoad(physical)) return null;
  if (physical?.offset_load) {
    const ol = physical.offset_load;
    const physicalHasAmount = Number.isFinite(physical.amount) || Number.isFinite(physical.entered_amount);
    const legacyHasAmount = Number.isFinite(ol?.amount) || Number.isFinite(ol?.entered_amount);
    const load = physicalHasAmount || !legacyHasAmount ? physical : ol;
    return { offset: true, load: rawLoadSignature(load), offset_load: ol };
  }
  if (physical?.load_kind || Number.isFinite(physical?.amount) || physical?.load_faces?.length) {
    return rawLoadSignature(physical);
  }
  if (Array.isArray(physical?.loads) && physical.loads.length) {
    return rawLoadSignature(physical.loads[0]);
  }
  return null;
}

function fmtPrimaryLoad(physical, exact = false) {
  if (placeholderLoad(physical)) return 'None';
  if (physical?.offset_load) {
    const ol = physical.offset_load;
    // Real saved runs and drafts keep the load amount/unit on the physical
    // record. Only legacy offset specs nested the amount under `offset_load`,
    // so prefer whichever record actually carries the amount.
    const physicalHasAmount = Number.isFinite(physical.amount) || Number.isFinite(physical.entered_amount);
    const legacyHasAmount = Number.isFinite(ol?.amount) || Number.isFinite(ol?.entered_amount);
    const load = physicalHasAmount || !legacyHasAmount ? physical : ol;
    const amountText = exact ? fmtExactLoadAmount(load) : formatLoadAmount(load);
    return amountText ? `${amountText} offset / shaft load` : 'Offset / shaft load';
  }
  if (physical?.load_kind || Number.isFinite(physical?.amount) || physical?.load_faces?.length) {
    return fmtSingleLoad(physical, exact);
  }
  if (Array.isArray(physical?.loads) && physical.loads.length) {
    return fmtSingleLoad(physical.loads[0], exact);
  }
  return 'None';
}

function rawAdditionalLoads(physical) {
  const extra = Array.isArray(physical?.additional_loads)
    ? physical.additional_loads
    : (Array.isArray(physical?.loads) && physical.loads.length > 1 ? physical.loads.slice(1) : []);
  return extra.length ? extra.map(rawLoadSignature) : null;
}

function fmtAdditionalLoads(physical, exact = false) {
  const extra = Array.isArray(physical?.additional_loads)
    ? physical.additional_loads
    : (Array.isArray(physical?.loads) && physical.loads.length > 1 ? physical.loads.slice(1) : []);
  if (!extra.length) return null;
  return extra.map((l) => fmtSingleLoad(l, exact)).join('; ');
}

function faceCount(list, fallback) {
  const arr = Array.isArray(list) ? list : (Array.isArray(fallback) ? fallback : []);
  return arr.length;
}

function fmtFaceCount(count) {
  return count > 0 ? `${formatCount(count)} face${count === 1 ? '' : 's'}` : 'None';
}

/** Canonical support faces from the flat key, else the kind entry in `supports[]`. */
function supportFaces(physical, kind, flatKey) {
  const flat = physical?.[flatKey];
  if (Array.isArray(flat)) return flat;
  const entry = Array.isArray(physical?.supports)
    ? physical.supports.find((support) => support.kind === kind)
    : null;
  return Array.isArray(entry?.faces) ? entry.faces : [];
}

function fmtSolverName(solver) {
  if (!solver) return 'CalculiX';
  if (solver === 'calculix-static') return 'CalculiX static';
  return String(solver);
}

function fmtMpa(val) {
  return Number.isFinite(val) ? `${formatNumber(val)} MPa` : '—';
}

function summarizeAssignment(a) {
  if (!a || typeof a !== 'object') return null;
  const m = a.material ?? {};
  const lo = a.layer_orientation ?? null;
  const lp = lo?.properties ?? null;
  const rawPc = a.print_configuration ?? lo?.print_configuration ?? null;
  const pc = printSettingsOf(rawPc);
  const yieldVal = lp?.yield_mpa ?? m.strength_mpa ?? null;
  return {
    material: m.name ?? m.id ?? '—',
    young_mpa: Number.isFinite(m.young_mpa) ? `${formatNumber(m.young_mpa)} MPa` : null,
    poisson: Number.isFinite(m.poisson) ? formatNumber(m.poisson) : null,
    hasLayer: Boolean(lo && lp),
    exy: fmtMpa(lp?.e_in_plane_mpa),
    ez: fmtMpa(lp?.e_through_mpa),
    gxz: fmtMpa(lp?.g_in_through_mpa),
    opening: fmtMpa(lp?.layer_tensile_mpa),
    shear: fmtMpa(lp?.layer_shear_mpa),
    yieldRef: fmtMpa(yieldVal),
    plasticity: a.plasticity ? 'Enabled' : 'Off',
    hasPrintConfig: Boolean(pc),
    infill: pc && Number.isFinite(pc.infill_percent) ? `${pc.infill_percent}% ${pc.pattern ?? 'infill'}` : 'Solid / none',
    walls: pc && Number.isFinite(pc.wall_count)
      ? `${pc.wall_count} × ${Number.isFinite(pc.line_width_mm) ? `${pc.line_width_mm} mm` : 'default'}`
      : '—',
    nearWall: pc ? (pc.near_wall_correction ? 'Enabled' : 'Off') : '—',
    raw: {
      material: m.name ?? m.id ?? null,
      young_mpa: Number.isFinite(m.young_mpa) ? m.young_mpa : null,
      poisson: Number.isFinite(m.poisson) ? m.poisson : null,
      hasLayer: Boolean(lo && lp),
      exy: Number.isFinite(lp?.e_in_plane_mpa) ? lp.e_in_plane_mpa : null,
      ez: Number.isFinite(lp?.e_through_mpa) ? lp.e_through_mpa : null,
      gxz: Number.isFinite(lp?.g_in_through_mpa) ? lp.g_in_through_mpa : null,
      opening: Number.isFinite(lp?.layer_tensile_mpa) ? lp.layer_tensile_mpa : null,
      shear: Number.isFinite(lp?.layer_shear_mpa) ? lp.layer_shear_mpa : null,
      yieldRef: Number.isFinite(yieldVal) ? yieldVal : null,
      plasticity: Boolean(a.plasticity),
      hasPrintConfig: Boolean(pc),
      infill: pc ? [pc.infill_percent ?? null, pc.pattern ?? null] : null,
      walls: pc ? [pc.wall_count ?? null, pc.line_width_mm ?? null] : null,
      nearWall: pc ? Boolean(pc.near_wall_correction) : null,
    },
  };
}

function summaryInstanceNameMap(summary) {
  const map = new Map();
  for (const inst of summary?.assembly?.instances ?? []) {
    if (Number.isInteger(inst?.id) && inst.name) map.set(inst.id, inst.name);
  }
  return map;
}

function summarizeConnections(connections) {
  if (!Array.isArray(connections) || !connections.length) return null;
  let bonded = 0;
  let contact = 0;
  const frictions = new Set();
  for (const c of connections) {
    if (c?.behavior === 'bonded') bonded += 1;
    else if (c?.behavior === 'contact') {
      contact += 1;
      const friction = c?.parameters?.friction;
      const mu = friction?.mode === 'coulomb'
        ? friction.mu
        : (c?.parameters?.friction_coefficient ?? c?.friction_coefficient);
      if (Number.isFinite(mu)) frictions.add(mu);
    }
  }
  const sortedFrictions = [...frictions].sort((a, b) => a - b);
  return {
    bonded: formatCount(bonded),
    contact: formatCount(contact),
    rawFriction: sortedFrictions.length ? sortedFrictions : null,
    friction: sortedFrictions.length ? sortedFrictions.map((v) => `μ = ${formatNumber(v)}`).join(', ') : null,
  };
}

/**
 * Identify shared unordered connection pairs on the same geometry whose
 * primary / secondary roles are reversed between Baseline and Variant.
 */
export function diffConnectionRoles(
  baselineConnections,
  variantConnections,
  { sameGeometry = false, baselineSummary = null, variantSummary = null } = {},
) {
  if (!sameGeometry || !Array.isArray(baselineConnections) || !Array.isArray(variantConnections)) {
    return [];
  }
  const byKeyB = new Map();
  for (const conn of baselineConnections) {
    if (!conn?.primaryFaceRef || !conn?.secondaryFaceRef) continue;
    byKeyB.set(pairKey(conn), conn);
  }
  const names = new Map([
    ...summaryInstanceNameMap(variantSummary),
    ...summaryInstanceNameMap(baselineSummary),
  ]);
  const reversed = [];
  for (const connV of variantConnections) {
    if (!connV?.primaryFaceRef || !connV?.secondaryFaceRef) continue;
    const key = pairKey(connV);
    const connB = byKeyB.get(key);
    if (!connB) continue;
    const bP = connB.primaryFaceRef;
    const bS = connB.secondaryFaceRef;
    const vP = connV.primaryFaceRef;
    const vS = connV.secondaryFaceRef;
    if (bP.face_id !== vP.face_id || bP.instance_id !== vP.instance_id) {
      reversed.push({
        key,
        baselinePrimaryFace: bP.face_id,
        baselineSecondaryFace: bS.face_id,
        baselinePrimaryBody: names.get(bP.instance_id) ?? `Body ${bP.instance_id}`,
        baselineSecondaryBody: names.get(bS.instance_id) ?? `Body ${bS.instance_id}`,
        variantPrimaryFace: vP.face_id,
        variantSecondaryFace: vS.face_id,
        variantPrimaryBody: names.get(vP.instance_id) ?? `Body ${vP.instance_id}`,
        variantSecondaryBody: names.get(vS.instance_id) ?? `Body ${vS.instance_id}`,
      });
    }
  }
  return reversed;
}

/**
 * Compare saved contact pair evidence for shared unordered pairs on the same
 * geometry, putting directional force vectors onto one identifiable common body
 * while preserving signed normal scalars and unavailable scalar states.
 */
export function buildContactPairComparison(baseline, variant) {
  const bReceipt = baseline?.receipt ?? null;
  const vReceipt = variant?.receipt ?? null;
  const sameGeo = Boolean(
    bReceipt?.model_id && vReceipt?.model_id && bReceipt.model_id === vReceipt.model_id,
  );
  if (!sameGeo) return [];
  const bPairs = baseline?.summary?.assembly?.contact_pairs;
  const vPairs = variant?.summary?.assembly?.contact_pairs;
  if (!Array.isArray(bPairs) || !Array.isArray(vPairs) || !bPairs.length || !vPairs.length) {
    return [];
  }
  const names = new Map([
    ...summaryInstanceNameMap(variant?.summary),
    ...summaryInstanceNameMap(baseline?.summary),
  ]);
  const byKeyB = new Map();
  for (const contact of bPairs) {
    if (!contact?.primaryFaceRef || !contact?.secondaryFaceRef) continue;
    const key = contact.pair_key ?? pairKey(contact);
    byKeyB.set(key, contact);
  }
  const rows = [];
  for (const contactV of vPairs) {
    if (!contactV?.primaryFaceRef || !contactV?.secondaryFaceRef) continue;
    const key = contactV.pair_key ?? pairKey(contactV);
    const contactB = byKeyB.get(key);
    if (!contactB) continue;
    const compared = compareContactPairEvidence(contactB, contactV, { nameMap: names });
    if (compared) rows.push(compared);
  }
  rows.sort((a, b) => Number(b.roleReversed) - Number(a.roleReversed) || a.key.localeCompare(b.key));
  return rows;
}

/**
 * Compare immutable setup snapshots between Baseline and Variant.
 * Returns individual labeled rows grouped by category so values are laid out
 * clearly rather than concatenated onto one line.
 */
export function buildSetupDiff(baselineReceipt, variantReceipt, { baselineSummary = null, variantSummary = null } = {}) {
  const pB = baselineReceipt?.physical ?? {};
  const pV = variantReceipt?.physical ?? {};
  const aaB = pB.assembly_assignments && Object.keys(pB.assembly_assignments).length ? pB.assembly_assignments : null;
  const aaV = pV.assembly_assignments && Object.keys(pV.assembly_assignments).length ? pV.assembly_assignments : null;
  const isAssembly = Boolean(aaB || aaV);

  const pcB = printSettingsOf(pB.layer_orientation?.print_configuration);
  const pcV = printSettingsOf(pV.layer_orientation?.print_configuration);
  const lpB = pB.layer_orientation?.properties ?? null;
  const lpV = pV.layer_orientation?.properties ?? null;

  const entries = [];
  const push = (id, group, label, baselineText, variantText, {
    optional = false,
    differs = null,
    rawB = undefined,
    rawV = undefined,
    exactB = null,
    exactV = null,
  } = {}) => {
    if (optional && (baselineText == null || baselineText === 'None' || baselineText === '—') &&
      (variantText == null || variantText === 'None' || variantText === '—')) {
      return;
    }
    let b = baselineText ?? '—';
    let v = variantText ?? '—';
    const hasRaw = rawB !== undefined || rawV !== undefined;
    const isDiff = typeof differs === 'boolean'
      ? differs
      : (hasRaw ? rawValuesDiffer(rawB, rawV) : b !== v);
    if (isDiff && b === v && (exactB || exactV)) {
      const eb = typeof exactB === 'function' ? exactB() : exactB;
      const ev = typeof exactV === 'function' ? exactV() : exactV;
      if (eb != null && ev != null && eb !== ev) {
        b = eb;
        v = ev;
      }
    }
    entries.push({
      id,
      group,
      label,
      baselineText: b,
      variantText: v,
      differs: isDiff,
    });
  };
  const pushNum = (id, group, label, rawB, rawV, { unit = '', optional = false, missing = '—' } = {}) => {
    const fmt = (val) => (Number.isFinite(val) ? (unit ? `${formatNumber(val)} ${unit}` : formatNumber(val)) : missing);
    const fmtExact = (val) => (Number.isFinite(val) ? fmtExactNum(val, unit) : missing);
    push(id, group, label, fmt(rawB), fmt(rawV), {
      optional,
      rawB: Number.isFinite(rawB) ? rawB : null,
      rawV: Number.isFinite(rawV) ? rawV : null,
      exactB: () => fmtExact(rawB),
      exactV: () => fmtExact(rawV),
    });
  };

  // 1. Geometry & orientation
  const sameGeo = Boolean(baselineReceipt?.model_id && variantReceipt?.model_id && baselineReceipt.model_id === variantReceipt.model_id);
  push(
    'geometry',
    'Geometry & orientation',
    'CAD geometry',
    sameGeo ? 'Same CAD revision' : `Model ${String(baselineReceipt?.model_id ?? '—').slice(0, 8)}`,
    sameGeo ? 'Same CAD revision' : `Model ${String(variantReceipt?.model_id ?? '—').slice(0, 8)}`,
    { differs: !sameGeo && Boolean(baselineReceipt?.model_id && variantReceipt?.model_id) },
  );

  if (isAssembly) {
    // Group assembly bodies that share the exact same raw (baseline, variant) assignment pair.
    const allInstIds = [...new Set([...Object.keys(aaB ?? {}), ...Object.keys(aaV ?? {})])];
    const pairBuckets = new Map();
    for (const id of allInstIds) {
      const sB = summarizeAssignment(aaB?.[id]);
      const sV = summarizeAssignment(aaV?.[id]);
      const sig = JSON.stringify([sB?.raw ?? null, sV?.raw ?? null]);
      if (!pairBuckets.has(sig)) pairBuckets.set(sig, { sB, sV, count: 0 });
      pairBuckets.get(sig).count += 1;
    }
    let bucketIdx = 0;
    for (const { sB, sV, count } of pairBuckets.values()) {
      bucketIdx += 1;
      const bodyTag = `${formatCount(count)} ${count === 1 ? 'body' : 'bodies'}`;
      const groupName = `Materials & properties (${bodyTag})`;
      push(`aa_${bucketIdx}_mat`, groupName, 'Material', sB?.material, sV?.material);
      if (sB?.hasLayer || sV?.hasLayer) {
        pushNum(`aa_${bucketIdx}_exy`, groupName, 'In-plane stiffness (Exy)', sB?.raw.exy, sV?.raw.exy, { unit: 'MPa' });
        pushNum(`aa_${bucketIdx}_ez`, groupName, 'Through-layer stiffness (Ez)', sB?.raw.ez, sV?.raw.ez, { unit: 'MPa' });
        pushNum(`aa_${bucketIdx}_gxz`, groupName, 'Through-layer shear (Gxz)', sB?.raw.gxz, sV?.raw.gxz, { unit: 'MPa' });
        pushNum(`aa_${bucketIdx}_open`, groupName, 'Layer opening proxy', sB?.raw.opening, sV?.raw.opening, { unit: 'MPa' });
        pushNum(`aa_${bucketIdx}_shear`, groupName, 'Layer shear reference', sB?.raw.shear, sV?.raw.shear, { unit: 'MPa' });
        pushNum(`aa_${bucketIdx}_yield`, groupName, 'Yield reference', sB?.raw.yieldRef, sV?.raw.yieldRef, { unit: 'MPa' });
      } else {
        pushNum(`aa_${bucketIdx}_e`, groupName, 'Young’s modulus (E)', sB?.raw.young_mpa, sV?.raw.young_mpa, { unit: 'MPa', optional: true });
        pushNum(`aa_${bucketIdx}_nu`, groupName, 'Poisson ratio', sB?.raw.poisson, sV?.raw.poisson, { optional: true });
        pushNum(`aa_${bucketIdx}_yield`, groupName, 'Yield reference', sB?.raw.yieldRef, sV?.raw.yieldRef, { unit: 'MPa', optional: true });
      }
      if (sB?.hasPrintConfig || sV?.hasPrintConfig) {
        push(`aa_${bucketIdx}_infill`, groupName, 'Infill', sB?.infill, sV?.infill, { rawB: sB?.raw.infill, rawV: sV?.raw.infill });
        push(`aa_${bucketIdx}_walls`, groupName, 'Perimeter walls', sB?.walls, sV?.walls, { rawB: sB?.raw.walls, rawV: sV?.raw.walls });
        push(`aa_${bucketIdx}_nw`, groupName, 'Near-wall softening', sB?.nearWall, sV?.nearWall);
      }
      if (sB?.plasticity === 'Enabled' || sV?.plasticity === 'Enabled') {
        push(`aa_${bucketIdx}_pl`, groupName, 'Plasticity', sB?.plasticity, sV?.plasticity);
      }
    }

    const connB = summarizeConnections(pB.connections);
    const connV = summarizeConnections(pV.connections);
    if (connB || connV) {
      push('conn_contact', 'Connections', 'Contact pairs', connB?.contact ?? '0', connV?.contact ?? '0');
      push('conn_bonded', 'Connections', 'Bonded pairs', connB?.bonded ?? '0', connV?.bonded ?? '0');
      push('conn_mu', 'Connections', 'Contact friction', connB?.friction, connV?.friction, {
        optional: true,
        rawB: connB?.rawFriction ?? null,
        rawV: connV?.rawFriction ?? null,
        exactB: () => connB?.rawFriction?.map((v) => `μ = ${formatPreciseNumber(v, 4)}`).join(', ') ?? '—',
        exactV: () => connV?.rawFriction?.map((v) => `μ = ${formatPreciseNumber(v, 4)}`).join(', ') ?? '—',
      });
      const reversedRoles = diffConnectionRoles(pB.connections, pV.connections, {
        sameGeometry: sameGeo,
        baselineSummary,
        variantSummary,
      });
      if (reversedRoles.length === 1) {
        const r = reversedRoles[0];
        push(
          'conn_roles',
          'Connections',
          'Primary / secondary roles',
          `Face ${r.baselinePrimaryFace} (${r.baselinePrimaryBody}) primary → Face ${r.baselineSecondaryFace} (${r.baselineSecondaryBody}) secondary`,
          `Face ${r.variantPrimaryFace} (${r.variantPrimaryBody}) primary → Face ${r.variantSecondaryFace} (${r.variantSecondaryBody}) secondary`,
          { differs: true },
        );
      } else if (reversedRoles.length > 1) {
        const sample = reversedRoles[0];
        push(
          'conn_roles',
          'Connections',
          'Primary / secondary roles',
          `${formatCount(reversedRoles.length)} pairs reversed (e.g. Face ${sample.baselinePrimaryFace} → Face ${sample.baselineSecondaryFace})`,
          `Reversed on ${formatCount(reversedRoles.length)} pairs (e.g. Face ${sample.variantPrimaryFace} → Face ${sample.variantSecondaryFace})`,
          { differs: true },
        );
      }
    }
  } else {
    push('orientation', 'Geometry & orientation', 'Print orientation', fmtOrientation(pB), fmtOrientation(pV), {
      rawB: pB.layer_orientation ? { face: pB.layer_orientation.face ?? null, build_direction: pB.layer_orientation.build_direction ?? null } : null,
      rawV: pV.layer_orientation ? { face: pV.layer_orientation.face ?? null, build_direction: pV.layer_orientation.build_direction ?? null } : null,
      exactB: () => fmtOrientation(pB, true),
      exactV: () => fmtOrientation(pV, true),
    });

    // 2. Print configuration (individual rows when configured on either run)
    if (pcB || pcV) {
      const fmtInfill = (pc) => (pc && Number.isFinite(pc.infill_percent) ? `${pc.infill_percent}% ${pc.pattern ?? 'infill'}` : 'Solid / none');
      const fmtWalls = (pc) => (pc && Number.isFinite(pc.wall_count)
        ? `${pc.wall_count} × ${Number.isFinite(pc.line_width_mm) ? `${pc.line_width_mm} mm` : 'default'}`
        : '—');
      const fmtSkins = (pc) => (pc && (Number.isFinite(pc.top_layers) || Number.isFinite(pc.bottom_layers))
        ? `${pc.top_layers ?? 0} top / ${pc.bottom_layers ?? 0} bottom`
        : '—');
      const fmtLayerH = (pc) => (pc && Number.isFinite(pc.layer_height_mm) ? `${pc.layer_height_mm} mm` : '—');
      const fmtNearWall = (pc) => (pc ? (pc.near_wall_correction ? 'Enabled' : 'Off') : '—');
      push('print_infill', 'Print configuration', 'Infill', fmtInfill(pcB), fmtInfill(pcV));
      push('print_walls', 'Print configuration', 'Perimeter walls', fmtWalls(pcB), fmtWalls(pcV));
      push('print_skins', 'Print configuration', 'Top / bottom skins', fmtSkins(pcB), fmtSkins(pcV));
      push('print_layer_h', 'Print configuration', 'Layer height', fmtLayerH(pcB), fmtLayerH(pcV));
      push('print_near_wall', 'Print configuration', 'Near-wall softening', fmtNearWall(pcB), fmtNearWall(pcV));
    }

    // 3. Material & layer properties
    push(
      'material_name',
      'Material & properties',
      'Material',
      pB.material?.name ?? pB.material?.id ?? '—',
      pV.material?.name ?? pV.material?.id ?? '—',
    );
    if (lpB || lpV) {
      pushNum('prop_exy', 'Material & properties', 'In-plane stiffness (Exy)', lpB?.e_in_plane_mpa, lpV?.e_in_plane_mpa, { unit: 'MPa' });
      pushNum('prop_ez', 'Material & properties', 'Through-layer stiffness (Ez)', lpB?.e_through_mpa, lpV?.e_through_mpa, { unit: 'MPa' });
      pushNum('prop_gxz', 'Material & properties', 'Through-layer shear (Gxz)', lpB?.g_in_through_mpa, lpV?.g_in_through_mpa, { unit: 'MPa' });
      pushNum('ref_opening', 'Material & properties', 'Layer opening proxy', lpB?.layer_tensile_mpa, lpV?.layer_tensile_mpa, { unit: 'MPa' });
      pushNum('ref_shear', 'Material & properties', 'Layer shear reference', lpB?.layer_shear_mpa, lpV?.layer_shear_mpa, { unit: 'MPa' });
      pushNum('ref_yield', 'Material & properties', 'Yield reference', lpB?.yield_mpa, lpV?.yield_mpa, { unit: 'MPa' });
    } else {
      pushNum('prop_e', 'Material & properties', 'Young’s modulus (E)', pB.material?.young_mpa, pV.material?.young_mpa, { unit: 'MPa' });
      pushNum('prop_nu', 'Material & properties', 'Poisson ratio', pB.material?.poisson, pV.material?.poisson);
      pushNum('ref_yield', 'Material & properties', 'Stress reference', pB.material?.strength_mpa, pV.material?.strength_mpa, { unit: 'MPa', optional: true });
    }
  }

  const motionB = motionSetup(pB), motionV = motionSetup(pV);
  for (const key of new Set([...motionB.keys(), ...motionV.keys()])) {
    const b = motionB.get(key), v = motionV.get(key);
    const faces = key.endsWith('_faces');
    const exact = (item, other) => {
      if (!faces) return String(item.value);
      const shared = new Set(other.value);
      const unique = item.value.filter(id => !shared.has(id));
      return item.text + ' · only here ' + unique.slice(0, 4).join(', ') + (unique.length > 4 ? '…' : '');
    };
    push('motion_' + key, 'Motion & fit', (b ?? v).label, b?.text, v?.text, {
      rawB: b?.value, rawV: v?.value, exactB: () => exact(b, v), exactV: () => exact(v, b),
    });
  }
  // 4. Loads & supports
  if (!placeholderLoad(pB) || !placeholderLoad(pV)) push('load_primary', 'Loads & supports', 'Primary load', fmtPrimaryLoad(pB), fmtPrimaryLoad(pV), {
    rawB: rawPrimaryLoad(pB),
    rawV: rawPrimaryLoad(pV),
    exactB: () => fmtPrimaryLoad(pB, true),
    exactV: () => fmtPrimaryLoad(pV, true),
  });
  push('load_extra', 'Loads & supports', 'Additional loads', fmtAdditionalLoads(pB), fmtAdditionalLoads(pV), {
    optional: true,
    rawB: rawAdditionalLoads(pB),
    rawV: rawAdditionalLoads(pV),
    exactB: () => fmtAdditionalLoads(pB, true),
    exactV: () => fmtAdditionalLoads(pV, true),
  });
  push('load_gravity', 'Loads & supports', 'Self-weight (gravity)', pB.self_weight ? 'Enabled' : 'Off', pV.self_weight ? 'Enabled' : 'Off');

  const fixedB = faceCount(pB.fixed_faces, supportFaces(pB, 'fixed', 'fixed_faces'));
  const fixedV = faceCount(pV.fixed_faces, supportFaces(pV, 'fixed', 'fixed_faces'));
  const pinnedB = faceCount(pB.pinned_hole_faces, supportFaces(pB, 'pinned_hole', 'pinned_hole_faces'));
  const pinnedV = faceCount(pV.pinned_hole_faces, supportFaces(pV, 'pinned_hole', 'pinned_hole_faces'));
  const slidingB = faceCount(pB.sliding_plane_faces, supportFaces(pB, 'sliding_plane', 'sliding_plane_faces'));
  const slidingV = faceCount(pV.sliding_plane_faces, supportFaces(pV, 'sliding_plane', 'sliding_plane_faces'));
  const ptsB = Array.isArray(pB.point_restraints) ? pB.point_restraints.length : 0;
  const ptsV = Array.isArray(pV.point_restraints) ? pV.point_restraints.length : 0;

  push('sup_fixed', 'Loads & supports', 'Fixed supports', fmtFaceCount(fixedB), fmtFaceCount(fixedV), { optional: pinnedB + pinnedV + slidingB + slidingV > 0 });
  push('sup_pinned_hole', 'Loads & supports', 'Pinned holes', fmtFaceCount(pinnedB), fmtFaceCount(pinnedV), { optional: true });
  push('sup_sliding_plane', 'Loads & supports', 'Sliding plane', fmtFaceCount(slidingB), fmtFaceCount(slidingV), { optional: true });
  const rawScrewMount = (physical) => {
    const mount = physical.screw_mount;
    if (!mount) return null;
    return {
      body: physical.resolved_screw_mount?.clamped_body_name ?? null,
      friction: mount.friction ?? null,
      screws: (mount.screws ?? []).map((s) => ({
        size: s.nominal_size ?? s.family ?? null,
        bores: [...(s.bore_faces ?? [])].sort((a, b) => a - b),
        force_n: s.force_n ?? null,
      })),
    };
  };
  const screwMountText = (physical, exact = false) => {
    const mount = physical.screw_mount;
    if (!mount) return 'None';
    const hardware = physical.resolved_screw_mount;
    const sizes = hardware?.screws ?? [];
    const fmtVal = exact ? (v) => formatPreciseNumber(v, 4) : (v) => formatNumber(v);
    const screws = (mount.screws ?? []).map((screw, i) =>
      [sizes[i]?.nominal ?? screw.nominal_size ?? screw.family,
        `bore ${[...(screw.bore_faces ?? [])].sort((a, b) => a - b).join(', ')}`,
        `${fmtVal(screw.force_n)} N`].filter(Boolean).join(' · '));
    return [
      ...(hardware?.clamped_body_name ? [hardware.clamped_body_name] : []),
      ...screws,
      `μ ${fmtVal(mount.friction)}`,
    ].join(' / ');
  };
  push('sup_screw_mount', 'Loads & supports', 'Screw mount', screwMountText(pB), screwMountText(pV), {
    optional: true,
    rawB: rawScrewMount(pB),
    rawV: rawScrewMount(pV),
    exactB: () => screwMountText(pB, true),
    exactV: () => screwMountText(pV, true),
  });
  push('sup_points', 'Loads & supports', 'Point restraints', ptsB ? `${ptsB} point${ptsB === 1 ? '' : 's'}` : 'None', ptsV ? `${ptsV} point${ptsV === 1 ? '' : 's'}` : 'None', { optional: true });
  const rawElastic = (physical) => {
    const supports = physical.elastic_supports ?? (Array.isArray(physical.supports) ? physical.supports.filter((s) => s.kind === 'elastic') : []);
    return supports.length
      ? supports.map((s) => ({
        id: s.id,
        faces: [...s.faces].sort((a, b) => a - b),
        n: s.parameters.normal_stiffness_n_mm3,
        t: s.parameters.tangential_stiffness_n_mm3,
      }))
      : null;
  };
  const elasticText = (physical, exact = false) => {
    const supports = physical.elastic_supports ?? (Array.isArray(physical.supports) ? physical.supports.filter((s) => s.kind === 'elastic') : []);
    return supports.map((s) => {
      if (exact) {
        return `${s.id}: faces ${[...s.faces].sort((a, b) => a - b).join(', ')} · ${formatPreciseNumber(s.parameters.normal_stiffness_n_mm3, 4)} / ${formatPreciseNumber(s.parameters.tangential_stiffness_n_mm3, 4)} N/mm³`;
      }
      const stiffness = formatFoundationStiffnessPair(s.parameters.normal_stiffness_n_mm3, s.parameters.tangential_stiffness_n_mm3);
      return `${s.id}: faces ${[...s.faces].sort((a, b) => a - b).join(', ')} · ${stiffness.value} ${stiffness.unit}`;
    }).join('; ') || 'None';
  };
  push('sup_elastic', 'Loads & supports', 'Compliant supports', elasticText(pB), elasticText(pV), {
    optional: true,
    rawB: rawElastic(pB),
    rawV: rawElastic(pV),
    exactB: () => elasticText(pB, true),
    exactV: () => elasticText(pV, true),
  });
  const getRigidStops = (physical) =>
    physical.rigid_stops ?? (Array.isArray(physical.supports) ? physical.supports.filter((s) => s.kind === 'rigid_stop') : []);
  const rawRigidStops = (physical) => {
    const walls = getRigidStops(physical);
    return walls.length
      ? walls.map((w) => ({
        id: w.id,
        faces: [...(w.faces ?? [])].sort((a, b) => a - b),
        origin_mm: w.parameters?.origin_mm ?? [0, 0, 0],
        normal: w.parameters?.normal ?? [0, 0, 1],
        clearance_mm: Number(w.parameters?.clearance_mm ?? 0),
      }))
      : null;
  };
  const rigidStopsText = (physical, exact = false) => {
    const walls = getRigidStops(physical);
    return walls.map((w) => {
      const p = w.parameters ?? {};
      const faces = [...(w.faces ?? [])].sort((a, b) => a - b).join(', ');
      const gap = exact
        ? `${formatPreciseNumber(p.clearance_mm ?? 0, 4)} mm`
        : `${formatNumber(p.clearance_mm ?? 0)} mm`;
      const origin = (p.origin_mm ?? [0, 0, 0])
        .map((v) => (exact ? formatPreciseNumber(v, 4) : formatNumber(v)))
        .join(', ');
      return `${w.id}${p.name ? ` (${p.name})` : ''}: faces ${faces} · ${rigidWallAxisLabel(p.normal)} at (${origin}) mm · ${gap} gap`;
    }).join('; ') || 'None';
  };
  push('sup_rigid_stops', 'Loads & supports', 'Rigid stops', rigidStopsText(pB), rigidStopsText(pV), {
    optional: true,
    rawB: rawRigidStops(pB),
    rawV: rawRigidStops(pV),
    exactB: () => rigidStopsText(pB, true),
    exactV: () => rigidStopsText(pV, true),
  });

  // 5. Mesh & solver
  const meshB = pB.mesh_mm ?? pB.mesh?.target_mm ?? pB.mesh?.size_mm;
  const meshV = pV.mesh_mm ?? pV.mesh?.target_mm ?? pV.mesh?.size_mm;
  pushNum('mesh_size', 'Mesh & solver', 'Target mesh size', meshB, meshV, { unit: 'mm', missing: 'Auto' });

  const normalizeBodyTargets = (p) => {
    const raw = p.instance_target_mm ?? p.mesh?.instance_target_mm;
    if (!raw || typeof raw !== 'object') return [];
    return Object.entries(raw)
      .filter(([, val]) => Number.isFinite(Number(val)) && Number(val) > 0)
      .map(([id, val]) => [String(id), Number(val)])
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
  };
  const fmtBodyTargets = (list, summary) => {
    if (!list.length) return 'None';
    const nameById = new Map(
      (summary?.assembly?.instances ?? [])
        .filter((inst) => inst && inst.id != null)
        .map((inst) => [String(inst.id), inst.name || `Body ${inst.id}`]),
    );
    if (list.length <= 3) {
      return list.map(([id, val]) => `${nameById.get(id) ?? `Body ${id}`}: ${formatNumber(val)} mm`).join('; ');
    }
    const vals = list.map(([, v]) => v);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const rangeText = Math.abs(maxV - minV) < 1e-6
      ? `${formatNumber(minV)} mm`
      : `${formatNumber(minV)}–${formatNumber(maxV)} mm`;
    return `${formatCount(list.length)} bodies (${rangeText})`;
  };
  const bodyTargetsB = normalizeBodyTargets(pB);
  const bodyTargetsV = normalizeBodyTargets(pV);
  const bodyTargetsDiffer = JSON.stringify(bodyTargetsB) !== JSON.stringify(bodyTargetsV);
  let bodyTargetsTextB = fmtBodyTargets(bodyTargetsB, baselineSummary);
  let bodyTargetsTextV = fmtBodyTargets(bodyTargetsV, variantSummary);
  if (bodyTargetsDiffer && bodyTargetsTextB === bodyTargetsTextV) {
    const mapB = new Map(bodyTargetsB);
    const mapV = new Map(bodyTargetsV);
    const keys = new Set([...mapB.keys(), ...mapV.keys()]);
    let changed = 0;
    for (const k of keys) if (mapB.get(k) !== mapV.get(k)) changed += 1;
    bodyTargetsTextV = `${bodyTargetsTextV} · ${formatCount(changed)} changed`;
  }
  push('mesh_body_overrides', 'Mesh & solver', 'Per-body mesh overrides', bodyTargetsTextB, bodyTargetsTextV, {
    optional: true,
    differs: bodyTargetsDiffer,
  });

  const getRef = (p) => {
    const r = p.mesh_refinement ?? p.mesh?.face_refinement ?? p.mesh?.refinement;
    if (!r?.faces?.length) return null;
    return {
      size_mm: Number(r.size_mm),
      distance_mm: Number.isFinite(Number(r.distance_mm)) ? Number(r.distance_mm) : null,
      faces: [...new Set(r.faces.map((f) => Number(f)).filter(Number.isFinite))].sort((a, b) => a - b),
    };
  };
  const fmtRef = (r, exact = false) => {
    if (!r) return 'None';
    const fmtVal = exact ? (v) => formatPreciseNumber(v, 4) : (v) => formatNumber(v);
    const parts = [
      `${fmtVal(r.size_mm)} mm`,
      `${formatCount(r.faces.length)} face${r.faces.length === 1 ? '' : 's'}`,
    ];
    if (Number.isFinite(r.distance_mm)) parts.push(`${fmtVal(r.distance_mm)} mm blend`);
    return parts.join(' · ');
  };
  const refB = getRef(pB);
  const refV = getRef(pV);
  const refDiffer = JSON.stringify(refB) !== JSON.stringify(refV);
  let refTextB = fmtRef(refB);
  let refTextV = fmtRef(refV);
  if (refDiffer && refTextB === refTextV) {
    const exactB = fmtRef(refB, true);
    const exactV = fmtRef(refV, true);
    if (exactB !== exactV) {
      refTextB = exactB;
      refTextV = exactV;
    } else {
      refTextV = `${refTextV} (different faces)`;
    }
  }
  push('mesh_ref', 'Mesh & solver', 'Local refinement', refTextB, refTextV, { optional: true, differs: refDiffer });

  const fmtSolvedMesh = (s, includeQuality = false) => {
    if (!s || typeof s !== 'object') return null;
    const parts = [];
    if (Number.isFinite(s.elements)) parts.push(`${formatCount(s.elements)} tetrahedra`);
    if (Number.isFinite(s.dofs)) parts.push(`${formatCount(s.dofs)} DOFs`);
    if (includeQuality && Number.isFinite(s.min_mesh_quality)) {
      parts.push(`min quality ${formatMeshQuality(s.min_mesh_quality)}`);
    }
    return parts.length ? parts.join(' · ') : null;
  };
  const baseSolvedCounts = fmtSolvedMesh(baselineSummary, false);
  const varSolvedCounts = fmtSolvedMesh(variantSummary, false);
  const qualityDiffers = Number.isFinite(baselineSummary?.min_mesh_quality)
    && Number.isFinite(variantSummary?.min_mesh_quality)
    && Math.abs(baselineSummary.min_mesh_quality - variantSummary.min_mesh_quality) > 1e-5;
  const countsDiffer = baseSolvedCounts != null && varSolvedCounts != null && baseSolvedCounts !== varSolvedCounts;
  const solvedMeshDiffers = countsDiffer || (baseSolvedCounts != null && varSolvedCounts != null && qualityDiffers);
  const includeQuality = !countsDiffer && qualityDiffers;
  push(
    'mesh_solved',
    'Mesh & solver',
    'Solved mesh',
    fmtSolvedMesh(baselineSummary, includeQuality),
    fmtSolvedMesh(variantSummary, includeQuality),
    { optional: true, differs: solvedMeshDiffers },
  );
  push('solver_name', 'Mesh & solver', 'Solver', fmtSolverName(pB.solver), fmtSolverName(pV.solver));
  const nlB = Boolean(pB.large_deflection ?? pB.analysis?.large_deflection);
  const nlV = Boolean(pV.large_deflection ?? pV.analysis?.large_deflection);
  push('solver_nl', 'Mesh & solver', 'Large bending', nlB ? 'Enabled' : 'Off', nlV ? 'Enabled' : 'Off');
  const rawStepping = (p) => {
    const auto = p.auto_step_growth ?? p.analysis?.auto_step_growth;
    return auto === false ? { auto: false, cap: p.max_increment ?? p.analysis?.max_increment ?? 0.1 } : { auto: auto === true ? true : null };
  };
  const fmtStepping = (p, exact = false) => {
    const auto = p.auto_step_growth ?? p.analysis?.auto_step_growth;
    if (auto === false) {
      const cap = p.max_increment ?? p.analysis?.max_increment ?? 0.1;
      return `Capped (${exact ? formatPreciseNumber(cap * 100, 4) : formatNumber(cap * 100, 1)}% max)`;
    }
    return auto === true ? 'Auto growth' : 'Legacy (10% cap)';
  };
  push('solver_step_growth', 'Mesh & solver', 'Load stepping', fmtStepping(pB), fmtStepping(pV), {
    optional: true,
    rawB: rawStepping(pB),
    rawV: rawStepping(pV),
    exactB: () => fmtStepping(pB, true),
    exactV: () => fmtStepping(pV, true),
  });
  if (!isAssembly) {
    const plB = Boolean(pB.plasticity ?? pB.analysis?.plasticity);
    const plV = Boolean(pV.plasticity ?? pV.analysis?.plasticity);
    push('solver_pl', 'Mesh & solver', 'Plasticity', plB ? 'Enabled' : 'Off', plV ? 'Enabled' : 'Off');
  }

  return {
    diffs: entries.filter((e) => e.differs),
    unchanged: entries.filter((e) => !e.differs),
  };
}
