// Pure payload validation and draw-buffer math for the unified viewer engine.
// Coordinates stay millimetres in the imported CAD frame with +Z up. Nothing
// here touches the DOM, Three.js, storage, or the network, so the engine's
// payload rules can be checked in Node without a renderer. Part-orientation
// frames map source CAD coordinates into the displayed study frame here too,
// so root-transform math is checkable without a renderer.

/**
 * Clamp a display exaggeration to the supported drawing multiplier range.
 * Exaggeration changes drawing only; 0 draws the undeformed payload and 1
 * draws the true scaled displacement.
 * @param {unknown} value
 * @returns {number} multiplier in [0, 3]
 */
export function clampExaggeration(value) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw Error('Exaggeration must be a finite number.');
  return Math.min(3, Math.max(0, value));
}

/**
 * Axis-aligned bounds [minX, minY, minZ, maxX, maxY, maxZ] of a point list.
 * @param {ArrayLike<ArrayLike<number>>} points
 * @param {(point: ArrayLike<number>) => ArrayLike<number>} [mapPoint]
 */
export function geometryBounds(points, mapPoint) {
  if (!points || typeof points.length !== 'number' || points.length === 0)
    throw Error('Geometry needs a non-empty points array.');
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i++) {
    const point = mapPoint ? mapPoint(points[i]) : points[i];
    if (!point || point.length !== 3) throw Error('Point ' + i + ' must hold three coordinates.');
    for (let axis = 0; axis < 3; axis++) {
      const value = point[axis];
      if (typeof value !== 'number' || !Number.isFinite(value))
        throw Error('Point ' + i + ' must hold three finite coordinates.');
      if (value < bounds[axis]) bounds[axis] = value;
      if (value > bounds[axis + 3]) bounds[axis + 3] = value;
    }
  }
  return bounds;
}

/** Twelve axis-aligned box edges from [minX,minY,minZ,maxX,maxY,maxZ]. */
export function boundsBoxEdges(bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 6 || !bounds.every(Number.isFinite))
    throw Error('Box bounds must hold six finite coordinates.');
  for (let axis = 0; axis < 3; axis += 1)
    if (bounds[axis] > bounds[axis + 3]) throw Error('Box minima must not exceed maxima.');
  const [x0, y0, z0, x1, y1, z1] = bounds;
  const corners = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const pairs = [
    [0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];
  return pairs.map(([a, b]) => [[...corners[a]], [...corners[b]]]);
}

/**
 * Validate one intentional geometry payload and return its retained
 * references plus display bounds. points: [x, y, z] per tessellation node;
 * triangles: node index triples; face_ids: one CAD face identifier per
 * triangle; bounds: optional display bounds override.
 * @returns {{points: ArrayLike<ArrayLike<number>>, triangles: ArrayLike<ArrayLike<number>>,
 *   faceIds: ArrayLike, bounds: number[]}}
 */
export function validateGeometryPayload(payload) {
  if (!payload || typeof payload !== 'object') throw Error('Geometry payload required.');
  const { points, triangles } = payload;
  const faceIds = payload.face_ids;
  const computed = geometryBounds(points);
  if (!triangles || typeof triangles.length !== 'number' || triangles.length === 0)
    throw Error('Geometry needs a non-empty triangles array.');
  if (!faceIds || faceIds.length !== triangles.length)
    throw Error('face_ids must list one face id per triangle.');
  for (let i = 0; i < triangles.length; i++) {
    const triangle = triangles[i];
    if (!triangle || triangle.length !== 3)
      throw Error('Triangle ' + i + ' must hold three point indices.');
    for (const node of triangle) {
      if (!Number.isInteger(node) || node < 0 || node >= points.length)
        throw Error('Triangle ' + i + ' references missing point ' + node + '.');
    }
  }
  let bounds = computed;
  if (payload.bounds !== undefined) {
    const given = payload.bounds;
    if (!given || given.length !== 6) throw Error('bounds must hold six numbers.');
    for (let axis = 0; axis < 3; axis++) {
      const low = given[axis],
        high = given[axis + 3];
      if (typeof low !== 'number' || !Number.isFinite(low)) throw Error('bounds must be finite.');
      if (typeof high !== 'number' || !Number.isFinite(high)) throw Error('bounds must be finite.');
      if (low > high) throw Error('bounds minima must not exceed their maxima.');
    }
    bounds = [given[0], given[1], given[2], given[3], given[4], given[5]];
  }
  return { points, triangles, faceIds, bounds };
}

/**
 * Corner-to-node map for a validated triangle list: flattened draw order,
 * three corners per triangle. One shared typed copy per geometry payload.
 * @param {ArrayLike<ArrayLike<number>>} triangles
 * @returns {Uint32Array}
 */
