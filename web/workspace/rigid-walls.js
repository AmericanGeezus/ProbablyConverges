// Pure, DOM-free domain helpers for frictionless, stationary rigid stop
// supports. All stop coordinates (`origin_mm`, `normal`, `wall_point_mm`) live
// in study coordinates (mm), matching `pc/rigid_wall.py`.

import { formatNumber } from '../number-format.js';
import { orientationStudyOffset, orientedPoint } from '../viewer/reference-transform.js';
import { INITIAL_PENETRATION_TOLERANCE_MM } from './contact-fit.js';

export const RIGID_WALL_PENETRATION_TOL_MM = INITIAL_PENETRATION_TOLERANCE_MM;
export const RIGID_WALL_COLOR = '#60a5fa';

export const WALL_AXIS_PRESETS = [
  { label: '+X', normal: [1, 0, 0] },
  { label: '-X', normal: [-1, 0, 0] },
  { label: '+Y', normal: [0, 1, 0] },
  { label: '-Y', normal: [0, -1, 0] },
  { label: '+Z', normal: [0, 0, 1] },
  { label: '-Z', normal: [0, 0, -1] },
];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/**
 * Normalize a 3D direction vector; returns null if zero or non-finite.
 * @param {number[]|null|undefined} vec
 * @returns {[number, number, number]|null}
 */
export function normalizeNormal(vec) {
  if (!Array.isArray(vec) || vec.length !== 3) return null;
  const nums = vec.map(Number);
  if (!nums.every(Number.isFinite)) return null;
  const length = Math.hypot(nums[0], nums[1], nums[2]);
  if (!(length > 1e-12)) return null;
  return [nums[0] / length, nums[1] / length, nums[2] / length].map((v) => (v === 0 ? 0 : v));
}

/**
 * Compute `{ normal, wallPoint }` in study coordinates from wall parameters.
 * `wallPoint = origin_mm - clearance_mm * normal`.
 * @param {{ origin_mm?: number[], normal?: number[], clearance_mm?: number }} params
 */
export function rigidWallPlanePoint(params) {
  const normal = normalizeNormal(params?.normal);
  const origin = Array.isArray(params?.origin_mm) && params.origin_mm.length === 3
    ? params.origin_mm.map(Number)
    : null;
  const clearance = Number(params?.clearance_mm ?? 0);
  if (!normal || !origin || !origin.every(Number.isFinite) || !Number.isFinite(clearance) || clearance < 0) {
    return null;
  }
  return {
    normal,
    wallPoint: [
      origin[0] - clearance * normal[0],
      origin[1] - clearance * normal[1],
      origin[2] - clearance * normal[2],
    ],
  };
}

function rotateDirection(vec, orientation) {
  if (!orientation?.rotation) return vec;
  const r = orientation.rotation;
  return [
    r[0][0] * vec[0] + r[0][1] * vec[1] + r[0][2] * vec[2],
    r[1][0] * vec[0] + r[1][1] * vec[1] + r[1][2] * vec[2],
    r[2][0] * vec[0] + r[2][1] * vec[1] + r[2][2] * vec[2],
  ];
}

function toStudyPoint(point, orientation) {
  if (!orientation) return [point[0], point[1], point[2]];
  return orientedPoint(
    orientation.rotation,
    orientation.source_center_mm,
    point,
    orientationStudyOffset(orientation),
  );
}

/**
 * Derive default study-space stop `{ origin_mm, normal }` from a flat CAD face.
 * Always places the stop outside the selected face with the local solid on the
 * free side (`free-side normal = -outward_normal` in study space). Never uses
 * body-centroid orientation so concave / C-shaped parts orient accurately.
 * @param {Object|null} model
 * @param {number} faceId
 * @param {Object|null} [orientation]
 * @returns {{ origin_mm: [number, number, number], normal: [number, number, number] }|null}
 */
