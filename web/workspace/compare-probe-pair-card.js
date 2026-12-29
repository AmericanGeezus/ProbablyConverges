import { el, icon } from './dom.js';
import { formatNumber } from '../number-format.js';
import { comparePairDisplayName } from './compare-probe-pairs.js';
import { effectiveLabelFieldIds } from './result-probe-records.js';
import { openProbeColorPicker } from './probe-color-picker.js';
import { openProbeAddFieldMenu } from './probe-field-picker.js';

function formatValue(value, available = true) {
  if (!available) return 'Unavail.';
  if (!Number.isFinite(value)) return '—';
  if (value === 0) return '0';
  const abs = Math.abs(value);
  if (abs < 0.01) return value < 0 ? '>−0.01' : '<0.01';
  return `${value < 0 ? '−' : ''}${formatNumber(abs, 2)}`;
}

function formatSigned(value) {
  if (!Number.isFinite(value)) return '—';
  if (Math.abs(value) < 0.005) return '0';
  const sign = value > 0 ? '+' : '−';
  const abs = Math.abs(value);
  const magnitude = abs < 0.01 ? '<0.01' : formatNumber(abs, 2);
  return `${sign}${magnitude}`;
}

function editablePairName(pair, onRenamePair, onStart, onFinish) {
  const defaultName = comparePairDisplayName(pair);
  const button = el('button', {
    type: 'button',
    class: 'compare-probe-pair-name',
    title: 'Click to rename pair',
    text: defaultName,
    onclick: () => {
      const input = el('input', {
        type: 'text',
        class: 'compare-probe-pair-name-input mono',
        value: pair.name ?? '',
        placeholder: defaultName,
        'aria-label': `Rename ${defaultName}`,
        maxlength: '80',
      });
      let finished = false;
      const finish = (save) => {
        if (finished) return;
        finished = true;
        onFinish?.();
        if (save) onRenamePair?.(pair, input.value);
        else input.replaceWith(button);
      };
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          finish(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      });
      input.addEventListener('blur', () => finish(true));
      button.replaceWith(input);
      onStart?.(input);
      input.focus();
      input.select();
    },
  });
  return button;
}

/**
 * Continuous, collapsible Pairs matrix shared across both Compare panes.
 * Uses a single aligned table across all pairs with per-pair expandable
 * ΔX / ΔY / ΔZ movement component rows.
 */
