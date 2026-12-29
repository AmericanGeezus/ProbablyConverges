import {
  orientedDirection,
  orientedPoint,
  partOrientationFrame,
} from '../viewer/reference-transform.js';

export const STUDY_PLANES = {
  YZ: { normal: [1, 0, 0], axis: 'X', color: '#e5484d', label: 'YZ plane (X)' },
  XZ: { normal: [0, 1, 0], axis: 'Y', color: '#46a758', label: 'XZ plane (Y)' },
  XY: { normal: [0, 0, 1], axis: 'Z', color: '#3b82f6', label: 'XY plane (Z)' },
};
export const PLANE_ORDER = ['YZ', 'XZ', 'XY'];

const EPS = 1e-5;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function lerp3(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function boundsOfTriangles(triangles, filterSet = null) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let found = false;
  for (let i = 0; i < triangles.length; i++) {
    const tri = triangles[i];
    if (filterSet && !filterSet.has(tri.regionId)) continue;
    found = true;
    for (const p of [tri.a, tri.b, tri.c]) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] > maxZ) maxZ = p[2];
    }
  }
  return found ? [minX, minY, minZ, maxX, maxY, maxZ] : null;
}

export function extentOfBounds(bounds, normal) {
  if (!bounds) return { min: -50, max: 50, span: 100 };
  let min = Infinity;
  let max = -Infinity;
  for (const x of [bounds[0], bounds[3]]) {
    for (const y of [bounds[1], bounds[4]]) {
      for (const z of [bounds[2], bounds[5]]) {
        const value = x * normal[0] + y * normal[1] + z * normal[2];
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }
  }
  return { min, max, span: Math.max(max - min, 1e-3) };
}

function centerOfBounds(bounds) {
  return bounds ? [0, 1, 2].map((i) => (bounds[i] + bounds[i + 3]) / 2) : [0, 0, 0];
}

export function sourceToStudyPoint(point, orientation = null) {
  if (!orientation) return [point[0], point[1], point[2]];
  const { center, rotation, offset } = partOrientationFrame(orientation);
  return orientedPoint(rotation, center, point, offset);
}

/**
 * Build the oriented study-space base mesh once when the workshop opens.
 * @param {{points: number[][], triangles: number[][], face_ids: number[]}} model
 * @param {Object | null} orientation
 */
export function buildBaseMesh(model, orientation = null) {
  const frame = orientation ? partOrientationFrame(orientation) : null;
  const srcPoints = model.points;
  const worldPoints = new Array(srcPoints.length);
  if (frame) {
    const { center, rotation, offset } = frame;
    for (let i = 0; i < srcPoints.length; i++) {
      worldPoints[i] = orientedPoint(rotation, center, srcPoints[i], offset);
    }
  } else {
    for (let i = 0; i < srcPoints.length; i++) {
      const p = srcPoints[i];
      worldPoints[i] = [p[0], p[1], p[2]];
    }
  }

  const tris = model.triangles;
  const faces = model.face_ids;
  const triangles = new Array(tris.length);
  const regions = new Set();
  for (let i = 0; i < tris.length; i++) {
    const [i0, i1, i2] = tris[i];
    const sourceFaceId = faces[i];
    const regionId = String(sourceFaceId);
    regions.add(regionId);
    triangles[i] = {
      a: worldPoints[i0],
      b: worldPoints[i1],
      c: worldPoints[i2],
      regionId,
      sourceFaceId,
    };
  }
  const bounds = boundsOfTriangles(triangles);
  return { triangles, regions, bounds };
}

/**
 * Expand one operation (`plane`, `bands`, or `grid`) into its world-space planes.
 */
export function expandOperationPlanes(op, scopeBounds) {
  const b = scopeBounds;
  const c = centerOfBounds(b);
  if (op.kind === 'plane') {
    const meta = STUDY_PLANES[op.plane];
    if (!meta) return [];
    const coord = Number(op.coord) || 0;
    const makePlane = (value, isMirror) => {
      const delta = value - dot(c, meta.normal);
      return {
        origin: c.map((v, i) => v + meta.normal[i] * delta),
        normal: [...meta.normal],
        axis: meta.axis,
        plane: op.plane,
        coord: value,
        isMirror,
        sign: isMirror ? -1 : 1,
      };
    };
    const out = [makePlane(coord, false)];
    // At zero offset the mirror coincides with the primary, so emit one cut.
    if (op.mirrored && Math.abs(coord) > 1e-4) {
      out.push(makePlane(-coord, true));
    }
    return out;
  }
  if (op.kind === 'bands') {
    const meta = STUDY_PLANES[op.plane];
    if (!meta) return [];
    const count = Math.max(2, Math.min(20, Math.round(Number(op.count) || 2)));
    const { min, max } = extentOfBounds(b, meta.normal);
    const out = [];
    for (let index = 1; index < count; index++) {
      const coord = min + ((max - min) * index) / count;
      const delta = coord - dot(c, meta.normal);
      out.push({
        origin: c.map((v, i) => v + meta.normal[i] * delta),
        normal: [...meta.normal],
        axis: meta.axis,
        plane: op.plane,
        coord,
      });
    }
    return out;
  }
  if (op.kind === 'grid') {
    const specs = [
      { plane: 'YZ', count: op.counts?.X ?? 1 },
      { plane: 'XZ', count: op.counts?.Y ?? 1 },
      { plane: 'XY', count: op.counts?.Z ?? 1 },
    ];
    const out = [];
    for (const entry of specs) {
      const count = Math.max(1, Math.min(10, Math.round(Number(entry.count) || 1)));
      if (count <= 1) continue;
      const meta = STUDY_PLANES[entry.plane];
      const { min, max } = extentOfBounds(b, meta.normal);
      for (let index = 1; index < count; index++) {
        const coord = min + ((max - min) * index) / count;
        const delta = coord - dot(c, meta.normal);
        out.push({
          origin: c.map((v, i) => v + meta.normal[i] * delta),
          normal: [...meta.normal],
          axis: meta.axis,
          plane: entry.plane,
          coord,
        });
      }
    }
    return out;
  }
  return [];
}

/**
 * Clip triangles against one plane, returning updated triangles and exact cut line segments.
 * Only regions actually straddling the plane receive `+`/`-` child region IDs;
 * untouched regions keep their exact prior ID so unrelated operations can reorder freely.
 */
function clipTrianglesByPlane(triangles, targetSet, plane, suffixTag) {
  const { origin, normal } = plane;
  const planeD = dot(origin, normal);
  const posRegions = new Set();
  const negRegions = new Set();
  const straddleRegions = new Set();

  // Pass 1: identify which regions genuinely span both sides of the plane.
  for (let i = 0; i < triangles.length; i++) {
    const tri = triangles[i];
    if (targetSet && !targetSet.has(tri.regionId)) continue;
    const da = dot(tri.a, normal) - planeD;
    const db = dot(tri.b, normal) - planeD;
    const dc = dot(tri.c, normal) - planeD;
    const hasPos = da > EPS || db > EPS || dc > EPS;
    const hasNeg = da < -EPS || db < -EPS || dc < -EPS;
    if (hasPos && hasNeg) {
      straddleRegions.add(tri.regionId);
    } else if (hasPos) {
      posRegions.add(tri.regionId);
    } else if (hasNeg) {
      negRegions.add(tri.regionId);
    }
  }
  for (const r of posRegions) {
    if (negRegions.has(r)) straddleRegions.add(r);
  }

  if (straddleRegions.size === 0) {
    return { triangles, segments: [] };
  }

  const nextTriangles = [];
  const segments = [];
  const nextRegions = new Set();

  for (let i = 0; i < triangles.length; i++) {
    const tri = triangles[i];
    if (!straddleRegions.has(tri.regionId)) {
      nextTriangles.push(tri);
      nextRegions.add(tri.regionId);
      continue;
    }

    const pts = [tri.a, tri.b, tri.c];
    const dists = [
      dot(tri.a, normal) - planeD,
      dot(tri.b, normal) - planeD,
      dot(tri.c, normal) - planeD,
    ];
    const pos = [];
    const neg = [];
    for (let k = 0; k < 3; k++) {
      if (dists[k] >= 0) pos.push(k);
      else neg.push(k);
    }

    const posId = `${tri.regionId}|${suffixTag}:+`;
    const negId = `${tri.regionId}|${suffixTag}:-`;

    if (pos.length === 3) {
      nextTriangles.push({ ...tri, regionId: posId });
      nextRegions.add(posId);
      continue;
    }
    if (neg.length === 3) {
      nextTriangles.push({ ...tri, regionId: negId });
      nextRegions.add(negId);
      continue;
    }

    // Triangle crosses the plane: 1 vertex on one side, 2 on the other.
    const loneIsPos = pos.length === 1;
    const lone = loneIsPos ? pos[0] : neg[0];
    const otherA = loneIsPos ? neg[0] : pos[0];
    const otherB = loneIsPos ? neg[1] : pos[1];

    const dLone = dists[lone];
    const dA = dists[otherA];
    const dB = dists[otherB];
    const tA = dLone / (dLone - dA);
    const tB = dLone / (dLone - dB);
    const pA = lerp3(pts[lone], pts[otherA], tA);
    const pB = lerp3(pts[lone], pts[otherB], tB);

    segments.push(pA[0], pA[1], pA[2], pB[0], pB[1], pB[2]);

    const loneId = loneIsPos ? posId : negId;
    const pairId = loneIsPos ? negId : posId;
    nextTriangles.push({ a: pts[lone], b: pA, c: pB, regionId: loneId, sourceFaceId: tri.sourceFaceId });
    nextTriangles.push({ a: pA, b: pts[otherA], c: pts[otherB], regionId: pairId, sourceFaceId: tri.sourceFaceId });
    nextTriangles.push({ a: pA, b: pts[otherB], c: pB, regionId: pairId, sourceFaceId: tri.sourceFaceId });
    nextRegions.add(loneId);
    nextRegions.add(pairId);
  }

  return { triangles: nextTriangles, segments, regions: nextRegions };
}

/**
 * Pick a guaranteed interior point (centroid of the largest triangle) inside a region
 * at its exact stack step, so OCC face matching stays accurate even after earlier cuts move.
 */
export function regionInteriorPoint(meshState, regionId) {
  if (!meshState?.triangles?.length) return null;
  let bestArea = -1;
  let bestPoint = null;
  const tris = meshState.triangles;
  for (let i = 0; i < tris.length; i++) {
    const tri = tris[i];
    if (tri.regionId !== regionId) continue;
    const ux = tri.b[0] - tri.a[0], uy = tri.b[1] - tri.a[1], uz = tri.b[2] - tri.a[2];
    const vx = tri.c[0] - tri.a[0], vy = tri.c[1] - tri.a[1], vz = tri.c[2] - tri.a[2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const area2 = cx * cx + cy * cy + cz * cz;
    if (area2 > bestArea) {
      bestArea = area2;
      bestPoint = [
        (tri.a[0] + tri.b[0] + tri.c[0]) / 3,
        (tri.a[1] + tri.b[1] + tri.c[1]) / 3,
        (tri.a[2] + tri.b[2] + tri.c[2]) / 3,
      ];
    }
  }
  return bestPoint;
}

/**
 * Evaluate the full ordered operation list top-down.
 * @param {ReturnType<typeof buildBaseMesh>} baseMesh
 * @param {Array<Object>} operations
 * @param {number} focusIndex index of the currently edited/drafted operation
 */
export function evaluateOperationStack(baseMesh, operations, focusIndex = operations.length) {
  let triangles = baseMesh.triangles;
  let regions = new Set(baseMesh.regions);
  let meshAtFocus = null;
  const results = [];

  for (let index = 0; index < operations.length; index++) {
    const stepMesh = { triangles, regions: new Set(regions) };
    if (index === focusIndex) {
      meshAtFocus = stepMesh;
    }
    const op = operations[index];
    const targets = Array.isArray(op.targets) ? op.targets : [];
    let targetSet = null;
    if (targets.length > 0) {
      const missing = targets.filter((t) => !regions.has(t.regionId));
      if (missing.length > 0) {
        results.push({
          id: op.id,
          status: 'invalid',
          message: 'Targets a split face that does not exist at this step. Pick faces here or move this operation below the cut that created it.',
          planes: expandOperationPlanes(op, baseMesh.bounds),
          segments: new Float32Array(0),
          missingTargets: missing.map((m) => m.regionId),
          resolvedTargets: [],
        });
        continue;
      }
      targetSet = new Set(targets.map((t) => t.regionId));
    }

    const resolvedTargets = targets.map((t) => ({
      regionId: t.regionId,
      sourceFaceId: t.sourceFaceId,
      point: regionInteriorPoint(stepMesh, t.regionId) ?? t.point,
    }));

    const scopeBounds = (targetSet ? boundsOfTriangles(triangles, targetSet) : null) ?? baseMesh.bounds;
    const planes = expandOperationPlanes(op, scopeBounds);
    const opSegments = [];

    // Multiple planes inside one op (Bands / Grid) all apply to the target faces
    // and any sub-regions created by earlier planes within the same op.
    let activeTargetSet = targetSet ? new Set(targetSet) : null;
    for (let pIdx = 0; pIdx < planes.length; pIdx++) {
      const suffix = `${op.id}_${pIdx}`;
      const clipped = clipTrianglesByPlane(triangles, activeTargetSet, planes[pIdx], suffix);
      triangles = clipped.triangles;
      if (clipped.regions) {
        regions = clipped.regions;
        if (activeTargetSet) {
          for (const r of regions) {
            if (r.includes(`|${suffix}:`)) activeTargetSet.add(r);
          }
        }
      }
      for (let s = 0; s < clipped.segments.length; s++) opSegments.push(clipped.segments[s]);
    }

    if (!planes.length) {
      results.push({
        id: op.id,
        status: 'no-hit',
        message: 'Set at least one cut to slice the part.',
        planes,
        segments: new Float32Array(0),
        resolvedTargets,
      });
    } else if (!opSegments.length) {
      results.push({
        id: op.id,
        status: 'no-hit',
        message: targets.length
          ? 'Cut planes do not cross the selected faces at this position.'
          : 'Cut planes do not cross the model at this position.',
        planes,
        segments: new Float32Array(0),
        resolvedTargets,
      });
    } else {
      results.push({
        id: op.id,
        status: 'ok',
        message: null,
        planes,
        segments: new Float32Array(opSegments),
        resolvedTargets,
      });
    }
  }

  if (!meshAtFocus) {
    meshAtFocus = { triangles, regions: new Set(regions) };
  }
  return { results, meshAtFocus, finalMesh: { triangles, regions } };
}

function pointToTriangleDistSq(p, a, b, c) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return dot(ap, ap);

  const bp = [p[0] - b[0], p[1] - b[1], p[2] - b[2]];
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return dot(bp, bp);

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    const q = [a[0] + v * ab[0] - p[0], a[1] + v * ab[1] - p[1], a[2] + v * ab[2] - p[2]];
    return dot(q, q);
  }

  const cp = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return dot(cp, cp);

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    const q = [a[0] + w * ac[0] - p[0], a[1] + w * ac[1] - p[1], a[2] + w * ac[2] - p[2]];
    return dot(q, q);
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    const q = [b[0] + w * (c[0] - b[0]) - p[0], b[1] + w * (c[1] - b[1]) - p[1], b[2] + w * (c[2] - b[2]) - p[2]];
    return dot(q, q);
  }

  const denom = 1 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const q = [
    a[0] + ab[0] * v + ac[0] * w - p[0],
    a[1] + ab[1] * v + ac[1] * w - p[1],
    a[2] + ab[2] * v + ac[2] * w - p[2],
  ];
  return dot(q, q);
}

