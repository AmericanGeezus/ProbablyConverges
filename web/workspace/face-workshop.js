import { formatCount, formatNumber } from '../number-format.js';
import { createLayerWindowState, makeDraggable, positionOverflowMenu } from './layer-window.js';
import { CONNECTION_GROUP_COLORS } from './connection-groups.js';
import { el, icon } from './dom.js';
import {
  assemblyBodyGroups,
  filterModelForInstance,
  filterReferenceEdgesForInstance,
} from './workshop-assembly.js';
import {
  PLANE_ORDER,
  STUDY_PLANES,
  buildBaseMesh,
  buildRegionHighlightBuffer,
  evaluateOperationStack,
  extentOfBounds,
  extractEdgeSnapTargets,
  findNearestEdgeSnap,
  hydrateWorkshopOperations,
  pickRegionAtPoint,
  sourceToStudyPoint,
} from './workshop-stack.js';

const DRAG_THRESHOLD_PX = 4;
const UNDO_LIMIT = 40;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (v) => {
  const length = Math.hypot(...v);
  return length > 0 ? v.map((value) => value / length) : [0, 0, 0];
};

function padBounds(bounds, fraction = 0.16) {
  if (!bounds) return null;
  const diag = Math.max(
    Math.hypot(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2]),
    1,
  );
  const pad = diag * fraction;
  return [
    bounds[0] - pad, bounds[1] - pad, bounds[2] - pad,
    bounds[3] + pad, bounds[4] + pad, bounds[5] + pad,
  ];
}

