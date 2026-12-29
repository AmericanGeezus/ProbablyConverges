import { glossaryButton } from './glossary-controls.js';
import { formatCount, formatNumber } from '../number-format.js';
// Side-by-side Compare mode controller: dual linked UnifiedViewer panes
// reusing the workspace's existing floating scale legend, axis gizmo,
// overlay legend, and bottom appearance/camera bar without duplicating controls.

import { createUnifiedViewer } from '../viewer/unified-viewer.js';
import { createResultProbesController } from './result-probes.js';
import {
  createStudyAnnotationsDrawer,
  viewerAnnotationItemsForGeometry,
} from './study-annotations.js';
import { createProbeFieldSampler } from './probe-field-samples.js';
import { effectiveLabelFieldIds, fieldIndex, labelToggleState, probeDisplayName } from './result-probe-records.js';
import {
  buildCompareProbeRows,
  canonicalRunPairKey,
  comparePairDisplayName,
  nextComparePairId,
  normalizeCompareProbePairs,
  pairProbeIdsForRoles,
} from './compare-probe-pairs.js';
import { createCompareProbePairCard } from './compare-probe-pair-card.js';
import { api, normalizeFieldMeta, normalizeRunReceipt } from './api.js';
import { el, icon } from './dom.js';
import { createTriangleBudgetForm } from './triangle-budget.js';
import { decodeExteriorField } from './result-field.js';
import {
  completedStudyRuns,
  resolveComparePair,
  sharedCompareFields,
  unifiedCompareRange,
  buildCompareMetrics,
  buildSetupDiff,
  buildContactPairComparison,
} from './compare-model.js';

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function layerFrameForRun(receipt, bounds) {
  const assignments = Object.values(receipt?.physical?.assembly_assignments ?? {});
  if (assignments.length) {
    return assignments.flatMap((assignment) => {
      const layer = assignment?.layer_orientation;
      if (!layer || !Array.isArray(layer.build_direction) || layer.build_direction.length !== 3) return [];
      if (!(Math.hypot(...layer.build_direction) > 1e-9)) return [];
      if (!Array.isArray(layer.bed_point) || layer.bed_point.length !== 3 || !layer.bed_point.every(Number.isFinite)) return [];
      return [{ faceId: layer.face, direction: layer.build_direction, point: layer.bed_point }];
    });
  }
  const lo = receipt?.physical?.layer_orientation;
  if (!lo || !Array.isArray(lo.build_direction) || lo.build_direction.length !== 3) return [];
  const norm = Math.hypot(...lo.build_direction);
  if (!(norm > 1e-9)) return [];
  let point = Array.isArray(lo.bed_point) && lo.bed_point.length === 3 && lo.bed_point.every(Number.isFinite)
    ? lo.bed_point
    : null;
  if (!point && Array.isArray(bounds) && bounds.length === 6) {
    point = [
      (bounds[0] + bounds[3]) / 2,
      (bounds[1] + bounds[4]) / 2,
      (bounds[2] + bounds[5]) / 2,
    ];
  }
  if (!point) return [];
  return [{ direction: lo.build_direction, point }];
}

const DRAWER_META = {
  compareScopeDrawer: {
    title: 'Exterior triangle budget',
    subtitle: 'One display budget for both complete exteriors.',
  },
  compareProbesDrawer: {
    title: 'Point probes',
    subtitle: 'Pair corresponding locations and inspect each pane’s readings.',
  },
  compareAnnotationsDrawer: {
    title: 'Annotations',
    subtitle: 'Study-level callouts anchored per geometry across Baseline and Variant.',
  },
  compareAppearanceDrawer: {
    title: 'Appearance',
    subtitle: 'Visual styling for both panes, probes, and overlays.',
  },
  compareSummaryDrawer: {
    title: 'Comparison summary',
    subtitle: 'Baseline vs. Variant findings and shared references.',
  },
  compareSetupDrawer: {
    title: 'Setup differences',
    subtitle: 'Inputs that differ between Baseline and Variant.',
  },
};

