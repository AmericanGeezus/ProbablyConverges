// Pure geometry helper for sweeping a datum line along a study axis (X, Y, or Z)
// across a single CAD face's extent and measuring the closest point on each
// axis-aligned slice of the deformed face.
//
// Sign evaluation is parameterized via `signMode`:
//   - 'reference' (default): projects each slice vector onto the unit reference
//     direction in the slice plane so stations that cross to the opposite side
//     of the datum line report negative distance and `crossed: true`.
//   - 'unsigned': reports non-negative Euclidean distance in the slice plane.

const EPS = 1e-9;

function lerp3(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

/**
 * Intersect a single triangle (in true 1x deformed coordinates) with the plane
 * `coord[axis] = targetCoord`, carrying interpolated undeformed & displacement
 * coordinates for each intersection endpoint.
 */
function sliceTriangleAtAxis(d0, d1, d2, u0, u1, u2, v0, v1, v2, axis, targetCoord) {
  const vals = [d0[axis] - targetCoord, d1[axis] - targetCoord, d2[axis] - targetCoord];
  const dPts = [d0, d1, d2];
  const uPts = [u0, u1, u2];
  const vPts = [v0, v1, v2];
  const hits = [];

  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    const vi = vals[i];
    const vj = vals[j];
    if (Math.abs(vi) <= EPS) {
      hits.push({ d: dPts[i], u: uPts[i], v: vPts[i] });
    }
    if ((vi < -EPS && vj > EPS) || (vi > EPS && vj < -EPS)) {
      const t = vi / (vi - vj);
      hits.push({
        d: lerp3(dPts[i], dPts[j], t),
        u: lerp3(uPts[i], uPts[j], t),
        v: lerp3(vPts[i], vPts[j], t),
      });
    }
  }
  if (hits.length < 2) return null;

  // Deduplicate coinciding vertex hits and pick the two farthest endpoints.
  let bestA = hits[0];
  let bestB = hits[1];
  let bestDistSq = -1;
  for (let i = 0; i < hits.length; i++) {
    for (let j = i + 1; j < hits.length; j++) {
      const a = hits[i].d;
      const b = hits[j].d;
      const distSq = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
      if (distSq > bestDistSq) {
        bestDistSq = distSq;
        bestA = hits[i];
        bestB = hits[j];
      }
    }
  }
  return [bestA, bestB];
}

/**
 * Möller–Trumbore segment-triangle intersection for open segment `t in (tMin, tMax)`.
 * Returns true if segment `origin -> origin + dir` hits triangle `(v0, v1, v2)`.
 */
function segmentHitsTriangle(origin, dir, v0, v1, v2, tMin = 1e-3, tMax = 1 - 1e-3) {
  const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
  const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
  const px = dir[1] * e2z - dir[2] * e2y;
  const py = dir[2] * e2x - dir[0] * e2z;
  const pz = dir[0] * e2y - dir[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < EPS) return false;
  const invDet = 1 / det;
  const tx = origin[0] - v0[0], ty = origin[1] - v0[1], tz = origin[2] - v0[2];
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-6 || u > 1 + 1e-6) return false;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * invDet;
  if (v < -1e-6 || u + v > 1 + 1e-6) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > tMin && t < tMax;
}

function triangleNormal(d0, d1, d2) {
  const ax = d1[0] - d0[0], ay = d1[1] - d0[1], az = d1[2] - d0[2];
  const bx = d2[0] - d0[0], by = d2[1] - d0[1], bz = d2[2] - d0[2];
  const nx = ay * bz - az * by;
  const ny = az * bx - ax * bz;
  const nz = ax * by - ay * bx;
  const len = Math.hypot(nx, ny, nz);
  return len > EPS ? [nx / len, ny / len, nz / len] : [0, 0, 0];
}

/**
 * Closest point on segment AB (in 3D, lying in the slice plane) to point P.
 */
function closestOnSegment(p, segA, segB) {
  const a = segA.d;
  const b = segB.d;
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const lenSq = abx * abx + aby * aby + abz * abz;
  const t = lenSq > EPS
    ? Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby + (p[2] - a[2]) * abz) / lenSq))
    : 0;
  const d = lerp3(a, b, t);
  const dx = d[0] - p[0];
  const dy = d[1] - p[1];
  const dz = d[2] - p[2];
  return {
    distSq: dx * dx + dy * dy + dz * dz,
    d,
    u: lerp3(segA.u, segB.u, t),
    v: lerp3(segA.v, segB.v, t),
  };
}

