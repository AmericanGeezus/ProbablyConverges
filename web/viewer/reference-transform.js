// Pure reference-element and part-orientation math for the unified viewer.
//
// Canonical part_orientation records (parent-owned physical draft state):
//
//   { source_center_mm: [x, y, z],
//     rotation: [[r00, r01, r02], [r10, r11, r12], [r20, r21, r22]],
//     primary: reference | null,    // null for centering without rotation
//     secondary: reference | null,
//     turn_over_180: boolean,
//     center_at_origin?: boolean,
//     study_offset_mm?: [x, y, z] }
//
// with shared reference vectors:
//
//   { kind: 'face' | 'model_axis' | 'edge' | 'cylinder' | 'two_points',
//     direction: [x, y, z],            // unit, original CAD coordinates
//     target_axis: [signed cardinal],  // one of +-X/+-Y/+-Z as an integer triple
//     face_id?, edge_id?, model_axis?, points? }
//
// The stored rotation maps source CAD coordinates into the displayed study
// frame around the source center: study = R @ (p - source_center_mm) + offset.
// Records are carried
// read only: this module validates, composes, and maps but never persists or
// mutates them. Nothing here touches the DOM, Three.js, storage, workers, or
// the network, so every rule stays checkable in Node without a renderer. The
// viewer consumes the composed `rotation` and never recomposes it from
// references, camera state, or scalar angles.
import { orientedPoint, orientedDirection, transformedBounds } from './viewer-payload.js';

// One implementation of the point/direction/bounds mapping lives in
// viewer-payload.js; re-exported here so reference and orientation math has a
// single import surface.
export { orientedPoint, orientedDirection, transformedBounds };

const IDENTITY = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const ZERO_OFFSET = Object.freeze([0, 0, 0]);

/** Translation after rotation. The off setting keeps the original pivot in place. */
export function orientationStudyOffset(record) {
  if (record.center_at_origin === false) return record.source_center_mm;
  return record.study_offset_mm ?? ZERO_OFFSET;
}
const KINDS = ['face', 'model_axis', 'edge', 'cylinder', 'two_points'];
const FRAME_TOLERANCE = 1e-6;
const TARGET_TOLERANCE = 1e-8;
const DEGENERATE_TOLERANCE = 1e-12;

function finiteVector(value) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

/** Dot product of two 3-vectors. */
export function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Cross product of two 3-vectors. */
export function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Unit copy of a finite non-degenerate 3-vector, or null (length ≤ 1e-12). */
export function normalizeVector(value) {
  if (!finiteVector(value)) return null;
  const length = Math.hypot(value[0], value[1], value[2]);
  if (!(length > DEGENERATE_TOLERANCE)) return null;
  return [value[0] / length, value[1] / length, value[2] / length];
}

function nearlyUnit(value) {
  const unit = normalizeVector(value);
  return unit && Math.abs(Math.hypot(value[0], value[1], value[2]) - 1) < FRAME_TOLERANCE
    ? unit
    : null;
}

function apply(matrix, vector) {
  return matrix.map((row) => dot(row, vector));
}

function transpose(matrix) {
  return matrix[0].map((_, column) => matrix.map((row) => row[column]));
}

function multiply(a, b) {
  return a.map((row, i) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]));
}

function cardinal(value) {
  if (!finiteVector(value) || !value.every(Number.isInteger)) return null;
  const active = value.filter((component) => component !== 0);
  return active.length === 1 && Math.abs(active[0]) === 1 ? [...value] : null;
}

function turn180About(axis) {
  const [x, y, z] = axis;
  return [
    [2 * x * x - 1, 2 * x * y, 2 * x * z],
    [2 * x * y, 2 * y * y - 1, 2 * y * z],
    [2 * x * z, 2 * y * z, 2 * z * z - 1],
  ];
}

/**
 * Normalize one shared reference vector to a copied record shape, or null
 * when it breaks the contract: known kind, unit `direction`, signed-cardinal
 * `target_axis`, and the kind's own identifiers. `model_axis` must agree with
 * `direction`; `two_points` carries the original CAD endpoint pair and its
 * direction must run along the pair. Normalized records compose unchanged.
 * @param {any} value
 * @returns {{kind: string, direction: number[], target_axis: number[],
 *   face_id?: number, edge_id?: number, model_axis?: number[], points?: number[][]} | null}
 */
