// Geometry-only rigid-motion screen. Import-time face bases are cached; edits
// combine at most six rows per face/direction, without meshing or network work.
import { orientationStudyOffset, orientedPoint } from '../viewer/reference-transform.js';

const cache = new WeakMap();
const axes = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const sub = (a, b) => a.map((value, i) => value - b[i]);
const scale = (a, n) => a.map((value) => value * n);
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a) => scale(a, 1 / Math.hypot(...a));
const row = (p, d) => [...d, ...cross(p, d)];

function addBasis(basis, value) {
  let residual = [...value];
  // Reorthogonalized modified Gram-Schmidt on six columns. Unlike normal
  // equations this does not square the conditioning of the constraint rows.
  for (let pass = 0; pass < 2; pass += 1)
    for (const vector of basis) residual = sub(residual, scale(vector, dot(residual, vector)));
  const length = Math.hypot(...residual);
  if (length > 1e-8 * Math.max(1, Math.hypot(...value))) basis.push(scale(residual, 1 / length));
}

function geometry(model) {
  if (cache.has(model)) return cache.get(model);
  if (!model.points?.length || !model.triangles?.length || !model.face_ids?.length) return null;
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (const p of model.points)
    for (let i = 0; i < 3; i += 1) {
      lo[i] = Math.min(lo[i], p[i]);
      hi[i] = Math.max(hi[i], p[i]);
    }
  const center = model.support_frame?.center ?? lo.map((v, i) => (v + hi[i]) / 2);
  const span = model.support_frame?.span ?? Math.max(Math.hypot(...sub(hi, lo)), 1e-12);
  const faces = new Map(
    (model.faces ?? []).map((face) => [
      face.id,
      {
        body: face.instance_id ?? null,
        normal: face.support_basis?.normal ?? [],
        tangent: face.support_basis?.tangent ?? [],
        cadBasis: Boolean(face.support_basis),
        triangles: [],
      },
    ]),
  );
  for (let i = 0; i < model.triangles.length; i += 1) {
    const indices = model.triangles[i],
      face = faces.get(model.face_ids[i]);
    if (!face) continue;
    const xyz = indices.map((index) => model.points[index]);
    const n = cross(sub(xyz[1], xyz[0]), sub(xyz[2], xyz[0]));
    const area = Math.hypot(...n) / 2;
    if (!(area > 0)) continue;
    face.triangles.push({
      indices,
      area,
      center: xyz[0].map((_, j) => (xyz[0][j] + xyz[1][j] + xyz[2][j]) / 3),
    });
    if (face.cadBasis) continue;
    const normal = unit(n);
    const tangent = unit(
      cross(
        normal,
        axes.reduce((a, b) => (Math.abs(dot(normal, a)) < Math.abs(dot(normal, b)) ? a : b)),
      ),
    );
    for (const point of xyz) {
      const p = scale(sub(point, center), 1 / span);
      if (face.normal.length < 6) addBasis(face.normal, row(p, normal));
      for (const d of [tangent, cross(normal, tangent)])
        if (face.tangent.length < 6) addBasis(face.tangent, row(p, d));
    }
  }
  const result = { center, span, faces };
  cache.set(model, result);
  return result;
}

function boreCenters(faces) {
  const parent = new Map(),
    triangles = faces.flatMap((face) => face.triangles);
  const find = (id) => {
    if (!parent.has(id)) parent.set(id, id);
    if (parent.get(id) !== id) parent.set(id, find(parent.get(id)));
    return parent.get(id);
  };
  for (const { indices } of triangles)
    for (const id of indices) parent.set(find(id), find(indices[0]));
  const groups = new Map();
  for (const triangle of triangles) {
    const key = find(triangle.indices[0]);
    const group = groups.get(key) ?? { area: 0, sum: [0, 0, 0] };
    group.area += triangle.area;
    group.sum = group.sum.map((value, i) => value + triangle.area * triangle.center[i]);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ area, sum }) => scale(sum, 1 / area));
}

function describeFree(free) {
  if (free.length === 6) return 'Your part is completely free to drift and rotate in space.';
  const pureTranslations = axes.filter(
    (d) => free.reduce((sum, v) => sum + dot(v, [...d, 0, 0, 0]) ** 2, 0) > 1 - 1e-6,
  );
  const names = pureTranslations.map((d) => ['X', 'Y', 'Z'][d.indexOf(1)]);
  if (names.length)
    return `Your part can still slide along ${names.join(' and ')}${free.length > names.length ? ' and twist or tip' : ''}.`;
  return free.some((v) => Math.hypot(...v.slice(3)) > 1e-6)
    ? 'Your part can still pivot or twist about an unrestrained axis.'
    : 'Your part can still drift along an angled direction.';
}

