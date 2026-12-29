// Compare imported face geometry in the reference face's frame using
// rotation-invariant distances and angles.
function signature(face, bodyFaces) {
  return bodyFaces.map((other) => {
    const offset = other.center.map((value, axis) => value - face.center[axis]);
    const dot = (vector) =>
      vector.reduce((sum, value, axis) => sum + value * face.outward_normal[axis], 0);
    return {
      type: other.type,
      area: other.area_mm2,
      distance: Math.hypot(...offset),
      height: face.outward_normal ? dot(offset) : 0,
      angle: face.outward_normal && other.outward_normal ? dot(other.outward_normal) : null,
    };
  });
}

function matches(reference, candidate) {
  if (reference.length !== candidate.length) return false;
  const remaining = [...candidate];
  for (const a of reference) {
    const index = remaining.findIndex(
      (b) =>
        a.type === b.type &&
        Math.abs(a.area - b.area) <= 1e-5 * Math.max(1, a.area) &&
        Math.abs(a.distance - b.distance) <= 1e-4 &&
        Math.abs(a.height - b.height) <= 1e-4 &&
        (a.angle === null || b.angle === null
          ? a.angle === b.angle
          : Math.abs(a.angle - b.angle) <= 1e-5),
    );
    if (index === -1) return false;
    remaining.splice(index, 1);
  }
  return true;
}

function matchesEdges(a, b) {
  if (!a || !b) return true; // Older imported previews carry area and centers.
  return a.length === b.length && a.every((length, index) => Math.abs(length - b[index]) <= 1e-4);
}

const subtract = (a, b) => a.map((value, i) => value - b[i]);
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const cross = (a, b) =>
  a.map((_, i) => a[(i + 1) % 3] * b[(i + 2) % 3] - a[(i + 2) % 3] * b[(i + 1) % 3]);
const unit = (vector) => {
  const length = Math.hypot(...vector);
  return length > 1e-6 ? vector.map((value) => value / length) : null;
};
const close = (a, b, tolerance) => Math.hypot(...subtract(a, b)) <= tolerance;
const matchesArea = (a, b) => Math.abs(a.area_mm2 - b.area_mm2) <= 1e-5 * Math.max(1, a.area_mm2);
const sameShape = (a, b) => a.type === b.type && matchesArea(a, b) &&
  matchesEdges(a.edge_lengths_mm, b.edge_lengths_mm) && Boolean(a.outward_normal) === Boolean(b.outward_normal);
const project = (frame, vector) => frame.map((direction) => dot(direction, vector));

function basis(first, second) {
  const x = unit(first);
  const z = x && unit(cross(x, second));
  return z ? [x, cross(z, x), z] : null;
}

function inFrame(face, offset, frame) {
  return {
    face,
    center: project(frame, offset),
    normal: face.outward_normal && project(frame, face.outward_normal),
  };
}

function matchesPlacement(a, b) {
  return sameShape(a.face, b.face) && close(a.center, b.center, 1e-4) &&
    (!a.normal || close(a.normal, b.normal, 1e-5));
}

function preservesFaceOrder(source, target) {
  if (source.length !== target.length || source.length < 3) return false;
  const points = source.map(({ center }) => subtract(center, source[0].center));
  const placed = target.map(({ center }) => subtract(center, target[0].center));
  const i = points.findIndex((point) => unit(point));
  if (i < 0) return false;
  const j = points.findIndex((point) => unit(cross(points[i], point)));
  if (j < 0) return false;
  const a = basis(points[i], points[j]);
  const b = basis(placed[i], placed[j]);
  if (!a || !b) return false;
  return source.every((face, index) => matchesPlacement(
    inFrame(face, points[index], a), inFrame(target[index], placed[index], b),
  ));
}

