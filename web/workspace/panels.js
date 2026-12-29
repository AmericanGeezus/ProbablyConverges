import { cheatsheetButton, fieldWithGlossary, glossaryButton } from './glossary-controls.js';
import { stageMatrix, contactMetrics } from './stage-matrix.js';
import { formatCount, formatDuration, formatMeshQuality, formatNumber, formatPreciseNumber, formatPressureMpa, formatSmallLengthMm, parseDisplayNumber } from '../number-format.js';
import { cross, dot } from '../viewer/reference-transform.js';
import { relativeAcceptance, relativeCheckTone } from './result-field.js';
import { analysisLabel, setupLoads, setupSupports } from './structural-setup.js';
import { faceEditsSummary } from './setup-ledger.js';
import { provenanceDetails } from './provenance.js';
import { createReceiptPrintSetup } from './receipt-print-setup.js';
import { clampFootprintSvg, clampHardwareText, clampSection } from './wall-clamp.js';
import { rigidWallAxisLabel, rigidWallLabel } from './rigid-walls.js';
import { motionSummary } from './motion-summary.js';
import { motionHistory, motionSetup, placeholderLoad } from './motion-results.js';
import { interferenceFitRealWorldRef, interferenceFitSummarySections } from './interference-fit.js';
import { INITIAL_PENETRATION_TOLERANCE_MM } from './contact-fit.js';
import { makeDraggable } from './layer-window.js';
// Presentation components for the unified workspace client. Each factory
// builds DOM once and re-projects explicit state records into it. The DOM is
// never authoritative: controls emit intents, state owns the data.

import { createAssemblySetupOptions } from './assembly-setup-options.js';
import { createAssemblyEditor, groupAssemblyParts } from './assembly.js';
import {
  connectionSummaryLine,
  jointHealthSummary,
  modelLoadN,
  receiptRestraintWarnings,
} from './connection-results.js';
import { formatResultBodyName, resolveResultInstanceNames } from './results-explorer.js';
import { resultModelChecks, summarizeWarningsLine } from './result-notes.js';
import {
  computeHandleRange,
  computeScaleDistribution,
  isRangeClamped,
  rangeFractions,
  roundRangeValue,
  windowedPaletteCss,
} from './scale-control.js';
import {
  activeFieldFilter,
  createAppearancePrefs,
  displayedFieldRange,
  focusedResultInstances,
  effectiveFieldBaseRange,
  visibleGlobalRange,
  resultViewOptions,
  directionText,
  formatArea,
  formatConstitutiveModel,
  formatDimensions,
  formatEvidenceValue,
  formatFieldValue,
  formatSolverName,
  humanizeKey,
  layerAwareText,
  layerPropertyDefs,
  localRefinementText,
  offsetLoadText,
  selectSupportFace,
  shaftBoreDepthMm,
  shaftFaceReachMm,
  APPLIED_SUPPORTS_FIELD,
  focusedGeneratedBody,
  MATERIAL_APPEARANCE_VIEW,
  SETUP_SUPPORTS_FIELD,
  shortId,
  showingMaterialAppearance,
  solverChoices,
  surfaceForceVector,
  switchLoadKind,
  toggleRefinedFace,
  updateLayerProperties,
  updateOffsetSpec,
  updateRefinement,
  validatePhysical,
  viewerOffsetSpec,
} from './state.js';
import {
  proposedFeatureIssues,
  solverSupportsFeature,
} from './solver-compatibility.js';
import {
  formatLoadAmount,
  loadDisplayAmount,
  loadDisplayUnit,
  loadSummaryText,
  loadUnitChoices,
  setLoadDisplayAmount,
  switchLoadUnit,
} from './load-units.js';
import { APPEARANCE_GROUPS, appearanceSettingValue } from '../viewer/appearance-settings.js';
import { createAppearanceDrawer } from './appearance-drawer.js';
import { partOrientationText } from './part-orientation.js';
import { OFFSET_STAGES, OFFSET_GUIDANCE, MOUNTING_GUIDANCE, offsetStageIssue, armAssemblyIssue } from './setup-guidance.js';
import { TERMS, resultFieldDescription } from '../glossary-data.js';
import { canEditResultMaterialLooks, createMaterialAppearanceControls, resultMaterialGroups, resultMaterialLook } from './material-appearance.js';
import { paletteCss, paletteStops } from '../palettes.js';
import { el, icon } from './dom.js';
import { createPrintSettings, printConfigurationTag } from './print-settings.js';
import { createMaterialPickerButton } from './material-picker.js';
import { parseHardeningCurve } from './material-response.js';
import { createSolverProgressVisual } from './solver-progress-visual.js';
import { renderVonMisesNote } from '../intuition.js';
// Legacy pure geometry for guidance previews only: assembly endpoint and
// torque-canceling rotation suggestions. The run stays the authority.
import { offsetAssemblyPoints, shaftRotationSuggestions } from '../offset-load-view.js';

/**
 * Applied-load value text for the Results Summary table. Preserves a saved
 * entered amount, otherwise converts the canonical solver amount through the
 * shared unit catalog, and keeps a multiplier visible. Exported as the test
 * seam for the results formatting behavior.
 * @param {Object} entry
 * @returns {string}
 */
export function summaryLoadValue(entry) {
  const amount = loadDisplayAmount(entry);
  if (!Number.isFinite(amount)) return 'Configured';
  return formatLoadAmount(entry, { precision: Math.abs(amount) < 10 ? 2 : 1 });
}

/**
 * Solver choices shown by the setup drawer's adapter picker. On assemblies,
 * keep every adapter the shared compatibility contract marks as supporting
 * assemblies (including unavailable ones) plus any explicitly selected solver.
 * @param {Object} physical
 * @param {Array|Object} capabilities
 * @param {boolean} [assembly]
 */
export function setupSolverChoices(physical, capabilities = [], assembly = false) {
  return solverChoices(physical, capabilities ?? []).filter(
    (choice) => !assembly
      || solverSupportsFeature(choice.value, 'assembly', capabilities)
      || choice.value === physical?.solver,
  );
}

/**
 * Point-restraint control status against the shared compatibility rules for
 * proposing a point restraint on the current setup (even when zero point
 * restraints exist yet). Unrelated incomplete-draft issues stay out of scope.
 * @param {Object|null|undefined} physical
 * @param {{picking?: boolean, hasAxes?: boolean, rules?: Object}} [options]
 */
export function pointRestraintControlState(physical, { picking = false, hasAxes = true, rules } = {}) {
  const points = physical?.point_restraints ?? [];
  const issues = proposedFeatureIssues(physical, 'point_restraints', physical?.solver, rules);
  const compatible = issues.length === 0;
  const incompatibility = issues[0]?.message ?? '';
  const disabled = !picking && (points.length >= 100 || !hasAxes || !compatible);
  const hint = picking
    ? 'Left-click a point on a flat face.'
    : points.length >= 100
      ? 'This setup has 100 point restraints.'
      : compatible
        ? 'Choose the study axes to lock, then pick a point on a flat face.'
        : incompatibility;
  return { compatible, issues, incompatibility, disabled, hint };
}

/** Shared, prominent mouse guidance; supporting copy stays visually secondary. */
function createMouseInstructions() {
  const rows = el('div', { class: 'guided-mouse-rows' });
  const note = el('p', { class: 'guided-mouse-note' });
  const node = el('div', { class: 'guided-mouse', role: 'status', 'aria-live': 'polite' }, [
    el('div', { class: 'guided-mouse-title', text: 'Mouse controls' }), rows, note,
  ]);
  let signature;
  return { node, set(bindings = [], supportingText = '') {
    const next = JSON.stringify([bindings, supportingText]);
    if (next === signature) return;
    signature = next;
    rows.replaceChildren(...bindings.map(([button, action]) => el('div', { class: 'guided-mouse-row' }, [
      el('span', { class: 'guided-mouse-button', text: button }),
      el('span', { text: action }),
    ])));
    note.textContent = supportingText;
    note.hidden = !supportingText;
  }};
}

/** Update a projected input without clobbering the field being edited. */
function setInput(input, value) {
  if (!input) return;
  if (document.activeElement === input) return;
  const next = value === null || value === undefined ? '' : String(value);
  if (input.value !== next) input.value = next;
}

/** Rebuild select options only when values, labels, or availability change. */
function setOptions(select, options, selectedValue, { includeBlank = null } = {}) {
  const signature = JSON.stringify(options.map((option) => [
    option.value, option.label, option.disabled === true, option.title ?? '',
  ])) + '|' + includeBlank;
  if (select.dataset.optionsSignature !== signature) {
    select.dataset.optionsSignature = signature;
    select.textContent = '';
    if (includeBlank !== null)
      select.append(el('option', { value: '', text: includeBlank }));
    for (const option of options) {
      const node = el('option', {
        value: option.value, text: option.label, title: option.title ?? '',
      });
      node.disabled = option.disabled === true;
      select.append(node);
    }
  }
  if (select.value !== (selectedValue ?? '')) select.value = selectedValue ?? '';
}

function rows(pairs) {
  return pairs
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([label, value]) => el('div', { class: 'form-row' }, [el('span', { class: 'form-label', text: label }), el('span', { class: 'form-value', text: value })]));
}

function card(headerTag, headerHelp, title, question, collapsible = false) {
  const help = headerHelp ? el('button', {
    class: 'help-q', type: 'button', dataset: { glossary: headerHelp },
    'aria-label': 'Explain this in the glossary', title: 'Explain this in the glossary',
  }, [icon('circle-question-mark', { size: 14 })]) : null;
  // Keep glossary clicks independent of the native disclosure action.
  if (collapsible && help) help.addEventListener('click', event => event.preventDefault());
  const head = el(collapsible ? 'summary' : 'div', { class: 'lab-card-header' }, [
    el('span', { class: 'lab-step-tag', text: headerTag }), help,
  ]);
  return el(collapsible ? 'details' : 'section', {
    class: collapsible ? 'lab-card collapsible-card' : 'lab-card',
    open: collapsible ? '' : null,
  }, [
    head,
    title ? el('div', { class: 'lab-card-title' }, title) : null,
    question ? el('div', { class: 'lab-question', text: question }) : null,
  ]);
}

/* ------------------------------------------------------------------ */
/* Launch screen                                                       */
/* ------------------------------------------------------------------ */

/**
 * @param {HTMLElement} root
 * @param {Record<string, Function>} actions
 */
export function createLaunchScreen(root, actions) {
  const nameInput = el('input', {
    type: 'text',
    id: 'newStudyName',
    maxlength: '120',
    placeholder: 'Optional name (defaults to the STEP file)',
    class: 'form-control',
  });
  const fileInput = el('input', {
    type: 'file',
    accept: '.step,.stp',
    hidden: '',
    id: 'launchFile',
  });
  const importButton = el('button', {
    class: 'primary-action-btn',
    type: 'button',
    onclick: () => fileInput.click(),
  }, [icon('plus', { size: 13 }), 'New study & import STEP']);
  const errorLine = el('p', { class: 'hint error-text', hidden: '' });
  const studiesList = el('div', { class: 'summary-list' });
  const runsList = el('div', { class: 'summary-list' });
  const jobsList = el('div', { class: 'summary-list' });

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) actions.createStudyWithImport({ file, name: nameInput.value.trim() });
  });

  root.append(
    el('div', { class: 'launch-hero lab-card' }, [
      el('div', { class: 'lab-card-header' }, [
        el('span', { class: 'lab-step-tag', text: 'Start' }),
      ]),
      el('h1', { class: 'launch-title', text: 'What are we testing today?' }),
      el('p', {
        class: 'hint',
        text: 'Import a STEP file to create a study and its first editable draft. Your CAD stays on this computer.',
      }),
      el('div', { class: 'launch-controls' }, [nameInput, importButton, fileInput]),
      errorLine,
    ]),
    el('a', {
      class: 'summary-row project-link',
      href: '/project.html',
      target: '_blank',
      rel: 'noopener',
    }, [
      el('span', { class: 'summary-row-title', text: 'About this project' }),
      el('span', { class: 'summary-row-meta', text: 'What it is, who it is for, and what makes it different.' }),
    ]),
    card('Recent studies', null, null, null),
    studiesList,
    card('Recent runs', null, null, null),
    runsList,
    card('Active jobs', null, null, null),
    el('p', {
      class: 'hint',
      text: 'Closing the browser never stops a job. Jobs reconnect here from the server.',
    }),
    jobsList,
  );

  return {
    render(state) {
      errorLine.hidden = !state.workspace.error;
      errorLine.textContent = state.workspace.error ?? '';
      importButton.classList.toggle('busy', state.launchBusy === true);

      const LAUNCH_RECENT_LIMIT = 5;
      studiesList.textContent = '';
      if (!state.workspace.loaded && !state.workspace.error) {
        studiesList.append(el('p', { class: 'hint', text: 'Connecting to the local server…' }));
      } else if (!state.workspace.studies.length) {
        studiesList.append(
          el('p', { class: 'hint', text: 'No studies yet. Import a STEP file to begin.' }),
        );
      }
      for (const study of state.workspace.studies.slice(0, LAUNCH_RECENT_LIMIT)) {
        const meta = [
          study.runs.length ? `${study.runs.length} run${study.runs.length > 1 ? 's' : ''}` : null,
          study.geometry_id ? 'geometry imported' : null,
          study.updated ? new Date(study.updated).toLocaleString() : null,
        ]
          .filter(Boolean)
          .join(' · ');
        studiesList.append(
          el('button', { class: 'summary-row', type: 'button' }, [
            el('span', { class: 'summary-row-title', text: study.name }),
            el('span', { class: 'summary-row-meta', text: meta || 'No runs yet' }),
          ]),
        );
        const row = studiesList.lastElementChild;
        row.addEventListener('click', () => actions.openStudy(study.id));
      }
      if (state.workspace.studies.length > LAUNCH_RECENT_LIMIT) {
        studiesList.append(
          el('button', {
            class: 'text-button',
            type: 'button',
            text: `View all ${formatCount(state.workspace.studies.length)} studies in Artifacts…`,
            onclick: () => actions.openArtifacts?.(),
          }),
        );
      }

      runsList.textContent = '';
      const runs = state.workspace.studies.flatMap((study) =>
        study.runs.filter((run) => !run.is_reference).map((run) => ({ ...run, studyName: study.name })),
      );
      if (!runs.length && state.workspace.loaded)
        runsList.append(el('p', { class: 'hint', text: 'No runs on the server yet.' }));
      for (const run of runs.slice(0, LAUNCH_RECENT_LIMIT)) {
        const completed = run.state === 'complete';
        runsList.append(
          el('button', {
            class: 'summary-row',
            type: 'button',
            disabled: completed ? undefined : '',
            title: completed
              ? 'Open this completed run as results'
              : `Run is ${run.state}; only completed runs open here`,
          }, [
            el('span', { class: 'summary-row-title', text: `${run.name || 'Run'} · ${run.studyName}` }),
            el('span', { class: 'summary-row-meta', text: `${shortId(run.id)} · ${run.state ?? ''}` }),
          ]),
        );
        if (completed) {
          runsList.lastElementChild.addEventListener('click', () => actions.openRun(run.id));
        }
      }
      if (runs.length > LAUNCH_RECENT_LIMIT) {
        runsList.append(
          el('button', {
            class: 'text-button',
            type: 'button',
            text: `View all ${formatCount(runs.length)} runs in Artifacts…`,
            onclick: () => actions.openArtifacts?.(),
          }),
        );
      }

      jobsList.textContent = '';
      if (!state.workspace.active_jobs.length && state.workspace.loaded)
        jobsList.append(el('p', { class: 'hint', text: 'No active jobs.' }));
      for (const job of state.workspace.active_jobs) {
        jobsList.append(
          el('div', { class: 'summary-row static' }, [
            el('span', { class: 'summary-row-title', text: `Job ${shortId(job.id)}` }),
            el('span', { class: 'summary-row-meta', text: [job.state, job.message].filter(Boolean).join(' · ') }),
          ]),
        );
      }
    },
  };
}

/* ------------------------------------------------------------------ */
/* Setup drawer                                                        */
/* ------------------------------------------------------------------ */

/**
 * Canonical support summary parts, shared by the setup drawer and the
 * immutable receipt snapshot. `summary` (a run summary, optional) refines the
 * pinned-hole count with the bores resolved by the solver.
 */
function supportSummaryParts(physical, summary = null) {
  const parts = [];
  const fixed = physical.fixed_faces?.length ?? 0;
  const pinned = physical.pinned_hole_faces?.length ?? 0;
  const pinnedBores = summary?.pinned_hole_references_mm?.length ?? 0;
  const sliding = physical.sliding_plane_faces?.length ?? 0;
  const points = physical.point_restraints?.length ?? 0;
  if (fixed) parts.push(`${fixed} fixed face${fixed === 1 ? '' : 's'}`);
  if (pinned) {
    parts.push(
      pinnedBores
        ? `${pinnedBores} pinned hole${pinnedBores === 1 ? '' : 's'} (${pinned} face${pinned === 1 ? '' : 's'})`
        : `${pinned} pinned hole face${pinned === 1 ? '' : 's'}`,
    );
  }
  if (sliding) parts.push(`${sliding} sliding plane face${sliding === 1 ? '' : 's'}`);
  if (points) parts.push(`${points} point restraint${points === 1 ? '' : 's'}`);
  if (physical.elastic_supports?.length) {
    const elastic = physical.elastic_supports.length;
    parts.push(`${elastic} compliant support${elastic === 1 ? '' : 's'}`);
  }
  if (physical.rigid_stops?.length) {
    const stops = physical.rigid_stops.length;
    parts.push(`${stops} rigid stop${stops === 1 ? '' : 's'}`);
  }
  if (physical.screw_mount) {
    const screws = physical.screw_mount.screws ?? [];
    parts.push(`Screw mount · ${screws.length} screw${screws.length === 1 ? '' : 's'}`);
  }
  return parts;
}

/**
 * @param {HTMLElement} root
 * @param {Record<string, Function>} actions
 */