export function rigidWallFromFace(model, faceId, orientation = null) {
  if (!model?.faces?.length) return null;
  const face = model.faces.find((f) => f.id === faceId);
  if (!face || face.type !== 'Plane') return null;

  let outward = normalizeNormal(face.outward_normal);
  let center = Array.isArray(face.center) && face.center.length === 3 ? face.center.map(Number) : null;

  // Gmsh preview triangles are strictly outward-wound; sum area-weighted cross
  // products for faces that do not carry a pre-saved outward_normal.
  if ((!outward || !center) && model.points?.length && model.triangles?.length && model.face_ids?.length) {
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    let areaSum = 0;
    for (let i = 0; i < model.triangles.length; i += 1) {
      if (model.face_ids[i] !== faceId) continue;
      const [a, b, c] = model.triangles[i];
      const p0 = model.points[a];
      const p1 = model.points[b];
      const p2 = model.points[c];
      if (!p0 || !p1 || !p2) continue;
      const n = cross(sub(p1, p0), sub(p2, p0));
      const area2 = Math.hypot(n[0], n[1], n[2]);
      if (!(area2 > 1e-12)) continue;
      nx += n[0];
      ny += n[1];
      nz += n[2];
      areaSum += area2;
      cx += ((p0[0] + p1[0] + p2[0]) / 3) * area2;
      cy += ((p0[1] + p1[1] + p2[1]) / 3) * area2;
      cz += ((p0[2] + p1[2] + p2[2]) / 3) * area2;
    }
    if (!outward) outward = normalizeNormal([nx, ny, nz]);
    if (!center && areaSum > 0) center = [cx / areaSum, cy / areaSum, cz / areaSum];
  }

  if (!outward || !center || !center.every(Number.isFinite)) return null;
  const outwardStudy = normalizeNormal(rotateDirection(outward, orientation));
  if (!outwardStudy) return null;
  const originStudy = toStudyPoint(center, orientation);
  return {
    origin_mm: originStudy,
    normal: outwardStudy.map((v) => (v === 0 ? 0 : -v)),
  };
}

/**
 * Measure initial signed clearance of a rigid wall's participating faces using
 * the model's preview vertices transformed into study space.
 * @param {Object|null} model
 * @param {{ faces?: number[], parameters?: Object }} wall
 * @param {Object|null} [orientation]
 */
export function measureRigidWallClearance(model, wall, orientation = null) {
  const plane = rigidWallPlanePoint(wall?.parameters);
  const faceSet = new Set(wall?.faces ?? []);
  if (!plane || !faceSet.size || !model?.points?.length || !model?.triangles?.length || !model?.face_ids?.length) {
    return { minClearanceMm: null, maxClearanceMm: null, penetratingMm: 0, hasGeometry: false };
  }
  const visited = new Set();
  let minD = Infinity;
  let maxD = -Infinity;
  for (let i = 0; i < model.triangles.length; i += 1) {
    if (!faceSet.has(model.face_ids[i])) continue;
    for (const vertexIndex of model.triangles[i]) {
      if (visited.has(vertexIndex)) continue;
      visited.add(vertexIndex);
      const raw = model.points[vertexIndex];
      if (!raw) continue;
      const p = toStudyPoint(raw, orientation);
      const d = dot(sub(p, plane.wallPoint), plane.normal);
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }
  }
  if (!visited.size || !Number.isFinite(minD)) {
    return { minClearanceMm: null, maxClearanceMm: null, penetratingMm: 0, hasGeometry: false };
  }
  return {
    minClearanceMm: minD,
    maxClearanceMm: maxD,
    penetratingMm: Math.max(0, -minD),
    hasGeometry: true,
  };
}

/**
 * Create a new rigid stop entry with a unique ID (`RS1`, `RS2`, ...) centered
 * on the model's study bounds (or `[0, 0, 0]`).
 * @param {Array<{ id?: string }>} existing
 * @param {Object|null} [model]
 * @param {Object|null} [orientation]
 */
