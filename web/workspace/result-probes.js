// Shared Results/Compare radial context menu and probe readout card. The card
// floats over the stage by default, or docks into a `cardHost` drawer when
// `floatingCard: false`. Presentation-only inspection state: probes never
// touch physical case inputs or saved appearance preferences. Selected-field
// readings are frozen at probe creation/reposition time and stay independent
// of later viewport field changes.

import { el, icon } from './dom.js';
import { formatNumber } from '../number-format.js';
import { makeDraggable } from './layer-window.js';
import { createRadialMenu } from './radial-menu.js';
import {
  PROBE_COLORS,
  classifyFieldReading,
  effectiveLabelFieldIds,
  fieldIndex,
  fieldKey,
  labelToggleState,
  newProbeId,
  normalizeFieldEntries,
  normalizeLabelFieldIds,
  normalizeProbeName,
  pickNextProbeColor,
  probeDisplayName,
  sameLabelFieldIds,
  toFieldRecords,
} from './result-probe-records.js';
import { openProbeColorPicker } from './probe-color-picker.js';
import { openProbeAddFieldMenu } from './probe-field-picker.js';
import { mappedPaletteStops, paletteCss } from '../palettes.js';

const STORAGE_KEY = 'pc-result-probes-card';
const HEADER_REACH_PX = 96;
const EDGE_MARGIN_PX = 8;

function formatSignedMm(value) {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value) < 0.005) return '0';
  const sign = value > 0 ? '+' : '−';
  const abs = Math.abs(value);
  return `${sign}${abs < 0.01 ? '<0.01' : formatNumber(abs, 2)}`;
}

function formatMatrixScalar(value) {
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs < 0.01) return value < 0 ? '>−0.01' : '<0.01';
  return `${value < 0 ? '−' : ''}${formatNumber(abs, 2)}`;
}

function formatDistanceMm(value) {
  if (!Number.isFinite(value)) return '0 mm';
  if (value > 0 && value < 0.01) return '<0.01 mm';
  return `${formatNumber(value, 2)} mm`;
}

/**
 * Create a viewport-owned radial context menu and floating probe card.
 * @param {HTMLElement} stageHost positioned `.stage` container; owns the
 *   radial menu and sweep tooltip in every mode
 * @param {{
 *   cardHost?: HTMLElement | null,
 *   floatingCard?: boolean,
 *   onSyncProbes: (probes: Array<object>) => void,
 *   onComputeSweep?: (opts: object) => object | null,
 *   allowSweeps?: boolean,
 *   getAvailableFields?: () => Array<object>,
 *   onSampleField?: (req: { fieldId: string, point: number[], faceId: number | null }) => Promise<number | null> | number | null,
 *   onProbeClick?: (payload: { probe: object, side: 'start' | 'end' | null }) => void,
 *   onProbeChange?: (payload: { type: 'add' | 'remove' | 'fields' | 'name' | 'labelFields' | 'color' | 'link' | 'drag', probe: object }) => void,
 *   onSetLabelVisibility?: (visible: boolean) => void,
 *   onSetOverlayVisibility?: (visible: boolean) => void,
 *   labelStorageKey?: string,
 * }} callbacks
 */
