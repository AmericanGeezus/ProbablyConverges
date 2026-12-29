import { formatMeshQuality } from '../number-format.js';
import { createUnifiedViewer } from '../viewer/unified-viewer.js';
import { attachDiagnosticGuides } from './diagnostic-guides.js';
import { el, icon } from './dom.js';

const count = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumSignificantDigits: 2 });
const coord = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

export function lowQualityLabel(mesh) {
  if (!Number.isInteger(mesh?.low_quality_count) || !mesh.elements) return null;
  return `${count.format(mesh.low_quality_count)} of ${count.format(mesh.elements)} (${percent.format(mesh.low_quality_count / mesh.elements)})`;
}

export function createMeshInspection(dialog) {
  const viewport = dialog.querySelector('.mesh-inspection-viewport');
  const status = dialog.querySelector('[role="status"]');
  const selection = dialog.querySelector('.mesh-inspection-selection');
  const metrics = dialog.querySelector('dl');
  const legend = dialog.querySelector('.mesh-inspection-legend');
  const controlsHost = dialog.querySelector('[data-mesh-controls]');
  const listHost = dialog.querySelector('[data-mesh-list]');
  const focusCheck = dialog.querySelector('[data-mesh-focus-enabled]');
  const focusWrap = dialog.querySelector('[data-mesh-focus-wrap]');
  const focusRadiusInput = dialog.querySelector('[data-mesh-focus-radius]');
  const focusValue = dialog.querySelector('[data-mesh-focus-value]');
  const fit = dialog.querySelector('[data-fit-mesh]');
  let request;
  let viewer;
  let allPoints = [];
  let visiblePoints = [];
  let payloadRef = null;
  let highlightColor = '#2ec4f3';
  let rankFilter = 5; // 5 | 20 | null (all available flagged elements)
  let sortDirection = 'asc'; // 'asc' (worst first) | 'desc'
  let selectedIndex = null;
  let focusRadiusMm = 25;
  let clearGuides = null;

  function configureFocusRange(diag) {
    const safeDiag = Number.isFinite(diag) && diag > 0 ? diag : 200;
    const min = Math.max(1, Math.round(safeDiag * 0.015));
    const max = Math.max(min + 10, Math.round(safeDiag * 0.6));
    focusRadiusMm = Math.max(min, Math.min(max, Math.round(safeDiag * 0.12)));
    focusRadiusInput.min = String(min);
    focusRadiusInput.max = String(max);
    focusRadiusInput.step = String(safeDiag > 50 ? 1 : 0.5);
    focusRadiusInput.value = String(focusRadiusMm);
    focusValue.textContent = `${focusRadiusMm} mm`;
  }

  function applyFocusSphere({ recenter = false } = {}) {
    const picked = selectedIndex === null ? null : allPoints[selectedIndex];
    const active = Boolean(picked && focusCheck?.checked);
    if (focusWrap) focusWrap.hidden = !active;
    if (!viewer) return;
    if (active) {
      viewer.setFocusSphere({ center: picked.position, radius: focusRadiusMm });
      if (recenter) viewer.focusOnPoint(picked.position, focusRadiusMm);
    } else {
      viewer.setFocusSphere(null);
    }
  }

  function release() {
    request?.abort();
    clearGuides?.();
    clearGuides = null;
    viewer?.dispose();
    viewer = null;
    allPoints = [];
    visiblePoints = [];
    payloadRef = null;
    selectedIndex = null;
    if (focusWrap) focusWrap.hidden = true;
  }

  function selectPoint(index, { scrollRow = false } = {}) {
    selectedIndex = index;
    const picked = index === null ? null : allPoints[index];
    const corners = picked?.tetrahedron?.map((node) => payloadRef?.geometry?.points?.[node]);
    viewer?.setTetrahedronHighlight(corners, highlightColor);
    selection.textContent = picked
      ? `Element #${picked.rank} · quality ${formatMeshQuality(picked.value)} · (${picked.position.map((v) => coord.format(v)).join(', ')}) mm`
      : '';
    selection.hidden = !picked;
    for (const row of listHost.querySelectorAll('.conn-pair-row')) {
      const match = String(row.dataset.pointIndex) === String(index ?? '');
      row.classList.toggle('is-selected', match);
      row.querySelector('.conn-target-square')?.classList.toggle('selected', match);
      if (match && scrollRow) row.scrollIntoView({ block: 'nearest' });
    }
    applyFocusSphere({ recenter: Boolean(picked) });
  }

  function renderSidebar() {
    const countWithTies = (limit) => {
      if (!limit || allPoints.length <= limit) return allPoints.length;
      const cutoff = allPoints[limit - 1].value;
      let end = limit;
      while (end < allPoints.length && allPoints[end].value === cutoff) end++;
      return end;
    };
    const choices = [
      [5, 'Worst 5'], [20, 'Worst 20'],
      [null, payloadRef?.metrics.low_quality_count > allPoints.length ? 'All available' : 'All flagged'],
    ];
    const filterBar = el('div', { class: 'conn-filter-bar' }, choices.map(([limit, label]) => el('button', {
        type: 'button',
        class: `conn-filter-pill${rankFilter === limit ? ' active' : ''}`,
        'aria-pressed': String(rankFilter === limit),
        text: `${label} · ${count.format(countWithTies(limit))}`,
        title: limit ? 'Lowest quality scores, including ties at the cutoff' : 'All flagged elements available in this inspection',
        onclick: () => {
          rankFilter = limit;
          renderSidebar();
        },
      })));
    filterBar.append(el('button', {
      type: 'button',
      class: 'conn-filter-pill active',
      'aria-pressed': 'true',
      title: `Sorted ${sortDirection === 'asc' ? 'worst first' : 'highest first'} — click to reverse`,
      onclick: () => {
        sortDirection = sortDirection === 'asc' ? 'desc' : 'asc';
        renderSidebar();
      },
    }, ['Quality', icon(sortDirection === 'asc' ? 'chevron-up' : 'chevron-down', { size: 11 })]));
    controlsHost.replaceChildren(filterBar);

    const filtered = allPoints.slice(0, countWithTies(rankFilter));
    if (filtered.length !== visiblePoints.length || filtered.some((point, index) => point.index !== visiblePoints[index].index)) {
      visiblePoints = filtered;
      viewer?.setPointOverlay(visiblePoints);
      if (selectedIndex !== null && !visiblePoints.some((point) => point.index === selectedIndex)) selectPoint(null);
    }
    const visible = sortDirection === 'asc' ? visiblePoints : [...visiblePoints].reverse();

    const tree = el('div', { class: 'conn-tree', role: 'tree', 'aria-label': 'Flagged mesh elements' });
    for (const point of visible) {
      const isSelected = selectedIndex === point.index;
      const row = el('div', {
        class: `conn-row conn-pair-row${isSelected ? ' is-selected' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        dataset: { pointIndex: String(point.index) },
      }, [
        el('span', { class: 'conn-color-rail conn-color-rail-child' }),
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-pair-name', text: `Element #${point.rank} · ${formatMeshQuality(point.value)}` }),
          el('span', {
            class: 'conn-row-meta',
            text: `(${point.position.map((v) => coord.format(v)).join(', ')}) mm`,
          }),
        ]),
        el('span', { class: 'conn-target-btn' }, [
          el('span', { class: `conn-target-square${isSelected ? ' selected' : ''}` }),
        ]),
      ]);
      row.style.setProperty('--row-color', point.color);
      row.addEventListener('click', () => selectPoint(point.index));
      row.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        selectPoint(point.index);
      });
      tree.append(row);
    }
    if (!visible.length) {
      tree.append(el('p', {
        class: 'hint conn-empty',
        text: 'No elements below 0.20.',
      }));
    }
    listHost.replaceChildren(tree);
  }

  focusCheck?.addEventListener('change', () => applyFocusSphere({ recenter: focusCheck.checked }));
  focusRadiusInput?.addEventListener('input', () => {
    focusRadiusMm = Number(focusRadiusInput.value);
    focusValue.textContent = `${focusRadiusMm} mm`;
    applyFocusSphere({ recenter: false });
  });
  fit.addEventListener('click', () => {
    viewer?.setFocusSphere(null);
    if (focusWrap) focusWrap.hidden = true;
    viewer?.fit();
  });
  dialog.addEventListener('close', () => {
    if (!dialog.open) release();
  });

  return async function open(runId, name, { guides = null } = {}) {
    release();
    rankFilter = 5;
    sortDirection = 'asc';
    const controller = new AbortController();
    request = controller;
    const { signal } = controller;
    dialog.querySelector('[data-mesh-run]').textContent = [name, runId.slice(0, 8)].filter(Boolean).join(' · ');
    status.textContent = 'Loading the run mesh…';
    selection.hidden = true;
    selection.textContent = '';
    metrics.replaceChildren();
    controlsHost.replaceChildren();
    listHost.replaceChildren();
    legend.hidden = true;
    fit.disabled = true;
    if (!dialog.open) dialog.showModal();
    try {
      const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/mesh-inspection`, { signal });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.detail || 'The run mesh could not be loaded.');
      }
      const payload = await response.json();
      if (signal.aborted || !dialog.open) return;
      payloadRef = payload;
      const mesh = payload.metrics;
      const style = getComputedStyle(dialog);
      const token = (name) => style.getPropertyValue(name).trim();
      const severe = token('--red-hot');
      const middle = token('--mesh-quality-middle');
      const low = token('--amber-warn');
      highlightColor = token('--cyan-accent');
      const points = payload.markers.map(([x, y, z, value], index) => ({
        position: [x, y, z],
        color: value < 0.05 ? severe : value < 0.10 ? middle : low,
        value,
        tetrahedron: payload.tetrahedra?.[index],
      })).sort((a, b) => a.value - b.value);
      points.forEach((point, index) => { point.index = index; point.rank = index + 1; });
      allPoints = points;

      viewer = createUnifiedViewer(viewport, {
        onPointPick(index) {
          selectPoint(index === null ? null : visiblePoints[index]?.index ?? null, { scrollRow: true });
        },
      });
      viewer.setAppearance({
        model: false, outlines: false, grid: false, mesh: true,
        background_color: token('--bg-viewport'),
        mesh_color: token('--text-muted'),
        mesh_opacity: 0.35,
      });
      viewer.setGeometry(payload.geometry);
      configureFocusRange(viewer.getBounds()?.diag);
      clearGuides = attachDiagnosticGuides(viewport, viewer, guides, { printDirections: false });
      viewer.fit();
      for (const [label, value, termId] of [
        ['Minimum quality', formatMeshQuality(mesh.min_quality), 'minimum-mesh-quality'],
        ['Median quality', formatMeshQuality(mesh.median_quality), 'median-mesh-quality'],
        ['Elements below 0.20', lowQualityLabel(mesh), null],
      ]) {
        const item = document.createElement('div');
        const term = document.createElement('dt');
        const detail = document.createElement('dd');
        term.textContent = label;
        if (termId) term.append(el('button', {
          type: 'button', class: 'help-q', 'data-glossary': termId,
          title: `Explain ${label.toLowerCase()}`, 'aria-label': `Explain ${label.toLowerCase()}`,
        }, [icon('circle-question-mark', { size: 13 })]));
        detail.textContent = value;
        item.append(term, detail);
        metrics.append(item);
      }
      renderSidebar();
      const notes = [];
      if (!mesh.low_quality_count) notes.push('No elements below 0.20.');
      if (points.length && !payload.tetrahedra) notes.push('Element shapes are unavailable for this run.');
      if (payload.markers.length < mesh.low_quality_count)
        notes.push(`Showing the ${count.format(payload.markers.length)} lowest quality elements.`);
      if (payload.geometry.triangles.length < payload.surface_triangles)
        notes.push('The wireframe shows a sample of the surface triangles.');
      status.textContent = notes.join(' ');
      legend.hidden = !payload.markers.length;
      fit.disabled = false;
    } catch (error) {
      if (signal.aborted || !dialog.open) return;
      release();
      status.textContent = error.message || 'Mesh inspection could not be opened.';
    }
  };
}
