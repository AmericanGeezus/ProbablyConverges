// Pure presentation records for saved connection (contact & bonded) results.
// This module owns pair metrics, grouping/aggregation, joint-health and
// attention summaries, and overlay values for the Connections drawer. It must
// stay free of DOM, fetch, and viewer access so it can be evaluated directly
// in Node tests.
//
// The numbers below are DISPLAY/CUE heuristics for sorting, badges, and
// attention counts. They are not physical pass/fail criteria, safety
// verdicts, or solver behavior: they only decide what the interface
// emphasizes. Physical data always comes from the immutable saved run.
//
// Scalar contract (backend): contact pair records keep their force vectors
// and add `integrated_normal_force_n` (signed scalar, + = tension,
// compression negative) and `integrated_shear_force_n` (nonnegative
// magnitude). Old or missing data holds null; every scalar-only derived
// metric then stays unavailable (null → shown as "—") and is never
// substituted with a saved vector magnitude.

import { CONNECTION_GROUP_COLORS, pairKey, partName } from './connection-groups.js';
import { formatNumber } from '../number-format.js';

export const CONNECTION_PRESENTATION_THRESHOLDS = Object.freeze({
  /** Measured contact area at or below this floor (mm²) counts as open. */
  engagedAreaFloorMm2: 1e-6,
  /** Engagement below this fraction carries a low-engagement problem cue. */
  lowEngagementFraction: 0.5,
  /** For preloaded press fits, working area below this share of Step-1 area still flags low engagement. */
  preloadAreaDropFraction: 0.75,
  /** Engagement at or above this fraction displays as the fully engaged state. */
  fullEngagementFraction: 0.99,
  /** Patch-average friction demand above this fraction carries a cue. */
  highFrictionDemandFraction: 1,
  /** Preload retention below this fraction carries a large-preload-loss cue. */
  largePreloadLossFraction: 0.9,
  /** Absolute normal-force noise floor (N). */
  forceNoiseFloorN: 1e-6,
  /** Noise-floor share of the total applied model load (N). */
  relativeForceNoiseFloorShare: 1e-5,
});
const T = CONNECTION_PRESENTATION_THRESHOLDS;

/** Factual phrase that identifies saved contact-restraint warnings. */
const CONTACT_OPEN_PHRASE = 'while contact is open';

/** Default ghost-opacity cap for the Results connection condition overlay. */
export const CONNECTION_OVERLAY_GHOST_OPACITY = 0.08;

/** Default model desaturation (0..1) while the connection condition overlay is shown. */
export const CONNECTION_OVERLAY_GHOST_DESATURATE = 0.85;

/** Discrete palette-bin count for connection-condition overlays. */
export const OVERLAY_COLOR_BINS = 7;

export const CONNECTION_OVERLAY_MODES = Object.freeze(['engagement', 'friction', 'pressure']);
export const CONNECTION_OVERLAY_MODE_LABELS = Object.freeze({
  engagement: 'Engagement',
  friction: 'Friction demand',
  pressure: 'Patch-average pressure',
});

/** Neutral color for patches whose value is unavailable or below the noise floor. */
export const OVERLAY_UNAVAILABLE_COLOR = '#64748b';

/** Factual labels for pair attention cues (display/cue thresholds only). */
export const CONNECTION_CUE_LABELS = Object.freeze({
  open: 'Open / zero area',
  'low-engagement': `Engagement <${Math.round(T.lowEngagementFraction * 100)}%`,
  'high-friction': `Friction demand >${Math.round(T.highFrictionDemandFraction * 100)}%`,
  'preload-loss': `Preload retention <${Math.round(T.largePreloadLossFraction * 100)}%`,
});

/** Concise Flagged-filter note; inspection cues, never pass/fail limits. */
export const CONNECTION_CUE_NOTE =
  `Inspection cues, not pass/fail or safety limits: open/zero area, ` +
  `engagement <${Math.round(T.lowEngagementFraction * 100)}%, ` +
  `friction demand >${Math.round(T.highFrictionDemandFraction * 100)}%, ` +
  `preload retention <${Math.round(T.largePreloadLossFraction * 100)}%. ` +
  `Also lists the highest patch-average pressure and clamping pairs.`;

/** Most-actionable-first display order for cue keys (open contact first). */
export const CONNECTION_CUE_ORDER = Object.freeze([
  'open',
  'high-friction',
  'preload-loss',
  'low-engagement',
]);

/**
 * Display rank sorting pairs by their most actionable cue; pairs without cues
 * rank last. Presentation ordering only.
 * @param {Object} pair prepared pair
 * @returns {number}
 */
export function cueActionRank(pair) {
  return pair?.cues?.length
    ? Math.min(...pair.cues.map((cue) => CONNECTION_CUE_ORDER.indexOf(cue) + 1))
    : Number.POSITIVE_INFINITY;
}

/** Saved-result limits restated where connection evidence is shown. */
export const CONNECTION_RESULT_LIMITS =
  'Saved contact results are pair totals and patch averages. No true peak contact ' +
  'pressure, slip distance or direction, force history, or per-pair moment is saved; ' +
  'bonded joint resultants are approximate.';

const finiteOrNull = (value) =>
  (typeof value === 'number' && Number.isFinite(value) ? value : null);

const vector3OrNull = (value) =>
  (Array.isArray(value) && value.length === 3 && value.every(Number.isFinite) ? value : null);

/**
 * Total applied model load in newtons, used only for noise floors. Prefers the
 * same uncancelled basis as the backend force scale: the sum of per-load
 * resultant norms (which cannot cancel) plus self-weight when represented.
 * Without load evidence it falls back to the larger of the applied/reaction
 * resultant norms. Null when the summary saves none of these.
 * @param {Object|null} summary run result summary
 * @returns {number|null}
 */
export function modelLoadN(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const magnitude = (vector) => {
    const v = vector3OrNull(vector);
    return v ? Math.hypot(v[0], v[1], v[2]) : null;
  };
  const weight = magnitude(summary.self_weight_force_n);
  const loadNorms = (Array.isArray(summary.loads) ? summary.loads : [])
    .map((load) => magnitude(load?.resultant_n))
    .filter((value) => value != null);
  if (loadNorms.length) return loadNorms.reduce((sum, value) => sum + value, 0) + (weight ?? 0);
  const applied = magnitude(summary.applied_force_n);
  const reaction = magnitude(summary.reaction_force_n);
  if (applied != null || reaction != null)
    return Math.max(applied ?? 0, reaction ?? 0) + (weight ?? 0);
  return weight;
}