export function createCompareProbePairCard(host, {
  idPrefix,
  onUnpair = null,
  onRenamePair = null,
  onChangeColor = null,
  onAddField = null,
  onRemoveField = null,
  onToggleLabelField = null,
}) {
  let renameSession = null;
  let lastRenderArgs = null;
  const expandedMovementPairs = new Set(); // pair.id strings; collapsed by default

  const placement = el('div', { class: 'compare-probe-placement', hidden: '' }, [
    el('strong', { class: 'compare-probe-placement-title' }),
    el('span', { class: 'compare-probe-placement-hint', text: 'Click the matching location · Esc to cancel' }),
    el('button', {
      type: 'button', class: 'result-probe-ghost-btn compare-probe-placement-cancel', text: 'Cancel',
    }),
  ]);

  const thead = el('thead', {}, [
    el('tr', {}, [
      el('th', { text: 'Field' }),
      el('th', { class: 'num', text: 'Baseline' }),
      el('th', { class: 'num', text: 'Variant' }),
      el('th', { class: 'num', text: 'Δ' }),
      el('th', { class: 'probe-col-action', 'aria-hidden': 'true' }),
    ]),
  ]);
  const tbody = el('tbody');
  const table = el('table', {
    class: 'compare-table probe-matrix probe-pairs-matrix',
    'aria-label': 'Paired point probe measurements',
  }, [thead, tbody]);

  const summary = el('summary', { class: 'probe-group-summary' }, [
    el('span', { class: 'probe-group-title', text: 'Pairs' }),
  ]);
  const groupDetails = el('details', { class: 'probe-group-details', open: '' }, [
    summary,
    placement,
    table,
  ]);
  const card = el('aside', {
    id: `${idPrefix}ProbePairsCard`,
    class: 'compare-probe-pairs-card',
    'aria-label': 'Paired point probe comparison',
    hidden: '',
  }, [groupDetails]);
  host.append(card);

  placement.querySelector('button').addEventListener('click', () => {
    placement.dispatchEvent(new CustomEvent('cancel-placement', { bubbles: true }));
  });

  function render(rows, { pendingPairId = null, availableFields = [], labelsVisible = false, usedColors = [] } = {}) {
    lastRenderArgs = { rows, pendingPairId, availableFields, labelsVisible, usedColors };
    card.classList.toggle('is-labels-off', !labelsVisible);
    if (renameSession && document.activeElement === renameSession) {
      card.hidden = false;
      return;
    }

    const activePairIds = new Set(rows.map((row) => row.pair.id));
    for (const id of expandedMovementPairs) {
      if (!activePairIds.has(id)) expandedMovementPairs.delete(id);
    }

    const trNodes = [];
    for (const row of rows) {
      const hasMovementField = row.fields.some((field) => field.fieldId === 'displacement');
      const measurements = hasMovementField
        ? row.fields.map((field) => ({ ...field, isPinned: true }))
        : [
          {
            fieldId: null,
            label: 'Movement',
            unit: 'mm',
            ...row.movement,
            baselineAvailable: true,
            variantAvailable: true,
            isPinned: false,
          },
          ...row.fields.map((field) => ({ ...field, isPinned: true })),
        ];
      const labelIds = new Set(effectiveLabelFieldIds(
        row.pair.label_field_ids ?? null,
        row.pair.field_ids.map((fieldId) => ({ field_id: fieldId })),
      ));
      const remaining = availableFields.filter((field) => !row.pair.field_ids.includes(field.id));

      const swatchEl = onChangeColor
        ? el('button', {
          type: 'button',
          class: 'result-probe-swatch-btn',
          'aria-label': `Change color for ${comparePairDisplayName(row.pair)}`,
          title: 'Change color',
          onclick: (event) => {
            event.stopPropagation();
            openProbeColorPicker({
              anchorEl: event.currentTarget,
              currentColor: row.pair.color ?? '#f59e0b',
              usedColors,
              onSelect: (color) => onChangeColor(row.pair, color),
            });
          },
        }, [el('span', { class: 'result-probe-swatch', style: `--probe-color: ${row.pair.color ?? '#f59e0b'};`, 'aria-hidden': 'true' })])
        : el('span', { class: 'result-probe-swatch', style: `--probe-color: ${row.pair.color ?? '#f59e0b'};`, 'aria-hidden': 'true' });

      const addBtn = onAddField && remaining.length
        ? el('button', {
          type: 'button',
          class: 'result-probe-ghost-btn probe-head-action',
          'aria-label': `Add field to ${comparePairDisplayName(row.pair)}`,
          title: 'Add field',
          onclick: (event) => {
            event.stopPropagation();
            openProbeAddFieldMenu({
              anchorEl: event.currentTarget,
              fields: remaining,
              onSelect: (fieldId) => onAddField(row.pair, fieldId),
            });
          },
        }, [icon('plus', { size: 12 })])
        : null;

      const unpairBtn = el('button', {
        type: 'button',
        class: 'result-probe-ghost-btn compare-probe-unpair-btn',
        'aria-label': `Unpair ${row.pair.id}`,
        title: 'Unpair and keep both point probes',
        text: 'Unpair',
        onclick: () => onUnpair?.(row.pair),
      });

      trNodes.push(el('tr', {
        class: `probe-item-head-row compare-probe-pair-row${pendingPairId === row.pair.id ? ' is-pending' : ''}`,
        'data-pair-id': row.pair.id,
      }, [
        el('td', { colspan: '5' }, [
          el('div', { class: 'probe-item-head' }, [
            swatchEl,
            el('span', { class: 'compare-probe-pair-id mono', style: `--probe-color: ${row.pair.color ?? '#f59e0b'};`, text: row.pair.id }),
            editablePairName(row.pair, onRenamePair, (input) => { renameSession = input; }, () => { renameSession = null; }),
            pendingPairId === row.pair.id
              ? el('span', { class: 'compare-probe-pair-caption', text: 'Placing…' })
              : null,
            el('span', { class: 'result-probe-row-actions' }, [addBtn, unpairBtn]),
          ]),
        ]),
      ]));

      for (const item of measurements) {
        const isMovementRow = item.fieldId === 'displacement' || (!item.isPinned && item.label === 'Movement');
        const canExpandMovement = isMovementRow && item.isPinned;
        const expanded = canExpandMovement && expandedMovementPairs.has(row.pair.id);
        const labelled = item.isPinned && labelIds.has(item.fieldId);

        const labelBtn = item.isPinned && onToggleLabelField
          ? el('button', {
            type: 'button',
            class: `result-probe-ghost-btn result-probe-field-label-toggle${labelled ? ' is-included' : ''}`,
            'aria-pressed': String(labelled),
            'aria-label': labelled
              ? `Exclude ${item.label} from viewer labels on ${comparePairDisplayName(row.pair)}`
              : `Include ${item.label} in viewer labels on ${comparePairDisplayName(row.pair)}`,
            title: labelled
              ? (labelsVisible
                ? 'Shown in viewport labels — click to hide'
                : 'Selected for viewport labels — turn on Labels to display')
              : 'Hidden from viewport labels — click to include',
            onclick: () => onToggleLabelField(row.pair, item.fieldId),
          }, [icon(labelled ? 'eye' : 'eye-off', { size: 11 })])
          : el('span', { class: 'probe-cell-slot', 'aria-hidden': 'true' });

        const chevronBtn = canExpandMovement
          ? el('button', {
            type: 'button',
            class: 'result-probe-ghost-btn probe-expand-btn',
            'aria-expanded': String(expanded),
            'aria-label': expanded ? 'Collapse movement components' : 'Expand X, Y, Z movement components',
            title: expanded ? 'Hide ΔX / ΔY / ΔZ components' : 'Show ΔX / ΔY / ΔZ components',
            onclick: () => {
              if (expandedMovementPairs.has(row.pair.id)) expandedMovementPairs.delete(row.pair.id);
              else expandedMovementPairs.add(row.pair.id);
              if (lastRenderArgs) render(lastRenderArgs.rows, lastRenderArgs);
            },
          }, [icon(expanded ? 'chevron-down' : 'chevron-right', { size: 11 })])
          : null;

        const removeBtn = item.isPinned && onRemoveField
          ? el('button', {
            type: 'button',
            class: 'result-probe-ghost-btn result-probe-field-remove',
            'aria-label': `Remove ${item.label} from ${comparePairDisplayName(row.pair)}`,
            title: 'Remove field',
            onclick: () => onRemoveField(row.pair, item.fieldId),
          }, [icon('x', { size: 10 })])
          : null;

        trNodes.push(el('tr', { class: 'probe-data-row' }, [
          el('td', {}, [
            el('div', {
              class: 'probe-field-cell',
              title: item.unit ? `${item.label} · ${item.unit}` : item.label,
            }, [
              labelBtn,
              chevronBtn,
              el('span', { class: 'probe-field-label', text: item.label }),
              item.unit ? el('span', { class: 'compare-metric-unit', text: `· ${item.unit}` }) : null,
            ]),
          ]),
          el('td', { class: 'num mono', text: formatValue(item.baseline, item.baselineAvailable) }),
          el('td', { class: 'num mono', text: formatValue(item.variant, item.variantAvailable) }),
          el('td', { class: 'num mono', text: formatSigned(item.delta) }),
          el('td', { class: 'probe-col-action' }, [removeBtn]),
        ]));

        if (expanded) {
          const bDisp = row.baselineProbe?.displacement ?? [];
          const vDisp = row.variantProbe?.displacement ?? [];
          const axes = [
            ['ΔX', 'probe-axis-x', 0],
            ['ΔY', 'probe-axis-y', 1],
            ['ΔZ', 'probe-axis-z', 2],
          ];
          for (const [axisLabel, axisClass, idx] of axes) {
            const bVal = bDisp[idx];
            const vVal = vDisp[idx];
            const dVal = Number.isFinite(bVal) && Number.isFinite(vVal) ? vVal - bVal : null;
            trNodes.push(el('tr', { class: 'probe-axis-subrow' }, [
              el('td', {}, [
                el('span', { class: `probe-axis-indent ${axisClass}`, text: axisLabel }),
              ]),
              el('td', { class: 'num mono', text: formatSigned(bVal) }),
              el('td', { class: 'num mono', text: formatSigned(vVal) }),
              el('td', { class: 'num mono', text: formatSigned(dVal) }),
              el('td', { class: 'probe-col-action' }),
            ]));
          }
        }
      }
    }

    tbody.replaceChildren(...trNodes);
    table.hidden = !rows.length;
    card.hidden = !rows.length && placement.hidden;
  }

  function setPlacement(pairId = null) {
    placement.hidden = pairId == null;
    placement.querySelector('.compare-probe-placement-title').textContent = pairId ? `Place counterpart for ${pairId}` : '';
    card.hidden = !tbody.children.length && pairId == null;
  }

  return {
    render,
    setPlacement,
    destroy: () => card.remove(),
  };
}
