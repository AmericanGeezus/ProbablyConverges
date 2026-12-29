import { formatCount } from '../number-format.js';
import { el, icon } from './dom.js';
import { createRadialMenu } from './radial-menu.js';
import {
  AXIS_TARGETS,
  MODEL_AXES,
  axisCode,
  axesParallel,
  describeReference,
  describeReferenceKind,
  describeTargetAxis,
  evaluateOrientationStack,
  hydrateRulesFromOrientation,
  insertStackRule,
  radialOptionsForCandidate,
  sameAxis,
} from './orientation-stack.js';
import { createGuidedConfirmFooter, createLayerWindowState, positionOverflowMenu } from './layer-window.js';

const UNDO_LIMIT = 40;

const PICK_MODES = [
  { id: 'auto', label: 'Auto', title: 'Automatically pick flat faces, straight edges, or cylindrical bores' },
  { id: 'face', label: 'Face', title: 'Pick flat CAD faces only' },
  { id: 'edge', label: 'Edge', title: 'Pick straight CAD edges only' },
  { id: 'bore', label: 'Bore', title: 'Pick cylindrical or conical bore axes only' },
  { id: 'two_points', label: '2 Pts', title: 'Pick two surface points to construct an alignment direction' },
];

const STATUS_META = {
  primary: { label: '#1 Primary', color: '#2dd4bf' },
  secondary: { label: '#2 Facing', color: '#38bdf8' },
  conflict: { label: 'Conflict', color: '#f59e0b' },
  overridden: { label: 'Overridden', color: '#64748b' },
  muted: { label: 'Muted', color: '#64748b' },
  invalid: { label: 'Invalid', color: '#f87171' },
};

function ruleIconName(kind) {
  if (kind === 'edge') return 'minus';
  if (kind === 'cylinder') return 'circle';
  if (kind === 'two_points') return 'target';
  if (kind === 'model_axis') return 'sliders-horizontal';
  return 'box';
}

function cloneRules(rules) {
  return rules.map((rule) => ({
    ...rule,
    reference: {
      ...rule.reference,
      direction: [...rule.reference.direction],
      target_axis: [...rule.reference.target_axis],
      ...(rule.reference.model_axis ? { model_axis: [...rule.reference.model_axis] } : {}),
      ...(rule.reference.points ? { points: rule.reference.points.map((pt) => [...pt]) } : {}),
    },
  }));
}

function orientationSignature(value) {
  return JSON.stringify(value ?? null);
}

/**
 * Illustrator-Layers-style right-side window for Geometry & Part Orientation,
 * paired with the draggable floating Setup Editor window for fine-tuning the
 * selected rule and a stage-anchored radial context menu on 3D CAD picks.
 */
