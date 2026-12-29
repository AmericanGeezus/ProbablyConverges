// Canonical intuition cheatsheet data.
//
// Every magnitude is stored once in SI (MPa, decimal strain). Display values,
// familiar-unit equivalents, and fixed-geometry loads are derived at render time
// by intuition.js using the geometry definitions in UNIT_SYSTEMS. Authored
// anchor phrases (easyToPicture, context) are per-unit-system where they differ.
//
// Editing guide:
//   - Add rows in ascending order of the canonical magnitude.
//   - easyToPicture is authored PER unit system: an anchor must match the load in that
//     system's own reference geometry (a 5×5 mm patch carries different weights than a
//     ¼" patch) and be something that system's readers know. context is shared.
//   - Cap extreme outliers to at most one per card (§3 of the spec).
//   - Prefer clean, approximate anchors over exact conversion symmetry (§4).

import { GRAVITY_M_S2 } from './workspace/load-units.js';

// ---------------------------------------------------------------------------
// Reference geometries per unit system
// ---------------------------------------------------------------------------

export const UNIT_SYSTEMS = {
  metric: {
    id: 'metric',
    label: 'Metric',
    stress: {
      patchLabel: '5 × 5 mm patch',
      patchArea_mm2: 25,
      forceUnit: 'kg',
      forceScale: 1 / GRAVITY_M_S2, // newtons → kg-equivalent weight (what people picture)
      forceThreshold: null,    // no kN switch needed for these ranges
    },
    stiffness: {
      barLabel: '20 × 6 mm thick arm sticking 100 mm straight out from a wall',
      armLength_mm: 100,
      armWidth_mm: 20,
      armThickness_mm: 6,
      hangLabel: 'a 1 L water bottle (~1 kg)',
      hangForce_N: 1.0 * GRAVITY_M_S2,
    },
    strain: {
      barLabel: '300 mm bar',
      barLength_mm: 300,
    },
  },
  'us-customary': {
    id: 'us-customary',
    label: 'US Customary',
    stress: {
      patchLabel: '¼" × ¼" patch',
      // 0.25 in × 0.25 in = 6.35 mm × 6.35 mm = 40.32 mm²
      patchArea_mm2: 40.3225,
      forceUnit: 'lb',
      forceScale: 1 / 4.44822,  // newtons → lbf
      forceThreshold: null,
    },
    stiffness: {
      barLabel: '¾" × ¼" thick arm sticking 4" straight out from a wall',
      armLength_mm: 101.6,
      armWidth_mm: 19.05,
      armThickness_mm: 6.35,
      hangLabel: 'a quart of milk (~2.2 lb)',
      hangForce_N: 2.2 * 4.44822,
    },
    strain: {
      barLabel: '1-foot bar',
      barLength_mm: 304.8,
    },
  },
};

// ---------------------------------------------------------------------------
// Cheatsheet card definitions
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} CheatsheetRow
 * @property {number} mpa - canonical magnitude in MPa (stress/stiffness cards)
 * @property {number} [strain] - canonical magnitude as decimal (strain card)
 * @property {{'us-customary': string, metric: string}} easyToPicture
 * @property {string} context
 */