/**
 * Resolve a 3D surface click onto the exact partitioned sub-region present at that step.
 */
export function pickRegionAtPoint(meshState, worldPoint, sourceFaceId) {
  if (!meshState?.triangles?.length) return null;
  let bestRegion = null;
  let bestDist = Infinity;
  let bestCenter = null;
  const tris = meshState.triangles;
  for (let i = 0; i < tris.length; i++) {
    const tri = tris[i];
    if (sourceFaceId != null && tri.sourceFaceId !== sourceFaceId) continue;
    const dist = pointToTriangleDistSq(worldPoint, tri.a, tri.b, tri.c);
    if (dist < bestDist) {
      bestDist = dist;
      bestRegion = tri.regionId;
      bestCenter = [
        (tri.a[0] + tri.b[0] + tri.c[0]) / 3,
        (tri.a[1] + tri.b[1] + tri.c[1]) / 3,
        (tri.a[2] + tri.b[2] + tri.c[2]) / 3,
      ];
    }
  }
  return bestRegion
    ? { regionId: bestRegion, sourceFaceId, point: [...worldPoint], fallbackPoint: bestCenter }
    : null;
}

/**
 * Build a flat Float32Array of triangle vertex positions for highlighting selected sub-regions.
 */
export function buildRegionHighlightBuffer(meshState, regionIds) {
  if (!meshState?.triangles?.length || !regionIds?.length) return new Float32Array(0);
  const set = new Set(regionIds);
  const coords = [];
  const tris = meshState.triangles;
  for (let i = 0; i < tris.length; i++) {
    const tri = tris[i];
    if (!set.has(tri.regionId)) continue;
    coords.push(
      tri.a[0], tri.a[1], tri.a[2],
      tri.b[0], tri.b[1], tri.b[2],
      tri.c[0], tri.c[1], tri.c[2],
    );
  }
  return new Float32Array(coords);
}