export function normalizeReference(value) {
  if (!value || typeof value !== 'object' || !KINDS.includes(value.kind)) return null;
  const direction = nearlyUnit(value.direction);
  const targetAxis = cardinal(value.target_axis);
  if (!direction || !targetAxis) return null;
  const record = { kind: value.kind, direction, target_axis: targetAxis };
  if (['face', 'cylinder'].includes(value.kind)) {
    if (!Number.isInteger(value.face_id) || value.face_id < 0) return null;
    record.face_id = value.face_id;
  }
  if (value.kind === 'edge') {
    if (!Number.isInteger(value.edge_id) || value.edge_id < 0) return null;
    record.edge_id = value.edge_id;
  }
  if (value.kind === 'model_axis') {
    const axis = cardinal(value.model_axis);
    if (!axis || Math.abs(dot(axis, direction) - 1) > FRAME_TOLERANCE) return null;
    record.model_axis = axis;
  }
  if (value.kind === 'two_points') {
    const points = value.points;
    if (!Array.isArray(points) || points.length !== 2 || !points.every((point) => finiteVector(point)))
      return null;
    const vector = normalizeVector(points[1].map((component, index) => component - points[0][index]));
    if (!vector || Math.abs(dot(vector, direction) - 1) > FRAME_TOLERANCE) return null;
    record.points = points.map((point) => [...point]);
  }
  return record;
}

/**
 * Validate a 3x3 proper rotation matrix (rows) and return a copied matrix.
 * Scale, shear, reflection, and non-finite entries are rejected before any
 * consumer sees the frame. Throws with a specific reason.
 * @param {any} value
 * @returns {number[][]} copied rows
 */
export function rotationMatrix(value) {
  if (!Array.isArray(value) || value.length !== 3)
    throw Error('Rotation must be a 3x3 matrix.');
  const rows = [];
  for (const row of value) {
    if (
      !Array.isArray(row) ||
      row.length !== 3 ||
      row.some((entry) => typeof entry !== 'number' || !Number.isFinite(entry))
    )
      throw Error('Rotation must hold finite rows of three numbers.');
    rows.push([row[0], row[1], row[2]]);
  }
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      const product = dot(rows[i], rows[j]);
      if (Math.abs(product - (i === j ? 1 : 0)) > FRAME_TOLERANCE)
        throw Error('Rotation must be orthonormal (no scale or shear).');
    }
  const [r0, r1, r2] = rows;
  const determinant =
    r0[0] * (r1[1] * r2[2] - r1[2] * r2[1]) -
    r0[1] * (r1[0] * r2[2] - r1[2] * r2[0]) +
    r0[2] * (r1[0] * r2[1] - r1[1] * r2[0]);
  if (Math.abs(determinant - 1) > FRAME_TOLERANCE)
    throw Error('Rotation must be a proper rotation (no reflection).');
  return rows;
}

// Validate one canonical part-orientation record into a normalized copy.
// Throws with a specific reason; see normalizePartOrientationRecord for the
// null-returning form.
function checkedRecord(record) {
  if (!record || typeof record !== 'object') throw Error('Part orientation record required.');
  const center = record.source_center_mm;
  if (!finiteVector(center))
    throw Error('Part orientation source_center_mm needs three finite coordinates.');
  const centerAtOrigin = record.center_at_origin;
  const offset = record.study_offset_mm;
  if ((centerAtOrigin != null && typeof centerAtOrigin !== 'boolean') ||
      (centerAtOrigin === true ? !finiteVector(offset) : offset != null))
    throw Error('Part orientation needs a valid centering option and study offset.');
  const rotation = rotationMatrix(record.rotation);
  const primary = normalizeReference(record.primary);
  if (record.primary != null && !primary)
    throw Error(
      'Part orientation needs a primary reference with unit direction and signed-cardinal target_axis.',
    );
  let secondary = null;
  if (record.secondary !== null && record.secondary !== undefined) {
    secondary = normalizeReference(record.secondary);
    if (!secondary) throw Error('Part orientation secondary must be a valid reference or null.');
    if (primary && Math.abs(dot(primary.target_axis, secondary.target_axis)) > TARGET_TOLERANCE)
      throw Error(
        'Part orientation secondary target_axis must be perpendicular to primary target_axis.',
      );
  }
  if (!primary && (
    centerAtOrigin !== true || secondary || record.turn_over_180 === true ||
    !rotation.every((row, i) => row.every((value, j) => Math.abs(value - IDENTITY[i][j]) <= 1e-9))
  )) throw Error('Placement without a primary reference must center the imported orientation.');
  return {
    source_center_mm: [center[0], center[1], center[2]],
    rotation,
    primary,
    secondary,
    turn_over_180: record.turn_over_180 === true,
    ...(centerAtOrigin != null ? { center_at_origin: centerAtOrigin } : {}),
    ...(offset != null ? { study_offset_mm: [...offset] } : {}),
  };
}