/**
 * Intersect segment AB (in 3D, lying in the slice plane) with the plane
 * `coord[targetAxis] = targetCoord` so the resulting rung from `p` runs
 * strictly along the remaining study axis.
 */
function intersectSegmentAtAxis(p, segA, segB, targetAxis, targetCoord) {
  const va = segA.d[targetAxis] - targetCoord;
  const vb = segB.d[targetAxis] - targetCoord;
  if ((va < -EPS && vb < -EPS) || (va > EPS && vb > EPS)) return null;
  const denom = va - vb;
  const t = Math.abs(denom) > EPS ? Math.max(0, Math.min(1, va / denom)) : 0.5;
  const d = lerp3(segA.d, segB.d, t);
  const dx = d[0] - p[0];
  const dy = d[1] - p[1];
  const dz = d[2] - p[2];
  return {
    distSq: dx * dx + dy * dy + dz * dz,
    d,
    u: lerp3(segA.u, segB.u, t),
    v: lerp3(segA.v, segB.v, t),
  };
}

/**
 * Compute an axis-aligned sweep of stations from a datum line to points on a
 * single deformed CAD face.
 *
 * When `measureAxis` is null (default), each station finds the closest
 * unoccluded front-facing point on the face in the slice plane perpendicular
 * to `axis`. When `measureAxis` is one of the two axes perpendicular to `axis`,
 * each station shoots strictly along `measureAxis` (optionally restricted to
 * `measureSign` = +1 or -1) so teeth stay parallel to the chosen axis and never
 * snap diagonally to off-axis face bounds.
 *
 * @param {{
 *   points: ArrayLike<ArrayLike<number>>,
 *   nodeIndex: ArrayLike<number>,
 *   faceIds: ArrayLike<number>,
 *   displacement: ArrayLike<ArrayLike<number>> | null,
 *   faceId: number,
 *   datum: number[],
 *   refVector?: number[] | null,
 *   axis?: 0 | 1 | 2,
 *   measureAxis?: 0 | 1 | 2 | null,
 *   measureSign?: -1 | 0 | 1,
 *   mode?: 'count' | 'step',
 *   count?: number,
 *   stepMm?: number,
 *   signMode?: 'reference' | 'unsigned',
 * }} params
 */