const EDGE_PLANAR_TOL_MM = 1e-3;
const EDGE_CLUSTER_TOL_MM = 2e-3;
const EDGE_MIN_SEG_MM = 1e-3;

function mergeFloat32(arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

/**
 * Extract exact study-space snap targets from CAD face boundary edges (both
 * straight edges and planar curved seams such as fillet tangencies) along each
 * study plane axis (`YZ` → X, `XZ` → Y, `XY` → Z).
 *
 * Exterior outer-wall bounds are excluded because a cut plane sitting on the
 * outer silhouette cannot split the solid. When exact OCC straight-edge
 * endpoints are supplied via `referenceEdges`, their double-precision
 * coordinates take precedence inside each cluster.
 *
 * @param {{points: number[][], triangles: number[][], face_ids: number[]}} model
 * @param {Object | null} orientation
 * @param {Array<{endpoints: number[][]}> | null} [referenceEdges]
 * @returns {{YZ: Array<{coord: number, segments: Float32Array, totalLength: number}>, XZ: Array<any>, XY: Array<any>}}
 */
export function extractEdgeSnapTargets(model, orientation = null, referenceEdges = null) {
  const empty = { YZ: [], XZ: [], XY: [] };
  if (!model?.points?.length || !model?.triangles?.length || !model?.face_ids?.length) return empty;

  const frame = orientation ? partOrientationFrame(orientation) : null;
  const srcPoints = model.points;
  const pointCount = srcPoints.length;
  const worldPoints = new Array(pointCount);
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pointCount; i++) {
    const p = frame
      ? orientedPoint(frame.rotation, frame.center, srcPoints[i], frame.offset)
      : [srcPoints[i][0], srcPoints[i][1], srcPoints[i][2]];
    worldPoints[i] = p;
    if (p[0] < bounds[0]) bounds[0] = p[0];
    if (p[1] < bounds[1]) bounds[1] = p[1];
    if (p[2] < bounds[2]) bounds[2] = p[2];
    if (p[0] > bounds[3]) bounds[3] = p[0];
    if (p[1] > bounds[4]) bounds[4] = p[1];
    if (p[2] > bounds[5]) bounds[5] = p[2];
  }

  // Collect shared CAD face boundary segments (face_id changes across edge)
  // plus any open boundary edges, deduplicated by vertex-index pair.
  const unmatched = new Map();
  const rawSegments = [];
  const tris = model.triangles;
  const faceIds = model.face_ids;
  for (let i = 0; i < tris.length; i++) {
    const tri = tris[i];
    const f = faceIds[i];
    for (let e = 0; e < 3; e++) {
      const a = tri[e];
      const b = tri[(e + 1) % 3];
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = lo * pointCount + hi;
      const prevFace = unmatched.get(key);
      if (prevFace === undefined) {
        unmatched.set(key, f);
      } else {
        unmatched.delete(key);
        if (prevFace !== f) {
          rawSegments.push({ a: worldPoints[lo], b: worldPoints[hi], exact: false });
        }
      }
    }
  }
  for (const key of unmatched.keys()) {
    const lo = Math.floor(key / pointCount);
    const hi = key - lo * pointCount;
    rawSegments.push({ a: worldPoints[lo], b: worldPoints[hi], exact: false });
  }

  // Fold in exact OCC straight edges when available so their vertex coordinates
  // anchor any matching tessellation cluster without discretization error.
  for (const edge of referenceEdges ?? []) {
    if (!Array.isArray(edge?.endpoints) || edge.endpoints.length !== 2) continue;
    const a = sourceToStudyPoint(edge.endpoints[0], orientation);
    const b = sourceToStudyPoint(edge.endpoints[1], orientation);
    rawSegments.push({ a, b, exact: true });
  }

  const planeAxes = [
    ['YZ', 0],
    ['XZ', 1],
    ['XY', 2],
  ];
  const result = { YZ: [], XZ: [], XY: [] };

  for (const [planeName, axis] of planeAxes) {
    const minVal = bounds[axis];
    const maxVal = bounds[axis + 3];
    const candidates = [];
    for (let i = 0; i < rawSegments.length; i++) {
      const { a, b, exact } = rawSegments[i];
      if (Math.abs(a[axis] - b[axis]) > EDGE_PLANAR_TOL_MM) continue;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (len < EDGE_MIN_SEG_MM) continue;
      const coord = (a[axis] + b[axis]) / 2;
      if (coord <= minVal + EDGE_PLANAR_TOL_MM || coord >= maxVal - EDGE_PLANAR_TOL_MM) continue;
      candidates.push({ coord, a, b, len, exact });
    }
    if (!candidates.length) continue;

    candidates.sort((u, v) => u.coord - v.coord);
    const clusters = [];
    for (const seg of candidates) {
      const last = clusters[clusters.length - 1];
      if (last && Math.abs(seg.coord - last.anchor) <= EDGE_CLUSTER_TOL_MM) {
        last.segs.push(seg);
        last.weightSum += seg.len;
        last.weightedCoord += seg.coord * seg.len;
        if (seg.exact) {
          last.exactWeight += seg.len;
          last.exactWeightedCoord += seg.coord * seg.len;
        }
      } else {
        clusters.push({
          anchor: seg.coord,
          segs: [seg],
          weightSum: seg.len,
          weightedCoord: seg.coord * seg.len,
          exactWeight: seg.exact ? seg.len : 0,
          exactWeightedCoord: seg.exact ? seg.coord * seg.len : 0,
        });
      }
    }

    result[planeName] = clusters.map((cluster) => {
      const coord = cluster.exactWeight > 0
        ? cluster.exactWeightedCoord / cluster.exactWeight
        : cluster.weightedCoord / cluster.weightSum;
      // Only include mesh boundary segments for drawing when available (avoids
      // doubling lines when both OCC and mesh edges describe the same seam).
      const drawSegs = cluster.segs.some((s) => !s.exact)
        ? cluster.segs.filter((s) => !s.exact)
        : cluster.segs;
      const buf = new Float32Array(drawSegs.length * 6);
      for (let i = 0; i < drawSegs.length; i++) {
        const s = drawSegs[i];
        const o = i * 6;
        buf[o] = s.a[0];
        buf[o + 1] = s.a[1];
        buf[o + 2] = s.a[2];
        buf[o + 3] = s.b[0];
        buf[o + 4] = s.b[1];
        buf[o + 5] = s.b[2];
      }
      return {
        coord,
        segments: buf,
        totalLength: drawSegs.reduce((sum, s) => sum + s.len, 0),
      };
    });
  }

  return result;
}

