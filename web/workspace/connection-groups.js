import { formatCount, formatNumber, formatSmallLengthMm } from '../number-format.js';
import { groupAssemblyParts, partBaseName } from './assembly.js';
import { matchRefinementFaces } from './assembly-face-matching.js';
import { connectionBehavior, frictionPresetForMaterialPair } from './assembly-contact.js';
import { fitConventionGeometry } from './contact-fit.js';
import { formatArea } from './state.js';

export const CONNECTION_GROUP_COLORS = [
  '#38bdf8', // sky
  '#a78bfa', // violet
  '#34d399', // emerald
  '#f59e0b', // amber
  '#f472b6', // pink
  '#22d3ee', // cyan
  '#fb7185', // rose
  '#a3e635', // lime
  '#60a5fa', // blue
  '#fb923c', // orange
  '#2dd4bf', // teal
  '#e879f9', // fuchsia
];

// Physical-intent labels for connection behaviors. Short badges, filter pills
// and segmented controls keep the compact form; explanatory copy leads with
// the physical intent (see CONNECTION_BEHAVIOR_INTENT usage).
export const CONNECTION_BEHAVIOR_INTENT = {
  bonded: 'Glued / fused together',
  contact: 'Resting / sliding / pressing',
};

// `partName` stays the display-name alias used by connection results; the
// shared implementation lives in assembly.js so copies never drift.
export { partBaseName as partName } from './assembly.js';

export function groupPartsMap(instances) {
  return groupAssemblyParts(instances ?? []);
}

/**
 * ONE canonical undirected pair identity shared with Python
 * (pc/assembly_connections.py `canonical_pair_key`):
 * `"{inst1}:{face1}<->{inst2}:{face2}"` where the two endpoints sort
 * numerically as integer 2-tuples, so `10` sorts after `2` and face IDs
 * reused across instances never collide. Swapping a pair's two faces keeps
 * the same key. Falls back to a saved canonical `pair_key` string when the
 * face refs are absent.
 * @param {{primaryFaceRef?: {instance_id?: number, face_id?: number},
 *   secondaryFaceRef?: {instance_id?: number, face_id?: number},
 *   pair_key?: string}|null} pair
 * @returns {string}
 */
export function pairKey(pair) {
  const a = pair?.primaryFaceRef;
  const b = pair?.secondaryFaceRef;
  const aInst = Number(a?.instance_id);
  const aFace = Number(a?.face_id);
  const bInst = Number(b?.instance_id);
  const bFace = Number(b?.face_id);
  if (Number.isInteger(aInst) && Number.isInteger(aFace) && Number.isInteger(bInst) && Number.isInteger(bFace)) {
    const aFirst = aInst < bInst || (aInst === bInst && aFace <= bFace);
    const left = aFirst ? [aInst, aFace] : [bInst, bFace];
    const right = aFirst ? [bInst, bFace] : [aInst, aFace];
    return `${left[0]}:${left[1]}<->${right[0]}:${right[1]}`;
  }
  if (typeof pair?.pair_key === 'string' && pair.pair_key.includes('<->')) return pair.pair_key;
  // Graceful fallback for records without face refs: never crash, and keep
  // distinct broken records distinct instead of collapsing them onto one key.
  return `unresolved:${String(a?.instance_id ?? '')}:${String(a?.face_id ?? '')}<->` +
    `${String(b?.instance_id ?? '')}:${String(b?.face_id ?? '')}`;
}

/**
 * Short human-facing label for one pair's two faces, e.g. `F5 ↔ F10`,
 * ordered to match `pairKey`'s numeric endpoint sort.
 * @param {{primaryFaceRef?: {instance_id?: number, face_id?: number},
 *   secondaryFaceRef?: {instance_id?: number, face_id?: number}}|null} pair
 * @returns {string|null}
 */
export function pairDisplayKey(pair) {
  const aFace = Number(pair?.primaryFaceRef?.face_id);
  const bFace = Number(pair?.secondaryFaceRef?.face_id);
  if (!Number.isInteger(aFace) || !Number.isInteger(bFace)) return null;
  const aInst = Number(pair.primaryFaceRef.instance_id);
  const bInst = Number(pair.secondaryFaceRef.instance_id);
  const [x, y] = aInst < bInst || (aInst === bInst && aFace <= bFace)
    ? [aFace, bFace]
    : [bFace, aFace];
  return `F${x} ↔ F${y}`;
}

export function pairFaceIds(pair) {
  return [pair.primaryFaceRef.face_id, pair.secondaryFaceRef.face_id];
}

export function asConnectionPair(pair, behavior, template = null) {
  const base = connectionBehavior(
    {
      primaryFaceRef: { ...pair.primaryFaceRef },
      secondaryFaceRef: { ...pair.secondaryFaceRef },
      behavior: 'bonded',
      parameters: {},
    },
    behavior,
  );
  const next = template?.parameters
    ? { ...base, parameters: structuredClone(template.parameters) }
    : base;
  if (behavior === 'contact' && Array.isArray(pair?.fasteners) && pair.fasteners.length) {
    return { ...next, fasteners: structuredClone(pair.fasteners) };
  }
  return next;
}