export function createOrientationWindow(root, editorRoot, stageHost, callbacks) {
  const radialMenu = createRadialMenu(stageHost);

  let open = false;
  let collapsed = false;
  let currentModel = null;
  let currentPhysical = null;
  let currentGuided = false;
  let currentElements = null;
  let elementsLoading = false;
  let rules = [];
  let nextRuleNum = 1;
  let selectedRuleId = null;
  let editorDismissed = true;
  let hoveredRuleId = null;
  let pickMode = 'auto'; // 'auto' | 'face' | 'edge' | 'bore' | 'two_points'
  let pendingPoints = [];
  let undoStack = [];
  let dragRuleId = null;
  // Shared ephemeral layer-window state: ui.neutralClay plus the overflow
  // popover references; orientation keeps its stack-specific state local.
  const ui = createLayerWindowState();
  let lastCommittedSignature = null;
  let lastModelId = null;
  let latestEval = null;

  function centerAtOrigin() {
    return currentPhysical?.part_orientation?.center_at_origin === true;
  }

  function nextId() {
    return `orient-rule-${nextRuleNum++}`;
  }

  function closeEditor() {
    editorDismissed = true;
    if (editorRoot) {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
    }
    root.querySelector('.conn-row.is-selected, .conn-row[aria-selected="true"]')?.focus?.();
  }

  function pushUndo() {
    undoStack.push({
      rules: cloneRules(rules),
      selectedRuleId,
    });
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  }

  function evaluate(candidateRules = rules, centerOverride = null) {
    const center = centerOverride ?? centerAtOrigin();
    return evaluateOrientationStack(candidateRules, {
      sourceCenter: callbacks.getSourceCenter(),
      centerAtOrigin: center,
      rotatedBoundsCenter: callbacks.getRotatedBoundsCenter,
    });
  }

  function commitStack({ centerOverride = null } = {}) {
    radialMenu.close();
    callbacks.previewOrientation(null);
    latestEval = evaluate(rules, centerOverride);
    lastCommittedSignature = orientationSignature(latestEval.orientation);
    callbacks.applyOrientation(latestEval.orientation);
    syncPickConfig();
    render();
  }

  function syncPickConfig() {
    callbacks.setPickConfig?.({
      mode: open ? pickMode : null,
      pendingPoints: open && pickMode === 'two_points' ? pendingPoints : [],
    });
  }

  function undo() {
    if (!open || !undoStack.length) return;
    const prev = undoStack.pop();
    rules = prev.rules;
    selectedRuleId = prev.selectedRuleId;
    if (!rules.some((r) => r.id === selectedRuleId)) {
      selectedRuleId = null;
      editorDismissed = true;
    }
    pendingPoints = [];
    commitStack();
  }

  function moveRule(fromIndex, toIndex) {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= rules.length ||
      toIndex >= rules.length
    ) return;
    pushUndo();
    const [moved] = rules.splice(fromIndex, 1);
    rules.splice(toIndex, 0, moved);
    commitStack();
  }

  function flipRule(id) {
    const rule = rules.find((entry) => entry.id === id);
    if (!rule) return;
    pushUndo();
    rule.reference = {
      ...rule.reference,
      target_axis: rule.reference.target_axis.map((v) => -v),
    };
    commitStack();
  }

  function setRuleTarget(id, axis) {
    const rule = rules.find((entry) => entry.id === id);
    if (!rule || sameAxis(rule.reference.target_axis, axis)) return;
    pushUndo();
    rule.reference = {
      ...rule.reference,
      target_axis: [...axis],
    };
    commitStack();
  }

  function setRuleModelAxis(id, axis) {
    const rule = rules.find((entry) => entry.id === id);
    if (!rule || rule.reference.kind !== 'model_axis' || sameAxis(rule.reference.model_axis, axis)) return;
    pushUndo();
    rule.reference = {
      ...rule.reference,
      model_axis: [...axis],
      direction: [...axis],
    };
    commitStack();
  }

  function toggleRuleEnabled(id) {
    const rule = rules.find((entry) => entry.id === id);
    if (!rule) return;
    pushUndo();
    rule.enabled = !rule.enabled;
    commitStack();
  }

  function toggleRuleTurnOver(id) {
    const rule = rules.find((entry) => entry.id === id);
    if (!rule) return;
    pushUndo();
    rule.turnOver180 = !rule.turnOver180;
    commitStack();
  }

  function removeRule(id) {
    const index = rules.findIndex((entry) => entry.id === id);
    if (index === -1) return;
    pushUndo();
    rules.splice(index, 1);
    if (selectedRuleId === id) {
      selectedRuleId = null;
      editorDismissed = true;
    }
    if (hoveredRuleId === id) {
      hoveredRuleId = null;
      callbacks.setHighlightRule?.(null);
    }
    commitStack();
  }

  function addCadAxisRule() {
    pushUndo();
    const evalNow = evaluate(rules);
    const hasPrimary = Boolean(evalNow.primaryRule);
    const primaryTarget = evalNow.primaryRule?.reference?.target_axis ?? null;
    const defaultModelAxis = hasPrimary && sameAxis(evalNow.primaryRule.reference.direction, [0, 1, 0])
      ? [1, 0, 0]
      : [0, 1, 0];
    const defaultTarget = hasPrimary && axesParallel(primaryTarget, [0, 0, 1])
      ? [1, 0, 0]
      : [0, 0, 1];
    const newRule = {
      id: nextId(),
      reference: {
        kind: 'model_axis',
        model_axis: defaultModelAxis,
        direction: [...defaultModelAxis],
        target_axis: defaultTarget,
      },
      enabled: true,
      turnOver180: false,
    };
    const locked = Boolean(evalNow.primaryRule && evalNow.secondaryRule);
    rules = insertStackRule(rules, newRule, locked);
    selectedRuleId = newRule.id;
    editorDismissed = false;
    commitStack();
  }

  function clearRules({ keepCenter = true } = {}) {
    if (!rules.length && !pendingPoints.length) {
      if (!keepCenter && centerAtOrigin()) commitStack({ centerOverride: false });
      return;
    }
    pushUndo();
    rules = [];
    pendingPoints = [];
    selectedRuleId = null;
    editorDismissed = true;
    hoveredRuleId = null;
    callbacks.setHighlightRule?.(null);
    commitStack({ centerOverride: keepCenter ? centerAtOrigin() : false });
  }

  function setCenterAtOrigin(enabled) {
    commitStack({ centerOverride: Boolean(enabled) });
  }

  // Global keyboard shortcuts while the orientation layer window is open.
  document.addEventListener('keydown', (event) => {
    if (!open) return;
    if (document.querySelector('dialog:modal')) return;
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (undoStack.length) {
        event.preventDefault();
        undo();
      }
      return;
    }
    if (event.key !== 'Escape') return;
    if (ui.closeOverflowOnEscape()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (radialMenu.isOpen()) return; // radialMenu handles Escape itself
    if (pendingPoints.length) {
      event.preventDefault();
      pendingPoints = [];
      syncPickConfig();
      render();
      return;
    }
    if (editorRoot && !editorRoot.hidden) {
      if (document.fullscreenElement || document.querySelector('[popover]:popover-open')) return;
      event.preventDefault();
      closeEditor();
    }
  }, { capture: true });

  function openRadialForCandidate(candidate, anchor) {
    const stackEval = evaluate(rules);
    const { note, items } = radialOptionsForCandidate(candidate, stackEval);
    const baseRules = rules;

    radialMenu.open({
      anchor,
      title: describeReference(candidate),
      subtitle: describeReferenceKind(candidate.kind),
      note,
      items,
      onHover(item) {
        if (!item) {
          callbacks.previewOrientation(null);
          return;
        }
        const previewRule = {
          id: '__radial_preview__',
          reference: { ...candidate, target_axis: [...item.axis] },
          enabled: true,
          turnOver180: false,
        };
        const previewRules = insertStackRule(baseRules, previewRule, item.insertAtTop);
        const previewEval = evaluate(previewRules);
        callbacks.previewOrientation(previewEval.orientation);
      },
      onSelect(item) {
        pushUndo();
        const created = {
          id: nextId(),
          reference: { ...candidate, target_axis: [...item.axis] },
          enabled: true,
          turnOver180: false,
        };
        rules = insertStackRule(rules, created, item.insertAtTop);
        pendingPoints = [];
        // Keep the floating editor closed on radial pick so the viewport stays
        // unobstructed while adding rules; clicking the layer row opens fine-tune.
        selectedRuleId = created.id;
        editorDismissed = true;
        commitStack();
      },
      onClose() {
        callbacks.previewOrientation(null);
      },
    });
  }

  function resolveFaceCandidate(faceId, mode) {
    const face = currentModel?.faces?.find((entry) => entry.id === faceId);
    if (!face) return { error: null, candidate: null };
    const refFace = currentElements?.faces?.find((entry) => entry.id === faceId);
    const isBore = Boolean(
      refFace && ['Cylinder', 'Cone'].includes(refFace.type) &&
      Array.isArray(refFace.axis) && refFace.axis.length === 3 &&
      Math.hypot(...refFace.axis) > 1e-12,
    );

    if (mode === 'bore') {
      if (!isBore) {
        return {
          candidate: null,
          error: elementsLoading
            ? 'Loading CAD bore axes… try again in a moment.'
            : 'Choose a cylindrical or conical bore face with an analytic CAD axis.',
        };
      }
      return {
        error: null,
        candidate: { kind: 'cylinder', face_id: faceId, direction: [...refFace.axis] },
      };
    }

    if (mode === 'face') {
      if (face.type !== 'Plane') {
        return { candidate: null, error: 'Choose a flat CAD face; curved surfaces do not define a plane normal.' };
      }
      const normal = callbacks.getFaceNormal(faceId);
      if (!normal) return { candidate: null, error: 'The selected flat face has no usable normal.' };
      return { error: null, candidate: { kind: 'face', face_id: faceId, direction: [...normal] } };
    }

    // Auto mode: accept planar faces and analytic cylindrical/conical bores.
    if (face.type === 'Plane') {
      const normal = callbacks.getFaceNormal(faceId);
      if (!normal) return { candidate: null, error: 'The selected flat face has no usable normal.' };
      return { error: null, candidate: { kind: 'face', face_id: faceId, direction: [...normal] } };
    }
    if (isBore) {
      return {
        error: null,
        candidate: { kind: 'cylinder', face_id: faceId, direction: [...refFace.axis] },
      };
    }
    if (elementsLoading && ['Cylinder', 'Cone'].includes(face.type)) {
      return { candidate: null, error: 'Loading CAD bore axis… try clicking again in a moment.' };
    }
    return {
      candidate: null,
      error: `Face ${faceId} (${face.type ?? 'curved surface'}) has no flat normal or bore axis. Pick a flat face, straight edge, or bore.`,
    };
  }

  function handleViewportReferenceSelect(selection) {
    if (!open || !currentModel || !selection) return false;
    const anchor = { x: selection.clientX, y: selection.clientY };

    if (pickMode === 'two_points') {
      if (selection.kind !== 'point' || !Array.isArray(selection.position)) return false;
      const sourcePt = callbacks.pointToSource(selection.position);
      if (!sourcePt) return false;
      const nextPts = [...pendingPoints, sourcePt].slice(-2);
      if (nextPts.length < 2) {
        pendingPoints = nextPts;
        syncPickConfig();
        render();
        return true;
      }
      const step = nextPts[1].map((v, i) => v - nextPts[0][i]);
      const length = Math.hypot(...step);
      if (!(length > 1e-6)) {
        callbacks.toast?.('Pick two distinct surface points to form a direction.', 'error');
        pendingPoints = [sourcePt];
        syncPickConfig();
        render();
        return false;
      }
      pendingPoints = nextPts;
      syncPickConfig();
      render();
      openRadialForCandidate({
        kind: 'two_points',
        points: nextPts,
        direction: step.map((v) => v / length),
      }, anchor);
      return true;
    }

    if (selection.kind === 'edge') {
      const edge = currentElements?.edges?.find((entry) => entry.id === selection.edgeId);
      if (!edge || !Array.isArray(edge.direction) || !(Math.hypot(...edge.direction) > 1e-12)) {
        callbacks.toast?.('Choose a highlighted straight CAD edge.', 'error');
        return false;
      }
      openRadialForCandidate({
        kind: 'edge',
        edge_id: edge.id,
        direction: [...edge.direction],
      }, anchor);
      return true;
    }

    if (selection.kind === 'face') {
      const { candidate, error } = resolveFaceCandidate(selection.faceId, pickMode);
      if (!candidate) {
        if (error) callbacks.toast?.(error, 'error');
        return false;
      }
      openRadialForCandidate(candidate, anchor);
      return true;
    }

    return false;
  }

  function handleViewportReferenceHover(hover) {
    if (!open || !hover) return null;
    if (hover.kind === 'edge') {
      const edge = currentElements?.edges?.find((entry) => entry.id === hover.edgeId);
      if (!edge) return null;
      return { text: `Straight edge ${edge.id} · click to align` };
    }
    if (hover.kind === 'face') {
      const face = currentModel?.faces?.find((entry) => entry.id === hover.faceId);
      if (!face) return null;
      const refFace = currentElements?.faces?.find((entry) => entry.id === hover.faceId);
      const isBore = Boolean(refFace && ['Cylinder', 'Cone'].includes(refFace.type) && Array.isArray(refFace.axis));
      if (pickMode === 'two_points') {
        return {
          detail: pendingPoints.length === 1
            ? 'click second point for direction'
            : 'click first point for direction',
        };
      }
      if (pickMode === 'face') {
        return face.type === 'Plane'
          ? { detail: 'flat face · click to align' }
          : { detail: 'curved face (switch to Auto/Bore for holes)' };
      }
      if (pickMode === 'bore') {
        return isBore
          ? { detail: 'bore axis · click to align' }
          : { detail: 'not a cylindrical/conical bore' };
      }
      if (face.type === 'Plane') return { detail: 'flat face · click to align' };
      if (isBore) return { detail: 'bore axis · click to align' };
      return { detail: 'not alignable (pick a flat face, straight edge, or bore)' };
    }
    return null;
  }

  function renderHeader(evalResult) {
    const activeCount = (evalResult.primaryRule ? 1 : 0) + (evalResult.secondaryRule ? 1 : 0);
    const subtitle = activeCount === 2
      ? '2 active rules · rotation locked'
      : activeCount === 1
        ? `1 active rule · ${describeTargetAxis(evalResult.primaryRule.reference.target_axis, evalResult.primaryRule.reference.kind)}`
        : centerAtOrigin()
          ? 'Imported rotation · centered'
          : 'Imported CAD frame';

    const overflowBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-icon-btn',
      title: 'Orientation window menu',
      'aria-label': 'Orientation window menu',
      'aria-expanded': 'false',
      popovertarget: 'orientationOverflowMenu',
    }, [icon('ellipsis-vertical', { size: 15 })]);
    ui.overflowBtn = overflowBtn;

    const head = el('div', { class: 'conn-win-head' }, [
      el('div', { class: 'conn-win-title-wrap' }, [
        el('div', { class: 'conn-win-title', text: 'Orientation' }),
        el('div', { class: 'conn-win-subtitle', text: subtitle }),
      ]),
      el('div', { class: 'conn-win-head-actions' }, [
        el('button', {
          type: 'button',
          class: 'help-q',
          'data-glossary': 'coordinate-frame',
          'aria-label': 'Explain study directions in the glossary',
          title: 'Explain study directions (+Z up, gravity −Z)',
        }, [icon('circle-question-mark', { size: 13 })]),
        overflowBtn,
        el('button', {
          type: 'button',
          class: 'tool-btn conn-icon-btn',
          title: collapsed ? 'Expand Orientation window' : 'Collapse Orientation window',
          'aria-label': collapsed ? 'Expand Orientation window' : 'Collapse Orientation window',
          onclick: () => {
            collapsed = !collapsed;
            root.classList.toggle('collapsed', collapsed);
            render();
          },
        }, [icon(collapsed ? 'panel-right-open' : 'panel-right-close', { size: 15 })]),
      ]),
    ]);

    const menu = el('div', {
      id: 'orientationOverflowMenu',
      class: 'conn-overflow-menu',
      role: 'menu',
      popover: 'auto',
    }, [
      el('button', {
        type: 'button',
        class: 'conn-menu-item',
        role: 'menuitem',
        onclick: () => {
          if (menu.matches(':popover-open')) menu.hidePopover();
          ui.neutralClay = !ui.neutralClay;
          callbacks.onAppearanceChange?.();
          render();
        },
      }, [
        ui.neutralClay ? icon('check', { size: 13 }) : null,
        ui.neutralClay ? 'Neutral clay shading' : 'Use neutral clay shading',
      ]),
      el('button', {
        type: 'button',
        class: 'conn-menu-item',
        role: 'menuitem',
        disabled: !rules.length && !centerAtOrigin() ? '' : null,
        text: 'Reset to imported CAD frame',
        onclick: () => {
          if (menu.matches(':popover-open')) menu.hidePopover();
          clearRules({ keepCenter: false });
        },
      }),
    ]);
    menu.style.display = 'none';
    menu.addEventListener('beforetoggle', (event) => {
      const isOpen = event.newState === 'open';
      overflowBtn.setAttribute('aria-expanded', String(isOpen));
      if (isOpen) positionOverflowMenu(menu, overflowBtn);
    });
    menu.addEventListener('toggle', (event) => {
      if (event.newState === 'closed') menu.style.display = 'none';
    });
    ui.overflowMenu = menu;
    return el('div', { class: 'conn-win-head-wrap' }, [head, menu]);
  }

  function renderPickToolbar() {
    const modeRow = el('div', { class: 'orient-mode-strip', role: 'group', 'aria-label': 'Viewport pick filter' },
      PICK_MODES.map((entry) => el('button', {
        type: 'button',
        class: `tool-btn orient-mode-btn${pickMode === entry.id ? ' active' : ''}`,
        'aria-pressed': String(pickMode === entry.id),
        title: entry.title,
        text: entry.label,
        onclick: () => {
          if (pickMode === entry.id) return;
          pickMode = entry.id;
          pendingPoints = [];
          radialMenu.close();
          syncPickConfig();
          render();
        },
      })),
    );

    const statusLine = pickMode === 'two_points'
      ? el('div', { class: 'orient-pick-banner' }, [
          el('span', {
            text: pendingPoints.length === 1
              ? 'Point 1 set · click a second surface point.'
              : 'Click two surface points to create a direction.',
          }),
          pendingPoints.length
            ? el('button', {
                type: 'button',
                class: 'text-button',
                text: 'Clear',
                onclick: () => {
                  pendingPoints = [];
                  syncPickConfig();
                  render();
                },
              })
            : null,
        ])
      : elementsLoading
        ? el('div', { class: 'orient-pick-banner', text: 'Reading straight edges & bore axes from STEP…' })
        : null;

    return el('div', { class: 'orient-toolbar' }, [modeRow, statusLine]);
  }

  function renderTree(evalResult) {
    const tree = el('div', { class: 'conn-tree orient-rule-tree', role: 'tree', 'aria-label': 'Orientation rules (top to bottom)' });

    if (!rules.length) {
      tree.append(
        el('div', { class: 'orient-empty' }, [
          el('p', {
            class: 'hint',
            text: 'Click a flat face, straight edge, or bore in 3D to open the alignment menu, or add a CAD axis rule below.',
          }),
          el('p', {
            class: 'hint orient-empty-sub',
            text: 'Study frame: +Z is up, gravity acts along −Z.',
          }),
        ]),
      );
      return tree;
    }

    tree.append(
      el('div', { class: 'orient-order-note', text: 'Top to bottom priority · drag to reorder · click to fine-tune' }),
    );

    rules.forEach((rule, index) => {
      const info = evalResult.rowStates.get(rule.id) ?? { status: 'muted', reason: '' };
      const meta = STATUS_META[info.status] ?? STATUS_META.muted;
      const isSelected = selectedRuleId === rule.id && !editorDismissed;
      const isMuted = info.status === 'muted' || info.status === 'overridden';

      const rail = el('span', { class: 'conn-color-rail' });
      const row = el('div', {
        class: `conn-row conn-group-row conn-group-row-stacked orient-rule-row${isSelected ? ' is-selected' : ''}${isMuted ? ' is-muted' : ''}${info.status === 'conflict' ? ' is-conflict' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        draggable: 'true',
        'aria-selected': String(isSelected),
        'data-rule-id': rule.id,
        'data-rule-status': info.status,
        title: info.reason,
      }, [
        rail,
        el('span', { class: 'orient-drag-handle', 'aria-hidden': 'true', title: 'Drag to reorder priority' }, [
          icon('grip-vertical', { size: 12 }),
        ]),
        el('button', {
          type: 'button',
          class: `conn-eye-btn${rule.enabled ? ' on' : ''}`,
          title: rule.enabled ? 'Mute rule (keep in stack)' : 'Enable rule',
          'aria-label': `${rule.enabled ? 'Mute' : 'Enable'} ${describeReference(rule.reference)}`,
          'aria-pressed': String(rule.enabled),
          onclick: (event) => {
            event.stopPropagation();
            toggleRuleEnabled(rule.id);
          },
        }, [icon(rule.enabled ? 'eye' : 'eye-off', { size: 13 })]),
        el('span', { class: 'orient-kind-icon', 'aria-hidden': 'true' }, [
          icon(ruleIconName(rule.reference.kind), { size: 13 }),
        ]),
        el('div', { class: 'conn-row-main' }, [
          el('div', { class: 'conn-row-title-line' }, [
            el('span', {
              class: 'conn-row-name',
              text: `${describeReference(rule.reference)} → ${describeTargetAxis(rule.reference.target_axis, rule.reference.kind)}`,
            }),
            el('span', {
              class: `orient-status-pill is-${info.status}`,
              text: meta.label,
            }),
          ]),
          el('div', {
            class: 'conn-row-meta',
            text: info.status === 'conflict' || info.status === 'overridden'
              ? info.reason
              : `${describeReferenceKind(rule.reference.kind)}${info.status === 'primary' && rule.turnOver180 ? ' · turned 180°' : ''}`,
          }),
        ]),
        el('div', { class: 'orient-row-actions' }, [
          el('button', {
            type: 'button',
            class: 'tool-btn conn-icon-btn orient-row-btn',
            title: `Flip direction (${axisCode(rule.reference.target_axis)} ↔ ${axisCode(rule.reference.target_axis.map((v) => -v))})`,
            'aria-label': `Flip direction for ${describeReference(rule.reference)}`,
            onclick: (event) => {
              event.stopPropagation();
              flipRule(rule.id);
            },
          }, [icon('arrow-left-right', { size: 12 })]),
          el('button', {
            type: 'button',
            class: 'tool-btn conn-icon-btn orient-row-btn',
            title: 'Remove rule',
            'aria-label': `Remove ${describeReference(rule.reference)}`,
            onclick: (event) => {
              event.stopPropagation();
              removeRule(rule.id);
            },
          }, [icon('x', { size: 12 })]),
        ]),
      ]);
      row.style.setProperty('--row-color', meta.color);

      const activate = () => {
        if (selectedRuleId === rule.id && !editorDismissed) {
          closeEditor();
        } else {
          selectedRuleId = rule.id;
          editorDismissed = false;
          render();
        }
      };
      row.addEventListener('click', activate);
      row.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activate();
        }
      });
      row.addEventListener('pointerenter', () => {
        hoveredRuleId = rule.id;
        callbacks.setHighlightRule?.(rule);
      });
      row.addEventListener('pointerleave', () => {
        if (hoveredRuleId === rule.id) {
          hoveredRuleId = null;
          callbacks.setHighlightRule?.(null);
        }
      });

      // Drag-to-reorder (same interaction as face-workshop.js)
      row.addEventListener('dragstart', (event) => {
        dragRuleId = rule.id;
        row.classList.add('is-dragging');
        event.dataTransfer?.setData('text/plain', rule.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
      });
      row.addEventListener('dragend', () => {
        dragRuleId = null;
        row.classList.remove('is-dragging');
        for (const elRow of tree.querySelectorAll('.is-drop-before, .is-drop-after')) {
          elRow.classList.remove('is-drop-before', 'is-drop-after');
        }
      });
      row.addEventListener('dragover', (event) => {
        if (!dragRuleId || dragRuleId === rule.id) return;
        event.preventDefault();
        const rect = row.getBoundingClientRect();
        const after = event.clientY > rect.top + rect.height / 2;
        row.classList.toggle('is-drop-after', after);
        row.classList.toggle('is-drop-before', !after);
      });
      row.addEventListener('dragleave', () => {
        row.classList.remove('is-drop-before', 'is-drop-after');
      });
      row.addEventListener('drop', (event) => {
        event.preventDefault();
        row.classList.remove('is-drop-before', 'is-drop-after');
        if (!dragRuleId || dragRuleId === rule.id) return;
        const fromIndex = rules.findIndex((entry) => entry.id === dragRuleId);
        if (fromIndex === -1) return;
        const rect = row.getBoundingClientRect();
        const after = event.clientY > rect.top + rect.height / 2;
        let targetIndex = index + (after ? 1 : 0);
        if (fromIndex < targetIndex) targetIndex -= 1;
        moveRule(fromIndex, targetIndex);
      });

      tree.append(row);
    });

    if (evalResult.primaryRule && !evalResult.secondaryRule) {
      const pRule = evalResult.primaryRule;
      const lockedAxis = axisCode(pRule.reference.target_axis).replace(/^[+−]/, '');
      tree.append(
        el('div', { class: 'orient-spin-hint' }, [
          el('span', {
            class: 'hint',
            text: `Part can still spin around ${lockedAxis}. Pick another edge/face to lock facing, or:`,
          }),
          el('button', {
            type: 'button',
            class: `tool-btn orient-spin-btn${pRule.turnOver180 ? ' active' : ''}`,
            'aria-pressed': String(Boolean(pRule.turnOver180)),
            onclick: () => toggleRuleTurnOver(pRule.id),
          }, [icon('rotate-cw', { size: 12 }), pRule.turnOver180 ? 'Turned 180°' : 'Turn 180°']),
        ]),
      );
    }

    return tree;
  }

  function renderActionBar() {
    return el('div', { class: 'conn-action-bar' }, [
      el('button', {
        type: 'button',
        class: 'tool-btn conn-foot-btn',
        title: 'Add a rule using an original CAD coordinate axis (+X, +Y, +Z)',
        onclick: addCadAxisRule,
      }, [icon('plus', { size: 13 }), 'CAD axis']),
      el('button', {
        type: 'button',
        class: 'tool-btn conn-foot-btn',
        disabled: undoStack.length ? null : '',
        title: 'Undo last rule change (Ctrl+Z)',
        onclick: undo,
      }, [icon('rotate-ccw', { size: 12 }), 'Undo']),
      el('button', {
        type: 'button',
        class: 'tool-btn conn-foot-btn',
        disabled: rules.length ? null : '',
        title: 'Clear all orientation rules',
        text: 'Clear rules',
        onclick: () => clearRules({ keepCenter: true }),
      }),
    ]);
  }

  function renderEditor(evalResult) {
    if (!editorRoot) return;
    const rule = rules.find((entry) => entry.id === selectedRuleId) ?? null;
    if (!open || !rule || editorDismissed) {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
      return;
    }

    const index = rules.findIndex((entry) => entry.id === rule.id);
    const info = evalResult.rowStates.get(rule.id) ?? { status: 'muted', reason: '' };
    const meta = STATUS_META[info.status] ?? STATUS_META.muted;
    const primaryTarget = evalResult.primaryRule && evalResult.primaryRule.id !== rule.id
      ? evalResult.primaryRule.reference.target_axis
      : null;

    const swatch = el('span', { class: 'mat-editor-swatch' });
    swatch.style.setProperty('--row-color', meta.color);

    const head = el('div', { class: 'mat-editor-head' }, [
      el('div', { class: 'mat-editor-title-wrap' }, [
        el('div', { class: 'mat-editor-kicker' }, [
          swatch,
          el('span', { class: 'conn-insp-tag', text: `Rule ${formatCount(index + 1)} · ${meta.label}` }),
        ]),
        el('div', { class: 'mat-editor-title', text: describeReference(rule.reference) }),
      ]),
      el('div', { class: 'mat-editor-head-actions' }, [
        el('button', {
          type: 'button',
          class: 'tool-btn conn-icon-btn',
          title: 'Close rule editor',
          'aria-label': 'Close rule editor',
          onclick: closeEditor,
        }, [icon('x', { size: 14 })]),
      ]),
    ]);

    const sourceAxisBlock = rule.reference.kind === 'model_axis'
      ? el('div', { class: 'orient-editor-section' }, [
          el('div', { class: 'form-label', text: 'Original CAD axis' }),
          el('div', { class: 'orient-axis-grid' }, MODEL_AXES.map((entry) => el('button', {
            type: 'button',
            class: `tool-btn orient-axis-btn${sameAxis(rule.reference.model_axis, entry.axis) ? ' active' : ''}`,
            'aria-pressed': String(sameAxis(rule.reference.model_axis, entry.axis)),
            text: `CAD ${entry.label}`,
            onclick: () => setRuleModelAxis(rule.id, entry.axis),
          }))),
        ])
      : null;

    const targetGrid = el('div', { class: 'orient-axis-grid' }, AXIS_TARGETS.map((entry) => {
      const selected = sameAxis(rule.reference.target_axis, entry.axis);
      const parallelToPrimary = Boolean(primaryTarget && axesParallel(primaryTarget, entry.axis));
      const label = rule.reference.kind === 'face' ? entry.faceLabel : entry.label;
      const pip = el('span', { class: 'orient-axis-pip', 'aria-hidden': 'true' });
      pip.style.setProperty('--axis-color', entry.color);
      return el('button', {
        type: 'button',
        class: `tool-btn orient-axis-btn${selected ? ' active' : ''}${parallelToPrimary ? ' is-warn' : ''}`,
        'aria-pressed': String(selected),
        title: parallelToPrimary
          ? `${entry.code} is parallel to #1 (drag this rule above #1 to use it as primary)`
          : `Align to ${label} (${entry.code})`,
        onclick: () => setRuleTarget(rule.id, entry.axis),
      }, [pip, `${label} ${entry.code}`]);
    }));

    const canTurn180 = info.status === 'primary' && !evalResult.secondaryRule;

    const inspector = el('div', { class: 'conn-inspector' }, [
      el('p', {
        class: `hint${info.status === 'conflict' ? ' orient-note-warn' : ''}`,
        text: `${describeReferenceKind(rule.reference.kind)}. ${info.reason}`,
      }),
      sourceAxisBlock,
      el('div', { class: 'orient-editor-section' }, [
        el('div', { class: 'form-label', text: 'Align with study direction' }),
        targetGrid,
      ]),
      el('div', { class: 'orient-editor-section' }, [
        el('div', { class: 'form-label', text: 'Flip & spin' }),
        el('div', { class: 'orient-fine-actions' }, [
          el('button', {
            type: 'button',
            class: 'tool-btn',
            title: 'Negate target direction (+ ↔ −)',
            onclick: () => flipRule(rule.id),
          }, [
            icon('arrow-left-right', { size: 13 }),
            `Flip ${axisCode(rule.reference.target_axis)} → ${axisCode(rule.reference.target_axis.map((v) => -v))}`,
          ]),
          canTurn180
            ? el('button', {
                type: 'button',
                class: `tool-btn${rule.turnOver180 ? ' active' : ''}`,
                'aria-pressed': String(Boolean(rule.turnOver180)),
                title: 'Spin 180° around the aligned primary axis without flipping which way it points',
                onclick: () => toggleRuleTurnOver(rule.id),
              }, [icon('rotate-cw', { size: 13 }), 'Turn over 180°'])
            : null,
        ]),
      ]),
      el('div', { class: 'orient-editor-section' }, [
        el('div', { class: 'form-label', text: 'Layer priority' }),
        el('div', { class: 'orient-fine-actions' }, [
          el('button', {
            type: 'button',
            class: 'tool-btn',
            disabled: index <= 0 ? '' : null,
            title: 'Move rule higher in priority',
            onclick: () => moveRule(index, index - 1),
          }, [icon('chevron-up', { size: 13 }), 'Up']),
          el('button', {
            type: 'button',
            class: 'tool-btn',
            disabled: index >= rules.length - 1 ? '' : null,
            title: 'Move rule lower in priority',
            onclick: () => moveRule(index, index + 1),
          }, [icon('chevron-down', { size: 13 }), 'Down']),
          el('button', {
            type: 'button',
            class: 'tool-btn',
            onclick: () => toggleRuleEnabled(rule.id),
          }, [icon(rule.enabled ? 'eye-off' : 'eye', { size: 13 }), rule.enabled ? 'Mute' : 'Enable']),
          el('button', {
            type: 'button',
            class: 'tool-btn',
            onclick: () => removeRule(rule.id),
          }, [icon('trash-2', { size: 13 }), 'Remove']),
        ]),
      ]),
    ].filter((node) => node != null));

    const footer = createGuidedConfirmFooter({
      guided: currentGuided,
      ready: Boolean(rule.reference?.target_axis),
      reason: 'Pick a target axis for this alignment rule.',
      onConfirm: closeEditor,
    });
    editorRoot.hidden = false;
    editorRoot.replaceChildren(...[head, inspector, footer].filter(Boolean));
  }

  let bodyContainer = null;

  function renderBody() {
    if (!bodyContainer || !currentModel || !currentPhysical) return;
    const prevScroll = bodyContainer.querySelector('.conn-tree')?.scrollTop ?? 0;
    const evalResult = evaluate(rules);
    latestEval = evalResult;
    const toolbar = renderPickToolbar();
    const tree = renderTree(evalResult);
    const bar = renderActionBar();
    bodyContainer.replaceChildren(toolbar, tree, bar);
    tree.scrollTop = prevScroll;
    renderEditor(evalResult);
  }

  function render() {
    if (!open || !currentModel || !currentPhysical) return;
    const evalResult = evaluate(rules);
    latestEval = evalResult;
    root.classList.toggle('collapsed', collapsed);
    if (collapsed) {
      root.replaceChildren(renderHeader(evalResult));
      if (editorRoot) {
        editorRoot.hidden = true;
        editorRoot.textContent = '';
      }
      return;
    }
    bodyContainer = el('div', { class: 'conn-win-body' });
    root.replaceChildren(renderHeader(evalResult), bodyContainer);
    renderBody();
  }

  function syncFromState(presentation) {
    const active = Boolean(
      presentation.mode === 'setup' &&
      presentation.setupTask?.kind === 'geometry' &&
      presentation.model &&
      presentation.draft?.physical,
    );
    const wasOpen = open;
    open = active;
    if (!active) {
      if (wasOpen) {
        radialMenu.close();
        callbacks.previewOrientation(null);
        callbacks.setHighlightRule?.(null);
        syncPickConfig();
      }
      return false;
    }

    currentModel = presentation.model;
    currentPhysical = presentation.draft.physical;
    currentGuided = Boolean(presentation.setupTask?.guided);
    currentElements = presentation.referenceElements?.model_id === presentation.geometry?.model_id
      ? presentation.referenceElements
      : null;
    elementsLoading = presentation.orientationElementsLoading === true;

    const modelId = presentation.geometry?.model_id ?? presentation.model?.id ?? null;
    const incomingSig = orientationSignature(currentPhysical.part_orientation);

    if (!wasOpen || modelId !== lastModelId) {
      lastModelId = modelId;
      rules = hydrateRulesFromOrientation(currentPhysical.part_orientation);
      nextRuleNum = rules.length + 1;
      selectedRuleId = null;
      editorDismissed = true;
      pendingPoints = [];
      undoStack = [];
      pickMode = 'auto';
      lastCommittedSignature = incomingSig;
      syncPickConfig();
    } else if (incomingSig !== lastCommittedSignature) {
      // External mutation (e.g. Reset button or baseline rollback): re-hydrate cleanly.
      const saved = currentPhysical.part_orientation;
      const hadActivePrimary = Boolean(latestEval?.primaryRule);
      if (!saved?.primary && hadActivePrimary) {
        rules = [];
        selectedRuleId = null;
        editorDismissed = true;
      } else if (saved?.primary) {
        rules = hydrateRulesFromOrientation(saved);
        nextRuleNum = Math.max(nextRuleNum, rules.length + 1);
      }
      lastCommittedSignature = incomingSig;
    }

    render();
    return true;
  }

  return {
    render: syncFromState,
    syncOverlay: () => callbacks.setOverlay?.(null),
    handleViewportReferenceSelect,
    handleViewportReferenceHover,
    handleViewportHover: (faceId) => (faceId != null ? handleViewportReferenceHover({ kind: 'face', faceId }) : null),
    setCenterAtOrigin,
    clearRules,
    isRadialOpen: () => radialMenu.isOpen(),
    closeRadial: () => radialMenu.close(),
    closeEditor,
    useNeutralClay: () => ui.neutralClay,
    getActiveEval: () => latestEval,
    getPickMode: () => pickMode,
    getPendingPoints: () => pendingPoints,
    resetSession() {
      open = false;
      ui.neutralClay = true;
      radialMenu.close();
      callbacks.previewOrientation(null);
      callbacks.setHighlightRule?.(null);
      rules = [];
      selectedRuleId = null;
      editorDismissed = true;
      hoveredRuleId = null;
      pendingPoints = [];
      undoStack = [];
      pickMode = 'auto';
      lastCommittedSignature = null;
      lastModelId = null;
      latestEval = null;
      if (editorRoot) {
        editorRoot.hidden = true;
        editorRoot.textContent = '';
      }
    },
  };
}