export function createCompareController({
  stageEl,
  drawerEl,
  railEl,
  axisHost,
  getStudy,
  getPalette,
  getAppearance,
  getExaggeration,
  getOverlays,
  onBaselineUpdated,
  onStateChange,
  onToast,
  onPersistRunProbes = null,
  onBeforeLoadRunProbes = null,
  studyAnnotations = null,
}) {
  const baselineHost = stageEl.querySelector('#compareBaselineViewport');
  const variantHost = stageEl.querySelector('#compareVariantViewport');
  const baselineSelect = stageEl.querySelector('#compareBaselineSelect');
  const variantSelect = stageEl.querySelector('#compareVariantSelect');
  const pinBaselineBtn = stageEl.querySelector('#comparePinBaseline');
  const swapBtn = stageEl.querySelector('#compareSwapBtn');
  const linkCameraToggle = stageEl.querySelector('#compareLinkCamera');
  const baselineStatusEl = stageEl.querySelector('#compareBaselineStatus');
  const variantStatusEl = stageEl.querySelector('#compareVariantStatus');

  const drawerTitleEl = drawerEl.querySelector('#compareDrawerTitle');
  const drawerSubtitleEl = drawerEl.querySelector('#compareDrawerSubtitle');
  const summaryDrawerEl = drawerEl.querySelector('#compareSummaryDrawer');
  const setupDrawerEl = drawerEl.querySelector('#compareSetupDrawer');
  const scopeDrawerEl = drawerEl.querySelector('#compareScopeDrawer');
  const probesDrawerEl = drawerEl.querySelector('#compareProbesDrawer');
  const annotationsDrawerEl = drawerEl.querySelector('#compareAnnotationsDrawer');
  const appearanceDrawerEl = drawerEl.querySelector('#compareAppearanceDrawer');
  const probesToolbarEl = drawerEl.querySelector('#compareProbesToolbar');
  const probesEmptyEl = drawerEl.querySelector('#compareProbesEmpty');
  const baselineProbePanel = drawerEl.querySelector('#compareBaselineProbePanel');
  const variantProbePanel = drawerEl.querySelector('#compareVariantProbePanel');
  const probePairsHost = drawerEl.querySelector('#compareProbePairs');

  let active = false;
  let baselineViewer = null;
  let variantViewer = null;
  let loadToken = 0;
  let abortController = null;

  let studyId = null;
  let baselineId = null;
  let variantId = null;
  let activeFieldId = null;
  let linkedCamera = true;
  let fieldFilters = {};
  let rangeOverrides = {};
  let activeDrawer = 'compareSummaryDrawer';
  let drawerOpen = true;
  let fieldLoading = false;
  let comparisonBudget = null;

  /** @type {{id: string, receipt: any, summary: any, fields: any[], budget: any, geometry: any, exterior: any}|null} */
  let baselineData = null;
  /** @type {{id: string, receipt: any, summary: any, fields: any[], budget: any, geometry: any, exterior: any}|null} */
  let variantData = null;
  let sharedFieldsInfo = { shared: [], onlyBaseline: [], onlyVariant: [] };
  let probePairs = [];
  let loadedPairKey = null;
  let pendingPlacement = null; // { pairId, sourceRole, sourceProbeId }
  let pairUpdateDepth = 0;
  let pairCardFrame = 0;
  const pendingPairSaves = new Map();

  const probeFieldSampler = createProbeFieldSampler({
    api,
    getViewer: (runId) => (runId === baselineId ? baselineViewer : variantViewer),
  });
  function probeFieldRequest() {
    return comparisonBudget
      ? { maxTriangles: comparisonBudget.triangleBudget, unlimited: comparisonBudget.unlimitedBudget }
      : {};
  }
  function sampleProbeField(runId, payload) {
    return probeFieldSampler.sample({ runId, ...payload, request: probeFieldRequest() });
  }

  function allUsedProbeColors() {
    return [
      ...baselineProbes.getProbes().map((probe) => probe.color),
      ...variantProbes.getProbes().map((probe) => probe.color),
      ...probePairs.map((pair) => pair.color),
    ];
  }

  // One shared Results probe controller per pane. Cards, drag state, menus and
  // persisted records remain owned by that pane's run, never by linked cameras.
  const baselineProbes = createResultProbesController(baselineHost, {
    idPrefix: 'compareBaseline',
    cardHost: baselineProbePanel,
    floatingCard: false,
    sectionLabel: 'Baseline',
    roleBadge: 'baseline',
    showHeaderControls: false,
    showEmptyState: false,
    showShortcutHint: false,
    hidePairedProbes: true,
    getUsedColors: allUsedProbeColors,
    storageKey: 'pc-result-probes-card.compare-baseline',
    allowSweeps: false,
    onSyncProbes: (probes) => baselineViewer?.setResultProbes(probes),
    onSetLabelVisibility: (visible) => {
      baselineViewer?.setResultProbeLabelsVisible?.(visible);
      schedulePairCardRender();
    },
    onSetOverlayVisibility: (visible) => {
      baselineViewer?.setResultProbeOverlaysVisible?.(Boolean(getAppearance?.().result_probes) && visible);
      schedulePairCardRender();
    },
    labelStorageKey: 'pc-result-probe-labels.compare-baseline',
    getAvailableFields: () => baselineData?.fields ?? [],
    onSampleField: (payload) => sampleProbeField(baselineId, payload),
    onProbeClick: (payload) => handleProbeClick('baseline', payload),
    onStartPair: (probe) => handleProbeClick('baseline', { probe, side: 'end' }),
    onProbeChange: (payload) => handleProbeChange('baseline', payload),
    onCreateAnnotation: (kind, hit) => {
      const geomId = baselineData?.receipt?.geometry_id ?? null;
      if (!geomId || !baselineViewer || !studyAnnotations) return;
      if (kind === 'edge' && hit?.faceId != null) {
        const started = baselineViewer.startAnnotationEdgePick(hit.faceId, {
          onPick: (anchor) => studyAnnotations.createFromAnchor('edge', anchor, geomId),
        });
        if (started) {
          onToast?.(`Pick a highlighted edge on Baseline Face #${hit.faceId} (Esc to cancel).`);
          return;
        }
      }
      const anchor = baselineViewer.resolveAnnotationSnap(kind, hit);
      studyAnnotations.createFromAnchor(kind, anchor, geomId);
    },
    onPersistProbes: (records) => {
      if (!active || baselineData?.id !== baselineId) return;
      baselineData.receipt.probes = records;
      onPersistRunProbes?.(baselineId, records);
    },
  });
  const variantProbes = createResultProbesController(variantHost, {
    idPrefix: 'compareVariant',
    cardHost: variantProbePanel,
    floatingCard: false,
    sectionLabel: 'Variant',
    roleBadge: 'variant',
    showHeaderControls: false,
    showEmptyState: false,
    showShortcutHint: false,
    hidePairedProbes: true,
    getUsedColors: allUsedProbeColors,
    storageKey: 'pc-result-probes-card.compare-variant',
    allowSweeps: false,
    onSyncProbes: (probes) => variantViewer?.setResultProbes(probes),
    onSetLabelVisibility: (visible) => {
      variantViewer?.setResultProbeLabelsVisible?.(visible);
      schedulePairCardRender();
    },
    onSetOverlayVisibility: (visible) => {
      variantViewer?.setResultProbeOverlaysVisible?.(Boolean(getAppearance?.().result_probes) && visible);
      schedulePairCardRender();
    },
    labelStorageKey: 'pc-result-probe-labels.compare-variant',
    getAvailableFields: () => variantData?.fields ?? [],
    onSampleField: (payload) => sampleProbeField(variantId, payload),
    onProbeClick: (payload) => handleProbeClick('variant', payload),
    onStartPair: (probe) => handleProbeClick('variant', { probe, side: 'end' }),
    onProbeChange: (payload) => handleProbeChange('variant', payload),
    onCreateAnnotation: (kind, hit) => {
      const geomId = variantData?.receipt?.geometry_id ?? null;
      if (!geomId || !variantViewer || !studyAnnotations) return;
      if (kind === 'edge' && hit?.faceId != null) {
        const started = variantViewer.startAnnotationEdgePick(hit.faceId, {
          onPick: (anchor) => studyAnnotations.createFromAnchor('edge', anchor, geomId),
        });
        if (started) {
          onToast?.(`Pick a highlighted edge on Variant Face #${hit.faceId} (Esc to cancel).`);
          return;
        }
      }
      const anchor = variantViewer.resolveAnnotationSnap(kind, hit);
      studyAnnotations.createFromAnchor(kind, anchor, geomId);
    },
    onPersistProbes: (records) => {
      if (!active || variantData?.id !== variantId) return;
      variantData.receipt.probes = records;
      onPersistRunProbes?.(variantId, records);
    },
  });
  const probePanes = [
    { probes: baselineProbes, data: () => baselineData, viewer: () => baselineViewer,
      fieldMeta: () => baselineData?.fields?.find((f) => f.id === activeFieldId) ?? null },
    { probes: variantProbes, data: () => variantData, viewer: () => variantViewer,
      fieldMeta: () => variantData?.fields?.find((f) => f.id === activeFieldId) ?? null },
  ];

  let pendingAnnotationAssign = null; // { id, side, kind } | null
  let annotationAssignKeyHandler = null;

  function cancelAnnotationAssign() {
    baselineViewer?.cancelAnnotationEdgePick?.();
    variantViewer?.cancelAnnotationEdgePick?.();
    if (!pendingAnnotationAssign) return;
    pendingAnnotationAssign = null;
    baselineViewer?.setResultProbePlacement?.(null);
    variantViewer?.setResultProbePlacement?.(null);
    if (annotationAssignKeyHandler) {
      window.removeEventListener('keydown', annotationAssignKeyHandler, true);
      annotationAssignKeyHandler = null;
    }
    syncStudyAnnotations();
  }

  function startAnnotationAssign(id, side, kind = 'bore') {
    cancelAnnotationAssign();
    const targetViewer = side === 'variant' ? variantViewer : baselineViewer;
    const geomId = side === 'variant'
      ? (variantData?.receipt?.geometry_id ?? null)
      : (baselineData?.receipt?.geometry_id ?? null);
    if (!targetViewer || !geomId || !studyAnnotations) return;
    pendingAnnotationAssign = { id, side, kind };
    annotationAssignKeyHandler = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancelAnnotationAssign();
    };
    window.addEventListener('keydown', annotationAssignKeyHandler, true);
    targetViewer.setResultProbePlacement(({ hit } = {}) => {
      if (!hit) return;
      if (kind === 'edge' && hit.faceId != null) {
        targetViewer.setResultProbePlacement(null);
        const started = targetViewer.startAnnotationEdgePick(hit.faceId, {
          onPick: (anchor) => {
            cancelAnnotationAssign();
            studyAnnotations.assignAnchor(id, geomId, anchor);
          },
          onCancel: () => cancelAnnotationAssign(),
        });
        if (started) {
          onToast?.(`Pick a highlighted edge on Face #${hit.faceId} (Esc to cancel).`);
          return;
        }
      }
      const anchor = targetViewer.resolveAnnotationSnap(kind, hit);
      cancelAnnotationAssign();
      studyAnnotations.assignAnchor(id, geomId, anchor);
    });
    onToast?.(kind === 'edge'
      ? `Click a face on the ${side === 'variant' ? 'Variant' : 'Baseline'} model to highlight its edges (Esc to cancel).`
      : `Click a ${kind} on the ${side === 'variant' ? 'Variant' : 'Baseline'} model to place annotation (Esc to cancel).`);
    syncStudyAnnotations();
  }

  const compareAnnotationsDrawer = annotationsDrawerEl
    ? createStudyAnnotationsDrawer(annotationsDrawerEl, {
      mode: 'compare',
      onToggleAllVisible: (next) => studyAnnotations?.setVisible(next),
      onToggleAllDescriptions: (next) => studyAnnotations?.setAllDescriptionsVisible(next),
      onUpdate: (id, patch) => studyAnnotations?.update(id, patch),
      onDelete: (id) => {
        if (pendingAnnotationAssign?.id === id) cancelAnnotationAssign();
        studyAnnotations?.remove(id);
      },
      onClearAll: () => {
        cancelAnnotationAssign();
        studyAnnotations?.clearAll();
      },
      onStartAssign: (id, side, kind) => startAnnotationAssign(id, side, kind),
      onCancelAssign: () => cancelAnnotationAssign(),
    })
    : null;

  function syncStudyAnnotations() {
    if (!studyAnnotations) return;
    const list = studyAnnotations.getAnnotations();
    const visible = studyAnnotations.getVisible();
    const baseGeomId = baselineData?.receipt?.geometry_id ?? null;
    const varGeomId = variantData?.receipt?.geometry_id ?? null;
    baselineViewer?.setStudyAnnotations?.(viewerAnnotationItemsForGeometry(list, baseGeomId));
    baselineViewer?.setStudyAnnotationsVisible?.(visible);
    variantViewer?.setStudyAnnotations?.(viewerAnnotationItemsForGeometry(list, varGeomId));
    variantViewer?.setStudyAnnotationsVisible?.(visible);
    compareAnnotationsDrawer?.render({
      annotations: list,
      visible,
      baselineGeometryId: baseGeomId,
      variantGeometryId: varGeomId,
      pendingAssign: pendingAnnotationAssign,
    });
  }

  const compareOverlayToggleBtn = el('button', {
    type: 'button',
    class: 'result-probe-ghost-btn result-probes-overlay-toggle',
    onclick: () => {
      const next = !(baselineProbes.getOverlayVisibility() || variantProbes.getOverlayVisibility());
      baselineProbes.setOverlayVisibility(next);
      variantProbes.setOverlayVisibility(next);
      renderProbesDrawerChrome();
      scheduleCompareStateChange();
    },
  });
  const compareLabelToggleBtn = el('button', {
    type: 'button',
    class: 'result-probe-ghost-btn result-probes-label-toggle',
    onclick: () => {
      const next = !(baselineProbes.getLabelVisibility() || variantProbes.getLabelVisibility());
      baselineProbes.setLabelVisibility(next);
      variantProbes.setLabelVisibility(next);
      renderPairCards();
    },
  });
  const compareScaleNote = el('p', { class: 'hint result-probes-scale', hidden: '' });
  const comparePairingTip = el('p', {
    class: 'compare-probes-tip',
    text: 'Click a probe’s colored dot or Pair button to match it with a location on the other run.',
    hidden: '',
  });
  probesToolbarEl?.append(
    el('div', { class: 'result-probes-head' }, [
      el('div', { class: 'result-probes-toolbar-left' }, [compareOverlayToggleBtn, compareLabelToggleBtn]),
    ]),
    compareScaleNote,
    comparePairingTip,
  );
  probesEmptyEl?.append(
    el('div', { class: 'probe-drawer-empty-icon', 'aria-hidden': 'true' }, [icon('probe', { size: 20 })]),
    el('strong', { class: 'probe-drawer-empty-title', text: 'No probes placed yet' }),
    el('p', {
      class: 'probe-drawer-empty-body',
      text: 'Right-click any point on either model to pin a point probe. Click a probe’s colored dot or its Pair button to match locations across runs.',
    }),
    el('p', {
      class: 'probe-drawer-empty-tip',
      text: 'Drag dots to reposition · Alt-drag to unlink endpoints · Hold X, Y, or Z to lock an axis.',
    }),
  );

  const pairCard = createCompareProbePairCard(probePairsHost, {
    idPrefix: 'compare',
    onUnpair: (pair) => unpairProbes(pair),
    onRenamePair: (pair, name) => renameComparePair(pair, name),
    onChangeColor: (pair, color) => recolorComparePair(pair, color),
    onAddField: (pair, fieldId) => addComparePairField(pair, fieldId),
    onRemoveField: (pair, fieldId) => removeComparePairField(pair, fieldId),
    onToggleLabelField: (pair, fieldId) => toggleComparePairLabelField(pair, fieldId),
  });
  const placementBanners = {
    baseline: el('div', { class: 'compare-probe-placement-banner', hidden: '' }),
    variant: el('div', { class: 'compare-probe-placement-banner', hidden: '' }),
  };
  for (const [role, banner] of Object.entries(placementBanners)) {
    banner.append(
      el('strong', { class: 'compare-probe-placement-title' }),
      el('span', { class: 'compare-probe-placement-hint', text: 'Click the matching location · Esc to cancel' }),
      el('button', { type: 'button', class: 'tool-btn', text: 'Cancel' }),
    );
    banner.querySelector('button').addEventListener('click', cancelPlacement);
    (role === 'baseline' ? baselineHost : variantHost).append(banner);
  }
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !pendingPlacement) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    cancelPlacement();
  }, true);

  function rolePane(role) {
    return role === 'baseline'
      ? { role, probes: baselineProbes, viewer: baselineViewer, data: baselineData, runId: baselineId, placementBanner: placementBanners.baseline }
      : { role, probes: variantProbes, viewer: variantViewer, data: variantData, runId: variantId, placementBanner: placementBanners.variant };
  }

  function syncPaneProbes(pane, { pushProbes = true } = {}) {
    const viewer = pane.viewer();
    if (!viewer) return;
    const data = pane.data();
    const ready = Boolean(data?.geometry?.vectors);
    viewer.setResultContextPick(ready ? (payload) => pane.probes.openContextMenu(payload) : null);
    viewer.setResultProbeDrag(ready ? (event) => pane.probes.handleDrag(event) : null);
    viewer.setResultSweepHover(ready ? (hit) => pane.probes.handleSweepHover(hit) : null);
    pane.probes.setActiveField(pane.fieldMeta());
    pane.probes.setExaggeration(ready ? (getExaggeration?.() ?? 0) : 0);
    if (pushProbes) {
      if (ready) pane.probes.refreshViewer();
      else viewer.setResultProbes([]);
    }
  }

  function clearPaneForReload(pane) {
    pairUpdateDepth += 1;
    try { pane.probes.clear(); }
    finally { pairUpdateDepth -= 1; }
  }

  function clearPaneProbes() {
    // Loading/budget teardown is not a user unpair. Keep pair records while
    // controllers temporarily drop their visible probes.
    for (const pane of probePanes) {
      clearPaneForReload(pane);
      const viewer = pane.viewer();
      viewer?.setResultProbes([]);
      viewer?.setResultContextPick(null);
      viewer?.setResultProbeDrag(null);
      viewer?.setResultSweepHover(null);
      viewer?.setResultProbePlacement?.(null);
    }
    cancelPlacement();
  }

  function findPairForProbe(role, probeId) {
    return probePairs.find((pair) => {
      const ids = pairProbeIdsForRoles(pair, baselineId);
      return (role === 'baseline' ? ids.baselineProbeId : ids.variantProbeId) === probeId;
    }) ?? null;
  }

  function availableCompareFields() {
    const seen = new Set();
    const out = [];
    for (const field of [...(baselineData?.fields ?? []), ...(variantData?.fields ?? [])]) {
      if (!field?.id || seen.has(field.id)) continue;
      seen.add(field.id);
      out.push({ id: field.id, label: field.label || field.id, unit: field.unit || '' });
    }
    return out;
  }

  function renderProbesDrawerChrome() {
    const anyProbes = hasProbes();
    const anyVisibleOverlay = baselineProbes.getOverlayVisibility() || variantProbes.getOverlayVisibility();
    const anyLabels = baselineProbes.getLabelVisibility() || variantProbes.getLabelVisibility();
    if (probesToolbarEl) probesToolbarEl.hidden = !anyProbes;
    if (probesEmptyEl) probesEmptyEl.hidden = anyProbes;
    compareOverlayToggleBtn.replaceChildren(
      icon(anyVisibleOverlay ? 'eye' : 'eye-off', { size: 13 }),
      el('span', { class: 'result-probes-overlay-state', text: anyVisibleOverlay ? 'Shown' : 'Hidden' }),
    );
    compareOverlayToggleBtn.setAttribute('aria-pressed', String(anyVisibleOverlay));
    compareOverlayToggleBtn.setAttribute('aria-label', anyVisibleOverlay
      ? 'Hide probe overlays in both viewports'
      : 'Show probe overlays in both viewports');
    compareOverlayToggleBtn.title = anyVisibleOverlay
      ? 'Probe overlays shown — click to hide in both panes'
      : 'Probe overlays hidden — click to show in both panes';
    const lblState = labelToggleState(anyLabels);
    compareLabelToggleBtn.replaceChildren(
      icon(lblState.icon, { size: 13 }),
      el('span', { class: 'result-probes-label-state', text: lblState.text }),
    );
    compareLabelToggleBtn.setAttribute('aria-pressed', String(anyLabels));
    compareLabelToggleBtn.title = lblState.title;
    const exag = Number(getExaggeration?.() ?? 1);
    const showScale = anyProbes && Number.isFinite(exag) && Math.abs(exag - 1) > 0.01;
    compareScaleNote.hidden = !showScale;
    if (showScale) {
      compareScaleNote.textContent = `Bridges shown at ${formatNumber(exag, 2)}× · values are true 1× movement.`;
    }
    comparePairingTip.hidden = !anyProbes || probePairs.length > 0 || Boolean(pendingPlacement);
  }

  function renderPairCards() {
    const rows = buildCompareProbeRows({
      pairs: probePairs,
      baselineRunId: baselineId,
      baselineProbes: baselineProbes.getVisibleProbes(),
      variantProbes: variantProbes.getVisibleProbes(),
      baselineFields: baselineData?.fields ?? [],
      variantFields: variantData?.fields ?? [],
    });
    const pendingPairId = pendingPlacement?.pairId ?? null;
    const labelsVisible = baselineProbes.getLabelVisibility() || variantProbes.getLabelVisibility();
    pairCard.render(rows, {
      pendingPairId,
      availableFields: availableCompareFields(),
      labelsVisible,
      usedColors: allUsedProbeColors(),
    });
    renderProbesDrawerChrome();
  }

  function schedulePairCardRender() {
    if (pairCardFrame) return;
    pairCardFrame = requestAnimationFrame(() => {
      pairCardFrame = 0;
      renderPairCards();
    });
  }

  let stateChangeFrame = 0;
  function scheduleCompareStateChange() {
    if (stateChangeFrame) return;
    stateChangeFrame = requestAnimationFrame(() => {
      stateChangeFrame = 0;
      onStateChange?.();
    });
  }

  function queuePairSave() {
    if (!baselineId || !variantId) return Promise.resolve();
    const baseline = baselineId;
    const variant = variantId;
    const key = canonicalRunPairKey(baseline, variant);
    const records = JSON.parse(JSON.stringify(probePairs));
    const save = (pendingPairSaves.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(() => api.saveCompareProbePairs(baseline, variant, records));
    pendingPairSaves.set(key, save);
    void save.catch((error) => onToast?.(`Could not save point pairs: ${error.message}`)).finally(() => {
      if (pendingPairSaves.get(key) === save) pendingPairSaves.delete(key);
    });
    return save;
  }

  async function waitForPairSave(key) {
    while (pendingPairSaves.has(key)) await pendingPairSaves.get(key).catch(() => {});
  }

  function applyPairMeta(pair) {
    const ids = pairProbeIdsForRoles(pair, baselineId);
    pairUpdateDepth += 1;
    try {
      const meta = {
        pairId: pair.id,
        color: pair.color,
        name: comparePairDisplayName(pair),
        labelFieldIds: pair.label_field_ids ?? null,
      };
      baselineProbes.setProbePairMeta(ids.baselineProbeId, meta);
      variantProbes.setProbePairMeta(ids.variantProbeId, meta);
    } finally {
      pairUpdateDepth -= 1;
    }
  }

  function syncPairFieldSelections(pair) {
    const ids = pairProbeIdsForRoles(pair, baselineId);
    // Field refreshes are asynchronous and each controller guards its own
    // stale samples. Do not suppress user edits across that network work.
    Promise.all([
      baselineProbes.updateProbeFields(ids.baselineProbeId, pair.field_ids),
      variantProbes.updateProbeFields(ids.variantProbeId, pair.field_ids),
    ]).catch(() => {}).finally(schedulePairCardRender);
  }

  function syncPairLabelSelections(pair) {
    const ids = pairProbeIdsForRoles(pair, baselineId);
    const fieldIds = pair.label_field_ids ?? null;
    Promise.all([
      baselineProbes.setProbeLabelFields(ids.baselineProbeId, fieldIds),
      variantProbes.setProbeLabelFields(ids.variantProbeId, fieldIds),
    ]).catch(() => {}).finally(schedulePairCardRender);
  }

  async function loadPairings(token, signal) {
    const key = canonicalRunPairKey(baselineId, variantId);
    await waitForPairSave(key);
    if (token !== loadToken || !active) return false;
    let payload;
    try {
      payload = await api.compareProbePairs(baselineId, variantId, { signal });
    } catch (error) {
      if (error?.name === 'AbortError' || token !== loadToken || !active) return false;
      onToast?.(`Could not load point pairs: ${error.message}`);
      return false;
    }
    if (token !== loadToken || !active) return false;
    probePairs = normalizeCompareProbePairs(payload?.pairs, baselineId, variantId);
    const baselineIds = new Set(baselineProbes.getVisibleProbes().map((probe) => probe.probeId));
    const variantIds = new Set(variantProbes.getVisibleProbes().map((probe) => probe.probeId));
    const valid = probePairs.filter((pair) => {
      const ids = pairProbeIdsForRoles(pair, baselineId);
      return baselineIds.has(ids.baselineProbeId) && variantIds.has(ids.variantProbeId);
    });
    if (valid.length !== probePairs.length) {
      probePairs = valid;
      void queuePairSave();
    }
    for (const pair of probePairs) {
      if (pair.label_field_ids != null) {
        const labels = pair.label_field_ids.filter((fieldId) => pair.field_ids.includes(fieldId));
        if (labels.length !== pair.label_field_ids.length) {
          pair.label_field_ids = labels;
          void queuePairSave();
        }
      }
      applyPairMeta(pair);
      syncPairFieldSelections(pair);
      syncPairLabelSelections(pair);
    }
    renderPairCards();
    scheduleCompareStateChange();
    return true;
  }

  function cancelPlacement() {
    if (!pendingPlacement) return;
    const target = rolePane(pendingPlacement.sourceRole === 'baseline' ? 'variant' : 'baseline');
    pendingPlacement = null;
    target.viewer?.setResultProbePlacement?.(null);
    target.placementBanner.hidden = true;
    renderPairCards();
  }

  function completePlacement(targetRole, hit) {
    if (!pendingPlacement || !hit) return;
    const pending = pendingPlacement;
    const source = rolePane(pending.sourceRole);
    const target = rolePane(targetRole);
    const sourceProbe = source.probes.getProbe(pending.sourceProbeId);
    if (!sourceProbe) return cancelPlacement();
    const existing = pending.existingPair ?? null;
    const ids = existing ? pairProbeIdsForRoles(existing, baselineId) : null;
    const targetProbeId = existing
      ? (targetRole === 'baseline' ? ids.baselineProbeId : ids.variantProbeId)
      : null;
    const targetProbe = existing
      ? target.probes.repositionProbe(targetProbeId, hit)
      : target.probes.addProbeAtHit(hit, {
        color: pending.color,
        fieldIds: sourceProbe.fields?.map((field) => field.field_id) ?? [],
        pairId: pending.pairId,
      });
    if (!targetProbe) {
      onToast?.('Could not place the counterpart point probe.');
      return cancelPlacement();
    }
    const pair = existing ? {
      ...existing,
      field_ids: sourceProbe.fields?.map((field) => field.field_id) ?? [],
      color: pending.color,
    } : {
      id: pending.pairId,
      baseline_run_id: pending.sourceRole === 'baseline' ? source.runId : target.runId,
      variant_run_id: pending.sourceRole === 'baseline' ? target.runId : source.runId,
      baseline_probe_id: pending.sourceRole === 'baseline' ? sourceProbe.probeId : targetProbe.probeId,
      variant_probe_id: pending.sourceRole === 'baseline' ? targetProbe.probeId : sourceProbe.probeId,
      field_ids: sourceProbe.fields?.map((field) => field.field_id) ?? [],
      color: pending.color,
      name: sourceProbe.name ?? null,
      label_field_ids: sourceProbe.labelFieldIds ?? null,
    };
    probePairs = existing ? probePairs.map((item) => (item.id === existing.id ? pair : item)) : [...probePairs, pair];
    pendingPlacement = null;
    target.viewer?.setResultProbePlacement?.(null);
    target.placementBanner.hidden = true;
    pairUpdateDepth += 1;
    try {
      const meta = { pairId: pair.id, color: pair.color, name: comparePairDisplayName(pair), labelFieldIds: pair.label_field_ids ?? null };
      source.probes.setProbePairMeta(sourceProbe.probeId, meta);
      target.probes.setProbePairMeta(targetProbe.probeId, meta);
    } finally {
      pairUpdateDepth -= 1;
    }
    void queuePairSave();
    renderPairCards();
  }

  function handleProbeClick(role, { probe, side } = {}) {
    if (side !== 'end' || probe?.kind !== 'point' || !probe.probeId) return;
    cancelPlacement();
    const existing = findPairForProbe(role, probe.probeId);
    const pending = {
      pairId: existing?.id ?? nextComparePairId(probePairs),
      name: existing ? comparePairDisplayName(existing) : (probe.name ?? null),
      color: existing?.color ?? probe.color,
      sourceRole: role,
      sourceProbeId: probe.probeId,
      existingPair: existing,
    };
    pendingPlacement = pending;
    const targetRole = role === 'baseline' ? 'variant' : 'baseline';
    const target = rolePane(targetRole);
    target.viewer?.setResultProbePlacement?.(({ hit }) => completePlacement(targetRole, hit));
    target.placementBanner.querySelector('.compare-probe-placement-title').textContent = `Place counterpart for ${comparePairDisplayName({ id: pending.pairId, name: pending.name })}`;
    target.placementBanner.hidden = false;
    renderPairCards();
  }

  function handleProbeChange(role, { type, probe } = {}) {
    if (pairUpdateDepth || !probe?.probeId) {
      schedulePairCardRender();
      scheduleCompareStateChange();
      return;
    }
    const pair = findPairForProbe(role, probe.probeId);
    if (!pair) {
      schedulePairCardRender();
      scheduleCompareStateChange();
      return;
    }
    if (type === 'remove') {
      probePairs = probePairs.filter((item) => item.id !== pair.id);
      const ids = pairProbeIdsForRoles(pair, baselineId);
      const otherRole = role === 'baseline' ? 'variant' : 'baseline';
      const otherId = role === 'baseline' ? ids.variantProbeId : ids.baselineProbeId;
      pairUpdateDepth += 1;
      try { rolePane(otherRole).probes.setProbePairMeta(otherId, { pairId: null, name: null, labelFieldIds: null, color: rolePane(otherRole).probes.getProbe(otherId)?.color ?? pair.color }); }
      finally { pairUpdateDepth -= 1; }
      void queuePairSave();
    } else if (type === 'fields') {
      const fieldIds = [...new Set((probe.fields ?? []).map((field) => field.field_id))];
      const selectionChanged = fieldIds.length !== pair.field_ids.length
        || fieldIds.some((fieldId, index) => fieldId !== pair.field_ids[index]);
      pair.field_ids = fieldIds;
      let labelSelectionChanged = false;
      if (pair.label_field_ids != null) {
        const labels = pair.label_field_ids.filter((fieldId) => fieldIds.includes(fieldId));
        labelSelectionChanged = labels.length !== pair.label_field_ids.length;
        pair.label_field_ids = labels;
      }
      if (!selectionChanged && !labelSelectionChanged) return schedulePairCardRender();
      const ids = pairProbeIdsForRoles(pair, baselineId);
      const otherRole = role === 'baseline' ? 'variant' : 'baseline';
      const otherId = role === 'baseline' ? ids.variantProbeId : ids.baselineProbeId;
      Promise.resolve(rolePane(otherRole).probes.updateProbeFields(otherId, pair.field_ids))
        .catch(() => {}).finally(schedulePairCardRender);
      if (labelSelectionChanged) {
        applyPairMeta(pair);
        Promise.all([
          rolePane(role).probes.setProbeLabelFields(probe.probeId, pair.label_field_ids),
          rolePane(otherRole).probes.setProbeLabelFields(otherId, pair.label_field_ids),
        ]).catch(() => {}).finally(schedulePairCardRender);
      }
      void queuePairSave();
    } else if (type === 'labelFields') {
      const fieldIds = probe.labelFieldIds == null
        ? null
        : [...new Set(probe.labelFieldIds.filter((fieldId) => typeof fieldId === 'string' && fieldId))];
      const changed = JSON.stringify(fieldIds) !== JSON.stringify(pair.label_field_ids ?? null);
      pair.label_field_ids = fieldIds;
      if (!changed) return schedulePairCardRender();
      applyPairMeta(pair);
      const ids = pairProbeIdsForRoles(pair, baselineId);
      const otherRole = role === 'baseline' ? 'variant' : 'baseline';
      const otherId = role === 'baseline' ? ids.variantProbeId : ids.baselineProbeId;
      Promise.resolve(rolePane(otherRole).probes.setProbeLabelFields(otherId, fieldIds))
        .catch(() => {}).finally(schedulePairCardRender);
      void queuePairSave();
    } else if (type === 'color') {
      pair.color = probe.color ?? pair.color;
      const ids = pairProbeIdsForRoles(pair, baselineId);
      const otherRole = role === 'baseline' ? 'variant' : 'baseline';
      const otherId = role === 'baseline' ? ids.variantProbeId : ids.baselineProbeId;
      pairUpdateDepth += 1;
      try { rolePane(otherRole).probes.setProbePairMeta(otherId, { pairId: pair.id, color: pair.color, name: comparePairDisplayName(pair), labelFieldIds: pair.label_field_ids ?? null }); }
      finally { pairUpdateDepth -= 1; }
      void queuePairSave();
    }
    schedulePairCardRender();
    scheduleCompareStateChange();
  }

  function recolorComparePair(pair, color) {
    const current = probePairs.find((item) => item.id === pair.id);
    if (!current || typeof color !== 'string' || !color.trim()) return;
    const next = color.trim();
    if (current.color === next) return;
    current.color = next;
    applyPairMeta(current);
    void queuePairSave();
    renderPairCards();
  }

  function renameComparePair(pair, name) {
    const current = probePairs.find((item) => item.id === pair.id);
    if (!current) return;
    const trimmed = typeof name === 'string' ? name.trim() : '';
    current.name = trimmed || null;
    applyPairMeta(current);
    void queuePairSave();
    renderPairCards();
  }

  function addComparePairField(pair, fieldId) {
    const current = probePairs.find((item) => item.id === pair.id);
    if (!current || !fieldId || current.field_ids.includes(fieldId) || current.field_ids.length >= 16) return;
    current.field_ids = [...current.field_ids, fieldId];
    syncPairFieldSelections(current);
    void queuePairSave();
    renderPairCards();
  }

  function removeComparePairField(pair, fieldId) {
    const current = probePairs.find((item) => item.id === pair.id);
    if (!current || !current.field_ids.includes(fieldId)) return;
    current.field_ids = current.field_ids.filter((id) => id !== fieldId);
    if (current.label_field_ids != null) {
      current.label_field_ids = current.label_field_ids.filter((id) => id !== fieldId);
      applyPairMeta(current);
      syncPairLabelSelections(current);
    }
    syncPairFieldSelections(current);
    void queuePairSave();
    renderPairCards();
  }

  function toggleComparePairLabelField(pair, fieldId) {
    const current = probePairs.find((item) => item.id === pair.id);
    if (!current) return;
    const activeLabels = effectiveLabelFieldIds(
      current.label_field_ids ?? null,
      current.field_ids.map((id) => ({ field_id: id })),
    );
    const next = activeLabels.includes(fieldId)
      ? activeLabels.filter((id) => id !== fieldId)
      : [...activeLabels, fieldId];
    current.label_field_ids = next;
    applyPairMeta(current);
    syncPairLabelSelections(current);
    void queuePairSave();
    renderPairCards();
  }

  function unpairProbes(pair) {
    probePairs = probePairs.filter((item) => item.id !== pair.id);
    const ids = pairProbeIdsForRoles(pair, baselineId);
    pairUpdateDepth += 1;
    try {
      baselineProbes.setProbePairMeta(ids.baselineProbeId, { pairId: null, name: null, labelFieldIds: null, color: baselineProbes.getProbe(ids.baselineProbeId)?.color ?? pair.color });
      variantProbes.setProbePairMeta(ids.variantProbeId, { pairId: null, name: null, labelFieldIds: null, color: variantProbes.getProbe(ids.variantProbeId)?.color ?? pair.color });
    } finally {
      pairUpdateDepth -= 1;
    }
    void queuePairSave();
    renderPairCards();
  }

  const budgetStatus = el('p', { class: 'hint', role: 'status' });
  const budgetControls = createTriangleBudgetForm(setBudget, () => comparisonBudget);
  const useFull = el('button', { type: 'button', class: 'tool-btn', onclick: () => setBudget(totalTriangles(), false) });
  const firehose = el('button', { type: 'button', class: 'tool-btn', text: 'Load both · Unlimited',
    onclick: () => setBudget(comparisonBudget.triangleBudget, true) });
  scopeDrawerEl.append(el('section', { class: 'result-scope' }, [budgetStatus, budgetControls.form,
    el('div', { class: 'result-scope-choices' }, [useFull, firehose])]));
  let lastBudgetKey = null;

  function totalTriangles() {
    return (baselineData?.triangleCount ?? 0) + (variantData?.triangleCount ?? 0);
  }

  function renderBudgets() {
    const ready = !!(baselineData && variantData && comparisonBudget);
    budgetControls.form.hidden = useFull.hidden = firehose.hidden = !ready;
    budgetStatus.textContent = ready ? `${formatCount(baselineData.triangleCount)} Baseline + ${formatCount(variantData.triangleCount)} Variant = ${formatCount(totalTriangles())} triangles total.${comparisonBudget.unlimitedBudget ? ' Unlimited budget.' : ''}` : 'Loading comparison data…';
    if (!ready) return;
    const key = `${comparisonBudget.triangleBudget}:${comparisonBudget.unlimitedBudget}`;
    if (lastBudgetKey !== key) {
      budgetControls.budgetInput.value = comparisonBudget.triangleBudget;
      budgetControls.unlimited.checked = comparisonBudget.unlimitedBudget;
      lastBudgetKey = key;
    }
    budgetControls.applyBudget.disabled = budgetControls.unlimited.disabled = fieldLoading;
    budgetControls.budgetInput.disabled = fieldLoading || budgetControls.unlimited.checked;
    useFull.hidden = totalTriangles() > comparisonBudget.maxTriangleBudget;
    useFull.disabled = firehose.disabled = fieldLoading;
    useFull.textContent = `Use ${formatCount(totalTriangles())} triangles · both exteriors`;
  }

  function setBudget(amount, unlimited) {
    if (!active || !comparisonBudget || fieldLoading || !Number.isInteger(amount) || amount < 1 || amount > comparisonBudget.maxTriangleBudget) return;
    comparisonBudget.triangleBudget = amount;
    comparisonBudget.unlimitedBudget = unlimited;
    if (baselineData.exterior && variantData.exterior && (unlimited || totalTriangles() <= amount)) {
      renderBudgets();
      return;
    }
    const token = ++loadToken;
    abortController?.abort();
    abortController = new AbortController();
    void loadFieldForBoth(activeFieldId, token, abortController.signal, { fitCamera: !baselineData.geometry && !variantData.geometry });
  }

  function ensureViewers() {
    if (!baselineViewer) {
      baselineViewer = createUnifiedViewer(baselineHost, {
        onCameraChange: (pose) => {
          if (linkedCamera && variantViewer) variantViewer.setCameraPose(pose);
        },
      });
    }
    if (!variantViewer) {
      // Mount the shared study-axis gizmo on the right (Variant) viewer so it
      // appears once in the bottom-right corner just like in Results mode.
      variantViewer = createUnifiedViewer(variantHost, {
        axisHost,
        onCameraChange: (pose) => {
          if (linkedCamera && baselineViewer) baselineViewer.setCameraPose(pose);
        },
      });
    }
    const probesEnabled = Boolean(getAppearance?.().result_probes);
    baselineViewer?.setResultProbeLabelsVisible?.(baselineProbes.getLabelVisibility());
    variantViewer?.setResultProbeLabelsVisible?.(variantProbes.getLabelVisibility());
    baselineViewer?.setResultProbeOverlaysVisible?.(probesEnabled && baselineProbes.getOverlayVisibility());
    variantViewer?.setResultProbeOverlaysVisible?.(probesEnabled && variantProbes.getOverlayVisibility());
  }

  function disposeViewers() {
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
    if (baselineViewer) {
      baselineViewer.dispose();
      baselineViewer = null;
    }
    if (variantViewer) {
      variantViewer.dispose();
      variantViewer = null;
    }
    baselineData = null;
    variantData = null;
    clearPaneProbes();
    probePairs = [];
    loadedPairKey = null;
    probeFieldSampler.clear();
    if (pairCardFrame) cancelAnimationFrame(pairCardFrame);
    pairCardFrame = 0;
    renderPairCards();
  }

  function setPaneStatus(el, text) {
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }

  function applyDrawerVisibility() {
    drawerEl.classList.toggle('open', drawerOpen);
    drawerEl.hidden = !active;
    railEl.hidden = !active;
    const meta = DRAWER_META[activeDrawer] ?? DRAWER_META.compareSummaryDrawer;
    drawerTitleEl.textContent = meta.title;
    drawerSubtitleEl.textContent = meta.subtitle;
    summaryDrawerEl.hidden = activeDrawer !== 'compareSummaryDrawer';
    setupDrawerEl.hidden = activeDrawer !== 'compareSetupDrawer';
    scopeDrawerEl.hidden = activeDrawer !== 'compareScopeDrawer';
    probesDrawerEl.hidden = activeDrawer !== 'compareProbesDrawer';
    if (annotationsDrawerEl) annotationsDrawerEl.hidden = activeDrawer !== 'compareAnnotationsDrawer';
    if (appearanceDrawerEl) appearanceDrawerEl.hidden = activeDrawer !== 'compareAppearanceDrawer';
    for (const btn of railEl.querySelectorAll('[data-compare-drawer]')) {
      const target = btn.getAttribute('data-compare-drawer');
      const isCurrent = drawerOpen && target === activeDrawer;
      btn.classList.toggle('active', isCurrent);
      btn.setAttribute('aria-pressed', String(isCurrent));
    }
    const toggleBtn = railEl.querySelector('[data-compare-toggle]');
    if (toggleBtn) {
      toggleBtn.classList.toggle('active', drawerOpen);
      toggleBtn.setAttribute('aria-expanded', String(drawerOpen));
    }
    requestAnimationFrame(() => {
      baselineViewer?.resize();
      variantViewer?.resize();
    });
  }

  function renderRunSelects() {
    const study = getStudy();
    const runs = completedStudyRuns(study);
    const fill = (selectEl, selectedId) => {
      selectEl.innerHTML = runs
        .map((r) => {
          const tag = r.id === study?.baseline_run_id ? ' (study baseline)' : '';
          const label = `${r.name || r.id.slice(0, 8)}${tag}`;
          return `<option value="${escapeHtml(r.id)}"${r.id === selectedId ? ' selected' : ''}>${escapeHtml(label)}</option>`;
        })
        .join('');
    };
    fill(baselineSelect, baselineId);
    fill(variantSelect, variantId);

    const isPinned = Boolean(study?.baseline_run_explicit && study?.baseline_run_id === baselineId);
    const isDefaultBase = Boolean(!study?.baseline_run_explicit && study?.baseline_run_id === baselineId);
    const pinLabel = pinBaselineBtn.querySelector('span:last-child') ?? pinBaselineBtn;
    pinBaselineBtn.classList.toggle('active', isPinned);
    if (isPinned) {
      pinLabel.textContent = 'Study baseline';
      pinBaselineBtn.title = 'This run is pinned as the study baseline';
    } else if (isDefaultBase) {
      pinLabel.textContent = 'Default baseline';
      pinBaselineBtn.title = 'First completed run (default baseline) — click to pin explicitly';
    } else {
      pinLabel.textContent = 'Set as baseline';
      pinBaselineBtn.title = 'Save this run as the study baseline';
    }
  }

  function currentUnifiedRange() {
    return unifiedCompareRange(
      baselineData?.exterior?.range ?? null,
      variantData?.exterior?.range ?? null,
      'combined',
    );
  }

  function applySharedVisuals() {
    if (!active || !baselineViewer || !variantViewer) return;
    const palette = getPalette?.() ?? null;
    const appearance = getAppearance?.() ?? {};
    const exaggeration = Number(getExaggeration?.() ?? 0) || 0;
    const baseRange = currentUnifiedRange();
    const override = activeFieldId ? (rangeOverrides[activeFieldId] ?? null) : null;
    const range = override && Number.isFinite(override.min) && Number.isFinite(override.max) ? override : baseRange;
    const filter = activeFieldId ? (fieldFilters[activeFieldId] ?? null) : null;

    const applyToPane = (viewer, data) => {
      if (!data?.exterior?.values || !range) return;
      viewer.setField({
        id: activeFieldId,
        values: data.exterior.values,
        notEvaluated: data.exterior.notEvaluated ?? null,
        range: [range.min, range.max],
        faceRanges: null,
        palette,
        excludeMin: filter?.min ?? null,
        excludeMax: filter?.max ?? null,
      });
      viewer.setDisplacement(data.geometry?.vectors ?? null);
      viewer.setExaggeration(exaggeration);
      const overlays = getOverlays?.(data, activeFieldId) ?? {};
      viewer.setMarkers(overlays.markers ?? []);
      viewer.setForceVectors(overlays.forceVectors ?? null);
      viewer.setOffsetLoad(overlays.offsetLoad ?? null);
      viewer.setRigidWalls?.(overlays.rigidWalls ?? [], {
        visible: Boolean(overlays.rigidWalls?.length),
        mode: 'results',
      });
      viewer.setPrescribedDisplacements(overlays.motions ?? [], { visible: Boolean(overlays.motions?.length), mode: 'results' });
      viewer.setInterferenceFits(overlays.fits ?? [], { visible: Boolean(overlays.fits?.length), mode: 'results' });
      viewer.setLayerFrames(layerFrameForRun(data.receipt, data.geometry?.bounds));
      viewer.setAppearance({ ...appearance });
    };

    applyToPane(baselineViewer, baselineData);
    applyToPane(variantViewer, variantData);
    baselineProbes.setExaggeration(exaggeration);
    variantProbes.setExaggeration(exaggeration);
    const probesEnabled = Boolean(appearance.result_probes);
    baselineViewer.setResultProbeOverlaysVisible?.(probesEnabled && baselineProbes.getOverlayVisibility());
    variantViewer.setResultProbeOverlaysVisible?.(probesEnabled && variantProbes.getOverlayVisibility());
    renderProbesDrawerChrome();
    onStateChange?.();
  }

  function renderDrawers() {
    renderBudgets();
    if (!baselineData || !variantData) {
      summaryDrawerEl.innerHTML = '<p class="compare-empty">Loading comparison data…</p>';
      setupDrawerEl.innerHTML = '';
      return;
    }

    const metrics = buildCompareMetrics(baselineData, variantData);
    const groups = [];
    const byGroup = new Map();
    for (const row of metrics) {
      if (!byGroup.has(row.group)) {
        const list = [];
        byGroup.set(row.group, list);
        groups.push({ name: row.group, rows: list });
      }
      byGroup.get(row.group).push(row);
    }

    const sharedSet = new Set(sharedFieldsInfo.shared.map((f) => f.id));
    const baseName = baselineData.receipt?.name || baselineId?.slice(0, 8) || 'Baseline';
    const varName = variantData.receipt?.name || variantId?.slice(0, 8) || 'Variant';

    const contactComparison = buildContactPairComparison(baselineData, variantData);
    const hasReversedContact = contactComparison.some((item) => item.roleReversed);
    const fmtScalar = (val, unit, decimals = 2) => (Number.isFinite(val) ? `${formatNumber(val, decimals)} ${unit}` : '—');
    const fmtVec = (vec) => (
      Array.isArray(vec) && vec.length === 3 && vec.every(Number.isFinite)
        ? `(${vec.map((c) => formatNumber(c, 2)).join(', ')}) N`
        : '—'
    );
    const contactComparisonHtml = contactComparison.length
      ? `
        <details class="compare-unchanged"${hasReversedContact ? ' open' : ''}>
          <summary>Shared contact pairs (${formatCount(contactComparison.length)}${hasReversedContact ? ' · role reversed' : ''})</summary>
          <div class="compare-setup-list">
            ${contactComparison.map((item) => `
              <div class="compare-setup-row${item.roleReversed ? ' differs' : ''}">
                <div class="compare-setup-head">
                  <span class="compare-setup-label">Face ${escapeHtml(item.baseline.primaryFaceId)} ↔ Face ${escapeHtml(item.baseline.secondaryFaceId)}${item.roleReversed ? ' (roles reversed)' : ''}</span>
                  <span class="compare-setup-group">${item.commonBodyName ? `Vectors on ${escapeHtml(item.commonBodyName)}` : 'No common body'}</span>
                </div>
                <table class="compare-table">
                  <thead>
                    <tr>
                      <th>Quantity</th>
                      <th class="num">Baseline</th>
                      <th class="num">Variant</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Signed normal</td>
                      <td class="num mono">${escapeHtml(fmtScalar(item.baseline.integratedNormalN, 'N'))}</td>
                      <td class="num mono">${escapeHtml(fmtScalar(item.variant.integratedNormalN, 'N'))}</td>
                    </tr>
                    <tr>
                      <td>Shear scalar</td>
                      <td class="num mono">${escapeHtml(fmtScalar(item.baseline.integratedShearN, 'N'))}</td>
                      <td class="num mono">${escapeHtml(fmtScalar(item.variant.integratedShearN, 'N'))}</td>
                    </tr>
                    <tr>
                      <td>Contact area</td>
                      <td class="num mono">${escapeHtml(fmtScalar(item.baseline.areaMm2, 'mm²'))}</td>
                      <td class="num mono">${escapeHtml(fmtScalar(item.variant.areaMm2, 'mm²'))}</td>
                    </tr>
                    <tr>
                      <td>Normal vector</td>
                      <td class="num mono">${escapeHtml(fmtVec(item.baseline.normalForceOnCommonN))}</td>
                      <td class="num mono">${escapeHtml(fmtVec(item.variant.normalForceOnCommonN))}</td>
                    </tr>
                    <tr>
                      <td>Shear vector</td>
                      <td class="num mono">${escapeHtml(fmtVec(item.baseline.shearForceOnCommonN))}</td>
                      <td class="num mono">${escapeHtml(fmtVec(item.variant.shearForceOnCommonN))}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            `).join('')}
          </div>
        </details>
      `
      : '';

    summaryDrawerEl.innerHTML = `
      <table class="compare-table compare-matrix">
        <thead>
          <tr>
            <th>Metric</th>
            <th class="num">Baseline</th>
            <th class="num">Variant</th>
            <th class="num" title="Variant minus baseline. Percentage rows show percentage points. Hover over a difference for its signed value and relative change.">Δ</th>
          </tr>
        </thead>
        <tbody>
          ${groups.map((g) => `
            <tr class="compare-group-row">
              <td colspan="4">${escapeHtml(g.name)}</td>
            </tr>
            ${g.rows.map((row) => {
              const clickable = row.fieldId && sharedSet.has(row.fieldId);
              const isActiveField = clickable && row.fieldId === activeFieldId;
              const nameTitle = clickable
                ? `${row.fullLabel} — click to show in both viewports`
                : row.fullLabel;
              const nameCell = `<td title="${escapeHtml(nameTitle)}"><div class="compare-metric-name">${escapeHtml(row.label)}${row.unit ? ` <span class="compare-metric-unit">· ${escapeHtml(row.unit)}</span>` : ''}</div></td>`;
              const variantCell = row.shared
                ? `<td class="num mono compare-shared-dash" title="Same as Baseline">—</td>`
                : `<td class="num mono">${row.differs ? `<span class="compare-diff-val" title="Differs from Baseline definition">${escapeHtml(row.variantText)}</span>` : escapeHtml(row.variantText)}</td>`;
              const valueCells = `<td class="num mono">${escapeHtml(row.baselineText)}</td>${variantCell}`;
              const deltaCell = `<td class="num mono compare-delta ${escapeHtml(row.tone)}"${row.deltaTitle ? ` title="${escapeHtml(row.deltaTitle)}"` : ''}>${escapeHtml(row.deltaText)}</td>`;
              return `
                <tr class="compare-metric-row${clickable ? ' clickable' : ''}${isActiveField ? ' active-field' : ''}${row.isReference ? ' ref-row' : ''}"${clickable ? ` data-compare-field="${escapeHtml(row.fieldId)}"` : ''}>
                  ${nameCell}
                  ${valueCells}
                  ${deltaCell}
                </tr>
              `;
            }).join('')}
          `).join('')}
        </tbody>
      </table>
      ${contactComparisonHtml}
    `;

    const headers = summaryDrawerEl.querySelectorAll('.compare-group-row td');
    groups.forEach((group, index) => {
      const term = group.name === 'Seated fit' ? 'interference-fit'
        : group.name.includes('seated estimates') || group.name === 'Seated resistance estimates' ? 'derived-friction-estimate'
        : group.rows.some(row => row.id.endsWith('_opposing')) ? 'generalized-reaction' : null;
      if (term) headers[index].append(' ', glossaryButton(group.name, term));
    });

    // Setup diff drawer
    const { diffs, unchanged } = buildSetupDiff(baselineData.receipt, variantData.receipt, {
      baselineSummary: baselineData.summary,
      variantSummary: variantData.summary,
    });
    const unchangedGroups = [];
    const byUnchangedGroup = new Map();
    for (const u of unchanged) {
      if (!byUnchangedGroup.has(u.group)) {
        const list = [];
        byUnchangedGroup.set(u.group, list);
        unchangedGroups.push({ name: u.group, rows: list });
      }
      byUnchangedGroup.get(u.group).push(u);
    }

    setupDrawerEl.innerHTML = `
      ${diffs.length
        ? `<section class="compare-setup-section">
             <h4>Changed from Baseline (${formatCount(diffs.length)})</h4>
             <div class="compare-setup-list">
               ${diffs.map((d) => `
                 <div class="compare-setup-row differs">
                   <div class="compare-setup-head">
                     <span class="compare-setup-label">${escapeHtml(d.label)}</span>
                     <span class="compare-setup-group">${escapeHtml(d.group)}</span>
                   </div>
                   <div class="compare-setup-pair">
                     <div class="compare-setup-col"><span class="compare-setup-tag">Baseline</span><span>${escapeHtml(d.baselineText)}</span></div>
                     <div class="compare-setup-col variant-diff"><span class="compare-setup-tag">Variant</span><span>${escapeHtml(d.variantText)}</span></div>
                   </div>
                 </div>
               `).join('')}
             </div>
           </section>`
        : '<p class="compare-empty">No setup differences detected between Baseline and Variant.</p>'
      }
      ${unchangedGroups.length
        ? `<details class="compare-unchanged" open>
             <summary>Unchanged setup (${formatCount(unchanged.length)})</summary>
             <div class="compare-unchanged-groups">
               ${unchangedGroups.map((g) => `
                 <section class="compare-unchanged-group">
                   <h5>${escapeHtml(g.name)}</h5>
                   <dl class="compare-unchanged-list">
                     ${g.rows.map((u) => `
                       <div class="compare-unchanged-row">
                         <dt>${escapeHtml(u.label)}</dt>
                         <dd>${escapeHtml(u.baselineText)}</dd>
                       </div>
                     `).join('')}
                   </dl>
                 </section>
               `).join('')}
             </div>
           </details>`
        : ''
      }
    `;
  }

  async function fetchRunMetadata(runId, signal) {
    const [rawReceipt, rawSummary] = await Promise.all([
      api.run(runId, { signal }),
      api.resultSummary(runId, { signal }),
    ]);
    const receipt = normalizeRunReceipt(rawReceipt);
    const fields = (rawSummary?.exterior?.fields ?? [])
      .filter((entry) => entry && typeof entry === 'object')
      .map(normalizeFieldMeta)
      .filter((f) => f.id);
    const summary = rawSummary?.summary && typeof rawSummary.summary === 'object' ? rawSummary.summary : rawSummary;
    const budget = rawSummary?.exterior?.default_triangle_budget ?? null;
    return { id: runId, receipt, summary, fields, budget,
      maxBudget: rawSummary?.exterior?.max_triangle_budget,
      triangleCount: rawSummary?.exterior?.total_triangle_count,
      unlimited: false, geometry: null, exterior: null };
  }

  async function loadFieldForBoth(fieldId, token, signal, { fitCamera = false } = {}) {
    if (!baselineData || !variantData || !fieldId) return;
    // Any geometry/field reload invalidates a pending counterpart target.
    cancelPlacement();
    const panes = [
      { data: baselineData, viewer: baselineViewer, status: baselineStatusEl, probes: baselineProbes },
      { data: variantData, viewer: variantViewer, status: variantStatusEl, probes: variantProbes },
    ];
    if (!comparisonBudget.unlimitedBudget && totalTriangles() > comparisonBudget.triangleBudget) {
      for (const pane of panes) {
        pane.viewer.clearGeometry();
        pane.data.geometry = pane.data.exterior = null;
        clearPaneForReload(pane);
        pane.viewer.setResultContextPick(null);
        pane.viewer.setResultProbeDrag(null);
        pane.viewer.setResultSweepHover(null);
        setPaneStatus(pane.status, `Both exteriors need ${formatCount(totalTriangles())} triangles. The combined budget is ${formatCount(comparisonBudget.triangleBudget)}. Increase it in Exterior triangle budget, or load both with Unlimited.`);
      }
      fieldLoading = false;
      renderPairCards();
      renderDrawers();
      onStateChange?.();
      return;
    }
    fieldLoading = true;
    renderBudgets();
    setPaneStatus(baselineStatusEl, 'Loading field…');
    setPaneStatus(variantStatusEl, 'Loading field…');
    try {
      const results = await Promise.allSettled(panes.map(({ data }) => api.resultExterior(data.id, fieldId, {
        signal, includeGeometry: !data.geometry,
        maxTriangles: comparisonBudget.triangleBudget,
        unlimited: comparisonBudget.unlimitedBudget,
      })));
      if (token !== loadToken || !active) return;
      for (const [index, result] of results.entries()) {
        const { data, viewer, status } = panes[index];
        if (result.status === 'rejected') {
          viewer.clearGeometry();
          data.geometry = data.exterior = null;
          clearPaneForReload(panes[index]);
          viewer.setResultContextPick(null);
          viewer.setResultProbeDrag(null);
          viewer.setResultSweepHover(null);
          setPaneStatus(status, result.reason?.message || 'Failed to load field');
          continue;
        }
        const hadGeometry = Boolean(data.geometry);
        const decoded = decodeExteriorField(result.value, fieldId, data.geometry);
        data.geometry = decoded.geometry;
        data.exterior = decoded;
        probeFieldSampler.seed(data.id, fieldId, decoded.values, probeFieldRequest());
        if (!hadGeometry) viewer.setGeometry(data.geometry, { keepCamera: !fitCamera || index === 1 });
        setPaneStatus(status, '');
      }
      if (fitCamera) {
        const loaded = panes.filter(({ data }) => data.geometry);
        for (const pane of loaded) pane.viewer.fit();
        if (linkedCamera && loaded.length === 2) variantViewer.setCameraPose(baselineViewer.getCameraPose());
      }
      applySharedVisuals();
      for (const pane of probePanes) {
        if (!pane.data()?.geometry) continue;
        syncPaneProbes(pane, { pushProbes: false });
        if (pane.data()?.geometry?.vectors) pane.probes.loadSavedProbes(pane.data()?.receipt?.probes ?? []);
        else clearPaneForReload(pane);
      }
      for (const pair of probePairs) applyPairMeta(pair);
      renderPairCards();
      syncStudyAnnotations();
      renderDrawers();
      await onBeforeLoadRunProbes?.([baselineId, variantId]);
      if (token !== loadToken || !active) return;
      const pairKey = canonicalRunPairKey(baselineId, variantId);
      if (loadedPairKey !== pairKey && await loadPairings(token, signal)) loadedPairKey = pairKey;
    } catch (error) {
      if (error?.name === 'AbortError' || token !== loadToken) return;
      clearPaneProbes();
      renderPairCards();
      setPaneStatus(baselineStatusEl, error.message || 'Failed to load field');
      setPaneStatus(variantStatusEl, error.message || 'Failed to load field');
    } finally {
      if (token === loadToken) {
        fieldLoading = false;
        renderBudgets();
      }
    }
  }

  async function loadPair({ preferredFieldId = null, fitCamera = true } = {}) {
    if (!active || !baselineId || !variantId) return;
    const token = ++loadToken;
    if (abortController) abortController.abort();
    abortController = new AbortController();
    const { signal } = abortController;

    ensureViewers();
    // A selection/swap invalidates every old pick immediately, before any
    // metadata or exterior request can complete with a different run.
    clearPaneProbes();
    probePairs = [];
    loadedPairKey = null;
    probeFieldSampler.clear();
    renderPairCards();
    fieldLoading = true;
    renderBudgets();
    renderRunSelects();
    setPaneStatus(baselineStatusEl, 'Loading Baseline…');
    setPaneStatus(variantStatusEl, 'Loading Variant…');

    try {
      await onBeforeLoadRunProbes?.([baselineId, variantId]);
      if (token !== loadToken || !active) return;
      const [bMeta, vMeta] = await Promise.all([
        baselineData?.id === baselineId ? Promise.resolve(baselineData) : fetchRunMetadata(baselineId, signal),
        variantData?.id === variantId ? Promise.resolve(variantData) : fetchRunMetadata(variantId, signal),
      ]);
      if (token !== loadToken || !active) return;
      baselineData = bMeta;
      variantData = vMeta;
      const maxTriangleBudget = Math.min(bMeta.maxBudget, vMeta.maxBudget);
      if (!comparisonBudget) comparisonBudget = {
        triangleBudget: Math.min(bMeta.budget + vMeta.budget, maxTriangleBudget),
        maxTriangleBudget, unlimitedBudget: false,
      };
      comparisonBudget.maxTriangleBudget = maxTriangleBudget;
      comparisonBudget.triangleBudget = Math.min(comparisonBudget.triangleBudget, maxTriangleBudget);

      sharedFieldsInfo = sharedCompareFields(baselineData.fields, variantData.fields);
      const sharedIds = new Set(sharedFieldsInfo.shared.map((f) => f.id));
      const candidateField = preferredFieldId ?? activeFieldId;
      activeFieldId = candidateField && sharedIds.has(candidateField)
        ? candidateField
        : (sharedFieldsInfo.shared[0]?.id ?? null);

      renderDrawers();
      onStateChange?.();

      if (activeFieldId) {
        await loadFieldForBoth(activeFieldId, token, signal, { fitCamera });
        if (token !== loadToken || !active) return;
      } else {
        fieldLoading = false;
        renderBudgets();
        setPaneStatus(baselineStatusEl, 'No shared result fields between these two runs.');
        setPaneStatus(variantStatusEl, 'No shared result fields between these two runs.');
      }
    } catch (error) {
      if (error?.name === 'AbortError' || token !== loadToken) return;
      fieldLoading = false;
      renderBudgets();
      setPaneStatus(baselineStatusEl, error.message || 'Failed to load run');
      setPaneStatus(variantStatusEl, error.message || 'Failed to load run');
    }
  }

  function selectSharedField(fieldId) {
    if (!active || !fieldId || fieldId === activeFieldId) return Promise.resolve();
    if (!sharedFieldsInfo.shared.some((f) => f.id === fieldId)) return Promise.resolve();
    activeFieldId = fieldId;
    const token = ++loadToken;
    if (abortController) abortController.abort();
    abortController = new AbortController();
    return loadFieldForBoth(activeFieldId, token, abortController.signal, { fitCamera: false });
  }

  function applyCameraCommand(command) {
    if (!active || !baselineViewer) return;
    if (command === 'fit') {
      baselineViewer.fit();
      if (linkedCamera && variantViewer) variantViewer.setCameraPose(baselineViewer.getCameraPose());
      else variantViewer?.fit();
    } else if (command === 'x' || command === 'y' || command === 'z') {
      baselineViewer.setAxis(command);
      if (linkedCamera && variantViewer) variantViewer.setCameraPose(baselineViewer.getCameraPose());
      else variantViewer?.setAxis(command);
    } else if (command === 'nudge-') {
      baselineViewer.nudge(-15);
      if (linkedCamera && variantViewer) variantViewer.setCameraPose(baselineViewer.getCameraPose());
      else variantViewer?.nudge(-15);
    } else if (command === 'nudge+') {
      baselineViewer.nudge(15);
      if (linkedCamera && variantViewer) variantViewer.setCameraPose(baselineViewer.getCameraPose());
      else variantViewer?.nudge(15);
    }
  }

  function setCompareProbeLabelFields(role, probeId, fieldIds) {
    const pair = findPairForProbe(role, probeId);
    if (pair) {
      pair.label_field_ids = fieldIds == null
        ? null
        : [...new Set(fieldIds.filter((fieldId) => typeof fieldId === 'string' && fieldId))];
      applyPairMeta(pair);
      const ids = pairProbeIdsForRoles(pair, baselineId);
      baselineProbes.setProbeLabelFields(ids.baselineProbeId, pair.label_field_ids);
      variantProbes.setProbeLabelFields(ids.variantProbeId, pair.label_field_ids);
      // Respect panes the user deliberately hid via their legend rows: only force
      // overlays back on when NEITHER pane currently shows probe overlays, and
      // re-enable labels only on panes whose overlays are already visible.
      const baselineOverlaysVisible = baselineProbes.getOverlayVisibility();
      const variantOverlaysVisible = variantProbes.getOverlayVisibility();
      if (!baselineOverlaysVisible && !variantOverlaysVisible) {
        baselineProbes.setOverlayVisibility(true);
        variantProbes.setOverlayVisibility(true);
        baselineProbes.setLabelVisibility(true);
        variantProbes.setLabelVisibility(true);
      } else {
        if (baselineOverlaysVisible) baselineProbes.setLabelVisibility(true);
        if (variantOverlaysVisible) variantProbes.setLabelVisibility(true);
      }
      void queuePairSave();
      renderPairCards();
      return;
    }
    const pane = rolePane(role);
    pane.probes.setProbeLabelFields(probeId, fieldIds);
    pane.probes.setLabelVisibility(true);
    pane.probes.setOverlayVisibility(true);
  }

  function probeLegendTargets(role) {
    const pane = rolePane(role);
    const defs = fieldIndex(pane.data?.fields ?? []);
    const targets = [];
    for (const pair of probePairs) {
      const ids = pairProbeIdsForRoles(pair, baselineId);
      const probeId = role === 'baseline' ? ids.baselineProbeId : ids.variantProbeId;
      const probe = pane.probes.getProbe(probeId);
      if (!probe) continue;
      const included = new Set(effectiveLabelFieldIds(pair.label_field_ids ?? null, pair.field_ids.map((fieldId) => ({ field_id: fieldId }))));
      targets.push({
        id: `pair:${pair.id}`,
        label: comparePairDisplayName(pair),
        color: pair.color,
        fields: pair.field_ids.map((fieldId) => ({
          id: fieldId,
          label: defs.get(fieldId)?.label ?? fieldId,
          included: included.has(fieldId),
        })),
        onSelect: (fieldIds) => setCompareProbeLabelFields(role, probeId, fieldIds),
      });
    }
    const pairedIds = new Set(probePairs.map((pair) => {
      const ids = pairProbeIdsForRoles(pair, baselineId);
      return role === 'baseline' ? ids.baselineProbeId : ids.variantProbeId;
    }));
    pane.probes.getVisibleProbes().filter((probe) => probe.kind === 'point' && !pairedIds.has(probe.probeId))
      .forEach((probe, index) => {
        const included = new Set(effectiveLabelFieldIds(probe.labelFieldIds, probe.fields));
        targets.push({
          id: `probe:${probe.probeId}`,
          label: probeDisplayName(probe, index),
          color: probe.color,
          fields: probe.fields.map((entry) => ({
            id: entry.field_id,
            label: defs.get(entry.field_id)?.label ?? entry.field_id,
            included: included.has(entry.field_id),
          })),
          onSelect: (fieldIds) => setCompareProbeLabelFields(role, probe.probeId, fieldIds),
        });
      });
    return targets;
  }

  function hasProbes() {
    return baselineProbes.getVisibleProbes().some((probe) => probe.kind === 'point')
      || variantProbes.getVisibleProbes().some((probe) => probe.kind === 'point');
  }

  function setProbeOverlayVisibility(role, visible) {
    rolePane(role).probes.setOverlayVisibility(visible);
  }

  function toggleProbeOverlay(role) {
    const pane = rolePane(role);
    pane.probes.setOverlayVisibility(!pane.probes.getOverlayVisibility());
  }

  function openProbeFieldPicker(role, event, picker) {
    picker.open({ anchor: { x: event.clientX, y: event.clientY }, targets: probeLegendTargets(role) });
  }

  // --- Event wiring ---
  baselineSelect.addEventListener('change', () => {
    const next = baselineSelect.value;
    if (!next || next === baselineId) return;
    if (next === variantId) variantId = baselineId;
    baselineId = next;
    void loadPair({ preferredFieldId: activeFieldId, fitCamera: true });
  });

  variantSelect.addEventListener('change', () => {
    const next = variantSelect.value;
    if (!next || next === variantId) return;
    if (next === baselineId) baselineId = variantId;
    variantId = next;
    void loadPair({ preferredFieldId: activeFieldId, fitCamera: true });
  });

  swapBtn.addEventListener('click', () => {
    if (!baselineId || !variantId) return;
    [baselineId, variantId] = [variantId, baselineId];
    [baselineData, variantData] = [variantData, baselineData];
    const pose = baselineViewer?.getCameraPose();
    if (baselineData?.geometry) baselineViewer?.setGeometry(baselineData.geometry, { keepCamera: true });
    if (variantData?.geometry) variantViewer?.setGeometry(variantData.geometry, { keepCamera: true });
    if (pose) {
      baselineViewer?.setCameraPose(pose);
      if (linkedCamera) variantViewer?.setCameraPose(pose);
    }
    renderRunSelects();
    applySharedVisuals();
    renderDrawers();
    void loadPair({ preferredFieldId: activeFieldId, fitCamera: false });
  });

  pinBaselineBtn.addEventListener('click', async () => {
    const study = getStudy();
    if (!study?.id || !baselineId) return;
    pinBaselineBtn.disabled = true;
    try {
      const updated = await api.setStudyBaseline(study.id, baselineId);
      onBaselineUpdated?.(study.id, updated.baseline_run_id, updated.baseline_run_explicit);
      renderRunSelects();
      onToast?.('Study baseline updated.');
    } catch (error) {
      onToast?.(error.message || 'Could not update study baseline.');
    } finally {
      pinBaselineBtn.disabled = false;
    }
  });

  linkCameraToggle.addEventListener('change', () => {
    linkedCamera = linkCameraToggle.checked;
    if (linkedCamera && baselineViewer && variantViewer) {
      variantViewer.setCameraPose(baselineViewer.getCameraPose());
    }
  });

  summaryDrawerEl.addEventListener('click', (event) => {
    const row = event.target.closest('[data-compare-field]');
    if (!row) return;
    selectSharedField(row.getAttribute('data-compare-field'));
  });

  railEl.addEventListener('click', (event) => {
    const toggleBtn = event.target.closest('[data-compare-toggle]');
    if (toggleBtn) {
      drawerOpen = !drawerOpen;
      applyDrawerVisibility();
      return;
    }
    const drawerBtn = event.target.closest('[data-compare-drawer]');
    if (!drawerBtn) return;
    const target = drawerBtn.getAttribute('data-compare-drawer');
    if (drawerOpen && activeDrawer === target) {
      drawerOpen = false;
    } else {
      activeDrawer = target;
      drawerOpen = true;
    }
    applyDrawerVisibility();
  });

  return {
    open({ currentRunId = null, baselineId: requestedBaselineId = null, variantId: requestedVariantId = null, preferredFieldId = null } = {}) {
      const study = getStudy();
      const sameStudy = study?.id && study.id === studyId;
      if (!sameStudy) comparisonBudget = null;
      studyId = study?.id ?? null;
      const resolved = resolveComparePair(study, {
        currentRunId,
        baselineId: requestedBaselineId ?? (sameStudy ? baselineId : null),
        variantId: requestedVariantId ?? (sameStudy ? variantId : null),
      });
      if (!resolved.baselineId || !resolved.variantId) return false;

      baselineId = resolved.baselineId;
      variantId = resolved.variantId;
      fieldFilters = {};
      rangeOverrides = {};
      active = true;
      stageEl.hidden = false;
      applyDrawerVisibility();
      void loadPair({ preferredFieldId, fitCamera: true });
      return true;
    },
    locationState() {
      return active ? { baselineId, variantId, fieldId: activeFieldId } : null;
    },
    close() {
      if (!active) return;
      active = false;
      ++loadToken;
      stageEl.hidden = true;
      drawerEl.hidden = true;
      railEl.hidden = true;
      disposeViewers();
    },
    setField: selectSharedField,
    setResultRange(range) {
      if (!active || !activeFieldId) return;
      if (range && Number.isFinite(range.min) && Number.isFinite(range.max)) {
        rangeOverrides[activeFieldId] = { min: range.min, max: range.max };
      } else {
        delete rangeOverrides[activeFieldId];
      }
      applySharedVisuals();
    },
    setFieldFilter(filter) {
      if (!active || !activeFieldId) return;
      if (filter && (filter.min != null || filter.max != null)) {
        fieldFilters[activeFieldId] = { min: filter.min ?? null, max: filter.max ?? null };
      } else {
        delete fieldFilters[activeFieldId];
      }
      applySharedVisuals();
    },
    camera: applyCameraCommand,
    refreshVisuals() {
      if (active) applySharedVisuals();
    },
    refreshStudy() {
      if (active) renderRunSelects();
    },
    resize() {
      if (!active) return;
      baselineViewer?.resize();
      variantViewer?.resize();
    },
    hasLayerFrame() {
      return Boolean(
        layerFrameForRun(baselineData?.receipt, baselineData?.geometry?.bounds).length ||
        layerFrameForRun(variantData?.receipt, variantData?.geometry?.bounds).length,
      );
    },
    getRuns() {
      return [baselineData, variantData].filter(Boolean);
    },
    overlayLegend(prefs, overlayHidden = null) {
      if (!active) return [];
      const seen = new Set();
      const entries = [];
      for (const [v, d] of [[baselineViewer, baselineData], [variantViewer, variantData]]) {
        if (!v || !d?.exterior) continue;
        for (const entry of v.overlayLegend(prefs, overlayHidden) ?? []) {
          const key = entry?.key ?? entry?.label ?? JSON.stringify(entry);
          if (seen.has(key)) continue;
          seen.add(key);
          entries.push(entry);
        }
      }
      if (prefs.result_legend && prefs.result_probes) {
        for (const [role, label, probes] of [
          ['baseline', 'Baseline probes', baselineProbes],
          ['variant', 'Variant probes', variantProbes],
        ]) {
          if (!probes.getVisibleProbes().some((probe) => probe.kind === 'point')) continue;
          entries.push({
            key: `compare-${role}-probes`, label, symbol: 'probe', color: '#f59e0b',
            visible: probes.getOverlayVisibility(),
            title: 'Click to show/hide · Right-click to choose label fields',
          });
        }
      }
      return entries;
    },
    /** Snapshot shaped for the workspace's existing top-left floating Scale card. */
    legendRunState() {
      if (!active) return null;
      const range = currentUnifiedRange();
      const bVals = baselineData?.exterior?.values;
      const vVals = variantData?.exterior?.values;
      let values = bVals ?? vVals ?? null;
      if (bVals && vVals) {
        const combined = new Float32Array(bVals.length + vVals.length);
        combined.set(bVals, 0);
        combined.set(vVals, bVals.length);
        values = combined;
      }
      return {
        receipt: variantData?.receipt ?? baselineData?.receipt ?? null,
        summary: variantData?.summary ?? baselineData?.summary ?? null,
        fields: sharedFieldsInfo.shared,
        fieldId: activeFieldId,
        range,
        rangeOverrides,
        fieldFilters,
        exterior: values ? { values, range } : null,
      };
    },
    /** Probe rows for the inspector drawer and export compositor: one list per pane. */
    getProbeItems() {
      const itemsFor = (probes, role, fallbackColor) => {
        const visible = typeof probes?.getVisibleProbes === 'function' ? probes.getVisibleProbes() : null;
        return (Array.isArray(visible) ? visible : []).map((p, idx) => ({
          id: p.id,
          label: p.name || (p.kind === 'sweep' ? `Face sweep ${idx + 1}` : `Point probe ${idx + 1}`),
          color: p.color || fallbackColor,
          role,
          pairId: p.pairId ?? null,
        }));
      };
      return {
        baseline: itemsFor(baselineProbes, 'baseline', '#38bdf8'),
        variant: itemsFor(variantProbes, 'variant', '#a78bfa'),
      };
    },
    hasProbes,
    setProbeOverlayVisibility,
    toggleProbeOverlay,
    openProbeFieldPicker,
    toggleAppearanceDrawer() {
      if (!active) return false;
      if (drawerOpen && activeDrawer === 'compareAppearanceDrawer') {
        drawerOpen = false;
      } else {
        activeDrawer = 'compareAppearanceDrawer';
        drawerOpen = true;
      }
      applyDrawerVisibility();
      onStateChange?.();
      return drawerOpen && activeDrawer === 'compareAppearanceDrawer';
    },
    isAppearanceDrawerOpen() {
      return active && drawerOpen && activeDrawer === 'compareAppearanceDrawer';
    },
    syncStudyAnnotations,
    /** Capture both Compare viewers with identical options for Visual Exporter composition. */
    captureViews(captureOptions) {
      if (!active) return [];
      const bName = baselineData?.receipt?.name || baselineId?.slice(0, 8) || 'Baseline';
      const vName = variantData?.receipt?.name || variantId?.slice(0, 8) || 'Variant';
      const out = [];
      for (const [paneIdx, label, subtitle, v, d, color] of [
        [0, 'Baseline', bName, baselineViewer, baselineData, '#38bdf8'],
        [1, 'Variant', vName, variantViewer, variantData, '#a78bfa'],
      ]) {
        if (!v || !d?.exterior || typeof v.captureView !== 'function') continue;
        out.push({
          paneIdx,
          label,
          subtitle,
          color,
          data: d,
          capture: (opts) => v.captureView({ ...captureOptions, ...opts }),
        });
      }
      return out;
    },
    isActive: () => active,
  };
}
