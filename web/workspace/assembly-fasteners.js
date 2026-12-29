// Pure domain helpers and batch-editor state projection for assembly fasteners
// (bolts in threaded holes/inserts and locating pins in pin slots).
// Keeps physical fastener state separate from DOM presentation so Node tests
// can verify multi-arm coexistence, deduplication, and single-visit batch apply.

import { formatCount, formatNumber } from '../number-format.js';
import { pairKey } from './connection-groups.js';

export const FASTENER_NOMINAL_SIZES = Object.freeze({
  metric: ['M3', 'M4', 'M5', 'M6', 'M8', 'M10', 'M12'],
  inch: ['#4', '#6', '#8', '#10', '1/4 in', '5/16 in', '3/8 in'],
});

export const DEFAULT_PRELOAD_BASIS =
  'Assumed axial preload; thread friction, torque-tension scatter, ' +
  'insert mechanics, and pullout are not modeled.';

export const RECEIVER_ROLE_LABELS = Object.freeze({
  threaded_hole: 'Threaded hole',
  pin_slot: 'Pin slot',
});

export const FASTENER_BUCKET_META = Object.freeze({
  receiver_bore_faces: {
    label: 'Receiver holes',
    color: '#f59e0b',
    hint: 'Cylindrical hole faces on the receiving body (split halves count as one hole).',
    // Numbered, intent-first pick steps shown on the editor cards.
    stepLabel: (receiverRole) => (receiverRole === 'pin_slot' ? '1. Pin hole' : '1. Threaded hole / insert'),
    pickGuide: (bodyName, receiverRole) =>
      receiverRole === 'pin_slot'
        ? `Click all pin holes for this connection on ${bodyName}.`
        : `Click all threaded holes or inserts for this connection on ${bodyName}.`,
  },
  clearance_bore_faces: {
    label: 'Clearance bores',
    color: '#38bdf8',
    hint: 'Cylindrical through-bore faces on the mating body.',
    stepLabel: () => '2. Through-hole',
    pickGuide: (bodyName) => `Click all through-holes for this connection on ${bodyName}.`,
  },
  head_seat_faces: {
    label: 'Head seats',
    color: '#34d399',
    hint: 'Flat annular or conical head-bearing faces on the mating body.',
    stepLabel: () => '3. Under screw head',
    pickGuide: (bodyName) => `Click all head seats or countersinks for this connection on ${bodyName}.`,
  },
});

export function connectionFasteners(pair) {
  return Array.isArray(pair?.fasteners) ? pair.fasteners : [];
}

export function totalFastenerCount(connections) {
  return (connections ?? []).reduce((sum, pair) => sum + connectionFasteners(pair).length, 0);
}

export function summarizeFasteners(fasteners) {
  const list = Array.isArray(fasteners) ? fasteners : [];
  if (!list.length) return '';
  const threaded = list.filter((f) => (f?.receiver_role ?? 'threaded_hole') === 'threaded_hole');
  const pins = list.filter((f) => f?.receiver_role === 'pin_slot');
  const nominals = [...new Set(list.map((f) => f?.nominal_size).filter(Boolean))];
  const sizeTag = nominals.length === 1 ? `${nominals[0]} ` : '';
  const parts = [];
  if (threaded.length) {
    parts.push(`${formatCount(threaded.length)} ${sizeTag}${threaded.length === 1 ? 'bolt' : 'bolts'}`);
  }
  if (pins.length) {
    parts.push(`${formatCount(pins.length)} ${sizeTag}${pins.length === 1 ? 'pin' : 'pins'}`);
  }
  if (threaded.length) {
    const preloads = [...new Set(threaded.map((f) => (f.preload_n != null ? Number(f.preload_n) : null)))];
    if (preloads.length === 1 && preloads[0] != null) {
      parts.push(preloads[0] > 0 ? `${formatNumber(preloads[0])} N preload` : '0 N snug');
    }
  }
  return parts.join(' · ');
}

