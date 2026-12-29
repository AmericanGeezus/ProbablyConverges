import { formatMeshQuality } from '../number-format.js';
import { createUnifiedViewer } from '../viewer/unified-viewer.js';
import { el } from '../workspace/dom.js';

const examplesPath = new URL('./examples/', import.meta.url);
const count = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumSignificantDigits: 2 });

export async function loadJson(file, signal) {
  const response = await fetch(new URL(file, examplesPath), { signal });
  if (!response.ok) throw new Error(`Could not load ${file} (HTTP ${response.status}).`);
  return response.json();
}

function idealizedPoint(payload, position, color) {
  const vertices = payload.geometry.points;
  const center = position.map(
    (_, axis) => vertices.reduce((sum, vertex) => sum + vertex[axis], 0) / vertices.length,
  );
  return {
    position,
    color,
    label: 'Idealized tet',
    role: 'Constructed regular shape reference, not a mesh element',
    value: payload.metrics.min_quality,
    corners: vertices.map((vertex) =>
      vertex.map((coordinate, axis) => coordinate - center[axis] + position[axis]),
    ),
  };
}

function showMetrics(container, mesh) {
  const low = count.format(mesh.low_quality_count);
  const total = count.format(mesh.elements);
  const share = percent.format(mesh.low_quality_count / mesh.elements);
  for (const [label, value] of [
    ['Minimum quality', formatMeshQuality(mesh.min_quality)],
    ['Median quality', formatMeshQuality(mesh.median_quality)],
    ['Elements below 0.20', `${low} of ${total} (${share})`],
  ]) {
    const group = document.createElement('div');
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = label;
    detail.textContent = value;
    group.append(term, detail);
    container.append(group);
  }
}

