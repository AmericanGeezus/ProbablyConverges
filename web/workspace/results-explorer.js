import { stageMatrix, contactMetrics } from './stage-matrix.js';
import { formatCount, formatNumber, formatSmallLengthMm } from '../number-format.js';
import { partBaseName } from './assembly.js';
import { el, icon } from './dom.js';
import { DEFAULT_ROW_BATCH, positionOverflowMenu } from './layer-window.js';
import { CONNECTION_GROUP_COLORS } from './connection-groups.js';
import {
  CONNECTION_CUE_LABELS,
  CONNECTION_CUE_NOTE,
  CONNECTION_OVERLAY_MODES,
  CONNECTION_OVERLAY_MODE_LABELS,
  CONNECTION_RESULT_LIMITS,
  CONNECTION_OVERLAY_GHOST_DESATURATE,
  CONNECTION_OVERLAY_GHOST_OPACITY,
  OVERLAY_UNAVAILABLE_COLOR,
  connectionAttentionSummary,
  connectionOverlayGhostFaceIds,
  connectionOverlayLegend,
  connectionOverlayPatches,
  cueActionRank,
  frictionDemandCell,
  groupResultConnections,
  modelLoadN,
  receiptRestraintWarnings,
  scopeConnectionOverlayPatches,
} from './connection-results.js';
import { paletteCss, paletteStops, samplePalette } from '../palettes.js';
import { canEditResultMaterialLooks, createMaterialAppearanceControls, resultMaterialLook } from './material-appearance.js';
import { printConfigurationTag } from './print-settings.js';
import { provenanceDetails } from './provenance.js';
import {
  formatConstitutiveModel,
  formatContactFormulation,
  formatFieldValue,
  focusedResultInstances,
  resultInspectableInstances,
  resultBodyInstances,
  resultBodyVisible,
} from './state.js';

/** Resolve real CAD instance names if the matching model or setupModel is loaded. */
export function resolveResultInstanceNames(state) {
  const run = state.run;
  const instances =
    run?.assemblyInstances ??
    run?.setupModel?.assembly?.instances ??
    (state.geometry?.model_id && state.geometry.model_id === run?.receipt?.model_id
      ? state.model?.assembly?.instances
      : null) ??
    [];
  const map = new Map();
  for (const item of instances) {
    if (Number.isInteger(item?.id) && item.name) map.set(item.id, item.name);
  }
  return map;
}

export function formatResultBodyName(instanceId, nameMap) {
  const raw = nameMap?.get(instanceId);
  return raw ? `${raw} #${instanceId}` : `Body #${instanceId}`;
}

const SETUP_HARDWARE_GROUP_KEY = '__setup_hardware__';
const SETUP_HARDWARE_COLOR = '#e0bd64';

/**
 * Illustrator-Layers-style Bodies drawer for Results mode (assemblies).
 * Deduplicates material & hardening-curve provenance at the group level so
 * per-body rows stay compact and directly linked to the 3D model.
 */