export function connectionGroupSettings(group) {
  if (!group) return null;
  if (group.settings) return group.settings;
  const [first] = group.savedPairs;
  if (!first || group.savedPairs.length !== group.pairs.length) return null;
  const { behavior, parameters } = first.pair;
  if (!group.savedPairs.every(({ pair }) =>
    pair.behavior === behavior && JSON.stringify(pair.parameters) === JSON.stringify(parameters),
  )) return null;
  return { behavior, parameters };
}

export function connectionGroupSettingsIssue(settings, entries) {
  if (settings.behavior === 'bonded' && entries.some(({ cylindrical }) => cylindrical)) {
    // Valid setup the Guided Setup workflow does not currently support, so say
    // that plainly instead of implying the user did something invalid.
    return 'Bonded connections between cylindrical surfaces aren’t currently available in Guided Setup. Use push-only contact for these pairs, or split the group so planar pairs can be bonded separately.';
  }
  if (settings.behavior === 'bonded' && entries.some((entry) => entry?.pair?.fasteners?.length)) {
    return 'Fastened joints require push-only contact so the interface can bear and separate. Clear fasteners before switching to bonded.';
  }
  const fit = settings.parameters?.fit;
  if (fit?.mode === 'specified') {
    const radial = fitConventionGeometry(fit.convention) === 'cylindrical';
    if (entries.some(({ cylindrical }) => cylindrical !== radial)) {
      return radial ? 'This fit requires cylindrical pairs.' : 'This fit requires planar pairs.';
    }
  }
  return '';
}

/**
 * Localized mating footprint face for default viewport highlighting.
 * Chooses the smaller-area face (typically secondaryFaceRef on bar-in-socket pairs)
 * so highlighting a group illuminates only its own mating pockets rather than a
 * full continuous bar face.
 */
export function matingFootprintFaceId(pair, facesById) {
  const a = facesById.get(pair.primaryFaceRef.face_id);
  const b = facesById.get(pair.secondaryFaceRef.face_id);
  if (a && b && Number.isFinite(a.area_mm2) && Number.isFinite(b.area_mm2)) {
    return b.area_mm2 <= a.area_mm2 ? b.id : a.id;
  }
  return pair.secondaryFaceRef.face_id;
}

export function nextGroupColor(usedColors) {
  const used = new Set(usedColors ?? []);
  for (const color of CONNECTION_GROUP_COLORS) {
    if (!used.has(color)) return color;
  }
  return CONNECTION_GROUP_COLORS[(usedColors?.length ?? 0) % CONNECTION_GROUP_COLORS.length];
}

function makeGroupId(existingIds, prefix = 'grp') {
  let index = 1;
  while (existingIds.has(`${prefix}-${index}`)) index += 1;
  const id = `${prefix}-${index}`;
  existingIds.add(id);
  return id;
}

/**
 * Pluggable pure builder: group all known pairs by sorted part-name pair + planar/cylindrical.
 * Preserves a clean seam for future one-shot `Rebuild groups by…` builders (material pair, etc.).
 */
export function buildPartPairGroups(model, physical) {
  const instances = model?.assembly?.instances ?? [];
  const facesById = new Map((model?.faces ?? []).map((face) => [face.id, face]));
  const parts = groupPartsMap(instances);
  const partByInstance = new Map(
    [...parts].flatMap(([name, members]) => members.map(({ id }) => [id, name])),
  );

  const allPairs = new Map();
  for (const pair of physical?.connections ?? []) allPairs.set(pairKey(pair), pair);
  for (const pair of model?.assembly?.candidates ?? []) {
    const key = pairKey(pair);
    if (!allPairs.has(key)) allPairs.set(key, pair);
  }

  const buckets = new Map();
  for (const [key, pair] of allPairs) {
    const aName = partByInstance.get(pair.primaryFaceRef.instance_id) ?? `Body ${pair.primaryFaceRef.instance_id}`;
    const bName = partByInstance.get(pair.secondaryFaceRef.instance_id) ?? `Body ${pair.secondaryFaceRef.instance_id}`;
    const labels = [aName, bName].sort();
    const cylindrical = facesById.get(pair.primaryFaceRef.face_id)?.type === 'Cylinder';
    const bucketKey = JSON.stringify([...labels, cylindrical]);
    if (!buckets.has(bucketKey)) {
      buckets.set(bucketKey, {
        bucketKey,
        name: labels.join(' ↔ ') + (cylindrical ? ' · cylindrical' : ''),
        pairKeys: [],
      });
    }
    buckets.get(bucketKey).pairKeys.push(key);
  }

  const sorted = [...buckets.values()].sort((a, b) => a.bucketKey.localeCompare(b.bucketKey));
  return sorted.map((bucket, index) => ({
    id: `auto-${index + 1}`,
    name: bucket.name,
    color: CONNECTION_GROUP_COLORS[index % CONNECTION_GROUP_COLORS.length],
    custom: false,
    pair_keys: bucket.pairKeys,
  }));
}

/**
 * Compute face-to-face mesh-vertex adjacency per body once per geometry payload.
 * Used to detect adjacent faces on the same body-to-body joint that mix bonded and contact.
 */
const bodyFaceAdjacencyCache = new WeakMap();