export function createSetupDrawer(root, actions) {
  let lastDraftId = null;
  let lastGeometryId = null;
  /** Presentation-only support arrangement ('fixed'|'pinned_hole'); drives the
   * right-click meaning in the face pickers. Physical roles live in state. */

  // Card 1: geometry & build frame
  const geometryCard = card('Block 1 · Geometry & build frame', 'dimensions-check', null, null, true);
  const geometryTitle = el('div', { class: 'lab-card-title', text: 'No geometry yet' });
  const geometryQuestion = el('div', {
    class: 'lab-question',
    text: 'Is this the right size, and how does it sit? +Z is up, gravity acts along −Z.',
  });
  const geometryRows = el('div', {});
  const geometryFile = el('input', { type: 'file', accept: '.step,.stp', hidden: '', id: 'setupFile' });
  const importButton = el('button', {
    class: 'primary-action-btn',
    type: 'button',
    onclick: () => geometryFile.click(),
  }, [icon('plus', { size: 13 }), 'Import STEP']);
  const importStatus = el('p', { class: 'hint', hidden: '' });
  const subdivisionRevision = el('select', { class: 'form-control', 'aria-label': 'Subdivided STEP revision' });
  const useSubdivision = el('button', { class: 'tool-btn', type: 'button', text: 'Use subdivided revision' });
  const restoreSubdivision = el('button', { class: 'tool-btn', type: 'button', text: 'Restore parent STEP…', hidden: '' });
  const subdivisionRevisions = el('div', { class: 'refine-area', hidden: '' }, [
    el('label', { class: 'field-label' }, ['Available subdivisions', subdivisionRevision]),
    useSubdivision,
  ]);
  useSubdivision.addEventListener('click', () => actions.useSubdividedRevision(subdivisionRevision.value));
  restoreSubdivision.addEventListener('click', () => {
    const { geometryId, face } = restoreSubdivision.dataset;
    actions.useSubdividedRevision(geometryId, Number(face));
  });
  geometryFile.addEventListener('change', () => {
    const file = geometryFile.files?.[0];
    geometryFile.value = '';
    if (file) actions.importIntoStudy(file);
  });
  geometryCard.append(geometryTitle, geometryQuestion, geometryRows, importButton, geometryFile, importStatus, subdivisionRevisions, restoreSubdivision);

  // Physical part orientation is deliberately separate from layer/material
  // frames. Reference picks in 3D and the right-side Orientation layer window
  // define the rigid part-to-study transform; this block summarizes the active
  // orientation and offers a quick reset.
  const orientationModeText = el('p', { class: 'hint' });
  const orientationReset = el('button', {
    class: 'tool-btn', type: 'button', text: 'Reset to imported orientation',
  });
  orientationReset.addEventListener('click', () => actions.resetPartOrientation());
  const orientationArea = el('div', { class: 'refine-area' }, [
    el('div', { class: 'form-label', text: 'Part orientation' }),
    orientationModeText,
    orientationReset,
  ]);
  geometryCard.append(orientationArea);
  const geometryDetails = el('div', {}, [...geometryCard.children].filter((node) => node.tagName !== 'SUMMARY'));
  geometryCard.append(geometryDetails);
  const printDetails = el('div');
  const assemblyRoot = el('section', { class: 'refine-area', hidden: '' });
  geometryCard.append(assemblyRoot);
  const assemblyEditor = createAssemblyEditor(assemblyRoot, (patch) => actions.editPhysical(patch),
    (...args) => actions.focusAssemblyFaces(...args), (faceId) => actions.setAssemblyPrintBed(faceId),
    (ids, patch) => actions.editMaterialAppearance(ids, patch));

  // Layer-aware setup lives in the build-frame block: bed face, normal and
  // build direction are physical frame decisions, not material edits. The
  // geometry itself is never rotated — the camera and print frame stay
  // separate records.
  const layerToggle = el('input', { type: 'checkbox', id: 'layerAwareToggle' });
  layerToggle.addEventListener('change', () => actions.setLayerAware(layerToggle.checked));
  const layerArea = el('div', { class: 'refine-area', hidden: '' });
  const layerStatus = el('div', { class: 'face-chip-list' });
  const layerDirection = el('p', { class: 'hint' });
  const flipButton = el('button', { class: 'tool-btn', type: 'button', text: 'Flip layer direction' });
  flipButton.addEventListener('click', () => actions.flipLayerNormal());
  const chooseBedButton = el('button', {
    class: 'text-button',
    type: 'button',
    text: 'Choose print-bed face in viewer',
  });
  chooseBedButton.addEventListener('click', () => actions.beginLayerPick());
  const bedFaceList = el('div', { class: 'face-picker-list' });
  const printSettingsHost = el('div');
  layerArea.append(
    layerStatus,
    layerDirection,
    chooseBedButton,
    flipButton,
    el('details', {}, [
      el('summary', { text: 'Pick by face ID' }),
      bedFaceList,
    ]),
    printSettingsHost,
  );
  const layerOffNote = el('p', {
    class: 'hint',
    hidden: '',
    text: 'Layer-aware modeling is off, so this part will be modeled as solid isotropic material.',
  });
  printDetails.append(
    el('label', { class: 'check' }, [layerToggle, el('span', { text: '3D printing this part? (layer-aware)' })]),
    layerOffNote,
    layerArea,
  );
  geometryCard.append(printDetails);

  // Distinct summary card below Geometry & orientation for optional face cuts.
  // Kept separate from the orientation card so users can inspect applied cuts
  // and open the workshop without confirming or cancelling orientation edits.
  const faceEditsTitle = el('div', { class: 'lab-card-title', text: 'Face edits' });
  const faceEditsBadge = el('span', { class: 'face-edits-badge', text: 'Optional' });
  const faceEditsHint = el('p', { class: 'hint' });
  const faceEditsRows = el('div', { class: 'kv-list' });
  const editFaces = el('button', {
    class: 'tool-btn',
    type: 'button',
    title: 'Split flat or curved faces in one STEP revision',
    text: 'Edit faces…',
  });
  editFaces.addEventListener('click', () => actions.openFaceWorkshop?.());
  const faceEditsCard = el('section', {
    class: 'lab-card face-edits-card',
    dataset: { setupView: 'setupGeometry' },
  }, [
    el('div', { class: 'face-edits-head' }, [faceEditsTitle, faceEditsBadge]),
    faceEditsHint,
    faceEditsRows,
    el('div', { class: 'face-edits-actions' }, [editFaces]),
  ]);

  // Card 2: material (dense click-to-edit engineering matrix)
  const materialCard = card('Block 2 · Material', 'material-preset', null, null, true);
  let materialPresets = [];
  const materialPicker = createMaterialPickerButton({
    id: 'materialPreset',
    label: 'Material preset',
    choices: () => materialPresets,
    onSelect: (preset) => actions.applyMaterialPreset(preset.id),
  });
  const provenanceLine = el('div', { class: 'setup-matrix-source' });

  function createEditableMatrixRow({
    label: rowLabel,
    unit = '',
    glossary = null,
    cheatsheet = null,
    min = null,
    max = null,
    allowBlank = false,
    emptyText = '—',
    rowClass = '',
    onCommit,
    onReset = null,
  }) {
    let currentValue = null;
    let isDisabled = false;
    let editing = false;

    const valBtn = el('button', {
      type: 'button',
      class: 'setup-matrix-val mono',
      title: 'Click to change from default',
    });
    const resetBtn = el('button', {
      type: 'button',
      class: 'setup-matrix-reset',
      title: 'Reset to preset default',
      'aria-label': `Reset ${rowLabel} to preset default`,
      hidden: '',
      onclick: () => onReset?.(),
    }, [icon('rotate-ccw', { size: 11 })]);
    const valCell = el('td', { class: 'num' }, [valBtn]);
    const actCell = el('td', { class: 'setup-matrix-act' }, [resetBtn]);

    function displayValue(val) {
      if (val == null || !Number.isFinite(Number(val))) return emptyText;
      const n = Number(val);
      return Math.abs(n) >= 100 ? formatNumber(n, 0) : formatNumber(n, 3);
    }

    function enterEdit() {
      if (editing || isDisabled) return;
      editing = true;
      const input = el('input', {
        type: 'number',
        class: 'setup-matrix-input mono',
        step: 'any',
        ...(min != null ? { min: String(min) } : {}),
        ...(max != null ? { max: String(max) } : {}),
        'aria-label': unit ? `${rowLabel} (${unit})` : rowLabel,
        value: currentValue == null ? '' : String(currentValue),
      });
      let done = false;
      const finish = (save) => {
        if (done) return;
        done = true;
        editing = false;
        const raw = input.value.trim();
        input.remove();
        valBtn.hidden = false;
        if (!save) return;
        if (!raw && allowBlank) {
          onCommit(null);
          return;
        }
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && (min == null || parsed >= min) && (max == null || parsed <= max)) {
          onCommit(parsed);
        }
      };
      input.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          finish(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          finish(false);
        }
      });
      input.addEventListener('blur', () => finish(true));
      valBtn.hidden = true;
      valCell.append(input);
      input.focus();
      input.select();
    }

    valBtn.addEventListener('click', enterEdit);

    const row = el('tr', { class: rowClass || null }, [
      el('td', {}, [
        el('div', { class: 'setup-matrix-label' }, [
          el('span', { text: rowLabel }),
          unit ? el('span', { class: 'compare-metric-unit', text: `· ${unit}` }) : null,
          glossary ? glossaryButton(rowLabel, glossary) : null,
          cheatsheet ? cheatsheetButton(rowLabel, cheatsheet) : null,
        ]),
      ]),
      valCell,
      actCell,
    ]);

    return {
      row,
      update({ value, presetValue = undefined, disabled = false }) {
        currentValue = value ?? null;
        isDisabled = disabled;
        valBtn.disabled = disabled;
        if (!editing) valBtn.textContent = displayValue(currentValue);
        const modified = Boolean(
          onReset &&
          presetValue !== undefined &&
          (currentValue ?? null) !== (presetValue ?? null),
        );
        row.classList.toggle('is-modified', modified);
        const isEmpty = currentValue == null;
        valBtn.classList.toggle('is-empty', isEmpty);
        valBtn.classList.toggle('mono', !isEmpty);
        resetBtn.hidden = !modified || disabled;
      },
    };
  }

  const editMaterialProp = (key, value) => {
    actions.editPhysical((physical) => {
      if (!physical.material) return physical;
      const material = { ...physical.material };
      if (key === 'strength_mpa') {
        material.strength_mpa = value != null && Number.isFinite(value) && value > 0 ? value : null;
        material.strength_type = material.strength_mpa === null ? null : (material.strength_type ?? 'assumed yield');
      } else if (value != null && Number.isFinite(value)) {
        material[key] = value;
      }
      return { ...physical, material };
    });
  };
  const resetMaterialProp = (key) => {
    actions.editPhysical((physical) => {
      if (!physical.material) return physical;
      const preset = materialPresets.find((entry) => entry.id === physical.material.id);
      if (!preset) return physical;
      const material = { ...physical.material, [key]: preset[key] ?? null };
      if (key === 'strength_mpa') material.strength_type = preset.strength_type ?? null;
      return { ...physical, material };
    });
  };

  const materialRows = {
    young: createEditableMatrixRow({
      label: 'Stiffness',
      unit: 'MPa',
      glossary: 'stiffness',
      cheatsheet: 'stiffness',
      min: 0.001,
      onCommit: (v) => editMaterialProp('young_mpa', v),
      onReset: () => resetMaterialProp('young_mpa'),
    }),
    poisson: createEditableMatrixRow({
      label: 'Poisson ratio',
      glossary: 'poisson-ratio',
      min: -0.98,
      max: 0.48,
      onCommit: (v) => editMaterialProp('poisson', v),
      onReset: () => resetMaterialProp('poisson'),
    }),
    density: createEditableMatrixRow({
      label: 'Density',
      unit: 'kg/m³',
      glossary: 'density',
      min: 1,
      onCommit: (v) => editMaterialProp('density_kg_m3', v),
      onReset: () => resetMaterialProp('density_kg_m3'),
    }),
    strength: createEditableMatrixRow({
      label: 'Stress reference',
      unit: 'MPa',
      glossary: 'yield-reference',
      cheatsheet: 'stress-strength',
      min: 0.001,
      allowBlank: true,
      emptyText: 'Optional',
      rowClass: 'setup-reference-row',
      onCommit: (v) => editMaterialProp('strength_mpa', v),
      onReset: () => resetMaterialProp('strength_mpa'),
    }),
  };

  const PROVENANCE_KIND_LABELS = {
    borrowed: 'Borrowed',
    assumed: 'Assumed',
    derived: 'Derived',
    measured: 'Measured',
    'user-entered': 'User-entered',
  };
  const formatProvenanceKind = (kind) => {
    if (!kind) return '';
    return PROVENANCE_KIND_LABELS[kind] ?? `${kind[0].toUpperCase()}${kind.slice(1).replace(/-/g, ' ')}`;
  };

  // Response row & child hardening-curve / provenance rows inside the properties matrix
  let responseState = {
    material: null,
    plasticity: false,
    curveUsable: false,
    printConfiguration: null,
    layerAware: false,
  };
  let responseEditing = false;
  let hardeningEditorOpen = false;
  let previousCurveProvenance = null;
  const responseValBtn = el('button', {
    type: 'button',
    class: 'setup-matrix-val',
    'aria-label': 'Material response',
    title: 'Click to switch between Elastic and Yielding',
    text: 'Elastic',
  });
  const responseResetBtn = el('button', {
    type: 'button',
    class: 'setup-matrix-reset',
    title: 'Reset to Elastic',
    'aria-label': 'Reset material response to Elastic',
    hidden: '',
    onclick: () => actions.editPhysical({ plasticity: false }),
  }, [icon('rotate-ccw', { size: 11 })]);
  const responseValCell = el('td', { class: 'num' }, [responseValBtn]);
  const responseActCell = el('td', { class: 'setup-matrix-act' }, [responseResetBtn]);

  function openResponseSelect() {
    if (responseEditing || !responseState.material) return;
    responseEditing = true;
    const canEnable = responseState.curveUsable && !responseState.printConfiguration;
    const select = el('select', {
      class: 'setup-matrix-select',
      'aria-label': 'Material response',
    }, [
      el('option', { value: 'elastic', text: 'Elastic' }),
      el('option', {
        value: 'plastic',
        text: 'Yielding',
        disabled: !responseState.plasticity && !canEnable ? '' : null,
      }),
    ]);
    select.value = responseState.plasticity ? 'plastic' : 'elastic';
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      responseEditing = false;
      const next = select.value === 'plastic';
      select.remove();
      responseValBtn.hidden = false;
      if (commit && next !== responseState.plasticity) {
        actions.editPhysical({ plasticity: next });
      }
    };
    select.addEventListener('change', () => finish(true));
    select.addEventListener('blur', () => finish(false));
    select.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(false);
      }
    });
    responseValBtn.hidden = true;
    responseValCell.append(select);
    select.focus();
  }
  responseValBtn.addEventListener('click', openResponseSelect);

  const responseRow = el('tr', { class: 'setup-response-row' }, [
    el('td', {}, [
      el('div', { class: 'setup-matrix-label' }, [
        el('span', { text: 'Response' }),
        glossaryButton('Yielding (plasticity)', 'plasticity'),
      ]),
    ]),
    responseValCell,
    responseActCell,
  ]);

  const hardeningValBtn = el('button', {
    type: 'button',
    class: 'setup-matrix-val',
    'aria-expanded': 'false',
    title: 'Click to inspect or edit the hardening curve',
    onclick: () => {
      hardeningEditorOpen = !hardeningEditorOpen;
      hardeningEditor.hidden = !hardeningEditorOpen;
      hardeningValBtn.setAttribute('aria-expanded', String(hardeningEditorOpen));
      hardeningRow.classList.toggle('is-editor-open', hardeningEditorOpen);
      if (hardeningEditorOpen) hardeningCurveInput.focus();
    },
  });
  const hardeningRow = el('tr', { class: 'setup-matrix-subrow setup-hardening-row', hidden: '' }, [
    el('td', {}, [
      el('div', { class: 'setup-matrix-label setup-matrix-sublabel' }, [
        el('span', { class: 'setup-matrix-branch', 'aria-hidden': 'true', text: '↳' }),
        el('span', { text: 'Hardening curve' }),
      ]),
    ]),
    el('td', { class: 'num' }, [hardeningValBtn]),
    el('td', { class: 'setup-matrix-act' }),
  ]);

  const curveSourceKindEl = el('span', { class: 'setup-curve-source-kind' });
  const curveSourceProvHost = el('span', { class: 'material-response-prov' });
  const curveSourceRow = el('tr', { class: 'setup-matrix-subrow setup-curve-source-row', hidden: '' }, [
    el('td', {}, [
      el('div', { class: 'setup-matrix-label setup-matrix-sublabel' }, [
        el('span', { class: 'setup-matrix-branch', 'aria-hidden': 'true', text: '↳' }),
        el('span', { text: 'Curve source' }),
      ]),
    ]),
    el('td', { class: 'num' }, [
      el('span', { class: 'setup-curve-source-val' }, [curveSourceKindEl, curveSourceProvHost]),
    ]),
    el('td', { class: 'setup-matrix-act' }),
  ]);

  const materialMatrix = el('table', {
    class: 'compare-table setup-prop-matrix',
    'aria-label': 'Material properties',
  }, [
    el('thead', {}, [
      el('tr', {}, [
        el('th', { text: 'Property' }),
        el('th', { class: 'num', text: 'Value' }),
        el('th', { class: 'setup-matrix-act', 'aria-hidden': 'true' }),
      ]),
    ]),
    el('tbody', {}, [
      materialRows.young.row,
      materialRows.poisson.row,
      materialRows.density.row,
      responseRow,
      hardeningRow,
      curveSourceRow,
      materialRows.strength.row,
    ]),
  ]);

  // Inline custom hardening curve editor (toggled from the ↳ Hardening curve row)
  const hardeningCurveInput = el('textarea', {
    rows: 3,
    class: 'form-control mono',
    'aria-label': 'Hardening curve points',
  });
  const hardeningBasisInput = el('input', {
    type: 'text',
    class: 'form-control',
    required: '',
    'aria-label': 'Hardening curve source or assumption',
  });
  const hardeningStatus = el('p', { class: 'hint', role: 'status' });
  const closeHardeningEditor = () => {
    hardeningEditorOpen = false;
    hardeningEditor.hidden = true;
    hardeningValBtn.setAttribute('aria-expanded', 'false');
    hardeningRow.classList.remove('is-editor-open');
  };
  const hardeningApplyBtn = el('button', {
    type: 'button',
    class: 'tool-btn',
    text: 'Apply hardening curve',
    onclick: () => {
      if (!responseState.material) return;
      const parsed = parseHardeningCurve(hardeningCurveInput.value, { layerAware: responseState.layerAware });
      const rationale = hardeningBasisInput.value.trim();
      if (!parsed.valid || !rationale) {
        hardeningStatus.textContent = parsed.error || 'Add a source or assumption for the hardening curve.';
        return;
      }
      hardeningStatus.textContent = '';
      actions.editPhysical({
        material: {
          ...responseState.material,
          plasticity_model: {
            type: 'isotropic-hardening-v1',
            points: parsed.points,
            provenance: {
              kind: 'user-entered',
              conditions: 'User-entered true yield stress and plastic strain curve.',
              rationale,
            },
          },
        },
      });
      closeHardeningEditor();
    },
  });
  const hardeningEditor = el('div', { class: 'refine-area setup-hardening-editor', hidden: '' }, [
    el('div', { class: 'setup-hardening-editor-head' }, [
      el('span', { class: 'setup-hardening-editor-title', text: 'Hardening curve' }),
      el('button', {
        type: 'button',
        class: 'tool-btn conn-icon-btn',
        title: 'Close hardening curve editor',
        'aria-label': 'Close hardening curve editor',
        onclick: closeHardeningEditor,
      }, [icon('x', { size: 13 })]),
    ]),
    el('label', { class: 'field-label' }, ['Yield stress (MPa), plastic strain (one pair per line)', hardeningCurveInput]),
    el('label', { class: 'field-label' }, ['Source or assumption', hardeningBasisInput]),
    hardeningStatus,
    hardeningApplyBtn,
  ]);
  let prevHardeningMaterialId = null;
  let prevHardeningCurve = null;

  materialCard.append(
    el('div', { class: 'field-label' }, [
      el('span', { class: 'summary-label-wrap' }, ['Material preset', glossaryButton('Material preset', 'material-preset')]),
      materialPicker.root,
    ]),
    materialMatrix,
    hardeningEditor,
    provenanceLine,
  );

  // Directional layer constants: dense click-to-edit matrix when layer-aware.
  const layerPropsArea = el('div', { class: 'refine-area', hidden: '' });
  const layerPropsHint = el('p', { class: 'hint' });
  const layerPropRows = {};
  for (const definition of layerPropertyDefs()) {
    layerPropRows[definition.key] = createEditableMatrixRow({
      label: `${definition.label[0].toUpperCase()}${definition.label.slice(1)}`,
      unit: definition.unit ?? '',
      min: 0.0001,
      onCommit: (value) => {
        if (!Number.isFinite(value)) return;
        actions.editPhysical((physical) => updateLayerProperties(physical, { [definition.key]: value }));
      },
    });
  }
  const layerPropsMatrix = el('table', {
    class: 'compare-table setup-prop-matrix',
    'aria-label': 'Directional layer properties',
  }, [
    el('tbody', {}, Object.values(layerPropRows).map((r) => r.row)),
  ]);
  const layerProvenance = el('details', { class: 'refine-area', hidden: '' }, [
    el('summary', { text: 'Default basis' }),
    el('div', { class: 'hint', id: 'layerProvenanceBody' }),
  ]);
  const layerActionsBtn = cheatsheetButton('Layer actions', 'layer-actions');
  const layerHelpBtn = el('button', {
    type: 'button',
    class: 'help-q',
    'data-glossary': 'layer-aware-material',
    'aria-label': 'Explain layer-aware material properties in the glossary',
    title: 'Explain layer-aware material properties',
  }, [icon('circle-question-mark', { size: 13 })]);
  layerPropsArea.append(
    el('div', { class: 'summary-label-wrap' }, [layerPropsHint, layerHelpBtn, layerActionsBtn]),
    layerPropsMatrix,
  );
  materialCard.append(layerPropsArea);
  const materialOptions = el('details', { class: 'refine-area' }, [
    el('summary', { text: 'Custom material values' }),
    ...[...materialCard.children].filter((node) => node.tagName !== 'SUMMARY'),
  ]);
  const partAppearance = createMaterialAppearanceControls((patch) => actions.editMaterialAppearance(null, patch));
  partAppearance.root.classList.add('refine-area');
  materialCard.append(materialOptions, layerProvenance, partAppearance.root);

  // Card 3: holds & loads
  const loadsCard = card('Block 3 · Loads & supports', 'load-region', null, null, true);
  // Load arrangement question. The offset shaft/bore builder stays hidden
  // until the offset case is explicitly chosen; choosing it selects CalculiX
  // and confirms intent — it never starts a solver. The active option states
  // itself with text and aria-pressed so the selection is always visible.
  const directModeButton = el('button', {
    class: 'seg-btn',
    type: 'button',
    text: 'Direct surface load',
  });
  directModeButton.addEventListener('click', () => actions.setLoadMode('direct'));
  const offsetModeButton = el('button', {
    class: 'seg-btn',
    type: 'button',
    text: 'Shaft & arm loading',
  });
  offsetModeButton.addEventListener('click', () => actions.setLoadMode('offset'));
  const prescribedModeButton = el('button', {
    class: 'seg-btn',
    type: 'button',
    text: 'Prescribed displacement',
  });
  prescribedModeButton.addEventListener('click', () => actions.setLoadMode('prescribed'));
  const interferenceModeButton = el('button', {
    class: 'seg-btn',
    type: 'button',
    text: 'Interference fit',
  });
  interferenceModeButton.addEventListener('click', () => actions.setLoadMode('interference'));
  const modeHint = el('p', { class: 'hint' });
  const editOffsetButton = el('button', {
    class: 'text-button',
    type: 'button',
    text: 'Configure shaft contact',
    hidden: '',
  });
  editOffsetButton.addEventListener('click', () => actions.setOffsetStep('bore'));
  const editArmsButton = el('button', { class: 'face-pick-button', type: 'button', text: 'Configure arm assembly', hidden: '' });
  editArmsButton.addEventListener('click', () => actions.setOffsetStep('arms'));
  const assemblyHint = el('p', { class: 'hint', hidden: '' });

  // Support mounting faces. The screw mount itself is configured in the
  // support window; these chips manage plain support roles only.
  const loadFacesLabel = el('div', {
    class: 'form-label',
    text: 'Loaded faces (left-click on the part)',
  });

  // Support role chips (fixed faces, pinned holes, sliding planes) for the
  // in-drawer fallback when the full support window is not shown.
  const fixedChips = el('div', { class: 'face-chip-list' });
  const pinnedChips = el('div', { class: 'face-chip-list', hidden: '' });
  const slidingChips = el('div', { class: 'face-chip-list', hidden: '' });
  const loadChips = el('div', { class: 'face-chip-list' });
  const clearLoads = el('button', { class: 'tool-btn', type: 'button', text: 'Clear loaded faces',
    onclick: () => actions.clearLoadFaces() });
  const clearSupports = el('button', { class: 'tool-btn', type: 'button', text: 'Clear support faces',
    onclick: () => actions.clearSupportFaces() });
  const pointAxes = ['X', 'Y', 'Z'].map((axis) => el('input', { type: 'checkbox', value: axis }));
  const pickPoint = el('button', {
    class: 'tool-btn', type: 'button',
    onclick: () => actions.pickPointRestraint(pointAxes.filter(({ checked }) => checked).map(({ value }) => value)),
  });
  const clearPoints = el('button', {
    class: 'tool-btn', type: 'button', text: 'Clear point restraints',
    onclick: () => actions.clearPointRestraints(),
  });
  const pointHint = el('p', { class: 'hint' });
  const pointList = el('div', { class: 'face-chip-list' });
  const pointOptions = el('fieldset', { class: 'refine-area' }, [
    el('legend', { text: 'Point restraints' }),
    el('div', { class: 'setup-task-actions' }, pointAxes.map((input) =>
      el('label', { class: 'check' }, [input, `Lock ${input.value}`]))),
    el('div', { class: 'setup-task-actions' }, [pickPoint, clearPoints]),
    pointHint, pointList,
  ]);
  let lastPointPhysical = null;
  let lastPointPicking = false;
  let lastPointCapabilities = null;
  function syncPointRestraintControl() {
    const pointControl = pointRestraintControlState(lastPointPhysical, {
      picking: lastPointPicking,
      hasAxes: pointAxes.some(({ checked }) => checked),
      rules: lastPointCapabilities,
    });
    pickPoint.textContent = lastPointPicking ? 'Cancel point pick' : 'Pick point';
    pickPoint.disabled = pointControl.disabled;
    pickPoint.title = pointControl.incompatibility;
    pointHint.textContent = pointControl.hint;
  }
  for (const input of pointAxes) input.addEventListener('change', syncPointRestraintControl);
  const faceList = el('div', { class: 'face-picker-list' });
  const faceListHint = el('p', { class: 'hint', text: 'Click to load; right-click to hold fixed.' });

  // Offset shaft/bore area — exists only after the offset case is chosen.
  // The bore frame comes from the server's fit over the real CAD surface;
  // the shoulder reads its normal and center from the actual picked face.
  // The groups below are stable nodes the orchestrator may move into the
  // stage offset-workflow panel (element moves only; this drawer stays the
  // single owner of physical state and rendering).
  const offsetArea = el('div', { class: 'refine-area', hidden: '' });
  const offsetIntro = el('p', {
    class: 'hint',
    text: 'Choose shaft contact and configure the arm assembly independently.',
  });
  const boreConfirmButton = el('button', {
    class: 'tool-btn setup-confirm',
    type: 'button',
    text: 'Fit bore → shoulder',
    hidden: '',
  });
  boreConfirmButton.addEventListener('click', () => actions.confirmBore());
  const boreStatus = el('p', { class: 'hint offset-status-note' });
  const boreFlipButton = el('button', {
    class: 'tool-btn conn-foot-btn',
    type: 'button',
    text: 'Flip bore',
    title: 'Reverse the shaft axis direction along the bore',
  });
  boreFlipButton.addEventListener('click', () => actions.flipBoreDirection());
  const boreFrameArea = el('div', { class: 'offset-frame-area' }, [
    boreConfirmButton,
    boreStatus,
  ]);

  const armHint = el('p', {
    class: 'hint offset-status-note',
    text: '1 to 3 straight arms extend from the bore start. Assembly rotation turns the whole arm plane around the bore axis.',
  });
  const armRows = el('div', { class: 'arm-rows' });
  const armAddButton = el('button', { class: 'tool-btn conn-foot-btn', type: 'button' }, [icon('plus', { size: 12 }), 'Add arm']);
  armAddButton.addEventListener('click', () => actions.addOffsetArm());
  const armRemoveButton = el('button', { class: 'tool-btn conn-foot-btn', type: 'button' }, [icon('minus', { size: 12 }), 'Remove arm']);
  armRemoveButton.addEventListener('click', () => actions.removeOffsetArm());
  const armButtonsRow = el('div', { class: 'conn-insp-actions' }, [armAddButton, armRemoveButton]);
  const rotationInput = el('input', {
    type: 'number',
    step: '1',
    class: 'form-control support-matrix-num',
    'aria-label': 'Assembly rotation (degrees)',
  });
  rotationInput.addEventListener('input', () => {
    actions.updateOffsetAssembly({ rotation_deg: numericValue(rotationInput, 0) });
  });
  const rotationField = el('table', { class: 'setup-prop-matrix support-prop-matrix' }, [
    el('tbody', {}, [
      el('tr', {}, [
        el('th', { class: 'setup-matrix-label', text: 'Assembly rotation' }),
        el('td', { class: 'support-matrix-cell support-matrix-inline' }, [
          rotationInput,
          el('span', { class: 'hint', text: '° (scroll wheel adjusts)' }),
        ]),
      ]),
    ]),
  ]);
  const offsetPreview = el('p', { class: 'hint offset-preview-card' });
  const suggestArea = el('div', { class: 'offset-suggest-area' });

  /**
   * Wheel stepping for stable, focused number inputs: with DOM focus and a
   * non-zero wheel delta, preventDefault, step by one unit (or an explicit
   * finite step), clamp to the field's physical range, keep the displayed
   * value in sync, and issue exactly one update per event. Keyboard and
   * manual typing stay native.
   * @param {HTMLInputElement} input
   * @param {(base: number, direction: number) => number} step value → next value
   * @param {(next: number) => void} commit one real update for the stepped value
   */
  function attachWheelStep(input, step, commit) {
    input.addEventListener(
      'wheel',
      (event) => {
        if (document.activeElement !== input) return;
        const delta = event.deltaY;
        if (!Number.isFinite(delta) || delta === 0) return;
        event.preventDefault();
        const typed = Number(input.value);
        const base = Number.isFinite(typed) ? typed : 0;
        const next = step(base, delta < 0 ? 1 : -1);
        if (!Number.isFinite(next) || next === base) return;
        commit(next);
        input.value = String(next);
      },
      { passive: false },
    );
  }

  attachWheelStep(
    rotationInput,
    (base, direction) => base + direction, // rotation is unrestricted finite
    (next) => actions.updateOffsetAssembly({ rotation_deg: next }),
  );

  const shoulderChip = el('div', { class: 'support-face-pills' });
  const shoulderStatus = el('span', { class: 'support-matrix-readout' });
  const shoulderFaceList = el('div', { class: 'face-picker-list' });
  const quarterChecks = [0, 1, 2, 3].map((quarter) => {
    const check = el('input', { type: 'checkbox' });
    check.addEventListener('change', () => {
      actions.updateBearing({
        bore_quarters: quarterChecks
          .filter((entry) => entry.check.checked)
          .map((entry) => entry.quarter),
      });
    });
    return { quarter, check };
  });
  const quartersRow = el(
    'div',
    { class: 'offset-quarter-grid' },
    quarterChecks.map(({ quarter, check }) =>
      el('label', { class: 'check offset-quarter-pill' }, [check, el('span', { text: `Q${quarter + 1}` })]),
    ),
  );
  const bearingInputs = {
    boreRotation: el('input', { type: 'number', step: '1', class: 'form-control support-matrix-num', 'aria-label': 'Quadrant rotation (degrees)' }),
    halfWidth: el('input', { type: 'number', min: '0.01', step: 'any', class: 'form-control support-matrix-num', 'aria-label': 'Shoulder half width (mm)' }),
    halfHeight: el('input', { type: 'number', min: '0.01', step: 'any', class: 'form-control support-matrix-num', 'aria-label': 'Shoulder half height (mm)' }),
  };
  bearingInputs.boreRotation.addEventListener('input', () =>
    actions.updateBearing({ bore_rotation_deg: numericValue(bearingInputs.boreRotation, 0) }),
  );
  bearingInputs.halfWidth.addEventListener('input', () =>
    actions.updateBearing({ seat_half_width_mm: numericValue(bearingInputs.halfWidth, 0) }),
  );
  bearingInputs.halfHeight.addEventListener('input', () =>
    actions.updateBearing({ seat_half_height_mm: numericValue(bearingInputs.halfHeight, 0) }),
  );
  const tailArea = el('div', { class: 'offset-tail-body', hidden: '' });
  const tailNoNote = el('p', {
    class: 'hint offset-status-note',
    text: 'The shaft stops at the back of the bore. Click Finish shaft contact when ready.',
  });
  const tailNoButton = el('button', { class: 'seg-btn', type: 'button', text: 'No (ends at bore)' });
  const tailYesButton = el('button', { class: 'seg-btn', type: 'button', text: 'Yes, reaches another face' });
  tailNoButton.addEventListener('click', () => actions.setTailEnabled(false));
  tailYesButton.addEventListener('click', () => actions.setTailEnabled(true));
  const tailChip = el('div', { class: 'support-face-pills' });
  const tailFaceList = el('div', { class: 'face-picker-list' });
  const tailPreviewStatus = el('div', { class: 'offset-tail-verdict', role: 'status' });
  const tailDepthMeta = el('div', { class: 'hint offset-tail-depth-meta' });
  const tailPreviewLegend = el('div', { class: 'tail-preview-legend' }, [
    el('span', { class: 'tail-ghost-key', text: 'Ghost: shaft' }),
    el('span', { class: 'tail-candidate-key', text: 'Cyan: nearby contact' }),
    el('span', { class: 'tail-overlap-key', text: 'Red: geometric overlap' }),
  ]);

  let lastTailContext = { spec: null, model: null, faceId: null, boreDepth: 0, captureMm: 2, orientation: null };
  const tailInputs = {
    length: el('input', { type: 'number', min: '0.01', step: '0.5', class: 'form-control support-matrix-num', 'aria-label': 'Shaft reach from shoulder (mm)' }),
    lengthRange: el('input', { type: 'range', min: '0', max: '100', step: '0.5', class: 'offset-tail-slider', 'aria-label': 'Adjust shaft reach in 3D' }),
    capture: el('input', { type: 'number', min: '0.01', step: '0.5', class: 'form-control support-matrix-num', 'aria-label': 'Radial search margin (mm)' }),
  };
  const tailFitBtn = el('button', {
    type: 'button',
    class: 'tool-btn conn-foot-btn',
    text: 'Fit to face',
    title: 'Set shaft reach to touch this face without penetrating into the part',
    hidden: '',
    onclick: () => {
      const { spec, model, faceId, boreDepth, captureMm, orientation } = lastTailContext;
      const reach = shaftFaceReachMm(spec, model, faceId, captureMm, orientation);
      if (reach && reach.fitLengthMm != null && reach.fitLengthMm > boreDepth) {
        actions.updateTail({ length_mm: reach.fitLengthMm });
      }
    },
  });
  tailInputs.length.addEventListener('input', () => {
    const val = numericValue(tailInputs.length, 0);
    if (val >= 0) {
      tailInputs.lengthRange.value = String(val);
      actions.updateTail({ length_mm: val });
    }
  });
  tailInputs.lengthRange.addEventListener('input', () => {
    const val = Number(tailInputs.lengthRange.value);
    if (Number.isFinite(val) && val > 0) {
      tailInputs.length.value = String(val);
      actions.updateTail({ length_mm: val });
    }
  });
  attachWheelStep(
    tailInputs.length,
    (base, direction) => Math.max(0.5, Math.round((base + direction * 0.5) * 10) / 10),
    (next) => actions.updateTail({ length_mm: next }),
  );
  tailInputs.capture.addEventListener('input', () => actions.updateTail({ capture_mm: numericValue(tailInputs.capture, 0) }));
  const tailSearchSummary = el('summary', { text: 'Search margin · 2 mm' });
  tailArea.append(
    el('table', { class: 'setup-prop-matrix support-prop-matrix' }, [
      el('tbody', {}, [
        el('tr', {}, [
          el('th', { class: 'setup-matrix-label', text: 'Contact face' }),
          el('td', { class: 'support-matrix-cell' }, [tailChip]),
        ]),
        el('tr', {}, [
          el('th', { class: 'setup-matrix-label', text: 'Shaft reach' }),
          el('td', { class: 'support-matrix-cell' }, [
            el('div', { class: 'support-matrix-inline' }, [
              tailInputs.length,
              el('span', { class: 'hint', text: 'mm' }),
              tailFitBtn,
            ]),
            tailInputs.lengthRange,
            tailDepthMeta,
          ]),
        ]),
      ]),
    ]),
    tailPreviewStatus,
    tailPreviewLegend,
    el('details', { class: 'conn-manual-ids' }, [
      tailSearchSummary,
      el('div', { class: 'offset-tail-adv' }, [
        el('div', { class: 'support-matrix-inline' }, [
          el('span', { class: 'hint', text: 'Radial search margin' }),
          tailInputs.capture,
          el('span', { class: 'hint', text: 'mm' }),
        ]),
        el('p', {
          class: 'hint offset-status-note',
          text: 'Looks for nearby points on the selected face without changing shaft diameter.',
        }),
      ]),
    ]),
    el('details', { class: 'conn-manual-ids' }, [
      el('summary', { text: 'Assign by CAD face ID' }),
      tailFaceList,
    ]),
  );
  const tailContactArea = el('div', { class: 'offset-section-stack' }, [
    el('div', { class: 'segmented', role: 'group', 'aria-label': 'Shaft-end contact' }, [
      tailNoButton,
      tailYesButton,
    ]),
    tailNoNote,
    tailArea,
  ]);
  const shoulderArea = el('div', { class: 'offset-section-stack' }, [
    el('table', { class: 'setup-prop-matrix support-prop-matrix' }, [
      el('tbody', {}, [
        el('tr', {}, [
          el('th', { class: 'setup-matrix-label', text: 'Shoulder face' }),
          el('td', { class: 'support-matrix-cell' }, [shoulderChip]),
        ]),
        el('tr', {}, [
          el('th', { class: 'setup-matrix-label', text: 'Contact pad' }),
          el('td', { class: 'support-matrix-cell support-matrix-inline' }, [
            shoulderStatus,
            boreFlipButton,
          ]),
        ]),
      ]),
    ]),
    el('details', { class: 'conn-manual-ids' }, [
      el('summary', { text: 'Assign by CAD face ID' }),
      shoulderFaceList,
    ]),
  ]);
  const contactArea = el('div', { class: 'offset-section-stack' }, [
    el('div', { class: 'offset-subhead' }, [
      el('span', { class: 'setup-matrix-label', text: 'Bore contact quadrants' }),
      el('button', {
        class: 'help-q',
        type: 'button',
        'aria-label': 'Explain bore contact quadrants',
        title: 'Explain bore contact quadrants',
        dataset: { glossary: 'bore-contact-quadrants' },
      }, [icon('circle-question-mark', { size: 13 })]),
    ]),
    quartersRow,
    el('p', { class: 'hint offset-status-note', text: 'Match Q1–Q4 around the bore in 3D. Dim arcs are excluded from contact.' }),
    el('table', { class: 'setup-prop-matrix support-prop-matrix' }, [
      el('tbody', {}, [
        el('tr', {}, [
          el('th', { class: 'setup-matrix-label', text: 'Quadrant angle' }),
          el('td', { class: 'support-matrix-cell support-matrix-inline' }, [
            bearingInputs.boreRotation,
            el('span', { class: 'hint', text: '°' }),
          ]),
        ]),
        el('tr', {}, [
          el('th', { class: 'setup-matrix-label', text: 'Half width' }),
          el('td', { class: 'support-matrix-cell support-matrix-inline' }, [
            bearingInputs.halfWidth,
            el('span', { class: 'hint', text: 'mm' }),
          ]),
        ]),
        el('tr', {}, [
          el('th', { class: 'setup-matrix-label', text: 'Half height' }),
          el('td', { class: 'support-matrix-cell support-matrix-inline' }, [
            bearingInputs.halfHeight,
            el('span', { class: 'hint', text: 'mm' }),
          ]),
        ]),
      ]),
    ]),
  ]);
  offsetArea.append(
    offsetIntro,
    boreFrameArea,
    armHint,
    armRows,
    armButtonsRow,
    rotationField,
    offsetPreview,
    suggestArea,
    shoulderArea,
    contactArea,
    tailContactArea,
  );

  const kindSelect = el('select', { class: 'form-control', id: 'loadKind' }, [
    el('option', { value: 'force', text: 'Force' }),
    el('option', { value: 'mass', text: 'Object weight' }),
    el('option', { value: 'pressure', text: 'Pressure (advanced)' }),
    el('option', { value: 'torque', text: 'Applied torque' }),
  ]);
  kindSelect.addEventListener('change', () => {
    actions.editPhysical((physical) => switchLoadKind(physical, kindSelect.value));
  });
  const unitSelect = el('select', { class: 'form-control', id: 'loadUnit' });
  unitSelect.addEventListener('change', () => {
    actions.editPhysical((physical) => switchLoadUnit(physical, unitSelect.value));
  });
  const amountLabelSpan = el('span', { text: 'Load amount' });
  const inputs = {
    amount: el('input', { type: 'number', min: '0.001', step: 'any', class: 'form-control' }),
    multiplier: el('input', { type: 'number', min: '0.01', step: 'any', class: 'form-control' }),
    dx: el('input', { type: 'number', step: '0.1', class: 'form-control' }),
    dy: el('input', { type: 'number', step: '0.1', class: 'form-control' }),
    dz: el('input', { type: 'number', step: '0.1', class: 'form-control' }),
    mesh: el('input', { type: 'number', min: '0.1', step: 'any', class: 'form-control' }),
    threads: el('input', { type: 'number', min: '1', max: '64', step: '1', class: 'form-control' }),
    dofLimit: el('input', { type: 'number', min: '1', step: '1', class: 'form-control' }),
  };
  const numberHandler = (compose) => () => actions.editPhysical(compose());
  inputs.amount.addEventListener('input', () =>
    actions.editPhysical((physical) =>
      setLoadDisplayAmount(physical, numericValue(inputs.amount, 0.001)),
    ),
  );
  inputs.multiplier.addEventListener('input', numberHandler(() => ({ multiplier: numericValue(inputs.multiplier, 0.01) })));
  const directionHandler = () =>
    actions.editPhysical({
      direction: [
        numericValue(inputs.dx, 0),
        numericValue(inputs.dy, 0),
        numericValue(inputs.dz, 0),
      ],
    });
  inputs.dx.addEventListener('input', directionHandler);
  inputs.dy.addEventListener('input', directionHandler);
  inputs.dz.addEventListener('input', directionHandler);
  const downButton = el('button', { class: 'tool-btn', type: 'button', text: 'Use downward (0, 0, −1)' });
  downButton.addEventListener('click', () => actions.editPhysical({ direction: [0, 0, -1] }));
  const selfWeight = el('input', { type: 'checkbox', id: 'selfWeightCheck' });
  selfWeight.addEventListener('change', () => actions.editPhysical({ self_weight: selfWeight.checked }));
  const loadTotal = el('div', { class: 'load-total' });
  const directionReadout = el('div', { class: 'hint' });
  const loadsOptions = el('div', {}, [
    el('div', { class: 'form-label summary-label-wrap' }, [
      'Load arrangement', glossaryButton('Load arrangement', 'load-arrangement'),
    ]),
    el('div', { class: 'segmented load-arrangement-seg', role: 'group', 'aria-label': 'Load arrangement' }, [
      directModeButton,
      offsetModeButton,
      prescribedModeButton,
      interferenceModeButton,
    ]),
    modeHint,
    editOffsetButton,
    editArmsButton,
    assemblyHint,
    el('div', { class: 'setup-task-actions' }, [loadFacesLabel, clearLoads]), loadChips,
  ]);
  const supportOptions = el('div', {}, [
    el('div', { class: 'setup-task-actions' }, [
      el('div', { class: 'form-label', text: 'Mounting faces' }), clearSupports,
    ]),
    fixedChips,
    pinnedChips,
    slidingChips,
    pointOptions,
  ]);
  const manualFaces = el('details', {}, [
      el('summary', { text: 'Select faces by CAD ID' }),
      faceListHint,
  ]);
  const faceFilter = el('input', { class: 'form-control', type: 'search', inputmode: 'numeric', placeholder: 'Filter by face ID', 'aria-label': 'Filter by face ID' });
  manualFaces.append(faceFilter, faceList);
  faceFilter.addEventListener('input', () => actions.render());
  manualFaces.addEventListener('toggle', () => {
    if (manualFaces.open) actions.render();
  });
  const loadValues = el('div', {}, [
    offsetArea,
    el('div', { class: 'two-col' }, [
      el('label', { class: 'field-label' }, [el('span', { text: 'Load mechanism' }), kindSelect]),
      el('label', { class: 'field-label' }, [el('span', { text: 'Display unit' }), unitSelect]),
    ]),
    el('div', { class: 'two-col' }, [
      el('label', { class: 'field-label' }, [amountLabelSpan, inputs.amount]),
      fieldWithGlossary('Multiply load by', inputs.multiplier, 'load-multiplier'),
    ]),
    el('div', { class: 'field-label' }, [
      el('span', { class: 'summary-label-wrap' }, [
        el('span', { text: 'Direction' }),
        glossaryButton('Direction', 'load-direction'),
      ]),
      el('div', { class: 'three-col' }, [inputs.dx, inputs.dy, inputs.dz]),
    ]),
    downButton,
    el('label', { class: 'check' }, [selfWeight, el('span', { text: 'Include this part’s own weight' })]),
    loadTotal,
    directionReadout,
  ]);
  const assemblyLoadAmount = el('p', { class: 'hint', hidden: '' });
  loadValues.append(assemblyLoadAmount);
  const selfWeightSummary = el('input', { type: 'checkbox' });
  selfWeightSummary.addEventListener('change', () => actions.editPhysical({ self_weight: selfWeightSummary.checked }));
  const selfWeightCard = el('div', { class: 'conn-summary-card', hidden: '' }, [
    el('div', { class: 'conn-summary-title', text: 'Load summary' }),
    el('p', { class: 'conn-summary-line' }),
    el('label', { class: 'check' }, [
      selfWeightSummary,
      el('span', { text: 'Include this part’s own weight' }),
      glossaryButton('Self-weight', 'self-weight'),
    ]),
  ]);
  const loadScopeGesture = el('li', {}, [el('strong', { text: 'Ctrl + left-click:' }), ' select bodies to limit Shift-matching']);
  const motionPreview = el('div', { class: 'motion-preview', hidden: '' });
  const loadsSummaryCard = el('div', { class: 'connection-controls', hidden: '' }, [
    motionPreview,
    selfWeightCard,
    el('div', { class: 'conn-gesture-card' }, [
      el('div', { class: 'conn-summary-title', text: '3D viewport gestures' }),
      el('ul', { class: 'conn-gesture-list' }, [
        el('li', {}, [el('strong', { text: 'Right-click face:' }), ' open load & annotate menu']),
        el('li', {}, [el('strong', { text: 'Left-click face:' }), ' add / remove on active load']),
        el('li', {}, [el('strong', { text: 'Shift + left-click:' }), ' match symmetric faces']),
        loadScopeGesture,
        el('li', {}, [el('strong', { text: 'Alt + click:' }), ' clear loaded faces']),
        el('li', {}, [el('strong', {}, ['Alt + ', icon('eye', { size: 12 }), ':']), ' solo load in 3D view']),
      ]),
    ]),
  ]);
  const supportsSummaryLine = el('p', { class: 'conn-summary-line' });
  const supportScopeGesture = el('li', {}, [el('strong', { text: 'Ctrl + left-click' }), ' scopes face matching to selected assembly bodies']);
  const supportGestureList = el('ul', { class: 'conn-gesture-list' }, [
    el('li', {}, [el('strong', { text: 'Right-click face:' }), ' open support & annotate menu']),
    el('li', {}, [el('strong', { text: 'Shift + click:' }), ' match symmetric faces or split bore halves']),
    supportScopeGesture,
    el('li', {}, [el('strong', { text: 'Alt + click:' }), ' clear support selections']),
  ]);
  const supportsSummaryCard = el('div', { class: 'connection-controls', hidden: '' }, [
    el('div', { class: 'conn-summary-card' }, [
      el('div', { class: 'conn-summary-title', text: 'Support summary' }),
      supportsSummaryLine,
    ]),
    el('div', { class: 'conn-gesture-card', 'data-support-gestures': 'default' }, [
      el('div', { class: 'conn-summary-title', text: '3D viewport gestures' }),
      supportGestureList,
    ]),
  ]);
  loadsCard.append(loadsOptions, loadsSummaryCard, supportOptions, supportsSummaryCard, manualFaces, loadValues);

  // Card 4: mesh & solver
  const solverCard = card('Block 4 · Mesh & solver', 'solver-choice', null, null, true);
  const solverSelect = el('select', { class: 'form-control', id: 'solverSelect' });
  solverSelect.addEventListener('change', () => actions.editPhysical({ solver: solverSelect.value }));
  const solverHint = el('p', { class: 'hint', hidden: '' });
  const meshHintText = el('span');
  let suggestedMeshMm = null;
  let lastMeshHintKey = '';
  const meshHintApply = el('button', {
    type: 'button',
    class: 'text-button',
    text: 'Use recommended',
    hidden: '',
    onclick: () => {
      if (Number.isFinite(suggestedMeshMm) && suggestedMeshMm > 0) {
        actions.editPhysical({ mesh_mm: suggestedMeshMm });
      }
    },
  });
  const meshHint = el('p', { class: 'hint', hidden: '' }, [meshHintText, ' ', meshHintApply]);
  const dofRow = fieldWithGlossary('Movement-value limit (built-in solver)', inputs.dofLimit, 'dof');
  inputs.mesh.addEventListener('input', () => actions.editPhysical({ mesh_mm: numericValue(inputs.mesh, 0.1) }));
  inputs.threads.addEventListener('input', () => actions.editPhysical({ threads: Math.round(numericValue(inputs.threads, 1)) }));
  inputs.dofLimit.addEventListener('input', () => actions.editPhysical({ dof_limit: Math.round(numericValue(inputs.dofLimit, 1)) }));

  // Optional local mesh refinement, enabled explicitly. Enabling derives
  // defaults from the current mesh but never pre-selects a face.
  const refineToggle = el('input', { type: 'checkbox', id: 'refineToggle' });
  refineToggle.addEventListener('change', () => {
    actions.setRefinementEnabled(refineToggle.checked);
  });
  const refineSummary = el('p', { class: 'hint', hidden: '' });
  const refineEdit = el('button', { class: 'text-button', type: 'button', text: 'Edit local refinement', hidden: '' });
  refineEdit.addEventListener('click', () => actions.beginRefinement());
  const refineArea = el('div', { class: 'refine-area', hidden: '' });
  const refineInputs = {
    size: el('input', { type: 'number', min: '0.01', step: 'any', class: 'form-control' }),
    distance: el('input', { type: 'number', min: '0.01', step: 'any', class: 'form-control' }),
  };
  refineInputs.size.addEventListener('input', () => {
    actions.editPhysical((physical) => updateRefinement(physical, { size_mm: numericValue(refineInputs.size, 0.01) }));
  });
  refineInputs.distance.addEventListener('input', () => {
    actions.editPhysical((physical) => updateRefinement(physical, { distance_mm: numericValue(refineInputs.distance, 0.01) }));
  });
  const refinedChips = el('div', { class: 'face-chip-list' });
  const refinedFaceList = el('div', { class: 'face-picker-list' });
  const refinementFilter = el('input', { class: 'form-control', type: 'search', inputmode: 'numeric',
    placeholder: 'Filter by face ID', 'aria-label': 'Filter refinement faces by ID' });
  const refinementManual = el('details', {}, [
    el('summary', { text: 'Pick faces by CAD ID' }), refinementFilter, refinedFaceList,
  ]);
  refinementManual.addEventListener('toggle', () => {
    if (refinementManual.open) actions.render();
  });
  refinementFilter.addEventListener('input', () => actions.render());
  refineArea.append(
    el('div', { class: 'two-col' }, [
      fieldWithGlossary('Local size · mm', refineInputs.size, 'local-refinement'),
      el('label', { class: 'field-label' }, [el('span', { text: 'Transition distance · mm' }), refineInputs.distance]),
    ]),
    el('div', { class: 'form-label', text: 'Faces to refine (a face can also be fixed or loaded)' }),
    refinedChips,
    refinementManual,
  );

  const calculateButton = el('button', { class: 'primary-action-btn', type: 'button' }, [
    icon('play', { size: 13 }),
    'Calculate',
  ]);
  let lastCalculateBusy = false;
  calculateButton.addEventListener('click', () => actions.submitRun());
  const issuesList = el('ul', { class: 'issues-list' });
  const saveStatus = el('p', { class: 'hint save-status' });
  const retrySave = el('button', { class: 'tool-btn', type: 'button', text: 'Retry saving this draft', hidden: '' });
  retrySave.addEventListener('click', () => actions.retryDraftSave());
  const conflictBanner = el('div', { class: 'conflict-banner', hidden: '' }, [
    el('span', { class: 'conflict-text' }),
    el('button', {
      class: 'tool-btn',
      type: 'button',
      text: 'Reload server draft',
    }),
  ]);
  conflictBanner.lastElementChild.addEventListener('click', () => actions.resolveConflict());
  solverCard.append(
    el('label', { class: 'field-label' }, [el('span', { text: 'Solver adapter' }), solverSelect]),
    solverHint,
    fieldWithGlossary('Mesh size · mm', inputs.mesh, 'choosing-mesh-size'),
    meshHint,
    el('label', { class: 'check' }, [refineToggle, el('span', { text: 'Refine mesh near selected faces' })]),
    refineArea,
    refineSummary,
    refineEdit,
    fieldWithGlossary('Worker threads', inputs.threads, 'workers'),
    dofRow,
    issuesList,
    calculateButton,
    saveStatus,
    retrySave,
    conflictBanner,
  );

  geometryCard.id = 'setupGeometry';
  materialCard.id = 'setupMaterial';
  loadsCard.id = 'setupLoads';
  const assemblyOptionsRoot = el('section', { hidden: '' });
  const assemblySetupOptions = createAssemblySetupOptions(assemblyOptionsRoot, actions);
  solverCard.id = 'setupSolver';
  root.append(geometryCard, faceEditsCard, materialCard, loadsCard, solverCard);

  function chipList(container, faces, role) {
    container.textContent = '';
    if (!faces.length) {
      container.append(el('span', { class: 'hint', text: 'None selected yet.' }));
      return;
    }
    for (const faceId of faces) {
      const chipLabel = `Remove ${role === 'fixed' ? 'fixed' : 'loaded'} face ${faceId}`;
      const chip = el('span', { class: `face-chip ${role === 'fixed' ? 'fixed-chip' : 'load-chip'}` }, [
        icon(role === 'fixed' ? 'lock' : 'arrow-down', { size: 11 }),
        `Face ${faceId}`,
        el('button', { class: 'chip-del', type: 'button', 'aria-label': chipLabel, title: chipLabel }, [
          icon('x', { size: 11 }),
        ]),
      ]);
      chip.lastElementChild.addEventListener('click', () => actions.removeFaceRole(role, faceId));
      container.append(chip);
    }
  }

  const SUPPORT_CHIP_STYLE = {
    pinned_hole: { icon: 'arrow-left-right', label: 'Pinned hole' },
    sliding_plane: { icon: 'layers', label: 'Sliding plane' },
  };

  /** Pinned-hole / sliding-plane role chips; hidden while the role has no faces. */
  function supportChipList(container, faces, role) {
    container.textContent = '';
    container.hidden = !faces.length;
    const style = SUPPORT_CHIP_STYLE[role];
    for (const faceId of faces) {
      const chipLabel = `Remove ${style.label.toLowerCase()} ${faceId}`;
      const chip = el('span', { class: 'face-chip fixed-chip' }, [
        icon(style.icon, { size: 11 }),
        `${style.label} ${faceId}`,
        el('button', { class: 'chip-del', type: 'button', 'aria-label': chipLabel, title: chipLabel }, [
          icon('x', { size: 11 }),
        ]),
      ]);
      chip.lastElementChild.addEventListener('click', () =>
        actions.editPhysical((physical) => selectSupportFace(physical, faceId, role)),
      );
      container.append(chip);
    }
  }

  function renderFacePicker(state) {
    const focusedFaceId = faceList.contains(document.activeElement)
      ? document.activeElement.dataset.faceId
      : null;
    faceList.textContent = '';
    const physical = state.draft?.physical;
    const active = physical?.additional_loads.find(({ id }) => id === state.setupTask?.activeLoad);
    const loadedFaces = active?.faces ?? physical?.load_faces;
    const query = faceFilter.value.trim();
    const matching = (state.model?.faces ?? []).filter(({ id }) => !query || String(id).startsWith(query));
    let restoreButton = null;
    for (const face of matching.slice(0, 36)) {
      const fixed = physical?.fixed_faces.includes(face.id);
      const loaded = loadedFaces?.includes(face.id);
      const pinned = physical?.pinned_hole_faces.includes(face.id);
      const sliding = physical?.sliding_plane_faces.includes(face.id);
      const marked = fixed ? ' fixed-chip' : loaded ? ' load-chip' : pinned || sliding ? ' refined-chip' : '';
      const guidance = state.mountingStep ? MOUNTING_GUIDANCE[state.mountingStep]
        : OFFSET_GUIDANCE[state.offsetStep];
      const fallbackHint = state.setupTask?.kind === 'supports'
        ? 'Left-click or Enter: sliding plane; right-click: fixed face; middle-click: pinned hole.'
        : 'Left-click: direct load; right-click: fixed face; middle-click: pinned hole when configured.';
      const supportHint = guidance
        ? [...guidance.mouse.map(([button, action]) => `${button}: ${action}`), guidance.mouseNote].filter(Boolean).join(' ')
        : fallbackHint;
      const button = el('button', {
        class: `face-pick-button${marked}`,
        type: 'button',
        dataset: { faceId: String(face.id) },
        title: `${face.type ?? 'CAD face'} · ${supportHint}`,
        text: `Face ${face.id} · ${face.type ?? 'Surface'}`,
      });
      button.addEventListener('click', () => actions.pickFace(face.id, 0));
      button.addEventListener('auxclick', (event) => {
        if (event.button === 1) { event.preventDefault(); actions.pickFace(face.id, 1); }
      });
      button.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        // The app owns contextual gestures: shoulder during bore setup,
        // coupled/fixed support only in the appropriate support context.
        actions.pickFace(face.id, 2);
      });
      if (focusedFaceId === String(face.id)) restoreButton = button;
      faceList.append(button);
    }
    if (matching.length > 36) faceList.append(el('p', { class: 'hint', text: 'Showing 36 faces. Enter an ID to narrow the list.' }));
    if (restoreButton) restoreButton.focus();
  }

  function refinedChipList(container, faces) {
    container.textContent = '';
    if (!faces.length) {
      container.append(el('span', { class: 'hint', text: 'Left-click faces on the model to add local refinement.' }));
      return;
    }
    for (const faceId of faces) {
      const chipLabel = `Remove refinement face ${faceId}`;
      const chip = el('span', { class: 'face-chip refined-chip' }, [
        icon('target', { size: 11 }),
        `Face ${faceId}`,
        el('button', { class: 'chip-del', type: 'button', 'aria-label': chipLabel, title: chipLabel }, [
          icon('x', { size: 11 }),
        ]),
      ]);
      chip.lastElementChild.addEventListener('click', () => actions.toggleRefinedFace(faceId));
      container.append(chip);
    }
  }

  function renderRefinedFacePicker(state) {
    refinedFaceList.textContent = '';
    const refinement = state.draft?.physical?.mesh_refinement;
    const query = refinementFilter.value.trim();
    const matching = (state.model?.faces ?? []).filter(({ id }) => !query || String(id).startsWith(query));
    for (const face of matching.slice(0, 36)) {
      const refined = refinement?.faces.includes(face.id) === true;
      const area = Number.isFinite(face.area_mm2) ? ` · ${formatArea(face.area_mm2)}` : '';
      const button = el('button', {
        class: `face-pick-button${refined ? ' refined-chip' : ''}`,
        type: 'button',
        title: `${face.type ?? 'CAD face'}${area} · click to add or remove local refinement`,
        text: `Face ${face.id} · ${face.type ?? 'Surface'}${area}`,
      });
      button.addEventListener('click', (event) => actions.toggleRefinedFace(face.id, event.shiftKey));
      refinedFaceList.append(button);
    }
    if (matching.length > 36)
      refinedFaceList.append(el('p', { class: 'hint', text: 'Showing 36 faces. Enter an ID to narrow the list.' }));
  }

  /** Only real flat CAD faces are eligible print-bed candidates. */
  function renderBedFacePicker(state, selectedFace) {
    bedFaceList.textContent = '';
    const flatFaces = (state.model?.faces ?? []).filter((face) => face.type === 'Plane' && !face.cavity);
    if (!flatFaces.length) {
      bedFaceList.append(
        el('p', { class: 'hint', text: 'This geometry has no flat CAD faces, so no print bed can be chosen.' }),
      );
      return;
    }
    for (const face of flatFaces) {
      const area = Number.isFinite(face.area_mm2) ? ` · ${formatArea(face.area_mm2)}` : '';
      const selected = face.id === selectedFace;
      const button = el('button', {
        class: `face-pick-button${selected ? ' refined-chip' : ''}`,
        type: 'button',
        title: `${face.type}${area} · click to use as the print bed`,
        text: `Face ${face.id} · ${face.type}${area}`,
      });
      button.addEventListener('click', () => actions.pickBedFace(face.id));
      bedFaceList.append(button);
    }
  }

  /** Format a 3D point or null-ish value for readouts. */
  function pointText(point) {
    return Array.isArray(point) && point.every(Number.isFinite)
      ? `(${point.map((value) => formatNumber(value, 2)).join(', ')})`
      : '—';
  }

  /**
   * Rebuild the arm editor rows only when the arm count changes; value-only
   * edits project through setInput into the retained inputs so a focused
   * field never loses DOM focus during physical re-renders. Updates read the
   * current physical record through pure state functions, so no stale
   * render-time spec is captured.
   */
  /** @type {{count: number, rows: Array<Object>, spec: Object|null}} */
  let armEditor = { count: -1, rows: [], spec: null };

  function buildArmEditor(count) {
    armRows.textContent = '';
    armEditor = { count, rows: [], spec: null };
    const table = el('table', { class: 'setup-prop-matrix support-prop-matrix offset-arm-matrix' });
    const tbody = el('tbody');
    for (let index = 0; index < count; index += 1) {
      const lengthInput = el('input', {
        type: 'number',
        min: '0.01',
        step: 'any',
        class: 'form-control support-matrix-num',
        'aria-label': `Arm ${index + 1} length (mm)`,
      });
      lengthInput.addEventListener('change', () => {
        const value = numericValue(lengthInput, 10);
        actions.editPhysical((physical) => {
          const lengths = [...(physical.offset_load?.lengths_mm ?? [])];
          while (lengths.length < count) lengths.push(10);
          lengths[index] = value;
          return updateOffsetSpec(physical, { lengths_mm: lengths });
        });
      });
      attachWheelStep(
        lengthInput,
        (base, direction) => {
          const next = base + direction;
          return next > 0 ? next : 0.01; // arm lengths stay positive
        },
        (next) => {
          // One update per wheel event, built from the real rendered spec.
          const lengths = [...(armEditor.spec?.lengths_mm ?? [])];
          while (lengths.length < armEditor.count) lengths.push(10);
          lengths[index] = next;
          actions.updateOffsetAssembly({ lengths_mm: lengths });
        },
      );
      const row = { length: lengthInput };
      tbody.append(
        el('tr', {}, [
          el('th', { class: 'setup-matrix-label', text: `Arm ${index + 1} length` }),
          el('td', { class: 'support-matrix-cell support-matrix-inline' }, [
            lengthInput,
            el('span', { class: 'hint', text: 'mm' }),
          ]),
        ]),
      );
      if (index > 0) {
        const angleInput = el('input', {
          type: 'number',
          min: '0',
          max: '180',
          step: '1',
          class: 'form-control support-matrix-num',
          'aria-label': `Joint ${index} angle (degrees)`,
        });
        angleInput.addEventListener('change', () => {
          const value = numericValue(angleInput, 90);
          actions.editPhysical((physical) => {
            const spec = physical.offset_load;
            if (!spec) return physical;
            const lengths = spec.lengths_mm ?? [];
            const angles = [...(spec.angles_deg ?? [])];
            while (angles.length < lengths.length - 1) angles.push(90);
            angles[index - 1] = value;
            return updateOffsetSpec(physical, { angles_deg: angles });
          });
        });
        attachWheelStep(
          angleInput,
          (base, direction) => Math.min(180, Math.max(0, base + direction)),
          (next) => {
            const angles = [...(armEditor.spec?.angles_deg ?? [])];
            while (angles.length < armEditor.count - 1) angles.push(90);
            angles[index - 1] = next;
            actions.updateOffsetAssembly({ angles_deg: angles });
          },
        );
        const sideSelect = el('select', { class: 'form-control offset-side-select', 'aria-label': `Joint ${index} bend side` }, [
          el('option', { value: '1', text: 'Side +1' }),
          el('option', { value: '-1', text: 'Side −1' }),
        ]);
        sideSelect.addEventListener('change', () => {
          actions.editPhysical((physical) => {
            const spec = physical.offset_load;
            if (!spec) return physical;
            const sides = [...(spec.bend_sides ?? [1, 1])];
            while (sides.length < 2) sides.push(1);
            sides[index - 1] = Number(sideSelect.value);
            return updateOffsetSpec(physical, { bend_sides: sides });
          });
        });
        row.angle = angleInput;
        row.side = sideSelect;
        tbody.append(
          el('tr', {}, [
            el('th', { class: 'setup-matrix-label', text: `Joint ${index}` }),
            el('td', { class: 'support-matrix-cell support-matrix-inline' }, [
              angleInput,
              el('span', { class: 'hint', text: '°' }),
              sideSelect,
            ]),
          ]),
        );
      }
      armEditor.rows.push(row);
    }
    table.append(tbody);
    armRows.append(table);
  }

  function renderArmEditor(spec) {
    const lengths = spec.lengths_mm ?? [];
    if (lengths.length !== armEditor.count) buildArmEditor(lengths.length);
    armEditor.spec = spec;
    armEditor.rows.forEach((row, index) => {
      setInput(row.length, lengths[index]);
      setInput(row.angle, (spec.angles_deg ?? [])[index - 1]);
      setInput(row.side, String((spec.bend_sides ?? [1, 1])[index - 1] ?? 1));
    });
    armAddButton.disabled = lengths.length >= 3;
    armRemoveButton.disabled = lengths.length <= 1;
    setInput(rotationInput, spec.rotation_deg ?? 0);
  }

  /** Only real flat CAD faces are eligible shoulder faces. */
  function renderShoulderFacePicker(state, selected) {
    shoulderFaceList.textContent = '';
    const flatFaces = (state.model?.faces ?? []).filter((face) => face.type === 'Plane');
    if (!flatFaces.length) {
      shoulderFaceList.append(
        el('p', { class: 'hint', text: 'This geometry has no flat CAD faces for a shoulder.' }),
      );
      return;
    }
    for (const face of flatFaces) {
      const area = Number.isFinite(face.area_mm2) ? ` · ${formatArea(face.area_mm2)}` : '';
      const button = el('button', {
        class: `face-pick-button${selected.includes(face.id) ? ' refined-chip' : ''}`,
        type: 'button',
        title: `${face.type}${area} · click to use as the shaft shoulder`,
        text: `Face ${face.id} · ${face.type}${area}`,
      });
      button.addEventListener('click', () => actions.pickShoulderFace(face.id));
      shoulderFaceList.append(button);
    }
  }

  function renderTailFacePicker(state) {
    tailFaceList.textContent = '';
    for (const face of state.model?.faces ?? []) {
      const button = el('button', {
        class: 'face-pick-button',
        type: 'button',
        title: `${face.type ?? 'CAD face'} · click to use as the shaft-end face`,
        text: `Face ${face.id} · ${face.type ?? 'Surface'}`,
      });
      button.addEventListener('click', () => actions.setTailFace(face.id));
      tailFaceList.append(button);
    }
  }

  /**
   * Offset preview from the legacy pure geometry: assembly endpoint, the
   * shaft-axis torque for the canonical surface force, and apply buttons for
   * the suggested torque-canceling rotations. Previews only.
   */
  function renderOffsetPreview(physical, spec) {
    offsetPreview.textContent = '';
    suggestArea.textContent = '';
    const readySpec = viewerOffsetSpec(spec);
    if (!readySpec) return;
    const force = surfaceForceVector(physical);
    const points = offsetAssemblyPoints(readySpec);
    const end = points[points.length - 1];
    const lever = [
      end.x - readySpec.origin[0],
      end.y - readySpec.origin[1],
      end.z - readySpec.origin[2],
    ];
    const moment = cross(lever, force);
    const torque = dot(moment, readySpec.axis);
    offsetPreview.textContent =
      `Preview: load point (${[end.x, end.y, end.z].map((value) => formatNumber(value, 2)).join(', ')}) · ` +
      `shaft-axis torque ${formatNumber(torque)} N·mm. Preview only; the calculated run verifies contact equilibrium.`;
    if (Math.abs(torque) <= 1e-6) return;
    const suggestions = shaftRotationSuggestions(readySpec, force);
    if (!suggestions.length) return;
    suggestArea.append(
      el('p', { class: 'hint', text: 'Zero-torque assembly rotations:' }),
    );
    for (const angle of suggestions) {
      const button = el('button', {
        class: 'tool-btn',
        type: 'button',
        text: `Apply rotation ${formatNumber(angle)}°`,
      });
      button.addEventListener('click', () => actions.applyOffsetRotation(angle));
      suggestArea.append(button);
    }
  }

  /** Bed-face chip plus the normal/build-direction readout for verification. */
  function renderLayerStatus(orientation) {
    layerStatus.textContent = '';
    layerDirection.textContent = '';
    flipButton.disabled = true;
    if (orientation && Number.isInteger(orientation.face) && Array.isArray(orientation.build_direction) && orientation.build_direction.every(Number.isFinite)) {
      const chip = el('span', { class: 'face-chip refined-chip' }, [
        icon('layers', { size: 11 }),
        `Face ${orientation.face}`,
        el('button', { class: 'chip-del', type: 'button', 'aria-label': 'Clear print-bed face', title: 'Clear print-bed face' }, [
          icon('x', { size: 11 }),
        ]),
      ]);
      chip.lastElementChild.addEventListener('click', () => actions.clearBedFace());
      layerStatus.append(chip);
      const build = orientation.build_direction.map((value) => formatNumber(value, 2)).join(', ');
      layerDirection.textContent = `Build direction (${build})`;
      flipButton.disabled = false;
    } else {
      layerStatus.append(
        el('span', { class: 'hint', text: 'No print-bed face yet. Pick a flat face on the part or choose one below.' }),
      );
    }
  }

  /**
   * Directional constants, their preset provenance, and an honest hint when
   * the chosen material carries no directional layer model.
   */
  function renderLayerProperties(state, physical, orientation) {
    const material = physical.material;
    const preset = (state.materials ?? []).find((entry) => entry.id === material?.id) ?? null;
    const compatible = Boolean(preset?.layer_model?.properties);
    const model = orientation.model ?? preset?.layer_model?.model;
    layerPropsHint.textContent = compatible
      ? `Directional stiffness${model ? ` · ${model}` : ''}`
      : 'This material has no directional layer model. Choose a material that provides layer-aware properties to complete the layer-aware setup.';
    for (const definition of layerPropertyDefs()) {
      layerPropRows[definition.key].update({ value: orientation.properties?.[definition.key] });
    }
    const body = layerProvenance.lastElementChild;
    body.textContent = '';
    const source = orientation.source ?? preset?.layer_model?.source;
    const assumptions = orientation.assumptions ?? preset?.layer_model?.assumptions;
    if (source)
      body.append(el('p', { class: 'hint', text: `Source: ${source}` }));
    if (assumptions)
      body.append(el('p', { class: 'hint', text: assumptions }));
    const basis = orientation.value_basis ?? preset?.layer_model?.value_basis ?? null;
    if (!basis) {
      if (!source && !assumptions)
        body.append(el('p', { class: 'hint', text: 'No per-value notes were recorded for this preset.' }));
      return;
    }
    const list = document.createElement('ul');
    list.className = 'issues-list';
    for (const definition of layerPropertyDefs()) {
      const basisText = basis[definition.key];
      if (!basisText) continue;
      const edited =
        compatible &&
        !basisText.toLowerCase().includes('user adjusted') &&
        typeof orientation.properties?.[definition.key] === 'number' &&
        orientation.properties[definition.key] !== preset.layer_model.properties[definition.key];
      list.append(el('li', { text: `${definition.label}: ${basisText}${edited ? ' · user adjusted' : ''}` }));
    }
    body.append(list);
  }

  return {
    render(state) {
      const draft = state.draft;
      const physical = draft?.physical;
      const geometryChanged = state.geometry?.id !== lastGeometryId;
      const assembly = Boolean(state.model?.assembly);
      const task = state.setupTask?.kind;
      const stageCards = [geometryCard, materialCard, loadsCard, solverCard];
      for (const stageCard of stageCards) {
        const summary = stageCard.querySelector(':scope > summary.lab-card-header');
        if (summary) summary.hidden = Boolean(task);
        stageCard.classList.toggle('setup-flat-card', Boolean(task));
        if (task) stageCard.open = true;
      }
      geometryDetails.hidden = Boolean(task && task !== 'geometry');
      printDetails.hidden = task !== 'print' || assembly;
      const assemblyHost = task === 'material' ? materialCard : geometryCard;
      if (assemblyRoot.parentElement !== assemblyHost) assemblyHost.append(assemblyRoot);
      const defaultColor = state.appearance.model_color;
      assemblyEditor.render(state.model, physical, state.materials ?? [], task,
        draft?.materialAppearance?.instances, defaultColor, draft?.connectionOrganization);
      partAppearance.root.hidden = !physical || assembly || task !== 'material';
      if (!partAppearance.root.hidden) partAppearance.render([draft.materialAppearance?.part], defaultColor);
      materialOptions.querySelector('summary').hidden = !assembly;
      materialOptions.classList.toggle('setup-plain-group', !assembly);
      materialOptions.hidden = assembly && task === 'material';
      if (!assembly) materialOptions.open = true;
      else if (geometryChanged) materialOptions.open = false;
      const offsetModeNow = physical?.offset_load != null;
      const loadsInWindow = task === 'loads' && !offsetModeNow && Boolean(state.model && physical);
      const supportsInWindow = task === 'supports' && !state.mountingStep && Boolean(state.model && physical);
      loadsOptions.hidden = task !== 'loads' || (loadsInWindow && assembly);
      loadValues.hidden = task !== 'loads' || loadsInWindow;
      loadsSummaryCard.hidden = !loadsInWindow;
      selfWeightCard.hidden = !loadsInWindow;
      loadScopeGesture.hidden = !assembly;
      if (loadsInWindow && physical) {
        const extraLoads = physical.additional_loads ?? [];
        const totalLoadFaces = (physical.load_faces?.length ?? 0) +
          extraLoads.reduce((sum, entry) => sum + (entry.faces?.length ?? 0), 0);
        const totalLoads = Number(Boolean(physical.load_faces?.length)) + extraLoads.length;
        selfWeightCard.querySelector('.conn-summary-line').textContent =
          `${totalLoads} ${totalLoads === 1 ? 'load' : 'loads'} · ${totalLoadFaces} ${totalLoadFaces === 1 ? 'face' : 'faces'}${physical.self_weight ? ' · +self-weight' : ''}`;
      }
      // On single-part direct load, hide chip wall inside loadsOptions while keeping Direct / Shaft toggle
      loadFacesLabel.parentElement.hidden = loadsInWindow;
      loadChips.hidden = loadsInWindow;
      supportOptions.hidden = task !== 'supports' || supportsInWindow;
      supportsSummaryCard.hidden = !supportsInWindow;
      supportScopeGesture.hidden = !assembly;
      if (supportsInWindow && physical) {
        supportsSummaryLine.textContent = supportSummaryParts(physical).join(' · ');
      }
      // Inside supportOptions on single-part, hide redundant chip lists & point fieldset when right window owns them
      clearSupports.parentElement.hidden = supportsInWindow;
      fixedChips.hidden = supportsInWindow;
      pinnedChips.hidden = supportsInWindow || !physical?.pinned_hole_faces?.length;
      slidingChips.hidden = supportsInWindow || !physical?.sliding_plane_faces?.length;
      pointOptions.hidden = supportsInWindow;
      manualFaces.hidden = loadsInWindow || supportsInWindow || !['supports', 'loads'].includes(task);
      const guidedSinglePrint = !assembly && task === 'print' && Boolean(state.setupTask?.guided);
      layerToggle.closest('label').hidden = assembly || guidedSinglePrint;
      layerOffNote.hidden = !guidedSinglePrint || Boolean(physical?.layer_orientation);
      selfWeight.closest('label').hidden = task !== 'loads';
      const optionsHost = task === 'solver' ? solverCard : loadsCard;
      if (assemblyOptionsRoot.parentElement !== optionsHost) optionsHost.append(assemblyOptionsRoot);
      assemblySetupOptions.render(state.model, physical, task, state.setupTask);
      offsetModeButton.hidden = assembly;
      interferenceModeButton.hidden = assembly;
      const draftChanged = draft?.id !== lastDraftId;
      lastDraftId = draft?.id ?? null;
      lastGeometryId = state.geometry?.id ?? null;

      importButton.hidden = Boolean(state.geometry?.id);
      const revisions = new Map();
      const studyGeometries = state.workspace.studies.find((study) => study.id === state.study?.id)?.geometries ?? [];
      const current = studyGeometries.find((geometry) => geometry.id === state.geometry?.id) ?? state.geometry;
      const faceEdits = faceEditsSummary(current);
      const hideFaceEdits = !state.draft || (Boolean(task) && task !== 'geometry');
      faceEditsCard.dataset.panelHidden = String(hideFaceEdits);
      faceEditsCard.hidden = hideFaceEdits || geometryCard.hidden;
      editFaces.disabled = !state.draft || !state.model;
      faceEditsBadge.textContent = faceEdits.badge;
      faceEditsBadge.classList.toggle('is-applied', faceEdits.hasEdits);
      faceEditsRows.textContent = '';
      if (faceEdits.rows.length) {
        faceEditsRows.append(...rows(faceEdits.rows));
        faceEditsRows.hidden = false;
      } else {
        faceEditsRows.hidden = true;
      }
      faceEditsHint.textContent = faceEdits.hasEdits
        ? 'Applied on this STEP revision. Further edits save a new STEP revision and review affected selections.'
        : 'Split flat or curved faces before selecting supports or loads. Opens without confirming or cancelling orientation edits.';
      const parent = current?.subdivision_source_model_id && studyGeometries.find(
        (geometry) => geometry.model_id === current.subdivision_source_model_id && geometry.import_state === 'complete',
      );
      restoreSubdivision.hidden = !parent || !state.model;
      if (parent) {
        restoreSubdivision.dataset.geometryId = parent.id;
        restoreSubdivision.dataset.face = current.subdivision_face;
      }
      for (const study of state.workspace.studies) {
        for (const geometry of study.geometries) {
          if (geometry.subdivision_source_model_id === state.geometry?.model_id
              && geometry.import_state === 'complete') {
            revisions.set(geometry.model_id, { value: geometry.id, label: geometry.name });
          }
        }
      }
      const options = [...revisions.values()];
      subdivisionRevisions.hidden = !options.length || !state.model;
      const revision = options.find((option) => option.value === subdivisionRevision.value) ?? options[0];
      setOptions(subdivisionRevision, options, revision?.value);
      if (state.geometryPolling) {
        importStatus.hidden = false;
        importStatus.textContent = `Importing geometry · ${state.geometry?.state ?? ''} · ${
          state.geometry?.message ?? 'waiting for the worker'
        }`;
      } else if (state.geometry?.state === 'failed') {
        importStatus.hidden = false;
        importStatus.textContent = `Import failed: ${state.geometry.message}`;
      } else importStatus.hidden = true;

      geometryTitle.textContent =
        state.geometry?.name ?? state.model?.name ??
        (state.geometry?.id ? `Geometry ${shortId(state.geometry.id)}` : 'No geometry yet');
      geometryRows.textContent = '';
      const dims = formatDimensions(state.model?.bounds ?? null);
      geometryRows.append(
        ...rows([
          ['Dimensions (+Z up)', dims ?? '—'],
          ['Assembly', assembly
            ? `${formatCount(state.model.assembly.instances.length)} bodies · ${formatCount(groupAssemblyParts(state.model.assembly.instances).size)} distinct parts`
            : null],
          ['CAD faces', state.model ? formatCount(state.model.faceCount) : null],
          ['Volume', state.model?.volume_mm3 ? `${formatNumber(state.model.volume_mm3, 1)} mm³` : null],
          ['Build frame', '+Z up · gravity −Z'],
        ]),
      );
      orientationModeText.textContent = partOrientationText(physical);
      orientationReset.disabled = !physical?.part_orientation;

      const material = physical?.material;
      materialPresets = state.materials ?? [];
      materialPicker.render(material);
      const preset = materialPresets.find((entry) => entry.id === material?.id);
      materialMatrix.hidden = !material;
      materialRows.young.update({ value: material?.young_mpa, presetValue: preset?.young_mpa, disabled: !material });
      materialRows.poisson.update({ value: material?.poisson, presetValue: preset?.poisson, disabled: !material });
      materialRows.density.update({ value: material?.density_kg_m3, presetValue: preset?.density_kg_m3, disabled: !material });
      materialRows.strength.update({ value: material?.strength_mpa, presetValue: preset?.strength_mpa, disabled: !material });
      const edited = preset && (material.young_mpa !== preset.young_mpa ||
        material.poisson !== preset.poisson || material.density_kg_m3 !== preset.density_kg_m3 ||
        (material.strength_mpa ?? null) !== (preset.strength_mpa ?? null));
      provenanceLine.hidden = !material;
      provenanceLine.title = preset?.source ?? '';
      if (material) {
        const src = preset?.source ?? '';
        const isUrl = /^https?:\/\//.test(src);
        const srcNode = isUrl
          ? el('a', { href: src, target: '_blank', rel: 'noopener', text: 'Manufacturer TDS' })
          : el('span', { text: src ? src.split('/').at(-1) : 'No preset source' });
        provenanceLine.replaceChildren(...[
          el('span', { class: 'setup-matrix-source-k', text: 'Click any value to edit · ' }),
          srcNode,
          edited ? el('span', { class: 'setup-matrix-edited-tag', text: 'Edited' }) : null,
        ].filter(Boolean));
      }
      const savedCurve = material?.plasticity_model ?? null;
      const layerAwareMat = Boolean(physical?.layer_orientation);
      const printConfigMat = physical?.layer_orientation?.print_configuration ?? null;
      const curveUsable = Boolean(
        savedCurve?.provenance &&
        Array.isArray(savedCurve.points) &&
        (!layerAwareMat || savedCurve.points.length === 2),
      );
      const isPlastic = physical?.plasticity === true;
      responseState = {
        material,
        plasticity: isPlastic,
        curveUsable,
        printConfiguration: printConfigMat,
        layerAware: layerAwareMat,
      };
      const showResponseRows = Boolean(material && !assembly);
      responseRow.hidden = !showResponseRows;
      hardeningRow.hidden = !showResponseRows;
      curveSourceRow.hidden = !(showResponseRows && isPlastic && savedCurve?.provenance);
      if (!responseEditing) {
        responseValBtn.textContent = isPlastic ? 'Yielding' : 'Elastic';
        responseValBtn.disabled = !material || (!isPlastic && (!curveUsable || Boolean(printConfigMat)));
        responseValBtn.title = printConfigMat
          ? 'Turn off walls & infill before enabling yielding.'
          : !curveUsable && !isPlastic
            ? 'Click Hardening curve below to enter a curve before enabling yielding.'
            : 'Click to switch between Elastic and Yielding';
      }
      responseRow.classList.toggle('is-modified', isPlastic);
      responseResetBtn.hidden = !isPlastic;

      if (showResponseRows) {
        const hasPoints = Boolean(savedCurve?.points?.length);
        if (isPlastic && hasPoints) {
          hardeningValBtn.textContent = `${formatNumber(savedCurve.points[0][0], 2)} MPa · ${formatCount(savedCurve.points.length)} pts`;
          hardeningValBtn.classList.remove('is-empty');
          hardeningValBtn.classList.add('mono');
        } else if (hasPoints) {
          hardeningValBtn.textContent = 'Available · Inactive';
          hardeningValBtn.classList.add('is-empty');
          hardeningValBtn.classList.remove('mono');
        } else {
          hardeningValBtn.textContent = 'None · Add';
          hardeningValBtn.classList.add('is-empty');
          hardeningValBtn.classList.remove('mono');
        }
        hardeningRow.classList.toggle('is-inactive', !isPlastic);
        hardeningRow.classList.toggle('is-modified', isPlastic);

        if (savedCurve?.provenance) {
          curveSourceKindEl.textContent = formatProvenanceKind(savedCurve.provenance.kind);
        }
        if (previousCurveProvenance !== savedCurve?.provenance) {
          previousCurveProvenance = savedCurve?.provenance ?? null;
          const prov = provenanceDetails(savedCurve?.provenance, 'plasticity', 'Hardening curve basis');
          curveSourceProvHost.replaceChildren(...(prov ? [prov] : []));
        }

        const matChanged = prevHardeningMaterialId !== material.id;
        if (matChanged) {
          closeHardeningEditor();
        }
        hardeningEditor.hidden = !hardeningEditorOpen;
        if (matChanged || prevHardeningCurve !== savedCurve) {
          if (document.activeElement !== hardeningCurveInput) {
            hardeningCurveInput.value = savedCurve?.points?.map((pt) => pt.join(', ')).join('\n') ?? '';
          }
          if (document.activeElement !== hardeningBasisInput) {
            hardeningBasisInput.value = savedCurve?.provenance?.kind === 'user-entered'
              ? savedCurve.provenance.rationale
              : (matChanged ? '' : hardeningBasisInput.value);
          }
          if (matChanged) hardeningStatus.textContent = '';
          prevHardeningMaterialId = material.id;
          prevHardeningCurve = savedCurve;
        }
      } else {
        hardeningEditor.hidden = true;
      }

      faceListHint.textContent = task === 'supports'
        ? 'Left-click or Enter: sliding plane · Right-click or Shift+F10: fixed face · Middle-click: pinned hole.'
        : 'Click a face button to add or remove a load.';
      chipList(fixedChips, physical?.fixed_faces ?? [], 'fixed');
      supportChipList(pinnedChips, physical?.pinned_hole_faces ?? [], 'pinned_hole');
      supportChipList(slidingChips, physical?.sliding_plane_faces ?? [], 'sliding_plane');
      chipList(loadChips, physical?.load_faces ?? [], 'loaded');
      clearLoads.disabled = !physical?.load_faces.length;
      clearSupports.disabled = ![physical?.fixed_faces, physical?.pinned_hole_faces, physical?.sliding_plane_faces]
        .some((faces) => faces?.length);
      if (task === 'supports') {
        const points = physical?.point_restraints ?? [];
        const picking = Boolean(state.setupTask?.pointPickAxes);
        lastPointPhysical = physical;
        lastPointPicking = picking;
        lastPointCapabilities = state.capabilities ?? null;
        syncPointRestraintControl();
        clearPoints.disabled = !points.length;
        for (const input of pointAxes) input.disabled = picking || points.length >= 100;
        pointList.replaceChildren(...points.map(({ face_id, axes }, index) =>
          el('span', { class: 'face-chip' }, [
            `Point ${index + 1} · face ${face_id} · ${axes.join(' + ')}`,
            el('button', {
              type: 'button',
              class: 'chip-del',
              'aria-label': `Remove point restraint ${index + 1}`,
              title: `Remove point restraint ${index + 1}`,
              onclick: () => actions.removePointRestraint(index),
            }, [icon('x', { size: 11 })]),
          ])));
      }
      if (['supports', 'loads'].includes(task) && manualFaces.open) renderFacePicker(state);

      // Physical arrangements never depend on the currently selected solver;
      // Block 4 projects adapter compatibility after these choices are made.
      const offsetMode = physical?.offset_load != null;
      const activeLoadMode = state.loadMode ?? (
        offsetMode ? 'offset'
          : (physical?.interference_fits ?? []).some((item) => item?.enabled !== false) ? 'interference'
            : (physical?.prescribed_displacements ?? []).some((item) => item?.enabled !== false) ? 'prescribed'
              : 'direct'
      );
      const isMotionMode = activeLoadMode === 'prescribed' || activeLoadMode === 'interference';
      motionPreview.hidden = !isMotionMode;
      loadsSummaryCard.querySelector('.conn-gesture-card').hidden = isMotionMode;
      const hasDirect = Boolean(physical?.load_faces?.length || physical?.additional_loads?.length);
      selfWeightCard.querySelector('.conn-summary-title').hidden = isMotionMode && !hasDirect;
      selfWeightCard.querySelector('.conn-summary-line').hidden = isMotionMode && !hasDirect;
      directModeButton.setAttribute('aria-pressed', String(activeLoadMode === 'direct'));
      offsetModeButton.setAttribute('aria-pressed', String(activeLoadMode === 'offset'));
      prescribedModeButton.setAttribute('aria-pressed', String(activeLoadMode === 'prescribed'));
      interferenceModeButton.setAttribute('aria-pressed', String(activeLoadMode === 'interference'));
      offsetModeButton.disabled = false;
      offsetModeButton.title = '';
      modeHint.textContent = !physical
        ? ''
        : activeLoadMode === 'offset'
          ? 'Shaft contact transfers an object weight or force through one bore.'
          : activeLoadMode === 'prescribed'
            ? 'Set the travel or angle. CalculiX finds the force or torque required.'
            : activeLoadMode === 'interference'
              ? 'CalculiX seats the pin in a rigid bore. Friction estimates sliding effort after seating.'
              : 'Direct: the load presses or pulls on the selected faces.';
      offsetArea.hidden = true;
      loadFacesLabel.hidden = isMotionMode;
      loadChips.hidden = isMotionMode;
      editOffsetButton.hidden = activeLoadMode !== 'offset' || OFFSET_STAGES.includes(state.offsetStep);
      editArmsButton.hidden = activeLoadMode !== 'offset';
      editArmsButton.disabled = !Array.isArray(physical?.offset_load?.axis) || !physical.offset_load.axis.every(Number.isFinite);
      editArmsButton.title = editArmsButton.disabled ? 'Fit the shaft bore first' : 'Open the independent arm assembly editor';
      assemblyHint.hidden = activeLoadMode !== 'offset';
      assemblyHint.textContent = editArmsButton.disabled ? 'Configure shaft contact first; the fitted bore locates the arm assembly.' : `${formatCount(physical.offset_load.lengths_mm.length)} arm(s) · Arm assembly and mounting are configured independently.`;
      loadFacesLabel.textContent = activeLoadMode === 'offset'
        ? 'Shaft bore faces'
        : 'Loaded faces (left-click on the part)';
      clearLoads.textContent = activeLoadMode === 'offset' ? 'Clear shaft-bore faces'
        : physical?.additional_loads?.length ? 'Clear primary load faces' : 'Clear loaded faces';
      clearLoads.hidden = isMotionMode || (activeLoadMode === 'offset' && state.offsetStep === 'bore');
      if (offsetMode && physical) {
        const spec = physical.offset_load;
        boreConfirmButton.disabled = state.boreFrameBusy === true || !physical.load_faces.length;
        boreConfirmButton.textContent =
          state.boreFrameBusy === true ? 'Fitting bore…' : 'Fit bore → shoulder';
        boreStatus.textContent =
          state.boreFrameBusy === true
            ? 'Fitting the bore axis, ends, and radius from the CAD surface…'
            : state.boreFrameError
              ? ''
              : Array.isArray(spec.axis) && spec.axis.every(Number.isFinite)
                ? `Fitted radius ${formatNumber(spec.bore_radius_mm ?? spec.bearing?.bore_radius_mm)} mm`
                : 'Select every connected cylindrical face of the shaft bore, then fit it.';
        boreStatus.hidden = !boreStatus.textContent;
        boreFlipButton.disabled = !(
          Array.isArray(spec.axis) &&
          spec.axis.every(Number.isFinite) &&
          Array.isArray(spec.origin) &&
          Array.isArray(spec.other_end)
        );
        renderArmEditor(spec);
        renderOffsetPreview(physical, spec);
        const bearing = spec.bearing;
        shoulderChip.textContent = '';
        shoulderStatus.textContent = '—';
        if (bearing && bearing.seat_faces.length) {
          const seatFace = bearing.seat_faces[0];
          const chip = el('span', { class: 'support-face-pill' }, [
            `Face ${seatFace}`,
            el('button', { class: 'chip-del', type: 'button', 'aria-label': 'Clear shoulder face', title: 'Clear shoulder face' }, [
              icon('x', { size: 11 }),
            ]),
          ]);
          chip.lastElementChild.addEventListener('click', () => actions.clearShoulderFace());
          shoulderChip.append(chip);
          shoulderStatus.textContent =
            `${formatNumber(bearing.seat_half_width_mm * 2)} × ${formatNumber(bearing.seat_half_height_mm * 2)} mm`;
          setInput(bearingInputs.boreRotation, bearing.bore_rotation_deg);
          setInput(bearingInputs.halfWidth, displayAmountValue(bearing.seat_half_width_mm));
          setInput(bearingInputs.halfHeight, displayAmountValue(bearing.seat_half_height_mm));
          for (const { quarter, check } of quarterChecks)
            check.checked = bearing.bore_quarters.includes(quarter);
          const tail = bearing.tail;
          tailNoButton.setAttribute('aria-pressed', String(tail === null));
          tailYesButton.setAttribute('aria-pressed', String(tail !== null));
          tailNoNote.hidden = tail !== null;
          tailArea.hidden = tail === null;
          if (tail) {
            const boreDepth = shaftBoreDepthMm(spec);
            const captureMm = Number(tail.capture_mm ?? 2);
            lastTailContext = { spec, model: state.model, faceId: tail.face, boreDepth, captureMm, orientation: physical.part_orientation ?? null };
            const bounds = state.model?.bounds;
            const partSpan = bounds?.min && bounds?.max
              ? Math.hypot(
                  bounds.max[0] - bounds.min[0],
                  bounds.max[1] - bounds.min[1],
                  bounds.max[2] - bounds.min[2],
                )
              : 100;
            const faceReach = Number.isInteger(tail.face) ? shaftFaceReachMm(spec, state.model, tail.face, captureMm, physical.part_orientation ?? null) : null;
            const maxReach = Math.max(
              Math.ceil(Math.max(boreDepth * 2, partSpan, tail.length_mm || 0, faceReach?.maxMm || 0, 20)),
              10,
            );
            tailInputs.lengthRange.min = String(Math.floor(boreDepth * 10) / 10);
            tailInputs.lengthRange.max = String(maxReach);
            if (document.activeElement !== tailInputs.lengthRange) {
              tailInputs.lengthRange.value = String(tail.length_mm ?? 0);
            }
            const pastBore = (tail.length_mm ?? 0) - boreDepth;
            tailDepthMeta.textContent = pastBore > 0
              ? `From shoulder · bore ${formatNumber(boreDepth, 1)} mm (+${formatNumber(pastBore, 1)} mm past bore)`
              : `From shoulder · bore depth is ${formatNumber(boreDepth, 1)} mm`;
            tailFitBtn.hidden = !(faceReach && faceReach.fitLengthMm != null && faceReach.fitLengthMm > boreDepth);
            tailSearchSummary.textContent = `Search margin · ${formatNumber(tail.capture_mm ?? 0, 1)} mm`;
            tailChip.textContent = '';
            if (Number.isInteger(tail.face)) {
              const tailChipNode = el('span', { class: 'support-face-pill' }, [
                `Face ${tail.face}`,
                el('button', { class: 'chip-del', type: 'button', 'aria-label': 'Clear shaft-end face', title: 'Clear shaft-end face' }, [
                  icon('x', { size: 11 }),
                ]),
              ]);
              tailChipNode.lastElementChild.addEventListener('click', () => actions.clearTailFace());
              tailChip.append(tailChipNode);
            } else {
              tailChip.append(
                el('span', { class: 'hint', text: 'Left-click face in 3D' }),
              );
            }
            setInput(tailInputs.length, tail.length_mm);
            setInput(tailInputs.capture, tail.capture_mm);
            renderTailFacePicker(state);
          }
          renderShoulderFacePicker(state, bearing.seat_faces);
        } else {
          shoulderChip.append(
            el('span', {
              class: 'hint',
              text: 'Left-click flat face in 3D',
            }),
          );
          tailNoButton.setAttribute('aria-pressed', 'true');
          tailYesButton.setAttribute('aria-pressed', 'false');
          tailNoNote.hidden = false;
          tailArea.hidden = true;
          renderShoulderFacePicker(state, []);
        }
      }

      let noCompatibleAdapter = false;
      let noCompatibleReason = '';
      if (physical) {
        const displayUnit = loadDisplayUnit(physical);
        setOptions(
          kindSelect,
          offsetMode
            ? [
                { value: 'force', label: 'Force' },
                { value: 'mass', label: 'Object weight' },
              ]
            : [
                { value: 'force', label: 'Force' },
                { value: 'mass', label: 'Object weight' },
                { value: 'pressure', label: 'Pressure (advanced)' },
                { value: 'torque', label: 'Applied torque' },
              ],
          physical.load_kind,
        );
        setOptions(unitSelect, loadUnitChoices(physical.load_kind, assembly), physical.load_unit);
        unitSelect.disabled = loadUnitChoices(physical.load_kind, assembly).length < 2;
        amountLabelSpan.textContent = `Load amount · ${displayUnit.symbol}`;
        setInput(inputs.amount, displayAmountValue(loadDisplayAmount(physical)));
        setInput(inputs.multiplier, physical.multiplier);
        setInput(inputs.dx, physical.direction[0]);
        setInput(inputs.dy, physical.direction[1]);
        setInput(inputs.dz, physical.direction[2]);
        selfWeight.checked = physical.self_weight === true;
        selfWeightSummary.checked = physical.self_weight === true;
        loadTotal.textContent = loadSummaryText(physical);
        assemblyLoadAmount.hidden = !assembly;
        assemblyLoadAmount.textContent = assembly
          ? physical.load_kind === 'pressure'
            ? `Solver amount ${formatPressureMpa(physical.amount)}.`
            : `Solver amount ${formatNumber(physical.amount)} ${loadDisplayUnit({ load_kind: physical.load_kind }).symbol}.`
          : '';
        directionReadout.textContent = physical.load_kind === 'torque' ? directionText(physical) : `Load direction: ${directionText(physical)}`;
        const adapters = setupSolverChoices(physical, state.capabilities ?? [], assembly);
        setOptions(
          solverSelect,
          adapters.map((choice) => ({
            ...choice,
            label: `${choice.label}${!choice.available ? ' (unavailable)' : choice.disabled ? ' (incompatible)' : ''}`,
            title: choice.reason,
          })),
          physical.solver,
        );
        const selectedAdapter = adapters.find((choice) => choice.value === physical.solver);
        noCompatibleAdapter = adapters.every((choice) => choice.disabled);
        solverSelect.title = selectedAdapter?.reason ?? '';
        solverHint.textContent = selectedAdapter?.reason ?? '';
        if (noCompatibleAdapter && !solverHint.textContent.endsWith('No compatible solver is currently available.'))
          solverHint.textContent += `${solverHint.textContent ? ' ' : ''}No compatible solver is currently available.`;
        solverHint.hidden = !solverHint.textContent;
        noCompatibleReason = solverHint.textContent || 'No compatible solver is currently available.';
        setInput(inputs.mesh, physical.mesh_mm);
        setInput(inputs.threads, physical.threads);
        setInput(inputs.dofLimit, physical.dof_limit);
        const refinement = physical.mesh_refinement;
        const solverInWindow = task === 'solver' && Boolean(state.model);
        refineToggle.closest('label').hidden = solverInWindow;
        refineToggle.checked = refinement !== null;
        refineSummary.hidden = solverInWindow || refinement === null;
        refineEdit.hidden = solverInWindow || refinement === null || state.refinementPickActive;
        refineSummary.textContent = refinement ? `${formatCount(refinement.faces.length)} refinement face(s) · local ${formatNumber(refinement.size_mm, 2)} mm` : '';
        refineArea.hidden = solverInWindow || refinement === null;
        if (refinement) {
          setInput(refineInputs.size, refinement.size_mm);
          setInput(refineInputs.distance, refinement.distance_mm);
          refinedChipList(refinedChips, refinement.faces);
          if (state.refinementPickActive && refinementManual.open) renderRefinedFacePicker(state);
        }
      } else {
        refineToggle.checked = false;
        refineSummary.hidden = true;
        refineEdit.hidden = true;
        refineArea.hidden = true;
      }

      // Layer-aware build frame and directional properties.
      const layer = physical?.layer_orientation ?? null;
      layerToggle.checked = layer !== null;
      layerArea.hidden = layer === null;
      layerPropsArea.hidden = layer === null;
      layerProvenance.hidden = layer === null;
      if (layer) {
        renderLayerStatus(layer);
        chooseBedButton.hidden = state.layerPickActive === true;
        chooseBedButton.disabled = !state.model || !state.viewerReady;
        chooseBedButton.textContent = Number.isInteger(layer.face)
          ? 'Change print-bed face in viewer'
          : 'Choose print-bed face in viewer';
        renderBedFacePicker(state, layer.face);
        printSettingsHost.replaceChildren(...(Number.isInteger(layer.face) ? [createPrintSettings({
          config: layer.print_configuration ?? null,
          cavity: Object.values(state.model?.cavities ?? {})[0] ?? null,
          blocked: physical.plasticity ? 'Walls & infill are not available with plasticity.' : null,
          note: layer.print_configuration && physical.solver !== 'calculix-static'
            ? 'Switch to CalculiX in Mesh & solver before calculating.'
            : null,
          onChange: (config) => actions.setPrintConfiguration(config),
        })] : []));
        renderLayerProperties(state, physical, layer);
      } else chooseBedButton.hidden = true;
      if (!physical) {
        layerToggle.checked = false;
        layerArea.hidden = true;
        layerPropsArea.hidden = true;
        layerProvenance.hidden = true;
        chooseBedButton.hidden = true;
      }
      suggestedMeshMm =
        Number.isFinite(state.model?.suggested_mesh_mm) && state.model.suggested_mesh_mm > 0
          ? state.model.suggested_mesh_mm
          : null;
      const suggestedBasis =
        typeof state.model?.suggested_mesh_basis === 'string' && state.model.suggested_mesh_basis
          ? state.model.suggested_mesh_basis
          : null;
      const showApplyRecommended =
        suggestedMeshMm !== null &&
        Number.isFinite(physical?.mesh_mm) &&
        Math.abs(physical.mesh_mm - suggestedMeshMm) > 0.005;
      meshHint.hidden = suggestedMeshMm === null;
      if (suggestedMeshMm !== null) {
        const key = `${suggestedMeshMm}|${suggestedBasis ?? ''}|${showApplyRecommended}`;
        if (key !== lastMeshHintKey) {
          lastMeshHintKey = key;
          meshHintText.textContent = suggestedBasis
            ? `Recommended: ${formatNumber(suggestedMeshMm, 2)} mm (${suggestedBasis}).`
            : `Recommended: ${formatNumber(suggestedMeshMm, 2)} mm for a first look.`;
          meshHintApply.hidden = !showApplyRecommended;
        }
      }
      dofRow.hidden = physical?.solver !== 'skfem-static';

      issuesList.textContent = '';
      const validation = physical
        ? validatePhysical(physical, state.model ?? {})
        : { issues: [] };
      for (const issue of validation.issues) issuesList.append(el('li', { text: issue }));
      const calcDisabledReason = !physical
        ? 'Wait for the setup draft to load'
        : state.geometry?.state !== 'complete'
          ? 'Wait for geometry import to complete before calculating'
          : state.submitBusy === true
            ? 'Calculation submission is in progress'
            : noCompatibleAdapter
              ? noCompatibleReason
              : '';
      calculateButton.disabled = Boolean(calcDisabledReason);
      calculateButton.title = calcDisabledReason;
      const submitBusy = state.submitBusy === true;
      if (submitBusy !== lastCalculateBusy) {
        lastCalculateBusy = submitBusy;
        if (submitBusy) {
          calculateButton.textContent = 'Submitting…';
        } else {
          calculateButton.replaceChildren(icon('play', { size: 13 }), 'Calculate');
        }
      }

      const save = state.draftSave;
      retrySave.hidden = save.status !== 'error';
      if (!draft) saveStatus.textContent = 'No draft loaded.';
      else if (save.status === 'saving') saveStatus.textContent = 'Saving draft…';
      else if (save.status === 'dirty') saveStatus.textContent = 'Unsaved changes…';
      else if (save.status === 'saved') saveStatus.textContent = 'Draft saved.';
      else if (save.status === 'error') saveStatus.textContent = `Save failed: ${save.message}`;
      else saveStatus.textContent = 'Setup draft.';
      conflictBanner.hidden = save.status !== 'conflict';
      if (save.status === 'conflict')
        conflictBanner.querySelector('.conflict-text').textContent =
          'The draft changed elsewhere. Reloading replaces your local edits.';

      if (draftChanged || geometryChanged) {
        faceFilter.value = '';
        manualFaces.open = false;
        root.parentElement?.scrollTo?.(0, 0);
      }
    },
    motionPreview,
    /**
     * Stable offset-builder nodes the orchestrator may move into the stage
     * offset-workflow panel (createOffsetWorkflowPanel slots). Element moves
     * only — this drawer stays the single owner of physical state, event
     * handlers, and rendering for every control listed here.
     */
    setTailPreviewStatus(stats) {
      tailPreviewStatus.classList.remove('is-ok', 'is-warn', 'is-danger');
      if (!stats) {
        tailPreviewStatus.textContent = 'Drag or enter a reach past the bore to preview the shaft in 3D.';
        return;
      }
      if (!stats.facePicked) {
        const past = Math.max(0, stats.length - stats.boreDepth);
        tailPreviewStatus.textContent = past > 0
          ? `Shaft ghost extends ${formatNumber(past, 1)} mm past the bore. Left-click the face the shaft end touches.`
          : `Drag reach past ${formatNumber(stats.boreDepth, 1)} mm, then left-click the contact face.`;
        return;
      }
      if (stats.length <= stats.boreDepth) {
        tailPreviewStatus.classList.add('is-warn');
        tailPreviewStatus.textContent = `Shaft stops inside the bore (${formatNumber(stats.boreDepth, 1)} mm). Increase reach past the bore or click Fit to face.`;
        return;
      }
      const overlapMm = Number(stats.maxOverlap ?? 0);
      const hasOverlap = stats.interferenceCount > 0 || overlapMm > 0;
      const formatOverlapMm = (mm) => (mm >= 0.1 ? `${formatNumber(mm, 2)} mm` : `${formatPreciseNumber(mm, 4)} mm`);
      if (overlapMm > INITIAL_PENETRATION_TOLERANCE_MM) {
        tailPreviewStatus.classList.add('is-danger');
        tailPreviewStatus.textContent =
          `Geometric overlap: ${formatOverlapMm(overlapMm)} exceeds the ${INITIAL_PENETRATION_TOLERANCE_MM} mm geometry tolerance. ` +
          'Shorten reach or click Fit to face to eliminate penetration.';
        return;
      }
      if (hasOverlap) {
        tailPreviewStatus.classList.add('is-warn');
        tailPreviewStatus.textContent =
          `Minor overlap detected (${formatOverlapMm(overlapMm)}, within ${INITIAL_PENETRATION_TOLERANCE_MM} mm geometry tolerance). ` +
          'You may proceed, though surface-to-surface contact may still introduce unintended interference forces.';
        return;
      }
      if (stats.candidateCount > 0) {
        tailPreviewStatus.classList.add('is-ok');
        tailPreviewStatus.textContent =
          `${formatCount(stats.candidateCount)} nearby contact patches detected (no overlap).`;
      } else {
        tailPreviewStatus.classList.add('is-warn');
        tailPreviewStatus.textContent = 'No contact patches found on this face yet. Increase reach or radial search margin.';
      }
    },
    builder: {
      refineArea,
      offsetIntro,
      boreFrameArea,
      shoulderArea,
      contactArea,
      tailContactArea,
      armHint,
      armRows,
      armButtonsRow,
      rotationField,
      offsetPreview,
      suggestArea,
    },
  };
}