/**
 * Normal-force noise floor for one run: max(1e-6 N, 1e-5 × model load N).
 * @param {number|null} modelLoad total applied load from modelLoadN
 * @returns {number}
 */
export function contactNoiseFloorN(modelLoad) {
  return Math.max(T.forceNoiseFloorN, T.relativeForceNoiseFloorShare * (modelLoad ?? 0));
}

/**
 * Scalar-only derived metrics for one saved contact pair record. A record
 * that declares `scalars_available: false` has no solver scalar evidence:
 * its area and integrated forces read as null, never 0 and never a saved
 * vector magnitude.
 * @param {Object|null} contact contact pair record of the working step
 * @param {{modelLoad?: number|null}} [context]
 * @returns {Object|null} metrics with null fields where data is unavailable
 */
export function pairContactMetrics(contact, { modelLoad = null } = {}) {
  if (!contact || typeof contact !== 'object') return null;
  const scalarsUnavailable = contact.scalars_available === false;
  const areaMm2 = scalarsUnavailable ? null : finiteOrNull(contact.contact_area_mm2);
  const undeformedAreaMm2 = finiteOrNull(contact.undeformed_secondary_area_mm2);
  const integratedNormalN = scalarsUnavailable ? null : finiteOrNull(contact.integrated_normal_force_n);
  const integratedShearN = scalarsUnavailable ? null : finiteOrNull(contact.integrated_shear_force_n);
  const noiseFloorN = contactNoiseFloorN(modelLoad);
  const engagementFraction =
    areaMm2 != null && undeformedAreaMm2 != null && undeformedAreaMm2 > 0
      ? areaMm2 / undeformedAreaMm2
      : null;
  const engaged = areaMm2 != null ? areaMm2 > T.engagedAreaFloorMm2 : null;
  // Compression-only clamping: + tension is not clamping (the backend
  // surfaces tensile normal force as its own diagnostic).
  const clampingN = integratedNormalN != null ? Math.max(0, -integratedNormalN) : null;
  const pressureMpa =
    integratedNormalN != null && areaMm2 != null && areaMm2 > T.engagedAreaFloorMm2
      ? -integratedNormalN / areaMm2
      : null;
  const friction = contact.parameters?.friction;
  const frictionMu =
    friction?.mode === 'coulomb'
      ? finiteOrNull(friction.mu)
      : friction?.mode === 'frictionless'
        ? 0
        : null;
  const usableNormal =
    integratedNormalN != null && Math.abs(integratedNormalN) >= noiseFloorN;
  const frictionDemandFraction =
    frictionMu != null && frictionMu > 0 && usableNormal && integratedShearN != null
      ? integratedShearN / (frictionMu * Math.abs(integratedNormalN))
      : null;
  return {
    areaMm2,
    undeformedAreaMm2,
    engagementFraction,
    engaged,
    integratedNormalN,
    integratedShearN,
    clampingN,
    pressureMpa,
    frictionMu,
    frictionDemandFraction,
    noiseFloorN,
  };
}

/**
 * Distinguishes an honest 0% friction demand from an unavailable one.
 * Below-floor normal force, frictionless pairs, and missing scalars are
 * never displayed as zero friction demand.
 * @param {Object|null} metrics pair metrics from pairContactMetrics
 * @returns {string} "132%" or a factual "—" form with its reason
 */
export function frictionDemandCell(metrics) {
  if (!metrics) return '—';
  if (metrics.frictionDemandFraction != null)
    return `${formatNumber(100 * metrics.frictionDemandFraction, 1)}%`;
  if (metrics.frictionMu === 0) return '— (frictionless)';
  if (metrics.frictionMu == null) return '—';
  if (metrics.integratedNormalN == null || metrics.integratedShearN == null) return '—';
  return '— (normal force below noise floor)';
}

/**
 * Preload retention for one pair: working integrated normal force relative to
 * the Step-1 interference value. Computed only where Step 1 held a compressive
 * preload beyond the noise floor; null otherwise (never a fallback). Both
 * signed forces are normally negative (compression), giving a positive ratio.
 * @param {Object|null} preload Step-1 contact pair record
 * @param {number|null} workingIntegratedNormalN working-step integrated normal force
 * @param {{modelLoad?: number|null}} [context]
 * @returns {{preloadNormalN: number, workingNormalN: number, retentionFraction: number,
 *   direction: 'unloading'|'growth'|'held'}|null}
 */
export function preloadRetention(preload, workingIntegratedNormalN, { modelLoad = null } = {}) {
  const noiseFloorN = contactNoiseFloorN(modelLoad);
  const preloadNormalN = finiteOrNull(preload?.integrated_normal_force_n);
  const workingN = finiteOrNull(workingIntegratedNormalN);
  if (preloadNormalN == null || workingN == null || !(preloadNormalN < -noiseFloorN)) return null;
  const retentionFraction = workingN / preloadNormalN;
  return {
    preloadNormalN,
    workingNormalN: workingN,
    retentionFraction,
    direction:
      retentionFraction > 1 + 1e-9
        ? 'growth'
        : retentionFraction < 1 - 1e-9
          ? 'unloading'
          : 'held',
  };
}

/**
 * Categorical engagement state for the overlay: 'open' (area at or below the
 * area floor), 'engaged' (at least the full-engagement fraction of the
 * undeformed secondary area, so tiny numerical deficits are not labeled
 * partial), 'partial' otherwise. Display buckets only.
 * @param {Object|null} metrics pair metrics from pairContactMetrics
 * @returns {'open'|'partial'|'engaged'|null}
 */
export function engagementState(metrics) {
  if (!metrics || metrics.areaMm2 == null) return null;
  if (metrics.engaged === false) return 'open';
  return (metrics.engagementFraction ?? 0) >= T.fullEngagementFraction ? 'engaged' : 'partial';
}

/**
 * Factual cue keys for one prepared pair: 'open' (open/zero area),
 * 'low-engagement' (<50%), 'high-friction' (utilization >100%), and
 * 'preload-loss' (retention <90%). Cues describe measured features of the
 * saved result; none implies a good/review/stop verdict.
 * @param {{metrics: Object|null, retention: Object|null}} pair prepared pair
 * @returns {string[]}
 */