// Anchor on the picked face and two well-separated face centers. A candidate
// symmetry must map the whole body, including normals when available.
function symmetryVerifier(source, sourceBody, allowReflection = false) {
  const offsets = sourceBody.map((face) => subtract(face.center, source.center));
  const first = offsets.reduce((best, offset, index) =>
    dot(offset, offset) > dot(offsets[best], offsets[best]) ? index : best, 0);
  const crossLengths = offsets.map((offset) => Math.hypot(...cross(offsets[first], offset)));
  const second = crossLengths.reduce((best, length, index) => length > crossLengths[best] ? index : best, 0);
  const referenceBasis = basis(offsets[first], offsets[second]);
  if (!referenceBasis) return () => false;
  const reference = sourceBody.map((face, index) => inFrame(face, offsets[index], referenceBasis));
  const referencePick = inFrame(source, [0, 0, 0], referenceBasis);
  const separation = Math.hypot(...subtract(offsets[first], offsets[second]));
  return (candidate, body) => {
    const points = body.map((face) => ({ face, offset: subtract(face.center, candidate.center) }));
    const anchors = (index) => points.filter(({ face, offset }) => sameShape(sourceBody[index], face) &&
      Math.abs(Math.hypot(...offsets[index]) - Math.hypot(...offset)) <= 1e-4);
    const starts = anchors(first), ends = anchors(second);
    return starts.some(({ offset: start }) => ends.some(({ offset: end }) => {
      if (Math.abs(separation - Math.hypot(...subtract(start, end))) > 1e-4) return false;
      const frame = basis(start, end);
      if (!frame) return false;
      const verifies = (candidateFrame) => {
        // Check the picked face explicitly even if another face shares its center.
        if (!matchesPlacement(referencePick, inFrame(candidate, [0, 0, 0], candidateFrame))) return false;
        const remaining = points.map(({ face, offset }) => inFrame(face, offset, candidateFrame));
        return reference.every((face) => {
          const index = remaining.findIndex((other) => matchesPlacement(face, other));
          if (index < 0) return false;
          remaining.splice(index, 1);
          return true;
        });
      };
      return verifies(frame) ||
        (allowReflection && verifies([frame[0], frame[1], frame[2].map((value) => -value)]));
    }));
  };
}

function symmetryCandidates(source, sourceBody) {
  let reference;
  return (body) => {
    reference ??= signature(source, sourceBody);
    return body.filter((face) => sameShape(source, face) && matches(reference, signature(face, body)));
  };
}

function matchFaces(faces, sourceId, instanceIds, instances, includeSymmetric) {
  const source = faces.find(({ id }) => id === sourceId);
  if (!source || !instanceIds.includes(source.instance_id)) return new Map();
  const grouped = new Map(instanceIds.map((id) => [id, []]));
  for (const face of faces) grouped.get(face.instance_id)?.push(face);
  const sourceBody = grouped.get(source.instance_id).sort((a, b) => a.id - b.id);
  const definitionByInstance = new Map(
    instances.map(({ id, step_product_definition }) => [id, step_product_definition]),
  );
  const definition = definitionByInstance.get(source.instance_id);
  const candidatesFor = symmetryCandidates(source, sourceBody);
  const verifyRotation = includeSymmetric ? symmetryVerifier(source, sourceBody) : null;
  const symmetric = includeSymmetric
    ? candidatesFor(sourceBody).filter((candidate) => candidate !== source && verifyRotation(candidate, sourceBody))
    : [];
  const sourceFaces = [source, ...symmetric];
  const ordinals = sourceFaces.map((face) => sourceBody.indexOf(face));
  const result = new Map([[source.instance_id, sourceFaces.map(({ id }) => id)]]);
  for (const [instance, body] of grouped) {
    if (instance === source.instance_id || body.length !== sourceBody.length) continue;
    // Reused STEP definitions retain face order in Gmsh. Verify that the whole
    // order agrees with a proper rigid placement before using it for symmetry.
    if (
      definition !== undefined &&
      definition === definitionByInstance.get(instance) &&
      preservesFaceOrder(
        sourceBody,
        body.sort((a, b) => a.id - b.id),
      )
    ) {
      result.set(instance, ordinals.map((index) => body[index].id));
      continue;
    }
    const candidates = candidatesFor(body);
    const selected = candidates.length <= 1 ? candidates
      : symmetric.length ? candidates.filter((candidate) => verifyRotation(candidate, body)) : [];
    if (selected.length) result.set(instance, selected.map(({ id }) => id));
  }
  return result;
}

/** One specific corresponding face per instance, for choices such as print bed. */
export function matchAssemblyFaces(faces, sourceId, instanceIds, instances = []) {
  return new Map([...matchFaces(faces, sourceId, instanceIds, instances, false)]
    .map(([instance, [face]]) => [instance, face]));
}

/** Include rotationally equivalent positions for mesh refinement. */
export function matchRefinementFaces(faces, sourceId, instanceIds, instances = []) {
  return matchFaces(faces, sourceId, instanceIds, instances, true);
}

/** Find whole-part rotational or mirror symmetry from the imported face geometry. */
export function matchSinglePartRefinementFaces(faces, sourceId) {
  const source = faces.find(({ id }) => id === sourceId);
  if (!source) return [];
  const verify = symmetryVerifier(source, faces, true);
  const candidates = symmetryCandidates(source, faces)(faces);
  return [sourceId, ...candidates
    .filter((candidate) => candidate !== source && verify(candidate, faces))
    .map(({ id }) => id)];
}

