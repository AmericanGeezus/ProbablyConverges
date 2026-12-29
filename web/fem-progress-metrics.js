import { formatDurationClock, formatDurationRange, formatDurationWords } from './number-format.js';

// Extrapolate a server-reported elapsed duration without relying on clock sync or solver output.
export function createRunClock(now = () => performance.now()) {
  let elapsed = null, sampledAt = 0;
  return {
    update(seconds) {
      if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return;
      elapsed = seconds;
      sampledAt = now();
    },
    text() {
      if (elapsed == null) return '—';
      return formatDurationWords(elapsed + Math.max(0, now() - sampledAt) / 1000);
    },
  };
}

export function femUsesIncrementalSolve(config) {
  return !!(config.large_deflection || config.plasticity || config.offset_load?.bearing);
}

export function isWag(progress) {
  const basis = progress?.eta_basis;
  if (!['first_increment', 'overall_pace', 'first_target'].includes(basis)) return false;
  if (basis === 'first_target') return true;
  if (Number.isInteger(progress?.attempt) && progress.attempt > 1) return true;
  const acceptedIncrements = (progress?.load_segments ?? []).filter((segment) => segment?.accepted).length;
  const timed = Number.isFinite(progress?.timed_iteration_count) ? progress.timed_iteration_count : 0;
  if (basis === 'first_increment') return timed < 6 && acceptedIncrements < 2;
  return acceptedIncrements < 2 || timed < 6;
}

export function activeStepKind(progress) {
  if (progress?.step_kind) return progress.step_kind;
  const kinds = Array.isArray(progress?.step_kinds) && progress.step_kinds.length === progress.step_count
    ? progress.step_kinds
    : progress?.step_count > 1 ? ['fit_preload', 'working'] : ['working'];
  const index = Number.isInteger(progress?.step_index) && progress.step_index > 0 ? progress.step_index - 1 : 0;
  return kinds[index] ?? 'working';
}

export function stepMeta(kind) {
  if (kind === 'screw_preload') {
    return {
      name: 'Screw preload',
      incrementLabel: 'Preload increment',
      targetLabel: 'Clamp force target',
      cardTargetLabel: 'Target · clamp force',
      unitPhrase: 'of clamp force',
      shortUnit: 'of clamp',
      fullPhrase: 'Full clamp force',
    };
  }
  if (kind === 'fastener_preload') {
    return {
      name: 'Fastener preload',
      incrementLabel: 'Preload increment',
      targetLabel: 'Fastener preload target',
      cardTargetLabel: 'Target · fastener preload',
      unitPhrase: 'of fastener preload',
      shortUnit: 'of preload',
      fullPhrase: 'Full fastener preload',
    };
  }
  if (kind === 'fit_preload') {
    return {
      name: 'Fit preload',
      incrementLabel: 'Preload increment',
      targetLabel: 'Fit preload target',
      cardTargetLabel: 'Target · fit preload',
      unitPhrase: 'of interference fit',
      shortUnit: 'of fit',
      fullPhrase: 'Full interference fit',
    };
  }
  if (kind === 'working') {
    return {
      name: 'Working load',
      incrementLabel: 'Load increment',
      targetLabel: 'Working load target',
      cardTargetLabel: 'Target · working load',
      unitPhrase: 'of configured load',
      shortUnit: 'of load',
      fullPhrase: 'Full configured load',
    };
  }
  return {
    name: 'Solve step',
    incrementLabel: 'Step increment',
    targetLabel: 'Step target',
    cardTargetLabel: 'Target · step',
    unitPhrase: 'of this step',
    shortUnit: 'of step',
    fullPhrase: 'Full step',
  };
}

export function stepAcceptedFraction(progress, step) {
  const stepCount = Number.isInteger(progress?.step_count) && progress.step_count > 0 ? progress.step_count : 1;
  const accepted = progress?.accepted_fraction;
  if (!Number.isFinite(accepted)) return 0;
  if (accepted >= 1 || step < (progress?.step_index ?? 1)) return 1;
  if (step > (progress?.step_index ?? 1)) return 0;
  return Math.max(0, Math.min(1, accepted * stepCount - (step - 1)));
}

export function stepRampBounds(progress) {
  const to = Number.isFinite(progress?.step_fraction) ? Math.max(0, Math.min(1, progress.step_fraction)) : null;
  if (to == null) return null;
  const stepCount = Number.isInteger(progress?.step_count) && progress.step_count > 0 ? progress.step_count : 1;
  const stepIndex = Number.isInteger(progress?.step_index) && progress.step_index > 0 ? progress.step_index : 1;
  const segments = Array.isArray(progress?.load_segments) ? progress.load_segments : [];
  const active = segments.find(
    (segment) =>
      segment.step === stepIndex &&
      segment.increment === progress.increment &&
      segment.attempt === progress.attempt,
  );
  let from = 0;
  if (active && Number.isFinite(active.start)) {
    from = Math.max(0, Math.min(1, active.start * stepCount - (stepIndex - 1)));
  } else {
    from = stepAcceptedFraction(progress, stepIndex);
  }
  if (from > to + 1e-6) from = 0;
  return { from: Math.min(from, to), to };
}