function numericValue(input, fallback) {
  const value = Number(input.value);
  return Number.isFinite(value) ? value : fallback;
}

/** Amount input projection: full display precision without float noise. */
function displayAmountValue(value) {
  return Number.isFinite(value) ? Number(value.toPrecision(6)) : '';
}

/* ------------------------------------------------------------------ */
/* Layer-aware print-bed selection (in-view guided presentation)        */
/* ------------------------------------------------------------------ */

/**
 * Ask for one real print-bed face in the viewport, then verify its recorded
 * normal. This is presentation-only; the physical frame remains in the draft.
 * While active the app routes left-click picking here instead of load/support
 * or offset gestures. Orbit and zoom continue outside the actual controls.
 */
export function createLayerWorkflowPanel(host, actions) {
  const panel = el('div', { class: 'offset-workflow layer-workflow', hidden: '' });
  const mouse = createMouseInstructions();
  const hint = el('p', { class: 'hint' });
  const status = el('p', { class: 'hint' });
  const flipButton = el('button', {
    class: 'tool-btn',
    type: 'button',
    text: 'Flip layer direction',
  });
  flipButton.addEventListener('click', () => actions.flipLayerNormal());
  const confirmButton = el('button', {
    class: 'tool-btn setup-confirm',
    type: 'button',
    text: 'Confirm print bed',
  });
  confirmButton.addEventListener('click', () => actions.confirmLayerFrame());
  const cancelButton = el('button', {
    class: 'tool-btn',
    type: 'button',
    text: 'Cancel face selection',
  });
  cancelButton.addEventListener('click', () => actions.cancelLayerPick());
  panel.append(
    el('div', { class: 'guided-header' }, [
      el('div', { class: 'guided-heading' }, [
        el('span', { class: 'lab-step-tag', text: 'Layer-aware setup' }),
        glossaryButton('Print-bed face', 'print-bed-face', { compact: false }),
      ]),
      el('div', { class: 'lab-card-title', text: 'Print-bed face' }), mouse.node,
    ]), hint,
    status,
    el('div', { class: 'offset-workflow-actions' }, [confirmButton, flipButton, cancelButton]),
  );
  host.append(panel);

  return {
    render(state) {
      const layer = state.draft?.physical?.layer_orientation;
      const active = state.mode === 'setup' &&
        state.layerPickActive === true && Boolean(layer) && !state.setupTask;
      panel.hidden = !active;
      if (!active) return;
      const face = (state.model?.faces ?? []).find((entry) => entry.id === layer.face);
      const build = layer.build_direction;
      const hasDirection = Array.isArray(build) && build.length === 3 && build.every(Number.isFinite) &&
        Math.hypot(...build) >= 1e-12;
      const ready = face?.type === 'Plane' && hasDirection;
      mouse.set([
        ['Left-click', ready ? 'Click another flat face to switch the print bed.' : 'Click the flat face that sits on the print bed.'],
        ['Right-click', 'Open the print-bed & annotate menu.'],
      ]);
      hint.textContent = ready
        ? 'Check the build-direction arrow and flip it if needed.'
        : 'Orbit or zoom to find the bottom face, or pick by CAD ID on the left.';
      status.textContent = ready
        ? `Face ${face.id} · build direction (${build.map((value) => formatNumber(value, 2)).join(', ')})`
        : 'No print-bed face selected yet.';
      status.classList.toggle('guided-required', !ready);
      const taskOwnsConfirm = Boolean(state.setupTask);
      confirmButton.hidden = taskOwnsConfirm;
      cancelButton.hidden = taskOwnsConfirm;
      confirmButton.disabled = !ready;
      confirmButton.title = ready ? 'Return to the setup ledger' : 'Select a flat face first';
      flipButton.disabled = !ready;
    },
  };
}

