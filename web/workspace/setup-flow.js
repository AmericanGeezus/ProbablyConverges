import { motionSetupIssue } from './motion-geometry.js';
import { formatCount } from '../number-format.js';
import { el, icon } from './dom.js';
import { layerModelPreset } from './state.js';
import { elasticFaces } from './elastic-supports.js';
import { clampIssue } from './wall-clamp.js';
import { checkRigidBodyRestraint } from './support-restraint.js';

const SINGLE_PART_INTRO = Object.freeze({
  heading: 'Testing your part in isolation',
  paragraphs: [
    'In the real world, your part interacts with other things. It might be screwed to a wall, resting on a table, or carrying the weight of something attached to it.',
    "Here, we'll approximate those interactions so you can investigate how your part behaves without having to model everything around it.",
  ],
});

const ASSEMBLY_INTRO = Object.freeze({
  heading: 'Testing how your parts work together',
  paragraphs: [
    'Your model contains several separate parts, and each one is treated as its own solid (connected only where you tell us: bonded, touching, or fastened).',
    "We'll walk through materials for each part, the connections between them, what holds the assembly to the outside world, and what pushes on it.",
  ],
});

const supportGuideCards = [
  {
    label: 'Fixed face',
    text: 'Locks the face still. Good when movement at the mount isn’t what you’re investigating.',
  },
  {
    label: 'Pinned hole',
    text: 'Holds a hole center in place while letting the part pivot. Ignores tightening.',
  },
  {
    label: 'Screw mount',
    text: 'Tightens your part against a flat surface to investigate slipping, lift-off, or crush under the head.',
  },
  {
    label: 'Sliding plane vs. Rigid stop',
    text: 'A sliding plane stays locked to its plane in both directions; a rigid stop is a one-way barrier your part can move away from (and may never hit).',
  },
];

const assemblySupportGuideCards = [
  ...supportGuideCards,
  {
    label: 'Contact-held parts',
    text: 'A part held only by touching faces stays put only while contact stays closed. If nothing else holds it, Guided Setup warns instead of failing the run.',
  },
];