export function parseFaceIdList(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  }
  const matches = String(raw ?? '').match(/\d+/g) ?? [];
  return [...new Set(matches.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}

export function formatFaceGroup(faceIds) {
  return (faceIds ?? []).map((id) => `F${id}`).join('+');
}

export function createBatchEditorState(entry, facesById = new Map(), preferredFriction = null) {
  const pair = entry?.pair;
  const primaryId = pair?.primaryFaceRef?.instance_id ?? null;
  const secondaryId = pair?.secondaryFaceRef?.instance_id ?? null;
  const existing = connectionFasteners(pair);
  const first = existing[0] ?? null;

  let receiverInstanceId = primaryId;
  if (first?.receiver_bore_faces?.length) {
    const owner = facesById.get(first.receiver_bore_faces[0])?.instance_id;
    if (owner === primaryId || owner === secondaryId) receiverInstanceId = owner;
  }
  const throughInstanceId = receiverInstanceId === primaryId ? secondaryId : primaryId;

  const receiverFaces = [...new Set(existing.flatMap((f) => f.receiver_bore_faces ?? []))];
  const clearanceFaces = [...new Set(existing.flatMap((f) => f.clearance_bore_faces ?? []))];
  const seatFaces = [...new Set(existing.flatMap((f) => f.head_seat_faces ?? []))];

  const role = first?.receiver_role ?? 'threaded_hole';
  const family = first?.family ?? 'metric';
  const nominalSize = first?.nominal_size ?? (family === 'metric' ? 'M3' : '#6');
  const preloadN = role === 'pin_slot' ? 0 : (first?.preload_n ?? 100);
  const friction =
    pair?.behavior === 'contact' && pair?.parameters?.friction
      ? structuredClone(pair.parameters.friction)
      : preferredFriction
        ? structuredClone(preferredFriction)
        : { mode: 'frictionless' };
  const fit =
    pair?.behavior === 'contact' && pair?.parameters?.fit
      ? structuredClone(pair.parameters.fit)
      : { mode: 'as_modeled' };

  return {
    pairKey: pairKey(pair),
    primaryFaceRef: { ...pair.primaryFaceRef },
    secondaryFaceRef: { ...pair.secondaryFaceRef },
    receiverInstanceId,
    throughInstanceId,
    receiverRole: role,
    family,
    nominalSize,
    shankMm: first?.shank_mm ?? null,
    headMm: first?.head_mm ?? null,
    angleDeg: first?.angle_deg ?? null,
    seatingOffsetMm: first?.seating_offset_mm ?? null,
    preloadN,
    preloadBasis: first?.preload_basis ?? DEFAULT_PRELOAD_BASIS,
    friction,
    fit,
    receiver_bore_faces: receiverFaces,
    clearance_bore_faces: clearanceFaces,
    head_seat_faces: seatFaces,
    activeBucket: 'receiver_bore_faces',
    viewFocus: 'receiver', // 'receiver' | 'through' | 'both'
    // instance_ids the user eye-toggled hidden for this edit session only
    // (presentation state; never persisted to physical fastener records).
    hiddenBodies: [],
    advancedOpen: false,
    manualIdsOpen: false,
    preview: null,
    previewError: '',
    loading: false,
  };
}

const cylinderAdjacencyCache = new WeakMap();

function getCylinderAdjacency(model) {
  if (!model?.triangles || !model?.face_ids || !model?.faces) return new Map();
  if (cylinderAdjacencyCache.has(model)) return cylinderAdjacencyCache.get(model);

  const facesById = new Map(model.faces.map((f) => [f.id, f]));
  const vertexFaces = new Map();
  const { triangles, face_ids: faceIds } = model;
  for (let t = 0; t < triangles.length; t += 1) {
    const fid = faceIds[t];
    const face = facesById.get(fid);
    if (!face || face.type !== 'Cylinder') continue;
    const tri = triangles[t];
    for (let k = 0; k < 3; k += 1) {
      const v = tri[k];
      let set = vertexFaces.get(v);
      if (!set) {
        set = new Set();
        vertexFaces.set(v, set);
      }
      set.add(fid);
    }
  }

  const adj = new Map();
  for (const fset of vertexFaces.values()) {
    if (fset.size < 2) continue;
    const list = [...fset];
    for (let i = 0; i < list.length; i += 1) {
      const fi = facesById.get(list[i]);
      for (let j = 0; j < list.length; j += 1) {
        if (i === j) continue;
        const fj = facesById.get(list[j]);
        if (fi?.instance_id !== fj?.instance_id) continue;
        let neighbors = adj.get(list[i]);
        if (!neighbors) {
          neighbors = new Set();
          adj.set(list[i], neighbors);
        }
        neighbors.add(list[j]);
      }
    }
  }
  cylinderAdjacencyCache.set(model, adj);
  return adj;
}

/**
 * Return all connected cylindrical faces forming the same split bore on one body
 * (e.g., clicking half-cylinder Face 21 returns [21, 51]).
 */
export function connectedCylinderFaces(model, faceId) {
  const face = model?.faces?.find((f) => f.id === faceId);
  if (!face || face.type !== 'Cylinder') return [faceId];
  const adj = getCylinderAdjacency(model);
  const visited = new Set([faceId]);
  const stack = [faceId];
  while (stack.length) {
    const cur = stack.pop();
    for (const next of adj.get(cur) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        stack.push(next);
      }
    }
  }
  return [...visited].sort((a, b) => a - b);
}