/**
 * Find the nearest CAD face-edge snap target for a plane drag or pick.
 * For mirrored cuts, checks both the dragged plane and its symmetric twin
 * and merges both matching edge clusters for visual highlighting.
 */
export function findNearestEdgeSnap(targets, rawCoord, threshold, mirrored = false, planeSign = 1) {
  if (!targets?.length || !(threshold > 0)) return null;
  const draggedCoord = planeSign * rawCoord;
  let best = null;

  for (const target of targets) {
    const dist = Math.abs(target.coord - draggedCoord);
    if (dist <= threshold && (!best || dist < best.dist)) {
      best = {
        dist,
        coord: planeSign * target.coord,
        snappedCoord: target.coord,
        target,
      };
    }
    if (mirrored) {
      const mirrorDist = Math.abs(target.coord - (-draggedCoord));
      if (mirrorDist <= threshold && (!best || mirrorDist < best.dist)) {
        best = {
          dist: mirrorDist,
          coord: -planeSign * target.coord,
          snappedCoord: target.coord,
          target,
        };
      }
    }
  }
  if (!best) return null;

  if (mirrored && Math.abs(best.coord) > 1e-4) {
    const twinCoord = -best.snappedCoord;
    const twin = targets.find((t) => Math.abs(t.coord - twinCoord) <= EDGE_CLUSTER_TOL_MM);
    if (twin && twin !== best.target) {
      return {
        ...best,
        segments: mergeFloat32([best.target.segments, twin.segments]),
      };
    }
  }
  return { ...best, segments: best.target.segments };
}