function getFaceAdjacency(model) {
  if (!model?.triangles || !model?.face_ids) return new Map();
  if (bodyFaceAdjacencyCache.has(model)) return bodyFaceAdjacencyCache.get(model);

  const vertexFaces = new Map();
  const { triangles, face_ids: faceIds } = model;
  for (let t = 0; t < triangles.length; t += 1) {
    const faceId = faceIds[t];
    if (faceId == null) continue;
    const tri = triangles[t];
    for (let k = 0; k < 3; k += 1) {
      const v = tri[k];
      let set = vertexFaces.get(v);
      if (!set) {
        set = new Set();
        vertexFaces.set(v, set);
      }
      set.add(faceId);
    }
  }

  const adjacent = new Map();
  for (const faceSet of vertexFaces.values()) {
    if (faceSet.size < 2) continue;
    const list = [...faceSet];
    for (let i = 0; i < list.length; i += 1) {
      let neighbors = adjacent.get(list[i]);
      if (!neighbors) {
        neighbors = new Set();
        adjacent.set(list[i], neighbors);
      }
      for (let j = 0; j < list.length; j += 1) {
        if (i !== j) neighbors.add(list[j]);
      }
    }
  }
  bodyFaceAdjacencyCache.set(model, adjacent);
  return adjacent;
}

function bodyPairKey(pair) {
  const a = pair.primaryFaceRef.instance_id;
  const b = pair.secondaryFaceRef.instance_id;
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function materialFamily(material) {
  const text = `${material?.id ?? ''} ${material?.name ?? ''}`.toLowerCase();
  if (!text.trim()) return null;
  if (text.includes('aluminum') || text.includes('aluminium') || text.includes('6061')) return 'aluminum';
  if (text.includes('steel')) return 'steel';
  if (text.includes('petg-cf') || text.includes('petg cf') || text.includes('carbonfil')) return 'petg-cf';
  if (text.includes('petg')) return 'petg';
  if (text.includes('pla')) return 'pla';
  if (text.includes('asa')) return 'asa';
  if (text.includes('abs')) return 'abs';
  return null;
}

/**
 * Recommend a built-in friction preset ID based on the two assigned body materials
 * represented in a group's pairs. Returns null if mixed or no built-in match.
 */
export function recommendedFrictionPresetId(pairs, physical) {
  const assignments = physical?.assembly_assignments ?? {};
  let matched = null;
  for (const pair of pairs) {
    const a = materialFamily(assignments[pair.primaryFaceRef.instance_id]?.material);
    const b = materialFamily(assignments[pair.secondaryFaceRef.instance_id]?.material);
    if (!a || !b) return null;
    const presetId = frictionPresetForMaterialPair(a, b);
    if (!presetId) return null;
    if (matched === null) matched = presetId;
    else if (matched !== presetId) return null;
  }
  return matched;
}

function bondedTieGroupKey(pair) {
  const tol = Number(pair?.parameters?.position_tolerance_mm ?? 0.05);
  return `${pair.primaryFaceRef.instance_id}->${pair.secondaryFaceRef.instance_id}@${Number.isFinite(tol) ? tol : 0.05}`;
}

function pairFacesTag(primaryFace, secondaryFace) {
  return `Face ${primaryFace} ↔ Face ${secondaryFace}`;
}

function normalizeCandidateConflict(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    return { faceId: null, conflictingUse: 'candidate role conflict', correction: null, reason: raw };
  }
  if (typeof raw === 'object' && raw.message) {
    return {
      faceId: Array.isArray(raw.face_ids) && raw.face_ids.length ? raw.face_ids[0] : null,
      conflictingUse: raw.kind ?? 'candidate role conflict',
      correction: null,
      reason: String(raw.message),
    };
  }
  return null;
}

/**
 * Evaluate CalculiX face-role admissibility across saved connections.
 * Returns a Map<pairKey, { faceId, conflictingUse, correction, reason }> for
 * every pair that violates master/slave, bond/contact, cylindrical, or
 * bonded tie-group rules. Server validation remains authoritative.
 *
 * @param {Array<Object>} connections saved connection records
 * @param {Map<number, Object>} [facesById] model face metadata keyed by face_id
 * @returns {Map<string, {faceId: number|null, conflictingUse: string, correction: string, reason: string}>}
 */