export function cornerNodeIndex(triangles) {
  const nodes = new Uint32Array(triangles.length * 3);
  for (let i = 0; i < triangles.length; i++) {
    const triangle = triangles[i];
    nodes[i * 3] = triangle[0];
    nodes[i * 3 + 1] = triangle[1];
    nodes[i * 3 + 2] = triangle[2];
  }
  return nodes;
}

/**
 * Write deformed corner positions into a caller-owned buffer:
 * original + displacement * exaggeration. Exaggeration 0 draws the undeformed
 * payload and 1 the true scaled displacement. A null displacement always
 * draws the original positions regardless of exaggeration.
 * @param {Float32Array} target three floats per corner
 * @param {ArrayLike<ArrayLike<number>>} points
 * @param {Uint32Array} nodeIndex corner-to-node map
 * @param {ArrayLike<ArrayLike<number>> | null} displacement per-node vectors
 * @param {number} exaggeration
 * @returns {Float32Array} target
 */
export function deformedPositions(target, points, nodeIndex, displacement, exaggeration) {
  const exaggerate = displacement ? clampExaggeration(exaggeration) : 0;
  for (let corner = 0; corner < nodeIndex.length; corner++) {
    const node = nodeIndex[corner],
      point = points[node],
      offset = corner * 3;
    if (displacement) {
      const vector = displacement[node];
      target[offset] = point[0] + vector[0] * exaggerate;
      target[offset + 1] = point[1] + vector[1] * exaggerate;
      target[offset + 2] = point[2] + vector[2] * exaggerate;
    } else {
      target[offset] = point[0];
      target[offset + 1] = point[1];
      target[offset + 2] = point[2];
    }
  }
  return target;
}

function faceNormal(triangle, points) {
  const a = points[triangle[0]],
    b = points[triangle[1]],
    c = points[triangle[2]];
  const ux = b[0] - a[0],
    uy = b[1] - a[1],
    uz = b[2] - a[2];
  const vx = c[0] - a[0],
    vy = c[1] - a[1],
    vz = c[2] - a[2];
  const nx = uy * vz - uz * vy,
    ny = uz * vx - ux * vz,
    nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz);
  return length > 0 ? [nx / length, ny / length, nz / length] : null;
}

/**
 * Area-weighted centroid of the actual retained triangles for a face set.
 * Null means no matching nondegenerate surface: callers must not substitute a
 * model-bounds or invented force/reaction anchor. This is an anchor for one
 * resultant direction guide, not an inferred moment center or COM.
 */
export function selectedSurfaceCentroid(points, triangles, faceIds, selectedIds) {
  if (!Array.isArray(selectedIds) || !selectedIds.length) return null;
  const selected = new Set(selectedIds);
  const weighted = [0, 0, 0];
  let totalArea = 0;
  for (let index = 0; index < triangles.length; index += 1) {
    if (!selected.has(faceIds[index])) continue;
    const triangle = triangles[index];
    const a = points[triangle[0]], b = points[triangle[1]], c = points[triangle[2]];
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const area = Math.hypot(nx, ny, nz) / 2;
    if (!(area > 1e-12)) continue;
    for (let axis = 0; axis < 3; axis += 1)
      weighted[axis] += ((a[axis] + b[axis] + c[axis]) / 3) * area;
    totalArea += area;
  }
  return totalArea > 0 ? weighted.map((value) => value / totalArea) : null;
}

/**
 * Sharp outline segments as corner-index pairs into the flattened corner
 * buffer. Boundary edges always outline; interior edges outline only past the
 * dihedral threshold in degrees (25 matches the classic CAD outline look).
 * The edge set is decided from original payload positions so outlines stay
 * stable while deformation exaggeration changes.
 * @param {ArrayLike<ArrayLike<number>>} triangles validated triangle list
 * @param {ArrayLike<ArrayLike<number>>} points
 * @param {number} [thresholdDegrees]
 * @returns {Uint32Array} pairs of corner indices
 */
export function sharpEdgePairs(triangles, points, thresholdDegrees = 25) {
  const cosine = Math.cos((Math.max(0, thresholdDegrees) * Math.PI) / 180);
  const first = new Map();
  const pairs = [];
  for (let i = 0; i < triangles.length; i++) {
    const triangle = triangles[i];
    const normal = faceNormal(triangle, points);
    for (let edge = 0; edge < 3; edge++) {
      const cornerA = i * 3 + edge,
        cornerB = i * 3 + ((edge + 1) % 3);
      const nodeA = triangle[edge],
        nodeB = triangle[(edge + 1) % 3];
      const key = Math.min(nodeA, nodeB) + ':' + Math.max(nodeA, nodeB);
      const seen = first.get(key);
      if (!seen) {
        first.set(key, { cornerA, cornerB, normal, boundary: true });
      } else if (seen.boundary) {
        seen.boundary = false;
        if (!normal || !seen.normal || normal[0] * seen.normal[0] + normal[1] * seen.normal[1] + normal[2] * seen.normal[2] < cosine)
          pairs.push(seen.cornerA, seen.cornerB);
      } else {
        // Non-manifold edge: keep it visible.
        pairs.push(cornerA, cornerB);
      }
    }
  }
  for (const seen of first.values()) if (seen.boundary) pairs.push(seen.cornerA, seen.cornerB);
  return Uint32Array.from(pairs);
}

