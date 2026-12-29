import { groupAssemblyParts, partGroupKey } from './assembly.js';

/**
 * Filter a full assembly model down to only the faces and triangles of one example
 * instance so Face Workshop stack evaluation and edge-snap run on that body.
 */
export function filterModelForInstance(model, instanceId) {
  if (!model?.assembly || !Number.isInteger(instanceId)) return model;
  const faces = (model.faces ?? []).filter((f) => f.instance_id === instanceId);
  const allowedFaces = new Set(faces.map((f) => f.id));
  const triangles = [];
  const faceIds = [];
  const srcTris = model.triangles ?? [];
  const srcFaceIds = model.face_ids ?? [];
  for (let i = 0; i < srcTris.length; i++) {
    const fid = srcFaceIds[i];
    if (!allowedFaces.has(fid)) continue;
    triangles.push(srcTris[i]);
    faceIds.push(fid);
  }
  return {
    ...model,
    faces,
    triangles,
    face_ids: faceIds,
  };
}

/**
 * Filter exact reference edges (if any) to those inside a small pad of an instance's bounds.
 */
export function filterReferenceEdgesForInstance(model, referenceEdges, instanceId) {
  if (!Array.isArray(referenceEdges) || !referenceEdges.length) return null;
  const inst = model?.assembly?.instances?.find((entry) => entry.id === instanceId);
  const b = inst?.bounds;
  if (!b || b.length !== 6) return null;
  const pad = 1e-2;
  return referenceEdges.filter((edge) => {
    const pts = edge?.endpoints;
    if (!Array.isArray(pts) || pts.length !== 2) return false;
    return pts.every(
      (p) =>
        p[0] >= b[0] - pad && p[0] <= b[3] + pad &&
        p[1] >= b[1] - pad && p[1] <= b[4] + pad &&
        p[2] >= b[2] - pad && p[2] <= b[5] + pad,
    );
  });
}

/**
 * Build a stable display list of distinct body groups for the assembly Face Workshop selector.
 * Grouping, labels, and copy disambiguation come from the canonical
 * `groupAssemblyParts` helper in `assembly.js`; group membership and placement
 * correspondence are validated authoritatively on the server.
 */
export function assemblyBodyGroups(model) {
  const instances = model?.assembly?.instances ?? [];
  if (!instances.length) return [];
  return [...groupAssemblyParts(instances)].map(([label, members]) => ({
    key: String(partGroupKey(members[0])),
    label,
    instances: members,
    instanceIds: members.map((m) => m.id),
  }));
}
