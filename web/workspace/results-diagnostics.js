import { formatCount, formatNumber } from '../number-format.js';
import { createUnifiedViewer } from '../viewer/unified-viewer.js';
import { attachDiagnosticGuides } from './diagnostic-guides.js';
import { el, icon } from './dom.js';
import { groupResultPeakBodies } from './result-peak-groups.js';
import { formatFieldValue } from './state.js';
import { paletteStops, samplePalette } from '../palettes.js';

const count = new Intl.NumberFormat('en-US');
const excludedFields = new Set(['setup_supports', 'material_appearance']);

function fieldLabel(field) {
  return field.unit ? `${field.label} · ${field.unit}` : field.label;
}

function resolveStops(reference) {
  try {
    return paletteStops(reference);
  } catch {
    return paletteStops('inferno');
  }
}

/**
 * Sample N equidistant discrete colors across the active palette (skipping the
 * near-black 0.0 floor so every field marker stays legible on the dark canvas).
 */
function buildFieldColors(fieldList, stops) {
  const map = new Map();
  const total = fieldList.length;
  fieldList.forEach((field, index) => {
    const t = total <= 1 ? 0.72 : 0.12 + (index / (total - 1)) * 0.8;
    map.set(field.id, '#' + samplePalette(stops, t).getHexString());
  });
  return map;
}