/* ------------------------------------------------------------------ */
/* Offset workflow panel (in-view guided presentation)                  */
/* ------------------------------------------------------------------ */

const OFFSET_STEP_META = {
  bore: { short: 'Bore', glossaryLabel: 'Shaft bore', cue: 'Left-click cylindrical faces of the shaft bore in 3D.', primary: 'Fit bore' },
  shoulder: { short: 'Shoulder', glossaryLabel: 'Shoulder contact', cue: 'Left-click the flat face the shaft shoulder presses against.', primary: 'Next: Contact' },
  contact: { short: 'Contact', glossaryLabel: 'Contact area', cue: 'Review bore quadrants and shoulder pad size.', primary: 'Next: Shaft end' },
  tail: { short: 'Shaft end', glossaryLabel: 'Shaft-end contact', cue: 'Optional: include a second contact face at the far end of the shaft.', primary: 'Finish shaft contact' },
};

/** One load-arrangement task at a time; mounting has its own independent flow. */
export function createOffsetWorkflowPanel(host, actions) {
  const panel = el('section', {
    class: 'offset-workflow load-workflow offset-win',
    hidden: '',
    'aria-label': 'Shaft & arm loading',
  });
  const swatch = el('span', { class: 'mat-editor-swatch' });
  swatch.style.setProperty('--row-color', '#20d6a8');
  const title = el('div', { class: 'mat-editor-title' });
  const glossaryLabelEl = el('span');
  const helpPill = el('button', {
    type: 'button',
    class: 'setup-task-glossary-pill',
    title: 'Explain this step in the glossary',
  }, [icon('circle-question-mark', { size: 11 }), glossaryLabelEl]);
  const closeBtn = el('button', {
    type: 'button',
    class: 'tool-btn conn-icon-btn',
    title: 'Return to setup',
    'aria-label': 'Close shaft contact editor',
    onclick: () => actions.closeOffsetWorkflow(),
  }, [icon('x', { size: 14 })]);
  const head = el('div', {
    class: 'guided-header mat-editor-head offset-win-head',
    title: 'Drag to move · double-click to reset',
  }, [
    el('div', { class: 'mat-editor-title-wrap' }, [
      el('div', { class: 'mat-editor-kicker' }, [
        swatch,
        el('span', { class: 'conn-insp-tag', text: 'Shaft contact' }),
      ]),
      title,
    ]),
    el('div', { class: 'mat-editor-head-actions' }, [helpPill, closeBtn]),
  ]);

  const stepButtons = new Map();
  const stepper = el('nav', { class: 'offset-stepper', 'aria-label': 'Shaft contact steps' },
    OFFSET_STAGES.map((stage, idx) => {
      const checkWrap = el('span', { class: 'offset-step-num', text: String(idx + 1) });
      const btn = el('button', {
        type: 'button',
        class: 'offset-step-btn',
        onclick: () => actions.setOffsetStep?.(stage),
      }, [checkWrap, el('span', { text: OFFSET_STEP_META[stage].short })]);
      stepButtons.set(stage, { btn, checkWrap, index: idx });
      return btn;
    }),
  );

  const cue = el('p', { class: 'offset-win-cue' });
  const boreSelections = el('div', { class: 'support-face-pills' });
  const clearBore = el('button', {
    class: 'conn-inline-clear',
    type: 'button',
    text: 'Clear',
    title: 'Clear selected shaft-bore faces',
    onclick: () => actions.clearLoadFaces(),
  });
  const boreFaceTable = el('table', { class: 'setup-prop-matrix support-prop-matrix' }, [
    el('tbody', {}, [
      el('tr', {}, [
        el('th', { class: 'setup-matrix-label', text: 'Bore face(s)' }),
        el('td', { class: 'support-matrix-cell support-matrix-inline' }, [boreSelections, clearBore]),
      ]),
    ]),
  ]);
  const slots = Object.fromEntries(['bore', 'shoulder', 'contact', 'tail']
    .map(name => [name, el('div', { class: 'offset-slot', 'data-slot': name })]));
  const sections = {
    bore: el('div', { class: 'offset-section-stack' }, [boreFaceTable, slots.bore]),
    shoulder: el('div', { class: 'offset-section-stack' }, [slots.shoulder]),
    contact: el('div', { class: 'offset-section-stack' }, [slots.contact]),
    tail: el('div', { class: 'offset-section-stack' }, [slots.tail]),
  };

  const issueText = el('span');
  const issue = el('div', { class: 'setup-task-blocker is-blocking offset-win-issue', role: 'status', hidden: '' }, [
    icon('triangle-exclamation-point', { size: 13 }),
    issueText,
  ]);

  const body = el('div', { class: 'offset-win-body' }, [
    cue,
    ...Object.values(sections),
    issue,
  ]);

  const back = el('button', { class: 'tool-btn conn-foot-btn', type: 'button' }, [
    icon('arrow-left', { size: 12 }),
    'Back',
  ]);
  back.addEventListener('click', () => actions.previousOffsetStep());
  const armsShortcut = el('button', {
    class: 'tool-btn conn-foot-btn',
    type: 'button',
    text: 'Arms…',
    title: 'Configure the load-carrying arm assembly',
    onclick: () => actions.setOffsetStep?.('arms'),
  });
  const next = el('button', { class: 'tool-btn setup-confirm', type: 'button' });
  next.addEventListener('click', () => actions.advanceOffsetStep());

  const footer = el('div', { class: 'offset-win-footer' }, [
    el('div', { class: 'offset-win-footer-left' }, [back, armsShortcut]),
    next,
  ]);

  panel.append(head, stepper, body, footer);
  host.append(panel);

  return { el: panel, slots, render(state) {
    const physical = state.draft?.physical;
    const step = state.offsetStep;
    const active = state.mode === 'setup' && Boolean(physical?.offset_load) &&
      OFFSET_STAGES.includes(step) && !state.mountingStep && !state.layerPickActive;
    panel.hidden = !active;
    if (!active) return;

    const spec = physical.offset_load;
    const bearing = spec.bearing;
    const info = OFFSET_GUIDANCE[step];
    const meta = OFFSET_STEP_META[step];
    const index = OFFSET_STAGES.indexOf(step);
    const hasBore = Array.isArray(spec.axis) && spec.axis.every(Number.isFinite);
    const hasShoulder = Boolean(bearing?.seat_faces?.length);

    title.textContent = info.title;
    helpPill.dataset.glossary = info.help;
    helpPill.title = `Quick peek: ${meta.glossaryLabel}`;
    glossaryLabelEl.textContent = meta.glossaryLabel;

    const tailActive = step === 'tail' && Boolean(bearing?.tail);
    cue.textContent = step === 'tail' && tailActive
      ? 'Left-click the face the far end of the shaft can rest against in 3D.'
      : meta.cue;

    for (const [stage, entry] of stepButtons.entries()) {
      const isCurrent = stage === step;
      const isDone =
        (stage === 'bore' && hasBore) ||
        (stage === 'shoulder' && hasBore && hasShoulder) ||
        (stage === 'contact' && hasBore && hasShoulder && index > 2);
      const locked =
        (stage === 'shoulder' && !hasBore) ||
        ((stage === 'contact' || stage === 'tail') && (!hasBore || !hasShoulder));
      entry.btn.classList.toggle('is-active', isCurrent);
      entry.btn.classList.toggle('is-done', isDone && !isCurrent);
      entry.btn.disabled = locked;
      entry.btn.setAttribute('aria-current', isCurrent ? 'step' : 'false');
      if (isDone && !isCurrent) {
        entry.checkWrap.replaceChildren(icon('check', { size: 11 }));
      } else {
        entry.checkWrap.textContent = String(entry.index + 1);
      }
    }

    for (const [name, section] of Object.entries(sections)) section.hidden = name !== step;

    if (step === 'bore') {
      boreSelections.textContent = '';
      if (physical.load_faces.length) {
        for (const id of physical.load_faces) {
          const remove = el('button', {
            class: 'chip-del',
            type: 'button',
            'aria-label': `Remove shaft-bore face ${id}`,
            title: `Remove Face ${id}`,
          }, [icon('x', { size: 11 })]);
          remove.addEventListener('click', () => actions.removeFaceRole('loaded', id));
          boreSelections.append(el('span', { class: 'support-face-pill' }, [`Face ${id}`, remove]));
        }
      } else {
        boreSelections.append(el('span', { class: 'hint', text: 'None selected' }));
      }
      clearBore.hidden = !physical.load_faces.length;
    }

    const problem = offsetStageIssue(physical, step, state.model?.faces ?? []);
    const issueMessage = state.boreFrameError && step === 'bore' ? state.boreFrameError : problem;
    issueText.textContent = issueMessage;
    issue.hidden = !issueMessage;

    const busy = step === 'bore' && state.boreFrameBusy === true;
    next.textContent = busy ? 'Fitting bore…' : meta.primary;
    next.disabled = busy || Boolean(problem);
    back.hidden = index === 0;
    armsShortcut.hidden = !hasBore;
  }};
}

/** Independent assembly editor: dense matrix chrome matching Shaft contact. */
export function createArmAssemblyPanel(host, actions) {
  const panel = el('section', {
    class: 'offset-workflow arm-assembly-workflow offset-win',
    hidden: '',
    'aria-label': 'Arm assembly',
  });
  const swatch = el('span', { class: 'mat-editor-swatch' });
  swatch.style.setProperty('--row-color', '#38bdf8');
  const helpPill = el('button', {
    type: 'button',
    class: 'setup-task-glossary-pill',
    dataset: { glossary: 'shaft-arm-loading' },
    title: 'Explain shaft and arm loading',
  }, [icon('circle-question-mark', { size: 11 }), el('span', { text: 'Shaft & arm' })]);
  const closeBtn = el('button', {
    type: 'button',
    class: 'tool-btn conn-icon-btn',
    title: 'Return to setup',
    'aria-label': 'Close arm assembly editor',
    onclick: () => actions.closeOffsetWorkflow(),
  }, [icon('x', { size: 14 })]);
  const head = el('div', {
    class: 'guided-header mat-editor-head offset-win-head',
    title: 'Drag to move · double-click to reset',
  }, [
    el('div', { class: 'mat-editor-title-wrap' }, [
      el('div', { class: 'mat-editor-kicker' }, [
        swatch,
        el('span', { class: 'conn-insp-tag', text: 'Load arrangement' }),
      ]),
      el('div', { class: 'mat-editor-title', text: 'Arm assembly' }),
    ]),
    el('div', { class: 'mat-editor-head-actions' }, [helpPill, closeBtn]),
  ]);

  const slots = Object.fromEntries(['armHint', 'armRows', 'armButtons', 'rotation', 'preview', 'suggest']
    .map(name => [name, el('div', { class: 'offset-slot', 'data-slot': name })]));
  const issueText = el('span');
  const issue = el('div', { class: 'setup-task-blocker is-blocking offset-win-issue', role: 'status', hidden: '' }, [
    icon('triangle-exclamation-point', { size: 13 }),
    issueText,
  ]);
  const body = el('div', { class: 'offset-win-body' }, [
    ...Object.values(slots),
    issue,
  ]);

  const backToContact = el('button', {
    class: 'tool-btn conn-foot-btn',
    type: 'button',
    onclick: () => actions.setOffsetStep?.('contact'),
  }, [icon('arrow-left', { size: 12 }), 'Shaft contact']);
  const done = el('button', { class: 'tool-btn setup-confirm', type: 'button', text: 'Confirm arms' });
  done.addEventListener('click', () => actions.confirmOffsetArms());
  const footer = el('div', { class: 'offset-win-footer' }, [
    el('div', { class: 'offset-win-footer-left' }, [backToContact]),
    done,
  ]);

  panel.append(head, body, footer);
  host.append(panel);

  return { el: panel, slots, render(state) {
    const physical = state.draft?.physical;
    panel.hidden = !(state.mode === 'setup' && physical?.offset_load && state.offsetStep === 'arms' &&
      !state.mountingStep && !state.layerPickActive);
    if (panel.hidden) return;
    const problem = armAssemblyIssue(physical);
    issueText.textContent = problem;
    issue.hidden = !problem;
    done.disabled = Boolean(problem);
    const hasShoulder = Boolean(physical.offset_load.bearing?.seat_faces?.length);
    backToContact.hidden = !hasShoulder;
  }};
}