export function evaluateConnectionRoles(connections = [], facesById = new Map()) {
  const conflicts = new Map();
  if (!Array.isArray(connections) || !connections.length) return conflicts;

  const usesByFace = new Map();
  const records = [];
  for (let index = 0; index < connections.length; index += 1) {
    const pair = connections[index];
    if (!pair?.primaryFaceRef || !pair?.secondaryFaceRef) continue;
    const key = pairKey(pair);
    const behavior = pair.behavior === 'contact' ? 'contact' : 'bonded';
    const primaryFace = pair.primaryFaceRef.face_id;
    const secondaryFace = pair.secondaryFaceRef.face_id;
    const tieGroup = behavior === 'bonded' ? bondedTieGroupKey(pair) : null;
    const rec = { index, key, pair, behavior, primaryFace, secondaryFace, tieGroup };
    records.push(rec);
    for (const [role, faceId, matingFace] of [
      ['primary', primaryFace, secondaryFace],
      ['secondary', secondaryFace, primaryFace],
    ]) {
      if (!usesByFace.has(faceId)) usesByFace.set(faceId, []);
      usesByFace.get(faceId).push({
        index,
        key,
        behavior,
        role,
        faceId,
        matingFace,
        primaryFace,
        secondaryFace,
        tieGroup,
      });
    }
  }

  const recordConflict = (key, faceId, conflictingUse, correction) => {
    if (conflicts.has(key)) return;
    conflicts.set(key, {
      faceId,
      conflictingUse,
      correction,
      reason: `${conflictingUse}. ${correction}`,
    });
  };

  for (const rec of records) {
    if (rec.behavior !== 'contact') continue;
    const { key, index, primaryFace, secondaryFace } = rec;
    const primaryType = facesById?.get?.(primaryFace)?.type ?? null;
    const secondaryType = facesById?.get?.(secondaryFace)?.type ?? null;
    const cylindrical = primaryType === 'Cylinder' && secondaryType === 'Cylinder';

    for (const [role, faceId] of [
      ['secondary', secondaryFace],
      ['primary', primaryFace],
    ]) {
      const others = (usesByFace.get(faceId) ?? []).filter((u) => u.index !== index);
      // Rule 1: contact vs bond secondary isolation
      for (const other of others) {
        if (other.behavior !== 'bonded') continue;
        if (role === 'secondary' || other.role === 'secondary') {
          const conflictingUse = `Face ${faceId} is ${other.role} in bonded pair ${pairFacesTag(other.primaryFace, other.secondaryFace)}`;
          const correction = `Keep Face ${faceId} as primary in both connections, or split/imprint Face ${faceId} into separate patches.`;
          recordConflict(key, faceId, conflictingUse, correction);
        } else if (cylindrical || primaryType === 'Cylinder') {
          const conflictingUse = `Cylindrical Face ${faceId} is already primary in bonded pair ${pairFacesTag(other.primaryFace, other.secondaryFace)}`;
          const correction = `Only planar primary faces can be shared between contact and bond; split/imprint Face ${faceId} or keep one behavior.`;
          recordConflict(key, faceId, conflictingUse, correction);
        }
      }
      // Rule 2: contact vs contact secondary reuse / master-as-slave
      for (const other of others) {
        if (other.behavior !== 'contact') continue;
        if (role === 'primary' && other.role === 'primary') {
          // Rule 3: cylindrical contact primary restricted to a single pair
          if (cylindrical || primaryType === 'Cylinder') {
            const conflictingUse = `Cylindrical Face ${faceId} is already primary in contact pair ${pairFacesTag(other.primaryFace, other.secondaryFace)}`;
            const correction = `Keep a single contact pair on cylindrical Face ${faceId}, or split/imprint Face ${faceId} into separate patches.`;
            recordConflict(key, faceId, conflictingUse, correction);
          }
          continue;
        }
        const conflictingUse = `Face ${faceId} is ${other.role} in contact pair ${pairFacesTag(other.primaryFace, other.secondaryFace)}`;
        const correction = `Keep Face ${faceId} as primary across every pair that shares it, or split/imprint Face ${faceId} before reversing.`;
        recordConflict(key, faceId, conflictingUse, correction);
      }
    }
  }

  // Rules 4 & 5: bonded-vs-bonded face role consistency
  for (const rec of records) {
    if (rec.behavior !== 'bonded') continue;
    const { key, index, primaryFace, secondaryFace, tieGroup } = rec;
    for (const [role, faceId] of [
      ['secondary', secondaryFace],
      ['primary', primaryFace],
    ]) {
      const others = (usesByFace.get(faceId) ?? []).filter((u) => u.index !== index);
      // Bonded secondary vs any contact pair (surface conflict on bonded pair too)
      for (const other of others) {
        if (other.behavior !== 'contact') continue;
        if (role === 'secondary' || other.role === 'secondary') {
          const conflictingUse = `Face ${faceId} is ${other.role} in contact pair ${pairFacesTag(other.primaryFace, other.secondaryFace)}`;
          const correction = `Keep Face ${faceId} as primary in both connections, or split/imprint Face ${faceId} into separate patches.`;
          recordConflict(key, faceId, conflictingUse, correction);
        }
      }
      // Rule 4: bonded primary + bonded secondary on the same face
      for (const other of others) {
        if (other.behavior !== 'bonded') continue;
        if (role !== other.role) {
          const conflictingUse = `Face ${faceId} is ${other.role} in bonded pair ${pairFacesTag(other.primaryFace, other.secondaryFace)}`;
          const correction = `Use Face ${faceId} as primary in every bonded pair that shares it, or split/imprint Face ${faceId}.`;
          recordConflict(key, faceId, conflictingUse, correction);
        } else if (role === 'secondary' && other.tieGroup !== tieGroup) {
          // Rule 5: bonded secondary across different tie groups
          const conflictingUse = `Face ${faceId} is secondary in another bonded tie group (${pairFacesTag(other.primaryFace, other.secondaryFace)})`;
          const correction = `Use Face ${faceId} as primary in both bonded pairs, align their direction and tolerance into one tie group, or split/imprint Face ${faceId}.`;
          recordConflict(key, faceId, conflictingUse, correction);
        }
      }
    }
  }

  return conflicts;
}