/**
 * Toggle a group of face IDs (such as a split bore [21, 51]) inside a bucket:
 * if all faces in the group are already selected, remove them; otherwise add any missing ones.
 */
export function toggleFaceGroupInBucket(bucket, groupFaceIds) {
  const set = new Set(bucket);
  const allPresent = groupFaceIds.every((id) => set.has(id));
  if (allPresent) {
    for (const id of groupFaceIds) set.delete(id);
  } else {
    for (const id of groupFaceIds) set.add(id);
  }
  return [...set];
}

/**
 * Compute 3D overlay descriptor for the active fastener editor:
 * - Always ghosts unrelated bodies (e.g. R-Arm while editing L-Arm) so the active arm is unmistakable.
 * - Depending on `viewFocus` ('receiver' | 'through' | 'both'), ghosts the opposite participating body
 *   so buried receiver holes on the plate or clearance/seat faces on the arm are directly clickable.
 * - Tints each solid participating body with a faint role color (warm amber = receiver, cool sky =
 *   through) so the active pair stays distinct from unrelated receding ghosts.
 * - Hides every body listed in `ed.hiddenBodies` (quick eye toggles) via `hiddenFaceIds`,
 *   excluding picked faces so selections stay visible for reference.
 * - Outlines the active through-body mating footprint so it is obvious which plate holes belong to this arm.
 */