/** Physical mounting choices are available with direct OR shaft loading. */
export function createMountingWorkflowPanel(host, actions) {
  const panel = el('section', { class: 'offset-workflow mounting-workflow', hidden: '', 'aria-label': 'Mounting arrangement' });
  const title = el('div', { class: 'lab-card-title' });
  const progress = el('div', { class: 'guided-progress' });
  const question = el('p', { class: 'hint' });
  const mouse = createMouseInstructions();
  const selected = el('div', { class: 'guided-task-content' });
  const help = el('button', { class: 'help-q', type: 'button', 'aria-label': 'Explain this mounting choice', title: 'Explain this mounting choice' }, [icon('circle-question-mark', { size: 14 })]);
  const faceSelect = el('select', { class: 'form-control', 'aria-label': 'Mounting face ID' });
  const assignments = el('div', { class: 'guided-task-content' });
  const next = el('button', { class: 'tool-btn setup-confirm', type: 'button' });
  next.addEventListener('click', () => actions.advanceMountingStep());
  const back = el('button', { class: 'text-button', type: 'button' }, [
    icon('arrow-left', { size: 13 }),
    'Mounting holes',
  ]);
  back.addEventListener('click', () => actions.previousMountingStep());
  const close = el('button', { class: 'tool-btn', type: 'button', text: 'Return to setup' });
  close.addEventListener('click', () => actions.closeMountingWorkflow());
  const manual = el('details', {}, [el('summary', { text: 'Select by face ID instead' }), faceSelect, assignments]);
  const note = el('p', { class: 'hint', text: 'Mounting holds the part in place. It does not choose how the load is applied. Complete mounting stability is checked with the calculation setup.' });
  panel.append(el('div', { class: 'guided-header' }, [
    el('div', { class: 'guided-heading' }, [el('span', { class: 'lab-step-tag', text: 'Mounting arrangement' }), help]),
    title, mouse.node, progress, question,
  ]), selected, manual, note,
    el('div', { class: 'guided-footer' }, [next, back, close]));
  host.append(panel);
  let renderedStep = null;
  return { render(state) {
    const step = state.mountingStep, physical = state.draft?.physical;
    panel.hidden = !(state.mode === 'setup' && physical && MOUNTING_GUIDANCE[step] && !state.layerPickActive);
    if (panel.hidden) return;
    const info = MOUNTING_GUIDANCE[step];
    title.textContent = info.title; question.textContent = info.question; mouse.set(info.mouse, info.mouseNote);
    help.dataset.glossary = info.help;
    progress.textContent = step === 'fixed' ? 'Fixed mounting · Select → Finish' : step === 'holes' ? 'Step 1 of 2 · Mounting holes → Backing / keying faces' : 'Step 2 of 2 · Mounting holes ✓ → Backing / keying faces';
    const roles = step === 'fixed' ? [['fixed', 'Fixed face']]
      : step === 'holes' ? [['pinned_hole', 'Pinned hole']]
      : [['sliding_plane', 'Sliding plane'], ['fixed', 'Fixed / keying face'], ['pinned_hole', 'Pinned hole']];
    const clearLabels = {
      fixed: 'Clear fixed faces',
      sliding_plane: 'Clear sliding plane faces',
      pinned_hole: 'Clear mounting holes',
    };
    selected.textContent = '';
    for (const [role,label] of roles) {
      const ids = physical[({ fixed: 'fixed_faces', pinned_hole: 'pinned_hole_faces', sliding_plane: 'sliding_plane_faces' })[role]];
      const row = el('div', { class: 'face-chip-list' }, [
        el('span', { class: 'form-label', text: `${label}:` }),
        el('button', { class: 'tool-btn', type: 'button', text: clearLabels[role],
          disabled: ids.length ? null : '', onclick: () => actions.clearSupportFaces(role) }),
      ]);
      if (!ids.length) {
        const required = step === 'fixed' || step === 'holes';
        row.append(el('span', { class: required ? 'hint guided-required' : 'hint',
          text: required ? 'None selected yet.' : 'None selected · optional.' }));
      }
      for (const id of ids) {
        const chipLabel = `Remove ${label} ${id}`;
        const remove = el('button', {
          class: 'chip-del',
          type: 'button',
          'aria-label': chipLabel,
          title: chipLabel,
        }, [icon('x', { size: 11 })]);
        remove.addEventListener('click', () => actions.pickSupportFace(id,role));
        row.append(el('span', { class: 'face-chip', text: `Face ${id} ` }, [remove]));
      }
      selected.append(row);
    }
    setOptions(faceSelect, (state.model?.faces ?? []).map(face => ({value:String(face.id),label:`Face ${face.id} · ${face.type}`})), faceSelect.value, {includeBlank:'Choose a face ID'});
    if (renderedStep !== step) {
      assignments.textContent = '';
      for (const [role,label] of roles) {
        const button = el('button', {class:'face-pick-button',type:'button',text:`Assign / remove ${label.toLowerCase()}`});
        button.addEventListener('click', () => { if (faceSelect.value !== '') actions.pickSupportFace(Number(faceSelect.value),role); });
        assignments.append(button);
      }
      manual.open = false;
      renderedStep = step;
    }
    next.textContent = step === 'holes' ? 'Confirm holes → backing / keying' : 'Finish mounting';
    next.disabled = step === 'holes'
      ? !physical.pinned_hole_faces.length
      : !(physical.fixed_faces.length || physical.pinned_hole_faces.length || physical.sliding_plane_faces.length);
    back.hidden = step !== 'restraint';
  }};
}

/* ------------------------------------------------------------------ */
/* Results drawer + legend                                             */
/* ------------------------------------------------------------------ */

export function createOverlayLegend(root, toggle, context = null) {
  let rows = new Map();
  const baseSymbol = (symbol) => el('span', {
    class: `overlay-legend-symbol ${symbol}`, 'aria-hidden': 'true',
  }, symbol === 'arrow' ? [icon('arrow-left', { size: 13 })] : symbol === 'probe' ? [icon('probe', { size: 15 })] : []);
  return (entries) => {
    root.hidden = !entries.length;
    const next = new Map();
    for (const { key, label, symbol, color, swatches, visible, title } of entries) {
      const row = rows.get(key) ?? el('button', {
        class: 'overlay-legend-row',
        type: 'button',
        onclick: () => toggle(key),
        oncontextmenu: (event) => {
          if (!context) return;
          event.preventDefault();
          event.stopPropagation();
          context?.(key, event);
        },
      }, [baseSymbol(symbol), el('span', { text: label })]);
      row.setAttribute('aria-pressed', String(visible));
      row.style.setProperty('--overlay-color', color);
      if (title) row.title = title;
      else row.removeAttribute('title');
      if (row.lastElementChild) row.lastElementChild.textContent = label;
      if (Array.isArray(swatches) && swatches.length > 1) {
        const colors = el('span', { class: 'overlay-legend-swatches', 'aria-hidden': 'true' },
          swatches.map((swatch) => {
            const node = el('span', {
              class: 'overlay-legend-symbol square',
              title: swatch.label,
            });
            node.style.setProperty('--overlay-color', swatch.color);
            return node;
          }));
        row.firstElementChild?.replaceWith(colors);
        row.classList.add('has-swatches');
        row.setAttribute('aria-label', `${label}: ${swatches.map((swatch) => swatch.label).join(', ')}`);
      } else {
        if (!row.firstElementChild?.classList.contains(`overlay-legend-symbol`))
          row.firstElementChild?.replaceWith(baseSymbol(symbol));
        row.classList.remove('has-swatches');
        row.removeAttribute('aria-label');
      }
      next.set(key, row);
    }
    if (next.size !== rows.size || [...next.keys()].some((key) => !rows.has(key))) {
      root.replaceChildren(...next.values());
      rows = next;
    }
  };
}

const SUMMARY_ROWS = [
  ['max_displacement_mm', 'Movement', 'movement-field', 'mm'],
  ['max_von_mises_mpa', 'Material stress', 'material-stress', 'MPa'],
  ['max_strain_norm', 'Strain tensor norm', 'strain-norm', ''],
  ['max_equivalent_plastic_strain_percent', 'Permanent strain', 'plasticity', '%'],
];

const LAYER_SUMMARY_ROWS = [
  ['layer_opening', 'Layer opening', 'layer-opening', 'MPa'],
  ['layer_shear', 'Layer shear', 'layer-shear', 'MPa'],
  ['layer_demand', 'Layer demand', 'layer-demand', '%'],
];

const LAYER_REFERENCE_ROWS = [
  ['yield_mpa', 'Yield reference', 'yield-reference', 'MPa'],
  ['layer_tensile_mpa', 'Layer opening ref', 'layer-aware-material', 'MPa'],
  ['layer_shear_mpa', 'Layer shear ref', 'layer-aware-material', 'MPa'],
];

function withUnit(text, unit = '') {
  if (!unit || text === '—') return text;
  return unit === '%' ? `${text}%` : `${text} ${unit}`;
}

function collectLayerReferences(physical) {
  if (!physical) return [];
  const groups = new Map();
  const add = (name, props) => {
    if (!props || typeof props !== 'object') return;
    const entries = LAYER_REFERENCE_ROWS.filter(([key]) => Number.isFinite(Number(props[key])));
    if (!entries.length) return;
    const sig = `${name || ''}|${entries.map(([key]) => props[key]).join(',')}`;
    if (!groups.has(sig)) groups.set(sig, { name: name || '', props });
  };
  const assignments = Object.values(physical.assembly_assignments ?? {});
  if (assignments.length) {
    for (const assignment of assignments) {
      if (!assignment?.layer_orientation && assignment?.print_bed_face == null) continue;
      add(
        assignment.material?.name,
        assignment.layer_orientation?.properties ?? assignment.material?.layer_model?.properties,
      );
    }
  } else if (physical.layer_orientation) {
    add(
      physical.material?.name,
      physical.layer_orientation.properties ?? physical.material?.layer_model?.properties,
    );
  }
  return [...groups.values()];
}

const CHECK_SUMMARY_ROWS = [
  ['force_balance_relative', 'Force balance (relative)', 'equilibrium-checks'],
  ['moment_balance_relative', 'Moment balance (relative)', 'equilibrium-checks'],
  ['moment_balance_error_nmm', 'Moment balance error · N·mm', 'equilibrium-checks'],
  ['free_residual_relative', 'Free-DOF residual (relative)', 'residuals'],
];

// Solver acceptance tones come from the shared backend-contract module
// (see web/workspace/result-field.js): amber can legitimately cover a
// shaft-bearing moment balance the solver accepted (0.1% to 0.5%).
/**
 * Format an equilibrium / residual check value for makers (noise floor +
 * percentage instead of raw scientific notation) and assign a concern tone
 * (good / warn / alert) while keeping the exact raw value in the tooltip.
 */
function formatEquilibriumCheck(key, value, summary) {
  const num = Number(value);
  if (!Number.isFinite(num)) return { text: formatEvidenceValue(value), tone: '', title: null };
  const abs = Math.abs(num);
  if (key === 'moment_balance_error_nmm') {
    const text = formatNumber(num, 2);
    const rel = Number(summary?.moment_balance_relative);
    const tone = Number.isFinite(rel)
      ? relativeCheckTone(Math.abs(rel), relativeAcceptance('moment_balance_relative', summary))
      : (abs < 0.01 ? 'good' : abs < 1 ? 'warn' : 'alert');
    return {
      text,
      tone,
      title: `Exact moment balance error: ${formatEvidenceValue(num)} N·mm`,
    };
  }
  const pct = abs * 100;
  const text = `${formatNumber(pct, 2)}%`;
  const tone = relativeCheckTone(abs, relativeAcceptance(key, summary));
  return {
    text,
    tone,
    title: `Exact relative value: ${formatEvidenceValue(num)} (${formatPreciseNumber(pct, 3)}%)`,
  };
}

/**
 * Render a 3D load/reaction resultant or coordinate with noise-floor zero-snap,
 * optional headline magnitude, a clean 3-column X / Y / Z breakdown, and exact
 * unrounded values on hover.
 */
function resultantVectorBlock(label, vector, unit, { showMagnitude = true, decimals = 2 } = {}) {
  const raw = Array.isArray(vector) && vector.length === 3 ? vector.map(Number) : [0, 0, 0];
  const mag = Math.hypot(raw[0], raw[1], raw[2]);
  const floor = showMagnitude ? Math.max(1e-4, mag * 1e-5) : 1e-4;
  const clean = raw.map((v) => (!Number.isFinite(v) || Math.abs(v) < floor ? 0 : v));
  const fmt = (v) => (v === 0 ? '0' : formatNumber(v, decimals));
  const exactTitle = `Exact (X, Y, Z): ${raw.map((v) => formatEvidenceValue(v)).join(', ')} ${unit}`;
  const headline = showMagnitude ? `${fmt(mag)} ${unit}` : unit;
  return el('div', { class: 'resultant-block', title: exactTitle }, [
    el('div', { class: 'resultant-head' }, [
      el('span', { class: 'form-label', text: label }),
      el('span', { class: 'form-value evidence-value', text: headline }),
    ]),
    el('div', { class: 'resultant-xyz' }, [
      el('span', { class: 'resultant-axis' }, [el('em', { text: 'X' }), el('span', { text: fmt(clean[0]) })]),
      el('span', { class: 'resultant-axis' }, [el('em', { text: 'Y' }), el('span', { text: fmt(clean[1]) })]),
      el('span', { class: 'resultant-axis' }, [el('em', { text: 'Z' }), el('span', { text: fmt(clean[2]) })]),
    ]),
  ]);
}

const PD_MODE_TEXTS = {
  linear: 'Linear',
  face_normal: 'Face normal',
  radial: 'Radial',
  angular: 'Rotation',
};

