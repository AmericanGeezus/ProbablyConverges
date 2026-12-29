import { decodeExteriorField } from './result-field.js';

const MAX_CACHED_FIELDS = 8;
const FAILURE_RETRY_MS = 30_000;

function requestKey(request) {
  return JSON.stringify(request ?? {});
}

/**
 * Bounded field-value access for point probes. Geometry stays with its viewer;
 * this cache retains only the values needed to sample added probe fields.
 * Failed/unavailable fields are remembered briefly so dragging cannot hammer
 * the result endpoint.
 */
export function createProbeFieldSampler({ api, getViewer }) {
  const entries = new Map();
  const inflight = new Map();
  const runGenerations = new Map();
  let globalGeneration = 0;

  function keyFor(runId, fieldId, request) {
    return `${runId}\u0000${fieldId}\u0000${requestKey(request)}`;
  }

  function touch(key, entry) {
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > MAX_CACHED_FIELDS) entries.delete(entries.keys().next().value);
  }

  function seed(runId, fieldId, values, request = {}) {
    if (!runId || !fieldId) return;
    touch(keyFor(runId, fieldId, request), { values: Array.isArray(values) ? values : null, failedAt: 0 });
  }

  function clear(runId = null) {
    if (runId == null) {
      globalGeneration += 1;
      runGenerations.clear();
      entries.clear();
      inflight.clear();
      return;
    }
    runGenerations.set(runId, (runGenerations.get(runId) ?? 0) + 1);
    const prefix = `${runId}\u0000`;
    for (const key of entries.keys()) if (key.startsWith(prefix)) entries.delete(key);
    for (const key of inflight.keys()) if (key.startsWith(prefix)) inflight.delete(key);
  }

  async function loadEntry(runId, fieldId, request, key) {
    const pending = inflight.get(key);
    if (pending) return pending;
    const globalAtStart = globalGeneration;
    const runAtStart = runGenerations.get(runId) ?? 0;
    const promise = (async () => {
      try {
        const payload = await api.resultExterior(runId, fieldId, { includeGeometry: false, ...request });
        const decoded = decodeExteriorField(payload, fieldId);
        return { values: decoded.values, failedAt: 0 };
      } catch (error) {
        return { values: null, failedAt: Date.now(), error };
      }
    })();
    inflight.set(key, promise);
    let entry;
    try {
      entry = await promise;
    } finally {
      if (inflight.get(key) === promise) inflight.delete(key);
    }
    if (globalGeneration === globalAtStart && (runGenerations.get(runId) ?? 0) === runAtStart) {
      touch(key, entry);
    }
    return entry;
  }

  async function sample({ runId, fieldId, point, request = {}, activeFieldId = null, activeValue = null }) {
    if (!runId || !fieldId || !Array.isArray(point) || point.length !== 3) return null;
    if (fieldId === activeFieldId && Number.isFinite(activeValue)) return activeValue;
    const key = keyFor(runId, fieldId, request);
    let entry = entries.get(key);
    if (entry?.failedAt && Date.now() - entry.failedAt < FAILURE_RETRY_MS) {
      throw entry.error ?? new Error('Result field sampling failed');
    }
    if (!entry) {
      entry = await loadEntry(runId, fieldId, request, key);
    } else {
      touch(key, entry);
    }
    if (entry.failedAt) throw entry.error ?? new Error('Result field sampling failed');
    return getViewer(runId)?.sampleResultFieldAtPoint?.(point, entry.values) ?? null;
  }

  return { sample, seed, clear };
}