/* ------------------------------------------------------------------ */
/* Cylindrical bore partner detection & unified Shift+click matching  */
/* ------------------------------------------------------------------ */

function solve3x3(A, b) {
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 3; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < 3; r += 1) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    if (pivot !== col) [M[col], M[pivot]] = [M[pivot], M[col]];
    const div = M[col][col];
    for (let c = col; c < 4; c += 1) M[col][c] /= div;
    for (let r = 0; r < 3; r += 1) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let c = col; c < 4; c += 1) M[r][c] -= factor * M[col][c];
    }
  }
  return [M[0][3], M[1][3], M[2][3]];
}

function readPoint(points, index) {
  if (Array.isArray(points[0])) return points[index];
  const base = index * 3;
  return [points[base], points[base + 1], points[base + 2]];
}

function readTriangle(triangles, index) {
  if (Array.isArray(triangles[0])) return triangles[index];
  const base = index * 3;
  return [triangles[base], triangles[base + 1], triangles[base + 2]];
}

/**
 * Extract analytic cylinder descriptors (axis, origin, radius, axial span,
 * inward bore flag) for every Cylinder CAD face from the imported tessellation.
 * Runs once per model load in a few milliseconds.
 * @param {{ points?: any[], triangles?: any[], face_ids?: number[], faces?: any[] }} geometry
 * @returns {Map<number, { axis: number[], origin: number[], radius: number, zMin: number, zMax: number, inward: boolean }>}
 */