const finiteNumber = (value) => {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

/**
 * Prescribed-displacement evidence card rows for the Checks drawer. Every
 * number comes straight from the run summary (`summary.prescribed_displacements`
 * written by pc/calculix_prescribed_displacement.py); nothing is invented.
 */
function prescribedDisplacementCard(pd) {
  const isAngular = pd.mode === 'angular';
  const suffix = isAngular ? 'deg' : 'mm';
  const unit = pd.unit ?? (isAngular ? 'N·mm' : 'N');
  const fmt = (value, decimals = 3) => {
    const n = finiteNumber(value);
    return n === null ? '—' : formatNumber(n, decimals);
  };
  const effort = finiteNumber(pd.applied_effort);
  const realRef = interferenceFitRealWorldRef(
    !isAngular && effort !== null ? Math.abs(effort) : null,
    isAngular && effort !== null ? Math.abs(effort) : null,
  );
  const refBits = isAngular
    ? [realRef.torqueNm, realRef.torqueLbfIn, realRef.torqueFeel]
    : [realRef.forceKgf, realRef.forceFeel];
  const refText = refBits.filter(Boolean).join(' · ');
  const pair = (label, value, title = null) => el('div', { class: 'form-row' }, [
    el('span', { class: 'form-label', text: label }),
    el('span', { class: 'form-value evidence-value', text: value, title }),
  ]);
  const card = el('div', { class: 'rw-evidence-card' });
  card.append(el('p', {
    text: `${pd.id}${pd.name ? ` · ${pd.name}` : ''} · ${PD_MODE_TEXTS[pd.mode] ?? pd.mode} · ${pd.coupling ?? 'local'} coupling`,
  }));
  card.append(pair(
    'Applied effort',
    `${fmt(effort)} ${unit}${refText ? ` · ${refText}` : ''}`,
    refText || null,
  ));
  card.append(pair('Opposing reaction', `${fmt(pd.opposing_reaction)} ${unit}`));
  card.append(pair(
    'Achieved displacement',
    `${fmt(pd[`achieved_displacement_min_${suffix}`])} to ${fmt(pd[`achieved_displacement_max_${suffix}`])} ${suffix} · mean ${fmt(pd[`achieved_displacement_mean_${suffix}`])}`,
  ));
  if (Array.isArray(pd.reaction_force_n) && pd.reaction_force_n.length === 3) {
    card.append(resultantVectorBlock('Net reaction force', pd.reaction_force_n, 'N', { showMagnitude: true, decimals: 2 }));
  }
  if (isAngular && Array.isArray(pd.reaction_moment_nmm) && pd.reaction_moment_nmm.length === 3) {
    card.append(resultantVectorBlock('Net reaction moment', pd.reaction_moment_nmm, 'N·mm', { showMagnitude: true, decimals: 2 }));
  }
  const metaBits = [];
  if (finiteNumber(pd.node_count) !== null) metaBits.push(`${pd.node_count.toLocaleString()} mesh nodes`);
  if (finiteNumber(pd.equation_count) !== null) metaBits.push(`${pd.equation_count.toLocaleString()} constraint equations`);
  if (metaBits.length) card.append(el('p', { class: 'hint', text: metaBits.join(' · ') }));
  const curve = Array.isArray(pd.curve) ? pd.curve : [];
  if (curve.length > 1 && motionHistory(pd)) {
    // Real solver history at every accepted increment — never fabricated.
    card.append(el('details', {}, [
      el('summary', { text: `Reaction history (${curve.length} solved increments)` }),
      ...curve.map((point) => el('div', { class: 'form-row' }, [
        el('span', { class: 'form-label', text: `t ${fmt(point.step_time)}` }),
        el('span', {
          class: 'form-value evidence-value',
          text: `${fmt(point.displacement)} ${suffix} · ${fmt(point.effort)} ${unit}`,
        }),
      ])),
    ]));
  }
  return card;
}

/**
 * Normalize one `summary.interference_fits[]` record into the flat shape the
 * pure `interferenceFitSummarySections` helper reads (derived Coulomb
 * estimates arrive nested in `derived_estimates`, and the solver reports
 * `max_contact_pressure_mpa`).
 */
function interferenceFitFlatRecord(fit) {
  const extent = Array.isArray(fit.axial_contact_extent_mm) ? fit.axial_contact_extent_mm : null;
  const flat = { ...fit, ...(fit.derived_estimates ?? {}) };
  flat.peak_contact_pressure_mpa = fit.max_contact_pressure_mpa;
  flat.active_axial_extent_mm = extent
    ? Math.max(...extent.map(Number)) - Math.min(...extent.map(Number))
    : null;
  return flat;
}

function labelWithGlossary(label, termId, link = null) {
  if (!termId && !link) return el('span', { class: 'form-label', text: label });
  return el('span', { class: 'form-label summary-label-wrap' }, [
    el('span', { text: label }),
    termId ? glossaryButton(label, termId) : null,
    link,
  ]);
}

function evidenceRows(
  container,
  definitions,
  source,
  read = (key) => source[key],
  format = (_key, value) => formatEvidenceValue(value),
) {
  let count = 0;
  for (const [key, label, termId, unit = ''] of definitions) {
    const value = read(key);
    if (value === undefined || value === null) continue;
    container.append(el('div', { class: 'form-row' }, [
      labelWithGlossary(label, termId),
      el('span', { class: 'form-value evidence-value', text: withUnit(format(key, value), unit) }),
    ]));
    count += 1;
  }
  return count;
}

function resultSectionLabel(text) {
  return el('div', { class: 'result-section-label', text });
}

/**
 * Renders the Summary, Checks, and Receipt drawers plus the decoupled top-left Scale card.
 * Per-body & per-connection layer trees live in their own right-rail drawers (results-explorer.js).
 * @param {{summary: HTMLElement, checks: HTMLElement, receipt: HTMLElement}} drawers
 * @param {HTMLElement} legendRoot scale overlay inside the viewport stage
 * @param {Record<string, Function>} actions
 */
export function createResultsDrawer(drawers, legendRoot, actions) {
  let lastRunId = null;

  // ---- Summary drawer ----
  const summaryMeasurements = el('div', {});
  // Compact Joint health block for assembly runs with configured connections.
  const jointHealthRows = el('div', {});
  const jointHealthBlock = el('div', { class: 'joint-health', hidden: '' }, [
    el('div', { class: 'result-section-label summary-label-wrap' }, [
      el('span', { text: 'Joint health' }),
      glossaryButton('Joint health', 'contact-resultants'),
      el('button', {
        type: 'button',
        class: 'summary-jump-icon summary-section-jump',
        title: 'Open Connections drawer',
        'aria-label': 'Open Connections drawer',
        onclick: () => actions.openResultConnectionsDrawer?.(),
      }, [icon('link-2', { size: 13 })]),
    ]),
    jointHealthRows,
  ]);
  const summaryIndicatorLabel = resultSectionLabel('Governing layer indicators');
  const summaryIndicatorRows = el('div', {});
  const summaryIndicatorBlock = el('div', { hidden: '' }, [summaryIndicatorLabel, summaryIndicatorRows]);
  const summaryLayerRefLabel = resultSectionLabel('Layer references');
  const summaryLayerRefRows = el('div', {});
  const summaryLayerRefBlock = el('div', { hidden: '' }, [summaryLayerRefLabel, summaryLayerRefRows]);
  const summaryLoadsLabel = resultSectionLabel('Applied loads');
  const summaryLoadsRows = el('div', {});
  const summaryLoadsBlock = el('div', { hidden: '' }, [summaryLoadsLabel, summaryLoadsRows]);
  const summaryGroupsHost = el('div', { class: 'summary-groups-host' }, [
    summaryIndicatorBlock,
    summaryLayerRefBlock,
    summaryLoadsBlock,
  ]);
  const summaryWarnText = el('span', { class: 'summary-warn-text' });
  const summaryWarnCallout = el('button', {
    type: 'button',
    class: 'summary-warn-callout',
    hidden: '',
    onclick: () => actions.openResultNotesDrawer?.(),
  }, [
    icon('triangle-exclamation-point', { size: 14 }),
    summaryWarnText,
    icon('arrow-up-right', { size: 13 }),
  ]);
  const summaryStateLine = el('p', { class: 'hint' });
  const summaryErrorLine = el('p', { class: 'hint error-text', hidden: '' });
  const summaryMaterialsSingle = el('fieldset', { class: 'result-materials', hidden: '' }, [
    el('legend', { text: 'Surface appearance' }),
  ]);
  const singleMaterialAppearance = createMaterialAppearanceControls(
    (patch) => actions.editResultMaterialLook(singleMaterialName, patch),
    'Part appearance',
  );
  let singleMaterialName = '';
  summaryMaterialsSingle.append(singleMaterialAppearance.root);
  const summaryCopyBtn = el('button', { class: 'primary-action-btn', type: 'button' }, [
    icon('copy-plus', { size: 14 }), 'Copy to Draft',
  ]);
  summaryCopyBtn.addEventListener('click', () => actions.copyToDraft());
  drawers.summary.replaceChildren(
    summaryMeasurements,
    summaryGroupsHost,
    summaryMaterialsSingle,
    summaryWarnCallout,
    summaryStateLine,
    summaryErrorLine,
    summaryCopyBtn,
  );

  // ---- Checks drawer ----
  const checksStateLine = el('p', { class: 'hint' });
  const checkRows = el('div', {});
  const loadResultantLabel = el('div', { class: 'result-section-label summary-label-wrap' }, [
    el('span', { text: 'Load resultants' }),
    glossaryButton('Load resultants', 'load-resultants'),
  ]);
  const loadResultantRows = el('div', {});
  const otherRows = el('div', {});
  const diagnosticsDetails = el('details', { class: 'result-disclosure' }, [
    el('summary', { text: 'Numerical & contact diagnostics' }), otherRows,
  ]);
  drawers.checks.replaceChildren(
    checksStateLine,
    checkRows,
    jointHealthBlock,
    loadResultantLabel,
    loadResultantRows,
    diagnosticsDetails,
  );

  // ---- Receipt drawer (side-by-side comparison scorecard) ----
  const receiptTitle = el('div', { class: 'lab-card-title', hidden: '' });
  const materialTitle = el('div', { class: 'run-material', hidden: '' });
  const receiptMetaLine = el('p', { class: 'hint receipt-meta-line' });
  const receiptStateLine = el('p', { class: 'hint' });
  const receiptPerfLabel = resultSectionLabel('Performance & mesh');
  const receiptPerfRows = el('div', {});
  const receiptOutcomeLabel = resultSectionLabel('Outcomes');
  const receiptOutcomeRows = el('div', {});
  const receiptSetupLabel = resultSectionLabel('Setup snapshot');
  const receiptSetupRows = el('div', {});
  const receiptMaterialsLabel = resultSectionLabel('Materials');
  const receiptMaterialsList = el('div', {});
  const identityRows = el('div', {});
  const identityDetails = el('details', { class: 'result-disclosure' }, [
    el('summary', { text: 'Immutable run ID & metadata' }), identityRows,
  ]);
  const receiptCopyBtn = el('button', { class: 'primary-action-btn', type: 'button' }, [
    icon('copy-plus', { size: 14 }), 'Copy to Draft',
  ]);
  receiptCopyBtn.addEventListener('click', () => actions.copyToDraft());
  const receiptSolveProgress = createSolverProgressVisual({
    embedded: true,
    captionId: 'receiptLoadCaption',
  });
  drawers.receipt.replaceChildren(
    receiptTitle,
    materialTitle,
    receiptMetaLine,
    receiptStateLine,
    receiptPerfLabel,
    receiptPerfRows,
    receiptSolveProgress.section,
    receiptOutcomeLabel,
    receiptOutcomeRows,
    receiptSetupLabel,
    receiptSetupRows,
    receiptMaterialsLabel,
    receiptMaterialsList,
    identityDetails,
    receiptCopyBtn,
  );

  // ---- Top-left Scale card (decoupled from the instance list!) ----
  const fieldSelect = el('select', { class: 'form-control legend-field-select', id: 'fieldSelect' });
  fieldSelect.addEventListener('change', () => actions.setField(fieldSelect.value));
  const fieldDescription = el('div', { class: 'legend-short-def' });
  const histogramCanvas = el('canvas', {
    class: 'scale-histogram',
    width: '192',
    height: '15',
    'aria-hidden': 'true',
    hidden: '',
  });
  const gradient = el('button', {
    class: 'scale-gradient-bar',
    type: 'button',
    title: 'Choose a color palette',
    'aria-haspopup': 'dialog',
    'aria-expanded': 'false',
  });
  const paletteWindow = el('div', {
    class: 'palette-window',
    role: 'dialog',
    'aria-label': 'Available color palettes',
    hidden: '',
  });
  const paletteChoices = el('div', { class: 'palette-choice-list' });
  const paletteButtons = new Map();
  let paletteChoicesSignature = '';
  let gradientSignature = '';
  let distributionSignature = '';
  let cachedDistribution = { heights: null, percentile: null, count: 0 };
  let histogramDrawSignature = '';
  /** @type {{ base: {min: number, max: number}|null, active: {min: number, max: number}|null, editable: boolean, p99: number|null }} */
  let scaleContext = { base: null, active: null, editable: false, p99: null };

  const syncPalettePlacement = () => {
    const host = legendRoot.parentElement;
    if (!host) return;
    const flipLeft = legendRoot.offsetLeft + legendRoot.offsetWidth + 246 > host.clientWidth;
    const flipUp = legendRoot.offsetTop + 360 > host.clientHeight;
    legendRoot.classList.toggle('palette-flip-left', flipLeft);
    legendRoot.classList.toggle('palette-flip-up', flipUp);
  };
  const closePalettePicker = (restoreFocus = false) => {
    const wasOpen = !paletteWindow.hidden;
    paletteWindow.hidden = true;
    gradient.setAttribute('aria-expanded', 'false');
    if (wasOpen && restoreFocus && gradient.isConnected) gradient.focus();
  };
  gradient.addEventListener('click', () => {
    const opening = paletteWindow.hidden;
    if (opening) syncPalettePlacement();
    paletteWindow.hidden = !paletteWindow.hidden;
    gradient.setAttribute('aria-expanded', String(!paletteWindow.hidden));
  });
  paletteWindow.addEventListener('click', (event) => event.stopPropagation());
  document.addEventListener('click', (event) => {
    if (!legendRoot.contains(event.target)) closePalettePicker();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closePalettePicker(true);
  });
  paletteWindow.append(
    el('div', { class: 'palette-window-title', text: 'Choose a palette' }),
    paletteChoices,
  );

  const minHandle = el('button', {
    type: 'button',
    class: 'scale-handle scale-handle-min',
    role: 'slider',
    'aria-label': 'Scale minimum',
    title: 'Drag to raise color floor · double-click to reset',
  });
  const maxHandle = el('button', {
    type: 'button',
    class: 'scale-handle scale-handle-max',
    role: 'slider',
    'aria-label': 'Scale maximum',
    title: 'Drag to lower color ceiling · double-click to reset',
  });
  const handleTrack = el('div', { class: 'scale-handle-track', hidden: '' }, [minHandle, maxHandle]);

  let pendingDragRange;
  let dragRaf = 0;
  function flushDragRange() {
    dragRaf = 0;
    if (pendingDragRange === undefined) return;
    const next = pendingDragRange;
    pendingDragRange = undefined;
    actions.setResultRange?.(next);
  }
  function scheduleDragRange(next) {
    pendingDragRange = next;
    if (!dragRaf) dragRaf = requestAnimationFrame(flushDragRange);
  }

  function wireScaleHandle(handle, which) {
    let dragging = false;
    let pointerId = null;
    const updateFromClientX = (clientX) => {
      if (!scaleContext.editable || !scaleContext.base || !scaleContext.active) return;
      const rect = handleTrack.getBoundingClientRect();
      if (!(rect.width > 0)) return;
      const frac = (clientX - rect.left) / rect.width;
      const next = computeHandleRange(which, frac, scaleContext.active, scaleContext.base);
      scaleContext = { ...scaleContext, active: next ?? scaleContext.base };
      scheduleDragRange(next);
    };
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !scaleContext.editable) return;
      event.preventDefault();
      event.stopPropagation();
      closePalettePicker();
      dragging = true;
      pointerId = event.pointerId;
      handle.classList.add('is-dragging');
      handle.setPointerCapture?.(pointerId);
      updateFromClientX(event.clientX);
    });
    handle.addEventListener('pointermove', (event) => {
      if (!dragging || event.pointerId !== pointerId) return;
      updateFromClientX(event.clientX);
    });
    const endDrag = (event) => {
      if (!dragging || (pointerId != null && event.pointerId !== pointerId)) return;
      dragging = false;
      handle.classList.remove('is-dragging');
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      pointerId = null;
      if (dragRaf) {
        cancelAnimationFrame(dragRaf);
        flushDragRange();
      }
    };
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    handle.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      if (!scaleContext.editable || !scaleContext.base || !scaleContext.active) return;
      const next = computeHandleRange(which, which === 'min' ? 0 : 1, scaleContext.active, scaleContext.base);
      actions.setResultRange?.(next);
    });
    handle.addEventListener('keydown', (event) => {
      if (!scaleContext.editable || !scaleContext.base || !scaleContext.active) return;
      const { lo, hi } = rangeFractions(scaleContext.active, scaleContext.base);
      const current = which === 'min' ? lo : hi;
      const step = event.shiftKey ? 0.05 : 0.01;
      let target = null;
      if (event.key === 'ArrowLeft') target = current - step;
      else if (event.key === 'ArrowRight') target = current + step;
      else if (event.key === 'Home') target = which === 'min' ? 0 : lo + 0.01;
      else if (event.key === 'End') target = which === 'max' ? 1 : hi - 0.01;
      else return;
      event.preventDefault();
      actions.setResultRange?.(computeHandleRange(which, target, scaleContext.active, scaleContext.base));
    });
  }
  wireScaleHandle(minHandle, 'min');
  wireScaleHandle(maxHandle, 'max');

  const minLabel = el('input', {
    class: 'scale-tick-input scale-tick-min',
    id: 'legendMin',
    type: 'text',
    inputmode: 'decimal',
    'aria-label': 'Scale minimum value',
    title: 'Click to enter an exact minimum (or scroll wheel while focused)',
  });
  const maxLabel = el('input', {
    class: 'scale-tick-input scale-tick-max',
    id: 'legendMax',
    type: 'text',
    inputmode: 'decimal',
    'aria-label': 'Scale maximum value',
    title: 'Click to enter an exact maximum (or scroll wheel while focused)',
  });
  function commitTickInput(input, which) {
    if (!scaleContext.editable || !scaleContext.active || !scaleContext.base) return;
    const raw = input.value.trim();
    const parsed = parseDisplayNumber(raw);
    const current = scaleContext.active;
    if (!raw || !Number.isFinite(parsed)) {
      input.value = formatNumber(which === 'min' ? current.min : current.max, 2);
      return;
    }
    const minVal = which === 'min' ? parsed : current.min;
    const maxVal = which === 'max' ? parsed : current.max;
    if (!(maxVal > minVal)) {
      input.value = formatNumber(which === 'min' ? current.min : current.max, 2);
      return;
    }
    const next = { min: minVal, max: maxVal };
    actions.setResultRange?.(isRangeClamped(next, scaleContext.base) ? next : null);
  }
  function wireTickInput(input, which) {
    input.addEventListener('focus', () => {
      if (!scaleContext.editable || !scaleContext.active) return;
      const val = which === 'min' ? scaleContext.active.min : scaleContext.active.max;
      input.value = formatPreciseNumber(val, 6);
      input.select();
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commitTickInput(input, which);
        input.blur();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        if (scaleContext.active) {
          input.value = formatNumber(which === 'min' ? scaleContext.active.min : scaleContext.active.max, 2);
        }
        input.blur();
      }
    });
    input.addEventListener('blur', () => commitTickInput(input, which));
    input.addEventListener('wheel', (event) => {
      if (document.activeElement !== input || !scaleContext.editable || !scaleContext.active || !scaleContext.base) return;
      const delta = event.deltaY;
      if (!Number.isFinite(delta) || delta === 0) return;
      event.preventDefault();
      const activeSpan = Math.max(scaleContext.active.max - scaleContext.active.min, (scaleContext.base.max - scaleContext.base.min) * 0.01);
      const step = activeSpan * (event.shiftKey ? 0.005 : 0.02) * (delta < 0 ? 1 : -1);
      const current = scaleContext.active;
      const val = roundRangeValue((which === 'min' ? current.min : current.max) + step, activeSpan);
      const minVal = which === 'min' ? Math.min(val, current.max - 1e-9) : current.min;
      const maxVal = which === 'max' ? Math.max(val, current.min + 1e-9) : current.max;
      if (!(maxVal > minVal)) return;
      const next = { min: minVal, max: maxVal };
      input.value = formatPreciseNumber(which === 'min' ? minVal : maxVal, 6);
      actions.setResultRange?.(isRangeClamped(next, scaleContext.base) ? next : null);
    }, { passive: false });
  }
  wireTickInput(minLabel, 'min');
  wireTickInput(maxLabel, 'max');

  const rangeLabels = el('div', { class: 'scale-ticks' }, [minLabel, maxLabel]);
  const unitLabel = el('div', { class: 'legend-unit' });
  // Neutral key for nodes without a layer/yield indicator (color matches the viewer's not-evaluated gray).
  const notEvaluatedRow = el('div', { class: 'legend-not-evaluated', hidden: '' }, [
    el('span', { class: 'legend-not-evaluated-swatch', 'aria-hidden': 'true' }),
    el('span', { text: 'Not evaluated (exposed infill)' }),
  ]);
  const clip99Btn = el('button', {
    type: 'button',
    class: 'legend-chip-btn',
    text: '99%',
    title: 'Clip top 1% peak spikes to inspect the body',
    hidden: '',
    onclick: () => {
      if (!scaleContext.editable || !scaleContext.base || scaleContext.p99 == null) return;
      const span = scaleContext.base.max - scaleContext.base.min;
      const targetMax = roundRangeValue(scaleContext.p99, span);
      if (targetMax > scaleContext.base.min) {
        actions.setResultRange?.({ min: scaleContext.base.min, max: targetMax });
      }
    },
  });
  const resetScaleBtn = el('button', {
    type: 'button',
    class: 'legend-chip-btn legend-reset-btn',
    title: 'Reset color scale to full physical range',
    hidden: '',
    onclick: () => {
      if (scaleContext.clamped) actions.setResultRange?.(null);
      else if (scaleContext.filtered) actions.setFieldFilter?.(null);
    },
  }, [icon('rotate-ccw', { size: 10 }), el('span', { text: 'Reset' })]);
  const unitRow = el('div', { class: 'legend-unit-row' }, [
    unitLabel,
    el('div', { class: 'legend-scale-actions' }, [clip99Btn, resetScaleBtn]),
  ]);

  function drawScaleHistogram(heights, lo, hi) {
    const ctx = histogramCanvas.getContext('2d');
    if (!ctx || !heights?.length) return;
    const w = histogramCanvas.width;
    const h = histogramCanvas.height;
    ctx.clearRect(0, 0, w, h);
    const barW = w / heights.length;
    for (let i = 0; i < heights.length; i += 1) {
      const mag = heights[i];
      if (!(mag > 0)) continue;
      const center = (i + 0.5) / heights.length;
      const inside = center >= lo && center <= hi;
      ctx.fillStyle = inside ? 'rgba(130, 224, 204, 0.42)' : 'rgba(148, 163, 184, 0.16)';
      const barH = Math.max(1.5, mag * (h - 1));
      ctx.fillRect(i * barW + 0.5, h - barH, Math.max(1, barW - 1), barH);
    }
  }

  const scaleGlobalBtn = el('button', {
    type: 'button',
    class: 'legend-scale-btn',
    text: 'Global',
    title: 'Use one shared color scale across all visible bodies',
    onclick: () => actions.setResultScaleMode?.('global'),
  });
  const scalePerBodyBtn = el('button', {
    type: 'button',
    class: 'legend-scale-btn',
    text: 'Per body',
    title: 'Auto-scale each body independently to its own min/max',
    onclick: () => actions.setResultScaleMode?.('per-body'),
  });
  const scaleModeToggle = el('div', {
    class: 'legend-scale-mode',
    role: 'group',
    'aria-label': 'Color scale scope',
    hidden: '',
  }, [scaleGlobalBtn, scalePerBodyBtn]);
  const focusName = el('span', { class: 'legend-focus-name' });
  const clearFocusBtn = el('button', {
    type: 'button',
    class: 'text-button',
    title: 'Restore overview of all bodies',
    onclick: () => {
      if (lastFocusedInstances.length) actions.showAllResultInstances();
    },
  }, ['Show all', icon('x', { size: 12 })]);
  const focusBar = el('div', { class: 'legend-focus-bar', hidden: '' }, [focusName, clearFocusBtn]);
  let lastFocusedInstances = [];

  const LEGEND_COMPACT_KEY = 'probablyconverges.legend.compact';
  let legendCompact = false;
  try {
    legendCompact = localStorage.getItem(LEGEND_COMPACT_KEY) === '1';
  } catch {
    legendCompact = false;
  }
  let legendCustomPos = null; // null = default CSS corner; { left, top } = dragged position

  function clampLegendPosition() {
    if (!legendCustomPos || legendRoot.hidden) return;
    const host = legendRoot.parentElement;
    if (!host) return;
    const pad = 8;
    const topMin = host.classList.contains('compare-active') ? 48 : pad;
    const maxLeft = Math.max(pad, host.clientWidth - legendRoot.offsetWidth - pad);
    const maxTop = Math.max(topMin, host.clientHeight - legendRoot.offsetHeight - pad);
    legendCustomPos.left = Math.round(Math.min(Math.max(legendCustomPos.left, pad), maxLeft));
    legendCustomPos.top = Math.round(Math.min(Math.max(legendCustomPos.top, topMin), maxTop));
    legendRoot.style.left = `${legendCustomPos.left}px`;
    legendRoot.style.top = `${legendCustomPos.top}px`;
    if (!paletteWindow.hidden) syncPalettePlacement();
  }

  function resetLegendPosition() {
    legendCustomPos = null;
    legendRoot.style.removeProperty('left');
    legendRoot.style.removeProperty('top');
    if (!paletteWindow.hidden) syncPalettePlacement();
  }

  const compactIconWrap = el('span', { class: 'legend-compact-icon' });
  const compactToggleBtn = el('button', {
    type: 'button',
    class: 'legend-compact-btn',
    onclick: () => {
      legendCompact = !legendCompact;
      try {
        localStorage.setItem(LEGEND_COMPACT_KEY, legendCompact ? '1' : '0');
      } catch {
        // Ignore storage restrictions.
      }
      applyLegendCompact();
      clampLegendPosition();
    },
  }, [compactIconWrap]);

  function applyLegendCompact() {
    legendRoot.classList.toggle('is-compact', legendCompact);
    compactToggleBtn.setAttribute('aria-pressed', String(legendCompact));
    const label = legendCompact ? 'Expand legend controls' : 'Minimize legend for screenshots';
    compactToggleBtn.setAttribute('aria-label', label);
    compactToggleBtn.title = label;
    compactIconWrap.replaceChildren(icon(legendCompact ? 'maximize-2' : 'minimize-2', { size: 12 }));
  }
  applyLegendCompact();

  const dragHandle = el('button', {
    type: 'button',
    class: 'legend-drag-handle',
    'aria-label': 'Drag legend to reposition (double-click to reset)',
    title: 'Drag to move · double-click to reset position',
  }, [icon('grip-vertical', { size: 13 })]);

  // Legend repositioning: the whole legend starts a drag except its controls,
  // the palette window, and the scale-handle track (the drag handle itself is
  // always allowed). The dragged position is session-only; double-clicking the
  // handle resets to the default CSS corner.
  makeDraggable(legendRoot, {
    guard: (event) => !legendRoot.parentElement
      || (!event.target.closest('.legend-drag-handle')
        && Boolean(event.target.closest('select, input, button, a, .palette-window, .scale-handle-track'))),
    capture: false,
    threshold: 3,
    dragClassOnMove: true,
    dblclickTarget: '.legend-drag-handle',
    apply: (pos) => {
      if (!pos) {
        resetLegendPosition();
        return;
      }
      legendCustomPos = pos;
      clampLegendPosition();
    },
    onDragEnd: () => {
      if (!paletteWindow.hidden) syncPalettePlacement();
    },
  });

  if (typeof ResizeObserver === 'function' && legendRoot.parentElement) {
    const legendHostObserver = new ResizeObserver(() => clampLegendPosition());
    legendHostObserver.observe(legendRoot.parentElement);
  }

  legendRoot.append(
    el('div', { class: 'legend-field-header' }, [dragHandle, fieldSelect, compactToggleBtn]),
    fieldDescription,
    histogramCanvas,
    gradient,
    handleTrack,
    rangeLabels,
    unitRow,
    notEvaluatedRow,
    scaleModeToggle,
    focusBar,
    paletteWindow,
  );

  function jumpLink(instanceId, nameMap) {
    const bodyName = formatResultBodyName(instanceId, nameMap);
    return el('button', {
      type: 'button',
      class: 'summary-jump-icon',
      title: `Inspect governing body in Bodies: ${bodyName}`,
      'aria-label': `Inspect governing body in Bodies: ${bodyName}`,
      onclick: () => actions.inspectResultBody?.(instanceId),
      onpointerenter: () => actions.previewResultInstance(instanceId),
      onpointerleave: () => actions.previewResultInstance(null),
    }, [icon('boxes', { size: 13 })]);
  }

  function formatSupportSummary(physical, summary) {
    if (!physical) return null;
    const parts = supportSummaryParts(physical, summary);
    return parts.length ? parts.join(' · ') : null;
  }

  function formatConnectionsSummary(physical) {
    const connections = physical?.connections ?? [];
    if (!connections.length) return null;
    let bonded = 0;
    let contact = 0;
    for (const c of connections) {
      if (c.behavior === 'bonded') bonded += 1;
      else if (c.behavior === 'contact') contact += 1;
    }
    return [
      bonded ? `${bonded} bonded` : null,
      contact ? `${contact} contact` : null,
    ].filter(Boolean).join(' · ') || `${formatCount(connections.length)} pairs`;
  }

  return {
    render(state) {
      const run = state.run;
      const runChanged = run?.receipt?.id !== lastRunId;
      lastRunId = run?.receipt?.id ?? null;
      lastFocusedInstances = focusedResultInstances(run);
      if (runChanged) closePalettePicker();

      const summary = run?.summary;
      const assembly = summary?.assembly ?? null;
      const nameMap = resolveResultInstanceNames(state);

      // ---- Receipt drawer (comparison scorecard) ----
      receiptTitle.hidden = !run?.receipt;
      receiptTitle.textContent = run?.receipt
        ? run.receipt.name || `Run ${shortId(run.receipt.id)}`
        : '';
      if (run?.loading) {
        receiptStateLine.hidden = false;
        receiptStateLine.className = 'hint';
        receiptStateLine.textContent = 'Loading run…';
      } else if (run?.error) {
        receiptStateLine.hidden = false;
        receiptStateLine.className = 'hint error-text';
        receiptStateLine.textContent = `Could not load run: ${run.error}`;
      } else if (!run?.receipt) {
        receiptStateLine.hidden = false;
        receiptStateLine.className = 'hint';
        receiptStateLine.textContent = 'Open a completed run to inspect its immutable receipt.';
      } else {
        receiptStateLine.hidden = true;
        receiptStateLine.textContent = '';
      }
      receiptPerfRows.textContent = '';
      receiptOutcomeRows.textContent = '';
      receiptSetupRows.textContent = '';
      receiptMaterialsList.textContent = '';
      identityRows.textContent = '';
      if (runChanged) {
        identityDetails.open = false;
        diagnosticsDetails.open = false;
      }
      identityDetails.hidden = !run?.receipt;
      const instanceAssignments = Object.values(run?.receipt?.physical?.assembly_assignments ?? {});
      materialTitle.textContent = instanceAssignments.length
        ? `Assembly · ${formatCount(instanceAssignments.length)} bodies`
        : run?.receipt?.physical?.material?.name ?? '';
      materialTitle.hidden = !materialTitle.textContent;
      receiptMetaLine.textContent = run?.receipt
        ? [
            run.receipt.state,
            run.receipt.created ? new Date(run.receipt.created).toLocaleString() : null,
          ].filter(Boolean).join(' · ')
        : '';
      receiptMetaLine.hidden = !receiptMetaLine.textContent;

      // 1. Performance & mesh
      if (summary) {
        const totalSec = Number.isFinite(summary.total_seconds) ? summary.total_seconds : summary.elapsed_seconds;
        const solveSec = Number.isFinite(summary.elapsed_seconds) ? summary.elapsed_seconds : null;
        const prepSec = Number.isFinite(summary.total_seconds) && Number.isFinite(summary.elapsed_seconds)
          ? Math.max(0, summary.total_seconds - summary.elapsed_seconds)
          : null;
        receiptPerfRows.append(
          ...rows([
            ['Total time', Number.isFinite(totalSec) && totalSec >= 0 ? formatDuration(totalSec) : null],
            ['Solver time', Number.isFinite(summary.total_seconds) && solveSec != null && solveSec >= 0 ? formatDuration(solveSec) : null],
            ['Mesh & prep', prepSec != null && prepSec >= 0.05 ? formatDuration(prepSec) : null],
            ['Tetrahedra', Number.isFinite(summary.elements) ? summary.elements.toLocaleString() : null],
            ['DOFs', Number.isFinite(summary.dofs) ? summary.dofs.toLocaleString() : null],
            ['Min mesh quality', Number.isFinite(summary.min_mesh_quality) ? formatMeshQuality(summary.min_mesh_quality) : null],
          ]),
        );

        // 2. Outcomes
        receiptOutcomeRows.append(
          ...rows([
            ['Movement', Number.isFinite(summary.max_displacement_mm) ? formatFieldValue('max_displacement_mm', summary.max_displacement_mm, { unit: 'mm' }) : null],
            ['Material stress', Number.isFinite(summary.max_von_mises_mpa) ? formatFieldValue('max_von_mises_mpa', summary.max_von_mises_mpa, { unit: 'MPa' }) : null],
            ['Permanent strain', Number.isFinite(summary.max_equivalent_plastic_strain_percent)
              ? `${formatFieldValue('max_equivalent_plastic_strain_percent', summary.max_equivalent_plastic_strain_percent)}%` : null],
            ['Force balance error', Number.isFinite(summary.force_balance_relative)
              ? formatEquilibriumCheck('force_balance_relative', summary.force_balance_relative, summary).text : null],
            ['Moment balance error', Number.isFinite(summary.moment_balance_relative)
              ? formatEquilibriumCheck('moment_balance_relative', summary.moment_balance_relative, summary).text : null],
          ]),
        );
      }
      receiptPerfLabel.hidden = receiptPerfRows.hidden = receiptPerfRows.childElementCount === 0;
      receiptSolveProgress.render(summary?.solver_progress ?? run?.solverProgress ?? null, false, null, run?.id);
      receiptOutcomeLabel.hidden = receiptOutcomeRows.hidden = receiptOutcomeRows.childElementCount === 0;

      // 3. Setup snapshot
      if (run?.receipt) {
        const receiptPhysical = run.receipt.physical;
        const perBodyOverrides = Object.keys(receiptPhysical?.instance_target_mm ?? {}).length;
        const meshTargetText = receiptPhysical
          ? `${formatNumber(receiptPhysical.mesh_mm, 2)} mm${perBodyOverrides ? ` · ${formatCount(perBodyOverrides)} body override${perBodyOverrides === 1 ? '' : 's'}` : ''}`
          : null;
        const refine = receiptPhysical?.mesh_refinement;
        const refineText = refine
          ? `${formatNumber(refine.size_mm, 2)} mm over ${formatCount(refine.faces.length)} face${refine.faces.length === 1 ? '' : 's'} (${formatNumber(refine.distance_mm, 1)} mm)`
          : null;
        const loadText = placeholderLoad(receiptPhysical)
          ? (receiptPhysical.self_weight ? 'Self-weight' : null)
          : receiptPhysical
          ? `${loadSummaryText(receiptPhysical)}${receiptPhysical.self_weight ? ' + self-weight' : ''}${receiptPhysical.additional_loads?.length ? ` · +${formatCount(receiptPhysical.additional_loads.length)} load${receiptPhysical.additional_loads.length === 1 ? '' : 's'}` : ''}`
          : null;
        receiptSetupRows.append(
          ...rows([
            ['Mesh target', meshTargetText],
            ['Local refinement', refineText],
            ['Load', loadText],
            ...[...motionSetup(receiptPhysical).values()].map(({ label, text }) => [label, text]),
            ['Supports', formatSupportSummary(receiptPhysical, summary)],
            ['Connections', formatConnectionsSummary(receiptPhysical)],
            ['Analysis', receiptPhysical && analysisLabel(receiptPhysical)],
            ['Solver', run.receipt.physical?.solver
              ? `${formatSolverName(run.receipt.physical.solver)}${receiptPhysical?.threads ? ` (${receiptPhysical.threads}T)` : ''}`
              : null],
            ['Load stepping', run.receipt.physical?.solver === 'calculix-static'
              ? (() => {
                  const rawAuto = run.receipt.physical.auto_step_growth;
                  if (rawAuto === false) {
                    const cap = run.receipt.physical.max_increment ?? 0.1;
                    return `Capped at ${formatNumber(cap * 100, 1)}% max`;
                  }
                  return rawAuto === true ? 'Automatic growth' : 'Legacy (10% cap)';
                })()
              : null],
            ['Layer setup', instanceAssignments.length
              ? `${formatCount(instanceAssignments.filter((assignment) => assignment.print_bed_face).length)} layer-aware bodies`
              : layerAwareText(receiptPhysical)],
          ]),
        );
        const printSetup = createReceiptPrintSetup(summary);
        if (printSetup) receiptSetupRows.append(printSetup);
        receiptSetupRows.append(...rows([['Offset setup', offsetLoadText(receiptPhysical)]]));

        // 5. Immutable run ID & metadata (collapsed)
        identityRows.append(
          ...rows([
            ['Immutable run ID', run.receipt.id],
            ['State', run.receipt.state],
            ['Created', run.receipt.created ? new Date(run.receipt.created).toLocaleString() : null],
            ['Model volume', Number.isFinite(summary?.volume_mm3) ? `${formatNumber(summary.volume_mm3, 1)} mm³` : null],
            ['Solver build', summary?.solver ?? null],
          ]),
        );
      }
      receiptSetupLabel.hidden = receiptSetupRows.hidden = receiptSetupRows.childElementCount === 0;

      // 4. Deduplicated materials (with inline provenance info button — never raw "null"!)
      if (assembly?.instances?.length) {
        const matGroups = new Map();
        for (const body of assembly.instances) {
          if (!matGroups.has(body.material)) {
            matGroups.set(body.material, {
              name: body.material,
              count: 0,
              behaviors: new Set(),
              provenance: null,
            });
          }
          const g = matGroups.get(body.material);
          g.count += 1;
          if (body.constitutive_model) g.behaviors.add(formatConstitutiveModel(body.constitutive_model));
          if (!g.provenance && body.plasticity_model?.provenance) g.provenance = body.plasticity_model.provenance;
        }
        receiptMaterialsLabel.hidden = false;
        for (const group of matGroups.values()) {
          const prov = provenanceDetails(group.provenance, 'plasticity', `${group.name} hardening basis`);
          receiptMaterialsList.append(
            el('div', { class: 'form-row' }, [
              el('span', { class: 'form-label', text: `${group.name} (${formatCount(group.count)})` }),
              el('span', { class: 'form-value receipt-value-with-help' }, [
                [...group.behaviors].join(', ') || 'Elastic',
                prov,
              ]),
            ]),
          );
        }
      } else {
        receiptMaterialsLabel.hidden = true;
      }

      summaryCopyBtn.hidden = receiptCopyBtn.hidden = !run?.receipt;
      summaryCopyBtn.disabled = receiptCopyBtn.disabled = state.copyBusy === true;

      // ---- Summary drawer ----
      summaryLoadsBlock.hidden = true;
      summaryMeasurements.textContent = '';
      summaryIndicatorRows.textContent = '';
      summaryLayerRefRows.textContent = '';
      summaryLayerRefBlock.hidden = summaryLayerRefLabel.hidden = summaryLayerRefRows.hidden = true;
      summaryWarnCallout.hidden = true;

      // Single-part surface appearance editor (for assemblies, material looks live in the Bodies drawer!)
      const singleMaterials = !assembly ? resultMaterialGroups(run) : new Map();
      const showSingleLook = !assembly && singleMaterials.size === 1 && canEditResultMaterialLooks(run);
      summaryMaterialsSingle.hidden = !showSingleLook;
      if (showSingleLook) {
        singleMaterialName = [...singleMaterials.keys()][0];
        singleMaterialAppearance.render(
          [resultMaterialLook(run, singleMaterialName)],
          state.appearance.model_color,
        );
      }

      if (summary) {
        const worstStressBody = assembly?.instances?.length
          ? [...assembly.instances].sort((a, b) => (b.peak_von_mises_mpa ?? -1) - (a.peak_von_mises_mpa ?? -1))[0]
          : null;
        const worstPlasticBody = assembly?.instances?.length
          ? [...assembly.instances]
              .map((body) => ({
                body,
                percent: body.max_equivalent_plastic_strain_percent ??
                  (body.max_equivalent_plastic_strain != null
                    ? 100 * body.max_equivalent_plastic_strain
                    : null),
              }))
              .filter(({ percent }) => percent != null)
              .sort((a, b) => b.percent - a.percent)[0]?.body ?? null
          : null;

        for (const [key, label, termId, unit = ''] of SUMMARY_ROWS) {
          const value = summary[key];
          if (value === undefined || value === null) continue;
          const linkBody =
            key === 'max_von_mises_mpa' ? worstStressBody
            : key === 'max_equivalent_plastic_strain_percent' ? worstPlasticBody
            : null;
          const formatted = typeof value === 'number' ? formatFieldValue(key, value) : formatEvidenceValue(value);
          summaryMeasurements.append(el('div', { class: 'form-row' }, [
            labelWithGlossary(label, termId, linkBody ? jumpLink(linkBody.instance_id, nameMap) : null),
            el('span', { class: 'form-value evidence-value', text: withUnit(formatted, unit) }),
          ]));
          // Place Yield onset right after Material stress in the primary block.
          if (key === 'max_von_mises_mpa') {
            let yieldVal = summary.layer_indicators?.yield_demand?.value;
            let yieldBodyId = null;
            if (yieldVal == null && assembly?.instances?.length) {
              for (const body of assembly.instances) {
                const v = body.layer_peaks?.yield_demand;
                if (v != null && (yieldVal == null || v > yieldVal)) {
                  yieldVal = v;
                  yieldBodyId = body.instance_id;
                }
              }
            }
            if (yieldVal != null) {
              const yf = typeof yieldVal === 'number' ? formatFieldValue('yield_demand', yieldVal) : formatEvidenceValue(yieldVal);
              summaryMeasurements.append(el('div', { class: 'form-row' }, [
                labelWithGlossary('Yield onset', 'yield-onset', yieldBodyId != null ? jumpLink(yieldBodyId, nameMap) : null),
                el('span', { class: 'form-value evidence-value', text: withUnit(yf, '%') }),
              ]));
            }
          }
        }

        if (summary.interference_fits?.length || summary.prescribed_displacements?.length) {
          summaryMeasurements.append(motionSummary(summary, actions.resultGuideAppearance?.() ?? state.appearance, actions));
        }

        // ---- Compact Joint health (assembly connections only) ----
        const jointHealth = assembly?.connections?.length
          ? jointHealthSummary({
              assembly,
              connectionOrganization: run?.receipt?.connectionOrganization ?? null,
              nameMap,
              modelLoad: modelLoadN(summary),
              warnings: Array.isArray(summary.warnings) ? summary.warnings : [],
              restraintWarnings: receiptRestraintWarnings(run?.receipt),
            })
          : null;
        jointHealthBlock.hidden = !jointHealth;
        jointHealthRows.textContent = '';
        if (jointHealth) {
          const coverageNote = (coverage) => coverage && coverage.available < coverage.eligible
            ? ` (${coverage.available}/${coverage.eligible} eligible pairs)`
            : '';
          const pairLink = (pairKey, label, coverage = null) => {
            const tip = `Inspect pair in Connections: ${label}${coverageNote(coverage)}`;
            return el('button', {
              type: 'button',
              class: 'summary-jump-icon',
              title: tip,
              'aria-label': tip,
              onclick: () => actions.openResultConnectionPair?.(pairKey),
            }, [icon('link-2', { size: 13 })]);
          };
          const valueCell = (text, title = null) =>
            el('span', { class: 'form-value evidence-value', text, title });
          const addJointRow = (label, termId, cell, link = null) => jointHealthRows.append(
            el('div', { class: 'form-row' }, [
              labelWithGlossary(label, termId, link),
              cell,
            ]),
          );
          if (jointHealth.contactPairs) {
            addJointRow('Engaged contact pairs', 'contact-resultants', valueCell(
              `${jointHealth.engagedPairs} / ${jointHealth.contactPairs}`,
            ));
            if (jointHealth.openPairs) {
              addJointRow('Open contact pairs', null, valueCell(String(jointHealth.openPairs)));
            }
          }
          if (jointHealth.bondedPairs) {
            addJointRow('Bonded pairs', jointHealth.contactPairs ? null : 'contact-resultants', valueCell(
              String(jointHealth.bondedPairs),
            ));
          }
          if (jointHealth.lowestEngagement) {
            const note = coverageNote(jointHealth.lowestEngagement.coverage);
            addJointRow(
              'Lowest engagement',
              'patch-engagement',
              valueCell(
                withUnit(formatNumber(100 * jointHealth.lowestEngagement.fraction, 1), '%'),
                note ? `${jointHealth.lowestEngagement.label}${note}` : null,
              ),
              pairLink(jointHealth.lowestEngagement.pairKey, jointHealth.lowestEngagement.label, jointHealth.lowestEngagement.coverage),
            );
          }
          if (jointHealth.highestPressure) {
            const note = coverageNote(jointHealth.highestPressure.coverage);
            addJointRow(
              'Peak patch pressure',
              'patch-average-pressure',
              valueCell(
                withUnit(formatNumber(jointHealth.highestPressure.pressureMpa, 2), 'MPa'),
                note ? `${jointHealth.highestPressure.label}${note}` : null,
              ),
              pairLink(jointHealth.highestPressure.pairKey, jointHealth.highestPressure.label, jointHealth.highestPressure.coverage),
            );
          }
          if (jointHealth.highestFrictionDemand) {
            const note = coverageNote(jointHealth.highestFrictionDemand.coverage);
            addJointRow(
              'Peak friction demand',
              'patch-friction-utilization',
              valueCell(
                withUnit(formatNumber(100 * jointHealth.highestFrictionDemand.fraction, 1), '%'),
                note ? `${jointHealth.highestFrictionDemand.label}${note}` : null,
              ),
              pairLink(
                jointHealth.highestFrictionDemand.pairKey,
                jointHealth.highestFrictionDemand.label,
                jointHealth.highestFrictionDemand.coverage,
              ),
            );
          }
          if (jointHealth.preload) {
            const preloadTip = [
              `${jointHealth.preload.unloading} unloading`,
              `${jointHealth.preload.growth} growth`,
              `min ${formatNumber(100 * jointHealth.preload.min, 1)}%`,
              jointHealth.preload.count < jointHealth.preload.eligible
                ? `${formatCount(jointHealth.preload.count)}/${jointHealth.preload.eligible} preloaded pairs`
                : '',
            ].filter(Boolean).join(' · ');
            addJointRow(
              'Preload retention',
              'preload-retention',
              valueCell(withUnit(formatNumber(100 * jointHealth.preload.typical, 1), '%'), preloadTip),
            );
          }
          if (jointHealth.contactRestraintWarnings.length) {
            addJointRow(
              'Contact-restraint warnings',
              null,
              valueCell(`${jointHealth.contactRestraintWarnings.length} saved`),
              el('button', {
                type: 'button',
                class: 'summary-jump-icon',
                title: 'Open Notes & warnings for the full saved text',
                'aria-label': 'Open Notes & warnings',
                onclick: () => actions.openResultNotesDrawer?.(),
              }, [icon('triangle-exclamation-point', { size: 13 })]),
            );
          }
        }

        // Governing worst-case Layer Indicators (deduplicated: ONE 4-row summary, never 40 copies!)
        let layerCount = 0;
        const layer = summary.layer_indicators;
        if (layer) {
          layerCount += evidenceRows(
            summaryIndicatorRows,
            LAYER_SUMMARY_ROWS,
            layer,
            (key) => layer[key]?.value,
            (key, value) => (typeof value === 'number' ? formatFieldValue(key, value) : formatEvidenceValue(value)),
          );
        } else if (assembly?.instances?.length) {
          for (const [key, label, termId, unit = ''] of LAYER_SUMMARY_ROWS) {
            let best = null;
            for (const body of assembly.instances) {
              const val = body.layer_peaks?.[key];
              if (val == null) continue;
              if (!best || val > best.val) best = { val, id: body.instance_id };
            }
            if (!best) continue;
            layerCount += 1;
            const formatted = typeof best.val === 'number' ? formatFieldValue(key, best.val) : formatEvidenceValue(best.val);
            summaryIndicatorRows.append(
              el('div', { class: 'form-row' }, [
                labelWithGlossary(label, termId, jumpLink(best.id, nameMap)),
                el('span', { class: 'form-value evidence-value', text: withUnit(formatted, unit) }),
              ]),
            );
          }
        }
        summaryIndicatorBlock.hidden = summaryIndicatorLabel.hidden = summaryIndicatorRows.hidden = layerCount === 0;
        const refGroups = layerCount > 0 ? collectLayerReferences(run?.receipt?.physical) : [];
        for (const group of refGroups) {
          if (refGroups.length > 1 && group.name) {
            summaryLayerRefRows.append(el('div', { class: 'summary-ref-material', text: group.name }));
          }
          for (const [key, label, termId, unit = ''] of LAYER_REFERENCE_ROWS) {
            const raw = Number(group.props[key]);
            if (!Number.isFinite(raw)) continue;
            summaryLayerRefRows.append(el('div', { class: 'form-row' }, [
              labelWithGlossary(label, termId),
              el('span', { class: 'form-value evidence-value', text: withUnit(formatFieldValue(key, raw), unit) }),
            ]));
          }
        }
        summaryLayerRefBlock.hidden = summaryLayerRefLabel.hidden = summaryLayerRefRows.hidden = refGroups.length === 0;

        // ---- Applied loads summary (bottom of Summary drawer for immediate context) ----
        summaryLoadsRows.textContent = '';
        const phys = run?.receipt?.physical ?? null;
        if (phys) {
          const KIND_LABEL = {
            force: 'Force',
            mass: 'Mass',
            pressure: 'Pressure',
            torque: 'Torque',
          };
          const fmtLoadVal = (entry) => summaryLoadValue(entry);
          const addLoadRow = (label, value, title = null) => summaryLoadsRows.append(
            el('div', { class: 'form-row' }, [
              el('span', { class: 'form-label', text: label }),
              el('span', { class: 'form-value evidence-value', text: value, title }),
            ]),
          );
          const fmtVec = (vec) => (
            Array.isArray(vec) && vec.length === 3 && vec.every(Number.isFinite)
              ? `[${vec.map((n) => formatNumber(n, 2)).join(', ')}]`
              : null
          );
          const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
          const loadTag = (entry, fallback) => {
            const explicit = entry?.name ?? entry?.label;
            if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
            const rawId = entry?.load_id ?? entry?.id;
            if (typeof rawId === 'string' && rawId.trim() && !UUID_RE.test(rawId.trim())) return rawId.trim();
            return fallback;
          };
          const extraLoads = Array.isArray(phys.additional_loads) ? phys.additional_loads : [];
          const hasMultiple = extraLoads.length > 0;
          if (phys.offset_load) {
            const ol = phys.offset_load;
            const kind = KIND_LABEL[ol.load_kind ?? phys.load_kind] ?? 'Offset load';
            // Real records keep the load amount/unit on `phys`; older offset
            // specs nested it under `offset_load`, so prefer whichever carries
            // the actual amount.
            const offsetSource = Number.isFinite(ol.amount) || Number.isFinite(ol.entered_amount)
              ? ol
              : phys;
            addLoadRow(hasMultiple ? `${loadTag(phys, 'L1')} · Offset ${kind.toLowerCase()}` : `Offset ${kind.toLowerCase()}`, fmtLoadVal(offsetSource));
          } else if (!placeholderLoad(phys) && (phys.load_kind || Number.isFinite(phys.amount))) {
            const kind = KIND_LABEL[phys.load_kind] ?? 'Load';
            const faces = Array.isArray(phys.load_faces) ? phys.load_faces.length : 0;
            const dirVec = fmtVec(phys.direction);
            const tipParts = [
              dirVec ? `Direction: ${dirVec}` : '',
              faces ? `${faces} face${faces === 1 ? '' : 's'}` : '',
            ].filter(Boolean);
            addLoadRow(
              hasMultiple ? `${loadTag(phys, 'L1')} · ${kind}` : kind,
              fmtLoadVal(phys),
              tipParts.length ? tipParts.join(' · ') : null,
            );
            if (!hasMultiple && dirVec) {
              addLoadRow('Direction (X, Y, Z)', dirVec);
            }
          }
          for (let i = 0; i < extraLoads.length; i += 1) {
            const extra = extraLoads[i];
            if (!extra) continue;
            const kind = KIND_LABEL[extra.kind ?? extra.load_kind] ?? 'Load';
            const id = loadTag(extra, `L${i + 2}`);
            const faces = Array.isArray(extra.faces ?? extra.load_faces) ? (extra.faces ?? extra.load_faces).length : 0;
            const dirVec = fmtVec(extra.direction);
            const tipParts = [
              dirVec ? `Direction: ${dirVec}` : '',
              faces ? `${faces} face${faces === 1 ? '' : 's'}` : '',
            ].filter(Boolean);
            addLoadRow(`${id} · ${kind}`, fmtLoadVal(extra), tipParts.length ? tipParts.join(' · ') : null);
          }
          if (phys.self_weight) {
            addLoadRow('Self-weight', 'Enabled');
          }
        }
        summaryLoadsBlock.hidden = summaryLoadsLabel.hidden = summaryLoadsRows.hidden = summaryLoadsRows.childElementCount === 0;

        const warnings = Array.isArray(summary.warnings) ? summary.warnings : [];
        const warnSummary = summarizeWarningsLine(warnings, { runCompleted: true, modelChecks: resultModelChecks(summary, run.receipt?.physical) });
        summaryWarnCallout.hidden = !warnSummary;
        if (warnSummary) {
          summaryWarnText.textContent = warnSummary;
          summaryWarnCallout.title = 'Open Notes & warnings drawer';
        }

        // ---- Checks drawer ----
        checkRows.textContent = '';
        loadResultantRows.textContent = '';
        otherRows.textContent = '';
        for (const [key, label, termId] of CHECK_SUMMARY_ROWS) {
          const raw = summary[key];
          if (raw === undefined || raw === null) continue;
          const formatted = formatEquilibriumCheck(key, raw, summary);
          checkRows.append(el('div', { class: 'form-row' }, [
            labelWithGlossary(label, termId),
            el('span', {
              class: `form-value evidence-value${formatted.tone ? ` check-tone-${formatted.tone}` : ''}`,
              text: formatted.text,
              title: formatted.title,
            }),
          ]));
        }
        if (summary.loads?.length > 1 || summary.loads?.some((load) => load.moment_nmm)) {
          loadResultantLabel.hidden = loadResultantRows.hidden = false;
          for (const [index, load] of summary.loads.entries()) {
            loadResultantRows.append(
              load.moment_nmm
                ? resultantVectorBlock(`Load ${index + 1} applied torque`, load.moment_nmm, 'N·mm', { showMagnitude: true, decimals: 1 })
                : resultantVectorBlock(`Load ${index + 1} resultant`, load.resultant_n, 'N', { showMagnitude: true, decimals: 2 }),
              resultantVectorBlock('Loaded area center', load.centroid_mm, 'mm', { showMagnitude: false, decimals: 2 }),
            );
          }
          if (summary.loads.some((load) => load.moment_nmm) && summary.reaction_moment_nmm) {
            loadResultantRows.append(
              resultantVectorBlock('Support reaction moment', summary.reaction_moment_nmm, 'N·mm', { showMagnitude: true, decimals: 1 }),
            );
          }
        } else if (assembly?.load_center_mm && Number.isFinite(assembly.load_direction_displacement_mm)) {
          loadResultantLabel.hidden = loadResultantRows.hidden = false;
          loadResultantRows.append(
            resultantVectorBlock('Loaded area center', assembly.load_center_mm, 'mm', { showMagnitude: false, decimals: 2 }),
            ...rows([
              ['Mean displacement along load', `${formatNumber(assembly.load_direction_displacement_mm, 2)} mm`],
            ]),
          );
        } else {
          loadResultantLabel.hidden = loadResultantRows.hidden = true;
        }

        // Curated numerical & contact diagnostics (never a raw catch-all dump).
        const addDiagRow = (label, text, { tone = '', title = null } = {}) => {
          otherRows.append(el('div', { class: 'form-row' }, [
            el('span', { class: 'form-label', text: label }),
            el('span', {
              class: `form-value evidence-value${tone ? ` check-tone-${tone}` : ''}`,
              text,
              title,
            }),
          ]));
        };

        if (summary.interference_fits?.length || summary.prescribed_displacements?.length) {
          otherRows.append(el('p', { class: 'hint' }, [
            'Net force adds directions. Opposite pushes can balance even when the squeeze or torque is large. See Summary for effort and contact forces.',
            glossaryButton('Load resultants', 'load-resultants'),
          ]));
        }
        if (Array.isArray(summary.applied_force_n) && summary.applied_force_n.length === 3) {
          otherRows.append(resultantVectorBlock('Applied force', summary.applied_force_n, 'N', { showMagnitude: true, decimals: 2 }));
        }
        if (Array.isArray(summary.reaction_force_n) && summary.reaction_force_n.length === 3) {
          otherRows.append(resultantVectorBlock('Reaction force', summary.reaction_force_n, 'N', { showMagnitude: true, decimals: 2 }));
        }
        if (Number.isFinite(summary.loaded_area_mm2) && summary.loaded_area_mm2 > 0) {
          addDiagRow('Loaded area', `${formatNumber(summary.loaded_area_mm2, 1)} mm²`);
        }
        if (summary.screw_mount) {
          const clamp = summary.screw_mount;
          const { force_n, friction, preload, working } = clamp;
          const screws = clamp.screws ?? [];
          const bodyName = clamp.hardware?.clamped_body_name;
          const details = el('details', { class: 'result-assumptions', open: '' }, [
            el('summary', { text: 'Screw mount' }),
            ...(bodyName ? [el('p', { class: 'hint', text: `Clamped body · ${bodyName}` })] : []),
            el('p', { class: 'hint', text: `Total clamp force ${formatNumber(force_n)} N · ${screws.length} ${screws.length === 1 ? 'screw' : 'screws'} · Surface friction μ ${formatNumber(friction)}` }),
          ]);
          const footprint = clamp.hardware?.backing_footprint;
          if (footprint?.loops_2d?.length && clamp.hardware?.origin_mm) {
            const o = clamp.hardware.origin_mm;
            const xAxis = clamp.hardware.x;
            const yAxis = clamp.hardware.y;
            const screws2d = screws.map((screw, index) => {
              const p = screw.hardware?.origin_mm;
              if (!p) return null;
              const rel = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
              return {
                u: rel[0] * xAxis[0] + rel[1] * xAxis[1] + rel[2] * xAxis[2],
                v: rel[0] * yAxis[0] + rel[1] * yAxis[1] + rel[2] * yAxis[2],
                index,
                complete: true,
                diameterMm: screw.hardware?.head_diameter_mm ?? 4,
              };
            }).filter(Boolean);
            const fpSvg = clampFootprintSvg(footprint, screws2d, -1);
            if (fpSvg) details.append(fpSvg);
          }
          const screwHost = screws.length > 2
            ? el('details', {}, [el('summary', { text: `Screw hardware (${screws.length})` })])
            : details;
          for (const [index, screw] of screws.entries()) {
            screwHost.append(el('p', { text: `Screw ${index + 1} · ${clampHardwareText(screw.hardware)} · ${formatNumber(screw.force_n)} N` }),
              clampSection(screw.hardware), ...screw.hardware.notices.map((text) => el('p', { class: 'hint', text })));
            const height = screw.head_above_seat_rim_mm;
            if (Number.isFinite(height)) {
              const position = Math.abs(height) < .05 ? 'flush' :
                `${formatSmallLengthMm(Math.abs(height))} ${height > 0 ? 'proud of the rim' : 'below the rim'}`;
              screwHost.append(el('p', { class: 'hint', text: `Head position under load · ${position}` }));
            }
          }
          if (screwHost !== details) details.append(screwHost);
          details.append(el('p', { class: 'hint',
            text: `Backing surface movement · ${formatSmallLengthMm(clamp.max_backing_motion_mm)} along backing · ${formatSmallLengthMm(clamp.max_backing_opening_mm)} opening · ${formatNumber(clamp.backing_rotation_deg, 2)}° average turn` }));
          otherRows.append(details);
          const seated = preload?.contacts ?? {}, loaded = working?.contacts ?? {};
          for (const role of new Set([...Object.keys(seated), ...Object.keys(loaded)])) {
            const [kind, number = '1'] = role.split('_');
            const kindLabel =
              kind === 'backing' ? 'Backing surface' : kind === 'head' ? 'Head seat' : kind === 'shank' ? 'Screw hole' : kind;
            details.append(el('details', {}, [
              el('summary', {
                text: kind === 'backing' ? 'Backing surface contact' : `Screw ${number} · ${kindLabel} contact`,
              }),
              stageMatrix(seated[role], loaded[role], contactMetrics),
            ]));
          }
          details.append(stageMatrix(preload, working, [
            ['Force balance residual', 'force_error_n', 'N'],
            ['Moment balance residual', 'moment_error_nmm', 'N·mm'],
          ]));
        }
        if (Array.isArray(summary.prescribed_displacements) && summary.prescribed_displacements.length) {
          const pdDetails = el('details', { class: 'result-assumptions', open: '' }, [
            el('summary', {}, [
              'Prescribed displacements',
              el('button', {
                class: 'help-q summary-help-q',
                type: 'button',
                dataset: { glossary: 'generalized-reaction' },
                'aria-label': 'Explain generalized reactions in the glossary',
                title: 'Explain generalized reactions in the glossary',
              }, [icon('circle-question-mark', { size: 12 })]),
            ]),
          ]);
          for (const pd of summary.prescribed_displacements) {
            pdDetails.append(prescribedDisplacementCard(pd));
          }
          otherRows.append(pdDetails);
        }
        if (Array.isArray(summary.interference_fits) && summary.interference_fits.length) {
          const fit = summary.interference_fits[0] ?? {};
          const sections = interferenceFitSummarySections(interferenceFitFlatRecord(fit));
          const derived = fit.derived_estimates ?? {};
          const breakaway = finiteNumber(derived.estimated_insertion_breakaway_force_n);
          const breakawayTorque = finiteNumber(derived.estimated_breakaway_torque_nmm);
          const realRef = interferenceFitRealWorldRef(breakaway, breakawayTorque);
          const compression = fit.achieved_radial_compression_mm ?? {};
          const fmtNum = (value, decimals = 3) => {
            const n = finiteNumber(value);
            return n === null ? '—' : formatNumber(n, decimals);
          };
          const pair = (label, value, title = null) => el('div', { class: 'form-row' }, [
            el('span', { class: 'form-label', text: label }),
            el('span', { class: 'form-value evidence-value', text: value, title }),
          ]);
          const ifDetails = el('details', { class: 'result-assumptions', open: '' }, [
            el('summary', {}, [
              'Virtual bore interference fit',
              el('button', {
                class: 'help-q summary-help-q',
                type: 'button',
                dataset: { glossary: 'derived-friction-estimate' },
                'aria-label': 'Explain derived friction estimates in the glossary',
                title: 'Explain derived friction estimates in the glossary',
              }, [icon('circle-question-mark', { size: 12 })]),
            ]),
          ]);
          const headBits = [
            fit.engaged ? 'Contact engaged' : 'No contact pressure',
            `Bore Ø${fmtNum(fit.bore_diameter_mm)} mm vs reference pin Ø${fmtNum(fit.reference_pin_diameter_mm)} mm`,
            `radial gap ${fmtNum(fit.radial_gap_mm, 4)} mm`,
            `${fmtNum(fit.active_contact_nodes, 0)} active contact nodes`,
          ];
          ifDetails.append(el('p', { class: 'hint', text: headBits.join(' · ') }));
          ifDetails.append(pair(
            'Achieved radial compression',
            `mean ${fmtNum(compression.mean, 4)} mm · max ${fmtNum(compression.max, 4)} mm`,
          ));
          ifDetails.append(el('p', { text: 'Directly solved (fitted state)' }));
          for (const row of sections.directlySolved) {
            if (row.value === null) continue;
            ifDetails.append(pair(row.label, row.value, row.note));
          }
          ifDetails.append(el('p', { text: 'Derived Coulomb estimates (not simulated peak push-in)' }));
          for (const row of sections.derivedEstimates) {
            if (row.value === null) continue;
            ifDetails.append(pair(row.label, row.value, row.note));
          }
          const refBits = [
            realRef.forceKgf, realRef.forceFeel,
            realRef.torqueNm, realRef.torqueLbfIn, realRef.torqueFeel,
          ].filter(Boolean);
          if (refBits.length) {
            ifDetails.append(el('p', { class: 'hint', text: `Real-world feel of the estimates · ${refBits.join(' · ')}` }));
          }
          ifDetails.append(el('p', { text: 'Not determined from this model' }));
          const notList = el('ul', {});
          for (const text of sections.notDetermined) notList.append(el('li', { class: 'hint', text }));
          ifDetails.append(notList);
          otherRows.append(ifDetails);
        }
        if (Array.isArray(summary.rigid_stops) && summary.rigid_stops.length) {
          const stopDetails = el('details', { class: 'result-assumptions', open: '' }, [
            el('summary', {
              text: `Rigid stop contact (${formatCount(summary.rigid_stops.length)})`,
            }),
          ]);
          for (const stop of summary.rigid_stops) {
            const card = el('div', { class: 'rw-evidence-card' });
            const statusText = stop.engaged ? 'Engaged' : 'No contact';
            const statusClass = stop.engaged ? 'rw-status-pill is-engaged' : 'rw-status-pill is-open';
            const header = el('div', { class: 'rw-evidence-head' }, [
              el('span', { class: 'rw-evidence-title', text: rigidWallLabel(stop) }),
              el('span', { class: statusClass, text: statusText }),
            ]);
            const metrics = [
              `Free side ${rigidWallAxisLabel(stop.normal)} · ${formatNumber(stop.clearance_mm ?? 0)} mm initial gap`,
              stop.engaged
                ? `Normal reaction ${formatNumber(stop.normal_force_n ?? 0)} N · Contact area ${formatNumber(stop.contact_area_mm2 ?? 0)} mm²`
                : `Stayed clear · Min final clearance ${formatSmallLengthMm(Math.max(0, stop.min_final_clearance_mm ?? 0))}`,
            ];
            if (stop.engaged) {
              metrics.push(
                `Peak pressure ${formatPressureMpa(stop.max_contact_pressure_mpa ?? 0)} · Max sliding ${formatSmallLengthMm(stop.max_tangential_slip_mm ?? 0)}`,
                `Overclosure ${formatSmallLengthMm(stop.max_penetration_mm ?? 0)} · ${formatCount(stop.active_contact_nodes ?? 0)} active nodes`,
              );
              if (Array.isArray(stop.center_of_pressure_mm) && stop.center_of_pressure_mm.length === 3) {
                metrics.push(
                  `Center of pressure (${stop.center_of_pressure_mm.map((v) => formatNumber(v)).join(', ')}) mm`,
                );
              }
            }
            card.append(header, ...metrics.map((text) => el('p', { class: 'hint', text })));
            card.addEventListener('mouseenter', () => actions.hoverResultRigidWall?.(stop.id));
            card.addEventListener('mouseleave', () => actions.hoverResultRigidWall?.(null));
            stopDetails.append(card);
          }
          otherRows.append(stopDetails);
        }
        if (summary.applied_fixed_supports) {
          const fs = summary.applied_fixed_supports;
          const faceIds = Array.isArray(fs.face_ids) ? fs.face_ids : [];
          const nodeCount = fs.node_count;
          const parts = [
            faceIds.length ? `${formatCount(faceIds.length)} face${faceIds.length === 1 ? '' : 's'}` : null,
            Number.isFinite(nodeCount) ? `${nodeCount.toLocaleString()} nodes` : null,
          ].filter(Boolean);
          if (parts.length) {
            addDiagRow('Fixed supports', parts.join(' · '), {
              title: faceIds.length ? `Face IDs: ${faceIds.join(', ')}` : null,
            });
          }
        }
        if (Array.isArray(summary.pinned_hole_faces) && summary.pinned_hole_faces.length) {
          const holeRefs = Array.isArray(summary.pinned_hole_references_mm) ? summary.pinned_hole_references_mm.length : 0;
          const label = `${formatCount(summary.pinned_hole_faces.length)} face${summary.pinned_hole_faces.length === 1 ? '' : 's'}${holeRefs ? ` · ${holeRefs} hole${holeRefs === 1 ? '' : 's'}` : ''}`;
          addDiagRow('Pinned hole', label, {
            title: `Face IDs: ${summary.pinned_hole_faces.join(', ')}`,
          });
        }
        if (Array.isArray(summary.sliding_plane_faces) && summary.sliding_plane_faces.length) {
          addDiagRow('Sliding plane', `${formatCount(summary.sliding_plane_faces.length)} face${summary.sliding_plane_faces.length === 1 ? '' : 's'}`, {
            title: `Face IDs: ${summary.sliding_plane_faces.join(', ')}`,
          });
        }
        if (Number.isFinite(summary.strain_energy_nmm)) {
          addDiagRow('Strain energy', `${formatNumber(summary.strain_energy_nmm, 2)} N·mm`);
        }
        if (Number.isFinite(summary.min_mesh_quality)) {
          otherRows.append(el('div', { class: 'form-row' }, [
            labelWithGlossary('Min mesh quality', 'minimum-mesh-quality'),
            el('span', {
              class: 'form-value evidence-value',
              text: formatMeshQuality(summary.min_mesh_quality),
              title: 'Single worst tetrahedral quality in the mesh — open Mesh quality to see where low-quality elements sit.',
            }),
          ]));
        }
        if (Number.isFinite(summary.median_mesh_quality)) {
          const med = summary.median_mesh_quality;
          const medTone = med >= 0.65 ? 'good' : med >= 0.4 ? 'warn' : 'alert';
          otherRows.append(el('div', { class: 'form-row' }, [
            labelWithGlossary('Median mesh quality', 'median-mesh-quality'),
            el('span', {
              class: `form-value evidence-value check-tone-${medTone}`,
              text: formatMeshQuality(med),
              title: 'Whole-mesh median tetrahedral quality',
            }),
          ]));
        }
        if (Number.isFinite(summary.min_mesh_quality) && actions.openMeshInspection) {
          otherRows.append(el('div', { class: 'joint-health-actions' }, [
            el('button', {
              type: 'button',
              class: 'tool-btn',
              onclick: () => actions.openMeshInspection(),
            }, [icon('triangle', { size: 13 }), 'Inspect mesh quality']),
          ]));
        }
        if (Number.isFinite(summary.bearing_active_nodes)) {
          addDiagRow('Bearing active nodes', summary.bearing_active_nodes.toLocaleString());
        }
        if (Array.isArray(summary.bearing_gap_moment_nmm) && summary.bearing_gap_moment_nmm.length === 3) {
          otherRows.append(resultantVectorBlock('Bearing gap moment', summary.bearing_gap_moment_nmm, 'N·mm', { showMagnitude: true, decimals: 2 }));
        }
        if (summary.tail_bearing) {
          addDiagRow('Tail bearing', formatEvidenceValue(summary.tail_bearing));
        }

        const pc = summary.print_configuration;
        if (pc && typeof pc === 'object') {
          const derived = pc.derived ?? {};
          const wc = pc.wall_correction ?? {};
          const pcRows = [];
          if (Number.isFinite(derived.core_e_in_plane_mpa) || Number.isFinite(derived.core_g_in_through_mpa)) {
            const parts = [
              Number.isFinite(derived.core_e_in_plane_mpa)
                ? `E ${formatNumber(derived.core_e_in_plane_mpa, 1)}${Number.isFinite(derived.core_e_through_mpa) ? ` / ${formatNumber(derived.core_e_through_mpa, 1)}` : ''} MPa`
                : null,
              Number.isFinite(derived.core_g_in_through_mpa)
                ? `G ${formatNumber(derived.core_g_in_through_mpa, 1)} MPa`
                : null,
            ].filter(Boolean);
            if (parts.length) pcRows.push(['Effective core moduli', parts.join(' · ')]);
          }
          if (Number.isFinite(pc.shell_volume_fraction) || Number.isFinite(pc.core_only_element_fraction)) {
            const parts = [
              Number.isFinite(pc.shell_volume_fraction) ? `${formatNumber(pc.shell_volume_fraction * 100, 1)}% shell` : null,
              Number.isFinite(pc.core_only_element_fraction) ? `${formatNumber(pc.core_only_element_fraction * 100, 1)}% core-only` : null,
            ].filter(Boolean);
            if (parts.length) pcRows.push(['Shell / core mix', parts.join(' · ')]);
          }
          if (Number.isFinite(pc.element_to_shell_ratio) || Number.isFinite(pc.median_element_edge_mm)) {
            const parts = [
              Number.isFinite(pc.element_to_shell_ratio) ? `${formatNumber(pc.element_to_shell_ratio, 2)}× shell` : null,
              Number.isFinite(pc.median_element_edge_mm) ? `${formatNumber(pc.median_element_edge_mm, 2)} mm median edge` : null,
            ].filter(Boolean);
            if (parts.length) pcRows.push(['Element-to-shell ratio', parts.join(' · ')]);
          }
          if (wc && typeof wc === 'object' && wc.enabled !== undefined) {
            const text = wc.enabled
              ? [
                  'On',
                  Number.isFinite(wc.minimum_multiplier) ? `${formatNumber(wc.minimum_multiplier, 2)}× min` : null,
                  Number.isFinite(wc.taper_depth_mm) ? `${formatNumber(wc.taper_depth_mm, 1)} mm taper` : null,
                ].filter(Boolean).join(' · ')
              : 'Off';
            pcRows.push(['Near-wall correction', text]);
          }
          if (pcRows.length) {
            otherRows.append(resultSectionLabel('Shell-core resolution'));
            for (const [lbl, txt] of pcRows) addDiagRow(lbl, txt);
          }
        }
        diagnosticsDetails.hidden = otherRows.childElementCount === 0;
        checkRows.hidden = false;
        checksStateLine.hidden = true;
        checksStateLine.textContent = '';
      } else {
        jointHealthBlock.hidden = true;
        summaryIndicatorBlock.hidden = summaryIndicatorLabel.hidden = summaryIndicatorRows.hidden = true;
        summaryLayerRefBlock.hidden = summaryLayerRefLabel.hidden = summaryLayerRefRows.hidden = true;
        checkRows.textContent = '';
        checkRows.hidden = true;
        loadResultantRows.textContent = '';
        otherRows.textContent = '';
        loadResultantLabel.hidden = loadResultantRows.hidden = true;
        diagnosticsDetails.hidden = true;
        checksStateLine.hidden = false;
        if (run?.loading) {
          checksStateLine.className = 'hint';
          checksStateLine.textContent = 'Loading run…';
        } else if (run?.error) {
          checksStateLine.className = 'hint error-text';
          checksStateLine.textContent = `Could not load run: ${run.error}`;
        } else {
          checksStateLine.className = 'hint';
          checksStateLine.textContent = 'Open a completed run to inspect numerical checks.';
        }
      }
      if (run?.loading) {
        checkRows.hidden = true;
        loadResultantLabel.hidden = loadResultantRows.hidden = true;
        diagnosticsDetails.hidden = true;
        checksStateLine.hidden = false;
        checksStateLine.className = 'hint';
        checksStateLine.textContent = 'Loading run…';
      }

      summaryStateLine.textContent = run
        ? run.loading
          ? 'Loading run…'
          : run.error || run.receipt
            ? ''
            : 'Open a completed run from the launch screen.'
        : 'Setup and results share this viewport. A completed run fills this drawer.';
      summaryErrorLine.hidden = !run?.error;
      summaryErrorLine.textContent = run?.error ? `Could not load run: ${run.error}` : '';

      // ---- Scale overlay (pure & compact — no 60-row instance list!) ----
      const fields = run?.fields ?? [];
      const setupResult = run?.fieldId === SETUP_SUPPORTS_FIELD;
      const applied = run?.fieldId === APPLIED_SUPPORTS_FIELD;
      const connectionView = state.connectionConditionActive === true;
      const materialView = showingMaterialAppearance(run) || connectionView;
      setOptions(
        fieldSelect,
        resultViewOptions(run),
        materialView ? MATERIAL_APPEARANCE_VIEW : run?.fieldId,
        { includeBlank: fields.length ? null : 'No result fields' },
      );
      legendRoot.hidden = !(state.mode === 'results' && fields.length && state.appearance.result_legend
        && !connectionView && !focusedGeneratedBody(run));
      fieldDescription.textContent = materialView ? 'Surface colors and finishes from Bodies.' : applied
        ? `${run.summary.applied_fixed_supports.node_count.toLocaleString()} nodes fixed in the solver mesh.`
        : setupResult ? 'Undeformed model and configured face roles for this run.'
        : run?.fieldId ? resultFieldDescription(run.fieldId) : '';
      const field = fields.find((entry) => entry.id === run?.fieldId);
      const scaleMode = state.resultScaleMode ?? 'global';
      const hasInstanceRanges = !materialView && Boolean(run?.exterior?.instanceRanges);
      const perBodyActive = hasInstanceRanges && scaleMode === 'per-body' && !run?.focusRange;
      const fullRange = run?.resultPicker === 'section' || materialView
        ? null
        : (visibleGlobalRange(run) ?? run?.range ?? null);
      const activeFilter = activeFieldFilter(run);
      const baseRange = run?.resultPicker === 'section' || materialView
        ? null
        : effectiveFieldBaseRange(run);
      const range = run?.resultPicker === 'section' || connectionView ? null : displayedFieldRange(run, scaleMode);
      const editableScale = Boolean(
        range && baseRange && baseRange.max > baseRange.min && !perBodyActive && !run?.focusRange && !run?.fieldLoading,
      );
      const clamped = editableScale && isRangeClamped(range, baseRange);
      const { lo, hi } = editableScale ? rangeFractions(range, baseRange) : { lo: 0, hi: 1 };

      if (editableScale && run?.exterior?.values?.length) {
        const nextDistSig = `${run.id}:${run.fieldId}:${baseRange.min}:${baseRange.max}:${run.exterior.values.length}:${activeFilter?.min ?? ''}:${activeFilter?.max ?? ''}`;
        if (nextDistSig !== distributionSignature) {
          distributionSignature = nextDistSig;
          cachedDistribution = computeScaleDistribution(run.exterior.values, baseRange.min, baseRange.max, undefined, undefined, run.exterior.notEvaluated);
        }
      } else {
        distributionSignature = '';
        cachedDistribution = { heights: null, percentile: null, count: 0 };
      }

      const span = baseRange ? baseRange.max - baseRange.min : 0;
      const p99 = cachedDistribution.percentile;
      const hasUsefulP99 = editableScale && p99 != null && span > 0 && p99 > baseRange.min && p99 < baseRange.max - span * 0.005;
      scaleContext = {
        base: baseRange,
        active: range,
        editable: editableScale,
        clamped,
        filtered: Boolean(activeFilter),
        p99: hasUsefulP99 ? p99 : null,
      };

      histogramCanvas.hidden = !(editableScale && cachedDistribution.heights);
      if (!histogramCanvas.hidden) {
        const nextHistSig = `${distributionSignature}:${lo.toFixed(3)}:${hi.toFixed(3)}`;
        if (nextHistSig !== histogramDrawSignature) {
          histogramDrawSignature = nextHistSig;
          drawScaleHistogram(cachedDistribution.heights, lo, hi);
        }
      }

      gradient.hidden = unitRow.hidden = !range;
      notEvaluatedRow.hidden = !range || !run?.exterior?.notEvaluated;
      handleTrack.hidden = !editableScale;
      rangeLabels.hidden = !range || perBodyActive;
      scaleModeToggle.hidden = !range || !hasInstanceRanges || focusedResultInstances(run).length > 0;
      scaleGlobalBtn.classList.toggle('active', scaleMode !== 'per-body');
      scaleGlobalBtn.setAttribute('aria-pressed', String(scaleMode !== 'per-body'));
      scalePerBodyBtn.classList.toggle('active', scaleMode === 'per-body');
      scalePerBodyBtn.setAttribute('aria-pressed', String(scaleMode === 'per-body'));

      if (editableScale) {
        minHandle.style.left = `${(lo * 100).toFixed(2)}%`;
        maxHandle.style.left = `${(hi * 100).toFixed(2)}%`;
        minHandle.classList.toggle('is-clamped', lo > 1e-4);
        maxHandle.classList.toggle('is-clamped', hi < 1 - 1e-4);
        minHandle.setAttribute('aria-valuemin', String(baseRange.min));
        minHandle.setAttribute('aria-valuemax', String(range.max));
        minHandle.setAttribute('aria-valuenow', String(range.min));
        maxHandle.setAttribute('aria-valuemin', String(range.min));
        maxHandle.setAttribute('aria-valuemax', String(baseRange.max));
        maxHandle.setAttribute('aria-valuenow', String(range.max));
      }

      clip99Btn.hidden = !hasUsefulP99;
      if (hasUsefulP99) {
        const unitSuffix = field?.unit ? ` ${field.unit}` : '';
        clip99Btn.title = `Clip top 1% peak spikes (to ${formatNumber(p99, 2)}${unitSuffix})`;
        const atP99 = clamped && Math.abs(range.min - baseRange.min) <= span * 1e-3 &&
          Math.abs(range.max - p99) <= span * 0.01;
        clip99Btn.classList.toggle('active', atP99);
        clip99Btn.setAttribute('aria-pressed', String(atP99));
      }
      resetScaleBtn.hidden = !(clamped || Boolean(activeFilter));
      const resetLabelEl = resetScaleBtn.querySelector('span:last-child');
      if (resetLabelEl) resetLabelEl.textContent = clamped ? 'Reset' : 'Clear';
      resetScaleBtn.title = clamped
        ? 'Reset color scale handles to current range'
        : 'Clear value exclusion filter';

      const focusedIds = focusedResultInstances(run);
      const focusLabel = focusedIds.length === 1
        ? formatResultBodyName(focusedIds[0], nameMap)
        : `${formatCount(focusedIds.length)} bodies`;
      focusBar.hidden = focusedIds.length === 0;
      if (focusedIds.length) focusName.textContent = `Isolated: ${focusLabel}`;
      unitLabel.textContent = field?.unit ? `Range · ${field.unit}` : 'Range';
      if (run?.focusRange) {
        unitLabel.textContent = `${focusLabel} · ${field.unit}`;
      } else if (perBodyActive) {
        unitLabel.textContent = `Per-body auto range · ${field.unit}`;
      } else if (activeFilter && clamped) {
        unitLabel.textContent = field?.unit
          ? `Filtered & clamped · ${field.unit}`
          : 'Filtered & clamped';
      } else if (activeFilter) {
        const trueMaxText = fullRange ? ` (true max ${formatNumber(fullRange.max, 2)})` : '';
        unitLabel.textContent = field?.unit
          ? `Filtered${trueMaxText} · ${field.unit}`
          : `Filtered${trueMaxText}`;
      } else if (clamped) {
        unitLabel.textContent = field?.unit
          ? `Clamped (max ${formatNumber(baseRange.max, 2)}) · ${field.unit}`
          : `Clamped (max ${formatNumber(baseRange.max, 2)})`;
      } else if (hasInstanceRanges) {
        const filtered = Boolean(run?.hiddenMaterials?.length);
        unitLabel.textContent = filtered
          ? `Global range (visible) · ${field.unit}`
          : `Global range · ${field.unit}`;
      }
      minLabel.disabled = !editableScale;
      maxLabel.disabled = !editableScale;
      if (document.activeElement !== minLabel) {
        minLabel.value = range ? formatNumber(range.min, 2) : '';
      }
      if (document.activeElement !== maxLabel) {
        maxLabel.value = range ? formatNumber(range.max, 2) : '';
      }

      const availablePalettes = state.paletteChoices ?? [];
      const choicesSignature = JSON.stringify(
        availablePalettes.map((palette) => [palette.id, palette.revision]),
      );
      if (choicesSignature !== paletteChoicesSignature) {
        paletteChoicesSignature = choicesSignature;
        paletteChoices.textContent = '';
        paletteButtons.clear();
        if (!availablePalettes.length)
          paletteChoices.append(el('p', { class: 'hint', text: 'No palettes are available.' }));
        for (const palette of availablePalettes) {
          const swatch = el('span', { class: 'palette-choice-swatch' });
          swatch.style.background = paletteCss(paletteStops(palette));
          const button = el('button', {
            class: 'palette-choice',
            type: 'button',
            title: `Use ${palette.name}`,
          }, [
            el('span', { class: 'palette-choice-name', text: palette.name }),
            swatch,
          ]);
          button.addEventListener('click', () => {
            actions.setPalette(palette.id);
            closePalettePicker(true);
          });
          paletteButtons.set(palette.id, button);
          paletteChoices.append(button);
        }
      }
      for (const [id, button] of paletteButtons) {
        const selected = id === state.palette?.id;
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-pressed', String(selected));
        const existingCheck = button.querySelector('.palette-choice-check');
        if (selected && !existingCheck) {
          button.append(icon('check', { size: 12, class: 'palette-choice-check' }));
        } else if (!selected && existingCheck) {
          existingCheck.remove();
        }
      }
      const nextGradientSignature = state.palette
        ? `${state.palette.id}:${state.palette.revision}:${clamped ? `${lo.toFixed(3)}:${hi.toFixed(3)}` : 'full'}`
        : '';
      if (nextGradientSignature !== gradientSignature) {
        gradientSignature = nextGradientSignature;
        try {
          const stops = state.palette ? paletteStops(state.palette) : null;
          gradient.style.background = stops
            ? (clamped ? windowedPaletteCss(stops, lo, hi) : paletteCss(stops))
            : '';
        } catch {
          gradient.style.background = '';
        }
      }
      gradient.disabled = !availablePalettes.length;
      gradient.title = state.palette
        ? `Choose a color palette · ${state.palette.name ?? state.palette.id}`
        : 'Choose a color palette';
      if (legendRoot.hidden || !range) closePalettePicker();
      if (!legendRoot.hidden) clampLegendPosition();
    },
  };
}

