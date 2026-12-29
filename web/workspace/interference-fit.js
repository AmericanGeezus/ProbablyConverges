// Pure virtual-bore interference-fit helpers. The signed fit convention and
// unit factors reuse web/contracts/contact-fit.json through
// web/workspace/contact-fit.js, read identically by pc/interference_fit.py.
// Friction presets come from web/contracts/friction-presets.json.
import { moveAxisThroughFrames } from './part-orientation.js';
import { gapInMillimetres, FIT_UNITS } from './contact-fit.js';
import frictionPresets from '../contracts/friction-presets.json' with { type: 'json' };
import { formatNumber, formatPreciseNumber } from '../number-format.js';

export const FRICTION_PRESETS = frictionPresets.presets;

export const DEFAULT_FRICTION_MU = 0.2;

const asRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

/** Find a friction preset by its contract id, or null. */
export function frictionPresetById(presetId) {
  return FRICTION_PRESETS.find((preset) => preset?.id === presetId) ?? null;
}

// A new STEP needs its own pin, axis and extent. Carry only the user inputs
// that can be reviewed against a freshly detected pin.
export function previousFitValues(physical) {
  const fits = (physical?.interference_fits ?? []).filter((item) => item.enabled !== false);
  if (fits.length !== 1) return null;
  const { fit, bore_diameter_mm, bore_unit, insertion_direction, friction_mu,
    static_friction_mu, friction_preset_id, friction_label } = fits[0];
  return {
    fit: fit ? { ...fit } : null,
    bore_diameter_mm: bore_diameter_mm ?? null,
    bore_unit: bore_unit ?? 'mm',
    insertion_direction: insertion_direction ?? 'positive',
    friction_mu: friction_mu ?? DEFAULT_FRICTION_MU,
    static_friction_mu: static_friction_mu ?? null,
    friction_preset_id: friction_preset_id ?? null,
    friction_label: friction_label ?? null,
  };
}

/**
 * Canonical interference-fit record (pc/interference_fit.py `InterferenceFit`)
 * from a `selectCylindricalFaces` detection. The default fit is -0.10 mm
 * diametral (a light press) with mu = 0.2; everything the detection omitted
 * stays null rather than guessed.
 * @param {Object|null|undefined} detected selectCylindricalFaces response
 * @param {Object|null} orientation current CAD to study transform
 * @param {Object|null} previous keep the existing fit settings on re-detection
 * @returns {Object}
 */
export function createInterferenceFit(detected, orientation = null, previous = null) {
  // Detection reads original CAD. Carry the pin's zero end and positive direction
  // together to study space. The distances from that zero end don't change.
  const data = moveAxisThroughFrames(asRecord(detected), null, orientation);
  const defaultFit = {
    mode: 'specified',
    entered_value: -0.1,
    unit: 'mm',
    convention: 'diametral',
    gap_mm: gapInMillimetres(-0.1, 'mm', 'diametral'),
  };
  return {
    id: 'IF1',
    name: null,
    enabled: true,
    fit: defaultFit,
    bore_diameter_mm: null,
    bore_unit: 'mm',
    engagement_start_mm: null,
    engagement_end_mm: null,
    insertion_direction: 'positive',
    friction_mu: DEFAULT_FRICTION_MU,
    static_friction_mu: null,
    friction_preset_id: null,
    friction_label: null,
    bore_model: 'rigid',
    ...previous,
    faces: Array.isArray(data.faces) ? data.faces : [],
    axis_origin_mm: data.axis_origin_mm ?? null,
    axis_direction: data.axis_direction ?? null,
    pin_outer_diameter_mm: data.max_outer_diameter_mm ?? null,
  };
}

/**
 * Enter a signed fit value; clears any explicit bore diameter because the
 * canonical record allows only one mating-bore definition.
 */
export function updateInterferenceFitFit(item, enteredValue, unit, convention) {
  const value = Number(enteredValue);
  const next = { ...item, bore_diameter_mm: null };
  if (!Number.isFinite(value)) {
    next.fit = null;
    return next;
  }
  const gapMm = gapInMillimetres(value, unit, convention);
  next.fit = {
    mode: 'specified',
    entered_value: value,
    unit,
    convention,
    gap_mm: gapMm,
  };
  return next;
}