export function pairCues(pair) {
  const cues = [];
  const metrics = pair?.metrics;
  if (!metrics) return cues;
  if (metrics.engaged === false) cues.push('open');
  else if (
    metrics.engagementFraction != null &&
    metrics.engagementFraction < T.lowEngagementFraction
  ) {
    const preloadAreaMm2 = finiteOrNull(pair.preload?.contact_area_mm2);
    const isPreloadedFit =
      pair.retention != null &&
      preloadAreaMm2 != null &&
      preloadAreaMm2 > T.engagedAreaFloorMm2;
    const areaShrankFromPreload =
      isPreloadedFit &&
      metrics.areaMm2 != null &&
      metrics.areaMm2 < T.preloadAreaDropFraction * preloadAreaMm2;
    if (!isPreloadedFit || areaShrankFromPreload) cues.push('low-engagement');
  }
  if (
    metrics.frictionDemandFraction != null &&
    metrics.frictionDemandFraction > T.highFrictionDemandFraction
  )
    cues.push('high-friction');
  if (
    pair.retention != null &&
    pair.retention.retentionFraction < T.largePreloadLossFraction
  )
    cues.push('preload-loss');
  return cues;
}

/**
 * Display label for one connection pair from real instance names when loaded.
 * @param {Object|null} conn configured connection pair (face refs)
 * @param {Map<number, string>|null} nameMap instance id → CAD name
 * @returns {string}
 */
export function connectionPairLabel(conn, nameMap = new Map()) {
  const a = conn?.primaryFaceRef;
  const b = conn?.secondaryFaceRef;
  if (!a || !b) return '';
  const label = (id) => {
    const name = nameMap?.get(id);
    return name ? `${name} #${id}` : `Body #${id}`;
  };
  return `${label(a.instance_id)} Face ${a.face_id} ↔ ${label(b.instance_id)} Face ${b.face_id}`;
}

/**
 * Pre-solve restraint warnings carried on a queued/running receipt's frozen
 * input before the solver writes canonical `summary.warnings`.
 * @param {Object|null} receipt normalized run receipt
 * @returns {string[]}
 */
export function receiptRestraintWarnings(receipt) {
  const source = receipt?.physical?.restraint_warnings;
  if (!Array.isArray(source)) return [];
  const combined = new Set();
  for (const entry of source) {
    const text = String(entry ?? '').trim();
    if (text) combined.add(text);
  }
  return [...combined];
}

/**
 * Saved contact-restraint warnings, selected by the factual "while contact is
 * open" phrase and deduplicated across the saved sources. Never synthesizes
 * warnings when neither source has them.
 * @param {Array<string>} warnings summary.warnings strings
 * @param {Array<string>} [restraintWarnings] run receipt restraint warnings
 * @returns {string[]}
 */
export function contactRestraintWarnings(warnings, restraintWarnings = []) {
  const combined = new Set();
  for (const source of [warnings, restraintWarnings]) {
    for (const entry of Array.isArray(source) ? source : []) {
      const text = String(entry ?? '').trim();
      if (text.includes(CONTACT_OPEN_PHRASE)) combined.add(text);
    }
  }
  return [...combined];
}

/**
 * Prepare every configured connection pair of a saved assembly result with
 * scalar metrics, preload retention, and cues. Pure record projection.
 * @param {{assembly: Object|null, nameMap?: Map<number, string>, modelLoad?: number|null}} input
 * @returns {Array<Object>} prepared pair records (contact metrics on contact pairs)
 */
export function resultConnectionPairs({ assembly, nameMap = new Map(), modelLoad = null }) {
  const contacts = new Map();
  for (const record of assembly?.contact_pairs ?? []) {
    if (record && typeof record === 'object') contacts.set(pairKey(record), record);
  }
  const preloads = new Map();
  for (const record of assembly?.preload_contact_pairs ?? []) {
    if (record && typeof record === 'object') preloads.set(pairKey(record), record);
  }
  const fastenersByPair = new Map();
  for (const record of assembly?.fasteners ?? []) {
    if (!record || typeof record !== 'object' || !record.pair_key) continue;
    const list = fastenersByPair.get(record.pair_key) ?? [];
    list.push(record);
    fastenersByPair.set(record.pair_key, list);
  }
  return (assembly?.connections ?? []).filter((conn) => conn && typeof conn === 'object').map((conn) => {
    const key = pairKey(conn);
    const contact = contacts.get(key) ?? null;
    const preload = preloads.get(key) ?? null;
    const fasteners = fastenersByPair.get(key) ?? [];
    const behavior = conn.behavior === 'contact' ? 'contact' : 'bonded';
    const metrics = contact ? pairContactMetrics(contact, { modelLoad }) : null;
    const retention =
      metrics && preload ? preloadRetention(preload, metrics.integratedNormalN, { modelLoad }) : null;
    const a = conn.primaryFaceRef?.instance_id;
    const b = conn.secondaryFaceRef?.instance_id;
    const jointKey =
      Number.isInteger(a) && Number.isInteger(b) ? `${a}->${b}` : null;
    const pair = {
      key,
      conn,
      behavior,
      contact,
      preload,
      fasteners,
      metrics,
      retention,
      cues: [],
      label: connectionPairLabel(conn, nameMap),
      primaryInstanceId: a ?? null,
      secondaryInstanceId: b ?? null,
      primaryFaceId: conn.primaryFaceRef?.face_id ?? null,
      secondaryFaceId: conn.secondaryFaceRef?.face_id ?? null,
      jointKey,
    };
    pair.cues = pairCues(pair);
    return pair;
  });
}

/**
 * Aggregate one group of prepared pairs:
 * - `netForceN`: vector resultant of saved contact force vectors and bonded
 *   joint traction estimates. Every saved force vector acts on its pair's
 *   secondary instance, so a resultant is only physical when the group's
 *   force-bearing pairs share one target instance (summed directly) or join
 *   one unordered body pair (oriented onto the first target by Newton's third
 *   law). A custom group spanning multiple unrelated body pairs gets null:
 *   force vectors on different bodies are never summed. `netForceTargetInstanceId`
 *   records the instance the resultant acts on;
 * - `totalClampingN`: Σ max(0, −integrated_normal_force_n) over contact pairs,
 *   unavailable (null) when any included scalar normal force is missing —
 *   vector magnitudes are never substituted, and completeness is required so
 *   a known-subset sum never poses as a whole-group value;
 * - `jointEstimates`: saved joint traction records once per directed bonded
 *   body pair (A→B and B→A are distinct estimates).
 * @param {Array<Object>} pairs prepared pairs in one group
 * @param {Map<string, Object>} joints directed `a->b` key → joint traction estimate
 */
