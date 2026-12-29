import { formatCount } from '../number-format.js';
import { createCheatsheetPopover, intuitionUnitSystem } from '../intuition.js';
import { connectionBehavior } from './assembly-contact.js';
import { setupControls, surfaceFaces } from './structural-setup.js';
import { makeDraggable } from './layer-window.js';
import { motionOverlays } from './motion-geometry.js';
// Application boot and orchestration for the unified workspace client.
// app.js owns navigation, async flows (imports, saves, submissions, result
// generations), and viewer integration; panels.js owns DOM; state.js and
// api.js own records and transport.

import { api, normalizeDraft, normalizeFieldMeta, normalizeJob, normalizeRunReceipt, normalizeRunStatus, normalizeStatus, normalizeStudy } from './api.js';
import { createArtifactsBrowser } from './artifacts.js';
import { confirmAction } from './confirm-dialog.js';
import { editName } from './name-dialog.js';
import { createJobPill } from './job-status.js';
import {
  normalizeLifecycleJobs,
  resolveTrackedRunFromCatalog,
  shouldRefreshWorkspaceForLifecycle,
} from './job-polling.js';
import { createMeshInspection } from './mesh-inspection.js';
import { meshInspectionTarget } from './mesh-inspection-target.js';
import { createResultsDiagnostics } from './results-diagnostics.js';
import { createConnectionDiagnostics } from './connection-diagnostics.js';
import { resultsDiagnosticsTarget } from './results-diagnostics-target.js';
import { createResultSetupLedger, createSetupLedger } from './setup-ledger.js';
import { createConnectionsWindow } from './connections-window.js';
import { createPrintWindow } from './print-window.js';
import { createMaterialWindow } from './material-window.js';
import { createSupportsWindow } from './supports-window.js';
import { activeClampScrew, clampBodyInfo, clampFaces, clampRoleFaces, clampRoles, clampScrews, newMountScrew, newScrewMount, updateClampScrew } from './wall-clamp.js';
import { elasticFaces, editElasticSupport, newElasticSupport, toggleElasticFace } from './elastic-supports.js';
import {
  RIGID_WALL_PENETRATION_TOL_MM,
  editRigidWall,
  measureRigidWallClearance,
  newRigidWall,
  rigidWallFaces,
  rigidWallFromFace,
  rigidWallPlanePoint,
  toggleRigidWallFace,
} from './rigid-walls.js';
import { createLoadsWindow } from './loads-window.js';
import { createMeshWindow } from './mesh-window.js';
import { createOrientationWindow } from './orientation-window.js';
import { createSetupRadialController } from './setup-radial.js';
import { describeTargetAxis } from './orientation-stack.js';
import { stepNumberWithWheel } from './number-wheel.js';
import { createResultBodiesDrawer, createResultConnectionsDrawer, hasClampContactResults, resolveResultInstanceNames } from './results-explorer.js';
import { createResultInspectorWindow } from './result-inspector-window.js';
import { createResultProbesController } from './result-probes.js';
import {
  createStudyAnnotationsDrawer,
  defaultAnnotationTitle,
  newAnnotationId,
  normalizeStudyAnnotations,
  pickNextAnnotationColor,
  serializeStudyAnnotations,
  viewerAnnotationItemsForGeometry,
} from './study-annotations.js';
import { createProbeFieldSampler } from './probe-field-samples.js';
import { createProbeFieldPicker } from './probe-field-picker.js';
import { effectiveLabelFieldIds, fieldIndex, probeDisplayName } from './result-probe-records.js';
import { createPreviousSetupWindow } from './previous-setup-window.js';
import { connectionAttentionSummary, modelLoadN, receiptRestraintWarnings } from './connection-results.js';
import { createResultNotesDrawer, formatRestraintWarningsSummary } from './result-notes.js';
import { resultReactionVectors } from './result-resultants.js';
import { createFieldViewDrawer } from './field-view-drawer.js';
import { createCompareController } from './compare-view.js';
import { createExportWindow } from './export-window.js';
import {
  VIEW_PRESETS,
  composeExportCanvas,
  computeMultiViewLayout,
  resolveExportDimensions,
  resolvePreviewDimensions,
  sanitizeExportFilename,
} from './export-compositor.js';
import { paletteStops } from '../palettes.js';
import { decodeExteriorField } from './result-field.js';
import { installUnits } from './load-units.js';
import { installSolverCompatibility } from './solver-compatibility.js';
import { computeFilteredStats } from './scale-control.js';
import { createSubdivisionDialog } from './face-subdivision.js';
import { createFaceWorkshop } from './face-workshop.js';
import { createSetupTaskHeader, printInstances, setupSteps, setupTaskIssue, setupTasks, setupTaskTitle } from './setup-flow.js';
import {
  coaxialCylinderPartners,
  splitConePartners,
  extractCylinderFaces,
  matchAssemblyFaces,
  matchSelectionFaces,
} from './assembly-face-matching.js';
import { groupAssemblyParts } from './assembly.js';
import { canEditResultMaterialLooks, resultMaterialGroups, resultMaterialLook } from './material-appearance.js';
import { offsetAssemblyPoints } from '../offset-load-view.js';
import {
  APPEARANCE_SETTINGS,
  FACE_ROLE_VISIBILITY,
  appearanceSettingValue,
  expandLinkedColorPatch,
  syncLinkedLegendColors,
} from '../viewer/appearance-settings.js';
import {
  addOffsetArm as addOffsetArmState,
  APPLIED_SUPPORTS_FIELD,
  applyBoreFrame,
  applyFacePick,
  applyLayerFace,
  applyShoulderFace,
  clearShoulderFace,
  clearTailFace,
  flipBoreDirection,
  removeOffsetArm as removeOffsetArmState,
  removeFace,
  setOffsetMode,
  setRefinementEnabled,
  setTailEnabled,
  setTailFace,
  updateBearing,
  updateOffsetSpec,
  updateTail,
  createAppearancePrefs,
  activeFieldFilter,
  displayedFieldRange,
  focusedResultInstances,
  resultInspectableInstances,
  resultBodyInstances,
  resultBodyVisible,
  CLAMP_PART_BODY_ID,
  visibleGlobalRange,
  createPhysical,
  createStore,
  canShowMaterialAppearance,
  flipLayerNormal as flipLayerNormalState,
  invalidateBoreFrame,
  layerModelPreset,
  MATERIAL_APPEARANCE_VIEW,
  materialRecordFromPreset,
  physicalForSave,
  refreshLayerMaterial,
  selectSupportFace,
  SETUP_SUPPORTS_FIELD,
  setLayerAware as setLayerAwareState,
  shortId,
  showingMaterialAppearance,
  solverChoices,
  toggleRefinedFace,
  validatePhysical,
  viewerOffsetSpec,
} from './state.js';
import {
  createAppearanceBar,
  createOverlayLegend,
  createGlossary,
  createLaunchScreen,
  createLayerWorkflowPanel,
  createOffsetWorkflowPanel,
  createMountingWorkflowPanel,
  createArmAssemblyPanel,
  createResultsDrawer,
  createSetupDrawer,
  createSubBar,
  showToast,
} from './panels.js';
import { applyPartOrientation, offsetGuideToSource, orientationVectorOnPoint } from './part-orientation.js';
import { createResultScopePanel } from './result-scope.js';
import { OFFSET_STAGES, offsetStageIssue, armAssemblyIssue, setupPickRole } from './setup-guidance.js';
import {
  orientationStudyOffset,
  orientedDirection,
  sourceDirectionFromWorld,
  sourcePointFromWorld,
  transformedBounds,
} from '../viewer/reference-transform.js';
import { geometryBounds } from '../viewer/viewer-payload.js';

/* ------------------------------------------------------------------ */
/* Initial state                                                       */
/* ------------------------------------------------------------------ */

const store = createStore({
  screen: 'launch', // 'launch' | 'study'
  mode: 'setup', // 'setup' | 'results'
  launchBusy: false,
  submitBusy: false,
  copyBusy: false,
  workspace: { loaded: false, error: null, studies: [], active_jobs: [] },
  study: null, // {id, name}
  geometry: null, // {id, state, message, model_id}
  geometryPolling: false,
  model: null, // {name, bounds, faceCount, volume_mm3, suggested_mesh_mm}
  modelLoadError: null,
  referenceElements: { faces: [], edges: [] }, // exact original-CAD orientation references
  orientationElementsLoading: false,
  draft: null, // DraftRecord with normalized physical
  draftSave: { status: 'idle', message: '' },
  materials: [],
  capabilities: [],
  trackedRun: null, // {id, state, message} — our submitted/reconnected run
  stoppingRunId: null,
  run: null, // {receipt, summary, fields, fieldId, range, exterior, loading, error}
  appearance: createAppearancePrefs(),
  palette: null, // {id, revision}
  paletteChoices: [],
  exaggeration: 1,
  viewerReady: false,
  viewerError: null,
  boreFrameBusy: false,
  boreFrameError: null,
});

/* ------------------------------------------------------------------ */
/* DOM handles                                                         */
/* ------------------------------------------------------------------ */

const $ = (id) => document.getElementById(id);
const launchRoot = $('screenRoot');
const workspaceRoot = $('workspaceRoot');
const setupDrawerBody = $('setupPanel');
const resultSummaryDrawer = $('resultSummaryDrawer');
const resultBodiesDrawerEl = $('resultBodiesDrawer');
const resultConnectionsDrawerEl = $('resultConnectionsDrawer');
const resultFieldViewDrawerEl = $('resultFieldViewDrawer');
const resultProbesDrawerEl = $('resultProbesDrawer');
const resultAnnotationsDrawerEl = $('resultAnnotationsDrawer');
const setupAnnotationsDrawerEl = $('setupAnnotations');
const resultAppearanceDrawerEl = $('resultAppearanceDrawer');
const compareAppearanceDrawerEl = $('compareAppearanceDrawer');
const resultChecksDrawer = $('resultChecksDrawer');
const resultNotesDrawerEl = $('resultNotesDrawer');
const resultSetupDrawer = $('resultSetupDrawer');
const resultReceiptDrawer = $('resultReceiptDrawer');
const resultScopeDrawer = $('resultScopeDrawer');
const legendRoot = $('legendPanel');
const stageMessage = $('stageMessage');
const viewportHost = $('viewport');
const stage = viewportHost.parentElement;
stage.addEventListener('contextmenu', (event) => event.preventDefault());
const probeFieldPicker = createProbeFieldPicker();
// Ephemeral legend quick-visibility toggles for Results/Compare overlays so
// clicking a legend row hides/shows the 3D overlay (dimmed row) without
// unchecking its control-panel availability checkbox, matching Probes.
const resultsOverlayHidden = new Set();
const overlayLegend = createOverlayLegend($('overlayLegend'), (key) => {
  if (key === 'result-point-probes') {
    resultProbes.setOverlayVisibility(!resultProbes.getOverlayVisibility());
    renderOverlayLegend(state().appearance);
  } else if (key === 'compare-baseline-probes' || key === 'compare-variant-probes') {
    compareController.toggleProbeOverlay(key === 'compare-baseline-probes' ? 'baseline' : 'variant');
    renderOverlayLegend(state().appearance);
  } else if ((state().mode === 'results' || state().mode === 'compare') && key !== 'connection_overlay_visible') {
    if (resultsOverlayHidden.has(key)) resultsOverlayHidden.delete(key);
    else resultsOverlayHidden.add(key);
    viewer?.setAppearance(effectiveViewerAppearance(state().appearance));
    if (state().mode === 'compare') compareController.refreshVisuals();
    renderOverlayLegend(state().appearance);
    if (state().mode === 'results' && ['interference_fits', 'prescribed_displacements'].includes(key)) actions.render();
  } else {
    setAppearance({ [key]: !state().appearance[key] });
  }
}, (key, event) => openProbeFieldPicker(key, event));
const appearanceBar = $('appearanceBar');
const studyAxisDock = document.createElement('div');
studyAxisDock.id = 'studyAxisDock';
studyAxisDock.className = 'study-axis-dock';
studyAxisDock.setAttribute('role', 'complementary');
studyAxisDock.setAttribute('aria-label', 'Study frame camera axes');
const studyAxisTitle = document.createElement('span');
studyAxisTitle.className = 'study-axis-title';
studyAxisTitle.textContent = 'Study axes';
studyAxisDock.append(studyAxisTitle);
studyAxisDock.hidden = true;
const compareAxisDock = document.createElement('div');
compareAxisDock.id = 'compareAxisDock';
compareAxisDock.className = 'study-axis-dock';
compareAxisDock.setAttribute('role', 'complementary');
compareAxisDock.setAttribute('aria-label', 'Comparison study frame camera axes');
const compareAxisTitle = document.createElement('span');
compareAxisTitle.className = 'study-axis-title';
compareAxisTitle.textContent = 'Study axes';
compareAxisDock.append(compareAxisTitle);
compareAxisDock.hidden = true;
const setupOverrideNote = document.createElement('div');
setupOverrideNote.id = 'setupOverrideNote';
setupOverrideNote.className = 'setup-override-note';
setupOverrideNote.textContent = 'View overrides active for setup visibility';
setupOverrideNote.hidden = true;
const stageTopRight = document.createElement('div');
stageTopRight.id = 'stageTopRight';
stageTopRight.className = 'stage-top-right';
const faceProbe = document.createElement('div');
faceProbe.id = 'faceProbe';
faceProbe.className = 'face-probe';
faceProbe.setAttribute('role', 'status');
faceProbe.setAttribute('aria-live', 'polite');
faceProbe.hidden = true;
stageTopRight.append(studyAxisDock, compareAxisDock, faceProbe);
viewportHost.parentElement.append(stageTopRight);
$('stageCorner').append(setupOverrideNote);
const glossaryRoot = $('glossaryPopover');
const toastNode = $('toast');
const modeSetup = $('modeSetup');
const modeResults = $('modeResults');
const modeCompare = $('modeCompare');

let studyAnnotationsVisible = true;
let resultAnnotationAssign = null; // { id, kind } | null
let resultAnnotationAssignKeyHandler = null;
const pendingAnnotationSaves = new Map();

function activeStudyRecord() {
  const s = state();
  return s.workspace.studies.find(({ id }) => id === s.study?.id) ?? s.study ?? null;
}

function getStudyAnnotations() {
  return normalizeStudyAnnotations(activeStudyRecord()?.annotations ?? []);
}

function setStudyAnnotationsLocal(studyId, nextList) {
  const normalized = normalizeStudyAnnotations(nextList);
  store.set((current) => ({
    study: current.study?.id === studyId ? { ...current.study, annotations: normalized } : current.study,
    workspace: {
      ...current.workspace,
      studies: current.workspace.studies.map((entry) => (
        entry.id === studyId ? { ...entry, annotations: normalized } : entry
      )),
    },
  }));
  return normalized;
}

function cancelResultAnnotationAssign() {
  viewer?.cancelAnnotationEdgePick?.();
  if (!resultAnnotationAssign) return;
  resultAnnotationAssign = null;
  viewer?.setResultProbePlacement?.(null);
  if (resultAnnotationAssignKeyHandler) {
    window.removeEventListener('keydown', resultAnnotationAssignKeyHandler, true);
    resultAnnotationAssignKeyHandler = null;
  }
  syncStudyAnnotationsViews();
}

function setupAnnotationsReady(s = state()) {
  return Boolean(
    s.mode === 'setup'
    && s.model
    && s.draft?.geometry_id
    && setupTask?.kind !== 'geometry',
  );
}

function activeAnnotationGeometryId(s = state()) {
  if (s.mode === 'setup') return s.draft?.geometry_id ?? null;
  if (s.mode === 'results') return s.run?.receipt?.geometry_id ?? null;
  return null;
}

/** Convert a viewer-local snap anchor into canonical study coordinates. */
function anchorToStudyFrame(anchor, s = state()) {
  if (!anchor || s.mode !== 'setup') return anchor;
  const placement = s.draft?.physical?.part_orientation ?? null;
  if (!placement) return anchor;
  return {
    ...anchor,
    point: orientationVectorOnPoint(placement, anchor.point),
    normal: Array.isArray(anchor.normal) ? orientedDirection(placement.rotation, anchor.normal) : anchor.normal,
  };
}

/** Convert stored study-frame viewer annotation items to Setup's source-CAD local frame. */
function viewerAnnotationsForSetup(items, placement) {
  if (!placement) return items;
  const offset = orientationStudyOffset(placement);
  return items.map((item) => ({
    ...item,
    point: sourcePointFromWorld(placement.rotation, placement.source_center_mm, item.point, offset),
  }));
}

function startResultAnnotationAssign(id, kind = 'bore') {
  cancelResultAnnotationAssign();
  const s = state();
  const geomId = activeAnnotationGeometryId(s);
  if (!viewer || !geomId) return;
  resultAnnotationAssign = { id, kind };
  resultAnnotationAssignKeyHandler = (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    cancelResultAnnotationAssign();
  };
  window.addEventListener('keydown', resultAnnotationAssignKeyHandler, true);
  viewer.setResultProbePlacement(({ hit } = {}) => {
    if (!hit) return;
    if (kind === 'edge' && hit.faceId != null) {
      viewer.setResultProbePlacement(null);
      const started = viewer.startAnnotationEdgePick(hit.faceId, {
        onPick: (rawAnchor) => {
          const anchor = anchorToStudyFrame(rawAnchor, state());
          cancelResultAnnotationAssign();
          studyAnnotations.assignAnchor(id, geomId, anchor);
        },
        onCancel: () => cancelResultAnnotationAssign(),
      });
      if (started) {
        toast(`Pick a highlighted edge on Face #${hit.faceId} (Esc to cancel).`);
        return;
      }
    }
    const rawAnchor = viewer.resolveAnnotationSnap(kind, hit);
    const anchor = anchorToStudyFrame(rawAnchor, state());
    cancelResultAnnotationAssign();
    studyAnnotations.assignAnchor(id, geomId, anchor);
  });
  toast(kind === 'edge'
    ? 'Click a face to highlight its edges (Esc to cancel).'
    : `Click a ${kind} on the model to place annotation (Esc to cancel).`);
  syncStudyAnnotationsViews();
}

function persistStudyAnnotations(studyId, nextList) {
  if (!studyId) return;
  const serialized = serializeStudyAnnotations(nextList);
  setStudyAnnotationsLocal(studyId, serialized);
  const previous = pendingAnnotationSaves.get(studyId) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(async () => {
      const saved = await api.saveStudyAnnotations(studyId, serialized);
      if (Array.isArray(saved?.annotations)) setStudyAnnotationsLocal(studyId, saved.annotations);
    })
    .catch((err) => {
      toast(`Could not save annotations: ${err.message}`);
    })
    .finally(() => {
      if (pendingAnnotationSaves.get(studyId) === next) pendingAnnotationSaves.delete(studyId);
    });
  pendingAnnotationSaves.set(studyId, next);
  syncStudyAnnotationsViews();
}

const studyAnnotations = {
  getAnnotations: getStudyAnnotations,
  getVisible: () => studyAnnotationsVisible,
  setVisible(next) {
    studyAnnotationsVisible = Boolean(next);
    syncStudyAnnotationsViews();
  },
  setAllDescriptionsVisible(next) {
    const studyId = activeStudyRecord()?.id;
    if (!studyId) return;
    const updated = getStudyAnnotations().map((ann) => ({ ...ann, show_description: Boolean(next) }));
    persistStudyAnnotations(studyId, updated);
  },
  createFromAnchor(kind, anchor, geometryId) {
    const studyId = activeStudyRecord()?.id;
    if (!studyId || !geometryId || !anchor) return;
    const list = getStudyAnnotations();
    const created = {
      id: newAnnotationId(),
      title: defaultAnnotationTitle(kind, list.length + 1),
      description: '',
      color: pickNextAnnotationColor(list),
      symbol: 'dot',
      show_description: true,
      visible: true,
      anchors: { [geometryId]: anchor },
    };
    persistStudyAnnotations(studyId, [...list, created]);
  },
  update(id, patch) {
    const studyId = activeStudyRecord()?.id;
    if (!studyId || !id) return;
    const updated = getStudyAnnotations().map((ann) => (ann.id === id ? { ...ann, ...patch } : ann));
    persistStudyAnnotations(studyId, updated);
  },
  assignAnchor(id, geometryId, anchor) {
    const studyId = activeStudyRecord()?.id;
    if (!studyId || !id || !geometryId || !anchor) return;
    const updated = getStudyAnnotations().map((ann) => (
      ann.id === id ? { ...ann, anchors: { ...ann.anchors, [geometryId]: anchor } } : ann
    ));
    persistStudyAnnotations(studyId, updated);
  },
  remove(id) {
    const studyId = activeStudyRecord()?.id;
    if (!studyId || !id) return;
    if (resultAnnotationAssign?.id === id) cancelResultAnnotationAssign();
    const updated = getStudyAnnotations().filter((ann) => ann.id !== id);
    persistStudyAnnotations(studyId, updated);
  },
  clearAll() {
    const studyId = activeStudyRecord()?.id;
    if (!studyId) return;
    cancelResultAnnotationAssign();
    persistStudyAnnotations(studyId, []);
  },
};

const annotationDrawerCallbacks = {
  mode: 'results',
  onToggleAllVisible: (next) => studyAnnotations.setVisible(next),
  onToggleAllDescriptions: (next) => studyAnnotations.setAllDescriptionsVisible(next),
  onUpdate: (id, patch) => studyAnnotations.update(id, patch),
  onDelete: (id) => studyAnnotations.remove(id),
  onClearAll: () => studyAnnotations.clearAll(),
  onStartAssign: (id, _side, kind) => startResultAnnotationAssign(id, kind),
  onCancelAssign: () => cancelResultAnnotationAssign(),
};

const resultAnnotationsDrawer = resultAnnotationsDrawerEl
  ? createStudyAnnotationsDrawer(resultAnnotationsDrawerEl, annotationDrawerCallbacks)
  : null;

const setupAnnotationsDrawer = setupAnnotationsDrawerEl
  ? createStudyAnnotationsDrawer(setupAnnotationsDrawerEl, annotationDrawerCallbacks)
  : null;

function syncStudyAnnotationsViews() {
  const s = state();
  const list = getStudyAnnotations();
  const geomId = activeAnnotationGeometryId(s);
  const drawerPayload = {
    annotations: list,
    visible: studyAnnotationsVisible,
    geometryId: geomId,
    pendingAssign: resultAnnotationAssign ? { id: resultAnnotationAssign.id, side: 'results' } : null,
  };
  if (s.mode === 'results') {
    viewer?.setStudyAnnotations?.(viewerAnnotationItemsForGeometry(list, geomId));
    viewer?.setStudyAnnotationsVisible?.(studyAnnotationsVisible);
  } else if (s.mode === 'setup') {
    if (setupAnnotationsReady(s)) {
      const items = viewerAnnotationItemsForGeometry(list, geomId);
      const placement = s.draft?.physical?.part_orientation ?? null;
      viewer?.setStudyAnnotations?.(viewerAnnotationsForSetup(items, placement));
      viewer?.setStudyAnnotationsVisible?.(studyAnnotationsVisible);
      // Single part and assembly share the context-aware setup radial; the
      // assembly adds assembly-only slices inside setup-radial.js. Exception:
      // during the assembly Connections task the viewport right-click stays
      // owned by the Connections window's manual two-face-pair gesture, so the
      // radial does not register there.
      viewer?.setResultContextPick?.(
        setupTask?.kind === 'connections' ? null : (payload) => openSetupRadial(payload),
      );
    } else {
      viewer?.setStudyAnnotations?.([]);
      if (s.model && s.draft?.geometry_id) {
        viewer?.setResultContextPick?.((payload) => openSetupRadial(payload));
      } else {
        viewer?.setResultContextPick?.(null);
      }
    }
  }
  resultAnnotationsDrawer?.render(drawerPayload);
  setupAnnotationsDrawer?.render(drawerPayload);
  compareController?.syncStudyAnnotations?.();
}

const compareController = createCompareController({
  stageEl: $('compareStage'),
  drawerEl: $('compareDrawer'),
  railEl: $('compareRail'),
  axisHost: compareAxisDock,
  getStudy: () => {
    const s = state();
    return s.workspace.studies.find(({ id }) => id === s.study?.id) ?? s.study ?? null;
  },
  getPalette: () => state().palette,
  getAppearance: () => effectiveViewerAppearance({ ...state().appearance, ...pendingAppearancePreview }),
  getExaggeration: () => state().exaggeration,
  getOverlays: (runData, fieldId) => ({
    markers: markersFromSummary(runData?.summary, fieldId),
    forceVectors: resultForceVectors(runData),
    offsetLoad: viewerOffsetSpec(runData?.receipt?.physical?.offset_load),
    rigidWalls: rigidWallsForRun(runData),
    ...runMotionOverlays(runData),
  }),
  onBaselineUpdated: (updatedStudyId, baselineRunId, baselineRunExplicit) => {
    store.set((current) => ({
      study: current.study?.id === updatedStudyId
        ? { ...current.study, baseline_run_id: baselineRunId, baseline_run_explicit: baselineRunExplicit }
        : current.study,
      workspace: {
        ...current.workspace,
        studies: current.workspace.studies.map((entry) => (
          entry.id === updatedStudyId
            ? { ...entry, baseline_run_id: baselineRunId, baseline_run_explicit: baselineRunExplicit }
            : entry
        )),
      },
    }));
  },
  onStateChange: () => {
    renderAll(state());
    rememberLastLocation(state());
  },
  onToast: (message) => toast(message),
  onPersistRunProbes: persistRunProbes,
  studyAnnotations,
  onBeforeLoadRunProbes: waitForProbeSaves,
});
const inspectOpenedMesh = $('inspectOpenedMesh');
function diagnosticGuides(s, { printDirections = true } = {}) {
  const run = s.mode === 'results' ? s.run : null;
  return {
    forceVectors: run && !run.error ? resultForceVectors(run) : null,
    layerFrames: printDirections ? layerFramesTarget(s) : [],
  };
}
const openMeshInspection = createMeshInspection($('meshInspection'));
inspectOpenedMesh.addEventListener('click', () => {
  const s = state();
  const target = meshInspectionTarget(s);
  if (target) void openMeshInspection(target.id, target.name, { guides: diagnosticGuides(s, { printDirections: false }) });
});
const inspectResultPeaks = $('inspectResultPeaks');
const openResultPeaks = createResultsDiagnostics($('resultPeaks'), {
  onPaletteChange: (id) => actions.setPalette(id),
});
const openConnectionDiagnostics = createConnectionDiagnostics($('connectionDiagnostics'), {
  onInspectInMain: (pairKey, bodyIds) => {
    actions.openResultConnectionPair(pairKey);
    if (bodyIds?.length) actions.focusResultInstances(bodyIds);
  },
});
inspectResultPeaks.addEventListener('click', () => {
  const s = state();
  const target = resultsDiagnosticsTarget(s);
  if (!target) return;
  void openResultPeaks({
    ...target,
    studyId: s.study?.id ?? null,
    runId: target.id,
    palette: s.palette,
    paletteChoices: s.paletteChoices,
    triangleBudget: s.run?.triangleBudget ?? null,
    unlimitedBudget: s.run?.unlimitedBudget === true,
    initialGeometry:
      s.run?.receipt?.id === target.id && s.run?.exterior?.points && s.run?.exterior?.triangles
        ? {
            points: s.run.exterior.points,
            triangles: s.run.exterior.triangles,
            face_ids: s.run.exterior.face_ids,
          }
        : null,
    guides: diagnosticGuides(s),
    bodies: (() => {
      const names = resolveResultInstanceNames(s);
      const instances = s.run?.summary?.assembly?.instances ?? [];
      if (!instances.length)
        return new Map([[0, {
          name: 'Part',
          material: s.run?.receipt?.physical?.material?.name ?? null,
        }]]);
      return new Map(instances.map(({ instance_id: id, material }) => [id, {
        name: names.get(id),
        material,
      }]));
    })(),
  });
});

const studyViewSelect = $('studyRunSelect');
const studyButton = $('studyButton');
const pickBanner = $('pickBanner');

/** @type {Record<string, Function>} */
const actions = {};
const launch = createLaunchScreen(launchRoot, actions);
const setupPanel = createSetupDrawer(setupDrawerBody, actions);
const previousSetupWindow = createPreviousSetupWindow({
  node: $('previousSetup'),
  toggle: $('previousSetupButton'),
  stageHost: stage,
});
const setupLedger = createSetupLedger($('setupLedger'), actions, (id, signal) => api.run(id, { signal }), {
  previousSetupWindow,
});
const renderResultSetupLedger = createResultSetupLedger(resultSetupDrawer);
const offsetWorkflowPanel = createOffsetWorkflowPanel(document.querySelector('.stage'), actions);
const armAssemblyPanel = createArmAssemblyPanel(document.querySelector('.stage'), actions);
const mountingWorkflowPanel = createMountingWorkflowPanel(document.querySelector('.stage'), actions);
const layerWorkflowPanel = createLayerWorkflowPanel(document.querySelector('.stage'), actions);
const setupTaskHeader = createSetupTaskHeader($('setupTaskBar'), actions, {
  stageHost: stage,
  drawerHost: $('leftDrawer'),
  editorEl: $('setupEditorWindow'),
  workflowEls: [offsetWorkflowPanel.el, armAssemblyPanel.el],
});
const resultScopePanel = createResultScopePanel(resultScopeDrawer, actions);
// Move the existing controls into the stage panel once. panels.js continues
// to own their rendering and events; there is no second arm-state controller.
const builder = setupPanel.builder;
offsetWorkflowPanel.slots.bore.append(builder.boreFrameArea);
offsetWorkflowPanel.slots.shoulder.append(builder.shoulderArea);
offsetWorkflowPanel.slots.contact.append(builder.contactArea);
offsetWorkflowPanel.slots.tail.append(builder.tailContactArea);
armAssemblyPanel.slots.armHint.append(builder.armHint);
armAssemblyPanel.slots.armRows.append(builder.armRows);
armAssemblyPanel.slots.armButtons.append(builder.armButtonsRow);
armAssemblyPanel.slots.rotation.append(builder.rotationField);
armAssemblyPanel.slots.preview.append(builder.offsetPreview);
armAssemblyPanel.slots.suggest.append(builder.suggestArea);
const resultsPanel = createResultsDrawer({
  summary: resultSummaryDrawer,
  checks: resultChecksDrawer,
  receipt: resultReceiptDrawer,
}, legendRoot, actions);
const resultBodiesPanel = createResultBodiesDrawer(resultBodiesDrawerEl, {
  focusResultInstance: (id) => actions.focusResultInstance(id),
  previewResultInstance: (id) => actions.previewResultInstance(id),
  setResultMaterialVisible: (name, visible) => actions.setResultMaterialVisible(name, visible),
  setResultBodyVisible: (id, visible) => actions.setResultBodyVisible(id, visible),
  editResultMaterialLook: (name, patch) => actions.editResultMaterialLook(name, patch),
  showInspector: (payload) => showResultInspector(payload, 'bodies'),
  hideInspector: () => hideResultInspector('bodies'),
});
const resultConnectionsPanel = createResultConnectionsDrawer(resultConnectionsDrawerEl, {
  setOverlay: (overlay) => {
    if (!viewer || typeof viewer.setConnectionOverlay !== 'function') return;
    viewer.setConnectionOverlay(overlay);
  },
  setAppearance: (patch) => actions.setAppearance(patch),
  setPalette: (paletteId) => actions.setPalette(paletteId),
  focusResultInstances: (ids) => actions.focusResultInstances(ids),
  isActive: () => resultsDrawerView === resultConnectionsDrawerEl,
  showInspector: (payload) => showResultInspector(payload, 'connections'),
  hideInspector: () => hideResultInspector('connections'),
  openDiagnostics: () => {
    const s = state();
    if (s.mode !== 'results' || !s.run?.summary?.assembly?.connections?.length) return;
    void openConnectionDiagnostics({
      run: s.run,
      nameMap: resolveResultInstanceNames(s),
      guides: diagnosticGuides(s),
    });
  },
});
const resultNotesPanel = createResultNotesDrawer(resultNotesDrawerEl, {
  copyWithSelfWeight: () => copyToDraft({ includeSelfWeight: true }),
  inspectResultBody: (id) => actions.inspectResultBody(id),
  previewResultInstance: (id) => actions.previewResultInstance(id),
});
const resultFieldViewPanel = createFieldViewDrawer(resultFieldViewDrawerEl, {
  setFieldFilter: (filter) => actions.setFieldFilter(filter),
  setResultScaleMode: (mode) => actions.setResultScaleMode(mode),
  setAppearance: (patch) => actions.setAppearance(patch),
});
const appearance = createAppearanceBar(appearanceBar, resultAppearanceDrawerEl, actions);
const subBar = createSubBar($('subBar'), actions);
const jobPill = createJobPill($('jobPill'), $('jobStatus'), actions, openMeshInspection);
const glossary = createGlossary(glossaryRoot);
const cheatsheetPopover = createCheatsheetPopover($('cheatsheetPopover'), intuitionUnitSystem);
const subdivision = createSubdivisionDialog({
  async preview(context, dimensions, signal) {
    if (!(await saveBeforeLeaving())) throw new Error('Save this setup before subdividing.');
    const draft = state().draft;
    if (draft?.id !== context.draftId || draft.geometry_id !== context.geometryId)
      throw new Error('The setup changed. Reopen Subdivide face.');
    context.version = draft.version;
    context.isPrintBed = draft.physical.layer_orientation?.face === context.face;
    return api.previewSubdivision(context.draftId, {
      version: context.version, face: context.face, ...dimensions,
    }, { signal });
  },
  async apply(context, dimensions, fixedCells, clearPrintBed) {
    const response = await api.applySubdivision(context.draftId, {
      version: context.version, face: context.face, ...dimensions, fixed_cells: fixedCells,
      clear_print_bed: clearPrintBed,
    });
    await showSubdivisionRevision(response);
  },
});
async function buildWorkshopRequest(draftId, body, { includeDiscard = false } = {}) {
  if (!(await saveBeforeLeaving())) throw new Error('Save this setup before editing faces.');
  const draft = state().draft;
  if (draft?.id !== draftId) throw new Error('The setup changed. Reopen the face workshop.');
  const placement = currentOrientationPreview(state());
  const sourceOperations = (operations) => operations.map((op) => ({
    ...op,
    planes: (op.planes ?? []).map(({ origin, normal }) => ({
      origin: pointToSource(origin, placement),
      normal: directionToSource(normal, placement),
    })),
    targets: (op.targets ?? []).map((target) => ({
      ...target,
      point: pointToSource(target.point, placement),
    })),
  }));
  return {
    version: draft.version,
    ...(body.body_edits ? {
      body_edits: body.body_edits.map((edit) => ({
        assembly_target: edit.assembly_target,
        operations: sourceOperations(edit.operations),
      })),
    } : { operations: sourceOperations(body.operations ?? []) }),
    ...(includeDiscard ? { discard_references: Boolean(body.discard_references) } : {}),
    ...(body.source_model_id ? { source_model_id: body.source_model_id } : {}),
    ...(placement ? { part_orientation: placement } : {}),
  };
}

const faceWorkshop = createFaceWorkshop({
  async preview(draftId, body, options = {}) {
    const payload = await buildWorkshopRequest(draftId, body);
    return api.previewFaceWorkshop(draftId, payload, options);
  },
  async apply(draftId, body) {
    const guided = Boolean(setupTask?.guided);
    const payload = await buildWorkshopRequest(draftId, body, { includeDiscard: true });
    const response = await api.applyFaceWorkshop(draftId, payload);
    await showSubdivisionRevision(response, { guided });
    return response;
  },
});

function showToastPopover(node) {
  if (typeof node.showPopover === 'function' && !node.matches(':popover-open')) {
    node.showPopover();
  }
}

function hideToastPopover(node) {
  if (typeof node.hidePopover === 'function' && node.matches(':popover-open')) {
    node.hidePopover();
  }
}

function toast(message, kind = 'info') {
  showToast(toastNode, message, kind, hideToastPopover);
  showToastPopover(toastNode);
}

function setViewerConnectionOverlay(overlay) {
  if (!viewer || typeof viewer.setConnectionOverlay !== 'function') return;
  viewer.setConnectionOverlay(overlay);
}

const connectionsWindowEl = $('connectionsWindow');
// Movable stage window for per-item Results inspectors (Bodies + Connections).
const resultInspectorWindow = createResultInspectorWindow(stage);
let resultProbesRunId = null;
let resultProbesHydrated = false;
let probeSaveSeq = 0;
const pendingProbeSaves = new Map();
function persistRunProbes(runId, serialized) {
  if (!runId) return Promise.resolve();
  const run = state().run;
  if (run?.receipt?.id === runId) run.receipt.probes = serialized;
  // Serialize writes per run and let navigation wait for them, so an immediate
  // Results ↔ Compare switch cannot rehydrate the previous probe record.
  const save = (pendingProbeSaves.get(runId) ?? Promise.resolve())
    .catch(() => {})
    .then(() => api.saveRunProbes(runId, serialized));
  pendingProbeSaves.set(runId, save);
  const seq = ++probeSaveSeq;
  void save.catch((error) => {
    if (seq === probeSaveSeq) toast(`Could not save probes: ${error.message}`, 'error');
  }).finally(() => {
    if (pendingProbeSaves.get(runId) === save) pendingProbeSaves.delete(runId);
  });
  return save;
}
async function waitForProbeSaves(runIds) {
  const ids = [...new Set(runIds ?? [])];
  const waitForCurrent = () => Promise.allSettled(ids.map((id) => pendingProbeSaves.get(id)).filter(Boolean));
  await waitForCurrent();
  // An interactive source view can queue another save while navigation waits.
  // Drain until the observed runs are stable rather than hydrating an older
  // snapshot over that newer edit.
  while (ids.some((id) => pendingProbeSaves.has(id))) await waitForCurrent();
}
const probeFieldSampler = createProbeFieldSampler({ api, getViewer: () => viewer });
const resultProbes = createResultProbesController(stage, {
  cardHost: resultProbesDrawerEl,
  floatingCard: false,
  allowSweeps: true,
  getAvailableFields: () => (state().run?.fields ?? [])
    .filter((field) => field.id && ![SETUP_SUPPORTS_FIELD, APPLIED_SUPPORTS_FIELD].includes(field.id)),
  onSampleField: (payload) => {
    const run = state().run;
    const runId = resultProbesRunId;
    if (!run || run.receipt.id !== runId) return null;
    return probeFieldSampler.sample({
      runId,
      ...payload,
      request: {
        maxTriangles: run.triangleBudget,
        unlimited: run.unlimitedBudget === true,
        scope: run.resultScope ?? null,
      },
    });
  },
  onSyncProbes: (probes) => viewer?.setResultProbes(probes),
  onSetLabelVisibility: (visible) => viewer?.setResultProbeLabelsVisible?.(visible),
  onSetOverlayVisibility: (visible) => viewer?.setResultProbeOverlaysVisible?.(Boolean(state().appearance.result_probes) && visible),
  onProbeChange: () => {
    renderOverlayLegend(state().appearance);
    requestAnimationFrame(() => renderAll(state()));
  },
  onCreateAnnotation: (kind, hit) => {
    const s = state();
    const geomId = activeAnnotationGeometryId(s);
    if (!geomId || !viewer) return;
    if (kind === 'edge' && hit?.faceId != null) {
      const started = viewer.startAnnotationEdgePick(hit.faceId, {
        onPick: (rawAnchor) => {
          const anchor = anchorToStudyFrame(rawAnchor, state());
          studyAnnotations.createFromAnchor('edge', anchor, geomId);
        },
      });
      if (started) {
        toast(`Pick a highlighted edge on Face #${hit.faceId} (Esc to cancel).`);
        return;
      }
    }
    const rawAnchor = viewer.resolveAnnotationSnap(kind, hit);
    const anchor = anchorToStudyFrame(rawAnchor, s);
    studyAnnotations.createFromAnchor(kind, anchor, geomId);
  },
  onComputeSweep: (options) => viewer?.computeProbeSweep(options) ?? null,
  onHighlightFace: (faceId) => viewer?.setResultSweepHighlightFace(faceId),
  onIsolateSweep: (spec) => viewer?.setResultSweepIsolation(spec),
  onPersistProbes: (serialized) => {
    const runId = state().run?.receipt?.id;
    if (runId && runId === resultProbesRunId) persistRunProbes(runId, serialized);
  },
});

const setupRadial = createSetupRadialController(stage, {
  onCreateAnnotation: (kind, hit) => {
    const s = state();
    const geomId = activeAnnotationGeometryId(s);
    if (!geomId || !viewer) return;
    if (kind === 'edge' && hit?.faceId != null) {
      const started = viewer.startAnnotationEdgePick(hit.faceId, {
        onPick: (rawAnchor) => {
          const anchor = anchorToStudyFrame(rawAnchor, state());
          studyAnnotations.createFromAnchor('edge', anchor, geomId);
        },
      });
      if (started) {
        toast(`Pick a highlighted edge on Face #${hit.faceId} (Esc to cancel).`);
        return;
      }
    }
    const rawAnchor = viewer.resolveAnnotationSnap(kind, hit);
    const anchor = anchorToStudyFrame(rawAnchor, s);
    studyAnnotations.createFromAnchor(kind, anchor, geomId);
  },
  onAction: (actionId, { faceId, face, hit, anchor, role }) => {
    const s = state();
    const physical = s.draft?.physical;
    if (!physical || faceId == null) return;
    if (actionId === 'support-by-id') return pickSupportFace(faceId, role || 'fixed', false);
    if (actionId === 'support-fixed') return pickSupportFace(faceId, 'fixed', false);
    if (actionId === 'support-pinned') return pickSupportFace(faceId, 'pinned_hole', false);
    if (actionId === 'support-sliding') return pickSupportFace(faceId, 'sliding_plane', false);
    if (actionId === 'support-elastic' && setupTask?.elasticSupportId) {
      return pickSupportFace(faceId, `elastic:${setupTask.elasticSupportId}`, false);
    }
    if (actionId === 'support-rigid-stop' && setupTask?.rigidStopId) {
      return pickSupportFace(faceId, `rigid_stop:${setupTask.rigidStopId}`, false);
    }
    if (actionId === 'support-rigid-stop-align' && setupTask?.rigidStopId) {
      return alignRigidWallToFace(setupTask.rigidStopId, faceId);
    }
    if (actionId === 'support-point') {
      return pickPointRestraint(faceId, hit?.undeformed ?? null);
    }
    if (actionId === 'support-clear-face') {
      if ((physical.fixed_faces ?? []).includes(faceId)) return pickSupportFace(faceId, 'fixed', false);
      if ((physical.pinned_hole_faces ?? []).includes(faceId)) return pickSupportFace(faceId, 'pinned_hole', false);
      if ((physical.sliding_plane_faces ?? []).includes(faceId)) return pickSupportFace(faceId, 'sliding_plane', false);
      return;
    }
    if (actionId === 'mount-backing' || actionId === 'mount-bore' || actionId === 'mount-seat') {
      if (!physical.screw_mount) return;
      const idx = setupTask?.mountScrew ?? 0;
      const targetId = actionId === 'mount-backing'
        ? 'mount:backing_faces'
        : `mount:screw:${idx}:${actionId === 'mount-bore' ? 'bore_faces' : 'seat_faces'}`;
      if (setupTask) setupTask = { ...setupTask, activeSupportTarget: targetId };
      return pickFaceForSupportTarget(faceId, targetId, false);
    }
    if (actionId === 'motion-toggle') return loadsWindow.pickMotionFace(faceId);
    if (actionId === 'load-toggle') return pickDirectLoad(physical, faceId, false);
    if (actionId === 'load-by-id') return pickDirectLoad(physical, faceId, false);
    if (actionId === 'load-new') {
      actions.addLoad?.();
      const updated = state().draft?.physical;
      if (updated) pickDirectLoad(updated, faceId, false);
      return;
    }
    if (actionId === 'load-clear') {
      // The active load is either the primary `load_faces` record or one
      // additional load; clear whichever the radial resolved.
      const activeId = setupTask?.activeLoad ?? null;
      if (activeId == null) return editPhysical({ load_faces: [] });
      return editPhysical({
        additional_loads: (physical.additional_loads ?? []).map((l) => (l.id === activeId ? { ...l, faces: [] } : l)),
      });
    }
    if (actionId === 'print-bed') return actions.pickBedFace(faceId);
    if (actionId === 'print-bed-assembly') return actions.setAssemblyPrintBed(faceId);
    if (actionId === 'print-flip') return actions.flipLayerNormal?.();
    if (actionId === 'geom-split') {
      // Assemblies split faces through the assembly-aware Face Workshop;
      // single part keeps its direct subdivision dialog.
      return s.model?.assembly ? actions.openFaceWorkshop?.() : beginSubdivision(faceId);
    }
    if (actionId === 'geom-align') {
      if (!face) return;
      const kind = face.type === 'Cylinder' ? 'bore' : 'face';
      orientationWindow.handleViewportReferenceSelect({
        kind,
        faceId,
        anchor,
      });
      return;
    }
    if (actionId === 'body-isolate') return toggleScopedBody(faceId);
    if (actionId === 'body-show-all') return clearScopedBodies();
    if (actionId === 'mesh-refine') {
      if (setupTask?.kind !== 'solver' && s.model?.assembly && physical.mesh_refinement) {
        // Outside the Mesh task the radial only offers this slice while a
        // refinement record exists; toggle the face directly on that record.
        return editPhysical(toggleRefinedFace(physical, faceId));
      }
      return actions.toggleRefinedFace(faceId, false, { autoEnable: true });
    }
    if (actionId === 'mesh-clear') {
      if (setupTask?.kind !== 'solver' && s.model?.assembly) {
        return clearRefinementFaces();
      }
      return actions.clearRefinementFaces?.();
    }
  },
});

function openSetupRadial(payload) {
  const s = state();
  if (s.mode !== 'setup' || !s.draft?.physical) return false;
  // Let Shift/Alt + right-click fall through to power-user modifier shortcuts.
  if (payload?.shiftKey || payload?.altKey) return false;
  const faceId = payload?.hit?.faceId;
  if (faceId == null) return false;
  const face = (s.model?.faces ?? []).find((entry) => entry.id === faceId) ?? null;
  const assembly = Boolean(s.model?.assembly);
  const instanceId = face?.instance_id ?? null;
  const scopedBodyIds = setupTask?.scopedBodyIds ?? null;
  const printBedReady = assembly
    && setupTask?.kind === 'print'
    && Number.isInteger(setupTask.printInstance)
    && instanceId === setupTask.printInstance
    && Boolean(s.draft.physical.assembly_assignments?.[instanceId]?.material?.layer_model);
  return setupRadial.open({
    anchor: payload.anchor,
    hit: payload.hit,
    ctx: {
      taskKind: setupTask?.kind ?? null,
      face,
      faceId,
      physical: s.draft.physical,
      assembly,
      bodyName: assembly && instanceId != null ? bodyDisplayName(s.model, instanceId) : null,
      scoped: Boolean(instanceId != null && scopedBodyIds?.has(instanceId)),
      scopedCount: scopedBodyIds?.size ?? 0,
      printBedReady,
      activeScrewMount: Boolean(s.draft.physical.screw_mount && setupTask?.activeSupportTarget?.startsWith('mount:')),
      activeElasticId: setupTask?.elasticSupportId ?? null,
      activeRigidStopId: setupTask?.rigidStopId ?? null,
      activeLoadId: setupTask?.activeLoad ?? null,
      loadMode: activeLoadMode(s.draft.physical),
      motionId: loadsWindow.activeMotionId(),
      canAnnotate: setupAnnotationsReady(s),
    },
  });
}
let resultInspectorOwner = null;
function hideResultInspector(owner) {
  if (resultInspectorOwner !== owner) return;
  resultInspectorWindow.hide();
  resultInspectorOwner = null;
}
/** One first-class window for both lists; closing clears either selection. */
function showResultInspector(payload, owner) {
  resultInspectorOwner = owner;
  resultInspectorWindow.show({
    ...payload,
    onClose: () => {
      resultInspectorOwner = null;
      resultBodiesPanel?.clearSelection();
      resultConnectionsPanel?.clearSelection();
    },
  });
}
const setupEditorRoot = $('setupEditorWindow');
const connectionsWindow = createConnectionsWindow(connectionsWindowEl, setupEditorRoot, {
  updateConnections(connections, connectionOrganization) {
    const draft = state().draft;
    if (!draft?.physical) return;
    const nextPhysical = { ...draft.physical, connections };
    const nextOrg = connectionOrganization ?? draft.connectionOrganization;
    ++editRevision;
    store.set({
      draft: { ...draft, physical: nextPhysical, connectionOrganization: nextOrg },
      draftSave: { status: 'dirty', message: '' },
    });
    refreshViewerSelections();
    scheduleSave();
  },
  setOverlay: setViewerConnectionOverlay,
  onAppearanceChange: () => syncLayerWindowAppearance(),
  previewFasteners(payload) {
    const s = state();
    const modelId = s.geometry?.model_id;
    if (!modelId) return Promise.reject(new Error('No model is loaded.'));
    return api.previewAssemblyFasteners(modelId, {
      ...payload,
      part_orientation: s.draft?.physical?.part_orientation ?? null,
    });
  },
  async imprintConnections() {
    if (!(await saveBeforeLeaving())) {
      toast('Save this setup before imprinting contact patches.', 'error');
      return;
    }
    const draft = state().draft;
    if (!draft?.id || !draft.physical?.connections?.length) return;
    const confirmed = await confirmAction(
      'Split larger mating CAD faces to match their contact patches? This saves a new STEP revision, switches this draft to it, and carries forward your loads, supports, and connection groups.',
      { title: 'Imprint contact patches?', confirmLabel: 'Imprint patches' },
    );
    if (!confirmed) return;
    toast('Imprinting contact patches into a new STEP revision…');
    try {
      const response = await api.imprintConnections(draft.id, { version: draft.version });
      await showSubdivisionRevision(response);
      const count = response.imprinted_count ?? 0;
      toast(`Imprinted ${count} contact ${count === 1 ? 'patch' : 'patches'} into a new STEP revision.`);
    } catch (error) {
      toast(error.message || 'Contact patches could not be imprinted.', 'error');
    }
  },
  toast,
});

const setupLayerRoot = $('setupLayerWindow');

const printWindow = createPrintWindow(setupLayerRoot, setupEditorRoot, {
  setPrintTarget(instanceId, targets) {
    if (!setupTask || setupTask.kind !== 'print') return;
    // A redraw can restore the group's representative after a pick on another copy.
    const previousTargets = setupTask.printTargets ?? [];
    const sameTargets = previousTargets.length === targets.length &&
      targets.every((id, index) => id === previousTargets[index]);
    if (!sameTargets) setupTask.printNotice = '';
    if (sameTargets && setupTask.printInstance === instanceId) return;
    setupTask.printInstance = instanceId;
    setupTask.printTargets = targets;
    if (!sameTargets) setupTaskHeader.render(state(), setupTask);
    syncLayerFrame();
  },
  setAssemblyPrintBed: (faceId) => actions.setAssemblyPrintBed(faceId),
  setAssemblyPrintConfiguration: (config, options) => actions.setAssemblyPrintConfiguration(config, options),
  setOverlay: setViewerConnectionOverlay,
  onAppearanceChange: () => syncLayerWindowAppearance(),
  toast,
});

const materialWindow = createMaterialWindow(setupLayerRoot, setupEditorRoot, {
  editPhysical: (patch) => editPhysical(patch),
  editMaterialAppearance: (ids, patch) => editMaterialAppearance(ids, patch),
  setOverlay: setViewerConnectionOverlay,
  toast,
});

const supportsWindow = createSupportsWindow(setupLayerRoot, setupEditorRoot, {
  pickFaceForTarget: (faceId, targetId, shiftKey = false) => pickFaceForSupportTarget(faceId, targetId, shiftKey),
  setActivePickTarget: (targetId, label, meta = {}) => {
    if (setupTask?.kind === 'supports') {
      setupTask = {
        ...setupTask,
        activeSupportTarget: targetId ?? null,
        activeSupportLabel: label || '',
        ...(meta.draftElasticPresetId ? { draftElasticPresetId: meta.draftElasticPresetId } : {}),
      };
    }
  },
  removeSupportFace: (role, faceId) =>
    editPhysical((physical) => role.startsWith('elastic:')
      ? toggleElasticFace(physical, role.slice(8), faceId)
      : role.startsWith('rigid_stop:')
        ? toggleRigidWallFace(physical, role.slice(11), faceId)
        : selectSupportFace(physical, faceId, role)),
  selectElasticSupport: (id) => {
    if (setupTask?.kind === 'supports') {
      setupTask = { ...setupTask, elasticSupportId: id, ...(id ? { rigidStopId: null, rigidStopAlignId: null } : {}), pointPickAxes: null };
    }
    actions.render();
  },
  addElasticSupport: (support) => {
    setupTask = {
      ...setupTask,
      activeSupportTarget: `elastic:${support.id}`,
      elasticSupportId: support.id,
      rigidStopId: null,
      rigidStopAlignId: null,
      pointPickAxes: null,
    };
    editPhysical((physical) => ({ ...physical, elastic_supports: [...(physical.elastic_supports ?? []), support] }));
  },
  editElasticSupport: (id, patch) => editPhysical((physical) => editElasticSupport(physical, id, patch)),
  removeElasticSupport: (id) => {
    if (setupTask?.elasticSupportId === id) {
      setupTask = { ...setupTask, elasticSupportId: null, activeSupportTarget: setupTask.activeSupportTarget === `elastic:${id}` ? null : setupTask.activeSupportTarget };
    }
    editPhysical((physical) => ({ ...physical, elastic_supports: physical.elastic_supports.filter((s) => s.id !== id) }));
  },
  clearElasticSupports: () => {
    if (setupTask?.kind === 'supports') {
      setupTask = { ...setupTask, elasticSupportId: null };
    }
    editPhysical({ elastic_supports: [] });
  },
  selectRigidStop: (id) => {
    if (setupTask?.kind === 'supports') {
      setupTask = {
        ...setupTask,
        rigidStopId: id,
        rigidStopAlignId: setupTask.rigidStopAlignId === id ? id : null,
        ...(id ? { elasticSupportId: null } : {}),
        pointPickAxes: null,
      };
    }
    syncRigidWalls();
    actions.render();
  },
  addRigidStop: (stop) => {
    setupTask = {
      ...setupTask,
      activeSupportTarget: `rigid_stop:${stop.id}`,
      rigidStopId: stop.id,
      rigidStopAlignId: stop.id,
      elasticSupportId: null,
      pointPickAxes: null,
    };
    editPhysical((physical) => ({ ...physical, rigid_stops: [...(physical.rigid_stops ?? []), stop] }));
  },
  editRigidStop: (id, patch) => editPhysical((physical) => editRigidWall(physical, id, patch)),
  removeRigidStop: (id) => {
    if (setupTask?.rigidStopId === id) {
      setupTask = {
        ...setupTask,
        rigidStopId: null,
        rigidStopAlignId: null,
        activeSupportTarget: setupTask.activeSupportTarget === `rigid_stop:${id}` ? null : setupTask.activeSupportTarget,
      };
    }
    editPhysical((physical) => ({ ...physical, rigid_stops: (physical.rigid_stops ?? []).filter((s) => s.id !== id) }));
  },
  clearRigidStops: () => {
    if (setupTask?.kind === 'supports') {
      setupTask = { ...setupTask, rigidStopId: null, rigidStopAlignId: null };
    }
    editPhysical({ rigid_stops: [] });
  },
  armRigidStopAlign: (id) => {
    if (setupTask?.kind === 'supports') {
      setupTask = { ...setupTask, rigidStopAlignId: id, rigidStopId: id ?? setupTask.rigidStopId, pointPickAxes: null };
    }
    actions.render();
  },
  syncRigidWalls: (viewState) => syncRigidWalls(viewState),
  clearSupportRole: (role) => clearSupportFaces(role),
  selectMountTarget: (screwIndex, pickField) => {
    if (setupTask?.kind === 'supports') {
      setupTask = {
        ...setupTask,
        mountScrew: screwIndex != null ? screwIndex : (setupTask.mountScrew ?? 0),
        mountPick: pickField ?? null,
      };
    }
  },
  createScrewMount: (mount) => {
    if (setupTask?.kind === 'supports') {
      setupTask = {
        ...setupTask,
        activeSupportTarget: 'mount:backing_faces',
        mountScrew: 0,
        mountPick: 'backing_faces',
        elasticSupportId: null,
        rigidStopId: null,
        rigidStopAlignId: null,
        pointPickAxes: null,
      };
    }
    // Non-destructive: never wipe other existing supports or constraints!
    editPhysical({ screw_mount: mount });
  },
  addMountScrew: () => {
    const mount = state().draft.physical.screw_mount;
    if (!mount) return;
    const screws = clampScrews(mount);
    const template = screws[setupTask?.mountScrew ?? 0] ?? screws[0];
    const nextIndex = screws.length;
    const screw = {
      ...newMountScrew(template?.family ?? 'metric'),
      force_n: template?.force_n ?? null,
      nominal_size: template?.nominal_size ?? null,
      shank_mm: template?.shank_mm ?? null,
      head_mm: template?.head_mm ?? null,
      angle_deg: template?.angle_deg ?? null,
      seating_offset_mm: template?.seating_offset_mm ?? null,
    };
    setupTask = {
      ...setupTask,
      mountScrew: nextIndex,
      mountPick: 'bore_faces',
      activeSupportTarget: `mount:screw:${nextIndex}:bore_faces`,
    };
    editPhysical({ screw_mount: { ...mount, screws: [...screws, screw] } });
  },
  addMatchingMountScrews: (matches) => {
    const physical = state().draft?.physical;
    const mount = physical?.screw_mount;
    if (!mount || !Array.isArray(matches) || !matches.length) return;
    const screws = clampScrews(mount);
    const template = screws[setupTask?.mountScrew ?? 0] ?? screws[0];
    const occupied = new Set([
      ...surfaceFaces(physical),
      ...physical.fixed_faces,
      ...physical.sliding_plane_faces,
      ...physical.pinned_hole_faces,
      ...elasticFaces(physical),
      ...rigidWallFaces(physical),
      ...clampFaces(mount),
      ...(physical.connections ?? []).flatMap((pair) => [
        pair.primaryFaceRef?.face_id,
        pair.secondaryFaceRef?.face_id,
      ]),
    ]);
    const added = [];
    for (const match of matches) {
      const bore = (match.bore_faces ?? []).filter((id) => !occupied.has(id));
      const seat = (match.seat_faces ?? []).filter((id) => !occupied.has(id));
      if (!bore.length || !seat.length) continue;
      if (bore.length !== (match.bore_faces?.length ?? 0) || seat.length !== (match.seat_faces?.length ?? 0)) continue;
      for (const id of [...bore, ...seat]) occupied.add(id);
      added.push({
        family: template.family,
        bore_faces: bore,
        seat_faces: seat,
        force_n: template.force_n ?? null,
        nominal_size: template.nominal_size ?? null,
        shank_mm: template.shank_mm ?? null,
        head_mm: template.head_mm ?? null,
        angle_deg: template.angle_deg ?? null,
        seating_offset_mm: template.seating_offset_mm ?? null,
      });
    }
    if (!added.length) return;
    const nextScrews = [...screws, ...added];
    editPhysical({ screw_mount: { ...mount, screws: nextScrews } });
    toast(`Added ${added.length} matching ${added.length === 1 ? 'screw' : 'screws'} (${nextScrews.length} total).`);
  },
  applyMountSettingsToAll: (sourceIdx = null) => {
    const mount = state().draft?.physical?.screw_mount;
    if (!mount) return;
    const screws = clampScrews(mount);
    if (screws.length <= 1) return;
    const sourceIndex = Number.isInteger(sourceIdx) ? sourceIdx : (setupTask?.mountScrew ?? 0);
    const template = screws[sourceIndex] ?? screws[0];
    const shared = {
      family: template.family,
      force_n: template.force_n ?? null,
      nominal_size: template.nominal_size ?? null,
      shank_mm: template.shank_mm ?? null,
      head_mm: template.head_mm ?? null,
      angle_deg: template.angle_deg ?? null,
      seating_offset_mm: template.seating_offset_mm ?? null,
    };
    editPhysical({
      screw_mount: {
        ...mount,
        screws: screws.map((screw) => ({ ...screw, ...shared })),
      },
    });
    const forceNote = template.force_n > 0 ? ` (${template.force_n} N)` : '';
    toast(`Applied Screw ${sourceIndex + 1} settings${forceNote} to all ${screws.length} screws.`);
  },
  removeMountScrew: (index = null) => {
    const mount = state().draft.physical.screw_mount;
    if (!mount) return;
    const screws = clampScrews(mount).slice();
    if (screws.length <= 1) return;
    const removeAt = Number.isInteger(index) ? index : (setupTask?.mountScrew ?? 0);
    screws.splice(removeAt, 1);
    const current = setupTask?.mountScrew ?? 0;
    const nextIdx = Math.max(0, current > removeAt ? current - 1 : Math.min(current, screws.length - 1));
    const currentPick = setupTask?.mountPick ?? 'bore_faces';
    const nextTarget = currentPick === 'backing_faces'
      ? 'mount:backing_faces'
      : `mount:screw:${nextIdx}:${currentPick}`;
    if (setupTask) {
      setupTask = { ...setupTask, mountScrew: nextIdx, activeSupportTarget: nextTarget };
    }
    editPhysical({ screw_mount: { ...mount, screws } });
  },
  editScrewMount: (edited, screwIndex = null) => {
    if (!edited) {
      if (setupTask?.kind === 'supports') {
        setupTask = {
          ...setupTask,
          mountScrew: 0,
          mountPick: null,
          activeSupportTarget: setupTask.activeSupportTarget?.startsWith('mount:') ? null : setupTask.activeSupportTarget,
        };
      }
      editPhysical({ screw_mount: null });
      return;
    }
    const targetIdx = Number.isInteger(screwIndex) ? screwIndex : (setupTask?.mountScrew ?? 0);
    const mount = updateClampScrew(state().draft.physical.screw_mount, targetIdx, edited);
    // Non-destructive: preserve all other supports and constraints!
    editPhysical({ screw_mount: mount });
  },
  previewScrewMount: (mount, screwIndex = 0, excludeFaces = []) => api.previewScrewMount(
    state().geometry.model_id, mount, screwIndex, state().draft.physical.part_orientation, excludeFaces,
  ),
  pickPointRestraint: (axes) => actions.pickPointRestraint(axes),
  setPointPickAxes: (axes) => actions.setPointPickAxes(axes),
  removePointRestraint: (index) => actions.removePointRestraint(index),
  clearPointRestraints: () => actions.clearPointRestraints(),
  clearScopedBodies: () => clearScopedBodies(),
  setOverlay: setViewerConnectionOverlay,
  onAppearanceChange: () => syncLayerWindowAppearance(),
});

let loadModeOverride = null; // transient 'direct' | 'offset' | 'prescribed' | 'interference'

function activeLoadMode(physical) {
  if (!physical) return 'direct';
  if (physical.offset_load) return 'offset';
  if (loadModeOverride === 'prescribed' || loadModeOverride === 'interference' || loadModeOverride === 'direct') {
    return loadModeOverride;
  }
  if ((physical.interference_fits ?? []).some((item) => item?.enabled !== false)) return 'interference';
  if ((physical.prescribed_displacements ?? []).some((item) => item?.enabled !== false)) return 'prescribed';
  return 'direct';
}

const loadsWindow = createLoadsWindow(setupLayerRoot, setupEditorRoot, {
  editPhysical: (patch) => editPhysical(patch),
  pickAssemblyLoad: (id) => actions.pickAssemblyLoad(id),
  pickFace: (faceId, button, shiftKey) => actions.pickFace(faceId, button, shiftKey),
  removeLoadFace: (faceId) => actions.removeFaceRole('loaded', faceId),
  clearPrimaryLoadFaces: () => editPhysical({ load_faces: [] }),
  clearScopedBodies: () => clearScopedBodies(),
  setOverlay: setViewerConnectionOverlay,
  onAppearanceChange: () => syncLayerWindowAppearance(),
  motionPreview: setupPanel.motionPreview,
  previousFitForRevision: () => setupLedger.previousFitForRevision(),
  motionAppearance: () => setupAppearance({ ...state().appearance, ...pendingAppearancePreview }),
  setBoreSection: (distance) => viewer?.setBoreSection?.(distance),
  onMotionOverlayChange: () => syncMotionOverlays(),
  matchedFaces: (faceId) => resolveMatchedFaces(state().model, faceId).faceIds,
  notice: (message) => toast(message),
  selectCylindricalFaces: (payload = {}) => {
    const modelId = state().model?.id ?? state().draft?.model_id;
    if (!modelId) return Promise.reject(new Error('Load a model before auto-detecting exterior faces.'));
    return api.selectCylindricalFaces(modelId, payload);
  },
});

const meshWindow = createMeshWindow(setupLayerRoot, setupEditorRoot, {
  editPhysical: (patch) => editPhysical(patch),
  toast: (message, kind) => toast(message, kind),
  setRefinementEnabled: (enabled) => actions.setRefinementEnabled(enabled),
  setRefinementPicking: (enabled) => {
    refinementPickActive = enabled;
    actions.render();
  },
  toggleRefinedFace: (faceId, shiftKey) => {
    const prev = refinementPickActive;
    refinementPickActive = true;
    actions.toggleRefinedFace(faceId, shiftKey);
    refinementPickActive = prev;
  },
  clearRefinementFaces: () => actions.clearRefinementFaces(),
  toggleScopedBodyId: (instanceId) => toggleScopedBodyId(instanceId),
  clearScopedBodies: () => clearScopedBodies(),
  setOverlay: setViewerConnectionOverlay,
  onAppearanceChange: () => syncLayerWindowAppearance(),
});

let orientationHoverPreview = null; // transient radial-hover part_orientation preview
let orientationPickConfig = { mode: 'auto', pendingPoints: [] };

const orientationWindow = createOrientationWindow(setupLayerRoot, setupEditorRoot, stage, {
  applyOrientation: (orientation) => {
    orientationHoverPreview = null;
    commitPartOrientation(orientation, { silent: true });
  },
  previewOrientation: (orientation) => {
    orientationHoverPreview = orientation ?? null;
    syncOrientationWorkflow();
    syncLayerFrame();
    syncLoadGuides();
  },
  setPickConfig: (config) => {
    orientationPickConfig = config ?? { mode: 'auto', pendingPoints: [] };
    if (viewer && state().mode === 'setup') viewer.setAppearance(setupAppearance(state().appearance));
    syncOrientationWorkflow();
  },
  setHighlightRule: (rule) => {
    if (!viewer) return;
    if (!rule) {
      viewer.setSetupEdgeHover?.(null);
      viewer.setSetupFaceHover?.(null);
      return;
    }
    const ref = rule.reference;
    if (ref?.kind === 'edge' && Number.isInteger(ref.edge_id)) {
      viewer.setSetupFaceHover?.(null);
      viewer.setSetupEdgeHover?.(ref.edge_id);
    } else if ((ref?.kind === 'face' || ref?.kind === 'cylinder') && Number.isInteger(ref.face_id)) {
      viewer.setSetupEdgeHover?.(null);
      viewer.setSetupFaceHover?.(ref.face_id);
    } else {
      viewer.setSetupEdgeHover?.(null);
      viewer.setSetupFaceHover?.(null);
    }
  },
  getSourceCenter: () => boundsCenter(state().model?.bounds),
  getRotatedBoundsCenter: (rotation, sourceCenter) =>
    boundsCenter(viewer?.getRotatedBounds(rotation, sourceCenter)),
  getFaceNormal: (faceId) => viewer?.faceNormal(faceId) ?? null,
  pointToSource: (worldPoint) => pointToSource(worldPoint, currentOrientationPreview()),
  setOverlay: setViewerConnectionOverlay,
  onAppearanceChange: () => syncLayerWindowAppearance(),
  toast,
});

const secondaryLayerWindows = [orientationWindow, printWindow, materialWindow, supportsWindow, loadsWindow, meshWindow];

function activeLayerWindow(s = state()) {
  if (s.mode !== 'setup' || !setupTask || !s.model || !s.draft?.physical) return null;
  if (setupTask.kind === 'geometry') return orientationWindow;
  if (setupTask.kind === 'connections' && s.model.assembly) return connectionsWindow;
  if (setupTask.kind === 'print' && s.model.assembly) return printWindow;
  if (setupTask.kind === 'material' && s.model.assembly) return materialWindow;
  if (setupTask.kind === 'supports' && !mountingStep) return supportsWindow;
  if (setupTask.kind === 'loads' && !s.draft.physical.offset_load) return loadsWindow;
  if (setupTask.kind === 'solver') return meshWindow;
  return null;
}

const RIGHT_WINDOW_WIDTH_KEY = 'pc.setupWindowWidth';
const RIGHT_WINDOW_DEFAULT_WIDTH = 380;
const RIGHT_WINDOW_MIN_WIDTH = 240;
const RIGHT_WINDOW_MAX_WIDTH = 640;
let rightWindowWidth = RIGHT_WINDOW_DEFAULT_WIDTH;
try {
  const saved = Number(localStorage.getItem(RIGHT_WINDOW_WIDTH_KEY));
  if (Number.isFinite(saved) && saved >= RIGHT_WINDOW_MIN_WIDTH && saved <= RIGHT_WINDOW_MAX_WIDTH) {
    rightWindowWidth = Math.round(saved);
    stage.style.setProperty('--right-window-width', `${rightWindowWidth}px`);
  }
} catch { /* ignore storage errors */ }

const rightWindowResizer = document.createElement('div');
rightWindowResizer.id = 'rightWindowResizer';
rightWindowResizer.className = 'window-resizer';
rightWindowResizer.title = 'Drag to resize window · double-click to reset';
rightWindowResizer.hidden = true;
stage.append(rightWindowResizer);

/** The right-side layer window currently docked in the stage, if any. */
const activeRightWindow = () => (!connectionsWindowEl.hidden
  ? connectionsWindowEl
  : !setupLayerRoot.hidden
    ? setupLayerRoot
    : null);

function syncRightWindowInset() {
  const activeRight = activeRightWindow();
  const isCollapsed = Boolean(activeRight?.classList.contains('collapsed'));
  const measured = activeRight?.offsetWidth || 0;
  const width = !activeRight
    ? 0
    : isCollapsed
      ? (measured || 192)
      : (measured || rightWindowWidth);
  const inset = activeRight ? width + 24 : 12;
  stage.style.setProperty('--right-window-inset', `${inset}px`);
  rightWindowResizer.hidden = !activeRight || isCollapsed;
  if (!rightWindowResizer.hidden) {
    rightWindowResizer.style.right = `${width + 8}px`;
  }
}

// Dragging the resizer re-sizes the active right-side layer window between the
// shared min/max; double-click resets to the default width. Pointer plumbing,
// persistence, and the double-click reset live in makeDraggable.
makeDraggable(rightWindowResizer, {
  dragClass: 'dragging',
  bodyClass: 'drawer-resizing',
  guard: () => {
    const activeRight = activeRightWindow();
    return !activeRight || activeRight.classList.contains('collapsed');
  },
  storageKey: RIGHT_WINDOW_WIDTH_KEY,
  deserialize: (raw) => {
    const saved = Number(raw);
    return Number.isFinite(saved) ? saved : null;
  },
  serialize: String,
  persist: 'always',
  persistValue: () => rightWindowWidth,
  readOrigin: () => activeRightWindow().getBoundingClientRect().width,
  project: ({ dx, origin }) => origin - dx,
  clamp: (width) => {
    const maxWidth = Math.max(
      RIGHT_WINDOW_MIN_WIDTH,
      Math.min(RIGHT_WINDOW_MAX_WIDTH, Math.floor((stage.clientWidth || RIGHT_WINDOW_MAX_WIDTH + 48) - 48)),
    );
    return Math.round(Math.max(RIGHT_WINDOW_MIN_WIDTH, Math.min(maxWidth, width)));
  },
  apply: (width) => {
    if (width == null) {
      rightWindowWidth = RIGHT_WINDOW_DEFAULT_WIDTH;
      stage.style.removeProperty('--right-window-width');
      return;
    }
    rightWindowWidth = width;
    stage.style.setProperty('--right-window-width', `${width}px`);
    syncRightWindowInset();
  },
  onDragEnd: () => syncRightWindowInset(),
  onDoubleClickReset: () => syncRightWindowInset(),
});

const rightWindowObserver = new MutationObserver(syncRightWindowInset);
rightWindowObserver.observe(connectionsWindowEl, { attributes: true, attributeFilter: ['class', 'hidden'] });
rightWindowObserver.observe(setupLayerRoot, { attributes: true, attributeFilter: ['class', 'hidden'] });

// Movable floating stage windows (#setupEditorWindow and #setupTaskBar):
// dragging the window header repositions it within the stage; double-click resets.
function attachFloatingWindowDrag(
  windowEl,
  headSelector,
  storageKey,
  fallbackWidth = 336,
  isFloating = () => true,
  defaultPos = null,
) {
  const clampPos = (left, top) => {
    const hostRect = stage.getBoundingClientRect();
    const width = windowEl.offsetWidth || fallbackWidth;
    const maxX = Math.max(8, hostRect.width - 120);
    const minX = Math.min(8, -(width - 120));
    return {
      left: Math.round(Math.min(Math.max(left, minX), maxX)),
      top: Math.round(Math.min(Math.max(top, 8), Math.max(8, hostRect.height - 48))),
    };
  };

  const applyPos = (pos) => {
    if (!pos) {
      windowEl.style.left = '';
      windowEl.style.top = '';
      windowEl.style.bottom = '';
      windowEl.style.maxHeight = '';
      return;
    }
    windowEl.style.left = `${pos.left}px`;
    windowEl.style.top = `${pos.top}px`;
    windowEl.style.bottom = 'auto';
    if (pos.maxHeight != null) {
      windowEl.style.maxHeight = `${pos.maxHeight}px`;
    } else {
      windowEl.style.maxHeight = '';
    }
  };

  const drag = makeDraggable(windowEl, {
    handle: headSelector,
    guard: (event) => !isFloating() || Boolean(event.target.closest?.('button, input, select, a')),
    threshold: 3,
    storageKey,
    clamp: ({ left, top }) => clampPos(left, top),
    apply: applyPos,
    readOrigin: () => {
      const hostRect = stage.getBoundingClientRect();
      const rect = windowEl.getBoundingClientRect();
      return { left: rect.left - hostRect.left, top: rect.top - hostRect.top };
    },
  });

  const apply = () => {
    if (windowEl.hidden || !isFloating()) {
      if (!isFloating()) {
        // Non-floating layouts use CSS positioning; the saved position is
        // kept for the next floating period.
        applyPos(null);
      }
      return;
    }
    const pos = drag.value();
    if (!pos) {
      const computed = defaultPos ? defaultPos() : null;
      if (computed) {
        const clamped = clampPos(computed.left, computed.top);
        applyPos({
          ...clamped,
          maxHeight: computed.maxHeight ?? null,
        });
      } else {
        applyPos(null);
      }
      return;
    }
    drag.setValue(clampPos(pos.left, pos.top));
  };

  const observer = new MutationObserver(apply);
  observer.observe(windowEl, { attributes: true, attributeFilter: ['hidden', 'class'] });

  return apply;
}

const setupTaskBarEl = $('setupTaskBar');
const defaultSetupEditorPos = () => {
  if (setupTaskBarEl.hidden || !setupTaskBarEl.classList.contains('setup-task-window')) return null;
  const hostRect = stage.getBoundingClientRect();
  const taskRect = setupTaskBarEl.getBoundingClientRect();
  if (!hostRect.height || !taskRect.height) return null;
  const gap = 8;
  const taskTop = taskRect.top - hostRect.top;
  const taskBottom = taskRect.bottom - hostRect.top;
  const taskLeft = taskRect.left - hostRect.left;
  // Default bottom-left guide doesn't overlap CSS top: 52px; only move below
  // when the guide sits in the upper area where the editor would cover it.
  if (taskTop > 180) return null;
  const availableBelow = hostRect.height - (taskBottom + gap) - 12;
  if (availableBelow < 180) return null;
  return {
    left: taskLeft,
    top: taskBottom + gap,
    maxHeight: Math.round(availableBelow),
  };
};
const applySetupEditorPosition = attachFloatingWindowDrag(
  setupEditorRoot,
  '.mat-editor-head',
  'pc.setupEditorPos',
  336,
  () => true,
  defaultSetupEditorPos,
);
if (setupTaskBarEl && typeof ResizeObserver !== 'undefined') {
  let pendingEditorPosFrame = 0;
  const syncEditorBelowGuide = () => {
    if (setupEditorRoot.hidden || pendingEditorPosFrame) return;
    // Only auto-follow when the user hasn't dragged the editor to a custom spot.
    try {
      if (localStorage.getItem('pc.setupEditorPos')) return;
    } catch { /* ignore storage errors */ }
    pendingEditorPosFrame = requestAnimationFrame(() => {
      pendingEditorPosFrame = 0;
      if (setupEditorRoot.hidden) return;
      try {
        if (localStorage.getItem('pc.setupEditorPos')) return;
      } catch { /* ignore storage errors */ }
      applySetupEditorPosition();
    });
  };
  new ResizeObserver(syncEditorBelowGuide).observe(setupTaskBarEl);
}
const applySetupTaskPosition = attachFloatingWindowDrag(
  setupTaskBarEl,
  '.setup-task-head',
  'pc.setupTaskPos',
  360,
  () => setupTaskBarEl.classList.contains('setup-task-window'),
);
const applyWorkflowPositions = [
  ['.layer-workflow', 'pc.layerWindowPos'],
  ['.load-workflow', 'pc.loadWindowPos'],
  ['.arm-assembly-workflow', 'pc.armWindowPos'],
].map(([selector, key]) => {
  const node = stage.querySelector(selector);
  return node ? attachFloatingWindowDrag(node, '.guided-header', key, 360) : () => {};
});

/* ------------------------------------------------------------------ */
/* Viewer (lazy)                                                       */
/* ------------------------------------------------------------------ */

let viewer = null;
let viewerLoading = null;
let viewerGeometryKey = null;
let resultCameraKey = null;

// Setup guidance is deliberately presentation-only. Physical selections stay
// in the versioned draft; these two values only choose the current gesture
// meaning and which already-real controls are visible in the viewport.
let offsetStep = 'direct'; // active load task, 'done', or direct loading
let mountingStep = null; // independent mounting breakout; never an offset stage
let supportMode = 'fixed'; // 'fixed' | 'coupled'
let layerPickActive = false;
let refinementPickActive = false;
let hoveredFaceId = null;
let setupTask = null;
let setupView = 'setupLedger';
let guideOnImport = false;
let meshSeedDraftId = null;

function resetSetupGuidance(physical) {
  offsetStep = physical?.offset_load ? 'done' : 'direct';
  loadModeOverride = null;
  mountingStep = null;
  refinementPickActive = false;
  supportMode = physical?.pinned_hole_faces?.length ? 'pinned_hole' : 'fixed';
  layerPickActive = false;
  hoveredFaceId = null;
  orientationHoverPreview = null;
  viewer?.setSetupFaceHover?.(null);
  viewer?.setSetupEdgeHover?.(null);
}

/** Hand selection ownership to one task without changing any physical choices. */
function claimSetupTask(task) {
  if (task !== 'shaft') offsetStep = state().draft?.physical?.offset_load ? 'done' : 'direct';
  if (task !== 'mounting') mountingStep = null;
  if (task !== 'layer') layerPickActive = false;
  if (task !== 'refinement') refinementPickActive = false;
}

function setOffsetStep(step) {
  if (!['direct', 'done', 'arms', ...OFFSET_STAGES].includes(step)) return;
  claimSetupTask('shaft');
  offsetStep = step;
  actions.render();
}

/** Show the CAD face under the pointer only while setup inspection is active. */
function showFaceProbe(faceId) {
  hoveredFaceId = faceId;
  const s = state();
  const setup = s.screen === 'study' && s.mode === 'setup';
  const face = s.model?.faces?.find((entry) => entry.id === faceId);
  const win = setup ? activeLayerWindow(s) : null;
  const hoverInfo = win?.handleViewportHover ? win.handleViewportHover(faceId) : null;
  const hoverHighlightFace = setup && Boolean(setupTask) && face != null ? faceId : null;
  viewer?.setSetupFaceHover?.(hoverHighlightFace);
  faceProbe.hidden = !setup || !setupAppearance(s.appearance).face_probe || face == null;
  if (!faceProbe.hidden) {
    const bodyName = face.instance_id != null
      ? s.model?.assembly?.instances?.find((item) => item.id === face.instance_id)?.name
      : null;
    const base = bodyName
      ? `${bodyName} · Face ${face.id} · ${face.type ?? 'CAD surface'}`
      : `Face ${face.id} · ${face.type ?? 'CAD surface'}`;
    if (hoverInfo?.groupName) {
      faceProbe.textContent = `${base} — ${hoverInfo.groupName} (${hoverInfo.status})`;
    } else if (hoverInfo?.detail) {
      faceProbe.textContent = `${base} — ${hoverInfo.detail}`;
    } else {
      faceProbe.textContent = base;
    }
  }
}

/** Show CAD straight-edge hover details during Geometry & orientation picking. */
function showReferenceHover(hover) {
  const s = state();
  const setup = s.screen === 'study' && s.mode === 'setup';
  if (!setup || setupTask?.kind !== 'geometry') return;
  if (hover?.kind === 'edge') {
    hoveredFaceId = null;
    const info = orientationWindow.handleViewportReferenceHover(hover);
    faceProbe.hidden = !setupAppearance(s.appearance).face_probe || !info?.text;
    if (!faceProbe.hidden) faceProbe.textContent = info.text;
  } else if (!hover) {
    hoveredFaceId = null;
    faceProbe.hidden = true;
  }
}

/** Load the shared viewer engine on first workspace entry. */
async function ensureViewer() {
  if (viewer || viewerLoading) return viewerLoading;
  viewerLoading = (async () => {
    try {
      const module = await import('../viewer/unified-viewer.js');
      const create = module.createUnifiedViewer ?? module.UnifiedViewer;
      if (typeof create !== 'function')
        throw new Error('unified-viewer.js does not export createUnifiedViewer.');
      viewer = create(viewportHost, {
        axisHost: studyAxisDock,
        onReferenceSelect: (selection) => orientationWindow.handleViewportReferenceSelect(selection),
        onReferenceHover: showReferenceHover,
        onFaceHover: showFaceProbe,
        // Clicking a connection-condition patch opens and selects its pair.
        onConnectionPick: (pairKey) => actions.openResultConnectionPair(pairKey),
        onFacePick: (faceId, { button, ctrlKey, shiftKey, altKey, position }) => {
          if (state().mode === 'results' && button === 0) {
            const faceMap = state().run?.assemblyFaceIds;
            if (faceMap) {
              for (const [idStr, faces] of Object.entries(faceMap)) {
                if (faces.includes(faceId)) {
                  const instanceId = Number(idStr);
                  actions.inspectResultBody(instanceId);
                  return;
                }
              }
            }
            return;
          }
          const physical = state().draft?.physical;
          if (state().mode !== 'setup' || !physical) return;
          if (button === 2 && ctrlKey && setupTask?.kind === 'geometry') return beginSubdivision(faceId);
          const win = activeLayerWindow();
          if (win?.handleViewportPick) {
            win.handleViewportPick(faceId, { button, ctrlKey, shiftKey, altKey, position });
            return;
          }
          if (button === 0 && setupTask?.pointPickAxes) return pickPointRestraint(faceId, position);
          const activeDirectPicking =
            (setupTask?.kind === 'loads' && !physical.offset_load) ||
            (setupTask?.kind === 'supports' && !mountingStep) ||
            (setupTask?.kind === 'solver' && refinementPickActive);
          if (button === 0 && setupTask?.kind === 'loads' && loadsWindow.pickMotionFace(faceId, shiftKey, altKey)) return;
          if (altKey && activeDirectPicking) {
            return clearFacesOnBody(faceId, button);
          }
          if (ctrlKey && button === 0 && state().model?.assembly && activeDirectPicking) {
            return toggleScopedBody(faceId);
          }
          const matchSupport = ctrlKey && setupTask?.kind === 'supports' && (button === 1 || button === 2);
          actions.pickFace(faceId, button, shiftKey || matchSupport);
        },
      });
      resultCameraKey = null;
      viewer.setResultProbeLabelsVisible?.(resultProbes.getLabelVisibility());
      viewer.setResultProbeOverlaysVisible?.(Boolean(state().appearance.result_probes) && resultProbes.getOverlayVisibility());
      viewer.setAppearance(effectiveViewerAppearance(state().appearance));
      store.set({ viewerReady: true, viewerError: null });
    } catch (error) {
      store.set({ viewerError: `3D viewer unavailable: ${error.message}` });
    }
  })();
  return viewerLoading;
}

const IDENTITY_ROTATION = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

function currentOrientationPreview(s = state()) {
  if (s.mode !== 'setup') return null;
  return orientationHoverPreview ?? s.draft?.physical?.part_orientation ?? null;
}

function boundsCenter(bounds) {
  return finiteVec3(bounds?.slice(0, 3)) && finiteVec3(bounds?.slice(3))
    ? bounds.slice(0, 3).map((value, index) => (value + bounds[index + 3]) / 2)
    : null;
}

function pointToSource(point, orientation) {
  return orientation
    ? sourcePointFromWorld(orientation.rotation, orientation.source_center_mm, point, orientationStudyOffset(orientation))
    : [...point];
}

function directionToSource(direction, orientation) {
  return orientation ? sourceDirectionFromWorld(orientation.rotation, direction) : [...direction];
}

function isOrienting(s = state()) {
  return s.mode === 'setup' && setupTask?.kind === 'geometry';
}

function syncOrientationGuides() {
  if (!viewer || !viewerGeometryKey || typeof viewer.setOrientationGuide !== 'function') return;
  const s = state();
  const appearance = setupAppearance(s.appearance);
  const orienting = isOrienting(s);
  const partOrientation = (s.mode === 'results' ? s.run?.receipt?.physical : s.draft?.physical)
    ?.part_orientation ?? null;
  const bounds = viewer.getDisplayBounds();
  // A valid placement preview shows the bounds and origin in study coordinates.
  // The individual reference vectors still follow their picked CAD elements.
  const aligned = Boolean(
    orientationHoverPreview ||
    partOrientation ||
    (s.mode === 'results' && focusedResultInstances(s.run).length > 0),
  );
  const alignedGuide = aligned && bounds
    ? {
        guide_rotation: IDENTITY_ROTATION,
        guide_center: [0, 0, 0],
        source_bounds: bounds,
      }
    : {};
  const studyPlanes = appearance.orientation_study_planes ? [
    ...(appearance.orientation_xz === true ? ['XZ'] : []),
    ...(appearance.orientation_yz === true ? ['YZ'] : []),
    ...(appearance.orientation_xy === true ? ['XY'] : []),
  ] : [];
  const showModelRefs = orienting && appearance.orientation_model_references === true;
  const modelAxes = showModelRefs && appearance.orientation_model_axes === true;
  const showOrigin = showModelRefs && appearance.orientation_origin === true;
  const showCenter = showModelRefs && (appearance.bounds_center === true || appearance.bounds_box === true);
  viewer.setOrientationGuide({
    visible: studyPlanes.length > 0 || modelAxes || showOrigin || showCenter,
    model_axes: modelAxes,
    show_origin: showOrigin,
    show_center: showCenter,
    study_planes: studyPlanes,
    ...alignedGuide,
  });
}

function orientationVectorEntry(reference, label, modelId) {
  if (!reference) return null;
  const s = state();
  const elements = s.referenceElements.model_id === modelId ? s.referenceElements : null;
  let origin = null;
  if (reference.kind === 'model_axis') origin = [0, 0, 0];
  else if (reference.kind === 'two_points') origin = reference.points[0];
  else if (reference.kind === 'edge') {
    origin = elements?.edges.find((edge) => edge.id === reference.edge_id)?.endpoints?.[0];
  } else {
    const setupFaces = s.mode === 'setup' ? s.model?.faces : s.run?.setupModel?.faces;
    origin = (elements?.faces ?? setupFaces)?.find((face) => face.id === reference.face_id)?.center;
  }
  return finiteVec3(origin) && nonzeroVec3(reference.direction)
    ? {
        origin, label, direction: reference.direction,
        ...(Number.isInteger(reference.face_id) ? { face_id: reference.face_id } : {}),
        ...(Number.isInteger(reference.edge_id) ? { edge_id: reference.edge_id } : {}),
        ...(Array.isArray(reference.points) ? { points: reference.points } : {}),
      }
    : null;
}

function committedVectorEntry(reference, label, placement, setup, modelId) {
  const entry = orientationVectorEntry(reference, label, modelId);
  if (!entry || setup || !placement) return entry;
  // Results use an identity root. Convert real source-frame references to
  // their recorded study positions instead of rotating result geometry.
  return {
    ...entry,
    origin: orientationVectorOnPoint(placement, entry.origin),
    direction: orientedDirection(placement.rotation, entry.direction),
    ...(entry.points
      ? { points: entry.points.map((point) => orientationVectorOnPoint(placement, point)) }
      : {}),
  };
}

/** Project the current orientation preview & picking mode into the viewer. */
function syncOrientationWorkflow() {
  if (!viewer || !viewerGeometryKey) return;
  const s = state();
  const setup = s.mode === 'setup';
  const active = setup && setupTask?.kind === 'geometry' && Boolean(s.model);
  const preview = currentOrientationPreview(s);
  viewer.setModelOrientation(preview);
  syncOrientationGuides();
  if (typeof viewer.setReferencePicking !== 'function') return;

  const pickMode = orientationPickConfig.mode ?? 'auto';
  const display = setupAppearance(s.appearance);
  const metadataReady = s.referenceElements?.model_id === s.geometry?.model_id;
  const committed = (setup ? s.draft?.physical : s.run?.receipt?.physical)?.part_orientation ?? null;
  const displayed = setup ? (orientationHoverPreview ?? committed) : committed;
  const primaryRef = displayed?.primary ?? null;
  const secondaryRef = displayed?.secondary ?? null;
  const showAlignment = display.orientation_alignment === true;
  const hasEdgeVector = primaryRef?.kind === 'edge' || secondaryRef?.kind === 'edge';
  const showEdges = metadataReady && (
    (active && (pickMode === 'auto' || pickMode === 'edge')) ||
    (hasEdgeVector && showAlignment)
  );
  viewer.setReferenceElements(showEdges
    ? { edges: s.referenceElements.edges.map((edge) => ({ id: edge.id, points: edge.endpoints })) }
    : null);

  const modelId = setup ? s.geometry?.model_id : s.run?.receipt?.model_id;
  const primaryLabel = primaryRef ? `#1 ${describeTargetAxis(primaryRef.target_axis, primaryRef.kind)}` : 'Primary';
  const secondaryLabel = secondaryRef ? `#2 ${describeTargetAxis(secondaryRef.target_axis, secondaryRef.kind)}` : 'Secondary';
  const primary = showAlignment
    ? committedVectorEntry(primaryRef, primaryLabel, displayed, setup, modelId)
    : null;
  const secondary = showAlignment
    ? committedVectorEntry(secondaryRef, secondaryLabel, displayed, setup, modelId)
    : null;
  viewer.setReferenceVectors(primary || secondary ? { primary, secondary } : null);

  if ((active || showAlignment) && modelId && s.referenceElements.model_id !== modelId
    && orientationElementsRequest?.modelId !== modelId) {
    void loadOrientationElements(modelId).then((elements) => {
      if (elements) {
        syncOrientationWorkflow();
        actions.render();
      }
    });
  }

  const viewerMode = pickMode === 'edge'
    ? 'edge'
    : pickMode === 'two_points'
      ? 'point'
      : pickMode === 'face' || pickMode === 'bore'
        ? 'face'
        : 'mixed';
  viewer.setReferencePicking({
    enabled: active,
    mode: viewerMode,
  });
}

function setupGeometryKey(s, geometry = s.model) {
  const id = s.geometry?.model_id ?? geometry?.sha256 ?? geometry?.name;
  return id ? `model:${id}` : null;
}

function applyGeometryToViewer(geometry) {
  if (!viewer || !geometry || state().mode !== 'setup') return;
  resultCameraKey = null;
  const key = setupGeometryKey(state(), geometry);
  if (viewerGeometryKey !== key) {
    supersedeBoreRequest();
    viewer.setGeometry({
      points: geometry.points,
      triangles: geometry.triangles,
      face_ids: geometry.face_ids,
      bounds: geometry.bounds,
    });
    viewer.setDisplacement(null);
    viewerGeometryKey = key;
  }
  syncOrientationWorkflow();
  viewer.setField(null);
  syncStudyAnnotationsViews();
  syncMaterialAppearance();
  refreshViewerSelections();
  viewer.setAppearance(setupAppearance(state().appearance));
  viewer.setExaggeration(0);
  viewer.fit();
  // A different geometry needs its own print frame and load guides.
  syncLayerFrame();
  syncLoadGuides();
}

function applyMaterialAppearance(appearance, faces) {
  const instances = appearance?.instances;
  const faceLooks = new Map();
  if (instances && Object.keys(instances).length) {
    for (const face of faces ?? []) {
      const look = instances[face.instance_id];
      if (look) faceLooks.set(face.id, look);
    }
  }
  viewer.setMaterialAppearance(appearance?.part ?? null, faceLooks);
}

const CONNECTION_CLAY_TONES = [
  '#475569',
  '#384454',
  '#59677a',
  '#2f3a48',
  '#677588',
  '#404d5e',
];

function neutralClayFaceLooks(model) {
  const faceLooks = new Map();
  const instances = model?.assembly?.instances ?? [];
  const parts = groupAssemblyParts(instances);
  const instanceColor = new Map();
  let index = 0;
  for (const members of parts.values()) {
    const color = CONNECTION_CLAY_TONES[index % CONNECTION_CLAY_TONES.length];
    index += 1;
    for (const member of members) instanceColor.set(member.id, color);
  }
  for (const face of model?.faces ?? []) {
    const color = instanceColor.get(face.instance_id) ?? CONNECTION_CLAY_TONES[0];
    faceLooks.set(face.id, { color, finish: 'matte-plastic' });
  }
  return faceLooks;
}

function syncMaterialAppearance() {
  const { mode, draft, model } = state();
  if (!viewer || mode !== 'setup' || !model) return;
  if (activeLayerWindow()?.useNeutralClay?.()) {
    viewer.setMaterialAppearance(
      { color: CONNECTION_CLAY_TONES[0], finish: 'matte-plastic' },
      neutralClayFaceLooks(model),
    );
    return;
  }
  applyMaterialAppearance(draft?.materialAppearance, model.faces);
}

function syncLayerWindowAppearance() {
  syncMaterialAppearance();
  viewer?.setAppearance(setupAppearance(state().appearance));
}

function selections(physical = state().draft?.physical) {
  if (!physical) return { fixed: [], loaded: [], refined: [], coupled: [], shoulder: [] };
  return {
    fixed: physical.fixed_faces,
    wall: physical.sliding_plane_faces,
    elastic: elasticFaces(physical),
    rigid_wall: rigidWallFaces(physical),
    tail: Number.isInteger(physical.offset_load?.bearing?.tail?.face) ? [physical.offset_load.bearing.tail.face] : [],
    loaded: surfaceFaces(physical),
    refined: physical.mesh_refinement?.faces ?? [],
    coupled: physical.pinned_hole_faces ?? [],
    shoulder: physical.offset_load?.bearing?.seat_faces ?? [],
    ...Object.fromEntries(clampRoles.map(({ id, role }) => [role, clampRoleFaces(physical.screw_mount, id)])),
  };
}

function refreshViewerSelections() {
  if (!viewer) return;
  const win = activeLayerWindow();
  // When an Illustrator-style right-side Layer Window is active (or while
  // inspecting single-part material finishes), keep base face role tints clear
  // so overlays or real material looks remain unobstructed.
  const selected = (win || setupTask?.kind === 'material') ? {} : selections();
  if (!win && setupTask?.kind === 'loads') {
    const physical = state().draft?.physical;
    const active = physical?.additional_loads.find(({ id }) => id === setupTask.activeLoad);
    selected.loaded = active?.faces ?? physical?.load_faces ?? [];
  }
  const faceIds = setupTask?.highlightedFaces;
  if (!win && faceIds?.length) selected.refined = faceIds;
  if (win) {
    win.syncOverlay();
  } else if (state().mode === 'results' && typeof resultConnectionsPanel?.syncOverlay === 'function') {
    // In Results the Connections drawer owns the overlay; re-emit (the
    // persistent condition overlay survives) instead of clearing it.
    resultConnectionsPanel.syncOverlay();
  } else if (typeof viewer.setConnectionOverlay === 'function') {
    viewer.setConnectionOverlay(null);
  } else {
    viewer.setConnectionHighlight(null);
  }
  viewer.setSelections(selected);
  if (state().mode === 'setup') {
    const showSupportMarkers = !setupTask || setupTask.kind === 'supports';
    viewer.setMarkers(showSupportMarkers ? pointMarkers(state().draft?.physical) : []);
  }
  renderOverlayLegend({ ...state().appearance, ...pendingAppearancePreview });
}

function pointMarkers(physical, placement = null) {
  return (physical?.point_restraints ?? []).map(({ point }, index) => ({
    id: `point-restraint-${index}`,
    position: placement ? orientationVectorOnPoint(placement, point) : point,
    appearanceKey: 'point_restraint_marker_color',
  }));
}

function pickPointRestraint(faceId, position) {
  const { model, draft } = state();
  if (model?.faces.find(({ id }) => id === faceId)?.type !== 'Plane')
    return toast('Pick a point on a flat face.', 'error');
  const axes = Array.isArray(setupTask?.pointPickAxes) && setupTask.pointPickAxes.length
    ? [...setupTask.pointPickAxes]
    : ['X', 'Y'];
  if (setupTask) setupTask.pointPickAxes = null;
  editPhysical({ point_restraints: [...(draft.physical.point_restraints ?? []), { face_id: faceId, point: position, axes }] });
}

function alignRigidWallToFace(stopId, faceId) {
  const { model, draft } = state();
  const physical = draft?.physical;
  if (!model || !physical) return;
  const aligned = rigidWallFromFace(model, faceId, physical.part_orientation);
  if (!aligned) {
    toast('Choose a flat CAD face to align the rigid stop.', 'error');
    return;
  }
  if (setupTask?.kind === 'supports') {
    setupTask = { ...setupTask, rigidStopAlignId: null, rigidStopId: stopId };
  }
  const stop = (physical.rigid_stops ?? []).find((s) => s.id === stopId);
  const otherSupports = new Set([
    ...physical.fixed_faces,
    ...physical.pinned_hole_faces,
    ...physical.sliding_plane_faces,
    ...elasticFaces(physical),
    ...clampFaces(physical.screw_mount),
  ]);
  const usedAsRefOnly = otherSupports.has(faceId);
  const nextFaces = stop && !stop.faces.length && !usedAsRefOnly ? [faceId] : (stop?.faces ?? []);
  editPhysical((p) => editRigidWall(p, stopId, {
    faces: nextFaces,
    parameters: { origin_mm: aligned.origin_mm, normal: aligned.normal },
  }));
  toast(
    usedAsRefOnly
      ? `Aligned rigid stop ${stopId} to Face ${faceId} (reference only; pick contact faces next).`
      : `Aligned rigid stop ${stopId} outside Face ${faceId}.`,
  );
}

function effectiveViewerAppearance(appearance) {
  const mode = state().mode;
  if (mode === 'setup') return setupAppearance(appearance);
  if ((mode !== 'results' && mode !== 'compare') || !resultsOverlayHidden.size) return appearance;
  const masked = { ...appearance };
  for (const key of resultsOverlayHidden) {
    if (key in masked) masked[key] = false;
  }
  return masked;
}

function setupAppearance(appearance) {
  if (state().mode !== 'setup') return appearance;
  // Results-only controls (unloaded outlines, surface opacity slider, result
  // markers/force arrows) are not exposed in Setup, so never let them persist
  // invisibly into Setup mode where the user cannot disable them.
  const setupBase = {
    ...appearance,
    setup_outlines: false,
    model_opacity: 1,
    load_arrows: false,
    reaction_arrows: false,
    markers: false,
    rigid_wall_contact_marker: false,
    rigid_wall_reaction_arrow: false,
  };
  if (!setupTask) return setupBase;

  const setup = { ...setupBase, ...FACE_ROLE_VISIBILITY };
  const kind = setupTask.kind;
  const clayOverlay = Boolean(activeLayerWindow()?.useNeutralClay?.());
  const pick = (key, forced) => (setupTask.visibilityOverrides.has(key) ? setupBase[key] : forced);
  const pickStyle = (key, forced) => (
    setupTask.visibilityOverrides.has(key) || Object.hasOwn(pendingAppearancePreview ?? {}, key)
      ? setupBase[key]
      : forced
  );
  const showSetupItems = ['print', 'supports', 'loads', 'solver'].includes(kind);
  const showLoads = ['supports', 'loads'].includes(kind);
  const showLayers = kind === 'print';
  const showLoadArrow = kind === 'loads';
  const arrangement = showLoadArrow ? activeLoadMode(state().draft?.physical) : null;
  const showEdgeCandidates = kind === 'geometry' && orientationPickConfig.mode === 'edge';

  return {
    ...setup,
    model: pick('model', true),
    outlines: pick('outlines', true),
    mesh: pick('mesh', false),
    setup_items: pick('setup_items', showSetupItems),
    loads: pick('loads', showLoads),
    rigid_walls: pick('rigid_walls', showLoads),
    layers: pick('layers', showLayers),
    setup_load_arrow: pick('setup_load_arrow', showLoadArrow),
    prescribed_displacements: setupTask.motionVisibility?.prescribed_displacements ?? pick('prescribed_displacements', arrangement === 'prescribed'),
    interference_fits: setupTask.motionVisibility?.interference_fits ?? pick('interference_fits', arrangement === 'interference'),
    ...(['geometry', 'material', 'print', 'connections', 'supports', 'loads', 'solver'].includes(kind)
      ? { face_probe: pick('face_probe', true) } : {}),
    ...(kind === 'loads'
      ? { setup_load_arrow_opacity: 1, loaded_strength: 1 } : {}),
    ...(kind === 'supports'
      ? { fixed_strength: 1, coupled_strength: 1, wall_strength: 1 } : {}),
    ...(kind === 'print'
      ? { layer_arrow_opacity: 1 } : {}),
    ...(kind === 'geometry'
      ? {
          study_axes: pick('study_axes', true),
          orientation_alignment: pick('orientation_alignment', true),
          reference_edge_opacity: showEdgeCandidates ? setupBase.reference_edge_opacity : 0,
        }
      : {}),
    ...(clayOverlay ? {
      alignment_highlight: kind === 'geometry' ? setupBase.alignment_highlight : 0,
      outline_color: pickStyle('outline_color', '#dce6f2'),
      outline_opacity: pickStyle('outline_opacity', 0.9),
    } : ['supports', 'loads'].includes(kind) ? {
      outline_opacity: pickStyle('outline_opacity', Math.max(setupBase.outline_opacity ?? 0.8, 0.85)),
    } : {}),
    refined_strength: 1,
  };
}

function activeSetupOverrideSummary(raw, effective) {
  if (!setupTask) return [];
  const notes = [];
  if (activeLayerWindow()?.useNeutralClay?.()) notes.push('neutral clay shading');
  if (raw.model !== effective.model) notes.push(effective.model ? 'shaded model shown' : 'shaded model hidden');
  if (raw.outlines !== effective.outlines) notes.push(effective.outlines ? 'face outlines shown' : 'face outlines hidden');
  if (raw.mesh !== effective.mesh) notes.push(effective.mesh ? 'tessellation shown' : 'tessellation hidden');
  if (raw.setup_items !== effective.setup_items) {
    notes.push(effective.setup_items ? 'setup items shown' : 'other setup items hidden');
  } else {
    if (raw.loads !== effective.loads) notes.push(effective.loads ? 'loads & supports shown' : 'loads & supports hidden');
    if (raw.layers !== effective.layers) notes.push(effective.layers ? 'print arrows shown' : 'print arrows hidden');
    if (raw.setup_load_arrow !== effective.setup_load_arrow) {
      notes.push(effective.setup_load_arrow ? 'load arrow shown' : 'load arrow hidden');
    }
  }
  if (raw.prescribed_displacements !== effective.prescribed_displacements)
    notes.push(effective.prescribed_displacements ? 'prescribed motion shown' : 'prescribed motion hidden');
  if (raw.interference_fits !== effective.interference_fits)
    notes.push(effective.interference_fits ? 'virtual bore shown' : 'virtual bore hidden');
  if (raw.orientation_alignment !== effective.orientation_alignment) {
    notes.push(effective.orientation_alignment ? 'alignment references shown' : 'alignment references hidden');
  }
  return notes;
}

/* ------------------------------------------------------------------ */
/* Print frame visualization (viewer contract)                         */
/* ------------------------------------------------------------------ */

function finiteVec3(value) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function nonzeroVec3(value) {
  return finiteVec3(value) && Math.hypot(value[0], value[1], value[2]) >= 1e-12;
}

function setupPhysicalForPreview(s) {
  const physical = s.draft?.physical;
  return physical && orientationHoverPreview
    ? applyPartOrientation(physical, orientationHoverPreview)
    : physical;
}

const assemblyPrintFaces = new WeakMap();

function layerFramesTarget(s) {
  const result = s.mode === 'results' ? s.run : null;
  const source = s.mode === 'results' ? s.run?.receipt?.physical : setupPhysicalForPreview(s);
  if (!source || (result && (result.resultPicker === 'section' || !(result.exterior || result.setupModel)))) return [];
  const assignments = Object.entries(source.assembly_assignments ?? {});
  if (result && assignments.length) {
    const visible = result.exterior?.loadedInstances ?? result.setupModel?.loadedInstances;
    const hidden = new Set(result.hiddenBodyIds ?? []);
    return assignments.flatMap(([instance, assignment]) => {
      if ((visible && !visible.has(Number(instance))) || hidden.has(Number(instance))) return [];
      // Both assembly and single-body layer records store canonical build_direction in study coordinates.
      const layer = assignment.layer_orientation;
      return nonzeroVec3(layer?.build_direction) && finiteVec3(layer.bed_point)
        ? [{ faceId: layer.face, point: layer.bed_point, direction: layer.build_direction }] : [];
    });
  }
  if (!result && s.model?.assembly) {
    let faces = assemblyPrintFaces.get(s.model);
    if (!faces) {
      faces = new Map(s.model.faces.filter((face) => face.outward_normal).map((face) => [face.id, face]));
      assemblyPrintFaces.set(s.model, faces);
    }
    return assignments.flatMap(([instance, assignment]) => {
      const face = faces.get(assignment.print_bed_face);
      return face?.instance_id === Number(instance) && finiteVec3(face.center) && nonzeroVec3(face.outward_normal)
        ? [{ faceId: face.id, point: face.center, direction: face.outward_normal.map((value) => -value) }] : [];
    });
  }
  const orientation = source.layer_orientation;
  if (!nonzeroVec3(orientation?.build_direction)) return [];
  let point = null;
  if (result && finiteVec3(orientation.bed_point)) point = orientation.bed_point;
  if (!point) {
    const pointOrientation = source.part_orientation;
    const model = !result || s.geometry?.model_id === result.receipt?.model_id ? s.model : null;
    const faces = result?.setupModel?.faces ?? model?.faces ?? [];
    const face = faces.find((entry) => entry?.id === orientation.face);
    if (finiteVec3(face?.center)) {
      point = pointOrientation
        ? orientationVectorOnPoint(pointOrientation, face.center)
        : [...face.center];
    }
  }
  if (!point) return [];
  const direction = orientation.build_direction;
  if (s.mode === 'setup') {
    // Canonical draft vectors are study-frame; the raw model and its guide
    // roots need their inverse-R image exactly once. Results already carry
    // study-frame coordinates and use the identity root.
    const placement = currentOrientationPreview(s);
    return [{
      direction: directionToSource(direction, placement),
      point: pointToSource(point, placement),
    }];
  }
  return [{ direction, point }];
}

function syncLayerFrame() {
  if (!viewer || !viewerGeometryKey) return;
  viewer.setLayerFrames(layerFramesTarget(state()));
  renderOverlayLegend({ ...state().appearance, ...pendingAppearancePreview });
}

/** Apply only the current draft/run's complete real offset assembly. */
function offsetLoadTarget(s) {
  if (s.mode === 'results') {
    if (s.run?.fieldId === APPLIED_SUPPORTS_FIELD || s.run?.resultPicker === 'section' || s.run?.resultScope || focusedResultInstances(s.run).length) return null;
    if (s.run?.error || !s.run?.receipt?.physical?.offset_load) return null;
    if (viewerGeometryKey !== resultGeometryKey(s.run)) return null;
    return viewerOffsetSpec(s.run.receipt.physical.offset_load);
  }
  const spec = viewerOffsetSpec(setupPhysicalForPreview(s)?.offset_load);
  if (!spec) return null;
  if (spec.bore_model_id && spec.bore_model_id !== s.geometry?.model_id) return null;
  return offsetGuideToSource(spec, currentOrientationPreview(s));
}

let boreFrameGeneration = 0;

function supersedeBoreRequest() {
  ++boreFrameGeneration;
  store.set({ boreFrameBusy: false, boreFrameError: null });
}

function setupLoadDirection(physical, offset) {
  if (!nonzeroVec3(physical?.direction)) return null;
  return (physical.offset_load ? offset : physical.load_faces?.length) ? physical.direction : null;
}

function setupLoadEntries(physical, offset, orientation = null) {
  if (!physical) return [];
  const entries = [];
  const primaryDirection = setupLoadDirection(physical, offset);
  if (primaryDirection) {
    entries.push({
      // The model root reapplies part orientation. Keep the configured direction in study axes.
      direction: directionToSource(primaryDirection, orientation),
      moment: physical.load_kind === 'torque',
      ...(offset
        ? { position: offsetAssemblyPoints(offset).at(-1).toArray() }
        : { faceIds: physical.load_faces }),
    });
  }
  for (const extra of physical.additional_loads ?? []) {
    if (!extra?.faces?.length || !nonzeroVec3(extra.direction)) continue;
    entries.push({
      direction: directionToSource(extra.direction, orientation),
      moment: extra.kind === 'torque',
      faceIds: extra.faces,
    });
  }
  return entries;
}

function syncLoadGuides() {
  if (!viewer || !viewerGeometryKey) return;
  const s = state();
  const offset = offsetLoadTarget(s);
  viewer.setOffsetLoad(offset);
  const result = s.mode === 'results' ? s.run : null;
  if (result?.fieldId === APPLIED_SUPPORTS_FIELD || result?.resultPicker === 'section' || result?.resultScope) {
    viewer.setForceVectors(null);
  } else if (s.mode === 'results' && result?.fieldId !== SETUP_SUPPORTS_FIELD) {
    viewer.setForceVectors(viewerGeometryKey === resultGeometryKey(result) && !result?.error
      ? resultForceVectors(s.run) : null);
  } else {
    const showSetupLoads = Boolean(result) || !setupTask || setupTask.kind === 'loads';
    const physical = result ? result.receipt?.physical : s.draft?.physical;
    const key = result ? resultGeometryKey(result) : setupGeometryKey(s);
    const entries = showSetupLoads && viewerGeometryKey === key
      ? setupLoadEntries(physical, offset, currentOrientationPreview(s))
      : [];
    viewer.setForceVectors(
      entries.length > 1
        ? { setupLoads: entries }
        : entries.length === 1
          ? { setupLoad: entries[0] }
          : null,
    );
  }
  setupPanel.setTailPreviewStatus(viewer.getTailPreviewStats?.());
  syncRigidWalls();
  syncMotionOverlays();
  renderOverlayLegend({ ...state().appearance, ...pendingAppearancePreview });
}

let hoveredResultRigidWallId = null;

function rigidWallsForRun(run, hoveredId = null) {
  if (!run?.receipt) return [];
  const summaryStops = Array.isArray(run.summary?.rigid_stops) ? run.summary.rigid_stops : [];
  const fallbackStops = !summaryStops.length
    ? (run.receipt.physical?.rigid_stops ?? []).map((s) => {
        const plane = rigidWallPlanePoint(s.parameters);
        return plane ? {
          id: s.id,
          name: s.parameters?.name ?? null,
          origin_mm: s.parameters.origin_mm,
          stop_point_mm: plane.wallPoint,
          normal: plane.normal,
          clearance_mm: s.parameters.clearance_mm ?? 0,
          engaged: null,
        } : null;
      }).filter(Boolean)
    : [];
  return (summaryStops.length ? summaryStops : fallbackStops).map((s) => ({
    id: s.id,
    name: s.name ?? null,
    origin_mm: s.origin_mm,
    wall_point_mm: s.stop_point_mm,
    normal: s.normal,
    clearance_mm: s.clearance_mm ?? 0,
    active: hoveredId != null && hoveredId === s.id,
    engaged: s.engaged ?? null,
    normal_force_n: s.normal_force_n ?? null,
    center_of_pressure_mm: s.center_of_pressure_mm ?? null,
    reaction_force_n: s.reaction_force_n ?? null,
  }));
}

function syncRigidWalls(setupViewState = null) {
  if (!viewer || typeof viewer.setRigidWalls !== 'function') return;
  const s = state();
  if (!viewerGeometryKey) {
    viewer.setRigidWalls([], { visible: false, mode: 'setup' });
    return;
  }
  if (s.mode === 'results' && s.run?.receipt) {
    const run = s.run;
    const section = run.resultPicker === 'section' && run.sectionModel;
    if (section || run.fieldId === APPLIED_SUPPORTS_FIELD) {
      viewer.setRigidWalls([], { visible: false, mode: 'results' });
      return;
    }
    const items = rigidWallsForRun(run, hoveredResultRigidWallId);
    const isSetupView = run.fieldId === SETUP_SUPPORTS_FIELD;
    viewer.setRigidWalls(items, {
      visible: items.length > 0,
      mode: isSetupView ? 'setup' : 'results',
    });
    return;
  }
  if (s.mode === 'setup' && s.draft?.physical && s.model) {
    const showStops = !setupTask || setupTask.kind === 'supports';
    const stops = showStops ? (s.draft.physical.rigid_stops ?? []) : [];
    if (!stops.length) {
      viewer.setRigidWalls([], { visible: false, mode: 'setup' });
      return;
    }
    const inSupportsWindow = setupTask?.kind === 'supports';
    const viewState = inSupportsWindow ? (setupViewState ?? supportsWindow.rigidWallViewState?.()) : null;
    const items = [];
    for (const stop of stops) {
      if (viewState) {
        if (viewState.soloId && viewState.soloId !== stop.id) continue;
        if (!viewState.soloId && viewState.hiddenIds?.has(stop.id)) continue;
      }
      const plane = rigidWallPlanePoint(stop.parameters);
      if (!plane) continue;
      const clearance = measureRigidWallClearance(s.model, stop, s.draft.physical.part_orientation);
      items.push({
        id: stop.id,
        name: stop.parameters?.name ?? null,
        origin_mm: stop.parameters.origin_mm,
        wall_point_mm: plane.wallPoint,
        normal: plane.normal,
        clearance_mm: stop.parameters.clearance_mm ?? 0,
        active: Boolean(
          viewState?.activeId === stop.id ||
          viewState?.hoveredId === stop.id ||
          setupTask?.rigidStopId === stop.id,
        ),
        penetrating: Boolean(clearance.hasGeometry && clearance.penetratingMm > RIGID_WALL_PENETRATION_TOL_MM),
      });
    }
    viewer.setRigidWalls(items, { visible: items.length > 0, mode: 'setup' });
    return;
  }
  viewer.setRigidWalls([], { visible: false, mode: 'setup' });
}

function runMotionOverlays(run) {
  const supported = run?.receipt && !run.error && run.resultPicker !== 'section' && run.fieldId !== APPLIED_SUPPORTS_FIELD;
  return motionOverlays(supported ? run.receipt.physical : null, { summary: run?.summary });
}

function currentMotionOverlays(s) {
  if (s.mode === 'results') return runMotionOverlays(s.run);
  const physical = s.mode === 'setup' ? setupPhysicalForPreview(s) : null;
  return motionOverlays(physical, {
    model: s.model,
    activeId: loadsWindow.activeMotionId(),
    editingFit: setupTask?.kind === 'loads' && activeLoadMode(physical) === 'interference',
  });
}

function syncMotionOverlays() {
  if (!viewer) return;
  const s = state();
  const mode = s.mode === 'results' ? 'results' : 'setup';
  const { motions, fits } = viewerGeometryKey ? currentMotionOverlays(s) : { motions: [], fits: [] };
  viewer.setPrescribedDisplacements(motions, { visible: motions.length > 0, mode });
  viewer.setInterferenceFits(fits, { visible: fits.length > 0, mode });
  viewer.setBoreSection(mode === 'setup' ? loadsWindow.sectionPosition() : null);
}

/* ------------------------------------------------------------------ */
/* Draft persistence                                                   */
/* ------------------------------------------------------------------ */

const SAVE_DEBOUNCE_MS = 700;
let saveTimer = null;
let saveSequence = 0;
let editRevision = 0;
let inFlightSave = null;
let inFlightRevision = -1;

/**
 * Apply a physical edit (patch object or pure updater), mark the draft dirty
 * and schedule the versioned save.
 * @param {Object | Function} update
 */
function editPhysical(update, { printNotice = '' } = {}) {
  const draft = state().draft;
  if (!draft?.physical) return;
  const nextPhysical =
    typeof update === 'function' ? update(draft.physical) : { ...draft.physical, ...update };
  if (meshSeedDraftId === draft.id && nextPhysical.mesh_mm !== draft.physical.mesh_mm) {
    meshSeedDraftId = null;
  }
  const boreFacesChanged =
    draft.physical.offset_load &&
    JSON.stringify(draft.physical.load_faces.slice().sort((a, b) => a - b)) !==
      JSON.stringify(nextPhysical.load_faces.slice().sort((a, b) => a - b));
  const physical = boreFacesChanged ? invalidateBoreFrame(nextPhysical) : nextPhysical;
  if (setupTask?.kind === 'print' && physical.assembly_assignments !== draft.physical.assembly_assignments) {
    setupTask.printNotice = printNotice;
  }
  // An arm/support-stage bore edit returns to the real selection context; do
  // not leave a stale assembly overlay looking like a confirmed replacement.
  if (boreFacesChanged && physical.offset_load && setupTask?.kind === 'loads') offsetStep = 'bore';
  const liveSave = !setupTask || setupTask.kind === 'connections';
  if (liveSave) ++editRevision;
  store.set({
    draft: { ...draft, physical },
    ...(liveSave ? { draftSave: { status: 'dirty', message: '' } } : {}),
  });
  refreshViewerSelections();
  syncLayerFrame();
  syncLoadGuides();
  if (liveSave) scheduleSave();
}

function editMaterialAppearance(instanceIds, patch) {
  const { draft, mode } = state();
  if (!draft || mode !== 'setup' || setupTask?.kind !== 'material') return;
  const materialAppearance = { ...draft.materialAppearance };
  const update = (look) => {
    const next = { ...look, ...patch };
    return next.color || next.finish ? next : null;
  };
  if (instanceIds) {
    const instances = { ...materialAppearance.instances };
    for (const id of instanceIds) {
      const look = update(instances[id]);
      if (look) instances[id] = look;
      else delete instances[id];
    }
    materialAppearance.instances = instances;
  } else {
    materialAppearance.part = update(materialAppearance.part);
  }
  const highlighted = setupTask.highlightedFaces?.length;
  setupTask.highlightedFaces = [];
  store.set({ draft: { ...draft, materialAppearance } });
  if (highlighted) refreshViewerSelections();
  syncMaterialAppearance();
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void saveDraftNow();
  }, SAVE_DEBOUNCE_MS);
}

/** Serialize saves so Calculate/navigation never reuse an in-flight version. */
async function saveDraftNow() {
  clearTimeout(saveTimer);
  while (inFlightSave) {
    const completedRevision = inFlightRevision;
    const saved = await inFlightSave;
    if (!saved) return null;
    if (editRevision === completedRevision) return state().draft;
  }
  const draft = state().draft;
  if (!draft?.physical) return null;
  const requestRevision = editRevision;
  const draftToSave = setupTask && setupTask.kind !== 'connections'
    ? { ...draft, ...setupTask.baseline }
    : draft;
  const operation = writeDraftVersion(draftToSave, requestRevision);
  inFlightSave = operation;
  inFlightRevision = requestRevision;
  try {
    return await operation;
  } finally {
    if (inFlightSave === operation) {
      inFlightSave = null;
      inFlightRevision = -1;
    }
  }
}

/** Flush one captured draft with a versioned PUT. */
async function writeDraftVersion(draft, requestRevision) {
  const sequence = ++saveSequence;
  store.set({ draftSave: { status: 'saving', message: '' } });
  try {
    const saved = await api.putDraft(draft.id, {
      version: draft.version,
      // A pending layer record without a chosen bed face is saved as null;
      // the server draft contract requires an integer face and real normal.
      physical: physicalForSave(draft.physical),
      material_appearance: draft.materialAppearance,
      connection_organization: draft.connectionOrganization,
    });
    if (sequence !== saveSequence) return null; // a newer edit is in flight
    const record = normalizeDraft(saved);
    if (record.id && record.id !== draft.id) return null;
    const current = state().draft;
    if (!current || current.id !== draft.id) return null;
    const dirty = editRevision !== requestRevision;
    store.set({
      draft: {
        ...current,
        name: current.name === draft.name ? record.name : current.name,
        version: record.version || draft.version + 1,
      },
      draftSave: { status: dirty ? 'dirty' : 'saved', message: '' },
    });
    if (dirty) scheduleSave();
    return state().draft;
  } catch (error) {
    if (sequence !== saveSequence) return null;
    if (error.status === 409) {
      store.set({
        draftSave: {
          status: 'conflict',
          message: error.message,
        },
      });
    } else {
      store.set({ draftSave: { status: 'error', message: error.message } });
      toast(`Draft save failed: ${error.message}`, 'error');
    }
    return null;
  }
}

/** Reload the server draft after a visible version conflict. */
async function resolveConflict() {
  const draft = state().draft;
  if (!draft) return;
  if (setupTask) finishSetupTask(false);
  try {
    const record = normalizeDraft(await api.getDraft(draft.id));
    if (state().draft?.id !== draft.id) return;
    store.set({
      draft: { ...record, physical: hydratePhysical(record) },
      draftSave: { status: 'saved', message: '' },
    });
    syncOrientationWorkflow();
    syncLayerFrame();
    syncLoadGuides();
    toast('Draft reloaded from the server; local edits were discarded.');
  } catch (error) {
    toast(`Could not reload draft: ${error.message}`, 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Workspace loading, studies, imports                                 */
/* ------------------------------------------------------------------ */

let workspaceRefreshGeneration = 0;
let workspaceRefreshInFlight = 0;
async function refreshWorkspace({ background = false } = {}) {
  const generation = ++workspaceRefreshGeneration;
  ++workspaceRefreshInFlight;
  try {
    const payload = await api.workspace();
    if (generation !== workspaceRefreshGeneration) return false;
    const studies = (payload?.studies ?? []).filter((entry) => typeof entry?.id === 'string').map(normalizeStudy);
    const active_jobs = (payload?.active_jobs ?? []).filter((entry) => entry && typeof entry === 'object').map(normalizeJob);
    const firstActive = pickPrimaryActiveJob(active_jobs);
    let adoptedNewRun = false;
    store.set((current) => {
      const prev = current.trackedRun;
      const nextTracked = resolveTrackedRunFromCatalog(prev, active_jobs, firstActive);
      adoptedNewRun = Boolean(nextTracked && nextTracked.id !== prev?.id);
      return {
        workspace: { loaded: true, error: null, studies, active_jobs, artifactOrganization: payload.artifact_organization === true },
        trackedRun: nextTracked,
      };
    }, background ? { jobPoll: true } : undefined);
    if (adoptedNewRun && pollTimer) void pollTick();
    else scheduleJobPolling();
    return true;
  } catch (error) {
    if (generation !== workspaceRefreshGeneration) return false;
    if (background && state().workspace.loaded) return false;
    store.set({ workspace: { loaded: false, error: error.message, studies: [], active_jobs: [] } });
    return false;
  } finally {
    --workspaceRefreshInFlight;
  }
}

/** @param {{file: File, name?: string}} input */
async function createStudyWithImport({ file, name }) {
  store.set({ launchBusy: true });
  try {
    const studyRaw = await api.createStudy(name || file.name.replace(/\.(step|stp)$/i, ''));
    const study = normalizeStudy(studyRaw.study ?? studyRaw);
    if (!study.id) throw new Error('The server did not return a study ID.');
    await enterStudy({ id: study.id, name: study.name }, undefined, { guided: true });
    await importGeometry(file);
    await refreshWorkspace();
  } catch (error) {
    toast(`Import failed: ${error.message}`, 'error');
    await refreshWorkspace();
  } finally {
    store.set({ launchBusy: false });
  }
}

/** @param {string} studyId */
async function startStudySetup(studyId, { geometryId, file }) {
  const generation = studyGeneration;
  if (!studyId || !(await saveBeforeLeaving()) || generation !== studyGeneration) return;
  const draft = file
    ? (await api.importGeometry(studyId, file)).draft
    : await api.startSetup(studyId, geometryId);
  await refreshWorkspace();
  if (generation !== studyGeneration) return;
  if (!await openStudy(studyId, draft.id)) {
    throw new Error(`Created “${draft.name}” but could not open it. Reopen it from Setups.`);
  }
  return draft.id;
}

async function openStudy(studyId, draftId, options) {
  const summary = state().workspace.studies.find((study) => study.id === studyId);
  if (!summary) return;
  // Edit a shared draft in its owning study, where Calculate will submit its run.
  if (options?.loadGeometry !== false) {
    const selected = summary.drafts.find((draft) => draft.id === (draftId ?? summary.draft_id));
    if (selected?.is_reference) {
      const reference = !draftId && summary.runs.find((run) => run.state === 'complete');
      if (reference) return openRun(reference.id, { studyId });
      return openStudy(selected.study_id, selected.id, options);
    }
  }
  return enterStudy({ id: summary.id, name: summary.name }, draftId, options);
}

function beginSubdivision(faceId) {
  const s = state();
  if (s.model?.assembly) return;
  if (setupTaskChanged(s.draft)) {
    toast('Confirm or cancel the geometry edits before applying a subdivision.', 'error');
    return;
  }
  const face = s.model?.faces.find((entry) => entry.id === faceId);
  if (!face || !s.draft || s.geometry?.state !== 'complete') return;
  if (face.type !== 'Plane') {
    toast('Face subdivision currently supports flat CAD faces.', 'error');
    return;
  }
  subdivision.open({
    face: faceId,
    draftId: s.draft.id,
    geometryId: s.draft.geometry_id,
    wasFixed: s.draft.physical.fixed_faces.includes(faceId),
  });
}

async function showSubdivisionRevision({ draft, geometry }, { guided = false } = {}) {
  const study = state().study;
  if (study?.id !== draft.study_id || state().draft?.id !== draft.id) return;
  await enterStudy(study, draft.id, { guided });
  void refreshWorkspace();
  toast(`Using ${geometry.name}.`, 'success');
}

async function useSubdividedRevision(geometryId, restoringFace = null) {
  if (!geometryId || workspaceRoot.inert) return;
  if (setupTaskChanged(state().draft)) {
    toast('Confirm or cancel the geometry edits before switching revisions.', 'error');
    return;
  }
  const draftId = state().draft?.id;
  if (!draftId) return;
  const message = restoringFace === null
    ? 'Switch this setup to the subdivided STEP revision?'
    : `Restore the STEP before face ${restoringFace} was subdivided? Any fixed support covering only part of that face will be cleared in this setup.`;
  const confirmed = await confirmAction({
    title: restoringFace === null ? 'Use subdivided STEP revision?' : 'Restore previous STEP revision?',
    body: message,
    confirmLabel: restoringFace === null ? 'Switch revision' : 'Restore STEP',
    cancelLabel: 'Cancel',
    destructive: restoringFace !== null,
  });
  if (!confirmed) return;
  workspaceRoot.inert = true;
  try {
    if (!(await saveBeforeLeaving()) || state().draft?.id !== draftId) return;
    const response = await api.useSubdivision(draftId, {
      version: state().draft.version, geometry_id: geometryId, discard_partial_fixed: restoringFace !== null,
    });
    await showSubdivisionRevision(response);
  } catch (error) {
    toast(`Could not switch revisions: ${error.message}`, 'error');
  } finally {
    workspaceRoot.inert = false;
  }
}

let studyGeneration = 0;

/** Enter the workspace screen for a study, loading its draft and geometry. */
async function enterStudy(study, draftId, { loadGeometry = true, guided = false, run = null } = {}) {
  setupTask = null;
  setupView = 'setupLedger';
  guideOnImport = guided;
  meshSeedDraftId = null;
  orientationWindow.resetSession();
  orientationHoverPreview = null;
  ++orientationElementsGeneration;
  orientationElementsRequest = null;
  const generation = ++studyGeneration;
  ++runGeneration;
  fieldAbort?.abort();
  supersedeBoreRequest();
  resetSetupGuidance(null);
  store.set({
    screen: 'study',
    mode: run ? 'results' : 'setup',
    study,
    draft: null,
    draftSave: { status: 'idle', message: '' },
    geometry: null,
    geometryPolling: false,
    model: null,
    modelLoadError: null,
    run,
  });
  syncLoadGuides();
  await ensureViewer();
  await refreshMaterialsAndCapabilities();
  if (generation !== studyGeneration) return;
  actions.render();
  try {
    const summary = state().workspace.studies.find((entry) => entry.id === study.id);
    const selectedDraft = draftId ?? summary?.draft_id;
    if (selectedDraft) {
      const record = normalizeDraft(await api.getDraft(selectedDraft));
      if (generation !== studyGeneration) return;
      store.set({
        draft: { ...record, physical: hydratePhysical(record) },
        draftSave: { status: 'saved', message: '' },
      });
      syncLayerFrame();
      syncLoadGuides();
    }
  } catch (error) {
    if (generation !== studyGeneration) return false;
    toast(`Could not load draft: ${error.message}`, 'error');
    if (!run) return false;
  }
  if (generation !== studyGeneration) return false;
  if (loadGeometry) await loadStudyGeometry(generation);
  return generation === studyGeneration;
}

/** Load or reconnect the study's geometry import status. */
async function loadStudyGeometry(generation = studyGeneration) {
  const summary = state().workspace.studies.find((entry) => entry.id === state().study?.id);
  const geometryId = state().draft?.geometry_id ?? state().geometry?.id ?? summary?.geometry_id;
  if (!geometryId) {
    store.set({ geometry: null, geometryPolling: false, modelLoadError: null });
    return;
  }
  await pollGeometry(geometryId, generation);
}

/** @param {File} file */
async function importGeometry(file) {
  const study = state().study;
  if (!study) return;
  supersedeBoreRequest();
  const generation = studyGeneration;
  try {
    const response = await api.importGeometry(study.id, file);
    if (generation !== studyGeneration || state().study?.id !== study.id) return;
    const geometryId =
      firstString(response?.geometry, ['id', 'geometry_id']) ?? firstString(response, ['geometry_id']);
    const modelId = firstString(response, ['model_id']);
    if (!geometryId) throw new Error('The server did not return a geometry ID.');
    store.set({
      geometry: { id: geometryId, model_id: modelId, name: response.geometry?.name, state: 'queued', message: '' },
      geometryPolling: true,
      modelLoadError: null,
    });
    if (response?.draft) {
      const record = normalizeDraft(response.draft);
      if (record.id)
        store.set({
          draft: { ...record, physical: hydratePhysical(record) },
          draftSave: { status: 'saved', message: '' },
        });
    }
    await pollGeometry(geometryId, generation);
  } catch (error) {
    store.set({ geometry: { id: null, model_id: null, state: 'failed', message: error.message } });
    toast(`Import failed: ${error.message}`, 'error');
  }
}

/** Poll the true import status until the geometry is usable or failed. */
async function pollGeometry(geometryId, generation = studyGeneration) {
  if (generation !== studyGeneration) return;
  const knownGeometry = state().workspace.studies
    .find(({ id }) => id === state().study?.id)
    ?.geometries?.find(({ id }) => id === geometryId);
  let shouldRefreshCatalog = !knownGeometry || knownGeometry.import_state !== 'complete';
  store.set({ geometryPolling: true });
  for (;;) {
    try {
      const status = await api.geometryStatus(geometryId);
      if (generation !== studyGeneration) return;
      const normalized = normalizeStatus(status);
      const modelId = firstString(status?.geometry, ['model_id']) ?? firstString(status, ['model_id']);
      if (normalized.state === 'queued' || normalized.state === 'running') shouldRefreshCatalog = true;
      store.set({
        geometry: {
          id: geometryId,
          model_id: modelId ?? state().geometry?.model_id ?? null,
          name: status.name,
          state: normalized.state,
          message: normalized.message,
        },
        geometryPolling: normalized.state === 'queued' || normalized.state === 'running',
      });
      if (normalized.state === 'complete') {
        if (shouldRefreshCatalog) void refreshWorkspace({ background: true });
        await loadModelPreview(modelId ?? state().geometry?.model_id, generation);
        return;
      }
      if (normalized.state === 'failed') {
        if (shouldRefreshCatalog) void refreshWorkspace({ background: true });
        return;
      }
      if (!['queued', 'running'].includes(normalized.state)) return;
    } catch (error) {
      if (generation !== studyGeneration) return;
      store.set({
        geometry: { id: geometryId, model_id: null, state: 'failed', message: error.message },
        geometryPolling: false,
      });
      toast(`Geometry status failed: ${error.message}`, 'error');
      return;
    }
    await delay(1500);
  }
}

let previewGeneration = 0;
let orientationElementsGeneration = 0;
let orientationElementsRequest = null;

/** Exact CAD references for the displayed model, guarded against late responses. */
async function loadOrientationElements(modelId, generation = studyGeneration) {
  if (!modelId || generation !== studyGeneration) return null;
  const current = state().referenceElements;
  if (
    current?.model_id === modelId &&
    Array.isArray(current.faces) &&
    Array.isArray(current.edges)
  ) return current;
  if (orientationElementsRequest?.modelId === modelId)
    return orientationElementsRequest.promise;
  const request = ++orientationElementsGeneration;
  store.set({ orientationElementsLoading: true });
  const promise = api.orientationElements(modelId);
  orientationElementsRequest = { modelId, promise };
  try {
    const elements = await promise;
    const currentModelId = state().mode === 'setup'
      ? state().geometry?.model_id : state().run?.receipt?.model_id;
    if (
      generation !== studyGeneration || request !== orientationElementsGeneration ||
      currentModelId !== modelId
    ) return null;
    if (!Array.isArray(elements?.faces) || !Array.isArray(elements?.edges))
      throw Error('The server returned incomplete orientation reference metadata.');
    store.set({
      referenceElements: { model_id: modelId, faces: elements.faces, edges: elements.edges },
    });
    return state().referenceElements;
  } catch (error) {
    if (generation === studyGeneration && request === orientationElementsGeneration)
      toast(`Could not read CAD orientation references: ${error.message}`, 'error');
    return null;
  } finally {
    if (orientationElementsRequest?.promise === promise) orientationElementsRequest = null;
    if (request === orientationElementsGeneration)
      store.set({ orientationElementsLoading: false });
  }
}

/** Explicit preview load of the imported geometry into the shared viewport. */
async function loadModelPreview(modelId, generation = studyGeneration) {
  if (!modelId || generation !== studyGeneration) return;
  const preview = ++previewGeneration;
  ++orientationElementsGeneration;
  orientationElementsRequest = null;
  store.set((current) => ({
    modelLoadError: null,
    referenceElements: current.referenceElements?.model_id === modelId
      ? current.referenceElements
      : { faces: [], edges: [] },
    orientationElementsLoading: false,
  }));
  try {
    const geometry = await api.model(modelId);
    if (generation !== studyGeneration || preview !== previewGeneration || state().mode !== 'setup') return;
    store.set({
      modelLoadError: null,
      model: {
        id: modelId,
        name: String(geometry?.name ?? 'Imported geometry'),
        assembly: geometry.assembly ?? null,
        bounds: Array.isArray(geometry?.bounds) ? geometry.bounds : null,
        faceCount: Array.isArray(geometry?.faces)
          ? geometry.faces.length
          : new Set(geometry?.face_ids ?? []).size,
        faces: Array.isArray(geometry?.faces)
          ? geometry.faces.map((face) => ({ id: face.id, type: face.type, area_mm2: face.area_mm2,
            center: face.center, instance_id: face.instance_id, outward_normal: face.outward_normal,
            support_basis: face.support_basis,
            edge_lengths_mm: face.edge_lengths_mm }))
          : [],
        cylinderMeta: extractCylinderFaces(geometry),
        support_frame: geometry.support_frame,
        // Share the imported preview arrays with the geometry-only support
        // screen. No copy, additional CAD request, or volume mesh is needed.
        points: geometry.points,
        triangles: geometry.triangles,
        face_ids: geometry.face_ids,
        volume_mm3: Number.isFinite(geometry?.volume_mm3) ? geometry.volume_mm3 : null,
        suggested_mesh_mm: Number.isFinite(geometry?.suggested_mesh_mm) ? geometry.suggested_mesh_mm : null,
        suggested_mesh_basis: typeof geometry?.suggested_mesh_basis === 'string' ? geometry.suggested_mesh_basis : null,
      },
    });
    applyGeometryToViewer(geometry);
    const physical = state().draft?.physical;
    const suggestedMesh =
      Number.isFinite(geometry?.suggested_mesh_mm) && geometry.suggested_mesh_mm > 0
        ? geometry.suggested_mesh_mm
        : null;
    const shouldSeedMesh = Boolean(meshSeedDraftId && state().draft?.id === meshSeedDraftId);
    if (shouldSeedMesh) meshSeedDraftId = null;
    if (geometry.assembly && physical?.solver !== 'calculix-static' && physical) {
      editPhysical({
        solver: 'calculix-static',
        ...(shouldSeedMesh ? { mesh_mm: suggestedMesh ?? 8 } : {}),
        material: null,
        assembly_assignments: physical.material
          ? Object.fromEntries(geometry.assembly.instances.map(({ id }) =>
            [id, { material: physical.material, print_bed_face: null, plasticity: false }]))
          : {},
      });
    } else if (shouldSeedMesh && suggestedMesh !== null && physical) {
      editPhysical({ mesh_mm: suggestedMesh });
    }
    if (guideOnImport && state().draft) {
      guideOnImport = false;
      beginSetupTask('geometry', true);
    } else if (state().draft && !setupTask) {
      const pinned = readDevGuidedPin();
      if (pinned) {
        const available = setupSteps(state().model, state().draft.physical);
        beginSetupTask(available.includes(pinned) ? pinned : (available[0] ?? 'geometry'), true);
      }
    }
  } catch (error) {
    if (generation === studyGeneration && preview === previewGeneration) {
      store.set({ modelLoadError: error.message || 'Unable to load geometry preview.' });
    }
    toast(`Could not load geometry preview: ${error.message}`, 'error');
  }
}

async function refreshMaterialsAndCapabilities() {
  if (state().materials.length && state().capabilities.length) return;
  try {
    const [materials, capabilities] = await Promise.all([api.materials(), api.capabilities()]);
    installUnits(capabilities?.units);
    installSolverCompatibility(capabilities?.compatibility);
    store.set({
      materials: Array.isArray(materials) ? materials : [],
      capabilities: Array.isArray(capabilities?.solvers) ? capabilities.solvers : [],
    });
  } catch (error) {
    toast(`Could not load materials: ${error.message}`, 'error');
  }
}

/** Fit the selected connected bore, superseding responses from older selections. */
async function confirmBore() {
  const draft = state().draft;
  const physical = draft?.physical;
  const modelId = state().geometry?.model_id ?? draft?.model_id;
  if (
    !physical?.offset_load ||
    offsetStep !== 'bore' ||
    !modelId ||
    !physical.load_faces.length ||
    state().mode !== 'setup'
  ) {
    toast('Choose Offset shaft/bore, a model, and at least one cylindrical bore face first.', 'error');
    return false;
  }
  const nonCylinder = (state().model?.faces ?? []).find(
    (face) => physical.load_faces.includes(face.id) && face.type !== 'Cylinder',
  );
  if (nonCylinder) {
    toast(`Face ${nonCylinder.id} is not cylindrical. Select connected cylindrical faces of one bore.`, 'error');
    return false;
  }
  const draftId = draft.id;
  const faces = physical.load_faces.slice().sort((a, b) => a - b);
  const signature = faces.join(',');
  const orientationSignature = JSON.stringify(physical.part_orientation ?? null);
  const generation = ++boreFrameGeneration;
  store.set({ boreFrameBusy: true, boreFrameError: null });
  try {
    const frame = await api.offsetBore(modelId, faces, physical.part_orientation);
    const current = state().draft?.physical;
    const currentSignature = (current?.load_faces ?? []).slice().sort((a, b) => a - b).join(',');
    if (
      generation !== boreFrameGeneration ||
      state().draft?.id !== draftId ||
      state().geometry?.model_id !== modelId ||
      state().mode !== 'setup' ||
      signature !== currentSignature ||
      JSON.stringify(current?.part_orientation ?? null) !== orientationSignature ||
      !current?.offset_load ||
      offsetStep !== 'bore'
    ) return false;
    editPhysical((physical) => applyBoreFrame(physical, frame, modelId));
    // Fitting the bore finishes only this task; later shoulder/tail/arm
    // settings are intentionally allowed to remain incomplete.
    store.set({ boreFrameError: null });
    offsetStep = 'shoulder';
    actions.render();
    return true;
  } catch (error) {
    const current = state().draft?.physical;
    const currentSignature = (current?.load_faces ?? []).slice().sort((a, b) => a - b).join(',');
    if (
      generation === boreFrameGeneration &&
      state().draft?.id === draftId &&
      state().geometry?.model_id === modelId &&
      state().mode === 'setup' &&
      currentSignature === signature &&
      JSON.stringify(current?.part_orientation ?? null) === orientationSignature &&
      current?.offset_load &&
      offsetStep === 'bore'
    ) {
      store.set({ boreFrameError: error.message });
      toast(`Bore fit failed: ${error.message}`, 'error');
    }
    return false;
  } finally {
    if (generation === boreFrameGeneration) store.set({ boreFrameBusy: false });
  }
}

/* ------------------------------------------------------------------ */
/* Submission and run tracking                                         */
/* ------------------------------------------------------------------ */

/** Validate, flush the draft, then submit the immutable run snapshot. */
async function submitRun() {
  const draft = state().draft;
  if (!draft?.physical) return;
  // Recheck at the action boundary: the same projected choices disable
  // incompatible adapters, but a stale or changed capability must never submit.
  const solver = solverChoices(draft.physical, state().capabilities)
    .find((choice) => choice.value === draft.physical.solver);
  if (!solver || solver.disabled) {
    toast(solver?.reason || 'The selected solver is not available for this setup.', 'error');
    return;
  }
  const validation = validatePhysical(draft.physical, state().model ?? {});
  if (!validation.ok) {
    toast(validation.issues[0], 'error');
    return;
  }
  if (state().model?.assembly) {
    const missingSupports = setupTaskIssue('supports', state().model, draft.physical);
    if (missingSupports) return toast(missingSupports, 'error');
  }
  if (state().geometry?.state !== 'complete') {
    toast('Geometry import is not complete yet.', 'error');
    return;
  }
  if (setupTask?.kind === 'solver') finishSetupTask(true);
  else if (setupTask) return;
  store.set({ submitBusy: true });
  try {
    const saved = await saveDraftNow();
    const current = state().draft;
    if (!saved || !current?.physical || saved.id !== current.id) {
      toast('The draft was not saved, so the run was not submitted. Resolve the save issue and try again.', 'error');
      return;
    }
    const submission = {
      version: current.version,
      run_name: current.name || undefined,
    };
    let response = await api.submit(current.id, { ...submission, review_restraints: true });
    if (!response.id && response.restraint_warnings?.length) {
      const hasActionable = response.restraint_warnings.some((entry) => !String(entry).startsWith('Note:'));
      if (hasActionable) {
        const hasContactRisk = response.restraint_warnings.some((entry) =>
          /while contact is open|unrestrained rigid-body motion/i.test(String(entry)),
        );
        const promptLines = formatRestraintWarningsSummary(response.restraint_warnings);
        const title = hasContactRisk ? 'Review contact restraints' : 'Review setup warnings';
        const footer = hasContactRisk
          ? 'The solver may fail to converge if contact does not restrain these bodies. Calculate anyway?'
          : 'Calculate anyway?';
        const proceed = await confirmAction({
          title,
          body: [...promptLines, footer].join('\n\n'),
          confirmLabel: 'Calculate anyway',
          cancelLabel: 'Cancel',
        });
        if (!proceed) return;
      }
      response = await api.submit(current.id, submission);
    }
    const runId = firstString(response, ['run_id', 'id']) ?? firstString(response, ['id']);
    if (!runId) throw new Error('The server did not return a run ID.');
    const queued = Boolean(response.queued);
    const activeTracked = ['queued', 'running'].includes(state().trackedRun?.state);
    if (queued && activeTracked) {
      store.set({ draftSave: { status: 'saved', message: '' } });
      toast(`Run ${shortId(runId)} queued behind the active job.`);
      void refreshWorkspace({ background: true });
      scheduleJobPolling();
    } else {
      store.set({
        trackedRun: {
          id: runId,
          name: current.name || null,
          state: 'queued',
          message: queued ? 'Queued · waiting for active job' : 'Waiting for the worker',
        },
        draftSave: { status: 'saved', message: '' },
      });
      toast(`Run ${shortId(runId)} ${queued ? 'queued' : 'submitted'}. The pill tracks its real status.`);
      void refreshWorkspace({ background: true });
      scheduleJobPolling();
    }
  } catch (error) {
    if (error.status === 409)
      toast(`Solver busy: ${error.message}`, 'error');
    else toast(`Submit failed: ${error.message}`, 'error');
  } finally {
    store.set({ submitBusy: false });
  }
}

/* ------------------------------------------------------------------ */
/* Job polling (server status only, no invented progress)              */
/* ------------------------------------------------------------------ */

let pollTimer = null;
let pollGeneration = 0;
let statusInFlightRunId = null;
let fallbackPollInFlight = false;
let jobDetailsOpen = false;

function hasPollingWork(s = state()) {
  const tracked = s.trackedRun;
  const trackedActive = ['queued', 'running'].includes(tracked?.state);
  const isConcreteRun = Boolean(tracked && tracked.kind !== 'study_job' && typeof tracked.id === 'string');
  if (isConcreteRun) {
    return trackedActive || (jobDetailsOpen && !tracked.details);
  }
  return s.workspace.active_jobs.length > 0 || trackedActive;
}

function setJobDetailsOpen(open) {
  jobDetailsOpen = open;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (hasPollingWork()) scheduleJobPolling();
}

function pickPrimaryActiveJob(jobs) {
  return (
    jobs.find((job) => typeof job.id === 'string' && job.state === 'running' && job.kind !== 'study_job') ??
    jobs.find((job) => typeof job.id === 'string' && job.state === 'running') ??
    jobs.find((job) => typeof job.id === 'string')
  ) ?? null;
}

let lifecycleTimer = null;
let lifecycleBusy = false;
let lastLifecycleJobs = null;

async function checkServerActivity() {
  if (lifecycleBusy || shutdownInProgress) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  const initial = state();
  if (workspaceRefreshInFlight > 0 || (!initial.workspace.loaded && !initial.workspace.error)) return;
  lifecycleBusy = true;
  try {
    const lifecycle = await api.lifecycle();
    if (shutdownInProgress) return;
    const jobs = normalizeLifecycleJobs(lifecycle?.active_jobs);
    const current = state();
    const needsRefresh = shouldRefreshWorkspaceForLifecycle({
      lifecycleJobs: jobs,
      previousJobs: lastLifecycleJobs,
      workspaceJobs: current.workspace.active_jobs,
      trackedRun: current.trackedRun,
      geometryPolling: current.geometryPolling,
    });
    if (needsRefresh) {
      const refreshed = await refreshWorkspace({ background: true });
      if (refreshed) lastLifecycleJobs = jobs;
    } else {
      lastLifecycleJobs = jobs;
    }
  } catch {
    // Quietly retry on the next tick if the server is restarting.
  } finally {
    lifecycleBusy = false;
  }
}

function startServerActivityWatch() {
  if (lifecycleTimer) return;
  lifecycleTimer = setInterval(() => void checkServerActivity(), 4000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkServerActivity();
  });
  window.addEventListener('focus', () => void checkServerActivity());
}

function scheduleJobPolling() {
  if (pollTimer || !hasPollingWork()) return;
  pollTimer = setInterval(() => void pollTick(), jobDetailsOpen ? 1000 : 3000);
  void pollTick();
}

async function stopRun(id) {
  const { trackedRun, stoppingRunId, workspace } = state();
  const activeEntry = (workspace?.active_jobs ?? []).find((entry) => entry.id === id);
  const isTrackedActive = trackedRun?.id === id && ['queued', 'running'].includes(trackedRun.state);
  const isQueuedRun = activeEntry && activeEntry.kind !== 'study_job' && ['queued', 'running'].includes(activeEntry.state);
  if (stoppingRunId || (!isTrackedActive && !isQueuedRun))
    return;
  store.set({ stoppingRunId: id });
  try {
    const { state: phase, message } = normalizeRunStatus(await api.stopRun(id));
    ++pollGeneration;
    store.set((current) => {
      const job = current.trackedRun;
      if (job?.id !== id) return {};
      return {
        trackedRun: {
          ...job,
          state: phase,
          message,
          details: job.details ? { ...job.details, state: phase, message } : null,
          detailError: false,
        },
      };
    });
    if (!isTrackedActive) toast(`Queued run ${shortId(id)} cancelled.`);
    void refreshWorkspace({ background: true });
  } catch (error) {
    toast(`Could not stop the run: ${error.message}`, 'error');
  } finally {
    store.set({ stoppingRunId: null });
  }
}

async function pollTick() {
  const s = state();
  if (!hasPollingWork(s)) {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    return;
  }
  const tracked = s.trackedRun;
  const isConcreteRun = Boolean(tracked && tracked.kind !== 'study_job' && typeof tracked.id === 'string');
  if (isConcreteRun) {
    const runId = tracked.id;
    // Keep at most one status request in flight for the tracked run so a slow
    // response finishes and renders instead of stacking or being superseded.
    if (statusInFlightRunId === runId) return;
    const generation = pollGeneration;
    statusInFlightRunId = runId;
    try {
      const details = normalizeRunStatus(await api.runStatus(runId));
      if (generation !== pollGeneration || state().trackedRun?.id !== runId) return;
      const currentTracked = state().trackedRun;
      const prevState = currentTracked.state;
      const stateChanged = prevState !== details.state;
      const justCompleted = prevState !== 'complete' && details.state === 'complete';
      store.set((current) => {
        if (current.trackedRun?.id !== runId) return {};
        return {
          trackedRun: {
            ...current.trackedRun,
            state: details.state,
            message: details.message,
            details,
            detailError: false,
          },
        };
      }, { jobPoll: true });
      if (justCompleted && state().trackedRun?.id === runId) {
        toast(`Run ${shortId(runId)} finished. Open its results from the run status or launch screen.`);
      }
      if (!hasPollingWork() && pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (stateChanged) {
        void refreshWorkspace({ background: true });
      }
    } catch {
      if (generation !== pollGeneration || state().trackedRun?.id !== runId) return;
      store.set((current) => {
        if (current.trackedRun?.id !== runId) return {};
        return { trackedRun: { ...current.trackedRun, detailError: true } };
      }, { jobPoll: true });
    } finally {
      if (statusInFlightRunId === runId) statusInFlightRunId = null;
    }
    return;
  }
  if (fallbackPollInFlight) return;
  fallbackPollInFlight = true;
  try {
    await refreshWorkspace({ background: true });
  } finally {
    fallbackPollInFlight = false;
  }
}

/* ------------------------------------------------------------------ */
/* Results: generation-superseded run + field loads                     */
/* ------------------------------------------------------------------ */

let runGeneration = 0;
let fieldGeneration = 0;
let fieldAbort = null;
let pendingRunSetup = null;
// Carry the active field across run navigation, including while a run is loading.
let lastResultFieldId = null;

/** Establish the selected run and its source draft before streaming results. */
async function prepareRunSetup(runId, studyId) {
  if (setupTask) finishSetupTask(false);
  let generation = ++runGeneration;
  let receipt;
  try {
    await waitForProbeSaves([runId]);
    receipt = normalizeRunReceipt(await api.run(runId));
  } catch (error) {
    if (generation === runGeneration) toast(`Cannot open run: ${error.message}`, 'error');
    return false;
  }
  if (generation !== runGeneration) return false;
  // A reference opens the same run within the study from which it was selected.
  const context = state().workspace.studies.find((entry) => entry.id === studyId && entry.runs.some((run) => run.id === runId))
    ?? state().workspace.studies.find((entry) => entry.id === receipt.study_id)
    ?? { id: receipt.study_id, name: 'Study' };
  const run = { receipt, summary: null, fields: [], fieldId: null, range: null, exterior: null, loading: true, error: null };
  if (context.id !== state().study?.id || receipt.draft_id !== state().draft?.id) {
    if (!(await saveBeforeLeaving()) || generation !== runGeneration) return false;
    const entering = enterStudy(context, receipt.draft_id, { loadGeometry: false, run });
    // Entering the source draft starts a new navigation generation.
    generation = runGeneration;
    if (!(await entering) || generation !== runGeneration) return false;
  } else {
    ++previewGeneration;
    orientationWindow.resetSession();
    orientationHoverPreview = null;
    fieldAbort?.abort();
    store.set({ study: context, mode: 'results', run });
  }
  return { receipt, generation };
}

/** Intentionally open a completed run as results. */
async function openRun(
  runId,
  {
    studyId,
    fieldId = lastResultFieldId,
    triangleBudget = null,
    resultScope = null,
    resultsDrawerId = null,
    focusedInstances = null,
  } = {},
) {
  // Every fresh run open — including reopening the same run after leaving
  // Results or returning home — starts on Summary, with the right drawer
  // actually open. Ordinary re-renders of the already-open result never pass
  // here, so user drawer and collapse choices persist.
  lastResultDrawerRunId = null;
  resultsDrawerView = resultSummaryDrawer;
  collapsedDrawers.delete('rightDrawer');
  const opening = { id: runId, preparation: prepareRunSetup(runId, studyId) };
  pendingRunSetup = opening;
  const prepared = await opening.preparation;
  if (pendingRunSetup === opening) pendingRunSetup = null;
  renderSavedViewPicker(state());
  if (!prepared || prepared.generation !== runGeneration) return false;
  const { receipt, generation } = prepared;
  if (state().screen === 'study') await ensureViewer();
  if (generation !== runGeneration) return false;
  if (viewer && state().mode === 'results') {
    syncLoadGuides();
    viewer.setAppearance({ model: false, outlines: false, mesh: false, markers: false, grid: false, layers: false });
    viewer.setMarkers([]);
  }
  await refreshMaterialsAndCapabilities();
  try {
    if (generation !== runGeneration) return;
    let summary = null;
    try {
      summary = await api.resultSummary(runId);
    } catch (error) {
      if (generation !== runGeneration) return;
      store.set((current) => ({ run: { ...current.run, error: `Result summary: ${error.message}` } }));
    }
    if (generation !== runGeneration) return;
    const fields = (summary?.exterior?.fields ?? [])
      .filter((entry) => entry && typeof entry === 'object')
      .map(normalizeFieldMeta)
      .filter((field) => field.id);
    if (receipt.model_id && receipt.physical)
      fields.push({ id: SETUP_SUPPORTS_FIELD, label: 'Setup & supports', unit: null });
    const metricSummary = summary?.summary && typeof summary.summary === 'object' ? summary.summary : summary;
    let generatedBodies = [];
    let generatedHardwareError = '';
    if (metricSummary?.screw_mount) {
      try {
        const hardware = await api.resultHardware(runId);
        generatedBodies = hardware.bodies.map((body, index) => ({ ...body, instance_id: -2-index }));
      } catch (error) {
        generatedHardwareError = error.message;
      }
    }
    if (generation !== runGeneration) return;
    const maxTriangleBudget = summary?.exterior?.max_triangle_budget;
    const budget = Number.isInteger(triangleBudget) && triangleBudget >= 1 && triangleBudget <= maxTriangleBudget
      ? triangleBudget : summary?.exterior?.default_triangle_budget;
    store.set((current) => ({
      run: {
        ...current.run,
        summary: metricSummary,
        generatedBodies,
        generatedHardwareError,
        solverProgress: metricSummary?.solver_progress ?? null,
        loading: false,
        assemblyFaceIds: summary?.assembly_face_ids ?? null,
        assemblyInstances: summary?.assembly_instances ?? [],
        fields,
        exteriorTriangleCount: summary?.exterior?.total_triangle_count,
        bodyTriangleCounts: summary?.exterior?.body_triangle_counts ?? {},
        triangleBudget: budget,
        resultScope,
        maxTriangleBudget,
      },
    }));
    if (!metricSummary?.solver_progress && receipt.physical?.solver === 'calculix-static') {
      api.runStatus(runId).then((statusData) => {
        if (generation !== runGeneration || !statusData?.solver_progress) return;
        store.set((current) => (
          current.run?.receipt?.id === runId
            ? { run: { ...current.run, solverProgress: statusData.solver_progress } }
            : {}
        ));
      }).catch(() => {});
    }
    const preferred = fields.find((field) => field.id === fieldId)
      ?? fields.find((field) => field.id === 'displacement') ?? fields[0];
    if (preferred) await setField(preferred.id, { generation });
    if (generation !== runGeneration) return;
    if (resultsDrawerId && RESULT_DRAWER_META[resultsDrawerId]?.el) {
      resultsDrawerView = RESULT_DRAWER_META[resultsDrawerId].el;
      collapsedDrawers.delete('rightDrawer');
      syncDrawerNavigation('results');
      if (resultsDrawerView === resultConnectionsDrawerEl) {
        resultConnectionsPanel.render(state());
      } else if (resultsDrawerView === resultBodiesDrawerEl) {
        resultBodiesPanel.render(state());
      }
    }
    if (Array.isArray(focusedInstances) && focusedInstances.length) {
      focusResultInstances(focusedInstances);
      if (resultsDrawerView === resultConnectionsDrawerEl) {
        resultConnectionsPanel.syncOverlay(state(), true);
      }
    }
    else store.set((current) => ({ run: { ...current.run, loading: false } }));
    return generation === runGeneration && !state().run?.error;
  } catch (error) {
    if (generation !== runGeneration) return;
    store.set((current) => ({
      run: { ...current.run, loading: false, error: `Cannot open run: ${error.message}` },
    }));
  }
}

function resultSetupModel(model, placement) {
  const { points, triangles, face_ids, bounds, faces } = model;
  // Both result views draw in the saved study frame and share a camera.
  const placedPoints = placement ? points.map((point) => orientationVectorOnPoint(placement, point)) : points;
  return {
    points: placedPoints,
    triangles,
    face_ids,
    faces,
    bounds: placement?.center_at_origin != null ? geometryBounds(placedPoints)
      : placement && bounds ? transformedBounds(bounds, placement.rotation, placement.source_center_mm) : bounds,
  };
}

function loadedAssemblyInstances(faceIds, assemblyFaceIds) {
  if (!assemblyFaceIds) return null;
  const faces = new Set(faceIds);
  return new Set(Object.entries(assemblyFaceIds)
    .filter(([, ids]) => ids.some((id) => faces.has(id))).map(([instance]) => Number(instance)));
}

// Layer indicators are placeholder zeros where elements are homogenized infill only
// (or unlayered); the saved result lists those nodes as layer_not_evaluated.
/**
 * Project one exterior payload into the run's viewer state. Range, values,
 * and not-evaluated masking come from the shared result-field decoder.
 * @param {any} exterior payload for one field
 * @param {string} fieldId
 * @param {{loadedInstances?: Map<string, number[]>}|null} previous previous exterior state
 * @param {Record<string, number[]>|null} assemblyFaceIds
 */
function exteriorFieldView(exterior, fieldId, previous, assemblyFaceIds) {
  const loadedInstances = previous ? previous.loadedInstances : loadedAssemblyInstances(exterior.face_ids, assemblyFaceIds);
  const decoded = decodeExteriorField(exterior, fieldId, previous ?? null);
  return {
    range: decoded.range,
    setupModel: null,
    exterior: {
      ...(previous ?? decoded.geometry),
      values: decoded.values,
      notEvaluated: decoded.notEvaluated,
      loadedInstances,
      instanceRanges: exterior.instance_ranges ?? null,
      faceRanges: exterior.instance_ranges && new Map(
        Object.entries(exterior.instance_ranges).flatMap(([id, interval]) =>
          (assemblyFaceIds?.[id] ?? []).map((faceId) => [faceId, interval])),
      ),
    },
  };
}

/**
 * Fetch one exterior field for the open run, superseding any older
 * field request so an old response can never overwrite a newer selection.
 * @param {string} fieldId
 */
async function setField(fieldId, {
  generation = runGeneration,
  triangleBudget = state().run?.triangleBudget,
  unlimited = state().run?.unlimitedBudget === true,
  scope = state().run?.resultScope ?? null,
} = {}) {
  const run = state().run;
  if (!run?.receipt || !run.fields.some((field) => field.id === fieldId)) return;
  lastResultFieldId = fieldId;
  const setup = fieldId === SETUP_SUPPORTS_FIELD;
  const applied = fieldId === APPLIED_SUPPORTS_FIELD;
  const sameScope = JSON.stringify(scope) === JSON.stringify(run.resultScope ?? null);
  const previous = sameScope ? run.exterior : null;
  const token = ++fieldGeneration;
  fieldAbort?.abort();
  if (!setup && !scope && !unlimited && run.exteriorTriangleCount > triangleBudget) {
    if (viewer && state().mode === 'results' && viewerGeometryKey) {
      viewer.clearGeometry();
      viewerGeometryKey = null;
    }
    store.set({
      run: { ...run, fieldId, triangleBudget, unlimitedBudget: false, resultScope: null, resultPicker: null, shownTriangleCount: null,
        focusedInstances: [],
        focusedInstance: null, focusRange: null,
        loading: false, pendingField: null, fieldLoading: false, exterior: null, setupModel: null, range: null, error: null },
    });
    return;
  }
  const controller = new AbortController();
  fieldAbort = controller;
  store.set((current) => ({
    run: { ...current.run, triangleBudget, pendingField: fieldId, fieldLoading: true, error: null },
  }));
  try {
    const { signal } = controller;
    let view;
    if (setup) {
      const setupModel = run.fieldId === fieldId && run.setupModel
        ? run.setupModel
        : resultSetupModel(await api.model(run.receipt.model_id, { signal }), run.receipt.physical.part_orientation);
      view = { setupModel, exterior: null, range: null, shownTriangleCount: null };
    } else if (applied) {
      const reusable = previous ?? (sameScope && run.fieldId === fieldId ? run.setupModel : null);
      let setupModel = reusable && (unlimited || reusable.triangles.length <= triangleBudget) ? reusable : null;
      if (!setupModel) {
        const payload = await api.appliedSupports(run.receipt.id, { signal, maxTriangles: triangleBudget, unlimited, scope });
        setupModel = { ...payload, loadedInstances: loadedAssemblyInstances(payload.face_ids, run.assemblyFaceIds) };
      }
      view = { setupModel, exterior: null, range: null, shownTriangleCount: setupModel.triangles.length };
    } else {
      const payload = await api.resultExterior(run.receipt.id, fieldId, {
        signal, includeGeometry: !previous, maxTriangles: triangleBudget, unlimited, scope,
      });
      view = exteriorFieldView(payload, fieldId, previous, run.assemblyFaceIds);
      view.shownTriangleCount = payload.total_triangle_count;
    }
    if (token !== fieldGeneration || generation !== runGeneration) return;
    store.set((current) => ({
      run: {
        ...current.run,
        fieldId,
        unlimitedBudget: unlimited,
        resultScope: scope,
        resultPicker: null,
        loading: false,
        pendingField: null,
        fieldLoading: false,
        error: null,
        ...view,
      },
    }));
    applyResultToViewer(state().run);
  } catch (error) {
    if (error?.name === 'AbortError' || token !== fieldGeneration || generation !== runGeneration)
      return;
    store.set((current) => ({
      run: { ...current.run, loading: false, pendingField: null, fieldLoading: false, error: error.message },
    }));
  }
}

function setTriangleBudget(triangleBudget, unlimited = false) {
  const { mode, run } = state();
  if (mode !== 'results' || !run?.fieldId || run.fieldId === SETUP_SUPPORTS_FIELD || !Number.isInteger(triangleBudget)
    || !(triangleBudget >= 1 && triangleBudget <= run.maxTriangleBudget)
    || (triangleBudget === run.triangleBudget && unlimited === !!run.unlimitedBudget))
    return;
  if (run.resultPicker || (run.shownTriangleCount && (unlimited || triangleBudget >= run.shownTriangleCount) && !run.fieldLoading)) {
    store.set({ run: { ...run, triangleBudget, unlimitedBudget: unlimited } });
    return;
  }
  void setField(run.pendingField ?? run.fieldId, { triangleBudget, unlimited });
}

function setResultScope(scope) {
  const { run, mode } = state();
  if (mode === 'results' && run?.fieldId && run.fieldId !== SETUP_SUPPORTS_FIELD)
    return setField(run.fieldId, { scope });
}

async function openResultPicker(kind, radius) {
  const { run, mode } = state();
  if (!run?.receipt || mode !== 'results') return;
  const token = ++fieldGeneration;
  fieldAbort?.abort();
  const controller = new AbortController();
  fieldAbort = controller;
  const section = kind === 'section';
  const key = section ? 'sectionModel' : 'hotspotRegions';
  const cached = section || run.hotspotRegions?.radius === radius ? run[key] : null;
  store.set({ run: { ...run, resultPicker: kind, sectionPlanes: [], pendingField: null, fieldLoading: !cached, error: null } });
  try {
    let value = cached;
    if (!value) {
      const { signal } = controller;
      value = section
        ? resultSetupModel(await api.model(run.receipt.model_id, { signal }), run.receipt.physical?.part_orientation)
        : await api.resultHotspots(run.receipt.id, { radius, signal });
    }
    if (token !== fieldGeneration || state().run?.receipt.id !== run.receipt.id) return;
    store.set((s) => ({ run: { ...s.run, [key]: value, fieldLoading: false } }));
    if (section) applyResultToViewer(state().run);
  } catch (error) {
    if (token === fieldGeneration && error.name !== 'AbortError')
      store.set((s) => ({ run: { ...s.run, fieldLoading: false, error: error.message } }));
  }
}

function closeResultPicker() {
  const { run } = state();
  if (!run?.resultPicker) return;
  ++fieldGeneration;
  fieldAbort?.abort();
  if (!run.exterior && !run.setupModel && viewerGeometryKey) {
    viewer?.clearGeometry();
    viewerGeometryKey = null;
  }
  store.set({ run: { ...run, resultPicker: null, sectionPlanes: [], fieldLoading: false, error: null } });
  applyResultToViewer(state().run);
}

function previewResultSection(planes) {
  const { run } = state();
  if (run?.resultPicker !== 'section' || !run.sectionModel) return;
  store.set({ run: { ...run, sectionPlanes: planes } });
  viewer?.setSectionGuide(run.sectionModel.bounds, planes);
}

/** Peak markers come only from real summary positions; absent data → none. */
function markersFromSummary(summary, fieldId) {
  if (!summary || typeof summary !== 'object') return [];
  const markers = [];
  const add = (key, appearanceKey) => {
    const position = summary[key];
    if (Array.isArray(position) && position.length === 3 && position.every(Number.isFinite))
      markers.push({ id: key, position, appearanceKey });
  };
  add('max_displacement_at_mm', 'movement_marker_color');
  add('max_stress_at_mm', 'stress_marker_color');
  const directionalPeak = summary.layer_indicators?.[fieldId]?.at_mm;
  if (Array.isArray(directionalPeak) && directionalPeak.length === 3 && directionalPeak.every(Number.isFinite))
    markers.push({ id: `${fieldId}_peak`, position: directionalPeak, appearanceKey: 'layer_marker_color' });
  return markers;
}

/** Resultants use the saved forces and moments and the immutable run's face IDs or endpoint. */
function resultForceVectors(run) {
  const summary = run?.summary;
  const physical = run?.receipt?.physical;
  if (!summary || !physical) return null;
  const focusedIds = focusedResultInstances(run);
  const focusedFaces = focusedIds.length
    ? focusedIds.flatMap((id) => run.assemblyFaceIds?.[id] ?? [])
    : [];
  const focusedFaceSet = new Set(focusedFaces);
  const loads = summary.loads?.length > 1 || summary.loads?.some((entry) => entry.moment_nmm)
    ? summary.loads.map((entry) => ({
        direction: entry.moment_nmm ?? entry.resultant_n,
        position: entry.centroid_mm,
        moment: Boolean(entry.moment_nmm),
      }))
    : [];
  const load = !loads.length && nonzeroVec3(summary.surface_force_n)
    ? {
        direction: summary.surface_force_n,
        ...(physical.offset_load
          ? { position: summary.offset_endpoint_mm }
          : {
              faceIds: focusedFaces.length
                ? (physical.load_faces.filter((id) => focusedFaceSet.has(id)).length
                    ? physical.load_faces.filter((id) => focusedFaceSet.has(id))
                    : focusedFaces)
                : physical.load_faces,
            }),
      }
    : null;
  if (focusedFaces.length) {
    // In isolated-body view, show the applied load direction anchored to the
    // isolated bodies (or their loaded faces) as an orientation reference; omit
    // whole-assembly reaction arrows that belong to hidden supports.
    const force = summary.applied_force_n ?? summary.surface_force_n;
    const scopedForce = loads.some((entry) => !entry.moment) && nonzeroVec3(force)
      ? { direction: force, faceIds: focusedFaces } : null;
    const scopedMoments = loads.filter((entry, index) => {
      const faces = index ? physical.additional_loads?.[index - 1]?.faces : physical.load_faces;
      return entry.moment && faces?.length && faces.every((face) => focusedFaceSet.has(face));
    });
    return { load: load ?? scopedForce, loads: scopedMoments, reaction: null, reactionMoment: null };
  }
  const engagedRigidStopFaces = (summary.rigid_stops ?? [])
    .filter((stop) => stop.engaged)
    .flatMap((stop) => stop.faces ?? []);
  const supportFaces = [
    ...(summary.applied_fixed_supports?.face_ids ?? physical.fixed_faces),
    ...physical.pinned_hole_faces,
    ...physical.sliding_plane_faces,
    ...elasticFaces(physical),
    ...clampFaces(physical.screw_mount),
    ...engagedRigidStopFaces,
  ];
  const reactionVectors = resultReactionVectors(summary);
  const reaction = reactionVectors.force ? { direction: reactionVectors.force, faceIds: supportFaces } : null;
  const reactionMoment = reactionVectors.moment
    ? { direction: reactionVectors.moment, moment: true, faceIds: supportFaces }
    : null;
  return { load, loads, reaction, reactionMoment };
}

function resultGeometryKey(run) {
  if (!run?.receipt) return null;
  if (run.resultPicker === 'section' && run.sectionModel) return `section-preview:${run.receipt.id}`;
  const kind = run.fieldId === SETUP_SUPPORTS_FIELD || run.fieldId === APPLIED_SUPPORTS_FIELD
    ? run.fieldId : 'result';
  const hidden = run.hiddenBodyIds?.filter((id) => id > 0);
  return `${kind}:${run.receipt.id}${run.resultScope ? JSON.stringify(run.resultScope) : ''}${hidden?.length ? JSON.stringify(hidden) : ''}`;
}

function setResultBodiesVisible(run, ids, visible) {
  if (!run || !ids.length) return;
  const hidden = new Set(run.hiddenBodyIds ?? []);
  for (const id of ids) {
    if (visible) hidden.delete(id);
    else hidden.add(id);
  }
  const byMaterial = new Map();
  for (const { material, instance_id } of run.summary?.assembly?.instances ?? []) {
    byMaterial.set(material, (byMaterial.get(material) ?? true) && hidden.has(instance_id));
  }
  const next = {
    ...run, hiddenBodyIds: [...hidden].sort((a, b) => a-b),
    hiddenMaterials: [...byMaterial].filter(([, allHidden]) => allHidden).map(([material]) => material),
  };
  store.set({ run: next });
  viewer?.setGeneratedBodyHover(null);
  viewer?.setResultHover(null);
  applyResultToViewer(next);
}

function setResultBodyVisible(idOrIds, visible) {
  const run = state().run;
  const valid = new Set(resultBodyInstances(run).map((body) => body.instance_id));
  const ids = (Array.isArray(idOrIds) ? idOrIds : [idOrIds]).filter((id) => valid.has(id));
  if (ids.length) setResultBodiesVisible(run, ids, visible);
}

function setResultMaterialVisible(material, visible) {
  const run = state().run;
  const ids = (run?.summary?.assembly?.instances ?? []).filter((body) => body.material === material)
    .map(({ instance_id }) => instance_id);
  setResultBodiesVisible(run, ids, visible);
}

function editResultMaterialLook(material, patch) {
  const { mode, run } = state();
  if (mode !== 'results' || !canEditResultMaterialLooks(run) || !resultMaterialGroups(run).has(material)) return;
  const resultMaterialLooks = new Map(run.resultMaterialLooks);
  resultMaterialLooks.set(material, { ...resultMaterialLooks.get(material), ...patch });
  updateResultMaterialView({ ...run, resultMaterialLooks, showMaterialAppearance: canShowMaterialAppearance(run) });
}

function updateResultMaterialView(run) {
  store.set({ run });
  if (viewer && viewerGeometryKey === resultGeometryKey(run)) {
    applyResultSurfaceStyle(run);
    renderOverlayLegend({ ...state().appearance, ...pendingAppearancePreview });
  }
}

function selectResultView(fieldId) {
  const { run, mode } = state();
  if (mode !== 'results' || !run) return;
  if (fieldId === MATERIAL_APPEARANCE_VIEW) {
    if (canShowMaterialAppearance(run)) updateResultMaterialView({ ...run, showMaterialAppearance: true });
    return;
  }
  if (run.showMaterialAppearance) {
    updateResultMaterialView({ ...run, showMaterialAppearance: false });
    if (fieldId === run.fieldId && !run.fieldLoading && !run.resultPicker) return;
  }
  return setField(fieldId);
}

let viewerResultMaterialLooks = false;

function connectionConditionViewActive() {
  return resultConnectionsPanel?.isConditionActive?.() === true;
}

function applyResultSurfaceStyle(run, geometryChanged = false) {
  const section = run.resultPicker === 'section' && run.sectionModel;
  const setup = run.fieldId === SETUP_SUPPORTS_FIELD;
  const connectionView = !section && connectionConditionViewActive();
  const materialView = showingMaterialAppearance(run);
  const looks = !section && (setup || materialView || connectionView) ? run.resultMaterialLooks ?? null : false;
  const changed = geometryChanged || looks !== viewerResultMaterialLooks;
  if (looks !== false && changed) {
    const { receipt } = run;
    if (run.summary?.assembly && run.assemblyFaceIds) {
      const faceLooks = new Map();
      for (const { instance_id: id, material } of run.summary.assembly.instances) {
        const look = resultMaterialLook(run, material, id);
        if (!look.color && !look.finish) continue;
        for (const face of run.assemblyFaceIds[id] ?? []) faceLooks.set(face, look);
      }
      viewer.setMaterialAppearance(null, faceLooks);
    } else {
      const part = resultMaterialLook(run, receipt.physical?.material?.name);
      applyMaterialAppearance({ ...receipt.materialAppearance, part }, setup ? run.setupModel.faces : null);
    }
  }
  if (setup || run.fieldId === APPLIED_SUPPORTS_FIELD || section || materialView || connectionView) viewer.setField(null);
  else applyResultFieldStyle();
  if (looks === false && changed && !geometryChanged) viewer.setMaterialAppearance(null, new Map());
  viewerResultMaterialLooks = looks;
}

function sameInstanceIds(a, b) {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function focusResultInstances(ids) {
  const { mode, run } = state();
  if (mode !== 'results') return;
  const inspectable = new Set(resultInspectableInstances(run).map(({ instance_id }) => instance_id));
  const requested = [...new Set(ids.filter((id) => inspectable.has(id)))].sort((a, b) => a - b);
  if (!requested.length && ids.length) return;
  const current = focusedResultInstances(run);
  const focusedInstances = sameInstanceIds(current, requested) ? [] : requested;
  const next = {
    ...run,
    focusedInstances,
    focusedInstance: focusedInstances[0] ?? null,
    focusRange: null,
  };
  store.set({ run: next });
  applyResultToViewer(next);
}

function focusResultInstance(id) {
  focusResultInstances([id]);
}

function showAllResultInstances() {
  focusResultInstances([]);
}

function previewResultInstance(idOrIds) {
  const { mode, run } = state();
  if (!viewer || mode !== 'results' || viewerGeometryKey !== resultGeometryKey(run)) return;
  if (run.generatedBodies?.length) {
    viewer.setGeneratedBodyHover(idOrIds);
    return viewer.setResultHover(null);
  }
  if (idOrIds == null) return viewer.setResultHover(null);
  const inspectable = new Set(resultInspectableInstances(run).map(({ instance_id }) => instance_id));
  if (!Array.isArray(idOrIds)) {
    const faceIds = inspectable.has(idOrIds) ? run.assemblyFaceIds?.[idOrIds] ?? null : null;
    return viewer.setResultHover(faceIds);
  }
  const focusedIds = focusedResultInstances(run);
  if (focusedIds.length) {
    const matched = idOrIds.filter((id) => focusedIds.includes(id) && inspectable.has(id));
    const faceIds = matched.flatMap((id) => run.assemblyFaceIds?.[id] ?? []);
    return viewer.setResultHover(faceIds.length ? faceIds : null);
  }
  const faceIds = idOrIds.flatMap((id) => (inspectable.has(id) ? (run.assemblyFaceIds?.[id] ?? []) : []));
  viewer.setResultHover(faceIds.length ? faceIds : null);
}

let resultPartHasVisibleFaces = true;

/** Draw the active view of the saved run. */
function applyResultToViewer(run) {
  if (!viewer || state().mode !== 'results') return;
  const { exterior, fieldId, setupModel, receipt } = run;
  const section = run.resultPicker === 'section' && run.sectionModel;
  const applied = fieldId === APPLIED_SUPPORTS_FIELD;
  const setup = applied || fieldId === SETUP_SUPPORTS_FIELD;
  const surface = section || (setup ? setupModel : exterior);
  if (!surface?.points) return;
  const key = resultGeometryKey(run);
  const cameraKey = `result:${receipt.id}`;
  const geometryChanged = viewerGeometryKey !== key;
  if (geometryChanged) {
    viewer.setResultFocus(null);
    const geometry = {
      points: surface.points,
      triangles: surface.triangles,
      face_ids: surface.face_ids,
      sharpOutlines: Boolean(section),
    };
    resultPartHasVisibleFaces = true;
    const excluded = new Set(!section ? (run.hiddenBodyIds ?? []).flatMap((id) => run.assemblyFaceIds?.[id] ?? []) : []);
    if (excluded.size) {
      const triangles = [], faceIds = [];
      surface.face_ids.forEach((id, index) => {
        if (!excluded.has(id)) {
          triangles.push(surface.triangles[index]);
          faceIds.push(id);
        }
      });
      resultPartHasVisibleFaces = faceIds.length > 0;
      if (resultPartHasVisibleFaces) Object.assign(geometry, { triangles, face_ids: faceIds });
    }
    if (Array.isArray(surface.bounds)) geometry.bounds = surface.bounds;
    viewer.setGeometry(geometry, { keepCamera: resultCameraKey === cameraKey });
    viewer.setSelections(section || !setup ? {} : applied
      ? { fixed: run.summary.applied_fixed_supports.face_ids }
      : selections(receipt.physical));
    viewerGeometryKey = key;
    resultCameraKey = cameraKey;
  }
  const vectors = section ? null : exterior?.vectors ?? null;
  const activeFieldMeta = run.fields?.find((f) => (f.id ?? f.name) === fieldId) ?? null;
  if (vectors && exterior?.values) {
    probeFieldSampler.seed(receipt.id, fieldId, exterior.values, {
      maxTriangles: run.triangleBudget,
      unlimited: run.unlimitedBudget === true,
      scope: run.resultScope ?? null,
    });
  }
  resultProbes.setActiveField(activeFieldMeta);
  resultProbes.setExaggeration(vectors ? state().exaggeration : 0);
  viewer.setDisplacement(vectors);
  viewer.setExaggeration(vectors ? state().exaggeration : 0);
  viewer.setResultContextPick(vectors && !setup
    ? (payload) => resultProbes.openContextMenu(payload)
    : (setup
      ? (payload) => resultProbes.openContextMenu({ ...payload, annotationsOnly: true })
      : null));
  viewer.setResultProbeDrag(vectors && !setup
    ? (event) => resultProbes.handleDrag(event)
    : null);
  viewer.setResultSweepHover(vectors && !setup
    ? (hit) => resultProbes.handleSweepHover(hit)
    : null);
  if (resultProbesRunId !== receipt.id) {
    if (resultProbesRunId) probeFieldSampler.clear(resultProbesRunId);
    resultProbesRunId = receipt.id;
    resultProbesHydrated = false;
  }
  if (vectors && !setup) {
    if (!resultProbesHydrated) {
      resultProbesHydrated = true;
      resultProbes.loadSavedProbes(receipt.probes ?? []);
    } else if (geometryChanged && resultProbes.getProbes().length) {
      resultProbes.refreshViewer();
    }
  } else if (resultProbesHydrated || resultProbes.getProbes().length) {
    resultProbesHydrated = false;
    resultProbes.clear();
  }
  syncStudyAnnotationsViews();
  renderOverlayLegend(state().appearance);
  const inspectable = new Set(resultInspectableInstances(run).map(({ instance_id }) => instance_id));
  const focusedIds = focusedResultInstances(run).filter((id) => inspectable.has(id));
  const focusedFaceIds = focusedIds.flatMap((id) => run.assemblyFaceIds?.[id] ?? []);
  viewer.setResultFocus(focusedFaceIds.length ? focusedFaceIds : null);
  const hardwareFocus = focusedIds.length === 1
    ? run.generatedBodies?.find((body) => body.instance_id === focusedIds[0])?.instance_id ?? null : null;
  viewer.setGeneratedBodies(!applied && !section && run.generatedBodies?.length ? run.generatedBodies : null,
    hardwareFocus, (setup && !hardwareFocus) || (focusedIds.length === 1 && focusedIds[0] === CLAMP_PART_BODY_ID),
    resultPartHasVisibleFaces && (!run.generatedBodies?.length || resultBodyVisible(run, CLAMP_PART_BODY_ID)), run.hiddenBodyIds);
  const focusRange = focusedFaceIds.length
    ? viewer.resultFocusRange(exterior.values, exterior.notEvaluated)
    : null;
  const focusChanged = !sameInstanceIds(focusedResultInstances(run), focusedIds) ||
    run.focusRange?.min !== focusRange?.min || run.focusRange?.max !== focusRange?.max;
  if (focusChanged)
    store.set({ run: {
      ...run,
      focusedInstances: focusedIds,
      focusedInstance: focusedIds[0] ?? null,
      focusRange,
    } });
  applyResultSurfaceStyle(run, geometryChanged);
  viewer.setMarkers(!section && fieldId === SETUP_SUPPORTS_FIELD
    ? pointMarkers(receipt.physical, receipt.physical.part_orientation)
    : setup || section || hardwareFocus || focusedFaceIds.length || run.resultScope || run.hiddenBodyIds?.length
      ? [] : markersFromSummary(run.summary, fieldId));
  const appearance = effectiveViewerAppearance(state().appearance);
  viewer.setAppearance(section ? { ...appearance, model: true, outlines: true, mesh: false, loads: false } : appearance);
  viewer.setSectionGuide(section ? section.bounds : null, run.sectionPlanes);
  syncOrientationWorkflow();
  syncLayerFrame();
  syncLoadGuides();
  // viewer.setGeometry clears overlays, so the active connection-condition
  // overlay is reapplied deterministically after the geometry swap (not via
  // render ordering).
  resultConnectionsPanel.syncOverlay?.(null, true);
  renderOverlayLegend({ ...state().appearance, ...pendingAppearancePreview });
}

/** Clone an immutable run into an independent editable draft. */
async function copyToDraft({ includeSelfWeight = false } = {}) {
  const run = state().run;
  if (state().copyBusy || !run?.receipt) return;
  store.set({ copyBusy: true });
  try {
    if (!(await saveBeforeLeaving()) || state().mode !== 'results' || state().run?.receipt?.id !== run.receipt.id) return;
    let switchedGeometry = false;
    const response = await editName({
      title: includeSelfWeight ? 'Copy to draft with self-weight' : 'Copy to Draft',
      label: 'Draft name',
      value: `${run.receipt.name || 'Setup'}${includeSelfWeight ? ' with self-weight' : ' copy'}`,
      maxLength: 160,
      submitLabel: 'Create draft',
      destination: state().workspace.artifactOrganization
        ? { studies: state().workspace.studies, currentStudyId: state().study?.id } : null,
      geometryRevision: includeSelfWeight ? null : {
        studies: state().workspace.studies,
        currentStudyId: state().study?.id,
        currentGeometryId: run.receipt.geometry_id,
        hasMotion: Boolean(run.receipt.physical?.prescribed_displacements?.length || run.receipt.physical?.interference_fits?.length),
      },
      save: async (name, destination, geometryChoice, setStatus) => {
        if (geometryChoice?.mode === 'new') {
          let studyId = destination?.study_id ?? state().study?.id;
          if (destination?.new_study_name) {
            setStatus?.('Creating study…');
            const created = await api.createStudy(destination.new_study_name);
            studyId = created.id;
          }
          let geometryId = geometryChoice.geometryId;
          if (geometryChoice.file) {
            setStatus?.('Importing STEP…');
            const imported = await api.importGeometry(studyId, geometryChoice.file, { createDraft: false });
            geometryId = imported.geometry.id;
            while (true) {
              const status = normalizeStatus(await api.geometryStatus(geometryId));
              if (status.state === 'complete') break;
              if (!['queued', 'running'].includes(status.state)) {
                throw new Error(status.message || 'STEP import failed.');
              }
              await delay(1000);
            }
          }
          setStatus?.('Creating draft…');
          switchedGeometry = true;
          return api.copyRun(run.receipt.id, name, { study_id: studyId, geometry_id: geometryId });
        }
        return api.copyRun(run.receipt.id, name, {
          ...destination, ...(includeSelfWeight ? { include_self_weight: true } : {}),
        });
      },
    });
    if (!response) return;
    const record = normalizeDraft(response?.draft ?? response);
    if (!record.id) throw new Error('The server did not return a draft ID.');
    await refreshWorkspace();
    if (switchedGeometry) setupLedger.openPreviousSetupFor(record.id);
    if (await openStudy(record.study_id, record.id)) toast(`Created draft “${record.name}”.`);
    else toast(`Created draft “${record.name}”. Reopen it from Artifacts.`);
  } catch (error) {
    toast(`Copy to draft failed: ${error.message}`, 'error');
  } finally {
    store.set({ copyBusy: false });
  }
}

/* ------------------------------------------------------------------ */
/* Reference-guided physical part orientation                          */
/* ------------------------------------------------------------------ */

function placeOrientation(record, centerAtOrigin) {
  if (!centerAtOrigin) return { ...record, center_at_origin: false, study_offset_mm: null };
  const rotatedCenter = boundsCenter(viewer?.getRotatedBounds(record.rotation, record.source_center_mm));
  return rotatedCenter && {
    ...record, center_at_origin: true, study_offset_mm: rotatedCenter.map((value) => -value),
  };
}

function commitPartOrientation(orientation, { silent = false } = {}) {
  if (!state().draft?.physical) return false;
  supersedeBoreRequest();
  orientationHoverPreview = null;
  editPhysical((physical) => applyPartOrientation(physical, orientation));
  syncOrientationWorkflow();
  syncLayerFrame();
  syncLoadGuides();
  actions.render();
  if (!silent) {
    toast(
      orientation
        ? 'Physical part orientation applied to this draft. Refit any offset bore before calculating.'
        : 'Part orientation reset to the imported CAD frame.',
      'success',
    );
  }
  return true;
}

/* ------------------------------------------------------------------ */
/* Appearance, palettes, camera                                        */
/* ------------------------------------------------------------------ */

const APPEARANCE_STORAGE_KEY = 'pc-workspace-appearance';

function loadAppearancePrefs() {
  const appearance = createAppearancePrefs();
  try {
    const saved = JSON.parse(localStorage.getItem(APPEARANCE_STORAGE_KEY) ?? '{}');
    for (const key of Object.keys(appearance)) {
      if (Object.hasOwn(APPEARANCE_SETTINGS, key)) {
        appearance[key] = appearanceSettingValue(key, saved[key]);
      } else if (typeof saved[key] === 'boolean') appearance[key] = saved[key];
    }
    // Older preferences used one tint for several separately styled pieces.
    if (!saved.independentGuideStyles) {
      for (const key of ['offset_node_color', 'bore_color', 'bore_cross_color', 'bore_inactive_color', 'seat_color', 'bore_label_color'])
        appearance[key] = appearance.offset_color;
      appearance.bounds_box_color = appearance.bounds_color;
    }
    return {
      appearance: syncLinkedLegendColors(appearance),
      palette: typeof saved.palette === 'string' ? { id: saved.palette, revision: null } : null,
      exaggeration: Number.isFinite(saved.exaggeration) ? saved.exaggeration : 1,
    };
  } catch {
    return { appearance, palette: null, exaggeration: 1 };
  }
}

function persistAppearancePrefs(appearance, palette, exaggeration) {
  try {
    const defaults = createAppearancePrefs();
    const overrides = Object.fromEntries(Object.entries(appearance)
      .filter(([key, value]) => defaults[key] !== value));
    localStorage.setItem(
      APPEARANCE_STORAGE_KEY,
      JSON.stringify({ ...overrides, independentGuideStyles: true, palette: palette?.id ?? null, exaggeration }),
    );
  } catch {
    // Browser-local preference only; failures are ignorable.
  }
}

let pendingAppearancePreview = null;
let displayedAppearancePreview = null;
let appearancePreviewFrame = 0;

function previewAppearance(patch) {
  if (!patch && !pendingAppearancePreview && !displayedAppearancePreview) return;
  pendingAppearancePreview = patch ? expandLinkedColorPatch(patch) : patch;
  if (appearancePreviewFrame) return;
  appearancePreviewFrame = requestAnimationFrame(() => {
    appearancePreviewFrame = 0;
    const committed = state().appearance;
    viewer?.setAppearance(effectiveViewerAppearance({ ...committed, ...pendingAppearancePreview }));
    applyStageOverlayStyles({ ...committed, ...pendingAppearancePreview });
    displayedAppearancePreview = pendingAppearancePreview;
    if (state().mode === 'compare') compareController.refreshVisuals();
  });
}

function setAppearance(patch) {
  // The Loads editor borrows these guides. Toggling a preview here must
  // not enable it on the ledger or on an unrelated result after confirmation.
  if (state().mode === 'setup' && setupTask?.kind === 'loads') {
    const [key] = Object.keys(patch);
    if ((key === 'prescribed_displacements' || key === 'interference_fits') && Object.keys(patch).length === 1) {
      (setupTask.motionVisibility ??= {})[key] = patch[key];
      actions.render();
      return;
    }
  }
  const linkedPatch = expandLinkedColorPatch(patch);
  for (const key of ['prescribed_displacements', 'interference_fits', 'insertion_arrow']) {
    if (linkedPatch[key] === true) resultsOverlayHidden.delete(key);
  }
  if (appearancePreviewFrame) cancelAnimationFrame(appearancePreviewFrame);
  appearancePreviewFrame = 0;
  for (const key of Object.keys(displayedAppearancePreview ?? {})) {
    if (!Object.hasOwn(linkedPatch, key)) viewer?.setAppearance({ [key]: state().appearance[key] });
  }
  pendingAppearancePreview = displayedAppearancePreview = null;
  // During a scoped setup edit, record any visibility toggle the user explicitly
  // touches so bottom-bar controls remain honest for the rest of that edit.
  const overridden = setupTask
    ? Object.keys(linkedPatch).filter((key) => typeof linkedPatch[key] === 'boolean' || key === 'outline_color' || key === 'outline_opacity')
    : [];
  for (const key of overridden) setupTask.visibilityOverrides.add(key);
  const previous = state().appearance;
  const changes = Object.entries(linkedPatch).filter(([key, value]) => previous[key] !== value);
  if (!changes.length) {
    viewer?.setAppearance(effectiveViewerAppearance(previous));
    if (state().mode === 'compare') compareController.refreshVisuals();
    applyStageOverlayStyles(previous);
    if (state().mode === 'results' && (patch.prescribed_displacements || patch.interference_fits)) {
      renderOverlayLegend(previous);
      actions.render();
    }
    if (overridden.length) {
      if (overridden.some((key) => key === 'orientation' || key === 'orientation_alignment')) {
        syncOrientationWorkflow();
      } else {
        syncOrientationGuides();
      }
      renderOverlayLegend(previous);
      actions.render();
    }
    return;
  }
  const changed = Object.fromEntries(changes);
  const appearance = { ...previous, ...changed };
  store.set({ appearance });
  persistAppearancePrefs(appearance, state().palette, state().exaggeration);
  viewer?.setAppearance(effectiveViewerAppearance(appearance));
  if (state().mode === 'compare') compareController.refreshVisuals();
  if (
    Object.hasOwn(changed, 'connection_overlay') ||
    Object.hasOwn(changed, 'connection_overlay_visible') ||
    Object.hasOwn(changed, 'connection_overlay_mode') ||
    Object.hasOwn(changed, 'connection_overlay_unavailable_color')
  ) {
    resultConnectionsPanel.syncOverlay();
    if (state().mode === 'results' && state().run?.exterior && !state().run?.fieldLoading &&
      viewer && viewerGeometryKey === resultGeometryKey(state().run))
      applyResultSurfaceStyle(state().run);
    renderOverlayLegend(appearance);
  }
  if (Object.hasOwn(changed, 'orientation') || Object.hasOwn(changed, 'orientation_alignment'))
    syncOrientationWorkflow();
  else if (Object.keys(changed).some((key) => key.startsWith('orientation_') || key.startsWith('bounds_')))
    syncOrientationGuides();
}

function applyStageOverlayStyles(prefs) {
  const styles = [
    [setupPanel.motionPreview, '--motion-face', prefs.motion_face_color],
    [setupPanel.motionPreview, '--motion-arrow', prefs.motion_arrow_color],
    [setupPanel.motionPreview, '--bore-rim', prefs.virtual_bore_rim_color],
    [setupPanel.motionPreview, '--bore-section', prefs.bore_section_color],
    [setupPanel.motionPreview, '--insertion-arrow', prefs.insertion_arrow_color],
    [stage, '--legend-bg', prefs.legend_background],
    [stage, '--legend-bg-opacity', prefs.legend_background_opacity],
    [stage, '--legend-text', prefs.legend_text_color],
    [stage, '--overlay-legend-text', prefs.overlay_legend_text_color],
    [stage, '--result-probe-text', prefs.result_probe_text_color],
    [stage, '--result-probe-text-scale', String((prefs.result_probe_text_scale ?? 1) * (prefs.global_text_scale ?? 1))],
    [stage, '--sweep-text-scale', String((prefs.sweep_text_scale ?? 1) * (prefs.global_text_scale ?? 1))],
    [stage, '--result-probe-text-opacity', String(prefs.result_probe_text_opacity ?? 0.95)],
    [stage, '--result-probe-leader-width', `${prefs.result_probe_leader_width ?? 1.25}px`],
    [stage, '--result-probe-leader-opacity', String(prefs.result_probe_leader_opacity ?? 0.85)],
    [stage, '--annotation-text', prefs.annotation_text_color],
    [stage, '--annotation-text-scale', String((prefs.annotation_text_scale ?? 1) * (prefs.global_text_scale ?? 1))],
    [stage, '--annotation-text-opacity', String(prefs.annotation_text_opacity ?? 0.95)],
    [stage, '--annotation-leader-width', `${prefs.annotation_leader_width ?? 1.25}px`],
    [stage, '--annotation-leader-opacity', String(prefs.annotation_leader_opacity ?? 0.85)],
    [legendRoot, '--legend-width', `${230 * prefs.legend_width}px`],
    [faceProbe, '--probe-bg', prefs.probe_background],
    [faceProbe, '--probe-bg-opacity', prefs.probe_background_opacity],
    [faceProbe, '--probe-text', prefs.probe_text_color],
  ];
  for (const [node, name, value] of styles) {
    if (node.style.getPropertyValue(name) !== String(value)) node.style.setProperty(name, value);
  }
  viewer?.setResultProbeOverlaysVisible?.(Boolean(prefs.result_probes) && resultProbes.getOverlayVisibility());
  renderOverlayLegend(prefs);
}

function resultProbeLegendTargets() {
  const probes = resultProbes.getVisibleProbes().filter((probe) => probe.kind === 'point');
  const defs = fieldIndex(state().run?.fields ?? []);
  return probes.map((probe, index) => {
    const included = new Set(effectiveLabelFieldIds(probe.labelFieldIds, probe.fields));
    return {
      id: probe.probeId,
      label: probeDisplayName(probe, index),
      color: probe.color,
      fields: probe.fields.map((entry) => ({
        id: entry.field_id,
        label: defs.get(entry.field_id)?.label ?? entry.field_id,
        included: included.has(entry.field_id),
      })),
      onSelect: (fieldIds) => {
        resultProbes.setProbeLabelFields(probe.probeId, fieldIds);
        resultProbes.setLabelVisibility(true);
        resultProbes.setOverlayVisibility(true);
      },
    };
  });
}

function openProbeFieldPicker(key, event) {
  if (key === 'result-point-probes' && state().mode === 'results') {
    probeFieldPicker.open({ anchor: { x: event.clientX, y: event.clientY }, targets: resultProbeLegendTargets() });
  } else if (key === 'compare-baseline-probes' || key === 'compare-variant-probes') {
    compareController.openProbeFieldPicker(key === 'compare-baseline-probes' ? 'baseline' : 'variant', event, probeFieldPicker);
  }
}

function renderOverlayLegend(prefs) {
  const s = state();
  const { screen, mode, run } = s;
  const overlayRoot = $('overlayLegend');
  if (screen !== 'study') {
    overlayLegend([]);
    return;
  }
  if (mode === 'compare') {
    overlayRoot.setAttribute('aria-label', 'Result overlays');
    overlayLegend(compareController.overlayLegend(prefs, resultsOverlayHidden));
    return;
  }
  const setupLedgerShowing =
    mode === 'setup' && setupView === 'setupLedger' && !setupTask && Boolean(s.model) &&
    viewerGeometryKey !== null && viewerGeometryKey === setupGeometryKey(s);
  const resultsShowing =
    mode === 'results' && Boolean(run?.receipt) && !run.error &&
    viewerGeometryKey === resultGeometryKey(run);
  overlayRoot.setAttribute('aria-label', setupLedgerShowing ? 'Setup overlays' : 'Result overlays');
  const entries = !viewer ? []
    : setupLedgerShowing ? viewer.overlayLegend({ ...setupAppearance(prefs), result_legend: true })
    : resultsShowing ? viewer.overlayLegend(prefs, resultsOverlayHidden)
    : [];
  // Omit the duplicate connection scale row from the viewport legend while the
  // Connections drawer is open (it already shows the full-width scale bar).
  // Keep it when another drawer is active or the right drawer is collapsed.
  const connectionsDrawerShowing =
    resultsDrawerView === resultConnectionsDrawerEl && !collapsedDrawers.has('rightDrawer');
  const connectionEntry = mode === 'results' && prefs.result_legend && !connectionsDrawerShowing
    ? resultConnectionsPanel.overlayLegendEntry?.() ?? null
    : null;
  const probeEntry = mode === 'results' && prefs.result_legend && prefs.result_probes
    && resultProbes.getVisibleProbes().some((probe) => probe.kind === 'point')
    ? {
      key: 'result-point-probes',
      label: 'Probes',
      symbol: 'probe',
      color: '#f59e0b',
      visible: resultProbes.getOverlayVisibility(),
      title: 'Click to show/hide · Right-click to choose label fields',
    }
    : null;
  const legendEntries = [...entries, ...(connectionEntry ? [connectionEntry] : []), ...(probeEntry ? [probeEntry] : [])];
  overlayLegend(legendEntries);
}

function setExaggeration(value) {
  const exaggeration = Math.max(0, Math.min(3, Number(value) || 0));
  if (state().exaggeration === exaggeration) return;
  store.set({ exaggeration });
  persistAppearancePrefs(state().appearance, state().palette, exaggeration);
  const run = state().run;
  if (state().mode === 'compare') {
    compareController.refreshVisuals();
    return;
  }
  if (viewer && state().mode === 'results' && run?.exterior?.vectors) {
    viewer.setExaggeration(exaggeration);
    resultProbes.setExaggeration(exaggeration);
  }
}

function setPalette(paletteId) {
  const choice = state().paletteChoices.find((palette) => palette.id === paletteId) ?? null;
  const palette = choice ? { id: choice.id, revision: choice.revision } : null;
  if (state().palette?.id === palette?.id && state().palette?.revision === palette?.revision) return;
  store.set({ palette });
  persistAppearancePrefs(state().appearance, palette, state().exaggeration);
  if (state().mode === 'compare') {
    compareController.refreshVisuals();
    return;
  }
  applyResultFieldStyle();
  if (resultConnectionsPanel.isConditionActive()) {
    resultConnectionsPanel.syncOverlay();
    renderOverlayLegend({ ...state().appearance, ...pendingAppearancePreview });
  }
}

function setResultScaleMode(mode) {
  const next = mode === 'per-body' ? 'per-body' : 'global';
  if ((state().resultScaleMode ?? 'global') === next) return;
  store.set({ resultScaleMode: next });
  applyResultFieldStyle();
}

function setResultRange(range) {
  const { mode, run, resultScaleMode } = state();
  if (mode === 'compare') {
    compareController.setResultRange(range);
    return;
  }
  const perBodyActive = (resultScaleMode ?? 'global') === 'per-body' && Boolean(run?.exterior?.instanceRanges);
  if (mode !== 'results' || !run?.fieldId || !run.range || run.fieldLoading || showingMaterialAppearance(run) ||
    perBodyActive || run.focusRange) return;
  const rangeOverrides = { ...run.rangeOverrides };
  if (range) {
    const previous = displayedFieldRange(run, resultScaleMode ?? 'global');
    if (range.min === previous.min && range.max === previous.max) return;
    rangeOverrides[run.fieldId] = range;
  } else {
    delete rangeOverrides[run.fieldId];
  }
  store.set({ run: { ...run, rangeOverrides } });
  applyResultFieldStyle();
}

function setFieldFilter(filter) {
  const { mode, run } = state();
  if (mode === 'compare') {
    compareController.setFieldFilter(filter);
    return;
  }
  if (mode !== 'results' || !run?.fieldId || !run.exterior?.values?.length || run.fieldLoading ||
    showingMaterialAppearance(run) || run.resultPicker === 'section') return;
  const fieldFilters = { ...run.fieldFilters };
  const filteredRanges = { ...run.filteredRanges };
  const rangeOverrides = { ...run.rangeOverrides };
  const min = filter && Number.isFinite(filter.min) ? filter.min : null;
  const max = filter && Number.isFinite(filter.max) ? filter.max : null;
  if (min == null && max == null) {
    delete fieldFilters[run.fieldId];
    delete filteredRanges[run.fieldId];
  } else {
    const next = { min, max };
    const fullRange = visibleGlobalRange(run) ?? run.range;
    const stats = computeFilteredStats(run.exterior.values, fullRange, next, run.exterior.notEvaluated);
    fieldFilters[run.fieldId] = next;
    if (stats?.includedRange) filteredRanges[run.fieldId] = stats.includedRange;
    else delete filteredRanges[run.fieldId];
  }
  // Clear any manual scale-handle clamp so the Scale bar immediately redraws to the included data.
  delete rangeOverrides[run.fieldId];
  store.set({ run: { ...run, fieldFilters, filteredRanges, rangeOverrides } });
  applyResultFieldStyle();
}

function applyResultFieldStyle() {
  const { mode, run, palette, resultScaleMode } = state();
  const scaleMode = resultScaleMode ?? 'global';
  const range = displayedFieldRange(run, scaleMode);
  if (mode === 'results' && viewer && run?.resultPicker !== 'section' && !showingMaterialAppearance(run) &&
    !resultConnectionsPanel.isConditionActive() && run?.fieldId && range && run?.exterior?.values) {
    const perBody = scaleMode === 'per-body' && Boolean(run.exterior.faceRanges) && focusedResultInstances(run).length === 0;
    // In Global mode on fields that have unscaled bodies (e.g. isotropic parts in layer fields),
    // map every scaled face to the single shared global [min, max] while leaving unscaled faces absent
    // so they continue to render in the neutral unscaled surface color.
    let faceRanges = null;
    if (perBody) {
      faceRanges = run.exterior.faceRanges;
    } else if (run.exterior.faceRanges) {
      const shared = [range.min, range.max];
      faceRanges = new Map();
      for (const faceId of run.exterior.faceRanges.keys()) faceRanges.set(faceId, shared);
    }
    const filter = activeFieldFilter(run);
    viewer.setField({
      id: run.fieldId,
      values: run.exterior.values,
      notEvaluated: run.exterior.notEvaluated ?? null,
      range: [range.min, range.max],
      faceRanges,
      palette,
      excludeMin: filter?.min ?? null,
      excludeMax: filter?.max ?? null,
    });
    viewer.setResultFocusRange(run.focusRange ?? null);
  }
}

function camera(command) {
  if (state().mode === 'compare') {
    compareController.camera(command);
    return;
  }
  if (!viewer) return;
  if (command === 'fit') viewer.fit();
  else if (command === 'x') viewer.setAxis('x');
  else if (command === 'y') viewer.setAxis('y');
  else if (command === 'z') viewer.setAxis('z');
  else if (command === 'nudge-') viewer.nudge(-15);
  else if (command === 'nudge+') viewer.nudge(15);
}

function resolveMatchedFaces(model, faceId, scopedBodyIds = setupTask?.scopedBodyIds) {
  if (!model?.faces?.length) {
    return { faceIds: [faceId], instanceCount: 1, totalInstances: 1, holeCompleted: false, scoped: false, outsideScope: false };
  }
  if (!model.assembly) return { ...matchSelectionFaces(model, faceId), scoped: false, outsideScope: false };
  const source = model.faces.find(({ id }) => id === faceId);
  const group = source
    ? [...groupAssemblyParts(model.assembly.instances).values()].find((members) =>
        members.some(({ id }) => id === source.instance_id),
      )
    : null;
  let groupIds = group ? group.map(({ id }) => id) : (source ? [source.instance_id] : []);
  let scoped = false;
  let outsideScope = false;
  if (scopedBodyIds?.size && source) {
    scoped = true;
    if (scopedBodyIds.has(source.instance_id)) {
      groupIds = groupIds.filter((id) => scopedBodyIds.has(id));
    } else {
      // Clicked body is outside the Ctrl-selected scope: match only on the clicked body
      // so we never surprise the user by expanding across the entire assembly.
      groupIds = [source.instance_id];
      outsideScope = true;
    }
  }
  return { ...matchSelectionFaces(model, faceId, groupIds), scoped, outsideScope };
}

function formatMatchFeedback(verb, count, roleLabel, match, isAssembly) {
  let scope = '';
  if (isAssembly && match.outsideScope) {
    scope = ' on clicked body (outside Ctrl body scope)';
  } else if (isAssembly && match.scoped) {
    scope = ` across ${formatCount(match.instanceCount)} of ${formatCount(match.totalInstances)} scoped bod${match.totalInstances === 1 ? 'y' : 'ies'}`;
  } else if (isAssembly && match.totalInstances > 1) {
    scope = ` across ${formatCount(match.instanceCount)} of ${formatCount(match.totalInstances)} instances`;
  }
  const suffix = match.faceIds.length === 1 && !isAssembly ? ' (no other matching faces found)' : '';
  return `${verb} ${count} ${roleLabel} face${count === 1 ? '' : 's'}${scope}${suffix}.`;
}

function bodyDisplayName(model, instanceId) {
  const inst = model?.assembly?.instances?.find((entry) => entry.id === instanceId);
  return inst ? `${inst.name} #${instanceId}` : `Body #${instanceId}`;
}

function toggleScopedBodyId(instanceId) {
  const model = state().model;
  if (!setupTask || !model?.assembly || !Number.isInteger(instanceId)) return;
  setupTask.scopedBodyIds ??= new Set();
  const added = !setupTask.scopedBodyIds.delete(instanceId);
  if (added) setupTask.scopedBodyIds.add(instanceId);
  const count = setupTask.scopedBodyIds.size;
  const label = bodyDisplayName(model, instanceId);
  toast(
    count
      ? `${added ? 'Added' : 'Removed'} ${label} · Match scope: ${count} ${count === 1 ? 'body' : 'bodies'}.`
      : `Removed ${label} · Body scope cleared.`,
  );
  actions.render();
}

function toggleScopedBody(faceId) {
  const face = state().model?.faces?.find((entry) => entry.id === faceId);
  if (!face || face.instance_id == null) return;
  toggleScopedBodyId(face.instance_id);
}

function clearScopedBodies() {
  if (!setupTask?.scopedBodyIds?.size) return;
  setupTask.scopedBodyIds.clear();
  toast('Body selection scope cleared.');
  actions.render();
}

function clearFacesOnBody(faceId, button = 0) {
  const { model, draft } = state();
  const physical = draft?.physical;
  if (!setupTask || !model?.faces?.length || !physical) return;
  const clicked = model.faces.find((entry) => entry.id === faceId);
  if (!clicked) return;
  const targetInstance = clicked.instance_id ?? null;
  const bodyFaceIds = new Set(
    model.assembly && targetInstance != null
      ? model.faces.filter((f) => f.instance_id === targetInstance).map((f) => f.id)
      : model.faces.map((f) => f.id),
  );
  const bodyLabel = model.assembly && targetInstance != null ? bodyDisplayName(model, targetInstance) : 'part';

  if (setupTask.kind === 'solver') {
    const refinement = physical.mesh_refinement;
    if (!refinement?.faces?.length) return toast(`No refined faces selected on ${bodyLabel}.`);
    const next = refinement.faces.filter((id) => !bodyFaceIds.has(id));
    const removed = refinement.faces.length - next.length;
    if (!removed) return toast(`No refined faces selected on ${bodyLabel}.`);
    setupTask.refinementNotice = `Cleared ${removed} refined face${removed === 1 ? '' : 's'} on ${bodyLabel}.`;
    editPhysical({ mesh_refinement: { ...refinement, faces: next } });
    toast(setupTask.refinementNotice);
    return;
  }

  if (setupTask.kind === 'loads' && !physical.offset_load) {
    const active = setupTask.activeLoad;
    if (!active) {
      const next = physical.load_faces.filter((id) => !bodyFaceIds.has(id));
      const removed = physical.load_faces.length - next.length;
      if (!removed) return toast(`No loaded faces on ${bodyLabel}.`);
      editPhysical({ load_faces: next });
      return toast(`Cleared ${removed} loaded face${removed === 1 ? '' : 's'} on ${bodyLabel}.`);
    }
    const targetLoad = physical.additional_loads.find((l) => l.id === active);
    const prevFaces = targetLoad?.faces ?? [];
    const nextFaces = prevFaces.filter((id) => !bodyFaceIds.has(id));
    const removed = prevFaces.length - nextFaces.length;
    if (!removed) return toast(`No faces on ${bodyLabel} in active load.`);
    editPhysical({
      additional_loads: physical.additional_loads.map((l) =>
        l.id === active ? { ...l, faces: nextFaces } : l,
      ),
    });
    return toast(`Cleared ${removed} loaded face${removed === 1 ? '' : 's'} on ${bodyLabel}.`);
  }

  if (setupTask.kind === 'supports') {
    const fixedNext = physical.fixed_faces.filter((id) => !bodyFaceIds.has(id));
    const slidingNext = physical.sliding_plane_faces.filter((id) => !bodyFaceIds.has(id));
    const pinnedNext = physical.pinned_hole_faces.filter((id) => !bodyFaceIds.has(id));
    const pointsNext = (physical.point_restraints ?? []).filter((pt) => !bodyFaceIds.has(pt.face_id));
    const elasticNext = (physical.elastic_supports ?? []).map((s) => ({ ...s, faces: s.faces.filter((id) => !bodyFaceIds.has(id)) }));
    const rigidStopsNext = (physical.rigid_stops ?? []).map((s) => ({ ...s, faces: s.faces.filter((id) => !bodyFaceIds.has(id)) }));

    if (button === 2 && fixedNext.length < physical.fixed_faces.length) {
      const removed = physical.fixed_faces.length - fixedNext.length;
      editPhysical({ fixed_faces: fixedNext });
      return toast(`Cleared ${removed} fixed face${removed === 1 ? '' : 's'} on ${bodyLabel}.`);
    }
    if (button === 1 && pinnedNext.length < physical.pinned_hole_faces.length) {
      const removed = physical.pinned_hole_faces.length - pinnedNext.length;
      editPhysical({ pinned_hole_faces: pinnedNext });
      return toast(`Cleared ${removed} pinned hole face${removed === 1 ? '' : 's'} on ${bodyLabel}.`);
    }
    const removed =
      (physical.fixed_faces.length - fixedNext.length) +
      (physical.sliding_plane_faces.length - slidingNext.length) +
      (physical.pinned_hole_faces.length - pinnedNext.length) +
      ((physical.point_restraints?.length ?? 0) - pointsNext.length) +
      (elasticFaces(physical).length - elasticNext.reduce((sum, s) => sum + s.faces.length, 0)) +
      (rigidWallFaces(physical).length - rigidStopsNext.reduce((sum, s) => sum + s.faces.length, 0));
    if (!removed) return toast(`No supports selected on ${bodyLabel}.`);
    editPhysical({
      fixed_faces: fixedNext,
      sliding_plane_faces: slidingNext,
      pinned_hole_faces: pinnedNext,
      point_restraints: pointsNext,
      elastic_supports: elasticNext,
      rigid_stops: rigidStopsNext,
    });
    toast(`Cleared ${removed} support${removed === 1 ? '' : 's'} on ${bodyLabel}.`);
  }
}

function pickDirectLoad(physical, faceId, matchRelated = false) {
  const active = setupTask?.activeLoad;
  const blocked = new Set([
    ...physical.fixed_faces,
    ...physical.sliding_plane_faces,
    ...physical.pinned_hole_faces,
    ...elasticFaces(physical),
    ...clampFaces(physical.screw_mount),
  ]);
  if (!matchRelated) {
    if (elasticFaces(physical).includes(faceId) || clampFaces(physical.screw_mount).includes(faceId))
      return toast('Choose a face outside the supports.', 'error');
    if (!active) return editPhysical(applyFacePick(physical, faceId, 'loaded'));
    if (blocked.has(faceId)) return toast('Choose a face outside the supports.', 'error');
    editPhysical({
      additional_loads: physical.additional_loads.map((load) => {
        if (load.id !== active) return load;
        const faces = new Set(load.faces);
        if (!faces.delete(faceId)) faces.add(faceId);
        return { ...load, faces: [...faces] };
      }),
    });
    return;
  }
  const model = state().model;
  const match = resolveMatchedFaces(model, faceId);
  const matched = match.faceIds;
  if (!matched.length) return;
  const currentList = active
    ? (physical.additional_loads.find((load) => load.id === active)?.faces ?? [])
    : physical.load_faces;
  const selected = new Set(currentList);
  const remove = selected.has(faceId);
  if (!remove && blocked.has(faceId)) {
    return toast('Choose a face outside the supports.', 'error');
  }
  let changed = 0;
  let skipped = 0;
  for (const id of matched) {
    if (remove) {
      if (selected.delete(id)) changed += 1;
    } else if (blocked.has(id)) {
      skipped += 1;
    } else if (!selected.has(id)) {
      selected.add(id);
      changed += 1;
    }
  }
  if (!active) {
    editPhysical({ load_faces: [...selected] });
  } else {
    editPhysical({
      additional_loads: physical.additional_loads.map((load) =>
        load.id === active ? { ...load, faces: [...selected] } : load,
      ),
    });
  }
  const skipNote = skipped ? ` ${skipped} skipped (already used as support).` : '';
  toast(
    formatMatchFeedback(remove ? 'Removed' : 'Selected', changed || matched.length, 'loaded', match, Boolean(model?.assembly)) + skipNote,
  );
}

const supportFaceFields = { fixed: 'fixed_faces', pinned_hole: 'pinned_hole_faces', sliding_plane: 'sliding_plane_faces' };
const supportRoleLabels = { fixed: 'fixed face', pinned_hole: 'pinned hole', sliding_plane: 'sliding plane' };

function pickScrewMountFace(faceId, screwIndex, fieldId, shiftKey = false) {
  const physical = state().draft?.physical;
  const mount = physical?.screw_mount;
  if (!mount) return;
  const roleSpec = clampRoles.find((role) => role.id === fieldId);
  if (!roleSpec) return;
  const activeScrew = activeClampScrew(mount, screwIndex);
  if (!activeScrew) return;
  const selected = activeScrew[fieldId] ?? [];
  const model = state().model;
  const face = model?.faces.find((entry) => entry.id === faceId);
  if (!face || !roleSpec.types.includes(face.type)) {
    return toast(`Choose a ${roleSpec.types.join(' or ').toLowerCase()} face for ${roleSpec.label.toLowerCase()}.`, 'error');
  }
  const occupied = new Set([
    ...surfaceFaces(physical),
    ...physical.fixed_faces,
    ...physical.sliding_plane_faces,
    ...physical.pinned_hole_faces,
    ...elasticFaces(physical),
    ...rigidWallFaces(physical),
    ...clampFaces(mount).filter((id) => !selected.includes(id)),
  ]);
  const connFaces = new Set(
    (physical.connections ?? []).flatMap((pair) => [pair.primaryFaceRef?.face_id, pair.secondaryFaceRef?.face_id]),
  );
  const body = model?.assembly ? clampBodyInfo(mount, model) : null;
  const checkCanAdd = (fid) => {
    if (occupied.has(fid)) return 'This face already belongs to another support, constraint, or load.';
    if (model?.assembly) {
      if (connFaces.has(fid)) return 'This face belongs to an assembly connection. Choose a separate screw mount face.';
      const f = model.faces.find((entry) => entry.id === fid);
      if (body?.instanceId != null && f?.instance_id != null && f.instance_id !== body.instanceId) {
        return `All screw mount faces must belong to ${body.name}. Clear the screw mount faces first to mount another body.`;
      }
    }
    return '';
  };
  if (!selected.includes(faceId)) {
    const error = checkCanAdd(faceId);
    if (error) return toast(error, 'error');
  }
  let targets = [faceId];
  if (!shiftKey && model?.faces?.length) {
    if (fieldId === 'bore_faces' && face.type === 'Cylinder') {
      const coaxial = coaxialCylinderPartners(model, faceId);
      targets = coaxial.length > 1 ? coaxial : splitConePartners(model, faceId);
    } else if (fieldId === 'seat_faces' && face.type === 'Cone') {
      targets = splitConePartners(model, faceId);
    }
  }
  const removing = selected.includes(faceId);
  let faces;
  if (removing) {
    const drop = new Set(targets);
    faces = selected.filter((f) => !drop.has(f));
  } else {
    const additions = targets.filter((fid) => !selected.includes(fid) && !checkCanAdd(fid));
    faces = [...selected, ...additions];
  }
  if (!removing && faces.length > 0 && setupTask) {
    if (fieldId === 'backing_faces' && !activeScrew.bore_faces?.length) {
      setupTask = {
        ...setupTask,
        activeSupportTarget: `mount:screw:${screwIndex}:bore_faces`,
        mountScrew: screwIndex,
        mountPick: 'bore_faces',
      };
    } else if (fieldId === 'bore_faces' && !shiftKey && !activeScrew.seat_faces?.length) {
      setupTask = {
        ...setupTask,
        activeSupportTarget: `mount:screw:${screwIndex}:seat_faces`,
        mountScrew: screwIndex,
        mountPick: 'seat_faces',
      };
    }
  }
  editPhysical({ screw_mount: updateClampScrew(mount, screwIndex, { ...activeScrew, [fieldId]: faces }) });
}

function pickFaceForSupportTarget(faceId, targetId, shiftKey = false) {
  if (!targetId) return;
  if (targetId === 'rigid_stop:new') {
    const { model, draft } = state();
    const physical = draft?.physical;
    if (!model || !physical) return;
    const otherSupports = new Set([
      ...physical.fixed_faces,
      ...physical.pinned_hole_faces,
      ...physical.sliding_plane_faces,
      ...elasticFaces(physical),
      ...clampFaces(physical.screw_mount),
    ]);
    const stop = newRigidWall(physical.rigid_stops ?? [], model, physical.part_orientation);
    const aligned = rigidWallFromFace(model, faceId, physical.part_orientation);
    const usedAsRefOnly = otherSupports.has(faceId);
    if (aligned) {
      stop.parameters = { ...stop.parameters, origin_mm: aligned.origin_mm, normal: aligned.normal };
      stop.faces = usedAsRefOnly ? [] : [faceId];
    } else {
      if (usedAsRefOnly) {
        toast('This face already belongs to another support. Pick a separate face for the rigid stop.', 'error');
        return;
      }
      stop.faces = [faceId];
    }
    if (setupTask?.kind === 'supports') {
      setupTask = {
        ...setupTask,
        activeSupportTarget: `rigid_stop:${stop.id}`,
        rigidStopId: stop.id,
        rigidStopAlignId: null,
        elasticSupportId: null,
        pointPickAxes: null,
      };
    }
    editPhysical((p) => ({ ...p, rigid_stops: [...(p.rigid_stops ?? []), stop] }));
    toast(
      aligned
        ? (usedAsRefOnly
            ? `Aligned rigid stop ${stop.id} to Face ${faceId} (reference only; click contact faces next).`
            : `Placed rigid stop outside Face ${faceId}. Set clearance gap or confirm.`)
        : `Attached Face ${faceId} to rigid stop ${stop.id}. Set stop position and direction.`,
    );
    return;
  }
  if (targetId === 'elastic:new') {
    const physical = state().draft?.physical;
    if (!physical) return;
    const blocked = new Set([
      ...surfaceFaces(physical),
      ...physical.fixed_faces,
      ...physical.pinned_hole_faces,
      ...physical.sliding_plane_faces,
      ...elasticFaces(physical),
      ...rigidWallFaces(physical),
      ...clampFaces(physical.screw_mount),
    ]);
    if (blocked.has(faceId)) {
      toast('This face already belongs to another load, support, or constraint.', 'error');
      return;
    }
    const presetId = setupTask?.draftElasticPresetId ?? 'human-grip-tender';
    const support = newElasticSupport(physical.elastic_supports ?? [], presetId);
    support.faces = [faceId];
    if (setupTask?.kind === 'supports') {
      setupTask = {
        ...setupTask,
        activeSupportTarget: `elastic:${support.id}`,
        elasticSupportId: support.id,
        rigidStopId: null,
        rigidStopAlignId: null,
        pointPickAxes: null,
      };
    }
    editPhysical((p) => ({ ...p, elastic_supports: [...(p.elastic_supports ?? []), support] }));
    return;
  }
  if (targetId === 'mount:new') {
    const { model, draft } = state();
    const physical = draft?.physical;
    if (!model || !physical) return;
    const face = model.faces.find((entry) => entry.id === faceId);
    if (!face || face.type !== 'Plane') {
      toast('Choose a flat face for the screw mount backing surface.', 'error');
      return;
    }
    const blocked = new Set([
      ...surfaceFaces(physical),
      ...physical.fixed_faces,
      ...physical.pinned_hole_faces,
      ...physical.sliding_plane_faces,
      ...elasticFaces(physical),
      ...rigidWallFaces(physical),
    ]);
    if (blocked.has(faceId)) {
      toast('This face already belongs to another support, constraint, or load.', 'error');
      return;
    }
    const mount = newScrewMount('metric');
    mount.backing_faces = [faceId];
    if (setupTask?.kind === 'supports') {
      setupTask = {
        ...setupTask,
        activeSupportTarget: 'mount:screw:0:bore_faces',
        mountScrew: 0,
        mountPick: 'bore_faces',
        elasticSupportId: null,
        rigidStopId: null,
        rigidStopAlignId: null,
        pointPickAxes: null,
      };
    }
    editPhysical({ screw_mount: mount });
    return;
  }
  if (targetId === 'mount:backing_faces') {
    return pickScrewMountFace(faceId, setupTask?.mountScrew ?? 0, 'backing_faces', shiftKey);
  }
  if (targetId.startsWith('mount:screw:')) {
    const [, , idxStr, subRole] = targetId.split(':');
    const idx = Number(idxStr);
    if (Number.isInteger(idx) && subRole) {
      return pickScrewMountFace(faceId, idx, subRole, shiftKey);
    }
    return;
  }
  return pickSupportFace(faceId, targetId, shiftKey);
}

function pickSupportFace(faceId, role = supportMode, matchRelated = false) {
  const physical = state().draft?.physical;
  const model = state().model;
  const faceById = new Map((model?.faces ?? []).map((entry) => [entry.id, entry]));
  const face = faceById.get(faceId);
  if (!physical || !face) return;
  const field = supportFaceFields[role];
  const elasticId = role.startsWith('elastic:') ? role.slice(8) : null;
  const rigidStopId = role.startsWith('rigid_stop:') ? role.slice(11) : null;
  const own = elasticId
    ? physical.elastic_supports?.find((s) => s.id === elasticId)?.faces ?? []
    : rigidStopId
      ? physical.rigid_stops?.find((s) => s.id === rigidStopId)?.faces ?? []
      : physical[field] ?? [];
  const occupied = new Set(rigidStopId
    ? []
    : [
        ...surfaceFaces(physical),
        ...(physical.offset_load?.bearing?.seat_faces ?? []),
        ...(role !== 'fixed' && Number.isInteger(physical.offset_load?.bearing?.tail?.face)
          ? [physical.offset_load.bearing.tail.face]
          : []),
      ]);
  if (!own.includes(faceId) && occupied.has(faceId)) {
    toast('This face belongs to the load arrangement. Choose a separate support face.', 'error'); return;
  }
  const otherMounting = new Set(
    [
      ...physical.fixed_faces,
      ...physical.pinned_hole_faces,
      ...physical.sliding_plane_faces,
      ...elasticFaces(physical),
      ...clampFaces(physical.screw_mount),
      ...(rigidStopId ? [] : rigidWallFaces(physical)),
    ].filter((id) => !own.includes(id)),
  );
  if (!own.includes(faceId) && otherMounting.has(faceId)) {
    toast('This face already belongs to another support or constraint. Remove that role first.', 'error'); return;
  }
  if (role === 'sliding_plane' && face.type !== 'Plane') {
    toast('Choose a flat face for a sliding plane constraint.', 'error'); return;
  }
  if (role === 'pinned_hole' && face.type !== 'Cylinder') {
    toast(`Face ${faceId} is not cylindrical. Pinned holes need connected cylindrical faces.`, 'error');
    return;
  }
  if (!matchRelated) {
    try {
      editPhysical(
        elasticId
          ? toggleElasticFace(physical, elasticId, faceId)
          : rigidStopId
            ? toggleRigidWallFace(physical, rigidStopId, faceId)
            : selectSupportFace(physical, faceId, role, face.type),
      );
    } catch (error) {
      toast(`Could not select face: ${error.message}`, 'error');
    }
    return;
  }
  const match = resolveMatchedFaces(model, faceId);
  const matched = match.faceIds;
  if (!matched.length) return;
  const selected = new Set(own);
  const remove = selected.has(faceId);
  let changed = 0;
  let skipped = 0;
  for (const id of matched) {
    if (remove) {
      if (selected.delete(id)) changed += 1;
      continue;
    }
    const candidate = faceById.get(id);
    if (!candidate) continue;
    if (role === 'sliding_plane' && candidate.type !== 'Plane') { skipped += 1; continue; }
    if (role === 'pinned_hole' && candidate.type !== 'Cylinder') { skipped += 1; continue; }
    if (occupied.has(id) || otherMounting.has(id)) { skipped += 1; continue; }
    if (!selected.has(id)) {
      selected.add(id);
      changed += 1;
    }
  }
  editPhysical(
    elasticId
      ? editElasticSupport(physical, elasticId, { faces: [...selected] })
      : rigidStopId
        ? editRigidWall(physical, rigidStopId, { faces: [...selected] })
        : { [field]: [...selected] },
  );
  const skipNote = skipped ? ` ${skipped} skipped due to another role.` : '';
  toast(
    formatMatchFeedback(
      remove ? 'Removed' : 'Selected',
      changed || matched.length,
      supportRoleLabels[role] ?? (rigidStopId ? 'rigid stop contact' : role),
      match,
      Boolean(model?.assembly),
    ) + skipNote,
  );
}

function confirmOffsetArms() {
  const physical = state().draft?.physical;
  if (!physical?.offset_load || offsetStep !== 'arms') return false;
  const issue = armAssemblyIssue(physical);
  if (issue) { toast(issue, 'error'); return false; }
  setOffsetStep('done');
  return true;
}

function backToOffsetBore() {
  if (!state().draft?.physical?.offset_load) return;
  supersedeBoreRequest();
  setOffsetStep('bore');
}

function layerFrameChoiceReady() {
  const physical = state().draft?.physical;
  const layer = physical?.layer_orientation;
  const face = state().model?.faces.find((entry) => entry.id === layer?.face);
  return face?.type === 'Plane' && nonzeroVec3(layer?.build_direction);
}

async function loadPalettesIntoState() {
  try {
    const { loadPalettes, palettes } = await import('../palettes.js');
    const catalog = await loadPalettes();
    const choices = Object.values(catalog ?? palettes).map((definition) => ({
      id: definition.id,
      name: definition.name,
      revision: definition.revision,
    }));
    const saved = loadAppearancePrefs();
    store.set({
      paletteChoices: choices,
      palette: saved.palette && choices.some((entry) => entry.id === saved.palette.id) ? saved.palette : (choices[0] ? { id: choices[0].id, revision: choices[0].revision } : null),
      exaggeration: saved.exaggeration,
    });
    resultProbes.refresh?.();
  } catch (error) {
    toast(`Palettes unavailable: ${error.message}`, 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Wiring                                                              */
/* ------------------------------------------------------------------ */

Object.assign(actions, {
  pickPointRestraint(axes) {
    if (setupTask?.kind !== 'supports') return;
    const physical = state().draft.physical;
    if (!setupTask.pointPickAxes && (!axes.length || (physical.point_restraints?.length ?? 0) >= 100)) return;
    setupTask.pointPickAxes = setupTask.pointPickAxes ? null : axes;
    setupTask.elasticSupportId = null;
    actions.render();
  },
  setPointPickAxes(axes) {
    if (setupTask?.kind !== 'supports') return;
    const physical = state().draft.physical;
    const next = Array.isArray(axes) && axes.length && (physical.point_restraints?.length ?? 0) < 100
      ? [...axes]
      : null;
    setupTask.pointPickAxes = next;
    if (next) {
      setupTask.elasticSupportId = null;
      setupTask.rigidStopId = null;
      setupTask.rigidStopAlignId = null;
    }
    actions.render();
  },
  removePointRestraint(index) {
    editPhysical((physical) => ({ ...physical, point_restraints: physical.point_restraints.filter((_, entry) => entry !== index) }));
  },
  clearPointRestraints() {
    if (setupTask) setupTask.pointPickAxes = null;
    editPhysical({ point_restraints: [] });
  },
  editMaterialAppearance,
  beginSetupTask,
  clearSetupSelection,
  cancelSetupTask: () => finishSetupTask(false),
  confirmSetupTask,
  focusAssemblyFaces: (ids, instanceId = null, targets = null) => {
    if (!setupTask) return;
    setupTask.highlightedFaces = ids;
    if (instanceId !== null) {
      setupTask.printInstance = instanceId;
      setupTask.printTargets = targets ?? [instanceId];
      setupTask.printNotice = '';
      setupTaskHeader.render(state(), setupTask);
    }
    if (setupTask.kind === 'connections' && !ids.length) {
      setupTask.connectionPrimary = null;
      setupTaskHeader.render(state(), setupTask);
    }
    refreshViewerSelections();
    if (setupTask.kind === 'print') syncLayerFrame();
  },
  setAssemblyPrintBed: (faceId) => {
    const { model, draft } = state();
    if (setupTask?.kind !== 'print' || !setupTask.printInstance || !model?.assembly) return;
    const targets = setupTask.printTargets;
    const face = model.faces.find(({ id }) => id === faceId);
    if (faceId !== null && (!face?.outward_normal || face.instance_id !== setupTask.printInstance))
      return toast('Choose a flat face on the highlighted instance.', 'error');
    const mapped = faceId === null
      ? new Map(targets.map((id) => [id, null]))
      : matchAssemblyFaces(model.faces, faceId, targets, model.assembly.instances);
    const next = { ...draft.physical.assembly_assignments };
    for (const [id, bed] of mapped) {
      next[id] = { ...next[id], print_bed_face: bed };
      if (bed === null) next[id].print_configuration = null;
    }
    setupTask.highlightedFaces = [...mapped.values()].filter(Number.isInteger);
    const unmatched = targets.length - mapped.size;
    const printNotice = unmatched
      ? `${unmatched} ${unmatched === 1 ? 'copy needs' : 'copies need'} review because a unique matching face could not be found. Select a body instance to set its face.`
      : targets.length > 1 && faceId !== null ? `Matched the print-bed face on all ${formatCount(targets.length)} copies.` : '';
    editPhysical({ assembly_assignments: next }, { printNotice });
  },
  setAssemblyPrintConfiguration: (config, { all = false } = {}) => {
    const { model, draft } = state();
    if (setupTask?.kind !== 'print' || !model?.assembly) return;
    const assignments = draft.physical.assembly_assignments;
    const ids = all
      ? model.assembly.instances.map(({ id }) => id).filter((id) => assignments[id]?.material?.layer_model)
      : setupTask.printTargets ?? [];
    const next = { ...assignments };
    for (const id of ids) {
      // The server accepts print settings only on a body with a print-bed face and no plasticity.
      if (!Number.isInteger(next[id]?.print_bed_face) || next[id].plasticity) continue;
      next[id] = { ...next[id], print_configuration: config ? { ...config } : null };
    }
    editPhysical({ assembly_assignments: next });
  },
  setResultMaterialVisible,
  setResultBodyVisible,
  editResultMaterialLook,
  focusResultInstance,
  focusResultInstances,
  showAllResultInstances,
  isConnectionConditionActive: () => connectionConditionViewActive(),
  previewResultInstance,
  hoverResultRigidWall: (wallId) => {
    hoveredResultRigidWallId = wallId ?? null;
    syncRigidWalls();
  },
  inspectResultBody(id) {
    if (state().mode !== 'results' || !state().run?.summary?.assembly) return;
    resultsDrawerView = resultBodiesDrawerEl;
    collapsedDrawers.delete('rightDrawer');
    resultConnectionsPanel.clearHighlight();
    resultBodiesPanel.selectInstance(id);
    syncDrawerNavigation(state().mode);
    scheduleViewerResize();
  },
  openMeshInspection() {
    const s = state();
    const target = meshInspectionTarget(s);
    if (target) void openMeshInspection(target.id, target.name, { guides: diagnosticGuides(s, { printDirections: false }) });
  },
  openResultNotesDrawer() {
    if (state().mode !== 'results') return;
    resultsDrawerView = resultNotesDrawerEl;
    collapsedDrawers.delete('rightDrawer');
    resultConnectionsPanel.clearHighlight();
    syncDrawerNavigation(state().mode);
    scheduleViewerResize();
  },
  openResultConnectionsDrawer() {
    if (state().mode !== 'results') return;
    resultsDrawerView = resultConnectionsDrawerEl;
    collapsedDrawers.delete('rightDrawer');
    resultConnectionsPanel.render(state());
    syncDrawerNavigation(state().mode);
    scheduleViewerResize();
  },
  /** Viewport patch clicks land here: open Connections and select the pair. */
  openResultConnectionPair(pairKey) {
    if (state().mode !== 'results' || !state().run?.summary?.assembly?.connections?.length) return;
    resultsDrawerView = resultConnectionsDrawerEl;
    collapsedDrawers.delete('rightDrawer');
    resultConnectionsPanel.selectPair(pairKey);
    syncDrawerNavigation(state().mode);
    scheduleViewerResize();
  },
  useSubdividedRevision,
  openFaceWorkshop() {
    const s = state();
    if (!s.draft || !s.model) return;
    const modelId = s.geometry?.model_id;
    if (!modelId) return;
    void (async () => {
      try {
        let targetModelId = modelId;
        let sourceModelId = null;
        let savedOperations = null;
        let displayName = s.geometry?.name ?? s.draft.name;
        if (!s.model.assembly) {
          try {
            const info = await api.getFaceWorkshop(s.draft.id);
            if (info?.reeditable && info.source_model_id && Array.isArray(info.operations) && info.operations.length) {
              targetModelId = info.source_model_id;
              sourceModelId = info.source_model_id;
              savedOperations = info.operations;
              if (info.source_name) displayName = info.source_name;
            }
          } catch {
            // Fall back cleanly to additive mode if workshop metadata cannot be read.
          }
        }
        const model = await api.model(targetModelId);
        let refElements = state().referenceElements?.model_id === targetModelId
          ? state().referenceElements
          : null;
        if (!refElements) {
          try {
            refElements = await api.orientationElements(targetModelId);
          } catch {
            refElements = null;
          }
        }
        faceWorkshop.open({
          draftId: s.draft.id,
          previousCuts: await setupLedger.previousCutsFor(s.draft.id),
          model,
          orientation: currentOrientationPreview(state()),
          referenceEdges: refElements?.edges ?? null,
          sourceModelId,
          savedOperations,
          name: displayName,
          guided: Boolean(setupTask?.guided),
        });
      } catch (error) {
        toast(`Could not load faces: ${error.message}`, 'error');
      }
    })();
  },
  createStudyWithImport,
  readFaceWorkshop: (draftId) => api.getFaceWorkshop(draftId),
  readRunFaceWorkshop: (runId, signal) => api.getRunFaceWorkshop(runId, { signal }),
  async changeDraftGeometry({ geometryId, file, name }) {
    const { study, draft } = state();
    const generation = studyGeneration;
    if (!draft || !study || setupTask) return;
    const confirmed = await confirmAction({
      title: 'Change geometry on this setup?',
      body: `Use “${file?.name ?? name}” on “${draft.name}”? Keep material, solver, analysis, global mesh and ordinary loads. Clear supports, face selections, orientations, offsets, local mesh settings, body assignments and connections. Review load directions on the new STEP. Saved runs stay unchanged.`,
      confirmLabel: 'Change geometry',
    });
    if (!confirmed || generation !== studyGeneration) return;
    workspaceRoot.inert = true;
    try {
      if (!(await saveBeforeLeaving()) || generation !== studyGeneration) return;
      const version = state().draft.version;
      if (file) {
        const imported = await api.importGeometry(study.id, file, { createDraft: false });
        geometryId = imported.geometry.id;
        while (generation === studyGeneration) {
          const status = normalizeStatus(await api.geometryStatus(geometryId));
          if (status.state === 'complete') break;
          if (!['queued', 'running'].includes(status.state)) throw new Error(status.message || 'STEP import failed.');
          await delay(1000);
        }
      }
      if (generation !== studyGeneration || state().draft?.id !== draft.id) return;
      await api.changeDraftGeometry(draft.id, version, geometryId);
      await refreshWorkspace();
      if (generation === studyGeneration && await openStudy(study.id, draft.id)) return draft.id;
    } catch (error) {
      toast(`Could not change geometry: ${error.message}`, 'error');
      if (file) await refreshWorkspace();
    } finally {
      workspaceRoot.inert = false;
    }
  },
  async startSetup(source) {
    try {
      return await startStudySetup(state().study?.id, source);
    } catch (error) {
      toast(`Could not start setup: ${error.message}`, 'error');
    }
  },
  openStudy,
  openRun,
  importIntoStudy: (file) => importGeometry(file),
  editPhysical,
  setLoadMode: (mode) => {
    const physical = state().draft?.physical;
    if (!physical) return;
    // A load-arrangement choice supersedes both a pending fit and its error. A
    // late response must never restore an arrangement the user just left.
    supersedeBoreRequest();
    if (mode === 'offset' && !['force', 'mass'].includes(physical.load_kind)) {
      toast('Offset loads require an object weight or force. Change the load type first.', 'error');
      return;
    }
    if (setupTask?.kind === 'loads' && mode !== activeLoadMode(physical)) setupTask.motionVisibility = null;
    if (mode === 'prescribed' || mode === 'interference') {
      loadModeOverride = mode;
      claimSetupTask('loads');
      offsetStep = 'direct';
      editPhysical((current) => ({
        ...current,
        offset_load: null,
        solver: current.solver === 'skfem-static' ? 'calculix-static' : current.solver,
      }));
      syncMotionOverlays();
      return;
    }
    loadModeOverride = mode === 'direct' ? 'direct' : null;
    claimSetupTask('shaft');
    offsetStep = mode === 'offset' ? 'bore' : 'direct';
    editPhysical((physical) => setOffsetMode(physical, mode === 'offset'));
  },
  confirmBore,
  confirmOffsetArms,
  confirmArms: confirmOffsetArms,
  backToOffsetBore,
  backToBore: backToOffsetBore,
  backToDirect: () => actions.setLoadMode('direct'),
  setOffsetStep: (step) => {
    if (step === 'bore') { backToOffsetBore(); return true; }
    if (!OFFSET_STAGES.includes(step) && !['arms', 'done'].includes(step)) return false;
    if (!state().draft?.physical?.offset_load) return false;
    setOffsetStep(step);
    return true;
  },
  advanceOffsetStep: () => {
    if (offsetStep === 'bore') return confirmBore();
    const physical = state().draft?.physical;
    const issue = offsetStageIssue(physical, offsetStep, state().model?.faces ?? []);
    if (issue) { toast(issue, 'error'); return false; }
    if (offsetStep === 'arms') return confirmOffsetArms();
    const next = OFFSET_STAGES[OFFSET_STAGES.indexOf(offsetStep) + 1];
    setOffsetStep(next ?? 'done');
    return true;
  },
  previousOffsetStep: () => {
    const index = OFFSET_STAGES.indexOf(offsetStep);
    if (index > 0) setOffsetStep(OFFSET_STAGES[index - 1]);
  },
  closeOffsetWorkflow: () => setOffsetStep('done'),
  setSupportMode: (mode) => {
    if (!['fixed', 'pinned_hole'].includes(mode)) return;
    claimSetupTask('mounting');
    supportMode = mode;
    mountingStep = mode === 'pinned_hole' ? 'holes' : 'fixed';
    offsetStep = state().draft?.physical?.offset_load ? 'done' : 'direct';
    layerPickActive = false;
    actions.render();
  },
  advanceMountingStep: () => {
    const physical = state().draft?.physical;
    if (!physical) return false;
    if (mountingStep === 'holes') {
      if (!physical.pinned_hole_faces.length) { toast('Middle-click the cylindrical faces of a mounting hole first.', 'error'); return false; }
      mountingStep = 'restraint';
    } else {
      if (!physical.fixed_faces.length && !physical.pinned_hole_faces.length && !physical.sliding_plane_faces.length) {
        toast('Select the faces holding the part before finishing mounting.', 'error'); return false;
      }
      mountingStep = null;
      if (setupTask?.kind === 'supports') return confirmSetupTask();
    }
    actions.render();
    return true;
  },
  previousMountingStep: () => { mountingStep = 'holes'; actions.render(); },
  closeMountingWorkflow: () => { mountingStep = null; actions.render(); },
  pickSupportFace,
  clearSupportFaces(role) {
    if (setupTask?.kind === 'supports') clearSupportFaces(role);
  },
  clearLoadFaces() {
    if (setupTask?.kind !== 'loads') return;
    if (state().draft.physical.offset_load) supersedeBoreRequest();
    editPhysical({ load_faces: [] });
  },
  pickAssemblyLoad(id) {
    if (setupTask?.kind !== 'loads') return;
    setupTask.activeLoad = id;
    refreshViewerSelections();
    syncLoadGuides();
    actions.render();
  },
  flipBoreDirection: () => editPhysical(flipBoreDirection),
  pickShoulderFace: (faceId) => {
    const face = state().model?.faces.find((entry) => entry.id === faceId);
    if (!face || face.type !== 'Plane') {
      toast('Choose a flat CAD face for the shaft shoulder.', 'error');
      return;
    }
    const physical = state().draft?.physical;
    if ([...physical.fixed_faces, ...physical.load_faces, ...physical.pinned_hole_faces, ...physical.sliding_plane_faces].includes(faceId)) {
      toast('The shoulder must be separate from fixed, pinned hole, sliding plane, and bore faces.', 'error');
      return;
    }
    const normal = typeof viewer?.faceNormal === 'function' ? viewer.faceNormal(faceId) : null;
    if (!normal) {
      toast('The viewer cannot read this shoulder normal yet. Reload the geometry and try again.', 'error');
      return;
    }
    const orientation = state().draft?.physical?.part_orientation;
    const studyNormal = orientation ? orientedDirection(orientation.rotation, normal) : normal;
    const studyCenter = orientation
      ? orientationVectorOnPoint(orientation, face.center)
      : face.center;
    editPhysical((physical) => applyShoulderFace(physical, faceId, studyNormal, studyCenter));
  },
  clearShoulderFace: () => editPhysical(clearShoulderFace),
  updateOffsetAssembly: (patch) => editPhysical((physical) => updateOffsetSpec(physical, patch)),
  addOffsetArm: () => editPhysical(addOffsetArmState),
  removeOffsetArm: () => editPhysical(removeOffsetArmState),
  updateBearing: (patch) => editPhysical((physical) => updateBearing(physical, patch)),
  setTailEnabled: (enabled) => {
    editPhysical((physical) => setTailEnabled(physical, enabled));
  },
  setTailFace: (faceId) => {
    const { model, draft } = state();
    const physical = draft?.physical;
    const bearing = physical?.offset_load?.bearing;
    const occupied = [
      ...(physical?.load_faces ?? []),
      ...(physical?.pinned_hole_faces ?? []),
      ...(physical?.sliding_plane_faces ?? []),
      ...(bearing?.seat_faces ?? []),
      ...clampFaces(physical?.screw_mount),
    ];
    if (occupied.includes(faceId)) {
      toast('The shaft-end face must be separate from the bore, shoulder, screw mount, pinned hole, sliding plane, and load faces.', 'error');
      return;
    }
    editPhysical((p) => setTailFace(p, faceId, model));
  },
  clearTailFace: () => editPhysical(clearTailFace),
  updateTail: (patch) => editPhysical((physical) => updateTail(physical, patch)),
  applyOffsetRotation: (angle) => editPhysical((physical) => updateOffsetSpec(physical, { rotation_deg: angle })),
  setLayerAware: (enabled) => {
    if (enabled) claimSetupTask('layer');
    layerPickActive = enabled;
    editPhysical((physical) => setLayerAwareState(physical, enabled));
  },
  beginLayerPick: () => {
    if (!state().draft?.physical?.layer_orientation) return false;
    claimSetupTask('layer');
    layerPickActive = true;
    actions.render();
    return true;
  },
  cancelLayerPick: () => {
    layerPickActive = false;
    actions.render();
  },
  confirmLayerFrame: () => {
    if (!layerFrameChoiceReady()) {
      toast('Click a flat print-bed face first so its real face ID and normal can be recorded.', 'error');
      return false;
    }
    layerPickActive = false;
    if (setupTask?.kind === 'print') return confirmSetupTask();
    actions.render();
    return true;
  },
  pickBedFace: (faceId) => {
    const face = state().model?.faces.find((entry) => entry.id === faceId);
    if (!face || face.type !== 'Plane') {
      toast('Choose a flat CAD face for the print bed.', 'error');
      return;
    }
    const normal = typeof viewer?.faceNormal === 'function' ? viewer.faceNormal(faceId) : null;
    if (!normal) {
      toast('The viewer cannot read this bed face normal yet. Reload the geometry and try again.', 'error');
      return;
    }
    const orientation = state().draft?.physical?.part_orientation;
    const outward = orientation ? orientedDirection(orientation.rotation, normal) : normal;
    const buildDirection = outward.map((component) => -component);
    editPhysical((physical) => applyLayerFace(
      physical,
      faceId,
      buildDirection,
    ));
  },
  flipLayerNormal: () => editPhysical(flipLayerNormalState),
  setPrintConfiguration: (config) => editPhysical((physical) => {
    if (!physical.layer_orientation) return physical;
    const { print_configuration: _previous, ...orientation } = physical.layer_orientation;
    return { ...physical, layer_orientation: config ? { ...orientation, print_configuration: { ...config } } : orientation };
  }),
  clearBedFace: () => {
    if (state().draft?.physical?.layer_orientation) { claimSetupTask('layer'); layerPickActive = true; }
    editPhysical((physical) => {
      if (!physical.layer_orientation) return physical;
      const { print_configuration: _config, ...orientation } = physical.layer_orientation;
      return { ...physical, layer_orientation: { ...orientation, face: null, build_direction: null } };
    });
  },
  pickFace: (faceId, gesture = 0, shiftKey = false) => {
    const physical = state().draft?.physical;
    if (!physical || state().mode !== 'setup' || !setupTask) return;
    const button = typeof gesture === 'number' ? gesture : ({ loaded: 0, fixed: 2, pinned_hole: 1, coupled: 1 })[gesture];
    const kind = setupTask.kind;
    if (refinementPickActive && button === 0) return actions.toggleRefinedFace(faceId, shiftKey);
    if (kind === 'loads' && button === 0 && loadsWindow.pickMotionFace(faceId, shiftKey)) return;
    if (kind === 'supports' && button === 0 && setupTask.rigidStopAlignId) {
      alignRigidWallToFace(setupTask.rigidStopAlignId, faceId);
      return;
    }
    if (kind === 'supports' && button === 0 && setupTask.activeSupportTarget && setupTask.activeSupportTarget !== 'points') {
      return pickFaceForSupportTarget(faceId, setupTask.activeSupportTarget, shiftKey);
    }
    if (state().model?.assembly) {
      if (kind === 'loads' && button === 0) return pickDirectLoad(physical, faceId, shiftKey);
      if (kind === 'supports') {
        if (button === 2) pickSupportFace(faceId, 'fixed', shiftKey);
        if (button === 1) pickSupportFace(faceId, 'pinned_hole', shiftKey);
        if (button === 0) pickSupportFace(faceId, 'sliding_plane', shiftKey);
      }
      return;
    }
    if (kind === 'supports' && !mountingStep) {
      if (button === 2) pickSupportFace(faceId, 'fixed', shiftKey);
      if (button === 1) pickSupportFace(faceId, 'pinned_hole', shiftKey);
      if (button === 0) pickSupportFace(faceId, 'sliding_plane', shiftKey);
      return;
    }
    if (kind === 'loads' && !physical.offset_load) {
      if (button === 0) pickDirectLoad(physical, faceId, shiftKey);
      return;
    }
    if (!mountingStep && !layerPickActive && !refinementPickActive &&
      !(kind === 'loads' && [...OFFSET_STAGES, 'arms'].includes(offsetStep))) return;
    const role = setupPickRole({ button, offsetStep, mountingStep, layerPickActive, refinementPickActive,
      supportMode, hasOffset: Boolean(physical.offset_load), tailEnabled: Boolean(physical.offset_load?.bearing?.tail) });
    if (role === 'bed') return actions.pickBedFace(faceId);
    if (role === 'shoulder') return actions.pickShoulderFace(faceId);
    if (role === 'tail') return actions.setTailFace(faceId);
    if (['fixed', 'pinned_hole', 'sliding_plane'].includes(role)) return pickSupportFace(faceId, role, shiftKey);
    if (role === 'bore') {
      const face = state().model?.faces.find(entry => entry.id === faceId);
      if (face?.type !== 'Cylinder' && !physical.load_faces.includes(faceId)) {
        toast('Select cylindrical faces of the shaft bore.', 'error'); return;
      }
      if ([...physical.fixed_faces, ...physical.pinned_hole_faces, ...physical.sliding_plane_faces].includes(faceId)) {
        toast('This face is part of the supports. Choose a separate shaft bore.', 'error'); return;
      }
      if (shiftKey) {
        const model = state().model;
        const partners = model?.faces?.length ? coaxialCylinderPartners(model, faceId) : [faceId];
        const mounting = new Set([...physical.fixed_faces, ...physical.pinned_hole_faces, ...physical.sliding_plane_faces, ...elasticFaces(physical)]);
        const remove = physical.load_faces.includes(faceId);
        let next = physical;
        for (const id of partners) {
          if (remove) {
            if (next.load_faces.includes(id)) next = applyFacePick(next, id, 'loaded');
          } else if (!mounting.has(id) && !next.load_faces.includes(id)) {
            next = applyFacePick(next, id, 'loaded');
          }
        }
        return editPhysical(next);
      }
    }
    if (role === 'loaded' || role === 'bore') editPhysical(applyFacePick(physical, faceId, 'loaded'));
  },
  setGeometryCenterAtOrigin: (enabled) => {
    const { draft, model } = state();
    if (!draft?.physical || setupTask?.kind !== 'geometry' || !viewer || !model) return;
    orientationWindow.setCenterAtOrigin(Boolean(enabled));
  },
  resetPartOrientation: () => {
    if (!state().draft?.physical?.part_orientation) return false;
    if (setupTask?.kind === 'geometry') {
      orientationWindow.clearRules({ keepCenter: false });
      toast('Part orientation reset to the imported CAD frame.', 'success');
      return true;
    }
    return commitPartOrientation(null);
  },
  applyMaterialPreset: (presetId) => {
    const preset = state().materials.find((entry) => entry.id === presetId);
    if (!preset) return;
    const material = materialRecordFromPreset(preset);
    editPhysical((physical) => refreshLayerMaterial({ ...physical, material }, material));
  },
  removeFaceRole: (role, faceId) => {
    editPhysical(physical => removeFace(physical, role, faceId));
  },
  setRefinementEnabled: (enabled) => {
    if (enabled) claimSetupTask('refinement');
    refinementPickActive = enabled;
    editPhysical(physical => setRefinementEnabled(physical, enabled));
  },
  beginRefinement: () => {
    if (!state().draft?.physical?.mesh_refinement) return;
    claimSetupTask('refinement');
    refinementPickActive = true;
    actions.render();
  },
  finishRefinement: () => {
    const physical = state().draft?.physical;
    const refinement = physical?.mesh_refinement;
    if (!refinement?.faces.length || !(refinement.size_mm > 0) || !(refinement.distance_mm > 0) || refinement.size_mm >= physical.mesh_mm) {
      toast('Select refinement faces, a positive transition distance, and a local size smaller than the overall mesh.', 'error'); return;
    }
    refinementPickActive = false;
    actions.render();
  },
  closeRefinement: () => { refinementPickActive = false; actions.render(); },
  clearRefinementFaces: () => {
    if (setupTask?.kind !== 'solver' || !refinementPickActive) return;
    setupTask.refinementNotice = '';
    clearRefinementFaces();
  },
  retryDraftSave: () => void saveDraftNow(),
  toggleRefinedFace: (faceId, matchRelated = false, { autoEnable = false } = {}) => {
    const { model, draft } = state();
    let physical = draft?.physical;
    if (setupTask?.kind !== 'solver' || !physical) return;
    if (!physical.mesh_refinement) {
      if (!autoEnable) return;
      claimSetupTask('refinement');
      refinementPickActive = true;
      physical = setRefinementEnabled(physical, true);
    } else if (!refinementPickActive && !autoEnable) {
      return;
    }
    if (autoEnable && !refinementPickActive) {
      claimSetupTask('refinement');
      refinementPickActive = true;
    }
    if (!matchRelated || !model?.faces?.length) {
      setupTask.refinementNotice = '';
      editPhysical(toggleRefinedFace(physical, faceId));
      if (autoEnable) meshWindow.openRefinementEditor?.();
      return;
    }
    const match = resolveMatchedFaces(model, faceId);
    const matched = match.faceIds;
    if (!matched.length) return;
    const selected = new Set(physical.mesh_refinement.faces);
    const remove = selected.has(faceId);
    for (const id of matched) {
      if (remove) selected.delete(id);
      else selected.add(id);
    }
    setupTask.refinementNotice = formatMatchFeedback(
      remove ? 'Removed' : 'Selected',
      matched.length,
      'matching',
      match,
      Boolean(model.assembly),
    );
    editPhysical({ mesh_refinement: { ...physical.mesh_refinement, faces: [...selected] } });
    if (autoEnable) meshWindow.openRefinementEditor?.();
  },
  submitRun,
  resolveConflict,
  setField: (fieldId) => (state().mode === 'compare' ? compareController.setField(fieldId) : selectResultView(fieldId)),
  setTriangleBudget,
  setResultScope,
  openSectionPicker: () => openResultPicker('section'),
  openHotspotPicker: (radius) => openResultPicker('radius', radius),
  openResultBodyPicker: (printedOnly) => {
    const { run } = state();
    store.set({ run: { ...run, resultPicker: 'bodies', printedOnly, error: null } });
  },
  closeResultPicker,
  previewResultSection,
  copyToDraft,
  renameArtifact,
  setJobDetailsOpen,
  stopRun,
  setAppearance,
  resultGuideAppearance: () => effectiveViewerAppearance(state().appearance),
  previewAppearance,
  setExaggeration,
  setPalette,
  setResultRange,
  setFieldFilter,
  setResultScaleMode,
  camera,
  render: () => renderAll(state()),
});

const state = store.get;

function hydratePhysical({ id, physical, version }) {
  const material = state().materials.find((entry) => entry.is_default) ?? state().materials[0] ?? null;
  const rawMeshMissing = physical?.mesh?.target_mm == null;
  if (id) {
    if (rawMeshMissing && !(Number.isFinite(state().model?.suggested_mesh_mm) && state().model.suggested_mesh_mm > 0)) {
      meshSeedDraftId = id;
    } else if (!rawMeshMissing && meshSeedDraftId === id) {
      meshSeedDraftId = null;
    }
  }
  const mesh_mm = state().model?.suggested_mesh_mm ?? 2.5;
  const hydrated = physical ? setupControls(physical) : createPhysical({ material, mesh_mm });
  if (physical && version === 1 && hydrated.material == null && rawMeshMissing) {
    hydrated.material = materialRecordFromPreset(material);
    hydrated.mesh_mm = mesh_mm;
  }
  resetSetupGuidance(hydrated);
  return hydrated;
}

function firstString(source, keys) {
  for (const key of keys) {
    const value = source?.[key];
    if (typeof value === 'string' && value) return value;
    if (value && typeof value === 'object' && typeof value.id === 'string') return value.id;
  }
  return null;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* Saved setup and result navigation ------------------------------------ */

function completedStudyRuns(s = state()) {
  const summary = s.workspace.studies.find((entry) => entry.id === s.study?.id);
  return (summary?.runs ?? []).filter((run) => run.state === 'complete' && typeof run.id === 'string');
}

function preferredResultsRunId(s = state()) {
  if (s.run?.receipt?.id) return s.run.receipt.id;
  const runs = completedStudyRuns(s);
  return (runs.find((run) => run.draft_id === s.draft?.id) ?? runs[0])?.id ?? null;
}

let savedViewPickerSignature = null;
function renderSavedViewPicker(s) {
  const isSetup = s.mode === 'setup';
  const entries = isSetup
    ? s.workspace.studies.find(({ id }) => id === s.study?.id)?.drafts ?? []
    : completedStudyRuns(s);
  studyViewSelect.hidden = s.screen !== 'study' || s.mode === 'compare' || entries.length === 0;
  if (studyViewSelect.hidden) return;
  const kind = isSetup ? 'setup' : 'result';
  const signature = JSON.stringify([kind, ...entries.map(({ id, name }) => [id, name])]);
  if (signature !== savedViewPickerSignature) {
    savedViewPickerSignature = signature;
    studyViewSelect.setAttribute('aria-label', `Open a saved ${kind}`);
    studyViewSelect.title = `Open a saved ${kind}`;
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.disabled = true;
    placeholder.textContent = `Saved ${kind}s (${formatCount(entries.length)})`;
    const options = entries.map(({ id, name }) => {
      const label = name || (isSetup ? 'Setup' : 'Run');
      const option = document.createElement('option');
      option.value = id;
      option.textContent = `${label} · ${shortId(id)}`;
      option.title = `${label} · ${id}`;
      return option;
    });
    studyViewSelect.replaceChildren(placeholder, ...options);
  }
  const selected = isSetup ? s.draft?.id : pendingRunSetup?.id ?? s.run?.receipt?.id;
  studyViewSelect.value = entries.some(({ id }) => id === selected) ? selected : '';
}

/* Render dispatch ---------------------------------------------------- */

function renderAll(s) {
  if (s.mode !== 'results' || s.screen !== 'study') {
    resultInspectorWindow.hide();
    resultInspectorOwner = null;
  }
  const isStudy = s.screen === 'study';
  const isCompare = isStudy && s.mode === 'compare';
  if (s.mode !== 'results') {
    resultProbes.clear();
    probeFieldSampler.clear();
    resultProbesRunId = null;
    resultProbesHydrated = false;
    viewer?.setResultContextPick(null);
    viewer?.setResultProbeDrag(null);
    viewer?.setResultSweepHover(null);
  }
  if (!isCompare && compareController.isActive()) compareController.close();
  launchRoot.hidden = isStudy;
  workspaceRoot.hidden = !isStudy;
  appearanceBar.hidden = !isStudy;
  stage.classList.toggle('compare-active', isCompare);
  $('viewport').hidden = isCompare;
  modeSetup.hidden = !isStudy;
  modeResults.hidden = !isStudy;
  modeCompare.hidden = !isStudy;
  const meshTarget = meshInspectionTarget(s);
  inspectOpenedMesh.hidden = !isStudy;
  inspectOpenedMesh.disabled = !meshTarget;
  const meshLabel = !meshTarget
    ? 'Open a completed run to inspect its mesh'
    : meshTarget.state === 'running' ? 'Inspect active run mesh' : 'Inspect mesh';
  inspectOpenedMesh.title = meshLabel;
  inspectOpenedMesh.setAttribute('aria-label', meshLabel);
  inspectResultPeaks.hidden = !isStudy || isCompare || !resultsDiagnosticsTarget(s);
  studyButton.hidden = !isStudy;
  const exportBtn = $('exportImageButton');
  if (exportBtn) {
    const canExport = isStudy && (
      (s.mode === 'results' && Boolean(s.run?.receipt) && !s.run.error && Boolean(viewer?.captureView)) ||
      (isCompare && compareController.isActive())
    );
    exportBtn.hidden = !canExport;
  }
  fullscreenButton.hidden = !isStudy || !document.fullscreenEnabled;
  const fsActive = Boolean(document.fullscreenElement);
  fullscreenButton.title = fsActive
    ? 'Exit fullscreen'
    : hasScreensaverResult(s)
      ? 'Fullscreen · Ctrl + click for screensaver (Esc or click to exit)'
      : 'Fullscreen';
  modeSetup.classList.toggle('active', s.mode === 'setup');
  modeResults.classList.toggle('active', s.mode === 'results');
  modeCompare.classList.toggle('active', s.mode === 'compare');
  modeSetup.setAttribute('aria-pressed', String(s.mode === 'setup'));
  modeResults.setAttribute('aria-pressed', String(s.mode === 'results'));
  modeCompare.setAttribute('aria-pressed', String(s.mode === 'compare'));
  modeResults.disabled = !preferredResultsRunId(s);
  modeResults.title = s.run?.receipt
    ? 'View the opened run'
    : preferredResultsRunId(s)
      ? 'Open saved results'
      : 'Complete a run before opening results';
  const compareRuns = completedStudyRuns(s);
  modeCompare.disabled = compareRuns.length < 2;
  modeCompare.title = compareRuns.length >= 2
    ? 'Compare two completed runs in this study side by side'
    : 'Complete at least two runs in this study to compare';
  renderSavedViewPicker(s);

  studyButton.textContent = s.study?.name ?? '';
  studyButton.title = s.study ? `Browse artifacts in ${s.study.name}` : '';

  // Left rail and drawers follow the mode.
  $('leftRail').hidden = s.mode !== 'setup';
  $('leftDrawer').hidden = s.mode !== 'setup';
  $('rightRail').hidden = s.mode !== 'results';
  $('rightDrawer').hidden = s.mode !== 'results';
  const displayAppearance = setupAppearance(s.appearance);
  studyAxisDock.hidden = !isStudy || isCompare || !displayAppearance.study_axes;
  compareAxisDock.hidden = !isCompare || !displayAppearance.study_axes;
  const overrideNotes = isStudy && s.mode === 'setup' && setupTask
    ? activeSetupOverrideSummary(s.appearance, displayAppearance)
    : [];
  setupOverrideNote.hidden = overrideNotes.length === 0;
  if (!setupOverrideNote.hidden) {
    setupOverrideNote.title = `Temporary setup overrides: ${overrideNotes.join(', ')}. Your saved view preferences are restored when you leave this step.`;
  }
  if (!isStudy || s.mode !== 'setup') showFaceProbe(null);
  else if (hoveredFaceId !== null) showFaceProbe(hoveredFaceId);
  const guidedPick = layerPickActive || refinementPickActive || mountingStep !== null ||
    (s.draft?.physical?.offset_load && [...OFFSET_STAGES, 'arms'].includes(offsetStep));
  const task = setupTask?.kind;
  const subdivide = task === 'geometry' && !s.model?.assembly;
  pickBanner.hidden = !(s.mode === 'setup' && s.model && s.viewerReady && !guidedPick &&
    !activeLayerWindow(s) && subdivide);
  pickBanner.querySelector('[data-single-solid]').hidden = !subdivide;
  pickBanner.querySelector('.pick-counts').textContent = '';

  // Stage messaging.
  const viewerProblem = s.viewerError;
  const geometryWait = isStudy && s.mode === 'setup' && !s.model && (s.geometry || s.modelLoadError) && !viewerProblem;
  const resultsEmpty = isStudy && s.mode === 'results' && !s.model && !s.run?.receipt;
  const resultsWait = isStudy && s.mode === 'results' && (s.run?.loading || s.run?.fieldLoading);
  const resultsError = isStudy && s.mode === 'results' && s.run?.error;
  const budgetBlocked = resultScopePanel.render(s);
  const promptRunId = budgetBlocked ? s.run.receipt.id : null;
  if (promptRunId && promptRunId !== budgetPromptRunId &&
    (resultsDrawerView !== resultSetupDrawer || collapsedDrawers.has('rightDrawer'))) {
    resultsDrawerView = resultScopeDrawer;
    collapsedDrawers.delete('rightDrawer');
    resultScopeDrawer.scrollTop = 0;
  }
  budgetPromptRunId = promptRunId;
  stageMessage.hidden = !(viewerProblem || geometryWait || resultsEmpty || resultsError ||
    budgetBlocked || (resultsWait && !s.run?.resultPicker));
  if (viewerProblem) stageMessage.textContent = viewerProblem;
  else if (resultsError) stageMessage.textContent = resultsError;
  else if (resultsWait)
    stageMessage.textContent = s.run.fieldLoading
      ? s.run.pendingField === SETUP_SUPPORTS_FIELD ? 'Loading the saved setup model…'
        : s.run.pendingField === APPLIED_SUPPORTS_FIELD ? 'Loading the applied supports…'
        : s.run.exterior ? 'Loading the saved field…' : 'Loading the complete exterior…'
      : 'Loading the selected immutable run…';
  else if (geometryWait)
    stageMessage.textContent = s.geometryPolling
      ? `Importing geometry… ${s.geometry.message || s.geometry.state}`
      : s.geometry && ['failed', 'missing'].includes(s.geometry.state)
        ? `Geometry unavailable: ${s.geometry.message || s.geometry.state}`
        : s.modelLoadError
          ? `Could not load geometry preview: ${s.modelLoadError}`
          : 'No geometry preview loaded for this study.';
  else if (budgetBlocked)
    stageMessage.textContent = 'The exterior exceeds the triangle budget. Use Exterior triangle budget in the Results sidebar to load a view.';
  else stageMessage.textContent = 'No result open. Open a completed run to see it here.';

  setupLedger.render(s);
  if (isStudy) {
    const loadMode = activeLoadMode(s.draft?.physical);
    const presentation = { ...s, setupTask, offsetStep, mountingStep, supportMode, layerPickActive, refinementPickActive, loadMode };
    setupPanel.render(presentation);
    setupTaskHeader.render(s, setupTask ? { ...setupTask, loadMode } : setupTask);
    connectionsWindow.render(presentation);
    let secondaryOpen = false;
    for (const win of secondaryLayerWindows) {
      if (win.render(presentation)) secondaryOpen = true;
    }
    setupLayerRoot.hidden = !secondaryOpen;
    if (!secondaryOpen) {
      setupLayerRoot.textContent = '';
      if (setupTask?.kind !== 'connections') {
        setupEditorRoot.hidden = true;
        setupEditorRoot.textContent = '';
      }
    }
    offsetWorkflowPanel.render(presentation);
    mountingWorkflowPanel.render(presentation);
    armAssemblyPanel.render(presentation);
    layerWorkflowPanel.render(presentation);
    resultBodiesPanel.render(s);
    resultConnectionsPanel.render(s);
    if (isCompare) {
      resultsPanel.render({
        ...s,
        mode: 'results',
        run: compareController.legendRunState(),
        connectionConditionActive: false,
      });
    } else {
      resultsPanel.render({ ...s, connectionConditionActive: resultConnectionsPanel.isConditionActive() });
    }
    // Connections rail badge: unique cue pairs plus saved contact-warning
    // count, with the breakdown in the tooltip. Factual counts only — no
    // verdict colors, and merely-highest pairs never flag the run.
    const attention = connectionAttentionSummary({
      assembly: s.run?.summary?.assembly ?? null,
      modelLoad: modelLoadN(s.run?.summary),
      warnings: Array.isArray(s.run?.summary?.warnings) ? s.run.summary.warnings : [],
      restraintWarnings: receiptRestraintWarnings(s.run?.receipt),
    });
    const showBadge = s.mode === 'results' && Boolean(s.run?.receipt) && attention.count > 0 &&
      s.run.receipt.id !== flaggedConnectionsSeenRunId;
    connectionsBadge.hidden = !showBadge;
    connectionsRailButton?.setAttribute('title', showBadge
      ? `Connections — ${attention.cues.map((cue) => `${cue.count} ${cue.label}`).join(', ')}`
      : 'Connections');
    resultFieldViewPanel.render(s);
    resultNotesPanel.render(s);
  } else {
    connectionsWindow.render(s);
    for (const win of secondaryLayerWindows) win.render(s);
    setupLayerRoot.hidden = true;
    setupLayerRoot.textContent = '';
    setupEditorRoot.hidden = true;
    setupEditorRoot.textContent = '';
  }
  stage.classList.toggle(
    'has-connections-window',
    !connectionsWindowEl.hidden || !setupLayerRoot.hidden,
  );
  syncRightWindowInset();
  syncDrawerNavigation(s.mode);
  if (isStudy && s.mode === 'setup' && s.model && viewer)
    viewer.setAppearance(displayAppearance);
  if (viewer && typeof viewer.setFaceHoverEnabled === 'function')
    viewer.setFaceHoverEnabled(isStudy && s.mode === 'setup' && Boolean(s.model) && (displayAppearance.face_probe || Boolean(setupTask)));
  launch.render(s);
  const compareRun = isCompare ? compareController.legendRunState() : null;
  const compareRunsList = isCompare ? compareController.getRuns() : [];
  const result = isCompare ? compareRun : (s.mode === 'results' ? s.run : null);
  const applied = !isCompare && result?.fieldId === APPLIED_SUPPORTS_FIELD;
  const setupResult = !isCompare && (applied || result?.fieldId === SETUP_SUPPORTS_FIELD);
  const setupSurface = s.mode === 'setup' || setupResult;
  const geometry = setupResult ? result.setupModel : result ? result.exterior : s.model;
  const sectionPreview = !isCompare && result?.resultPicker === 'section' && result.sectionModel;
  const offset = applied ? null
    : isCompare
      ? compareRunsList.map((entry) => viewerOffsetSpec(entry?.receipt?.physical?.offset_load)).find(Boolean) ?? null
      : result
        ? geometry && viewerOffsetSpec(result.receipt?.physical?.offset_load)
        : offsetLoadTarget(s);
  const peaks = setupResult ? []
    : isCompare
      ? compareRunsList.flatMap((entry) => markersFromSummary(entry?.summary, compareRun?.fieldId))
      : markersFromSummary(result?.summary, result?.fieldId);
  const hasSummaryLoad = (summary) => Boolean(
    nonzeroVec3(summary?.surface_force_n) ||
    summary?.loads?.some((entry) => nonzeroVec3(entry.moment_nmm ?? entry.resultant_n)),
  );
  const hasSummaryReaction = (summary) => {
    const vec = resultReactionVectors(summary);
    return Boolean(vec.force || vec.moment);
  };
  const load = !setupResult && (isCompare
    ? compareRunsList.some((entry) => hasSummaryLoad(entry?.summary))
    : hasSummaryLoad(result?.summary));
  const reaction = !setupResult && (isCompare
    ? compareRunsList.some((entry) => hasSummaryReaction(entry?.summary))
    : hasSummaryReaction(result?.summary));
  const activeRigidWalls = isCompare
    ? compareRunsList.flatMap((entry) => rigidWallsForRun(entry))
    : s.mode === 'results'
      ? (applied || (result?.resultPicker === 'section' && result?.sectionModel) ? [] : rigidWallsForRun(result))
      : (s.draft?.physical?.rigid_stops ?? []);
  const guides = isCompare ? compareRunsList.map(runMotionOverlays) : [currentMotionOverlays(s)];
  const canShowGuides = Boolean((isCompare ? compareRun?.exterior : s.viewerReady) && geometry);
  const prescribedMotion = canShowGuides && guides.some(({ motions }) => motions.length);
  const virtualBore = canShowGuides && guides.some(({ fits }) => fits.length);
  const editingLoads = s.mode === 'setup' && setupTask?.kind === 'loads' ? activeLoadMode(s.draft?.physical) : null;
  const hasRigidWalls = Boolean((isCompare ? compareRun?.exterior : s.viewerReady) && geometry && activeRigidWalls.length > 0);
  const hasRigidWallClearance = hasRigidWalls && !isCompare && (s.mode === 'setup' || setupResult) &&
    activeRigidWalls.some((w) => Number(w.clearance_mm ?? w.parameters?.clearance_mm ?? 0) > 1e-4);
  const hasRigidWallContact = !setupResult && hasRigidWalls && (isCompare || s.mode === 'results') &&
    activeRigidWalls.some((w) => w.engaged === true);
  appearance.mountDrawer(isCompare ? compareAppearanceDrawerEl : resultAppearanceDrawerEl);
  appearance.render({
    ...s,
    appearance: pendingAppearancePreview ? { ...s.appearance, ...pendingAppearancePreview } : s.appearance,
    mode: isCompare ? 'results' : s.mode,
    run: isCompare ? compareRun : s.run,
    viewerReady: isCompare ? Boolean(compareRun?.exterior) : s.viewerReady,
    displayAppearance,
    appearanceAvailable: {
      isCompare,
      geometry: Boolean((isCompare ? compareRun?.exterior : s.viewerReady) && geometry),
      setupSurface,
      litSurface: Boolean(s.viewerReady && !isCompare && (sectionPreview || geometry && (setupSurface || showingMaterialAppearance(result)))),
      loadsAndSupports: Boolean((isCompare ? compareRun?.exterior : s.viewerReady) && geometry && (setupSurface || offset)),
      pointRestraints: Boolean(s.viewerReady && !isCompare && geometry && setupSurface && (setupResult ? result.receipt?.physical : s.draft?.physical)?.point_restraints?.length),
      rigidWalls: hasRigidWalls,
      motionGuides: prescribedMotion || virtualBore,
      prescribedMotion,
      virtualBore,
      boreSection: virtualBore && editingLoads === 'interference',
      rigidWallClearance: hasRigidWallClearance,
      rigidWallContact: hasRigidWallContact,
      setupOutlines: Boolean((isCompare ? compareRun?.exterior : s.viewerReady) && geometry && (isCompare || Boolean(result?.exterior?.vectors))),
      layerFrame: isCompare ? compareController.hasLayerFrame() : layerFramesTarget(s).length > 0,
      offset: Boolean(offset),
      bearing: Boolean(offset?.bearing),
      tail: Boolean(offset?.bearing?.tail),
      setupLoad: !applied && setupSurface && Boolean(s.viewerReady && geometry && setupLoadEntries(
        setupResult ? result.receipt?.physical : s.draft?.physical, offset,
      ).length > 0),
      forces: load || reaction,
      load,
      reaction,
      markers: peaks.length > 0,
      probes: isCompare ? compareController.hasProbes() : resultProbes.getVisibleProbes().some((probe) => probe.kind === 'point'),
      movementPeak: peaks.some((marker) => marker.appearanceKey === 'movement_marker_color'),
      stressPeak: peaks.some((marker) => marker.appearanceKey === 'stress_marker_color'),
      layerPeak: peaks.some((marker) => marker.appearanceKey === 'layer_marker_color'),
      fields: Boolean(result?.fields?.length),
      connections: Boolean(!isCompare && result?.summary?.assembly?.contact_pairs?.length),
      unscaledSurface: Boolean(result?.exterior?.instanceRanges && result.summary.assembly.instances.some(
        (body) => !result.exterior.instanceRanges[body.instance_id] &&
          resultBodyVisible(result, body.instance_id),
      )),
      alignment: isOrienting(s) || Boolean(
        (result?.receipt?.physical ?? s.draft?.physical)?.part_orientation?.primary,
      ),
      modelReferences: Boolean(s.viewerReady && geometry && isOrienting(s)),
      edgePicking: isOrienting(s) && ['auto', 'edge'].includes(orientationPickConfig.mode ?? 'auto'),
    },
  });
  applyStageOverlayStyles({ ...s.appearance, ...pendingAppearancePreview });
  subBar.render({ ...s, setupEditPending: setupTaskChanged(s.draft) });
  jobPill.render(s);
  scheduleViewerResize();
}

function renderJobPoll(s) {
  const meshTarget = meshInspectionTarget(s);
  inspectOpenedMesh.hidden = s.screen !== 'study';
  inspectOpenedMesh.disabled = !meshTarget;
  const meshLabel = !meshTarget
    ? 'Open a completed run to inspect its mesh'
    : meshTarget.state === 'running' ? 'Inspect active run mesh' : 'Inspect mesh';
  inspectOpenedMesh.title = meshLabel;
  inspectOpenedMesh.setAttribute('aria-label', meshLabel);
  inspectResultPeaks.hidden = s.screen !== 'study' || s.mode === 'compare' || !resultsDiagnosticsTarget(s);
  modeResults.disabled = !preferredResultsRunId(s);
  modeResults.title = s.run?.receipt ? 'View the opened run'
    : preferredResultsRunId(s) ? 'Open saved results' : 'Complete a run before opening results';
  const compareRuns = completedStudyRuns(s);
  modeCompare.disabled = compareRuns.length < 2;
  modeCompare.title = compareRuns.length >= 2
    ? 'Compare two completed runs in this study side by side'
    : 'Complete at least two runs in this study to compare';
  renderSavedViewPicker(s);
  setupLedger.render(s);
  launch.render(s);
  jobPill.render(s);
}

let resizeTimer = null;
function scheduleViewerResize() {
  syncRightWindowInset();
  applySetupEditorPosition();
  applySetupTaskPosition();
  for (const apply of applyWorkflowPositions) apply();
  if (!viewer && !compareController.isActive()) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    viewer?.resize();
    compareController.resize();
  }, 180);
}

window.addEventListener('resize', scheduleViewerResize);

function attachDrawerResizer(drawerEl, side, storageKey, { min = 240, max = 640 } = {}) {
  if (!drawerEl) return;
  const handle = document.createElement('div');
  handle.className = 'drawer-resizer';
  handle.title = 'Drag to resize drawer · double-click to reset';
  drawerEl.append(handle);

  let rafId = 0;
  const drag = makeDraggable(handle, {
    dragClass: 'dragging',
    bodyClass: 'drawer-resizing',
    storageKey,
    deserialize: (raw) => {
      const saved = Number(raw);
      return Number.isFinite(saved) && saved >= min && saved <= max ? saved : null;
    },
    serialize: String,
    persist: 'always',
    persistValue: () => Math.round(drawerEl.getBoundingClientRect().width),
    readOrigin: () => drawerEl.getBoundingClientRect().width,
    project: ({ dx, origin }) => (side === 'left' ? origin + dx : origin - dx),
    clamp: (width) => Math.round(Math.max(min, Math.min(max, width))),
    apply: (width) => {
      if (width == null) {
        drawerEl.style.width = '';
        return;
      }
      drawerEl.style.width = `${width}px`;
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          viewer?.resize();
          compareController.resize();
        });
      }
    },
    onDragEnd: () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      viewer?.resize();
      compareController.resize();
    },
    onDoubleClickReset: () => {
      viewer?.resize();
      compareController.resize();
    },
  });

  const saved = drag.value();
  if (saved != null) drawerEl.style.width = `${saved}px`;
}

attachDrawerResizer($('leftDrawer'), 'left', 'pc.drawerWidth.left');
attachDrawerResizer($('rightDrawer'), 'right', 'pc.drawerWidth.right');
attachDrawerResizer($('compareDrawer'), 'right', 'pc.drawerWidth.compare');

const drawerControls = [...document.querySelectorAll('[data-drawer-toggle]')];
const collapsedDrawers = new Set();
const resultDrawerButtons = [...document.querySelectorAll('[data-result-drawer]')];
// Factual attention indicator on the Connections rail tab. The button's
// accessible name stays the static "Connections"; the count is shown on the
// Flagged filter inside the drawer, with the breakdown in the tooltip.
const connectionsRailButton = document.querySelector('[data-result-drawer="resultConnectionsDrawer"]');
let flaggedConnectionsSeenRunId = null;
const connectionsBadge = document.createElement('span');
connectionsBadge.className = 'rail-badge';
connectionsBadge.setAttribute('aria-hidden', 'true');
connectionsBadge.hidden = true;
connectionsRailButton?.append(connectionsBadge);
const RESULT_DRAWER_META = {
  resultSummaryDrawer: {
    el: resultSummaryDrawer,
    title: 'Summary',
    subtitle: 'Whole-model findings and governing indicators.',
  },
  resultBodiesDrawer: {
    el: resultBodiesDrawerEl,
    title: 'Bodies',
    subtitle: 'Inspect, filter, and isolate assembly bodies.',
  },
  resultConnectionsDrawer: {
    el: resultConnectionsDrawerEl,
    title: 'Connections',
    subtitle: 'Contact condition, pair resultants, and bonded joints.',
  },
  resultFieldViewDrawer: {
    el: resultFieldViewDrawerEl,
    title: 'Field view',
    subtitle: 'Value exclusion, rescaling, and analytical display filters.',
  },
  resultProbesDrawer: {
    el: resultProbesDrawerEl,
    title: 'Point probes',
    subtitle: 'Pinned measurements, viewport labels, and face sweeps.',
  },
  resultAnnotationsDrawer: {
    el: resultAnnotationsDrawerEl,
    title: 'Annotations',
    subtitle: 'Study-level feature callouts anchored per geometry.',
  },
  resultAppearanceDrawer: {
    el: resultAppearanceDrawerEl,
    title: 'Appearance',
    subtitle: 'Visual styling, global multipliers, and templates.',
  },
  resultChecksDrawer: {
    el: resultChecksDrawer,
    title: 'Numerical checks',
    subtitle: 'Equilibrium balance, residuals, and diagnostics.',
  },
  resultNotesDrawer: {
    el: resultNotesDrawerEl,
    title: 'Notes & warnings',
    subtitle: 'Interpretability notes, warnings, and solver caveats.',
  },
  resultSetupDrawer: {
    el: resultSetupDrawer,
    title: 'Setup ledger',
    subtitle: 'Read-only settings submitted with this run.',
  },
  resultReceiptDrawer: {
    el: resultReceiptDrawer,
    title: 'Run receipt',
    subtitle: 'Performance, outcomes, setup snapshot, and solver details.',
  },
  resultScopeDrawer: {
    el: resultScopeDrawer,
    title: 'Exterior triangle budget',
    subtitle: 'Choose which part of the exterior to stream.',
  },
};
let resultsDrawerView = resultSummaryDrawer;
let lastResultDrawerRunId = null;
let lastRenderedResultDrawerId = null;
let budgetPromptRunId = null;
const setupViewControls = [...document.querySelectorAll('#leftRail [data-setup-view]')];
const setupCards = [...setupDrawerBody.children];

function clearRefinementFaces() {
  editPhysical((physical) => {
    const refinement = physical.mesh_refinement;
    return refinement?.faces.length
      ? { ...physical, mesh_refinement: { ...refinement, faces: [] } }
      : physical;
  });
}

function clearSupportFaces(role) {
  if (role?.startsWith('elastic:')) {
    editPhysical((physical) => editElasticSupport(physical, role.slice(8), { faces: [] }));
    return;
  }
  if (role?.startsWith('rigid_stop:')) {
    editPhysical((physical) => editRigidWall(physical, role.slice(11), { faces: [] }));
    return;
  }
  const field = supportFaceFields[role];
  if (role && !field) return;
  const fields = field ? [field] : Object.values(supportFaceFields);
  editPhysical({ ...Object.fromEntries(fields.map((f) => [f, []])), ...(!role ? { elastic_supports: [], rigid_stops: [] } : {}) });
}

function clearSetupSelection(kind) {
  const { mode, model, draft } = state();
  const physical = draft?.physical;
  if (mode !== 'setup' || setupView !== 'setupLedger' || setupTask || !model || !physical) return;
  const assignments = physical.assembly_assignments ?? {};
  switch (kind) {
    case 'geometry':
      return actions.resetPartOrientation();
    case 'material':
      if (!model.assembly) return editPhysical({ material: null, layer_orientation: null, plasticity: false });
      return editPhysical({ assembly_assignments: Object.fromEntries(
        Object.entries(assignments).map(([id, assignment]) => [id, { ...assignment, material: null, print_bed_face: null, print_configuration: null }]),
      ) });
    case 'print':
      if (!model.assembly) return editPhysical({ layer_orientation: null });
      return editPhysical({ assembly_assignments: Object.fromEntries(
        Object.entries(assignments).map(([id, assignment]) => [id, { ...assignment, print_bed_face: null, print_configuration: null }]),
      ) });
    case 'connections':
      return editPhysical({ connections: [] });
    case 'supports':
      supportMode = 'fixed';
      return editPhysical({
        fixed_faces: [],
        sliding_plane_faces: [],
        pinned_hole_faces: [],
        point_restraints: [],
        elastic_supports: [],
        rigid_stops: [],
        screw_mount: null,
      });
    case 'loads':
      loadModeOverride = null;
      return editPhysical({
        load_faces: [],
        additional_loads: physical.additional_loads.map((load) => ({ ...load, faces: [] })),
        prescribed_displacements: [],
        interference_fits: [],
      });
    case 'solver':
      return editPhysical({ mesh_refinement: null, instance_target_mm: {} });
  }
}

function setupTaskChanged(draft) {
  return Boolean(setupTask && draft && (
    draft.physical !== setupTask.baseline.physical ||
    draft.materialAppearance !== setupTask.baseline.materialAppearance ||
    draft.connectionOrganization !== setupTask.baseline.connectionOrganization
  ));
}

function beginSetupTask(kind, guided = false) {
  const s = state();
  if (setupTask || s.mode !== 'setup' || !s.model || !s.draft?.physical || !setupTasks[kind]) return;
  const { physical, materialAppearance, connectionOrganization } = s.draft;
  setupTask = {
    kind,
    guided,
    baseline: { physical, materialAppearance, connectionOrganization },
    visibilityOverrides: new Set(),
    scopedBodyIds: new Set(),
  };
  setupView = setupTasks[kind].view;
  $(setupView).open = true;
  if (kind === 'geometry') {
    orientationHoverPreview = null;
    void loadOrientationElements(s.geometry?.model_id);
    if (guided && !physical.part_orientation && viewer) {
      const center = boundsCenter(s.model?.bounds);
      const placement = center && placeOrientation({
        source_center_mm: center,
        rotation: IDENTITY_ROTATION,
        primary: null,
        secondary: null,
        turn_over_180: false,
      }, true);
      if (placement) {
        store.set({ draft: { ...s.draft, physical: applyPartOrientation(physical, placement) } });
      }
    }
  }
  if (kind === 'print' && !s.model.assembly) {
    if (!physical.layer_orientation && layerModelPreset(physical.material)) {
      layerPickActive = true;
      store.set({ draft: { ...s.draft, physical: setLayerAwareState(physical, true) } });
    } else if (physical.layer_orientation) {
      layerPickActive = true;
    }
  }
  if (kind === 'supports') {
    if (physical.screw_mount) {
      setupTask.mountScrew = 0;
      setupTask.mountPick = !physical.screw_mount.backing_faces?.length
        ? 'backing_faces'
        : (!physical.screw_mount.screws?.[0]?.bore_faces?.length ? 'bore_faces' : 'seat_faces');
      setupTask.activeSupportTarget = setupTask.mountPick === 'backing_faces'
        ? 'mount:backing_faces'
        : `mount:screw:0:${setupTask.mountPick}`;
    } else {
      setupTask.activeSupportTarget = null;
    }
  }
  if (kind === 'loads' && s.draft.physical.offset_load && !s.draft.physical.offset_load.axis) offsetStep = 'bore';
  setupDrawerBody.scrollTop = 0;
  actions.render();
  setupTaskHeader.focus();
  syncMaterialAppearance();
  refreshViewerSelections();
  syncOrientationWorkflow();
  syncLayerFrame();
  syncLoadGuides();
  scheduleViewerResize();
}

function finishSetupTask(confirmed) {
  if (!setupTask) return;
  const { baseline, kind, guided } = setupTask;
  const { draft, model } = state();
  const changed = setupTaskChanged(draft);
  setupTask = null;
  setupView = 'setupLedger';
  const physical = confirmed ? draft.physical : baseline.physical;
  if (kind === 'connections') (connectionsWindow.resetSession ?? connectionsWindow.resetSessionState)?.call(connectionsWindow);
  for (const win of secondaryLayerWindows) win.resetSession?.();
  setupRadial.close();
  orientationHoverPreview = null;
  supersedeBoreRequest();
  resetSetupGuidance(physical);
  if (changed) {
    // Strategy A for connections: edits saved live to the server draft during the session,
    // so Cancel restores the baseline and saves that rollback back to the server.
    const needsSave = confirmed || kind === 'connections';
    if (needsSave) ++editRevision;
    store.set({
      draft: confirmed ? draft : { ...draft, ...baseline },
      ...(needsSave ? { draftSave: { status: 'dirty', message: '' } } : {}),
    });
    if (needsSave) scheduleSave();
  } else {
    actions.render();
    if (confirmed && kind === 'connections' && state().draftSave.status === 'dirty') scheduleSave();
  }
  syncMaterialAppearance();
  refreshViewerSelections();
  syncOrientationWorkflow();
  syncLayerFrame();
  syncLoadGuides();
  if (confirmed && guided) {
    const steps = setupSteps(model, physical);
    const next = steps[steps.indexOf(kind) + 1];
    if (next) return beginSetupTask(next, true);
  }
  $('setupLedger').querySelector(`[data-edit-task="${kind}"]`)?.focus();
  scheduleViewerResize();
}

function confirmSetupTask() {
  if (!setupTask) return;
  const { kind, guided } = setupTask;
  const { draft, model } = state();
  const physical = draft.physical;
  let issue = setupTaskIssue(kind, model, physical, { guided, loadMode: activeLoadMode(physical) });
  if (kind === 'loads' && physical.offset_load) {
    issue ||= offsetStageIssue(physical, 'tail', model.faces) || armAssemblyIssue(physical);
  }
  if (kind === 'supports' && mountingStep === 'holes')
    issue ||= 'Confirm the mounting holes and check backing or keying before finishing.';
  if (issue) return toast(issue, 'error');
  finishSetupTask(true);
}

function syncSetupNavigation(mode) {
  const s = state();
  const open = mode === 'setup';
  const availableTasks = new Set(setupSteps(s.model, s.draft?.physical));
  previousSetupWindow.setContext({ mode, task: setupTask?.kind ?? null });
  $('leftDrawer').classList.toggle('open', open);
  $('leftDrawer').classList.toggle('setup-task-focused', Boolean(setupTask));
  $('setupLedger').hidden = setupView !== 'setupLedger';
  $('setupAnnotations').hidden = setupView !== 'setupAnnotations';
  setupDrawerBody.hidden = setupView === 'setupLedger' || setupView === 'setupAnnotations';
  $('setupViewTitle').textContent = setupTask
    ? setupTaskTitle(setupTask.kind, s.model)
    : (setupView === 'setupAnnotations' ? 'Annotations' : 'Setup ledger');
  for (const card of setupCards) {
    const view = card.dataset.setupView || card.id;
    card.hidden = view !== setupView || card.dataset.panelHidden === 'true';
  }
  const canAnnotate = setupAnnotationsReady(s);
  if (setupView === 'setupAnnotations' && !canAnnotate) {
    setupView = 'setupLedger';
    $('setupLedger').hidden = false;
    $('setupAnnotations').hidden = true;
    $('setupViewTitle').textContent = setupTask ? setupTaskTitle(setupTask.kind, s.model) : 'Setup ledger';
  }
  for (const control of setupViewControls) {
    const task = control.dataset.setupTask;
    const view = control.dataset.setupView;
    control.hidden = Boolean(task && !availableTasks.has(task));
    const selected = open && !control.hidden && (
      setupTask
        ? task === setupTask.kind
        : setupView === 'setupLedger'
          ? (!task && view === 'setupLedger')
          : setupView === 'setupAnnotations'
            ? (!task && view === 'setupAnnotations')
            : task === 'geometry' && setupView === 'setupGeometry'
    );
    control.disabled = Boolean(setupTask)
      || Boolean(view === 'setupAnnotations' && !canAnnotate)
      || Boolean(task && !s.model && !(task === 'geometry' && !s.draft));
    control.classList.toggle('active', selected);
    control.setAttribute('aria-expanded', String(selected));
  }
  if (mode === 'setup') syncStudyAnnotationsViews();
}

for (const control of setupViewControls) {
  control.addEventListener('click', () => {
    const view = control.dataset.setupView;
    const task = control.dataset.setupTask;
    if (task && state().model) return beginSetupTask(task);
    if (view === 'setupGeometry' && !state().draft) {
      setupView = view;
      $(view).open = true;
    } else if (view === 'setupLedger' || view === 'setupAnnotations') {
      setupView = view;
    }
    setupDrawerBody.scrollTop = 0;
    syncSetupNavigation(state().mode);
    renderOverlayLegend({ ...state().appearance, ...pendingAppearancePreview });
    scheduleViewerResize();
  });
}

function syncDrawerNavigation(mode) {
  syncSetupNavigation(mode);
  const s = state();
  const run = s.run;
  const hasBodies = Boolean(run?.summary?.assembly?.instances?.length || run?.summary?.screw_mount);
  const hasConnections = Boolean(run?.summary?.assembly?.connections?.length) || hasClampContactResults(run?.summary?.screw_mount);
  const hasScope = !$('resultScope').hidden;

  // Auto-choose the default drawer when a new run's summary arrives: Summary
  // for every run (the Connections drawer carries the per-pair detail).
  const runId = run?.receipt?.id ?? null;
  if (mode === 'results' && runId && runId !== lastResultDrawerRunId && run?.summary) {
    lastResultDrawerRunId = runId;
    if (!hasScope && resultsDrawerView !== resultSetupDrawer) {
      resultsDrawerView = resultSummaryDrawer;
    }
  }

  const available = {
    resultSummaryDrawer: true,
    resultBodiesDrawer: hasBodies,
    resultConnectionsDrawer: hasConnections,
    resultFieldViewDrawer: true,
    resultProbesDrawer: true,
    resultAnnotationsDrawer: true,
    resultAppearanceDrawer: true,
    resultChecksDrawer: true,
    resultNotesDrawer: true,
    resultSetupDrawer: Boolean(run?.receipt?.physical),
    resultReceiptDrawer: true,
    resultScopeDrawer: hasScope,
  };

  if (mode === 'results' && !available[resultsDrawerView.id]) {
    resultsDrawerView = resultSummaryDrawer;
  }
  if (mode !== 'results' || resultsDrawerView !== resultConnectionsDrawerEl) {
    hideResultInspector('connections');
    if (mode === 'results') resultConnectionsPanel.clearHighlight();
  } else if (run?.receipt?.id) {
    // A one-time factual cue per run: opening Connections dismisses the dot
    // for the rest of that run, even after switching drawers again.
    flaggedConnectionsSeenRunId = run.receipt.id;
    connectionsBadge.hidden = true;
  }

  const meta = RESULT_DRAWER_META[resultsDrawerView.id] ?? RESULT_DRAWER_META.resultSummaryDrawer;
  $('resultDrawerTitle').textContent = meta.title;
  $('resultDrawerSubtitle').textContent = meta.subtitle;
  for (const [id, entry] of Object.entries(RESULT_DRAWER_META)) {
    entry.el.hidden = entry.el !== resultsDrawerView;
  }

  for (const control of drawerControls) {
    const id = control.dataset.drawerToggle;
    const open = mode === 'results' && !collapsedDrawers.has(id);
    $(id).classList.toggle('open', open);
    control.setAttribute('aria-expanded', String(open));
  }
  const rightOpen = $('rightDrawer').classList.contains('open');
  if (rightOpen && resultsDrawerView === resultSetupDrawer) renderResultSetupLedger(s);
  if (lastRenderedResultDrawerId !== resultsDrawerView.id) {
    resultsPanel.render({ ...s, connectionConditionActive: resultConnectionsPanel.isConditionActive() });
    lastRenderedResultDrawerId = resultsDrawerView.id;
  }
  renderOverlayLegend({ ...s.appearance, ...pendingAppearancePreview });
  if (mode === 'results' && run?.exterior && !run.fieldLoading &&
    viewer && viewerGeometryKey === resultGeometryKey(run))
    applyResultSurfaceStyle(run);
  for (const control of resultDrawerButtons) {
    const targetId = control.dataset.resultDrawer;
    control.hidden = !available[targetId];
    const active = !control.hidden && resultsDrawerView.id === targetId && rightOpen;
    control.classList.toggle('active', active);
    control.setAttribute('aria-expanded', String(active));
  }
  if (mode === 'results') rememberLastLocation(state());
}

for (const control of drawerControls) {
  control.addEventListener('click', () => {
    const id = control.dataset.drawerToggle;
    if (!collapsedDrawers.delete(id)) collapsedDrawers.add(id);
    syncDrawerNavigation(state().mode);
    scheduleViewerResize();
  });
}
for (const control of resultDrawerButtons) {
  const targetId = control.dataset.resultDrawer;
  control.setAttribute('aria-controls', targetId);
  control.addEventListener('click', () => {
    const drawer = RESULT_DRAWER_META[targetId]?.el;
    if (!drawer) return;
    if (resultsDrawerView === drawer && !collapsedDrawers.has('rightDrawer')) {
      collapsedDrawers.add('rightDrawer');
    } else {
      resultsDrawerView = drawer;
      collapsedDrawers.delete('rightDrawer');
    }
    if (drawer === resultConnectionsDrawerEl && !collapsedDrawers.has('rightDrawer'))
      resultConnectionsPanel.render(state());
    syncDrawerNavigation(state().mode);
    scheduleViewerResize();
  });
}
const fullscreenButton = $('fullscreenButton');
function hasScreensaverResult(s) {
  const run = s.run;
  const surface = run?.setupModel ?? run?.exterior;
  return s.mode === 'results' && s.viewerReady && surface?.points?.length > 0
    && !run.fieldLoading && !run.error;
}

fullscreenButton.addEventListener('click', async (event) => {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (event.ctrlKey && hasScreensaverResult(state())) {
      await viewportHost.requestFullscreen();
      if (document.fullscreenElement === viewportHost && !viewer?.startScreensaver())
        await document.exitFullscreen();
    } else {
      await workspaceRoot.closest('.app').requestFullscreen();
    }
  } catch (error) {
    toast(`Could not change fullscreen mode: ${error.message}`, 'error');
  }
});
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement !== viewportHost) viewer?.stopScreensaver();
  const fsActive = Boolean(document.fullscreenElement);
  const iconEl = fullscreenButton.querySelector('.pc-icon');
  if (iconEl) iconEl.style.setProperty('--icon', `url('/icons/${fsActive ? 'minimize-2' : 'maximize-2'}.svg')`);
  fullscreenButton.setAttribute('aria-label', fsActive ? 'Exit fullscreen' : 'Fullscreen');
  fullscreenButton.title = fsActive
    ? 'Exit fullscreen'
    : hasScreensaverResult(state())
      ? 'Fullscreen · Ctrl + click for screensaver (Esc or click to exit)'
      : 'Fullscreen';
  fullscreenButton.setAttribute('aria-pressed', String(fsActive));
  scheduleViewerResize();
});
async function exitScreensaver(event) {
  if (document.fullscreenElement !== viewportHost) return;
  event.preventDefault();
  event.stopPropagation();
  try {
    await document.exitFullscreen();
  } catch (error) {
    toast(`Could not exit the screensaver: ${error.message}`, 'error');
  }
}
viewportHost.addEventListener('click', exitScreensaver, { capture: true });
viewportHost.addEventListener('wheel', exitScreensaver, { capture: true, passive: false });
document.addEventListener('wheel', stepNumberWithWheel, { passive: false });
document.addEventListener('click', glossary.handleEvent);
document.addEventListener('click', (e) => cheatsheetPopover.handleEvent(e));
// '?' pulls up the reference cards from anywhere except text entry and modal
// dialogs (a modal makes the rest of the page inert, so the card could not be used).
document.addEventListener('keydown', (event) => {
  if (event.key !== '?' || event.ctrlKey || event.metaKey || event.altKey) return;
  const target = event.target;
  if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
  if (document.querySelector('dialog:modal')) return;
  event.preventDefault();
  cheatsheetPopover.toggleLast();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (document.fullscreenElement === viewportHost) {
    void exitScreensaver(event);
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  if (document.querySelector('[popover]:not([popover="manual"]):popover-open')) return;
  if (appearance.close(true)) return;
  if (!setupEditorRoot.hidden) {
    const hadFocus = setupEditorRoot.contains(document.activeElement);
    const activeWin = activeLayerWindow();
    if (typeof activeWin?.closeEditor === 'function') {
      activeWin.closeEditor();
    } else {
      setupEditorRoot
        .querySelector('.mat-editor-head-actions button[aria-label^="Close"], .mat-editor-head-actions .conn-icon-btn')
        ?.click();
    }
    if (hadFocus && !setupLayerRoot.hidden) {
      const fallback = setupLayerRoot.querySelector('.conn-row[aria-selected="true"], button, input');
      if (fallback instanceof HTMLElement) fallback.focus();
    }
  }
});
modeSetup.addEventListener('click', async () => {
  if (state().mode === 'setup') return;
  // Wait for the selected run's draft, while result fields can finish separately.
  while (pendingRunSetup) await pendingRunSetup.preparation;
  const { screen, mode, study, draft, geometry, geometryPolling } = state();
  if (screen !== 'study' || mode === 'setup') return;
  if (!draft || (draft.study_id && draft.study_id !== study.id)) {
    await openStudy(draft?.study_id ?? study.id, draft?.id);
    return;
  }
  store.set({ mode: 'setup' });
  viewer?.setConnectionOverlay?.(null);
  syncLayerFrame();
  syncLoadGuides();
  resultConnectionsPanel.clearHighlight();
  if (geometry?.state === 'complete' && geometry.model_id)
    void loadModelPreview(geometry.model_id);
  else if (!geometryPolling) void loadStudyGeometry();
});

modeResults.addEventListener('click', () => {
  const { mode, run, study } = state();
  if (mode === 'results') return;
  const runId = preferredResultsRunId();
  if (!runId) return;
  if (!run?.receipt) {
    void openRun(runId, { studyId: study.id });
    return;
  }
  orientationWindow.resetSession();
  orientationHoverPreview = null;
  if (setupTask) finishSetupTask(false);
  ++previewGeneration;
  store.set({ mode: 'results' });
  syncLayerFrame();
  syncLoadGuides();
  if (run.exterior || run.setupModel) applyResultToViewer(run);
  else if (viewer)
    viewer.setAppearance({ model: false, outlines: false, mesh: false, markers: false, grid: false, layers: false });
});

modeCompare.addEventListener('click', () => {
  const s = state();
  if (s.screen !== 'study' || s.mode === 'compare') return;
  if (completedStudyRuns(s).length < 2) return;
  orientationWindow.resetSession();
  orientationHoverPreview = null;
  if (setupTask) finishSetupTask(false);
  ++previewGeneration;
  store.set({ mode: 'compare' });
  compareController.open({
    currentRunId: s.run?.receipt?.id ?? null,
    preferredFieldId: s.run?.fieldId ?? null,
  });
});

let draftPickerGeneration = 0;
studyViewSelect.addEventListener('change', async () => {
  const id = studyViewSelect.value;
  const { mode, study, draft } = state();
  if (!id || !study) return;
  if (mode === 'results') {
    void openRun(id, { studyId: study.id });
    return;
  }
  if (id === draft?.id) return;
  if (setupTaskChanged(draft)) {
    toast('Confirm or cancel the current edit before switching setups.', 'error');
    renderSavedViewPicker(state());
    return;
  }
  if (setupTask) finishSetupTask(false);
  const selection = ++draftPickerGeneration;
  const navigation = runGeneration;
  if (!(await saveBeforeLeaving()) || selection !== draftPickerGeneration || navigation !== runGeneration) {
    renderSavedViewPicker(state());
    return;
  }
  await openStudy(study.id, id);
});
async function saveBeforeLeaving() {
  if (state().draft?.physical && state().draftSave.status !== 'saved' && !(await saveDraftNow())) {
    toast('The draft was not saved. Resolve the save issue before leaving this study.', 'error');
    return false;
  }
  return true;
}

async function returnHome() {
  if (!(await saveBeforeLeaving())) return;
  clearLastLocation();
  // A real home navigation also discards pending viewer/import requests.
  window.location.assign('/');
}

const artifactNames = {
  studies: { label: 'study', limit: 120 },
  geometries: { label: 'geometry revision', limit: 200 },
  drafts: { label: 'draft', limit: 160 },
  runs: { label: 'run', limit: 120 },
};

function renameArtifact({ kind, id, name }) {
  const { label, limit } = artifactNames[kind];
  return editName({
    title: `Rename ${label}`,
    label: `${label[0].toUpperCase()}${label.slice(1)} name`,
    value: name ?? '',
    maxLength: limit,
    submitLabel: 'Save name',
    save: async (nextName) => {
      const saved = await api.renameArtifact({ kind, id }, nextName);
      ++pollGeneration;
      store.set(({ study, draft, geometry, run, trackedRun }) => ({
        study: kind === 'studies' && study?.id === id ? { ...study, name: saved.name } : study,
        draft: kind === 'drafts' && draft?.id === id ? { ...draft, name: saved.name } : draft,
        geometry: kind === 'geometries' && geometry?.id === id ? { ...geometry, name: saved.name } : geometry,
        run: kind === 'runs' && run?.receipt?.id === id
          ? { ...run, receipt: { ...run.receipt, name: saved.name } } : run,
        trackedRun: kind === 'runs' && trackedRun?.id === id
          ? { ...trackedRun, name: saved.name } : trackedRun,
      }));
      await refreshWorkspace();
      return { name: saved.name, state: state() };
    },
  });
}

async function operateRecords(request) {
  if (request.preview) return api.operateArtifacts(request);
  if (state().submitBusy || state().copyBusy) throw Error('Wait for the current workspace action to finish.');
  if (request.action !== 'reference' && !(await saveBeforeLeaving())) throw Error('Resolve the draft save before organizing these records.');
  const singleDeletion = request.action === 'delete' && request.artifacts.length === 1 &&
    (request.artifacts[0].kind === 'studies' || !state().workspace.artifactOrganization);
  const result = singleDeletion ? await api.deleteArtifact(request.artifacts[0]) : await api.operateArtifacts(request);
  ++pollGeneration;
  if (request.action === 'delete') return finishArtifactDeletion(result);
  await refreshWorkspace();
  if (request.action === 'move') {
    const { study, mode, draft, run, workspace } = state();
    const destination = workspace.studies.find(({ id }) => id === result.study_id);
    const movedRun = result.moved.runs.includes(run?.receipt?.id);
    const movedDraft = result.moved.drafts.includes(draft?.id);
    const follow = destination && (mode === 'results' ? movedRun && study?.id === run.receipt.study_id : movedDraft);
    let nextRun = run;
    if (movedRun) nextRun = { ...run, receipt: { ...run.receipt, study_id: result.study_id } };
    else if (follow && run && !destination.runs.some(({ id }) => id === run.receipt?.id)) nextRun = null;
    store.set({
      study: follow ? destination : study,
      draft: movedDraft ? { ...draft, study_id: result.study_id } : draft,
      run: nextRun,
    });
  }
  return { ...result, state: state() };
}

async function finishArtifactDeletion(result) {
  const { deleted, cleanup_pending } = result;
  const current = state();
  const removed = (kind, id) => deleted[kind]?.includes(id);
  const deletesCurrentStudy = removed('studies', current.study?.id);
  const deletesCurrentDraft = removed('drafts', current.draft?.id);
  const deletesCurrentRun = removed('runs', current.run?.receipt?.id);
  const deletesCurrentGeometry = removed('geometries', current.geometry?.id);
  const trackedRun = removed('runs', current.trackedRun?.id) ? null : current.trackedRun;
  if (deletesCurrentStudy || deletesCurrentDraft) {
    clearTimeout(saveTimer);
    ++saveSequence;
  }
  if ((deletesCurrentStudy || deletesCurrentRun || deletesCurrentGeometry) && viewer) {
    viewer.dispose();
    viewer = null;
    viewerLoading = null;
    viewerGeometryKey = null;
    store.set({ viewerReady: false });
  }
  if (deletesCurrentStudy) {
    ++studyGeneration;
    ++runGeneration;
    ++previewGeneration;
    ++orientationElementsGeneration;
    fieldAbort?.abort();
    supersedeBoreRequest();
    resetSetupGuidance(null);
    store.set({
      screen: 'launch', mode: 'setup', study: null, draft: null, run: null,
      geometry: null, geometryPolling: false, model: null, modelLoadError: null,
      draftSave: { status: 'idle', message: '' },
      trackedRun,
    });
  } else if (trackedRun !== current.trackedRun) store.set({ trackedRun });

  await refreshWorkspace();
  const refreshed = state().workspace.studies.find(({ id }) => id === current.study?.id);
  if (refreshed && (deletesCurrentDraft || deletesCurrentRun || deletesCurrentGeometry ||
    (current.mode === 'results' && current.run?.receipt && !refreshed.runs.some(({ id }) => id === current.run.receipt.id)))) {
    const draftId = refreshed.drafts.find(({ id }) => id === current.draft?.id)?.id;
    await openStudy(refreshed.id, draftId);
  }
  const destination = readLastLocation();
  if (removed('studies', destination?.studyId) || removed('drafts', destination?.draftId)
    || removed('runs', destination?.runId)) clearLastLocation();
  return { ...result, state: state(), cleanupPending: cleanup_pending };
}

const artifacts = createArtifactsBrowser(
  $('artifactsDialog'), $('artifactsBody'), $('artifactsStatus'),
  async ({ studyId, draftId, runId, geometryId }) => {
    if (geometryId) return startStudySetup(studyId, { geometryId });
    if (runId) return openRun(runId, { studyId });
    if (!(await saveBeforeLeaving())) return false;
    return openStudy(studyId, draftId);
  },
  (artifact) => operateRecords({ action: 'delete', artifacts: [artifact] }),
  renameArtifact,
  operateRecords,
);
function openArtifacts(onlyCurrent) {
  artifacts.open(state(), onlyCurrent);
  void refreshWorkspace();
}
studyButton.addEventListener('click', () => openArtifacts(true));
$('artifactsButton').addEventListener('click', () => openArtifacts(false));
actions.openArtifacts = () => openArtifacts(false);

function exportPaletteStops(paletteRef) {
  try {
    return paletteStops(paletteRef).map((s) => ({
      stop: s.position,
      color: `#${s.color.getHexString()}`,
    }));
  } catch {
    return [];
  }
}

function formatExaggerationLabel(value) {
  const n = Number(value) || 0;
  return n === 0 ? 'Undeformed (0×)' : `${n}×`;
}

function buildExportMeta(s, prefs) {
  const isCompare = s.mode === 'compare';
  const activeRun = isCompare ? compareController.legendRunState() : s.run;
  const fields = activeRun?.fields ?? [];
  const field = fields.find((f) => f.id === activeRun?.fieldId) ?? fields[0] ?? null;
  const scaleRange = activeRun ? displayedFieldRange(activeRun, isCompare ? 'global' : (s.resultScaleMode ?? 'global')) : null;
  const stops = exportPaletteStops(s.palette);
  const scaleMin = Array.isArray(scaleRange) ? scaleRange[0] : scaleRange?.min;
  const scaleMax = Array.isArray(scaleRange) ? scaleRange[1] : scaleRange?.max;
  const scale = field && scaleRange && Number.isFinite(scaleMin) && Number.isFinite(scaleMax) && stops.length >= 2
    ? {
      label: field.label || field.id,
      unit: field.unit || '',
      min: scaleMin,
      max: scaleMax,
      paletteStops: stops,
      clamped: Boolean(activeRun?.rangeOverrides?.[field.id]),
      align: prefs.blockAligns?.['__scale__'] || 'left',
    }
    : null;

  const receipt = activeRun?.receipt;
  const assignments = receipt?.physical?.assembly_assignments;
  const materialName = receipt?.physical?.material?.name ||
    (assignments && typeof assignments === 'object'
      ? [...new Set(Object.values(assignments).map((a) => a?.material?.name).filter(Boolean))].join(', ')
      : '');
  const runName = (r) => r?.receipt?.name || (r?.receipt?.id ? `Run ${r.receipt.id.slice(0, 7)}` : '');
  const compareRuns = isCompare ? compareController.getRuns() : [];
  const paneDisplayName = (r, idx) => {
    const custom = prefs.paneNames?.[idx];
    if (typeof custom === 'string' && custom.trim()) return custom.trim();
    return runName(r);
  };
  const runLabel = isCompare
    ? compareRuns.map((r, idx) => paneDisplayName(r, idx)).filter(Boolean).join(' vs. ')
    : runName(s.run);
  const overlayPrefs = {
    ...s.appearance,
    result_legend: Boolean(prefs.showOverlayLegend),
    load_arrows: Boolean(prefs.showLoadArrows),
    reaction_arrows: Boolean(prefs.showReactionArrows),
    rigid_walls: Boolean(prefs.showRigidWalls),
    rigid_wall_reaction_arrow: Boolean(prefs.showReactionArrows),
    rigid_wall_normal_arrow: Boolean(prefs.showRigidWalls),
    rigid_wall_contact_marker: Boolean(prefs.showRigidWalls),
    markers: Boolean(prefs.showMarkers),
    movement_marker: Boolean(prefs.showMarkers),
    stress_marker: Boolean(prefs.showMarkers),
    layer_marker: Boolean(prefs.showMarkers),
    result_probes: Boolean(prefs.showProbes),
  };
  // Build legend from compositor prefs (not live viewer's resultsOverlayHidden)
  // so every arrow/marker/probe enabled in the compositor appears in the legend.
  const overlayEntries = isCompare
    ? compareController.overlayLegend(overlayPrefs, null)
    : (viewer ? viewer.overlayLegend(overlayPrefs, null) : []);
  const filteredOverlays = overlayEntries.filter((entry) => {
    if (!prefs.showLoadArrows && entry.key === 'load_arrows') return false;
    if (!prefs.showReactionArrows && (entry.key === 'reaction_arrows' || entry.key === 'rigid_wall_reaction_arrow')) return false;
    if (!prefs.showRigidWalls && (entry.key === 'rigid_walls' || entry.key === 'rigid_wall_normal_arrow' || entry.key === 'rigid_wall_contact_marker')) return false;
    if (!prefs.showMarkers && (entry.key === 'movement_marker' || entry.key === 'stress_marker' || entry.key === 'layer_marker')) return false;
    if (!prefs.showProbes && (entry.key === 'result-point-probes' || entry.key === 'compare-baseline-probes' || entry.key === 'compare-variant-probes')) return false;
    return true;
  }).map((entry) => {
    if (prefs.showProbes && (entry.key === 'compare-baseline-probes' || entry.key === 'compare-variant-probes')) {
      return { ...entry, visible: true };
    }
    return entry;
  });
  const connectionEntry = !isCompare && prefs.showOverlayLegend && prefs.showConnectionOverlay
    ? resultConnectionsPanel.overlayLegendEntry?.() ?? null
    : null;
  const resultProbeEntry = !isCompare && prefs.showOverlayLegend && prefs.showProbes
    && resultProbes.getVisibleProbes().some((probe) => probe.kind === 'point')
    ? { key: 'result-point-probes', label: 'Probes', symbol: 'probe', color: '#f59e0b', visible: true }
    : null;
  const hasLayerFramesInMeta = (isCompare ? compareRuns : (activeRun ? [activeRun] : [])).some((r) => {
    const physical = r?.receipt?.physical;
    if (physical?.layer_orientation?.build_direction) return true;
    const assignments = physical?.assembly_assignments;
    return Boolean(
      assignments && typeof assignments === 'object' &&
      Object.values(assignments).some((a) => Boolean(a?.layer_orientation?.build_direction)),
    );
  });
  const layerFrameEntry = prefs.showOverlayLegend && prefs.showLayerFrames && hasLayerFramesInMeta
    ? { key: 'layer_frames', label: 'Print direction', symbol: 'arrow', color: s.appearance?.layer_arrow_color || '#a855f7', visible: true }
    : null;
  const colorOverrides = prefs.layerColors && typeof prefs.layerColors === 'object' ? prefs.layerColors : null;
  const mergedOverlays = [
    ...filteredOverlays,
    ...(layerFrameEntry && !filteredOverlays.some((e) => e.key === 'layer_frames') ? [layerFrameEntry] : []),
    ...(connectionEntry ? [connectionEntry] : []),
    ...(resultProbeEntry && !filteredOverlays.some((e) => e.key === 'result-point-probes') ? [resultProbeEntry] : []),
  ].map((entry) => {
    if (!colorOverrides) return entry;
    const overrideKey = entry.key === 'result-point-probes' || entry.key === 'compare-baseline-probes' || entry.key === 'compare-variant-probes'
      ? 'probes'
      : entry.key === 'movement_marker' || entry.key === 'stress_marker' || entry.key === 'layer_marker'
        ? (colorOverrides[entry.key] ? entry.key : 'markers')
        : entry.key === 'rigid_wall_reaction_arrow'
          ? 'reaction_arrows'
          : entry.key === 'rigid_wall_normal_arrow' || entry.key === 'rigid_wall_contact_marker'
            ? 'rigid_walls'
            : entry.key;
    const hex = colorOverrides[overrideKey];
    return typeof hex === 'string' && hex ? { ...entry, color: hex } : entry;
  });

  const hiddenBlocks = new Set(Array.isArray(prefs.hiddenBlocks) ? prefs.hiddenBlocks : []);
  const getAlign = (id, fallback) => {
    const v = prefs.blockAligns?.[id];
    return v === 'left' || v === 'center' || v === 'right' || v === 'inline' ? v : fallback;
  };
  const blocks = [];
  if (s.exaggeration != null && !hiddenBlocks.has('block:deformation')) {
    blocks.push({ id: 'block:deformation', label: 'Deformation', value: formatExaggerationLabel(s.exaggeration), align: getAlign('block:deformation', 'right') });
  }
  if (materialName && !hiddenBlocks.has('block:material')) {
    blocks.push({ id: 'block:material', label: 'Material', value: materialName, align: getAlign('block:material', 'right') });
  }
  if (runLabel && !hiddenBlocks.has('block:run')) {
    blocks.push({ id: 'block:run', label: isCompare ? 'Runs' : 'Run', value: runLabel, align: getAlign('block:run', 'right') });
  }
  for (const note of prefs.customNotes ?? []) {
    if (note?.id && note?.value && !hiddenBlocks.has(note.id)) {
      blocks.push({ id: note.id, label: note.label || 'Note', value: note.value, isNote: true, align: getAlign(note.id, 'left') });
    }
  }
  return {
    title: prefs.customTitle || (isCompare ? `${s.study?.name || 'Study'} — Compare` : (runLabel || s.study?.name || 'Result')),
    subtitle: String(prefs.customSubtitle ?? '').trim(),
    studyName: s.study?.name || '',
    runLabel,
    material: materialName,
    analysisSummary: receipt?.physical?.analysis_type || '',
    deformationLabel: formatExaggerationLabel(s.exaggeration),
    compareSummary: '',
    // Future Summary-drawer detail blocks can be attached here without changing
    // the exporter callback contract.
    blocks,
    blockPositions: prefs.blockPositions ?? null,
    extraSections: [],
    scale,
    scalePos: prefs.scalePos ?? null,
    overlayLegendPos: prefs.overlayLegendPos ?? null,
    overlayLegendAlign: prefs.blockAligns?.['__overlay_legend__'] || 'left',
    overlayEntries: mergedOverlays,
    layerColors: prefs.layerColors ?? null,
    layerScales: prefs.layerScales ?? null,
  };
}

let exportPreviewCache = null;

function renderComposedExport({
  prefs,
  targetWidth,
  targetHeight,
  layoutWidth = targetWidth,
  layoutHeight = targetHeight,
  reuseSnapshots = false,
}) {
  const s = state();
  const isCompare = s.mode === 'compare';
  const activeRun = isCompare ? compareController.legendRunState() : s.run;
  const compareRuns = isCompare ? compareController.getRuns() : [];
  const preset = VIEW_PRESETS.find((p) => p.id === prefs.viewPreset) || VIEW_PRESETS[0];
  const viewCells = preset.cells || [{ label: '', direction: null }];
  const meta = buildExportMeta(s, prefs);
  const hasHeader = Boolean(prefs.showTitle && (meta.title || meta.studyName));
  const hasFooter = Boolean((prefs.showMaterial && meta.material) || (prefs.showRunInfo && (meta.runLabel || meta.deformationLabel)));
  const paneCount = isCompare ? Math.max(1, compareController.captureViews({}).length) : 1;

  const layout = computeMultiViewLayout({
    width: layoutWidth,
    height: layoutHeight,
    viewCount: viewCells.length,
    paneCount,
    compareLayout: prefs.compareLayout,
    hasHeader,
    hasFooter,
    margins: prefs.margins ?? null,
  });
  const sx = targetWidth / Math.max(1, layoutWidth);
  const sy = targetHeight / Math.max(1, layoutHeight);
  const captureSizeForCell = (cell) => ({
    w: Math.max(1, Math.round((cell?.w || layoutWidth) * sx)),
    h: Math.max(1, Math.round((cell?.h || layoutHeight) * sy)),
  });

  const baseCaptureOpts = {
    background: prefs.background,
    autoFrame: Boolean(prefs.autoFrame),
    padding: Math.max(0, Math.min(0.45, (Number(prefs.padding) || 0) / 100)),
    showModel: prefs.showModel !== false,
    showAnnotations: Boolean(prefs.showAnnotations),
    showProbes: Boolean(prefs.showProbes),
    showProbeLabels: Boolean(prefs.showProbes),
    showLoadArrows: Boolean(prefs.showLoadArrows),
    showReactionArrows: Boolean(prefs.showReactionArrows),
    showRigidWalls: Boolean(prefs.showRigidWalls),
    showRigidWallContact: Boolean(prefs.showRigidWalls),
    showMarkers: Boolean(prefs.showMarkers),
    showGrid: Boolean(prefs.showGrid),
    showOutlines: Boolean(prefs.showOutlines),
    showMesh: Boolean(prefs.showMesh),
    showSetupOutlines: Boolean(prefs.showSetupOutlines),
    showLayerFrames: Boolean(prefs.showLayerFrames),
    showConnectionOverlay: Boolean(prefs.showConnectionOverlay),
    showReferenceGuides: Boolean(prefs.showReferenceGuides),
    layerColors: prefs.layerColors && Object.keys(prefs.layerColors).length ? prefs.layerColors : null,
    layerScales: prefs.layerScales && typeof prefs.layerScales === 'object' ? prefs.layerScales : {},
  };

  const viewKey = (pIdx, vIdx) => `${pIdx}:${vIdx}`;
  const viewHiddenList = (pIdx, vIdx) => {
    const arr = prefs.perViewHidden?.[preset.id]?.[viewKey(pIdx, vIdx)] ?? prefs.perViewHidden?.[preset.id]?.[vIdx];
    return Array.isArray(arr) ? arr.filter((id) => id !== '__axes__') : [];
  };
  const viewHiddenIds = (pIdx, vIdx) => {
    const arr = prefs.perViewHidden?.[preset.id]?.[viewKey(pIdx, vIdx)] ?? prefs.perViewHidden?.[preset.id]?.[vIdx];
    return Array.isArray(arr) && arr.length ? new Set(arr) : null;
  };
  const viewLabelOffsets = (pIdx, vIdx) =>
    prefs.labelOffsets?.[preset.id]?.[viewKey(pIdx, vIdx)] ?? prefs.labelOffsets?.[preset.id]?.[vIdx] ?? null;
  const viewZooms = viewCells.map((_, vIdx) => {
    const z = Number(prefs.perViewZoom?.[preset.id]?.[vIdx]);
    return Number.isFinite(z) ? z : 1;
  });
  const allHiddenByPane = [0, 1].map((pIdx) =>
    viewCells.map((_, vIdx) => viewHiddenList(pIdx, vIdx)),
  );

  const cacheKey = JSON.stringify({
    mode: s.mode,
    runId: activeRun?.receipt?.id ?? null,
    fieldId: activeRun?.fieldId ?? null,
    compareRunIds: isCompare ? compareRuns.map((r) => r?.receipt?.id ?? null) : null,
    exaggeration: s.exaggeration,
    palette: s.palette,
    preset: preset.id,
    compareLayout: prefs.compareLayout,
    w: targetWidth,
    h: targetHeight,
    lw: layoutWidth,
    lh: layoutHeight,
    hasHeader,
    opts: baseCaptureOpts,
    zooms: viewZooms,
    margins: prefs.margins ?? null,
    hidden: allHiddenByPane,
  });

  let rawPanes = reuseSnapshots && exportPreviewCache?.key === cacheKey ? exportPreviewCache.panes : null;
  if (!rawPanes) {
    rawPanes = [];
    if (isCompare) {
      const comparePanes = compareController.captureViews(baseCaptureOpts);
      rawPanes = comparePanes.map((pane, idx) => {
        const pIdx = pane.paneIdx ?? idx;
        const paneLayout = layout.panes[idx];
        const views = viewCells.map((vc, vIdx) => {
          const cap = captureSizeForCell(paneLayout?.cells[vIdx]);
          const snap = pane.capture({
            width: cap.w,
            height: cap.h,
            direction: vc.direction,
            autoFrame: Boolean(prefs.autoFrame || vc.direction),
            zoom: viewZooms[vIdx],
            hiddenItemIds: allHiddenByPane[pIdx]?.[vIdx] ?? [],
          });
          return {
            label: vc.label,
            canvas: snap.canvas,
            axisQuaternion: snap.axisQuaternion,
            labels: snap.labels,
            modelBox: snap.modelBox,
            isPreset: snap.isPreset,
          };
        });
        return { paneIdx: pIdx, label: pane.label, subtitle: pane.subtitle, color: pane.color, views };
      });
    } else if (viewer?.captureView) {
      const paneLayout = layout.panes[0];
      const views = viewCells.map((vc, vIdx) => {
        const cap = captureSizeForCell(paneLayout?.cells[vIdx]);
        const snap = viewer.captureView({
          ...baseCaptureOpts,
          width: cap.w,
          height: cap.h,
          direction: vc.direction,
          autoFrame: Boolean(prefs.autoFrame || vc.direction),
          zoom: viewZooms[vIdx],
          hiddenItemIds: allHiddenByPane[0]?.[vIdx] ?? [],
        });
        return {
          label: vc.label,
          canvas: snap.canvas,
          axisQuaternion: snap.axisQuaternion,
          labels: snap.labels,
          modelBox: snap.modelBox,
          isPreset: snap.isPreset,
        };
      });
      rawPanes = [{ paneIdx: 0, label: '', subtitle: '', views }];
    }
    const cacheComplete = isCompare ? rawPanes.length >= 2 : rawPanes.length >= 1;
    if (reuseSnapshots && cacheComplete) {
      exportPreviewCache = { key: cacheKey, panes: rawPanes };
    }
  }

  const withLabelAligns = (labels) => (Array.isArray(labels)
    ? labels.map((l) => {
      const align = l?.id && prefs.blockAligns?.[`label:${l.id}`];
      return align ? { ...l, align } : l;
    })
    : labels);

  const panes = rawPanes.map((pane, idx) => {
    const pIdx = pane.paneIdx ?? idx;
    const paneColorKey = pIdx === 0 ? 'pane:baseline' : 'pane:variant';
    const paneColor = prefs.layerColors?.[paneColorKey] || pane.color;
    const customPaneName = prefs.paneNames?.[pIdx];
    const paneSubtitle = typeof customPaneName === 'string' && customPaneName.trim()
      ? customPaneName.trim()
      : pane.subtitle;
    return {
      paneIdx: pIdx,
      label: pane.label,
      subtitle: paneSubtitle,
      color: paneColor,
      views: pane.views.map((view, vIdx) => {
        const hiddenIds = viewHiddenIds(pIdx, vIdx);
        const primaryAxes = prefs.axesOverrides?.[preset.id]?.[viewKey(pIdx, vIdx)];
        return {
          ...view,
          labels: withLabelAligns(view.labels),
          hiddenItemIds: hiddenIds,
          labelOffsets: viewLabelOffsets(pIdx, vIdx),
          leaderModes: prefs.leaderModes?.[preset.id]?.[viewKey(pIdx, vIdx)] ?? null,
          showAxes: !hiddenIds?.has('__axes__'),
          ...(typeof primaryAxes === 'boolean' ? { primaryAxes } : {}),
        };
      }),
    };
  });

  const canvas = composeExportCanvas({
    width: targetWidth,
    height: targetHeight,
    layoutWidth,
    layoutHeight,
    background: prefs.background,
    mode: isCompare ? 'compare' : 'results',
    compareLayout: prefs.compareLayout,
    margins: prefs.margins ?? null,
    panes,
    options: {
      title: Boolean(prefs.showTitle),
      material: Boolean(prefs.showMaterial),
      runInfo: Boolean(prefs.showRunInfo),
      legend: Boolean(prefs.showLegend),
      overlayLegend: Boolean(prefs.showOverlayLegend),
      axes: Boolean(prefs.showAxes),
      annotations: Boolean(prefs.showAnnotations),
      probes: Boolean(prefs.showProbes),
    },
    meta,
  });

  const baseName = sanitizeExportFilename(meta.title || meta.runLabel || s.study?.name || 'probably-converges');
  return { canvas, width: canvas.width, height: canvas.height, filename: `${baseName}.png` };
}

function exportViewportSize() {
  const host = state().mode === 'compare' ? $('compareStage') : viewportHost;
  return {
    width: Math.max(320, Math.round(host?.clientWidth || 1280)),
    height: Math.max(240, Math.round(host?.clientHeight || 720)),
  };
}

let exportRestoreState = null;

function applyCompositorPalette(paletteId) {
  const choice = state().paletteChoices.find((p) => p.id === paletteId) ?? null;
  if (!choice) return;
  const palette = { id: choice.id, revision: choice.revision };
  store.set({ palette });
  if (state().mode === 'compare') {
    compareController.refreshVisuals();
  } else {
    applyResultFieldStyle();
  }
}

function applyCompositorScaleMode(nextMode) {
  const next = nextMode === 'per-body' ? 'per-body' : 'global';
  store.set({ resultScaleMode: next });
  if (state().mode !== 'compare') applyResultFieldStyle();
}

const exportWindow = createExportWindow({
  renderPreview: async ({ prefs, maxWidth = 960, maxHeight = 540 }) => {
    const viewportSize = exportViewportSize();
    // Fixed preview resolution for the chosen aspect ratio so DOM layout
    // never invalidates the WebGL snapshot cache or triggers resize loops.
    const full = resolveExportDimensions(prefs.resolution, viewportSize, prefs.customWidth, prefs.customHeight);
    const preview = resolvePreviewDimensions(full, 1080, 720);
    return renderComposedExport({
      prefs,
      targetWidth: preview.width,
      targetHeight: preview.height,
      layoutWidth: full.width,
      layoutHeight: full.height,
      reuseSnapshots: true,
    });
  },
  renderExport: async ({ prefs }) => {
    const viewportSize = exportViewportSize();
    const { width, height } = resolveExportDimensions(prefs.resolution, viewportSize, prefs.customWidth, prefs.customHeight);
    return renderComposedExport({ prefs, targetWidth: width, targetHeight: height });
  },
  onSaveTemplates: async (exportTemplates, activeExportTemplateId) => {
    const studyId = state().study?.id;
    if (!studyId) throw new Error('Open a study before saving export templates.');
    const saved = await api.saveStudyExportTemplates(studyId, exportTemplates, activeExportTemplateId);
    const currentStudy = state().study;
    if (currentStudy?.id === studyId) {
      store.set({
        study: {
          ...currentStudy,
          export_templates: saved.export_templates ?? exportTemplates,
          active_export_template_id: saved.active_export_template_id ?? activeExportTemplateId,
        },
      });
    }
  },
  onFieldChange: async (fieldId) => {
    exportPreviewCache = null;
    if (exportRestoreState) exportRestoreState.changedField = true;
    if (state().mode === 'compare') {
      await compareController.setField(fieldId);
    } else {
      await setField(fieldId, { fitCamera: false });
    }
  },
  onPaletteChange: (paletteId) => {
    exportPreviewCache = null;
    if (exportRestoreState) exportRestoreState.changedPalette = true;
    applyCompositorPalette(paletteId);
  },
  onScaleModeChange: (nextMode) => {
    exportPreviewCache = null;
    if (exportRestoreState) exportRestoreState.changedScaleMode = true;
    applyCompositorScaleMode(nextMode);
  },
  onClose: () => {
    const snap = exportRestoreState;
    exportRestoreState = null;
    if (!snap) return;
    if (snap.changedPalette && snap.palette) {
      store.set({ palette: snap.palette });
      if (state().mode === 'compare') compareController.refreshVisuals();
      else applyResultFieldStyle();
    }
    if (snap.changedScaleMode && snap.mode !== 'compare') {
      store.set({ resultScaleMode: snap.scaleMode });
      applyResultFieldStyle();
    }
    if (snap.changedField && snap.fieldId) {
      if (snap.mode === 'compare' && state().mode === 'compare') {
        void compareController.setField(snap.fieldId);
      } else if (snap.mode !== 'compare' && state().mode === 'results') {
        void setField(snap.fieldId, { fitCamera: false });
      }
    }
  },
  onToast: (message, kind) => toast(message, kind),
});

$('exportImageButton')?.addEventListener('click', () => {
  const s = state();
  const isCompare = s.mode === 'compare';
  const viewportSize = exportViewportSize();
  const runName = s.run?.receipt?.name || (s.run?.receipt?.id ? `Run ${s.run.receipt.id.slice(0, 7)}` : '');
  const defaultTitle = isCompare
    ? `${s.study?.name || 'Study'} — Compare`
    : (runName || s.study?.name || 'ProbablyConverges');
  const activeRun = isCompare ? compareController.legendRunState() : s.run;
  const assignments = activeRun?.receipt?.physical?.assembly_assignments;
  const hasMaterial = Boolean(
    activeRun?.receipt?.physical?.material?.name ||
    (assignments && typeof assignments === 'object' && Object.values(assignments).some((a) => a?.material?.name)),
  );
  const hasAnnotations = Boolean(getStudyAnnotations().length > 0);
  const hasProbes = isCompare ? Boolean(compareController.hasProbes?.()) : Boolean(resultProbes.getVisibleProbes().length > 0);
  const compareRuns = isCompare ? compareController.getRuns() : [];
  const checkRuns = isCompare ? compareRuns : (activeRun ? [activeRun] : []);
  const hasLoadArrows = checkRuns.some((r) => {
    const fv = resultForceVectors(r);
    return Boolean(fv && (fv.load || fv.loads?.length));
  });
  const hasReactionArrows = checkRuns.some((r) => {
    const fv = resultForceVectors(r);
    return Boolean(fv && (fv.reaction || fv.reactions?.length));
  });
  const hasMarkers = checkRuns.some((r) => markersFromSummary(r?.summary, activeRun?.fieldId).length > 0);
  const hasRigidWalls = checkRuns.some((r) => Boolean(rigidWallsForRun(r)?.length));
  const hasLayerFrames = checkRuns.some((r) => {
    const physical = r?.receipt?.physical;
    if (physical?.layer_orientation?.build_direction) return true;
    const assignments = physical?.assembly_assignments;
    return Boolean(
      assignments && typeof assignments === 'object' &&
      Object.values(assignments).some((a) => Boolean(a?.layer_orientation?.build_direction)),
    );
  });
  const hasConnections = Boolean(!isCompare && s.run?.receipt?.physical?.connections?.length);
  const hasSetupOutlines = Boolean(isCompare || s.run?.setupModel || s.run?.exterior?.setupEdges);
  const hasReferenceGuides = Boolean(s.appearance.orientation || s.appearance.orientation_model_axes || s.appearance.orientation_origin || s.appearance.bounds_center || s.appearance.bounds_box || s.appearance.orientation_xz || s.appearance.orientation_yz || s.appearance.orientation_xy);
  const effApp = effectiveViewerAppearance(s.appearance);
  const initialOverrides = {
    showModel: s.appearance.model !== false,
    showAnnotations: Boolean(studyAnnotationsVisible && hasAnnotations),
    showProbes: Boolean(s.appearance.result_probes && hasProbes),
    showLoadArrows: Boolean(effApp.load_arrows && hasLoadArrows),
    showReactionArrows: Boolean((effApp.reaction_arrows || effApp.rigid_wall_reaction_arrow) && hasReactionArrows),
    showRigidWalls: Boolean(effApp.rigid_walls && hasRigidWalls),
    showLayerFrames: Boolean(effApp.layers && hasLayerFrames),
    showConnectionOverlay: Boolean(s.appearance.connection_overlay && hasConnections),
    showSetupOutlines: Boolean(s.appearance.setup_outlines && hasSetupOutlines),
    showReferenceGuides: Boolean(hasReferenceGuides),
    showMarkers: Boolean(effApp.markers && hasMarkers),
    showAxes: Boolean(s.appearance.study_axes),
    showGrid: Boolean(s.appearance.grid),
    showOutlines: Boolean(s.appearance.outlines),
    showMesh: Boolean(s.appearance.mesh),
    showLegend: Boolean(s.appearance.result_legend && activeRun?.fields?.length),
    showOverlayLegend: Boolean(s.appearance.result_legend),
  };
  const annotationItems = getStudyAnnotations().map((a) => ({
    id: a.id,
    label: a.title || defaultAnnotationTitle(a) || 'Annotation',
    color: a.color || '#a3e635',
  }));
  const probeItems = isCompare
    ? (() => {
      const grouped = compareController.getProbeItems?.() ?? { baseline: [], variant: [] };
      return [...(grouped.baseline ?? []), ...(grouped.variant ?? [])];
    })()
    : resultProbes.getVisibleProbes().map((p, idx) => ({
      id: p.id,
      label: p.name || probeDisplayName(p, idx) || (p.kind === 'sweep' ? `Face sweep ${idx + 1}` : `Point probe ${idx + 1}`),
      color: p.color || '#f59e0b',
    }));
  // A new dialog may have different cameras, clipping, fields or comparison runs.
  exportPreviewCache = null;
  exportRestoreState = {
    mode: s.mode,
    fieldId: activeRun?.fieldId ?? null,
    palette: s.palette ? { ...s.palette } : null,
    scaleMode: s.resultScaleMode ?? 'global',
    changedField: false,
    changedPalette: false,
    changedScaleMode: false,
  };
  const fieldChoices = Array.isArray(activeRun?.fields)
    ? activeRun.fields.map((f) => ({ id: f.id, label: f.label || f.id, unit: f.unit || '' }))
    : [];
  const paletteChoices = Array.isArray(s.paletteChoices)
    ? s.paletteChoices.map((p) => ({ id: p.id, label: p.label || p.name || p.id }))
    : [];
  const defaultPaneNames = isCompare
    ? compareRuns.map((r) => r?.receipt?.name || (r?.receipt?.id ? `Run ${r.receipt.id.slice(0, 7)}` : ''))
    : [];
  exportWindow.open({
    mode: isCompare ? 'compare' : 'results',
    defaultTitle,
    viewportSize,
    fields: fieldChoices,
    activeFieldId: activeRun?.fieldId ?? '',
    palettes: paletteChoices,
    activePaletteId: s.palette?.id ?? '',
    scaleMode: s.resultScaleMode ?? 'global',
    hasPerBodyScale: Boolean(!isCompare && s.run?.exterior?.instanceRanges),
    paneNames: defaultPaneNames,
    hasAnnotations,
    hasProbes,
    hasLoadArrows,
    hasReactionArrows,
    hasRigidWalls,
    hasLayerFrames,
    hasConnections,
    hasSetupOutlines,
    hasReferenceGuides,
    hasMarkers,
    hasMaterial,
    hasRunInfo: Boolean(activeRun?.receipt),
    hasLegend: Boolean(activeRun?.fields?.length),
    annotations: annotationItems,
    probes: probeItems,
    initialOverrides,
    templates: s.study?.export_templates ?? [],
    activeTemplateId: s.study?.active_export_template_id ?? null,
  });
});
$('homeLink').addEventListener('click', event => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
    clearLastLocation();
    return; // Keep normal link behavior for opening another tab/window.
  }
  event.preventDefault();
  void returnHome();
});
$('homeLink').addEventListener('auxclick', event => {
  if (event.button === 1) clearLastLocation();
});
let shutdownInProgress = false;
const shutdownButton = $('shutdownButton');
const shutdownDialog = $('shutdownDialog');
shutdownDialog.addEventListener('cancel', event => event.preventDefault());

async function shutdownApplication() {
  if (shutdownInProgress) return;
  shutdownInProgress = true;
  shutdownButton.disabled = true;
  let accepted = false;
  try {
    const lifecycle = await api.lifecycle();
    if (lifecycle.active_jobs?.length) {
      toast('A calculation, queued run, or model import is still active. Nothing was stopped. Wait for it to finish before shutting down.', 'error');
      return;
    }
    if (!lifecycle.shutdown_supported) {
      toast('This server must be stopped from its launcher or terminal.', 'error');
      return;
    }
    shutdownDialog.showModal();
    if (state().draft?.physical && state().draftSave.status !== 'saved') {
      const saved = await saveDraftNow();
      if (!saved) {
        toast('The draft was not saved. Resolve the save issue before shutting down.', 'error');
        return;
      }
    }
    // The server checks again under its lifecycle lock, covering other tabs
    // starting work after the status check. Never force-kill a calculation.
    await api.shutdown();
    accepted = true;
    clearTimeout(saveTimer);
    clearInterval(pollTimer);
    pollTimer = null;
    clearInterval(lifecycleTimer);
    lifecycleTimer = null;
    ++pollGeneration;
    ++studyGeneration;
    ++runGeneration;
    ++previewGeneration;
    ++orientationElementsGeneration;
    fieldAbort?.abort();
    supersedeBoreRequest();
    $('shutdownTitle').textContent = 'Shutdown requested';
    $('shutdownMessage').textContent = 'Saved work is kept. You can close this tab. Use the launcher to start the app again, then reconnect here.';
    $('shutdownReconnect').hidden = false;
  } catch (error) {
    toast(`Shutdown failed: ${error.message}`, 'error');
  } finally {
    if (!accepted) {
      shutdownDialog.close();
      shutdownButton.disabled = false;
      shutdownInProgress = false;
    }
  }
}

shutdownButton.addEventListener('click', () => void shutdownApplication());
viewportHost.addEventListener('transitionend', scheduleViewerResize);

/* Last destination: browser preference only, never a copy of saved work. */

const LAST_LOCATION_KEY = 'pc-workspace-last-location';
let lastLocationSignature = null;
let restoringLocation = false;

function readLastLocation() {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_LOCATION_KEY) ?? 'null');
    if (!saved || !['setup', 'results', 'compare'].includes(saved.mode)) return null;
    if ((saved.mode === 'setup' || saved.mode === 'compare') && typeof saved.studyId !== 'string') return null;
    if (saved.mode === 'results' && typeof saved.runId !== 'string') return null;
    return saved;
  } catch {
    return null;
  }
}

function clearLastLocation() {
  lastLocationSignature = null;
  try { localStorage.removeItem(LAST_LOCATION_KEY); } catch { /* Optional browser preference. */ }
}

function rememberLastLocation(s) {
  if (restoringLocation || s.screen !== 'study') return;
  const destination = { studyId: s.study?.id ?? null, mode: s.mode };
  if (s.draft?.id) destination.draftId = s.draft.id;
  if (s.mode === 'compare') {
    if (!destination.studyId) return;
    const loc = compareController.locationState();
    if (loc?.baselineId) destination.baselineId = loc.baselineId;
    if (loc?.variantId) destination.variantId = loc.variantId;
    if (loc?.fieldId) destination.fieldId = loc.fieldId;
  } else if (s.mode === 'results') {
    // In-flight requests have not established a new destination yet.
    if (!s.run?.receipt?.id) return;
    destination.runId = s.run.receipt.id;
    destination.fieldId = s.run.fieldId ?? null;
    destination.triangleBudget = s.run.triangleBudget;
    if (s.run.resultScope) destination.resultScope = s.run.resultScope;
    if (resultsDrawerView?.id) destination.resultsDrawerId = resultsDrawerView.id;
    const focused = focusedResultInstances(s.run);
    if (focused.length) destination.focusedInstances = focused;
  } else if (!destination.studyId) return;
  const signature = JSON.stringify(destination);
  if (signature === lastLocationSignature) return;
  try {
    localStorage.setItem(LAST_LOCATION_KEY, signature);
    lastLocationSignature = signature;
  } catch { /* Navigation still works if browser storage is unavailable. */ }
}

async function bootWorkspace() {
  const destination = readLastLocation();
  await refreshWorkspace();
  // Explicit interaction while metadata loads takes priority over restoration.
  if (!destination || shutdownInProgress || state().screen !== 'launch' || !state().workspace.loaded) return;
  restoringLocation = true;
  try {
    if (destination.studyId) {
      const { studies } = state().workspace;
      const savedStudy = studies.find((s) => s.id === destination.studyId);
      const home = destination.mode === 'setup' && destination.draftId
        ? studies.find((s) => s.drafts.some((draft) => draft.id === destination.draftId && !draft.is_reference))
        : null;
      const study = home ?? savedStudy;
      if (!study && destination.mode === 'setup') {
        clearLastLocation();
        return;
      }
      if (destination.mode === 'setup') {
        const draftId = home ? destination.draftId : undefined;
        await openStudy(study.id, draftId);
        return;
      }
      if (destination.mode === 'compare') {
        if (!study) {
          clearLastLocation();
          return;
        }
        store.set({ screen: 'study', study, mode: 'compare' });
        void refreshMaterialsAndCapabilities();
        const opened = compareController.open({
          baselineId: destination.baselineId ?? null,
          variantId: destination.variantId ?? null,
          preferredFieldId: destination.fieldId ?? null,
        });
        if (!opened) await openStudy(study.id);
        return;
      }
    }
    if (destination.mode === 'results')
      await openRun(destination.runId, {
        studyId: destination.studyId,
        fieldId: destination.fieldId,
        triangleBudget: destination.triangleBudget,
        resultScope: destination.resultScope,
        resultsDrawerId: destination.resultsDrawerId ?? null,
        focusedInstances: Array.isArray(destination.focusedInstances) ? destination.focusedInstances : null,
      });
  } finally {
    restoringLocation = false;
    rememberLastLocation(state());
  }
}

/* Boot --------------------------------------------------------------- */

store.subscribe((s, metadata) => {
  if (metadata?.jobPoll) renderJobPoll(s);
  else renderAll(s);
});
store.subscribe(rememberLastLocation);
store.subscribe(artifacts.refresh);
store.set({ appearance: loadAppearancePrefs().appearance });
void loadPalettesIntoState();
void bootWorkspace();
startServerActivityWatch();
renderAll(state());

// DevTools helper: switch/navigate Guided setup with short aliases and optional reload pin.
const DEV_GUIDED_PIN_KEY = 'pc.devGuidedPin';
const DEV_GUIDED_ALIASES = {
  g: 'geometry',
  m: 'material',
  p: 'print',
  c: 'connections',
  s: 'supports',
  l: 'loads',
  ms: 'solver',
};
function readDevGuidedPin() {
  try { return sessionStorage.getItem(DEV_GUIDED_PIN_KEY) || null; } catch { return null; }
}
function writeDevGuidedPin(step) {
  try {
    if (step) sessionStorage.setItem(DEV_GUIDED_PIN_KEY, step);
    else sessionStorage.removeItem(DEV_GUIDED_PIN_KEY);
  } catch { /* ignore storage errors */ }
}

const pcGuided = (arg = null) => {
  const s = state();
  if (s.mode !== 'setup' || !s.model || !s.draft?.physical) {
    console.warn('pcGuided: open a study in Setup mode with a loaded model first.');
    return null;
  }
  const available = setupSteps(s.model, s.draft.physical);
  const raw = typeof arg === 'string' ? arg.trim().toLowerCase() : null;

  if (raw === 'e' || raw === 'exit') {
    writeDevGuidedPin(null);
    if (setupTask) finishSetupTask(false);
    return 'exit';
  }
  if (raw === 'reset') {
    const suggested = Number.isFinite(s.model?.suggested_mesh_mm) && s.model.suggested_mesh_mm > 0
      ? s.model.suggested_mesh_mm
      : null;
    if (setupTask) finishSetupTask(false);
    editPhysical({
      part_orientation: null,
      load_faces: [],
      additional_loads: [],
      ...(suggested !== null ? { mesh_mm: suggested } : {}),
    });
    const first = available[0] ?? 'geometry';
    if (readDevGuidedPin()) writeDevGuidedPin(first);
    beginSetupTask(first, true);
    return first;
  }

  let target = null;
  if (raw === 'n' || raw === 'next') {
    const idx = setupTask ? available.indexOf(setupTask.kind) : -1;
    target = available[Math.min(idx + 1, available.length - 1)] ?? available[0];
  } else if (raw === 'b' || raw === 'back' || raw === 'prev') {
    const idx = setupTask ? available.indexOf(setupTask.kind) : 0;
    target = available[Math.max(idx - 1, 0)] ?? available[0];
  } else {
    target = (raw ? (DEV_GUIDED_ALIASES[raw] ?? raw) : null) ?? setupTask?.kind ?? available[0] ?? 'geometry';
  }

  if (!available.includes(target)) {
    console.warn(`pcGuided: "${arg}" is not available. Steps: ${available.join(', ')}`);
    return null;
  }
  if (setupTask) {
    if (setupTask.kind === target) {
      setupTask = { ...setupTask, guided: true };
      actions.render();
      setupTaskHeader.focus();
      if (readDevGuidedPin()) writeDevGuidedPin(target);
      return target;
    }
    finishSetupTask(false);
  }
  if (readDevGuidedPin()) writeDevGuidedPin(target);
  beginSetupTask(target, true);
  return target;
};

pcGuided.s = () => {
  const s = state();
  const physical = s.draft?.physical ?? null;
  return {
    step: setupTask?.kind ?? null,
    guided: Boolean(setupTask?.guided),
    pin: readDevGuidedPin(),
    steps: s.model && physical ? setupSteps(s.model, physical) : [],
    save: s.draftSave?.status ?? null,
    mesh_mm: physical?.mesh_mm ?? null,
    suggested_mesh_mm: s.model?.suggested_mesh_mm ?? null,
    suggested_mesh_basis: s.model?.suggested_mesh_basis ?? null,
    meshSeedDraftId,
    load_faces: physical?.load_faces ?? [],
    activeLoad: setupTask?.activeLoad ?? null,
  };
};

pcGuided.p = (on = true) => {
  if (!on) {
    writeDevGuidedPin(null);
    return null;
  }
  const s = state();
  const step = typeof on === 'string'
    ? (DEV_GUIDED_ALIASES[on.trim().toLowerCase()] ?? on.trim().toLowerCase())
    : (setupTask?.kind ?? (s.model && s.draft?.physical ? setupSteps(s.model, s.draft.physical)[0] : 'geometry'));
  writeDevGuidedPin(step);
  return step;
};

pcGuided.r = () => {
  const s = state();
  if (s.mode !== 'setup' || !s.model || !s.draft?.physical) {
    console.warn('pcGuided.r: open a study in Setup mode with a loaded model first.');
    return null;
  }
  const suggested = Number.isFinite(s.model.suggested_mesh_mm) && s.model.suggested_mesh_mm > 0
    ? s.model.suggested_mesh_mm
    : null;
  if (suggested === null) {
    console.warn('pcGuided.r: model has no suggested_mesh_mm.');
    return null;
  }
  editPhysical({ mesh_mm: suggested });
  return suggested;
};

window.pcGuided = pcGuided;
window.pcg = Object.defineProperties(
  {
    reset: () => pcGuided('reset'),
  },
  {
    geo: { get: () => pcGuided('geometry'), enumerable: true },
    mat: { get: () => pcGuided('material'), enumerable: true },
    print: { get: () => pcGuided('print'), enumerable: true },
    con: { get: () => pcGuided('connections'), enumerable: true },
    sup: { get: () => pcGuided('supports'), enumerable: true },
    load: { get: () => pcGuided('loads'), enumerable: true },
    mesh: { get: () => pcGuided('solver'), enumerable: true },
    n: { get: () => pcGuided('next'), enumerable: true },
    b: { get: () => pcGuided('prev'), enumerable: true },
    exit: { get: () => pcGuided('exit'), enumerable: true },
    status: { get: () => pcGuided.s(), enumerable: true },
    pin: { get: () => pcGuided.p(1), enumerable: true },
    unpin: { get: () => pcGuided.p(0), enumerable: true },
    reseed: { get: () => pcGuided.r(), enumerable: true },
  },
);
console.info(
  [
    'ProbablyConverges dev: pcg (no quotes/parens needed except reset())',
    '  steps: pcg.geo  pcg.mat  pcg.print  pcg.con  pcg.sup  pcg.load  pcg.mesh',
    '  nav:   pcg.n (next)  pcg.b (prev)  pcg.exit',
    '  tools: pcg.status  pcg.pin  pcg.unpin  pcg.reseed  pcg.reset()',
    '  (pcGuided(step) also available)',
  ].join('\n'),
);
