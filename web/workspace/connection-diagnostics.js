import { formatCount, formatNumber } from '../number-format.js';
import { createUnifiedViewer } from '../viewer/unified-viewer.js';
import { attachDiagnosticGuides } from './diagnostic-guides.js';
import { el, icon } from './dom.js';
import {
  CONNECTION_CUE_LABELS,
  CONNECTION_CUE_NOTE,
  connectionAttentionSummary,
  frictionDemandCell,
  groupResultConnections,
  modelLoadN,
  receiptRestraintWarnings,
} from './connection-results.js';
import { createLayerWindowState, DEFAULT_ROW_BATCH } from './layer-window.js';

const TOP_EXTREMES = 10;

const CUE_FILTERS = [
  { id: 'open', label: 'Open', cueKey: 'open' },
  { id: 'high-friction', label: 'Friction >100%', cueKey: 'high-friction' },
  { id: 'preload-loss', label: 'Preload loss', cueKey: 'preload-loss' },
  { id: 'low-engagement', label: 'Engage <50%', cueKey: 'low-engagement' },
  { id: 'top-pressure', label: 'Top pressure' },
  { id: 'top-clamping', label: 'Top clamping' },
  { id: 'all', label: 'All' },
];

export function createConnectionDiagnostics(dialog, { onInspectInMain = null } = {}) {
  const viewport = dialog.querySelector('.conn-diag-viewport');
  const status = dialog.querySelector('footer [role="status"]');
  const selection = dialog.querySelector('[data-conn-diag-selection]');
  const cueStrip = dialog.querySelector('[data-conn-diag-cues]');
  const controlsHost = dialog.querySelector('[data-conn-diag-controls]');
  const treeHost = dialog.querySelector('[data-conn-diag-tree]');
  const legendHost = dialog.querySelector('[data-conn-diag-legend]');
  const fit = dialog.querySelector('[data-fit-conn-diag]');

  let request = null;
  let viewer = null;
  let currentRunId = null;
  let loadedRunId = null;
  let geometry = null;
  let groupedData = null;
  let attention = null;
  let activeFilter = 'top-pressure';
  let sortMode = 'group'; // 'group' | 'pressure' | 'clamp' | 'engagement' | 'friction'
  let sortDirection = 'desc';
  let query = '';
  let selectedPairKey = null;
  let hoveredPairKey = null;
  // Shared ephemeral layer-window state: ui.expanded (groups) and ui.rowLimits.
  const ui = createLayerWindowState();
  let clearGuides = null;

  function release() {
    request?.abort();
    clearGuides?.();
    clearGuides = null;
    viewer?.dispose();
    viewer = null;
    currentRunId = null;
    loadedRunId = null;
    geometry = null;
    groupedData = null;
    attention = null;
    selectedPairKey = null;
    hoveredPairKey = null;
    ui.reset();
  }

  function token(name) {
    return getComputedStyle(dialog).getPropertyValue(name).trim();
  }

  function filterColor(filterId, pair) {
    const red = token('--red-hot') || '#f43f5e';
    const amber = token('--amber-warn') || '#f59e0b';
    const cyan = token('--cyan-accent') || '#2ec4f3';
    const teal = token('--teal-bright') || '#20d6a8';
    if (filterId === 'open' || filterId === 'high-friction') return red;
    if (filterId === 'preload-loss' || filterId === 'low-engagement') return amber;
    if (filterId === 'top-pressure' || filterId === 'top-clamping') return cyan;
    if (pair?.cues?.includes('open') || pair?.cues?.includes('high-friction')) return red;
    if (pair?.cues?.includes('preload-loss') || pair?.cues?.includes('low-engagement')) return amber;
    return teal;
  }

  function filteredPairs() {
    const all = groupedData?.allPairs ?? [];
    if (activeFilter === 'open') return all.filter((p) => p.cues.includes('open'));
    if (activeFilter === 'high-friction') return all.filter((p) => p.cues.includes('high-friction'));
    if (activeFilter === 'preload-loss') return all.filter((p) => p.cues.includes('preload-loss'));
    if (activeFilter === 'low-engagement') return all.filter((p) => p.cues.includes('low-engagement'));
    if (activeFilter === 'top-pressure') {
      return all
        .filter((p) => p.metrics?.pressureMpa != null)
        .sort((a, b) => b.metrics.pressureMpa - a.metrics.pressureMpa)
        .slice(0, TOP_EXTREMES);
    }
    if (activeFilter === 'top-clamping') {
      return all
        .filter((p) => p.metrics?.clampingN != null)
        .sort((a, b) => b.metrics.clampingN - a.metrics.clampingN)
        .slice(0, TOP_EXTREMES);
    }
    return all.filter((p) => p.behavior === 'contact');
  }

  function pairMeta(pair) {
    const m = pair.metrics;
    if (!m) return pair.behavior === 'bonded' ? 'bonded' : 'no contact data';
    const parts = [];
    if (m.engagementFraction != null) parts.push(`${formatNumber(100 * m.engagementFraction, 0)}% engage`);
    if (m.pressureMpa != null) parts.push(`${formatNumber(m.pressureMpa, 1)} MPa`);
    if (m.clampingN != null) parts.push(`${formatNumber(m.clampingN, 0)} N`);
    if (m.frictionDemandFraction != null && activeFilter === 'high-friction') {
      parts.push(`friction ${frictionDemandCell(m)}`);
    }
    return parts.join(' · ') || 'contact';
  }

  function updateSelectionReadout() {
    const pair = selectedPairKey
      ? groupedData?.allPairs?.find((p) => p.key === selectedPairKey)
      : null;
    selection.hidden = !pair;
    selection.replaceChildren();
    if (!pair) return;
    const summary = `${pair.label} · ${pairMeta(pair)}`;
    selection.append(el('span', { text: summary }));
    if (typeof onInspectInMain === 'function') {
      selection.append(el('button', {
        type: 'button',
        class: 'tool-btn',
        text: 'Isolate in main view',
        onclick: () => {
          const bodyIds = [pair.primaryInstanceId, pair.secondaryInstanceId].filter(Number.isInteger);
          dialog.close();
          onInspectInMain(pair.key, bodyIds);
        },
      }));
    }
  }

  function syncViewerOverlay() {
    if (!viewer || !groupedData) return;
    const visible = filteredPairs();
    const patches = visible
      .filter((pair) => pair.secondaryFaceId != null)
      .map((pair) => ({
        pairKey: pair.key,
        faceIds: [pair.secondaryFaceId],
        color: filterColor(activeFilter, pair),
        value: pair.metrics?.pressureMpa ?? null,
      }));
    const activeKey = hoveredPairKey ?? selectedPairKey;
    let primaryOutlines = null;
    if (activeKey) {
      const pair = groupedData.allPairs.find((p) => p.key === activeKey);
      if (pair?.secondaryFaceId != null) {
        primaryOutlines = { faceIds: [pair.secondaryFaceId], color: '#ffffff' };
      }
    }
    viewer.setConnectionOverlay(
      patches.length || primaryOutlines
        ? { patches, primaryOutlines, selectable: true }
        : null,
    );
  }

  function selectPair(pairKey, { scrollRow = false } = {}) {
    selectedPairKey = pairKey;
    if (pairKey && groupedData) {
      for (const group of groupedData.groups) {
        if (group.pairs.some((p) => p.key === pairKey)) ui.expanded.add(group.id);
      }
    }
    renderTree();
    updateSelectionReadout();
    syncViewerOverlay();
    if (scrollRow && pairKey) {
      treeHost
        .querySelector(`.conn-row[data-pair-key="${CSS.escape(pairKey)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    }
  }

  function renderCueStrip() {
    const counts = {
      open: attention?.openCount ?? 0,
      'high-friction': attention?.highFrictionCount ?? 0,
      'preload-loss': attention?.preloadLossCount ?? 0,
      'low-engagement': attention?.lowEngagementCount ?? 0,
      all: (groupedData?.allPairs ?? []).filter((p) => p.behavior === 'contact').length,
    };
    cueStrip.replaceChildren(
      ...CUE_FILTERS.map((entry) => {
        const hasCount = Object.hasOwn(counts, entry.id);
        const n = hasCount ? counts[entry.id] : null;
        const active = activeFilter === entry.id;
        return el('button', {
          type: 'button',
          class: `conn-diag-cue-pill${active ? ' active' : ''}${n === 0 ? ' is-zero' : ''}`,
          'aria-pressed': String(active),
          title: CONNECTION_CUE_NOTE,
          text: hasCount ? `${entry.label} · ${n}` : entry.label,
          onclick: () => {
            activeFilter = entry.id;
            selectedPairKey = null;
            hoveredPairKey = null;
            ui.rowLimits.clear();
            renderCueStrip();
            renderTree();
            updateSelectionReadout();
            syncViewerOverlay();
          },
        });
      }),
    );
  }

  function renderControls() {
    const sortBar = el('div', { class: 'conn-filter-bar' }, [
      ['group', 'By group'],
      ['pressure', 'MPa'],
      ['clamp', 'N'],
      ['engagement', 'Engage %'],
      ['friction', 'Friction %'],
    ].map(([id, text]) => {
      const active = sortMode === id;
      const children = [text];
      if (active) children.push(icon(sortDirection === 'desc' ? 'chevron-down' : 'chevron-up', { size: 11 }));
      return el('button', {
        type: 'button',
        class: `conn-filter-pill${active ? ' active' : ''}`,
        'aria-pressed': String(active),
        title: active
          ? `Sorted ${sortDirection === 'desc' ? 'high to low' : 'low to high'} — click to reverse`
          : `Sort by ${text}`,
        onclick: () => {
          if (active) sortDirection = sortDirection === 'desc' ? 'asc' : 'desc';
          else {
            sortMode = id;
            sortDirection = id === 'engagement' ? 'asc' : 'desc';
          }
          renderControls();
          renderTree();
        },
      }, children);
    }));
    const search = el('input', {
      type: 'search',
      class: 'form-control conn-search',
      placeholder: 'Filter groups, body #, or face ID…',
      'aria-label': 'Filter diagnostic connections',
      value: query,
    });
    search.addEventListener('input', () => {
      query = search.value;
      renderTree();
    });
    controlsHost.replaceChildren(sortBar, search);
  }

  function renderPairRow(item, color) {
    const isSelected = selectedPairKey === item.key;
    const main = [
      el('span', { class: 'conn-pair-name', text: item.label }),
      el('span', { class: 'conn-row-meta', text: pairMeta(item) }),
    ];
    if (item.cues.length) {
      main.push(el('span', { class: 'conn-cue-chips' }, item.cues.map((cue) =>
        el('span', { class: 'conn-cue-chip', text: CONNECTION_CUE_LABELS[cue] ?? cue }))));
    }
    const row = el('div', {
      class: `conn-row conn-pair-row${isSelected ? ' is-selected' : ''}`,
      role: 'treeitem',
      tabindex: '0',
      dataset: { pairKey: item.key },
    }, [
      el('span', { class: 'conn-color-rail conn-color-rail-child' }),
      el('div', { class: 'conn-row-main' }, main),
      el('span', { class: 'conn-target-btn' }, [
        el('span', { class: `conn-target-square${isSelected ? ' selected' : ''}` }),
      ]),
    ]);
    row.style.setProperty('--row-color', color);
    row.addEventListener('click', () => selectPair(item.key));
    row.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      selectPair(item.key);
    });
    row.addEventListener('mouseenter', () => {
      hoveredPairKey = item.key;
      syncViewerOverlay();
    });
    row.addEventListener('mouseleave', () => {
      if (hoveredPairKey === item.key) hoveredPairKey = null;
      syncViewerOverlay();
    });
    return row;
  }

  function renderTree() {
    const q = query.trim().toLowerCase();
    const visible = filteredPairs();
    const visibleSet = new Set(visible.map((p) => p.key));
    const tree = el('div', { class: 'conn-tree', role: 'tree', 'aria-label': 'Filtered connections' });

    if (sortMode !== 'group') {
      const metricValue = (pair) => {
        if (sortMode === 'pressure') return pair.metrics?.pressureMpa;
        if (sortMode === 'clamp') return pair.metrics?.clampingN;
        if (sortMode === 'engagement') return pair.metrics?.engagementFraction;
        return pair.metrics?.frictionDemandFraction;
      };
      const sorted = visible
        .filter((p) => !q || p.label.toLowerCase().includes(q))
        .sort((a, b) => {
          const va = metricValue(a);
          const vb = metricValue(b);
          if (va == null && vb == null) return 0;
          if (va == null) return 1;
          if (vb == null) return -1;
          return sortDirection === 'desc' ? vb - va : va - vb;
        });
      const limit = ui.rowLimit('__flat__');
      for (const item of sorted.slice(0, limit)) {
        tree.append(renderPairRow(item, filterColor(activeFilter, item)));
      }
      if (sorted.length > limit) {
        tree.append(el('button', {
          type: 'button',
          class: 'conn-more-btn',
          text: `Show ${Math.min(DEFAULT_ROW_BATCH, sorted.length - limit)} more…`,
          onclick: () => {
            ui.showMoreRows('__flat__');
            renderTree();
          },
        }));
      }
    } else {
      const groups = (groupedData?.groups ?? [])
        .map((group) => ({
          ...group,
          matched: group.pairs.filter(
            (p) => visibleSet.has(p.key) && (!q || group.name.toLowerCase().includes(q) || p.label.toLowerCase().includes(q)),
          ),
        }))
        .filter((group) => group.matched.length > 0);
      const ordered = sortDirection === 'asc' ? [...groups].reverse() : groups;
      for (const group of ordered) {
        const expanded = ui.expanded.has(group.id) || Boolean(q) || ordered.length === 1;
        const groupRow = el('div', {
          class: `conn-row conn-group-row conn-group-row-stacked${expanded ? ' is-expanded' : ''}`,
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
              if (ui.expanded.has(group.id)) ui.expanded.delete(group.id);
              else ui.expanded.add(group.id);
              renderTree();
            },
          }, [icon(expanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
          el('span', { class: 'conn-color-rail' }),
          el('div', { class: 'conn-row-main' }, [
            el('span', { class: 'conn-group-name', text: group.name }),
            el('span', {
              class: 'conn-row-meta',
              text: `${formatCount(group.matched.length)} of ${formatCount(group.pairs.length)} ${group.pairs.length === 1 ? 'pair' : 'pairs'} shown`,
            }),
          ]),
        ]);
        groupRow.style.setProperty('--row-color', group.color);
        groupRow.addEventListener('click', () => {
          if (ui.expanded.has(group.id)) ui.expanded.delete(group.id);
          else ui.expanded.add(group.id);
          renderTree();
        });
        tree.append(groupRow);
        if (!expanded) continue;
        const limit = ui.rowLimit(group.id);
        for (const item of group.matched.slice(0, limit)) {
          tree.append(renderPairRow(item, filterColor(activeFilter, item)));
        }
        if (group.matched.length > limit) {
          tree.append(el('button', {
            type: 'button',
            class: 'conn-more-btn',
            text: `Show ${Math.min(DEFAULT_ROW_BATCH, group.matched.length - limit)} more…`,
            onclick: () => {
              ui.showMoreRows(group.id);
              renderTree();
            },
          }));
        }
      }
    }

    if (!tree.childElementCount) {
      tree.append(el('p', {
        class: 'hint conn-empty',
        text: q ? 'No pairs match that search.' : 'No connection pairs in this category.',
      }));
    }
    treeHost.replaceChildren(tree);
  }

  async function ensureGeometry(signal) {
    if (geometry) return geometry;
    const runId = encodeURIComponent(currentRunId);
    const response = await fetch(
      `/api/workspace/runs/${runId}/result/exterior?field=displacement&max_triangles=100000`,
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
    throw new Error('The result model could not be loaded for connection diagnostics.');
  }

  fit.addEventListener('click', () => viewer?.fit());
  dialog.addEventListener('close', () => {
    if (!dialog.open) release();
  });

  return async function open({ run, nameMap = new Map(), guides = null }) {
    release();
    const runId = run?.receipt?.id;
    const assembly = run?.summary?.assembly;
    if (!runId || !assembly?.connections?.length) return;
    currentRunId = runId;
    const modelLoad = modelLoadN(run.summary);
    const warnings = Array.isArray(run.summary.warnings) ? run.summary.warnings : [];
    const restraintWarnings = receiptRestraintWarnings(run.receipt);
    groupedData = groupResultConnections({
      assembly,
      connectionOrganization: run.receipt?.connectionOrganization ?? null,
      nameMap,
      modelLoad,
    });
    attention = connectionAttentionSummary({ assembly, modelLoad, warnings, restraintWarnings });
    // Smart default: surface high-signal cues first without drowning in routine
    // <50% engagement pairs on large press-fit frames.
    if (attention.openCount) activeFilter = 'open';
    else if (attention.highFrictionCount) activeFilter = 'high-friction';
    else if (attention.preloadLossCount) activeFilter = 'preload-loss';
    else activeFilter = 'top-pressure';
    sortMode = 'group';
    sortDirection = 'desc';
    query = '';

    dialog.querySelector('[data-conn-diag-run]').textContent = [
      run.receipt?.name,
      runId.slice(0, 8),
    ].filter(Boolean).join(' · ');
    selection.hidden = true;
    selection.replaceChildren();
    legendHost.replaceChildren(
      el('span', { text: 'Click a patch or row to inspect its joint; white outline marks the active pair.' }),
    );
    status.textContent = 'Loading assembly geometry…';
    fit.disabled = true;
    renderCueStrip();
    renderControls();
    renderTree();
    if (!dialog.open) dialog.showModal();

    const controller = new AbortController();
    request = controller;
    const { signal } = controller;
    try {
      const modelGeometry = await ensureGeometry(signal);
      if (signal.aborted || !dialog.open) return;
      if (!viewer) {
        viewer = createUnifiedViewer(viewport, {
          onConnectionPick: (pairKey) => selectPair(pairKey, { scrollRow: true }),
        });
        viewer.setAppearance({
          model: true,
          outlines: false,
          grid: false,
          mesh: true,
          model_color: token('--text-muted'),
          model_opacity: 0.14,
          mesh_color: token('--text-muted'),
          mesh_opacity: 0.18,
          background_color: token('--bg-viewport'),
        });
        viewer.setGeometry(modelGeometry);
        clearGuides = attachDiagnosticGuides(viewport, viewer, guides);
        loadedRunId = currentRunId;
      } else if (loadedRunId !== currentRunId) {
        viewer.setGeometry(modelGeometry);
        clearGuides = attachDiagnosticGuides(viewport, viewer, guides);
        loadedRunId = currentRunId;
      }
      syncViewerOverlay();
      viewer.fit();
      const contactTotal = groupedData.allPairs.filter((p) => p.behavior === 'contact').length;
      status.textContent = [
        `${formatCount(groupedData.allPairs.length)} pairs (${formatCount(contactTotal)} contact)`,
        attention.contactWarningCount
          ? `${formatCount(attention.contactWarningCount)} saved contact-restraint ${attention.contactWarningCount === 1 ? 'warning' : 'warnings'}`
          : null,
      ].filter(Boolean).join(' · ');
      fit.disabled = false;
    } catch (error) {
      if (signal.aborted || !dialog.open) return;
      status.textContent = error.message || 'Connection diagnostics could not be loaded.';
    }
  };
}