export function newRigidWall(existing = [], model = null, orientation = null) {
  const used = new Set((existing ?? []).map((entry) => entry.id));
  let n = 1;
  while (used.has(`RS${n}`)) n += 1;
  let origin = [0, 0, 0];
  if (Array.isArray(model?.bounds) && model.bounds.length === 6) {
    const rawCenter = [
      (model.bounds[0] + model.bounds[3]) / 2,
      (model.bounds[1] + model.bounds[4]) / 2,
      (model.bounds[2] + model.bounds[5]) / 2,
    ];
    origin = toStudyPoint(rawCenter, orientation).map((v) => Math.round(v * 1000) / 1000);
  }
  return {
    kind: 'rigid_stop',
    id: `RS${n}`,
    faces: [],
    parameters: {
      origin_mm: origin,
      normal: [0, 0, 1],
      clearance_mm: 0,
      name: null,
    },
  };
}

/**
 * Deduplicated CAD face IDs across all configured rigid stop supports.
 * @param {{ rigid_stops?: Array<{ faces?: number[] }> }|null|undefined} physical
 * @returns {number[]}
 */
export function rigidWallFaces(physical) {
  return [...new Set((physical?.rigid_stops ?? []).flatMap((wall) => wall.faces ?? []))];
}

/**
 * Short axis label (`'+X'`, `'-Y'`, etc.) when aligned to a study axis, else `'Tilted'`.
 * @param {number[]|null|undefined} normal
 * @returns {string}
 */
export function rigidWallAxisLabel(normal) {
  const unit = normalizeNormal(normal);
  if (!unit) return 'Invalid';
  for (const preset of WALL_AXIS_PRESETS) {
    if (dot(unit, preset.normal) > 0.9995) return preset.label;
  }
  return `Tilted (${unit.map((v) => formatNumber(v)).join(', ')})`;
}

/**
 * Short human-readable title for a rigid stop support.
 * @param {{ id?: string, name?: string|null, parameters?: { name?: string|null } }} wall
 */
export function rigidWallLabel(wall) {
  const name = wall?.parameters?.name ?? wall?.name ?? null;
  const id = wall?.id ?? 'RS';
  return name ? `${id} · ${name}` : `${id} · Rigid stop`;
}

/**
 * Concise metadata subtitle for layer rows and setup ledgers.
 * @param {{ faces?: number[], parameters?: { normal?: number[], clearance_mm?: number } }} wall
 */
export function rigidWallSummary(wall) {
  const params = wall?.parameters ?? wall ?? {};
  const axis = rigidWallAxisLabel(params.normal);
  const clearance = Number(params.clearance_mm ?? 0);
  const gapText = clearance > 0 ? `${formatNumber(clearance)} mm gap` : '0 mm gap';
  const count = wall?.faces?.length ?? 0;
  return `Free side ${axis} · ${gapText} · ${count} ${count === 1 ? 'face' : 'faces'}`;
}

/**
 * Pure update for one rigid stop support entry inside a physical record.
 * @param {Object} physical
 * @param {string} id
 * @param {Object} patch
 */
export function editRigidWall(physical, id, patch) {
  return {
    ...physical,
    rigid_stops: (physical.rigid_stops ?? []).map((wall) => (
      wall.id === id
        ? {
            ...wall,
            ...patch,
            parameters: patch.parameters ? { ...wall.parameters, ...patch.parameters } : wall.parameters,
          }
        : wall
    )),
  };
}

/**
 * Pure toggle of one participating contact face on a rigid stop support.
 * @param {Object} physical
 * @param {string} id
 * @param {number} faceId
 */
export function toggleRigidWallFace(physical, id, faceId) {
  const wall = (physical.rigid_stops ?? []).find((entry) => entry.id === id);
  if (!wall) return physical;
  const faces = wall.faces.includes(faceId)
    ? wall.faces.filter((f) => f !== faceId)
    : [...wall.faces, faceId].sort((a, b) => a - b);
  return editRigidWall(physical, id, { faces });
}