function aggregateGroup(pairs, joints) {
  const contactPairs = pairs.filter((p) => p.behavior === 'contact');
  const bondedPairs = pairs.filter((p) => p.behavior === 'bonded');
  const aggregate = {
    contactCount: contactPairs.length,
    bondedCount: bondedPairs.length,
    engagedCount: contactPairs.filter((p) => p.metrics?.engaged === true).length,
    openCount: contactPairs.filter((p) => p.metrics?.engaged === false).length,
    netForceTargetInstanceId: null,
  };
  let clamping = 0;
  let clampingAvailable = contactPairs.length > 0;
  const pairClampings = [];
  const pairPressures = [];
  for (const pair of contactPairs) {
    if (pair.metrics?.pressureMpa != null) pairPressures.push(pair.metrics.pressureMpa);
    if (pair.metrics?.integratedNormalN == null) {
      clampingAvailable = false;
      continue;
    }
    const clampN = Math.max(0, -pair.metrics.integratedNormalN);
    clamping += clampN;
    pairClampings.push(clampN);
  }
  pairClampings.sort((a, b) => a - b);
  aggregate.totalClampingN = clampingAvailable ? clamping : null;
  aggregate.maxPairClampingN = pairClampings.length ? pairClampings[pairClampings.length - 1] : null;
  aggregate.typicalPairClampingN = pairClampings.length
    ? pairClampings[Math.floor(pairClampings.length / 2)]
    : null;
  aggregate.maxPairPressureMpa = pairPressures.length ? Math.max(...pairPressures) : null;

  aggregate.jointEstimates = [];
  const seenJointDirections = new Set();
  for (const pair of bondedPairs) {
    if (!pair.jointKey || seenJointDirections.has(pair.jointKey)) continue;
    seenJointDirections.add(pair.jointKey);
    const joint = joints.get(pair.jointKey);
    if (joint) aggregate.jointEstimates.push(joint);
  }

  // Every saved force vector acts on its pair's (or joint's) secondary
  // instance. Collect {vector, target, bodyPair} contributions first.
  const bodyPairKeyOf = (a, b) =>
    Number.isInteger(a) && Number.isInteger(b) ? `${Math.min(a, b)}:${Math.max(a, b)}` : null;
  const contributions = [];
  for (const pair of contactPairs) {
    for (const vector of [
      pair.contact?.normal_force_on_secondary_n,
      pair.contact?.shear_force_on_secondary_n,
    ]) {
      const v = vector3OrNull(vector);
      if (!v) continue;
      contributions.push({
        vector: v,
        target: pair.secondaryInstanceId,
        bodyPair: bodyPairKeyOf(pair.primaryInstanceId, pair.secondaryInstanceId),
      });
    }
  }
  for (const joint of aggregate.jointEstimates) {
    const v = vector3OrNull(joint.force_on_secondary_n);
    if (!v) continue;
    contributions.push({
      vector: v,
      target: joint.secondary_instance,
      bodyPair: bodyPairKeyOf(joint.primary_instance, joint.secondary_instance),
    });
  }
  const net = [0, 0, 0];
  if (
    contributions.length &&
    contributions.every(({ target }) => Number.isInteger(target))
  ) {
    const targets = new Set(contributions.map(({ target }) => target));
    const bodyPairs = new Set(contributions.map(({ bodyPair }) => bodyPair));
    if (targets.size === 1) {
      // All force-bearing pairs load the same instance: sum directly.
      for (const { vector } of contributions) {
        for (let i = 0; i < 3; i += 1) net[i] += vector[i];
      }
      aggregate.netForceTargetInstanceId = contributions[0].target;
    } else if (bodyPairs.size === 1 && [...bodyPairs][0] != null) {
      // Every force-bearing pair joins the same unordered body pair {A, B}:
      // orient all forces onto one consistent target instance, negating the
      // forces whose secondary is the other body (Newton's third law).
      const target = contributions[0].target;
      for (const contribution of contributions) {
        const sign = contribution.target === target ? 1 : -1;
        for (let i = 0; i < 3; i += 1) net[i] += sign * contribution.vector[i];
      }
      aggregate.netForceTargetInstanceId = target;
    }
    // A group spanning multiple unrelated body pairs leaves netForceN null:
    // summing force vectors acting on different bodies is unphysical.
  }
  aggregate.netForceN = aggregate.netForceTargetInstanceId != null
    ? { vector: net, magnitude: Math.hypot(net[0], net[1], net[2]) }
    : null;

  // Face-pair order never follows joint traction estimates: contact pairs lead
  // by compression clamping (unavailable values last), bonded pairs follow in
  // their saved setup order.
  aggregate.pairs = contactPairs
    .slice()
    .sort((a, b) => (b.metrics?.clampingN ?? -1) - (a.metrics?.clampingN ?? -1))
    .concat(bondedPairs);
  return aggregate;
}

const pairEndpointIds = (record) => {
  const src = record?.contact ?? record?.conn ?? record;
  const primaryInstanceId = Number.isInteger(record?.primaryInstanceId)
    ? record.primaryInstanceId
    : (Number.isInteger(src?.primaryFaceRef?.instance_id) ? src.primaryFaceRef.instance_id : null);
  const secondaryInstanceId = Number.isInteger(record?.secondaryInstanceId)
    ? record.secondaryInstanceId
    : (Number.isInteger(src?.secondaryFaceRef?.instance_id) ? src.secondaryFaceRef.instance_id : null);
  const primaryFaceId = Number.isInteger(record?.primaryFaceId)
    ? record.primaryFaceId
    : (Number.isInteger(src?.primaryFaceRef?.face_id) ? src.primaryFaceRef.face_id : null);
  const secondaryFaceId = Number.isInteger(record?.secondaryFaceId)
    ? record.secondaryFaceId
    : (Number.isInteger(src?.secondaryFaceRef?.face_id) ? src.secondaryFaceRef.face_id : null);
  return { primaryInstanceId, secondaryInstanceId, primaryFaceId, secondaryFaceId };
};

/**
 * Express a saved contact/joint force vector (which acts on the pair's secondary
 * body) on one identifiable body of that pair. Returns null when the vector is
 * missing or `targetInstanceId` is not an identifiable body in the pair.
 *
 * @param {Object|null} pair contact record or prepared pair
 * @param {Array<number>|null} vector 3-vector acting on the pair's secondary body
 * @param {number|null} targetInstanceId identifiable target body instance ID
 * @returns {{vector: [number, number, number], targetInstanceId: number, negated: boolean}|null}
 */
export function orientForceVectorOnBody(pair, vector, targetInstanceId) {
  const v = vector3OrNull(vector);
  if (!v || !Number.isInteger(targetInstanceId)) return null;
  const { primaryInstanceId, secondaryInstanceId } = pairEndpointIds(pair);
  if (targetInstanceId === secondaryInstanceId) {
    return { vector: [v[0], v[1], v[2]], targetInstanceId, negated: false };
  }
  if (targetInstanceId === primaryInstanceId) {
    return {
      vector: v.map((c) => (c === 0 ? 0 : -c)),
      targetInstanceId,
      negated: true,
    };
  }
  return null;
}