export function createResultsDiagnostics(dialog, { onPaletteChange } = {}) {
  const viewport = dialog.querySelector('.result-peaks-viewport');
  const status = dialog.querySelector('footer [role="status"]');
  const selection = dialog.querySelector('.result-peaks-selection');
  const controlsHost = dialog.querySelector('[data-peaks-controls]');
  const bodiesHost = dialog.querySelector('[data-peaks-bodies]');
  const legend = dialog.querySelector('[data-peaks-legend]');
  const fieldList = dialog.querySelector('[data-peaks-field-list]');
  const fieldDetails = dialog.querySelector('.result-peaks-fields');
  const fieldSummary = fieldDetails.querySelector('summary');
  const limitSelect = dialog.querySelector('[data-peaks-limit]');
  const focusCheck = dialog.querySelector('[data-peaks-focus-enabled]');
  const focusWrap = dialog.querySelector('[data-peaks-focus-wrap]');
  const focusRadiusInput = dialog.querySelector('[data-peaks-focus-radius]');
  const focusValue = dialog.querySelector('[data-peaks-focus-value]');
  const fit = dialog.querySelector('[data-fit-peaks]');
  const paletteChoicesList = el('div', { class: 'palette-choice-list' });
  const paletteWindow = el('div', {
    class: 'palette-window result-peaks-palette-window',
    role: 'dialog',
    'aria-label': 'Available color palettes',
    hidden: '',
  }, [
    el('div', { class: 'palette-window-title', text: 'Choose a palette' }),
    paletteChoicesList,
  ]);
  dialog.append(paletteWindow);
  let request;
  let viewer;
  let points = [];
  let fields = [];
  let options = [];
  let selectedFields = new Set();
  let currentRunId = null;
  let loadedRunId = null;
  let lastStudyId = null;
  let initializedCollapseForRunId = null;
  let bodyMeta = new Map();
  let palette = null;
  let paletteChoices = [];
  let activeLegendTrigger = null;
  let geometry = null;
  let triangleBudget = null;
  let unlimitedBudget = false;
  let collapsedGroups = new Set();
  let collapsedBodies = new Set();
  let sortFieldId = '';
  let sortDirection = 'desc'; // 'desc' | 'asc'
  let query = '';
  let selectedBodyId = null;
  let selectedPoint = null;
  let focusRadiusMm = 25;
  let lastBodies = [];
  let lastStops = null;
  let currentGuides = null;
  let clearGuides = null;

  function closePalettePicker(restoreFocus = false) {
    const wasOpen = !paletteWindow.hidden;
    paletteWindow.hidden = true;
    legend.querySelectorAll('.result-peak-legend-bar').forEach((btn) => {
      btn.setAttribute('aria-expanded', 'false');
    });
    if (wasOpen && restoreFocus && activeLegendTrigger?.isConnected) {
      activeLegendTrigger.focus();
    }
    activeLegendTrigger = null;
  }

  function fieldColorsFor(stops) {
    const basis = options.length ? options : fields;
    return buildFieldColors(basis, stops);
  }

  function applyPaletteChoice(choice) {
    palette = choice;
    const stops = resolveStops(palette);
    lastStops = stops;
    const colors = fieldColorsFor(stops);
    points = points.map((point) => ({
      ...point,
      color: colors.get(point.field) ?? '#38bdf8',
    }));
    viewer?.setPointOverlay(points);
    renderFieldOptions(colors);
    renderSidebarControls(fields, colors);
    renderLegend(fields, stops, colors);
    renderBodies(lastBodies, fields, stops, colors);
    onPaletteChange?.(choice.id);
  }

  function renderPaletteChoices() {
    paletteChoicesList.textContent = '';
    if (!paletteChoices.length) {
      paletteChoicesList.append(el('p', { class: 'hint', text: 'No palettes are available.' }));
      return;
    }
    const activeId = typeof palette === 'string' ? palette : palette?.id;
    const basis = options.length ? options : fields;
    for (const choice of paletteChoices) {
      const selected = choice.id === activeId;
      const choiceColors = buildFieldColors(basis, resolveStops(choice));
      const swatch = el(
        'span',
        { class: 'conn-overlay-bins palette-choice-swatch', 'aria-hidden': 'true' },
        basis.map((field) => {
          const bin = el('span', { class: 'conn-overlay-bin-swatch' });
          bin.style.setProperty('--swatch', choiceColors.get(field.id) ?? '#38bdf8');
          return bin;
        }),
      );
      const button = el('button', {
        class: `palette-choice${selected ? ' selected' : ''}`,
        type: 'button',
        title: `Use ${choice.name}`,
        'aria-pressed': String(selected),
      }, [
        el('span', { class: 'palette-choice-name', text: choice.name }),
        swatch,
        ...(selected ? [icon('check', { size: 12, class: 'palette-choice-check' })] : []),
      ]);
      button.addEventListener('click', () => {
        applyPaletteChoice(choice);
        closePalettePicker(true);
      });
      paletteChoicesList.append(button);
    }
  }

  function togglePalettePicker(trigger) {
    const opening = paletteWindow.hidden || activeLegendTrigger !== trigger;
    closePalettePicker(false);
    if (!opening) return;
    renderPaletteChoices();
    const rect = trigger.getBoundingClientRect();
    const winWidth = 230;
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - winWidth - 12));
    const bottom = Math.max(12, Math.round(window.innerHeight - rect.top + 8));
    paletteWindow.style.left = `${Math.round(left)}px`;
    paletteWindow.style.bottom = `${bottom}px`;
    paletteWindow.hidden = false;
    activeLegendTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
  }

  paletteWindow.addEventListener('click', (event) => event.stopPropagation());
  dialog.addEventListener('click', (event) => {
    if (!paletteWindow.hidden && !paletteWindow.contains(event.target) && !event.target.closest?.('.result-peak-legend-bar')) {
      closePalettePicker(false);
    }
  });
  dialog.addEventListener('cancel', (event) => {
    if (!paletteWindow.hidden) {
      event.preventDefault();
      closePalettePicker(true);
    }
  });

  function configureFocusRange(diag) {
    const safeDiag = Number.isFinite(diag) && diag > 0 ? diag : 200;
    const min = Math.max(1, Math.round(safeDiag * 0.015));
    const max = Math.max(min + 10, Math.round(safeDiag * 0.6));
    focusRadiusMm = Math.max(min, Math.min(max, Math.round(safeDiag * 0.12)));
    if (focusRadiusInput) {
      focusRadiusInput.min = String(min);
      focusRadiusInput.max = String(max);
      focusRadiusInput.step = String(safeDiag > 50 ? 1 : 0.5);
      focusRadiusInput.value = String(focusRadiusMm);
    }
    if (focusValue) focusValue.textContent = `${focusRadiusMm} mm`;
  }

  function applyFocusSphere({ recenter = false } = {}) {
    const active = Boolean(selectedPoint && focusCheck?.checked);
    if (focusWrap) focusWrap.hidden = !active;
    if (!viewer) return;
    if (active) {
      viewer.setFocusSphere({ center: selectedPoint.position, radius: focusRadiusMm });
      if (recenter) viewer.focusOnPoint(selectedPoint.position, focusRadiusMm);
    } else {
      viewer.setFocusSphere(null);
    }
  }

  function release() {
    closePalettePicker(false);
    request?.abort();
    clearGuides?.();
    clearGuides = null;
    viewer?.dispose();
    viewer = null;
    points = [];
    currentRunId = null;
    loadedRunId = null;
    initializedCollapseForRunId = null;
    geometry = null;
    collapsedGroups.clear();
    collapsedBodies.clear();
    sortFieldId = '';
    sortDirection = 'desc';
    query = '';
    selectedBodyId = null;
    selectedPoint = null;
    if (focusWrap) focusWrap.hidden = true;
    lastBodies = [];
    lastStops = null;
  }

  function syncFieldSummary() {
    fieldSummary.textContent = `Fields · ${formatCount(selectedFields.size)}`;
  }

  function clearSelection() {
    selectedBodyId = null;
    selectedPoint = null;
    selection.hidden = true;
    selection.textContent = '';
    viewer?.setPointHighlight(null);
    applyFocusSphere({ recenter: false });
    bodiesHost
      .querySelectorAll('.result-peak-body')
      .forEach((node) => {
        node.classList.remove('is-selected');
        node.querySelector('.conn-target-square')?.classList.remove('selected');
      });
    bodiesHost
      .querySelectorAll('.result-peak-value-row.is-active')
      .forEach((node) => node.classList.remove('is-active'));
  }

  function showPoint(index, { scrollRow = false } = {}) {
    const point = index == null ? null : points[index];
    selection.hidden = !point;
    selectedBodyId = point ? String(point.bodyId ?? '') : null;
    selectedPoint = point;
    if (!point) {
      clearSelection();
      return;
    }
    const field = fields.find(({ id }) => id === point.field);
    const value = field
      ? formatFieldValue(field.id, point.value, { unit: field.unit })
      : formatNumber(point.value, 2);
    const basis = point.basis ?? field?.basis;
    selection.textContent = `${field?.label ?? point.field} · ${point.bodyName} · #${point.rank} · ${value}${basis ? ` · ${basis}` : ''}`;
    bodiesHost.querySelectorAll('.result-peak-body').forEach((node) => {
      const match = String(point.bodyId ?? '') === node.dataset.bodyId;
      node.classList.toggle('is-selected', match);
      node.querySelector('.conn-target-square')?.classList.toggle('selected', match);
      if (match && scrollRow) node.scrollIntoView({ block: 'nearest' });
    });
    bodiesHost.querySelectorAll('.result-peak-value-row').forEach((node) => {
      const match = node.dataset.bodyId === String(point.bodyId ?? '') && node.dataset.fieldId === point.field;
      node.classList.toggle('is-active', match);
    });
    viewer?.setPointHighlight({ position: point.position, color: point.color, pulse: true });
    applyFocusSphere({ recenter: true });
  }

  function renderFieldOptions(colors = null) {
    const activeColors = colors ?? (lastStops ? fieldColorsFor(lastStops) : fieldColorsFor(resolveStops(palette)));
    fieldList.replaceChildren(
      ...options.map((field) => {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = selectedFields.has(field.id);
        input.addEventListener('change', () => {
          if (!input.checked && selectedFields.size === 1) {
            input.checked = true;
            status.textContent = 'Keep at least one field selected.';
            return;
          }
          if (input.checked) selectedFields.add(field.id);
          else selectedFields.delete(field.id);
          syncFieldSummary();
          void load();
        });
        const dot = el('span', { class: 'result-peak-field-dot' });
        dot.style.background = activeColors.get(field.id) ?? '#38bdf8';
        const label = document.createElement('label');
        label.append(input, dot, document.createTextNode(fieldLabel(field)));
        return label;
      }),
    );
    syncFieldSummary();
  }

  function renderLegend(payloadFields, stops, colors = null) {
    const activeColors = colors ?? fieldColorsFor(stops);
    const chips = el(
      'div',
      { class: 'result-peak-legend-chips' },
      payloadFields.map((field) => {
        const range = field.range ?? [0, 0];
        const dot = el('span', { class: 'result-peak-field-dot' });
        dot.style.background = activeColors.get(field.id) ?? '#38bdf8';
        return el(
          'span',
          {
            class: 'result-peak-legend-chip',
            title: `${fieldLabel(field)}: ${formatNumber(range[0], 2)} – ${formatNumber(range[1], 2)}`,
          },
          [dot, el('span', { text: field.label })],
        );
      }),
    );
    const bins = el(
      'button',
      {
        type: 'button',
        class: 'conn-overlay-bins conn-overlay-bins-btn result-peak-legend-bar',
        title: 'Choose a color palette for peak field bins',
        'aria-label': 'Choose a color palette for peak field bins',
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
      },
      payloadFields.map((field) => {
        const bin = el('span', {
          class: 'conn-overlay-bin-swatch',
          title: field.label,
          'aria-hidden': 'true',
        });
        bin.style.setProperty('--swatch', activeColors.get(field.id) ?? '#38bdf8');
        return bin;
      }),
    );
    bins.addEventListener('click', (event) => {
      event.stopPropagation();
      togglePalettePicker(bins);
    });
    const paletteControl = el('div', { class: 'result-peak-palette-control' }, [
      el('span', { class: 'result-peak-palette-label', text: 'Palette' }),
      bins,
    ]);
    legend.replaceChildren(el('div', { class: 'result-peak-legend-row' }, [chips, paletteControl]));
  }

  function renderSidebarControls(payloadFields, colors = null) {
    if (!payloadFields.some(({ id }) => id === sortFieldId)) {
      sortFieldId = payloadFields[0]?.id ?? '';
      sortDirection = 'desc';
    }
    const activeColors = colors ?? (lastStops ? fieldColorsFor(lastStops) : fieldColorsFor(resolveStops(palette)));
    const sortBar = el('div', { class: 'conn-filter-bar' }, payloadFields.map((field) => {
      const active = sortFieldId === field.id;
      const dot = el('span', { class: 'result-peak-field-dot' });
      dot.style.background = activeColors.get(field.id) ?? '#38bdf8';
      const children = [dot, field.label];
      if (active) children.push(icon(sortDirection === 'desc' ? 'chevron-down' : 'chevron-up', { size: 11 }));
      return el('button', {
        type: 'button',
        class: `conn-filter-pill${active ? ' active' : ''}`,
        'aria-pressed': String(active),
        title: active
          ? `Sorted ${sortDirection === 'desc' ? 'high to low' : 'low to high'} — click to reverse`
          : `Sort by ${field.label}`,
        onclick: () => {
          if (active) sortDirection = sortDirection === 'desc' ? 'asc' : 'desc';
          else {
            sortFieldId = field.id;
            sortDirection = 'desc';
          }
          renderSidebarControls(fields);
          if (lastStops) renderBodies(lastBodies, fields, lastStops);
        },
      }, children);
    }));
    const search = el('input', {
      type: 'search',
      class: 'form-control conn-search',
      placeholder: 'Filter part, body #, or material…',
      'aria-label': 'Filter peak bodies',
      value: query,
    });
    search.addEventListener('input', () => {
      query = search.value;
      if (lastStops) renderBodies(lastBodies, fields, lastStops);
    });
    controlsHost.replaceChildren(sortBar, search);
  }

  function renderBodies(payloadBodies, payloadFields, stops, colors = null) {
    const activeColors = colors ?? fieldColorsFor(stops);
    const sortField = sortFieldId || payloadFields[0]?.id;
    const sortMeta = payloadFields.find(({ id }) => id === sortField);
    const sortColor = activeColors.get(sortField) ?? '#64748b';
    const q = query.trim().toLowerCase();
    let groups = groupResultPeakBodies(payloadBodies, { sortField, fields: payloadFields });
    if (sortDirection === 'asc') {
      groups = groups.map((group) => ({ ...group, bodies: [...group.bodies].reverse() })).reverse();
    }
    const tree = el('div', { class: 'conn-tree', role: 'tree', 'aria-label': 'Bodies by peak' });
    let shownGroups = 0;
    for (const group of groups) {
      const matchingBodies = q
        ? group.bodies.filter((body) => {
            const name = body.name ?? bodyMeta.get(body.body)?.name ?? `Body #${body.body}`;
            const mat = body.material ?? bodyMeta.get(body.body)?.material ?? '';
            return (
              group.name.toLowerCase().includes(q) ||
              name.toLowerCase().includes(q) ||
              String(body.body ?? '').includes(q) ||
              mat.toLowerCase().includes(q)
            );
          })
        : group.bodies;
      if (!matchingBodies.length) continue;
      shownGroups += 1;

      const expanded = Boolean(q) || !collapsedGroups.has(group.name);
      const leadBody = sortDirection === 'asc' ? matchingBodies[matchingBodies.length - 1] : matchingBodies[0];
      const groupPeak = leadBody?.peaks?.[sortField]?.[0]?.value;
      const metaText = [
        `${matchingBodies.length} ${matchingBodies.length === 1 ? 'body' : 'bodies'}`,
        Number.isFinite(groupPeak)
          ? `peak ${formatFieldValue(sortField, groupPeak, { unit: sortMeta?.unit })}`
          : null,
      ].filter(Boolean).join(' · ');

      const toggleGroup = () => {
        if (collapsedGroups.has(group.name)) collapsedGroups.delete(group.name);
        else collapsedGroups.add(group.name);
        renderBodies(payloadBodies, payloadFields, stops, activeColors);
      };

      const groupRow = el('div', {
        class: `result-peak-group-row${expanded ? ' is-expanded' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        'aria-expanded': String(expanded),
      }, [
        el('button', {
          type: 'button',
          class: 'conn-twisty',
          'aria-label': expanded ? `Collapse ${group.name}` : `Expand ${group.name}`,
          onclick: (event) => {
            event.stopPropagation();
            toggleGroup();
          },
        }, [icon(expanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
        el('span', { class: 'conn-group-name', text: group.name }),
        el('span', { class: 'result-peak-group-meta', text: metaText }),
      ]);
      groupRow.addEventListener('click', toggleGroup);
      groupRow.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        toggleGroup();
      });
      tree.append(groupRow);

      if (!expanded) continue;
      const childrenHost = el('div', { class: 'result-peak-group-children', role: 'group' });
      for (const body of matchingBodies) {
        const name =
          body.name ??
          bodyMeta.get(body.body)?.name ??
          (body.body == null ? 'Part' : `Body #${body.body}`);
        const bodyKey = String(body.body ?? '');
        const isSelected = selectedBodyId === bodyKey;
        const bodyExpanded = Boolean(q) || !collapsedBodies.has(bodyKey);
        const toggleBody = () => {
          if (collapsedBodies.has(bodyKey)) collapsedBodies.delete(bodyKey);
          else collapsedBodies.add(bodyKey);
          renderBodies(payloadBodies, payloadFields, stops, activeColors);
        };
        const findBodyPeakIndex = (fieldId = sortField, { allowFallback = false } = {}) => {
          let index = points.findIndex(
            (point) => String(point.bodyId ?? '') === bodyKey && point.field === fieldId && point.rank === 1,
          );
          if (index < 0) {
            index = points.findIndex(
              (point) => String(point.bodyId ?? '') === bodyKey && point.field === fieldId,
            );
          }
          if (index < 0 && allowFallback) {
            index = points.findIndex((point) => String(point.bodyId ?? '') === bodyKey);
          }
          return index;
        };
        const focusBodyPeak = (fieldId = sortField, opts = {}) => {
          const index = findBodyPeakIndex(fieldId, opts);
          showPoint(index < 0 ? null : index);
        };
        const previewBodyPeak = (fieldId = sortField, opts = {}) => {
          const index = findBodyPeakIndex(fieldId, opts);
          const pt = index >= 0 ? points[index] : null;
          if (pt) viewer?.setPointHighlight({ position: pt.position, color: pt.color });
          else restoreHighlight();
        };
        const restoreHighlight = () => {
          if (selectedPoint) {
            viewer?.setPointHighlight({ position: selectedPoint.position, color: selectedPoint.color });
          } else {
            viewer?.setPointHighlight(null);
          }
        };

        const mat = body.material ?? bodyMeta.get(body.body)?.material;
        const bodyHeader = el('div', {
          class: `result-peak-body-head result-peak-body${isSelected ? ' is-selected' : ''}`,
          role: 'treeitem',
          tabindex: '0',
          'aria-expanded': String(bodyExpanded),
          dataset: { bodyId: bodyKey },
        }, [
          el('button', {
            type: 'button',
            class: 'conn-twisty',
            'aria-label': bodyExpanded ? `Collapse ${name} values` : `Expand ${name} values`,
            onclick: (event) => {
              event.stopPropagation();
              toggleBody();
            },
          }, [icon(bodyExpanded ? 'chevron-down' : 'chevron-right', { size: 12 })]),
          el('span', {
            class: 'conn-pair-name',
            text: body.body === 0 ? name : `${name} #${body.body}`,
          }),
          mat ? el('span', { class: 'result-peak-body-mat', text: mat }) : null,
          el('span', { class: 'conn-target-btn' }, [
            el('span', { class: `conn-target-square${isSelected ? ' selected' : ''}` }),
          ]),
        ].filter(Boolean));
        bodyHeader.style.setProperty('--row-color', sortColor);
        bodyHeader.addEventListener('click', () => focusBodyPeak(sortField, { allowFallback: true }));
        bodyHeader.addEventListener('mouseenter', () => previewBodyPeak(sortField, { allowFallback: true }));
        bodyHeader.addEventListener('mouseleave', restoreHighlight);
        bodyHeader.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          focusBodyPeak(sortField, { allowFallback: true });
        });
        childrenHost.append(bodyHeader);

        if (!bodyExpanded) continue;
        const values = payloadFields
          .map((field) => {
            const value = body.peaks?.[field.id]?.[0]?.value;
            if (!Number.isFinite(value)) return null;
            const dot = el('span', { class: 'result-peak-field-dot' });
            dot.style.background = activeColors.get(field.id) ?? '#38bdf8';
            const activeRow = isSelected && selectedPoint?.field === field.id;
            const valBtn = el('button', {
              type: 'button',
              class: `result-peak-value-row${activeRow ? ' is-active' : ''}`,
              title: `Focus #1 ${field.label} peak on ${name}`,
              dataset: { bodyId: bodyKey, fieldId: field.id },
              onclick: (event) => {
                event.stopPropagation();
                focusBodyPeak(field.id);
              },
            }, [
              dot,
              el('span', { class: 'result-peak-value-label', text: field.label }),
              el('span', {
                class: 'result-peak-value-num',
                text: formatFieldValue(field.id, value, { unit: field.unit }),
              }),
            ]);
            valBtn.addEventListener('mouseenter', () => previewBodyPeak(field.id));
            valBtn.addEventListener('focus', () => previewBodyPeak(field.id));
            valBtn.addEventListener('mouseleave', restoreHighlight);
            valBtn.addEventListener('blur', restoreHighlight);
            return valBtn;
          })
          .filter(Boolean);
        if (values.length) {
          childrenHost.append(el('div', { class: 'result-peak-values-list', role: 'group' }, values));
        }
      }
      tree.append(childrenHost);
    }
    if (!shownGroups) {
      tree.append(
        el('p', {
          class: 'hint conn-empty',
          text: q ? 'No bodies match that filter.' : 'No bodies have values for the selected fields.',
        }),
      );
    }
    bodiesHost.replaceChildren(tree);
  }

  async function ensureGeometry(signal) {
    if (geometry) return geometry;
    const runId = encodeURIComponent(currentRunId);
    const params = new URLSearchParams({ field: 'displacement' });
    if (unlimitedBudget) params.set('unlimited', 'true');
    else if (Number.isInteger(triangleBudget) && triangleBudget > 0) {
      params.set('max_triangles', String(triangleBudget));
    } else {
      params.set('max_triangles', '500000');
    }
    const response = await fetch(
      `/api/workspace/runs/${runId}/result/exterior?${params}`,
      { signal },
    );
    if (response.ok) {
      const payload = await response.json();
      geometry = {
        points: payload.points,
        triangles: payload.triangles,
        face_ids: payload.face_ids,
      };
      return geometry;
    }
    if (response.status === 413) {
      const mesh = await fetch(`/api/runs/${runId}/mesh-inspection`, { signal });
      const payload = await mesh.json().catch(() => ({}));
      if (mesh.ok) {
        geometry = payload.geometry;
        return geometry;
      }
    }
    throw new Error('The result model could not be loaded for peak inspection.');
  }

  async function load() {
    if (!currentRunId || !selectedFields.size) return;
    request?.abort();
    const controller = new AbortController();
    request = controller;
    const { signal } = controller;
    clearSelection();
    status.textContent = 'Loading peak points…';
    fit.disabled = true;
    const query = new URLSearchParams({ n: limitSelect.value });
    for (const field of options.filter(({ id }) => selectedFields.has(id)))
      query.append('field', field.id);
    try {
      const [response, modelGeometry] = await Promise.all([
        fetch(
          `/api/workspace/runs/${encodeURIComponent(currentRunId)}/result/body-peaks?${query}`,
          { signal },
        ),
        ensureGeometry(signal),
      ]);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || 'Peak points could not be loaded.');
      if (signal.aborted || !dialog.open) return;
      const optionMap = new Map(options.map((field) => [field.id, field]));
      const unavailable = (payload.fields ?? []).filter((field) => field.available === false);
      fields = (payload.fields ?? [])
        .filter((field) => field.available !== false)
        .map((field) => ({
          ...field,
          id: field.name,
          label: field.label ?? optionMap.get(field.name)?.label ?? field.name,
        }));
      const stops = resolveStops(palette);
      const colors = fieldColorsFor(stops);
      renderFieldOptions(colors);
      renderSidebarControls(fields, colors);
      points = (payload.bodies ?? []).flatMap((body) => {
        const name =
          body.name ??
          bodyMeta.get(body.body)?.name ??
          (body.body == null ? 'Part' : `Body #${body.body}`);
        return fields.flatMap((field) =>
          (body.peaks?.[field.id] ?? [])
            .filter((point) => Number.isFinite(point.value) && Math.abs(point.value) > 0)
            .map((point, index) => ({
              ...point,
              field: field.id,
              rank: index + 1,
              position: point.at_mm,
              bodyId: body.body,
              bodyName: name,
              material: body.material ?? bodyMeta.get(body.body)?.material,
              color: colors.get(field.id) ?? '#38bdf8',
            })),
        );
      });
      if (!viewer) {
        viewer = createUnifiedViewer(viewport, {
          onPointPick: (index) => showPoint(index, { scrollRow: true }),
        });
        const token = (name) => getComputedStyle(dialog).getPropertyValue(name).trim();
        viewer.setAppearance({
          model: true,
          outlines: false,
          grid: false,
          mesh: true,
          model_color: token('--text-muted'),
          model_opacity: 0.14,
          mesh_color: token('--text-muted'),
          mesh_opacity: 0.22,
          background_color: token('--bg-viewport'),
        });
        viewer.setGeometry(modelGeometry);
        configureFocusRange(viewer.getBounds()?.diag);
        clearGuides = attachDiagnosticGuides(viewport, viewer, currentGuides);
        loadedRunId = currentRunId;
      } else if (loadedRunId !== currentRunId) {
        viewer.setGeometry(modelGeometry);
        configureFocusRange(viewer.getBounds()?.diag);
        clearGuides = attachDiagnosticGuides(viewport, viewer, currentGuides);
        loadedRunId = currentRunId;
      }
      viewer.setPointOverlay(points);
      viewer.fit();
      renderLegend(fields, stops, colors);
      lastBodies = payload.bodies ?? [];
      lastStops = stops;
      if (initializedCollapseForRunId !== currentRunId) {
        initializedCollapseForRunId = currentRunId;
        if (lastBodies.length > 6) {
          const initialGroups = groupResultPeakBodies(lastBodies, {
            sortField: sortFieldId || fields[0]?.id,
            fields,
          });
          collapsedGroups = new Set(initialGroups.map((g) => g.name));
        }
      }
      renderBodies(lastBodies, fields, stops, colors);
      const notes = [
        ...unavailable.map((field) => {
          const label = field.label ?? optionMap.get(field.name)?.label ?? field.name;
          return `${label}: ${field.reason ?? 'not available for this run'}`;
        }),
        ...(Array.isArray(payload.notes) ? payload.notes : []),
      ];
      status.textContent = [
        `Top ${limitSelect.value} per body · ${count.format(payload.bodies?.length ?? 0)} bodies · ${count.format(points.length)} points`,
        ...notes,
      ].join(' · ');
      fit.disabled = false;
    } catch (error) {
      if (signal.aborted || !dialog.open) return;
      viewer?.setPointOverlay([]);
      points = [];
      clearSelection();
      bodiesHost.replaceChildren();
      legend.replaceChildren();
      status.textContent = error.message || 'Peak points could not be loaded.';
    }
  }

  focusCheck?.addEventListener('change', () => applyFocusSphere({ recenter: focusCheck.checked }));
  focusRadiusInput?.addEventListener('input', () => {
    focusRadiusMm = Number(focusRadiusInput.value);
    if (focusValue) focusValue.textContent = `${focusRadiusMm} mm`;
    applyFocusSphere({ recenter: false });
  });
  fit.addEventListener('click', () => {
    viewer?.setFocusSphere(null);
    if (focusWrap) focusWrap.hidden = true;
    viewer?.fit();
  });
  limitSelect.addEventListener('change', () => void load());
  dialog.addEventListener('close', () => {
    if (!dialog.open) release();
  });

  return async function open({
    studyId = null,
    runId,
    name,
    fields: availableFields = [],
    palette: paletteReference = null,
    paletteChoices: availablePalettes = [],
    triangleBudget: budget = null,
    unlimitedBudget: unlimited = false,
    initialGeometry = null,
    bodies = new Map(),
    guides = null,
  }) {
    release();
    if (lastStudyId !== null && studyId !== lastStudyId) {
      limitSelect.value = '3';
    }
    lastStudyId = studyId;
    currentRunId = runId;
    currentGuides = guides;
    triangleBudget = budget;
    unlimitedBudget = Boolean(unlimited);
    geometry = initialGeometry;
    bodyMeta = bodies instanceof Map ? bodies : new Map(Object.entries(bodies));
    palette = paletteReference;
    paletteChoices = Array.isArray(availablePalettes) ? availablePalettes : [];
    options = availableFields.filter(({ id }) => !excludedFields.has(id));
    selectedFields = new Set(options.map(({ id }) => id));
    renderFieldOptions();
    dialog.querySelector('[data-peaks-run]').textContent = [name, runId.slice(0, 8)]
      .filter(Boolean)
      .join(' · ');
    selection.hidden = true;
    selection.textContent = '';
    bodiesHost.replaceChildren();
    legend.replaceChildren();
    fieldDetails.open = false;
    if (!dialog.open) dialog.showModal();
    if (!options.length) {
      status.textContent = 'This result has no supported scalar fields.';
      return;
    }
    await load();
  };
}