/**
 * Simulate swapping primaryFaceRef <-> secondaryFaceRef on one saved pair and
 * explain whether the reversed orientation is admissible under CalculiX rules.
 *
 * @param {Object} entry projected pair entry or raw connection pair
 * @param {Array<Object>} savedConnections all saved connections in the setup
 * @param {Map<number, Object>} [facesById] model face metadata keyed by face_id
 * @returns {{allowed: boolean, faceId: number|null, conflictingUse: string|null, correction: string|null, reason: string|null}}
 */
export function evaluatePairSwap(entry, savedConnections = [], facesById = new Map()) {
  const pair = entry?.pair ?? entry;
  if (!pair?.primaryFaceRef || !pair?.secondaryFaceRef) {
    return { allowed: false, faceId: null, conflictingUse: null, correction: null, reason: 'Pair has incomplete face references.' };
  }
  const targetKey = entry?.key ?? pairKey(pair);
  const swappedConnections = savedConnections.map((conn) => {
    if (pairKey(conn) !== targetKey) return conn;
    return {
      ...conn,
      primaryFaceRef: conn.secondaryFaceRef,
      secondaryFaceRef: conn.primaryFaceRef,
    };
  });
  const conflicts = evaluateConnectionRoles(swappedConnections, facesById);
  const direct = conflicts.get(targetKey);
  if (direct) {
    return {
      allowed: false,
      faceId: direct.faceId,
      conflictingUse: direct.conflictingUse,
      correction: direct.correction,
      reason: direct.reason,
    };
  }
  const involvedFaces = new Set(pairFaceIds(pair));
  for (const [otherKey, conflict] of conflicts) {
    if (otherKey === targetKey) continue;
    if (conflict.faceId != null && involvedFaces.has(conflict.faceId)) {
      return {
        allowed: false,
        faceId: conflict.faceId,
        conflictingUse: conflict.conflictingUse,
        correction: conflict.correction,
        reason: conflict.reason,
      };
    }
  }
  return { allowed: true, faceId: null, conflictingUse: null, correction: null, reason: null };
}

/**
 * Reconcile persisted `connection_organization` with the live model candidates and
 * physical `connections[]`, producing a complete, clean organization record plus
 * rich UI projection.
 */