export function extractCylinderFaces(geometry) {
  const meta = new Map();
  const points = geometry?.points;
  const triangles = geometry?.triangles;
  const faceIds = geometry?.face_ids;
  const faces = geometry?.faces;
  if (!points?.length || !triangles?.length || !faceIds?.length || !faces?.length) return meta;

  const cylIds = new Set(faces.filter((f) => f.type === 'Cylinder').map((f) => f.id));
  if (!cylIds.size) return meta;

  const triCount = Array.isArray(triangles[0]) ? triangles.length : Math.floor(triangles.length / 3);
  const byFace = new Map();
  for (let t = 0; t < triCount; t += 1) {
    const fid = faceIds[t];
    if (!cylIds.has(fid)) continue;
    let bucket = byFace.get(fid);
    if (!bucket) {
      bucket = { verts: new Set(), tris: [] };
      byFace.set(fid, bucket);
    }
    const [i0, i1, i2] = readTriangle(triangles, t);
    bucket.verts.add(i0);
    bucket.verts.add(i1);
    bucket.verts.add(i2);
    const p0 = readPoint(points, i0);
    const p1 = readPoint(points, i1);
    const p2 = readPoint(points, i2);
    const n = unit(cross(subtract(p1, p0), subtract(p2, p0)));
    if (n) {
      bucket.tris.push({
        n,
        c: [(p0[0] + p1[0] + p2[0]) / 3, (p0[1] + p1[1] + p2[1]) / 3, (p0[2] + p1[2] + p2[2]) / 3],
      });
    }
  }

  for (const [fid, bucket] of byFace) {
    if (bucket.tris.length < 2 || bucket.verts.size < 4) continue;
    // Two passes to find the most orthogonal pair of triangle normals → cylinder axis
    const n0 = bucket.tris[0].n;
    let best1 = null;
    let best1Sin = 0;
    for (const tri of bucket.tris) {
      const s = Math.hypot(...cross(n0, tri.n));
      if (s > best1Sin) {
        best1Sin = s;
        best1 = tri.n;
      }
    }
    if (!best1 || best1Sin < 0.05) continue;
    let best2 = n0;
    let best2Sin = best1Sin;
    for (const tri of bucket.tris) {
      const s = Math.hypot(...cross(best1, tri.n));
      if (s > best2Sin) {
        best2Sin = s;
        best2 = tri.n;
      }
    }
    const axis = unit(cross(best1, best2));
    if (!axis) continue;

    // Orthonormal 2D basis (u, v) perpendicular to axis
    const seed = Math.abs(axis[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
    const u = unit(cross(axis, seed));
    const v = cross(axis, u);

    // Project vertices to 2D and solve algebraic circle fit: 2*cu*x + 2*cv*y + d = x^2 + y^2
    const pts2d = [];
    let zMin = Infinity;
    let zMax = -Infinity;
    let sxx = 0; let sxy = 0; let sx = 0;
    let syy = 0; let sy = 0; let nPts = 0;
    let bx = 0; let by = 0; let bd = 0;
    for (const vi of bucket.verts) {
      const p = readPoint(points, vi);
      const x = dot(p, u);
      const y = dot(p, v);
      const z = dot(p, axis);
      if (z < zMin) zMin = z;
      if (z > zMax) zMax = z;
      pts2d.push([x, y]);
      const r2 = x * x + y * y;
      sxx += 4 * x * x;
      sxy += 4 * x * y;
      sx += 2 * x;
      syy += 4 * y * y;
      sy += 2 * y;
      nPts += 1;
      bx += 2 * x * r2;
      by += 2 * y * r2;
      bd += r2;
    }
    const sol = solve3x3(
      [
        [sxx, sxy, sx],
        [sxy, syy, sy],
        [sx, sy, nPts],
      ],
      [bx, by, bd],
    );
    if (!sol) continue;
    const [cu, cv, d] = sol;
    const rSq = cu * cu + cv * cv + d;
    if (!(rSq > 1e-8)) continue;
    const radius = Math.sqrt(rSq);
    const tol = Math.max(0.08, 0.035 * radius);
    let maxErr = 0;
    for (const [x, y] of pts2d) {
      const err = Math.abs(Math.hypot(x - cu, y - cv) - radius);
      if (err > maxErr) maxErr = err;
    }
    if (maxErr > tol) continue;

    const zMid = 0.5 * (zMin + zMax);
    const origin = [
      cu * u[0] + cv * v[0] + zMid * axis[0],
      cu * u[1] + cv * v[1] + zMid * axis[1],
      cu * u[2] + cv * v[2] + zMid * axis[2],
    ];
    let radialSum = 0;
    for (const tri of bucket.tris) {
      const off = subtract(tri.c, origin);
      const axial = dot(off, axis);
      const radial = [off[0] - axial * axis[0], off[1] - axial * axis[1], off[2] - axial * axis[2]];
      radialSum += dot(radial, tri.n);
    }
    meta.set(fid, { axis, origin, radius, zMin, zMax, inward: radialSum < 0 });
  }
  return meta;
}

/**
 * Find all Cylinder faces on the same body that belong to the exact same
 * cylindrical hole/shaft as `faceId` (e.g. both 180° halves of a STEP bolt hole).
 */
export function coaxialCylinderPartners(model, faceId) {
  const faces = model?.faces ?? [];
  const source = faces.find((f) => f.id === faceId);
  if (!source || source.type !== 'Cylinder') return [faceId];
  const metaA = model?.cylinderMeta?.get(faceId);
  if (!metaA) return [faceId];

  const partners = [faceId];
  for (const other of faces) {
    if (other.id === faceId || other.type !== 'Cylinder') continue;
    if ((other.instance_id ?? null) !== (source.instance_id ?? null)) continue;
    const metaB = model.cylinderMeta.get(other.id);
    if (!metaB || metaB.inward !== metaA.inward) continue;
    const axisDot = dot(metaA.axis, metaB.axis);
    if (Math.abs(axisDot) < 0.999) continue;
    const rTol = Math.max(0.06, 0.025 * Math.max(metaA.radius, metaB.radius));
    if (Math.abs(metaA.radius - metaB.radius) > rTol) continue;
    const diff = subtract(metaB.origin, metaA.origin);
    const along = dot(diff, metaA.axis);
    const perp = Math.hypot(
      diff[0] - along * metaA.axis[0],
      diff[1] - along * metaA.axis[1],
      diff[2] - along * metaA.axis[2],
    );
    if (perp > rTol) continue;
    // Check axial span overlap along metaA.axis
    const bSign = axisDot >= 0 ? 1 : -1;
    const bZ0 = bSign > 0 ? metaB.zMin : -metaB.zMax;
    const bZ1 = bSign > 0 ? metaB.zMax : -metaB.zMin;
    const zTol = Math.max(0.08, 0.02 * (metaA.zMax - metaA.zMin));
    if (bZ1 < metaA.zMin - zTol || bZ0 > metaA.zMax + zTol) continue;
    partners.push(other.id);
  }
  return partners;
}

/**
 * Find split Cylinder or Cone faces on the same body that share seam vertices
 * with `faceId` (e.g. both 180° halves of a STEP screw bore or countersink).
 */
export function splitConePartners(model, faceId) {
  const faces = model?.faces ?? [];
  const source = faces.find((f) => f.id === faceId);
  if (!source || !['Cone', 'Cylinder'].includes(source.type) || !model?.triangles?.length || !model?.face_ids?.length) {
    return [faceId];
  }
  const sameBody = new Set(
    faces
      .filter((f) => f.type === source.type && (f.instance_id ?? null) === (source.instance_id ?? null))
      .map((f) => f.id),
  );
  if (sameBody.size <= 1) return [faceId];

  const vertsByFace = new Map();
  const triangles = model.triangles;
  const faceIds = model.face_ids;
  for (let i = 0; i < faceIds.length; i += 1) {
    const fid = faceIds[i];
    if (!sameBody.has(fid)) continue;
    let set = vertsByFace.get(fid);
    if (!set) {
      set = new Set();
      vertsByFace.set(fid, set);
    }
    const tri = readTriangle(triangles, i);
    set.add(tri[0]);
    set.add(tri[1]);
    set.add(tri[2]);
  }
  const matched = new Set([faceId]);
  const queue = [faceId];
  while (queue.length) {
    const current = queue.pop();
    const curVerts = vertsByFace.get(current);
    if (!curVerts) continue;
    for (const [otherId, otherVerts] of vertsByFace) {
      if (matched.has(otherId)) continue;
      let shared = 0;
      for (const v of curVerts) {
        if (otherVerts.has(v)) {
          shared += 1;
          if (shared >= 2) break;
        }
      }
      if (shared >= 2) {
        matched.add(otherId);
        queue.push(otherId);
      }
    }
  }
  return [...matched];
}

/**
 * Unified Shift+click face matcher for loads, supports (including split bolt holes),
 * and local mesh refinement.
 * - Completes split coaxial cylinders (both halves of a bolt hole) automatically.
 * - Matches rotational & mirror-symmetric faces on the same body and across all
 *   instances of the same distinct part in an assembly.
 *
 * @param {object} model loaded model with faces, assembly, and optional cylinderMeta
 * @param {number} faceId clicked CAD face id
 * @param {number[]} [groupInstanceIds] distinct-part instance IDs when model.assembly is present
 */
export function matchSelectionFaces(model, faceId, groupInstanceIds = null) {
  const faces = model?.faces ?? [];
  const source = faces.find((f) => f.id === faceId);
  if (!source) return { faceIds: [], instanceCount: 0, totalInstances: 0, holeCompleted: false };

  const holeSeeds = source.type === 'Cylinder' ? coaxialCylinderPartners(model, faceId) : [faceId];
  const holeCompleted = holeSeeds.length > 1;
  const matched = new Set(holeSeeds);

  if (!model.assembly) {
    for (const seedId of holeSeeds) {
      for (const id of matchSinglePartRefinementFaces(faces, seedId)) matched.add(id);
    }
    if (source.type === 'Cylinder') {
      for (const id of [...matched]) {
        for (const p of coaxialCylinderPartners(model, id)) matched.add(p);
      }
    }
    return { faceIds: [...matched], instanceCount: 1, totalInstances: 1, holeCompleted };
  }

  const instanceIds = groupInstanceIds?.length
    ? groupInstanceIds
    : [source.instance_id];
  const sourceBody = faces
    .filter((f) => f.instance_id === source.instance_id)
    .sort((a, b) => a.id - b.id);

  // Include both rotational AND mirror-symmetric equivalents on the source body
  // (e.g. left/right bolt holes on a symmetric bracket), then propagate across all instances.
  const sourceSeeds = new Set(holeSeeds);
  for (const seedId of holeSeeds) {
    const seedFace = sourceBody.find((f) => f.id === seedId);
    if (!seedFace) continue;
    const verify = symmetryVerifier(seedFace, sourceBody, true);
    for (const cand of symmetryCandidates(seedFace, sourceBody)(sourceBody)) {
      if (cand !== seedFace && verify(cand, sourceBody)) sourceSeeds.add(cand.id);
    }
  }

  const instancesHit = new Set([source.instance_id]);
  for (const seedId of sourceSeeds) {
    const byInstance = matchRefinementFaces(faces, seedId, instanceIds, model.assembly.instances);
    for (const [instId, ids] of byInstance) {
      instancesHit.add(instId);
      for (const id of ids) matched.add(id);
    }
  }

  // Final guarantee: complete any split cylinder hole on every matched copy
  if (source.type === 'Cylinder') {
    for (const id of [...matched]) {
      for (const p of coaxialCylinderPartners(model, id)) matched.add(p);
    }
  }

  return {
    faceIds: [...matched],
    instanceCount: instancesHit.size,
    totalInstances: instanceIds.length,
    holeCompleted,
  };
}