/**
 * Validate one canonical part-orientation record and return its immutable
 * transform frame (copied values; the record is never mutated). The frame
 * must be a proper orthonormal rotation - scale, shear, reflection, wrong
 * source center, and any non-finite entry are rejected before any scene state
 * changes. Throws with a specific reason.
 * @param {Object} record canonical part-orientation record
 * @returns {{center: number[], rotation: number[][], offset: number[], usePointBounds: boolean}}
 */
export function partOrientationFrame(record) {
  const checked = checkedRecord(record);
  return {
    center: checked.source_center_mm, rotation: checked.rotation,
    offset: orientationStudyOffset(checked), usePointBounds: checked.center_at_origin != null,
  };
}

/**
 * Validate one canonical part-orientation record, returning the normalized
 * record copy ({source_center_mm, rotation, primary, secondary,
 * turn_over_180}) or null when anything breaks the contract. The input is
 * never mutated and unknown fields are dropped.
 * @param {any} value
 * @returns {Object | null}
 */
export function normalizePartOrientationRecord(value) {
  if (value === null || value === undefined) return null;
  try {
    return checkedRecord(value);
  } catch {
    return null;
  }
}

/**
 * Shortest rotation taking the direction `from` onto the direction `to`
 * (Rodrigues). Antiparallel inputs have no unique minimal rotation; a stable
 * perpendicular axis is picked deterministically. Returns copied rows, or
 * null when either input is not a finite non-zero vector.
 * @param {ArrayLike<number>} from
 * @param {ArrayLike<number>} to
 * @returns {number[][] | null}
 */
export function minimalRotation(from, to) {
  const u = normalizeVector(from);
  const v = normalizeVector(to);
  if (!u || !v) return null;
  const cosine = dot(u, v);
  const axis = cross(u, v);
  const sine = Math.hypot(axis[0], axis[1], axis[2]);
  if (sine < DEGENERATE_TOLERANCE) {
    if (cosine > 0) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    // 180 degrees about any perpendicular axis maps u onto -u = v; choose
    // the world axis least aligned with u so the result is deterministic.
    const e =
      Math.abs(u[0]) <= Math.abs(u[1]) && Math.abs(u[0]) <= Math.abs(u[2])
        ? [1, 0, 0]
        : Math.abs(u[1]) <= Math.abs(u[2])
          ? [0, 1, 0]
          : [0, 0, 1];
    return turn180About(normalizeVector(cross(u, e)));
  }
  const n = [axis[0] / sine, axis[1] / sine, axis[2] / sine];
  const k = [
    [0, -n[2], n[1]],
    [n[2], 0, -n[0]],
    [-n[1], n[0], 0],
  ];
  const k2 = multiply(k, k);
  return [0, 1, 2].map((i) =>
    [0, 1, 2].map((j) => (i === j ? 1 : 0) + sine * k[i][j] + (1 - cosine) * k2[i][j]),
  );
}

/**
 * Compose the canonical part-orientation record for a reference/target edit.
 *
 *   A = minimal rotation (currentR @ primary.direction -> primary.target_axis)
 *   R0 = A @ currentR
 *   R0 = turn180(primary.target_axis) @ R0 when turnOver180
 *   R2 = minimal rotation (perpendicular part of R0 @ secondary.direction
 *        -> secondary.target_axis)
 *   R  = R2 @ R0
 *
 * `baseOrientation` is the optional current record (null starts from the
 * identity frame); `sourceCenter` is the original bbox center and becomes
 * `source_center_mm`. `primary`/`secondary` follow the shared reference
 * contract; `turnOver180` is a boolean. The primary maps exactly onto its
 * target axis and stays fixed through the turn-over and secondary alignment;
 * the secondary is projected perpendicular to the primary target axis first
 * (so it can never tilt the primary). Returns the full saved record
 * {source_center_mm, rotation, primary, secondary, turn_over_180} or null on
 * any invalid, degenerate (projected length < 1e-12), or bad-target input.
 * No scalar angle state is carried or recomposed. The returned record passes
 * normalizePartOrientationRecord unchanged.
 * @param {{baseOrientation?: Object | null, sourceCenter: ArrayLike<number>,
 *   primary: Object, secondary?: Object | null, turnOver180?: boolean}} input
 * @returns {Object | null}
 */
