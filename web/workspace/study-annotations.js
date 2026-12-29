// Study-level functional annotations (separate from measurement point probes).
// Annotations live on the study record and carry per-geometry CAD anchors
// (anchors[geometryId]) so they automatically transfer across runs sharing a
// geometry and show as Unassigned with 1-click Assign on new geometries.

import { el } from './dom.js';
import { pickNextProbeColor } from './result-probe-records.js';
import { openProbeColorPicker } from './probe-color-picker.js';

export const ANNOTATION_KINDS = [
  { id: 'bore', label: 'Bore', subtitle: 'Cylinder center' },
  { id: 'face', label: 'Face', subtitle: 'Face center' },
  { id: 'edge', label: 'Edge', subtitle: 'Edge midpoint' },
];

export function newAnnotationId() {
  return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeVec3(raw, fallback = null) {
  if (!Array.isArray(raw) || raw.length !== 3) return fallback;
  const out = raw.map((v) => Number(v));
  return out.every((v) => Number.isFinite(v)) ? out : fallback;
}

export function normalizeAnchor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const point = normalizeVec3(raw.point);
  if (!point) return null;
  const kind = raw.kind === 'bore' || raw.kind === 'edge' || raw.kind === 'point' ? raw.kind : 'face';
  const normal = normalizeVec3(raw.normal, null);
  const faceId = raw.face_id != null && Number.isFinite(Number(raw.face_id)) ? Number(raw.face_id) : null;
  return { kind, face_id: faceId, point, normal };
}

export function normalizeStudyAnnotation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : newAnnotationId();
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const description = typeof raw.description === 'string' ? raw.description : '';
  const color = typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color.trim())
    ? raw.color.trim().toLowerCase()
    : '#f59e0b';
  const anchors = {};
  if (raw.anchors && typeof raw.anchors === 'object') {
    for (const [geomId, anchorRaw] of Object.entries(raw.anchors)) {
      if (!geomId) continue;
      const anchor = normalizeAnchor(anchorRaw);
      if (anchor) anchors[geomId] = anchor;
    }
  }
  return {
    id,
    title,
    description,
    color,
    symbol: 'dot',
    show_description: raw.show_description !== false,
    visible: raw.visible !== false,
    anchors,
  };
}

export function normalizeStudyAnnotations(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const rec = normalizeStudyAnnotation(item);
    if (!rec || seen.has(rec.id)) continue;
    seen.add(rec.id);
    out.push(rec);
  }
  return out;
}

export function serializeStudyAnnotations(list) {
  return normalizeStudyAnnotations(list).map((ann) => ({
    id: ann.id,
    title: ann.title,
    description: ann.description,
    color: ann.color,
    symbol: 'dot',
    show_description: Boolean(ann.show_description),
    visible: Boolean(ann.visible),
    anchors: Object.fromEntries(
      Object.entries(ann.anchors).map(([geomId, a]) => [geomId, {
        kind: a.kind,
        face_id: a.face_id,
        point: a.point,
        normal: a.normal,
      }]),
    ),
  }));
}

export function pickNextAnnotationColor(annotations = []) {
  return pickNextProbeColor(annotations.map((a) => a?.color).filter(Boolean));
}

export function defaultAnnotationTitle(kind, count = 1) {
  const prefix = kind === 'bore' ? 'Bore' : kind === 'edge' ? 'Edge' : kind === 'point' ? 'Point' : 'Face';
  return `${prefix} annotation ${count}`;
}

export function formatAnchorBadge(anchor) {
  if (!anchor) return 'Unassigned';
  const prefix = anchor.kind === 'bore' ? 'Bore' : anchor.kind === 'edge' ? 'Edge' : anchor.kind === 'point' ? 'Point' : 'Face';
  return anchor.face_id != null ? `${prefix} #${anchor.face_id}` : prefix;
}

export function viewerAnnotationItemsForGeometry(annotations, geometryId) {
  if (!geometryId || !Array.isArray(annotations)) return [];
  const items = [];
  for (const ann of annotations) {
    const anchor = ann?.anchors?.[geometryId];
    if (!anchor) continue;
    items.push({
      id: ann.id,
      title: ann.title || 'Annotation',
      description: ann.description || '',
      showDescription: ann.show_description !== false,
      color: ann.color || '#f59e0b',
      visible: ann.visible !== false,
      faceId: anchor.face_id,
      point: anchor.point,
      normal: anchor.normal,
    });
  }
  return items;
}