export const CHEATSHEETS = [
  {
    id: 'engineering-english',
    title: 'Engineering English',
    subtitle: 'A steel ruler is stiff and elastic: it takes force to bend, then springs back.',
    quantity: null,
    glossaryLinks: ['stiffness', 'material-stress', 'strain-norm'],
    applicableFields: [],
    columns: { property: 'Term', meaning: 'Plain-English meaning' },
    rows: [
      { property: 'Stiffness', meaning: 'How much force it takes to deform a part.' },
      { property: 'Elasticity', meaning: 'Whether deformation springs back when unloaded.' },
      { property: 'Plasticity', meaning: 'Whether deformation leaves a permanent bend.' },
      { property: 'Brittleness', meaning: 'How little bending occurs before fracture.' },
      { property: 'Yield strength', meaning: 'The stress where permanent bending begins.' },
      { property: 'Stress', meaning: 'Internal force carried per unit of area.' },
      { property: 'Strain', meaning: 'Length change as a share of original length (100 → 101 mm is 1%).' },
      { property: 'Contact pressure', meaning: 'How hard two faces press per unit area.' },
      { property: 'Preload', meaning: 'Force already locked in before working loads act (e.g., bolt clamp).' },
    ],
  },
  // ---- Strength & Stress Limits ------------------------------------------
  {
    id: 'stress-strength',
    tab: 'Stress',
    title: 'Strength & stress limits',
    subtitle: sys =>
      `Weight that puts each stress on a ${sys.stress.patchLabel} (about a pencil eraser).`,
    scaleNote: () =>
      `Doubling both width and height of a patch carries four times the weight at the same stress.`,
    quantity: 'stress',
    glossaryLinks: ['material-stress', 'yield-reference', 'mpa'],
    applicableFields: ['von_mises', 'layer_opening', 'layer_shear'],
    columns: {
      onScreen: 'Stress',
      fixedGeometry: sys => `On ${sys.stress.patchLabel}`,
      easyToPicture: 'Feels like',
      context: 'Load action',
    },
    rows: [
      {
        mpa: 0.24,
        easyToPicture: { 'us-customary': '1 qt milk jug', metric: '500 mL water bottle' },
        context: 'Flattening a cardboard box',
      },
      {
        mpa: 1,
        easyToPicture: { 'us-customary': '1 gal milk jug', metric: '2 L water bottle' },
        context: 'Squashing a wine cork',
      },
      {
        mpa: 20,
        easyToPicture: { 'us-customary': 'An average adult', metric: 'Two 25 kg cement bags' },
        context: 'Pulling PETG layers apart (Z)',
      },
      {
        mpa: 30,
        easyToPicture: { 'us-customary': 'A refrigerator', metric: 'An average adult' },
        context: 'Pulling ABS along layers (XY)',
      },
      {
        mpa: 50,
        easyToPicture: { 'us-customary': 'An upright piano', metric: 'A refrigerator' },
        context: 'Pulling PLA along layers (XY)',
      },
      {
        mpa: 275,
        easyToPicture: { 'us-customary': 'A compact car', metric: 'A full-grown horse' },
        context: 'Yielding 6061-T6 aluminum',
      },
    ],
  },

  // ---- Stiffness (Young's Modulus) ----------------------------------------
  {
    id: 'stiffness',
    tab: 'Stiffness',
    title: 'Stiffness (Young\'s modulus)',
    subtitle: sys =>
      `Imagine a ${sys.stiffness.barLabel}, holding ${sys.stiffness.hangLabel}.`,
    scaleNote: () =>
      `Stiffness measures flex, not how much weight it can hold before it breaks. Doubling thickness makes any arm 8× stiffer; PETG → PETG-CF is 2.5×.`,
    quantity: 'stiffness',
    glossaryLinks: ['stiffness', 'mpa'],
    applicableFields: [],
    columns: {
      onScreen: 'Young\'s modulus',
      fixedGeometry: () => 'Tip sag',
      context: 'If the arm was made of...',
    },
    rows: [
      {
        mpa: 50,
        context: '95A TPU flexible filament',
      },
      {
        mpa: 2000,
        context: 'Printed PETG, ABS, or ASA (XY)',
      },
      {
        mpa: 3300,
        context: 'Printed PLA (XY)',
      },
      {
        mpa: 5000,
        context: 'Fiber-filled ABS-GF or PETG-CF (XY)',
      },
      {
        mpa: 69000,
        context: '6061-T6 aluminum',
      },
      {
        mpa: 200000,
        context: 'Mild steel',
      },
    ],
  },

  // ---- Stretch & Failure Strain -------------------------------------------
  {
    id: 'strain',
    tab: 'Strain',
    title: 'Stretch & failure strain',
    subtitle: sys =>
      `Length change as a share of original length, shown on a ${sys.strain.barLabel}.`,
    scaleNote: () => `Double the length to double the stretch at the same strain.`,
    quantity: 'strain',
    glossaryLinks: ['strain-norm', 'plasticity'],
    applicableFields: ['plastic_strain'],
    columns: {
      onScreen: 'Strain',
      percent: '%',
      fixedGeometry: sys => `On ${sys.strain.barLabel}`,
      easyToPicture: 'Feels like',
      context: 'Load action',
    },
    rows: [
      {
        strain: 0.002,
        easyToPicture: { 'us-customary': '1 credit card', metric: '1 credit card' },
        context: 'Yielding 6061-T6 aluminum',
      },
      {
        strain: 0.010,
        easyToPicture: { 'us-customary': '2 stacked quarters', metric: '4 stacked credit cards' },
        context: 'Breaking PLA layers (Z)',
      },
      {
        strain: 0.030,
        easyToPicture: { 'us-customary': '1 wooden pencil', metric: '1 wooden pencil' },
        context: 'Yielding PLA or ABS (XY)',
      },
      {
        strain: 0.100,
        easyToPicture: { 'us-customary': 'Wider than a quarter', metric: 'Thumb width' },
        context: 'Breaking PETG or 6061-T6 (XY)',
      },
    ],
  },

  // ---- Layer-Aware Setup --------------------------------------------------
  {
    id: 'layer-actions',
    tab: 'Layers',
    title: 'Load action vs. layers',
    subtitle: () => 'Use when setting print orientation and Z-axis knockdown ratios.',
    quantity: null,  // no unit conversion — prose only
    glossaryLinks: ['print-bed-face', 'layer-opening', 'layer-shear'],
    applicableFields: [],  // prose card: no inline cues
    columns: null,
    rows: [
      {
        action: 'Along layers (XY)',
        picture: 'Stretching continuous strands',
        meaning: 'Strongest; matches datasheet values',
      },
      {
        action: 'Across layers (Z tension)',
        picture: 'Peeling weld seams open',
        meaning: 'Weakest; most common failure start',
      },
      {
        action: 'Across layers (Z compression)',
        picture: 'Pressing the stack together',
        meaning: 'Much stronger than pulling apart',
      },
      {
        action: 'Layer shear (sliding)',
        picture: 'Shifting one layer sideways',
        meaning: 'Tests weld grip; weaker than solid',
      },
    ],
  },

  // ---- Forces & Clamping (Newtons) ----------------------------------------
  {
    id: 'force-newtons',
    tab: 'Force',
    title: 'Forces & clamping (newtons)',
    subtitle: sys =>
      sys.id === 'metric'
        ? 'Compare with applied loads, clamping forces, or shear on a joint. Quick rule: 10 N is about 1 kg of weight.'
        : 'Compare with applied loads, clamping forces, or shear on a joint. Quick rule: 10 N is about 2.2 lb of weight.',
    scaleNote: () =>
      'On a multi-part frame, check a single pair’s clamping or shear force rather than the sum across dozens of separate joints.',
    quantity: 'force',
    glossaryLinks: ['total-clamping-force', 'net-transferred-force', 'contact-resultants'],
    applicableFields: [],
    columns: {
      onScreen: 'Force (N)',
      equivalent: sys => (sys.id === 'metric' ? 'Weight equivalent' : 'Weight equivalent'),
      easyToPicture: 'About the same as',
      context: 'Workshop feel',
    },
    rows: [
      {
        newtons: 1,
        easyToPicture: { 'us-customary': 'A small apple in your hand', metric: 'A small apple in your hand' },
        context: 'Light touch or tiny snap latch',
      },
      {
        newtons: 10,
        easyToPicture: { 'us-customary': 'A quart of milk', metric: 'A 1-litre bottle of water' },
        context: 'Firm thumb press or light snap-fit clip',
      },
      {
        newtons: 50,
        easyToPicture: { 'us-customary': 'A gallon of paint', metric: 'A 5 kg bag of flour' },
        context: 'Strong hand squeeze or medium spring clamp',
      },
      {
        newtons: 200,
        easyToPicture: { 'us-customary': 'A 45 lb barbell plate', metric: 'A packed 20 kg suitcase' },
        context: 'Hard two-handed pull or snug plastic press-fit',
      },
      {
        newtons: 1000,
        easyToPicture: { 'us-customary': 'A large adult standing on the joint', metric: 'A large adult standing on the joint' },
        context: 'Tight press-fit sleeve or firm C-clamp',
      },
      {
        newtons: 5000,
        easyToPicture: { 'us-customary': 'A grand piano', metric: 'A grand piano' },
        context: 'Snug M6 bolt clamp or heavy bench vise',
      },
      {
        newtons: 20000,
        easyToPicture: { 'us-customary': 'An SUV resting on the joint', metric: 'A mid-size SUV resting on the joint' },
        context: 'Tight M10 steel bolt preload (metal ceiling)',
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// Von Mises interpretive note (not a table card — rendered as a callout)
// ---------------------------------------------------------------------------

export const VON_MISES_NOTE = {
  id: 'von-mises-direction',
  title: 'What von Mises hides',
  body: [
    'Von Mises stress combines all directions into one number. ' +
    'Two locations can show the exact same von Mises value while ' +
    'behaving very differently in practice.',
  ],
  examples: [
    {
      action: 'Pulling along layers (XY)',
      mpa: 30,
      risk: 'Lower risk: loading continuous strands',
    },
    {
      action: 'Pulling layers apart (Z)',
      mpa: 30,
      risk: 'Higher risk: loading weak weld seams',
    },
  ],
  takeaway:
    'When layer bonds matter, check the Layer Opening and Layer Shear ' +
    'fields alongside the overall material stress.',
};

// ---------------------------------------------------------------------------
// Lookup helpers
// ---------------------------------------------------------------------------

const CARD_MAP = new Map(CHEATSHEETS.map(c => [c.id, c]));

/** @param {string} id */
export function cheatsheetById(id) {
  return CARD_MAP.get(id) ?? null;
}

/** Pick the anchor phrase for a row in the active unit system. */
export function anchorFor(row, sys) {
  return row.easyToPicture[sys.id] ?? row.easyToPicture['us-customary'];
}

/** Find the best card for a result field id. */
export function cheatsheetForField(fieldId) {
  for (const card of CHEATSHEETS) {
    if (card.applicableFields?.includes(fieldId)) return card;
  }
  return null;
}
