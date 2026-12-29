import { formatCount, formatDuration, formatNumber } from '../number-format.js';
import { el, icon } from './dom.js';
import {
  activeStepKind,
  isWag,
  stepAcceptedFraction,
  stepMeta,
  stepRampBounds,
} from '../fem-progress-metrics.js';

const fraction = (value) => Math.max(0, Math.min(1, value));
const loadPercent = (value) => `${formatNumber(fraction(value) * 100, 2)}%`;
const attemptLabel = (attempt) =>
  `Step ${attempt.step} · Inc ${formatCount(attempt.increment)} · Attempt ${formatCount(attempt.attempt)}`;

function help(term, label) {
  return el(
    'button',
    {
      class: 'help-q',
      type: 'button',
      title: label,
      'aria-label': label,
      popovertarget: 'glossaryPopover',
      'aria-expanded': 'false',
      dataset: { glossary: term },
    },
    [icon('circle-question-mark', { size: 14 })],
  );
}

function stepLabels(progress) {
  if (Array.isArray(progress.step_kinds) && progress.step_kinds.length === progress.step_count)
    return progress.step_kinds;
  return progress.step_count > 1 ? ['fit_preload', 'working'] : ['working'];
}

const stepName = (kind) => stepMeta(kind).name;

const attemptSeconds = (attempt) => {
  if (Number.isFinite(attempt?.seconds) && attempt.seconds > 0) return attempt.seconds;
  const values = (attempt?.adjustments ?? [])
    .map(({ seconds }) => seconds)
    .filter((seconds) => Number.isFinite(seconds) && seconds > 0);
  return values.length ? values.reduce((sum, seconds) => sum + seconds, 0) : null;
};

function visualAttempts(progress) {
  if (Array.isArray(progress.attempt_history) && progress.attempt_history.length)
    return progress.attempt_history;
  return (progress.load_segments ?? []).map((segment) => ({
    step: segment.step,
    increment: segment.increment,
    attempt: segment.attempt,
    start: segment.start,
    end: segment.end,
    accepted: segment.accepted,
    iterations: segment.adjustments?.length ?? 0,
    seconds: attemptSeconds(segment),
    cutback: false,
  }));
}

function currentAttempt(progress, attempts) {
  return (
    attempts.find(
      (attempt) =>
        !attempt.accepted &&
        attempt.step === progress.step_index &&
        attempt.increment === progress.increment &&
        attempt.attempt === progress.attempt,
    ) ?? null
  );
}