/**
 * Compare saved contact evidence for the same unordered pair across two runs.
 * Directional force vectors are aligned onto one identifiable common body first
 * (by Newton's third law if roles reversed; null if no common body can be
 * identified). The signed normal scalar (`integrated_normal_force_n`, negative
 * compression / positive tension) and unavailable scalar evidence (`null` /
 * `scalars_available: false`) are preserved verbatim without flipping or
 * vector-magnitude substitution.
 *
 * @param {Object|null} baselinePair baseline contact record or prepared pair
 * @param {Object|null} variantPair variant contact record or prepared pair
 * @param {{targetInstanceId?: number|null, nameMap?: Map<number, string>}} [options]
 */
export function compareContactPairEvidence(
  baselinePair,
  variantPair,
  { targetInstanceId = null, nameMap = new Map() } = {},
) {
  if (!baselinePair || !variantPair) return null;
  const bContact = baselinePair.contact ?? baselinePair;
  const vContact = variantPair.contact ?? variantPair;
  const bEp = pairEndpointIds(baselinePair);
  const vEp = pairEndpointIds(variantPair);

  const bBodies = new Set([bEp.primaryInstanceId, bEp.secondaryInstanceId].filter(Number.isInteger));
  const vBodies = new Set([vEp.primaryInstanceId, vEp.secondaryInstanceId].filter(Number.isInteger));

  let commonBodyId = null;
  if (Number.isInteger(targetInstanceId) && bBodies.has(targetInstanceId) && vBodies.has(targetInstanceId)) {
    commonBodyId = targetInstanceId;
  } else if (Number.isInteger(bEp.secondaryInstanceId) && vBodies.has(bEp.secondaryInstanceId)) {
    commonBodyId = bEp.secondaryInstanceId;
  } else if (Number.isInteger(bEp.primaryInstanceId) && vBodies.has(bEp.primaryInstanceId)) {
    commonBodyId = bEp.primaryInstanceId;
  }

  const roleReversed = Boolean(
    bEp.primaryFaceId != null &&
    vEp.primaryFaceId != null &&
    (bEp.primaryFaceId !== vEp.primaryFaceId || bEp.primaryInstanceId !== vEp.primaryInstanceId),
  );

  const bMetrics = pairContactMetrics(bContact);
  const vMetrics = pairContactMetrics(vContact);
  const bNormalOnCommon = orientForceVectorOnBody(bContact, bContact?.normal_force_on_secondary_n, commonBodyId);
  const vNormalOnCommon = orientForceVectorOnBody(vContact, vContact?.normal_force_on_secondary_n, commonBodyId);
  const bShearOnCommon = orientForceVectorOnBody(bContact, bContact?.shear_force_on_secondary_n, commonBodyId);
  const vShearOnCommon = orientForceVectorOnBody(vContact, vContact?.shear_force_on_secondary_n, commonBodyId);

  const diffVec = (a, b) => (a && b ? [b[0] - a[0], b[1] - a[1], b[2] - a[2]] : null);
  const normalVecDelta = diffVec(bNormalOnCommon?.vector, vNormalOnCommon?.vector);
  const shearVecDelta = diffVec(bShearOnCommon?.vector, vShearOnCommon?.vector);
  const normOf = (vec) => (vec ? Math.hypot(vec[0], vec[1], vec[2]) : null);

  const key = bContact?.pair_key ?? vContact?.pair_key ?? pairKey(bContact);
  const commonBodyName = commonBodyId != null ? (nameMap.get(commonBodyId) ?? `Body ${commonBodyId}`) : null;

  return {
    key,
    roleReversed,
    commonBodyId,
    commonBodyName,
    baseline: {
      ...bEp,
      integratedNormalN: bMetrics?.integratedNormalN ?? null,
      integratedShearN: bMetrics?.integratedShearN ?? null,
      areaMm2: bMetrics?.areaMm2 ?? null,
      scalarsAvailable: bContact?.scalars_available !== false && bMetrics?.integratedNormalN != null,
      normalForceOnCommonN: bNormalOnCommon?.vector ?? null,
      shearForceOnCommonN: bShearOnCommon?.vector ?? null,
      vectorNegated: Boolean(bNormalOnCommon?.negated || bShearOnCommon?.negated),
    },
    variant: {
      ...vEp,
      integratedNormalN: vMetrics?.integratedNormalN ?? null,
      integratedShearN: vMetrics?.integratedShearN ?? null,
      areaMm2: vMetrics?.areaMm2 ?? null,
      scalarsAvailable: vContact?.scalars_available !== false && vMetrics?.integratedNormalN != null,
      normalForceOnCommonN: vNormalOnCommon?.vector ?? null,
      shearForceOnCommonN: vShearOnCommon?.vector ?? null,
      vectorNegated: Boolean(vNormalOnCommon?.negated || vShearOnCommon?.negated),
    },
    delta: {
      integratedNormalN:
        bMetrics?.integratedNormalN != null && vMetrics?.integratedNormalN != null
          ? vMetrics.integratedNormalN - bMetrics.integratedNormalN
          : null,
      integratedShearN:
        bMetrics?.integratedShearN != null && vMetrics?.integratedShearN != null
          ? vMetrics.integratedShearN - bMetrics.integratedShearN
          : null,
      areaMm2:
        bMetrics?.areaMm2 != null && vMetrics?.areaMm2 != null
          ? vMetrics.areaMm2 - bMetrics.areaMm2
          : null,
      normalVectorN: normalVecDelta,
      shearVectorN: shearVecDelta,
      normalVectorDiffNormN: normOf(normalVecDelta),
      shearVectorDiffNormN: normOf(shearVecDelta),
    },
  };
}

/**
 * Group prepared pairs by the run's saved connection organization (or part
 * pairs for older runs) with group-level aggregates.
 * @param {{assembly: Object|null, connectionOrganization?: Object|null,
 *   nameMap?: Map<number, string>, modelLoad?: number|null}} input
 * @returns {{groups: Array<Object>, allPairs: Array<Object>}}
 */