export function composeReferenceOrientation(input) {
  try {
    if (!input || typeof input !== 'object') return null;
    const { baseOrientation, sourceCenter, primary, secondary, turnOver180 } = input;
    if (turnOver180 !== undefined && typeof turnOver180 !== 'boolean') return null;
    const turn = turnOver180 === true;
    if (!finiteVector(sourceCenter)) return null;
    const ref = normalizeReference(primary);
    if (!ref) return null;
    let sec = null;
    if (secondary !== null && secondary !== undefined) {
      sec = normalizeReference(secondary);
      if (!sec) return null;
    }
    const base =
      baseOrientation === null || baseOrientation === undefined
        ? null
        : checkedRecord(baseOrientation);
    const current = base ? base.rotation : IDENTITY;
    const target = ref.target_axis;
    const aligned = normalizeVector(apply(current, ref.direction));
    if (!aligned) return null;
    let rotation = minimalRotation(aligned, target);
    if (!rotation) return null;
    rotation = multiply(rotation, current);
    if (turn) rotation = multiply(turn180About(target), rotation);
    if (sec) {
      const secondTarget = sec.target_axis;
      if (Math.abs(dot(target, secondTarget)) > TARGET_TOLERANCE) return null; // bad targets
      const mapped = apply(rotation, sec.direction);
      const along = dot(mapped, target);
      const perpendicular = [
        mapped[0] - along * target[0],
        mapped[1] - along * target[1],
        mapped[2] - along * target[2],
      ];
      const length = Math.hypot(perpendicular[0], perpendicular[1], perpendicular[2]);
      if (!(length > DEGENERATE_TOLERANCE)) return null; // degenerate: parallel to the primary
      const unit = perpendicular.map((value) => value / length);
      const axis = cross(unit, secondTarget);
      const second =
        Math.hypot(axis[0], axis[1], axis[2]) < DEGENERATE_TOLERANCE && dot(unit, secondTarget) < 0
          ? turn180About(target) // antiparallel: flip about the primary axis to keep it fixed
          : minimalRotation(unit, secondTarget);
      if (!second) return null;
      rotation = multiply(second, rotation);
    }
    return {
      source_center_mm: [sourceCenter[0], sourceCenter[1], sourceCenter[2]],
      rotation,
      primary: ref,
      secondary: sec,
      turn_over_180: turn,
    };
  } catch {
    return null;
  }
}

/**
 * Inverse of the record mapping: original CAD point from a displayed world
 * point. sourcePoint = R^T @ (worldPoint - offset) + source_center_mm. This is the
 * parent-side conversion for viewer pick positions. Preconditions:
 * `rotation`/`center` come from a validated record (or the identity frame);
 * `worldPoint` holds three finite coordinates.
 * @param {number[][]} rotation
 * @param {ArrayLike<number>} center
 * @param {ArrayLike<number>} worldPoint
 * @param {ArrayLike<number>} [offset]
 * @returns {number[]} the source point
 */
export function sourcePointFromWorld(rotation, center, worldPoint, offset = ZERO_OFFSET) {
  const local = apply(transpose(rotation), [
    worldPoint[0] - offset[0], worldPoint[1] - offset[1], worldPoint[2] - offset[2],
  ]);
  return [local[0] + center[0], local[1] + center[1], local[2] + center[2]];
}

/**
 * Inverse direction mapping: original CAD direction from a displayed world
 * direction (rotation only): sourceDirection = R^T @ worldDirection.
 * Preconditions as sourcePointFromWorld.
 * @param {number[][]} rotation
 * @param {ArrayLike<number>} worldDirection
 * @returns {number[]} the source direction
 */
export function sourceDirectionFromWorld(rotation, worldDirection) {
  return apply(transpose(rotation), worldDirection);
}
