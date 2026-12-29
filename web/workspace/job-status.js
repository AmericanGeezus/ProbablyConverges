import { formatCount, formatDuration, formatMeshQuality, formatNumber } from '../number-format.js';
import { el, icon as svgIcon } from './dom.js';
import { formatSolverName, shortId } from './state.js';
import {
  activeStepKind,
  isWag,
  stepMeta,
  stepRampBounds,
  withSolverForecast,
} from '../fem-progress-metrics.js';
import { lowQualityLabel } from './mesh-inspection.js';
import { createSolverProgressVisual } from './solver-progress-visual.js';

const stateLabels = {
  queued: 'Queued',
  running: 'Running',
  complete: 'Complete',
  failed: 'Failed',
  cancelled: 'Stopped',
};

const optionalDuration = (seconds) =>
  Number.isFinite(seconds) && seconds >= 0 ? formatDuration(seconds) : null;

function formatEtaBound(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 90) return formatDuration(seconds);
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  const stepMin = seconds >= 3 * 3600 ? 15 : 5;
  const totalMin = Math.round(seconds / 60 / stepMin) * stepMin;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins ? `${hours}h ${mins}m` : `${hours}h`;
}

const fraction = (value) => Math.max(0, Math.min(1, value));
const loadPercent = (value) => `${formatNumber(fraction(value) * 100, 2)}%`;