export function computeFastenerEditorOverlay(model, ed) {
  const patches = [];
  const selectedFaces = new Set();
  for (const bucketKey of ['receiver_bore_faces', 'clearance_bore_faces', 'head_seat_faces']) {
    if (bucketKey === 'head_seat_faces' && ed.receiverRole !== 'threaded_hole') continue;
    const ids = ed[bucketKey] ?? [];
    if (!ids.length) continue;
    for (const id of ids) selectedFaces.add(id);
    patches.push({
      faceIds: ids,
      color: FASTENER_BUCKET_META[bucketKey].color,
      opacityFront: ed.activeBucket === bucketKey ? 0.96 : 0.82,
      opacityBack: 0.4,
      emphasized: ed.activeBucket === bucketKey,
    });
  }

  const throughMatingFaceId =
    ed.primaryFaceRef.instance_id === ed.throughInstanceId
      ? ed.primaryFaceRef.face_id
      : ed.secondaryFaceRef.face_id;

  // Show a soft translucent guide on the active arm's mating footprint so
  // users can immediately see which side of the shared plate belongs to this arm.
  patches.push({
    faceIds: [throughMatingFaceId],
    color: '#38bdf8',
    opacityFront: ed.viewFocus === 'receiver' ? 0.24 : 0.14,
    opacityBack: ed.viewFocus === 'receiver' ? 0.14 : 0.06,
    emphasized: false,
  });

  const hiddenBodies = new Set(ed.hiddenBodies ?? []);

  const solidBodies = new Set();
  if (ed.viewFocus === 'receiver') {
    solidBodies.add(ed.receiverInstanceId);
  } else if (ed.viewFocus === 'through') {
    solidBodies.add(ed.throughInstanceId);
  } else {
    solidBodies.add(ed.receiverInstanceId);
    solidBodies.add(ed.throughInstanceId);
  }

  const faces = model?.faces ?? [];

  // Eye-toggled bodies are excluded from both solid and ghost meshes, but
  // picked faces on them stay visible for reference while selecting.
  const hiddenFaceIds = hiddenBodies.size
    ? faces
        .filter((face) => hiddenBodies.has(face.instance_id) && !selectedFaces.has(face.id))
        .map((face) => face.id)
    : [];

  // Very soft solid-surface tint on each visible participating body (warm amber
  // for the receiver, cool sky for the through body) so the active pair reads
  // as a unit while unrelated bodies recede as low-opacity ghosts.
  for (const [bodyId, color] of [
    [ed.receiverInstanceId, '#f59e0b'],
    [ed.throughInstanceId, '#38bdf8'],
  ]) {
    if (hiddenBodies.has(bodyId) || !solidBodies.has(bodyId)) continue;
    const faceIds = faces
      .filter(
        (face) =>
          face.instance_id === bodyId &&
          !selectedFaces.has(face.id) &&
          face.id !== throughMatingFaceId,
      )
      .map((face) => face.id);
    if (faceIds.length) {
      patches.push({ faceIds, color, opacityFront: 0.08, opacityBack: 0, emphasized: false });
    }
  }

  const ghostFaceIds = faces
    .filter(
      (face) =>
        !solidBodies.has(face.instance_id) &&
        !selectedFaces.has(face.id) &&
        !hiddenBodies.has(face.instance_id),
    )
    .map((face) => face.id);

  return {
    patches,
    primaryOutlines: {
      faceIds: [throughMatingFaceId],
      color: '#38bdf8',
    },
    ghostFaceIds,
    ghostOpacity: 0.12,
    ...(hiddenFaceIds.length ? { hiddenFaceIds } : {}),
  };
}

export function allocateBatchPrefix(editorState, existingConnections = []) {
  const currentKey = editorState.pairKey;
  const usedIds = new Set();
  for (const conn of existingConnections) {
    if (pairKey(conn) === currentKey) continue;
    for (const f of connectionFasteners(conn)) {
      if (f?.id) usedIds.add(f.id);
    }
  }
  const base = `J${editorState.throughInstanceId}_F`;
  if (!usedIds.has(`${base}1`)) return base;
  let suffix = 2;
  while (usedIds.has(`J${editorState.throughInstanceId}_${suffix}_F1`)) suffix += 1;
  return `J${editorState.throughInstanceId}_${suffix}_F`;
}

export function buildFastenerRecordsFromPreview(editorState, preview, existingConnections = []) {
  const prefix = allocateBatchPrefix(editorState, existingConnections);
  const paired = preview?.paired ?? [];
  return paired.map((item, idx) => {
    const num = idx + 1;
    const isPin = editorState.receiverRole === 'pin_slot';
    const resolvedNominal = item.resolved?.nominal;
    const nominal =
      editorState.nominalSize ||
      (resolvedNominal && resolvedNominal !== 'Custom' ? resolvedNominal : null);
    const record = {
      id: `${prefix}${num}`,
      label: item.label || `${isPin ? 'Pin' : 'Bolt'} ${num}`,
      receiver_role: editorState.receiverRole,
      family: editorState.family,
      nominal_size: nominal,
      shank_mm: editorState.shankMm ?? null,
      head_mm: isPin ? null : (editorState.headMm ?? null),
      angle_deg: isPin ? null : (editorState.angleDeg ?? null),
      seating_offset_mm: isPin ? null : (editorState.seatingOffsetMm ?? null),
      receiver_bore_faces: [...item.receiver_bore_faces],
      clearance_bore_faces: [...item.clearance_bore_faces],
      head_seat_faces: isPin ? [] : [...(item.head_seat_faces ?? [])],
      preload_n: isPin ? 0 : Number(editorState.preloadN ?? 0),
      preload_basis: editorState.preloadBasis || DEFAULT_PRELOAD_BASIS,
    };
    return record;
  });
}

