// Pure helpers for decoupling live run-status polling from /api/workspace
// catalog refreshes using /api/lifecycle diffs.

/**
 * Normalize /api/lifecycle `active_jobs` entries into sorted `{kind, id, state}`
 * records. Live process entries omit `state` and normalize to `"running"` so a
 * queued-to-running promotion produces a distinct state even when job IDs stay
 * the same.
 * @param {unknown} activeJobs
 * @returns {Array<{kind: string, id: string, state: string}>}
 */
export function normalizeLifecycleJobs(activeJobs) {
  if (!Array.isArray(activeJobs)) return [];
  const seen = new Map();
  for (const entry of activeJobs) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.id) continue;
    const kind = typeof entry.kind === 'string' && entry.kind ? entry.kind : 'runs';
    const state = entry.state === 'queued'
      ? 'queued'
      : (typeof entry.state === 'string' && entry.state ? entry.state : 'running');
    const key = `${kind}:${entry.id}:${state}`;
    if (!seen.has(key)) seen.set(key, { kind, id: entry.id, state });
  }
  return [...seen.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, job]) => job);
}

/**
 * Canonical string signature for a normalized /api/lifecycle job list.
 * @param {unknown} activeJobs
 * @returns {string}
 */
export function lifecycleJobsSignature(activeJobs) {
  return normalizeLifecycleJobs(activeJobs)
    .map(({ kind, id, state }) => `${kind}:${id}:${state}`)
    .join('|');
}

/**
 * Decide whether a /api/lifecycle snapshot signals that /api/workspace should
 * be refreshed.
 *
 * - On the first lifecycle check (`previousJobs === null`), compare against
 *   known workspace active jobs / tracked run so an already-loaded active run
 *   does not trigger a redundant catalog scan, while newly started/queued runs,
 *   promotions, or disappeared queued runs do.
 * - On subsequent checks, identical signatures short-circuit to `false`. When
 *   the signature changes, refresh unless the workspace already reflects the
 *   new snapshot and any disappearances from `previousJobs`.
 *
 * @param {{
 *   lifecycleJobs: Array<{kind: string, id: string, state: string}>,
 *   previousJobs: Array<{kind: string, id: string, state: string}> | null,
 *   workspaceJobs?: Array<{id?: string | null, kind?: string, state?: string}>,
 *   trackedRun?: {id?: string | null, kind?: string, state?: string} | null,
 *   geometryPolling?: boolean,
 * }} input
 * @returns {boolean}
 */
export function shouldRefreshWorkspaceForLifecycle({
  lifecycleJobs,
  previousJobs,
  workspaceJobs = [],
  trackedRun = null,
  geometryPolling = false,
}) {
  const current = normalizeLifecycleJobs(lifecycleJobs);
  const currentSig = current.map(({ kind, id, state }) => `${kind}:${id}:${state}`).join('|');
  const previous = previousJobs ? normalizeLifecycleJobs(previousJobs) : null;
  const previousSig = previous
    ? previous.map(({ kind, id, state }) => `${kind}:${id}:${state}`).join('|')
    : null;

  if (previousSig !== null && currentSig === previousSig) return false;

  const knownRuns = new Map();
  for (const job of workspaceJobs) {
    if (!job || typeof job.id !== 'string' || job.kind === 'study_job') continue;
    knownRuns.set(job.id, job.state === 'queued' ? 'queued' : 'running');
  }
  if (trackedRun && trackedRun.kind !== 'study_job' && typeof trackedRun.id === 'string') {
    if (trackedRun.state === 'queued' || trackedRun.state === 'running') {
      knownRuns.set(trackedRun.id, trackedRun.state);
    }
  }

  const currentRunIds = new Set();
  let currentHasStudyQueue = false;
  for (const job of current) {
    if (job.kind === 'runs') {
      currentRunIds.add(job.id);
      if (knownRuns.get(job.id) !== job.state) return true;
    } else if (job.kind === 'studies') {
      currentHasStudyQueue = true;
      if (!workspaceJobs.some((entry) => entry?.kind === 'study_job')) return true;
    } else if (job.kind === 'models') {
      if (!geometryPolling) return true;
    }
  }

  // Disk-queued runs always appear in /api/lifecycle; if one known to the
  // workspace vanished from lifecycle, it was cancelled or finished externally.
  for (const job of workspaceJobs) {
    if (!job || typeof job.id !== 'string') continue;
    if (job.kind === 'study_job') {
      if (!currentHasStudyQueue) return true;
    } else if (job.state === 'queued' && !currentRunIds.has(job.id)) {
      return true;
    }
  }

  // If a previously live lifecycle run or model import vanished, refresh if
  // the workspace still lists it as active.
  if (previous) {
    for (const prev of previous) {
      if (prev.kind === 'runs' && !currentRunIds.has(prev.id)) {
        if (workspaceJobs.some((job) => job?.kind !== 'study_job' && job?.id === prev.id)) {
          return true;
        }
      } else if (prev.kind === 'models' && !current.some((job) => job.kind === 'models' && job.id === prev.id)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Reconcile `trackedRun` when a /api/workspace catalog snapshot arrives.
 * Never overwrites an active concrete run (preserving fresher /status progress
 * and ensuring terminal state + completion notice are delivered before adopting
 * the next queued/promoted run).
 * @param {any} prev
 * @param {Array<any>} activeJobs
 * @param {any} firstActive
 */
export function resolveTrackedRunFromCatalog(prev, activeJobs, firstActive) {
  if (!prev) return firstActive ? { ...firstActive } : null;
  if (prev.kind === 'study_job') {
    if (firstActive && firstActive.kind !== 'study_job') return { ...firstActive };
    const active = activeJobs.find((job) => job.id === prev.id);
    return active ? { ...prev, ...active } : null;
  }
  const prevActive = prev.state === 'queued' || prev.state === 'running';
  if (!prevActive && firstActive && firstActive.id !== prev.id) {
    return { ...firstActive };
  }
  return prev;
}