function solverFinish(progress) {
  const timestamp = progress?.estimated_finish_unix;
  if (!Number.isFinite(timestamp) || timestamp * 1000 <= Date.now()) return null;
  const finish = new Date(Math.round(timestamp / 60) * 60000);
  const sameDay = finish.toDateString() === new Date().toDateString();
  const time = new Intl.DateTimeFormat(undefined, {
    ...(sameDay ? {} : { month: 'short', day: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  }).format(finish);
  return time;
}

function phaseIndex(job) {
  if (!job || job.state !== 'running') return null;
  const message = job.details?.message || job.message || '';
  return /^(Preparing displacement|Preparing CalculiX results|Saving result)/i.test(message) ? 2
    : /^(Assembling|Solving|Writing CalculiX|CalculiX is calculating)/i.test(message) ? 1
    : /^(Generating volume mesh|Improving mesh|Checking mesh)/i.test(message) ? 0
    : null;
}

function phaseProgress(phase) {
  if (phase === null) return null;
  const names = ['Mesh', 'Solve', 'Results'];
  const steps = names.map((name, index) => {
    const state = index < phase ? 'done' : index === phase ? 'active' : 'pending';
    return el('li', {
      class: `job-phase ${state}`,
      'aria-current': state === 'active' ? 'step' : null,
    }, [
      state === 'active'
        ? el('span', { class: 'spinner-ring', 'aria-hidden': 'true' })
        : state === 'done'
          ? svgIcon('check', { size: 12 })
          : svgIcon('circle', { size: 12 }),
      el('span', { text: name }),
      el('span', { class: 'job-phase-label', text: { done: 'Done', active: 'Running', pending: 'Waiting' }[state] }),
    ]);
  });
  return el('ol', { class: 'job-phases', 'aria-label': 'Calculation stages' }, steps);
}

function showLoadDetail(evidence, target) {
  const tooltip = evidence.querySelector('.job-load-tooltip');
  if (!tooltip) return;
  const item = target?.closest('[data-load-detail]');
  if (!item) {
    tooltip.hidden = true;
    return;
  }
  if (!tooltip.hidden && tooltip.textContent === item.dataset.loadDetail) return;
  tooltip.textContent = item.dataset.loadDetail;
  tooltip.hidden = false;
  const track = tooltip.parentElement.getBoundingClientRect();
  const bar = item.getBoundingClientRect();
  const width = tooltip.offsetWidth;
  const left = bar.left + bar.width / 2 - track.left - width / 2;
  tooltip.style.left = `${Math.max(0, Math.min(left, track.width - width))}px`;
}

export function detailRows(details, progress, finish) {
  const mesh = details?.mesh_metrics;
  const rows = [];
  const add = (label, text) => {
    if (text != null && text !== '') rows.push([label, text]);
  };
  const count = (label, value, digits = 0) => {
    if (Number.isFinite(value)) add(label, formatNumber(value, digits));
  };
  const solver = details?.solver ? formatSolverName(details.solver) : null;
  add('Solver', solver);
  add('Elapsed', optionalDuration(details?.run_elapsed_seconds));
  add('Solver stage', progress?.phase);
  const stepKind = activeStepKind(progress);
  const meta = stepMeta(stepKind);
  if (progress?.step_count > 1)
    add('Static step', `${progress.step_index} of ${formatCount(progress.step_count)} · ${meta.name}`);
  add(
    'Solver time',
    optionalDuration(
      progress?.solver_total_seconds ??
        progress?.solver_elapsed_seconds ??
        progress?.solver_seconds,
    ),
  );
  if (Number.isInteger(progress?.increment))
    add(meta.incrementLabel, `${formatCount(progress.increment)} · attempt ${formatCount(progress.attempt)}`);
  const ramp = stepRampBounds(progress);
  if (ramp) {
    const isSingleFull = ramp.from <= 1e-6 && ramp.to >= 1 - 1e-6;
    add(
      meta.targetLabel,
      isSingleFull
        ? `${loadPercent(ramp.to)} ${meta.unitPhrase}`
        : `${loadPercent(ramp.to)} ${meta.unitPhrase} (${loadPercent(ramp.from)} → ${loadPercent(ramp.to)})`,
    );
  }
  count('Equilibrium iteration', progress?.iteration);
  add('Latest convergence report', progress?.convergence);
  for (const series of progress?.trends ?? []) {
    const value = series.points?.at(-1)?.[1];
    if (Number.isFinite(value))
      add(series.name, `${formatNumber(value, 2)}%`);
  }
  const average = optionalDuration(progress?.average_iteration_seconds);
  if (average)
    add(
      'Average iteration time',
      `${average} · ${formatCount(progress.timed_iteration_count)} timed in recent output`,
    );
  const eta = progress?.eta_seconds;
  if (finish && eta?.length === 2 && eta.every(Number.isFinite)) {
    if (isWag(progress)) {
      const minutes = Math.round((progress.estimated_finish_unix - Date.now() / 1000) / 60);
      add('Estimated solver time left', (minutes > 0 ? `${minutes} min` : '< 1 min') + ' · WAG');
    } else {
      const [low, high] = eta.map(formatEtaBound);
      if (low && high) add('Estimated solver time left', low === high ? low : `${low}–${high}`);
    }
  }
  if (Number.isFinite(progress?.log_age_seconds) && progress.log_age_seconds >= 0)
    add('Last solver output', `${formatDuration(progress.log_age_seconds)} ago`);
  count('Mesh tetrahedra', mesh?.elements);
  count('Mesh corner nodes', mesh?.corner_nodes);
  count('Mesh surface triangles', mesh?.surface_triangles);
  count('Structural nodes', mesh?.solver_nodes);
  count('Movement values', mesh?.movement_values);
  if (Number.isFinite(mesh?.min_quality)) add('Minimum mesh quality', formatMeshQuality(mesh.min_quality));
  if (Number.isFinite(mesh?.median_quality)) add('Median mesh quality', formatMeshQuality(mesh.median_quality));
  add('Elements below 0.20', lowQualityLabel(mesh));
  return rows;
}

export function createJobPill(button, panel, actions, openMeshInspection) {
  const icon = el('span', { 'aria-hidden': 'true' });
  const label = el('span', { class: 'job-pill-label' });
  button.append(
    icon,
    label,
    el('span', { class: 'job-pill-chevron', 'aria-hidden': 'true' }, [svgIcon('chevron-down', { size: 13 })]),
  );
  const title = el('h2', { id: 'jobStatusTitle', text: 'Job status' });
  const stop = el('button', {
    class: 'tool-btn',
    type: 'button',
    text: 'Stop job',
    hidden: '',
    onclick: () => void actions.stopRun(job.id),
  });
  const close = el('button', {
    class: 'tool-btn icon-btn',
    type: 'button',
    'aria-label': 'Close job status',
    title: 'Close',
    onclick: () => {
      panel.hidePopover();
      button.focus();
    },
  }, [svgIcon('x', { size: 14 })]);
  const message = el('p', { class: 'job-status-message', role: 'status' });
  const warning = el('p', { class: 'hint', hidden: '' });
  const phases = el('div');
  const loadProgress = createSolverProgressVisual();
  const metrics = el('dl', { class: 'job-status-metrics', hidden: '' });
  const queueList = el('ol', { class: 'job-queue-list' });
  const queueSection = el('section', { class: 'job-queue-section', hidden: '' }, [
    el('h3', { text: 'Queued next' }),
    queueList,
  ]);
  const openResults = el('button', {
    class: 'tool-btn',
    type: 'button',
    text: 'Open results',
    onclick: () => {
      panel.hidePopover();
      actions.setAppearance?.({ setup_items: false });
      void actions.openRun(job.id);
    },
  });
  const inspectMesh = el('button', {
    class: 'tool-btn',
    type: 'button',
    text: 'Inspect mesh',
    hidden: '',
    onclick: () => {
      panel.hidePopover();
      button.focus();
      void openMeshInspection(job.id, job.name);
    },
  });
  panel.append(
    el('header', { class: 'job-status-head' }, [
      title,
      el('div', { class: 'job-status-actions' }, [stop, close]),
    ]),
    message,
    warning,
    phases,
    loadProgress.section,
    metrics,
    openResults,
    inspectMesh,
    queueSection,
  );
  let job, rendered, loadPointer;
  let queuedEntries = [];
  let renderedQueueKey = '';
  let renderedPhaseKey = '';
  let currentStoppingId = null;

  panel.addEventListener('pointermove', (event) => {
    if (event.target.closest('.job-load-bar')) {
      loadPointer = { x: event.clientX, y: event.clientY };
      showLoadDetail(loadProgress.section, event.target);
    } else if (loadPointer) {
      loadPointer = null;
      showLoadDetail(loadProgress.section, null);
    }
  });
  panel.addEventListener('pointerleave', () => {
    loadPointer = null;
    showLoadDetail(loadProgress.section, null);
  });

  function jobKindLabel(entry) {
    if (entry.kind === 'study_job' || entry.state === 'queued') return 'Queued job';
    if (entry.state === 'running') return 'Active job';
    return entry.state === 'complete' ? 'Run' : 'Job';
  }

  function jobDisplayLabel(entry) {
    return entry.name
      ? `${entry.name} · ${shortId(entry.id)}`
      : `${jobKindLabel(entry)} ${shortId(entry.id)}`;
  }

  function renderQueue() {
    const queueKey = queuedEntries.map((e) => `${e.id}:${e.name ?? ''}:${currentStoppingId === e.id}`).join('|');
    if (queueKey === renderedQueueKey) return;
    renderedQueueKey = queueKey;
    queueSection.hidden = !queuedEntries.length;
    queueList.replaceChildren(...queuedEntries.map((entry) => {
      const labelText = entry.name
        ? `${entry.name} · ${shortId(entry.id)}`
        : `Queued job ${shortId(entry.id)}`;
      const isStudy = entry.kind === 'study_job';
      const children = [el('span', { class: 'job-queue-name', text: labelText })];
      if (!isStudy) {
        const cancelling = currentStoppingId === entry.id;
        children.push(el('button', {
          class: 'tool-btn job-queue-cancel',
          type: 'button',
          text: cancelling ? 'Stopping…' : 'Cancel',
          disabled: cancelling,
          onclick: () => void actions.stopRun(entry.id),
        }));
      } else {
        children.push(el('span', { class: 'job-queue-tag', text: 'Study queue' }));
      }
      return el('li', { class: 'job-queue-item' }, children);
    }));
  }

  function renderDetails() {
    if (!job) return;
    renderQueue();
    if (rendered === job) return;
    rendered = job;
    title.textContent = jobDisplayLabel(job);
    const status = [stateLabels[job.state] ?? job.state, job.message].filter(Boolean).join(' · ');
    if (message.textContent !== status) message.textContent = status;
    openResults.hidden = job.state !== 'complete';
    const details = job.details;
    const canInspectMesh = Boolean(details?.mesh_inspection_available);
    const running = job.state === 'running';
    const progress = running ? withSolverForecast(details?.solver_progress) : details?.solver_progress;
    const finish = running ? solverFinish(progress) : null;
    const rows = detailRows(details, progress, finish);
    warning.hidden = !job.detailError;
    if (job.detailError) warning.textContent = details
      ? 'Showing the last available solver details.'
      : 'Detailed status is temporarily unavailable.';
    loadProgress.render(progress, running, finish, job.id);
    const activePhase = loadProgress.section.hidden ? phaseIndex(job) : null;
    const phaseKey = activePhase === null ? '' : `${job.id}:${activePhase}`;
    if (phaseKey !== renderedPhaseKey) {
      renderedPhaseKey = phaseKey;
      const phaseEl = phaseProgress(activePhase);
      phases.replaceChildren(...(phaseEl ? [phaseEl] : []));
    }
    let meshPlacedInline = false;
    metrics.hidden = !rows.length;
    metrics.replaceChildren(...rows.flatMap(([term, value]) => {
      if (canInspectMesh && term === 'Minimum mesh quality') {
        meshPlacedInline = true;
        return [
          el('dt', { class: 'job-metric-with-action' }, [
            el('span', { text: term }),
            el('button', {
              class: 'summary-jump-icon',
              type: 'button',
              title: 'Inspect active run mesh',
              'aria-label': 'Inspect active run mesh',
              onclick: () => {
                panel.hidePopover();
                button.focus();
                void openMeshInspection(job.id, job.name);
              },
            }, [el('span', { class: 'pc-icon', style: "--icon: url('/icons/grid-3x3.svg'); --icon-size: 13px;", 'aria-hidden': 'true' })]),
          ]),
          el('dd', { text: value }),
        ];
      }
      return [
        el('dt', { text: term }),
        el('dd', { text: value }),
      ];
    }));
    inspectMesh.hidden = !canInspectMesh || meshPlacedInline;
    if (loadPointer) {
      showLoadDetail(loadProgress.section, document.elementFromPoint(loadPointer.x, loadPointer.y));
    }
  }

  panel.addEventListener('toggle', (event) => {
    const open = event.newState === 'open';
    button.setAttribute('aria-expanded', String(open));
    if (open) {
      const rect = button.getBoundingClientRect();
      panel.style.setProperty('--job-anchor-top', `${rect.bottom + 8}px`);
      panel.style.setProperty('--job-anchor-right', `${window.innerWidth - rect.right}px`);
      renderDetails();
    } else {
      loadPointer = null;
      showLoadDetail(loadProgress.section, null);
    }
    actions.setJobDetailsOpen(open);
  });

  return {
    render(state) {
      job = state.trackedRun;
      currentStoppingId = state.stoppingRunId;
      button.hidden = !job;
      if (!job) {
        panel.hidePopover();
        rendered = null;
        queuedEntries = [];
        renderedQueueKey = '';
        renderedPhaseKey = '';
        return;
      }
      const isStudyQueue = job.kind === 'study_job';
      const active = job.state === 'queued' || job.state === 'running';
      if (!active && document.activeElement === stop) close.focus();
      stop.hidden = !active || isStudyQueue;
      stop.disabled = state.stoppingRunId === job.id;
      const stopLabel = stop.disabled ? 'Stopping…' : 'Stop job';
      if (stop.textContent !== stopLabel) stop.textContent = stopLabel;
      button.classList.toggle('active', active);
      button.classList.toggle('done', job.state === 'complete');
      button.classList.toggle('failed', job.state === 'failed');
      const nextIconClass = active ? 'job-activity-indicator' : 'pill-dot';
      if (icon.className !== nextIconClass) icon.className = nextIconClass;
      queuedEntries = (state.workspace?.active_jobs ?? []).filter(
        (entry) => entry.state === 'queued' && entry.id !== job.id,
      );
      const queueBadge = queuedEntries.length > 0 ? ` (+${queuedEntries.length} queued)` : '';
      const prefix = `${jobKindLabel(job)} ${shortId(job.id)}`;
      const progress = job.details?.solver_progress;
      const attempts = progress?.attempt_history ?? progress?.load_segments ?? [];
      const cutbacks = attempts.filter(({ cutback }) => cutback).length;
      const retries = attempts.filter(({ attempt }) => attempt > 1).length;
      button.dataset.progressState = job.state === 'running'
        ? cutbacks
          ? 'cutback'
          : retries
            ? 'retry'
            : 'running'
        : '';
      const liveProgress = job.state === 'running' && Number.isFinite(progress?.accepted_fraction)
        ? ` · ${Math.round(Math.max(0, Math.min(1, progress.accepted_fraction)) * 100)}%${Number.isInteger(progress.iteration) ? ` · iter ${progress.iteration}` : ''}`
        : '';
      const message = liveProgress || !job.message ? '' : ` — ${job.message}`;
      const text = `${prefix} · ${job.state}${liveProgress}${queueBadge}${message}`;
      if (label.textContent !== text) label.textContent = text;
      button.title = job.message || 'Show job status';
      if (panel.matches(':popover-open')) renderDetails();
    },
  };
}