export function checkRigidBodyRestraint(model, physical) {
  const data = model && geometry(model);
  if (!data)
    return {
      status: 'incomplete',
      issues: [],
      warnings: [],
      groups: [],
      message: 'Support check awaits surface geometry.',
    };
  const orientation = physical.part_orientation;
  const rotate = (v) => (orientation ? orientation.rotation.map((r) => dot(r, v)) : v);
  const transform = (p) =>
    orientation
      ? orientedPoint(
          orientation.rotation,
          orientation.source_center_mm,
          p,
          orientationStudyOffset(orientation),
        )
      : p;
  const center = transform(data.center);
  const pointRow = (p, d) => row(scale(sub(transform(p), center), 1 / data.span), d);
  const rotateRow = (r) => [...rotate(r.slice(0, 3)), ...rotate(r.slice(3))];
  const bodies = model.assembly?.instances ?? [{ id: null, name: 'Part' }];
  const parents = new Map(bodies.map(({ id }) => [id, id]));
  const find = (id) => {
    if (parents.get(id) !== id) parents.set(id, find(parents.get(id)));
    return parents.get(id);
  };
  const contacts = new Set(),
    neighbours = new Map(bodies.map(({ id }) => [id, new Set()]));
  for (const pair of physical.connections ?? []) {
    const a = pair.primaryFaceRef.instance_id,
      b = pair.secondaryFaceRef.instance_id;
    if (!parents.has(a) || !parents.has(b)) continue;
    neighbours.get(a).add(b);
    neighbours.get(b).add(a);
    const hasThreadedFastener =
      pair.behavior === 'contact' &&
      (pair.fasteners ?? []).some((f) => (f.receiver_role ?? 'threaded_hole') === 'threaded_hole');
    if (pair.behavior === 'bonded' || hasThreadedFastener) parents.set(find(a), find(b));
    else {
      contacts.add(a);
      contacts.add(b);
    }
  }
  const mountBackingFaces = physical.screw_mount?.backing_faces ?? [];
  const supportFaces = [
    ...(physical.fixed_faces ?? []),
    ...(physical.sliding_plane_faces ?? []),
    ...(physical.pinned_hole_faces ?? []),
    ...(physical.elastic_supports ?? []).flatMap((s) => s.faces),
    ...(physical.point_restraints ?? []).map((p) => p.face_id),
    ...mountBackingFaces,
  ];
  const reachable = new Set(supportFaces.map((id) => data.faces.get(id)?.body));
  const pending = [...reachable];
  while (pending.length)
    for (const other of neighbours.get(pending.pop()) ?? [])
      if (!reachable.has(other)) {
        reachable.add(other);
        pending.push(other);
      }
  const groups = new Map();
  for (const body of bodies) {
    const key = find(body.id),
      group = groups.get(key) ?? [];
    group.push(body);
    groups.set(key, group);
  }
  let incomplete = supportFaces.some((id) => !data.faces.get(id)?.triangles.length);
  const results = [],
    issues = [],
    warnings = [];
  for (const group of groups.values()) {
    const ids = new Set(group.map((body) => body.id)),
      basis = [];
    const faceInGroup = (id) => ids.has(data.faces.get(id)?.body);
    for (const id of [...(physical.fixed_faces ?? []), ...mountBackingFaces])
      if (faceInGroup(id) && data.faces.get(id).triangles.length)
        for (let j = 0; j < 6; j += 1)
          addBasis(
            basis,
            Array.from({ length: 6 }, (_, i) => Number(i === j)),
          );
    for (const id of physical.sliding_plane_faces ?? [])
      if (faceInGroup(id)) for (const r of data.faces.get(id).normal) addBasis(basis, rotateRow(r));
    for (const support of physical.elastic_supports ?? [])
      for (const id of support.faces)
        if (faceInGroup(id)) {
          const face = data.faces.get(id),
            parameters = support.parameters;
          if (parameters.normal_stiffness_n_mm3 > 0)
            for (const r of face.normal) addBasis(basis, rotateRow(r));
          if (parameters.tangential_stiffness_n_mm3 > 0)
            for (const r of face.tangent) addBasis(basis, rotateRow(r));
        }
    const bores = (physical.pinned_hole_faces ?? []).filter(faceInGroup).map((id) => data.faces.get(id));
    for (const p of boreCenters(bores)) for (const axis of axes) addBasis(basis, pointRow(p, axis));
    for (const point of physical.point_restraints ?? [])
      if (faceInGroup(point.face_id))
        for (const axis of point.axes)
          addBasis(basis, pointRow(point.point, axes[['X', 'Y', 'Z'].indexOf(axis)]));
    const completed = [...basis],
      free = [];
    for (let j = 0; j < 6; j += 1) {
      const before = completed.length;
      addBasis(
        completed,
        Array.from({ length: 6 }, (_, i) => Number(i === j)),
      );
      if (completed.length > before) free.push(completed.at(-1));
    }
    const contactDependent =
      group.some((body) => contacts.has(body.id)) && group.some((body) => reachable.has(body.id));
    const message = free.length ? describeFree(free) : 'No free rigid-body motion detected.';
    const named = model.assembly
      ? `${group.map((body) => body.name).join(', ')}: ${message}`
      : message;
    if (free.length)
      (contactDependent ? warnings : issues).push(
        contactDependent ? `${named} Restraint depends on contact.` : named,
      );
    results.push({
      bodyIds: [...ids],
      rank: basis.length,
      freeModes: free,
      contactDependent,
      motion: message,
      message: named,
    });
  }
  const status = incomplete
    ? 'incomplete'
    : issues.length
      ? 'free'
      : warnings.length
        ? 'contact'
        : 'restrained';
  return {
    status,
    groups: results,
    issues,
    warnings,
    message: incomplete
      ? 'Support check is incomplete: reselect missing surface geometry.'
      : [...issues, ...warnings].join(' ') || 'No free rigid-body motion detected.',
  };
}
