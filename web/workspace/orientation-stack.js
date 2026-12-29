// Pure priority-constraint rule stack for physical part orientation.
//
// Evaluates an ordered stack of CAD-reference rules top-to-bottom onto the
// canonical `part_orientation` contract (primary + optional secondary +
// turn_over_180 + center_at_origin). Zero DOM, Three.js, or network access so
// every rule stays deterministic and directly testable in Node.

import {
  composeReferenceOrientation,
  normalizeReference,
} from '../viewer/reference-transform.js';

const IDENTITY = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

const PARALLEL_DOT_LIMIT = 1 - 1e-4;

/**
 * Signed cardinal study axes arranged in a 6-sector compass matching the
 * isometric study triad (+Z up at 12 o'clock, +Y at 2, +X at 4, -Z at 6,
 * -Y at 8, -X at 10). Opposing signs always sit 180 deg across.
 */
export const AXIS_TARGETS = Object.freeze([
  { id: '+Z', axis: [0, 0, 1], code: '+Z', label: 'Up', faceLabel: 'Up', color: '#4a9eff', angleDeg: -90 },
  { id: '+Y', axis: [0, 1, 0], code: '+Y', label: 'Back', faceLabel: 'Back', color: '#2ec98a', angleDeg: -30 },
  { id: '+X', axis: [1, 0, 0], code: '+X', label: 'Right', faceLabel: 'Right', color: '#ff5d6c', angleDeg: 30 },
  { id: '-Z', axis: [0, 0, -1], code: '−Z', label: 'Down', faceLabel: 'Floor', color: '#4a9eff', angleDeg: 90 },
  { id: '-Y', axis: [0, -1, 0], code: '−Y', label: 'Front', faceLabel: 'Front', color: '#2ec98a', angleDeg: 150 },
  { id: '-X', axis: [-1, 0, 0], code: '−X', label: 'Left', faceLabel: 'Left', color: '#ff5d6c', angleDeg: -150 },
]);

export const MODEL_AXES = Object.freeze([
  { id: '+Z', axis: [0, 0, 1], label: '+Z' },
  { id: '-Z', axis: [0, 0, -1], label: '−Z' },
  { id: '+X', axis: [1, 0, 0], label: '+X' },
  { id: '-X', axis: [-1, 0, 0], label: '−X' },
  { id: '+Y', axis: [0, 1, 0], label: '+Y' },
  { id: '-Y', axis: [0, -1, 0], label: '−Y' },
]);

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function finiteVec3(value) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