export function projectConnections(model, physical, organization = null) {
  const instances = model?.assembly?.instances ?? [];
  const facesById = new Map((model?.faces ?? []).map((face) => [face.id, face]));
  const instanceById = new Map(instances.map((item) => [item.id, item]));
  const parts = groupPartsMap(instances);
  const partByInstance = new Map(
    [...parts].flatMap(([name, members]) => members.map(({ id }) => [id, name])),
  );

  const savedByKey = new Map();
  for (const pair of physical?.connections ?? []) {
    savedByKey.set(pairKey(pair), pair);
  }
  const candidateByKey = new Map();
  for (const pair of model?.assembly?.candidates ?? []) {
    candidateByKey.set(pairKey(pair), pair);
  }

  const allKnownKeys = new Set([...savedByKey.keys(), ...candidateByKey.keys()]);
  const pairRecord = (key) => savedByKey.get(key) ?? candidateByKey.get(key) ?? null;

  // Start from persisted groups or auto-seed from part pairs.
  const rawGroups = Array.isArray(organization?.groups) && organization.groups.length
    ? organization.groups
    : buildPartPairGroups(model, physical);
  const dismissedSet = new Set(
    (organization?.dismissed_pairs ?? []).filter((key) => allKnownKeys.has(key) && !savedByKey.has(key)),
  );

  const assigned = new Set(dismissedSet);
  const existingIds = new Set();
  const usedColors = [];
  const groups = [];

  for (const raw of rawGroups) {
    const id = raw.id && !existingIds.has(raw.id) ? raw.id : makeGroupId(existingIds, 'grp');
    existingIds.add(id);
    const color = typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color)
      ? raw.color
      : nextGroupColor(usedColors);
    usedColors.push(color);
    const keys = [];
    for (const key of raw.pair_keys ?? []) {
      if (!allKnownKeys.has(key) || assigned.has(key)) continue;
      assigned.add(key);
      keys.push(key);
    }
    if (keys.length || raw.custom || raw.settings) {
      groups.push({
        id,
        name: raw.name || 'Connection group',
        color,
        custom: Boolean(raw.custom),
        pair_keys: keys,
        settings: raw.settings ?? null,
      });
    }
  }

  // Place any newly appearing / unassigned pairs into matching default part-pair groups.
  const unassignedKeys = [...allKnownKeys].filter((key) => !assigned.has(key));
  if (unassignedKeys.length) {
    const autoSeed = buildPartPairGroups(model, physical);
    const byName = new Map(groups.filter((g) => !g.custom).map((g) => [g.name, g]));
    for (const seed of autoSeed) {
      const additions = seed.pair_keys.filter((key) => !assigned.has(key));
      if (!additions.length) continue;
      let target = byName.get(seed.name);
      if (!target) {
        const color = nextGroupColor(usedColors);
        usedColors.push(color);
        target = {
          id: makeGroupId(existingIds, 'auto'),
          name: seed.name,
          color,
          custom: false,
          pair_keys: [],
        };
        groups.push(target);
        byName.set(target.name, target);
      }
      for (const key of additions) {
        assigned.add(key);
        target.pair_keys.push(key);
      }
    }
  }

  // Compute shared-face conflicts (same CAD face used by both bonded and contact)
  const savedConnections = [...savedByKey.values()];
  const roleConflicts = evaluateConnectionRoles(savedConnections, facesById);
  const bondedFaces = new Set(savedConnections.filter((p) => p.behavior === 'bonded').flatMap(pairFaceIds));
  const sharedFaceIds = new Set(
    savedConnections
      .filter((p) => p.behavior === 'contact')
      .flatMap(pairFaceIds)
      .filter((id) => bondedFaces.has(id)),
  );

  // Compute adjacent-edge mixed-behavior conflicts (same body-to-body joint has both
  // bonded and contact pairs on faces sharing a mesh vertex/edge)
  const adjacency = getFaceAdjacency(model);
  const byJoint = new Map();
  for (const pair of savedConnections) {
    const jKey = bodyPairKey(pair);
    if (!byJoint.has(jKey)) byJoint.set(jKey, { bonded: [], contact: [] });
    byJoint.get(jKey)[pair.behavior === 'contact' ? 'contact' : 'bonded'].push(pair);
  }
  const adjacentMixedPairKeys = new Set();
  const adjacentMixedFaces = new Set();
  for (const { bonded, contact } of byJoint.values()) {
    if (!bonded.length || !contact.length) continue;
    for (const bPair of bonded) {
      const bFaces = pairFaceIds(bPair);
      for (const cPair of contact) {
        const cFaces = pairFaceIds(cPair);
        let touches = false;
        for (const bf of bFaces) {
          const neighbors = adjacency.get(bf);
          if (!neighbors) continue;
          for (const cf of cFaces) {
            if (bf === cf || neighbors.has(cf)) {
              touches = true;
              adjacentMixedFaces.add(bf);
              adjacentMixedFaces.add(cf);
            }
          }
        }
        if (touches) {
          adjacentMixedPairKeys.add(pairKey(bPair));
          adjacentMixedPairKeys.add(pairKey(cPair));
        }
      }
    }
  }

  // Enrich groups and build fast lookups.
  const pairToGroup = new Map();
  const faceToPairs = new Map();
  const projectedGroups = groups.map((group) => {
    const pairs = group.pair_keys
      .map((key) => {
        const pair = pairRecord(key);
        if (!pair) return null;
        const saved = savedByKey.has(key);
        const footprintFaceId = matingFootprintFaceId(pair, facesById);
        const roleConflict = saved
          ? (roleConflicts.get(key) ?? null)
          : normalizeCandidateConflict(pair.role_conflict);
        const swapCheck = saved
          ? evaluatePairSwap({ key, pair }, savedConnections, facesById)
          : null;
        const entry = {
          key,
          pair,
          saved,
          behavior: saved ? pair.behavior : 'unreviewed',
          cylindrical: facesById.get(pair.primaryFaceRef.face_id)?.type === 'Cylinder',
          footprintFaceId,
          primaryArea: facesById.get(pair.primaryFaceRef.face_id)?.area_mm2 ?? 0,
          secondaryArea: facesById.get(pair.secondaryFaceRef.face_id)?.area_mm2 ?? 0,
          footprintArea: facesById.get(footprintFaceId)?.area_mm2 ?? 0,
          hasSharedFace: pairFaceIds(pair).some((id) => sharedFaceIds.has(id)),
          hasAdjacentMixed: adjacentMixedPairKeys.has(key),
          roleConflict,
          hasRoleConflict: Boolean(roleConflict),
          swapCheck,
          groupId: group.id,
        };
        return entry;
      })
      .filter(Boolean);

    const savedPairs = pairs.filter((entry) => entry.saved);
    const unreviewedPairs = pairs.filter((entry) => !entry.saved);
    const bondedCount = savedPairs.filter((entry) => entry.behavior === 'bonded').length;
    const contactPairs = savedPairs.filter((entry) => entry.behavior === 'contact');
    const cylindrical = pairs.some((entry) => entry.cylindrical);

    let behavior = 'unreviewed';
    if (pairs.length > 0) {
      if (unreviewedPairs.length === pairs.length) behavior = 'unreviewed';
      else if (bondedCount === pairs.length) behavior = 'bonded';
      else if (contactPairs.length === pairs.length) behavior = 'contact';
      else behavior = 'mixed';
    }

    const firstContact = contactPairs[0]?.pair ?? null;
    const sharedFriction = contactPairs.length && contactPairs.every(
      ({ pair }) => JSON.stringify(pair.parameters?.friction) === JSON.stringify(firstContact.parameters?.friction),
    )
      ? firstContact.parameters.friction
      : null;
    const sharedFit = contactPairs.length && contactPairs.every(
      ({ pair }) => JSON.stringify(pair.parameters?.fit) === JSON.stringify(firstContact.parameters?.fit),
    )
      ? firstContact.parameters.fit
      : null;

    const groupSharedFaces = [...new Set(
      savedPairs.flatMap(({ pair }) => pairFaceIds(pair)).filter((id) => sharedFaceIds.has(id)),
    )];
    const groupAdjacentMixedPairs = pairs.filter((entry) => entry.hasAdjacentMixed);
    const groupRoleConflictCount = pairs.filter((entry) => entry.hasRoleConflict).length;
    const recommendedPresetId = recommendedFrictionPresetId(
      pairs.map((entry) => entry.pair),
      physical,
    );

    const fasteners = contactPairs.flatMap(({ pair }) =>
      Array.isArray(pair.fasteners) ? pair.fasteners : [],
    );
    const projected = {
      ...group,
      pairs,
      savedPairs,
      unreviewedPairs,
      bondedCount,
      contactCount: contactPairs.length,
      fasteners,
      fastenerCount: fasteners.length,
      cylindrical,
      behavior,
      friction: sharedFriction,
      fit: sharedFit,
      sharedFaceIds: groupSharedFaces,
      adjacentMixedCount: groupAdjacentMixedPairs.length,
      roleConflictCount: groupRoleConflictCount,
      recommendedPresetId,
      bodyIds: [...new Set(pairs.flatMap(({ pair }) => [pair.primaryFaceRef.instance_id, pair.secondaryFaceRef.instance_id]))],
    };

    for (const entry of pairs) {
      pairToGroup.set(entry.key, projected);
      for (const faceId of pairFaceIds(entry.pair)) {
        if (!faceToPairs.has(faceId)) faceToPairs.set(faceId, []);
        faceToPairs.get(faceId).push(entry);
      }
    }
    return projected;
  });

  const dismissed = [...dismissedSet]
    .map((key) => {
      const pair = candidateByKey.get(key);
      if (!pair) return null;
      const footprintFaceId = matingFootprintFaceId(pair, facesById);
      const entry = {
        key,
        pair,
        saved: false,
        behavior: 'dismissed',
        cylindrical: facesById.get(pair.primaryFaceRef.face_id)?.type === 'Cylinder',
        footprintFaceId,
        footprintArea: facesById.get(footprintFaceId)?.area_mm2 ?? 0,
        hasSharedFace: false,
        hasAdjacentMixed: false,
        groupId: 'dismissed',
      };
      for (const faceId of pairFaceIds(pair)) {
        if (!faceToPairs.has(faceId)) faceToPairs.set(faceId, []);
        faceToPairs.get(faceId).push(entry);
      }
      return entry;
    })
    .filter(Boolean);

  const normalizedOrganization = {
    groups: projectedGroups.map(({ id, name, color, custom, pair_keys, settings }) => ({
      id,
      name,
      color,
      custom,
      pair_keys: [...pair_keys],
      settings: settings ?? null,
    })),
    dismissed_pairs: dismissed.map((entry) => entry.key),
  };

  const total = projectedGroups.reduce((sum, g) => sum + g.pairs.length, 0) + dismissed.length;
  const bonded = savedConnections.filter((p) => p.behavior === 'bonded').length;
  const contact = savedConnections.filter((p) => p.behavior === 'contact').length;
  const unreviewed = projectedGroups.reduce((sum, g) => sum + g.unreviewedPairs.length, 0);
  const roleConflictCount = projectedGroups.reduce((sum, g) => sum + g.roleConflictCount, 0);

  return {
    groups: projectedGroups,
    dismissed,
    pairToGroup,
    faceToPairs,
    facesById,
    instanceById,
    parts,
    partByInstance,
    sharedFaceIds,
    adjacentMixedPairKeys,
    adjacentMixedFaces,
    roleConflicts,
    organization: normalizedOrganization,
    summary: {
      total,
      bonded,
      contact,
      unreviewed,
      dismissed: dismissed.length,
      roleConflicts: roleConflictCount,
      conflicts: sharedFaceIds.size + (adjacentMixedPairKeys.size > 0 ? 1 : 0) + roleConflictCount,
    },
  };
}