/**
 * Apply a batch of fasteners to one contact interface while:
 * - keeping one contact pair per interface shared by its fasteners,
 * - removing any parallel bonded connection between the same two bodies,
 * - preserving all other interfaces (including other arms sharing the same plate face).
 */
export function applyFastenersToConnections(connections, editorState, fasteners) {
  const targetKey = editorState.pairKey;
  const bodyA = editorState.primaryFaceRef.instance_id;
  const bodyB = editorState.secondaryFaceRef.instance_id;
  const isSameBodyPair = (pair) => {
    const a = pair?.primaryFaceRef?.instance_id;
    const b = pair?.secondaryFaceRef?.instance_id;
    return (a === bodyA && b === bodyB) || (a === bodyB && b === bodyA);
  };

  // Preserve all unrelated connections; drop only the target pair (replaced below)
  // and any parallel bonded connection between the same two bodies when fasteners exist.
  const remaining = (connections ?? []).filter((pair) => {
    if (pairKey(pair) === targetKey) return false;
    if (fasteners.length && pair.behavior === 'bonded' && isSameBodyPair(pair)) return false;
    return true;
  });

  // Keep any shared receiver face (e.g. plate face 27) as primary on BOTH this
  // connection and any other connection sharing that face so multi-arm joints
  // never collide on a reused secondary face.
  let primaryFaceRef = { ...editorState.primaryFaceRef };
  let secondaryFaceRef = { ...editorState.secondaryFaceRef };
  const receiverRef =
    primaryFaceRef.instance_id === editorState.receiverInstanceId
      ? primaryFaceRef
      : secondaryFaceRef.instance_id === editorState.receiverInstanceId
        ? secondaryFaceRef
        : null;
  const receiverFaceId = receiverRef?.face_id ?? null;
  const sharedElsewhere =
    receiverFaceId != null &&
    remaining.some(
      (pair) =>
        pair.primaryFaceRef?.face_id === receiverFaceId ||
        pair.secondaryFaceRef?.face_id === receiverFaceId,
    );
  if (sharedElsewhere && secondaryFaceRef.face_id === receiverFaceId) {
    [primaryFaceRef, secondaryFaceRef] = [secondaryFaceRef, primaryFaceRef];
  }
  const normalizedRemaining = sharedElsewhere
    ? remaining.map((pair) => {
        if (pair.secondaryFaceRef?.face_id === receiverFaceId) {
          return {
            ...pair,
            primaryFaceRef: { ...pair.secondaryFaceRef },
            secondaryFaceRef: { ...pair.primaryFaceRef },
          };
        }
        return pair;
      })
    : remaining;

  const existing = (connections ?? []).find((pair) => pairKey(pair) === targetKey);
  const nextPair = {
    primaryFaceRef,
    secondaryFaceRef,
    behavior: 'contact',
    parameters: {
      fit: structuredClone(editorState.fit ?? existing?.parameters?.fit ?? { mode: 'as_modeled' }),
      friction: structuredClone(
        editorState.friction ?? existing?.parameters?.friction ?? { mode: 'frictionless' },
      ),
    },
    ...(fasteners.length ? { fasteners: structuredClone(fasteners) } : {}),
  };

  return [...normalizedRemaining, nextPair];
}
