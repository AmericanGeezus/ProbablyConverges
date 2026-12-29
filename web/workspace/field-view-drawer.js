// Right-rail "Field view" drawer for analytical display controls that change
// how field data is filtered or rescaled (e.g. value exclusion thresholds).
// Presentation-only: never alters physical inputs, solver outputs, or Summary peaks.

import { formatNumber } from '../number-format.js';
import { el, icon } from './dom.js';
import { cheatsheetById, cheatsheetForField } from '../intuition-data.js';
import {
  computeFilteredStats,
  computeScaleDistribution,
  roundRangeValue,
} from './scale-control.js';
import {
  activeFieldFilter,
  APPLIED_SUPPORTS_FIELD,
  focusedResultInstances,
  SETUP_SUPPORTS_FIELD,
  showingMaterialAppearance,
  visibleGlobalRange,
} from './state.js';

function kvRow(label, value, { strong = false } = {}) {
  return el('div', { class: 'fv-kv-row' }, [
    el('span', { class: 'fv-kv-key', text: label }),
    el('span', { class: `fv-kv-val${strong ? ' is-strong' : ''}`, text: value }),
  ]);
}

const EXCLUDED_COLOR_PRESETS = [
  ['#1d2530', 'Dark charcoal (recedes on dark palettes)'],
  ['#4b5563', 'Neutral slate'],
  ['#94a3b8', 'Light gray'],
];

/**
 * Create the Results "Field view" right-rail drawer.
 * @param {HTMLElement} root
 * @param {{
 *   setFieldFilter: (filter: {min: number|null, max: number|null}|null) => void,
 *   setResultScaleMode?: (mode: 'global'|'per-body') => void,
 *   setAppearance?: (patch: Record<string, any>) => void,
 * }} actions
 */