function makeIcon(file, size = 13) {
  return el('span', {
    class: 'pc-icon',
    style: `--icon: url('/icons/${file}'); --icon-size: ${size}px;`,
    'aria-hidden': 'true',
  });
}

function makeEyeButton({ active, label, title, onClick }) {
  return el('button', {
    type: 'button',
    class: `annotation-eye-btn${active ? ' is-on' : ''}`,
    title: title || label,
    'aria-label': label,
    'aria-pressed': String(Boolean(active)),
    onclick: onClick,
  }, [makeIcon(active ? 'eye.svg' : 'eye-off.svg', 13)]);
}

function makeCloseButton({ title, label, onClick }) {
  return el('button', {
    type: 'button',
    class: 'annotation-close-btn',
    title,
    'aria-label': label || title,
    onclick: onClick,
  }, [makeIcon('x.svg', 12)]);
}

function makeCollapsibleSection({ title, open, onToggle, children }) {
  const details = el('details', { class: 'probe-group-details' });
  details.open = Boolean(open);
  details.addEventListener('toggle', () => onToggle(details.open));
  const summary = el('summary', { class: 'probe-group-summary' }, [
    el('span', { class: 'probe-group-title', text: title }),
  ]);
  details.append(summary, ...children);
  return details;
}

/**
 * Create a docked Annotations drawer view (shared between Setup, Results, and Compare).
 * Uses the continuous sectioned dense-matrix visual language of Point Probes,
 * with extra room per entry for detailed multi-line descriptions.
 * @param {HTMLElement} host
 * @param {{
 *   mode: 'results' | 'compare',
 *   onToggleAllVisible: (next: boolean) => void,
 *   onToggleAllDescriptions: (next: boolean) => void,
 *   onUpdate: (id: string, patch: object) => void,
 *   onDelete: (id: string) => void,
 *   onClearAll: () => void,
 *   onStartAssign: (id: string, side: 'results' | 'baseline' | 'variant', kind?: string) => void,
 *   onCancelAssign?: () => void,
 * }} callbacks
 */