export function createResultProbesController(stageHost, {
  onSyncProbes,
  cardHost = null,
  floatingCard = true,
  onComputeSweep = null,
  onHighlightFace = null,
  onIsolateSweep = null,
  onPersistProbes = null,
  allowSweeps = true,
  getAvailableFields = () => [],
  onSampleField = null,
  onProbeClick = null,
  onProbeChange = null,
  onCreateAnnotation = null,
  onSetLabelVisibility = null,
  onSetOverlayVisibility = null,
  onStartPair = null,
  getUsedColors = null,
  sectionLabel = null,
  roleBadge = null,
  showHeaderControls = true,
  showEmptyState = true,
  showShortcutHint = true,
  hidePairedProbes = false,
  idPrefix = 'result',
  storageKey = STORAGE_KEY,
  labelStorageKey = `pc-result-probes-card.${idPrefix}.value-labels`,
}) {
  const radialMenu = createRadialMenu(stageHost);

  const title = el('span', { class: sectionLabel ? 'probe-group-title' : 'result-probes-title' });
  const clearAllBtn = el('button', {
    type: 'button',
    class: 'result-probe-ghost-btn result-probes-clear',
    text: sectionLabel ? 'Clear' : 'Clear all',
    hidden: '',
  });
  const closeBtn = floatingCard !== false
    ? el('button', {
      type: 'button',
      class: 'result-probe-ghost-btn',
      'aria-label': 'Clear point probes',
      title: 'Clear point probes',
    }, [icon('x', { size: 12 })])
    : null;
  const overlaysToggleBtn = el('button', {
    type: 'button',
    class: 'result-probe-ghost-btn result-probes-overlay-toggle',
    onclick: (event) => {
      if (sectionLabel) {
        event.preventDefault();
        event.stopPropagation();
      }
      setOverlayVisibility(!overlaysVisible);
    },
  });
  const labelToggleBtn = showHeaderControls
    ? el('button', {
      type: 'button',
      class: 'result-probe-ghost-btn result-probes-label-toggle',
      onclick: () => { setLabelVisibility(!labelVisible); },
    })
    : null;
  const head = sectionLabel
    ? el('summary', { class: 'probe-group-summary' }, [
      el('span', { class: 'result-probes-section-title' }, [
        roleBadge ? el('span', { class: `compare-role-dot ${roleBadge}`, 'aria-hidden': 'true' }) : null,
        title,
      ]),
      el('span', { class: 'result-probes-actions' }, [
        overlaysToggleBtn,
        clearAllBtn,
      ]),
    ])
    : el('header', { class: 'result-probes-head' }, [
      el('div', { class: 'result-probes-toolbar-left' }, [overlaysToggleBtn, labelToggleBtn]),
      el('div', { class: 'result-probes-actions' }, [clearAllBtn, closeBtn]),
    ]);
  const tableHead = !sectionLabel
    ? el('thead', {}, [
      el('tr', {}, [
        el('th', { text: 'Field' }),
        el('th', { class: 'num', text: 'Value' }),
        el('th', { class: 'probe-col-action', 'aria-hidden': 'true' }),
      ]),
    ])
    : null;
  const list = el('tbody');
  const table = el('table', {
    class: 'compare-table probe-matrix probe-single-matrix',
    'aria-label': sectionLabel ? `${sectionLabel} point probe measurements` : 'Point probe measurements',
  }, [tableHead, list]);
  const emptyState = el('div', { class: 'probe-drawer-empty', hidden: '' }, [
    el('div', { class: 'probe-drawer-empty-icon', 'aria-hidden': 'true' }, [icon('probe', { size: 20 })]),
    el('strong', { class: 'probe-drawer-empty-title', text: 'No probes placed yet' }),
    el('p', {
      class: 'probe-drawer-empty-body',
      text: allowSweeps
        ? 'Right-click any point on the model surface to pin a point probe or face sweep.'
        : 'Right-click any point on the model surface to pin a point probe.',
    }),
    el('p', {
      class: 'probe-drawer-empty-tip',
      text: 'Drag dots to reposition · Alt-drag to unlink endpoints · Hold X, Y, or Z to lock an axis.',
    }),
  ]);
  const scaleNote = el('p', { class: 'hint result-probes-scale', hidden: '' });
  const dragHint = el('p', { class: 'result-probes-hint', hidden: '' });
  const groupDetails = sectionLabel
    ? el('details', { class: 'probe-group-details', open: '' }, [head, table])
    : null;
  const card = el('aside', {
    id: `${idPrefix}ProbesCard`,
    class: 'result-probes-card',
    'aria-label': sectionLabel ? `${sectionLabel} point probes` : 'Point probes',
    hidden: '',
  }, sectionLabel
    ? [groupDetails, dragHint]
    : [head, emptyState, scaleNote, table, dragHint]);
  const sweepTooltip = el('div', {
    id: `${idPrefix}SweepTooltip`,
    class: 'result-sweep-tooltip mono',
    hidden: '',
  });
  // The radial menu and sweep tooltip always track the stage; the probe card
  // mounts in `cardHost` (a right-rail drawer) when one is supplied. Docked
  // cards stay in the host's flow: no drag handle, no stored position, and
  // clamping/observation run against cardHost.
  const floating = floatingCard !== false;
  const cardAnchor = cardHost ?? stageHost;
  if (!floating) card.classList.add('is-docked');
  cardAnchor.append(card);
  stageHost.append(sweepTooltip);

  let probes = [];
  let previewProbe = null;
  let nextId = 1;
  let exaggeration = 1;
  let activeFieldMeta = null;
  let activeDrag = null; // { id, side, linked, lockAxis }
  let isolatedProbeId = null;
  let fieldEpoch = 0; // bumped on clear/load so stale async samples are discarded
  let renameSession = null; // { probeId } while an inline title editor is open
  const expandedMovementProbes = new Set(); // probeId / id strings; collapsed by default

  function readStoredLabelVisible() {
    try {
      const raw = localStorage.getItem(labelStorageKey);
      if (raw == null) return false;
      return JSON.parse(raw) === true;
    } catch {
      return false;
    }
  }

  let labelVisible = readStoredLabelVisible();
  let overlaysVisible = true; // Ephemeral master for markers/bridges/labels; the viewer owns actual hiding.

  function updateLabelToggle() {
    if (!labelToggleBtn) return;
    const state = labelToggleState(labelVisible);
    labelToggleBtn.replaceChildren(
      icon(state.icon, { size: 13 }),
      el('span', { class: 'result-probes-label-state', text: state.text }),
    );
    // The visible "Labels: Off/On" text is the accessible name; aria-pressed
    // carries the state and title explains the action.
    labelToggleBtn.setAttribute('aria-pressed', String(labelVisible));
    labelToggleBtn.title = state.title;
  }

  function setLabelVisibility(visible) {
    const next = Boolean(visible);
    if (next === labelVisible) return next;
    labelVisible = next;
    try {
      localStorage.setItem(labelStorageKey, JSON.stringify(next));
    } catch {
      // Storage unavailable — keep the choice session-only.
    }
    updateLabelToggle();
    renderCard();
    syncViewer();
    onSetLabelVisibility?.(next);
    return next;
  }

  function updateOverlayToggle() {
    overlaysToggleBtn.replaceChildren(...[
      icon(overlaysVisible ? 'eye' : 'eye-off', { size: 13 }),
      !sectionLabel
        ? el('span', { class: 'result-probes-overlay-state', text: overlaysVisible ? 'Shown' : 'Hidden' })
        : null,
    ].filter(Boolean));
    overlaysToggleBtn.setAttribute('aria-pressed', String(overlaysVisible));
    overlaysToggleBtn.setAttribute('aria-label', overlaysVisible
      ? 'Hide probe overlays in viewport'
      : 'Show probe overlays in viewport');
    overlaysToggleBtn.title = overlaysVisible
      ? 'Probe overlays shown in viewport — click to hide markers, bridges, and labels'
      : 'Probe overlays hidden in viewport — click to show markers, bridges, and labels';
  }

  /**
   * Ephemeral master switch for every viewport probe overlay (markers,
   * bridges, value labels). Never mutates or serializes probes, never touches
   * the remembered label visibility, and keeps viewer items flowing: the
   * viewer owns how hiding is rendered.
   */
  function setOverlayVisibility(visible) {
    const next = visible !== false;
    if (next === overlaysVisible) return next;
    overlaysVisible = next;
    updateOverlayToggle();
    card.classList.toggle('is-overlays-hidden', !next);
    onSetOverlayVisibility?.(next);
    return next;
  }

  updateLabelToggle();
  updateOverlayToggle();

  function currentUsedColors() {
    return getUsedColors ? [...getUsedColors()] : probes.map((item) => item.color);
  }

  function nextProbeColor() {
    return pickNextProbeColor(currentUsedColors());
  }

  function visibleProbes() {
    return allowSweeps ? probes : probes.filter((item) => item.kind !== 'sweep');
  }

  function activeFieldId() {
    return fieldKey(activeFieldMeta);
  }

  function notifyChange(type, probe) {
    onProbeChange?.({ type, probe });
  }

  function findProbe(probeId) {
    if (probeId == null) return null;
    return probes.find((item) => item.probeId === probeId || item.id === probeId) ?? null;
  }

  function syncIsolation() {
    if (!onIsolateSweep) return;
    const probe = isolatedProbeId != null
      ? probes.find((item) => item.id === isolatedProbeId && item.kind === 'sweep')
      : null;
    if (!probe) {
      isolatedProbeId = null;
      onIsolateSweep(null);
      return;
    }
    onIsolateSweep({
      resultFaceId: probe.endFaceId,
      datumFaceId: probe.datumFaceId ?? probe.endFaceId,
    });
  }

  const onKeyDown = (event) => {
    if (event.key !== 'Escape' || isolatedProbeId == null || radialMenu.isOpen()) return;
    isolatedProbeId = null;
    syncIsolation();
    renderCard();
  };
  document.addEventListener('keydown', onKeyDown);

  function clampPosition(left, top) {
    const hostRect = cardAnchor.getBoundingClientRect();
    const width = card.offsetWidth || 260;
    const maxX = Math.max(EDGE_MARGIN_PX, hostRect.width - HEADER_REACH_PX);
    const minX = Math.min(EDGE_MARGIN_PX, -(width - HEADER_REACH_PX));
    return {
      left: Math.min(Math.max(left, minX), maxX),
      top: Math.min(Math.max(top, 0), Math.max(0, hostRect.height - 40)),
    };
  }

  const drag = floating
    ? makeDraggable(head, {
      guard: (event) => Boolean(event.target.closest('button')),
      dragClass: null,
      storageKey,
      deserialize: (raw) => {
        try {
          const saved = JSON.parse(raw ?? 'null');
          if (!saved || typeof saved !== 'object') return null;
          const left = Number(saved.left);
          const top = Number(saved.top);
          if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
          return { left, top };
        } catch {
          return null;
        }
      },
      clamp: ({ left, top }) => clampPosition(left, top),
      apply: (pos) => {
        card.style.left = `${pos.left}px`;
        card.style.top = `${pos.top}px`;
      },
      readOrigin: () => {
        const hostRect = cardAnchor.getBoundingClientRect();
        const rect = card.getBoundingClientRect();
        return { left: rect.left - hostRect.left, top: rect.top - hostRect.top };
      },
      resetOnDoubleClick: false,
    })
    : null;

  function place() {
    if (!floating) {
      const { left, top } = clampPosition(12, 12);
      card.style.left = `${left}px`;
      card.style.top = `${top}px`;
      return;
    }
    const resolved = drag.value() ?? clampPosition(12, 12);
    drag.setValue(clampPosition(resolved.left, resolved.top));
  }

  const observer = new ResizeObserver(() => {
    if (card.hidden) return;
    place();
  });
  observer.observe(cardAnchor);

  function serializeProbes() {
    return probes.map((probe) => {
      const record = {
        kind: probe.kind === 'sweep' ? 'sweep' : 'point',
        linked: Boolean(probe.linked),
        undeformed: probe.undeformed.slice(0, 3),
        end_undeformed: probe.endUndeformed ? probe.endUndeformed.slice(0, 3) : null,
        end_displacement: probe.endDisplacement ? probe.endDisplacement.slice(0, 3) : null,
        end_face_id: Number.isInteger(probe.endFaceId) ? probe.endFaceId : null,
        datum_face_id: Number.isInteger(probe.datumFaceId) ? probe.datumFaceId : null,
        sweep_ref_vector: probe.sweepRefVector ? probe.sweepRefVector.slice(0, 3) : null,
        sweep_config: probe.sweepConfig ? {
          axis: probe.sweepConfig.axis,
          measure_axis: probe.sweepConfig.measureAxis ?? null,
          measure_sign: probe.sweepConfig.measureSign ?? 0,
          color_scale: probe.sweepConfig.colorScale ?? null,
          color_scale_invert: Boolean(probe.sweepConfig.colorScaleInvert),
          show_datum_dot: probe.sweepConfig.showDatumDot !== false,
          show_max_label: probe.sweepConfig.showMaxLabel !== false,
          show_avg_label: probe.sweepConfig.showAvgLabel !== false,
          label_align: probe.sweepConfig.labelAlign ?? 'center',
          mode: probe.sweepConfig.mode,
          count: probe.sweepConfig.count,
          step_mm: probe.sweepConfig.stepMm,
          sign_mode: probe.sweepConfig.signMode,
        } : null,
        color: probe.color ?? null,
      };
      if (probe.kind !== 'sweep') {
        record.probe_id = probe.probeId ?? null;
        record.name = probe.name ?? null;
        record.label_field_ids = probe.labelFieldIds ?? null;
        record.fields = toFieldRecords(probe.fields);
      }
      return record;
    });
  }

  function notifyPersist() {
    onPersistProbes?.(serializeProbes());
  }

  /**
   * Viewer value-label lines for one point probe, built only from the probe's
   * already-sampled readings, the available field definitions, and
   * formatNumber. Empty when labels are hidden or no labelled field has a
   * reading. Never samples.
   */
  function buildLabelLines(probe, defsById) {
    if (!labelVisible || !probe.fields.length) return [];
    const selected = probe.pairId != null && probe.pairLabelFieldIds !== undefined
      ? probe.pairLabelFieldIds
      : probe.labelFieldIds;
    const included = new Set(effectiveLabelFieldIds(selected, probe.fields));
    const lines = [];
    for (const entry of probe.fields) {
      if (!included.has(entry.field_id)) continue;
      const def = defsById.get(entry.field_id);
      const state = classifyFieldReading(entry, defsById);
      const valueText = state === 'ok'
        ? `${formatNumber(entry.value, 2)}${def?.unit ? ` ${def.unit}` : ''}`
        : state === 'unevaluated' ? 'Not evaluated' : 'Unavailable';
      lines.push(`${def?.label ?? entry.field_id}: ${valueText}`);
    }
    return lines;
  }

  /**
   * Viewer item copies: point probes gain an effective `displayName` and
   * `labelLines` while staying shallow, read-only mirrors of the internal
   * probe. Sweeps and the placement preview pass through unchanged.
   */
  function viewerItems() {
    const defsById = fieldIndex(getAvailableFields());
    const items = visibleProbes().map((probe, index) => {
      if (probe.kind === 'sweep') {
        const sw = probe.sweep;
        const cfg = probe.sweepConfig;
        const sweepLines = [];
        if (sw) {
          if (cfg?.showMaxLabel !== false) sweepLines.push(`Max ${formatSweepValue(sw.max, { includeUnit: false })}`);
          if (cfg?.showAvgLabel !== false) sweepLines.push(`Avg ${formatSweepValue(sw.mean, { includeUnit: false })}`);
        }
        return {
          ...probe,
          displayName: '',
          labelLines: sweepLines,
        };
      }
      if (probe.kind !== 'point') return probe;
      return {
        ...probe,
        displayName: probeDisplayName(probe, index),
        labelLines: buildLabelLines(probe, defsById),
      };
    });
    return previewProbe ? [...items, previewProbe] : items;
  }

  function syncViewer() {
    onSyncProbes(viewerItems());
  }

  function recomputeProbeSweep(probe) {
    if (probe.kind !== 'sweep' || probe.endFaceId == null || !onComputeSweep) {
      probe.sweep = null;
      return;
    }
    const cfg = probe.sweepConfig;
    probe.sweep = onComputeSweep({
      faceId: probe.endFaceId,
      datum: probe.undeformed,
      refVector: probe.sweepRefVector,
      axis: cfg.axis,
      measureAxis: cfg.measureAxis ?? null,
      measureSign: cfg.measureSign ?? 0,
      mode: cfg.mode,
      count: cfg.count,
      stepMm: cfg.stepMm,
      signMode: cfg.signMode,
    });
  }

  function formatSweepValue(value, { includeUnit = true } = {}) {
    const suffix = includeUnit ? ' mm' : '';
    if (!Number.isFinite(value)) return `0${suffix}`;
    if (Math.abs(value) < 0.005) return `0${suffix}`;
    const prefix = value < 0 ? '−' : '';
    const abs = Math.abs(value);
    return `${prefix}${abs < 0.01 ? '<0.01' : formatNumber(abs, 2)}${suffix}`;
  }

  function renderCard() {
    const visible = visibleProbes();
    const listed = hidePairedProbes
      ? visible.filter((probe) => probe.pairId == null)
      : visible;
    // An open inline title editor lives inside the rendered list; rebuilds
    // would destroy it mid-edit. Deferred edits render when editing finishes.
    if (renameSession && listed.length) return;
    if (!listed.length) {
      list.replaceChildren();
      table.hidden = true;
      scaleNote.hidden = true;
      dragHint.hidden = true;
      if (!floating && showEmptyState) {
        head.hidden = true;
        emptyState.hidden = false;
        card.hidden = false;
      } else {
        card.hidden = true;
      }
      return;
    }
    const wasHidden = card.hidden;
    head.hidden = false;
    table.hidden = false;
    emptyState.hidden = true;
    title.textContent = sectionLabel ?? 'Point probes';
    clearAllBtn.hidden = !listed.length;
    clearAllBtn.textContent = sectionLabel ? 'Clear' : 'Clear all';
    card.classList.toggle('is-labels-off', !labelVisible);

    const activeKeys = new Set(listed.map((probe) => probe.probeId ?? String(probe.id)));
    for (const key of expandedMovementProbes) {
      if (!activeKeys.has(key)) expandedMovementProbes.delete(key);
    }

    const defsById = fieldIndex(getAvailableFields());
    const trNodes = [];

    for (const probe of listed) {
      const index = visible.indexOf(probe);
      const probeKey = probe.probeId ?? String(probe.id);
      const removeBtn = el('button', {
        type: 'button',
        class: 'result-probe-ghost-btn result-probe-remove',
        'aria-label': `Remove probe ${index + 1}`,
        title: 'Remove probe',
        onclick: () => removeProbe(probe.id),
      }, [icon('x', { size: 12 })]);

      if (probe.kind === 'sweep') {
        const cfg = probe.sweepConfig;
        const axisLabels = ['X', 'Y', 'Z'];
        const axisName = axisLabels[cfg.axis] ?? 'Z';
        const axisButtons = axisLabels.map((lbl, idx) => el('button', {
          type: 'button',
          class: `result-probe-ghost-btn result-probe-axis-pill${cfg.axis === idx ? ' is-active' : ''}`,
          'aria-pressed': String(cfg.axis === idx),
          title: `Sweep spine along ${lbl} axis`,
          text: lbl,
          onclick: () => {
            cfg.axis = idx;
            if (cfg.measureAxis === idx) {
              cfg.measureAxis = null;
              cfg.measureSign = 0;
            }
            recomputeProbeSweep(probe);
            renderCard();
            syncViewer();
            notifyPersist();
          },
        }));
        const perpAxes = [0, 1, 2].filter((idx) => idx !== cfg.axis);
        const curMeasureAxis = perpAxes.includes(cfg.measureAxis) ? cfg.measureAxis : null;
        const curMeasureSign = curMeasureAxis != null && (cfg.measureSign === 1 || cfg.measureSign === -1)
          ? cfg.measureSign
          : 0;
        const measureOptions = [
          { value: null, label: 'Auto', title: 'Closest point on face in each slice plane' },
          ...perpAxes.map((idx) => ({
            value: idx,
            label: axisLabels[idx],
            title: `Lock comb teeth straight along ${axisLabels[idx]} axis`,
          })),
        ];
        const measureButtons = measureOptions.map((opt) => el('button', {
          type: 'button',
          class: `result-probe-ghost-btn result-probe-axis-pill${curMeasureAxis === opt.value ? ' is-active' : ''}`,
          'aria-pressed': String(curMeasureAxis === opt.value),
          title: opt.title,
          text: opt.label,
          onclick: () => {
            cfg.measureAxis = opt.value;
            if (opt.value == null) cfg.measureSign = 0;
            recomputeProbeSweep(probe);
            renderCard();
            syncViewer();
            notifyPersist();
          },
        }));
        const measureSignBtn = curMeasureAxis != null
          ? el('button', {
            type: 'button',
            class: `result-probe-ghost-btn result-probe-mode-pill${curMeasureSign !== 0 ? ' is-active' : ''}`,
            title: curMeasureSign === 0
              ? `Measuring both ±${axisLabels[curMeasureAxis]} directions — click to restrict to +${axisLabels[curMeasureAxis]}`
              : curMeasureSign > 0
                ? `Measuring +${axisLabels[curMeasureAxis]} only — click to restrict to −${axisLabels[curMeasureAxis]}`
                : `Measuring −${axisLabels[curMeasureAxis]} only — click for both ±${axisLabels[curMeasureAxis]}`,
            text: curMeasureSign === 0 ? '±' : (curMeasureSign > 0 ? '+' : '−'),
            onclick: () => {
              cfg.measureSign = curMeasureSign === 0 ? 1 : (curMeasureSign === 1 ? -1 : 0);
              recomputeProbeSweep(probe);
              renderCard();
              syncViewer();
              notifyPersist();
            },
          })
          : null;
        let sweepScaleCss = null;
        if (cfg.colorScale) {
          try {
            sweepScaleCss = paletteCss(mappedPaletteStops(cfg.colorScale, { inverted: Boolean(cfg.colorScaleInvert) }));
          } catch {
            sweepScaleCss = null;
          }
        }
        const sweepSwatchBtn = el('button', {
          type: 'button',
          class: 'result-probe-swatch-btn',
          'aria-label': `Change color or scale for Face sweep #${probe.endFaceId}`,
          title: sweepScaleCss ? `Color scale: ${cfg.colorScale} — click to change` : 'Change sweep color or scale',
          onclick: (event) => {
            event.stopPropagation();
            openProbeColorPicker({
              anchorEl: event.currentTarget,
              currentColor: probe.color,
              usedColors: currentUsedColors(),
              allowScale: true,
              currentScale: cfg.colorScale ?? null,
              currentScaleInvert: Boolean(cfg.colorScaleInvert),
              onSelect: (color) => {
                const hadScale = Boolean(cfg.colorScale);
                cfg.colorScale = null;
                const prevColor = probe.color;
                setProbeColor(probe.id, color);
                if (hadScale && prevColor === probe.color) notifyPersist();
              },
              onSelectScale: (scaleId, invert) => {
                cfg.colorScale = scaleId || null;
                cfg.colorScaleInvert = Boolean(invert);
                renderCard();
                syncViewer();
                notifyPersist();
              },
            });
          },
        }, [
          sweepScaleCss
            ? el('span', { class: 'result-probe-swatch is-scale', style: `--probe-scale: ${sweepScaleCss};`, 'aria-hidden': 'true' })
            : el('span', { class: 'result-probe-swatch', style: `--probe-color: ${probe.color};`, 'aria-hidden': 'true' }),
        ]);
        const densityInput = el('input', {
          type: 'number',
          class: 'result-probe-sweep-input mono',
          'aria-label': cfg.mode === 'step' ? 'Sweep step in mm' : 'Sweep station count',
          value: String(cfg.mode === 'step' ? cfg.stepMm : cfg.count),
          min: cfg.mode === 'step' ? '0.1' : '2',
          max: cfg.mode === 'step' ? '1000' : '80',
          step: cfg.mode === 'step' ? '0.5' : '1',
          onchange: (e) => {
            const val = Number(e.target.value);
            if (!Number.isFinite(val) || val <= 0) return;
            if (cfg.mode === 'step') cfg.stepMm = Math.max(0.05, val);
            else cfg.count = Math.max(2, Math.min(80, Math.round(val)));
            recomputeProbeSweep(probe);
            renderCard();
            syncViewer();
            notifyPersist();
          },
        });
        const modeBtn = el('button', {
          type: 'button',
          class: 'result-probe-ghost-btn result-probe-mode-pill',
          title: 'Toggle between station count and mm step',
          text: cfg.mode === 'step' ? 'mm' : 'pts',
          onclick: () => {
            cfg.mode = cfg.mode === 'step' ? 'count' : 'step';
            recomputeProbeSweep(probe);
            renderCard();
            syncViewer();
            notifyPersist();
          },
        });
        const curLabelAlign = ['top', 'center', 'bottom'].includes(cfg.labelAlign) ? cfg.labelAlign : 'center';
        const labelAlignButtons = [
          { value: 'top', label: 'Top', title: 'Align Max/Avg to top of datum line' },
          { value: 'center', label: 'Mid', title: 'Center Max/Avg along datum line' },
          { value: 'bottom', label: 'Bot', title: 'Align Max/Avg to bottom of datum line' },
        ].map((opt) => el('button', {
          type: 'button',
          class: `result-probe-ghost-btn result-probe-axis-pill${curLabelAlign === opt.value ? ' is-active' : ''}`,
          'aria-pressed': String(curLabelAlign === opt.value),
          title: opt.title,
          text: opt.label,
          onclick: () => {
            cfg.labelAlign = opt.value;
            renderCard();
            syncViewer();
            notifyPersist();
          },
        }));

        const sw = probe.sweep;
        const showMaxLabel = cfg.showMaxLabel !== false;
        const showAvgLabel = cfg.showAvgLabel !== false;
        const makeStatToggle = (key, label, valueText, active) => el('span', {
          class: `result-probe-sweep-stat${active ? '' : ' is-hidden'}`,
        }, [
          el('span', { class: 'result-probe-sweep-stat-text mono', text: `${label} ${valueText}` }),
          el('button', {
            type: 'button',
            class: `result-probe-ghost-btn result-probe-sweep-stat-eye${active ? ' is-active' : ''}`,
            'aria-pressed': String(active),
            'aria-label': active ? `Hide ${label} beside datum line` : `Show ${label} beside datum line`,
            title: active
              ? `${label} shown beside datum line — click to hide`
              : `${label} hidden from viewport — click to show beside datum line`,
            onclick: () => {
              cfg[key] = !active;
              renderCard();
              syncViewer();
              notifyPersist();
            },
          }, [icon(active ? 'eye' : 'eye-off', { size: 11 })]),
        ]);
        const summaryEl = sw
          ? el('div', { class: `result-probe-sweep-summary${sw.hasCrossing ? ' is-crossed' : ''}` }, [
            makeStatToggle('showMaxLabel', 'Max', formatSweepValue(sw.max), showMaxLabel),
            makeStatToggle('showAvgLabel', 'Avg', formatSweepValue(sw.mean), showAvgLabel),
          ])
          : el('div', { class: 'result-probe-sweep-summary', text: `No ${axisName} span on Face #${probe.endFaceId}` });

        const showDatumDot = cfg.showDatumDot !== false;
        const datumDotBtn = el('button', {
          type: 'button',
          class: `result-probe-ghost-btn result-probe-datum-dot-btn${showDatumDot ? ' is-active' : ''}`,
          'aria-pressed': String(showDatumDot),
          'aria-label': showDatumDot ? 'Hide sweep datum dot' : 'Show sweep datum dot',
          title: showDatumDot
            ? 'Datum dot shown (drag to reposition comb) — click to hide'
            : 'Datum dot hidden — click to show for repositioning',
          onclick: () => {
            cfg.showDatumDot = !showDatumDot;
            renderCard();
            syncViewer();
            notifyPersist();
          },
        }, [icon('target', { size: 12 })]);

        const isolated = isolatedProbeId === probe.id;
        const isolateBtn = onIsolateSweep
          ? el('button', {
            type: 'button',
            class: `result-probe-ghost-btn result-probe-isolate-btn${isolated ? ' is-active' : ''}`,
            'aria-pressed': String(isolated),
            'aria-label': isolated ? 'Exit face sweep isolation' : 'Isolate sweep faces and comb',
            title: isolated
              ? 'Show full model (Esc)'
              : 'Isolate deformed face, unloaded datum face, and comb',
            onclick: () => {
              isolatedProbeId = isolated ? null : probe.id;
              syncIsolation();
              renderCard();
            },
          }, [icon('focus', { size: 12 })])
          : null;

        trNodes.push(
          el('tr', {
            class: `probe-item-head-row result-probe-row is-sweep${isolated ? ' is-isolated' : ''}`,
            'data-probe-id': String(probe.id),
            onpointerenter: () => { if (!isolated) onHighlightFace?.(probe.endFaceId); },
            onpointerleave: () => onHighlightFace?.(null),
          }, [
            el('td', { colspan: '3' }, [
              el('div', { class: 'probe-item-head' }, [
                sweepSwatchBtn,
                el('span', { class: 'result-probe-sweep-title', text: `Face sweep · #${probe.endFaceId}` }),
                el('span', { class: 'result-probe-row-actions' }, [datumDotBtn, isolateBtn, removeBtn]),
              ]),
            ]),
          ]),
          el('tr', {
            class: 'probe-sweep-row',
            onpointerenter: () => { if (!isolated) onHighlightFace?.(probe.endFaceId); },
            onpointerleave: () => onHighlightFace?.(null),
          }, [
            el('td', { colspan: '3' }, [
              el('div', { class: 'result-probe-sweep' }, [
                el('div', { class: 'result-probe-sweep-controls' }, [
                  el('span', { class: 'result-probe-sweep-measure-label', text: 'Spine' }),
                  el('span', { class: 'result-probe-axis-group' }, axisButtons),
                  el('span', { class: 'result-probe-sweep-density' }, [densityInput, modeBtn]),
                ]),
                el('div', { class: 'result-probe-sweep-measure' }, [
                  el('span', { class: 'result-probe-sweep-measure-label', text: 'Teeth' }),
                  el('span', { class: 'result-probe-axis-group' }, measureButtons),
                  measureSignBtn,
                ]),
                el('div', { class: 'result-probe-sweep-measure' }, [
                  el('span', { class: 'result-probe-sweep-measure-label', text: 'Label' }),
                  el('span', { class: 'result-probe-axis-group' }, labelAlignButtons),
                ]),
                summaryEl,
              ]),
            ]),
          ]),
        );
        continue;
      }

      const [dx, dy, dz] = probe.displacement;
      const titleText = probe.name ?? `Point probe ${index + 1}`;
      const titleBtn = el('button', {
        type: 'button',
        class: 'result-probe-title',
        'aria-label': `Rename point probe — ${titleText}`,
        title: 'Click to rename',
        text: titleText,
        onclick: (event) => beginRename(probe, event.currentTarget),
      });
      const swatchBtn = el('button', {
        type: 'button',
        class: 'result-probe-swatch-btn',
        'aria-label': `Change color for ${titleText}`,
        title: 'Change color',
        onclick: (event) => {
          event.stopPropagation();
          openProbeColorPicker({
            anchorEl: event.currentTarget,
            currentColor: probe.color,
            usedColors: currentUsedColors(),
            onSelect: (color) => setProbeColor(probe.id, color),
          });
        },
      }, [el('span', { class: 'result-probe-swatch', style: `--probe-color: ${probe.color};`, 'aria-hidden': 'true' })]);

      const remaining = [...defsById.values()]
        .filter((def) => !probe.fields.some((entry) => entry.field_id === def.id));
      const addFieldBtn = remaining.length
        ? el('button', {
          type: 'button',
          class: 'result-probe-ghost-btn probe-head-action',
          'aria-label': `Add field to ${titleText}`,
          title: 'Add field',
          onclick: (event) => {
            event.stopPropagation();
            openProbeAddFieldMenu({
              anchorEl: event.currentTarget,
              fields: remaining,
              onSelect: (fieldId) => { void addProbeField(probe, fieldId); },
            });
          },
        }, [icon('plus', { size: 12 })])
        : null;

      const pairBtn = onStartPair && probe.pairId == null
        ? el('button', {
          type: 'button',
          class: 'result-probe-ghost-btn probe-pair-text-btn',
          title: 'Place a manual counterpart probe on the other run',
          text: 'Pair',
          onclick: () => onStartPair(probe),
        })
        : null;

      const linkBtn = el('button', {
        type: 'button',
        class: `result-probe-ghost-btn result-probe-link${probe.linked ? ' is-linked' : ''}`,
        'aria-pressed': String(probe.linked),
        'aria-label': probe.linked
          ? `Unlink probe ${index + 1} endpoints`
          : `Relink probe ${index + 1} to one material point`,
        title: probe.linked
          ? 'Linked to one material point — click (or Alt-drag) to move endpoints independently'
          : 'Independent endpoints (span) — click to relink to end point',
        onclick: () => {
          if (probe.linked) {
            probe.linked = false;
          } else {
            probe.linked = true;
            probe.undeformed = probe.endUndeformed.slice();
            recomputeProbeDelta(probe);
          }
          renderCard();
          syncViewer();
          notifyPersist();
          notifyChange('link', probe);
        },
      }, [icon('link-2', { size: 11 })]);

      const pairTag = probe.pairId != null
        ? el('span', {
          class: 'result-probe-pair-tag mono',
          style: `--probe-color: ${probe.color};`,
          text: `#${probe.pairId}`,
        })
        : null;

      trNodes.push(el('tr', {
        class: `probe-item-head-row result-probe-row${probe.linked ? '' : ' is-unlinked'}`,
        'data-probe-id': String(probe.id),
      }, [
        el('td', { colspan: '3' }, [
          el('div', { class: 'probe-item-head' }, [
            swatchBtn,
            titleBtn,
            pairTag,
            !probe.linked ? el('span', { class: 'result-probe-span-tag', text: 'Span' }) : null,
            el('span', { class: 'result-probe-row-actions' }, [addFieldBtn, pairBtn, linkBtn, removeBtn]),
          ]),
        ]),
      ]));

      const selectedLabelIds = probe.pairId != null && probe.pairLabelFieldIds !== undefined
        ? probe.pairLabelFieldIds
        : probe.labelFieldIds;
      const labelIds = effectiveLabelFieldIds(selectedLabelIds, probe.fields);
      const hasDisplacementField = probe.fields.some((entry) => entry.field_id === 'displacement');

      if (!hasDisplacementField) {
        trNodes.push(el('tr', { class: 'probe-data-row is-geometric' }, [
          el('td', {}, [
            el('div', { class: 'probe-field-cell', title: `Movement · mm: ${formatDistanceMm(probe.magnitude)}` }, [
              el('span', { class: 'probe-cell-slot', 'aria-hidden': 'true' }),
              el('span', { class: 'probe-field-label', text: 'Movement' }),
              el('span', { class: 'compare-metric-unit', text: '· mm' }),
            ]),
          ]),
          el('td', { class: 'num mono', text: formatMatrixScalar(probe.magnitude) }),
          el('td', { class: 'probe-col-action' }),
        ]));
      }

      for (const entry of probe.fields) {
        const def = defsById.get(entry.field_id);
        const state = classifyFieldReading(entry, defsById);
        const valueText = state === 'unavailable'
          ? 'Unavail.'
          : state === 'unevaluated'
            ? '—'
            : formatMatrixScalar(entry.value);
        const labelled = labelIds.includes(entry.field_id);
        const isDisplacement = entry.field_id === 'displacement';
        const expanded = isDisplacement && expandedMovementProbes.has(probeKey);

        const chevronBtn = isDisplacement
          ? el('button', {
            type: 'button',
            class: 'result-probe-ghost-btn probe-expand-btn',
            'aria-expanded': String(expanded),
            'aria-label': expanded ? 'Collapse movement components' : 'Expand X, Y, Z movement components',
            title: expanded ? 'Hide ΔX / ΔY / ΔZ components' : 'Show ΔX / ΔY / ΔZ components',
            onclick: () => {
              if (expandedMovementProbes.has(probeKey)) expandedMovementProbes.delete(probeKey);
              else expandedMovementProbes.add(probeKey);
              renderCard();
            },
          }, [icon(expanded ? 'chevron-down' : 'chevron-right', { size: 11 })])
          : null;

        trNodes.push(el('tr', {
          class: `probe-data-row result-probe-field-chip is-${state}`,
        }, [
          el('td', {}, [
            el('div', {
              class: 'probe-field-cell',
              title: `${def?.label ?? entry.field_id}${def?.unit ? ` · ${def.unit}` : ''}: ${valueText}`,
            }, [
              el('button', {
                type: 'button',
                class: `result-probe-ghost-btn result-probe-field-label-toggle${labelled ? ' is-included' : ''}`,
                'aria-pressed': String(labelled),
                'aria-label': labelled
                  ? `Exclude ${def?.label ?? entry.field_id} from viewer labels on probe ${index + 1}`
                  : `Include ${def?.label ?? entry.field_id} in viewer labels on probe ${index + 1}`,
                title: labelled
                  ? (labelVisible
                    ? 'Shown in viewport label — click to hide'
                    : 'Selected for viewport labels — turn on Labels to display')
                  : 'Hidden from viewport labels — click to include',
                onclick: () => toggleProbeLabelField(probe, entry.field_id),
              }, [icon(labelled ? 'eye' : 'eye-off', { size: 11 })]),
              chevronBtn,
              el('span', { class: 'probe-field-label', text: def?.label ?? entry.field_id }),
              def?.unit ? el('span', { class: 'compare-metric-unit', text: `· ${def.unit}` }) : null,
            ]),
          ]),
          el('td', { class: `num mono${state !== 'ok' ? ' is-muted' : ''}`, text: valueText }),
          el('td', { class: 'probe-col-action' }, [
            el('button', {
              type: 'button',
              class: 'result-probe-ghost-btn result-probe-field-remove',
              'aria-label': `Remove ${def?.label ?? entry.field_id} reading from probe ${index + 1}`,
              title: 'Remove field',
              onclick: () => removeProbeField(probe, entry.field_id),
            }, [icon('x', { size: 10 })]),
          ]),
        ]));

        if (expanded) {
          for (const [axisLabel, axisClass, val] of [
            ['ΔX', 'probe-axis-x', dx],
            ['ΔY', 'probe-axis-y', dy],
            ['ΔZ', 'probe-axis-z', dz],
          ]) {
            trNodes.push(el('tr', { class: 'probe-axis-subrow' }, [
              el('td', {}, [
                el('span', { class: `probe-axis-indent ${axisClass}`, text: axisLabel }),
              ]),
              el('td', { class: 'num mono', text: formatSignedMm(val) }),
              el('td', { class: 'probe-col-action' }),
            ]));
          }
        }
      }
    }

    list.replaceChildren(...trNodes);
    const showScale = !sectionLabel && Math.abs(exaggeration - 1) > 0.01;
    scaleNote.hidden = !showScale;
    if (showScale) {
      scaleNote.textContent = `Bridge shown at ${formatNumber(exaggeration, 2)}× · values are true 1× movement.`;
    }
    if (activeDrag) {
      const axisName = activeDrag.lockAxis === 0 ? 'X' : activeDrag.lockAxis === 1 ? 'Y' : activeDrag.lockAxis === 2 ? 'Z' : null;
      dragHint.textContent = axisName
        ? `Locking ${axisName} (Δ${axisName} = 0)`
        : `${activeDrag.linked ? 'Linked drag' : `Independent ${activeDrag.side === 'start' ? 'unloaded' : 'result'} dot`} · Hold Z/X/Y to lock axis`;
      dragHint.hidden = false;
    } else if (showShortcutHint) {
      dragHint.textContent = 'Drag dots · Alt unlink · Hold X/Y/Z lock axis';
      dragHint.hidden = false;
    } else {
      dragHint.hidden = true;
    }
    card.classList.toggle('is-dragging', Boolean(activeDrag));
    card.hidden = false;
    if (wasHidden) place();
  }

  function recomputeProbeDelta(probe) {
    const endTrue = [
      probe.endUndeformed[0] + probe.endDisplacement[0],
      probe.endUndeformed[1] + probe.endDisplacement[1],
      probe.endUndeformed[2] + probe.endDisplacement[2],
    ];
    const delta = [
      endTrue[0] - probe.undeformed[0],
      endTrue[1] - probe.undeformed[1],
      endTrue[2] - probe.undeformed[2],
    ];
    probe.displacement = delta;
    probe.magnitude = Math.hypot(delta[0], delta[1], delta[2]);
  }

  /**
   * Build a point probe at one surface hit. Default field selection is the
   * currently displayed result field, frozen at creation.
   */
  function makeProbe(hit, colorIndex, { color = null, fieldIds = null, pairId = null } = {}) {
    const exactId = activeFieldId();
    const fields = fieldIds == null
      ? (exactId ? [{
        field_id: exactId,
        value: Number.isFinite(hit.fieldValue) ? hit.fieldValue : null,
      }] : [])
      : [...new Set(fieldIds)].slice(0, 16).map((fieldId) => ({ field_id: fieldId, value: null }));
    return {
      id: nextId++,
      probeId: newProbeId(),
      kind: 'point',
      linked: true,
      undeformed: hit.undeformed.slice(),
      endUndeformed: hit.undeformed.slice(),
      endDisplacement: hit.displacement.slice(),
      endFaceId: hit.faceId ?? null,
      datumFaceId: hit.faceId ?? null,
      displacement: hit.displacement.slice(),
      magnitude: hit.magnitude,
      fields,
      color: color ?? nextProbeColor(),
      name: null,
      labelFieldIds: null,
      pairId: pairId ?? null,
      fieldToken: 0,
    };
  }

  function makeSweepProbe(hit, colorIndex, { preview = false } = {}) {
    const datum = (hit.nearestOutline ?? hit.undeformed).slice();
    const deformedPt = [
      hit.undeformed[0] + hit.displacement[0],
      hit.undeformed[1] + hit.displacement[1],
      hit.undeformed[2] + hit.displacement[2],
    ];
    const refVec = [
      deformedPt[0] - datum[0],
      deformedPt[1] - datum[1],
      deformedPt[2] - datum[2],
    ];
    const probe = {
      id: preview ? null : nextId++,
      kind: 'sweep',
      preview,
      linked: false,
      undeformed: datum,
      datumFaceId: hit.faceId,
      endUndeformed: datum,
      endDisplacement: [0, 0, 0],
      endFaceId: hit.faceId,
      sweepRefVector: refVec,
      displacement: [0, 0, 0],
      magnitude: 0,
      color: nextProbeColor(),
      sweepConfig: {
        axis: 2,
        measureAxis: null,
        measureSign: 0,
        colorScale: null,
        colorScaleInvert: false,
        showDatumDot: true,
        showMaxLabel: true,
        showAvgLabel: true,
        labelAlign: 'center',
        mode: 'count',
        count: 10,
        stepMm: 1,
        signMode: 'reference',
      },
      sweep: null,
    };
    recomputeProbeSweep(probe);
    return probe;
  }

  /**
   * Refresh selected field readings for one probe. Uses the exact viewport
   * sample only for the field that matches `exactFieldId`; every other field
   * is sampled through onSampleField. With `onlyMissingReadings` (selection
   * changes that are not repositions — field adds and pair selection sync)
   * entries that already hold a finite reading stay frozen and only fields
   * without a value are sampled, per the frozen-at-creation contract above.
   * Guarded so stale drags, removals, or run changes cannot overwrite newer
   * values.
   */
  async function refreshProbeFields(probe, {
    exactFieldId = null,
    exactValue = null,
    point = null,
    faceId = null,
    onlyMissingReadings = false,
  } = {}) {
    if (!probe || probe.kind !== 'point' || !probe.fields.length) return;
    const token = (probe.fieldToken ?? 0) + 1;
    probe.fieldToken = token;
    const epoch = fieldEpoch;
    const sampled = await Promise.all(probe.fields.map(async (entry) => {
      if (entry.field_id === exactFieldId && Number.isFinite(exactValue)) {
        return [entry.field_id, exactValue];
      }
      if (onlyMissingReadings && Number.isFinite(entry.value)) {
        return [entry.field_id, entry.value];
      }
      if (!onSampleField) return [entry.field_id, entry.value];
      try {
        const value = await onSampleField({
          fieldId: entry.field_id,
          point,
          faceId: faceId ?? null,
        });
        return [entry.field_id, Number.isFinite(value) ? value : null];
      } catch {
        // A transient fetch failure is not evidence that the field is
        // unevaluated. Keep the last saved reading at this probe.
        return [entry.field_id, entry.value];
      }
    }));
    if (epoch !== fieldEpoch || probe.fieldToken !== token || !probes.includes(probe)) return;
    let changed = false;
    for (const [fieldId, value] of sampled) {
      const entry = probe.fields.find((item) => item.field_id === fieldId);
      if (entry && entry.value !== value) {
        entry.value = value;
        changed = true;
      }
    }
    if (!changed) return;
    renderCard();
    // Fresh readings change the viewer label text even though geometry did not.
    syncViewer();
    if (!activeDrag) notifyPersist();
    notifyChange(activeDrag ? 'drag' : 'fields', probe);
  }

  function removeProbeField(probe, fieldId) {
    if (!probe.fields.some((entry) => entry.field_id === fieldId)) return;
    probe.fields = probe.fields.filter((entry) => entry.field_id !== fieldId);
    renderCard();
    syncViewer();
    notifyPersist();
    notifyChange('fields', probe);
  }

  async function addProbeField(probe, fieldId) {
    if (!fieldId || probe.fields.length >= 16 || probe.fields.some((entry) => entry.field_id === fieldId)) return;
    probe.fields = [...probe.fields, { field_id: fieldId, value: null }];
    renderCard();
    syncViewer();
    notifyPersist();
    notifyChange('fields', probe);
    // Adding one field must not re-sample readings already frozen at this
    // probe; only the new entry lacks a value.
    await refreshProbeFields(probe, {
      point: probe.linked ? probe.undeformed : probe.endUndeformed,
      faceId: probe.endFaceId,
      onlyMissingReadings: true,
    });
  }

  function handleDrag(event) {
    if (!event) return;
    if (event.type === 'click') {
      // Deliberate click on a probe dot: notify without mutation/persistence.
      const probe = probes.find((item) => item.id === event.id);
      if (probe) onProbeClick?.({ probe, side: event.side ?? null });
      return;
    }
    if (event.type === 'start') {
      activeDrag = {
        id: event.id,
        side: event.side,
        linked: event.linked,
        lockAxis: event.lockAxis ?? null,
      };
      renderCard();
      return;
    }
    if (event.type === 'end') {
      const hadDrag = Boolean(activeDrag);
      activeDrag = null;
      renderCard();
      if (hadDrag) notifyPersist();
      return;
    }
    if (event.type === 'move') {
      const probe = probes.find((item) => item.id === event.id);
      if (!probe) return;
      if (probe.kind === 'sweep') {
        probe.undeformed = event.undeformed.slice();
        if (event.datumFaceId != null) probe.datumFaceId = event.datumFaceId;
        recomputeProbeSweep(probe);
        if (isolatedProbeId === probe.id) syncIsolation();
        activeDrag = {
          id: event.id,
          side: 'start',
          linked: false,
          lockAxis: event.lockAxis ?? null,
        };
        renderCard();
        syncViewer();
        return;
      }
      probe.linked = Boolean(event.linked);
      probe.undeformed = event.undeformed.slice();
      probe.endUndeformed = event.endUndeformed.slice();
      probe.endDisplacement = event.endDisplacement.slice();
      if (event.endFaceId != null) probe.endFaceId = event.endFaceId;
      if (event.datumFaceId != null) probe.datumFaceId = event.datumFaceId;
      recomputeProbeDelta(probe);
      activeDrag = {
        id: event.id,
        side: event.side,
        linked: probe.linked,
        lockAxis: event.lockAxis ?? null,
      };
      renderCard();
      syncViewer();
      notifyChange('drag', probe);
      const exact = Number.isFinite(event.fieldValue);
      const atStart = !probe.linked && event.side === 'start';
      void refreshProbeFields(probe, {
        exactFieldId: exact ? activeFieldId() : null,
        exactValue: event.fieldValue,
        point: atStart ? probe.undeformed : probe.endUndeformed,
        faceId: atStart ? (probe.datumFaceId ?? probe.endFaceId) : probe.endFaceId,
      });
    }
  }

  function clear({ persist = false } = {}) {
    fieldEpoch++;
    radialMenu.close();
    renameSession = null;
    previewProbe = null;
    sweepTooltip.hidden = true;
    activeDrag = null;
    isolatedProbeId = null;
    onIsolateSweep?.(null);
    onHighlightFace?.(null);
    const removed = visibleProbes();
    if (!removed.length) return;
    probes = allowSweeps ? [] : probes.filter((item) => item.kind === 'sweep');
    renderCard();
    syncViewer();
    for (const probe of removed) notifyChange('remove', probe);
    if (persist) notifyPersist();
  }

  function loadSavedProbes(records) {
    fieldEpoch++;
    radialMenu.close();
    renameSession = null;
    previewProbe = null;
    sweepTooltip.hidden = true;
    activeDrag = null;
    isolatedProbeId = null;
    onIsolateSweep?.(null);
    onHighlightFace?.(null);
    const items = Array.isArray(records) ? records : [];
    let assignedLegacyId = false;
    probes = items.flatMap((rec, idx) => {
      if (!rec || !Array.isArray(rec.undeformed) || rec.undeformed.length !== 3) return [];
      const kind = rec.kind === 'sweep' ? 'sweep' : 'point';
      const color = rec.color || PROBE_COLORS[idx % PROBE_COLORS.length];
      if (kind === 'sweep') {
        if (!Number.isInteger(rec.end_face_id)) return [];
        const cfg = rec.sweep_config ?? {};
        const probe = {
          id: nextId++,
          kind: 'sweep',
          preview: false,
          linked: false,
          undeformed: rec.undeformed.slice(0, 3),
          datumFaceId: Number.isInteger(rec.datum_face_id) ? rec.datum_face_id : rec.end_face_id,
          endUndeformed: rec.undeformed.slice(0, 3),
          endDisplacement: [0, 0, 0],
          endFaceId: rec.end_face_id,
          sweepRefVector: Array.isArray(rec.sweep_ref_vector) && rec.sweep_ref_vector.length === 3
            ? rec.sweep_ref_vector.slice(0, 3)
            : null,
          displacement: [0, 0, 0],
          magnitude: 0,
          color,
          sweepConfig: {
            axis: [0, 1, 2].includes(cfg.axis) ? cfg.axis : 2,
            measureAxis: [0, 1, 2].includes(cfg.measure_axis) && cfg.measure_axis !== ([0, 1, 2].includes(cfg.axis) ? cfg.axis : 2)
              ? cfg.measure_axis
              : null,
            measureSign: cfg.measure_sign === 1 || cfg.measure_sign === -1 ? cfg.measure_sign : 0,
            colorScale: typeof cfg.color_scale === 'string' && cfg.color_scale ? cfg.color_scale : null,
            colorScaleInvert: Boolean(cfg.color_scale_invert),
            showDatumDot: cfg.show_datum_dot !== false,
            showMaxLabel: cfg.show_max_label !== false,
            showAvgLabel: cfg.show_avg_label !== false,
            labelAlign: ['top', 'center', 'bottom'].includes(cfg.label_align) ? cfg.label_align : 'center',
            mode: cfg.mode === 'step' ? 'step' : 'count',
            count: Number.isFinite(cfg.count) ? Math.max(2, Math.min(80, Math.round(cfg.count))) : 10,
            stepMm: Number.isFinite(cfg.step_mm) && cfg.step_mm > 0 ? cfg.step_mm : 1,
            signMode: cfg.sign_mode === 'unsigned' ? 'unsigned' : 'reference',
          },
          sweep: null,
        };
        recomputeProbeSweep(probe);
        return [probe];
      }
      const endUndeformed = Array.isArray(rec.end_undeformed) && rec.end_undeformed.length === 3
        ? rec.end_undeformed.slice(0, 3)
        : rec.undeformed.slice(0, 3);
      const endDisplacement = Array.isArray(rec.end_displacement) && rec.end_displacement.length === 3
        ? rec.end_displacement.slice(0, 3)
        : [0, 0, 0];
      const savedProbeId = typeof rec.probe_id === 'string' && rec.probe_id ? rec.probe_id : null;
      if (!savedProbeId) assignedLegacyId = true;
      const probe = {
        id: nextId++,
        probeId: savedProbeId ?? newProbeId(),
        kind: 'point',
        linked: rec.linked !== false,
        undeformed: rec.undeformed.slice(0, 3),
        datumFaceId: Number.isInteger(rec.datum_face_id) ? rec.datum_face_id : null,
        endUndeformed,
        endDisplacement,
        endFaceId: Number.isInteger(rec.end_face_id) ? rec.end_face_id : null,
        displacement: [0, 0, 0],
        magnitude: 0,
        fields: normalizeFieldEntries(rec.fields),
        color,
        name: normalizeProbeName(rec.name),
        labelFieldIds: normalizeLabelFieldIds(rec.label_field_ids),
        pairId: null,
        fieldToken: 0,
      };
      recomputeProbeDelta(probe);
      return [probe];
    });
    renderCard();
    syncViewer();
    // Legacy point probes need a stable identity before Compare can reference
    // them from a pair sidecar. Persist the assigned id immediately.
    if (assignedLegacyId) notifyPersist();
  }

  function handleSweepHover(hit) {
    if (!hit || !hit.station) {
      sweepTooltip.hidden = true;
      return;
    }
    const hostRect = stageHost.getBoundingClientRect();
    const axisName = ['X', 'Y', 'Z'][hit.axis] ?? 'Z';
    const val = hit.station.signedDistance ?? hit.station.distance;
    sweepTooltip.textContent = `${formatSweepValue(val)} · ${axisName} ${formatNumber(hit.station.coord, 2)} mm`;
    sweepTooltip.classList.toggle('is-crossed', Boolean(hit.station.crossed));
    sweepTooltip.style.left = `${Math.round(hit.x - hostRect.left)}px`;
    sweepTooltip.style.top = `${Math.round(hit.y - hostRect.top - 10)}px`;
    sweepTooltip.hidden = false;
  }

  clearAllBtn.addEventListener('click', (event) => {
    if (sectionLabel) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (hidePairedProbes) {
      const standalone = visibleProbes().filter((probe) => probe.pairId == null);
      for (const probe of standalone) removeProbe(probe.id);
      return;
    }
    clear({ persist: true });
  });
  closeBtn?.addEventListener('click', () => clear({ persist: true }));

  // Render initial empty state when docked in a Results drawer.
  if (!floating && showEmptyState) renderCard();

  function openContextMenu({ anchor, hit, annotationsOnly = false }) {
    previewProbe = null;
    syncViewer();
    if (!hit) return false;

    if (annotationsOnly) {
      if (!onCreateAnnotation) return false;
      const annItems = [
        {
          id: 'ann-bore',
          code: 'Bore',
          label: 'Center',
          angleDeg: -90,
          color: '#f59e0b',
          title: 'Snap to cylinder center (or end face if solid)',
        },
        {
          id: 'ann-face',
          code: 'Face',
          label: 'Center',
          angleDeg: 0,
          color: '#38bdf8',
          title: 'Snap to face center (projected onto surface)',
        },
        {
          id: 'ann-point',
          code: 'Point',
          label: 'Here',
          angleDeg: 90,
          color: '#a78bfa',
          title: 'Place directly at the clicked surface point',
        },
        {
          id: 'ann-edge',
          code: 'Edge',
          label: 'Midpoint',
          angleDeg: 180,
          color: '#4ade80',
          title: 'Snap to nearest CAD edge midpoint',
        },
      ];
      radialMenu.open({
        anchor,
        title: 'Annotations',
        subtitle: hit.faceId != null ? `Face #${hit.faceId}` : 'Snap to feature',
        ariaLabel: 'Study annotation actions',
        note: 'Choose a feature type to snap a study annotation',
        items: annItems,
        onSelect: (item) => {
          if (item.id.startsWith('ann-')) {
            onCreateAnnotation(item.id.slice(4), hit);
          }
        },
      });
      return true;
    }

    const canSweep = allowSweeps && hit.faceId != null && Boolean(onComputeSweep);
    const rawItems = [
      {
        id: 'set',
        code: 'Probe',
        label: 'Set probe',
        color: nextProbeColor(),
        title: `Measure movement from unloaded outline (${formatDistanceMm(hit.magnitude)})`,
      },
      ...(canSweep ? [{
        id: 'sweep',
        code: 'Sweep',
        label: 'Face sweep',
        color: '#2dd4bf',
        title: `Sweep datum along axis across Face #${hit.faceId}`,
      }] : []),
      ...(visibleProbes().length ? [{
        id: 'add',
        code: '+ Probe',
        label: 'Add probe',
        color: nextProbeColor(),
        title: 'Pin another point probe alongside existing ones',
      }] : []),
      ...(onCreateAnnotation ? [{
        id: 'annotations',
        code: 'Annotate',
        label: 'Annotations',
        color: '#f59e0b',
        title: 'Drop a study annotation snapped to a CAD feature',
        submenuTitle: 'Annotations',
        submenuSubtitle: hit.faceId != null ? `Face #${hit.faceId}` : 'Snap to feature',
        submenuNote: 'Click a feature type to snap the study annotation',
        children: [
          {
            id: 'ann-bore',
            code: 'Bore',
            label: 'Center',
            angleDeg: -90,
            color: '#f59e0b',
            title: 'Snap to cylinder center (or end face if solid)',
          },
          {
            id: 'ann-face',
            code: 'Face',
            label: 'Center',
            angleDeg: 0,
            color: '#38bdf8',
            title: 'Snap to face center (projected onto surface)',
          },
          {
            id: 'ann-point',
            code: 'Point',
            label: 'Here',
            angleDeg: 90,
            color: '#a78bfa',
            title: 'Place directly at the clicked surface point',
          },
          {
            id: 'ann-edge',
            code: 'Edge',
            label: 'Midpoint',
            angleDeg: 180,
            color: '#4ade80',
            title: 'Snap to nearest CAD edge midpoint',
          },
        ],
      }] : []),
      ...(visibleProbes().length ? [{
        id: 'clear',
        code: 'Clear',
        label: 'Clear probes',
        color: '#ef4444',
        title: 'Remove all visible probes',
      }] : []),
    ];
    const items = rawItems.map((entry, idx) => ({
      ...entry,
      angleDeg: -90 + (idx * 360) / rawItems.length,
    }));

    radialMenu.open({
      anchor,
      title: 'Point probe',
      subtitle: formatDistanceMm(hit.magnitude),
      ariaLabel: 'Result point actions',
      note: canSweep ? 'Measure movement or sweep along face' : 'Measure movement at this point',
      items,
      onHover: (item) => {
        if (item?.id === 'set' || item?.id === 'add') {
          previewProbe = {
            kind: 'point',
            undeformed: hit.undeformed,
            displacement: hit.displacement,
            preview: true,
          };
          onHighlightFace?.(null);
        } else if (item?.id === 'sweep' && canSweep) {
          previewProbe = makeSweepProbe(hit, probes.length, { preview: true });
          onHighlightFace?.(hit.faceId);
        } else {
          previewProbe = null;
          onHighlightFace?.(null);
        }
        syncViewer();
      },
      onSelect: (item) => {
        previewProbe = null;
        onHighlightFace?.(null);
        if (item.id.startsWith('ann-')) {
          onCreateAnnotation?.(item.id.slice(4), hit);
          return;
        }
        let added = null;
        if (item.id === 'set') {
          const previous = probes;
          probes = allowSweeps ? [] : probes.filter((p) => p.kind === 'sweep');
          added = makeProbe(hit, 0);
          probes = [...probes, added];
          for (const prior of previous) {
            if (!probes.includes(prior)) notifyChange('remove', prior);
          }
        } else if (item.id === 'sweep' && canSweep) {
          probes = [...probes, makeSweepProbe(hit, probes.length)];
        } else if (item.id === 'add') {
          added = makeProbe(hit, probes.length);
          probes = [...probes, added];
        } else if (item.id === 'clear') {
          clear({ persist: true });
          return;
        }
        syncIsolation();
        renderCard();
        syncViewer();
        notifyPersist();
        if (added) {
          notifyChange('add', added);
          const exact = Number.isFinite(hit.fieldValue);
          void refreshProbeFields(added, {
            exactFieldId: exact ? activeFieldId() : null,
            exactValue: hit.fieldValue,
            point: added.undeformed,
            faceId: added.endFaceId,
          });
        }
      },
      onClose: () => {
        onHighlightFace?.(null);
        if (previewProbe) {
          previewProbe = null;
          syncViewer();
        }
      },
    });
    return true;
  }

  /**
   * Place a new point probe programmatically (Compare counterpart pairing).
   * Returns the created internal probe, or null for an invalid hit.
   */
  function addProbeAtHit(hit, { color = null, fieldIds = null, pairId = null } = {}) {
    if (!hit || !Array.isArray(hit.undeformed) || hit.undeformed.length !== 3
      || !Array.isArray(hit.displacement) || hit.displacement.length !== 3) return null;
    const probe = makeProbe(hit, probes.length, { color, fieldIds, pairId });
    probes = [...probes, probe];
    renderCard();
    syncViewer();
    notifyPersist();
    notifyChange('add', probe);
    const exact = Number.isFinite(hit.fieldValue);
    void refreshProbeFields(probe, {
      exactFieldId: exact ? activeFieldId() : null,
      exactValue: hit.fieldValue,
      point: probe.undeformed,
      faceId: probe.endFaceId,
    });
    return probe;
  }

  /**
   * Move an existing point probe to a new surface hit, preserving its stable
   * probe_id, selected fields, color, and pair display metadata. Returns the
   * probe, or null when the id is unknown, the probe is a sweep, or the hit
   * is invalid.
   */
  function repositionProbe(probeId, hit) {
    const probe = findProbe(probeId);
    if (!probe || probe.kind !== 'point') return null;
    if (!hit || !Array.isArray(hit.undeformed) || hit.undeformed.length !== 3
      || !Array.isArray(hit.displacement) || hit.displacement.length !== 3) return null;
    if (probe.linked) probe.undeformed = hit.undeformed.slice();
    probe.endUndeformed = hit.undeformed.slice();
    probe.endDisplacement = hit.displacement.slice();
    if (hit.faceId != null) probe.endFaceId = hit.faceId;
    if (hit.datumFaceId != null) probe.datumFaceId = hit.datumFaceId;
    recomputeProbeDelta(probe);
    renderCard();
    syncViewer();
    notifyPersist();
    notifyChange('drag', probe);
    const exact = Number.isFinite(hit.fieldValue);
    void refreshProbeFields(probe, {
      exactFieldId: exact ? activeFieldId() : null,
      exactValue: hit.fieldValue,
      point: hit.undeformed,
      faceId: probe.endFaceId,
    });
    return probe;
  }

  /**
   * Replace a probe's selected field set. Readings already frozen on the
   * probe stay untouched; only newly selected fields without a value are
   * sampled. Unknown ids stay in the list as 'Unavailable' entries so saved
   * records survive.
   */
  async function updateProbeFields(probeId, fieldIds) {
    const probe = findProbe(probeId);
    if (!probe || probe.kind !== 'point') return probe;
    const ids = [...new Set((Array.isArray(fieldIds) ? fieldIds : [])
      .filter((id) => typeof id === 'string' && id))].slice(0, 16);
    probe.fields = ids.map((id) => ({
      field_id: id,
      value: probe.fields.find((entry) => entry.field_id === id)?.value ?? null,
    }));
    renderCard();
    syncViewer();
    notifyPersist();
    notifyChange('fields', probe);
    await refreshProbeFields(probe, {
      point: probe.linked ? probe.undeformed : probe.endUndeformed,
      faceId: probe.endFaceId,
      onlyMissingReadings: true,
    });
    return probe;
  }

  /**
   * Set a point probe's persisted display name. Empty/blank input restores
   * the default `Point probe N` title (name becomes null). Emits
   * onProbeChange({ type: 'name', probe }).
   */
  function renameProbe(probeId, name) {
    const probe = findProbe(probeId);
    if (!probe || probe.kind !== 'point') return null;
    const next = normalizeProbeName(name);
    if ((probe.name ?? null) === next) return probe;
    probe.name = next;
    renderCard();
    syncViewer();
    notifyPersist();
    notifyChange('name', probe);
    return probe;
  }

  /** Swap a row title for an inline text editor until Enter/blur/Escape. */
  function beginRename(probe, anchor) {
    if (!anchor?.parentElement) return;
    const input = el('input', {
      type: 'text',
      class: 'result-probe-title-input',
      value: probe.name ?? '',
      maxlength: '80',
      'aria-label': 'Rename point probe',
    });
    anchor.replaceWith(input);
    input.focus();
    input.select();
    let finished = false;
    const finish = (save) => {
      if (finished) return;
      finished = true;
      renameSession = null;
      if (save) renameProbe(probe.id, input.value);
      renderCard();
    };
    renameSession = { probeId: probe.id };
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        finish(true);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      }
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (event) => event.stopPropagation());
  }

  /**
   * Set which pinned fields appear in the viewer value labels. null restores
   * the legacy default (first pinned field), [] hides all labels, an array
   * selects up to 16 unique ids. Never changes the pinned field list and
   * never samples. Emits onProbeChange({ type: 'labelFields', probe }).
   */
  function setProbeLabelFields(probeId, fieldIds) {
    const probe = findProbe(probeId);
    if (!probe || probe.kind !== 'point') return null;
    const next = fieldIds == null ? null : normalizeLabelFieldIds(fieldIds);
    const pairOverride = probe.pairId != null && probe.pairLabelFieldIds !== undefined;
    if (sameLabelFieldIds(probe.labelFieldIds, next)
      && (!pairOverride || sameLabelFieldIds(probe.pairLabelFieldIds, next))) return probe;
    probe.labelFieldIds = next;
    renderCard();
    syncViewer();
    notifyPersist();
    notifyChange('labelFields', probe);
    return probe;
  }

  /** Include/exclude one pinned field in the viewer value labels. */
  function toggleProbeLabelField(probe, fieldId) {
    const selected = probe.pairId != null && probe.pairLabelFieldIds !== undefined
      ? probe.pairLabelFieldIds
      : probe.labelFieldIds;
    const current = effectiveLabelFieldIds(selected, probe.fields);
    const next = current.includes(fieldId)
      ? current.filter((id) => id !== fieldId)
      : [...current, fieldId];
    setProbeLabelFields(probe.id, next);
  }

  /**
   * Attach or update pair display metadata. `color` persists with the probe;
   * `pairId`, `name`, and `labelFieldIds` are ephemeral pair-owned overrides
   * (never serialized) and null clears them. Compare sets these on both
   * paired probes so each side shows the pair's effective name and labelled
   * fields; the probe's own `name`/`labelFieldIds` are untouched.
   */
  function setProbePairMeta(probeId, meta = {}) {
    const probe = findProbe(probeId);
    if (!probe) return null;
    if (meta && 'pairId' in meta) {
      probe.pairId = meta.pairId ?? null;
      if (probe.pairId == null) {
        if (!('name' in meta)) probe.pairName = undefined;
        if (!('labelFieldIds' in meta)) probe.pairLabelFieldIds = undefined;
      }
    }
    if (meta && 'name' in meta) probe.pairName = meta.name ?? null;
    if (meta && 'labelFieldIds' in meta) {
      probe.pairLabelFieldIds = normalizeLabelFieldIds(meta.labelFieldIds);
    }
    const color = meta?.color;
    let colorChanged = false;
    if (typeof color === 'string' && color && color !== probe.color) {
      probe.color = color;
      colorChanged = true;
    }
    renderCard();
    syncViewer();
    if (colorChanged) notifyPersist();
    notifyChange('color', probe);
    return probe;
  }

  function setProbeColor(probeId, color) {
    const probe = findProbe(probeId);
    if (!probe || typeof color !== 'string' || !color.trim()) return null;
    const next = color.trim();
    if (probe.color === next) return probe;
    probe.color = next;
    renderCard();
    syncViewer();
    notifyPersist();
    notifyChange('color', probe);
    return probe;
  }

  function removeProbe(probeId) {
    const probe = findProbe(probeId);
    if (!probe) return null;
    if (renameSession?.probeId === probe.id) renameSession = null;
    probes = probes.filter((item) => item !== probe);
    syncIsolation();
    renderCard();
    syncViewer();
    notifyPersist();
    notifyChange('remove', probe);
    return probe;
  }

  return {
    openContextMenu,
    handleDrag,
    handleSweepHover,
    loadSavedProbes,
    clear,
    closeMenu: () => radialMenu.close(),
    setExaggeration(value) {
      exaggeration = Number.isFinite(value) ? value : 1;
      if (visibleProbes().length) renderCard();
    },
    setActiveField(meta) {
      activeFieldMeta = meta ?? null;
    },
    getProbes: () => probes.slice(),
    getVisibleProbes: () => visibleProbes().slice(),
    getProbe: (probeId) => findProbe(probeId),
    removeProbe,
    updateProbeFields,
    setProbePairMeta,
    addProbeAtHit,
    repositionProbe,
    renameProbe,
    setProbeColor,
    setProbeLabelFields,
    /** Re-push viewer item copies (displayName/labelLines) after viewer recreation. */
    refreshViewer: () => syncViewer(),
    /** Re-render card and viewer after async resources (e.g. palettes) finish loading. */
    refresh() {
      if (!probes.length) return;
      renderCard();
      syncViewer();
    },
    /** Remembered value-label visibility from the card header toggle. */
    getLabelVisibility: () => labelVisible,
    setLabelVisibility,
    /** Ephemeral master visibility for all viewport probe overlays. */
    getOverlayVisibility: () => overlaysVisible,
    setOverlayVisibility,
    destroy() {
      radialMenu.destroy();
      observer.disconnect();
      document.removeEventListener('keydown', onKeyDown);
      card.remove();
      sweepTooltip.remove();
    },
  };
}