// Adapted from workspace/mesh-inspection.js. Each panel owns its request,
// viewer, and current marker-to-tetrahedron mapping.
export function createMeshInspection(panel) {
  const viewport = panel.querySelector('.mesh-inspection-viewport');
  const status = panel.querySelector('[role="status"]');
  const selection = panel.querySelector('.mesh-inspection-selection');
  const metrics = panel.querySelector('.mesh-inspection-metrics');
  const legend = panel.querySelector('.mesh-inspection-legend');
  const idealizedLegend = panel.querySelector('.mesh-inspection-idealized-legend');
  const fit = panel.querySelector('[data-fit-mesh]');
  const explanation = panel.querySelector('.mesh-inspection-explanation');
  const invalid = panel.querySelector('.mesh-inspection-invalid');
  const problem = panel.querySelector('[data-problem]');
  const resultImpact = panel.querySelector('[data-result-impact]');
  const decision = panel.querySelector('.mesh-inspection-decision');
  const decisionLabel = panel.querySelector('[data-decision-label]');
  const decisionReason = panel.querySelector('[data-decision-reason]');
  const lessonLink = panel.querySelector('[data-lesson-link]');
  const style = getComputedStyle(panel);
  const token = (name) => style.getPropertyValue(name).trim();
  const severe = token('--red-hot');
  const low = token('--amber-warn');
  const highlight = token('--cyan-accent');
  let request;
  let viewer;
  let points = [];
  let selected = new Set();
  let initialPair = [];
  const colors = ['--cyan-accent', '--violet-accent'].map(token);
  const choices = el('section', { class: 'tet-comparison', 'aria-label': 'Compare elements' });
  viewport.after(choices);

  fit.addEventListener('click', () => viewer?.fit());

  function onPointPick(index) {
    if (index == null || !points[index]) return;
    if (selected.has(index)) selected.delete(index);
    else selected.add(index);
    renderSelection();
  }

  function renderSelection() {
    const active = [...selected].map(index => points[index]);
    viewer.setTetrahedronHighlights(active.map(point => ({
      corners: point.corners, color: point.selectionColor, faceCorners: point.faceCorners,
    })));
    viewer.setPointOverlay(points.map((point, index) => ({
      ...point, color: selected.has(index) ? point.selectionColor : point.color,
    })));
    selection.textContent = `${active.length} tetrahedra shown`;
    selection.hidden = !active.length;
    const list = el('div', { class: 'tet-choice-list' }, points.map((point, index) => {
      const button = el('button', {
        type: 'button', class: 'tet-choice', 'aria-pressed': String(selected.has(index)),
        dataset: { tetIndex: String(index) }, onclick: () => onPointPick(index),
      }, [
        el('strong', { text: point.label }),
        el('span', { text: point.role }),
        el('span', { text: `Tet shape ${formatMeshQuality(point.value)}${point.faceQuality == null ? ''
          : ` · Face shape ${formatMeshQuality(point.faceQuality)} · Face area ${formatMeshQuality(point.faceArea)} example units²`}` }),
      ]);
      button.style.setProperty('--tet-color', point.selectionColor);
      return button;
    }));
    const relationships = el('div', { class: 'tet-relationships' });
    const actual = active.filter(point => point.nodes);
    const first = actual[0];
    for (const other of actual.slice(1)) {
      const shared = first.nodes.filter(node => other.nodes.includes(node)).length;
      const coincident = first.faceCorners && other.faceCorners && first.faceCorners.every(a => other.faceCorners.some(b => a.every((value, axis) => Math.abs(value - b[axis]) < 1e-9)));
      const relation = shared === 3 ? 'Share a triangular mesh face and its three nodes.'
        : shared ? `Share ${shared} mesh ${shared === 1 ? 'node' : 'nodes'}.`
        : coincident ? 'Coincident faces, separate nodes: these meshes are not joined at this face.'
        : 'No shared mesh nodes. A load path between these elements needs surrounding mesh or an explicit connection.';
      relationships.append(el('p', {}, [el('strong', { text: `${first.label} / ${other.label}: ` }), relation,
        first.faceArea && other.faceArea ? ` Inspection-face area ratio ${formatMeshQuality(Math.max(first.faceArea, other.faceArea) / Math.min(first.faceArea, other.faceArea))}:1.` : '',
      ]));
    }
    if (active.some(point => !point.nodes)) relationships.append(el('p', { text: 'The idealized tet is a constructed shape reference, not a connected element in this mesh.' }));
    choices.replaceChildren(
      el('h3', { text: 'Compare elements in this mesh' }),
      el('p', { text: 'Toggle markers or rows to keep several tetrahedra visible together. Stronger-filled triangles are the inspection faces. Selected colors identify elements; scores describe shape.' }),
      el('div', { class: 'tet-selection-actions' }, [
        el('button', { type: 'button', text: 'Show lesson pair', onclick: () => { selected = new Set(initialPair); renderSelection(); } }),
        el('button', { type: 'button', text: 'Clear selected', onclick: () => { selected.clear(); renderSelection(); } }),
      ]), list, relationships,
    );
  }

  return async function open(example) {
    request?.abort();
    request = new AbortController();
    const { signal } = request;
    points = [];
    selected.clear();
    choices.replaceChildren();
    viewer?.clearGeometry();
    selection.hidden = true;
    selection.textContent = '';
    metrics.replaceChildren();
    legend.hidden = true;
    idealizedLegend.hidden = true;
    if (explanation) explanation.hidden = true;
    decision.hidden = true;
    if (resultImpact) resultImpact.replaceChildren();
    if (lessonLink) lessonLink.hidden = true;
    fit.disabled = true;
    status.textContent = 'Loading mesh…';

    try {
      const idealized = example.idealizedTet;
      const [payload, idealizedPayload] = await Promise.all([
        loadJson(`${example.id}.json`, signal),
        idealized && loadJson(idealized.file, signal),
      ]);
      if (signal.aborted) return;
      points = (payload.inspection_points ?? []).map(sample => ({
        position: sample.position, color: highlight, label: `${sample.label} · element #${sample.element_id}`,
        role: sample.role, value: sample.quality, nodes: sample.tetrahedron,
        corners: sample.tetrahedron.map(node => payload.geometry.points[node]),
        faceCorners: sample.face.map(node => payload.geometry.points[node]),
        faceQuality: sample.face_quality, faceArea: sample.face_area,
        elementId: sample.element_id,
      }));
      initialPair = points.slice(0, 2).map((_, index) => index);
      for (const [index, [x, y, z, value]] of payload.markers.entries()) {
        if (points.some(point => point.elementId === payload.element_ids[index])) continue;
        const isSevere = value < 0.05;
        points.push({
          position: [x, y, z],
          color: isSevere ? severe : low,
          label: `Flagged mesh element #${payload.element_ids[index]}`,
          role: 'Element below the inspection cutoff',
          value,
          nodes: payload.tetrahedra[index],
          corners: payload.tetrahedra[index].map((node) => payload.geometry.points[node]),
        });
      }
      if (idealizedPayload)
        points.push(idealizedPoint(idealizedPayload, idealized.position, highlight));
      points.forEach((point, index) => { point.selectionColor = colors[index] ?? `hsl(${(195 + index * 137.5) % 360}, 85%, 65%)`; });
      selected = new Set(initialPair);

      if (!viewer) {
        viewer = createUnifiedViewer(viewport, { onPointPick });
        viewer.setAppearance({
          model: false,
          outlines: false,
          grid: false,
          mesh: true,
          background_color: token('--bg-viewport'),
          mesh_color: token('--text-muted'),
          mesh_opacity: 0.18,
        });
      }
      viewer.setGeometry(payload.geometry);
      renderSelection();
      viewer.fit();

      showMetrics(metrics, payload.metrics);
      if (problem) problem.textContent = example.problem;
      if (resultImpact) {
        for (const item of example.resultImpact) {
          const li = document.createElement('li');
          li.textContent = item;
          resultImpact.append(li);
        }
      }
      decision.dataset.level = example.decision.level;
      decisionLabel.textContent = example.decision.label;
      decisionReason.textContent = example.decision.reason;
      decision.hidden = false;
      if (invalid) invalid.hidden = !example.invalid;
      if (explanation) explanation.hidden = false;
      if (lessonLink) {
        lessonLink.href = `lesson.html?id=${encodeURIComponent(example.id)}`;
        lessonLink.hidden = false;
      }
      legend.hidden = !payload.markers.length;
      idealizedLegend.textContent = 'Toggle the idealized tet separately to compare with the actual mesh elements.';
      idealizedLegend.hidden = !idealizedPayload;
      status.textContent = 'Example units are arbitrary. Tet and inspection-face scores are measured separately; neither score establishes a physical connection.';
      fit.disabled = false;
    } catch (error) {
      if (signal.aborted) return;
      points = [];
      viewer?.clearGeometry();
      decision.hidden = true;
      if (lessonLink) lessonLink.hidden = true;
      status.textContent = error.message || 'Could not display this mesh.';
    }
  };
}