export function createStudyAnnotationsDrawer(host, callbacks) {
  const groupOpen = { anchored: true, unassigned: true, study: true };

  function render({
    annotations = [],
    visible = true,
    geometryId = null,
    baselineGeometryId = null,
    variantGeometryId = null,
    pendingAssign = null,
  } = {}) {
    const activeEl = document.activeElement;
    if (activeEl && host.contains(activeEl) && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
      return;
    }

    const mode = callbacks.mode === 'compare' ? 'compare' : 'results';
    const usedColors = annotations.map((a) => a.color).filter(Boolean);
    const anyDescShown = annotations.some((a) => a.show_description !== false);

    const utilBar = el('div', { class: 'annotations-toolbar' }, [
      el('button', {
        type: 'button',
        class: `result-probe-ghost-btn${visible ? ' is-active' : ''}`,
        'aria-pressed': String(Boolean(visible)),
        title: visible ? 'Hide all annotations in the viewport' : 'Show annotations in the viewport',
        onclick: () => callbacks.onToggleAllVisible?.(!visible),
      }, [
        makeIcon(visible ? 'eye.svg' : 'eye-off.svg', 13),
        el('span', { text: visible ? 'Shown' : 'Hidden' }),
      ]),
      el('button', {
        type: 'button',
        class: `result-probe-ghost-btn${anyDescShown ? ' is-active' : ''}`,
        'aria-pressed': String(Boolean(anyDescShown)),
        title: anyDescShown ? 'Hide descriptions on viewport labels' : 'Show descriptions on viewport labels',
        onclick: () => callbacks.onToggleAllDescriptions?.(!anyDescShown),
      }, [
        makeIcon(anyDescShown ? 'eye.svg' : 'eye-off.svg', 13),
        el('span', { text: anyDescShown ? 'Notes: On' : 'Notes: Off' }),
      ]),
      ...(annotations.length ? [el('button', {
        type: 'button',
        class: 'result-probe-ghost-btn annotations-clear-btn',
        title: 'Remove all study annotations',
        onclick: () => callbacks.onClearAll?.(),
      }, ['Clear'])] : []),
    ]);

    const bodyChildren = [];

    if (!annotations.length) {
      bodyChildren.push(el('div', { class: 'probe-drawer-empty' }, [
        el('div', { class: 'probe-drawer-empty-title', text: 'No study annotations yet' }),
        el('p', {
          class: 'probe-drawer-empty-body',
          text: 'Right-click on the model and choose Annotations → Bore, Face, or Edge to call out mounting holes, inserts, or functional features.',
        }),
      ]));
    } else if (mode === 'results') {
      const anchored = [];
      const unassigned = [];
      for (const ann of annotations) {
        if (geometryId && ann.anchors?.[geometryId]) anchored.push(ann);
        else unassigned.push(ann);
      }

      if (anchored.length) {
        bodyChildren.push(makeCollapsibleSection({
          title: 'Anchored',
          open: groupOpen.anchored !== false,
          onToggle: (next) => { groupOpen.anchored = next; },
          children: anchored.map((ann) => renderResultsItem(ann, ann.anchors[geometryId], usedColors, pendingAssign)),
        }));
      }

      if (unassigned.length) {
        bodyChildren.push(makeCollapsibleSection({
          title: 'Unassigned on this geometry',
          open: groupOpen.unassigned !== false,
          onToggle: (next) => { groupOpen.unassigned = next; },
          children: unassigned.map((ann) => renderResultsItem(ann, null, usedColors, pendingAssign)),
        }));
      }
    } else {
      const sharedGeom = Boolean(baselineGeometryId && baselineGeometryId === variantGeometryId);
      bodyChildren.push(makeCollapsibleSection({
        title: 'Study annotations',
        open: groupOpen.study !== false,
        onToggle: (next) => { groupOpen.study = next; },
        children: annotations.map((ann) => renderCompareItem(
          ann, baselineGeometryId, variantGeometryId, sharedGeom, usedColors, pendingAssign,
        )),
      }));
    }

    host.replaceChildren(el('div', { class: 'annotations-drawer' }, [
      utilBar,
      el('div', { class: 'annotations-list' }, bodyChildren),
    ]));
  }

  function makeColorDot(ann, usedColors) {
    const dot = el('button', {
      type: 'button',
      class: 'result-probe-swatch-btn',
      title: 'Change annotation color',
      'aria-label': `Change color for ${ann.title || 'annotation'}`,
      onclick: (event) => {
        event.stopPropagation();
        openProbeColorPicker({
          anchorEl: dot,
          currentColor: ann.color,
          usedColors: usedColors.filter((c) => c !== ann.color),
          onSelect: (hex) => callbacks.onUpdate?.(ann.id, { color: hex }),
        });
      },
    }, [
      el('span', { class: 'result-probe-swatch', style: `background: ${ann.color};` }),
    ]);
    return dot;
  }

  function makeTitleInput(ann) {
    const input = el('input', {
      type: 'text',
      class: 'result-probe-name-input',
      value: ann.title || '',
      placeholder: 'Annotation title…',
      'aria-label': 'Annotation title',
      onchange: () => {
        const next = input.value.trim();
        if (next !== ann.title) callbacks.onUpdate?.(ann.id, { title: next || ann.title });
      },
      onkeydown: (e) => {
        if (e.key === 'Enter') input.blur();
        if (e.key === 'Escape') {
          input.value = ann.title || '';
          input.blur();
        }
      },
    });
    return input;
  }

  function makeDescriptionRow(ann) {
    const descShown = ann.show_description !== false;
    const textarea = el('textarea', {
      class: 'annotation-desc-input',
      rows: 1,
      placeholder: 'Add details…',
      'aria-label': 'Annotation description',
      oninput: () => {
        textarea.style.height = 'auto';
        textarea.style.height = `${textarea.scrollHeight}px`;
      },
      onchange: () => {
        const next = textarea.value.trim();
        if (next !== (ann.description || '')) callbacks.onUpdate?.(ann.id, { description: next });
      },
      onkeydown: (e) => {
        if (e.key === 'Escape') {
          textarea.value = ann.description || '';
          textarea.style.height = 'auto';
          textarea.style.height = `${textarea.scrollHeight}px`;
          textarea.blur();
        }
      },
    });
    textarea.value = ann.description || '';
    requestAnimationFrame(() => {
      if (!textarea.isConnected) return;
      textarea.style.height = 'auto';
      textarea.style.height = `${textarea.scrollHeight}px`;
    });
    return el('div', { class: 'annotation-desc-row' }, [
      makeEyeButton({
        active: descShown,
        label: descShown ? 'Hide note on viewport label' : 'Show note on viewport label',
        title: descShown ? 'Note shown on viewport label (click to hide)' : 'Note hidden on viewport label (click to show)',
        onClick: () => callbacks.onUpdate?.(ann.id, { show_description: !descShown }),
      }),
      textarea,
    ]);
  }

  function makeAssignAction(ann, side, anchor, pendingAssign) {
    const isAssigning = Boolean(pendingAssign && pendingAssign.id === ann.id && pendingAssign.side === side);
    if (isAssigning) {
      return el('button', {
        type: 'button',
        class: 'annotation-inline-btn is-active',
        title: 'Cancel placement',
        onclick: () => callbacks.onCancelAssign?.(),
      }, ['Picking…']);
    }
    const label = anchor ? 'Reassign' : 'Assign';
    const inheritedKind = anchor?.kind || Object.values(ann.anchors ?? {})[0]?.kind || 'point';
    return el('button', {
      type: 'button',
      class: `annotation-inline-btn${anchor ? '' : ' is-cta'}`,
      title: anchor ? 'Click a feature on the model to move this anchor' : 'Click a feature on the model to place this annotation',
      onclick: () => callbacks.onStartAssign?.(ann.id, side, inheritedKind),
    }, [label]);
  }

  function renderResultsItem(ann, anchor, usedColors, pendingAssign) {
    const headRow = el('div', { class: 'annotation-item-head' }, [
      makeColorDot(ann, usedColors),
      makeTitleInput(ann),
      el('span', {
        class: `annotation-anchor-badge${anchor ? '' : ' is-unassigned'}`,
        text: formatAnchorBadge(anchor),
      }),
      makeAssignAction(ann, 'results', anchor, pendingAssign),
      ...(anchor ? [makeEyeButton({
        active: ann.visible !== false,
        label: ann.visible !== false ? 'Hide annotation' : 'Show annotation',
        title: ann.visible !== false ? 'Hide annotation in viewport' : 'Show annotation in viewport',
        onClick: () => callbacks.onUpdate?.(ann.id, { visible: ann.visible === false }),
      })] : []),
      makeCloseButton({
        title: 'Delete study annotation',
        onClick: () => callbacks.onDelete?.(ann.id),
      }),
    ]);

    return el('div', { class: `annotation-item${anchor ? '' : ' is-unassigned'}` }, [
      headRow,
      makeDescriptionRow(ann),
    ]);
  }

  function renderCompareItem(ann, baseGeomId, varGeomId, sharedGeom, usedColors, pendingAssign) {
    const baseAnchor = baseGeomId ? ann.anchors?.[baseGeomId] || null : null;
    const varAnchor = varGeomId ? ann.anchors?.[varGeomId] || null : null;

    const headRow = el('div', { class: 'annotation-item-head' }, [
      makeColorDot(ann, usedColors),
      makeTitleInput(ann),
      makeEyeButton({
        active: ann.visible !== false,
        label: ann.visible !== false ? 'Hide annotation' : 'Show annotation',
        title: ann.visible !== false ? 'Hide annotation in both panes' : 'Show annotation in both panes',
        onClick: () => callbacks.onUpdate?.(ann.id, { visible: ann.visible === false }),
      }),
      makeCloseButton({
        title: 'Delete study annotation',
        onClick: () => callbacks.onDelete?.(ann.id),
      }),
    ]);

    const anchorRows = sharedGeom
      ? [el('div', { class: 'annotation-meta-row' }, [
        el('span', { class: 'annotation-side-label', text: 'Shared' }),
        el('span', {
          class: `annotation-anchor-badge${baseAnchor ? '' : ' is-unassigned'}`,
          text: formatAnchorBadge(baseAnchor),
        }),
        makeAssignAction(ann, 'baseline', baseAnchor, pendingAssign),
      ])]
      : [
        el('div', { class: 'annotation-meta-row' }, [
          el('span', { class: 'annotation-side-label', text: 'Base' }),
          el('span', {
            class: `annotation-anchor-badge${baseAnchor ? '' : ' is-unassigned'}`,
            text: formatAnchorBadge(baseAnchor),
          }),
          makeAssignAction(ann, 'baseline', baseAnchor, pendingAssign),
        ]),
        el('div', { class: 'annotation-meta-row' }, [
          el('span', { class: 'annotation-side-label', text: 'Var' }),
          el('span', {
            class: `annotation-anchor-badge${varAnchor ? '' : ' is-unassigned'}`,
            text: formatAnchorBadge(varAnchor),
          }),
          makeAssignAction(ann, 'variant', varAnchor, pendingAssign),
        ]),
      ];

    return el('div', { class: 'annotation-item' }, [
      headRow,
      ...anchorRows,
      makeDescriptionRow(ann),
    ]);
  }

  return { render };
}