export function sameAxis(a, b) {
  return finiteVec3(a) && finiteVec3(b) && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

export function axesParallel(a, b) {
  return finiteVec3(a) && finiteVec3(b) && Math.abs(dot(a, b)) > 0.5;
}

export function directionsParallel(a, b) {
  if (!finiteVec3(a) || !finiteVec3(b)) return false;
  const la = Math.hypot(a[0], a[1], a[2]);
  const lb = Math.hypot(b[0], b[1], b[2]);
  if (!(la > 1e-12) || !(lb > 1e-12)) return false;
  return Math.abs(dot(a, b) / (la * lb)) >= PARALLEL_DOT_LIMIT;
}

export function targetMeta(axis) {
  return AXIS_TARGETS.find((entry) => sameAxis(entry.axis, axis)) ?? AXIS_TARGETS[0];
}

export function axisCode(axis) {
  return targetMeta(axis).code;
}

export function describeTargetAxis(axis, kind = null) {
  const meta = targetMeta(axis);
  const word = kind === 'face' ? meta.faceLabel : meta.label;
  return `${word} (${meta.code})`;
}

export function describeReference(reference) {
  if (!reference) return 'No reference';
  if (reference.kind === 'face') return `Face ${reference.face_id}`;
  if (reference.kind === 'edge') return `Edge ${reference.edge_id}`;
  if (reference.kind === 'cylinder') return `Bore ${reference.face_id}`;
  if (reference.kind === 'two_points') return 'Two points';
  if (reference.kind === 'model_axis') return `CAD ${axisCode(reference.model_axis)}`;
  return 'Reference';
}

export function describeReferenceKind(kind) {
  if (kind === 'face') return 'Flat face normal';
  if (kind === 'edge') return 'Straight CAD edge';
  if (kind === 'cylinder') return 'Cylindrical / conical bore axis';
  if (kind === 'two_points') return 'Two-point direction';
  if (kind === 'model_axis') return 'Original CAD coordinate axis';
  return 'CAD reference';
}

export function describeRule(rule) {
  const ref = rule?.reference;
  if (!ref) return 'Empty rule';
  return `${describeReference(ref)} → ${describeTargetAxis(ref.target_axis, ref.kind)}`;
}

/**
 * Reconstruct an editable rule stack from an existing saved `part_orientation`.
 * @param {Object|null|undefined} orientation
 * @returns {Array<{id: string, reference: Object, enabled: boolean, turnOver180: boolean}>}
 */
export function hydrateRulesFromOrientation(orientation) {
  const rules = [];
  if (orientation?.primary) {
    const primary = normalizeReference(orientation.primary);
    if (primary) {
      rules.push({
        id: 'rule-1',
        reference: primary,
        enabled: true,
        turnOver180: orientation.turn_over_180 === true,
      });
    }
  }
  if (orientation?.secondary) {
    const secondary = normalizeReference(orientation.secondary);
    if (secondary) {
      rules.push({
        id: 'rule-2',
        reference: secondary,
        enabled: true,
        turnOver180: false,
      });
    }
  }
  return rules;
}

/**
 * Evaluate an ordered rule stack top-to-bottom into a canonical
 * `part_orientation` record plus per-row status metadata.
 *
 * Rules are evaluated as priority constraints from the original CAD frame:
 *  - First valid enabled rule becomes `primary` (exact lock, 2 DOFs).
 *  - Next valid enabled non-parallel rule with a perpendicular target axis
 *    becomes `secondary` (in-plane lock, remaining 1 DOF).
 *  - Enabled rules that conflict with `#1` are flagged `conflict`.
 *  - Enabled rules below an already-locked `(primary, secondary)` pair are
 *    flagged `overridden` and preserved in the stack for muting/reordering.
 *
 * @param {Array<{id: string, reference: Object, enabled: boolean, turnOver180?: boolean}>} rules
 * @param {{
 *   sourceCenter: number[] | null,
 *   centerAtOrigin: boolean,
 *   rotatedBoundsCenter?: (rotation: number[][], sourceCenter: number[]) => number[] | null,
 * }} options
 */
export function evaluateOrientationStack(rules, options) {
  const { sourceCenter, centerAtOrigin = false, rotatedBoundsCenter = null } = options ?? {};
  const rowStates = new Map();
  let primaryRule = null;
  let secondaryRule = null;
  let activeRecord = null;

  for (const rule of rules ?? []) {
    if (!rule?.enabled) {
      rowStates.set(rule.id, { status: 'muted', reason: 'Muted — hidden from active orientation.' });
      continue;
    }
    const ref = normalizeReference(rule.reference);
    if (!ref) {
      rowStates.set(rule.id, { status: 'invalid', reason: 'Invalid CAD reference direction.' });
      continue;
    }

    if (!primaryRule) {
      const composed = finiteVec3(sourceCenter)
        ? composeReferenceOrientation({
            baseOrientation: null,
            sourceCenter,
            primary: ref,
            secondary: null,
            turnOver180: rule.turnOver180 === true,
          })
        : null;
      if (!composed) {
        rowStates.set(rule.id, { status: 'invalid', reason: 'Could not align this reference.' });
        continue;
      }
      primaryRule = { ...rule, reference: ref };
      activeRecord = composed;
      rowStates.set(rule.id, { status: 'primary', rank: 1, reason: 'Primary lock — aligned exactly.' });
      continue;
    }

    if (!secondaryRule) {
      if (axesParallel(primaryRule.reference.target_axis, ref.target_axis)) {
        rowStates.set(rule.id, {
          status: 'conflict',
          reason: `Target axis ${axisCode(ref.target_axis)} is parallel to #1 (${axisCode(primaryRule.reference.target_axis)}). Pick a perpendicular axis or drag above #1.`,
        });
        continue;
      }
      if (directionsParallel(primaryRule.reference.direction, ref.direction)) {
        rowStates.set(rule.id, {
          status: 'conflict',
          reason: 'This CAD feature is parallel to #1 and cannot lock in-plane spin. Drag above #1 or mute #1.',
        });
        continue;
      }
      const composed = composeReferenceOrientation({
        baseOrientation: null,
        sourceCenter,
        primary: primaryRule.reference,
        secondary: ref,
        turnOver180: primaryRule.turnOver180 === true,
      });
      if (!composed) {
        rowStates.set(rule.id, {
          status: 'conflict',
          reason: 'No usable in-plane direction perpendicular to #1. Drag above #1 or mute #1.',
        });
        continue;
      }
      secondaryRule = { ...rule, reference: ref };
      activeRecord = composed;
      rowStates.set(rule.id, { status: 'secondary', rank: 2, reason: 'In-plane lock — sets part facing around #1.' });
      continue;
    }

    rowStates.set(rule.id, {
      status: 'overridden',
      reason: 'Overridden — #1 and #2 already lock 3D rotation. Mute one or drag this rule up to apply it.',
    });
  }

  let orientation = null;
  if (activeRecord) {
    if (centerAtOrigin) {
      const center = rotatedBoundsCenter
        ? rotatedBoundsCenter(activeRecord.rotation, activeRecord.source_center_mm)
        : [0, 0, 0];
      orientation = finiteVec3(center)
        ? { ...activeRecord, center_at_origin: true, study_offset_mm: center.map((value) => -value) }
        : { ...activeRecord, center_at_origin: false, study_offset_mm: null };
    } else {
      orientation = { ...activeRecord, center_at_origin: false, study_offset_mm: null };
    }
  } else if (centerAtOrigin && finiteVec3(sourceCenter)) {
    const center = rotatedBoundsCenter
      ? rotatedBoundsCenter(IDENTITY, sourceCenter)
      : sourceCenter;
    if (finiteVec3(center)) {
      orientation = {
        source_center_mm: [...sourceCenter],
        rotation: IDENTITY.map((row) => [...row]),
        primary: null,
        secondary: null,
        turn_over_180: false,
        center_at_origin: true,
        study_offset_mm: center.map((value) => -value),
      };
    }
  }

  return {
    orientation,
    primaryRuleId: primaryRule?.id ?? null,
    secondaryRuleId: secondaryRule?.id ?? null,
    primaryRule,
    secondaryRule,
    rowStates,
  };
}

/**
 * Compute the 6 radial menu options for a newly picked CAD feature given the
 * current evaluated stack.
 *
 * Placement policy:
 *  - 0 active rules: all 6 axes enabled; inserts as #1 (primary).
 *  - 1 active rule and candidate is NOT parallel to #1:
 *      4 perpendicular axes append as #2 (in-plane facing);
 *      2 parallel axes are marked as `insertAtTop: true` ("Sets as #1") so the
 *      user can still choose Up/Down directly if they want this feature as #1!
 *  - 1 active rule and candidate IS parallel to #1, OR 2 active rules already
 *    lock rotation: all 6 axes enabled and insert at the top of the stack so
 *    the new pick takes immediate visual effect while previous rules remain in
 *    the stack below (ready to mute, reorder, or delete).
 *
 * @param {{kind: string, direction: number[], face_id?: number, edge_id?: number, model_axis?: number[], points?: number[][]}} candidate
 * @param {ReturnType<typeof evaluateOrientationStack>} stackEval
 */
export function radialOptionsForCandidate(candidate, stackEval) {
  const hasPrimary = Boolean(stackEval?.primaryRule);
  const hasSecondary = Boolean(stackEval?.secondaryRule);
  const primaryRef = stackEval?.primaryRule?.reference ?? null;
  const parallelToPrimary = hasPrimary && directionsParallel(primaryRef.direction, candidate.direction);
  const locked = hasPrimary && hasSecondary;

  let note = 'Choose which study direction this feature should align with.';
  if (locked) {
    note = '2 rules already lock rotation — picking adds at the top of the stack.';
  } else if (parallelToPrimary) {
    note = 'Parallel to #1 — picking adds this rule at the top as #1.';
  } else if (hasPrimary) {
    note = `Adds #2 facing around ${axisCode(primaryRef.target_axis)} (or pick ${axisCode(primaryRef.target_axis)} to replace #1).`;
  }

  const items = AXIS_TARGETS.map((entry) => {
    const sameAxisAsPrimary = hasPrimary && axesParallel(primaryRef.target_axis, entry.axis);
    const insertAtTop = locked || parallelToPrimary || sameAxisAsPrimary;
    const label = candidate.kind === 'face' ? entry.faceLabel : entry.label;
    const roleHint = !hasPrimary
      ? 'Set as #1'
      : insertAtTop
        ? 'Add at top (#1)'
        : 'Add as #2 facing';
    return {
      id: entry.id,
      axis: [...entry.axis],
      code: entry.code,
      label,
      color: entry.color,
      angleDeg: entry.angleDeg,
      insertAtTop,
      roleHint,
      disabled: false,
      title: `Align ${describeReference(candidate)} to ${label} (${entry.code}) · ${roleHint}`,
    };
  });

  return { note, items };
}

/**
 * Return a copy of `rules` with `newRule` inserted either at the top (index 0)
 * or appended at the end, used both for live radial hover preview and commit.
 */
export function insertStackRule(rules, newRule, insertAtTop = false) {
  return insertAtTop ? [newRule, ...rules] : [...rules, newRule];
}