/**
 * Find all connection pairs matching the same geometric face-role symmetry slice
 * across repeated part instances using `matchRefinementFaces`.
 */
export function matchingRolePairs(model, parts, allEntries, seedEntry) {
  if (!model?.assembly || !seedEntry) return [];
  const instances = model.assembly.instances;
  const partByInstance = new Map(
    [...parts].flatMap(([name, members]) => members.map(({ id }) => [id, name])),
  );
  const matchingFacesFor = ({ face_id, instance_id }) => {
    const part = partByInstance.get(instance_id);
    const ids = (parts.get(part) ?? []).map(({ id }) => id);
    if (!ids.length) return new Set([face_id]);
    const matches = matchRefinementFaces(model.faces, face_id, ids, instances);
    return new Set([...matches.values()].flat());
  };

  const primarySet = matchingFacesFor(seedEntry.pair.primaryFaceRef);
  const secondarySet = matchingFacesFor(seedEntry.pair.secondaryFaceRef);
  return allEntries.filter(({ pair: { primaryFaceRef: x, secondaryFaceRef: y } }) =>
    (primarySet.has(x.face_id) && secondarySet.has(y.face_id)) ||
    (primarySet.has(y.face_id) && secondarySet.has(x.face_id)),
  );
}

/** Select every pair in the seed's current group with the same mating footprint area. */
export function sameAreaPairsInGroup(
  projection,
  seedEntry,
  { absoluteTolerance = 1e-6, relativeTolerance = 1e-6 } = {},
) {
  if (!projection || !seedEntry) return [];
  const group = projection.pairToGroup?.get(seedEntry.key);
  if (!group) return [seedEntry];
  const area = seedEntry.footprintArea;
  if (!Number.isFinite(area) || area <= 0) return [seedEntry];
  return group.pairs.filter((entry) => {
    const other = entry.footprintArea;
    if (!Number.isFinite(other)) return false;
    const tolerance = Math.max(
      absoluteTolerance,
      relativeTolerance * Math.max(Math.abs(area), Math.abs(other)),
    );
    return Math.abs(other - area) <= tolerance;
  });
}