function edgeOnDirections(normal) {
  const n = unit(normal);
  const seed = Math.abs(n[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(seed.map((value, i) => value - dot(seed, n) * n[i]));
  const v = unit(cross(n, u));
  return [u, v, u.map((x) => -x), v.map((x) => -x)];
}

function concatFloat32(arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Float32Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function toolIconName(kind) {
  if (kind === 'bands') return 'rows-3';
  if (kind === 'grid') return 'grid-3x3';
  return 'square-split-horizontal';
}

function operationColor(op, { isInvalid = false, isNoHit = false, isDraft = false } = {}) {
  if (isInvalid) return '#f87171';
  if (isDraft) return '#ffd166';
  if (isNoHit) return '#f59e0b';
  if ((op?.kind === 'plane' || op?.kind === 'bands') && STUDY_PLANES[op.plane]) {
    return STUDY_PLANES[op.plane].color;
  }
  return '#a78bfa';
}

function mixHex(hexA, hexB, weightB = 0.5) {
  const parse = (hex) => {
    const h = hex.replace('#', '');
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    ];
  };
  const a = parse(hexA);
  const b = parse(hexB);
  const t = Math.max(0, Math.min(1, weightB));
  const channel = (i) => Math.round(a[i] + (b[i] - a[i]) * t).toString(16).padStart(2, '0');
  return `#${channel(0)}${channel(1)}${channel(2)}`;
}

function operationSummary(op) {
  if (op.kind === 'plane') {
    const axis = STUDY_PLANES[op.plane]?.axis ?? '';
    return {
      title: `${op.plane} cut`,
      detail: `${axis} ${formatNumber(Number(op.coord || 0), 2)}`,
    };
  }
  if (op.kind === 'bands') {
    return {
      title: `Bands · ${op.plane}`,
      detail: `${op.count}`,
    };
  }
  const c = op.counts ?? { X: 1, Y: 1, Z: 2 };
  return {
    title: 'Grid',
    detail: `${c.X}×${c.Y}×${c.Z}`,
  };
}

function cloneOp(op) {
  return {
    ...op,
    counts: op.counts ? { ...op.counts } : undefined,
    targets: (op.targets ?? []).map((t) => ({ ...t, point: [...t.point] })),
  };
}

/**
 * Parametric layer-stack Face Workshop:
 * - Compact top icon toolbar + inline fine controls (direct numeric + hover/focus wheel).
 * - Widest possible 3D viewport with live top-down intersection lines & sub-region picking.
 * - Narrow right-hand reorderable operation stack (Illustrator Layers pattern).
 * - Single Apply cuts flow with inline impact review and row-focused error recovery.
 */
export function createFaceWorkshop({ preview, apply, onApplied }) {
  const dialog = el('dialog', {
    id: 'faceWorkshop',
    class: 'diag-modal face-workshop',
    'aria-labelledby': 'faceWorkshopTitle',
  });
  const title = el('h2', { id: 'faceWorkshopTitle', text: 'Face workshop' });
  const runName = el('span', { class: 'face-workshop-filename' });
  const closeButton = el('button', {
    class: 'tool-btn icon-btn', type: 'button',
    'aria-label': 'Close face workshop', title: 'Close',
  }, [icon('x', { size: 15 })]);
  const header = el('header', { class: 'face-workshop-header' }, [
    el('div', { class: 'face-workshop-title-row' }, [title, runName]),
    el('div', { class: 'diag-actions' }, [closeButton]),
  ]);

  const bodyImpactBadge = el('span', { class: 'face-workshop-body-badge' });
  const backToEditBtn = el('button', {
    type: 'button',
    class: 'tool-btn face-workshop-mini-btn',
    text: 'Back to edit',
    hidden: '',
  });
  const assemblyBar = el('div', { class: 'face-workshop-assembly-bar', hidden: '' }, [
    el('div', { class: 'face-workshop-inline-actions' }, [bodyImpactBadge, backToEditBtn]),
  ]);

  // --- Top compact tool strip + inline fine controls ---------------------
  const toolButtons = new Map();
  const makeToolBtn = (id, iconName, label, tip) => {
    const btn = el('button', {
      type: 'button',
      class: 'tool-btn face-workshop-tool-btn',
      'aria-label': label,
      title: tip,
    }, [icon(iconName, { size: 15 }), el('span', { text: label })]);
    btn.addEventListener('click', () => activateTool(id));
    toolButtons.set(id, btn);
    return btn;
  };
  const toolStrip = el('div', { class: 'face-workshop-tool-strip', role: 'group', 'aria-label': 'Cut tools' }, [
    makeToolBtn('plane', 'square-split-horizontal', 'Plane cut', 'Plane cut: drag a colored study plane in the view to drop a cut, or click a placed cut'),
    makeToolBtn('bands', 'rows-3', 'Bands', 'Bands: preview evenly spaced parallel cuts immediately (wheel count or switch plane)'),
    makeToolBtn('grid', 'grid-3x3', 'Grid', 'Grid: preview cuts along X, Y, and Z (wheel counts to adjust live)'),
  ]);

  const fineControlsHost = el('div', { class: 'face-workshop-fine-controls' });

  const scopeBadgeText = el('span', { text: 'All faces' });
  const scopeClearBtn = el('button', {
    type: 'button', class: 'face-workshop-scope-clear', hidden: '',
    'aria-label': 'Clear face scope for this operation', title: 'Clear face scope (cut all crossed faces)',
  }, [icon('x', { size: 11 })]);
  const scopePill = el('div', {
    class: 'face-workshop-scope-pill',
    title: 'Click faces (or split halves) directly in the viewport to limit this operation',
  }, [
    el('span', { class: 'face-workshop-scope-dot', 'aria-hidden': 'true' }),
    scopeBadgeText,
    scopeClearBtn,
  ]);

  const topbar = el('div', { class: 'face-workshop-topbar' }, [
    toolStrip,
    el('span', { class: 'face-workshop-sep', 'aria-hidden': 'true' }),
    fineControlsHost,
    scopePill,
  ]);

  // --- Viewport & HUD overlays -------------------------------------------
  const viewport = el('div', { class: 'diag-viewport face-workshop-viewport', 'aria-label': 'Face workshop viewport' });
  const fitBtn = el('button', {
    type: 'button', class: 'tool-btn face-workshop-cam-btn',
    'aria-label': 'Fit model in view', title: 'Fit model in view',
  }, [icon('focus', { size: 14 }), el('span', { text: 'Fit' })]);
  const fitBodyBtn = el('button', {
    type: 'button', class: 'tool-btn face-workshop-cam-btn', hidden: '',
    'aria-label': 'Focus active body in view', title: 'Frame the active body in view',
  }, [icon('target', { size: 13 }), el('span', { text: 'Fit body' })]);
  const edgeOnBtn = el('button', {
    type: 'button', class: 'tool-btn face-workshop-cam-btn', disabled: '',
    'aria-label': 'View active plane edge-on', title: 'Snap camera edge-on to active plane (click again to rotate 90°)',
  }, [el('span', { text: 'Edge-on' })]);
  const facePlaneBtn = el('button', {
    type: 'button', class: 'tool-btn face-workshop-cam-btn', disabled: '',
    'aria-label': 'Look along active plane normal', title: 'Look straight at active plane (click again to flip side)',
  }, [el('span', { text: 'Face plane' })]);
  const camBar = el('div', {
    class: 'face-workshop-cam-bar', role: 'toolbar', 'aria-label': 'Workshop camera controls',
  }, [fitBtn, fitBodyBtn, edgeOnBtn, facePlaneBtn]);

  const faceProbe = el('output', { class: 'face-probe face-workshop-probe', hidden: '' });
  const planeStatus = el('output', { class: 'face-workshop-plane-status' });

  const legendHost = el('div', {
    class: 'overlay-legend face-workshop-legend',
    role: 'group',
    'aria-label': 'Workshop visual indicators',
  });
  const axisDock = el('div', {
    class: 'study-axis-dock face-workshop-axis-dock',
    role: 'complementary',
    'aria-label': 'Workshop study frame camera axes',
  });
  const cornerDock = el('div', { class: 'face-workshop-corner-dock' }, [legendHost, axisDock]);
  const primerCloseBtn = el('button', {
    type: 'button',
    class: 'tool-btn conn-icon-btn',
    'aria-label': 'Dismiss why split faces guide',
    title: 'Dismiss',
  }, [icon('x', { size: 13 })]);
  const setupPrimer = el('aside', {
    class: 'face-workshop-primer-card',
    'aria-label': 'Why split faces',
    hidden: '',
  }, [
    el('div', { class: 'face-workshop-primer-head' }, [
      el('strong', { text: 'Why split faces?' }),
      primerCloseBtn,
    ]),
    el('p', {
      text: 'Supports and loads attach to whole CAD faces. If a clamp, bolt pad, or force only touches part of a face, split it here so you can pick just that contact patch in Supports and Loads.',
    }),
    el('div', { class: 'setup-task-links' }, [
      el('button', {
        type: 'button',
        class: 'setup-task-glossary-pill',
        'data-glossary': 'fixed-face',
      }, [icon('circle-question-mark', { size: 11 }), el('span', { text: 'Supports' })]),
      el('button', {
        type: 'button',
        class: 'setup-task-glossary-pill',
        'data-glossary': 'load-region',
      }, [icon('circle-question-mark', { size: 11 }), el('span', { text: 'Loads' })]),
    ]),
  ]);
  viewport.append(camBar, setupPrimer, faceProbe, planeStatus, cornerDock);

  // --- Right-hand Illustrator-style layer window -------------------------
  const layers = createLayerWindowState();
  const stackTitle = el('div', { class: 'conn-win-title', text: 'Operations' });
  const stackSubtitle = el('div', { class: 'conn-win-subtitle', text: '0 cuts' });
  const overflowBtn = el('button', {
    type: 'button',
    class: 'tool-btn conn-icon-btn',
    title: 'Operations window menu',
    'aria-label': 'Operations window menu',
    'aria-expanded': 'false',
    popovertarget: 'faceWorkshopOverflowMenu',
  }, [icon('ellipsis-vertical', { size: 15 })]);
  const overflowMenu = el('div', {
    id: 'faceWorkshopOverflowMenu',
    class: 'conn-overflow-menu',
    role: 'menu',
    popover: 'auto',
  });
  overflowMenu.style.display = 'none';
  layers.overflowBtn = overflowBtn;
  layers.overflowMenu = overflowMenu;

  const undoBtn = el('button', {
    type: 'button', class: 'tool-btn conn-foot-btn', disabled: '',
    'aria-label': 'Undo last workshop edit', title: 'Undo (Ctrl+Z)',
  }, [icon('rotate-ccw', { size: 12 }), 'Undo']);
  const clearAllBtn = el('button', {
    type: 'button', class: 'tool-btn conn-foot-btn', text: 'Clear', disabled: '',
    title: 'Clear the active cut stack',
  });
  const stackList = el('ol', { class: 'face-workshop-stack', 'aria-label': 'Cut operation stack (top to bottom)' });
  const stackEmpty = el('p', {
    class: 'hint face-workshop-stack-empty',
    text: 'Drag a colored study plane to drop a cut, or choose Bands / Grid above.',
  });
  const rowAlert = el('div', { class: 'face-workshop-row-alert', hidden: '' });
  const correspondenceAlert = el('div', {
    class: 'face-workshop-row-alert is-error face-workshop-correspondence-alert',
    role: 'alert',
    hidden: '',
  });

  const stackHost = el('div', { class: 'conn-tree face-workshop-layers', role: 'tree', 'aria-label': 'Cut operation layers' });
  const stackHeadWrap = el('div', { class: 'conn-win-head-wrap' }, [
    el('div', { class: 'conn-win-head' }, [
      el('div', { class: 'conn-win-title-wrap' }, [stackTitle, stackSubtitle]),
      el('div', { class: 'conn-win-head-actions' }, [overflowBtn]),
    ]),
    overflowMenu,
  ]);
  const previousCuts = el('div', { hidden: '' });
  const stackPane = el('aside', { class: 'diag-sidebar face-workshop-stack-pane', 'aria-label': 'Operation stack' }, [
    stackHeadWrap,
    previousCuts,
    el('p', { class: 'face-workshop-order-note', text: 'Evaluated top to bottom · drag cuts to reorder' }),
    correspondenceAlert,
    stackHost,
    rowAlert,
    el('div', { class: 'conn-action-bar' }, [undoBtn, clearAllBtn]),
  ]);

  // --- Impact review strip + single-row footer ---------------------------
  const impactList = el('ul');
  const impactPanel = el('div', { class: 'face-workshop-impact-bar', hidden: '' }, [
    el('div', { class: 'face-workshop-impact-head' }, [
      icon('triangle-exclamation-point', { size: 14 }),
      el('strong', { text: 'Applying these cuts will clear selections on modified faces:' }),
    ]),
    impactList,
  ]);

  const status = el('p', { class: 'hint', role: 'status' });
  const cancelButton = el('button', { type: 'button', class: 'tool-btn', text: 'Cancel' });
  const previewButton = el('button', {
    type: 'button',
    class: 'tool-btn',
    text: 'Preview',
    disabled: '',
    title: 'Evaluate cuts in CAD and inspect all affected copies before applying',
  });
  const applyButton = el('button', { type: 'button', class: 'primary-action-btn', text: 'Apply cuts', disabled: '' });
  const primerToggleBtn = el('button', {
    type: 'button',
    class: 'setup-task-glossary-pill face-workshop-primer-toggle',
    'aria-pressed': 'false',
    title: 'Show or hide why split faces guide',
  }, [icon('circle-question-mark', { size: 11 }), el('span', { text: 'Why split faces?' })]);
  function setPrimerOpen(next) {
    const show = Boolean(next);
    setupPrimer.hidden = !show;
    primerToggleBtn.setAttribute('aria-pressed', String(show));
  }
  primerToggleBtn.addEventListener('click', () => setPrimerOpen(setupPrimer.hidden));
  primerCloseBtn.addEventListener('click', () => setPrimerOpen(false));

  const footer = el('footer', {}, [
    el('div', { class: 'face-workshop-footer-left' }, [primerToggleBtn, status]),
    el('div', { class: 'diag-actions' }, [cancelButton, ...(preview ? [previewButton] : []), applyButton]),
  ]);

  const resizeLayers = el('div', {
    class: 'window-resizer face-workshop-resizer', title: 'Drag to resize Operations · double-click to reset',
  });
  makeDraggable(resizeLayers, {
    dragClass: 'dragging',
    readOrigin: () => stackPane.getBoundingClientRect().width,
    project: ({ origin, dx }) => origin - dx,
    clamp: (width) => Math.max(200, Math.min(width, dialog.clientWidth / 2)),
    apply: (width) => {
      if (width == null) dialog.style.removeProperty('--workshop-layers-width');
      else dialog.style.setProperty('--workshop-layers-width', `${width}px`);
    },
  });
  dialog.append(header, assemblyBar, topbar, el('div', { class: 'diag-body face-workshop-body' }, [viewport, resizeLayers, stackPane]), impactPanel, footer);
  document.body.append(dialog);

  // --- Workshop state ----------------------------------------------------
  let session = null;
  let viewer = null;
  let baseMesh = null;
  let operations = [];
  let nextOpNum = 1;
  let selectedOpId = null;
  let activeTool = 'plane'; // 'plane' | 'bands' | 'grid'
  let draftOp = null; // live uncommitted Bands/Grid preview when activeTool is bands/grid and selectedOpId is null
  let pendingTargets = []; // faces picked while in Plane cut before dropping the next plane
  let hoveredOpId = null;
  let hoveredStudyPlane = null;
  let evalState = null; // latest evaluateOperationStack output
  let serverErrorByOp = new Map(); // opId -> server message
  let pendingImpact = null; // impact array returned by Preview or HTTP 409
  let busy = false;
  let edgeOnIndex = 0;
  let normalSign = 1;
  let undoStack = [];
  let wheelUndoTimer = 0;
  let wheelUndoArmed = true;
  let dragRowId = null;
  let edgeSnapTargets = { YZ: [], XZ: [], XY: [] };
  let edgeSnapEnabled = true;
  let edgeSnapPick = false;
  let edgeSnapPrevCoord = null;
  let hoveredSnapTarget = null;
  let activeSnapLines = null;

  // Only the active body's mesh is evaluated in the editor. Inactive stacks retain their cut recipes.
  let isAssembly = false;
  let bodyGroups = [];
  let bodyGroupByKey = new Map();
  let faceInstanceMap = new Map();
  let instanceGroupMap = new Map();
  const parkedStacks = new Map();
  let activeGroupKey = null;
  let activeReferenceInstanceId = null;
  let hoveredGroupKey = null;
  let serverCorrespondenceError = null;
  let serverBlockingError = null;
  let flaggedBodyIds = new Set();
  let flaggedFaceIds = new Set();

  // Authoritative backend Preview state (non-null while inspecting backend-evaluated geometry)
  let previewData = null;
  let previewFaceInstanceMap = new Map();
  let previewInstanceNameMap = new Map();
  let previewSplitFaces = new Set();

  const visuals = {
    planeYZ: true,
    planeXZ: true,
    planeXY: true,
    cutPlanes: true,
    cutLines: true,
    faceHighlights: true,
    outlines: true,
    faceProbe: true,
  };

  function setStatus(text) {
    status.textContent = text;
  }

  function newId() {
    return `op-${nextOpNum++}`;
  }

  function clearPendingImpact() {
    pendingImpact = null;
    impactPanel.hidden = true;
    applyButton.textContent = 'Apply cuts';
  }

  function clearServerErrors() {
    if (serverErrorByOp.size) serverErrorByOp.clear();
    serverCorrespondenceError = null;
    serverBlockingError = null;
    flaggedBodyIds.clear();
    flaggedFaceIds.clear();
  }

  function activeBodyGroup() {
    return activeGroupKey != null ? (bodyGroupByKey.get(activeGroupKey) ?? null) : null;
  }

  function exitPreviewMode({ restoreGeometry = true } = {}) {
    if (!previewData) return;
    previewData = null;
    previewFaceInstanceMap.clear();
    previewInstanceNameMap.clear();
    previewSplitFaces.clear();
    backToEditBtn.hidden = true;
    previewButton.textContent = 'Preview';
    if (restoreGeometry && viewer && session?.model) {
      viewer.setGeometry(session.model);
      if (session.orientation) viewer.setModelOrientation(session.orientation);
      applyWorkshopVisuals();
      if (isAssembly) applyAssemblyBodyAppearance();
      else viewer.setMaterialAppearance(null, null);
    }
  }

  function applyPreviewAppearance() {
    if (!viewer || !previewData?.model) return;
    const faceLooks = new Map();
    const affectedInstances = new Set();
    for (const entry of previewData.affected_bodies ?? []) {
      for (const iid of entry.instance_ids ?? []) affectedInstances.add(iid);
    }
    for (const face of previewData.model.faces ?? []) {
      if (previewSplitFaces.has(face.id)) {
        faceLooks.set(face.id, { color: '#2dd4bf', finish: 'satin-metal' });
      } else if (isAssembly) {
        if (affectedInstances.has(face.instance_id)) {
          faceLooks.set(face.id, { color: '#4d82ad', finish: 'satin-metal' });
        } else {
          faceLooks.set(face.id, { color: '#3b424c', finish: 'matte-plastic' });
        }
      }
    }
    viewer.setMaterialAppearance(null, faceLooks.size ? faceLooks : null);
  }

  function renderAssemblyBar() {
    assemblyBar.hidden = !previewData;
    fitBodyBtn.hidden = !isAssembly;
    backToEditBtn.hidden = !previewData;
    if (!isAssembly) {
      bodyImpactBadge.textContent = previewData
        ? `Previewing ${formatCount(previewSplitFaces.size)} split face${previewSplitFaces.size === 1 ? '' : 's'}`
        : '';
      return;
    }
    const active = activeBodyGroup();
    if (previewData) {
      title.textContent = 'Face workshop · Assembly preview';
      const affected = previewData.affected_bodies?.[0];
      if (previewData.affected_bodies?.length > 1) {
        bodyImpactBadge.textContent = previewData.affected_bodies.map((g) => `${g.name} × ${g.instance_count}`).join(' · ');
      } else if (affected) {
        bodyImpactBadge.textContent = affected.instance_count > 1
          ? `Preview: ${affected.name} · cuts shown on all ${formatCount(affected.instance_count)} instances (${formatCount(affected.changed_face_count)} → ${formatCount(affected.split_face_count)} faces)`
          : `Preview: ${affected.name} · 1 instance (${formatCount(affected.changed_face_count)} → ${formatCount(affected.split_face_count)} faces)`;
      } else {
        bodyImpactBadge.textContent = 'Preview active';
      }
      return;
    }
    if (active) title.textContent = `Face workshop · ${active.label}`;
  }

  function applyAssemblyBodyAppearance() {
    if (!viewer || !isAssembly || !session?.model) return;
    if (previewData) {
      applyPreviewAppearance();
      return;
    }
    const active = activeBodyGroup();
    if (!active) return;
    const siblingSet = new Set(active.instanceIds);
    const activeRefColor = mixHex(active.color ?? '#38bdf8', '#475569', 0.24);
    const activeSibColor = mixHex(active.color ?? '#38bdf8', '#262d37', 0.56);
    const hoveredGroup = hoveredGroupKey && hoveredGroupKey !== active.key
      ? bodyGroupByKey.get(hoveredGroupKey) ?? null
      : null;
    const hoveredSet = hoveredGroup ? new Set(hoveredGroup.instanceIds) : null;
    const hoveredColor = hoveredGroup ? mixHex(hoveredGroup.color ?? '#38bdf8', '#3b424c', 0.42) : null;
    const faceLooks = new Map();
    for (const face of session.model.faces ?? []) {
      const iid = face.instance_id;
      if (flaggedFaceIds.has(face.id)) {
        faceLooks.set(face.id, { color: '#f97316', finish: 'matte-plastic' });
      } else if (flaggedBodyIds.has(iid)) {
        faceLooks.set(face.id, { color: '#e08b36', finish: 'matte-plastic' });
      } else if (iid === activeReferenceInstanceId) {
        faceLooks.set(face.id, { color: activeRefColor, finish: 'satin-metal' });
      } else if (siblingSet.has(iid)) {
        faceLooks.set(face.id, { color: activeSibColor, finish: 'satin-metal' });
      } else if (hoveredSet?.has(iid)) {
        faceLooks.set(face.id, { color: hoveredColor, finish: 'satin-metal' });
      } else {
        faceLooks.set(face.id, { color: '#3b424c', finish: 'matte-plastic' });
      }
    }
    viewer.setMaterialAppearance(null, faceLooks);
  }

  function selectAssemblyBody(groupKey, preferredInstanceId = null, { fitCamera = false } = {}) {
    if (!isAssembly || !session?.model) return;
    const group = bodyGroupByKey.get(groupKey);
    if (!group) return;
    const hasWork = operations.length || draftOp || pendingTargets.length;
    const saved = parkedStacks.get(groupKey);
    const reference = saved?.reference ?? (groupKey === activeGroupKey && hasWork ? activeReferenceInstanceId : null);
    if (reference != null && preferredInstanceId != null && reference !== preferredInstanceId) {
      setStatus(`This stack uses ${group.label} #${reference} as its example. Select a face on that instance.`);
      return false;
    }
    cancelEdgeSnapPick({ restore: true, rebuild: false });
    exitPreviewMode({ restoreGeometry: true });
    if (activeGroupKey !== null && activeGroupKey !== groupKey) {
      const cuts = serializeOps(effectiveOpsForEval(), evalState);
      parkedStacks.set(activeGroupKey, {
        reference: activeReferenceInstanceId, cuts, operations, selectedOpId, activeTool,
        draftOp, pendingTargets, undoStack, invalid: evalState.results.find((r) => r.status === 'invalid')?.id,
      });
    }
    parkedStacks.delete(groupKey);
    layers.expanded.add(groupKey);
    activeGroupKey = groupKey;
    activeReferenceInstanceId = reference ?? preferredInstanceId ?? group.instanceIds[0];
    operations = saved?.operations ?? [];
    selectedOpId = saved?.selectedOpId ?? null;
    activeTool = saved?.activeTool ?? 'plane';
    draftOp = saved?.draftOp ?? null;
    pendingTargets = saved?.pendingTargets ?? [];
    hoveredOpId = null;
    hoveredStudyPlane = null;
    hoveredGroupKey = null;
    undoStack = saved?.undoStack ?? [];
    undoBtn.disabled = !undoStack.length;
    clearPendingImpact();
    clearServerErrors();

    const instanceModel = filterModelForInstance(session.model, activeReferenceInstanceId);
    baseMesh = buildBaseMesh(instanceModel, session.orientation ?? null);
    edgeSnapTargets = extractEdgeSnapTargets(
      instanceModel,
      session.orientation ?? null,
      filterReferenceEdgesForInstance(session.model, session.referenceEdges, activeReferenceInstanceId),
    );

    syncAll({ rebuildControls: true });
    syncStudyPlanes();
    applyAssemblyBodyAppearance();
    if (fitCamera && baseMesh?.bounds) viewer?.fit(baseMesh.bounds);
    return true;
  }

  backToEditBtn.addEventListener('click', () => {
    if (busy || !previewData) return;
    exitPreviewMode({ restoreGeometry: true });
    clearPendingImpact();
    syncAll({ rebuildControls: true });
    setStatus('Returned to edit mode. Adjust operations or click Preview.');
  });

  function pushUndo() {
    undoStack.push({
      operations: operations.map(cloneOp),
      pendingTargets: pendingTargets.map((target) => ({ ...target, point: [...target.point] })),
      selectedOpId,
      activeTool,
      draftOp: draftOp ? cloneOp(draftOp) : null,
    });
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    undoBtn.disabled = undoStack.length === 0;
  }

  function pushWheelUndo() {
    if (wheelUndoArmed) {
      pushUndo();
      wheelUndoArmed = false;
    }
    clearTimeout(wheelUndoTimer);
    wheelUndoTimer = setTimeout(() => { wheelUndoArmed = true; }, 450);
  }

  function undo() {
    if (busy || !undoStack.length) return;
    cancelEdgeSnapPick({ restore: true, rebuild: false });
    const prev = undoStack.pop();
    operations = prev.operations;
    pendingTargets = prev.pendingTargets;
    selectedOpId = prev.selectedOpId;
    activeTool = prev.activeTool;
    draftOp = prev.draftOp;
    undoBtn.disabled = undoStack.length === 0;
    clearPendingImpact();
    clearServerErrors();
    syncAll({ rebuildControls: true });
    setStatus('Undid last change.');
  }

  function selectedOp() {
    return operations.find((op) => op.id === selectedOpId) ?? null;
  }

  function focusedOp() {
    return selectedOp() ?? draftOp;
  }

  function effectiveOpsForEval() {
    return draftOp ? [...operations, draftOp] : operations;
  }

  function focusIndexForEval() {
    if (selectedOpId != null) {
      const idx = operations.findIndex((op) => op.id === selectedOpId);
      if (idx !== -1) return idx;
    }
    return operations.length; // draft op (or end of stack)
  }

  function snapStep() {
    const b = baseMesh?.bounds;
    if (!b) return 1;
    const diag = Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
    if (diag < 25) return 0.5;
    if (diag > 400) return 5;
    return 1;
  }

  function makeDraftOp(kind) {
    if (kind === 'bands') {
      return {
        id: newId(),
        kind: 'bands',
        plane: 'YZ',
        count: 4,
        visible: true,
        targets: [],
      };
    }
    if (kind === 'grid') {
      return {
        id: newId(),
        kind: 'grid',
        counts: { X: 2, Y: 1, Z: 2 },
        visible: true,
        targets: [],
      };
    }
    return null;
  }

  function studyPlanesInteractive() {
    return activeTool === 'plane';
  }

  function clearStudyPlaneHover() {
    if (hoveredStudyPlane != null) {
      hoveredStudyPlane = null;
      viewer?.setHoveredStudyPlane(null);
    }
  }

  function cancelEdgeSnapPick({ restore = true, rebuild = true } = {}) {
    if (!edgeSnapPick) return;
    const op = selectedOp();
    if (restore && op?.kind === 'plane' && edgeSnapPrevCoord != null) {
      op.coord = edgeSnapPrevCoord;
    }
    edgeSnapPick = false;
    edgeSnapPrevCoord = null;
    hoveredSnapTarget = null;
    activeSnapLines = null;
    viewport.style.cursor = '';
    if (rebuild) syncAll({ rebuildControls: true });
  }

  function startEdgeSnapPick() {
    const op = selectedOp();
    if (!op || op.kind !== 'plane') return;
    const targets = edgeSnapTargets[op.plane] ?? [];
    if (!targets.length) {
      setStatus(`No interior face edges parallel to ${op.plane} found on this model.`);
      return;
    }
    if (edgeSnapPick) {
      cancelEdgeSnapPick({ restore: true, rebuild: true });
      setStatus('Cancelled snap to edge.');
      return;
    }
    edgeSnapPick = true;
    edgeSnapPrevCoord = op.coord;
    hoveredSnapTarget = null;
    activeSnapLines = null;
    clearStudyPlaneHover();
    syncAll({ rebuildControls: true });
    setStatus(`Hover any face edge parallel to ${op.plane} and click to snap (drag to orbit, Esc to cancel).`);
  }

  function mergedMirrorSnapSegments(planeName, target, mirrored) {
    if (!mirrored || Math.abs(target.coord) <= 1e-4) return target.segments;
    const targets = edgeSnapTargets[planeName] ?? [];
    const twin = targets.find((entry) => entry !== target && Math.abs(entry.coord - (-target.coord)) <= 2e-3);
    return twin ? concatFloat32([target.segments, twin.segments]) : target.segments;
  }

  function activateTool(kind) {
    cancelEdgeSnapPick({ restore: true, rebuild: false });
    activeTool = kind;
    selectedOpId = null;
    edgeOnIndex = 0;
    normalSign = 1;
    draftOp = kind === 'plane' ? null : makeDraftOp(kind);
    if (!studyPlanesInteractive()) clearStudyPlaneHover();
    clearPendingImpact();
    syncAll({ rebuildControls: true });
    if (kind === 'bands') {
      setStatus('Live Bands preview: wheel count or switch plane, click faces to scope, or click Place to add to the stack.');
    } else if (kind === 'grid') {
      setStatus('Live Grid preview: wheel X/Y/Z counts, click faces to scope, or click Place to add to the stack.');
    } else {
      setStatus('Plane cut active: drag a colored study plane in the view to drop a cut, or click any row to edit.');
    }
  }

  function selectOperation(id) {
    cancelEdgeSnapPick({ restore: true, rebuild: false });
    if (id == null) {
      selectedOpId = null;
      syncAll({ rebuildControls: true });
      return;
    }
    const op = operations.find((entry) => entry.id === id);
    if (!op) return;
    selectedOpId = op.id;
    activeTool = op.kind;
    draftOp = null;
    edgeOnIndex = 0;
    normalSign = 1;
    if (!studyPlanesInteractive()) clearStudyPlaneHover();
    syncAll({ rebuildControls: true });
  }

  function commitDraftOp() {
    if (!draftOp) return null;
    pushUndo();
    const placed = cloneOp(draftOp);
    placed.id = newId();
    operations.push(placed);
    selectedOpId = placed.id;
    activeTool = placed.kind;
    draftOp = null;
    clearPendingImpact();
    clearServerErrors();
    syncAll({ rebuildControls: true });
    const sum = operationSummary(placed);
    setStatus(`Added ${sum.title} (${sum.detail}) to the stack.`);
    return placed;
  }

  function createPlaneOp(planeName, coord, mirrored = false) {
    const inherited = pendingTargets.map((t) => ({ ...t, point: [...t.point] }));
    pendingTargets = [];
    return {
      id: newId(),
      kind: 'plane',
      plane: planeName,
      coord: Number(coord) || 0,
      mirrored: Boolean(mirrored),
      visible: true,
      targets: inherited,
    };
  }

  function dropPlaneAtCenter(planeName) {
    const meta = STUDY_PLANES[planeName];
    if (!meta || !baseMesh) return;
    const { min, max } = extentOfBounds(baseMesh.bounds, meta.normal);
    const mid = Number(((min + max) / 2).toFixed(2));
    pushUndo();
    const created = createPlaneOp(planeName, mid);
    operations.push(created);
    selectedOpId = created.id;
    activeTool = 'plane';
    draftOp = null;
    edgeOnIndex = 0;
    normalSign = 1;
    clearPendingImpact();
    clearServerErrors();
    syncAll({ rebuildControls: true });
    setStatus(`Placed ${planeName} cut at ${meta.axis} = ${formatNumber(mid, 2)} mm. Drag its handle or wheel its position to adjust.`);
  }

  function removeOperation(id) {
    const index = operations.findIndex((op) => op.id === id);
    if (index === -1) return;
    pushUndo();
    operations.splice(index, 1);
    serverErrorByOp.delete(id);
    if (selectedOpId === id) {
      const next = operations[Math.min(index, operations.length - 1)] ?? null;
      selectedOpId = next?.id ?? null;
      if (next) activeTool = next.kind;
    }
    if (hoveredOpId === id) hoveredOpId = null;
    clearPendingImpact();
    syncAll({ rebuildControls: true });
  }

  function moveOperation(fromIndex, toIndex) {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 ||
      fromIndex >= operations.length || toIndex >= operations.length) return;
    pushUndo();
    const [moved] = operations.splice(fromIndex, 1);
    operations.splice(toIndex, 0, moved);
    clearPendingImpact();
    clearServerErrors();
    syncAll({ rebuildControls: true });
    const res = evalState?.results?.find((r) => r.id === moved.id);
    if (res?.status === 'invalid') {
      selectedOpId = moved.id;
      activeTool = moved.kind;
      draftOp = null;
      syncAll({ rebuildControls: true });
      setStatus('Flagged: this operation targets a split face created below it. Re-pick faces or move it down.');
    }
  }

  // --- Wheel-enabled numeric input helper (works on hover OR focus!) -----
  function bindWheelNumber(input, { step = 1, fineStep = null, min = -Infinity, max = Infinity, onStep }) {
    input.addEventListener('wheel', (event) => {
      if (event.ctrlKey || event.metaKey || !Number.isFinite(event.deltaY) || event.deltaY === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const dir = event.deltaY < 0 ? 1 : -1;
      const delta = (event.shiftKey && fineStep != null) ? fineStep : step;
      const current = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : 0;
      const next = Math.max(min, Math.min(max, Number((current + dir * delta).toPrecision(12))));
      if (next === current) return;
      input.value = String(fineStep != null ? Number(next.toFixed(2)) : Math.round(next));
      onStep(next, true);
    }, { passive: false });
  }

  // --- Top bar fine controls renderer ------------------------------------
  let activePositionInput = null;

  function renderTopBarControls() {
    for (const [id, btn] of toolButtons) {
      btn.classList.toggle('active', activeTool === id);
    }
    activePositionInput = null;
    fineControlsHost.textContent = '';

    const op = focusedOp();
    const isDraft = Boolean(draftOp && op === draftOp);

    if (op?.kind === 'plane') {
      const planeGroup = el('div', { class: 'face-workshop-seg', role: 'group', 'aria-label': 'Cut plane axis' });
      for (const name of PLANE_ORDER) {
        const meta = STUDY_PLANES[name];
        const btn = el('button', {
          type: 'button',
          class: `tool-btn face-workshop-mini-btn${op.plane === name ? ' active' : ''}`,
          title: `Switch to ${meta.label}`,
        }, [
          el('span', { class: 'face-workshop-plane-dot', style: `--plane-color: ${meta.color}`, 'aria-hidden': 'true' }),
          el('span', { text: name }),
        ]);
        btn.addEventListener('click', () => {
          if (op.plane === name) return;
          cancelEdgeSnapPick({ restore: true, rebuild: false });
          pushUndo();
          op.plane = name;
          clearPendingImpact();
          clearServerErrors();
          syncAll({ rebuildControls: true });
        });
        planeGroup.append(btn);
      }

      const axis = STUDY_PLANES[op.plane]?.axis ?? 'Pos';
      const posInput = el('input', {
        type: 'number',
        class: 'form-control face-workshop-num-input',
        step: 'any',
        value: String(Number((op.coord ?? 0).toFixed(3))),
        'aria-label': `${axis} position in mm (scroll wheel to adjust)`,
        title: 'Type value or hover and scroll mouse wheel (Shift for 0.1 mm steps)',
      });
      activePositionInput = posInput;
      const applyCoord = (value, fromWheel = false) => {
        if (!Number.isFinite(value)) return;
        cancelEdgeSnapPick({ restore: false, rebuild: false });
        if (fromWheel) pushWheelUndo();
        op.coord = value;
        clearPendingImpact();
        clearServerErrors();
        syncAll({ rebuildControls: false });
      };
      posInput.addEventListener('input', () => {
        const value = Number(posInput.value);
        if (Number.isFinite(value)) applyCoord(value, false);
      });
      posInput.addEventListener('focus', () => { wheelUndoArmed = true; });
      bindWheelNumber(posInput, {
        step: snapStep(),
        fineStep: 0.1,
        onStep: (next) => applyCoord(next, true),
      });

      const hasPlaneEdges = (edgeSnapTargets[op.plane]?.length ?? 0) > 0;
      const snapEdgeBtn = el('button', {
        type: 'button',
        class: `tool-btn face-workshop-mini-btn${edgeSnapPick ? ' active' : ''}`,
        disabled: hasPlaneEdges ? null : '',
        'aria-pressed': String(edgeSnapPick),
        title: hasPlaneEdges
          ? `Click an existing CAD face edge in 3D to snap this ${op.plane} plane flush to it`
          : `No interior CAD face edges parallel to ${op.plane} on this model`,
      }, [icon('target', { size: 13 }), el('span', { text: edgeSnapPick ? 'Pick edge…' : 'Snap edge' })]);
      snapEdgeBtn.addEventListener('click', startEdgeSnapPick);

      const autoSnapBtn = el('button', {
        type: 'button',
        class: `tool-btn face-workshop-mini-btn${edgeSnapEnabled ? ' active' : ''}`,
        'aria-pressed': String(edgeSnapEnabled),
        title: 'Magnetically snap dragged planes to existing CAD face edges (hold Alt to drag freely, Shift for numeric step)',
      }, [icon('arrow-down-to-line', { size: 13 }), el('span', { text: 'Edge snap' })]);
      autoSnapBtn.addEventListener('click', () => {
        edgeSnapEnabled = !edgeSnapEnabled;
        syncAll({ rebuildControls: true });
      });

      const mirrorBtn = el('button', {
        type: 'button',
        class: `tool-btn face-workshop-mini-btn${op.mirrored ? ' active' : ''}`,
        'aria-pressed': String(Boolean(op.mirrored)),
        title: 'Mirror cut across the study plane (±offset); Ctrl-drag a study plane to create a mirrored pair',
      }, [icon('link-2', { size: 13 }), el('span', { text: 'Mirror' })]);
      mirrorBtn.addEventListener('click', () => {
        pushUndo();
        op.mirrored = !op.mirrored;
        clearPendingImpact();
        clearServerErrors();
        syncAll({ rebuildControls: true });
      });

      const dupBtn = el('button', {
        type: 'button', class: 'tool-btn icon-btn',
        'aria-label': 'Duplicate cut plane', title: 'Duplicate cut plane',
      }, [icon('copy-plus', { size: 13 })]);
      dupBtn.addEventListener('click', () => {
        cancelEdgeSnapPick({ restore: true, rebuild: false });
        const meta = STUDY_PLANES[op.plane];
        const { span } = extentOfBounds(baseMesh?.bounds, meta.normal);
        pushUndo();
        const copy = cloneOp(op);
        copy.id = newId();
        copy.coord = Number((op.coord + Math.max(span * 0.08, 1)).toFixed(2));
        operations.push(copy);
        selectedOpId = copy.id;
        clearPendingImpact();
        clearServerErrors();
        syncAll({ rebuildControls: true });
      });

      fineControlsHost.append(
        planeGroup,
        el('label', { class: 'face-workshop-inline-field' }, [
          el('span', { text: `${axis} · mm` }),
          posInput,
        ]),
        snapEdgeBtn,
        autoSnapBtn,
        mirrorBtn,
        dupBtn,
      );
    } else if (op?.kind === 'bands') {
      const planeGroup = el('div', { class: 'face-workshop-seg', role: 'group', 'aria-label': 'Bands plane' });
      for (const name of PLANE_ORDER) {
        const meta = STUDY_PLANES[name];
        const btn = el('button', {
          type: 'button',
          class: `tool-btn face-workshop-mini-btn${op.plane === name ? ' active' : ''}`,
          title: `Band parallel to ${meta.label}`,
        }, [
          el('span', { class: 'face-workshop-plane-dot', style: `--plane-color: ${meta.color}`, 'aria-hidden': 'true' }),
          el('span', { text: name }),
        ]);
        btn.addEventListener('click', () => {
          if (op.plane === name) return;
          if (!isDraft) pushUndo();
          op.plane = name;
          clearPendingImpact();
          clearServerErrors();
          syncAll({ rebuildControls: true });
        });
        planeGroup.append(btn);
      }

      const countInput = el('input', {
        type: 'number',
        class: 'form-control face-workshop-num-input face-workshop-num-sm',
        min: 2, max: 20, step: 1,
        value: String(op.count),
        'aria-label': 'Band count (scroll wheel to adjust)',
        title: 'Number of bands (hover and scroll wheel to update live)',
      });
      const applyCount = (value, fromWheel = false) => {
        const clamped = Math.max(2, Math.min(20, Math.round(value)));
        if (!Number.isFinite(clamped) || clamped === op.count) return;
        if (!isDraft && fromWheel) pushWheelUndo();
        else if (!isDraft) pushUndo();
        op.count = clamped;
        clearPendingImpact();
        clearServerErrors();
        syncAll({ rebuildControls: false });
      };
      countInput.addEventListener('input', () => {
        const v = Number(countInput.value);
        if (Number.isFinite(v) && v >= 2 && v <= 20) applyCount(v, false);
      });
      bindWheelNumber(countInput, {
        step: 1, min: 2, max: 20,
        onStep: (next) => applyCount(next, true),
      });

      fineControlsHost.append(
        planeGroup,
        el('label', { class: 'face-workshop-inline-field' }, [
          el('span', { text: 'Bands' }),
          countInput,
        ]),
      );
      if (isDraft) {
        const placeBtn = el('button', {
          type: 'button', class: 'tool-btn face-workshop-place-btn',
          title: 'Add this Bands operation to the stack (Enter)',
        }, [icon('check', { size: 13 }), el('span', { text: 'Place' })]);
        placeBtn.addEventListener('click', () => commitDraftOp());
        fineControlsHost.append(placeBtn);
      }
    } else if (op?.kind === 'grid') {
      for (const axis of ['X', 'Y', 'Z']) {
        const input = el('input', {
          type: 'number',
          class: 'form-control face-workshop-num-input face-workshop-num-xs',
          min: 1, max: 10, step: 1,
          value: String(op.counts?.[axis] ?? 1),
          'aria-label': `${axis} grid divisions (scroll wheel to adjust)`,
          title: `${axis} divisions (1 = no cuts on ${axis}; hover and scroll wheel)`,
        });
        const applyAxis = (value, fromWheel = false) => {
          const clamped = Math.max(1, Math.min(10, Math.round(value)));
          if (!Number.isFinite(clamped) || clamped === op.counts[axis]) return;
          if (!isDraft && fromWheel) pushWheelUndo();
          else if (!isDraft) pushUndo();
          op.counts[axis] = clamped;
          clearPendingImpact();
          clearServerErrors();
          syncAll({ rebuildControls: false });
        };
        input.addEventListener('input', () => {
          const v = Number(input.value);
          if (Number.isFinite(v) && v >= 1 && v <= 10) applyAxis(v, false);
        });
        bindWheelNumber(input, {
          step: 1, min: 1, max: 10,
          onStep: (next) => applyAxis(next, true),
        });
        fineControlsHost.append(
          el('label', { class: 'face-workshop-inline-field' }, [el('span', { text: axis }), input]),
        );
      }
      if (isDraft) {
        const placeBtn = el('button', {
          type: 'button', class: 'tool-btn face-workshop-place-btn',
          title: 'Add this Grid operation to the stack (Enter)',
        }, [icon('check', { size: 13 }), el('span', { text: 'Place' })]);
        placeBtn.addEventListener('click', () => commitDraftOp());
        fineControlsHost.append(placeBtn);
      }
    } else {
      // Plane cut tool with no selected op: quick-drop buttons + direct viewport cue
      const quickGroup = el('div', { class: 'face-workshop-seg', role: 'group', 'aria-label': 'Quick-drop cut plane' });
      for (const name of PLANE_ORDER) {
        const meta = STUDY_PLANES[name];
        const btn = el('button', {
          type: 'button',
          class: 'tool-btn face-workshop-mini-btn',
          title: `Drop a new ${meta.label} cut at model center`,
        }, [
          el('span', { class: 'face-workshop-plane-dot', style: `--plane-color: ${meta.color}`, 'aria-hidden': 'true' }),
          el('span', { text: `+ ${name}` }),
        ]);
        btn.addEventListener('click', () => dropPlaneAtCenter(name));
        quickGroup.append(btn);
      }
      fineControlsHost.append(
        quickGroup,
        el('span', { class: 'face-workshop-topbar-hint', text: 'or drag a study plane (Ctrl-drag for mirrored pair)' }),
      );
    }
  }

  function scopeLabel(targets) {
    return targets.length ? `${formatCount(targets.length)} face${targets.length === 1 ? '' : 's'}` : 'All faces';
  }

  function cutScopeRow(targets) {
    const ids = [...new Set(targets.map(target => target.sourceFaceId))];
    const label = ids.length && ids.every(Number.isInteger)
      ? `${ids.length === 1 ? 'Face' : 'Faces'} ${ids.map(id => `#${id}`).join(', ')}`
      : scopeLabel(targets);
    return el('span', { class: 'conn-row-meta face-workshop-row-scope', text: label });
  }

  function renderScopePill() {
    const op = focusedOp();
    const targets = op ? op.targets : pendingTargets;
    scopePill.classList.toggle('is-active', targets.length > 0);
    scopePill.classList.toggle('is-muted', false);
    scopeBadgeText.textContent = scopeLabel(targets);
    scopeClearBtn.hidden = targets.length === 0;
  }

  scopeClearBtn.addEventListener('click', () => {
    const op = focusedOp();
    if (op) {
      if (!op.targets.length) return;
      if (op !== draftOp) pushUndo();
      op.targets = [];
    } else {
      pendingTargets = [];
    }
    clearPendingImpact();
    clearServerErrors();
    syncAll({ rebuildControls: false });
    setStatus('Cleared face scope: cuts apply to all crossed faces.');
  });

  // --- Right-hand Illustrator-style stack renderer -----------------------
  function populateOverflowMenu() {
    const items = [];
    if (isAssembly) {
      items.push(
        el('button', {
          type: 'button',
          class: 'conn-menu-item',
          role: 'menuitem',
          text: 'Expand all bodies',
          onclick: () => {
            layers.hideOverflow();
            for (const g of bodyGroups) layers.expanded.add(g.key);
            renderStack();
          },
        }),
        el('button', {
          type: 'button',
          class: 'conn-menu-item',
          role: 'menuitem',
          text: 'Collapse all bodies',
          onclick: () => {
            layers.hideOverflow();
            layers.expanded.clear();
            renderStack();
          },
        }),
        el('button', {
          type: 'button',
          class: 'conn-menu-item',
          role: 'menuitem',
          disabled: !baseMesh?.bounds ? '' : null,
          text: 'Fit active body',
          onclick: () => {
            layers.hideOverflow();
            if (baseMesh?.bounds) viewer?.fit(baseMesh.bounds);
          },
        }),
      );
    }
    const hasHiddenOps = operations.some((op) => op.visible === false);
    items.push(
      el('button', {
        type: 'button',
        class: 'conn-menu-item',
        role: 'menuitem',
        disabled: hasHiddenOps ? null : '',
        text: 'Show all cut overlays',
        onclick: () => {
          layers.hideOverflow();
          for (const op of operations) op.visible = true;
          syncViewerOverlays();
          renderStack();
        },
      }),
      el('button', {
        type: 'button',
        class: 'conn-menu-item',
        role: 'menuitem',
        disabled: !operations.length && !draftOp && !pendingTargets.length ? '' : null,
        text: isAssembly ? 'Clear active body cuts' : 'Clear all cuts',
        onclick: () => {
          layers.hideOverflow();
          clearAllBtn.click();
        },
      }),
    );
    overflowMenu.replaceChildren(...items);
  }

  overflowMenu.addEventListener('beforetoggle', (event) => {
    const isOpen = event.newState === 'open';
    overflowBtn.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) {
      populateOverflowMenu();
      positionOverflowMenu(overflowMenu, overflowBtn);
    }
  });
  overflowMenu.addEventListener('toggle', (event) => {
    if (event.newState === 'closed') overflowMenu.style.display = 'none';
  });

  function planePip(op) {
    if ((op.kind !== 'plane' && op.kind !== 'bands') || !STUDY_PLANES[op.plane]) return null;
    return el('span', {
      class: 'face-workshop-plane-dot',
      style: `--plane-color: ${STUDY_PLANES[op.plane].color}`,
      'aria-hidden': 'true',
    });
  }

  function renderBodyLayers() {
    const groups = bodyGroups.map((group) => {
      const active = group.key === activeGroupKey;
      const expanded = layers.expanded.has(group.key);
      const saved = parkedStacks.get(group.key);
      const count = active ? operations.length : saved?.operations.length ?? 0;
      const instances = group.instanceIds.length;
      const hasParkedIssue = !active && Boolean(saved?.invalid);
      const activateGroup = () => {
        if (busy || previewData) return;
        layers.expanded.add(group.key);
        if (active) renderStack();
        else selectAssemblyBody(group.key, null, { fitCamera: true });
        stackHost.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
      };
      const select = el('button', {
        type: 'button', class: 'face-workshop-body-target conn-row-main',
        'aria-label': `Edit ${group.label}`, 'aria-pressed': String(active),
        disabled: busy || previewData ? '' : null,
        onclick: activateGroup,
      }, [
        el('span', { class: 'conn-group-name', text: group.label }),
        el('span', { class: 'conn-row-meta', text: [
          `${formatCount(instances)} ${instances === 1 ? 'instance' : 'instances'}`,
          `${formatCount(count)} ${count === 1 ? 'cut' : 'cuts'}`,
          active && instances > 1 ? `Editing #${activeReferenceInstanceId}` : null,
        ].filter(Boolean).join(' · ') }),
      ]);
      const toggle = el('button', {
        type: 'button', class: 'conn-twisty', 'aria-expanded': String(expanded),
        'aria-label': `${expanded ? 'Collapse' : 'Expand'} ${group.label}`,
        onclick: (event) => {
          event.stopPropagation();
          if (expanded) layers.expanded.delete(group.key);
          else layers.expanded.add(group.key);
          renderStack();
          [...stackHost.children].find((node) => node.dataset.groupKey === group.key)?.querySelector('.conn-twisty')?.focus();
        },
      }, [icon(expanded ? 'chevron-down' : 'chevron-right', { size: 13 })]);
      const targetBtn = el('button', {
        type: 'button',
        class: `conn-target-btn${active ? ' selected' : ''}`,
        title: `Edit ${group.label}`,
        'aria-label': `Focus ${group.label}`,
        disabled: busy || previewData ? '' : null,
        onclick: (event) => {
          event.stopPropagation();
          activateGroup();
        },
      }, [el('span', { class: 'conn-target-dot' })]);
      const parent = el('div', {
        class: `conn-row conn-group-row conn-group-row-stacked${active ? ' is-selected' : ''}`,
      }, [
        toggle,
        el('span', { class: 'conn-color-rail' }),
        select,
        hasParkedIssue
          ? el('span', {
              class: 'conn-warn-badge',
              title: 'This body has a cut that needs attention',
            }, [icon('triangle-exclamation-point', { size: 12 })])
          : null,
        targetBtn,
      ]);
      parent.style.setProperty('--row-color', group.color);
      parent.addEventListener('click', (event) => {
        if (event.target.closest('button')) return;
        activateGroup();
      });
      parent.addEventListener('pointerenter', () => {
        if (!previewData && hoveredGroupKey !== group.key) {
          hoveredGroupKey = group.key;
          applyAssemblyBodyAppearance();
        }
      });
      parent.addEventListener('pointerleave', () => {
        if (hoveredGroupKey === group.key) {
          hoveredGroupKey = null;
          applyAssemblyBodyAppearance();
        }
      });
      const layer = el('section', { 'aria-label': group.label, dataset: { groupKey: group.key } }, [parent]);
      if (expanded && active) layer.append(stackList, stackEmpty);
      else if (expanded && saved?.cuts.length) {
        const rows = [...saved.operations, ...(saved.draftOp ? [saved.draftOp] : [])].map((cut) => {
          const sum = operationSummary(cut);
          const isParkedInvalid = saved.invalid === cut.id;
          const isParkedDraft = Boolean(saved.draftOp && cut.id === saved.draftOp.id);
          const parkedRow = el('li', {
            class: [
              'conn-row',
              'conn-pair-row',
              'face-workshop-row',
              'is-parked',
              isParkedInvalid ? 'is-error' : '',
              isParkedDraft ? 'is-draft' : '',
            ].filter(Boolean).join(' '),
          }, [
            el('div', { class: 'face-workshop-row-primary is-parked' }, [
              el('span', { class: 'conn-eye-spacer', 'aria-hidden': 'true' }),
              el('span', { class: 'conn-color-rail conn-color-rail-child' }),
              el('button', {
                type: 'button', class: 'face-workshop-row-main', disabled: busy || previewData ? '' : null,
                onclick: () => {
                  selectAssemblyBody(group.key, null, { fitCamera: true });
                  if (cut.id !== draftOp?.id) selectOperation(cut.id);
                  [...stackList.children].find((row) => row.dataset.opId === cut.id)?.querySelector('.face-workshop-row-main')?.focus();
                },
              }, [
                el('span', { class: 'face-workshop-kind-icon', 'aria-hidden': 'true' }, [icon(toolIconName(cut.kind), { size: 13 })]),
                el('span', { class: 'face-workshop-row-text' }, [
                  el('span', { class: 'face-workshop-row-title-line' }, [
                    planePip(cut),
                    el('span', { class: 'conn-pair-name face-workshop-row-title', text: isParkedDraft ? `${sum.title} (live)` : sum.title }),
                    el('span', { class: 'conn-row-meta face-workshop-row-detail', text: sum.detail }),
                  ]),
                  cutScopeRow(cut.targets),
                ]),
                isParkedInvalid
                  ? el('span', {
                      class: 'face-workshop-row-flag is-error',
                      title: 'Needs attention',
                    }, [icon('triangle-exclamation-point', { size: 12 })])
                  : null,
              ]),
            ]),
          ]);
          parkedRow.style.setProperty(
            '--row-color',
            isParkedInvalid ? '#f87171' : (isParkedDraft ? '#ffd166' : group.color),
          );
          return parkedRow;
        });
        layer.append(el('ol', { class: 'face-workshop-stack', 'aria-label': `${group.label} cuts` }, rows));
      }
      return layer;
    });
    stackHost.replaceChildren(...groups);
  }

  function renderStack() {
    stackList.inert = busy || Boolean(previewData);
    stackList.textContent = '';
    const totalOps = operations.length + [...parkedStacks.values()].reduce((sum, stack) => sum + stack.operations.length, 0);
    stackTitle.textContent = isAssembly ? 'Bodies & cuts' : 'Operations';
    stackSubtitle.textContent = isAssembly
      ? `${formatCount(bodyGroups.length)} ${bodyGroups.length === 1 ? 'body' : 'bodies'} · ${formatCount(totalOps)} ${totalOps === 1 ? 'cut' : 'cuts'}`
      : `${formatCount(totalOps)} ${totalOps === 1 ? 'cut' : 'cuts'}`;
    stackEmpty.hidden = operations.length > 0 || Boolean(draftOp) || Boolean(previewData);
    clearAllBtn.disabled = !operations.length && !draftOp && !pendingTargets.length;

    const activeGroup = isAssembly ? activeBodyGroup() : null;
    const resultMap = new Map((evalState?.results ?? []).map((r) => [r.id, r]));

    for (const [index, op] of operations.entries()) {
      const res = resultMap.get(op.id);
      const serverErr = serverErrorByOp.get(op.id);
      const isSelected = op.id === selectedOpId;
      const isInvalid = res?.status === 'invalid' || Boolean(serverErr);
      const isNoHit = !isInvalid && res?.status === 'no-hit';
      const isVisible = op.visible !== false;
      const { title: opTitle, detail } = operationSummary(op);
      const rowColor = isAssembly
        ? (isInvalid ? '#f87171' : (isNoHit ? '#f59e0b' : (activeGroup?.color ?? operationColor(op))))
        : operationColor(op, { isInvalid, isNoHit });

      const eyeBtn = el('button', {
        type: 'button',
        class: `conn-eye-btn${isVisible ? ' on' : ''}`,
        'aria-label': `${isVisible ? 'Hide' : 'Show'} ${opTitle} overlay`,
        title: `${isVisible ? 'Hide' : 'Show'} overlay`,
      }, [icon(isVisible ? 'eye' : 'eye-off', { size: 13 })]);
      eyeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        op.visible = op.visible === false;
        syncViewerOverlays();
        renderStack();
      });

      const selectBtn = el('button', {
        type: 'button',
        class: 'face-workshop-row-main',
        title: serverErr || res?.message || `Select ${opTitle} (${detail})`,
      }, [
        el('span', { class: 'face-workshop-kind-icon', 'aria-hidden': 'true' }, [icon(toolIconName(op.kind), { size: 13 })]),
        el('span', { class: 'face-workshop-row-text' }, [
          el('span', { class: 'face-workshop-row-title-line' }, [
            isAssembly ? planePip(op) : null,
            el('span', { class: `${isAssembly ? 'conn-pair-name' : 'conn-group-name'} face-workshop-row-title`, text: opTitle }),
            el('span', { class: 'conn-row-meta face-workshop-row-detail', text: detail }),
          ]),
          cutScopeRow(op.targets),
        ]),
        isInvalid || isNoHit
          ? el('span', {
              class: `face-workshop-row-flag ${isInvalid ? 'is-error' : 'is-warn'}`,
              title: serverErr || res?.message || 'Needs attention',
            }, [icon('triangle-exclamation-point', { size: 12 })])
          : null,
      ]);
      selectBtn.addEventListener('click', () => selectOperation(op.id));

      const delBtn = el('button', {
        type: 'button',
        class: 'tool-btn conn-icon-btn orient-row-btn face-workshop-row-del',
        'aria-label': `Remove ${opTitle}`,
        title: 'Remove operation',
      }, [icon('x', { size: 12 })]);
      delBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        removeOperation(op.id);
      });

      const grip = el('span', {
        class: 'face-workshop-row-grip',
        title: 'Drag to reorder top-down evaluation',
        'aria-hidden': 'true',
      }, [icon('grip-vertical', { size: 12 })]);

      const rail = el('span', {
        class: `conn-color-rail${isAssembly ? ' conn-color-rail-child' : ''}`,
      });

      const primaryLine = el('div', { class: 'face-workshop-row-primary' }, [grip, eyeBtn, rail, selectBtn, delBtn]);
      let mirrorChild = null;
      if (op.kind === 'plane' && op.mirrored) {
        const axis = STUDY_PLANES[op.plane]?.axis ?? '';
        const coincides = Math.abs(op.coord || 0) <= 1e-4;
        const mirrorDetail = coincides ? 'coincides (1 cut)' : `${axis} ${formatNumber((-(op.coord || 0)), 2)}`;
        const mirrorSelect = el('button', {
          type: 'button',
          class: 'face-workshop-mirror-main',
          title: coincides
            ? 'Mirror coincides at 0 mm (evaluated as a single cut)'
            : `Linked mirror of ${opTitle} (${mirrorDetail} mm)`,
        }, [
          icon('link-2', { size: 11 }),
          el('span', { class: 'face-workshop-mirror-label', text: 'Mirror' }),
          el('span', { class: 'conn-row-meta', text: mirrorDetail }),
        ]);
        mirrorSelect.addEventListener('click', () => selectOperation(op.id));
        const unlinkBtn = el('button', {
          type: 'button',
          class: 'tool-btn conn-icon-btn orient-row-btn face-workshop-row-del',
          'aria-label': `Remove mirror from ${opTitle}`,
          title: 'Remove mirror (keep primary cut)',
        }, [icon('x', { size: 11 })]);
        unlinkBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          pushUndo();
          op.mirrored = false;
          clearPendingImpact();
          clearServerErrors();
          syncAll({ rebuildControls: true });
        });
        mirrorChild = el('div', {
          class: `face-workshop-mirror-child${coincides ? ' is-coincident' : ''}`,
        }, [mirrorSelect, unlinkBtn]);
      }

      const row = el('li', {
        class: [
          'conn-row',
          isAssembly ? 'conn-pair-row' : 'conn-group-row',
          'face-workshop-row',
          isSelected ? 'is-selected' : '',
          !isVisible ? 'is-muted' : '',
          isInvalid ? 'is-error' : (isNoHit ? 'is-warn' : ''),
          mirrorChild ? 'has-mirror' : '',
        ].filter(Boolean).join(' '),
        draggable: 'true',
        dataset: { opId: op.id },
      }, [primaryLine, mirrorChild]);
      row.style.setProperty('--row-color', rowColor);

      row.addEventListener('pointerenter', () => {
        if (hoveredOpId !== op.id) {
          hoveredOpId = op.id;
          syncViewerOverlays();
        }
      });
      row.addEventListener('pointerleave', () => {
        if (hoveredOpId === op.id) {
          hoveredOpId = null;
          syncViewerOverlays();
        }
      });

      // Drag-and-drop row reordering
      row.addEventListener('dragstart', (event) => {
        dragRowId = op.id;
        row.classList.add('is-dragging');
        event.dataTransfer?.setData('text/plain', op.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      });
      row.addEventListener('dragend', () => {
        dragRowId = null;
        row.classList.remove('is-dragging');
        for (const item of stackList.children) item.classList.remove('drop-above', 'drop-below');
      });
      row.addEventListener('dragover', (event) => {
        if (!dragRowId || dragRowId === op.id) return;
        event.preventDefault();
        const r = row.getBoundingClientRect();
        const above = event.clientY < r.top + r.height / 2;
        row.classList.toggle('drop-above', above);
        row.classList.toggle('drop-below', !above);
      });
      row.addEventListener('dragleave', () => {
        row.classList.remove('drop-above', 'drop-below');
      });
      row.addEventListener('drop', (event) => {
        event.preventDefault();
        row.classList.remove('drop-above', 'drop-below');
        if (!dragRowId || dragRowId === op.id) return;
        const fromIdx = operations.findIndex((o) => o.id === dragRowId);
        let toIdx = index;
        const r = row.getBoundingClientRect();
        const above = event.clientY < r.top + r.height / 2;
        if (fromIdx < toIdx && above) toIdx -= 1;
        if (fromIdx > toIdx && !above) toIdx += 1;
        moveOperation(fromIdx, toIdx);
      });

      stackList.append(row);
    }

    // Ghost preview row when an uncommitted Bands/Grid live tool is active
    if (draftOp) {
      const { title: dTitle, detail } = operationSummary(draftOp);
      const placeInline = el('button', {
        type: 'button', class: 'tool-btn conn-foot-btn', text: 'Place',
        title: 'Add this live preview to the stack',
      });
      placeInline.addEventListener('click', () => commitDraftOp());
      const draftRow = el('li', {
        class: `conn-row ${isAssembly ? 'conn-pair-row' : 'conn-group-row'} face-workshop-row is-draft`,
      }, [
        el('div', { class: 'face-workshop-row-primary is-draft-line' }, [
          el('span', { class: 'face-workshop-draft-dot', 'aria-hidden': 'true' }),
          el('span', { class: `conn-color-rail${isAssembly ? ' conn-color-rail-child' : ''}` }),
          el('div', { class: 'face-workshop-row-main is-static' }, [
            el('span', { class: 'face-workshop-kind-icon', 'aria-hidden': 'true' }, [icon(toolIconName(draftOp.kind), { size: 13 })]),
            el('span', { class: 'face-workshop-row-text' }, [
              el('span', { class: 'face-workshop-row-title-line' }, [
                isAssembly ? planePip(draftOp) : null,
                el('span', { class: `${isAssembly ? 'conn-pair-name' : 'conn-group-name'} face-workshop-row-title`, text: `${dTitle} (live)` }),
                el('span', { class: 'conn-row-meta face-workshop-row-detail', text: detail }),
              ]),
              cutScopeRow(draftOp.targets),
            ]),
          ]),
          placeInline,
        ]),
      ]);
      draftRow.style.setProperty('--row-color', '#ffd166');
      stackList.append(draftRow);
    }

    if (isAssembly) renderBodyLayers();
    else stackHost.replaceChildren(stackList, stackEmpty);

    // Selected row attention callout (out-of-order dependency or server cut failure)
    const active = selectedOp();
    const activeRes = active ? resultMap.get(active.id) : null;
    const activeServerErr = active ? serverErrorByOp.get(active.id) : null;
    const alertMsg = activeServerErr || (activeRes?.status === 'invalid' || activeRes?.status === 'no-hit' ? activeRes.message : null);
    if (active && alertMsg) {
      rowAlert.hidden = false;
      rowAlert.classList.toggle('is-error', Boolean(activeServerErr || activeRes?.status === 'invalid'));
      const actions = [];
      if (activeRes?.status === 'invalid' && active.targets.length) {
        const clearBtn = el('button', { type: 'button', class: 'text-button', text: 'Reset face scope' });
        clearBtn.addEventListener('click', () => {
          pushUndo();
          active.targets = [];
          clearServerErrors();
          syncAll({ rebuildControls: false });
        });
        actions.push(clearBtn);
        const idx = operations.findIndex((o) => o.id === active.id);
        if (idx < operations.length - 1) {
          const downBtn = el('button', { type: 'button', class: 'text-button', text: 'Move down' });
          downBtn.addEventListener('click', () => moveOperation(idx, idx + 1));
          actions.push(downBtn);
        }
      }
      rowAlert.replaceChildren(...[
        el('p', { text: alertMsg }),
        actions.length ? el('div', { class: 'face-workshop-row-alert-actions' }, actions) : null,
      ].filter(Boolean));
    } else {
      rowAlert.hidden = true;
    }

    // Server-authoritative correspondence / blocking error callout
    const calloutMsg = serverCorrespondenceError || serverBlockingError;
    if (calloutMsg) {
      correspondenceAlert.hidden = false;
      correspondenceAlert.replaceChildren(el('p', { text: calloutMsg }));
    } else {
      correspondenceAlert.hidden = true;
      correspondenceAlert.textContent = '';
    }

    // Enable Preview / Apply cuts whenever there is at least one valid operation (or valid live draft).
    const effective = effectiveOpsForEval();
    const hasInvalid = (evalState?.results ?? []).some((r) => r.status === 'invalid');
    const hasAnyCut = (evalState?.results ?? []).some((r) => r.status === 'ok');
    const parkedCuts = [...parkedStacks.values()].some((stack) => stack.cuts.length);
    const bodyLabel = activeBodyGroup()?.label;
    clearAllBtn.title = bodyLabel ? `Clear cuts on ${bodyLabel}` : 'Clear all operations';
    undoBtn.title = bodyLabel ? `Undo last edit on ${bodyLabel} (Ctrl+Z)` : 'Undo (Ctrl+Z)';
    const canEvaluate = !busy && !hasInvalid && (effective.length ? hasAnyCut : parkedCuts);
    previewButton.disabled = !canEvaluate;
    applyButton.disabled =
      !canEvaluate || Boolean(serverCorrespondenceError) || Boolean(serverBlockingError);
    renderAssemblyBar();
  }

  // --- Viewer overlays, legend, and camera helpers -----------------------
  function applyWorkshopVisuals() {
    if (!viewer) return;
    viewer.setAppearance({
      grid: false,
      model: true,
      mesh: false,
      markers: false,
      outlines: visuals.outlines,
      setup_items: false,
      loads: false,
      load_arrows: false,
      reaction_arrows: false,
      axis_dock_labels: true,
      plane_yz_color: STUDY_PLANES.YZ.color,
      plane_yz_border_color: STUDY_PLANES.YZ.color,
      plane_yz_opacity: 0.09,
      plane_yz_border_opacity: 0.62,
      plane_xz_color: STUDY_PLANES.XZ.color,
      plane_xz_border_color: STUDY_PLANES.XZ.color,
      plane_xz_opacity: 0.09,
      plane_xz_border_opacity: 0.62,
      plane_xy_color: STUDY_PLANES.XY.color,
      plane_xy_border_color: STUDY_PLANES.XY.color,
      plane_xy_opacity: 0.09,
      plane_xy_border_opacity: 0.62,
    });
    viewer.setFaceHoverEnabled(visuals.faceProbe);
    if (!visuals.faceProbe) faceProbe.hidden = true;
    syncStudyPlanes();
    syncViewerOverlays();
    renderLegend();
  }

  function renderLegend() {
    const entries = [
      { key: 'planeYZ', label: 'YZ plane (X)', color: STUDY_PLANES.YZ.color, symbol: 'square' },
      { key: 'planeXZ', label: 'XZ plane (Y)', color: STUDY_PLANES.XZ.color, symbol: 'square' },
      { key: 'planeXY', label: 'XY plane (Z)', color: STUDY_PLANES.XY.color, symbol: 'square' },
      { key: 'cutPlanes', label: 'Cut planes', color: '#37d7c7', symbol: 'square' },
      { key: 'cutLines', label: 'Cut lines', color: '#5ff0e0', symbol: 'square' },
      { key: 'faceHighlights', label: 'Face scope', color: '#b69aff', symbol: 'square' },
      { key: 'outlines', label: 'Outlines', color: '#b8c4d0', symbol: 'square' },
    ];
    legendHost.textContent = '';
    for (const entry of entries) {
      const pressed = Boolean(visuals[entry.key]);
      const row = el('button', {
        type: 'button',
        class: 'overlay-legend-row',
        'aria-pressed': String(pressed),
        title: `${pressed ? 'Hide' : 'Show'} ${entry.label}`,
      }, [
        el('span', {
          class: `overlay-legend-symbol ${entry.symbol}`,
          style: `--overlay-color: ${entry.color}`,
          'aria-hidden': 'true',
        }),
        el('span', { text: entry.label }),
      ]);
      row.addEventListener('click', () => {
        visuals[entry.key] = !visuals[entry.key];
        applyWorkshopVisuals();
      });
      legendHost.append(row);
    }
  }

  function syncStudyPlanes() {
    if (!viewer) return;
    if (previewData) {
      viewer.setOrientationGuide({
        visible: false,
        model_axes: false,
        show_origin: false,
        show_center: false,
        study_planes: [],
      });
      return;
    }
    const active = [];
    if (visuals.planeYZ) active.push('YZ');
    if (visuals.planeXZ) active.push('XZ');
    if (visuals.planeXY) active.push('XY');
    const targetBounds = isAssembly && baseMesh?.bounds ? baseMesh.bounds : viewer.getDisplayBounds();
    const padded = padBounds(targetBounds, isAssembly ? 0.24 : 0.16);
    viewer.setOrientationGuide({
      visible: active.length > 0,
      model_axes: false,
      show_origin: false,
      show_center: false,
      study_planes: active,
      ...(padded ? { source_bounds: padded } : {}),
    });
  }

  function syncViewerOverlays() {
    if (!viewer || !evalState) return;
    if (previewData) {
      viewer.setWorkshopPlanes([], { visible: false });
      viewer.setWorkshopOverlay({
        cutLines: null,
        activeCutLines: null,
        regionHighlightTriangles: null,
        snapEdgeLines: null,
        showCutLines: false,
        showHighlights: false,
      });
      return;
    }
    const effective = effectiveOpsForEval();
    const activeId = draftOp ? draftOp.id : selectedOpId;
    const resultMap = new Map(evalState.results.map((r) => [r.id, r]));

    const planeSpecs = [];
    const contextSegs = [];
    const activeSegs = [];

    for (const op of effective) {
      if (op.visible === false) continue;
      const res = resultMap.get(op.id);
      if (!res) continue;
      const isDraft = Boolean(draftOp && op.id === draftOp.id);
      const isActive = op.id === activeId;
      const isHovered = op.id === hoveredOpId;
      if (res.status !== 'invalid') {
        for (const plane of res.planes) {
          planeSpecs.push({
            opId: isDraft ? null : op.id,
            origin: plane.origin,
            normal: plane.normal,
            active: isActive,
            draft: isDraft,
            isMirror: Boolean(plane.isMirror),
            sign: plane.sign ?? 1,
            draggable: isActive && op.kind === 'plane' && !isDraft,
            hovered: isHovered,
          });
        }
        if (res.segments?.length) {
          if (isActive) activeSegs.push(res.segments);
          else contextSegs.push(res.segments);
        }
      }
    }

    viewer.setWorkshopPlanes(planeSpecs, {
      activeId,
      hoveredId: hoveredOpId,
      visible: visuals.cutPlanes,
      bounds: isAssembly ? (baseMesh?.bounds ?? null) : null,
    });

    const active = focusedOp();
    const highlightRegions = (active ? active.targets : pendingTargets).map((t) => t.regionId);
    const regionTris = highlightRegions.length
      ? buildRegionHighlightBuffer(evalState.meshAtFocus, highlightRegions)
      : null;

    viewer.setWorkshopOverlay({
      cutLines: contextSegs.length ? concatFloat32(contextSegs) : null,
      activeCutLines: activeSegs.length ? concatFloat32(activeSegs) : null,
      activeColor: draftOp ? 0xffd166 : 0x5ff0e0,
      regionHighlightTriangles: regionTris,
      snapEdgeLines: activeSnapLines,
      snapEdgeColor: 0xffd166,
      showCutLines: visuals.cutLines,
      showHighlights: visuals.faceHighlights,
    });
  }

  function syncCameraButtons() {
    const active = focusedOp();
    const hasNormal = Boolean(active && (active.kind === 'plane' || active.kind === 'bands') && STUDY_PLANES[active.plane]);
    edgeOnBtn.disabled = !hasNormal;
    facePlaneBtn.disabled = !hasNormal;
  }

  function syncPlaneStatus() {
    if (previewData) {
      const affected = previewData.affected_bodies?.[0];
      planeStatus.textContent = previewData.affected_bodies?.length > 1
        ? `Previewing cuts on ${previewData.affected_bodies.length} distinct bodies · Orbit to inspect`
        : affected && affected.instance_count > 1
        ? `Previewing cuts on all ${formatCount(affected.instance_count)} ${affected.name} instances · Orbit to inspect · Click Apply cuts or Back to edit`
        : 'Previewing evaluated cut faces · Orbit to inspect · Click Apply cuts or Back to edit';
      return;
    }
    if (edgeSnapPick) {
      const p = selectedOp();
      const axis = p ? (STUDY_PLANES[p.plane]?.axis ?? '') : '';
      if (p && hoveredSnapTarget) {
        const val = p.mirrored && Math.abs(hoveredSnapTarget.coord) > 1e-4
          ? `${axis} = ±${formatNumber(Math.abs(hoveredSnapTarget.coord), 2)} mm`
          : `${axis} = ${formatNumber(hoveredSnapTarget.coord, 2)} mm`;
        planeStatus.textContent = `Click to snap ${p.plane} cut to face edge · ${val} (Esc to cancel)`;
      } else if (p) {
        planeStatus.textContent = `Hover any face edge parallel to ${p.plane} and click to snap · drag to orbit · Esc to cancel`;
      }
      return;
    }
    if (drag.active && drag.opId != null) {
      const p = operations.find((op) => op.id === drag.opId);
      if (p) {
        const axis = STUDY_PLANES[p.plane]?.axis ?? '';
        const snapHint = drag.snappedEdge
          ? '· snapped to face edge (Alt for free drag)'
          : '(Shift grid · Alt free)';
        if (p.mirrored) {
          planeStatus.textContent = Math.abs(p.coord) > 1e-4
            ? `${p.plane} mirrored · ${axis} = ±${formatNumber(Math.abs(p.coord), 2)} mm  ${snapHint}`
            : `${p.plane} mirrored · ${axis} = 0.00 mm (coincides, 1 cut)`;
        } else {
          planeStatus.textContent = `${p.plane} cut · ${axis} = ${formatNumber(p.coord, 2)} mm  ${snapHint}`;
        }
        return;
      }
    }
    if (hoveredOpId != null) {
      const op = operations.find((o) => o.id === hoveredOpId);
      if (op) {
        const s = operationSummary(op);
        planeStatus.textContent = op.kind === 'plane'
          ? (op.mirrored && Math.abs(op.coord) > 1e-4
              ? `Drag ${op.plane} mirrored (${STUDY_PLANES[op.plane]?.axis} = ±${formatNumber(Math.abs(op.coord), 2)} mm) to move together`
              : `Drag ${s.title} (${s.detail} mm) to reposition`)
          : `Click to edit ${s.title} (${s.detail})`;
        return;
      }
    }
    if (hoveredStudyPlane && STUDY_PLANES[hoveredStudyPlane] && studyPlanesInteractive()) {
      const meta = STUDY_PLANES[hoveredStudyPlane];
      planeStatus.textContent = `Drag ${meta.label} to drop a cut · Ctrl-drag for mirrored pair`;
      return;
    }
    if (draftOp) {
      const s = operationSummary(draftOp);
      planeStatus.textContent = `Live ${s.title} (${s.detail}) · Wheel values above, click faces to scope, or click Place`;
      return;
    }
    const active = selectedOp();
    if (active) {
      const s = operationSummary(active);
      if (active.kind === 'plane' && active.mirrored) {
        const axis = STUDY_PLANES[active.plane]?.axis ?? '';
        const span = Math.abs(active.coord) > 1e-4
          ? `${axis} = ±${formatNumber(Math.abs(active.coord), 2)} mm`
          : `${axis} = 0.00 mm (coincides, 1 cut)`;
        planeStatus.textContent = `${active.plane} mirrored · ${span} · Drag or wheel to move together · Click faces to scope`;
      } else {
        planeStatus.textContent = active.kind === 'plane'
          ? `${s.title} · ${s.detail} mm · Drag handle/rim or wheel value · Click faces to scope`
          : `${s.title} (${s.detail}) · Wheel values above · Click faces to scope`;
      }
      return;
    }
    planeStatus.textContent = 'Drag a study plane to drop a cut (Ctrl-drag to mirror) · Click faces to scope · Drag model/background to orbit';
  }

  function syncAll({ rebuildControls = false, keepPreview = false } = {}) {
    if (!keepPreview && previewData) {
      exitPreviewMode({ restoreGeometry: true });
    }
    if (baseMesh) {
      evalState = evaluateOperationStack(baseMesh, effectiveOpsForEval(), focusIndexForEval());
    }
    if (isAssembly && session?.model) {
      applyAssemblyBodyAppearance();
    }
    if (rebuildControls) {
      renderTopBarControls();
    } else if (activePositionInput && document.activeElement !== activePositionInput) {
      const active = selectedOp();
      if (active?.kind === 'plane') {
        activePositionInput.value = String(Number((active.coord ?? 0).toFixed(3)));
      }
    }
    renderScopePill();
    renderStack();
    syncViewerOverlays();
    syncCameraButtons();
    syncPlaneStatus();
  }

  // --- Direct viewport interaction ---------------------------------------
  const drag = {
    active: false,
    mode: null, // 'move-plane' | 'peel-study'
    opId: null,
    studyName: null,
    mirrored: false,
    planeSign: 1,
    normal: null,
    anchor: null,
    startX: 0,
    startY: 0,
    startCoord: 0,
    startRayT: null,
    moved: false,
    undoPushed: false,
    snappedEdge: false,
    pointerId: null,
  };

  function isOverlayChrome(target) {
    return Boolean(target?.closest?.('.face-workshop-corner-dock, .face-workshop-cam-bar'));
  }
  const canvas = () => viewport.querySelector('canvas');

  function updateViewportHover(clientX, clientY) {
    if (!viewer || drag.active) return;
    if (edgeSnapPick) {
      const op = selectedOp();
      const targets = op?.kind === 'plane' ? (edgeSnapTargets[op.plane] ?? []) : [];
      const edgeHit = viewer.hitTestWorkshopEdge?.(clientX, clientY, targets) ?? null;
      viewport.style.cursor = 'crosshair';
      if (edgeHit) {
        const target = targets[edgeHit.targetIndex];
        const segs = mergedMirrorSnapSegments(op.plane, target, op.mirrored);
        const changed = hoveredSnapTarget?.target !== target;
        hoveredSnapTarget = { coord: target.coord, target, segments: segs };
        activeSnapLines = segs;
        op.coord = op.mirrored ? Math.abs(target.coord) : target.coord;
        if (changed) syncAll({ rebuildControls: false });
      } else if (hoveredSnapTarget) {
        hoveredSnapTarget = null;
        activeSnapLines = null;
        if (op?.kind === 'plane' && edgeSnapPrevCoord != null) op.coord = edgeSnapPrevCoord;
        syncAll({ rebuildControls: false });
      }
      syncPlaneStatus();
      return;
    }
    if (previewData) {
      viewport.style.cursor = '';
      return;
    }
    const hit = viewer.hitTestWorkshop(clientX, clientY, { allowStudyPlanes: studyPlanesInteractive() });
    let nextOpHover = null;
    let nextStudyHover = null;
    if (hit.kind === 'cut-plane') {
      nextOpHover = hit.id;
      const op = operations.find((o) => o.id === hit.id);
      viewport.style.cursor = op?.kind === 'plane' ? 'grab' : 'pointer';
    } else if (hit.kind === 'study-plane') {
      nextStudyHover = hit.name;
      viewport.style.cursor = 'grab';
    } else if (hit.kind === 'model') {
      viewport.style.cursor = 'pointer';
    } else {
      viewport.style.cursor = '';
    }
    if (nextOpHover !== hoveredOpId) {
      hoveredOpId = nextOpHover;
      syncViewerOverlays();
    }
    if (nextStudyHover !== hoveredStudyPlane) {
      hoveredStudyPlane = nextStudyHover;
      viewer.setHoveredStudyPlane(hoveredStudyPlane);
    }
    syncPlaneStatus();
  }

  let hoverRaf = 0;
  let lastHoverEvent = null;

  viewport.addEventListener('pointerdown', (event) => {
    if (!viewer || busy || previewData || event.button !== 0 || event.altKey) return;
    if (isOverlayChrome(event.target)) return;

    if (edgeSnapPick) {
      const op = selectedOp();
      const targets = op?.kind === 'plane' ? (edgeSnapTargets[op.plane] ?? []) : [];
      const edgeHit = viewer.hitTestWorkshopEdge?.(event.clientX, event.clientY, targets) ?? null;
      if (edgeHit && op?.kind === 'plane') {
        const target = targets[edgeHit.targetIndex];
        const finalCoord = op.mirrored ? Math.abs(target.coord) : target.coord;
        // Restore prior coordinate before recording undo so Ctrl+Z returns cleanly.
        if (edgeSnapPrevCoord != null) op.coord = edgeSnapPrevCoord;
        pushUndo();
        op.coord = finalCoord;
        edgeSnapPick = false;
        edgeSnapPrevCoord = null;
        hoveredSnapTarget = null;
        activeSnapLines = null;
        viewport.style.cursor = '';
        clearPendingImpact();
        clearServerErrors();
        syncAll({ rebuildControls: true });
        const axis = STUDY_PLANES[op.plane]?.axis ?? '';
        setStatus(op.mirrored && Math.abs(finalCoord) > 1e-4
          ? `Snapped mirrored ${op.plane} cuts to face edge at ${axis} = ±${formatNumber(Math.abs(finalCoord), 2)} mm.`
          : `Snapped ${op.plane} cut to face edge at ${axis} = ${formatNumber(finalCoord, 2)} mm.`);
        event.preventDefault();
        event.stopPropagation();
      }
      // If clicking away from a valid edge, allow normal orbit dragging without disarming.
      return;
    }

    const hit = viewer.hitTestWorkshop(event.clientX, event.clientY, {
      allowStudyPlanes: studyPlanesInteractive(),
    });

    if (hit.kind === 'cut-plane') {
      const op = operations.find((o) => o.id === hit.id);
      if (!op) return;
      selectOperation(op.id);
      if (op.kind !== 'plane') {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const meta = STUDY_PLANES[op.plane];
      const proj = viewer.projectPointerToAxis(event.clientX, event.clientY, hit.point, meta.normal);
      drag.active = true;
      drag.mode = 'move-plane';
      drag.opId = op.id;
      drag.studyName = null;
      drag.mirrored = Boolean(op.mirrored);
      drag.planeSign = hit.planeSign ?? 1;
      drag.normal = [...meta.normal];
      drag.anchor = [...hit.point];
      drag.startX = event.clientX;
      drag.startY = event.clientY;
      drag.startCoord = op.coord;
      drag.startRayT = proj.exact ? proj.t : null;
      drag.moved = false;
      drag.undoPushed = false;
      drag.pointerId = event.pointerId;
      viewport.style.cursor = 'grabbing';
      event.preventDefault();
      event.stopPropagation();
      try { viewport.setPointerCapture?.(event.pointerId); } catch { /* synthetic */ }
      return;
    }

    if (hit.kind === 'study-plane' && STUDY_PLANES[hit.name] && studyPlanesInteractive()) {
      const meta = STUDY_PLANES[hit.name];
      const proj = viewer.projectPointerToAxis(event.clientX, event.clientY, hit.point, meta.normal);
      drag.active = true;
      drag.mode = 'peel-study';
      drag.opId = null;
      drag.studyName = hit.name;
      drag.mirrored = Boolean(event.ctrlKey || event.metaKey);
      drag.planeSign = 1;
      drag.normal = [...meta.normal];
      drag.anchor = [...hit.point];
      drag.startX = event.clientX;
      drag.startY = event.clientY;
      drag.startCoord = 0;
      drag.startRayT = proj.exact ? proj.t : null;
      drag.moved = false;
      drag.undoPushed = false;
      drag.pointerId = event.pointerId;
      viewport.style.cursor = 'grabbing';
      event.preventDefault();
      event.stopPropagation();
      try { viewport.setPointerCapture?.(event.pointerId); } catch { /* synthetic */ }
      return;
    }

    // Deliberate click on empty background deselects active op (without blocking orbit)
    if (hit.kind === 'background' && selectedOpId != null) {
      const downX = event.clientX;
      const downY = event.clientY;
      const onUp = (upEvent) => {
        window.removeEventListener('pointerup', onUp, true);
        if (Math.hypot(upEvent.clientX - downX, upEvent.clientY - downY) < DRAG_THRESHOLD_PX && !drag.active) {
          selectOperation(null);
        }
      };
      window.addEventListener('pointerup', onUp, true);
    }
  }, true);

  viewport.addEventListener('pointermove', (event) => {
    if (!viewer) return;
    if (!drag.active) {
      if (isOverlayChrome(event.target)) {
        viewport.style.cursor = '';
        return;
      }
      lastHoverEvent = { x: event.clientX, y: event.clientY };
      if (!hoverRaf) {
        hoverRaf = requestAnimationFrame(() => {
          hoverRaf = 0;
          if (lastHoverEvent) updateViewportHover(lastHoverEvent.x, lastHoverEvent.y);
        });
      }
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const dist = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
    if (!drag.moved && dist < DRAG_THRESHOLD_PX) return;

    if (!drag.moved) {
      drag.moved = true;
      if (!drag.undoPushed) {
        pushUndo();
        drag.undoPushed = true;
      }
      if (drag.mode === 'peel-study') {
        if (event.ctrlKey || event.metaKey) drag.mirrored = true;
        const created = createPlaneOp(drag.studyName, 0, drag.mirrored);
        operations.push(created);
        drag.opId = created.id;
        selectedOpId = created.id;
        activeTool = 'plane';
        draftOp = null;
        edgeOnIndex = 0;
        normalSign = 1;
        clearPendingImpact();
        clearServerErrors();
        renderTopBarControls();
      }
    }

    const op = operations.find((entry) => entry.id === drag.opId);
    if (!op) return;

    const pose = viewer.getCameraPose();
    const canvasHeight = canvas()?.clientHeight || 1;
    const worldPerPixel = (pose.extent / (pose.zoom || 1)) / canvasHeight;
    let delta = 0;
    const proj = viewer.projectPointerToAxis(event.clientX, event.clientY, drag.anchor, drag.normal);
    if (proj.exact && drag.startRayT != null) {
      delta = proj.t - drag.startRayT;
    } else {
      delta = -(event.clientY - drag.startY) * worldPerPixel;
    }

    let nextCoord = drag.startCoord + delta * drag.planeSign;
    drag.snappedEdge = false;
    activeSnapLines = null;
    if (event.shiftKey) {
      const step = snapStep();
      nextCoord = Math.round(nextCoord / step) * step;
    } else if (edgeSnapEnabled && !event.altKey) {
      const meta = STUDY_PLANES[op.plane];
      const { span } = extentOfBounds(baseMesh?.bounds, meta.normal);
      const threshold = Math.min(Math.max(worldPerPixel * 12, span * 0.008), span * 0.06);
      const snap = findNearestEdgeSnap(
        edgeSnapTargets[op.plane],
        nextCoord,
        threshold,
        Boolean(op.mirrored),
        drag.planeSign,
      );
      if (snap) {
        nextCoord = snap.coord;
        activeSnapLines = snap.segments;
        drag.snappedEdge = true;
      }
    }
    op.coord = nextCoord;
    clearPendingImpact();
    clearServerErrors();
    syncAll({ rebuildControls: false });
  }, true);

  function finishDrag(event, cancelled = false) {
    if (!drag.active) return;
    const { mode, opId, studyName, mirrored, startCoord, moved, undoPushed, snappedEdge, pointerId } = drag;
    drag.active = false;
    drag.mode = null;
    drag.opId = null;
    drag.studyName = null;
    drag.mirrored = false;
    drag.planeSign = 1;
    drag.snappedEdge = false;
    drag.pointerId = null;
    activeSnapLines = null;
    viewport.style.cursor = '';
    if (pointerId != null) {
      try { viewport.releasePointerCapture?.(pointerId); } catch { /* ignore */ }
    }
    if (event) {
      event.preventDefault?.();
      event.stopPropagation?.();
    }

    if (cancelled) {
      if (moved && undoPushed && undoStack.length) {
        const snap = undoStack.pop();
        operations = snap.operations;
        pendingTargets = snap.pendingTargets;
        selectedOpId = snap.selectedOpId;
        activeTool = snap.activeTool;
        draftOp = snap.draftOp;
        undoBtn.disabled = undoStack.length === 0;
      } else if (mode === 'move-plane' && opId != null) {
        const op = operations.find((entry) => entry.id === opId);
        if (op) op.coord = startCoord;
      }
      syncAll({ rebuildControls: true });
      setStatus('Plane drag cancelled.');
      return;
    }

    if (mode === 'peel-study') {
      if (!moved && studyName && STUDY_PLANES[studyName]) {
        const meta = STUDY_PLANES[studyName];
        const { min, max } = extentOfBounds(baseMesh?.bounds, meta.normal);
        const coord = (0 >= min && 0 <= max) ? 0 : (min + max) / 2;
        pushUndo();
        const created = createPlaneOp(studyName, coord, mirrored);
        operations.push(created);
        selectedOpId = created.id;
        activeTool = 'plane';
        draftOp = null;
        edgeOnIndex = 0;
        normalSign = 1;
        clearPendingImpact();
        clearServerErrors();
        syncAll({ rebuildControls: true });
        setStatus(created.mirrored && Math.abs(coord) > 1e-4
          ? `Placed mirrored ${studyName} cuts at ${meta.axis} = ±${formatNumber(Math.abs(coord), 2)} mm.`
          : `Placed ${studyName} cut at ${meta.axis} = ${formatNumber(coord, 2)} mm.`);
      } else if (moved && opId != null) {
        const op = operations.find((entry) => entry.id === opId);
        syncAll({ rebuildControls: true });
        if (op) {
          const axis = STUDY_PLANES[op.plane]?.axis ?? '';
          const tag = snappedEdge ? ' (snapped to face edge)' : '';
          setStatus(op.mirrored && Math.abs(op.coord) > 1e-4
            ? `Placed mirrored ${op.plane} cuts at ${axis} = ±${formatNumber(Math.abs(op.coord), 2)} mm${tag}.`
            : `Placed ${op.plane} cut at ${axis} = ${formatNumber(op.coord, 2)} mm${tag}.`);
        }
      }
      return;
    }

    if (mode === 'move-plane' && moved && opId != null) {
      const op = operations.find((entry) => entry.id === opId);
      syncAll({ rebuildControls: false });
      if (op) {
        const axis = STUDY_PLANES[op.plane]?.axis ?? '';
        const tag = snappedEdge ? ' (snapped to face edge)' : '';
        setStatus(op.mirrored && Math.abs(op.coord) > 1e-4
          ? `Moved mirrored ${op.plane} cuts to ${axis} = ±${formatNumber(Math.abs(op.coord), 2)} mm${tag}.`
          : `Moved ${op.plane} cut to ${axis} = ${formatNumber(op.coord, 2)} mm${tag}.`);
      }
    } else {
      syncPlaneStatus();
    }
  }

  viewport.addEventListener('pointerup', (event) => finishDrag(event, false), true);
  viewport.addEventListener('pointercancel', (event) => finishDrag(event, true), true);
  viewport.addEventListener('pointerleave', () => {
    if (drag.active) return;
    if (edgeSnapPick && hoveredSnapTarget) {
      hoveredSnapTarget = null;
      activeSnapLines = null;
      const op = selectedOp();
      if (op?.kind === 'plane' && edgeSnapPrevCoord != null) op.coord = edgeSnapPrevCoord;
      syncAll({ rebuildControls: false });
      return;
    }
    if (hoveredOpId != null) {
      hoveredOpId = null;
      syncViewerOverlays();
    }
    if (hoveredStudyPlane != null) {
      hoveredStudyPlane = null;
      viewer?.setHoveredStudyPlane(null);
    }
    viewport.style.cursor = '';
    syncPlaneStatus();
  });

  // --- Camera & global buttons -------------------------------------------
  fitBtn.addEventListener('click', () => viewer?.fit());
  fitBodyBtn.addEventListener('click', () => {
    if (baseMesh?.bounds) viewer?.fit(baseMesh.bounds);
    else viewer?.fit();
  });
  edgeOnBtn.addEventListener('click', () => {
    const active = focusedOp();
    const meta = active ? STUDY_PLANES[active.plane] : null;
    if (!meta || !viewer) return;
    const dirs = edgeOnDirections(meta.normal);
    viewer.alignCamera(dirs[edgeOnIndex % dirs.length]);
    edgeOnIndex += 1;
  });
  facePlaneBtn.addEventListener('click', () => {
    const active = focusedOp();
    const meta = active ? STUDY_PLANES[active.plane] : null;
    if (!meta || !viewer) return;
    viewer.alignCamera(meta.normal.map((v) => v * normalSign));
    normalSign *= -1;
  });

  undoBtn.addEventListener('click', undo);
  clearAllBtn.addEventListener('click', () => {
    if (!operations.length && !draftOp && !pendingTargets.length) return;
    cancelEdgeSnapPick({ restore: true, rebuild: false });
    pushUndo();
    operations = [];
    draftOp = null;
    pendingTargets = [];
    activeTool = 'plane';
    selectedOpId = null;
    hoveredOpId = null;
    clearPendingImpact();
    clearServerErrors();
    syncAll({ rebuildControls: true });
    setStatus('Cleared all cut operations.');
  });

  dialog.addEventListener('keydown', (event) => {
    if (busy) return;
    if (event.key === 'Escape' && layers.closeOverflowOnEscape()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && edgeSnapPick) {
      event.preventDefault();
      cancelEdgeSnapPick({ restore: true, rebuild: true });
      setStatus('Cancelled snap to edge.');
      return;
    }
    if (event.key === 'Escape' && drag.active) {
      event.preventDefault();
      finishDrag(null, true);
      return;
    }
    const inInput = event.target?.matches?.('input, textarea, select');
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && !inInput) {
      event.preventDefault();
      undo();
      return;
    }
    if (event.key === 'Enter' && draftOp && !inInput) {
      event.preventDefault();
      commitDraftOp();
      return;
    }
    if (inInput) return;
    if ((event.key === 'Delete' || event.key === 'Backspace') && selectedOpId != null) {
      event.preventDefault();
      removeOperation(selectedOpId);
      return;
    }
    const active = selectedOp();
    if (active && event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const idx = operations.findIndex((o) => o.id === active.id);
      const nextIdx = event.key === 'ArrowUp' ? idx - 1 : idx + 1;
      moveOperation(idx, nextIdx);
      return;
    }
    if (active?.kind === 'plane' && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      const sign = (event.key === 'ArrowUp' || event.key === 'ArrowRight') ? 1 : -1;
      const step = event.shiftKey ? 0.1 : snapStep();
      pushWheelUndo();
      active.coord += sign * step;
      clearPendingImpact();
      clearServerErrors();
      syncAll({ rebuildControls: false });
    }
  });

  // --- Single Apply cuts flow (with inline impact review & error recovery)
  function showImpactReview(impact) {
    pendingImpact = impact;
    impactList.textContent = '';
    for (const entry of impact) {
      impactList.append(el('li', {
        text: `${entry.label}: face${entry.faces.length === 1 ? '' : 's'} ${entry.faces.join(', ')}`,
      }));
    }
    impactPanel.hidden = false;
    applyButton.textContent = 'Confirm & apply';
    renderStack();
    setStatus('Review the affected setup selections below, then click Confirm & apply.');
  }

  function serializeOps(ops, evalResult) {
    const resultMap = new Map(evalResult.results.map((r) => [r.id, r]));
    return ops.map((op) => {
      const res = resultMap.get(op.id);
      const summary = operationSummary(op);
      const recipe = op.kind === 'plane'
        ? { plane: op.plane, coord: Number(op.coord) || 0, mirrored: Boolean(op.mirrored) }
        : op.kind === 'bands'
          ? { plane: op.plane, count: Math.round(Number(op.count) || 2) }
          : { counts: { ...(op.counts ?? { X: 1, Y: 1, Z: 2 }) } };
      return {
        id: op.id,
        kind: op.kind,
        label: `${summary.title} (${summary.detail})`,
        planes: (res?.planes ?? []).map(({ origin, normal }) => ({ origin, normal })),
        targets: (res?.resolvedTargets ?? []).map(({ point, sourceFaceId }) => ({
          point,
          source_face_id: sourceFaceId,
        })),
        recipe,
      };
    });
  }

  function buildPayload(discardReferences) {
    cancelEdgeSnapPick({ restore: true, rebuild: false });
    // Include an active valid live draft Bands/Grid if user clicks Preview/Apply directly.
    if (draftOp) commitDraftOp();
    if (!baseMesh) return null;
    evalState = evaluateOperationStack(baseMesh, operations, focusIndexForEval());
    const invalid = evalState.results.find((r) => r.status === 'invalid');
    if (invalid) {
      selectOperation(invalid.id);
      setStatus(invalid.message);
      return null;
    }
    const cuts = serializeOps(operations, evalState);
    const bodyEdits = [];
    if (isAssembly) {
      for (const [key, stack] of parkedStacks) {
        if (!stack.cuts.length) continue;
        if (stack.invalid || stack.cuts.some((op) => !op.planes.length)) {
          selectAssemblyBody(key, null, { fitCamera: true });
          setStatus(`Review the cut stack on ${activeBodyGroup().label} before applying.`);
          return null;
        }
        bodyEdits.push({ assembly_target: { reference_instance_id: stack.reference }, operations: stack.cuts });
      }
      if (cuts.length) bodyEdits.push({ assembly_target: { reference_instance_id: activeReferenceInstanceId }, operations: cuts });
    }
    return {
      ...(isAssembly ? { body_edits: bodyEdits } : { operations: cuts }),
      discard_references: Boolean(discardReferences),
      ...(session?.sourceModelId ? { source_model_id: session.sourceModelId } : {}),
    };
  }

  function handleWorkshopServerError(error, actionLabel) {
    const detail = error?.detail;
    if (detail?.operation_id && isAssembly) {
      const owner = [...parkedStacks].find(([, stack]) => stack.cuts.some((op) => op.id === detail.operation_id));
      if (owner) selectAssemblyBody(owner[0], null, { fitCamera: true });
    }
    if (detail && typeof detail === 'object' && Array.isArray(detail.impact) && detail.impact.length) {
      showImpactReview(detail.impact);
      return;
    }
    if (
      detail && typeof detail === 'object'
      && (detail.body_id != null || detail.face_id != null || detail.ambiguous_bodies?.length || detail.ambiguous_faces?.length)
    ) {
      serverCorrespondenceError = detail.message || error.message;
      flaggedBodyIds.clear();
      flaggedFaceIds.clear();
      if (Number.isInteger(detail.body_id)) flaggedBodyIds.add(detail.body_id);
      for (const entry of detail.ambiguous_bodies ?? []) {
        if (Number.isInteger(entry?.id)) flaggedBodyIds.add(entry.id);
      }
      if (Number.isInteger(detail.face_id)) flaggedFaceIds.add(detail.face_id);
      for (const fid of detail.ambiguous_faces ?? []) {
        if (Number.isInteger(fid)) flaggedFaceIds.add(fid);
      }
      if (detail.operation_id) {
        serverErrorByOp.set(detail.operation_id, serverCorrespondenceError);
        selectOperation(detail.operation_id);
      }
      if (isAssembly) applyAssemblyBodyAppearance();
      setStatus(serverCorrespondenceError);
      return;
    }
    if (detail && typeof detail === 'object' && detail.operation_id) {
      serverErrorByOp.set(detail.operation_id, detail.message || error.message);
      selectOperation(detail.operation_id);
      setStatus(detail.message || error.message);
      return;
    }
    setStatus(`Could not ${actionLabel}: ${error.message}`);
  }

  previewButton.addEventListener('click', async () => {
    if (busy || !preview) return;
    const payload = buildPayload(false);
    if (!payload) return;
    busy = true;
    previewButton.disabled = true;
    applyButton.disabled = true;
    clearServerErrors();
    clearPendingImpact();
    setStatus(
      isAssembly
        ? 'Evaluating replicated cuts across all instances for preview…'
        : 'Evaluating cut faces in CAD for preview…',
    );
    try {
      const result = await preview(session.draftId, payload);
      if (!dialog.open) return;
      previewData = result;
      previewFaceInstanceMap = new Map();
      previewInstanceNameMap = new Map();
      previewSplitFaces = new Set(result.split_faces ?? []);
      for (const inst of result.model?.assembly?.instances ?? []) {
        previewInstanceNameMap.set(inst.id, inst.name);
      }
      for (const face of result.model?.faces ?? []) {
        if (Number.isInteger(face.instance_id)) previewFaceInstanceMap.set(face.id, face.instance_id);
      }
      previewButton.textContent = 'Refresh preview';
      if (viewer && result.model) {
        viewer.setGeometry(result.model);
        if (session.orientation) viewer.setModelOrientation(session.orientation);
        applyWorkshopVisuals();
        applyPreviewAppearance();
        viewer.fit();
      }
      if (result.blocking) {
        serverBlockingError = result.blocking;
      }
      if (Array.isArray(result.impact) && result.impact.length) {
        showImpactReview(result.impact);
      }
      const affected = result.affected_bodies?.[0];
      if (result.blocking) {
        setStatus(`Cannot apply yet: ${result.blocking}`);
      } else if (result.affected_bodies?.length > 1) {
        setStatus(`Preview ready for ${result.affected_bodies.length} distinct bodies. Apply saves their cuts in one revision.`);
      } else if (affected && affected.instance_count > 1) {
        const suffix = result.impact?.length
          ? ' Review affected setup selections below before applying.'
          : ' Inspect all copies and click Apply cuts, or adjust operations.';
        setStatus(
          `Preview ready: ${affected.name} cut across all ${formatCount(affected.instance_count)} instances (${formatCount(affected.changed_face_count)} → ${formatCount(affected.split_face_count)} faces).${suffix}`,
        );
      } else {
        setStatus(
          `Preview ready: ${formatCount(previewSplitFaces.size)} split face${previewSplitFaces.size === 1 ? '' : 's'}. Inspect the result and click Apply cuts.`,
        );
      }
      syncPlaneStatus();
    } catch (error) {
      exitPreviewMode({ restoreGeometry: true });
      handleWorkshopServerError(error, 'preview');
    } finally {
      busy = false;
      renderStack();
    }
  });

  applyButton.addEventListener('click', async () => {
    if (busy) return;
    const payload = buildPayload(Boolean(pendingImpact?.length));
    if (!payload) return;
    busy = true;
    previewButton.disabled = true;
    applyButton.disabled = true;
    clearServerErrors();
    setStatus('Evaluating stack and saving one STEP revision…');
    try {
      const response = await apply(session.draftId, payload);
      dialog.close();
      onApplied?.(response);
    } catch (error) {
      handleWorkshopServerError(error, 'apply');
    } finally {
      busy = false;
      renderStack();
    }
  });

  const close = () => { if (!busy) dialog.close(); };
  closeButton.addEventListener('click', close);
  cancelButton.addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => {
    if (layers.overflowOpen()) {
      event.preventDefault();
      layers.closeOverflowOnEscape();
      return;
    }
    if (busy || drag.active || edgeSnapPick) {
      event.preventDefault();
      if (drag.active) finishDrag(null, true);
      else if (edgeSnapPick) cancelEdgeSnapPick({ restore: true, rebuild: true });
    }
  });

  dialog.addEventListener('close', () => {
    layers.hideOverflow();
    if (hoverRaf) {
      cancelAnimationFrame(hoverRaf);
      hoverRaf = 0;
    }
    clearTimeout(wheelUndoTimer);
    lastHoverEvent = null;
    drag.active = false;
    viewer?.dispose();
    viewer = null;
    session = null;
    baseMesh = null;
    operations = [];
    nextOpNum = 1;
    selectedOpId = null;
    activeTool = 'plane';
    draftOp = null;
    pendingTargets = [];
    hoveredOpId = null;
    hoveredStudyPlane = null;
    hoveredGroupKey = null;
    edgeSnapTargets = { YZ: [], XZ: [], XY: [] };
    edgeSnapPick = false;
    edgeSnapPrevCoord = null;
    hoveredSnapTarget = null;
    activeSnapLines = null;
    evalState = null;
    serverErrorByOp.clear();
    serverCorrespondenceError = null;
    serverBlockingError = null;
    flaggedBodyIds.clear();
    flaggedFaceIds.clear();
    previewData = null;
    previewFaceInstanceMap.clear();
    previewInstanceNameMap.clear();
    previewSplitFaces.clear();
    previewButton.textContent = 'Preview';
    backToEditBtn.hidden = true;
    isAssembly = false;
    bodyGroups = [];
    parkedStacks.clear();
    bodyGroupByKey.clear();
    faceInstanceMap.clear();
    instanceGroupMap.clear();
    activeGroupKey = null;
    activeReferenceInstanceId = null;
    assemblyBar.hidden = true;
    fitBodyBtn.hidden = true;
    correspondenceAlert.hidden = true;
    correspondenceAlert.textContent = '';
    undoStack = [];
    undoBtn.disabled = true;
    clearPendingImpact();
    faceProbe.hidden = true;
    stackList.textContent = '';
    stackEmpty.hidden = false;
    rowAlert.hidden = true;
    viewport.style.cursor = '';
    setStatus('');
  });

  function toggleFaceTargetOnActiveBody(worldPoint, faceId) {
    const picked = pickRegionAtPoint(evalState?.meshAtFocus, worldPoint, faceId);
    if (!picked) return null;
    const op = focusedOp();
    const targetList = op ? op.targets : pendingTargets;
    if (op && op !== draftOp) pushUndo();
    const existingIdx = targetList.findIndex((t) => t.regionId === picked.regionId);
    if (existingIdx !== -1) {
      targetList.splice(existingIdx, 1);
    } else {
      targetList.push({
        regionId: picked.regionId,
        sourceFaceId: faceId,
        point: picked.point,
      });
    }
    clearPendingImpact();
    clearServerErrors();
    syncAll({ rebuildControls: false });
    return { count: targetList.length, label: op ? operationSummary(op).title : 'Next plane cut' };
  }

  async function open(context) {
    if (dialog.open) return;
    title.textContent = 'Face workshop';
    session = context;
    setPrimerOpen(Boolean(context.guided));
    previousCuts.hidden = !context.previousCuts;
    previousCuts.replaceChildren(...(context.previousCuts ? [context.previousCuts] : []));
    runName.textContent = context.name ?? '';
    operations = [];
    nextOpNum = 1;
    selectedOpId = null;
    activeTool = 'plane';
    draftOp = null;
    pendingTargets = [];
    hoveredOpId = null;
    hoveredStudyPlane = null;
    hoveredGroupKey = null;
    evalState = null;
    serverErrorByOp.clear();
    serverCorrespondenceError = null;
    serverBlockingError = null;
    flaggedBodyIds.clear();
    flaggedFaceIds.clear();
    previewData = null;
    previewFaceInstanceMap.clear();
    previewInstanceNameMap.clear();
    previewSplitFaces.clear();
    previewButton.textContent = 'Preview';
    backToEditBtn.hidden = true;
    undoStack = [];
    undoBtn.disabled = true;
    clearPendingImpact();
    faceProbe.hidden = true;
    Object.assign(visuals, {
      planeYZ: true,
      planeXZ: true,
      planeXY: true,
      cutPlanes: true,
      cutLines: true,
      faceHighlights: true,
      outlines: true,
      faceProbe: true,
    });

    isAssembly = Boolean(context.model?.assembly?.instances?.length);
    bodyGroups = isAssembly
      ? assemblyBodyGroups(context.model).map((group, index) => ({
          ...group,
          color: CONNECTION_GROUP_COLORS[index % CONNECTION_GROUP_COLORS.length],
        }))
      : [];
    layers.reset({ expanded: bodyGroups.map((group) => group.key) });
    bodyGroupByKey = new Map(bodyGroups.map((g) => [g.key, g]));
    faceInstanceMap = new Map();
    instanceGroupMap = new Map();
    activeGroupKey = null;
    activeReferenceInstanceId = null;

    if (isAssembly) {
      for (const face of context.model.faces ?? []) {
        if (Number.isInteger(face.instance_id)) faceInstanceMap.set(face.id, face.instance_id);
      }
      for (const group of bodyGroups) {
        for (const iid of group.instanceIds) instanceGroupMap.set(iid, group);
      }
      const firstGroup = bodyGroups[0] ?? null;
      if (firstGroup) {
        selectAssemblyBody(firstGroup.key, firstGroup.instanceIds[0], { fitCamera: false });
        setStatus(
          'Switch bodies to build their cut stacks. Preview shows all cuts together. Apply saves one revision.',
        );
      }
    } else {
      baseMesh = buildBaseMesh(context.model, context.orientation ?? null);
      edgeSnapTargets = extractEdgeSnapTargets(
        context.model,
        context.orientation ?? null,
        context.referenceEdges ?? null,
      );
      edgeSnapPick = false;
      edgeSnapPrevCoord = null;
      hoveredSnapTarget = null;
      activeSnapLines = null;
      if (Array.isArray(context.savedOperations) && context.savedOperations.length) {
        operations = hydrateWorkshopOperations(
          context.savedOperations,
          baseMesh,
          context.orientation ?? null,
        );
        const maxNum = operations.reduce((max, op) => {
          const m = /^op-(\d+)$/.exec(op.id);
          return m ? Math.max(max, Number(m[1])) : max;
        }, operations.length);
        nextOpNum = maxNum + 1;
        if (operations.length) {
          selectedOpId = operations[0].id;
          activeTool = operations[0].kind;
        }
        setStatus(
          `Editing ${formatCount(operations.length)} existing cut${operations.length === 1 ? '' : 's'} on parent STEP. Adjust, snap to edge, or reorder; Preview or Apply cuts saves a clean new revision.`,
        );
      } else {
        setStatus('Drag a colored study plane to drop a cut, or choose Bands / Grid above.');
      }
    }

    renderAssemblyBar();
    dialog.showModal();
    const { createUnifiedViewer } = await import('../viewer/unified-viewer.js');
    if (!dialog.open) return;
    viewer = createUnifiedViewer(viewport, {
      axisHost: axisDock,
      onFacePick(faceId, { button, position }) {
        if (busy || previewData || drag.active || edgeSnapPick || button !== 0) return;
        const worldPoint = sourceToStudyPoint(position, session.orientation);

        if (isAssembly) {
          const clickedInst = faceInstanceMap.get(faceId);
          const clickedGroup = clickedInst != null ? instanceGroupMap.get(clickedInst) : null;
          if (!clickedGroup) return;

          if (clickedInst !== activeReferenceInstanceId) {
            if (selectAssemblyBody(clickedGroup.key, clickedInst, { fitCamera: false })) {
              const res = toggleFaceTargetOnActiveBody(worldPoint, faceId);
              const countNote = clickedGroup.instanceIds.length > 1
                ? ` · applies to all ${formatCount(clickedGroup.instanceIds.length)} instances`
                : '';
              setStatus(
                res?.count
                  ? `Editing ${clickedGroup.label} from Body #${clickedInst}${countNote} · scoped Face #${faceId}.`
                  : `Editing ${clickedGroup.label} from Body #${clickedInst}${countNote}.`,
              );
              return;
            }
            return;
          }
        }

        const res = toggleFaceTargetOnActiveBody(worldPoint, faceId);
        if (!res) return;
        const active = activeBodyGroup();
        const repNote = isAssembly && active && active.instanceIds.length > 1
          ? ` (applies to all ${formatCount(active.instanceIds.length)} ${active.label} instances)`
          : '';
        setStatus(res.count
          ? `Scoped ${res.label} to ${res.count} face${res.count === 1 ? '' : 's'} at this step${repNote}.`
          : `${res.label} now cuts all crossed faces${repNote}.`);
      },
      onFaceHover(faceId) {
        if (!visuals.faceProbe || faceId == null || drag.active) {
          faceProbe.hidden = true;
          return;
        }
        faceProbe.hidden = false;
        if (previewData) {
          const isNew = previewSplitFaces.has(faceId);
          const suffix = isNew ? ' · new split face' : '';
          if (isAssembly) {
            const instId = previewFaceInstanceMap.get(faceId);
            const name = instId != null ? previewInstanceNameMap.get(instId) : null;
            faceProbe.textContent = name
              ? `Face #${faceId} · ${name} #${instId}${suffix}`
              : `Face #${faceId}${suffix}`;
          } else {
            faceProbe.textContent = `Face #${faceId}${suffix}`;
          }
          return;
        }
        if (isAssembly) {
          const instId = faceInstanceMap.get(faceId);
          const group = instId != null ? instanceGroupMap.get(instId) : null;
          faceProbe.textContent = group
            ? `Face #${faceId} · ${group.label} #${instId}`
            : `Face #${faceId}`;
        } else {
          faceProbe.textContent = `Face #${faceId}`;
        }
      },
    });
    viewer.setGeometry(context.model);
    if (context.orientation) viewer.setModelOrientation(context.orientation);
    viewer.fit(isAssembly ? baseMesh?.bounds : undefined);
    applyWorkshopVisuals();
    if (isAssembly) applyAssemblyBodyAppearance();
    syncAll({ rebuildControls: true });
  }

  return { open };
}