/* ------------------------------------------------------------------ */
/* Appearance bar + advanced popup + camera                            */
/* ------------------------------------------------------------------ */

const SPATIAL_VISIBILITY_ITEMS = [
  { key: 'grid', label: 'Distance grid', available: 'geometry' },
  { key: 'study_axes', label: 'Study-axis dock', available: 'geometry' },
  { key: 'orientation_study_planes', label: 'Study planes', available: 'geometry' },
  { key: 'orientation_xz', label: 'XZ plane', available: 'geometry', parent: 'orientation_study_planes', sub: true },
  { key: 'orientation_yz', label: 'YZ plane', available: 'geometry', parent: 'orientation_study_planes', sub: true },
  { key: 'orientation_xy', label: 'XY plane', available: 'geometry', parent: 'orientation_study_planes', sub: true },
  // Model / CAD orientation references (only during geometry orientation)
  { sep: true, id: 'model-ref-sep', available: 'modelReferences' },
  { key: 'orientation_model_references', label: 'Model / CAD references', available: 'modelReferences' },
  { key: 'orientation_model_axes', label: 'Model ±X / ±Y / ±Z rays', available: 'modelReferences', parent: 'orientation_model_references', sub: true },
  { key: 'orientation_origin', label: 'CAD origin', available: 'modelReferences', parent: 'orientation_model_references', sub: true },
  { key: 'bounds_center', label: 'Bounds center', available: 'modelReferences', parent: 'orientation_model_references', sub: true },
  { key: 'bounds_box', label: 'Bounds extents box', available: 'modelReferences', parent: 'orientation_model_references', sub: true },
  { key: 'orientation_alignment', label: 'Alignment references', available: 'alignment' },
];

const MODEL_VISIBILITY_ITEMS = [
  { key: 'model', label: 'Shaded model', available: 'geometry' },
  { key: 'outlines', label: 'Face outlines', available: 'geometry' },
  { key: 'mesh', label: 'Tessellation', available: 'geometry' },
  { key: 'setup_outlines', label: 'Unloaded outlines', available: 'setupOutlines', mode: 'results' },
];

const SETUP_VISIBILITY_ITEMS = [
  { key: 'setup_items', label: 'Show all setup items', available: 'anySetupItem' },
  { key: 'loads', label: 'Loads & supports', available: 'loadsAndSupports', parent: 'setup_items', sub: true },
  { key: 'point_restraint_marker', label: 'Point restraints', available: 'pointRestraints', parent: 'setup_items', sub: true },
  { key: 'rigid_walls', label: 'Rigid stops', available: 'rigidWalls', parent: 'setup_items', sub: true },
  { key: 'rigid_wall_plate', label: 'Stop plane & grid', available: 'rigidWalls', parents: ['rigid_walls', 'setup_items'], sub: true },
  { key: 'rigid_wall_hatch', label: 'Blocked-side hatch', available: 'rigidWalls', parents: ['rigid_walls', 'setup_items'], sub: true },
  { key: 'rigid_wall_normal_arrow', label: 'Free-side arrow', available: 'rigidWalls', parents: ['rigid_walls', 'setup_items'], sub: true },
  { key: 'rigid_wall_clearance', label: 'Clearance bracket', available: 'rigidWallClearance', mode: 'setup', parents: ['rigid_walls', 'setup_items'], sub: true },
  { key: 'setup_load_arrow', label: 'Applied load direction arrow', available: 'setupLoad', parent: 'setup_items', sub: true },
  { key: 'prescribed_displacements', label: 'Prescribed displacement', available: 'prescribedMotion', parent: 'setup_items', sub: true },
  { key: 'motion_labels', label: 'Motion values', available: 'prescribedMotion', parents: ['setup_items', 'prescribed_displacements'], sub: true },
  { key: 'interference_fits', label: 'Virtual bore', available: 'virtualBore', parent: 'setup_items', sub: true },
  { key: 'insertion_arrow', label: 'Insertion arrow', available: 'virtualBore', parents: ['setup_items', 'interference_fits'], sub: true },
  { key: 'bore_section', label: 'Section ring', available: 'boreSection', parents: ['setup_items', 'interference_fits'], sub: true },
  { key: 'layers', label: 'Print direction arrows', available: 'layerFrame', parent: 'setup_items', sub: true },
  { key: 'offset_assembly', label: 'Shaft & arm guide', available: 'offset', parents: ['loads', 'setup_items'], sub: true },
  { key: 'bore_cross', label: 'Bore & seat guides', available: 'bearing', parents: ['loads', 'setup_items'], sub: true },
  { key: 'tail_preview', label: 'Shaft-end preview', available: 'tail', parents: ['loads', 'setup_items'], sub: true },
  { sep: true, id: 'probe-sep', mode: 'setup', available: 'anySetupItem' },
  { key: 'face_probe', label: 'Hovered face ID probe', available: 'geometry', mode: 'setup' },
];