export const setupTasks = {
  geometry: {
    title: 'Geometry & orientation',
    view: 'setupGeometry',
    help: 'coordinate-frame',
    question:
      'Start re-aligning your model by selecting a flat face, straight edge, or bore in 3D, or confirm to keep the current orientation.',
    singleQuestion:
      'Line up your part so +Z points up (gravity pulls down along −Z). Click any flat face, edge, or hole to align it, or leave it as imported.',
    assemblyGuide: [
      {
        label: 'One frame for the whole assembly',
        text: 'Orientation applies to the entire model at once, so every part keeps its place relative to the others while +Z lines up with up.',
      },
    ],
    singleLinks: [
      ['Study directions', 'coordinate-frame'],
    ],
    assemblyLinks: [
      ['Study directions', 'coordinate-frame'],
    ],
  },
  material: {
    title: 'Materials',
    view: 'setupMaterial',
    help: 'material-preset',
    question:
      'Choose a material and its response: linear elastic by default, or elastoplastic with a hardening curve. In assemblies, left-click a body to edit it.',
    singleQuestion:
      'Pick what your part is made of on the left. Click any number in the table if you want to override a preset default.',
    singleWhy:
      'Elastic spring-back is the fastest way to get a first look, and you can turn on permanent bending (yielding) once you see where stress peaks.',
    assemblyWhy:
      'Every copy of a part shares its group material (change it once and all copies follow). Override one copy only when that copy is genuinely different.',
    singleLinks: [
      ['Stiffness', 'stiffness'],
    ],
    assemblyLinks: [
      ['Material preset', 'material-preset'],
    ],
  },
  print: {
    title: 'Print-bed faces',
    singleTitle: 'Print-bed face',
    view: 'setupGeometry',
    help: 'print-bed-face',
    question:
      'Target a printed part in the Print-bed window and left-click its flat bed face in 3D to propagate to matching copies.',
    singleQuestion:
      'Click or right-click the flat face that sits on your print bed, then check that the build arrow points up through the layers.',
    singleOffQuestion:
      'Treating this part as solid isotropic material (same properties in every direction). Check above if you want to model print layers, or confirm to continue.',
    singleWhy:
      '3D-printed parts are weakest pulling apart between layers. Setting the bed face lets the solver separate in-plane strength from layer pull.',
    assemblyWhy:
      'Printed parts are weakest pulling apart between layers. Setting each part group’s bed face lets the solver separate in-plane strength from layer pull; copies you leave unset keep plain isotropic properties.',
    assemblyGuide: [
      {
        label: '3D printing these parts?',
        text: 'Set the bed face once per part group, and matching copies follow the group. Copies you leave unset use plain isotropic properties.',
      },
      {
        label: 'Which copies follow',
        text: 'A bed-face pick propagates to every matching copy of that part. Select one body to give a single copy its own orientation.',
      },
    ],
    singleLinks: [
      ['Layer-aware model', 'layer-aware-material'],
    ],
    assemblyLinks: [
      ['Layer-aware model', 'layer-aware-material'],
    ],
  },
  connections: {
    title: 'Connections',
    view: 'setupGeometry',
    help: 'bonded-connection',
    question:
      'Organize part connections in the right-side Connections window and left-click faces in 3D to inspect or group them.',
    assemblyWhy:
      'Connections decide how force travels between parts. Start from the suggested pairs, then correct any pair that doesn’t match the real joint.',
    assemblyGuide: [
      {
        label: 'Bonded',
        text: 'Glued or fused together: the faces move as one and cannot slide, open, or come apart.',
      },
      {
        label: 'Contact',
        text: 'Resting, sliding, or pressing: the faces push against each other, but can separate or slip depending on friction.',
      },
      {
        label: 'Fastened',
        text: 'Held with screws or pins through the joint, with optional tightening preload.',
      },
    ],
    assemblyLinks: [
      ['Connection types', 'connection-types'],
    ],
  },
  supports: {
    title: 'Supports & constraints',
    view: 'setupLoads',
    help: 'support-types',
    question:
      'Manage supports and constraints in the right-side window. Select a layer to pick faces or edit settings.',
    singleQuestion:
      'Show what holds your part in place, and add any guides or stops that limit its movement. Right-click a face in 3D or pick a layer on the right.',
    singleGuide: supportGuideCards,
    assemblyGuide: assemblySupportGuideCards,
    singleLinks: [
      ['Choosing supports', 'support-types'],
    ],
    assemblyLinks: [
      ['Choosing supports', 'support-types'],
    ],
  },
  loads: {
    title: 'Loads',
    view: 'setupLoads',
    help: 'load-region',
    question:
      'Choose a load layer in the Loads window, edit its magnitude and direction, and left-click faces in 3D.',
    singleQuestion:
      'Choose how you load your part. You can apply a load directly or through a shaft, move a face a set distance or angle, or fit a pin into a hole.',
    singleWhy:
      'Start with what you know. For a clip, you might know how hard you push or how far the tip has to bend to latch.',
    assemblyWhy:
      'Keep your first load case simple. One clear force on one part tells you a lot before adding secondary loads or self-weight.',
    singleLinks: [
      ['Load arrangement', 'load-arrangement'],
    ],
    assemblyLinks: [
      ['Load region', 'load-region'],
    ],
  },
  solver: {
    title: 'Mesh & solver',
    view: 'setupSolver',
    help: 'solver-choice',
    question:
      'Configure global mesh and solver here, and fine-tune local face refinement or per-body targets in the Mesh & solver window.',
    singleQuestion:
      'Check your mesh size and solver on the left, then confirm to finish setup. Right-click any face if you want a finer mesh locally.',
    singleWhy:
      'We recommend you start with a moderate mesh. Your first run can help you decide where additional detail justifies the extra calculation time.',
    assemblyWhy:
      'Assembly studies run on CalculiX. Start with a moderate mesh; your first run shows where extra detail earns its calculation time.',
    singleLinks: [
      ['Choosing mesh size', 'choosing-mesh-size'],
    ],
    assemblyLinks: [
      ['Choosing mesh size', 'choosing-mesh-size'],
    ],
  },
};

export function setupTaskTitle(kind, model) {
  const spec = setupTasks[kind];
  if (!spec) return 'Edit setup';
  return !model?.assembly && spec.singleTitle ? spec.singleTitle : spec.title;
}

export function setupSteps(model, physical) {
  const print = model?.assembly ? printInstances(model, physical).length
    : physical?.layer_orientation || layerModelPreset(physical?.material);
  return [
    'geometry',
    'material',
    ...(print ? ['print'] : []),
    ...(model?.assembly ? ['connections'] : []),
    'supports',
    'loads',
    'solver',
  ];
}