export function sourceToStudyDirection(direction, orientation = null) {
  if (!orientation) return [direction[0], direction[1], direction[2]];
  const { rotation } = partOrientationFrame(orientation);
  return orientedDirection(rotation, direction);
}

function studyPlaneForNormal(worldNormal) {
  const len = Math.hypot(worldNormal[0], worldNormal[1], worldNormal[2]);
  if (!(len > 1e-9)) return null;
  const n = [worldNormal[0] / len, worldNormal[1] / len, worldNormal[2] / len];
  let best = null;
  for (const name of PLANE_ORDER) {
    const align = Math.abs(dot(n, STUDY_PLANES[name].normal));
    if (!best || align > best.align) best = { name, align };
  }
  return best && best.align >= 0.99 ? best.name : null;
}

/**
 * Reconstruct an editable Face Workshop operation stack from saved
 * `workshop.json` operations against the clean parent `baseMesh`.
 *
 * Handles both newer operations carrying explicit `recipe` metadata and legacy
 * `workshop.json` records (deriving study plane, exact coordinate, mirror flag,
 * band/grid counts, and top-down split-region targets from the saved CAD planes
 * and target points).
 */
export function hydrateWorkshopOperations(savedOperations, baseMesh, orientation = null) {
  if (!Array.isArray(savedOperations) || !savedOperations.length || !baseMesh) return [];
  const hydrated = [];

  for (let index = 0; index < savedOperations.length; index++) {
    const saved = savedOperations[index];
    if (!saved || typeof saved !== 'object') continue;
    const id = typeof saved.id === 'string' && saved.id ? saved.id : `op-${index + 1}`;
    const kind = ['plane', 'bands', 'grid'].includes(saved.kind) ? saved.kind : 'plane';
    const recipe = saved.recipe && typeof saved.recipe === 'object' ? saved.recipe : null;
    const savedPlanes = Array.isArray(saved.planes) ? saved.planes : [];

    // Resolve targets against the exact mesh state produced by operations above this one.
    const stepState = evaluateOperationStack(baseMesh, hydrated, hydrated.length);
    const stepMesh = stepState.meshAtFocus;
    const targets = [];
    const seenRegions = new Set();
    for (const entry of saved.targets ?? []) {
      if (!Array.isArray(entry?.point) || entry.point.length !== 3) continue;
      const worldPoint = sourceToStudyPoint(entry.point, orientation);
      const sourceFaceId = Number.isInteger(entry.source_face_id) ? entry.source_face_id : null;
      const picked = pickRegionAtPoint(stepMesh, worldPoint, sourceFaceId);
      if (picked && !seenRegions.has(picked.regionId)) {
        seenRegions.add(picked.regionId);
        targets.push({
          regionId: picked.regionId,
          sourceFaceId: picked.sourceFaceId,
          point: picked.point,
        });
      }
    }

    if (kind === 'grid') {
      let counts = { X: 1, Y: 1, Z: 1 };
      if (recipe?.counts) {
        counts = {
          X: Math.max(1, Math.min(10, Math.round(Number(recipe.counts.X) || 1))),
          Y: Math.max(1, Math.min(10, Math.round(Number(recipe.counts.Y) || 1))),
          Z: Math.max(1, Math.min(10, Math.round(Number(recipe.counts.Z) || 1))),
        };
      } else {
        const axisCounts = { X: 0, Y: 0, Z: 0 };
        for (const p of savedPlanes) {
          if (!Array.isArray(p?.normal) || p.normal.length !== 3) continue;
          const planeName = studyPlaneForNormal(sourceToStudyDirection(p.normal, orientation));
          if (planeName) axisCounts[STUDY_PLANES[planeName].axis] += 1;
        }
        counts = {
          X: Math.max(1, Math.min(10, axisCounts.X + 1)),
          Y: Math.max(1, Math.min(10, axisCounts.Y + 1)),
          Z: Math.max(1, Math.min(10, axisCounts.Z + 1)),
        };
      }
      hydrated.push({ id, kind: 'grid', counts, visible: true, targets });
      continue;
    }

    const firstPlane = savedPlanes[0];
    const derivedPlane = Array.isArray(firstPlane?.normal) && firstPlane.normal.length === 3
      ? studyPlaneForNormal(sourceToStudyDirection(firstPlane.normal, orientation))
      : null;
    const planeName = derivedPlane ?? (STUDY_PLANES[recipe?.plane] ? recipe.plane : 'YZ');

    if (kind === 'bands') {
      const count = Math.max(
        2,
        Math.min(20, Math.round(Number(recipe?.count ?? (savedPlanes.length + 1)) || 2)),
      );
      hydrated.push({ id, kind: 'bands', plane: planeName, count, visible: true, targets });
      continue;
    }

    // Plane cut (single or mirrored pair)
    const studyNormal = STUDY_PLANES[planeName].normal;
    let coord = Number.isFinite(recipe?.coord) ? recipe.coord : 0;
    let mirrored = Boolean(recipe?.mirrored);
    if (Array.isArray(firstPlane?.origin) && firstPlane.origin.length === 3) {
      const worldOrigin0 = sourceToStudyPoint(firstPlane.origin, orientation);
      coord = dot(worldOrigin0, studyNormal);
      if (savedPlanes.length === 2 && Array.isArray(savedPlanes[1]?.origin) && savedPlanes[1].origin.length === 3) {
        const worldOrigin1 = sourceToStudyPoint(savedPlanes[1].origin, orientation);
        const coord1 = dot(worldOrigin1, studyNormal);
        if (Math.abs(coord + coord1) <= 1e-3) {
          mirrored = true;
          coord = Math.abs(coord);
        }
      }
    }
    hydrated.push({
      id,
      kind: 'plane',
      plane: planeName,
      coord,
      mirrored,
      visible: true,
      targets,
    });
  }

  return hydrated;
}