export function groupResultConnections({
  assembly,
  connectionOrganization = null,
  nameMap = new Map(),
  modelLoad = null,
}) {
  const allPairs = resultConnectionPairs({ assembly, nameMap, modelLoad });
  const pairByKey = new Map(allPairs.map((pair) => [pair.key, pair]));
  const joints = new Map();
  for (const joint of assembly?.joint_traction_estimates ?? []) {
    const a = joint?.primary_instance;
    const b = joint?.secondary_instance;
    if (!Number.isInteger(a) || !Number.isInteger(b)) continue;
    joints.set(`${a}->${b}`, joint);
  }
  const partLabel = (id) =>
    Number.isInteger(id) && nameMap.has(id) ? partName(nameMap.get(id)) : `Body ${id}`;

  const groups = [];
  const placed = new Set();
  const savedOrg = Array.isArray(connectionOrganization?.groups)
    ? connectionOrganization.groups
    : [];
  for (const org of savedOrg) {
    const pairs = (org.pair_keys ?? []).map((key) => pairByKey.get(key)).filter(Boolean);
    if (!pairs.length) continue;
    for (const pair of pairs) placed.add(pair.key);
    groups.push({ id: org.id, name: org.name || 'Connection group', color: org.color, pairs });
  }
  const fallback = new Map();
  let fallbackIndex = savedOrg.length;
  for (const pair of allPairs) {
    if (placed.has(pair.key)) continue;
    const a = partLabel(pair.primaryInstanceId);
    const b = partLabel(pair.secondaryInstanceId);
    const bucketKey = `${[a, b].sort().join(' ↔ ')} · ${pair.behavior}`;
    if (!fallback.has(bucketKey)) {
      fallback.set(bucketKey, {
        id: `res-grp-${fallbackIndex + 1}`,
        name: [a, b].sort().join(' ↔ '),
        color: CONNECTION_GROUP_COLORS[fallbackIndex % CONNECTION_GROUP_COLORS.length],
        pairs: [],
      });
      fallbackIndex += 1;
    }
    fallback.get(bucketKey).pairs.push(pair);
  }
  groups.push(...fallback.values());

  for (const group of groups) Object.assign(group, aggregateGroup(group.pairs, joints));
  groups.sort((a, b) =>
    ((b.totalClampingN ?? -1) - (a.totalClampingN ?? -1)) ||
    ((b.netForceN?.magnitude ?? 0) - (a.netForceN?.magnitude ?? 0)));
  return { groups, allPairs };
}

/**
 * Lean joint-health record for the Summary drawer. Values are measured
 * features of the saved result; unavailable metrics stay null. Extremum
 * records carry `coverage` ({available, eligible} pair counts) so a
 * known-subset maximum never reads as a whole-run maximum.
 * @param {{assembly: Object|null, connectionOrganization?: Object|null,
 *   nameMap?: Map<number, string>, modelLoad?: number|null,
 *   warnings?: Array<string>, restraintWarnings?: Array<string>}} input
 */
export function jointHealthSummary(input) {
  const { assembly, warnings = [], restraintWarnings = [] } = input ?? {};
  if (!assembly?.connections?.length) return null;
  const { allPairs } = groupResultConnections(input);
  const contactPairs = allPairs.filter((pair) => pair.behavior === 'contact');
  const withEngagement = contactPairs.filter((p) => p.metrics?.engagementFraction != null);
  const lowestEngagement = withEngagement.length
    ? withEngagement.reduce((worst, pair) =>
        pair.metrics.engagementFraction < worst.metrics.engagementFraction ? pair : worst)
    : null;
  const withPressure = contactPairs.filter((p) => p.metrics?.pressureMpa != null);
  const highestPressure = withPressure.length
    ? withPressure.reduce((worst, pair) =>
        pair.metrics.pressureMpa > worst.metrics.pressureMpa ? pair : worst)
    : null;
  const frictionalPairs = contactPairs.filter((p) => p.metrics?.frictionMu > 0);
  const withFriction = contactPairs.filter((p) => p.metrics?.frictionDemandFraction != null);
  const highestFriction = withFriction.length
    ? withFriction.reduce((worst, pair) =>
        pair.metrics.frictionDemandFraction > worst.metrics.frictionDemandFraction
          ? pair
          : worst)
    : null;
  const preloadedPairs = contactPairs.filter((pair) => {
    const preloadN = finiteOrNull(pair.preload?.integrated_normal_force_n);
    return preloadN != null && pair.metrics?.noiseFloorN != null &&
      preloadN < -pair.metrics.noiseFloorN;
  });
  const retentions = contactPairs
    .filter((pair) => pair.retention != null)
    .map((pair) => pair.retention.retentionFraction)
    .slice()
    .sort((a, b) => a - b);
  return {
    totalPairs: allPairs.length,
    bondedPairs: allPairs.length - contactPairs.length,
    contactPairs: contactPairs.length,
    engagedPairs: contactPairs.filter((p) => p.metrics?.engaged === true).length,
    openPairs: contactPairs.filter((p) => p.metrics?.engaged === false).length,
    lowestEngagement: lowestEngagement
      ? {
          fraction: lowestEngagement.metrics.engagementFraction,
          pairKey: lowestEngagement.key,
          label: lowestEngagement.label,
          coverage: { available: withEngagement.length, eligible: contactPairs.length },
        }
      : null,
    highestPressure: highestPressure
      ? {
          pressureMpa: highestPressure.metrics.pressureMpa,
          pairKey: highestPressure.key,
          label: highestPressure.label,
          coverage: { available: withPressure.length, eligible: contactPairs.length },
        }
      : null,
    highestFrictionDemand: highestFriction
      ? {
          fraction: highestFriction.metrics.frictionDemandFraction,
          pairKey: highestFriction.key,
          label: highestFriction.label,
          coverage: { available: withFriction.length, eligible: frictionalPairs.length },
        }
      : null,
    preload: retentions.length
      ? {
          count: retentions.length,
          eligible: preloadedPairs.length,
          unloading: retentions.filter((fraction) => fraction < 1 - 1e-9).length,
          growth: retentions.filter((fraction) => fraction > 1 + 1e-9).length,
          typical: retentions[Math.floor(retentions.length / 2)],
          min: retentions[0],
        }
      : null,
    contactRestraintWarnings: contactRestraintWarnings(warnings, restraintWarnings),
  };
}

/**
 * One factual connection line for the run receipt sub-bar, or null without
 * configured connections. Example:
 * "Connections · 6 pairs · 5/6 engaged · 1 open · 2 attention cues".
 * @param {{assembly: Object|null, modelLoad?: number|null,
 *   warnings?: Array<string>, restraintWarnings?: Array<string>}} input
 * @returns {string|null}
 */