/**
 * Enter an explicit mating bore diameter (converted from `unit` to mm);
 * clears any specified fit for the same reason.
 */
export function updateInterferenceFitBore(item, boreDiameterMm, unit) {
  const value = Number(boreDiameterMm);
  const mmPerUnit = Number(FIT_UNITS[unit]?.mm_per_unit);
  const mm = Number.isFinite(value) && Number.isFinite(mmPerUnit) ? value * mmPerUnit : null;
  return {
    ...item,
    fit: null,
    bore_diameter_mm: mm,
    bore_unit: unit,
  };
}

const numeric = (...candidates) => {
  for (const value of candidates) {
    if (value === null || value === undefined || value === '') continue;
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
};

const force = (n) => (n === null ? null : `${formatNumber(n)} N`);
const pressure = (n) => (n === null ? null : `${formatNumber(n)} MPa`);
const length = (n) => (n === null ? null : `${n > 0 ? '+' : ''}${formatNumber(n, 4)} mm`);
const area = (n) => (n === null ? null : `${formatNumber(n)} mm²`);
const torque = (nmm) => (nmm === null ? null : `${formatNumber(nmm)} N·mm`);
const ratio = (n) => (n === null ? null : formatPreciseNumber(n, 3));

// One virtual bore per study. Preserve missing estimates separately from zero contact.
export const INSERTION_FORCES = [
  { key: 'estimated_insertion_sliding_force_n', label: 'Sliding', description: 'Force to keep the seated pin moving' },
  { key: 'estimated_insertion_breakaway_force_n', label: 'Breakaway', description: 'Force to start the seated pin moving' },
];

export function insertionForceN(fit, key) {
  return numeric(fit?.derived_estimates?.[key], fit?.[key]);
}

function row(label, value, note = null) {
  return { label, value, note };
}

/**
 * Split a run's interference-fit summary into directly solved quantities,
 * clearly labeled derived Coulomb estimates, and an honest list of what a
 * fitted-state rigid-bore solve cannot determine.
 * @param {Object|null} summary result summary (`interference_fit` object or a
 *   one-entry `interference_fits` list, or that object directly)
 * @returns {{directlySolved: Array, derivedEstimates: Array, notDetermined: string[]}}
 */
export function interferenceFitSummarySections(summary) {
  const outer = asRecord(summary);
  const data = asRecord(
    outer.interference_fit
    ?? (Array.isArray(outer.interference_fits) ? outer.interference_fits[0] : null)
    ?? outer,
  );

  const radialGap = numeric(data.radial_gap_mm, data.interference_mm, data.gap_mm);
  const extraction = numeric(
    data.estimated_extraction_sliding_force_n,
    data.estimated_extraction_breakaway_force_n,
    data.estimated_retention_force_n,
  );
  const kineticMu = numeric(data.kinetic_mu, data.friction_mu);
  const staticMu = numeric(data.static_mu, data.static_friction_mu, kineticMu);
  const contraction = numeric(data.inner_bore_contraction_mm, data.bore_contraction_mm);
  const peeq = numeric(
    data.max_peeq, data.max_plastic_strain, data.max_equivalent_plastic_strain,
  );

  const directlySolved = [
    row(
      'Interference (radial)',
      length(radialGap),
      radialGap !== null && radialGap > 0 ? 'Positive values are clearance, not interference.' : null,
    ),
    row('Radial compression force', force(numeric(data.radial_compression_force_n))),
    row('Total normal contact force', force(numeric(data.total_normal_force_n, data.normal_force_n))),
    row('Peak contact pressure', pressure(numeric(data.peak_contact_pressure_mpa))),
    row(
      'Mean contact pressure (active patch)',
      pressure(numeric(data.active_contact_area_mean_pressure_mpa, data.mean_contact_pressure_mpa)),
      'Integrated force divided by solver-reported active contact area.',
    ),
    ...(numeric(data.nominal_bore_area_mean_pressure_mpa) !== null
      ? [row(
          'Mean contact pressure (nominal bore)',
          pressure(numeric(data.nominal_bore_area_mean_pressure_mpa)),
          'Radial force divided by full cylindrical bore area (2πrL). Directly comparable to Lamé.',
        )]
      : []),
    row('Contact area', area(numeric(data.contact_area_mm2))),
    row(
      'Active axial extent',
      length(numeric(data.active_axial_extent_mm, data.axial_extent_mm)),
    ),
    row('Pin compression force', force(numeric(data.pin_compression_force_n))),
    ...(contraction !== null ? [row('Inner bore contraction (hollow pin)', length(contraction))] : []),
    row('Peak von Mises stress', pressure(numeric(data.peak_von_mises_mpa, data.peak_von_mises_stress_mpa))),
    ...(peeq !== null
      ? [row('Max permanent strain (PEEQ)', `${formatPreciseNumber(peeq, 4)}`)]
      : []),
  ];

  const derivedNote = 'Derived Coulomb estimate (fitted state)';
  const derivedEstimates = [
    ...INSERTION_FORCES.map(({ key, label }) =>
      row(`Insertion ${label.toLowerCase()} force`, force(insertionForceN(data, key)), derivedNote),
    ),
    row('Extraction / retention force', force(extraction), derivedNote),
    row(
      'Breakaway torque',
      torque(numeric(data.estimated_breakaway_torque_nmm)),
      derivedNote,
    ),
    row('Sliding torque', torque(numeric(data.estimated_sliding_torque_nmm)), derivedNote),
    row(
      'Friction coefficients used (μ)',
      kineticMu === null
        ? null
        : `${ratio(kineticMu)} kinetic · ${ratio(staticMu)} static`,
      derivedNote,
    ),
  ];

  const notDetermined = [
    'Transient peak push-in force during assembly — the solve holds the fitted state, not the insertion stroke.',
    'Rib ploughing or shaving by printed surface features sliding across the bore.',
    'Mating bore compliance or yielding — the virtual bore is treated as rigid.',
    'Creep or stress relaxation over time.',
  ];

  return { directlySolved, derivedEstimates, notDetermined };
}

const KGF_PER_N = 1 / 9.80665;
const LBF_IN_PER_NMM = 1 / 112.984829;

/**
 * Maker-friendly comparisons for one force (N) and one torque (N·mm):
 * kgf equivalent, how the push feels, and the torque in N·m and lbf·in.
 * Either input may be null; its comparisons come back null.
 */
export function interferenceFitRealWorldRef(forceN, torqueNmm) {
  const hasForce = forceN !== null && forceN !== undefined && Number.isFinite(Number(forceN));
  const hasTorque = torqueNmm !== null && torqueNmm !== undefined && Number.isFinite(Number(torqueNmm));
  const f = hasForce ? Number(forceN) : null;
  const t = hasTorque ? Number(torqueNmm) : null;
  const absForce = hasForce ? Math.abs(f) : null;
  const forceFeel = !hasForce
    ? null
    : absForce < 20
      ? 'about a firm thumb-push'
      : absForce < 100
        ? 'a hard two-hand push on a small part'
        : absForce < 1000
          ? 'a hand press or soft-mallet tap territory'
          : 'small arbor press territory';
  const torqueNm = hasTorque ? t / 1000 : null;
  const absTorqueNm = hasTorque ? Math.abs(torqueNm) : null;
  const torqueFeel = !hasTorque
    ? null
    : absTorqueNm < 0.5
      ? 'finger-tight on a small screw'
      : absTorqueNm < 5
        ? 'a hand screwdriver'
        : absTorqueNm < 50
          ? 'a hand ratchet'
          : 'a torque wrench or breaker bar';
  return {
    forceKgf: hasForce ? `${formatNumber(f * KGF_PER_N)} kgf` : null,
    forceFeel,
    torqueNm: hasTorque ? `${formatNumber(torqueNm)} N·m` : null,
    torqueLbfIn: hasTorque ? `${formatNumber(t * LBF_IN_PER_NMM)} lbf·in` : null,
    torqueFeel,
  };
}