function renderBar(bar, progress, running, runId) {
  const accepted = fraction(progress.accepted_fraction);
  const multipleSteps = progress.step_count > 1;
  bar.setAttribute('aria-label', multipleSteps ? 'Accepted step progress' : 'Accepted load');
  bar.setAttribute('aria-valuenow', String(accepted * 100));
  bar.setAttribute(
    'aria-valuetext',
    multipleSteps
      ? `${loadPercent(accepted)} across both steps accepted`
      : `${loadPercent(accepted)} of requested load accepted`,
  );

  const fill = bar.firstElementChild ?? el('div', { class: 'job-load-fill' });
  fill.style.width = `${accepted * 100}%`;
  const children = [fill];
  const increments = new Map(
    Array.from(bar.querySelectorAll('.job-load-increment'), (block) => [block.dataset.attemptKey, block]),
  );

  if (multipleSteps) {
    for (let step = 1; step < progress.step_count; step++) {
      const divider = el('div', { class: 'job-load-step-divider' });
      divider.style.left = `${(step / progress.step_count) * 100}%`;
      children.push(divider);
    }
  }

  const stepCount = Number.isInteger(progress.step_count) && progress.step_count > 0 ? progress.step_count : 1;
  for (const segment of progress.load_segments ?? []) {
    const start = fraction(segment.start);
    const end = fraction(segment.end);
    if (!(end > start)) continue;
    const iterations = segment.adjustments ?? [];
    const timedTotal = iterations.reduce((sum, { seconds }) => sum + (seconds ?? 0), 0);
    const status = segment.accepted ? 'accepted' : running ? 'current' : 'unaccepted';
    const compact = `${multipleSteps ? `S${segment.step} · ` : ''}I${segment.increment}${segment.attempt > 1 ? ` · A${segment.attempt}` : ''}`;
    const stepStart = fraction(start * stepCount - (segment.step - 1));
    const stepEnd = fraction(end * stepCount - (segment.step - 1));
    const stepDelta = Math.max(0, stepEnd - stepStart);
    const label = segment.accepted
      ? [
          compact,
          `+${loadPercent(stepDelta)} (${loadPercent(stepStart)} → ${loadPercent(stepEnd)})`,
          timedTotal > 0 ? formatDuration(timedTotal) : null,
          status,
        ]
          .filter(Boolean)
          .join(' · ')
      : `${compact} · ${status}`;
    const key = `${runId}:${segment.step}:${segment.increment}:${segment.attempt}`;
    const block = increments.get(key) ?? el('div', { dataset: { attemptKey: key } });
    block.className = `job-load-increment ${segment.accepted ? 'accepted' : 'pending'}`;
    block.dataset.loadDetail = label;
    block.style.left = `${start * 100}%`;
    block.style.width = `${(end - start) * 100}%`;
    for (const [index, { iteration, seconds, complete }] of iterations.entries()) {
      const timed = Number.isFinite(seconds) && seconds > 0;
      const detail = timed
        ? formatDuration(seconds)
        : complete
          ? '—'
          : running
            ? 'live'
            : 'unfinished';
      const part = block.children[index] ?? block.appendChild(el('span'));
      part.className = `job-load-iteration${timedTotal > 0 && !timed ? ' untimed' : ''}`;
      part.dataset.loadDetail = `${compact} · #${iteration} · ${detail}`;
      part.style.flexGrow = timed ? String((seconds / timedTotal) * 100) : '';
    }
    while (block.childElementCount > iterations.length) block.lastElementChild.remove();
    children.push(block);
  }

  const acceptedByIncrement = new Map();
  for (const segment of progress.load_segments ?? []) {
    if (!segment.accepted || segment.start == null || segment.end == null) continue;
    const s = fraction(segment.start);
    const e = fraction(segment.end);
    if (e > s) acceptedByIncrement.set(`${segment.step}:${segment.increment}`, { start: s, end: e });
  }
  const failedByIncrement = new Map();
  const unacceptedFailed = [];
  for (const attempt of visualAttempts(progress)) {
    const isCurrent =
      running &&
      !attempt.accepted &&
      attempt.step === progress.step_index &&
      attempt.increment === progress.increment &&
      attempt.attempt === progress.attempt;
    if (
      (isCurrent && !attempt.cutback) ||
      attempt.accepted ||
      attempt.start == null ||
      attempt.end == null ||
      !(attempt.end > attempt.start)
    )
      continue;
    const incKey = `${attempt.step}:${attempt.increment}`;
    if (acceptedByIncrement.has(incKey)) {
      const group = failedByIncrement.get(incKey) ?? {
        step: attempt.step,
        increment: attempt.increment,
        cutback: false,
        count: 0,
        iterations: 0,
      };
      group.cutback = group.cutback || Boolean(attempt.cutback);
      group.count += 1;
      group.iterations += attempt.iterations ?? 0;
      failedByIncrement.set(incKey, group);
    } else {
      unacceptedFailed.push(attempt);
    }
  }

  for (const [incKey, group] of failedByIncrement.entries()) {
    const { start, end } = acceptedByIncrement.get(incKey);
    const compact = `${progress.step_count > 1 ? `S${group.step} · ` : ''}I${group.increment}`;
    const kindWord = group.cutback ? 'cutback' : 'retry';
    const countText = group.count > 1
      ? `${group.count} ${group.cutback ? 'cutbacks' : 'retries'}`
      : kindWord;
    const detail = `${compact} · ${countText} · ${group.iterations} it`;
    const marker = el('div', {
      class: `job-load-retry${group.cutback ? ' is-cutback' : ''}`,
      dataset: { loadDetail: detail },
      title: detail,
    });
    marker.style.left = `${start * 100}%`;
    marker.style.width = `${(end - start) * 100}%`;
    children.push(marker);
  }

  for (const attempt of unacceptedFailed) {
    const start = fraction(attempt.start);
    const end = fraction(attempt.end);
    const compact = `${progress.step_count > 1 ? `S${attempt.step} · ` : ''}I${attempt.increment}${attempt.attempt > 1 ? ` · A${attempt.attempt}` : ''}`;
    const detail = `${compact} · ${attempt.cutback ? 'cutback' : 'retry'} · ${attempt.iterations} it`;
    const marker = el('div', {
      class: `job-load-retry${attempt.cutback ? ' is-cutback' : ''}`,
      dataset: { loadDetail: detail },
      title: detail,
    });
    marker.style.left = `${start * 100}%`;
    marker.style.width = `${(end - start) * 100}%`;
    children.push(marker);
  }

  // Keep continuing attempts attached so their ::after animations keep their clocks.
  const retained = new Set(children);
  for (const child of Array.from(bar.children)) {
    if (!retained.has(child)) child.remove();
  }
  for (const [index, child] of children.entries()) {
    const current = bar.children[index];
    if (current !== child) bar.insertBefore(child, current ?? null);
  }
}