export function createResultBodiesDrawer(root, callbacks) {
  let lastRunId = null;
  let seededHardwareRunId = null;
  let currentState = null;
  let groupBy = 'material'; // 'part' | 'material' | 'rank'
  let query = '';
  let expandedGroups = new Set();
  let rowLimits = new Map();
  let selectedGroupKey = null;
  let selectedInstanceId = null;
  let hoveredGroupKey = null;
  let hoveredInstanceId = null;

  function activeFieldPeak(run, body) {
    if (body.role) return { value: 0, text: 'Rigid contact' };
    const interval = run?.exterior?.instanceRanges?.[body.instance_id];
    if (Array.isArray(interval) && Number.isFinite(interval[1])) {
      return { value: interval[1], text: formatFieldValue(run?.fieldId, interval[1]) };
    }
    const fieldId = run?.fieldId;
    if (fieldId === 'layer_demand' && body.layer_peaks?.layer_demand != null) {
      return { value: body.layer_peaks.layer_demand, text: `${formatFieldValue('layer_demand', body.layer_peaks.layer_demand)}%` };
    }
    if (fieldId === 'yield_demand' && body.layer_peaks?.yield_demand != null) {
      return { value: body.layer_peaks.yield_demand, text: `${formatFieldValue('yield_demand', body.layer_peaks.yield_demand)}%` };
    }
    if (fieldId === 'layer_opening' && body.layer_peaks?.layer_opening != null) {
      return { value: body.layer_peaks.layer_opening, text: formatFieldValue('layer_opening', body.layer_peaks.layer_opening, { unit: 'MPa' }) };
    }
    if (fieldId === 'layer_shear' && body.layer_peaks?.layer_shear != null) {
      return { value: body.layer_peaks.layer_shear, text: formatFieldValue('layer_shear', body.layer_peaks.layer_shear, { unit: 'MPa' }) };
    }
    if (Number.isFinite(body.peak_von_mises_mpa)) {
      return { value: body.peak_von_mises_mpa, text: formatFieldValue('von_mises', body.peak_von_mises_mpa, { unit: 'MPa' }) };
    }
    return { value: 0, text: '—' };
  }

  function buildGroups(state) {
    const run = state.run;
    const bodies = resultBodyInstances(run);
    const nameMap = resolveResultInstanceNames(state);
    const hasPartNames = nameMap.size > 0;
    const effectiveMode = run.generatedBodies?.length ? 'rank' :
      (groupBy === 'part' && !hasPartNames ? 'material' : groupBy);
    const defaultColor = state.appearance?.model_color ?? '#94b6c9';

    const enriched = bodies.map((body) => {
      const displayName = body.name ?? formatResultBodyName(body.instance_id, nameMap);
      const partName = body.name ?? (nameMap.has(body.instance_id)
        ? partBaseName(nameMap.get(body.instance_id))
        : body.material);
      const peak = activeFieldPeak(run, body);
      const look = resultMaterialLook(run, body.material, body.instance_id);
      return {
        body,
        id: body.instance_id,
        displayName,
        partName,
        material: body.material,
        peakValue: peak.value,
        peakText: peak.text,
        swatch: look?.color ?? defaultColor,
      };
    });

    const hardwareItems = enriched.filter((item) => Boolean(item.body.role));
    const modelItems = enriched.filter((item) => !item.body.role);
    const hardwareGroup = hardwareItems.length ? {
      key: SETUP_HARDWARE_GROUP_KEY,
      label: 'Setup hardware',
      isHardware: true,
      material: 'Rigid hardware',
      materials: ['Rigid hardware'],
      color: SETUP_HARDWARE_COLOR,
      items: hardwareItems,
      worst: null,
      maxPeak: 0,
      maxPeakText: 'Rigid contact',
    } : null;

    if (effectiveMode === 'rank') {
      const sorted = run.generatedBodies?.length ? modelItems : [...modelItems].sort((a, b) => b.peakValue - a.peakValue);
      return {
        effectiveMode,
        hasPartNames,
        groups: hardwareGroup ? [hardwareGroup] : [],
        ranked: sorted,
        all: enriched,
      };
    }

    const buckets = new Map();
    let colorIdx = 0;
    for (const item of modelItems) {
      const key = effectiveMode === 'part' ? item.partName : item.material;
      if (!buckets.has(key)) {
        buckets.set(key, {
          key,
          label: key,
          material: item.material,
          color: item.swatch !== defaultColor
            ? item.swatch
            : CONNECTION_GROUP_COLORS[colorIdx % CONNECTION_GROUP_COLORS.length],
          items: [],
        });
        colorIdx += 1;
      }
      buckets.get(key).items.push(item);
    }

    const groups = [...buckets.values()].map((group) => {
      group.items.sort((a, b) => b.peakValue - a.peakValue);
      const worst = group.items[0] ?? null;
      const materials = [...new Set(group.items.map((item) => item.material))];
      return {
        ...group,
        materials,
        worst,
        maxPeak: worst?.peakValue ?? 0,
        maxPeakText: worst?.peakText ?? '—',
      };
    });
    groups.sort((a, b) => b.maxPeak - a.maxPeak);
    if (hardwareGroup) groups.push(hardwareGroup);
    return { effectiveMode, hasPartNames, groups, ranked: [], all: enriched };
  }

  function renderBodyRow(item, railColor, focusedIds, { topLevel = false } = {}) {
    const isSelected = selectedInstanceId === item.id;
    const isFocused = focusedIds.length === 1 && focusedIds[0] === item.id;
    const visible = resultBodyVisible(currentState.run, item.id);
    const rail = el('span', { class: topLevel ? 'conn-color-rail' : 'conn-color-rail conn-color-rail-child' });
    const sq = el('span', { class: `conn-target-square${isSelected || isFocused ? ' selected' : ''}` });

    const row = el('div', {
      class: `conn-row ${topLevel ? 'conn-group-row' : 'conn-pair-row'}${isSelected ? ' is-selected' : ''}${isFocused ? ' is-isolated' : ''}`,
      role: 'treeitem',
      tabindex: '0',
      'data-instance-id': String(item.id),
    }, [
      el('button', {
        type: 'button',
        class: `conn-eye-btn${visible ? ' on' : ''}`,
        title: visible ? `Hide ${item.displayName}` : `Show ${item.displayName}`,
        'aria-label': visible ? `Hide ${item.displayName}` : `Show ${item.displayName}`,
        onclick: (event) => {
          event.stopPropagation();
          callbacks.setResultBodyVisible(item.id, !visible);
        },
      }, [icon(visible ? 'eye' : 'eye-off', { size: 13 })]),
      topLevel ? el('span', { class: 'conn-twisty', 'aria-hidden': 'true' }) : null,
      rail,
      el('div', { class: 'conn-row-main' }, [
        el('span', { class: topLevel ? 'conn-group-name' : 'conn-pair-name', text: item.displayName }),
        el('span', { class: 'conn-row-meta', text: item.peakText }),
      ]),
      el('span', { class: 'conn-target-btn' }, [sq]),
    ]);
    row.style.setProperty('--row-color', railColor);

    row.addEventListener('click', () => {
      selectedInstanceId = item.id;
      selectedGroupKey = null;
      render();
    });
    row.addEventListener('keydown', (event) => {
      if (event.target !== row) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.key === ' ') event.preventDefault();
      row.click();
      root.querySelector(`.conn-row[data-instance-id="${item.id}"]`)?.focus?.();
    });
    row.addEventListener('pointerenter', () => {
      if (visible) {
        hoveredInstanceId = item.id;
        callbacks.previewResultInstance(item.id);
      }
    });
    row.addEventListener('pointerleave', () => {
      if (hoveredInstanceId === item.id) hoveredInstanceId = null;
      if (hoveredGroupKey == null && hoveredInstanceId == null) callbacks.previewResultInstance(null);
    });
    return row;
  }

  /** Body inspector content, projected into the stage inspector window. */
  function bodyInspector(item, state) {
    const inspector = el('div', { class: 'conn-inspector' });
    const run = state.run;
    const focusedIds = focusedResultInstances(run);
    const inspectableSet = new Set(resultInspectableInstances(run).map(({ instance_id }) => instance_id));
    const body = item.body;
    const isFocused = focusedIds.length === 1 && focusedIds[0] === item.id;
    const canFocus = inspectableSet.has(item.id);
    const interval = run?.exterior?.instanceRanges?.[item.id];
    const printSetup = printConfigurationTag(body.print_configuration?.settings)
      ?? (body.print_bed_face != null ? 'Solid model' : null);
    const peakRows = [
      ['Active field range', Array.isArray(interval) ? `${formatFieldValue(run?.fieldId, interval[0])} – ${formatFieldValue(run?.fieldId, interval[1])}` : null],
      ['Peak material stress (von Mises)', Number.isFinite(body.peak_von_mises_mpa) ? formatFieldValue('von_mises', body.peak_von_mises_mpa, { unit: 'MPa' }) : null],
      ['Permanent strain', body.max_equivalent_plastic_strain_percent != null
        ? `${formatNumber(body.max_equivalent_plastic_strain_percent, 2)}%`
        : (body.max_equivalent_plastic_strain != null
          ? `${formatNumber(100 * body.max_equivalent_plastic_strain, 2)}%`
          : null)],
    ].filter(([, value]) => value != null);
    const setupRows = body.role ? [] : [
      ['Material', body.material],
      ['Behavior', body.constitutive_model ? formatConstitutiveModel(body.constitutive_model) : null],
      ['Walls & infill', printSetup],
      ['Print-bed face', body.print_bed_face != null ? `Face ${body.print_bed_face}` : null],
      ['Layer normal', Array.isArray(body.layer_normal) ? body.layer_normal.map((v) => formatNumber(v, 2)).join(', ') : null],
    ].filter(([, value]) => value != null);
    const kvRow = ([label, value]) => el('div', { class: 'form-row' }, [
      el('span', { class: 'form-label', text: label }),
      el('span', { class: 'form-value evidence-value', text: String(value) }),
    ]);

    inspector.append(
      el('div', { class: 'conn-insp-head' }, [
        el('span', { class: 'conn-insp-tag', text: body.role ? 'Generated hardware' : item.id > 0 ? `Body · #${item.id}` : 'Imported part' }),
        canFocus
          ? el('button', {
              type: 'button',
              class: `tool-btn conn-foot-btn${isFocused ? ' setup-confirm' : ''}`,
              text: isFocused ? 'Show full assembly' : 'Isolate body',
              onclick: () => callbacks.focusResultInstance(item.id),
            })
          : null,
      ].filter(Boolean)),
      el('div', { class: 'conn-insp-title', text: item.displayName }),
    );
    if (peakRows.length) {
      inspector.append(
        el('div', { class: 'result-section-label', text: 'Peak results' }),
        ...peakRows.map(kvRow),
      );
    }

    if (body.layer_peaks) {
      const lp = body.layer_peaks;
      const layerItems = [
        ['layer_opening', 'Layer opening · MPa', lp.layer_opening],
        ['layer_shear', 'Layer shear · MPa', lp.layer_shear],
        ['layer_demand', 'Layer demand · %', lp.layer_demand],
        ['yield_demand', 'Yield onset · %', lp.yield_demand],
      ].filter(([, , val]) => val != null);
      if (layerItems.length) {
        inspector.append(
          el('div', { class: 'result-section-label summary-label-wrap' }, [
            el('span', { text: 'Layer indicators' }),
            el('button', {
              type: 'button',
              class: 'help-q summary-help-q',
              dataset: { glossary: 'layer-aware-material' },
              'aria-label': 'Explain layer-aware material indicators in the glossary',
              title: 'Explain layer-aware material indicators in the glossary',
            }, [icon('circle-question-mark', { size: 12 })]),
          ]),
          ...layerItems.map(([fieldId, label, val]) => el('div', { class: 'form-row' }, [
            el('span', { class: 'form-label', text: label }),
            el('span', { class: 'form-value evidence-value', text: formatFieldValue(fieldId, val) }),
          ])),
        );
      }
    }
    if (setupRows.length) {
      inspector.append(
        el('div', { class: 'result-section-label', text: 'Material & print setup' }),
        ...setupRows.map(kvRow),
      );
    }
    if (body.role) {
      const mount = run.summary.screw_mount;
      for (const role of ['head', 'shank']) {
        const key = body.screw_index > 1 ? `${role}_${body.screw_index}` : role;
        const preload = mount?.preload?.contacts?.[key], working = mount?.working?.contacts?.[key];
        const movement = role === 'head' && body.head_translation_mm;
        if (!preload && !working && !movement) continue;
        inspector.append(el('div', { class: 'result-section-label', text: role === 'head' ? 'Head contact' : 'Shank contact' }));
        if (preload || working) inspector.append(stageMatrix(preload, working, [
            ['Force on part', 'force_n', 'N', 'mag'],
            ['Contact area', 'contact_area_mm2', 'mm²'],
            ['Peak pressure', 'max_contact_pressure_mpa', 'MPa'],
        ]));
        if (movement) inspector.append(kvRow(['Head movement', formatSmallLengthMm(Math.hypot(...movement))]));
      }
    }
    return inspector;
  }

  /** Material/part group inspector content (deduplicated material metadata). */
  function materialGroupInspector(data, state, group) {
    const inspector = el('div', { class: 'conn-inspector' });
    const run = state.run;
    const sample = group.items[0]?.body;
    const canEditLooks = canEditResultMaterialLooks(run) && group.materials.length === 1;
    const materialName = group.materials.length === 1 ? group.materials[0] : group.materials.join(', ');
    const behaviors = [...new Set(
      group.items.map((item) => item.body.constitutive_model).filter(Boolean).map(formatConstitutiveModel),
    )].join(', ');
    const modeLabel = data.effectiveMode.charAt(0).toUpperCase() + data.effectiveMode.slice(1);
    const curveProvenance = group.items.find((item) => item.body.plasticity_model?.provenance)?.body.plasticity_model?.provenance;
    const worstYield = sample?.layer_peaks
      ? [...group.items].sort((a, b) => (b.body.layer_peaks?.yield_demand ?? -1) - (a.body.layer_peaks?.yield_demand ?? -1))[0]
      : null;

    inspector.append(
      el('div', { class: 'conn-insp-head' }, [
        el('span', { class: 'conn-insp-tag', text: `${modeLabel} group · ${formatCount(group.items.length)} ${group.items.length === 1 ? 'body' : 'bodies'}` }),
      ]),
      el('div', { class: 'conn-insp-title', text: group.label }),
    );
    if (group.worst || worstYield?.body.layer_peaks?.yield_demand != null) {
      inspector.append(
        el('div', { class: 'result-section-label', text: 'Group peaks' }),
        ...[
          group.worst ? el('div', { class: 'form-row' }, [
            el('span', { class: 'form-label', text: 'Peak body' }),
            el('button', {
              type: 'button',
              class: 'text-button summary-body-link',
              onclick: () => {
                selectedInstanceId = group.worst.id;
                selectedGroupKey = null;
                expandedGroups.add(group.key);
                render();
              },
            }, [`${group.worst.displayName} (${group.worst.peakText})`, icon('arrow-up-right', { size: 12 })]),
          ]) : null,
          worstYield?.body.layer_peaks?.yield_demand != null ? el('div', { class: 'form-row' }, [
            el('span', { class: 'form-label', text: 'Highest yield onset' }),
            el('span', {
              class: 'form-value evidence-value',
              text: `${formatFieldValue('yield_demand', worstYield.body.layer_peaks.yield_demand)}% (${worstYield.displayName})`,
            }),
          ]) : null,
        ].filter(Boolean),
      );
    }
    inspector.append(
      el('div', { class: 'result-section-label', text: 'Material & model' }),
      ...[
        el('div', { class: 'form-row' }, [
          el('span', { class: 'form-label', text: 'Material' }),
          el('span', { class: 'form-value', text: materialName }),
        ]),
        behaviors ? el('div', { class: 'form-row' }, [
          el('span', { class: 'form-label', text: 'Constitutive model' }),
          el('span', { class: 'form-value', text: behaviors }),
        ]) : null,
      ].filter(Boolean),
    );
    const curveNode = provenanceDetails(curveProvenance, 'plasticity', 'Hardening curve basis');
    if (curveNode) inspector.append(curveNode);
    if (canEditLooks) {
      const appearance = createMaterialAppearanceControls(
        (patch) => callbacks.editResultMaterialLook(materialName, patch),
        materialName,
      );
      appearance.render(
        group.items.map((item) => resultMaterialLook(run, materialName, item.id)),
        state.appearance.model_color,
      );
      inspector.append(appearance.root);
    }
    return inspector;
  }

  /** Setup hardware group inspector content (screws / rigid clamp hardware). */
  function hardwareGroupInspector(state, group) {
    const inspector = el('div', { class: 'conn-inspector' });
    const run = state.run;
    const ids = group.items.map((item) => item.id);
    const visibleCount = group.items.filter((item) => resultBodyVisible(run, item.id)).length;
    const anyVisible = visibleCount > 0;
    inspector.append(
      el('div', { class: 'conn-insp-head' }, [
        el('span', {
          class: 'conn-insp-tag',
          text: `Setup hardware · ${formatCount(group.items.length)} ${group.items.length === 1 ? 'body' : 'bodies'}`,
        }),
        el('button', {
          type: 'button',
          class: 'tool-btn conn-foot-btn',
          text: anyVisible ? 'Hide all' : 'Show all',
          onclick: () => callbacks.setResultBodyVisible(ids, !anyVisible),
        }),
      ]),
      el('div', { class: 'conn-insp-title', text: group.label }),
      el('p', {
        class: 'hint',
        text: 'Generated screws with rigid head and shank contacts. Select a screw below to inspect its contact forces and head movement.',
      }),
      el('div', { class: 'result-section-label', text: 'Hardware bodies' }),
      ...group.items.map((item) => el('div', { class: 'form-row' }, [
        el('button', {
          type: 'button',
          class: 'text-button summary-body-link',
          onclick: () => {
            selectedInstanceId = item.id;
            selectedGroupKey = null;
            expandedGroups.add(group.key);
            render();
          },
        }, [item.displayName, icon('arrow-up-right', { size: 12 })]),
        el('span', { class: 'form-value', text: resultBodyVisible(run, item.id) ? 'Visible' : 'Hidden' }),
      ])),
    );
    return inspector;
  }

  /** Selected inspector projection for the stage window, or null without one. */
  function renderInspector(data, state) {
    if (selectedInstanceId != null) {
      const item = data.all.find((entry) => entry.id === selectedInstanceId);
      if (item) return { title: item.displayName, content: bodyInspector(item, state) };
    }
    if (selectedGroupKey) {
      const group = data.groups.find((entry) => entry.key === selectedGroupKey);
      if (group) {
        return {
          title: group.label,
          content: group.isHardware
            ? hardwareGroupInspector(state, group)
            : materialGroupInspector(data, state, group),
        };
      }
    }
    return null;
  }

  function render() {
    const run = currentState?.run;
    // The inspector window never leaks onto setup/draft geometry: Results
    // list windows exist only for a loaded result in Results mode.
    if (currentState?.mode !== 'results') {
      root.replaceChildren(el('p', { class: 'hint', text: 'Open a completed run to inspect bodies.' }));
      callbacks.hideInspector?.();
      return;
    }
    if (run?.loading) {
      root.replaceChildren(el('p', { class: 'hint', text: 'Loading run…' }));
      callbacks.hideInspector?.();
      return;
    }
    if (!resultBodyInstances(run).length) {
      root.replaceChildren(
        run?.error
          ? el('p', { class: 'hint error-text', text: `Could not load run: ${run.error}` })
          : el('p', { class: 'hint', text: run?.generatedHardwareError || 'Open a completed run with multiple bodies.' }),
      );
      callbacks.hideInspector?.();
      return;
    }
    const state = currentState;
    const data = buildGroups(state);
    const hiddenMaterials = new Set(run.hiddenMaterials ?? []);
    const allMaterialsCount = new Set(data.all.filter((item) => !item.body.role).map((item) => item.material)).size;
    const focusedIds = focusedResultInstances(run);
    const prevScroll = root.querySelector('.conn-tree')?.scrollTop ?? 0;

    // Top controls: Group by + Search
    const modePills = el('div', { class: 'conn-filter-bar' }, [
      ...(data.hasPartNames ? [['part', 'By part']] : []),
      ['material', 'By material'],
      ['rank', 'Rank by peak'],
    ].map(([id, text]) => el('button', {
      type: 'button',
      class: `conn-filter-pill${data.effectiveMode === id ? ' active' : ''}`,
      'aria-pressed': String(data.effectiveMode === id),
      text,
      onclick: () => {
        groupBy = id;
        selectedGroupKey = null;
        render();
      },
    })));
    const search = el('input', {
      type: 'search',
      class: 'form-control conn-search',
      placeholder: 'Filter bodies, parts, or material…',
      'aria-label': 'Filter result bodies',
      value: query,
    });
    search.addEventListener('input', () => {
      query = search.value;
      renderTreeOnly();
    });

    const bodyWrap = el('div', { class: 'conn-win-body' });

    function renderTreeOnly() {
      hoveredGroupKey = null;
      hoveredInstanceId = null;
      const q = query.trim().toLowerCase();
      const tree = el('div', { class: 'conn-tree', role: 'tree', 'aria-label': 'Result bodies' });

      function appendGroupSection(group) {
        const matchingItems = q
          ? group.items.filter((item) =>
              group.label.toLowerCase().includes(q) ||
              item.displayName.toLowerCase().includes(q) ||
              item.material.toLowerCase().includes(q) ||
              String(item.id).includes(q))
          : group.items;
        if (q && !matchingItems.length) return;

        const isExpanded = expandedGroups.has(group.key) || Boolean(q);
        const isSelectedGroup = selectedGroupKey === group.key && selectedInstanceId == null;
        const hasSelectedChild = group.items.some((item) => item.id === selectedInstanceId || focusedIds.includes(item.id));
        const groupIds = group.items.map((item) => item.id);

        let eyeControl;
        if (group.isHardware) {
          const visibleCount = group.items.filter((item) => resultBodyVisible(run, item.id)).length;
          const anyVisible = visibleCount > 0;
          const eyeTitle = visibleCount === group.items.length
            ? 'Hide all setup hardware'
            : anyVisible
              ? `Hide all setup hardware (${formatCount(visibleCount)}/${formatCount(group.items.length)} visible)`
              : 'Show all setup hardware';
          eyeControl = el('button', {
            type: 'button',
            class: `conn-eye-btn${anyVisible ? ' on' : ''}`,
            title: eyeTitle,
            'aria-label': anyVisible ? `Hide ${group.label}` : `Show ${group.label}`,
            onclick: (event) => {
              event.stopPropagation();
              callbacks.setResultBodyVisible(groupIds, !anyVisible);
            },
          }, [icon(anyVisible ? 'eye' : 'eye-off', { size: 14 })]);
        } else {
          const singleMat = group.materials.length === 1 ? group.materials[0] : null;
          const matHidden = singleMat ? hiddenMaterials.has(singleMat) : false;
          const canToggleEye = Boolean(singleMat && allMaterialsCount > 1);
          const eyeDisabled = canToggleEye && !matHidden && (allMaterialsCount - hiddenMaterials.size <= 1);
          eyeControl = canToggleEye
            ? el('button', {
                type: 'button',
                class: `conn-eye-btn${!matHidden ? ' on' : ''}`,
                disabled: eyeDisabled ? '' : null,
                title: eyeDisabled
                  ? 'At least one material must remain visible'
                  : matHidden
                    ? `Show ${singleMat}`
                    : `Hide ${singleMat}`,
                'aria-label': matHidden ? `Show ${singleMat}` : `Hide ${singleMat}`,
                onclick: (event) => {
                  event.stopPropagation();
                  callbacks.setResultMaterialVisible(singleMat, matHidden);
                },
              }, [icon(!matHidden ? 'eye' : 'eye-off', { size: 14 })])
            : el('span', { class: 'conn-eye-spacer' });
        }

        const rail = el('span', { class: 'conn-color-rail' });
        const dot = el('span', { class: 'conn-target-dot' });
        const singleMat = !group.isHardware && group.materials.length === 1 ? group.materials[0] : null;
        const materialColors = singleMat ? [...new Set(group.items.map((item) => item.swatch))] : [];
        const materialChip = materialColors.length ? el('span', {
          class: 'material-color-chip',
          title: materialColors.length === 1
            ? `${singleMat} surface color: ${materialColors[0]}`
            : `${singleMat} has mixed per-body surface colors`,
          'aria-label': materialColors.length === 1
            ? `${singleMat} surface color ${materialColors[0]}`
            : `${singleMat} mixed surface colors`,
        }) : null;
        if (materialChip) materialChip.style.background = materialColors.length === 1
          ? materialColors[0]
          : `linear-gradient(135deg, ${materialColors.join(', ')})`;

        const row = el('div', {
          class: `conn-row conn-group-row${isSelectedGroup ? ' is-selected' : ''}${hasSelectedChild ? ' has-selected-child' : ''}`,
          role: 'treeitem',
          tabindex: '0',
          'aria-expanded': String(isExpanded),
          dataset: { groupKey: group.key },
        }, [
          eyeControl,
          el('button', {
            type: 'button',
            class: 'conn-twisty',
            'aria-label': isExpanded ? `Collapse ${group.label}` : `Expand ${group.label}`,
            onclick: (event) => {
              event.stopPropagation();
              if (expandedGroups.has(group.key)) expandedGroups.delete(group.key);
              else expandedGroups.add(group.key);
              renderTreeOnly();
            },
          }, [icon(isExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
          rail,
          materialChip,
          el('div', { class: 'conn-row-main' }, [
            el('span', { class: 'conn-group-name', text: `${group.label} (${formatCount(group.items.length)})` }),
            el('span', { class: 'conn-row-meta', text: group.isHardware ? group.maxPeakText : `max ${group.maxPeakText}` }),
          ]),
          el('span', { class: `conn-target-btn${isSelectedGroup ? ' selected' : hasSelectedChild ? ' partial' : ''}` }, [dot]),
        ]);
        row.style.setProperty('--row-color', group.color);

        row.addEventListener('click', () => {
          selectedGroupKey = group.key;
          selectedInstanceId = null;
          render();
        });
        row.addEventListener('keydown', (event) => {
          if (event.target !== row) return;
          if (event.key !== 'Enter' && event.key !== ' ') return;
          if (event.key === ' ') event.preventDefault();
          row.click();
          [...root.querySelectorAll('.conn-row[role="treeitem"]')]
            .find((n) => n.dataset.groupKey === group.key)
            ?.focus?.();
        });
        row.addEventListener('mouseenter', () => {
          hoveredGroupKey = group.key;
          const hoverIds = group.isHardware
            ? group.items.filter((item) => resultBodyVisible(run, item.id)).map((item) => item.id)
            : groupIds;
          callbacks.previewResultInstance(hoverIds.length ? hoverIds : null);
        });
        row.addEventListener('mouseleave', () => {
          if (hoveredGroupKey === group.key) hoveredGroupKey = null;
          if (hoveredInstanceId == null && hoveredGroupKey == null) callbacks.previewResultInstance(null);
        });
        tree.append(row);

        if (isExpanded) {
          const limit = rowLimits.get(group.key) ?? DEFAULT_ROW_BATCH;
          for (const item of matchingItems.slice(0, limit)) {
            tree.append(renderBodyRow(item, group.color, focusedIds));
          }
          if (matchingItems.length > limit) {
            tree.append(el('button', {
              type: 'button',
              class: 'conn-more-btn',
              text: `Show ${Math.min(DEFAULT_ROW_BATCH, matchingItems.length - limit)} more…`,
              onclick: () => {
                rowLimits.set(group.key, limit + DEFAULT_ROW_BATCH);
                renderTreeOnly();
              },
            }));
          }
        }
      }

      if (data.effectiveMode === 'rank') {
        const filtered = data.ranked.filter((item) =>
          !q ||
          item.displayName.toLowerCase().includes(q) ||
          item.material.toLowerCase().includes(q) ||
          String(item.id).includes(q),
        );
        const limit = rowLimits.get('__rank__') ?? DEFAULT_ROW_BATCH;
        const hasHardwareGroup = data.groups.some((group) => group.isHardware);
        for (const item of filtered.slice(0, limit)) {
          tree.append(renderBodyRow(item, item.swatch, focusedIds, { topLevel: hasHardwareGroup }));
        }
        if (filtered.length > limit) {
          tree.append(el('button', {
            type: 'button',
            class: 'conn-more-btn',
            text: `Show ${Math.min(DEFAULT_ROW_BATCH, filtered.length - limit)} more (${filtered.length - limit} remaining)…`,
            onclick: () => {
              rowLimits.set('__rank__', limit + DEFAULT_ROW_BATCH);
              renderTreeOnly();
            },
          }));
        }
        for (const group of data.groups) appendGroupSection(group);
      } else {
        for (const group of data.groups) appendGroupSection(group);
      }

      if (!tree.childElementCount) {
        tree.append(el('p', { class: 'hint conn-empty', text: 'No bodies match that filter.' }));
      }
      // Details live in the movable stage window; the tree always fills the drawer.
      const inspector = renderInspector(data, state);
      if (inspector) callbacks.showInspector?.(inspector);
      else callbacks.hideInspector?.();
      bodyWrap.replaceChildren(tree);
    }

    renderTreeOnly();
    root.replaceChildren(
      el('div', { class: 'conn-toolbar' }, [run.generatedBodies?.length ? null : modePills, search]),
      bodyWrap,
    );
    const tree = bodyWrap.querySelector('.conn-tree');
    if (tree) tree.scrollTop = prevScroll;
  }

  return {
    render(state) {
      currentState = state;
      const runId = state.run?.receipt?.id ?? null;
      if (runId !== lastRunId) {
        lastRunId = runId;
        seededHardwareRunId = null;
        expandedGroups.clear();
        rowLimits.clear();
        selectedGroupKey = null;
        selectedInstanceId = null;
        hoveredGroupKey = null;
        hoveredInstanceId = null;
        query = '';
      }
      if (runId && runId !== seededHardwareRunId && resultBodyInstances(state.run).some((body) => body.role)) {
        seededHardwareRunId = runId;
        expandedGroups.add(SETUP_HARDWARE_GROUP_KEY);
      }
      if (focusedResultInstances(state.run).length === 1 && selectedInstanceId == null) {
        selectedInstanceId = focusedResultInstances(state.run)[0];
      }
      render();
    },
    selectInstance(instanceId) {
      selectedInstanceId = instanceId;
      selectedGroupKey = null;
      render();
    },
    /** Clear the transient row/group selection (isolation is untouched). */
    clearSelection() {
      selectedInstanceId = null;
      selectedGroupKey = null;
      hoveredGroupKey = null;
      hoveredInstanceId = null;
      callbacks.previewResultInstance?.(null);
      render();
    },
  };
}

/**
 * Illustrator-Layers-style Connections drawer for Results mode (assemblies).
 * Groups contact & bonded results by saved Connection Groups (or part pairs),
 * separates net transferred force from total clamping force, shows scalar-only
 * pair metrics with honest availability, and owns the connection-condition
 * overlay (engagement/friction/pressure) emitted through setOverlay. Overlay
 * emission is guarded to loaded completed runs in Results mode; the drawer
 * never mutates the saved appearance preference.
 */
const BACKING_COLOR = '#70b981';
const CLAMP_SCREWS_GROUP_KEY = '__clamp_screws__';
const OVERLAY_SHORT_LABELS = Object.freeze({
  engagement: 'Engage',
  friction: 'Friction',
  pressure: 'Pressure',
});

export function hasClampContactResults(clamp) {
  return [clamp?.preload, clamp?.working].some((step) => Object.keys(step?.contacts ?? {}).length);
}

/** Canonical-name alias; `hasClampContactResults` stays exported for callers. */
export const hasScrewMountContactResults = hasClampContactResults;

function clampVectorMagnitude(value) {
  if (Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)) {
    return Math.hypot(...value);
  }
  return Number.isFinite(value) ? value : null;
}

function clampContactForceN(entry) {
  if (!entry) return null;
  return clampVectorMagnitude(entry.normal_force_on_secondary_n) ?? clampVectorMagnitude(entry.force_n);
}

function buildClampContacts(clamp) {
  if (!hasClampContactResults(clamp)) return null;
  const preload = clamp.preload?.contacts ?? {};
  const working = clamp.working?.contacts ?? {};
  const clampedBody = clamp.hardware?.clamped_body_name ?? null;
  const clampedInstanceId = Number.isInteger(clamp.hardware?.clamped_instance_id)
    ? clamp.hardware.clamped_instance_id
    : null;
  let backing = null;
  const screwMap = new Map();

  for (const key of new Set([...Object.keys(preload), ...Object.keys(working)])) {
    const [role, rawNum = '1'] = key.split('_');
    const pre = preload[key] ?? null;
    const work = working[key] ?? null;
    const faces = work?.faces ?? pre?.faces ?? [];
    if (role === 'backing') {
      const workN = clampContactForceN(work) ?? clampContactForceN(pre);
      const peakP = work?.max_contact_pressure_mpa ?? pre?.max_contact_pressure_mpa ?? null;
      const metaParts = [
        clampedBody,
        workN != null ? `${formatNumber(workN, 0)} N` : null,
        peakP != null ? `${formatNumber(peakP, 1)} MPa` : null,
      ].filter(Boolean);
      backing = {
        id: 'backing',
        label: 'Backing surface',
        clampedBody,
        clampedInstanceId,
        faces,
        preload: pre,
        working: work,
        maxOpeningMm: clamp.max_backing_opening_mm,
        maxMotionMm: clamp.max_backing_motion_mm,
        color: BACKING_COLOR,
        meta: metaParts.join(' · ') || (faces.length ? `Face ${faces.join(', ')}` : 'Backing surface'),
        searchText: ['backing surface', clampedBody ?? '', ...faces.map((f) => `face ${f}`)].join(' ').toLowerCase(),
      };
    } else if (role === 'head' || role === 'shank') {
      const num = Number(rawNum) || 1;
      if (!screwMap.has(num)) {
        screwMap.set(num, {
          id: `screw-${num}`,
          number: num,
          label: `Screw ${num}`,
          clampedBody,
          clampedInstanceId,
          head: null,
          shank: null,
          color: SETUP_HARDWARE_COLOR,
        });
      }
      screwMap.get(num)[role] = { key, faces, preload: pre, working: work };
    }
  }

  const screws = [...screwMap.values()]
    .sort((a, b) => a.number - b.number)
    .map((screw) => {
      const faces = [...new Set([...(screw.head?.faces ?? []), ...(screw.shank?.faces ?? [])])];
      const headN = clampContactForceN(screw.head?.working) ?? clampContactForceN(screw.head?.preload);
      const shankN = clampContactForceN(screw.shank?.working) ?? clampContactForceN(screw.shank?.preload);
      const metaParts = [
        headN != null ? `Head ${formatNumber(headN, 0)} N` : (screw.head ? 'Head' : null),
        shankN != null ? `Shank ${formatNumber(shankN, 0)} N` : (screw.shank ? 'Shank' : null),
      ].filter(Boolean);
      const maxN = Math.max(headN ?? -1, shankN ?? -1);
      const maxP = Math.max(
        screw.head?.working?.max_contact_pressure_mpa ?? screw.head?.preload?.max_contact_pressure_mpa ?? -1,
        screw.shank?.working?.max_contact_pressure_mpa ?? screw.shank?.preload?.max_contact_pressure_mpa ?? -1,
      );
      return {
        ...screw,
        faces,
        headN,
        shankN,
        maxN: maxN >= 0 ? maxN : null,
        maxP: maxP >= 0 ? maxP : null,
        meta: metaParts.join(' · ') || (faces.length ? `Faces ${faces.join(', ')}` : 'Screw contact'),
        searchText: [
          `screw ${screw.number}`,
          screw.head ? 'head contact' : '',
          screw.shank ? 'shank contact' : '',
          clampedBody ?? '',
          ...faces.map((f) => `face ${f}`),
        ].join(' ').toLowerCase(),
      };
    });

  const screwFaces = [...new Set(screws.flatMap((s) => s.faces))];
  const maxHeadN = screws.reduce((m, s) => (s.headN != null ? Math.max(m, s.headN) : m), -1);
  const maxShankN = screws.reduce((m, s) => (s.shankN != null ? Math.max(m, s.shankN) : m), -1);
  const maxScrewP = screws.reduce((m, s) => (s.maxP != null ? Math.max(m, s.maxP) : m), -1);
  const screwGroupMeta = [
    clampedBody,
    maxHeadN >= 0 ? `max head ${formatNumber(maxHeadN, 0)} N` : null,
    maxScrewP >= 0 ? `${formatNumber(maxScrewP, 1)} MPa` : null,
  ].filter(Boolean).join(' · ') || 'Head & shank contacts';

  return {
    clampedBody,
    clampedInstanceId,
    friction: clamp.friction,
    forceN: clamp.force_n,
    backing,
    screws,
    screwFaces,
    maxHeadN: maxHeadN >= 0 ? maxHeadN : null,
    maxShankN: maxShankN >= 0 ? maxShankN : null,
    maxScrewP: maxScrewP >= 0 ? maxScrewP : null,
    screwGroupMeta,
  };
}

export function createResultConnectionsDrawer(root, callbacks) {
  let displayedClamp;
  let clampData = null;
  let seededClampRunId = null;
  let lastRunId = null;
  let currentState = null;
  let currentData = null;
  let sortMode = 'group'; // 'group' | 'clamp' | 'shear' | 'engagement'
  let sortDirection = 'desc'; // 'desc' | 'asc'
  let paletteMenuOpen = false;
  let problemsOnly = false;
  let query = '';
  let expandedGroups = new Set();
  let rowLimits = new Map();
  let selectedGroupId = null;
  let selectedPairKey = null;
  let selectedClampItem = null; // null | { kind: 'backing' } | { kind: 'screw-group' } | { kind: 'screw', id }
  let hoveredGroupId = null;
  let hoveredPairKey = null;
  let hoveredClampFaces = null; // null | { faceIds: number[], color: string }
  let lastOverlaySignature = null;
  let overlayLegendEntry = null;

  const pct = (fraction, digits = 1) => `${formatNumber(100 * fraction, digits)}%`;
  const forceN = (value, digits = 2) => (value == null ? '—' : `${formatNumber(value, digits)} N`);
  const vectorText = (v, unit) => {
    const vector = Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v : null;
    return vector ? `${vector.map((x) => formatNumber(x, 2)).join(', ')} ${unit}` : '—';
  };
  const helpQ = (termId, label) => el('button', {
    type: 'button',
    class: 'help-q summary-help-q',
    dataset: { glossary: termId },
    'aria-label': `Explain ${label} in the glossary`,
    title: `Explain ${label} in the glossary`,
  }, [icon('circle-question-mark', { size: 12 })]);

  /** One inspector row; `termId` links the label to the shared glossary. */
  function formRow(label, termId, value) {
    return el('div', { class: 'form-row' }, [
      termId
        ? el('span', { class: 'form-label summary-label-wrap' }, [
            el('span', { text: label }),
            helpQ(termId, label),
          ])
        : el('span', { class: 'form-label', text: label }),
      el('span', { class: 'form-value evidence-value', text: String(value) }),
    ]);
  }

  /** Preload retention cell with the parent's unloading vs growth wording. */
  function retentionCell(retention) {
    if (!retention) return '—';
    const word = retention.direction === 'growth'
      ? 'growth'
      : retention.direction === 'unloading'
        ? 'unloading'
        : 'held';
    return `${pct(retention.retentionFraction)} · ${word} vs Step-1 preload`;
  }

  /** Compact row meta: engagement and compression clamping, '—' when unavailable. */
  function pairMeta(item) {
    if (item.behavior !== 'contact') return 'Bonded';
    if (!item.contact) return 'No contact result saved';
    const metrics = item.metrics;
    if (metrics.engaged === false) return 'Open (reported area at or below the area floor)';
    if (metrics.areaMm2 == null) return 'Area not saved';
    const parts = [];
    parts.push(metrics.engagementFraction != null
      ? `${pct(metrics.engagementFraction, 0)} engaged`
      : '— engaged');
    parts.push(metrics.clampingN != null ? `${formatNumber(metrics.clampingN, 1)} N clamping` : '— clamping');
    return parts.join(' · ');
  }

  function runContext(state) {
    const run = state?.run;
    if (!run?.summary?.assembly?.connections?.length) return null;
    return {
      assembly: run.summary.assembly,
      connectionOrganization: run.receipt?.connectionOrganization ?? null,
      nameMap: resolveResultInstanceNames(state),
      modelLoad: modelLoadN(run.summary),
    };
  }

  function buildData(state) {
    const context = runContext(state);
    return context ? groupResultConnections(context) : null;
  }

  /** Overlay is contextually available while Connections is the active drawer. */
  function connectionOverlayAvailable(state = currentState) {
    const run = state?.run;
    return Boolean(
      state?.mode === 'results' &&
      callbacks.isActive?.() !== false &&
      state?.appearance?.connection_overlay === true &&
      run?.receipt &&
      run.receipt.state === 'complete' &&
      !run.loading &&
      !run.error &&
      run.summary?.assembly?.connections?.length &&
      (run.exterior || run.setupModel),
    );
  }

  /** Drawing can be toggled off from the legend without removing its control. */
  function connectionOverlayVisible(state = currentState) {
    return connectionOverlayAvailable(state) && state?.appearance?.connection_overlay_visible !== false;
  }

  function overlayPaletteStops(state) {
    try {
      return state.palette ? paletteStops(state.palette) : null;
    } catch {
      return null; // Palettes not loaded yet; render re-runs when they arrive.
    }
  }

  function overlayPaletteColor(stops, position) {
    return stops
      ? `#${samplePalette(stops, position).getHexString()}`
      : OVERLAY_UNAVAILABLE_COLOR;
  }

  /** The exact discrete swatches shared by drawer and viewport legends. */
  function overlayLegendSwatches(legend, stops) {
    if (!legend) return [];
    const entries = legend.kind === 'states'
      ? legend.states
      : legend.kind === 'bins'
        ? legend.bins
        : [];
    return entries.map((entry) => ({
      color: overlayPaletteColor(stops, entry.position),
      label: entry.label,
    }));
  }

  /** Material per instance id, from the run's saved assembly instances. */
  function materialByInstance(state) {
    return new Map(
      (state?.run?.summary?.assembly?.instances ?? [])
        .map(({ instance_id: id, material }) => [id, material]),
    );
  }

  function connectionBodyIds(pairs) {
    return [...new Set(pairs.flatMap((pair) => [pair.primaryInstanceId, pair.secondaryInstanceId])
      .filter(Number.isInteger))].sort((a, b) => a - b);
  }

  function isolateConnectionButton(ids, label) {
    const inspectable = new Set(resultInspectableInstances(currentState?.run)
      .map(({ instance_id }) => instance_id));
    const canFocus = ids.length > 0 && ids.every((id) => inspectable.has(id));
    const focused = focusedResultInstances(currentState?.run);
    const isFocused = canFocus && ids.length === focused.length && ids.every((id) => focused.includes(id));
    const title = !canFocus
      ? 'Cannot isolate these bodies'
      : isFocused
        ? 'Isolated · click to show full assembly'
        : `Isolate bodies in ${label}`;
    return el('button', {
      type: 'button',
      class: `conn-eye-btn${isFocused ? ' solo on' : ' on'}`,
      title,
      'aria-label': isFocused ? `Show full assembly from ${label}` : `Isolate bodies in ${label}`,
      disabled: canFocus ? null : '',
      onclick: (event) => {
        event.stopPropagation();
        callbacks.focusResultInstances?.(ids);
      },
    }, [icon(isFocused ? 'eye' : 'focus', { size: 13 })]);
  }

  /** Build the persistent condition descriptor for the viewer's picking overlay. */
  function buildConditionOverlay(state) {
    const data = currentData ?? buildData(state);
    if (!data) return null;
    const run = state.run;
    const requested = state.appearance?.connection_overlay_mode;
    const mode = CONNECTION_OVERLAY_MODES.includes(requested) ? requested : 'engagement';
    const stops = overlayPaletteStops(state);
    const scoped = Boolean(run.resultPicker || run.resultScope);
    const unavailableColor =
      state.appearance?.connection_overlay_unavailable_color || OVERLAY_UNAVAILABLE_COLOR;
    const outlineColor =
      state.appearance?.connection_overlay_outline_color || '#ffffff';
    const flaggedKeys = problemsOnly
      ? new Set(data.allPairs.filter((pair) => pair.cues?.length > 0).map((pair) => pair.key))
      : null;
    const patches = scopeConnectionOverlayPatches(
      connectionOverlayPatches(mode, data.allPairs),
      data.allPairs,
      {
        focusedInstance: run.focusedInstance ?? null,
        focusedInstances: focusedResultInstances(run),
        hiddenMaterials: run.hiddenMaterials ?? [],
        hiddenBodyIds: run.hiddenBodyIds ?? [],
        materialByInstance: materialByInstance(state),
        scoped,
      },
    )
      .filter((patch) => !flaggedKeys || flaggedKeys.has(patch.pairKey))
      .map((patch) => {
        const color = patch.position != null
          ? overlayPaletteColor(stops, patch.position)
          : unavailableColor;
        return { pairKey: patch.pairKey, faceIds: patch.faceIds, color, value: patch.value };
      });
    if (!patches.length) return null;
    const activePairKey = hoveredPairKey ?? selectedPairKey;
    const activeGroupId = activePairKey ? null : (hoveredGroupId ?? selectedGroupId);
    let primaryOutlines = null;
    if (activePairKey) {
      const pair = data.allPairs.find((entry) => entry.key === activePairKey);
      const faceIds = [pair?.secondaryFaceId].filter((id) => id != null);
      if (faceIds.length) primaryOutlines = { faceIds, color: outlineColor };
    } else if (activeGroupId) {
      const group = data.groups.find((entry) => entry.id === activeGroupId);
      const faceIds = (group?.pairs ?? [])
        .map((pair) => pair.secondaryFaceId)
        .filter((id) => id != null);
      if (faceIds.length) primaryOutlines = { faceIds, color: outlineColor };
    }
    const visiblePairKeys = new Set(patches.map((patch) => patch.pairKey));
    const visiblePairs = data.allPairs.filter((pair) => visiblePairKeys.has(pair.key));
    return {
      mode,
      patches,
      primaryOutlines,
      ghostFaceIds: connectionOverlayGhostFaceIds(visiblePairs, run.assemblyFaceIds),
      // Stable defaults; the viewer binds live Appearance ghost opacity and
      // desaturation without rebuilding the overlay descriptor or buffers.
      ghostOpacity: CONNECTION_OVERLAY_GHOST_OPACITY,
      ghostDesaturate: CONNECTION_OVERLAY_GHOST_DESATURATE,
      useAppearanceGhost: true,
      selectable: true,
    };
  }

  function selectedClampFaces() {
    if (!selectedClampItem || !clampData) return null;
    if (selectedClampItem.kind === 'backing' && clampData.backing?.faces?.length) {
      return { faceIds: clampData.backing.faces, color: clampData.backing.color };
    }
    if (selectedClampItem.kind === 'screw-group' && clampData.screwFaces?.length) {
      return { faceIds: clampData.screwFaces, color: SETUP_HARDWARE_COLOR };
    }
    if (selectedClampItem.kind === 'screw') {
      const screw = clampData.screws.find((s) => s.id === selectedClampItem.id);
      if (screw?.faces?.length) return { faceIds: screw.faces, color: screw.color };
    }
    return null;
  }

  /** Transient row/group emphasis, cleared by selection and hover changes. */
  function transientHighlight() {
    const clampHit = hoveredClampFaces ?? selectedClampFaces();
    if (clampHit?.faceIds?.length) {
      return {
        patches: [{ faceIds: clampHit.faceIds, color: clampHit.color, opacityFront: 0.9, opacityBack: 0.34, emphasized: true }],
      };
    }
    const data = currentData;
    if (!data) return null;
    const pairKeyHit = hoveredPairKey ?? selectedPairKey;
    if (pairKeyHit) {
      const pair = data.allPairs.find((entry) => entry.key === pairKeyHit);
      if (!pair?.secondaryFaceId) return null;
      const color =
        data.groups.find((group) => group.pairs.some((entry) => entry.key === pairKeyHit))?.color ??
        '#38bdf8';
      return {
        patches: [{ faceIds: [pair.secondaryFaceId], color, opacityFront: 0.9, opacityBack: 0.34, emphasized: true }],
      };
    }
    const groupHit = hoveredGroupId ?? selectedGroupId;
    if (groupHit) {
      const group = data.groups.find((entry) => entry.id === groupHit);
      const faceIds = (group?.pairs ?? [])
        .map((pair) => pair.secondaryFaceId)
        .filter((id) => id != null);
      return faceIds.length
        ? { patches: [{ faceIds, color: group.color, opacityFront: 0.9, opacityBack: 0.34, emphasized: true }] }
        : null;
    }
    return null;
  }

  /**
   * Compute and emit the current overlay: the persistent condition descriptor
   * when enabled (Results + completed run only), else transient selection
   * emphasis, else null. Signature-guarded so redundant viewer calls are rare.
   */
  function syncOverlay(state = currentState, force = false) {
    if (!state) return;
    currentData = buildData(state);
    const hasContact = Boolean(currentData?.allPairs?.some((pair) => pair.behavior === 'contact'));
    const available = connectionOverlayAvailable(state) && hasContact;
    const visible = available && connectionOverlayVisible(state);
    const requested = state.appearance?.connection_overlay_mode;
    const mode = CONNECTION_OVERLAY_MODES.includes(requested) ? requested : 'engagement';
    let descriptor = null;
    if (visible) descriptor = buildConditionOverlay(state);
    else if (!available && state.mode === 'results' && callbacks.isActive?.() !== false)
      descriptor = transientHighlight();
    const signature = JSON.stringify([state.run?.receipt?.id ?? null, available, visible, mode, problemsOnly, descriptor]);
    if (!force && signature === lastOverlaySignature) return;
    lastOverlaySignature = signature;
    overlayLegendEntry = available
      ? (() => {
          const stops = overlayPaletteStops(state);
          const swatches = overlayLegendSwatches(
            connectionOverlayLegend(mode, currentData?.allPairs ?? []),
            stops,
          );
          return {
            key: 'connection_overlay_visible',
            label: `Connections · ${CONNECTION_OVERLAY_MODE_LABELS[mode]}`,
            symbol: 'square',
            color: swatches[0]?.color ?? state.appearance.connection_overlay_unavailable_color ?? OVERLAY_UNAVAILABLE_COLOR,
            swatches,
            visible,
          };
        })()
      : null;
    callbacks.setOverlay(descriptor);
  }

  function renderPairRow(item, color, { showCues = false } = {}) {
    const isSelected = selectedPairKey === item.key;
    const rail = el('span', { class: 'conn-color-rail conn-color-rail-child' });
    const sq = el('span', { class: `conn-target-square${isSelected ? ' selected' : ''}` });

    const main = [
      el('span', { class: 'conn-pair-name', text: item.label }),
      el('span', { class: 'conn-row-meta', text: pairMeta(item) }),
    ];
    if (showCues && item.cues.length) {
      main.push(el('span', { class: 'conn-cue-chips' }, item.cues.map((cue) =>
        el('span', {
          class: 'conn-cue-chip',
          title: CONNECTION_CUE_NOTE,
          text: CONNECTION_CUE_LABELS[cue] ?? cue,
        }))));
    }

    const row = el('div', {
      class: `conn-row conn-pair-row${isSelected ? ' is-selected' : ''}`,
      role: 'treeitem',
      tabindex: '0',
      dataset: { pairKey: item.key },
    }, [
      isolateConnectionButton(connectionBodyIds([item]), item.label),
      rail,
      el('div', { class: 'conn-row-main' }, main),
      el('span', { class: 'conn-target-btn' }, [sq]),
    ]);
    row.style.setProperty('--row-color', color);
    row.addEventListener('click', () => {
      selectedPairKey = item.key;
      selectedGroupId = null;
      selectedClampItem = null;
      render();
    });
    row.addEventListener('keydown', (event) => {
      if (event.target !== row) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.key === ' ') event.preventDefault();
      row.click();
      [...root.querySelectorAll('.conn-row[role="treeitem"]')]
        .find((n) => n.dataset.pairKey === item.key)
        ?.focus?.();
    });
    row.addEventListener('mouseenter', () => {
      hoveredPairKey = item.key;
      syncOverlay();
    });
    row.addEventListener('mouseleave', () => {
      if (hoveredPairKey === item.key) hoveredPairKey = null;
      syncOverlay();
    });
    return row;
  }

  function pairInspector(item) {
    const inspector = el('div', { class: 'conn-inspector' });
    const nameMap = resolveResultInstanceNames(currentState);
    const primaryBody = item.primaryInstanceId != null
      ? formatResultBodyName(item.primaryInstanceId, nameMap)
      : 'Primary body';
    const secondaryBody = item.secondaryInstanceId != null
      ? formatResultBodyName(item.secondaryInstanceId, nameMap)
      : 'Secondary body';
    inspector.append(
      el('div', { class: 'conn-insp-head' }, [
        el('span', {
          class: 'conn-insp-tag',
          text: item.behavior === 'contact' ? 'Contact pair' : 'Bonded pair',
        }),
        isolateConnectionButton(connectionBodyIds([item]), item.label),
      ]),
      el('div', { class: 'conn-insp-title', text: item.label }),
      el('div', { class: 'result-section-label', text: 'Face roles' }),
      formRow('Primary', null, `${primaryBody}${item.primaryFaceId != null ? ` · Face ${item.primaryFaceId}` : ''}`),
      formRow('Secondary', null, `${secondaryBody}${item.secondaryFaceId != null ? ` · Face ${item.secondaryFaceId}` : ''}`),
    );
    if (item.cues.length) {
      inspector.append(el('div', { class: 'conn-cue-chips' }, item.cues.map((cue) =>
        el('span', {
          class: 'conn-cue-chip',
          title: CONNECTION_CUE_NOTE,
          text: CONNECTION_CUE_LABELS[cue] ?? cue,
        }))));
    }
    const contact = item.contact;
    const metrics = item.metrics;
    if (item.behavior === 'contact') {
      const areaText = contact?.contact_area_mm2 != null
        ? `${formatNumber(contact.contact_area_mm2, 2)} / ${formatNumber(contact.undeformed_secondary_area_mm2, 2)} mm²`
        : '—';
      const engagementText = metrics?.engagementFraction != null
        ? `${pct(metrics.engagementFraction)} of ${formatNumber(metrics.undeformedAreaMm2, 2)} mm²`
        : '—';
      const fit = contact?.parameters?.fit;
      const friction = contact?.parameters?.friction;
      const fitText = fit?.mode === 'specified'
        ? `${fit.entered_value} ${fit.unit} (${formatSmallLengthMm(fit.gap_mm)} gap)`
        : 'As modeled';
      const hasPreload = Boolean(item.preload || item.retention);

      // Grouped so values compared by glossary cards (area + clamp + pressure,
      // shear + friction demand + friction setting, Step-1 preload + retention)
      // sit directly adjacent to each other.
      inspector.append(
        el('div', { class: 'result-section-label', text: 'Contact & clamping' }),
        formRow('Patch engagement', 'patch-engagement', engagementText),
        formRow('Area in contact', 'contact-resultants', contact ? areaText : 'No contact result saved'),
        formRow('Compressive clamp force', 'total-clamping-force', forceN(metrics?.clampingN)),
        formRow('Patch-average pressure', 'patch-average-pressure',
          metrics?.pressureMpa != null ? `${formatNumber(metrics.pressureMpa, 2)} MPa` : '—'),

        el('div', { class: 'result-section-label', text: 'Friction & sliding' }),
        formRow('Friction demand', 'patch-friction-utilization',
          metrics ? frictionDemandCell(metrics) : '—'),
        formRow('Integrated shear force', 'contact-resultants', forceN(metrics?.integratedShearN)),
        ...(contact ? [formRow('Friction', 'contact-friction',
          friction?.mode === 'coulomb' ? `Coulomb μ = ${friction.mu}` : 'Frictionless')] : []),
      );

      if (hasPreload) {
        inspector.append(
          el('div', { class: 'result-section-label', text: 'Preload & retention' }),
          formRow('Preload retention', 'preload-retention', retentionCell(item.retention)),
          stageMatrix(item.preload, contact, [
            ['Clamp force', 'integrated_normal_force_n', 'N', 'compression'],
            ['Integrated shear', 'integrated_shear_force_n', 'N'],
            ['Normal (X, Y, Z)', 'normal_force_on_secondary_n', 'N'],
            ['Shear (X, Y, Z)', 'shear_force_on_secondary_n', 'N'],
            ['Contact area', 'contact_area_mm2', 'mm²'],
          ], 'Preload'),
          ...(contact ? [formRow('Fit', 'contact-fit', fitText)] : []),
        );
      }

      inspector.append(
        el('div', { class: 'result-section-label', text: 'Force vectors & solver details' }),
        formRow('Integrated normal force', 'contact-resultants', forceN(metrics?.integratedNormalN)),
        formRow(`Normal force on ${secondaryBody}`, 'contact-resultants', vectorText(contact?.normal_force_on_secondary_n, 'N')),
        formRow(`Shear force on ${secondaryBody}`, 'contact-resultants', vectorText(contact?.shear_force_on_secondary_n, 'N')),
        ...(contact ? [formRow('Formulation', null, formatContactFormulation(contact.formulation))] : []),
        ...(!hasPreload && contact ? [formRow('Fit', 'contact-fit', fitText)] : []),
      );

      if (item.fasteners?.length) {
        inspector.append(
          el('div', {
            class: 'result-section-label',
            text: `Fastener load paths (${formatCount(item.fasteners.length)})`,
          }),
        );
        const assumptionsSet = new Set();
        for (const f of item.fasteners) {
          const isPin = f.receiver_role === 'pin_slot';
          const roleLabel = isPin ? 'Pin slot' : 'Threaded hole';
          const boresText = `Rec Ø${formatNumber(f.receiver_bore_diameter_mm, 2)} mm · Clr Ø${formatNumber(f.clearance_bore_diameter_mm, 2)} mm`;
          const axialText = isPin
            ? `0 N (free axial slip ${formatSmallLengthMm(f.working_axial_slip_mm ?? 0, { signed: true })})`
            : f.preload_axial_force_n != null
              ? `${formatNumber(f.working_axial_force_n, 2)} N (${formatNumber(f.preload_axial_force_n, 2)} N preload${f.preload_retention_fraction != null ? ` · ${pct(f.preload_retention_fraction)}` : ''})`
              : `${formatNumber(f.working_axial_force_n ?? 0, 2)} N`;
          const card = el('div', { class: 'conn-fastener-result-card' }, [
            el('div', { class: 'conn-fastener-row-title' }, [
              el('strong', { text: `${f.label || f.id} · ${f.nominal || 'Custom'} · ${roleLabel}` }),
              el('span', { class: 'conn-row-meta', text: `${formatNumber(f.working_resultant_force_n ?? 0, 2)} N` }),
            ]),
            formRow('Measured bores', null, boresText),
            formRow(isPin ? 'Axial freedom' : 'Axial tension', null, axialText),
            formRow('Working shear', null, `${formatNumber(f.working_shear_force_n ?? 0, 2)} N`),
          ]);
          inspector.append(card);
          for (const note of f.assumptions ?? []) assumptionsSet.add(note);
        }
        if (assumptionsSet.size) {
          inspector.append(
            el('div', { class: 'result-section-label', text: 'Fastener assumptions & limits' }),
            ...[...assumptionsSet].map((text) => el('p', { class: 'hint', text })),
          );
        }
      }
    }
    return inspector;
  }

  function groupInspector(data, group) {
    const inspector = el('div', { class: 'conn-inspector' });
    const sampleContact = group.pairs.find((p) => p.contact)?.contact;
    const friction = sampleContact?.parameters?.friction;
    const fit = sampleContact?.parameters?.fit;
    const prov = provenanceDetails(friction?.provenance, 'contact-friction', 'Friction basis');
    const net = group.netForceN;
    const nameMap = resolveResultInstanceNames(currentState);
    const topPair = group.pairs.find((p) => p.behavior === 'contact') ?? group.pairs[0];
    inspector.append(
      el('div', { class: 'conn-insp-head' }, [
        el('span', { class: 'conn-insp-tag', text: `Connection group · ${formatCount(group.pairs.length)} ${group.pairs.length === 1 ? 'pair' : 'pairs'}` }),
        isolateConnectionButton(connectionBodyIds(group.pairs), group.name),
      ]),
      el('div', { class: 'conn-insp-title', text: group.name }),
      el('div', { class: 'result-section-label', text: 'Joint summary' }),
      ...[
        formRow('Type', null, [
          group.contactCount ? `${group.contactCount} contact` : null,
          group.bondedCount ? `${group.bondedCount} bonded` : null,
        ].filter(Boolean).join(' · ')),
        group.contactCount
          ? formRow('Engaged pairs', 'patch-engagement', `${group.engagedCount} / ${group.contactCount}`)
          : null,
        group.maxPairClampingN != null
          ? formRow('Max pair clamping', 'total-clamping-force', forceN(group.maxPairClampingN))
          : null,
        group.contactCount > 1 && group.typicalPairClampingN != null
          ? formRow('Typical pair clamping', 'total-clamping-force', forceN(group.typicalPairClampingN))
          : null,
        group.maxPairPressureMpa != null
          ? formRow('Max patch-average pressure', 'patch-average-pressure', `${formatNumber(group.maxPairPressureMpa, 2)} MPa`)
          : null,
        formRow('Net transferred force', 'net-transferred-force', net
          ? `${formatNumber(net.magnitude, 2)} N${group.netForceTargetInstanceId != null
            ? ` onto ${formatResultBodyName(group.netForceTargetInstanceId, nameMap)}`
            : ''}`
          : '—'),
        group.contactCount
          ? formRow('Sum of clamping (all pairs)', 'total-clamping-force', forceN(group.totalClampingN))
          : null,
      ].filter(Boolean),
    );
    if (friction || fit) {
      inspector.append(
        el('div', { class: 'result-section-label', text: 'Contact settings' }),
        ...[
          friction ? el('div', { class: 'form-row' }, [
            el('span', { class: 'form-label', text: 'Friction' }),
            el('span', { class: 'form-value receipt-value-with-help' }, [
              friction.mode === 'coulomb' ? `Coulomb μ = ${friction.mu}` : 'Frictionless',
              prov,
            ]),
          ]) : null,
          fit ? formRow('Fit', 'contact-fit',
            fit.mode === 'specified' ? `${fit.entered_value} ${fit.unit}` : 'As modeled') : null,
        ].filter(Boolean),
      );
    }
    if (group.jointEstimates?.length) {
      inspector.append(el('div', { class: 'result-section-label', text: 'Bonded joint estimates (approximate)' }));
      for (const joint of group.jointEstimates) {
        const primaryLabel = formatResultBodyName(joint.primary_instance, nameMap);
        const secondaryLabel = formatResultBodyName(joint.secondary_instance, nameMap);
        inspector.append(
          el('div', { class: 'form-row' }, [
            el('span', { class: 'form-label', text: `Force on ${secondaryLabel} (from ${primaryLabel})` }),
            el('span', { class: 'form-value evidence-value', text: `F ${vectorText(joint.force_on_secondary_n, 'N')}` }),
          ]),
          el('div', { class: 'form-row' }, [
            el('span', { class: 'form-label', text: `Moment on ${secondaryLabel}` }),
            el('span', { class: 'form-value evidence-value', text: `M ${vectorText(joint.moment_on_secondary_nmm, 'N·mm')}` }),
          ]),
        );
      }
    }
    if (topPair) {
      inspector.append(el('button', {
        type: 'button',
        class: 'text-button summary-body-link',
        title: topPair.label,
        onclick: () => {
          selectedPairKey = topPair.key;
          selectedGroupId = null;
          expandedGroups.add(group.id);
          render();
        },
      }, ['Inspect top pair', icon('arrow-up-right', { size: 12 })]));
    }
    return inspector;
  }

  function renderOverlayControls(state, data) {
    if (!data?.allPairs?.some((pair) => pair.behavior === 'contact')) return null;
    const active = connectionOverlayVisible(state);
    const requested = state.appearance?.connection_overlay_mode;
    const mode = CONNECTION_OVERLAY_MODES.includes(requested) ? requested : 'engagement';
    const bar = el('div', {
      class: 'conn-filter-bar conn-overlay-controls',
      role: 'group',
      'aria-label': 'Connection condition overlay',
    }, [
      el('span', { class: 'conn-overlay-title', text: 'Overlay' }),
      ...CONNECTION_OVERLAY_MODES.map((candidate) => {
        const on = active && mode === candidate;
        return el('button', {
          type: 'button',
          class: `conn-filter-pill${on ? ' active' : ''}`,
          'aria-pressed': String(on),
          text: OVERLAY_SHORT_LABELS[candidate] ?? CONNECTION_OVERLAY_MODE_LABELS[candidate],
          title: `Color contact patches by ${CONNECTION_OVERLAY_MODE_LABELS[candidate].toLowerCase()} — display only`,
          // Selecting a mode activates the overlay; turning it off is owned
          // by the bottom Results visibility control.
          onclick: () => {
            if (on) return;
            callbacks.setAppearance({
              connection_overlay: true,
              connection_overlay_visible: true,
              connection_overlay_mode: candidate,
            });
          },
        });
      }),
    ]);
    const wrapper = el('div', { class: 'conn-overlay-wrap' }, [bar]);
    if (!active) return wrapper;
    const legend = connectionOverlayLegend(mode, data.allPairs);
    const stops = overlayPaletteStops(state);
    const legendNode = el('div', { class: 'conn-overlay-legend' });
    const swatches = overlayLegendSwatches(legend, stops);
    if (legend.kind === 'states') {
      legendNode.append(el('div', { class: 'conn-overlay-states' },
        legend.states.map((stateEntry, index) => {
          const swatch = el('span', { class: 'conn-overlay-swatch', 'aria-hidden': 'true' });
          swatch.style.setProperty('--swatch', swatches[index]?.color ?? OVERLAY_UNAVAILABLE_COLOR);
          return el('span', { class: 'conn-overlay-state' }, [swatch, el('span', { text: stateEntry.label })]);
        })));
    } else if (legend.kind === 'bins') {
      const hasPalettes = Boolean(state.paletteChoices?.length && callbacks.setPalette);
      const bins = el(hasPalettes ? 'button' : 'div', {
        ...(hasPalettes ? { type: 'button', 'aria-expanded': String(paletteMenuOpen) } : { role: 'img' }),
        class: `conn-overlay-bins${hasPalettes ? ' conn-overlay-bins-btn' : ''}`,
        'aria-label': hasPalettes
          ? `Change color palette (current scale ${legend.labels[0]} to ${legend.labels[1]})`
          : `Discrete color bins: ${legend.labels[0]} to ${legend.labels[1]}`,
        title: hasPalettes ? 'Click to change color palette' : undefined,
        onclick: hasPalettes
          ? () => {
              paletteMenuOpen = !paletteMenuOpen;
              render();
            }
          : undefined,
      });
      for (const [index, bin] of legend.bins.entries()) {
        const swatch = el('span', {
          class: 'conn-overlay-bin-swatch',
          title: bin.label,
          'aria-hidden': 'true',
        });
        swatch.style.setProperty('--swatch', swatches[index]?.color ?? OVERLAY_UNAVAILABLE_COLOR);
        bins.append(swatch);
      }
      if (legend.limit && legend.limit.position > 0) {
        const tick = el('span', {
          class: 'conn-overlay-limit-tick',
          title: legend.limit.label,
          'aria-hidden': 'true',
        });
        tick.style.left = `${legend.limit.position * 100}%`;
        bins.append(tick);
      }
      legendNode.append(bins);
      if (hasPalettes && paletteMenuOpen) {
        const currentId = state.palette?.id ?? state.paletteChoices[0]?.id;
        const menu = el('div', { class: 'conn-palette-picker', role: 'listbox', 'aria-label': 'Color palette' });
        for (const choice of state.paletteChoices) {
          const isCurrent = choice.id === currentId;
          const ramp = el('span', { class: 'conn-palette-ramp', 'aria-hidden': 'true' });
          try {
            ramp.style.background = paletteCss(paletteStops(choice));
          } catch { /* fallback to neutral */ }
          menu.append(el('button', {
            type: 'button',
            role: 'option',
            'aria-selected': String(isCurrent),
            class: `conn-palette-option${isCurrent ? ' is-selected' : ''}`,
            onclick: () => {
              paletteMenuOpen = false;
              callbacks.setPalette(choice.id);
            },
          }, [el('span', { text: choice.label ?? choice.id }), ramp]));
        }
        legendNode.append(menu);
      }
      legendNode.append(el('div', { class: 'conn-overlay-bin-labels' },
        legend.labels.map((label) => el('span', { text: label }))));
      if (legend.limit?.note)
        legendNode.append(el('div', { class: 'conn-overlay-limit', text: legend.limit.note }));
    }
    const unavailable = el('span', { class: 'conn-overlay-swatch unavailable', 'aria-hidden': 'true' });
    unavailable.style.setProperty('--swatch',
      currentState?.appearance?.connection_overlay_unavailable_color ?? OVERLAY_UNAVAILABLE_COLOR);
    legendNode.append(
      el('div', { class: 'conn-overlay-footnote', title: `${legend.unavailable} — ${legend.note}` }, [
        unavailable,
        el('span', { text: legend.note }),
      ]),
    );
    wrapper.append(legendNode);
    return wrapper;
  }

  function renderProblemSections(tree, data, q) {
    const matches = (item) => !q || item.label.toLowerCase().includes(q);
    const byClamping = (a, b) => (b.metrics?.clampingN ?? -1) - (a.metrics?.clampingN ?? -1);
    const cuePairs = data.allPairs
      .filter((pair) => pair.cues.length && matches(pair))
      .sort((a, b) => cueActionRank(a) - cueActionRank(b) || byClamping(a, b));
    const pressurePairs = data.allPairs
      .filter((pair) => pair.metrics?.pressureMpa != null && matches(pair))
      .sort((a, b) => b.metrics.pressureMpa - a.metrics.pressureMpa)
      .slice(0, 3);
    const clampPairs = data.allPairs
      .filter((pair) => pair.metrics?.clampingN != null && matches(pair))
      .sort((a, b) => b.metrics.clampingN - a.metrics.clampingN)
      .slice(0, 3);
    const shown = new Set();
    let count = 0;
    // One shared bounded batch for the whole filtered list, so a large run
    // never builds hundreds of rows at once.
    const limit = rowLimits.get('__problems__') ?? DEFAULT_ROW_BATCH;
    const section = (labelText, pairs, { showCues = false, bounded = false } = {}) => {
      const visible = pairs.filter((pair) => !shown.has(pair.key));
      if (!visible.length) return;
      tree.append(el('div', { class: 'conn-problems-label', text: labelText }));
      for (const item of visible) {
        if (bounded && count >= limit) return;
        shown.add(item.key);
        count += 1;
        tree.append(renderPairRow(item, '#94a3b8', { showCues }));
      }
    };
    // The requested extremes are bounded at three each and always visible.
    section('Highest patch-average pressure', pressurePairs);
    section('Highest clamping force', clampPairs);
    section('Attention cues', cuePairs, { showCues: true, bounded: true });
    const totalVisible = new Set(
      [...cuePairs, ...pressurePairs, ...clampPairs].map((pair) => pair.key),
    ).size;
    if (totalVisible > count) {
      tree.append(el('button', {
        type: 'button',
        class: 'conn-more-btn',
        text: `Show ${Math.min(DEFAULT_ROW_BATCH, totalVisible - count)} more…`,
        onclick: () => {
          rowLimits.set('__problems__', limit + DEFAULT_ROW_BATCH);
          renderTreeOnly();
        },
      }));
    }
    if (!count) {
      tree.append(el('p', { class: 'hint conn-empty', text: 'No pairs match these inspection cues.' }));
      tree.append(el('p', { class: 'hint conn-cue-note', text: CONNECTION_CUE_NOTE }));
    }
  }

  /** Compact non-flex limits footer under the full-height list. */
  const limitsFooter = () => el('details', { class: 'conn-limits-note' }, [
    el('summary', { text: 'Saved contact limits' }),
    el('p', { class: 'hint', text: CONNECTION_RESULT_LIMITS }),
  ]);

  function clampBackingInspector(backing) {
    const inspector = el('div', { class: 'conn-inspector' });
    const isoIds = backing.clampedInstanceId != null ? [backing.clampedInstanceId] : [];
    inspector.append(
      el('div', { class: 'conn-insp-head' }, [
        el('span', { class: 'conn-insp-tag', text: 'Screw mount · Backing surface' }),
        isoIds.length ? isolateConnectionButton(isoIds, backing.label) : null,
      ].filter(Boolean)),
      el('div', { class: 'conn-insp-title', text: backing.label }),
      el('div', { class: 'result-section-label', text: 'Contact summary' }),
      ...[
        backing.clampedBody ? formRow('Clamped body', null, backing.clampedBody) : null,
        backing.faces.length ? formRow(backing.faces.length === 1 ? 'Face' : 'Faces', null, backing.faces.map((id) => `#${id}`).join(', ')) : null,
        Number.isFinite(backing.maxOpeningMm) ? formRow('Maximum opening', null, formatSmallLengthMm(backing.maxOpeningMm)) : null,
        Number.isFinite(backing.maxMotionMm) ? formRow('Max motion along backing', null, formatSmallLengthMm(backing.maxMotionMm)) : null,
      ].filter(Boolean),
      el('div', { class: 'result-section-label', text: 'After seating vs. working load' }),
      stageMatrix(backing.preload, backing.working, contactMetrics),
    );
    return inspector;
  }

  function clampScrewGroupInspector(clampInfo) {
    const inspector = el('div', { class: 'conn-inspector' });
    const isoIds = clampInfo.clampedInstanceId != null ? [clampInfo.clampedInstanceId] : [];
    inspector.append(
      el('div', { class: 'conn-insp-head' }, [
        el('span', {
          class: 'conn-insp-tag',
          text: `Screw mount · ${formatCount(clampInfo.screws.length)} ${clampInfo.screws.length === 1 ? 'screw' : 'screws'}`,
        }),
        isoIds.length ? isolateConnectionButton(isoIds, 'Mounting screws') : null,
      ].filter(Boolean)),
      el('div', { class: 'conn-insp-title', text: 'Mounting screws' }),
      el('div', { class: 'result-section-label', text: 'Group summary' }),
      ...[
        clampInfo.clampedBody ? formRow('Clamped body', null, clampInfo.clampedBody) : null,
        Number.isFinite(clampInfo.friction) ? formRow('Friction', 'contact-friction', `Coulomb μ = ${formatNumber(clampInfo.friction, 2)}`) : null,
        clampInfo.maxHeadN != null ? formRow('Max head force', null, `${formatNumber(clampInfo.maxHeadN, 1)} N`) : null,
        clampInfo.maxShankN != null ? formRow('Max shank force', null, `${formatNumber(clampInfo.maxShankN, 1)} N`) : null,
        clampInfo.maxScrewP != null ? formRow('Max peak pressure', null, `${formatNumber(clampInfo.maxScrewP, 2)} MPa`) : null,
      ].filter(Boolean),
      el('div', { class: 'result-section-label', text: 'Individual screws' }),
      ...clampInfo.screws.map((screw) => el('div', { class: 'form-row' }, [
        el('button', {
          type: 'button',
          class: 'text-button summary-body-link',
          onclick: () => {
            selectedClampItem = { kind: 'screw', id: screw.id };
            selectedGroupId = null;
            selectedPairKey = null;
            expandedGroups.add(CLAMP_SCREWS_GROUP_KEY);
            render();
          },
        }, [screw.label, icon('arrow-up-right', { size: 12 })]),
        el('span', { class: 'form-value evidence-value', text: screw.meta }),
      ])),
    );
    return inspector;
  }

  function clampScrewInspector(screw) {
    const inspector = el('div', { class: 'conn-inspector' });
    const isoIds = screw.clampedInstanceId != null ? [screw.clampedInstanceId] : [];
    const roles = [
      ['Head seat', screw.head],
      ['Screw hole', screw.shank],
    ].filter(([, data]) => Boolean(data));
    inspector.append(
      el('div', { class: 'conn-insp-head' }, [
        el('span', {
          class: 'conn-insp-tag',
          text: `Screw mount · ${roles.length} ${roles.length === 1 ? 'contact' : 'contacts'}`,
        }),
        isoIds.length ? isolateConnectionButton(isoIds, screw.label) : null,
      ].filter(Boolean)),
      el('div', { class: 'conn-insp-title', text: screw.label }),
      screw.clampedBody ? formRow('Mounted body', null, screw.clampedBody) : null,
    );
    for (const [roleTitle, roleData] of roles) {
      inspector.append(
        el('div', { class: 'result-section-label', text: roleTitle }),
        roleData.faces.length
          ? formRow(roleData.faces.length === 1 ? 'Face' : 'Faces', null, roleData.faces.map((id) => `#${id}`).join(', '))
          : null,
        stageMatrix(roleData.preload, roleData.working, contactMetrics),
      );
    }
    return inspector;
  }

  /** Selected inspector projection for the stage window, or null without one. */
  function selectedInspector(data) {
    if (selectedClampItem && clampData) {
      if (selectedClampItem.kind === 'backing' && clampData.backing) {
        return { title: clampData.backing.label, content: clampBackingInspector(clampData.backing) };
      }
      if (selectedClampItem.kind === 'screw-group' && clampData.screws.length) {
        return { title: 'Mounting screws', content: clampScrewGroupInspector(clampData) };
      }
      if (selectedClampItem.kind === 'screw') {
        const screw = clampData.screws.find((s) => s.id === selectedClampItem.id);
        if (screw) return { title: screw.label, content: clampScrewInspector(screw) };
      }
    }
    if (selectedPairKey && data) {
      const item = data.allPairs.find((p) => p.key === selectedPairKey);
      if (item) return { title: item.label, content: pairInspector(item) };
    }
    if (selectedGroupId && data) {
      const group = data.groups.find((g) => g.id === selectedGroupId);
      if (group) return { title: group.name, content: groupInspector(data, group) };
    }
    return null;
  }

  function render() {
    const state = currentState;
    const run = state?.run;
    // Connection inspection is contextual to the active Connections drawer.
    // Collapsing the drawer leaves it active; choosing another drawer hides
    // the stage inspector and clears the overlay without changing preferences.
    if (state?.mode !== 'results' || callbacks.isActive?.() === false) {
      root.replaceChildren(el('p', { class: 'hint', text: 'Open Connections to inspect joints.' }));
      callbacks.hideInspector?.();
      syncOverlay();
      return;
    }
    if (run?.loading) {
      root.replaceChildren(el('p', { class: 'hint', text: 'Loading run…' }));
      callbacks.hideInspector?.();
      return;
    }
    const clamp = run?.summary?.screw_mount;
    if (clamp !== displayedClamp) {
      displayedClamp = clamp;
      clampData = buildClampContacts(clamp);
    }
    const hasAssemblyConnections = Boolean(run?.summary?.assembly?.connections?.length);
    if (!hasAssemblyConnections && !clampData) {
      root.replaceChildren(
        run?.error
          ? el('p', { class: 'hint error-text', text: `Could not load run: ${run.error}` })
          : el('p', { class: 'hint', text: 'Open a completed assembly run with connections to inspect joints.' }),
      );
      callbacks.hideInspector?.();
      return;
    }
    if (run?.error && !hasAssemblyConnections) {
      root.replaceChildren(el('p', { class: 'hint error-text', text: `Could not load run: ${run.error}` }));
      callbacks.hideInspector?.();
      return;
    }

    const runId = run?.receipt?.id ?? null;
    if (runId && runId !== seededClampRunId && clampData?.screws?.length) {
      seededClampRunId = runId;
      expandedGroups.add(CLAMP_SCREWS_GROUP_KEY);
    }

    const data = hasAssemblyConnections ? (currentData ?? buildData(state)) : null;
    currentData = data;
    const hasContactPairs = Boolean(data?.allPairs?.some((pair) => pair.behavior === 'contact'));
    if (!hasContactPairs && sortMode !== 'group') sortMode = 'group';
    // Same factual counts the rail indicator uses, for the Flagged pill.
    const attentionCount = hasAssemblyConnections
      ? connectionAttentionSummary({
          assembly: run.summary.assembly,
          modelLoad: modelLoadN(run.summary),
          warnings: Array.isArray(run.summary.warnings) ? run.summary.warnings : [],
          restraintWarnings: receiptRestraintWarnings(run.receipt),
        }).count
      : 0;
    const prevScroll = root.querySelector('.conn-tree')?.scrollTop ?? 0;

    const search = el('input', {
      type: 'search',
      class: 'form-control conn-search',
      placeholder: hasAssemblyConnections ? 'Filter groups, body #, or face…' : 'Filter backing & screw contacts…',
      'aria-label': 'Filter result connections',
      value: query,
    });
    search.addEventListener('input', () => {
      query = search.value;
      renderTreeOnly();
    });

    const guidesBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-icon-btn',
      title: 'Connection guides (Cue guide & Force guide)',
      'aria-label': 'Connection guides',
      'aria-expanded': 'false',
      popovertarget: 'resultConnGuidesMenu',
    }, [icon('circle-question-mark', { size: 14 })]);
    const guidesMenu = el('div', {
      id: 'resultConnGuidesMenu',
      class: 'conn-overflow-menu',
      role: 'menu',
      popover: 'auto',
    }, [
      el('button', {
        type: 'button',
        class: 'conn-menu-item',
        role: 'menuitem',
        dataset: { glossary: 'assessing-flagged-cues' },
        text: 'Cue guide',
        title: 'How flagged connection cues work',
        onclick: () => { if (guidesMenu.matches(':popover-open')) guidesMenu.hidePopover(); },
      }),
      el('button', {
        type: 'button',
        class: 'conn-menu-item',
        role: 'menuitem',
        dataset: { cheatsheet: 'force-newtons' },
        text: 'Force guide',
        title: 'Forces & clamping (newtons) intuition cheatsheet',
        onclick: () => { if (guidesMenu.matches(':popover-open')) guidesMenu.hidePopover(); },
      }),
    ]);
    guidesMenu.style.display = 'none';
    guidesMenu.addEventListener('beforetoggle', (event) => {
      const isOpen = event.newState === 'open';
      guidesBtn.setAttribute('aria-expanded', String(isOpen));
      if (isOpen) positionOverflowMenu(guidesMenu, guidesBtn);
    });
    guidesMenu.addEventListener('toggle', (event) => {
      if (event.newState === 'closed') guidesMenu.style.display = 'none';
    });

    const toolbarRows = [];
    const topRow = el('div', { class: 'conn-toolbar-row' }, [
      search,
      hasAssemblyConnections
        ? el('button', {
            type: 'button',
            class: 'tool-btn conn-foot-btn conn-diag-btn',
            title: 'Open Connection diagnostics modal to locate cues and extremes in 3D',
            onclick: () => callbacks.openDiagnostics?.(),
          }, [icon('target', { size: 12 }), 'Diagnostics'])
        : null,
      guidesBtn,
      guidesMenu,
    ].filter(Boolean));
    toolbarRows.push(topRow);

    if (hasAssemblyConnections && (hasContactPairs || attentionCount > 0 || (data?.groups?.length ?? 0) > 1)) {
      const controlsRow = el('div', { class: 'conn-toolbar-row conn-toolbar-controls' });
      if (hasContactPairs || (data?.groups?.length ?? 0) > 1) {
        const sortSelect = el('select', {
          class: 'form-control conn-compact-select',
          'aria-label': 'Sort connections',
          title: 'Order connection list',
        }, [
          el('option', { value: 'group', text: 'By group' }),
          ...(hasContactPairs ? [
            el('option', { value: 'clamp', text: 'Clamping · N' }),
            el('option', { value: 'shear', text: 'Shear · N' }),
            el('option', { value: 'engagement', text: 'Engage %' }),
          ] : []),
        ]);
        sortSelect.value = sortMode;
        sortSelect.addEventListener('change', () => {
          sortMode = sortSelect.value;
          sortDirection = 'desc';
          problemsOnly = false;
          selectedGroupId = null;
          render();
          syncOverlay();
        });
        const dirBtn = el('button', {
          type: 'button',
          class: 'tool-btn conn-icon-btn',
          title: sortDirection === 'desc' ? 'Sorted high to low — click to reverse' : 'Sorted low to high — click to reverse',
          'aria-label': sortDirection === 'desc' ? 'Reverse sort order to ascending' : 'Reverse sort order to descending',
          onclick: () => {
            sortDirection = sortDirection === 'desc' ? 'asc' : 'desc';
            render();
            syncOverlay();
          },
        }, [icon(sortDirection === 'desc' ? 'chevron-down' : 'chevron-up', { size: 13 })]);
        controlsRow.append(sortSelect, dirBtn);
      }
      if (hasContactPairs || attentionCount > 0) {
        controlsRow.append(el('button', {
          type: 'button',
          class: `conn-filter-pill${problemsOnly ? ' active' : ''}`,
          'aria-pressed': String(problemsOnly),
          text: `Flagged${attentionCount ? ` · ${attentionCount}` : ''}`,
          title: CONNECTION_CUE_NOTE,
          onclick: () => {
            problemsOnly = !problemsOnly;
            selectedGroupId = null;
            selectedPairKey = null;
            selectedClampItem = null;
            render();
            syncOverlay();
          },
        }));
      }
      toolbarRows.push(controlsRow);
    }

    const overlayControls = hasAssemblyConnections ? renderOverlayControls(state, data) : null;
    if (overlayControls) toolbarRows.push(overlayControls);

    const bodyWrap = el('div', { class: 'conn-win-body' });

    function appendClampSections(tree, q) {
      if (!clampData) return;
      const backing = clampData.backing;
      const backingMatches = Boolean(backing && (!q || backing.searchText.includes(q)));
      const matchingScrews = clampData.screws.filter((screw) =>
        !q || 'mounting screws'.includes(q) || screw.searchText.includes(q));
      if (!backingMatches && !matchingScrews.length) return;

      if (hasAssemblyConnections && tree.childElementCount > 0) {
        tree.append(el('div', { class: 'conn-problems-label', text: 'Screw mount' }));
      }

      const clampLeadSlot = (label) => {
        if (!hasAssemblyConnections) return null;
        return clampData.clampedInstanceId != null
          ? isolateConnectionButton([clampData.clampedInstanceId], label)
          : el('span', { class: 'conn-eye-spacer', 'aria-hidden': 'true' });
      };

      if (backingMatches) {
        const isSelected = selectedClampItem?.kind === 'backing';
        const row = el('div', {
          class: `conn-row conn-group-row conn-group-row-stacked${isSelected ? ' is-selected' : ''}`,
          role: 'treeitem',
          tabindex: '0',
          dataset: { clampItem: 'backing' },
        }, [
          clampLeadSlot(backing.label),
          el('span', { class: 'conn-twisty', 'aria-hidden': 'true' }),
          el('span', { class: 'conn-color-rail' }),
          el('div', { class: 'conn-row-main' }, [
            el('span', { class: 'conn-group-name', text: backing.label }),
            el('span', { class: 'conn-row-meta', text: backing.meta }),
          ]),
          el('span', { class: `conn-target-btn${isSelected ? ' selected' : ''}` }, [
            el('span', { class: 'conn-target-dot' }),
          ]),
        ].filter(Boolean));
        row.style.setProperty('--row-color', backing.color);
        row.addEventListener('click', () => {
          selectedClampItem = { kind: 'backing' };
          selectedGroupId = null;
          selectedPairKey = null;
          render();
        });
        row.addEventListener('keydown', (event) => {
          if (event.target !== row) return;
          if (event.key !== 'Enter' && event.key !== ' ') return;
          if (event.key === ' ') event.preventDefault();
          row.click();
          root.querySelector('.conn-row[data-clamp-item="backing"]')?.focus?.();
        });
        row.addEventListener('mouseenter', () => {
          hoveredClampFaces = backing.faces.length ? { faceIds: backing.faces, color: backing.color } : null;
          syncOverlay();
        });
        row.addEventListener('mouseleave', () => {
          hoveredClampFaces = null;
          syncOverlay();
        });
        tree.append(row);
      }

      if (matchingScrews.length) {
        const isExpanded = expandedGroups.has(CLAMP_SCREWS_GROUP_KEY) || Boolean(q);
        const isGroupSelected = selectedClampItem?.kind === 'screw-group';
        const hasSelectedScrew = selectedClampItem?.kind === 'screw';
        const groupRow = el('div', {
          class: `conn-row conn-group-row conn-group-row-stacked${isGroupSelected ? ' is-selected' : ''}${hasSelectedScrew ? ' has-selected-child' : ''}`,
          role: 'treeitem',
          tabindex: '0',
          'aria-expanded': String(isExpanded),
          dataset: { clampGroup: CLAMP_SCREWS_GROUP_KEY },
        }, [
          clampLeadSlot('Mounting screws'),
          el('button', {
            type: 'button',
            class: 'conn-twisty',
            'aria-label': isExpanded ? 'Collapse Mounting screws' : 'Expand Mounting screws',
            onclick: (event) => {
              event.stopPropagation();
              if (expandedGroups.has(CLAMP_SCREWS_GROUP_KEY)) expandedGroups.delete(CLAMP_SCREWS_GROUP_KEY);
              else expandedGroups.add(CLAMP_SCREWS_GROUP_KEY);
              renderTreeOnly();
            },
          }, [icon(isExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
          el('span', { class: 'conn-color-rail' }),
          el('div', { class: 'conn-row-main' }, [
            el('span', {
              class: 'conn-group-name',
              text: `Mounting screws (${formatCount(clampData.screws.length)})`,
            }),
            el('span', { class: 'conn-row-meta', text: clampData.screwGroupMeta }),
          ]),
          el('span', { class: `conn-target-btn${isGroupSelected ? ' selected' : hasSelectedScrew ? ' partial' : ''}` }, [
            el('span', { class: 'conn-target-dot' }),
          ]),
        ].filter(Boolean));
        groupRow.style.setProperty('--row-color', SETUP_HARDWARE_COLOR);
        groupRow.addEventListener('click', () => {
          selectedClampItem = { kind: 'screw-group' };
          selectedGroupId = null;
          selectedPairKey = null;
          render();
        });
        groupRow.addEventListener('keydown', (event) => {
          if (event.target !== groupRow) return;
          if (event.key !== 'Enter' && event.key !== ' ') return;
          if (event.key === ' ') event.preventDefault();
          groupRow.click();
          root.querySelector(`.conn-row[data-clamp-group="${CLAMP_SCREWS_GROUP_KEY}"]`)?.focus?.();
        });
        groupRow.addEventListener('mouseenter', () => {
          hoveredClampFaces = clampData.screwFaces.length
            ? { faceIds: clampData.screwFaces, color: SETUP_HARDWARE_COLOR }
            : null;
          syncOverlay();
        });
        groupRow.addEventListener('mouseleave', () => {
          hoveredClampFaces = null;
          syncOverlay();
        });
        tree.append(groupRow);

        if (isExpanded) {
          for (const screw of matchingScrews) {
            const isSelected = selectedClampItem?.kind === 'screw' && selectedClampItem.id === screw.id;
            const childRow = el('div', {
              class: `conn-row conn-pair-row conn-clamp-screw-row${isSelected ? ' is-selected' : ''}`,
              role: 'treeitem',
              tabindex: '0',
              dataset: { clampItem: screw.id },
            }, [
              hasAssemblyConnections ? el('span', { class: 'conn-eye-spacer', 'aria-hidden': 'true' }) : null,
              el('span', { class: 'conn-color-rail conn-color-rail-child' }),
              el('div', { class: 'conn-row-main' }, [
                el('span', { class: 'conn-pair-name', text: screw.label }),
                el('span', { class: 'conn-row-meta', text: screw.meta }),
              ]),
              el('span', { class: 'conn-target-btn' }, [
                el('span', { class: `conn-target-square${isSelected ? ' selected' : ''}` }),
              ]),
            ].filter(Boolean));
            childRow.style.setProperty('--row-color', screw.color);
            childRow.addEventListener('click', () => {
              selectedClampItem = { kind: 'screw', id: screw.id };
              selectedGroupId = null;
              selectedPairKey = null;
              render();
            });
            childRow.addEventListener('keydown', (event) => {
              if (event.target !== childRow) return;
              if (event.key !== 'Enter' && event.key !== ' ') return;
              if (event.key === ' ') event.preventDefault();
              childRow.click();
              root.querySelector(`.conn-row[data-clamp-item="${screw.id}"]`)?.focus?.();
            });
            childRow.addEventListener('mouseenter', () => {
              hoveredClampFaces = screw.faces.length ? { faceIds: screw.faces, color: screw.color } : null;
              syncOverlay();
            });
            childRow.addEventListener('mouseleave', () => {
              hoveredClampFaces = null;
              syncOverlay();
            });
            tree.append(childRow);
          }
        }
      }
    }

    function renderTreeOnly() {
      const q = query.trim().toLowerCase();
      const tree = el('div', {
        class: 'conn-tree',
        role: 'tree',
        'aria-label': hasAssemblyConnections ? 'Result connections' : 'Support contacts',
      });

      if (hasAssemblyConnections) {
        if (problemsOnly) {
          renderProblemSections(tree, data, q);
        } else if (sortMode !== 'group') {
          const metricValue = (pair) => (sortMode === 'clamp'
            ? pair.metrics?.clampingN
            : sortMode === 'shear'
              ? pair.metrics?.integratedShearN
              : pair.metrics?.engagementFraction);
          const sorted = [...data.allPairs]
            .filter((p) => !q || p.label.toLowerCase().includes(q) || p.behavior.includes(q))
            .sort((a, b) => {
              const va = metricValue(a);
              const vb = metricValue(b);
              if (va == null && vb == null) return 0;
              if (va == null) return 1;
              if (vb == null) return -1;
              return sortDirection === 'desc' ? vb - va : va - vb;
            });
          const limit = rowLimits.get('__flat__') ?? DEFAULT_ROW_BATCH;
          for (const item of sorted.slice(0, limit)) {
            tree.append(renderPairRow(item, '#38bdf8'));
          }
          if (sorted.length > limit) {
            tree.append(el('button', {
              type: 'button',
              class: 'conn-more-btn',
              text: `Show ${Math.min(DEFAULT_ROW_BATCH, sorted.length - limit)} more…`,
              onclick: () => {
                rowLimits.set('__flat__', limit + DEFAULT_ROW_BATCH);
                renderTreeOnly();
              },
            }));
          }
        } else {
          const orderedGroups = sortDirection === 'asc' ? [...data.groups].reverse() : data.groups;
          for (const group of orderedGroups) {
            const matching = q
              ? group.pairs.filter((p) => group.name.toLowerCase().includes(q) || p.label.toLowerCase().includes(q))
              : group.pairs;
            if (q && !matching.length) continue;

            const isExpanded = expandedGroups.has(group.id) || Boolean(q);
            const isSelected = selectedGroupId === group.id && !selectedPairKey && !selectedClampItem;
            const rail = el('span', { class: 'conn-color-rail' });
            const dot = el('span', { class: 'conn-target-dot' });

            const meta = group.contactCount
              ? [
                  `${group.engagedCount}/${group.contactCount} engaged`,
                  group.maxPairClampingN != null ? `max ${formatNumber(group.maxPairClampingN, 0)} N` : null,
                  group.maxPairPressureMpa != null ? `${formatNumber(group.maxPairPressureMpa, 1)} MPa` : null,
                ].filter(Boolean).join(' · ')
              : `${group.pairs.length} bonded`;

            const row = el('div', {
              class: `conn-row conn-group-row conn-group-row-stacked${isSelected ? ' is-selected' : ''}`,
              role: 'treeitem',
              tabindex: '0',
              'aria-expanded': String(isExpanded),
              dataset: { groupId: group.id },
            }, [
              isolateConnectionButton(connectionBodyIds(group.pairs), group.name),
              el('button', {
                type: 'button',
                class: 'conn-twisty',
                'aria-label': isExpanded ? `Collapse ${group.name}` : `Expand ${group.name}`,
                onclick: (event) => {
                  event.stopPropagation();
                  if (expandedGroups.has(group.id)) expandedGroups.delete(group.id);
                  else expandedGroups.add(group.id);
                  renderTreeOnly();
                },
              }, [icon(isExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
              rail,
              el('div', { class: 'conn-row-main' }, [
                el('span', { class: 'conn-group-name', text: group.name }),
                el('span', { class: 'conn-row-meta', text: meta }),
              ]),
              el('span', { class: `conn-target-btn${isSelected ? ' selected' : ''}` }, [dot]),
            ]);
            row.style.setProperty('--row-color', group.color);
            row.addEventListener('click', () => {
              selectedGroupId = group.id;
              selectedPairKey = null;
              selectedClampItem = null;
              render();
            });
            row.addEventListener('keydown', (event) => {
              if (event.target !== row) return;
              if (event.key !== 'Enter' && event.key !== ' ') return;
              if (event.key === ' ') event.preventDefault();
              row.click();
              [...root.querySelectorAll('.conn-row[role="treeitem"]')]
                .find((n) => n.dataset.groupId === group.id)
                ?.focus?.();
            });
            row.addEventListener('mouseenter', () => {
              hoveredGroupId = group.id;
              syncOverlay();
            });
            row.addEventListener('mouseleave', () => {
              if (hoveredGroupId === group.id) hoveredGroupId = null;
              syncOverlay();
            });
            tree.append(row);

            if (isExpanded) {
              const limit = rowLimits.get(group.id) ?? DEFAULT_ROW_BATCH;
              for (const item of matching.slice(0, limit)) {
                tree.append(renderPairRow(item, group.color));
              }
              if (matching.length > limit) {
                tree.append(el('button', {
                  type: 'button',
                  class: 'conn-more-btn',
                  text: `Show ${Math.min(DEFAULT_ROW_BATCH, matching.length - limit)} more…`,
                  onclick: () => {
                    rowLimits.set(group.id, limit + DEFAULT_ROW_BATCH);
                    renderTreeOnly();
                  },
                }));
              }
            }
          }
        }
      }
      if (!problemsOnly) appendClampSections(tree, q);
      if (!tree.childElementCount) {
        tree.append(el('p', { class: 'hint conn-empty', text: 'No connections match that filter.' }));
      }
      // Details live in the movable stage window; the tree keeps its height
      // and the saved-result limits stay discoverable as a non-flex footer.
      const inspector = selectedInspector(data);
      if (inspector) callbacks.showInspector?.(inspector);
      else callbacks.hideInspector?.();
      bodyWrap.replaceChildren(...[tree, hasAssemblyConnections ? limitsFooter() : null].filter(Boolean));
    }

    renderTreeOnly();
    root.replaceChildren(
      el('div', { class: 'conn-toolbar' }, toolbarRows),
      bodyWrap,
    );
    const tree = bodyWrap.querySelector('.conn-tree');
    if (tree) tree.scrollTop = prevScroll;
    syncOverlay();
  }

  return {
    render(state) {
      currentState = state;
      const runId = state.run?.receipt?.id ?? null;
      if (runId !== lastRunId) {
        lastRunId = runId;
        seededClampRunId = null;
        expandedGroups.clear();
        rowLimits.clear();
        selectedGroupId = null;
        selectedPairKey = null;
        selectedClampItem = null;
        hoveredGroupId = null;
        hoveredPairKey = null;
        hoveredClampFaces = null;
        query = '';
        problemsOnly = false;
        sortMode = 'group';
        sortDirection = 'desc';
        // A new run must never briefly render the previous run's connection
        // data or keep a stale overlay signature/legend entry.
        currentData = null;
        lastOverlaySignature = null;
        overlayLegendEntry = null;
      }
      render();
      // Catch early-return paths (loading/empty) so a stale overlay from a
      // previous run or mode can never survive the drawer's own update.
      syncOverlay();
    },
    /** Open the drawer focused on one pair (viewport patch clicks land here). */
    selectPair(pairKey) {
      selectedPairKey = pairKey;
      selectedGroupId = null;
      selectedClampItem = null;
      currentData = currentData ?? buildData(currentState);
      for (const group of currentData?.groups ?? []) {
        if (group.pairs.some((pair) => pair.key === pairKey)) expandedGroups.add(group.id);
      }
      render();
      root.querySelector(`.conn-row[data-pair-key="${CSS.escape(pairKey)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    },
    /** Clear transient selection/hover emphasis; the condition overlay persists. */
    clearHighlight() {
      selectedGroupId = null;
      selectedPairKey = null;
      selectedClampItem = null;
      hoveredGroupId = null;
      hoveredPairKey = null;
      hoveredClampFaces = null;
      syncOverlay();
    },
    /** Clear selection and re-project the list (used by the stage window close). */
    clearSelection() {
      selectedGroupId = null;
      selectedPairKey = null;
      selectedClampItem = null;
      hoveredGroupId = null;
      hoveredPairKey = null;
      hoveredClampFaces = null;
      render();
    },
    /**
     * Explicit post-geometry hook: reapplies the active overlay after
     * viewer.setGeometry clears it, without relying on render ordering.
     */
    syncOverlay(state = null, force = false) {
      syncOverlay(state ?? currentState, force);
    },
    /** Shared presentation state for field legend and body-surface styling. */
    isConditionActive() {
      return connectionOverlayVisible(currentState);
    },
    /** Stage-corner legend entry for the active condition overlay, or null. */
    overlayLegendEntry() {
      return overlayLegendEntry;
    },
  };
}