export function printInstances(model, physical) {
  return (model?.assembly?.instances ?? []).filter(
    ({ id }) => physical?.assembly_assignments?.[id]?.material?.layer_model,
  );
}

/**
 * Printed assembly copies whose part group opted into layer-aware material but
 * whose bed face is still unset. Unset copies stay valid (isotropic); this is
 * the shared notice path, not a blocker.
 */
export function unsetPrintInstances(model, physical) {
  if (!model?.assembly || !physical) return [];
  return (model.assembly.instances ?? []).filter(
    ({ id }) => physical.assembly_assignments?.[id]?.material?.layer_model
      && !Number.isInteger(physical.assembly_assignments?.[id]?.print_bed_face),
  );
}

export function setupTaskIssue(kind, model, physical, { guided = false, loadMode = null } = {}) {
  if (!model || !physical) return 'Wait for the model and draft to load.';
  if (kind === 'material') {
    if (model.assembly?.instances.some(({ id }) => !physical.assembly_assignments?.[id]?.material))
      return 'Assign a material to every distinct part.';
    if (!model.assembly) {
      if (!physical.material) return 'Choose a material.';
      if (!(physical.material.young_mpa > 0)) return 'Enter a positive material stiffness.';
    }
  }
  if (kind === 'print') {
    // One shared print-readiness path: single-part blocks until the bed face is
    // picked; assembly unset copies stay confirmable ("Keep unset instances
    // isotropic") and are reported per body by unsetPrintInstances() instead.
    if (!model.assembly && physical.layer_orientation && !Number.isInteger(physical.layer_orientation.face))
      return 'Choose a flat print-bed face.';
  }
  if (kind === 'connections' && !physical.connections?.length)
    return 'No connections are configured. Confirm suggested connections or pick your own pairs.';
  if (kind === 'supports') {
    if (physical.screw_mount) {
      const mountErr = clampIssue(physical.screw_mount, model, physical.connections);
      if (mountErr) return mountErr;
    }
    const hasSupport = [
      physical.fixed_faces,
      physical.sliding_plane_faces,
      physical.pinned_hole_faces,
      physical.point_restraints,
      elasticFaces(physical),
    ].some((faces) => faces?.length) || Boolean(physical.screw_mount);
    if (!hasSupport) {
      return physical.rigid_stops?.length
        ? 'Rigid stops are one-way barriers and may never engage. Add a support to hold your part in place.'
        : 'Choose at least one support to continue guided setup.';
    }
    if (physical.elastic_supports?.some((s) => !s.faces.length)) return 'Choose faces for each compliant support.';
    if (physical.elastic_supports?.some(({ parameters: p }) =>
      ![p.normal_stiffness_n_mm3, p.tangential_stiffness_n_mm3].every((v) => Number.isFinite(v) && v >= 0 && v <= 1e9)
      || !(p.normal_stiffness_n_mm3 > 0 || p.tangential_stiffness_n_mm3 > 0)))
      return 'Enter a positive normal or tangential support stiffness.';
    if (physical.rigid_stops?.some((s) => !s.faces?.length))
      return 'Choose participating contact faces for each rigid stop.';
    if (guided) {
      const restraint = checkRigidBodyRestraint(model, physical);
      if (restraint.issues?.length)
        return model.assembly ? plainFloatingRestraint(restraint.issues[0]) : restraint.issues[0];
    }
  }
  if (kind === 'loads') {
    const motionIssue = motionSetupIssue(model, physical);
    if (motionIssue) return motionIssue;
    const enabledPD = (physical.prescribed_displacements ?? []).filter((item) => item?.enabled !== false);
    const enabledIF = (physical.interference_fits ?? []).filter((item) => item?.enabled !== false);
    const effectiveMode = loadMode ?? (
      physical.offset_load ? 'offset'
        : enabledIF.length ? 'interference'
          : enabledPD.length ? 'prescribed'
            : 'direct'
    );
    if (effectiveMode === 'interference') {
      return enabledIF.length ? '' : 'Choose Detect pin to set up the interference fit.';
    }
    if (effectiveMode === 'prescribed') {
      return enabledPD.length ? '' : 'Add at least one prescribed displacement before confirming.';
    }
    if (effectiveMode === 'direct' && !physical.load_faces?.length && !(physical.additional_loads?.length)) {
      if (enabledIF.length || enabledPD.length) return '';
      return 'Choose at least one loaded face.';
    }
    if (!physical.load_faces?.length && !enabledIF.length && !enabledPD.length)
      return 'Choose at least one loaded face.';
    if (physical.load_faces?.length) {
      if (!(physical.amount > 0) || !(physical.multiplier > 0))
        return 'Enter a positive load amount and multiplier.';
      if (!(Math.hypot(...physical.direction) > 0)) return 'Choose a nonzero load direction.';
    }
  }
  return '';
}