function renderSteps(steps, progress, running) {
  const labels = stepLabels(progress);
  steps.replaceChildren(
    ...labels.map((kind, index) => {
      const number = index + 1;
      const state =
        !running && progress.accepted_fraction >= 1
          ? 'done'
          : number < progress.step_index
            ? 'done'
            : number === progress.step_index
              ? 'active'
              : 'pending';
      return el(
        'div',
        {
          class: `job-load-step ${state}`,
          style: `width: ${100 / labels.length}%`,
        },
        [
          el('span', { class: 'job-load-step-index', text: String(number) }),
          el('span', { text: stepName(kind) }),
        ],
      );
    }),
  );
}

function renderStatus(status, progress, running) {
  const complete = !running && progress.accepted_fraction >= 1;
  const kind = progress.step_kind ?? stepLabels(progress)[progress.step_index - 1];
  const stage = complete
    ? 'Run complete'
    : kind === 'screw_preload'
      ? 'Tightening screws onto the backing surface'
      : kind === 'fastener_preload'
        ? 'Preloading assembly fasteners'
        : kind === 'fit_preload'
          ? 'Settling the interference fit'
          : kind === 'working'
            ? 'Applying the working load'
            : 'Solving';
  const detail = complete
    ? 'All steps accepted'
    : [
        progress.step_count > 1 ? `Step ${progress.step_index} of ${formatCount(progress.step_count)}` : null,
        Number.isInteger(progress.increment) ? `Increment ${formatCount(progress.increment)}` : null,
        Number.isInteger(progress.iteration) ? `iteration ${formatCount(progress.iteration)}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
  status.replaceChildren(
    ...[
      complete
        ? icon('check', { size: 14 })
        : !running
          ? icon('circle', { size: 12 })
          : null,
      el('strong', { text: stage }),
      detail ? el('span', { class: 'solver-progress-detail', text: detail }) : null,
    ].filter(Boolean),
  );
}

function renderAttempts(host, progress, running) {
  const attempts = visualAttempts(progress).slice(-6);
  host.hidden = !attempts.length;
  if (!attempts.length) {
    host.replaceChildren();
    return;
  }
  host.replaceChildren(
    el('span', { class: 'solver-attempt-label', text: 'Recent attempts' }),
    ...attempts.map((attempt) => {
      const current =
        running &&
        !attempt.accepted &&
        attempt.step === progress.step_index &&
        attempt.increment === progress.increment &&
        attempt.attempt === progress.attempt;
      const state = attempt.accepted
        ? 'accepted'
        : current
          ? 'current'
          : attempt.cutback
            ? 'cutback'
            : 'retry';
      const seconds = attemptSeconds(attempt);
      const duration =
        Number.isFinite(seconds) && seconds > 0
          ? formatDuration(seconds)
          : current
            ? 'live'
            : 'time unknown';
      const title = `${attemptLabel(attempt)} · ${attempt.iterations} iterations · ${duration}`;
      return el(
        'div',
        {
          class: `solver-attempt ${state}${current && attempt.cutback ? ' is-cutback' : ''}`,
          title,
        },
        [
          current
            ? el('span', { class: 'solver-live-dot', 'aria-hidden': 'true' })
            : icon(attempt.accepted ? 'check' : 'rotate-ccw', { size: 11 }),
          el('span', {
            class: 'solver-attempt-name',
            text: `S${attempt.step} · Inc ${attempt.increment}${attempt.attempt > 1 ? ` · A${attempt.attempt}` : ''}`,
          }),
          el('span', {
            class: 'solver-attempt-meta',
            text: `${attempt.iterations} it · ${duration}`,
          }),
        ],
      );
    }),
  );
}

function renderNotice(notice, progress, running) {
  const attempts = visualAttempts(progress);
  const cutbacks = attempts.filter(({ cutback }) => cutback).length;
  const retries = attempts.filter(({ attempt }) => attempt > 1).length;
  let text = '';
  if (cutbacks)
    text = running
      ? cutbacks <= 2
        ? `${formatCount(cutbacks)} cutback${cutbacks === 1 ? '' : 's'} so far. The solver shrank the load step to settle nonlinear or contact response (normal when first engaging a stop or contact surface).`
        : `${formatCount(cutbacks)} cutbacks detected. Early cutbacks can happen as auto-stepping searches for a contact landing point; repeated cutbacks can indicate difficult contact, large distortion, or a setup issue.`
      : `Run completed with ${formatCount(cutbacks)} cutback${cutbacks === 1 ? '' : 's'}. Review the attempt history if this result will inform a design decision.`;
  else if (retries)
    text = running
      ? `${retries} retr${retries === 1 ? 'y' : 'ies'} detected. A retry can be normal, but repeated retries are worth checking.`
      : `Run completed with ${retries} retr${retries === 1 ? 'y' : 'ies'}.`;
  notice.hidden = !text;
  notice.textContent = text;
}

function renderStepSummaries(host, progress, running) {
  const attempts = visualAttempts(progress);
  const labels = stepLabels(progress);
  host.replaceChildren(
    ...labels.map((kind, index) => {
      const step = index + 1;
      const stepAttempts = attempts.filter((attempt) => attempt.step === step);
      const iterations = stepAttempts.reduce((sum, attempt) => sum + (attempt.iterations ?? 0), 0);
      const seconds = stepAttempts.reduce(
        (sum, attempt) => sum + (attemptSeconds(attempt) ?? 0),
        0,
      );
      const increments = stepAttempts.filter(({ accepted }) => accepted).length;
      const state =
        !running && progress.accepted_fraction >= 1
          ? 'done'
          : step < progress.step_index
            ? 'done'
            : step === progress.step_index
              ? 'active'
              : 'pending';
      const acceptedStep = stepAcceptedFraction(progress, step);
      const pctLabel =
        state === 'done'
          ? '100%'
          : `${loadPercent(acceptedStep)} accepted`;
      const detail =
        state === 'pending'
          ? 'Waiting'
          : [
              pctLabel,
              increments ? `${increments} inc` : null,
              iterations ? `${iterations} it` : null,
              seconds > 0 ? formatDuration(seconds) : null,
            ]
              .filter(Boolean)
              .join(' · ') || 'No increments yet';
      return el('div', { class: `solver-step-summary ${state}` }, [
        el('strong', { text: stepName(kind) }),
        el('span', { text: detail }),
      ]);
    }),
  );
}

function convergenceBadge(progress, active, ramp) {
  const raw = typeof progress.convergence === 'string' ? progress.convergence.trim() : '';
  const stepIndex = Number.isInteger(progress.step_index) && progress.step_index > 0 ? progress.step_index : 1;
  const stepCount = Number.isInteger(progress.step_count) && progress.step_count > 0 ? progress.step_count : 1;
  const segments = Array.isArray(progress.load_segments) ? progress.load_segments : [];
  const currentSeg = segments.find(
    (seg) =>
      seg.step === stepIndex &&
      seg.increment === progress.increment &&
      seg.attempt === (progress.attempt ?? 1),
  );
  const rawConverged = /^convergence\b/i.test(raw) && !/no convergence/i.test(raw);
  if (currentSeg?.accepted || rawConverged) {
    if (/increased/i.test(raw)) return { text: 'Converged · step grew', tone: 'good', title: raw };
    if (/decreased/i.test(raw)) return { text: 'Converged · step reduced', tone: 'good', title: raw };
    return { text: 'Increment accepted', tone: 'good', title: raw || 'Increment accepted' };
  }
  if (/diverg/i.test(raw)) return { text: 'Diverging', tone: 'warning', title: raw };
  if (active?.cutback) {
    return { text: `Cutback · attempt ${progress.attempt}`, tone: 'warning', title: raw || 'Increment cut back after convergence trouble' };
  }
  if (Number.isInteger(progress.attempt) && progress.attempt > 1) {
    return { text: `Retry · attempt ${progress.attempt}`, tone: 'warning', title: raw || `Retrying increment (attempt ${progress.attempt})` };
  }

  // Detect step-size growth/reduction from consecutive segments in the same step,
  // since CalculiX's transition line disappears as soon as the next increment starts.
  const prevAccepted = [...segments]
    .reverse()
    .find((seg) => seg.accepted && seg.step === stepIndex && seg.increment < progress.increment);
  if (ramp && prevAccepted && Number.isFinite(prevAccepted.start) && Number.isFinite(prevAccepted.end)) {
    const prevSize = Math.max(0, (prevAccepted.end - prevAccepted.start) * stepCount);
    const currSize = Math.max(0, ramp.to - ramp.from);
    if ((progress.iteration ?? 1) <= 2 && prevSize > 1e-6 && currSize > 1e-6) {
      if (currSize > prevSize * 1.15) {
        return {
          text: `Step grew (+${loadPercent(currSize)})`,
          tone: 'good',
          title: `Increment size grew from +${loadPercent(prevSize)} to +${loadPercent(currSize)}`,
        };
      }
      if (currSize < prevSize * 0.85 && ramp.to < 1 - 1e-4) {
        return {
          text: `Step trimmed (+${loadPercent(currSize)})`,
          tone: 'neutral',
          title: `Increment size reduced from +${loadPercent(prevSize)} to +${loadPercent(currSize)}`,
        };
      }
    }
  }

  const forceSeries = (progress.trends ?? []).find((series) => /force/i.test(series.name))?.points ?? [];
  if (forceSeries.length >= 2) {
    const prev = forceSeries.at(-2)[1];
    const curr = forceSeries.at(-1)[1];
    if (Number.isFinite(curr) && Number.isFinite(prev)) {
      if (curr < 5 && curr <= prev) {
        return { text: 'Settling', tone: 'good', title: raw || 'Force imbalance approaching convergence' };
      }
      if (
        forceSeries.length >= 3 &&
        curr > prev * 1.1 &&
        prev > forceSeries.at(-3)[1] * 1.1
      ) {
        return { text: 'Imbalance rising', tone: 'warning', title: raw || 'Force imbalance increased over consecutive iterations' };
      }
      if (curr < prev * 0.98) {
        return { text: 'Converging', tone: 'neutral', title: raw || 'Force imbalance decreasing' };
      }
    }
  }

  return {
    text: 'Iterating',
    tone: 'neutral',
    title: raw || progress.phase || 'Running equilibrium iterations',
  };
}

function renderCurrentCard(host, progress, running) {
  const attempts = visualAttempts(progress);
  const active = currentAttempt(progress, attempts);
  const available = running && Number.isInteger(progress.increment);
  host.hidden = !available;
  if (!available) {
    host.replaceChildren();
    return;
  }
  const seconds = attemptSeconds(active);
  const kind = activeStepKind(progress);
  const meta = stepMeta(kind);
  const ramp = stepRampBounds(progress);
  const isSingleFull = ramp && ramp.from <= 1e-6 && ramp.to >= 1 - 1e-6;
  const targetSub = !ramp
    ? meta.unitPhrase
    : isSingleFull
      ? meta.fullPhrase
      : `${loadPercent(ramp.from)} → ${loadPercent(ramp.to)} ${meta.shortUnit}`;
  const targetTitle = ramp
    ? `Testing ${loadPercent(ramp.to)} ${meta.unitPhrase} (${loadPercent(ramp.from)} → ${loadPercent(ramp.to)})`
    : undefined;
  const badge = convergenceBadge(progress, active, ramp);
  const badgeToneClass = badge.tone === 'warning' ? ' is-warning' : badge.tone === 'neutral' ? ' is-neutral' : '';
  const headingText = progress.step_count > 1
    ? `${meta.name} · Increment ${formatCount(progress.increment)}`
    : `Increment ${formatCount(progress.increment)}`;
  host.replaceChildren(
    el('div', { class: 'solver-current-head' }, [
      el('strong', { text: headingText }),
      el('span', {
        class: `solver-convergence${badgeToneClass}`,
        text: badge.text,
        title: badge.title,
      }),
    ]),
    el('div', { class: 'solver-current-grid' }, [
      el('div', { title: targetTitle }, [
        el('span', { text: meta.cardTargetLabel }),
        el('strong', {
          text: ramp ? loadPercent(ramp.to) : '—',
        }),
        el('small', {
          text: targetSub,
        }),
      ]),
      el('div', {}, [
        el('span', { text: 'Iteration' }),
        el('strong', {
          text: Number.isInteger(progress.iteration) ? String(progress.iteration) : '—',
        }),
        el('small', { text: `attempt ${progress.attempt ?? 1}` }),
      ]),
      el('div', {}, [
        el('span', { text: 'Attempt time' }),
        el('strong', { text: seconds > 0 ? formatDuration(seconds) : 'Live' }),
        el('small', {
          text:
            progress.average_iteration_seconds > 0
              ? `${formatDuration(progress.average_iteration_seconds)} avg iteration`
              : 'timing appearing',
        }),
      ]),
    ]),
  );
}

function renderTrends(host, progress) {
  const series = (progress.trends ?? []).filter(({ points }) => points?.length > 1);
  host.hidden = !series.length;
  if (!series.length) {
    host.replaceChildren();
    return;
  }
  const namespace = 'http://www.w3.org/2000/svg';
  host.replaceChildren(
    ...series.map(({ name, points }) => {
      const recent = points.slice(-24);
      const values = recent.map(([, value]) => Math.log10(Math.max(0.01, value)));
      const min = Math.min(...values);
      const max = Math.max(...values);
      const span = Math.max(0.5, max - min);
      const coordinates = values
        .map(
          (value, index) =>
            `${(index / Math.max(1, values.length - 1)) * 100},${28 - ((value - min) / span) * 24}`,
        )
        .join(' ');
      const svg = document.createElementNS(namespace, 'svg');
      svg.setAttribute('viewBox', '0 0 100 30');
      svg.setAttribute('preserveAspectRatio', 'none');
      svg.setAttribute('aria-hidden', 'true');
      const line = document.createElementNS(namespace, 'polyline');
      line.setAttribute('points', coordinates);
      svg.append(line);
      const current = recent.at(-1)?.[1];
      return el('div', { class: 'solver-trend' }, [
        el('div', {}, [
          el('span', { text: name }),
          el('strong', {
            text: Number.isFinite(current)
              ? current > 0 && current < 0.01
                ? '<0.01%'
                : `${formatNumber(current, 2)}%`
              : '—',
          }),
        ]),
        svg,
      ]);
    }),
  );
}

export function createSolverProgressVisual({ embedded = false, captionId = 'jobLoadCaption' } = {}) {
  const heading = el('h3');
  const finishLabel = el('span', { class: 'job-finish-label', text: 'Est. finish' });
  const finishTime = el('span', { class: 'job-solver-finish' });
  const status = el('div', { class: 'solver-progress-status', role: 'status' });
  const steps = el('div', { class: 'job-load-steps' });
  const stepSummaries = el('div', { class: 'solver-step-summaries' });
  const currentCard = el('div', { class: 'solver-current-card', hidden: '' });
  const trends = el('div', { class: 'solver-trends' });
  const bar = el('div', {
    class: 'job-load-bar',
    role: 'progressbar',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-describedby': captionId,
  });
  const tooltip = el('div', { class: 'job-load-tooltip', role: 'tooltip', hidden: '' });
  const attempts = el('div', { class: 'solver-attempt-history' });
  const notice = el('p', { class: 'solver-progress-notice', hidden: '' });
  const caption = el('p', {
    class: 'hint',
    id: captionId,
  });
  const section = el('section', { class: `job-load-section${embedded ? ' is-embedded' : ''}`, hidden: '' }, [
    el('div', { class: 'job-load-heading' }, [
      el('div', { class: 'job-load-title' }, [
        heading,
        help('load-progress', 'Explain the load progress bar'),
      ]),
      el('div', { class: 'job-finish-row' }, [
        finishLabel,
        el('div', { class: 'job-load-value' }, [
          finishTime,
          help('wag', 'Explain the finish estimate and WAG'),
        ]),
      ]),
    ]),
    status,
    steps,
    stepSummaries,
    el('div', { class: 'job-load-track' }, [
      bar,
      tooltip,
    ]),
    el('div', { class: 'job-load-legend' }, [
      el('span', {}, [el('i', { class: 'legend-accepted' }), 'Accepted']),
      el('span', { class: 'legend-item-current' }, [el('i', { class: 'legend-current' }), 'Current target']),
      el('span', {}, [el('i', { class: 'legend-retry' }), 'Retry / cutback']),
    ]),
    currentCard,
    trends,
    attempts,
    notice,
    caption,
  ]);

  if (embedded) {
    const showDetail = (target) => {
      const item = target?.closest?.('[data-load-detail]');
      if (!item) {
        tooltip.hidden = true;
        return;
      }
      if (!tooltip.hidden && tooltip.textContent === item.dataset.loadDetail) return;
      tooltip.textContent = item.dataset.loadDetail;
      tooltip.hidden = false;
      const track = tooltip.parentElement.getBoundingClientRect();
      const box = item.getBoundingClientRect();
      const width = tooltip.offsetWidth;
      const left = box.left + box.width / 2 - track.left - width / 2;
      tooltip.style.left = `${Math.max(0, Math.min(left, Math.max(0, track.width - width)))}px`;
    };
    section.addEventListener('pointermove', (event) => showDetail(event.target));
    section.addEventListener('pointerleave', () => showDetail(null));
  }

  return {
    section,
    render(progress, running, finish, runId) {
      const available = Number.isFinite(progress?.accepted_fraction);
      section.hidden = !available;
      if (!available) return;
      const complete = !running && progress.accepted_fraction >= 1;
      section.classList.toggle('is-complete', complete);
      heading.textContent = progress.step_count > 1 ? 'Solve progress' : 'Load progress';
      const hasFinish = Boolean(finish);
      finishLabel.hidden = !hasFinish;
      finishTime.textContent = hasFinish ? `${finish}${isWag(progress) ? ' · WAG' : ''}` : '';
      const firstStepName = stepName(stepLabels(progress)[0]);
      caption.textContent = progress.step_count > 1
        ? embedded
          ? `Left half settled ${firstStepName} (0–100%); right half ramped Working load (0–100%). Hover an increment header or stripe for timing details.`
          : `Left half settles ${firstStepName} (0–100%); right half ramps Working load (0–100%). Teal shows accepted increments; amber is the target currently being solved. Hover a stripe for iteration details.`
        : embedded
          ? 'Teal shows accepted working load increments. Hover an increment header or stripe for timing details.'
          : 'Teal shows accepted working load. Amber is the load target currently being solved; it stays fixed while equilibrium iterations run. Hover a stripe for iteration details.';
      renderStatus(status, progress, running);
      renderSteps(steps, progress, running);
      renderStepSummaries(stepSummaries, progress, running);
      renderBar(bar, progress, running, runId);
      renderCurrentCard(currentCard, progress, running);
      if (embedded) {
        trends.hidden = true;
        trends.replaceChildren();
      } else {
        renderTrends(trends, progress);
      }
      renderAttempts(attempts, progress, running);
      renderNotice(notice, progress, running);
    },
  };
}