/**
 * Split one group into geometric face-role sub-groups labeled by mating footprint area & count
 * (e.g., `AnchorBracket ↔ trimBar · 42.9 mm² (24)`), returning the updated organization record.
 */
export function splitGroupByFaceRole(model, projection, groupId) {
  const group = projection.groups.find((entry) => entry.id === groupId);
  if (!group || group.pairs.length < 2) return null;

  const remaining = new Set(group.pairs);
  const slices = [];
  for (const entry of group.pairs) {
    if (!remaining.has(entry)) continue;
    const matches = matchingRolePairs(model, projection.parts, [...remaining], entry);
    const cluster = matches.length ? matches : [entry];
    for (const item of cluster) remaining.delete(item);
    const avgArea = cluster.reduce((sum, item) => sum + item.footprintArea, 0) / cluster.length;
    slices.push({ cluster, avgArea });
  }

  if (slices.length <= 1) return null;

  slices.sort((a, b) => a.avgArea - b.avgArea);
  const org = structuredClone(projection.organization);
  const existingIds = new Set(org.groups.map((g) => g.id));
  const usedColors = org.groups.map((g) => g.color);
  const index = org.groups.findIndex((g) => g.id === groupId);
  const areaCounts = new Map();
  for (const slice of slices) {
    const label = formatArea(slice.avgArea);
    areaCounts.set(label, (areaCounts.get(label) ?? 0) + 1);
  }
  const areaSeen = new Map();
  const replacements = slices.map((slice, sliceIndex) => {
    const color = sliceIndex === 0 ? group.color : nextGroupColor(usedColors);
    if (sliceIndex > 0) usedColors.push(color);
    const areaLabel = formatArea(slice.avgArea);
    const seen = (areaSeen.get(areaLabel) ?? 0) + 1;
    areaSeen.set(areaLabel, seen);
    const suffix = areaCounts.get(areaLabel) > 1 ? ` #${seen}` : '';
    return {
      id: sliceIndex === 0 ? group.id : makeGroupId(existingIds, 'role'),
      name: `${group.name} · ${areaLabel}${suffix}`,
      color,
      custom: true,
      pair_keys: slice.cluster.map((item) => item.key),
      settings: connectionGroupSettings(group),
    };
  });
  org.groups.splice(index, 1, ...replacements);
  return { organization: org, createdGroupIds: replacements.map((g) => g.id) };
}

/**
 * Disambiguate a 3D viewport click on a face that participates in multiple connections
 * (like a continuous bar face) by picking the pair whose mating-footprint face center
 * is closest to the 3D click point.
 */
export function nearestPairForFaceHit(projection, faceId, hitPointLocal = null) {
  const entries = projection.faceToPairs.get(faceId);
  if (!entries?.length) return null;
  if (entries.length === 1 || !Array.isArray(hitPointLocal)) return entries[0];
  let best = entries[0];
  let bestDist = Infinity;
  for (const entry of entries) {
    const face = projection.facesById.get(entry.footprintFaceId);
    const center = face?.center;
    if (!Array.isArray(center)) continue;
    const dist = Math.hypot(
      center[0] - hitPointLocal[0],
      center[1] - hitPointLocal[1],
      center[2] - hitPointLocal[2],
    );
    if (dist < bestDist) {
      bestDist = dist;
      best = entry;
    }
  }
  return best;
}

export function formatGroupSummary(group) {
  const count = group.pairs.length;
  if (!count) {
    if (group.settings?.behavior === 'bonded') return 'Empty · Bonded';
    if (group.settings?.behavior === 'contact') return 'Empty · Contact';
    return 'Empty';
  }
  if (group.behavior === 'unreviewed') return `${formatCount(count)} · Unreviewed`;
  if (group.behavior === 'bonded') return `${formatCount(count)} · Bonded`;
  if (group.behavior === 'contact') {
    const mu = group.friction?.mode === 'coulomb'
      ? `μ=${formatNumber(group.friction.mu)}`
      : group.friction?.mode === 'frictionless'
        ? 'μ=0'
        : 'Contact';
    const fit = group.fit?.mode === 'specified' && Number.isFinite(group.fit.gap_mm)
      ? ` · ${formatSmallLengthMm(group.fit.gap_mm, { signed: true })}`
      : '';
    const fastenerTag = group.fastenerCount
      ? ` · ${formatCount(group.fastenerCount)} ${group.fastenerCount === 1 ? 'fastener' : 'fasteners'}`
      : '';
    return `${formatCount(count)} · ${mu}${fit}${fastenerTag}`;
  }
  return `${formatCount(count)} · Mixed`;
}

export function formatPairShortLabel(entry, projection) {
  const { primaryFaceRef: a, secondaryFaceRef: b } = entry.pair;
  const nameA = projection.instanceById.get(a.instance_id)?.name ?? `Body ${a.instance_id}`;
  const nameB = projection.instanceById.get(b.instance_id)?.name ?? `Body ${b.instance_id}`;
  return `${nameA} Face ${a.face_id} ↔ ${nameB} Face ${b.face_id}`;
}