/** Put a within-step target on the same whole-run scale as the accepted progress bar. */
export function overallTargetFraction(progress) {
  const withinStep = progress?.step_fraction;
  if (!Number.isFinite(withinStep)) return null;
  const stepCount = Number.isInteger(progress?.step_count) && progress.step_count > 0
    ? progress.step_count
    : 1;
  const stepIndex = Number.isInteger(progress?.step_index) && progress.step_index > 0
    ? progress.step_index
    : 1;
  return Math.max(0, Math.min(1, (stepIndex - 1 + Math.max(0, withinStep)) / stepCount));
}

/** Fill gaps in the checkpoint forecast using the current run's reported work. */
export function withSolverForecast(progress, now = Date.now() / 1000) {
  const accepted = progress?.accepted_fraction;
  if (!Number.isFinite(accepted) || accepted < 0 || accepted >= 1 ||
      progress.solver_total_seconds != null || progress.phase === 'Solver finished' ||
      progress.estimated_finish_unix > now) return progress;

  const reported = progress.solver_seconds;
  const wall = progress.solver_elapsed_seconds;
  const elapsed = Number.isFinite(wall) && wall >= 0
    ? Math.max(wall, reported ?? 0)
    : Number.isFinite(reported) ? reported + (progress.log_age_seconds ?? 0) : 0;
  if (!(elapsed > 0)) return progress;

  let remaining, basis;
  if (accepted > 0) {
    // Time already spent includes cutbacks and work on the current attempt.
    remaining = elapsed * (1 - accepted) / accepted;
    basis = 'overall_pace';
  } else {
    const target = progress.load_segments?.at(-1);
    if (!target || target.accepted || !(target.end > 0 && target.end <= 1)) return progress;
    const completed = target.adjustments?.filter((row) => row.complete).length ?? 0;
    const iteration = progress.average_iteration_seconds ?? (completed ? elapsed / completed : null);
    if (!(iteration > 0)) return progress;
    // Allow one further iteration, then extrapolate that first target's cost.
    remaining = iteration + (elapsed + iteration) * (1 - target.end) / target.end;
    basis = 'first_target';
  }
  if (!Number.isFinite(remaining) || !Number.isFinite(new Date((now + remaining) * 1000).getTime())) return progress;
  return { ...progress, eta_basis: basis, eta_seconds: [remaining, remaining], estimated_finish_unix: now + remaining };
}

export function femProgressMetrics(progress, { linear = false } = {}) {
  const eta = progress?.eta_seconds;
  const available =
    Array.isArray(eta) &&
    eta.length === 2 &&
    eta.every((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0) &&
    eta[1] >= eta[0];
  const accepted = progress?.accepted_fraction;
  const complete = accepted >= 1;
  const runtime = progress?.solver_elapsed_seconds ?? progress?.solver_seconds;
  return {
    acceptedLabel: linear ? 'Solve mode' : 'Accepted load',
    accepted: linear
      ? 'Linear'
      : typeof accepted === 'number' && Number.isFinite(accepted)
        ? (Math.max(0, Math.min(1, accepted)) * 100).toFixed(1) + '%'
        : '—',
    estimate: linear
      ? 'Unavailable'
      : available
        ? formatDurationRange(eta[0], eta[1]) + (isWag(progress) ? ' · WAG' : '')
        : '—',
    runtime:
      typeof runtime === 'number' && Number.isFinite(runtime) && runtime >= 0
        ? formatDurationWords(runtime)
        : '—',
    waiting: !linear && !available && !complete,
    detail: linear
      ? 'This linear solve does not provide an incremental time estimate. Fine meshes and coupled hole constraints can increase matrix preparation, factorization and memory requirements; result preparation follows.'
      : available
        ? ({
            first_increment: 'WAG uses the measured pace of the first accepted increment. Result preparation follows.',
            overall_pace: 'WAG projects elapsed solver time over the fraction already accepted, including time spent on retries. Result preparation follows.',
            first_target: 'WAG assumes the first target accepts after one more typical iteration and later targets cost about as much. Result preparation follows.',
          }[progress.eta_basis] ?? 'Estimate uses recent accepted-load pace. Retries or harder load increments can extend solver time; result preparation follows and may add time.')
        : complete
          ? 'Requested load accepted; waiting for solver completion and result preparation.'
          : 'Estimated time remaining is waiting for enough accepted-load timing data.',
  };
}
