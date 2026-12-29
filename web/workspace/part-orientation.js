// Physical reference-based part orientation record and dependent-frame updates.
// The UI supplies the absolute transform computed from real reference elements.

import { yProjectedFrame } from '../frames.js';
import {
  cross,
  dot,
  normalizePartOrientationRecord as normalizePartOrientation,
  orientationStudyOffset,
  orientedDirection,
  orientedPoint,
  sourceDirectionFromWorld,
  sourcePointFromWorld,
} from '../viewer/reference-transform.js';

export { normalizePartOrientation };

function finiteVector(value, length = 3) {
  return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

function normalizeVector(value) {
  if (!finiteVector(value)) return null;
  const length = Math.hypot(...value);
  if (!(length > 1e-12)) return null;
  return value.map((component) => component / length);
}

export function orientationVectorOnPoint(orientation, point) {
  return orientedPoint(orientation.rotation, orientation.source_center_mm, point, orientationStudyOffset(orientation));
}

export function orientationVectorOnDirection(orientation, direction) {
  return orientedDirection(orientation.rotation, direction);
}

/**
 * Express a study-space offset/bearing rotation angle in original CAD space so
 * `yProjectedFrame(sourceAxis, sourceAngle).x` rotates back onto
 * `yProjectedFrame(studyAxis, studyAngle).x` under `orientation.rotation`.
 */
export function offsetRotationInSource(axis, rotationDeg, orientation) {
  if (!orientation) return rotationDeg;
  const sourceAxis = normalizeVector(sourceDirectionFromWorld(orientation.rotation, axis));
  const studySide = yProjectedFrame(axis, rotationDeg).x;
  const desired = normalizeVector(sourceDirectionFromWorld(orientation.rotation, studySide));
  const base = yProjectedFrame(sourceAxis, 0).x;
  const sine = dot(cross(base, desired), sourceAxis);
  const cosine = dot(base, desired);
  return (Math.atan2(sine, cosine) * 180) / Math.PI;
}

/** Convert one validated study-space offset/bearing spec to its inverse-R raw-CAD frame. */
export function offsetGuideToSource(spec, orientation) {
  if (!orientation) return spec;
  const offset = orientationStudyOffset(orientation);
  const pointToSource = (pt) => sourcePointFromWorld(orientation.rotation, orientation.source_center_mm, pt, offset);
  const directionToSource = (dir) => sourceDirectionFromWorld(orientation.rotation, dir);
  const local = {
    ...spec,
    origin: pointToSource(spec.origin),
    other_end: pointToSource(spec.other_end),
    axis: directionToSource(spec.axis),
    rotation_deg: offsetRotationInSource(spec.axis, spec.rotation_deg, orientation),
  };
  if (spec.bearing) {
    local.bearing = {
      ...spec.bearing,
      seat_point: spec.bearing.seat_point ? pointToSource(spec.bearing.seat_point) : null,
      seat_normal: spec.bearing.seat_normal ? directionToSource(spec.bearing.seat_normal) : null,
      bore_rotation_deg: offsetRotationInSource(spec.axis, spec.bearing.bore_rotation_deg, orientation),
    };
  }
  return local;
}

function mapDirectionThroughFrames(direction, previous, next) {
  if (!finiteVector(direction)) return null;
  const source = previous
    ? sourceDirectionFromWorld(previous.rotation, direction)
    : [...direction];
  return next ? orientationVectorOnDirection(next, source) : source;
}

function mapPointThroughFrames(point, previous, next) {
  if (!finiteVector(point)) return null;
  const source = previous
    ? sourcePointFromWorld(previous.rotation, previous.source_center_mm, point, orientationStudyOffset(previous))
    : [...point];
  return next ? orientationVectorOnPoint(next, source) : source;
}

function rotationsEqual(a, b) {
  return a.every((row, i) => row.every((value, j) => Math.abs(value - b[i][j]) < 1e-9));
}

/** Keep pin and rotation axes attached to the CAD, including their axial datum.
 * Engagement distances are relative to the datum and never receive the offset.
 */
export function moveAxisThroughFrames(item, previous, next) {
  if (!item.axis_origin_mm || !item.axis_direction) return item;
  return {
    ...item,
    axis_origin_mm: mapPointThroughFrames(item.axis_origin_mm, previous, next),
    axis_direction: normalizeVector(mapDirectionThroughFrames(item.axis_direction, previous, next)),
  };
}

/** Change the physical transform but keep CAD roles and part-attached layer frames. */
export function applyPartOrientation(physical, nextValue) {
  const next = normalizePartOrientation(nextValue);
  if (nextValue !== null && !next) return physical;
  const previous = physical.part_orientation;
  const same = previous === null && next === null;
  const previousOffset = previous && orientationStudyOffset(previous);
  const nextOffset = next && orientationStudyOffset(next);
  const sameTransform = same || (previous && next &&
    rotationsEqual(previous.rotation, next.rotation) &&
    previous.source_center_mm.every((value, index) => Math.abs(value - next.source_center_mm[index]) < 1e-9) &&
    previousOffset.every((value, index) => Math.abs(value - nextOffset[index]) < 1e-9));
  if (sameTransform) return { ...physical, part_orientation: next };
  const result = { ...physical, part_orientation: next };
  if (physical.layer_orientation) {
    result.layer_orientation = {
      ...physical.layer_orientation,
      build_direction: normalizeVector(
        mapDirectionThroughFrames(physical.layer_orientation.build_direction, previous, next),
      ),
      ...(physical.layer_orientation.bed_point
        ? { bed_point: mapPointThroughFrames(physical.layer_orientation.bed_point, previous, next) }
        : {}),
    };
  }
  for (const key of ['interference_fits', 'prescribed_displacements']) {
    if (physical[key]?.length) {
      result[key] = physical[key].map((item) => moveAxisThroughFrames(item, previous, next));
    }
  }
  if (result.offset_load) {
    const spec = { ...result.offset_load, origin: null, other_end: null, axis: null, bearing: null, bore_faces: [] };
    delete spec.bore_model_id;
    delete spec.bore_radius_mm;
    result.offset_load = spec;
  }
  return result;
}

function axisLabel(axis) {
  const index = axis.findIndex((value) => value !== 0);
  return `${axis[index] > 0 ? '+' : '−'}${'XYZ'[index]}`;
}

function sourceLabel(reference) {
  if (reference.kind === 'face') return `face ${reference.face_id}`;
  if (reference.kind === 'cylinder') return `bore face ${reference.face_id}`;
  if (reference.kind === 'edge') return `edge ${reference.edge_id}`;
  if (reference.kind === 'two_points') return 'two-point direction';
  return `model ${axisLabel(reference.model_axis)}`;
}

export function partOrientationText(physical) {
  const orientation = physical?.part_orientation;
  if (!orientation) return 'Imported CAD orientation · no physical adjustment';
  if (!orientation.primary) return 'Imported CAD orientation · bounds center at origin';
  const primary = `${sourceLabel(orientation.primary)} → ${axisLabel(orientation.primary.target_axis)}`;
  const secondary = orientation.secondary
    ? ` · ${sourceLabel(orientation.secondary)} in-plane toward ${axisLabel(orientation.secondary.target_axis)}`
    : ' · closest orientation';
  const turn = orientation.turn_over_180 ? ' · turned over in-plane' : '';
  const placement = orientation.center_at_origin == null ? 'imported bounds pivot at origin'
    : orientation.center_at_origin ? 'bounds center at origin' : 'imported position';
  return `${primary}${secondary}${turn} · ${placement}`;
}