/**
 * Plain-English rewrite of a fully floating assembly group message from
 * `checkRigidBodyRestraint` ("Names: Your part is completely free to drift and
 * rotate in space."). Partial-freedom messages already name the exact motion
 * and are returned unchanged.
 */
function plainFloatingRestraint(message) {
  const idx = message.indexOf(': ');
  if (idx < 0) return message;
  const names = message.slice(0, idx);
  const motion = message.slice(idx + 2);
  if (!/completely free to drift and rotate/i.test(motion)) return message;
  const plural = names.includes(', ');
  return plural
    ? `${names}: nothing holds them to the outside world yet, so they can drift or tip.`
    : `${names}: nothing holds it to the outside world yet, so it can drift or tip.`;
}

/**
 * Amber advisory (never a blocker) for assembly groups whose restraint comes
 * only from touching faces, reusing `checkRigidBodyRestraint`'s existing
 * contact-dependent warnings. '' when the step is fully restrained or blocked
 * for a firmer reason.
 */
export function setupTaskContactNotice(kind, model, physical, { guided = false } = {}) {
  if (!guided || kind !== 'supports' || !model?.assembly || !physical) return '';
  const restraint = checkRigidBodyRestraint(model, physical);
  if (!restraint.warnings?.length) return '';
  const names = [];
  for (const group of restraint.groups) {
    if (!group.freeModes.length || !group.contactDependent) continue;
    const idx = group.message.indexOf(': ');
    if (idx > 0) names.push(group.message.slice(0, idx));
  }
  if (!names.length) return '';
  const list = [...new Set(names)].join(', ');
  const plural = list.includes(', ');
  return `Held only while contact stays closed. Nothing but touching faces holds ${list} to the outside world, so if the contact opens under load, ${plural ? 'they' : 'it'} can drift or tip.`;
}

function guidedRestraintTip(issueText) {
  if (!issueText) return '';
  if (/held only while contact stays closed|nothing holds .* to the outside world/i.test(issueText)) {
    return 'Bond the group, fasten it with screws or pins, or support one of its faces directly so it stays put even if contact opens.';
  }
  if (/free to drift and rotate|unconstrained in space/i.test(issueText)) {
    return 'Pick a Fixed face, a Screw mount, or combine Pinned holes and Sliding planes to hold the part.';
  }
  if (/can still slide along .* and (twist|tip|can also turn)/i.test(issueText)) {
    return 'Add a Fixed face, a second support at another spot, or lock the missing axes with a Point restraint away from the pivot.';
  }
  if (/can still slide along/i.test(issueText)) {
    return 'Add a Fixed face, a Sliding plane facing that direction, or a Point restraint on the free axis.';
  }
  if (/can still pivot or twist|can turn about/i.test(issueText)) {
    return 'Add a Fixed face, a second Pinned hole off the pivot line, or a Point restraint away from the pivot to stop rotation.';
  }
  if (/can still drift/i.test(issueText)) {
    return 'Add a support on another face or angle, or give a Compliant support positive sideways stiffness.';
  }
  return '';
}