/** Draw shared CAD face boundaries and open exterior edges on a tessellated surface. */
export function surfaceOutlinePairs(triangles, faceIds, pointCount) {
  const unmatched = new Map();
  const pairs = [];
  for (let i = 0; i < triangles.length; i++) {
    const triangle = triangles[i];
    const offset = i * 3;
    for (let edge = 0; edge < 3; edge++) {
      const next = (edge + 1) % 3;
      const a = triangle[edge], b = triangle[next];
      const key = Math.min(a, b) * pointCount + Math.max(a, b);
      const neighbor = unmatched.get(key);
      if (neighbor === undefined) {
        unmatched.set(key, offset + edge);
      } else {
        unmatched.delete(key);
        if (faceIds[Math.floor(neighbor / 3)] !== faceIds[i]) pairs.push(offset + edge, offset + next);
      }
    }
  }
  for (const corner of unmatched.values()) {
    const offset = corner - (corner % 3);
    pairs.push(corner, offset + ((corner + 1) % 3));
  }
  return Uint32Array.from(pairs);
}

// --- part orientation frames -------------------------------------------

/**
 * Map one source point through a rotation frame: q = R @ (p - center).
 * Preconditions: `rotation` and `center` come from orientationFrame (or are
 * the identity frame [0, 0, 0]); `point` holds three finite coordinates.
 * @param {number[][]} rotation
 * @param {ArrayLike<number>} center
 * @param {ArrayLike<number>} point
 * @param {ArrayLike<number>} [offset] Study-frame translation after rotation.
 * @returns {number[]} the mapped point
 */
export function orientedPoint(rotation, center, point, offset = ZERO_OFFSET) {
  const x = point[0] - center[0],
    y = point[1] - center[1],
    z = point[2] - center[2];
  return [
    rotation[0][0] * x + rotation[0][1] * y + rotation[0][2] * z + offset[0],
    rotation[1][0] * x + rotation[1][1] * y + rotation[1][2] * z + offset[1],
    rotation[2][0] * x + rotation[2][1] * y + rotation[2][2] * z + offset[2],
  ];
}

const ZERO_OFFSET = [0, 0, 0];

/**
 * Map one direction through a rotation frame (rotation only, no translation):
 * q = R @ v. Preconditions as orientedPoint.
 * @param {number[][]} rotation
 * @param {ArrayLike<number>} vector
 * @returns {number[]} the mapped direction (same length as the input)
 */
export function orientedDirection(rotation, vector) {
  return [
    rotation[0][0] * vector[0] + rotation[0][1] * vector[1] + rotation[0][2] * vector[2],
    rotation[1][0] * vector[0] + rotation[1][1] * vector[1] + rotation[1][2] * vector[2],
    rotation[2][0] * vector[0] + rotation[2][1] * vector[1] + rotation[2][2] * vector[2],
  ];
}

/**
 * Axis-aligned display bounds of the eight transformed bounds corners:
 * the full displayed geometry bounds under the root transform, computed from
 * at most eight corner samples (no vertex scans). Preconditions: `bounds` is
 * a validated [minX, minY, minZ, maxX, maxY, maxZ] list; `rotation`/`center`
 * come from orientationFrame.
 * @param {ArrayLike<number>} bounds
 * @param {number[][]} rotation
 * @param {ArrayLike<number>} center
 * @returns {number[]} [minX, minY, minZ, maxX, maxY, maxZ]
 */
export function transformedBounds(bounds, rotation, center) {
  if (!bounds || bounds.length !== 6) throw Error('transformedBounds needs six bounds numbers.');
  const minimum = [Infinity, Infinity, Infinity],
    maximum = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const point = orientedPoint(rotation, center, [
      corner & 1 ? bounds[3] : bounds[0],
      corner & 2 ? bounds[4] : bounds[1],
      corner & 4 ? bounds[5] : bounds[2],
    ]);
    for (let axis = 0; axis < 3; axis++) {
      if (point[axis] < minimum[axis]) minimum[axis] = point[axis];
      if (point[axis] > maximum[axis]) maximum[axis] = point[axis];
    }
  }
  return [minimum[0], minimum[1], minimum[2], maximum[0], maximum[1], maximum[2]];
}