export function computeFaceAxisSweep({
  points,
  nodeIndex,
  faceIds,
  displacement,
  faceId,
  datum,
  refVector = null,
  axis = 2,
  measureAxis = null,
  measureSign = 0,
  mode = 'count',
  count = 10,
  stepMm = 1,
  signMode = 'reference',
}) {
  if (!points || !nodeIndex || !faceIds || faceId == null || !datum) return null;

  const validMeasureAxis =
    (measureAxis === 0 || measureAxis === 1 || measureAxis === 2) && measureAxis !== axis
      ? measureAxis
      : null;
  const validMeasureSign = validMeasureAxis != null && (measureSign === 1 || measureSign === -1)
    ? measureSign
    : 0;
  const thirdAxis = validMeasureAxis != null ? (3 - axis - validMeasureAxis) : null;

  // Gather triangles belonging to `faceId` and all exterior triangles for occlusion checks.
  const tris = [];
  const allTris = [];
  let minCoord = Infinity;
  let maxCoord = -Infinity;
  const otherA = (axis + 1) % 3;
  const otherB = (axis + 2) % 3;
  for (let tri = 0; tri < faceIds.length; tri++) {
    const i0 = nodeIndex[tri * 3];
    const i1 = nodeIndex[tri * 3 + 1];
    const i2 = nodeIndex[tri * 3 + 2];
    const u0 = points[i0], u1 = points[i1], u2 = points[i2];
    if (!u0 || !u1 || !u2) continue;
    const v0 = displacement?.[i0] ?? [0, 0, 0];
    const v1 = displacement?.[i1] ?? [0, 0, 0];
    const v2 = displacement?.[i2] ?? [0, 0, 0];
    const d0 = [u0[0] + v0[0], u0[1] + v0[1], u0[2] + v0[2]];
    const d1 = [u1[0] + v1[0], u1[1] + v1[1], u1[2] + v1[2]];
    const d2 = [u2[0] + v2[0], u2[1] + v2[1], u2[2] + v2[2]];
    const tMin = Math.min(d0[axis], d1[axis], d2[axis]);
    const tMax = Math.max(d0[axis], d1[axis], d2[axis]);
    const aMin = Math.min(d0[otherA], d1[otherA], d2[otherA]);
    const aMax = Math.max(d0[otherA], d1[otherA], d2[otherA]);
    const bMin = Math.min(d0[otherB], d1[otherB], d2[otherB]);
    const bMax = Math.max(d0[otherB], d1[otherB], d2[otherB]);
    const entry = { triIndex: tri, d0, d1, d2, u0, u1, u2, v0, v1, v2, tMin, tMax, aMin, aMax, bMin, bMax };
    allTris.push(entry);
    if (faceIds[tri] === faceId) {
      entry.normal = triangleNormal(d0, d1, d2);
      if (validMeasureAxis != null) {
        const hitSeg = sliceTriangleAtAxis(d0, d1, d2, u0, u1, u2, v0, v1, v2, thirdAxis, datum[thirdAxis]);
        if (hitSeg) {
          const s0 = hitSeg[0].d[validMeasureAxis] - datum[validMeasureAxis];
          const s1 = hitSeg[1].d[validMeasureAxis] - datum[validMeasureAxis];
          if (validMeasureSign === 0 || s0 * validMeasureSign >= -EPS || s1 * validMeasureSign >= -EPS) {
            const c0 = hitSeg[0].d[axis];
            const c1 = hitSeg[1].d[axis];
            if (Math.min(c0, c1) < minCoord) minCoord = Math.min(c0, c1);
            if (Math.max(c0, c1) > maxCoord) maxCoord = Math.max(c0, c1);
          }
        }
      } else {
        if (tMin < minCoord) minCoord = tMin;
        if (tMax > maxCoord) maxCoord = tMax;
      }
      tris.push(entry);
    }
  }
  if (!tris.length || !Number.isFinite(minCoord) || !Number.isFinite(maxCoord)) return null;

  function isOccluded(origin, target, targetTriIndex, coord) {
    const dir = [target[0] - origin[0], target[1] - origin[1], target[2] - origin[2]];
    const segLenSq = dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2];
    if (segLenSq <= EPS) return false;
    const sAMin = Math.min(origin[otherA], target[otherA]);
    const sAMax = Math.max(origin[otherA], target[otherA]);
    const sBMin = Math.min(origin[otherB], target[otherB]);
    const sBMax = Math.max(origin[otherB], target[otherB]);
    for (let i = 0; i < allTris.length; i++) {
      const t = allTris[i];
      if (t.triIndex === targetTriIndex) continue;
      if (coord < t.tMin - EPS || coord > t.tMax + EPS) continue;
      if (t.aMax < sAMin - EPS || t.aMin > sAMax + EPS) continue;
      if (t.bMax < sBMin - EPS || t.bMin > sBMax + EPS) continue;
      if (segmentHitsTriangle(origin, dir, t.d0, t.d1, t.d2)) return true;
    }
    return false;
  }

  const span = maxCoord - minCoord;
  if (span <= EPS) return null;

  // Build station coordinates along `axis`, inset slightly at ends so slice hits cleanly.
  const inset = Math.min(span * 0.005, 1e-3);
  const startCoord = minCoord + inset;
  const endCoord = maxCoord - inset;
  const coords = [];
  if (mode === 'step' && Number.isFinite(stepMm) && stepMm > 0) {
    const maxStations = 80;
    const effectiveStep = Math.max(stepMm, (endCoord - startCoord) / (maxStations - 1));
    for (let c = startCoord; c <= endCoord + EPS; c += effectiveStep) {
      coords.push(Math.min(c, endCoord));
    }
    if (coords.length < 2 || endCoord - coords[coords.length - 1] > effectiveStep * 0.25) {
      coords.push(endCoord);
    }
  } else {
    const n = Math.max(2, Math.min(80, Math.round(Number(count) || 10)));
    for (let i = 0; i < n; i++) {
      coords.push(startCoord + ((endCoord - startCoord) * i) / (n - 1));
    }
  }

  // Unit reference direction in the slice plane (zero along `axis`).
  let refUnit = null;
  if (signMode === 'reference') {
    if (validMeasureAxis != null && validMeasureSign !== 0) {
      refUnit = [0, 0, 0];
      refUnit[validMeasureAxis] = validMeasureSign;
    } else if (refVector) {
      const r = [refVector[0], refVector[1], refVector[2]];
      r[axis] = 0;
      if (thirdAxis != null) r[thirdAxis] = 0;
      const len = Math.hypot(r[0], r[1], r[2]);
      if (len > EPS) refUnit = [r[0] / len, r[1] / len, r[2] / len];
    }
  }

  const stations = [];
  for (const coord of coords) {
    const stationDatum = [datum[0], datum[1], datum[2]];
    stationDatum[axis] = coord;
    let best = null;
    for (const tri of tris) {
      if (coord < tri.tMin - EPS || coord > tri.tMax + EPS) continue;
      const seg = sliceTriangleAtAxis(
        tri.d0, tri.d1, tri.d2,
        tri.u0, tri.u1, tri.u2,
        tri.v0, tri.v1, tri.v2,
        axis,
        coord,
      );
      if (!seg) continue;
      const cand = validMeasureAxis != null
        ? intersectSegmentAtAxis(stationDatum, seg[0], seg[1], thirdAxis, datum[thirdAxis])
        : closestOnSegment(stationDatum, seg[0], seg[1]);
      if (!cand) continue;
      if (validMeasureAxis != null && validMeasureSign !== 0) {
        const delta = cand.d[validMeasureAxis] - stationDatum[validMeasureAxis];
        if (delta * validMeasureSign < -EPS) continue;
      }
      if (best && cand.distSq >= best.distSq) continue;
      // Reject rungs approaching from the interior (back side) of the face.
      const dist = Math.sqrt(cand.distSq);
      if (dist > EPS) {
        const toDatumX = stationDatum[0] - cand.d[0];
        const toDatumY = stationDatum[1] - cand.d[1];
        const toDatumZ = stationDatum[2] - cand.d[2];
        const facing = toDatumX * tri.normal[0] + toDatumY * tri.normal[1] + toDatumZ * tri.normal[2];
        if (facing < -1e-4 * dist) continue;
      }
      // Reject rungs that pass through the solid mesh before reaching the face.
      if (isOccluded(stationDatum, cand.d, tri.triIndex, coord)) continue;
      best = cand;
    }
    if (!best) continue;
    const distance = Math.sqrt(best.distSq);
    let signedDistance = distance;
    let crossed = false;
    if (refUnit) {
      const vx = best.d[0] - stationDatum[0];
      const vy = best.d[1] - stationDatum[1];
      const vz = best.d[2] - stationDatum[2];
      const dot = vx * refUnit[0] + vy * refUnit[1] + vz * refUnit[2];
      if (dot < -EPS) {
        signedDistance = -distance;
        crossed = true;
      }
    }
    stations.push({
      coord,
      datum: stationDatum,
      endUndeformed: best.u,
      endDisplacement: best.v,
      distance,
      signedDistance,
      crossed,
    });
  }

  if (!stations.length) return null;

  let minIndex = 0;
  let maxIndex = 0;
  let sum = 0;
  let hasCrossing = false;
  for (let i = 0; i < stations.length; i++) {
    const val = signMode === 'reference' ? stations[i].signedDistance : stations[i].distance;
    const minVal = signMode === 'reference' ? stations[minIndex].signedDistance : stations[minIndex].distance;
    const maxVal = signMode === 'reference' ? stations[maxIndex].signedDistance : stations[maxIndex].distance;
    if (val < minVal) minIndex = i;
    if (val > maxVal) maxIndex = i;
    if (stations[i].crossed) hasCrossing = true;
    sum += val;
  }

  const spineMin = stations[0].coord;
  const spineMax = stations[stations.length - 1].coord;
  return {
    axis,
    measureAxis: validMeasureAxis,
    measureSign: validMeasureSign,
    faceId,
    signMode,
    extent: [spineMin, spineMax],
    spineStart: [
      axis === 0 ? spineMin : datum[0],
      axis === 1 ? spineMin : datum[1],
      axis === 2 ? spineMin : datum[2],
    ],
    spineEnd: [
      axis === 0 ? spineMax : datum[0],
      axis === 1 ? spineMax : datum[1],
      axis === 2 ? spineMax : datum[2],
    ],
    stations,
    minIndex,
    maxIndex,
    min: signMode === 'reference' ? stations[minIndex].signedDistance : stations[minIndex].distance,
    minCoord: stations[minIndex].coord,
    max: signMode === 'reference' ? stations[maxIndex].signedDistance : stations[maxIndex].distance,
    maxCoord: stations[maxIndex].coord,
    mean: sum / stations.length,
    hasCrossing,
  };
}