function mountPanel(container, examples, side, initialId) {
  const panel = document.querySelector('#mesh-panel').content.firstElementChild.cloneNode(true);
  panel.setAttribute('aria-label', `${side} mesh`);
  panel.querySelector('[data-example-label]').textContent = `${side} example`;
  const select = panel.querySelector('select');
  const groups = new Map();
  for (const example of examples.values()) {
    const label = example.invalid ? 'Invalid mesh' : example.group || 'Examples';
    if (!groups.has(label)) {
      const group = document.createElement('optgroup');
      group.label = label;
      groups.set(label, group);
    }
    groups.get(label).append(new Option(example.title, example.id));
  }
  select.append(...groups.values());
  select.value = initialId;
  container.append(panel);
  const open = createMeshInspection(panel);
  select.addEventListener('change', () => open(examples.get(select.value)));
  void open(examples.get(initialId));
}

const galleryStatus = document.querySelector('.gallery-status');
if (document.querySelector('.mesh-pair')) {
  try {
    const manifest = await loadJson('manifest.json');
    const examples = new Map(manifest.map((example) => [example.id, example]));
    const params = new URLSearchParams(location.search);
    const leftId = examples.has(params.get('left')) ? params.get('left') : 'reference';
    const rightId = examples.has(params.get('right')) ? params.get('right') : 'slivers';
    const container = document.querySelector('.mesh-pair');
    mountPanel(container, examples, 'Left', leftId);
    mountPanel(container, examples, 'Right', rightId);
  } catch (error) {
    galleryStatus.textContent = error.message || 'Could not load the mesh examples.';
  }
}