export function createFieldViewDrawer(root, actions) {
  const emptyHint = el('p', { class: 'hint' });

  // Active field context card
  const contextFieldName = el('div', { class: 'fv-field-name' });
  const contextFullRange = el('div', { class: 'fv-field-range' });
  // Reference-card triggers for the active field; the popover is wired globally
  // through [data-cheatsheet]. Buttons persist so an open card keeps its anchor.
  const referenceBtn = el('button', { type: 'button', class: 'tool-btn fv-reference-btn', dataset: { cheatsheetContext: 'results' } }, [
    icon('scale', { size: 12 }),
    el('span'),
  ]);
  const layerReferenceBtn = el('button', { type: 'button', class: 'tool-btn fv-reference-btn', dataset: { cheatsheetContext: 'results' } }, [
    icon('scale', { size: 12 }),
    el('span'),
  ]);
  const referenceRow = el('div', { class: 'fv-reference-row' }, [referenceBtn, layerReferenceBtn]);
  const contextCard = el('div', { class: 'fv-context-card' }, [contextFieldName, contextFullRange, referenceRow]);
  const LAYER_ACTION_FIELDS = new Set(['layer_opening', 'layer_shear', 'layer_demand']);
  function setReferenceButton(button, cardId) {
    const card = cardId ? cheatsheetById(cardId) : null;
    button.hidden = !card;
    if (!card) return;
    button.dataset.cheatsheet = cardId;
    button.lastElementChild.textContent = card.title;
    button.title = `Open the ${card.title} reference card`;
    button.setAttribute('aria-label', `${card.title} reference card`);
  }

  // Value exclusion section
  const exclusionTitle = el('div', { class: 'result-section-label summary-label-wrap' }, [
    el('span', { text: 'Value exclusion' }),
    el('button', {
      type: 'button',
      class: 'help-q summary-help-q',
      dataset: { glossary: 'scale-and-filter' },
      'aria-label': 'Explain scale and value exclusion in the glossary',
      title: 'Explain scale and value exclusion in the glossary',
    }, [icon('circle-question-mark', { size: 12 })]),
  ]);
  const exclusionHint = el('p', {
    class: 'hint fv-hint',
    text: 'Mask out values outside these limits and redraw the color scale across the remaining data.',
  });

  const maxLabelText = el('span', { text: 'Drop above' });
  const maxInput = el('input', {
    class: 'form-control fv-num-input',
    type: 'number',
    step: 'any',
    placeholder: 'No ceiling',
  });
  const minLabelText = el('span', { text: 'Drop below' });
  const minInput = el('input', {
    class: 'form-control fv-num-input',
    type: 'number',
    step: 'any',
    placeholder: 'No floor',
  });
  const validationNote = el('p', { class: 'fv-error', hidden: '' });

  const applyBtn = el('button', { type: 'submit', class: 'tool-btn setup-confirm', text: 'Apply' });
  const clearBtn = el('button', {
    type: 'button',
    class: 'tool-btn',
    onclick: () => actions.setFieldFilter(null),
  }, [icon('rotate-ccw', { size: 12 }), 'Clear']);

  const preset99Btn = el('button', { type: 'button', class: 'legend-chip-btn', text: 'Drop top 1%' });
  const preset95Btn = el('button', { type: 'button', class: 'legend-chip-btn', text: 'Drop top 5%' });
  const presetRow = el('div', { class: 'fv-preset-row' }, [preset99Btn, preset95Btn]);

  // Configurable color for dropped/excluded surface regions
  const colorInput = el('input', {
    class: 'form-color fv-color-input',
    type: 'color',
    value: '#1d2530',
    'aria-label': 'Excluded value color',
    title: 'Choose color for excluded values',
  });
  colorInput.addEventListener('input', () => {
    actions.setAppearance?.({ excluded_value_color: colorInput.value });
  });
  const colorHexLabel = el('span', { class: 'fv-color-hex', text: '#1d2530' });
  const swatchButtons = EXCLUDED_COLOR_PRESETS.map(([hex, label]) => {
    const btn = el('button', {
      type: 'button',
      class: 'fv-color-dot',
      title: label,
      'aria-label': label,
      onclick: () => actions.setAppearance?.({ excluded_value_color: hex }),
    });
    btn.style.background = hex;
    return { hex, btn };
  });
  const colorRow = el('div', { class: 'fv-color-row' }, [
    el('span', { class: 'fv-color-label', text: 'Excluded color' }),
    el('div', { class: 'fv-color-controls' }, [
      ...swatchButtons.map(({ btn }) => btn),
      colorInput,
      colorHexLabel,
    ]),
  ]);

  const form = el('form', { class: 'fv-form' }, [
    el('label', { class: 'fv-field' }, [maxLabelText, maxInput]),
    el('label', { class: 'fv-field' }, [minLabelText, minInput]),
    validationNote,
    el('div', { class: 'fv-actions' }, [applyBtn, clearBtn]),
    presetRow,
    colorRow,
  ]);

  // Live impact summary when filter is active
  const impactTitle = el('div', { class: 'result-section-label', text: 'Active filter impact' });
  const impactRows = el('div', { class: 'fv-impact-rows' });
  const impactNote = el('p', {
    class: 'hint fv-provenance-note',
    text: 'Display filter only — solver numbers and Summary peaks are unchanged.',
  });
  const impactSection = el('div', { class: 'fv-impact-section', hidden: '' }, [
    impactTitle,
    impactRows,
    impactNote,
  ]);

  // Scale scope mirror for assemblies
  const scopeTitle = el('div', { class: 'result-section-label', text: 'Assembly color scope' });
  const scopeGlobalBtn = el('button', {
    type: 'button',
    class: 'legend-scale-btn',
    text: 'Global',
    onclick: () => actions.setResultScaleMode?.('global'),
  });
  const scopePerBodyBtn = el('button', {
    type: 'button',
    class: 'legend-scale-btn',
    text: 'Per body',
    onclick: () => actions.setResultScaleMode?.('per-body'),
  });
  const scopeSection = el('div', { class: 'fv-scope-section', hidden: '' }, [
    scopeTitle,
    el('div', { class: 'legend-scale-mode', role: 'group', 'aria-label': 'Assembly color scope' }, [
      scopeGlobalBtn,
      scopePerBodyBtn,
    ]),
  ]);

  const controlsBody = el('div', { class: 'fv-body' }, [
    contextCard,
    exclusionTitle,
    exclusionHint,
    form,
    impactSection,
    scopeSection,
  ]);

  root.replaceChildren(emptyHint, controlsBody);

  let distSig = '';
  let cachedDist = { percentile: null, p95: null };
  let lastSyncedFilterSig = '';
  let currentBase = null;

  function parseOptional(input) {
    const raw = input.value.trim();
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : NaN;
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const min = parseOptional(minInput);
    const max = parseOptional(maxInput);
    if (Number.isNaN(min) || Number.isNaN(max)) {
      validationNote.textContent = 'Enter a valid number or leave blank.';
      validationNote.hidden = false;
      return;
    }
    if (min != null && max != null && max <= min) {
      validationNote.textContent = 'Drop-above ceiling must be greater than drop-below floor.';
      validationNote.hidden = false;
      return;
    }
    validationNote.hidden = true;
    actions.setFieldFilter(min == null && max == null ? null : { min, max });
  });

  preset99Btn.addEventListener('click', () => {
    if (!currentBase || cachedDist.percentile == null) return;
    const max = roundRangeValue(cachedDist.percentile, currentBase.max - currentBase.min);
    actions.setFieldFilter({ min: null, max });
  });

  preset95Btn.addEventListener('click', () => {
    if (!currentBase || cachedDist.p95 == null) return;
    const max = roundRangeValue(cachedDist.p95, currentBase.max - currentBase.min);
    actions.setFieldFilter({ min: null, max });
  });

  return {
    render(state) {
      const run = state.run;
      const fields = run?.fields ?? [];
      const fieldId = run?.fieldId;
      const field = fields.find((entry) => entry.id === fieldId);
      const materialView = showingMaterialAppearance(run);
      const nonNumerical =
        !run ||
        !fieldId ||
        materialView ||
        fieldId === SETUP_SUPPORTS_FIELD ||
        fieldId === APPLIED_SUPPORTS_FIELD ||
        run.resultPicker === 'section' ||
        !run.exterior?.values?.length;

      const baseRange = nonNumerical ? null : (visibleGlobalRange(run) ?? run.range ?? null);
      currentBase = baseRange;

      if (nonNumerical || !baseRange || !(baseRange.max > baseRange.min)) {
        controlsBody.hidden = true;
        emptyHint.hidden = false;
        if (run?.loading) {
          emptyHint.className = 'hint';
          emptyHint.textContent = 'Loading run…';
        } else if (run?.fieldLoading) {
          emptyHint.className = 'hint';
          emptyHint.textContent = 'Loading field…';
        } else if (run?.error) {
          emptyHint.className = 'hint error-text';
          emptyHint.textContent = `Could not load run: ${run.error}`;
        } else {
          emptyHint.className = 'hint';
          emptyHint.textContent = !run
            ? 'Open a completed run to filter field values.'
            : run.resultPicker === 'section'
              ? 'Value exclusion applies to exterior surface field views.'
              : 'Switch to a numerical result field (stress, movement, or layer indicator) to filter values.';
        }
        return;
      }

      emptyHint.hidden = true;
      emptyHint.className = 'hint';
      controlsBody.hidden = false;

      const unit = field?.unit ?? '';
      const unitSuffix = unit ? ` ${unit}` : '';
      contextFieldName.textContent = field ? (unit ? `${field.label} · ${unit}` : field.label) : fieldId;
      contextFullRange.textContent = `Full data: ${formatNumber(baseRange.min, 2)} → ${formatNumber(baseRange.max, 2)}${unitSuffix}`;
      setReferenceButton(referenceBtn, cheatsheetForField(fieldId)?.id);
      setReferenceButton(layerReferenceBtn, LAYER_ACTION_FIELDS.has(fieldId) ? 'layer-actions' : null);
      maxLabelText.textContent = unit ? `Drop above · ${unit}` : 'Drop above';
      minLabelText.textContent = unit ? `Drop below · ${unit}` : 'Drop below';
      maxInput.placeholder = `No ceiling (${formatNumber(baseRange.max, 2)})`;
      minInput.placeholder = `No floor (${formatNumber(baseRange.min, 2)})`;

      const nextDistSig = `${run.id}:${fieldId}:${baseRange.min}:${baseRange.max}:${run.exterior.values.length}`;
      if (nextDistSig !== distSig) {
        distSig = nextDistSig;
        cachedDist = computeScaleDistribution(run.exterior.values, baseRange.min, baseRange.max, undefined, undefined, run.exterior.notEvaluated);
      }

      const span = baseRange.max - baseRange.min;
      const hasP99 = cachedDist.percentile != null && cachedDist.percentile < baseRange.max - span * 0.005;
      const hasP95 = cachedDist.p95 != null && cachedDist.p95 < baseRange.max - span * 0.005;
      preset99Btn.disabled = !hasP99;
      preset95Btn.disabled = !hasP95;
      preset99Btn.title = hasP99
        ? `Exclude values above ${formatNumber(cachedDist.percentile, 2)}${unitSuffix} (top 1%)`
        : 'No distinct top 1% spike to exclude';
      preset95Btn.title = hasP95
        ? `Exclude values above ${formatNumber(cachedDist.p95, 2)}${unitSuffix} (top 5%)`
        : 'No distinct top 5% tail to exclude';

      const filter = activeFieldFilter(run);
      const filterSig = `${run.id}:${fieldId}:${filter?.min ?? ''}:${filter?.max ?? ''}`;
      if (filterSig !== lastSyncedFilterSig) {
        lastSyncedFilterSig = filterSig;
        validationNote.hidden = true;
        if (document.activeElement !== minInput) {
          minInput.value = filter?.min != null ? String(filter.min) : '';
        }
        if (document.activeElement !== maxInput) {
          maxInput.value = filter?.max != null ? String(filter.max) : '';
        }
      }
      clearBtn.disabled = !filter;

      const stats = filter ? computeFilteredStats(run.exterior.values, baseRange, filter, run.exterior.notEvaluated) : null;
      impactSection.hidden = !stats;
      if (stats) {
        const pct = stats.totalCount > 0 ? (100 * stats.includedCount) / stats.totalCount : 0;
        const rows = [
          kvRow(
            'Included surface',
            `${formatNumber(pct, 1)}% (${stats.includedCount.toLocaleString()} / ${stats.totalCount.toLocaleString()})`,
            { strong: true },
          ),
        ];
        if (stats.minCut != null) {
          rows.push(kvRow(`Excluded < ${formatNumber(stats.minCut, 2)}${unitSuffix}`, `${stats.excludedBelow.toLocaleString()} pts`));
        }
        if (stats.maxCut != null) {
          rows.push(kvRow(`Excluded > ${formatNumber(stats.maxCut, 2)}${unitSuffix}`, `${stats.excludedAbove.toLocaleString()} pts`));
        }
        if (stats.includedRange) {
          rows.push(
            kvRow(
              'Redrawn scale',
              `${formatNumber(stats.includedRange.min, 2)} → ${formatNumber(stats.includedRange.max, 2)}${unitSuffix}`,
            ),
          );
        } else {
          rows.push(kvRow('Redrawn scale', 'All points excluded'));
        }
        impactRows.replaceChildren(...rows);
      }

      const excludedColor = (state.appearance?.excluded_value_color ?? '#1d2530').toLowerCase();
      if (document.activeElement !== colorInput) colorInput.value = excludedColor;
      colorHexLabel.textContent = excludedColor;
      for (const { hex, btn } of swatchButtons) {
        const active = hex === excludedColor;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      }

      const hasInstanceRanges = Boolean(run.exterior?.instanceRanges) && focusedResultInstances(run).length === 0;
      const scaleMode = state.resultScaleMode ?? 'global';
      scopeSection.hidden = !hasInstanceRanges;
      scopeGlobalBtn.classList.toggle('active', scaleMode !== 'per-body');
      scopeGlobalBtn.setAttribute('aria-pressed', String(scaleMode !== 'per-body'));
      scopePerBodyBtn.classList.toggle('active', scaleMode === 'per-body');
      scopePerBodyBtn.setAttribute('aria-pressed', String(scaleMode === 'per-body'));
    },
  };
}