export function connectionSummaryLine(input) {
  const { assembly, modelLoad = null, warnings = [], restraintWarnings = [] } = input ?? {};
  if (!assembly?.connections?.length) return null;
  const pairs = resultConnectionPairs({ assembly, modelLoad });
  const contactPairs = pairs.filter((pair) => pair.behavior === 'contact');
  const engaged = contactPairs.filter((pair) => pair.metrics?.engaged === true).length;
  const open = contactPairs.filter((pair) => pair.metrics?.engaged === false).length;
  const parts = [`${pairs.length} ${pairs.length === 1 ? 'pair' : 'pairs'}`];
  if (contactPairs.length) parts.push(`${engaged}/${contactPairs.length} engaged`);
  if (open) parts.push(`${open} open`);
  const attention = connectionAttentionSummary({
    assembly,
    modelLoad,
    warnings,
    restraintWarnings,
  });
  if (attention.count)
    parts.push(`${attention.count} attention cue${attention.count === 1 ? '' : 's'}`);
  return `Connections · ${parts.join(' · ')}`;
}

/**
 * Factual attention counts for the Connections rail badge. `count` is the
 * number of unique pairs carrying at least one cue plus each saved
 * contact-restraint warning; the breakdown lists every cue category and the
 * saved warning count. Merely-highest pressure/clamping pairs are NOT
 * attention. Purely descriptive — no verdict colors or safety meaning.
 * @param {{assembly: Object|null, modelLoad?: number|null,
 *   warnings?: Array<string>, restraintWarnings?: Array<string>}} input
 */
export function connectionAttentionSummary({
  assembly,
  modelLoad = null,
  warnings = [],
  restraintWarnings = [],
}) {
  const empty = {
    count: 0,
    pairCueCount: 0,
    openCount: 0,
    lowEngagementCount: 0,
    highFrictionCount: 0,
    preloadLossCount: 0,
    contactWarningCount: 0,
    cues: [],
  };
  if (!assembly?.connections?.length) return empty;
  const pairs = resultConnectionPairs({ assembly, modelLoad });
  const openCount = pairs.filter((p) => p.cues.includes('open')).length;
  const lowEngagementCount = pairs.filter((p) => p.cues.includes('low-engagement')).length;
  const highFrictionCount = pairs.filter((p) => p.cues.includes('high-friction')).length;
  const preloadLossCount = pairs.filter((p) => p.cues.includes('preload-loss')).length;
  const pairCueCount = pairs.filter((p) => p.cues.length).length;
  const contactWarningCount = contactRestraintWarnings(warnings, restraintWarnings).length;
  const counts = {
    open: openCount,
    'low-engagement': lowEngagementCount,
    'high-friction': highFrictionCount,
    'preload-loss': preloadLossCount,
  };
  const cues = Object.entries(CONNECTION_CUE_LABELS)
    .map(([key, label]) => ({ key, label, count: counts[key] }))
    .filter((cue) => cue.count > 0);
  if (contactWarningCount)
    cues.push({ key: 'contact-warnings', label: 'saved contact-restraint warnings', count: contactWarningCount });
  return {
    count: pairCueCount + contactWarningCount,
    pairCueCount,
    openCount,
    lowEngagementCount,
    highFrictionCount,
    preloadLossCount,
    contactWarningCount,
    cues,
  };
}

/**
 * Per-pair overlay values for one mode. Positions select discrete samples from
 * the active palette so each bin has a distinct color; exact values stay on
 * `value`. Pairs without a computable value carry value/position null (neutral
 * unavailable color) — below-floor normal force or frictionless pairs are never
 * colored as zero friction demand.
 * @param {'engagement'|'friction'|'pressure'} mode
 * @param {Array<Object>} allPairs prepared pairs from resultConnectionPairs
 * @returns {Array<{pairKey: string, faceIds: number[], value: number|null,
 *   position: number|null, state: string|null, label: string}>}
 */
export function connectionOverlayPatches(mode, allPairs) {
  if (!CONNECTION_OVERLAY_MODES.includes(mode)) return [];
  const contactPairs = allPairs.filter((pair) => pair.behavior === 'contact');
  const pressures =
    mode === 'pressure'
      ? contactPairs.map((pair) => pair.metrics?.pressureMpa).filter((value) => value != null)
      : [];
  const maxPressure = pressures.length ? Math.max(...pressures) : null;
  const minPressure = pressures.length ? Math.min(...pressures) : null;
  // Friction colors are normalized against max(1, highest demand) so
  // values above the 100% Coulomb limit stay distinguishable on the ramp.
  const demands =
    mode === 'friction'
      ? contactPairs.map((pair) => pair.metrics?.frictionDemandFraction).filter((value) => value != null)
      : [];
  const frictionDenom = demands.length ? Math.max(1, ...demands) : 1;
  return contactPairs
    .map((pair) => {
      const metrics = pair.metrics;
      let value = null;
      let position = null;
      let state = null;
      if (mode === 'engagement') {
        state = engagementState(metrics);
        value = metrics?.engagementFraction ?? null;
        position = value != null ? quantizePosition(value) : null;
      } else if (mode === 'friction') {
        value = metrics?.frictionDemandFraction ?? null;
        position =
          value != null && frictionDenom > 0
            ? quantizePosition(Math.min(value / frictionDenom, 1))
            : null;
      } else {
        value = metrics?.pressureMpa ?? null;
        if (value == null) {
          position = null;
        } else if (maxPressure > minPressure) {
          // Positions span this run's pair minimum..maximum so drawn colors
          // match the legend, including negative (tensile) values.
          position = quantizePosition((value - minPressure) / (maxPressure - minPressure));
        } else {
          // Constant range: every shown patch is the run's extreme.
          position = quantizePosition(1);
        }
      }
      return {
        pairKey: pair.key,
        faceIds: pair.secondaryFaceId != null ? [pair.secondaryFaceId] : [],
        value,
        position,
        state,
        label: pair.label,
      };
    })
    .filter((patch) => patch.faceIds.length);
}

/**
 * Scope overlay patches to the loaded/visible result geometry:
 * - scoped/section views are omitted entirely (face presence cannot be
 *   verified there);
 * - pairs whose secondary patch face belongs to a hidden material are dropped;
 * - with a focused body, only pairs touching that body remain.
 * Returns the filtered patch list; never mutates the inputs.
 * @param {Array<Object>} patches patches from connectionOverlayPatches
 * @param {Array<Object>} allPairs prepared pairs (pair lookup by key)
 * @param {{focusedInstance?: number|null, focusedInstances?: number[], hiddenMaterials?: Array<string>,
 *   materialByInstance?: Map<number, string>, scoped?: boolean}} view
 * @returns {Array<Object>}
 */