export function createSetupTaskHeader(root, actions, hosts = {}) {
  const { stageHost = null, drawerHost = null, editorEl = null, workflowEls = [] } = hosts;
  const progress = el('p', { class: 'hint' });
  const checklist = el('ol', { class: 'setup-checklist', 'aria-label': 'Setup steps' });
  const title = el('h3', { tabindex: -1 });
  const help = el('button', {
    type: 'button',
    class: 'help-q',
    'aria-label': 'Open glossary',
    title: 'Explain this step in the glossary',
  }, [icon('circle-question-mark', { size: 14 })]);
  const introTitle = el('div', { class: 'setup-isolation-intro-title' });
  const introCopy = [0, 1].map(() => el('p', { class: 'setup-isolation-intro-copy' }));
  const introBox = el('div', { class: 'setup-isolation-intro', hidden: '' }, [introTitle, ...introCopy]);
  const question = el('p');
  const guideList = el('ul', { class: 'setup-support-guide', hidden: '' });
  const why = el('p', { class: 'setup-task-why', hidden: '' });
  const quickLinks = el('div', { class: 'setup-task-head-links', hidden: '' });
  const collapseBtn = el('button', {
    type: 'button',
    class: 'tool-btn conn-icon-btn setup-task-collapse-btn',
    hidden: '',
    'aria-expanded': 'true',
    title: 'Collapse guide text',
    'aria-label': 'Collapse guide text',
  }, [icon('chevron-up', { size: 13 })]);
  const issueTextEl = el('div', { class: 'setup-task-blocker-msg' });
  const issueTipEl = el('div', { class: 'setup-task-blocker-tip', hidden: '' });
  const issueHelpBtn = el('button', {
    type: 'button',
    class: 'setup-task-glossary-pill setup-task-blocker-help',
    'data-glossary': 'rigid-body-restraint',
    title: 'Explain the free motion check',
    hidden: '',
  }, [icon('circle-question-mark', { size: 11 }), el('span', { text: 'Why this matters' })]);
  const ALT_SUPPORT_NOTE =
    'For Prescribed displacement or Interference fit in CalculiX, choose Exit to ledger and open Loads. Add supports wherever the real setup holds your part in place.';
  const issueAltNoteBtn = el('button', {
    type: 'button',
    class: 'setup-task-blocker-note-btn',
    'aria-label': ALT_SUPPORT_NOTE,
    text: '!',
    hidden: '',
  });
  const issueAltPopover = el('div', {
    class: 'setup-task-blocker-popover',
    role: 'tooltip',
    hidden: '',
  }, [
    el('strong', { text: 'You can set up motion or a fit first.' }),
    el('span', { text: ALT_SUPPORT_NOTE }),
  ]);
  if (typeof document !== 'undefined' && document.body) {
    document.body.append(issueAltPopover);
  }
  const showAltPopover = () => {
    if (issueAltNoteBtn.hidden) return;
    issueAltPopover.hidden = false;
    const anchor = issueAltNoteBtn.getBoundingClientRect();
    const popRect = issueAltPopover.getBoundingClientRect();
    const margin = 8;
    let left = anchor.right - popRect.width;
    if (left < margin) left = margin;
    if (left + popRect.width > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - popRect.width - margin);
    }
    let top = anchor.top - popRect.height - 8;
    if (top < margin) top = anchor.bottom + 8;
    issueAltPopover.style.left = `${Math.round(left)}px`;
    issueAltPopover.style.top = `${Math.round(top)}px`;
  };
  const hideAltPopover = () => {
    issueAltPopover.hidden = true;
  };
  issueAltNoteBtn.addEventListener('mouseenter', showAltPopover);
  issueAltNoteBtn.addEventListener('mouseleave', hideAltPopover);
  issueAltNoteBtn.addEventListener('focus', showAltPopover);
  issueAltNoteBtn.addEventListener('blur', hideAltPopover);
  issueAltNoteBtn.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hideAltPopover();
  });
  const issue = el('div', { class: 'setup-task-blocker', role: 'status', hidden: '' }, [
    icon('triangle-exclamation-point', { size: 14 }),
    el('div', { class: 'setup-task-blocker-body' }, [issueTextEl, issueTipEl, issueHelpBtn]),
    issueAltNoteBtn,
  ]);
  const centerInput = el('input', { type: 'checkbox', id: 'geometryCenterAtOrigin' });
  centerInput.addEventListener('change', () => actions.setGeometryCenterAtOrigin?.(centerInput.checked));
  const centerRow = el('label', {
    class: 'check setup-task-center-check',
    title: 'Center rotated model bounds at study origin (0, 0, 0)',
    hidden: '',
  }, [
    centerInput,
    el('span', { text: 'Center model at origin (0, 0, 0)' }),
  ]);
  const printOptInInput = el('input', { type: 'checkbox', id: 'guidedPrintLayerToggle' });
  printOptInInput.addEventListener('change', () => actions.setLayerAware?.(printOptInInput.checked));
  const printOptInRow = el('label', {
    class: 'check setup-task-print-optin',
    hidden: '',
  }, [
    printOptInInput,
    el('span', { class: 'setup-task-print-optin-label', text: '3D printing this part?' }),
  ]);
  const back = el('button', {
    type: 'button',
    class: 'tool-btn',
    text: 'Cancel',
    onclick: () => actions.cancelSetupTask(),
  });
  const confirm = el('button', {
    type: 'button',
    class: 'tool-btn setup-confirm',
    onclick: () => actions.confirmSetupTask(),
  });
  const guidedFaceEditBtn = el('button', {
    type: 'button',
    class: 'text-button',
    text: 'Edit faces…',
    onclick: () => actions.openFaceWorkshop?.(),
  });
  const guidedFaceNote = el('p', { class: 'hint setup-guided-face-note', hidden: '' }, [
    'Need to split faces first? Do that before picking faces here. ',
    guidedFaceEditBtn,
  ]);
  const openWorkshopBtn = el('button', {
    type: 'button',
    class: 'tool-btn',
    text: 'Split faces…',
    onclick: () => actions.openFaceWorkshop?.(),
  });
  const geomOrientKicker = el('div', { class: 'setup-task-section-kicker', text: '1 · Orientation', hidden: '' });
  const geomFaceBadge = el('span', { class: 'setup-matrix-edited-tag', hidden: '' });
  const geomFaceSection = el('div', { class: 'setup-task-subsection', hidden: '' }, [
    el('div', { class: 'setup-task-subsection-head' }, [
      el('span', { class: 'setup-task-section-kicker', text: '2 · Face cuts (optional)' }),
      geomFaceBadge,
    ]),
    el('p', {
      class: 'setup-task-subsection-copy',
      text: 'Supports and loads attach to whole CAD faces. Splitting now will give you more options later.',
    }),
    el('div', { class: 'setup-task-subsection-actions' }, [openWorkshopBtn]),
  ]);

  const head = el('div', { class: 'setup-task-head', title: 'Drag to move · double-click to reset' }, [
    el('div', { class: 'setup-task-head-row' }, [
      el('div', { class: 'setup-task-head-main' }, [
        progress,
        el('div', { class: 'setup-task-heading' }, [title, help]),
      ]),
      el('div', { class: 'setup-task-head-right' }, [
        quickLinks,
        collapseBtn,
      ]),
    ]),
  ]);
  const guidanceWrap = el('div', { class: 'setup-task-guidance' }, [
    introBox,
    printOptInRow,
    geomOrientKicker,
    question,
    guideList,
    why,
    centerRow,
    geomFaceSection,
  ]);
  const body = el('div', { class: 'setup-task-body' }, [
    checklist,
    guidanceWrap,
    issue,
    el('div', { class: 'setup-task-actions' }, [confirm, back]),
    guidedFaceNote,
  ]);
  root.append(head, body);

  let lastKind = null;
  let manualCollapsed = null; // null = follow popup editor visibility automatically
  let isGuidedMode = false;

  const watchedWorkflows = workflowEls.filter(Boolean);
  const watchedOverlays = [editorEl, ...watchedWorkflows].filter(Boolean);

  function editorOpen() {
    return watchedOverlays.some((node) => !node.hidden);
  }

  function workflowOpen() {
    return watchedWorkflows.some((node) => !node.hidden);
  }

  function applyGuidanceCollapse() {
    const sentBack = workflowOpen();
    root.classList.toggle('is-sent-back', Boolean(isGuidedMode && sentBack));
    if (!isGuidedMode) {
      guidanceWrap.hidden = false;
      collapseBtn.hidden = true;
      root.classList.remove('is-guide-collapsed');
      return;
    }
    const collapsed = manualCollapsed !== null ? manualCollapsed : editorOpen();
    guidanceWrap.hidden = collapsed;
    root.classList.toggle('is-guide-collapsed', collapsed);
    collapseBtn.hidden = false;
    collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    collapseBtn.title = collapsed ? 'Show guide text' : 'Hide guide text';
    collapseBtn.setAttribute('aria-label', collapsed ? 'Show guide text' : 'Hide guide text');
    collapseBtn.replaceChildren(icon(collapsed ? 'chevron-down' : 'chevron-up', { size: 13 }));
  }

  collapseBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    const currentlyCollapsed = guidanceWrap.hidden;
    manualCollapsed = !currentlyCollapsed;
    applyGuidanceCollapse();
  });

  if (watchedOverlays.length && typeof MutationObserver !== 'undefined') {
    let wasEditorOpen = editorOpen();
    let wasWorkflowOpen = workflowOpen();
    const observer = new MutationObserver(() => {
      const nowOpen = editorOpen();
      const nowWorkflow = workflowOpen();
      if (nowOpen !== wasEditorOpen || nowWorkflow !== wasWorkflowOpen) {
        if (nowOpen !== wasEditorOpen) manualCollapsed = null;
        wasEditorOpen = nowOpen;
        wasWorkflowOpen = nowWorkflow;
        applyGuidanceCollapse();
      }
    });
    for (const node of watchedOverlays) {
      observer.observe(node, { attributes: true, attributeFilter: ['hidden'] });
    }
  }

  return {
    focus: () => {
      if (head.hidden) (confirm.disabled ? back : confirm).focus();
      else title.focus();
    },
    render(state, task) {
      root.hidden = state.mode !== 'setup' || !task;
      if (root.hidden) {
        hideAltPopover();
        lastKind = null;
        manualCollapsed = null;
        isGuidedMode = false;
        return;
      }
      const { kind, guided } = task;
      isGuidedMode = Boolean(guided);
      if (kind !== lastKind) {
        lastKind = kind;
        manualCollapsed = null;
      }
      const targetHost = guided ? stageHost : drawerHost;
      if (targetHost && root.parentElement !== targetHost) {
        targetHost.append(root);
      }
      root.classList.toggle('setup-task-window', Boolean(guided));
      root.classList.toggle('setup-task-docked', !guided);
      if (!guided) {
        root.style.left = '';
        root.style.top = '';
        root.style.bottom = '';
      }
      head.hidden = !guided;
      question.hidden = !guided;
      const spec = setupTasks[kind];
      const steps = setupSteps(state.model, state.draft?.physical);
      const index = steps.indexOf(kind);
      progress.textContent = guided
        ? `Guided setup · Step ${index + 1} of ${formatCount(steps.length)}`
        : 'Editing setup';
      checklist.hidden = !guided;
      if (guided)
        checklist.replaceChildren(
          ...steps.map((step, stepIndex) =>
            el('li', {
              'aria-current': step === kind ? 'step' : null,
            }, stepIndex < index
              ? [icon('check', { size: 12 }), ' ', setupTaskTitle(step, state.model)]
              : [setupTaskTitle(step, state.model)]),
          ),
        );
      title.textContent = setupTaskTitle(kind, state.model);
      help.dataset.glossary = spec.help;
      const singlePart = !state.model?.assembly;
      const showPrintOptIn = Boolean(guided && singlePart && kind === 'print' && state.draft?.physical);
      const layerAwareOn = Boolean(state.draft?.physical?.layer_orientation);
      printOptInRow.hidden = !showPrintOptIn;
      if (showPrintOptIn) {
        printOptInInput.checked = layerAwareOn;
      }
      const intro = singlePart ? SINGLE_PART_INTRO : ASSEMBLY_INTRO;
      introBox.hidden = !(guided && kind === 'geometry');
      if (!introBox.hidden) {
        introTitle.textContent = intro.heading;
        introCopy.forEach((node, index) => {
          node.textContent = intro.paragraphs[index] ?? '';
          node.hidden = index >= intro.paragraphs.length;
        });
      }
      question.textContent = showPrintOptIn && !layerAwareOn && spec.singleOffQuestion
        ? spec.singleOffQuestion
        : singlePart
          ? (spec.singleQuestion ?? spec.question)
          : (spec.assemblyQuestion ?? spec.question);
      const guideSpec = singlePart ? spec.singleGuide : spec.assemblyGuide;
      const guideItems = guided && Array.isArray(guideSpec) ? guideSpec : [];
      guideList.hidden = !guideItems.length;
      if (guideItems.length) {
        guideList.replaceChildren(
          ...guideItems.map(({ label, text }) => el('li', {}, [
            el('strong', { text: `${label}: ` }),
            text,
          ])),
        );
      }
      const whySpec = singlePart ? spec.singleWhy : spec.assemblyWhy;
      const whyText = guided && whySpec && (!singlePart || !showPrintOptIn || layerAwareOn)
        ? whySpec
        : '';
      why.textContent = whyText;
      why.hidden = !whyText;
      const linksSpec = singlePart ? spec.singleLinks : spec.assemblyLinks;
      const links = guided && Array.isArray(linksSpec) ? linksSpec : [];
      // Named quick-peek pills in the header replace the bald '?' icon when present.
      help.hidden = links.length > 0;
      quickLinks.hidden = !links.length;
      if (links.length) {
        quickLinks.replaceChildren(
          ...links.map(([label, termId]) => el('button', {
            type: 'button',
            class: 'setup-task-glossary-pill',
            'data-glossary': termId,
            title: `Quick peek: ${label}`,
          }, [icon('circle-question-mark', { size: 11 }), el('span', { text: label })])),
        );
      }
      const reason = setupTaskIssue(kind, state.model, state.draft?.physical, { guided, loadMode: task.loadMode ?? state.loadMode ?? null });
      const contactNotice = guided
        ? setupTaskContactNotice(kind, state.model, state.draft?.physical, { guided })
        : '';
      const showCenter = kind === 'geometry' && Boolean(state.model && state.draft?.physical);
      centerRow.hidden = !showCenter;
      if (showCenter) {
        centerInput.disabled = !state.viewerReady;
        centerInput.checked = state.draft.physical.part_orientation?.center_at_origin === true;
      }
      confirm.disabled = Boolean(reason);
      confirm.title = reason || '';
      const unset = kind === 'print' && state.model?.assembly && state.draft?.physical
        ? unsetPrintInstances(state.model, state.draft.physical)
        : [];
      const combinedIssue = [
        reason,
        contactNotice,
        task.printNotice,
        unset.length
          ? unset.length === 1
            ? '1 printed copy has no print-bed face yet and uses isotropic properties.'
            : `${formatCount(unset.length)} printed copies have no print-bed face yet and use isotropic properties.`
          : null,
      ]
        .filter(Boolean)
        .join(' ');
      issueTextEl.textContent = combinedIssue;
      const contactHold = Boolean(contactNotice) && !reason;
      const tip = guided && kind === 'supports' ? guidedRestraintTip(reason || contactNotice) : '';
      issueTipEl.textContent = tip;
      issueTipEl.hidden = !tip;
      issue.classList.toggle('is-contact-hold', contactHold);
      issue.classList.toggle('is-blocking', Boolean(reason));
      issueHelpBtn.dataset.glossary = contactHold ? 'open-contact-restraint' : 'rigid-body-restraint';
      issueHelpBtn.title = contactHold
        ? 'Explain contact-only restraint'
        : 'Explain the free motion check';
      const showRestraintHelp = Boolean(
        guided && kind === 'supports' && (
          tip
          || /rigid stop|free motion|drift|slide|pivot|twist|unconstrained|contact stays closed/i.test(reason || contactNotice)
        ),
      );
      issueHelpBtn.hidden = !showRestraintHelp;
      const showAltSupportNote = Boolean(
        guided && kind === 'supports' && reason === 'Choose at least one support to continue guided setup.',
      );
      issueAltNoteBtn.hidden = !showAltSupportNote;
      if (!showAltSupportNote) hideAltPopover();
      issue.hidden = !combinedIssue;
      if (issue.hidden) hideAltPopover();
      const showGeomFaceSection = Boolean(guided && kind === 'geometry' && state.model && !state.model.assembly);
      const cutCount = state.geometry?.face_edits?.planes?.length ?? 0;
      geomOrientKicker.hidden = !showGeomFaceSection;
      geomFaceSection.hidden = !showGeomFaceSection;
      geomFaceBadge.hidden = !cutCount;
      geomFaceBadge.textContent = cutCount === 1 ? '1 cut' : `${formatCount(cutCount)} cuts`;
      openWorkshopBtn.textContent = cutCount ? 'Edit face cuts…' : 'Split faces…';
      confirm.textContent = unset.length
        ? 'Keep unset instances isotropic'
        : guided && kind !== 'solver'
          ? 'Confirm & continue'
          : 'Confirm';
      back.textContent = guided ? 'Exit to ledger' : 'Cancel';
      const firstFaceStep = steps.find((step) => ['print', 'supports', 'loads'].includes(step));
      guidedFaceNote.hidden = !(guided && state.model?.assembly && kind === firstFaceStep);
      applyGuidanceCollapse();
    },
  };
}