const RESULTS_VISIBILITY_ITEMS = [
  { key: 'result_legend', label: 'Result legend', available: 'fields', mode: 'results' },
  { key: 'markers', label: 'Peak markers', available: 'markers', mode: 'results' },
  { key: 'movement_marker', label: 'Movement peak', available: 'movementPeak', mode: 'results', parent: 'markers', sub: true },
  { key: 'stress_marker', label: 'Stress peak', available: 'stressPeak', mode: 'results', parent: 'markers', sub: true },
  { key: 'layer_marker', label: 'Layer field peak', available: 'layerPeak', mode: 'results', parent: 'markers', sub: true },
  { key: 'result_probes', label: 'Probes', available: 'probes', mode: 'results' },
  { section: 'Connections', id: 'results-conn-sec', available: 'connections', mode: 'results' },
  { key: 'connection_overlay', label: 'Connection condition', available: 'connections', mode: 'results' },
  { section: 'Diagnostics', id: 'results-diag-sec', available: 'forcesOrWallReaction', mode: 'results' },
  { key: 'load_arrows', label: 'Load resultant arrow', available: 'load', mode: 'results' },
  { key: 'reaction_arrows', label: 'Reaction resultant arrow', available: 'reaction', mode: 'results' },
  { key: 'rigid_wall_contact_marker', label: 'Stop contact point', available: 'rigidWallContact', mode: 'results' },
  { key: 'rigid_wall_reaction_arrow', label: 'Stop reaction arrow', available: 'rigidWallContact', mode: 'results' },
];

function createAppearanceTemplatePanel(apply) {
  const storageKey = 'pc-appearance-templates';
  let saved = new Map();
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored) saved = new Map(parseAppearanceTemplates(stored).map((entry) => [entry.name, entry]));
  } catch {
    // Templates can still be pasted and applied when browser storage is unavailable.
  }
  let prefs = createAppearancePrefs();
  const picker = el('select', { class: 'form-control', 'aria-label': 'Saved template' });
  const source = el('textarea', {
    id: 'appearanceTemplateJson', class: 'form-control', rows: 7,
    spellcheck: 'false', placeholder: '{"name":"My axis colors","x":"#e5484d","y":"#46a758","z":"#3b82f6"}',
  });
  const file = el('input', { type: 'file', accept: '.json,application/json', hidden: '' });
  const status = el('div', { class: 'appearance-template-status', role: 'status' });
  const button = (label, onClick) => el('button', {
    type: 'button', class: 'tool-btn', text: label, onclick: onClick,
  });
  const applyButton = button('Apply', () => {
    const template = saved.get(picker.value);
    if (!template) return;
    apply(template.settings);
    status.textContent = `Applied ${template.name}.`;
  });
  const editButton = button('Edit JSON', () => {
    const template = saved.get(picker.value);
    if (template) setSource(formatAppearanceTemplates([template]));
  });
  const removeButton = button('Remove', () => {
    const template = saved.get(picker.value);
    if (!template) return;
    saved.delete(template.name);
    persist(`Removed ${template.name}.`);
    updatePicker();
  });
  const openButton = button('Open JSON file', () => file.click());
  const downloadButton = button('Download templates', () => {
    const json = formatAppearanceTemplates([...saved.values()]);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    el('a', { href: url, download: 'appearance-templates.json' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const axisButton = button('Current axis colors', () => setSource(formatCurrentAppearance(prefs, true)));
  const stageButton = button('Current stage styles', () => setSource(formatCurrentAppearance(prefs, false)));
  const saveButton = button('Save templates', () => {
    try {
      const entries = parseAppearanceTemplates(source.value);
      const replaced = entries.filter(({ name }) => saved.has(name)).length;
      for (const entry of entries) saved.set(entry.name, entry);
      updatePicker(entries[0].name);
      const message = entries.length === 1 ? `Saved ${entries[0].name}.` : `Saved ${formatCount(entries.length)} templates.`;
      persist(replaced ? `${message} Updated ${replaced} with matching names.` : message);
    } catch (error) {
      status.textContent = error.message;
      source.setAttribute('aria-invalid', 'true');
      source.focus();
    }
  });
  const panel = el('div', { class: 'appearance-templates', id: 'appearanceTemplates', hidden: '' }, [
    el('div', { class: 'appearance-template-actions' }, [picker, applyButton, editButton, removeButton]),
    el('label', { for: source.id, text: 'Template JSON' }),
    source,
    el('div', { class: 'appearance-template-actions' }, [
      saveButton, openButton, axisButton, stageButton, downloadButton,
    ]),
    file, status,
  ]);
  function setSource(value) {
    source.value = value;
    source.removeAttribute('aria-invalid');
    status.textContent = '';
    source.focus();
  }
  function persist(message) {
    source.removeAttribute('aria-invalid');
    try {
      if (saved.size) localStorage.setItem(storageKey, formatAppearanceTemplates([...saved.values()]));
      else localStorage.removeItem(storageKey);
      status.textContent = message;
    } catch {
      status.textContent = `${message} Browser storage is unavailable for this session.`;
    }
  }
  function updatePicker(selected = saved.has(picker.value) ? picker.value : saved.keys().next().value) {
    setOptions(picker, [...saved.keys()].map((name) => ({ value: name, label: name })), selected,
      { includeBlank: saved.size ? null : 'No saved templates' });
    for (const control of [picker, applyButton, editButton, removeButton, downloadButton])
      control.disabled = !saved.size;
  }
  file.addEventListener('change', async () => {
    const selected = file.files[0];
    file.value = '';
    if (!selected) return;
    try {
      setSource(await selected.text());
    } catch {
      status.textContent = 'Could not read the JSON file.';
    }
  });
  source.addEventListener('input', () => source.removeAttribute('aria-invalid'));
  updatePicker();
  return {
    panel,
    render(appearance) { prefs = appearance; },
  };
}

/**
 * @param {HTMLElement} bar bottom appearance bar
 * @param {HTMLElement} popup advanced popup
 * @param {Record<string, Function>} actions
 */
export function createAppearanceBar(bar, popup, actions) {
  const camera = (content, command, title, ariaLabel = null) => {
    const isNode = content instanceof Node;
    const button = el('button', {
      class: 'cam-btn',
      type: 'button',
      title,
      ...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
    }, [isNode ? content : String(content)]);
    button.addEventListener('click', () => actions.camera(command));
    return button;
  };
  const deformation = el('select', {
    class: 'form-control app-select',
    id: 'exaggerationSelect',
    title: 'Deformation exaggeration — drawing only, never changes numbers',
  }, [
    el('option', { value: '0', text: '0× unbent' }),
    el('option', { value: '1', text: '1× true scale' }),
    el('option', { value: '1.5', text: '1.5×' }),
    el('option', { value: '2', text: '2×' }),
    el('option', { value: '3', text: '3× exaggerated' }),
  ]);
  deformation.addEventListener('change', () => actions.setExaggeration(Number(deformation.value)));

  const layerToggle = (key, label, host, { sub = false, onToggle = null } = {}) => {
    const check = el('input', { type: 'checkbox', id: `appearance-${key}-${host}` });
    check.addEventListener('change', () => {
      if (onToggle) onToggle(check.checked);
      else actions.setAppearance({ [key]: check.checked });
    });
    const caption = el('span', { text: label });
    return {
      check,
      caption,
      node: el('label', { class: `switch-item${sub ? ' quick-visibility-sub' : ''}` }, [check, caption]),
    };
  };

  const surfaceOnly = el('button', {
    class: 'tool-btn', type: 'button', id: 'surfaceOnly',
    text: 'Surface only', title: 'Show the colored result surface and hide outlines and the calculation mesh',
  });
  surfaceOnly.addEventListener('click', () => actions.setAppearance({ model: true, outlines: false, mesh: false }));
  const outlinesOnly = el('button', {
    class: 'tool-btn', type: 'button',
    text: 'Outlines only', title: 'Show CAD face outlines and hide the shaded model and tessellation',
  });
  outlinesOnly.addEventListener('click', () => actions.setAppearance({ model: false, outlines: true, mesh: false }));

  function visibilityPopover(id, label, items, host, footerNodes = []) {
    const entries = items.map((spec) => {
      if (spec.sep) return { ...spec, node: el('div', { class: 'quick-visibility-sep' }) };
      if (spec.section) return { ...spec, node: el('div', { class: 'quick-visibility-section', text: spec.section }) };
      const onToggle = (checked) => {
        if (['orientation_xz', 'orientation_yz', 'orientation_xy'].includes(spec.key) && checked) {
          actions.setAppearance({ [spec.key]: true, orientation_study_planes: true, orientation: true });
          return;
        }
        if (spec.key === 'orientation_study_planes') {
          if (checked) {
            const cur = lastRenderedAppearance;
            const anyPlane = cur?.orientation_xz || cur?.orientation_yz || cur?.orientation_xy;
            actions.setAppearance({
              orientation_study_planes: true,
              orientation: true,
              ...(!anyPlane ? { orientation_xz: true, orientation_yz: true, orientation_xy: true } : {}),
            });
          } else {
            actions.setAppearance({ orientation_study_planes: false });
          }
          return;
        }
        if (['orientation_model_axes', 'orientation_origin', 'bounds_center', 'bounds_box'].includes(spec.key) && checked) {
          actions.setAppearance({
            [spec.key]: true,
            orientation_model_references: true,
            orientation: true,
          });
          return;
        }
        if (spec.key === 'orientation_model_references' && checked) {
          const cur = lastRenderedAppearance;
          const anyModelRef = cur?.orientation_model_axes || cur?.orientation_origin || cur?.bounds_center || cur?.bounds_box;
          actions.setAppearance({
            orientation_model_references: true,
            orientation: true,
            ...(!anyModelRef ? { orientation_model_axes: true, orientation_origin: true, bounds_center: true, bounds_box: true } : {}),
          });
          return;
        }
        if (spec.key === 'offset_assembly') {
          actions.setAppearance({ offset_assembly: checked, offset_nodes: checked });
          return;
        }
        if (spec.key === 'bore_cross') {
          actions.setAppearance({ bore_cross: checked, bore_quarters: checked, bore_seat: checked, bore_labels: checked });
          return;
        }
        if (spec.key === 'tail_preview') {
          actions.setAppearance({ tail_preview: checked, tail_ring: checked, tail_candidate: checked, tail_interference: checked });
          return;
        }
        actions.setAppearance({ [spec.key]: checked });
      };
      return { ...spec, ...layerToggle(spec.key, spec.label, host, { sub: spec.sub, onToggle }) };
    });
    const pop = el('div', { id, popover: 'auto', class: 'quick-visibility', role: 'group', 'aria-label': label }, [
      ...entries.map(({ node }) => node),
      ...footerNodes,
    ]);
    const button = el('button', {
      type: 'button',
      class: 'tool-btn',
      popovertarget: id,
      'aria-expanded': 'false',
    }, [
      label, icon('chevron-down', { size: 13 }),
    ]);
    pop.addEventListener('beforetoggle', (event) => {
      button.setAttribute('aria-expanded', String(event.newState === 'open'));
      if (event.newState === 'open') {
        pop.style.setProperty('--appearance-bar-height', `${bar.offsetHeight}px`);
        const rightOffset = Math.max(12, Math.round(window.innerWidth - button.getBoundingClientRect().right));
        pop.style.setProperty('--popover-right', `${rightOffset}px`);
      }
    });
    return { popup: pop, button, entries };
  }

  let lastRenderedAppearance = null;
  const spatialPopover = visibilityPopover('spatialVisibility', 'Spatial', SPATIAL_VISIBILITY_ITEMS, 'spatial');
  const modelShortcutSep = el('div', { class: 'quick-visibility-sep' });
  const modelPopover = visibilityPopover('modelVisibility', 'Model', MODEL_VISIBILITY_ITEMS, 'model', [
    modelShortcutSep, surfaceOnly, outlinesOnly,
  ]);
  const setupPopover = visibilityPopover('setupVisibility', 'Setup', SETUP_VISIBILITY_ITEMS, 'setup');
  const resultsPopover = visibilityPopover('resultsVisibility', 'Results', RESULTS_VISIBILITY_ITEMS, 'results');
  const visibilityPopovers = [spatialPopover, modelPopover, setupPopover, resultsPopover];
  const barControls = el('div', { class: 'app-bar-controls' },
    visibilityPopovers.map(({ button }) => button),
  );

  const drawer = createAppearanceDrawer({
    onPreview: (key, value) => actions.previewAppearance({ [key]: value }),
    onCommit: (key, value) => {
      actions.previewAppearance(null);
      actions.setAppearance({ [key]: value });
    },
    onBatch: (patch) => {
      actions.previewAppearance(null);
      actions.setAppearance(patch);
    },
  });
  if (popup) drawer.mount(popup);

  const deformationGroup = el('div', { class: 'deform-label' }, [
    el('label', { for: 'exaggerationSelect', text: 'Deformation' }),
    glossaryButton('Deformation', 'exaggeration'),
    deformation,
  ]);
  bar.append(
    el('div', { class: 'cam-axis-group' }, [
      camera('X', 'x', 'Align view along X'),
      camera('Y', 'y', 'Align view along Y'),
      camera('Z', 'z', 'Align view along Z'),
    ]),
    camera(icon('focus', { size: 15 }), 'fit', 'Center and fit the model', 'Fit model to view'),
    camera(icon('rotate-ccw', { size: 15 }), 'nudge-', 'Nudge orbit −15°', 'Nudge orbit −15°'),
    camera(icon('rotate-cw', { size: 15 }), 'nudge+', 'Nudge orbit +15°', 'Nudge orbit +15°'),
    deformationGroup,
    barControls,
  );
  bar.append(...visibilityPopovers.map(({ popup: pop }) => pop));

  function renderLayer({ key, check, caption, node, parent, parents = [] }, state) {
    const visible = state.displayAppearance ?? state.appearance;
    check.checked = visible[key] === true;
    check.disabled = [...parents, parent].some((key) => key && visible[key] !== true);
    const cadSurface = state.mode === 'setup' || state.run?.fieldId === SETUP_SUPPORTS_FIELD;
    if (key === 'outlines') {
      caption.textContent = cadSurface ? 'Face outlines' : 'Outlines';
      node.title = cadSurface ? 'CAD face boundaries' : 'Surface outlines';
    }
    if (key === 'model') caption.textContent = cadSurface ? 'Shaded model' : 'Surface';
    if (key === 'mesh') {
      caption.textContent = cadSurface ? 'Tessellation' : 'Calc mesh';
      node.title = cadSurface ? 'Tessellation edges' : 'Edges of the exterior calculation mesh';
    }
  }

  return {
    mountDrawer(host) {
      drawer.mount(host);
    },
    close() {
      let closed = false;
      for (const { popup: pop } of visibilityPopovers) {
        if (pop.matches(':popover-open')) {
          pop.hidePopover();
          closed = true;
        }
      }
      return closed;
    },
    render(state) {
      lastRenderedAppearance = state.displayAppearance ?? state.appearance;
      const results = state.mode === 'results';
      const applied = results && state.run?.fieldId === APPLIED_SUPPORTS_FIELD;
      const setupResult = results && (applied || state.run?.fieldId === SETUP_SUPPORTS_FIELD);
      const available = {
        ...state.appearanceAvailable,
        forcesOrWallReaction: Boolean(state.appearanceAvailable.forces || state.appearanceAvailable.rigidWallContact),
        anySetupItem: Boolean(
          state.appearanceAvailable.loadsAndSupports ||
          state.appearanceAvailable.pointRestraints ||
          state.appearanceAvailable.rigidWalls ||
          state.appearanceAvailable.setupLoad ||
          state.appearanceAvailable.motionGuides ||
          state.appearanceAvailable.layerFrame ||
          state.appearanceAvailable.offset ||
          state.appearanceAvailable.bearing ||
          state.appearanceAvailable.tail,
        ),
      };

      surfaceOnly.hidden = !results || !state.run?.exterior;
      outlinesOnly.hidden = state.mode !== 'setup' || !available.geometry;
      modelShortcutSep.hidden = surfaceOnly.hidden && outlinesOnly.hidden;

      for (const groupPopover of visibilityPopovers) {
        let anyItemVisible = false;
        for (const entry of groupPopover.entries) {
          if (entry.sep || entry.section) {
            entry.node.hidden = Boolean(
              (entry.mode && entry.mode !== state.mode) ||
              (entry.available && !available[entry.available]),
            );
            continue;
          }
          const hidden = Boolean(
            (entry.mode && entry.mode !== state.mode) ||
            (entry.available && !available[entry.available]),
          );
          entry.node.hidden = hidden;
          if (!hidden) {
            anyItemVisible = true;
            renderLayer(entry, state);
          }
        }
        groupPopover.button.hidden = !anyItemVisible;
        if (groupPopover.button.hidden && groupPopover.popup.matches(':popover-open')) {
          groupPopover.popup.hidePopover();
        }
      }

      drawer.render({
        appearance: state.appearance,
        mode: state.mode,
        available,
      });

      const showDeformation = results && Boolean(state.run?.receipt);
      deformationGroup.hidden = !showDeformation;
      setInput(deformation, setupResult ? '0' : String(state.exaggeration));
      deformation.disabled = !showDeformation || setupResult;
      deformation.title = deformation.disabled
        ? 'Deformation applies to numerical result fields'
        : 'Deformation exaggeration — drawing only, never changes numbers';
    },
  };
}

/* ------------------------------------------------------------------ */
/* Shell pieces: sub-bar, job pill, glossary popover                    */
/* ------------------------------------------------------------------ */

function subBarMaterialSummary(physical) {
  if (!physical) return null;
  const assignments = physical.assembly_assignments;
  if (assignments && typeof assignments === 'object') {
    const entries = Object.entries(assignments);
    if (entries.length) {
      const names = [...new Set(entries.map(([, a]) => a?.material?.name).filter(Boolean))];
      if (!names.length) return 'Material unset';
      if (names.length === 1) return entries.length > 1 ? `${names[0]} (${formatCount(entries.length)} bodies)` : names[0];
      return `${formatCount(names.length)} materials (${formatCount(entries.length)} bodies)`;
    }
  }
  return physical.material?.name ?? 'Material unset';
}

function subBarMaterialDetail(physical) {
  if (!physical) return '—';
  const assignments = physical.assembly_assignments;
  if (assignments && typeof assignments === 'object') {
    const entries = Object.entries(assignments);
    if (entries.length) {
      const names = [...new Set(entries.map(([, a]) => a?.material?.name).filter(Boolean))];
      const plasticCount = entries.filter(([, a]) => a?.plasticity).length;
      const suffix = plasticCount ? ` · elastoplastic (${plasticCount}/${entries.length})` : '';
      if (names.length === 1) return `${names[0]} (${formatCount(entries.length)} bodies)${suffix}`;
      return entries.map(([id, a]) => `Body #${id}: ${a?.material?.name ?? 'Unset'}`).join(' · ') + suffix;
    }
  }
  const base = physical.material?.name ?? 'Material unset';
  return physical.plasticity ? `${base} · elastoplastic` : base;
}

function subBarLayerDetail(physical) {
  if (!physical) return null;
  const assignments = physical.assembly_assignments;
  if (assignments && typeof assignments === 'object') {
    const beds = Object.entries(assignments)
      .filter(([, a]) => Number.isInteger(a?.print_bed_face))
      .map(([id, a]) => `Body #${id} F${a.print_bed_face}`);
    if (beds.length) return `Print-bed faces: ${beds.join(', ')}`;
  }
  return layerAwareText(physical);
}

function subBarLoadsDetail(physical) {
  if (!physical) return [];
  const loads = setupLoads(physical);
  if (loads.length > 1) {
    return loads.map((load, idx) => {
      const label = load.id || `L${idx + 1}`;
      if (load.kind === 'self_weight') return `${label}: Self-weight`;
      const quantity = { ...load, load_kind: load.kind, load_unit: load.unit };
      const faces = load.faces?.length ? `on F${load.faces.join(', F')}` : undefined;
      const direction = load.kind === 'torque' ? directionText(quantity) : load.direction_label;
      return [label, loadSummaryText(quantity, faces), direction].filter(Boolean).join(' · ');
    });
  }
  const axis = physical.load_kind === 'torque' ? directionText(physical) : null;
  const line = [loadSummaryText(physical), axis, offsetLoadText(physical)].filter(Boolean).join(' · ');
  return line ? [line] : [];
}

function subBarSupportsDetail(physical) {
  if (!physical) return null;
  const supports = setupSupports(physical);
  const parts = supports
    .filter((s) => Array.isArray(s.faces) && s.faces.length)
    .map((s) => `${s.kind.replace(/_/g, ' ')}: F${s.faces.join(', F')}`);
  const pts = physical.point_restraints?.length ?? 0;
  if (pts) parts.push(`${pts} point restraint${pts === 1 ? '' : 's'}`);
  return parts.length ? parts.join(' · ') : null;
}

/**
 * Receipt/context strip under the top bar.
 * Keeps the top line strictly minimal and puts the full accounting in a clickable popover.
 * @param {HTMLElement} root
 * @param {Record<string, Function>} actions
 */
export function createSubBar(root, actions) {
  const divider = el('span', { class: 'sub-bar-sep', 'aria-hidden': 'true', text: '/' });
  const left = el('div', { class: 'sub-bar-left' });
  const right = el('div', { class: 'sub-bar-right' });
  const detailsBody = el('dl', { class: 'sub-bar-details-list' });
  const detailsTitle = el('h3', { id: 'subBarDetailsTitle', text: 'Run details' });
  const detailsPopover = el('section', {
    class: 'sub-bar-details popover-card',
    id: 'subBarDetails',
    popover: '',
    'aria-labelledby': 'subBarDetailsTitle',
  }, [
    el('header', { class: 'sub-bar-details-head' }, [
      detailsTitle,
      el('button', {
        class: 'tool-btn icon-btn',
        type: 'button',
        'aria-label': 'Close details',
        title: 'Close',
        onclick: () => detailsPopover.hidePopover?.(),
      }, [icon('x', { size: 14 })]),
    ]),
    detailsBody,
  ]);
  const detailsButton = el('button', {
    class: 'tool-btn',
    type: 'button',
    popovertarget: 'subBarDetails',
    'aria-expanded': 'false',
    title: 'Show full setup and run accounting',
  }, [icon('receipt-text', { size: 14 }), 'Details']);

  const positionDetails = () => {
    const rect = detailsButton.getBoundingClientRect();
    detailsPopover.style.setProperty('--details-top', `${Math.round(rect.bottom + 6)}px`);
    detailsPopover.style.setProperty('--details-right', `${Math.max(12, Math.round(window.innerWidth - rect.right))}px`);
  };
  detailsButton.addEventListener('click', positionDetails);
  detailsPopover.addEventListener('toggle', (event) => {
    const open = event.newState === 'open';
    detailsButton.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) positionDetails();
  });

  let record;
  const renameButton = el('button', {
    class: 'tool-btn icon-btn', type: 'button', 'aria-label': 'Rename', title: 'Rename',
    onclick: async () => {
      if (!record) return;
      await actions.renameArtifact(record);
      if (renameButton.isConnected && !renameButton.hidden && !renameButton.disabled) {
        renameButton.focus();
      }
    },
  }, [icon('pencil', { size: 14 })]);
  const copyButton = el('button', { class: 'tool-btn', type: 'button' }, [
    icon('copy-plus', { size: 14 }), 'Copy to Draft',
  ]);
  copyButton.addEventListener('click', () => actions.copyToDraft());
  right.append(detailsButton, renameButton, copyButton);
  root.append(divider, left, right, detailsPopover);

  const setDetailsRows = (entries) => {
    detailsBody.textContent = '';
    for (const [label, value] of entries) {
      if (value == null || value === '' || (Array.isArray(value) && !value.length)) continue;
      detailsBody.append(el('dt', { text: label }));
      if (Array.isArray(value)) {
        const list = el('ul', { class: 'sub-bar-details-bullets' }, value.map((item) => el('li', { text: item })));
        detailsBody.append(el('dd', {}, [list]));
      } else {
        detailsBody.append(el('dd', { text: value }));
      }
    }
  };

  return {
    render(state) {
      left.textContent = '';
      root.hidden = state.screen !== 'study';
      divider.hidden = !state.study || state.mode === 'compare';
      if (state.mode === 'compare') {
        record = null;
        detailsButton.hidden = true;
        renameButton.hidden = true;
        copyButton.hidden = true;
        return;
      }
      const showingRun = state.mode === 'results';
      const entry = showingRun ? state.run?.receipt : state.draft;
      record = entry ? { kind: showingRun ? 'runs' : 'drafts', id: entry.id, name: entry.name } : null;
      detailsButton.hidden = !entry;
      renameButton.hidden = !record || (showingRun && entry?.study_id !== state.study?.id);
      renameButton.disabled = state.copyBusy === true;
      const renameLabel = showingRun ? 'Rename run' : 'Rename draft';
      renameButton.setAttribute('aria-label', renameLabel);
      renameButton.title = renameLabel;
      copyButton.hidden = !showingRun || !entry;
      copyButton.disabled = state.copyBusy === true;

      if (state.mode === 'results' && state.run?.receipt) {
        const physical = state.run.receipt.physical ?? null;
        const runName = state.run.receipt.name || shortId(state.run.receipt.id);
        const matShort = subBarMaterialSummary(physical);
        const connectionsLine = connectionSummaryLine({
          assembly: state.run.summary?.assembly ?? null,
          modelLoad: modelLoadN(state.run.summary),
          warnings: Array.isArray(state.run.summary?.warnings) ? state.run.summary.warnings : [],
          restraintWarnings: receiptRestraintWarnings(state.run.receipt),
        });

        left.append(
          el('span', { class: 'sub-bar-identity', title: `${runName} · ${state.run.receipt.id}` }, [
            el('span', { class: 'sub-bar-kind', text: 'Run' }),
            el('strong', { class: 'sub-bar-name', text: runName }),
            el('span', { class: 'sub-bar-meta', text: `· ${shortId(state.run.receipt.id)} · immutable` }),
          ]),
        );
        if (matShort) {
          left.append(el('span', { class: 'sub-bar-material', text: matShort, title: matShort }));
        }

        detailsTitle.textContent = 'Run details';
        const solverFlags = [
          physical?.threads ? `${formatCount(physical.threads)} threads` : null,
          physical?.large_deflection ? 'large deflection' : null,
        ].filter(Boolean);
        const meshParts = physical
          ? [`${formatNumber(physical.mesh_mm, 2)} mm target`, localRefinementText(physical)].filter(Boolean).join(' · ')
          : null;
        setDetailsRows([
          ['Study', state.study?.name ?? '—'],
          ['Run', `${runName} (${state.run.receipt.id}) · immutable`],
          ['Solver', physical ? `${formatSolverName(physical.solver)}${solverFlags.length ? ` (${solverFlags.join(', ')})` : ''}` : 'Submitted snapshot unavailable'],
          ['Material', subBarMaterialDetail(physical)],
          ['Print layers', subBarLayerDetail(physical)],
          ['Mesh', meshParts],
          ['Loads', subBarLoadsDetail(physical)],
          ['Supports', subBarSupportsDetail(physical)],
          ['Connections', connectionsLine],
        ]);
      } else if (state.mode === 'setup' && state.draft) {
        const physical = state.draft.physical ?? null;
        const draftName = state.draft.name || 'untitled';
        const save = state.draftSave;
        const saveLabel = state.setupEditPending
          ? 'edit awaiting confirmation'
          : save.status === 'saved'
            ? 'saved'
            : save.status === 'saving'
              ? 'saving…'
              : save.status === 'dirty'
                ? 'unsaved'
                : save.status;
        const matShort = subBarMaterialSummary(physical);

        left.append(
          el('span', { class: 'sub-bar-identity', title: draftName }, [
            el('span', { class: 'sub-bar-kind', text: 'Draft' }),
            el('strong', { class: 'sub-bar-name', text: draftName }),
            el('span', { class: 'sub-bar-meta', text: `· ${saveLabel}` }),
          ]),
        );
        if (matShort && matShort !== 'Material unset') {
          left.append(el('span', { class: 'sub-bar-material', text: matShort, title: matShort }));
        }

        detailsTitle.textContent = 'Setup draft details';
        const conns = physical?.connections ?? [];
        const bondedCount = conns.filter((c) => c.behavior === 'bonded').length;
        const contactCount = conns.filter((c) => c.behavior === 'contact').length;
        const connText = conns.length
          ? `${formatCount(conns.length)} pair${conns.length === 1 ? '' : 's'} (${[bondedCount ? `${bondedCount} bonded` : null, contactCount ? `${contactCount} contact` : null].filter(Boolean).join(', ')})`
          : null;
        const solverFlags = [
          physical?.threads ? `${formatCount(physical.threads)} threads` : null,
          physical?.large_deflection ? 'large deflection' : null,
        ].filter(Boolean);
        const meshParts = physical
          ? [
              Number.isFinite(physical.mesh_mm) ? `${formatNumber(physical.mesh_mm, 2)} mm target` : 'Auto mesh',
              localRefinementText(physical),
            ].filter(Boolean).join(' · ')
          : null;
        setDetailsRows([
          ['Study', state.study?.name ?? '—'],
          ['Draft', `${draftName} · v${state.draft.version ?? 1} · ${saveLabel}`],
          ['Solver', physical ? `${formatSolverName(physical.solver)}${solverFlags.length ? ` (${solverFlags.join(', ')})` : ''}` : '—'],
          ['Material', subBarMaterialDetail(physical)],
          ['Print layers', subBarLayerDetail(physical)],
          ['Mesh', meshParts],
          ['Loads', subBarLoadsDetail(physical)],
          ['Supports', subBarSupportsDetail(physical)],
          ['Connections', connText],
        ]);
      } else {
        left.append(el('span', { class: 'hint', text: 'No draft loaded.' }));
      }
    },
  };
}

/**
 * Glossary popover fed only by the shared glossary-data TERMS catalog.
 * @param {HTMLElement} root
 */
export function createGlossary(root) {
  const home = root.parentElement;
  const content = el('div', { class: 'popover-card' });
  root.append(content);
  let trigger;
  let suppressedClickAnchor = null;
  document.addEventListener('close', (event) => {
    if (!(event.target instanceof HTMLDialogElement) || !event.target.contains(root)) return;
    if (root.matches(':popover-open')) root.hidePopover();
    home.append(root);
  }, true);
  // Native popover="auto" light-dismisses on pointerdown before click fires,
  // so clicking the active `?` button again would otherwise close then immediately reopen.
  document.addEventListener('pointerdown', (event) => {
    const anchor = event.target?.closest?.('[data-glossary]');
    suppressedClickAnchor = root.matches(':popover-open') && anchor && anchor === trigger ? anchor : null;
  }, true);
  root.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'closed') {
      if (trigger?.hasAttribute('aria-expanded')) trigger.setAttribute('aria-expanded', 'false');
      trigger = null;
    }
  });

  let historyStack = [];
  let currentTermId = null;

  function renderTerm(termId, anchor, { pushHistory = false } = {}) {
    if (pushHistory && currentTermId && currentTermId !== termId) {
      historyStack.push(currentTermId);
    } else if (!pushHistory) {
      historyStack = [];
    }
    currentTermId = termId;
    const term = TERMS_BY_ID.get(termId);
    content.textContent = '';
    if (!term) {
      content.append(el('p', { class: 'hint', text: 'No glossary entry for this term.' }));
    } else {
      const related = (term.seeAlso ?? [])
        .map((id) => TERMS_BY_ID.get(id))
        .filter(Boolean);
      const backBtn = historyStack.length
        ? el('button', {
          type: 'button',
          class: 'glossary-back-btn',
          onclick: () => {
            const prev = historyStack.pop();
            if (prev) renderTerm(prev, anchor, { pushHistory: false });
          },
        }, [icon('arrow-left', { size: 11 }), 'Back'])
        : null;
      // DOM append() stringifies null, so drop absent optional sections here.
      content.append(...[
        el('div', { class: 'ansatz-tag-row' }, [
          el('div', { class: 'ansatz-tag', text: `Glossary · ${term.term}` }),
          backBtn,
        ].filter(Boolean)),
        term.question ? el('div', { class: 'ansatz-q', text: term.question }) : null,
        ...(Array.isArray(term.body) ? term.body : [term.body]).map((paragraph) =>
          el('p', { class: 'ansatz-body', text: paragraph }),
        ),
        term.items?.length
          ? el('ul', { class: 'ansatz-list' }, term.items.map((item) => el('li', { class: 'ansatz-list-item' }, [
              el('strong', { class: 'ansatz-list-label', text: `${item.label}:` }),
              ` ${item.text}`,
            ])))
          : null,
        term.whenExpected || term.howToCheck
          ? el('dl', { class: 'ansatz-triage' }, [
              ...(term.whenExpected
                ? [
                    el('dt', { class: 'ansatz-triage-label', text: 'Often expected when' }),
                    el('dd', { class: 'ansatz-triage-text', text: term.whenExpected }),
                  ]
                : []),
              ...(term.howToCheck
                ? [
                    el('dt', { class: 'ansatz-triage-label', text: 'How to tell if it needs attention' }),
                    el('dd', { class: 'ansatz-triage-text', text: term.howToCheck }),
                  ]
                : []),
            ])
          : null,
        related.length
          ? el('div', { class: 'glossary-related' }, [
              el('span', { class: 'glossary-related-label', text: 'Related' }),
              el('div', { class: 'setup-task-links' }, related.map((rel) => el('button', {
                type: 'button',
                class: 'setup-task-glossary-pill',
                onclick: () => renderTerm(rel.id, anchor, { pushHistory: true }),
              }, [el('span', { text: rel.term })]))),
            ])
          : null,
        term.technical
          ? el('details', {}, [
              el('summary', { text: 'Technical basis' }),
              el('p', { class: 'ansatz-tech', text: term.technical }),
            ])
          : null,
        term.id === 'material-stress' ? renderVonMisesNote() : null,
        el('a', { class: 'def-link', href: `/glossary.html#term-${term.id}`, target: '_blank', rel: 'noopener' }, [
          'Open full glossary', icon('arrow-up-right', { size: 12 }),
        ]),
      ].filter(Boolean));
    }
  }

  function show(termId, anchor) {
    if (root.matches(':popover-open')) {
      const sameTrigger = trigger === anchor;
      root.hidePopover();
      if (sameTrigger) return;
    }
    renderTerm(termId, anchor, { pushHistory: false });
    trigger = anchor;
    // A popover outside a modal's subtree is inert even above its backdrop.
    // Host the shared glossary with its invoker so links and disclosures work.
    const host = anchor.closest('dialog[open]') ?? home;
    if (root.parentElement !== host) host.append(root);
    root.style.removeProperty('--glossary-top');
    root.showPopover({ source: anchor });
    if (anchor.hasAttribute('aria-expanded')) anchor.setAttribute('aria-expanded', 'true');
    const rect = anchor.getBoundingClientRect();
    const leftOfAnchor = rect.left - root.offsetWidth - 8;
    const beside = Boolean(anchor.closest('[popover]'));
    const top = Math.max(12, Math.min(window.innerHeight - root.offsetHeight - 12, beside ? rect.top : rect.bottom + 8));
    root.style.setProperty('--glossary-top', `${top}px`);
    const left = beside
      ? Math.max(12, leftOfAnchor)
      : Math.max(12, Math.min(window.innerWidth - root.offsetWidth - 12, rect.left));
    root.style.left = `${left}px`;
  }

  return {
    /** Delegate clicks from any [data-glossary] element on the page. */
    handleEvent(event) {
      const anchor = event.target?.closest?.('[data-glossary]');
      if (!anchor) return;
      if (anchor === suppressedClickAnchor) {
        suppressedClickAnchor = null;
        return;
      }
      suppressedClickAnchor = null;
      // Keep the native invoker relationship for light dismissal and open after selecting the term.
      if (anchor.popoverTargetElement === root) event.preventDefault();
      const termId = anchor.dataset.glossary;
      if (termId) show(termId, anchor);
    },
  };
}

const TERMS_BY_ID = new Map(TERMS.map((term) => [term.id, term]));

/* ------------------------------------------------------------------ */
/* Toast                                                               */
/* ------------------------------------------------------------------ */

let toastTimer = null;
/**
 * @param {HTMLElement} node
 * @param {string} message
 * @param {'info'|'error'} [kind]
 */
export function showToast(node, message, kind = 'info', onHide = null) {
  node.textContent = message;
  node.dataset.kind = kind;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    onHide?.(node);
    node.hidden = true;
  }, 5200);
}