export function scopeConnectionOverlayPatches(
  patches,
  allPairs,
  { focusedInstance = null, focusedInstances = [], hiddenMaterials = [], hiddenBodyIds = [],
    materialByInstance = new Map(), scoped = false } = {},
) {
  if (scoped) return [];
  const hidden = new Set((Array.isArray(hiddenMaterials) ? hiddenMaterials : []).filter(Boolean));
  const hiddenBodies = new Set(hiddenBodyIds);
  const focused = new Set([
    ...(Array.isArray(focusedInstances) ? focusedInstances : []),
    ...(Number.isInteger(focusedInstance) ? [focusedInstance] : []),
  ]);
  const pairByKey = new Map(allPairs.map((pair) => [pair.key, pair]));
  return patches.filter((patch) => {
    const pair = pairByKey.get(patch.pairKey);
    if (!pair) return false;
    if (hiddenBodies.has(pair.secondaryInstanceId) || hidden.has(materialByInstance.get(pair.secondaryInstanceId))) return false;
    if (focused.size === 1) {
      if (!focused.has(pair.primaryInstanceId) && !focused.has(pair.secondaryInstanceId))
        return false;
    } else if (focused.size > 1) {
      if (!focused.has(pair.primaryInstanceId) || !focused.has(pair.secondaryInstanceId))
        return false;
    }
    return true;
  });
}

/**
 * Ghost every assembly face except the secondary contact faces carrying
 * patches, so surrounding geometry recedes around the connection patches.
 * @param {Array<Object>} allPairs prepared pairs
 * @param {Record<string, number[]>|null} assemblyFaceIds instance id → face ids
 * @returns {number[]}
 */
export function connectionOverlayGhostFaceIds(allPairs, assemblyFaceIds) {
  if (!assemblyFaceIds || typeof assemblyFaceIds !== 'object') return [];
  const patchFaces = new Set(
    allPairs
      .filter((pair) => pair.behavior === 'contact' && pair.secondaryFaceId != null)
      .map((pair) => pair.secondaryFaceId),
  );
  const ghosts = [];
  for (const faces of Object.values(assemblyFaceIds)) {
    for (const faceId of Array.isArray(faces) ? faces : []) {
      if (!patchFaces.has(faceId)) ghosts.push(faceId);
    }
  }
  return ghosts;
}

function discreteOverlayBins(min, max, format) {
  return Array.from({ length: OVERLAY_COLOR_BINS }, (_, index) => {
    const lo = min + ((max - min) * index) / OVERLAY_COLOR_BINS;
    const hi = min + ((max - min) * (index + 1)) / OVERLAY_COLOR_BINS;
    return {
      position: index / (OVERLAY_COLOR_BINS - 1),
      min: lo,
      max: hi,
      label: `${format(lo)}–${format(hi)}`,
    };
  });
}

/**
 * Legend record for the active overlay mode. Bin swatches are sampled from the
 * active palette by the presentation layer; the friction legend marks the 100%
 * Coulomb-limit reference and reports how many pairs exceed it.
 * @param {'engagement'|'friction'|'pressure'} mode
 * @param {Array<Object>} allPairs prepared pairs
 */
export function connectionOverlayLegend(mode, allPairs) {
  if (mode === 'engagement')
    return {
      kind: 'bins',
      bins: discreteOverlayBins(0, 1, (value) => `${formatNumber(100 * value, 0)}%`),
      labels: ['0%', '100%'],
      limit: null,
      unavailable: 'no area saved',
      note: `Open = 0%; Partial <${Math.round(T.fullEngagementFraction * 100)}%; Engaged ≥${Math.round(T.fullEngagementFraction * 100)}%. Discrete palette bins show measured engagement.`,
    };
  if (mode === 'friction') {
    const values = allPairs
      .filter((pair) => pair.behavior === 'contact')
      .map((pair) => pair.metrics?.frictionDemandFraction)
      .filter((value) => value != null);
    if (!values.length)
      return {
        kind: 'unavailable',
        unavailable: 'unavailable or below noise floor',
        note: 'integrated shear ÷ (μ × |normal|), patch average',
      };
    const maxDemand = Math.max(...values);
    const scaleMax = Math.max(1, maxDemand);
    const aboveCount = values.filter(
      (value) => value > T.highFrictionDemandFraction,
    ).length;
    return {
      kind: 'bins',
      bins: discreteOverlayBins(0, scaleMax, (value) => `${formatNumber(100 * value, 0)}%`),
      labels: ['0%', maxDemand > 1 ? `${formatNumber(100 * maxDemand, 0)}%` : '100%'],
      limit: {
        position: 1 / scaleMax,
        label: 'Coulomb limit (100%)',
        aboveCount,
        note: aboveCount
          ? `${aboveCount} ${aboveCount === 1 ? 'pair' : 'pairs'} report above the 100% Coulomb limit`
          : 'no pairs exceed the 100% Coulomb limit',
      },
      unavailable: 'unavailable or below noise floor',
      note: 'discrete palette bins; integrated shear ÷ (μ × |normal|), patch average',
    };
  }
  if (mode === 'pressure') {
    const values = allPairs
      .filter((pair) => pair.behavior === 'contact')
      .map((pair) => pair.metrics?.pressureMpa)
      .filter((value) => value != null);
    if (!values.length)
      return {
        kind: 'unavailable',
        unavailable: 'unavailable (no scalar force or no area)',
        note: 'patch average; colors are relative to the highest pair in this run',
      };
    const min = Math.min(...values);
    const max = Math.max(...values);
    return {
      kind: 'bins',
      bins: discreteOverlayBins(min, max, (value) => `${formatNumber(value, 2)} MPa`),
      labels: [`${formatNumber(min, 2)} MPa`, `${formatNumber(max, 2)} MPa`],
      limit: null,
      unavailable: 'unavailable (no scalar force or no area)',
      note: 'discrete palette bins; patch-average colors span this run\'s minimum to maximum pair value',
    };
  }
  return null;
}

/**
 * Quantize a color-map position to a fixed number of discrete palette bins.
 * Numeric values stay exact; only the sampled color position changes.
 * @param {number} position normalized 0..1
 * @param {number} [bins] bin count (≥2)
 * @returns {number} quantized position in [0, 1]
 */
export function quantizePosition(position, bins = OVERLAY_COLOR_BINS) {
  const count = Number.isInteger(bins) && bins >= 2 ? bins : OVERLAY_COLOR_BINS;
  const t = Number.isFinite(position) ? Math.min(1, Math.max(0, position)) : 0;
  return Math.min(count - 1, Math.floor(t * count)) / (count - 1);
}
