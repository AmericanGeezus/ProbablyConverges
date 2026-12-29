import { formatCount, formatNumber } from '../number-format.js';
import { el, icon } from './dom.js';
import { partBaseName } from './assembly.js';
import { formatArea } from './state.js';
import { GRIP_PRESETS, gripPreset, elasticLabel, newElasticSupport } from './elastic-supports.js';
import {
  RIGID_WALL_COLOR,
  RIGID_WALL_PENETRATION_TOL_MM,
  WALL_AXIS_PRESETS,
  measureRigidWallClearance,
  newRigidWall,
  normalizeNormal,
  rigidWallAxisLabel,
  rigidWallLabel,
} from './rigid-walls.js';
import { checkRigidBodyRestraint } from './support-restraint.js';
import { summarizeSupportCheck } from './support-check-summary.js';
import {
  activeClampScrew,
  clampBodyInfo,
  clampEditor,
  clampFootprintSvg,
  clampHardwareText,
  clampSeatHint,
  clampRoleFaces,
  clampRoles,
  clampScrews,
  clampSection,
  newScrewMount,
  screwHardwareSummary,
} from './wall-clamp.js';
import { createGuidedConfirmFooter, createLayerWindowState, positionOverflowMenu } from './layer-window.js';
import { orientationStudyOffset, orientedPoint } from '../viewer/reference-transform.js';

const SIMPLE_ROLES = {
  fixed: {
    id: 'fixed',
    group: 'supports',
    label: 'Fixed face',
    glossary: 'fixed-face',
    color: '#28d17c',
    shortDesc: 'Locks face still in all directions',
    dof: 'Holds the selected faces completely still in all directions. Good when movement at the mount isn’t your question.',
    gesture: 'Left-click faces in 3D while active, or right-click any face → Fixed (Shift to match symmetric faces).',
  },
  pinned_hole: {
    id: 'pinned_hole',
    group: 'supports',
    label: 'Pinned hole',
    glossary: 'pinned-hole',
    color: '#a78bfa',
    shortDesc: 'Holds hole center; lets part pivot',
    dof: 'Holds a cylindrical hole center in place while allowing the part to pivot around the pin or bolt. Ignores tightening.',
    gesture: 'Left-click cylindrical holes while active, or right-click a hole → Pinned hole (Shift grabs split hole halves).',
  },
  sliding_plane: {
    id: 'sliding_plane',
    group: 'constraints',
    label: 'Sliding plane',
    glossary: 'sliding-plane',
    color: '#22d3ee',
    shortDesc: 'Stays on plane; free to slide along it',
    dof: 'Keeps flat faces locked to their plane in both directions (no lifting off or pushing through) while allowing free sliding along the plane.',
    gesture: 'Left-click flat faces while active, or right-click a flat face → Slide plane (Shift to match symmetric faces).',
  },
  points: {
    id: 'points',
    group: 'constraints',
    label: 'Point restraint',
    glossary: 'point-restraint',
    color: '#f59e0b',
    shortDesc: 'Pins one spot along chosen X/Y/Z axes',
    dof: 'Pins a single point on a surface along chosen X, Y, or Z axes to stop remaining drift or approximate a narrow contact.',
    gesture: 'Choose axes in the editor, then click a spot on a flat face in 3D.',
  },
};

const MOUNT_HINTS = {
  backing_faces: 'Left-click flat faces pressing against the mounting surface.',
  bore_faces: 'Left-click cylindrical faces around the screw hole.',
  seat_faces: 'Left-click flat or conical faces where the screw head bears.',
};

function parseMountTarget(targetId) {
  if (targetId === 'mount:new') {
    return { kind: 'new', screwIndex: 0, subRole: 'backing_faces' };
  }
  if (targetId === 'mount:backing_faces') {
    return { kind: 'backing', screwIndex: null, subRole: 'backing_faces' };
  }
  if (targetId?.startsWith('mount:screw:')) {
    const parts = targetId.split(':');
    const screwIndex = Number(parts[2]);
    const subRole = parts[3] ?? null;
    if (Number.isInteger(screwIndex) && screwIndex >= 0) {
      return { kind: 'screw', screwIndex, subRole };
    }
  }
  return null;
}

function stopPrimaryTitle(stop) {
  const name = stop?.parameters?.name?.trim();
  const faces = stop?.faces ?? [];
  if (name) return faces.length === 1 ? `${name} · Face ${faces[0]}` : name;
  if (faces.length === 1) return `Face ${faces[0]}`;
  if (faces.length > 1) return `Faces ${faces.slice(0, 2).join(', ')}${faces.length > 2 ? ` +${faces.length - 2}` : ''}`;
  return `${stop.id} · Pick face`;
}

function stopCompactMeta(stop) {
  const params = stop?.parameters ?? {};
  const axis = rigidWallAxisLabel(params.normal);
  const shortAxis = axis.startsWith('Tilted') ? 'Tilted' : axis;
  const clearance = Number(params.clearance_mm ?? 0);
  const gap = clearance > 0 ? `${formatNumber(clearance)} mm` : '0 mm';
  return `${shortAxis} · ${gap}`;
}

/**
 * Unified right-side Supports & Constraints window paired with the floating Setup Editor.
 * Seven uniform collapsible object-type groups organized under:
 *  - Supports: Fixed face, Pinned hole, Screw mount, Compliant support
 *  - Constraints: Sliding plane, Rigid stop, Point restraint
 */
export function createSupportsWindow(root, editorRoot, callbacks) {
  let currentModel = null;
  let currentPhysical = null;
  let currentTaskState = null;
  let open = false;
  let collapsed = false;
  // Active pick / editor target:
  // 'fixed' | 'pinned_hole' | 'sliding_plane' | 'points'
  // | 'mount:new' | 'mount:backing_faces' | 'mount:screw:N:bore_faces' | 'mount:screw:N:seat_faces'
  // | 'elastic:new' | 'elastic:E1'
  // | 'rigid_stop:new' | 'rigid_stop:RS1'
  let activeRoleId = null;
  let selectedItem = null; // null | { role, faceId?, pointIndex? }
  let editorDismissed = false;
  let lastMountScrew = null;
  let syncingTarget = false;
  let draftElasticPresetId = 'human-grip-tender';

  const ui = createLayerWindowState({
    expanded: [
      'mount',
      'mount:backing_faces',
      'mount:screw:0',
      'mount:screw:0:bore_faces',
      'mount:screw:0:seat_faces',
      'rigid_stops',
      'elastic_group',
    ],
  });
  let hoveredRoleId = null;
  let hoveredFaceId = null;
  let hoveredPointIndex = null;
  let hoveredMatchFaces = null;
  let pointAxesState = { X: true, Y: true, Z: false };
  let supportDetailsOpen = false;
  let manualIdsOpen = false;
  let manualIdsNotice = '';
  let mountDetailsOpen = false;
  let mountPreview = null;

  function activeMountScrewIndex() {
    const parsed = parseMountTarget(activeRoleId);
    const screws = clampScrews(currentPhysical?.screw_mount);
    if (!screws.length) return 0;
    if (parsed?.screwIndex != null && parsed.screwIndex < screws.length) return parsed.screwIndex;
    const taskIdx = currentTaskState?.mountScrew ?? 0;
    return Math.max(0, Math.min(taskIdx, screws.length - 1));
  }

  function activeMountPickField() {
    const parsed = parseMountTarget(activeRoleId);
    if (parsed?.subRole) return parsed.subRole;
    return currentTaskState?.mountPick ?? 'backing_faces';
  }

  function isMountRole(roleId) {
    return Boolean(roleId && (roleId === 'mount' || roleId.startsWith('mount:')));
  }

  function selectedMountScrew() {
    return activeClampScrew(currentPhysical?.screw_mount, activeMountScrewIndex());
  }

  function closeEditor() {
    editorDismissed = true;
    const hadActive = Boolean(activeRoleId);
    if (
      activeRoleId === 'rigid_stop:new' ||
      activeRoleId === 'elastic:new' ||
      activeRoleId === 'mount:new' ||
      activeRoleId?.startsWith('rigid_stop:') ||
      activeRoleId?.startsWith('elastic:') ||
      isMountRole(activeRoleId) ||
      activeRoleId === 'points'
    ) {
      activeRoleId = null;
      selectedItem = null;
      syncActiveTargetToApp();
      render();
      syncOverlay();
    }
    if (editorRoot) {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
    }
    if (!hadActive) {
      root.querySelector('.conn-row.is-selected, .conn-row[aria-selected="true"]')?.focus?.();
    }
  }

  function confirmCurrentEditor() {
    if (!currentPhysical || !activeRoleId) {
      closeEditor();
      return;
    }
    if (activeRoleId.startsWith('rigid_stop:') && activeRoleId !== 'rigid_stop:new') {
      const stop = (currentPhysical.rigid_stops ?? []).find((s) => `rigid_stop:${s.id}` === activeRoleId);
      if (!stop?.faces?.length) return;
      const clearance = measureRigidWallClearance(currentModel, stop, currentPhysical.part_orientation);
      if (clearance.hasGeometry && clearance.penetratingMm > RIGID_WALL_PENETRATION_TOL_MM) return;
    } else if (activeRoleId.startsWith('elastic:') && activeRoleId !== 'elastic:new') {
      const support = (currentPhysical.elastic_supports ?? []).find((s) => `elastic:${s.id}` === activeRoleId);
      if (!support?.faces?.length) return;
    } else if (isMountRole(activeRoleId)) {
      const mount = currentPhysical.screw_mount;
      const screw = clampScrews(mount)[activeMountScrewIndex()];
      if (!mount?.backing_faces?.length || !screw?.bore_faces?.length || !screw?.seat_faces?.length || !(screw.force_n > 0)) {
        return;
      }
    }
    closeEditor();
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !open) return;
    if (document.querySelector('dialog:modal')) return;
    if (ui.closeOverflowOnEscape()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!editorRoot || editorRoot.hidden) return;
    if (document.fullscreenElement || document.querySelector('[popover]:popover-open')) return;
    event.preventDefault();
    closeEditor();
  }, { capture: true });

  function roleFaces(roleId) {
    if (!currentPhysical || !roleId) return [];
    if (roleId === 'fixed') return currentPhysical.fixed_faces ?? [];
    if (roleId === 'pinned_hole') return currentPhysical.pinned_hole_faces ?? [];
    if (roleId === 'sliding_plane') return currentPhysical.sliding_plane_faces ?? [];
    if (roleId.startsWith('elastic:') && roleId !== 'elastic:new') {
      return currentPhysical.elastic_supports?.find((s) => `elastic:${s.id}` === roleId)?.faces ?? [];
    }
    if (roleId.startsWith('rigid_stop:') && roleId !== 'rigid_stop:new') {
      return currentPhysical.rigid_stops?.find((s) => `rigid_stop:${s.id}` === roleId)?.faces ?? [];
    }
    if (roleId === 'mount:backing_faces') return currentPhysical.screw_mount?.backing_faces ?? [];
    if (roleId.startsWith('mount:screw:')) {
      const parsed = parseMountTarget(roleId);
      const screw = parsed ? clampScrews(currentPhysical.screw_mount)[parsed.screwIndex] : null;
      if (!screw) return [];
      if (parsed.subRole) return screw[parsed.subRole] ?? [];
      return [...(screw.bore_faces ?? []), ...(screw.seat_faces ?? [])];
    }
    return [];
  }

  function assignableTargets() {
    const targets = [
      { id: 'fixed', label: 'Fixed face' },
      { id: 'pinned_hole', label: 'Pinned hole' },
    ];
    if (currentPhysical?.screw_mount) {
      targets.push({ id: 'mount:backing_faces', label: 'Screw mount › Backing surface' });
      const screws = clampScrews(currentPhysical.screw_mount);
      screws.forEach((_, idx) => {
        targets.push({ id: `mount:screw:${idx}:bore_faces`, label: `Screw ${idx + 1} › Screw hole` });
        targets.push({ id: `mount:screw:${idx}:seat_faces`, label: `Screw ${idx + 1} › Head seat` });
      });
    } else {
      targets.push({ id: 'mount:new', label: 'Screw mount › Backing surface' });
    }
    for (const support of currentPhysical?.elastic_supports ?? []) {
      targets.push({ id: `elastic:${support.id}`, label: `Compliant · ${support.id}` });
    }
    targets.push({ id: 'sliding_plane', label: 'Sliding plane' });
    for (const stop of currentPhysical?.rigid_stops ?? []) {
      targets.push({ id: `rigid_stop:${stop.id}`, label: `Rigid stop › ${stopPrimaryTitle(stop)}` });
    }
    return targets;
  }

  function targetLabel(targetId) {
    if (!targetId) return '';
    if (targetId === 'points') return 'Point restraint';
    if (targetId === 'rigid_stop:new') return 'New rigid stop';
    if (targetId === 'elastic:new') return 'New compliant support';
    if (targetId === 'mount:new') return 'Screw mount › Backing surface';
    return assignableTargets().find((t) => t.id === targetId)?.label ?? '';
  }

  function validRoleIdSet() {
    const ids = new Set(assignableTargets().map((t) => t.id));
    ids.add('points');
    ids.add('rigid_stop:new');
    ids.add('elastic:new');
    ids.add('mount:new');
    return ids;
  }

  function syncActiveTargetToApp() {
    const parsed = parseMountTarget(activeRoleId);
    const label = targetLabel(activeRoleId);
    syncingTarget = true;
    try {
      callbacks.setActivePickTarget?.(activeRoleId, label, { draftElasticPresetId });
      if (parsed && parsed.kind !== 'new') {
        const idx = parsed.screwIndex != null ? parsed.screwIndex : activeMountScrewIndex();
        callbacks.selectMountTarget?.(idx, parsed.subRole ?? 'backing_faces');
      } else {
        callbacks.selectMountTarget?.(null, null);
      }
      const elasticId = activeRoleId?.startsWith('elastic:') && activeRoleId !== 'elastic:new'
        ? activeRoleId.slice(8)
        : null;
      const stopId = activeRoleId?.startsWith('rigid_stop:') && activeRoleId !== 'rigid_stop:new'
        ? activeRoleId.slice(11)
        : null;
      callbacks.selectElasticSupport?.(elasticId);
      callbacks.selectRigidStop?.(stopId);
      if (activeRoleId === 'points') {
        const chosen = ['X', 'Y', 'Z'].filter((a) => pointAxesState[a]);
        callbacks.setPointPickAxes?.(chosen);
      } else {
        callbacks.setPointPickAxes?.(null);
      }
    } finally {
      syncingTarget = false;
    }
  }

  function activatePickTarget(targetId, { openEditor = true, toggleOff = false } = {}) {
    if (toggleOff && activeRoleId === targetId && !selectedItem && !editorDismissed) {
      activeRoleId = null;
      selectedItem = null;
      syncActiveTargetToApp();
      render();
      syncOverlay();
      return;
    }
    activeRoleId = targetId;
    selectedItem = null;
    if (openEditor) editorDismissed = false;
    const parsed = parseMountTarget(targetId);
    if (parsed && parsed.kind !== 'new') {
      ui.expanded.add('mount');
      if (parsed.kind === 'backing') {
        ui.expanded.add('mount:backing_faces');
      } else if (parsed.screwIndex != null) {
        ui.expanded.add(`mount:screw:${parsed.screwIndex}`);
        if (parsed.subRole) ui.expanded.add(`mount:screw:${parsed.screwIndex}:${parsed.subRole}`);
      }
    } else if (targetId?.startsWith('rigid_stop:')) {
      ui.expanded.add('rigid_stops');
    } else if (targetId?.startsWith('elastic:')) {
      ui.expanded.add('elastic_group');
    }
    syncActiveTargetToApp();
    render();
    syncOverlay();
  }

  function sanitizeActiveTarget() {
    if (activeRoleId === 'mount:new' && currentPhysical?.screw_mount) {
      activeRoleId = 'mount:backing_faces';
      syncActiveTargetToApp();
      return;
    }
    const valid = validRoleIdSet();
    if (!activeRoleId || valid.has(activeRoleId)) return;
    const parsed = parseMountTarget(activeRoleId);
    if (parsed && currentPhysical?.screw_mount) {
      const screws = clampScrews(currentPhysical.screw_mount);
      if (screws.length) {
        const clampedIdx = Math.max(0, Math.min(parsed.screwIndex ?? 0, screws.length - 1));
        const fallback = parsed.subRole === 'backing_faces'
          ? 'mount:backing_faces'
          : `mount:screw:${clampedIdx}:${parsed.subRole || 'bore_faces'}`;
        if (valid.has(fallback)) {
          activeRoleId = fallback;
          syncActiveTargetToApp();
          return;
        }
      }
    }
    activeRoleId = null;
    selectedItem = null;
    syncActiveTargetToApp();
  }

  function faceLabel(faceId) {
    const face = currentModel?.faces?.find((f) => f.id === faceId);
    const body = face?.instance_id != null
      ? currentModel?.assembly?.instances?.find((i) => i.id === face.instance_id)?.name
      : null;
    const label = body ? partBaseName(body) : null;
    const area = Number.isFinite(face?.area_mm2) ? ` · ${formatArea(face.area_mm2)}` : '';
    return label ? `${label} · Face ${faceId}${area}` : `Face ${faceId}${area}`;
  }

  function computeOverlay() {
    if (!open || !currentModel || !currentPhysical) return null;
    const patches = [];
    const focusedFaces = new Set();

    const scopedIds = currentTaskState?.scopedBodyIds;
    if (scopedIds?.size && currentModel.assembly) {
      const scopedFaces = currentModel.faces
        .filter((f) => scopedIds.has(f.instance_id))
        .map((f) => f.id);
      if (scopedFaces.length) {
        patches.push({
          faceIds: scopedFaces,
          color: '#38bdf8',
          opacityFront: 0.24,
          opacityBack: 0.06,
          emphasized: false,
        });
      }
    }

    const focusRole = ui.solo ?? hoveredRoleId ?? (selectedItem ? selectedItem.role : activeRoleId);
    const hasFocus = Boolean(focusRole || hoveredFaceId != null || hoveredPointIndex != null || hoveredMatchFaces?.length);

    const emitFaceRole = (layerId, parentGroupId, faces, color) => {
      if (!faces.length) return;
      const visible = ui.solo
        ? (ui.solo === layerId || (parentGroupId && ui.solo === parentGroupId))
        : (!ui.hidden.has(layerId) && !(parentGroupId && ui.hidden.has(parentGroupId)));
      if (!visible) return;
      const regular = [];
      const emphasized = [];
      for (const id of faces) {
        const isHit =
          hoveredFaceId === id ||
          (selectedItem?.role === layerId && selectedItem.faceId === id) ||
          ui.solo === layerId ||
          (parentGroupId && ui.solo === parentGroupId) ||
          hoveredRoleId === layerId ||
          (parentGroupId && hoveredRoleId === parentGroupId) ||
          (!selectedItem && activeRoleId === layerId && !hoveredRoleId);
        if (isHit) {
          emphasized.push(id);
          focusedFaces.add(id);
        } else {
          regular.push(id);
        }
      }
      if (regular.length) {
        patches.push({
          faceIds: regular,
          color,
          opacityFront: hasFocus ? 0.36 : 0.88,
          opacityBack: hasFocus ? 0.04 : 0.22,
          emphasized: false,
        });
      }
      if (emphasized.length) {
        patches.push({
          faceIds: emphasized,
          color,
          opacityFront: 0.94,
          opacityBack: 0.38,
          emphasized: true,
        });
      }
    };

    emitFaceRole('fixed', null, currentPhysical.fixed_faces ?? [], SIMPLE_ROLES.fixed.color);
    emitFaceRole('pinned_hole', null, currentPhysical.pinned_hole_faces ?? [], SIMPLE_ROLES.pinned_hole.color);
    emitFaceRole('sliding_plane', null, currentPhysical.sliding_plane_faces ?? [], SIMPLE_ROLES.sliding_plane.color);

    for (const support of currentPhysical.elastic_supports ?? []) {
      emitFaceRole(`elastic:${support.id}`, 'elastic_group', support.faces ?? [], '#e879c8');
    }
    for (const stop of currentPhysical.rigid_stops ?? []) {
      emitFaceRole(`rigid_stop:${stop.id}`, 'rigid_stops', stop.faces ?? [], RIGID_WALL_COLOR);
    }

    const mount = currentPhysical.screw_mount;
    if (mount) {
      emitFaceRole('mount:backing_faces', 'mount', mount.backing_faces ?? [], clampRoles[0].color);
      const screws = clampScrews(mount);
      for (const subRole of clampRoles.slice(1)) {
        for (const [index, screw] of screws.entries()) {
          const screwLayerId = `mount:screw:${index}`;
          const subLayerId = `${screwLayerId}:${subRole.id}`;
          const visible = ui.solo
            ? (ui.solo === 'mount' || ui.solo === screwLayerId || ui.solo === subLayerId)
            : (!ui.hidden.has('mount') && !ui.hidden.has(screwLayerId) && !ui.hidden.has(subLayerId));
          if (!visible) continue;
          const faces = screw[subRole.id] ?? [];
          if (!faces.length) continue;
          const regular = [];
          const emphasized = [];
          for (const faceId of faces) {
            const isHit =
              hoveredFaceId === faceId ||
              (selectedItem?.role === subLayerId && selectedItem.faceId === faceId) ||
              ui.solo === 'mount' ||
              ui.solo === screwLayerId ||
              ui.solo === subLayerId ||
              hoveredRoleId === 'mount' ||
              hoveredRoleId === screwLayerId ||
              hoveredRoleId === subLayerId ||
              (!selectedItem && activeRoleId === subLayerId && !hoveredRoleId);
            if (isHit) {
              emphasized.push(faceId);
              focusedFaces.add(faceId);
            } else {
              regular.push(faceId);
            }
          }
          if (regular.length) {
            patches.push({
              faceIds: regular,
              color: subRole.color,
              opacityFront: hasFocus ? 0.4 : 0.88,
              opacityBack: hasFocus ? 0.06 : 0.22,
              emphasized: false,
            });
          }
          if (emphasized.length) {
            patches.push({
              faceIds: emphasized,
              color: subRole.color,
              opacityFront: 0.94,
              opacityBack: 0.38,
              emphasized: true,
            });
          }
        }
      }
    }

    if (hoveredMatchFaces?.length) {
      patches.push({
        faceIds: hoveredMatchFaces,
        color: '#38bdf8',
        opacityFront: 0.96,
        opacityBack: 0.42,
        emphasized: true,
      });
      for (const id of hoveredMatchFaces) focusedFaces.add(id);
    }

    const pointFaces = [];
    if (ui.solo === 'points') {
      for (const pt of currentPhysical.point_restraints ?? []) pointFaces.push(pt.face_id);
    } else if (!ui.solo && !ui.hidden.has('points')) {
      if (hoveredPointIndex != null) {
        const pt = currentPhysical.point_restraints?.[hoveredPointIndex];
        if (pt) pointFaces.push(pt.face_id);
      } else if (selectedItem?.role === 'points' && selectedItem.faceId != null) {
        pointFaces.push(selectedItem.faceId);
      } else if (hoveredRoleId === 'points' || (!selectedItem && activeRoleId === 'points')) {
        for (const pt of currentPhysical.point_restraints ?? []) pointFaces.push(pt.face_id);
      }
    }
    const uniquePointFaces = [...new Set(pointFaces.filter((id) => id != null))];
    if (uniquePointFaces.length) {
      patches.push({
        faceIds: uniquePointFaces,
        color: '#f59e0b',
        opacityFront: 0.94,
        opacityBack: 0.38,
        emphasized: true,
      });
      for (const id of uniquePointFaces) focusedFaces.add(id);
    }

    let ghostFaceIds = [];
    if ((ui.solo || ui.peek) && focusedFaces.size > 0 && currentModel.assembly) {
      const faceById = new Map(currentModel.faces.map((face) => [face.id, face]));
      const bodyIds = new Set();
      for (const id of focusedFaces) {
        const f = faceById.get(id);
        if (f?.instance_id != null) bodyIds.add(f.instance_id);
      }
      ghostFaceIds = currentModel.faces
        .filter((f) => !bodyIds.has(f.instance_id))
        .map((f) => f.id);
    }

    return {
      patches,
      primaryOutlines: null,
      ghostFaceIds,
      ghostOpacity: 0.16,
    };
  }

  function rigidWallViewState() {
    const activeId = activeRoleId?.startsWith('rigid_stop:') && activeRoleId !== 'rigid_stop:new'
      ? activeRoleId.slice(11)
      : null;
    const hoveredId = hoveredRoleId?.startsWith('rigid_stop:')
      ? hoveredRoleId.slice(11)
      : null;
    const groupHidden = ui.hidden.has('rigid_stops');
    const hiddenIds = new Set(
      groupHidden
        ? (currentPhysical?.rigid_stops ?? []).map((s) => s.id)
        : [...ui.hidden].filter((id) => id.startsWith('rigid_stop:')).map((id) => id.slice(11)),
    );
    const soloId = ui.solo
      ? (ui.solo === 'rigid_stops'
          ? null
          : ui.solo.startsWith('rigid_stop:')
            ? ui.solo.slice(11)
            : '__none__')
      : null;
    return { activeId, hoveredId, hiddenIds, soloId };
  }

  let pendingHoverOverlayFrame = 0;
  function flushSyncOverlay() {
    if (pendingHoverOverlayFrame) {
      cancelAnimationFrame(pendingHoverOverlayFrame);
      pendingHoverOverlayFrame = 0;
    }
    callbacks.setOverlay(computeOverlay());
    callbacks.syncRigidWalls?.(rigidWallViewState());
  }

  function syncOverlay() {
    flushSyncOverlay();
  }

  function scheduleHoverOverlay() {
    if (pendingHoverOverlayFrame) return;
    if (typeof requestAnimationFrame !== 'function') {
      flushSyncOverlay();
      return;
    }
    pendingHoverOverlayFrame = requestAnimationFrame(() => {
      pendingHoverOverlayFrame = 0;
      if (!open || !currentModel || !currentPhysical) return;
      callbacks.setOverlay(computeOverlay());
      callbacks.syncRigidWalls?.(rigidWallViewState());
    });
  }

  function renderHeader() {
    const mountFaceCount = currentPhysical?.screw_mount
      ? clampRoles.reduce((sum, { id }) => sum + clampRoleFaces(currentPhysical.screw_mount, id).length, 0)
      : 0;
    const total =
      roleFaces('fixed').length +
      roleFaces('pinned_hole').length +
      roleFaces('sliding_plane').length +
      mountFaceCount +
      (currentPhysical?.elastic_supports ?? []).reduce((sum, s) => sum + s.faces.length, 0) +
      (currentPhysical?.rigid_stops?.length ?? 0) +
      (currentPhysical?.point_restraints?.length ?? 0);
    const activeText = targetLabel(activeRoleId);
    const subtitle = activeText
      ? `Picking · ${activeText}`
      : `${formatCount(total)} assigned`;
    const scopedCount = currentTaskState?.scopedBodyIds?.size ?? 0;

    const head = el('div', { class: 'conn-win-head' }, [
      el('div', { class: 'conn-win-title-wrap' }, [
        el('div', { class: 'conn-win-title', text: 'Supports & constraints' }),
        el('div', { class: `conn-win-subtitle${activeText ? ' is-picking' : ''}`, text: subtitle }),
      ]),
      el('div', { class: 'conn-win-head-actions' }, [
        scopedCount
          ? el('button', {
              type: 'button',
              class: 'tool-btn conn-scope-badge',
              title: 'Face matching is scoped to these bodies. Click to clear the scope.',
              onclick: () => callbacks.clearScopedBodies?.(),
            }, [`Scope ${scopedCount}`, icon('x', { size: 12 })])
          : null,
        ui.solo
          ? el('button', {
              type: 'button',
              class: 'tool-btn conn-solo-badge',
              title: 'Exit solo isolation',
              onclick: () => {
                ui.solo = null;
                render();
                syncOverlay();
              },
            }, ['Solo', icon('x', { size: 12 })])
          : currentModel?.assembly
            ? el('button', {
                type: 'button',
                class: `tool-btn conn-foot-btn${ui.peek ? ' active' : ''}`,
                'aria-pressed': String(ui.peek),
                title: 'Ghost non-supporting bodies when inspecting a support',
                text: 'Peek',
                onclick: () => {
                  ui.peek = !ui.peek;
                  render();
                  syncOverlay();
                },
              })
            : null,
        el('button', {
          type: 'button',
          class: 'help-q',
          'data-glossary': 'support-types',
          'aria-label': 'Explain supports and constraints in the glossary',
          title: 'Explain supports and constraints in the glossary',
        }, [icon('circle-question-mark', { size: 13 })]),
        (() => {
          const overflowBtn = el('button', {
            type: 'button',
            class: 'tool-btn conn-icon-btn',
            title: 'Supports window menu',
            'aria-label': 'Supports window menu',
            'aria-expanded': 'false',
            popovertarget: 'supportsOverflowMenu',
          }, [icon('ellipsis-vertical', { size: 15 })]);
          ui.overflowBtn = overflowBtn;
          return overflowBtn;
        })(),
        el('button', {
          type: 'button',
          class: 'tool-btn conn-icon-btn',
          title: collapsed ? 'Expand Supports & constraints window' : 'Collapse Supports & constraints window',
          'aria-label': collapsed ? 'Expand Supports & constraints window' : 'Collapse Supports & constraints window',
          onclick: () => {
            collapsed = !collapsed;
            root.classList.toggle('collapsed', collapsed);
            render();
          },
        }, [icon(collapsed ? 'panel-right-open' : 'panel-right-close', { size: 15 })]),
      ]),
    ]);
    const overflowBtn = ui.overflowBtn;
    const menu = el('div', {
      id: 'supportsOverflowMenu',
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
        text: 'Show all overlays',
        onclick: () => {
          if (menu.matches(':popover-open')) menu.hidePopover();
          ui.hidden.clear();
          ui.solo = null;
          render();
          syncOverlay();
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

  /** Uniform top-level collapsible object-type group row (dense matrix rhythm). */
  function buildGroupRow({
    groupId,
    label,
    count,
    color,
    glossary,
    tooltip = '',
    isActive = false,
    hasActiveChild = false,
    disabled = false,
    onSelect,
    onClear = null,
  }) {
    const isExpanded = ui.expanded.has(groupId);
    const isSolo = ui.solo === groupId;
    const isVisible = ui.solo ? isSolo : !ui.hidden.has(groupId);
    const row = el('div', {
      class: `conn-row conn-group-row${isActive ? ' is-selected is-pick-active' : ''}${hasActiveChild ? ' has-selected-child' : ''}${disabled ? ' is-disabled' : ''}`,
      role: 'treeitem',
      tabindex: disabled ? '-1' : '0',
      title: tooltip,
      'aria-expanded': String(isExpanded),
      'aria-selected': String(isActive),
      dataset: { roleId: groupId },
    }, [
      el('button', {
        type: 'button',
        class: `conn-eye-btn${isVisible ? ' on' : ''}${isSolo ? ' solo' : ''}`,
        title: `Click: toggle ${label} · Alt + click: solo`,
        'aria-label': `Toggle ${label} visibility`,
        onclick: (event) => {
          event.stopPropagation();
          if (event.altKey) ui.solo = isSolo ? null : groupId;
          else {
            if (ui.solo) ui.solo = null;
            if (ui.hidden.has(groupId)) ui.hidden.delete(groupId);
            else ui.hidden.add(groupId);
          }
          render();
          syncOverlay();
        },
      }, [icon(isVisible ? 'eye' : 'eye-off', { size: 14 })]),
      el('button', {
        type: 'button',
        class: 'conn-twisty',
        title: isExpanded ? `Collapse ${label}` : `Expand ${label}`,
        'aria-label': isExpanded ? `Collapse ${label}` : `Expand ${label}`,
        onclick: (event) => {
          event.stopPropagation();
          if (isExpanded) ui.expanded.delete(groupId);
          else ui.expanded.add(groupId);
          renderBody();
        },
      }, [icon(isExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
      el('span', { class: 'conn-color-rail' }),
      el('div', { class: 'conn-row-main' }, [
        el('span', { class: 'conn-group-name', text: label }),
        el('span', { class: 'conn-row-meta', text: formatCount(count) }),
      ]),
      count > 0 && onClear
        ? el('button', {
            type: 'button',
            class: 'conn-inline-clear',
            text: 'Clear',
            title: `Clear all ${label.toLowerCase()} items`,
            'aria-label': `Clear ${label}`,
            onclick: (event) => {
              event.stopPropagation();
              onClear();
            },
          })
        : null,
      glossary
        ? el('button', {
            type: 'button',
            class: 'help-q conn-row-help',
            'data-glossary': glossary,
            title: `Explain ${label}`,
            'aria-label': `Explain ${label}`,
          }, [icon('circle-question-mark', { size: 12 })])
        : null,
    ]);
    row.style.setProperty('--row-color', color);
    if (!disabled) {
      row.addEventListener('click', (event) => {
        if (event.target.closest?.('[data-glossary]')) return;
        onSelect();
      });
      row.addEventListener('keydown', (event) => {
        if (event.target !== row) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (event.key === ' ') event.preventDefault();
        onSelect();
      });
    }
    row.addEventListener('mouseenter', () => {
      hoveredRoleId = groupId;
      scheduleHoverOverlay();
    });
    row.addEventListener('mouseleave', () => {
      if (hoveredRoleId === groupId) {
        hoveredRoleId = null;
        scheduleHoverOverlay();
      }
    });
    return row;
  }

  function appendSimpleFaceGroup(tree, role) {
    const faces = roleFaces(role.id);
    const isActive = activeRoleId === role.id && !selectedItem;
    const hasActiveChild = selectedItem?.role === role.id;
    tree.append(buildGroupRow({
      groupId: role.id,
      label: role.label,
      count: faces.length,
      color: role.color,
      glossary: role.glossary,
      tooltip: role.shortDesc,
      isActive,
      hasActiveChild,
      onSelect: () => activatePickTarget(role.id, { openEditor: true, toggleOff: true }),
      onClear: () => callbacks.clearSupportRole?.(role.id),
    }));
    if (!ui.expanded.has(role.id) || !faces.length) return;
    for (const faceId of faces) {
      const childSelected = selectedItem?.role === role.id && selectedItem.faceId === faceId;
      const childRow = el('div', {
        class: `conn-row conn-pair-row${childSelected ? ' is-selected' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        dataset: { roleId: role.id, faceId: String(faceId) },
      }, [
        el('span', { class: 'conn-eye-spacer' }),
        el('span', { class: 'conn-color-rail conn-color-rail-child' }),
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-pair-name', text: faceLabel(faceId) }),
        ]),
        el('button', {
          type: 'button',
          class: 'chip-del',
          title: `Remove face ${faceId}`,
          'aria-label': `Remove face ${faceId}`,
          onclick: (event) => {
            event.stopPropagation();
            callbacks.removeSupportFace?.(role.id, faceId);
          },
        }, [icon('x', { size: 12 })]),
      ]);
      childRow.style.setProperty('--row-color', role.color);
      childRow.addEventListener('click', () => {
        activeRoleId = role.id;
        selectedItem = { role: role.id, faceId };
        editorDismissed = false;
        syncActiveTargetToApp();
        render();
        syncOverlay();
      });
      childRow.addEventListener('mouseenter', () => { hoveredFaceId = faceId; scheduleHoverOverlay(); });
      childRow.addEventListener('mouseleave', () => {
        if (hoveredFaceId === faceId) { hoveredFaceId = null; scheduleHoverOverlay(); }
      });
      tree.append(childRow);
    }
  }

  function appendScrewMountGroup(tree, hasUnfastenedAssemblyContact) {
    const mount = currentPhysical?.screw_mount ?? null;
    const screws = clampScrews(mount);
    const backingFaces = mount?.backing_faces ?? [];
    const isActiveNew = activeRoleId === 'mount:new';
    const hasSelectedChild = Boolean(mount && (isMountRole(activeRoleId) || isMountRole(selectedItem?.role)));

    tree.append(buildGroupRow({
      groupId: 'mount',
      label: 'Screw mount',
      count: screws.length,
      color: '#f59e0b',
      glossary: 'screw-mount',
      tooltip: hasUnfastenedAssemblyContact
        ? 'Screw mount currently supports bonded or fastened assembly connections only.'
        : 'Clamp your part against a flat surface with tightening force and friction',
      isActive: isActiveNew,
      hasActiveChild: hasSelectedChild,
      disabled: hasUnfastenedAssemblyContact && !mount,
      onSelect: () => {
        if (!mount) {
          activatePickTarget('mount:new', { openEditor: true, toggleOff: true });
          return;
        }
        ui.expanded.add('mount');
        const nextTarget = !backingFaces.length
          ? 'mount:backing_faces'
          : `mount:screw:${activeMountScrewIndex()}:${activeMountPickField() === 'backing_faces' ? 'bore_faces' : activeMountPickField()}`;
        activatePickTarget(nextTarget, { openEditor: true });
      },
      onClear: mount ? () => {
        if (isMountRole(activeRoleId)) {
          activeRoleId = null;
          selectedItem = null;
          syncActiveTargetToApp();
        }
        callbacks.editScrewMount?.(null);
      } : null,
    }));

    if (!mount || !ui.expanded.has('mount')) return;

    if (currentModel?.assembly) {
      const body = clampBodyInfo(mount, currentModel);
      const summaryText = body?.name
        ? `Mounted body · ${partBaseName(body.name)}${body.backingAreaMm2 > 0 ? ` · ${formatArea(body.backingAreaMm2)}` : ''}`
        : 'Pick a backing surface face to choose the mounted body.';
      tree.append(el('div', { class: 'conn-row conn-pair-row conn-dismissed-row' }, [
        el('span', { class: 'conn-eye-spacer' }),
        el('span', { class: 'hint', text: summaryText }),
      ]));
    }

    const appendMountFaceChildren = (layerId, region, faces, screwIndex, indentPx) => {
      if (!faces.length) {
        tree.append(el('div', {
          class: 'conn-row conn-pair-row conn-dismissed-row',
          style: `padding-left: ${indentPx}px;`,
        }, [
          el('span', { class: 'conn-eye-spacer' }),
          el('span', { class: 'hint', text: MOUNT_HINTS[region.id] }),
        ]));
        return;
      }
      for (const faceId of faces) {
        const childSelected = selectedItem?.role === layerId && selectedItem.faceId === faceId;
        const childRow = el('div', {
          class: `conn-row conn-pair-row${childSelected ? ' is-selected' : ''}`,
          role: 'treeitem',
          tabindex: '0',
          style: `padding-left: ${indentPx}px;`,
          dataset: { roleId: layerId, faceId: String(faceId) },
        }, [
          el('span', { class: 'conn-eye-spacer' }),
          el('span', { class: 'conn-color-rail conn-color-rail-child' }),
          el('div', { class: 'conn-row-main' }, [
            el('span', { class: 'conn-pair-name', text: faceLabel(faceId) }),
          ]),
          el('button', {
            type: 'button',
            class: 'chip-del',
            title: `Remove face ${faceId}`,
            'aria-label': `Remove face ${faceId}`,
            onclick: (event) => {
              event.stopPropagation();
              const idx = screwIndex ?? activeMountScrewIndex();
              const target = activeClampScrew(mount, idx);
              if (target) callbacks.editScrewMount?.({ ...target, [region.id]: faces.filter((id) => id !== faceId) }, idx);
            },
          }, [icon('x', { size: 12 })]),
        ]);
        childRow.style.setProperty('--row-color', region.color);
        childRow.addEventListener('click', () => {
          activeRoleId = layerId;
          selectedItem = { role: layerId, faceId };
          editorDismissed = false;
          syncActiveTargetToApp();
          render();
          syncOverlay();
        });
        childRow.addEventListener('mouseenter', () => { hoveredFaceId = faceId; scheduleHoverOverlay(); });
        childRow.addEventListener('mouseleave', () => {
          if (hoveredFaceId === faceId) { hoveredFaceId = null; scheduleHoverOverlay(); }
        });
        tree.append(childRow);
      }
    };

    // Backing surface row
    const backingRegion = clampRoles[0];
    const backingLayerId = 'mount:backing_faces';
    const backingExpanded = ui.expanded.has(backingLayerId);
    const backingSelected = activeRoleId === backingLayerId && !selectedItem;
    const backingSolo = ui.solo === backingLayerId;
    const backingVisible = ui.solo
      ? (backingSolo || ui.solo === 'mount')
      : (!ui.hidden.has('mount') && !ui.hidden.has(backingLayerId));
    const backingRow = el('div', {
      class: `conn-row conn-pair-row${backingSelected ? ' is-selected is-pick-active' : ''}`,
      role: 'treeitem',
      tabindex: '0',
      style: 'padding-left: 12px;',
      'aria-expanded': String(backingExpanded),
      'aria-selected': String(backingSelected),
      dataset: { roleId: backingLayerId },
    }, [
      el('button', {
        type: 'button',
        class: `conn-eye-btn${backingVisible ? ' on' : ''}${backingSolo ? ' solo' : ''}`,
        title: 'Click: toggle Backing surface · Alt + click: solo',
        'aria-label': 'Toggle Backing surface visibility',
        onclick: (event) => {
          event.stopPropagation();
          if (event.altKey) ui.solo = backingSolo ? null : backingLayerId;
          else {
            if (ui.solo) ui.solo = null;
            if (ui.hidden.has(backingLayerId)) ui.hidden.delete(backingLayerId);
            else ui.hidden.add(backingLayerId);
          }
          render();
          syncOverlay();
        },
      }, [icon(backingVisible ? 'eye' : 'eye-off', { size: 13 })]),
      el('button', {
        type: 'button',
        class: 'conn-twisty',
        title: backingExpanded ? 'Collapse Backing surface' : 'Expand Backing surface',
        'aria-label': backingExpanded ? 'Collapse Backing surface' : 'Expand Backing surface',
        onclick: (event) => {
          event.stopPropagation();
          if (backingExpanded) ui.expanded.delete(backingLayerId);
          else ui.expanded.add(backingLayerId);
          renderBody();
        },
      }, [icon(backingExpanded ? 'chevron-down' : 'chevron-right', { size: 12 })]),
      el('span', { class: 'conn-color-rail conn-color-rail-child' }),
      el('div', { class: 'conn-row-main' }, [
        el('span', { class: 'conn-pair-name', text: backingRegion.label }),
        el('span', { class: `conn-row-meta${!backingFaces.length ? ' is-unreviewed' : ''}`, text: formatCount(backingFaces.length) }),
      ]),
      backingFaces.length
        ? el('button', {
            type: 'button',
            class: 'conn-inline-clear',
            text: 'Clear',
            title: 'Clear backing surface faces',
            'aria-label': 'Clear backing surface faces',
            onclick: (event) => {
              event.stopPropagation();
              const idx = activeMountScrewIndex();
              const target = activeClampScrew(mount, idx);
              if (target) callbacks.editScrewMount?.({ ...target, backing_faces: [] }, idx);
            },
          })
        : null,
    ]);
    backingRow.style.setProperty('--row-color', backingRegion.color);
    backingRow.addEventListener('click', () => activatePickTarget(backingLayerId, { openEditor: true }));
    backingRow.addEventListener('mouseenter', () => { hoveredRoleId = backingLayerId; scheduleHoverOverlay(); });
    backingRow.addEventListener('mouseleave', () => {
      if (hoveredRoleId === backingLayerId) { hoveredRoleId = null; scheduleHoverOverlay(); }
    });
    tree.append(backingRow);
    if (backingExpanded) appendMountFaceChildren(backingLayerId, backingRegion, backingFaces, null, 28);

    // Individual screws
    const activeScrewIdx = activeMountScrewIndex();
    for (const [index, screw] of screws.entries()) {
      const screwLayerId = `mount:screw:${index}`;
      const isActiveScrew = isMountRole(activeRoleId) && index === activeScrewIdx;
      const screwExpanded = ui.expanded.has(screwLayerId);
      const screwSolo = ui.solo === screwLayerId;
      const screwVisible = ui.solo
        ? (screwSolo || ui.solo === 'mount' || ui.solo.startsWith(`${screwLayerId}:`))
        : (!ui.hidden.has('mount') && !ui.hidden.has(screwLayerId));
      const boreCount = screw.bore_faces?.length ?? 0;
      const seatCount = screw.seat_faces?.length ?? 0;
      const complete = Boolean(boreCount && seatCount && screw.force_n > 0);
      const famShort = screw.family === 'inch' ? (screw.nominal_size || 'Inch') : (screw.nominal_size || 'Metric');
      const screwMeta = [
        famShort,
        screw.force_n > 0 ? `${formatNumber(screw.force_n)} N` : 'Set force',
      ].join(' · ');

      const screwRow = el('div', {
        class: `conn-row conn-pair-row${isActiveScrew ? ' has-selected-child' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        style: 'padding-left: 12px;',
        'aria-expanded': String(screwExpanded),
        dataset: { roleId: screwLayerId, screwIndex: String(index) },
      }, [
        el('button', {
          type: 'button',
          class: `conn-eye-btn${screwVisible ? ' on' : ''}${screwSolo ? ' solo' : ''}`,
          title: `Click: toggle Screw ${index + 1} · Alt + click: solo`,
          'aria-label': `Toggle Screw ${index + 1} visibility`,
          onclick: (event) => {
            event.stopPropagation();
            if (event.altKey) ui.solo = screwSolo ? null : screwLayerId;
            else {
              if (ui.solo) ui.solo = null;
              if (ui.hidden.has(screwLayerId)) ui.hidden.delete(screwLayerId);
              else ui.hidden.add(screwLayerId);
            }
            render();
            syncOverlay();
          },
        }, [icon(screwVisible ? 'eye' : 'eye-off', { size: 13 })]),
        el('button', {
          type: 'button',
          class: 'conn-twisty',
          title: screwExpanded ? `Collapse Screw ${index + 1}` : `Expand Screw ${index + 1}`,
          'aria-label': screwExpanded ? `Collapse Screw ${index + 1}` : `Expand Screw ${index + 1}`,
          onclick: (event) => {
            event.stopPropagation();
            if (screwExpanded) ui.expanded.delete(screwLayerId);
            else ui.expanded.add(screwLayerId);
            renderBody();
          },
        }, [icon(screwExpanded ? 'chevron-down' : 'chevron-right', { size: 12 })]),
        el('span', { class: 'conn-color-rail conn-color-rail-child' }),
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-pair-name', text: `Screw ${index + 1}` }),
          el('span', { class: `conn-row-meta${complete ? '' : ' is-unreviewed'}`, text: screwMeta }),
        ]),
        ...(screws.length > 1 ? [el('button', {
          type: 'button',
          class: 'chip-del',
          title: `Remove Screw ${index + 1}`,
          'aria-label': `Remove Screw ${index + 1}`,
          onclick: (event) => {
            event.stopPropagation();
            callbacks.removeMountScrew?.(index);
          },
        }, [icon('x', { size: 12 })])] : []),
      ]);
      screwRow.style.setProperty('--row-color', isActiveScrew ? '#f59e0b' : '#a78bfa');
      screwRow.addEventListener('click', () => {
        ui.expanded.add(screwLayerId);
        const nextSub = !boreCount ? 'bore_faces' : (!seatCount ? 'seat_faces' : 'bore_faces');
        activatePickTarget(`${screwLayerId}:${nextSub}`, { openEditor: true });
      });
      screwRow.addEventListener('mouseenter', () => { hoveredRoleId = screwLayerId; scheduleHoverOverlay(); });
      screwRow.addEventListener('mouseleave', () => {
        if (hoveredRoleId === screwLayerId) { hoveredRoleId = null; scheduleHoverOverlay(); }
      });
      tree.append(screwRow);

      if (screwExpanded) {
        for (const region of clampRoles.slice(1)) {
          const subLayerId = `${screwLayerId}:${region.id}`;
          const faces = screw[region.id] ?? [];
          const subExpanded = ui.expanded.has(subLayerId);
          const subSelected = activeRoleId === subLayerId && !selectedItem;
          const subSolo = ui.solo === subLayerId;
          const subVisible = ui.solo
            ? (subSolo || ui.solo === screwLayerId || ui.solo === 'mount')
            : (!ui.hidden.has('mount') && !ui.hidden.has(screwLayerId) && !ui.hidden.has(subLayerId));

          const subRow = el('div', {
            class: `conn-row conn-pair-row${subSelected ? ' is-selected is-pick-active' : ''}`,
            role: 'treeitem',
            tabindex: '0',
            style: 'padding-left: 24px;',
            'aria-expanded': String(subExpanded),
            'aria-selected': String(subSelected),
            dataset: { roleId: subLayerId },
          }, [
            el('button', {
              type: 'button',
              class: `conn-eye-btn${subVisible ? ' on' : ''}${subSolo ? ' solo' : ''}`,
              title: `Click: toggle ${region.label} · Alt + click: solo`,
              'aria-label': `Toggle Screw ${index + 1} ${region.label} visibility`,
              onclick: (event) => {
                event.stopPropagation();
                if (event.altKey) ui.solo = subSolo ? null : subLayerId;
                else {
                  if (ui.solo) ui.solo = null;
                  if (ui.hidden.has(subLayerId)) ui.hidden.delete(subLayerId);
                  else ui.hidden.add(subLayerId);
                }
                render();
                syncOverlay();
              },
            }, [icon(subVisible ? 'eye' : 'eye-off', { size: 12 })]),
            el('button', {
              type: 'button',
              class: 'conn-twisty',
              title: subExpanded ? `Collapse ${region.label}` : `Expand ${region.label}`,
              'aria-label': subExpanded ? `Collapse ${region.label}` : `Expand ${region.label}`,
              onclick: (event) => {
                event.stopPropagation();
                if (subExpanded) ui.expanded.delete(subLayerId);
                else ui.expanded.add(subLayerId);
                renderBody();
              },
            }, [icon(subExpanded ? 'chevron-down' : 'chevron-right', { size: 12 })]),
            el('span', { class: 'conn-color-rail conn-color-rail-child' }),
            el('div', { class: 'conn-row-main' }, [
              el('span', { class: 'conn-pair-name', text: region.label }),
              el('span', { class: `conn-row-meta${!faces.length ? ' is-unreviewed' : ''}`, text: formatCount(faces.length) }),
            ]),
            faces.length
              ? el('button', {
                  type: 'button',
                  class: 'conn-inline-clear',
                  text: 'Clear',
                  title: `Clear Screw ${index + 1} ${region.label.toLowerCase()}`,
                  'aria-label': `Clear Screw ${index + 1} ${region.label.toLowerCase()}`,
                  onclick: (event) => {
                    event.stopPropagation();
                    const target = activeClampScrew(mount, index);
                    if (target) callbacks.editScrewMount?.({ ...target, [region.id]: [] }, index);
                  },
                })
              : null,
          ]);
          subRow.style.setProperty('--row-color', region.color);
          subRow.addEventListener('click', () => activatePickTarget(subLayerId, { openEditor: true }));
          subRow.addEventListener('mouseenter', () => { hoveredRoleId = subLayerId; scheduleHoverOverlay(); });
          subRow.addEventListener('mouseleave', () => {
            if (hoveredRoleId === subLayerId) { hoveredRoleId = null; scheduleHoverOverlay(); }
          });
          tree.append(subRow);
          if (subExpanded) appendMountFaceChildren(subLayerId, region, faces, index, 40);
        }
      }
    }
  }

  function appendCompliantGroup(tree) {
    const supports = currentPhysical?.elastic_supports ?? [];
    const isActiveNew = activeRoleId === 'elastic:new';
    const hasSelectedChild = Boolean(activeRoleId?.startsWith('elastic:') && !isActiveNew);

    tree.append(buildGroupRow({
      groupId: 'elastic_group',
      label: 'Compliant support',
      count: supports.length,
      color: '#e879c8',
      glossary: 'elastic-support',
      tooltip: 'Springy hold like a hand grip, foam pad, or rubber mount',
      isActive: isActiveNew,
      hasActiveChild: hasSelectedChild,
      onSelect: () => activatePickTarget('elastic:new', { openEditor: true, toggleOff: true }),
      onClear: supports.length ? () => {
        if (activeRoleId?.startsWith('elastic:')) {
          activeRoleId = null;
          selectedItem = null;
          syncActiveTargetToApp();
        }
        callbacks.clearElasticSupports?.();
      } : null,
    }));

    if (!ui.expanded.has('elastic_group') || !supports.length) return;
    for (const support of supports) {
      const layerId = `elastic:${support.id}`;
      const isSelected = activeRoleId === layerId;
      const isSolo = ui.solo === layerId;
      const isVisible = ui.solo
        ? (isSolo || ui.solo === 'elastic_group')
        : (!ui.hidden.has('elastic_group') && !ui.hidden.has(layerId));
      const count = support.faces?.length ?? 0;
      const memberRow = el('div', {
        class: `conn-row conn-pair-row${isSelected ? ' is-selected is-pick-active' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        style: 'padding-left: 12px;',
        'aria-selected': String(isSelected),
        dataset: { roleId: layerId },
      }, [
        el('button', {
          type: 'button',
          class: `conn-eye-btn${isVisible ? ' on' : ''}${isSolo ? ' solo' : ''}`,
          title: `Click: toggle ${support.id} · Alt + click: solo`,
          'aria-label': `Toggle ${support.id} visibility`,
          onclick: (event) => {
            event.stopPropagation();
            if (event.altKey) ui.solo = isSolo ? null : layerId;
            else {
              if (ui.solo) ui.solo = null;
              if (ui.hidden.has(layerId)) ui.hidden.delete(layerId);
              else ui.hidden.add(layerId);
            }
            render();
            syncOverlay();
          },
        }, [icon(isVisible ? 'eye' : 'eye-off', { size: 13 })]),
        el('span', { class: 'conn-color-rail conn-color-rail-child' }),
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-pair-name', text: `${support.id} · ${elasticLabel(support)}` }),
          el('span', { class: `conn-row-meta${count ? '' : ' is-unreviewed'}`, text: `${formatCount(count)} ${count === 1 ? 'face' : 'faces'}` }),
        ]),
        el('button', {
          type: 'button',
          class: 'chip-del',
          title: `Remove ${support.id}`,
          'aria-label': `Remove compliant support ${support.id}`,
          onclick: (event) => {
            event.stopPropagation();
            if (activeRoleId === layerId) {
              activeRoleId = null;
              selectedItem = null;
              syncActiveTargetToApp();
            }
            callbacks.removeElasticSupport?.(support.id);
          },
        }, [icon('x', { size: 12 })]),
      ]);
      memberRow.style.setProperty('--row-color', '#e879c8');
      memberRow.addEventListener('click', () => activatePickTarget(layerId, { openEditor: true }));
      memberRow.addEventListener('mouseenter', () => { hoveredRoleId = layerId; scheduleHoverOverlay(); });
      memberRow.addEventListener('mouseleave', () => {
        if (hoveredRoleId === layerId) { hoveredRoleId = null; scheduleHoverOverlay(); }
      });
      tree.append(memberRow);
    }
  }

  function appendRigidStopGroup(tree) {
    const stops = currentPhysical?.rigid_stops ?? [];
    const isActiveNew = activeRoleId === 'rigid_stop:new';
    const hasSelectedChild = Boolean(activeRoleId?.startsWith('rigid_stop:') && !isActiveNew);

    tree.append(buildGroupRow({
      groupId: 'rigid_stops',
      label: 'Rigid stop',
      count: stops.length,
      color: RIGID_WALL_COLOR,
      glossary: 'rigid-stop',
      tooltip: 'Stationary one-way barrier attached to a face (with optional clearance gap)',
      isActive: isActiveNew,
      hasActiveChild: hasSelectedChild,
      onSelect: () => activatePickTarget('rigid_stop:new', { openEditor: true, toggleOff: true }),
      onClear: stops.length ? () => {
        if (activeRoleId?.startsWith('rigid_stop:')) {
          activeRoleId = null;
          selectedItem = null;
          syncActiveTargetToApp();
        }
        callbacks.clearRigidStops?.();
      } : null,
    }));

    if (!ui.expanded.has('rigid_stops') || !stops.length) return;
    for (const stop of stops) {
      const layerId = `rigid_stop:${stop.id}`;
      const isSelected = activeRoleId === layerId;
      const isSolo = ui.solo === layerId;
      const isVisible = ui.solo
        ? (isSolo || ui.solo === 'rigid_stops')
        : (!ui.hidden.has('rigid_stops') && !ui.hidden.has(layerId));
      const hasFaces = Boolean(stop.faces?.length);

      const memberRow = el('div', {
        class: `conn-row conn-pair-row${isSelected ? ' is-selected is-pick-active' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        style: 'padding-left: 12px;',
        'aria-selected': String(isSelected),
        dataset: { roleId: layerId },
      }, [
        el('button', {
          type: 'button',
          class: `conn-eye-btn${isVisible ? ' on' : ''}${isSolo ? ' solo' : ''}`,
          title: `Click: toggle ${stopPrimaryTitle(stop)} · Alt + click: solo`,
          'aria-label': `Toggle ${stopPrimaryTitle(stop)} visibility`,
          onclick: (event) => {
            event.stopPropagation();
            if (event.altKey) ui.solo = isSolo ? null : layerId;
            else {
              if (ui.solo) ui.solo = null;
              if (ui.hidden.has(layerId)) ui.hidden.delete(layerId);
              else ui.hidden.add(layerId);
            }
            render();
            syncOverlay();
          },
        }, [icon(isVisible ? 'eye' : 'eye-off', { size: 13 })]),
        el('span', { class: 'conn-color-rail conn-color-rail-child' }),
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-pair-name', text: stopPrimaryTitle(stop) }),
          el('span', { class: `conn-row-meta${hasFaces ? '' : ' is-unreviewed'}`, text: stopCompactMeta(stop) }),
        ]),
        el('button', {
          type: 'button',
          class: 'chip-del',
          title: `Remove ${stopPrimaryTitle(stop)}`,
          'aria-label': `Remove rigid stop ${stopPrimaryTitle(stop)}`,
          onclick: (event) => {
            event.stopPropagation();
            if (activeRoleId === layerId) {
              activeRoleId = null;
              selectedItem = null;
              syncActiveTargetToApp();
            }
            callbacks.removeRigidStop?.(stop.id);
          },
        }, [icon('x', { size: 12 })]),
      ]);
      memberRow.style.setProperty('--row-color', RIGID_WALL_COLOR);
      memberRow.addEventListener('click', () => activatePickTarget(layerId, { openEditor: true }));
      memberRow.addEventListener('mouseenter', () => { hoveredRoleId = layerId; scheduleHoverOverlay(); });
      memberRow.addEventListener('mouseleave', () => {
        if (hoveredRoleId === layerId) { hoveredRoleId = null; scheduleHoverOverlay(); }
      });
      tree.append(memberRow);
    }
  }

  function appendPointRestraintGroup(tree) {
    const role = SIMPLE_ROLES.points;
    const points = currentPhysical?.point_restraints ?? [];
    const isActive = activeRoleId === 'points' && !selectedItem;
    const hasActiveChild = selectedItem?.role === 'points';

    tree.append(buildGroupRow({
      groupId: 'points',
      label: role.label,
      count: points.length,
      color: role.color,
      glossary: role.glossary,
      tooltip: role.shortDesc,
      isActive,
      hasActiveChild,
      onSelect: () => activatePickTarget('points', { openEditor: true, toggleOff: true }),
      onClear: () => callbacks.clearPointRestraints?.(),
    }));

    if (!ui.expanded.has('points') || !points.length) return;
    points.forEach((pt, index) => {
      const childSelected = selectedItem?.role === 'points' && selectedItem.pointIndex === index;
      const childRow = el('div', {
        class: `conn-row conn-pair-row${childSelected ? ' is-selected' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        dataset: { roleId: 'points', pointIndex: String(index) },
      }, [
        el('span', { class: 'conn-eye-spacer' }),
        el('span', { class: 'conn-color-rail conn-color-rail-child' }),
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-pair-name', text: `Point ${index + 1} · Face ${pt.face_id}` }),
          el('span', { class: 'conn-row-meta', text: pt.axes.join('+') }),
        ]),
        el('button', {
          type: 'button',
          class: 'chip-del',
          title: 'Remove point restraint',
          'aria-label': `Remove point restraint ${index + 1}`,
          onclick: (event) => {
            event.stopPropagation();
            callbacks.removePointRestraint?.(index);
          },
        }, [icon('x', { size: 12 })]),
      ]);
      childRow.style.setProperty('--row-color', role.color);
      childRow.addEventListener('click', () => {
        activeRoleId = 'points';
        selectedItem = { role: 'points', pointIndex: index, faceId: pt.face_id };
        editorDismissed = false;
        syncActiveTargetToApp();
        render();
        syncOverlay();
      });
      childRow.addEventListener('mouseenter', () => {
        hoveredPointIndex = index;
        hoveredFaceId = pt.face_id;
        syncOverlay();
      });
      childRow.addEventListener('mouseleave', () => {
        if (hoveredPointIndex === index) {
          hoveredPointIndex = null;
          hoveredFaceId = null;
          syncOverlay();
        }
      });
      tree.append(childRow);
    });
  }

  function renderUnifiedTree() {
    const tree = el('div', { class: 'conn-tree', role: 'tree', 'aria-label': 'Supports and constraints' });

    const hasUnfastenedAssemblyContact = Boolean(
      currentModel?.assembly && currentPhysical?.connections?.some((pair) => {
        if (pair.behavior !== 'contact') return false;
        const hasThreaded = Array.isArray(pair.fasteners) && pair.fasteners.some(
          (f) => (f?.receiver_role ?? 'threaded_hole') === 'threaded_hole',
        );
        return !hasThreaded || (pair.parameters?.fit?.gap_mm ?? 0) < 0;
      }),
    );

    tree.append(el('div', { class: 'conn-section-head' }, [
      el('span', { class: 'conn-section-title', text: 'Supports' }),
      el('span', { class: 'conn-section-sub', text: 'What holds your part in place?' }),
    ]));
    appendSimpleFaceGroup(tree, SIMPLE_ROLES.fixed);
    appendSimpleFaceGroup(tree, SIMPLE_ROLES.pinned_hole);
    appendScrewMountGroup(tree, hasUnfastenedAssemblyContact);
    appendCompliantGroup(tree);

    tree.append(el('div', { class: 'conn-section-head conn-section-head-spaced' }, [
      el('span', { class: 'conn-section-title', text: 'Constraints' }),
      el('span', { class: 'conn-section-sub', text: 'What guides or limits movement?' }),
    ]));
    appendSimpleFaceGroup(tree, SIMPLE_ROLES.sliding_plane);
    appendRigidStopGroup(tree);
    appendPointRestraintGroup(tree);

    return tree;
  }

  function projectMountScrews2d(hardware) {
    if (!hardware?.origin_mm || !hardware?.x || !hardware?.y || !currentModel?.faces) return [];
    const faceMap = new Map(currentModel.faces.map((f) => [f.id, f]));
    const orientation = currentPhysical?.part_orientation;
    const toStudy = (p) => (
      orientation
        ? orientedPoint(orientation.rotation, orientation.source_center_mm, p, orientationStudyOffset(orientation))
        : p
    );
    const o = hardware.origin_mm;
    const xAxis = hardware.x;
    const yAxis = hardware.y;
    return clampScrews(currentPhysical?.screw_mount).map((screw, index) => {
      const ids = screw.bore_faces?.length ? screw.bore_faces : (screw.seat_faces ?? []);
      const centers = ids.map((id) => faceMap.get(id)?.center).filter((c) => Array.isArray(c) && c.length === 3);
      if (!centers.length) return null;
      const avg = [0, 1, 2].map((k) => centers.reduce((s, c) => s + c[k], 0) / centers.length);
      const study = toStudy(avg);
      const rel = [study[0] - o[0], study[1] - o[1], study[2] - o[2]];
      return {
        u: rel[0] * xAxis[0] + rel[1] * xAxis[1] + rel[2] * xAxis[2],
        v: rel[0] * yAxis[0] + rel[1] * yAxis[1] + rel[2] * yAxis[2],
        index,
        complete: Boolean(screw.bore_faces?.length && screw.seat_faces?.length && screw.force_n > 0),
        diameterMm: hardware.head_diameter_mm ?? 4,
      };
    }).filter(Boolean);
  }

  function mountExcludeFaces(selectedIdx) {
    const screws = clampScrews(currentPhysical?.screw_mount);
    const otherScrewFaces = screws.flatMap((screw, idx) =>
      idx === selectedIdx ? [] : [...(screw.bore_faces ?? []), ...(screw.seat_faces ?? [])],
    );
    const otherSupportFaces = [
      ...(currentPhysical?.fixed_faces ?? []),
      ...(currentPhysical?.pinned_hole_faces ?? []),
      ...(currentPhysical?.sliding_plane_faces ?? []),
      ...(currentPhysical?.elastic_supports ?? []).flatMap((s) => s.faces ?? []),
      ...(currentPhysical?.rigid_stops ?? []).flatMap((s) => s.faces ?? []),
    ];
    const loadFaces = [
      ...(currentPhysical?.load_faces ?? []),
      ...(currentPhysical?.additional_loads ?? []).flatMap((entry) => entry.faces ?? []),
    ];
    const connFaces = (currentPhysical?.connections ?? []).flatMap((pair) => [
      pair.primaryFaceRef?.face_id,
      pair.secondaryFaceRef?.face_id,
    ]).filter((id) => Number.isInteger(id));
    return [...new Set([...otherScrewFaces, ...otherSupportFaces, ...loadFaces, ...connFaces])].sort((a, b) => a - b);
  }

  function renderMountInspector() {
    const inspector = el('div', { class: 'conn-inspector' });
    const mount = currentPhysical.screw_mount;
    if (!mount) {
      inspector.append(
        el('p', {
          class: 'hint conn-physics-note',
          text: 'Clamps your part against a flat surface with tightening force and friction, useful when sliding, lift-off, or crush under the head matters.',
        }),
        el('p', {
          class: 'hint',
          text: 'Step 1: Left-click a flat backing surface on your part in 3D to start configuring the screw mount (defaults to Metric; you can switch to Inch anytime).',
        }),
        el('div', { class: 'conn-insp-actions' }, [
          el('button', {
            type: 'button',
            class: 'tool-btn',
            text: 'Start with Inch hardware',
            onclick: () => {
              const created = newScrewMount('inch');
              ui.expanded.add('mount');
              ui.expanded.add('mount:backing_faces');
              ui.expanded.add('mount:screw:0');
              activeRoleId = 'mount:backing_faces';
              callbacks.createScrewMount?.(created);
              syncActiveTargetToApp();
            },
          }),
        ]),
      );
      return inspector;
    }

    const selectedIdx = activeMountScrewIndex();
    const activeScrew = selectedMountScrew();
    const body = currentModel?.assembly ? clampBodyInfo(mount, currentModel) : null;

    const previewRoot = el('div', { class: 'clamp-preview-card', 'aria-live': 'polite' });
    const hasAllThree = Boolean(
      activeScrew &&
      activeScrew.backing_faces?.length &&
      activeScrew.bore_faces?.length &&
      activeScrew.seat_faces?.length,
    );
    if (hasAllThree) {
      const { force_n, friction, friction_basis, ...geometry } = activeScrew;
      const excludeFaces = mountExcludeFaces(selectedIdx);
      const key = JSON.stringify([currentModel.id, currentPhysical.part_orientation, selectedIdx, geometry, excludeFaces]);
      if (mountPreview?.key !== key) {
        const request = { key };
        mountPreview = request;
        callbacks.previewScrewMount?.(mount, selectedIdx, excludeFaces).then(
          (hardware) => { request.hardware = hardware; },
          (error) => { request.error = error.message; },
        ).finally(() => { if (mountPreview === request && open) renderEditor(); });
      }
      const { hardware, error } = mountPreview;
      if (hardware) {
        const matches = Array.isArray(hardware.matching_screws) ? hardware.matching_screws : [];
        const candidates2d = matches.map((m) => ({
          u: m.u,
          v: m.v,
          diameterMm: hardware.head_diameter_mm ?? 4,
        }));
        const fpSvg = clampFootprintSvg(
          hardware.backing_footprint,
          projectMountScrews2d(hardware),
          selectedIdx,
          candidates2d,
          { x: hardware.x, y: hardware.y, up: currentPhysical.study_up },
        );
        const openings = hardware.backing_footprint?.opening_count ?? 0;
        const fpCaption = hardware.backing_footprint
          ? `Backing footprint · ${formatNumber(hardware.backing_footprint.area_mm2, 1)} mm²${openings ? ` · ${openings} ${openings === 1 ? 'opening' : 'openings'}` : ''}`
          : null;
        const seatHint = clampSeatHint(hardware);
        previewRoot.append(
          el('strong', { text: clampHardwareText(hardware) }),
          ...(seatHint ? [el('span', { class: 'conn-fastener-status warn', text: seatHint })] : []),
          clampSection(hardware),
          ...(fpSvg ? [el('p', { class: 'hint', text: fpCaption }), fpSvg] : []),
        );
        if (matches.length) {
          const matchFaceIds = matches.flatMap((m) => [...(m.bore_faces ?? []), ...(m.seat_faces ?? [])]);
          const addMatchesBtn = el('button', {
            type: 'button',
            class: 'tool-btn setup-confirm',
            text: `Add ${formatCount(matches.length)} matching ${matches.length === 1 ? 'screw' : 'screws'}`,
            title: `Add ${matches.length} matching hole${matches.length === 1 ? '' : 's'} using Screw ${selectedIdx + 1}'s hardware and clamp force`,
            onclick: () => {
              hoveredMatchFaces = null;
              callbacks.addMatchingMountScrews?.(matches);
            },
          });
          addMatchesBtn.addEventListener('mouseenter', () => { hoveredMatchFaces = matchFaceIds; scheduleHoverOverlay(); });
          addMatchesBtn.addEventListener('mouseleave', () => {
            if (hoveredMatchFaces) { hoveredMatchFaces = null; scheduleHoverOverlay(); }
          });
          previewRoot.append(
            el('div', { class: 'conn-insp-actions' }, [
              el('span', { class: 'hint', text: `${formatCount(matches.length)} matching ${matches.length === 1 ? 'hole' : 'holes'} found` }),
              addMatchesBtn,
            ]),
          );
        }
        const allScrews = clampScrews(mount);
        const allScrewsCount = allScrews.length;
        if (allScrewsCount > 1) {
          const others = allScrews.filter((_, i) => i !== selectedIdx);
          const missingForce = others.filter((s) => !(s.force_n > 0)).length;
          const differCount = others.filter((s) =>
            (s.force_n ?? null) !== (activeScrew.force_n ?? null) ||
            (s.family ?? null) !== (activeScrew.family ?? null) ||
            (s.nominal_size ?? null) !== (activeScrew.nominal_size ?? null) ||
            (s.friction ?? null) !== (activeScrew.friction ?? null) ||
            (s.shank_mm ?? null) !== (activeScrew.shank_mm ?? null) ||
            (s.head_mm ?? null) !== (activeScrew.head_mm ?? null) ||
            (s.angle_deg ?? null) !== (activeScrew.angle_deg ?? null) ||
            (s.seating_offset_mm ?? null) !== (activeScrew.seating_offset_mm ?? null),
          ).length;
          const needsApply = Boolean(activeScrew.force_n > 0 && (missingForce > 0 || differCount > 0));
          const syncHint = missingForce > 0 && activeScrew.force_n > 0
            ? `${formatCount(missingForce)} other ${missingForce === 1 ? 'screw needs' : 'screws need'} a clamp force.`
            : differCount > 0 && activeScrew.force_n > 0
              ? `${formatCount(differCount)} other ${differCount === 1 ? 'screw has' : 'screws have'} different settings.`
              : null;
          previewRoot.append(el('div', { class: 'conn-insp-actions' }, [
            ...(syncHint ? [el('span', { class: 'hint conn-fastener-status warn', text: syncHint })] : []),
            el('button', {
              type: 'button',
              class: `tool-btn${needsApply ? ' setup-confirm' : ''}`,
              text: needsApply && activeScrew.force_n > 0
                ? `Apply ${formatNumber(activeScrew.force_n)} N & settings to all ${formatCount(allScrewsCount)}`
                : `Use Screw ${selectedIdx + 1} for all ${formatCount(allScrewsCount)} screws`,
              title: `Copy Screw ${selectedIdx + 1}'s clamp force and hardware settings to all ${allScrewsCount} screws`,
              onclick: () => callbacks.applyMountSettingsToAll?.(selectedIdx),
            }),
          ]));
        }
        if (hardware.notices?.length) {
          previewRoot.append(el('details', { class: 'conn-manual-ids', open: seatHint ? '' : undefined }, [
            el('summary', { text: `Seat fit details (${formatCount(hardware.notices.length)} ${hardware.notices.length === 1 ? 'note' : 'notes'})` }),
            el('p', {
              class: 'hint',
              text: hardware.custom_dimensions
                ? 'The generated head and CAD seat differ. Check the seating preview and bearing results.'
                : 'The CAD seat differs from standard hardware. The calculation will use this standard head against your CAD seat.',
            }),
            ...hardware.notices.map((message) => el('p', { class: 'hint', text: message })),
          ]));
        }
      } else {
        previewRoot.append(el('p', { class: error ? 'hint error-text' : 'hint', text: error || 'Checking hardware fit…' }));
      }
    } else {
      previewRoot.hidden = true;
    }

    if (currentPhysical.solver !== 'calculix-static') {
      inspector.append(el('details', { class: 'conn-manual-ids' }, [
        el('summary', { text: 'Solver note' }),
        el('p', {
          class: 'hint',
          text: 'Screw mount requires CalculiX. Switch to CalculiX in Mesh & solver before calculating.',
        }),
      ]));
    }

    const screws = clampScrews(mount);
    inspector.append(el('div', { class: 'conn-insp-actions' }, [
      el('select', {
        class: 'form-control',
        'aria-label': 'Screw to edit',
        onchange: (event) => {
          const nextIdx = Number(event.target.value);
          const pickField = activeMountPickField();
          const nextTarget = pickField === 'backing_faces'
            ? `mount:screw:${nextIdx}:bore_faces`
            : `mount:screw:${nextIdx}:${pickField}`;
          activatePickTarget(nextTarget, { openEditor: true });
        },
      }, screws.map((screw, index) => el('option', {
        value: index,
        selected: index === selectedIdx ? '' : null,
        text: `Screw ${index + 1} · ${screwHardwareSummary(screw)}${screw.force_n ? ' · ' + formatNumber(screw.force_n) + ' N' : ''}`,
      }))),
      el('button', { type: 'button', class: 'tool-btn', text: '+ Add screw', onclick: () => callbacks.addMountScrew?.() }),
      ...(screws.length > 1 ? [
        el('button', {
          type: 'button',
          class: 'tool-btn',
          text: `Apply to all ${formatCount(screws.length)}`,
          title: `Copy Screw ${selectedIdx + 1}'s clamp force and hardware settings to all ${screws.length} screws`,
          onclick: () => callbacks.applyMountSettingsToAll?.(selectedIdx),
        }),
        el('button', {
          type: 'button',
          class: 'tool-btn',
          text: 'Remove screw',
          onclick: () => callbacks.removeMountScrew?.(selectedIdx),
        }),
      ] : []),
    ]));

    inspector.append(clampEditor(activeScrew, activeMountPickField(), {
      change: (edited) => callbacks.editScrewMount?.(edited, selectedIdx),
      pick: (regionId) => {
        const nextTarget = regionId === 'backing_faces'
          ? 'mount:backing_faces'
          : `mount:screw:${selectedIdx}:${regionId}`;
        activatePickTarget(nextTarget, { openEditor: true });
      },
      detailsOpen: mountDetailsOpen,
      details: (value) => { mountDetailsOpen = value; },
      hardware: hasAllThree ? mountPreview?.hardware : null,
    }, previewRoot));
    return inspector;
  }

  function renderNewRigidStopInspector() {
    const inspector = el('div', { class: 'conn-inspector' });
    inspector.append(
      el('p', {
        class: 'hint conn-physics-note',
        text: 'Stationary one-way barrier. Your part moves freely on the free side until the face reaches the stop, and pulls away freely.',
      }),
      el('div', { class: 'support-pick-prompt' }, [
        el('strong', { text: 'Click a face in 3D to attach a rigid stop' }),
        el('span', {
          class: 'hint',
          text: 'Clicking a flat face places the stop flush outside it and attaches that face. You can then set the clearance gap or flip the blocked side.',
        }),
      ]),
      el('div', { class: 'conn-insp-actions' }, [
        el('button', {
          type: 'button',
          class: 'tool-btn',
          text: 'Place manually without face',
          onclick: () => {
            const stop = newRigidWall(
              currentPhysical.rigid_stops ?? [],
              currentModel,
              currentPhysical.part_orientation,
            );
            activeRoleId = `rigid_stop:${stop.id}`;
            ui.expanded.add('rigid_stops');
            callbacks.addRigidStop?.(stop);
            syncActiveTargetToApp();
          },
        }),
      ]),
    );
    return inspector;
  }

  function renderRigidStopInspector(stop) {
    const inspector = el('div', { class: 'conn-inspector' });
    const params = stop.parameters;
    const aligning = currentTaskState?.rigidStopAlignId === stop.id;
    const unitNormal = normalizeNormal(params.normal) ?? [0, 0, 1];
    const axisLabel = rigidWallAxisLabel(unitNormal);
    const updateParams = (patch) => callbacks.editRigidStop?.(stop.id, {
      parameters: { ...params, ...patch },
    });

    const matrix = el('table', { class: 'setup-prop-matrix support-prop-matrix' });
    const tbody = el('tbody');

    // Row 1: Contact face(s)
    const faceChips = (stop.faces ?? []).length
      ? el('div', { class: 'support-face-pills' }, stop.faces.map((fid) => el('span', { class: 'support-face-pill' }, [
          `Face ${fid}`,
          el('button', {
            type: 'button',
            class: 'chip-del',
            title: `Remove Face ${fid}`,
            'aria-label': `Remove Face ${fid}`,
            onclick: () => callbacks.removeSupportFace?.(`rigid_stop:${stop.id}`, fid),
          }, [icon('x', { size: 11 })]),
        ])))
      : el('span', { class: 'hint', text: 'Left-click faces in 3D' });
    tbody.append(el('tr', {}, [
      el('th', { class: 'setup-matrix-label', text: 'Face(s)' }),
      el('td', { class: 'support-matrix-cell' }, [faceChips]),
    ]));

    // Row 2: Initial clearance gap
    const clearanceInput = el('input', {
      class: 'form-control support-matrix-num',
      type: 'number',
      min: 0,
      max: 10000,
      step: 0.1,
      'aria-label': 'Initial clearance gap (mm)',
      value: Number(params.clearance_mm ?? 0),
      onchange: (event) => {
        const value = event.target.valueAsNumber;
        if (!Number.isFinite(value) || value < 0 || value > 10000) {
          clearanceInput.reportValidity();
          return;
        }
        updateParams({ clearance_mm: value });
      },
    });
    tbody.append(el('tr', {}, [
      el('th', { class: 'setup-matrix-label', text: 'Clearance gap' }),
      el('td', { class: 'support-matrix-cell support-matrix-inline' }, [
        clearanceInput,
        el('span', { class: 'hint', text: 'mm' }),
      ]),
    ]));

    // Row 3: Free side / Flip / Align
    tbody.append(el('tr', {}, [
      el('th', { class: 'setup-matrix-label', text: 'Free side' }),
      el('td', { class: 'support-matrix-cell support-matrix-inline' }, [
        el('span', { class: 'support-matrix-readout', text: axisLabel }),
        el('button', {
          type: 'button',
          class: 'tool-btn conn-foot-btn',
          text: 'Flip',
          title: 'Reverse which side is free and which side is blocked',
          onclick: () => updateParams({ normal: unitNormal.map((v) => -v) }),
        }),
        el('button', {
          type: 'button',
          class: `tool-btn conn-foot-btn${aligning ? ' setup-confirm' : ''}`,
          text: aligning ? 'Cancel align' : 'Re-align',
          title: 'Click a flat CAD face in 3D to align this stop flush outside it',
          onclick: () => callbacks.armRigidStopAlign?.(aligning ? null : stop.id),
        }),
      ]),
    ]));

    // Row 4: Optional label
    const nameInput = el('input', {
      class: 'form-control support-matrix-text',
      type: 'text',
      maxlength: 80,
      placeholder: 'Optional (e.g. Left rail)',
      'aria-label': 'Rigid stop label',
      value: params.name ?? '',
      onchange: (event) => updateParams({ name: event.target.value.trim() || null }),
    });
    tbody.append(el('tr', {}, [
      el('th', { class: 'setup-matrix-label', text: 'Label' }),
      el('td', { class: 'support-matrix-cell' }, [nameInput]),
    ]));

    matrix.append(tbody);
    inspector.append(matrix);

    if (aligning) {
      inspector.append(el('p', {
        class: 'hint rw-align-hint',
        text: 'Left-click any flat CAD face in 3D to place this stop flush outside it (Esc to cancel).',
      }));
    } else {
      inspector.append(el('p', {
        class: 'hint',
        text: '0 mm = already touching; positive gap may never engage. Click another face in 3D to add it to this same stop.',
      }));
    }

    const clearance = measureRigidWallClearance(currentModel, stop, currentPhysical.part_orientation);
    if (stop.faces?.length && clearance.hasGeometry) {
      if (clearance.penetratingMm > RIGID_WALL_PENETRATION_TOL_MM) {
        inspector.append(el('p', {
          class: 'hint rw-clearance-warn',
          text: `Stop cuts into selected faces by ${formatNumber(clearance.penetratingMm)} mm on the blocked side. Flip or increase clearance.`,
        }));
      } else {
        const gap = Math.max(0, clearance.minClearanceMm);
        inspector.append(el('p', {
          class: 'hint rw-clearance-ok',
          text: `Measured initial clearance: ${formatNumber(gap)} mm`,
        }));
      }
    }

    const axisButtons = WALL_AXIS_PRESETS.map((preset) => {
      const isMatch = axisLabel === preset.label;
      return el('button', {
        type: 'button',
        class: `tool-btn rw-axis-btn${isMatch ? ' active' : ''}`,
        text: preset.label,
        title: `Part stays on study ${preset.label} side`,
        onclick: () => updateParams({ normal: [...preset.normal] }),
      });
    });
    const originInputs = ['X', 'Y', 'Z'].map((axis, idx) => {
      const input = el('input', {
        class: 'form-control',
        type: 'number',
        step: 'any',
        'aria-label': `Stop position ${axis} (mm)`,
        value: Number(params.origin_mm?.[idx] ?? 0),
        onchange: (event) => {
          const value = event.target.valueAsNumber;
          if (!Number.isFinite(value)) { input.reportValidity(); return; }
          const next = [...(params.origin_mm ?? [0, 0, 0])];
          next[idx] = value;
          updateParams({ origin_mm: next });
        },
      });
      return el('label', { class: 'field-label' }, [`${axis} (mm)`, input]);
    });
    inspector.append(el('details', { class: 'rw-normal-details' }, [
      el('summary', { text: 'Manual position & angle' }),
      el('div', { class: 'field-label' }, [
        'Part stays on this side',
        el('div', { class: 'rw-axis-row' }, axisButtons),
      ]),
      el('div', { class: 'rw-vec-row' }, originInputs),
      el('div', { class: 'rw-vec-row' }, ['Nx', 'Ny', 'Nz'].map((axis, idx) => {
        const input = el('input', {
          class: 'form-control',
          type: 'number',
          step: 'any',
          'aria-label': `Stop normal ${axis}`,
          value: Math.round(unitNormal[idx] * 1e4) / 1e4,
          onchange: (event) => {
            const value = event.target.valueAsNumber;
            if (!Number.isFinite(value)) { input.reportValidity(); return; }
            const candidate = [...unitNormal];
            candidate[idx] = value;
            const norm = normalizeNormal(candidate);
            if (!norm) { input.reportValidity(); return; }
            updateParams({ normal: norm });
          },
        });
        return el('label', { class: 'field-label' }, [axis, input]);
      })),
    ]));

    inspector.append(el('div', { class: 'conn-insp-actions' }, [
      el('button', {
        type: 'button',
        class: 'tool-btn',
        text: '+ Add another stop',
        onclick: () => activatePickTarget('rigid_stop:new', { openEditor: true }),
      }),
      el('button', {
        type: 'button',
        class: 'tool-btn',
        text: 'Remove stop',
        onclick: () => {
          activeRoleId = null;
          selectedItem = null;
          syncActiveTargetToApp();
          callbacks.removeRigidStop?.(stop.id);
        },
      }),
    ]));
    return inspector;
  }

  function renderNewCompliantInspector() {
    const inspector = el('div', { class: 'conn-inspector' });
    const preset = gripPreset(draftElasticPresetId) ?? GRIP_PRESETS[0];
    const selector = el('select', {
      class: 'form-control',
      'aria-label': 'Starting preset',
      onchange: (event) => {
        draftElasticPresetId = event.target.value;
        syncActiveTargetToApp();
        renderEditor();
      },
    }, GRIP_PRESETS.map((p) => el('option', {
      value: p.id,
      text: p.name,
      selected: p.id === preset.id ? '' : null,
    })));
    inspector.append(
      el('p', {
        class: 'hint conn-physics-note',
        text: 'Cushions the selected faces with distributed springs instead of locking them motionless.',
      }),
      el('label', { class: 'field-label' }, ['Starting preset', selector]),
      el('p', { class: 'hint', text: preset.description }),
      el('div', { class: 'support-pick-prompt' }, [
        el('strong', { text: 'Click a face in 3D to add a compliant support' }),
        el('span', { class: 'hint', text: 'Once created, you can add more faces or fine-tune stiffness values.' }),
      ]),
    );
    return inspector;
  }

  function renderCompliantInspector(support) {
    const inspector = el('div', { class: 'conn-inspector' });
    const parameters = support.parameters;
    const preset = gripPreset(parameters.preset_id);
    const selector = el('select', {
      class: 'form-control',
      'aria-label': 'Hold feel preset',
      onchange: (event) => {
        const next = gripPreset(event.target.value);
        if (next) {
          callbacks.editElasticSupport?.(support.id, {
            parameters: {
              normal_stiffness_n_mm3: next.normal,
              tangential_stiffness_n_mm3: next.tangential,
              preset_id: next.id,
            },
          });
        }
      },
    }, [
      ...(!preset ? [el('option', { value: '', text: 'Custom', selected: '' })] : []),
      ...GRIP_PRESETS.map((p) => el('option', { value: p.id, text: p.name, selected: preset?.id === p.id ? '' : null })),
    ]);

    const faceChips = (support.faces ?? []).length
      ? el('div', { class: 'support-face-pills' }, support.faces.map((fid) => el('span', { class: 'support-face-pill' }, [
          `Face ${fid}`,
          el('button', {
            type: 'button',
            class: 'chip-del',
            title: `Remove Face ${fid}`,
            'aria-label': `Remove Face ${fid}`,
            onclick: () => callbacks.removeSupportFace?.(`elastic:${support.id}`, fid),
          }, [icon('x', { size: 11 })]),
        ])))
      : el('span', { class: 'hint', text: 'Left-click faces in 3D' });

    inspector.append(
      el('div', { class: 'field-label' }, ['Assigned faces (click in 3D to toggle)', faceChips]),
      el('label', { class: 'field-label' }, ['Hold feel / preset', selector]),
      ...(preset ? [el('p', { class: 'hint', text: preset.description })] : []),
      el('div', { class: 'two-col' }, [
        ['normal_stiffness_n_mm3', 'Push / pull (N/mm³)'],
        ['tangential_stiffness_n_mm3', 'Sideways (N/mm³)'],
      ].map(([key, label]) => {
        const input = el('input', {
          class: 'form-control',
          type: 'number',
          required: '',
          min: 0,
          max: 1e9,
          step: 'any',
          value: parameters[key],
          'aria-label': label,
          onchange: (event) => {
            const value = event.target.valueAsNumber;
            if (!Number.isFinite(value) || value < 0 || value > 1e9) { input.reportValidity(); return; }
            callbacks.editElasticSupport?.(support.id, { parameters: { ...parameters, [key]: value } });
          },
        });
        return el('label', { class: 'field-label' }, [label, input]);
      })),
      el('div', { class: 'conn-insp-actions' }, [
        el('button', {
          type: 'button',
          class: 'help-q',
          'data-glossary': 'human-grip',
          title: 'Explain Human Grip presets',
          'aria-label': 'Explain Human Grip presets',
        }, [icon('circle-question-mark', { size: 14 })]),
        el('button', {
          type: 'button',
          class: 'tool-btn',
          text: '+ Add another',
          onclick: () => activatePickTarget('elastic:new', { openEditor: true }),
        }),
        el('button', {
          type: 'button',
          class: 'tool-btn',
          text: 'Remove',
          onclick: () => {
            activeRoleId = null;
            selectedItem = null;
            syncActiveTargetToApp();
            callbacks.removeElasticSupport?.(support.id);
          },
        }),
      ]),
    );
    return inspector;
  }

  function renderPointInspector() {
    const inspector = el('div', { class: 'conn-inspector' });
    const selectedPoint = selectedItem?.role === 'points'
      ? currentPhysical?.point_restraints?.[selectedItem.pointIndex] ?? null
      : null;
    const picking = Boolean(currentTaskState?.pointPickAxes);
    const axesChecks = ['X', 'Y', 'Z'].map((axis) => {
      const input = el('input', {
        type: 'checkbox',
        checked: pointAxesState[axis] ? '' : null,
        onchange: (event) => {
          pointAxesState[axis] = event.target.checked;
          const nextAxes = ['X', 'Y', 'Z'].filter((a) => pointAxesState[a]);
          callbacks.setPointPickAxes?.(nextAxes);
          renderEditor();
        },
      });
      return el('label', { class: 'check' }, [input, `Lock ${axis}`]);
    });
    const chosenAxes = ['X', 'Y', 'Z'].filter((a) => pointAxesState[a]);
    inspector.append(
      selectedPoint
        ? el('p', {
            class: 'hint',
            text: `Selected: Point ${selectedItem.pointIndex + 1} · Face ${selectedPoint.face_id} (Lock ${selectedPoint.axes.join('+')})`,
          })
        : null,
      el('p', { class: 'hint conn-physics-note', text: SIMPLE_ROLES.points.dof }),
      el('div', { class: 'setup-task-actions' }, axesChecks),
      el('div', { class: 'conn-insp-actions' }, [
        el('button', {
          type: 'button',
          class: `tool-btn${picking ? ' setup-confirm' : ''}`,
          disabled: !picking && !chosenAxes.length ? '' : null,
          text: picking ? 'Picking in 3D (click flat face)' : 'Pick point in 3D',
          onclick: () => callbacks.pickPointRestraint?.(chosenAxes),
        }),
        el('button', {
          type: 'button',
          class: 'tool-btn',
          disabled: !(currentPhysical?.point_restraints?.length) ? '' : null,
          text: 'Clear points',
          onclick: () => callbacks.clearPointRestraints?.(),
        }),
      ]),
      el('p', {
        class: 'hint',
        text: 'Reaction force concentrates at one mesh node, so ignore artificial stress spikes right at the pinned spot.',
      }),
    );
    return inspector;
  }

  function renderSimpleRoleInspector(role) {
    const inspector = el('div', { class: 'conn-inspector' });
    const faces = roleFaces(role.id);
    const bodyNames = currentModel?.assembly
      ? [...new Set(faces
          .map((faceId) => currentModel.faces?.find((f) => f.id === faceId)?.instance_id)
          .filter((instanceId) => instanceId != null)
          .map((instanceId) => partBaseName(
            currentModel.assembly?.instances?.find((i) => i.id === instanceId)?.name ?? '',
          )))
          .filter(Boolean)]
      : [];
    inspector.append(
      selectedItem?.faceId != null ? el('p', { class: 'hint', text: `Focused face: ${faceLabel(selectedItem.faceId)}` }) : null,
      el('p', { class: 'hint conn-physics-note', text: role.dof }),
      el('p', { class: 'hint conn-physics-note', text: role.gesture }),
      bodyNames.length
        ? el('p', {
            class: 'hint',
            text: bodyNames.length === 1
              ? `Applies to ${bodyNames[0]}.`
              : `Applies to ${formatCount(bodyNames.length)} parts: ${bodyNames.join(', ')}.`,
          })
        : null,
      el('div', { class: 'conn-insp-actions' }, [
        el('button', {
          type: 'button',
          class: 'tool-btn',
          disabled: faces.length ? null : '',
          text: `Clear ${role.label.toLowerCase()}`,
          onclick: () => callbacks.clearSupportRole?.(role.id),
        }),
      ]),
    );
    return inspector;
  }

  function supportGestureItems(mode, isAssembly) {
    if (mode === 'mount') {
      return [
        el('li', {}, [el('strong', { text: 'Left-click face:' }), ' add or remove (split halves select together)']),
        el('li', {}, [el('strong', { text: 'Shift + left-click:' }), ' toggle one split half only']),
        el('li', {}, [el('strong', { text: 'Right-click face:' }), ' open support & annotate menu']),
      ];
    }
    if (mode === 'points') {
      return [
        el('li', {}, [el('strong', { text: 'Left-click flat face:' }), ' place a point restraint at that spot']),
        el('li', {}, [el('strong', { text: 'Axis toggles:' }), ' choose which X, Y, or Z axes are held']),
      ];
    }
    if (mode === 'rigid_stop') {
      return [
        el('li', {}, [el('strong', { text: 'Left-click face:' }), ' attach or align stop to that face']),
        el('li', {}, [el('strong', { text: 'Right-click face:' }), ' open support & annotate menu']),
      ];
    }
    return [
      el('li', {}, [el('strong', { text: 'Right-click face:' }), ' open support & annotate menu']),
      el('li', {}, [el('strong', { text: 'Shift + click:' }), ' match symmetric faces or split bore halves']),
      ...(isAssembly
        ? [el('li', {}, [el('strong', { text: 'Ctrl + left-click' }), ' scopes face matching to selected assembly bodies'])]
        : []),
      el('li', {}, [el('strong', { text: 'Alt + click:' }), ' clear support selections']),
    ];
  }

  function syncSupportGestureCard() {
    const card = typeof document !== 'undefined'
      ? document.querySelector('.conn-gesture-card[data-support-gestures]')
      : null;
    if (!card) return;
    const isAssembly = Boolean(currentModel?.assembly);
    const mode = activeRoleId && isMountRole(activeRoleId)
      ? 'mount'
      : activeRoleId === 'points'
        ? 'points'
        : activeRoleId && activeRoleId.startsWith('rigid_stop:')
          ? 'rigid_stop'
          : 'default';
    const key = `${mode}:${isAssembly ? 'asm' : 'part'}`;
    if (card.dataset.supportGestures === key) return;
    card.dataset.supportGestures = key;
    const list = card.querySelector('.conn-gesture-list');
    if (list) list.replaceChildren(...supportGestureItems(mode, isAssembly));
  }

  function renderEditor() {
    syncSupportGestureCard();
    if (!editorRoot) return;
    if (!open || !currentModel || !currentPhysical || editorDismissed || !activeRoleId) {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
      return;
    }

    let title = '';
    let kicker = '';
    let swatchColor = '#20d6a8';
    let roleGlossary = null;
    let inspector = null;
    let itemReady = true;
    let itemReason = '';

    if (isMountRole(activeRoleId)) {
      const activeRegion = clampRoles.find(({ id }) => id === activeMountPickField()) ?? clampRoles[0];
      const existingMount = currentPhysical.screw_mount;
      const body = currentModel?.assembly && existingMount ? clampBodyInfo(existingMount, currentModel) : null;
      title = 'Screw mount';
      kicker = body?.name
        ? `Screw mount · ${body.name}`
        : existingMount
          ? 'Screw mount'
          : 'New screw mount';
      swatchColor = activeRegion.color;
      roleGlossary = 'screw-mount';
      inspector = renderMountInspector();
      const mount = currentPhysical.screw_mount;
      const allScrews = clampScrews(mount);
      const selectedIdx = activeMountScrewIndex();
      const screw = allScrews[selectedIdx];
      const missingForceOthers = allScrews.filter((s, i) => i !== selectedIdx && !(s.force_n > 0)).length;
      itemReady = Boolean(
        mount?.backing_faces?.length &&
        screw?.bore_faces?.length &&
        screw?.seat_faces?.length &&
        screw?.force_n > 0 &&
        missingForceOthers === 0,
      );
      itemReason = !mount?.backing_faces?.length
        ? 'Next: pick a flat backing surface.'
        : !screw?.bore_faces?.length
          ? 'Next: pick the screw hole.'
          : !screw?.seat_faces?.length
            ? 'Next: pick the head seat.'
            : !(screw?.force_n > 0)
              ? 'Next: enter a clamp force for this screw.'
              : `${formatCount(missingForceOthers)} other ${missingForceOthers === 1 ? 'screw needs' : 'screws need'} a clamp force.`;
    } else if (activeRoleId === 'rigid_stop:new') {
      title = 'Rigid stop';
      kicker = 'New rigid stop';
      swatchColor = RIGID_WALL_COLOR;
      roleGlossary = 'rigid-stop';
      inspector = renderNewRigidStopInspector();
      itemReady = false;
      itemReason = 'Click a face in 3D to attach this rigid stop.';
    } else if (activeRoleId.startsWith('rigid_stop:')) {
      const stop = (currentPhysical.rigid_stops ?? []).find((s) => `rigid_stop:${s.id}` === activeRoleId);
      if (!stop) {
        editorRoot.hidden = true;
        editorRoot.textContent = '';
        return;
      }
      title = stopPrimaryTitle(stop);
      kicker = `Rigid stop · ${stop.id}`;
      swatchColor = RIGID_WALL_COLOR;
      roleGlossary = 'rigid-stop';
      inspector = renderRigidStopInspector(stop);
      const clearance = measureRigidWallClearance(currentModel, stop, currentPhysical.part_orientation);
      const penetrating = Boolean(clearance.hasGeometry && clearance.penetratingMm > RIGID_WALL_PENETRATION_TOL_MM);
      itemReady = Boolean(stop.faces?.length && !penetrating);
      itemReason = !stop.faces?.length
        ? 'Click at least one face in 3D that could hit this stop.'
        : 'Stop cuts into the selected faces. Flip or increase clearance.';
    } else if (activeRoleId === 'elastic:new') {
      title = 'Compliant support';
      kicker = 'New compliant support';
      swatchColor = '#e879c8';
      roleGlossary = 'elastic-support';
      inspector = renderNewCompliantInspector();
      itemReady = false;
      itemReason = 'Click a face in 3D to create this compliant support.';
    } else if (activeRoleId.startsWith('elastic:')) {
      const support = (currentPhysical.elastic_supports ?? []).find((s) => `elastic:${s.id}` === activeRoleId);
      if (!support) {
        editorRoot.hidden = true;
        editorRoot.textContent = '';
        return;
      }
      title = `${support.id} · ${elasticLabel(support)}`;
      kicker = 'Compliant support';
      swatchColor = '#e879c8';
      roleGlossary = 'elastic-support';
      inspector = renderCompliantInspector(support);
      itemReady = Boolean(support.faces?.length);
      itemReason = 'Click at least one face in 3D to assign to this compliant support.';
    } else if (activeRoleId === 'points') {
      title = 'Point restraint';
      kicker = 'Point constraint';
      swatchColor = SIMPLE_ROLES.points.color;
      roleGlossary = 'point-restraint';
      inspector = renderPointInspector();
      itemReady = (currentPhysical.point_restraints?.length ?? 0) > 0;
      itemReason = 'Click a spot on a flat face to place a point restraint.';
    } else if (SIMPLE_ROLES[activeRoleId]) {
      if (!currentModel?.assembly) {
        editorRoot.hidden = true;
        editorRoot.textContent = '';
        return;
      }
      const role = SIMPLE_ROLES[activeRoleId];
      title = role.label;
      kicker = `Picking · ${role.label}`;
      swatchColor = role.color;
      roleGlossary = role.glossary;
      inspector = renderSimpleRoleInspector(role);
    } else {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
      return;
    }

    const previousScroll = editorRoot.querySelector('.conn-inspector')?.scrollTop ?? 0;
    const swatchDot = el('span', { class: 'mat-editor-swatch' });
    swatchDot.style.setProperty('--row-color', swatchColor);
    const helpBtn = roleGlossary
      ? el('button', {
          type: 'button',
          class: 'help-q summary-help-q',
          'data-glossary': roleGlossary,
          'aria-label': `Explain ${title} in the glossary`,
          title: `Explain ${title}`,
        }, [icon('circle-question-mark', { size: 13 })])
      : null;
    const head = el('div', { class: 'mat-editor-head' }, [
      el('div', { class: 'mat-editor-title-wrap' }, [
        el('div', { class: 'mat-editor-kicker' }, [
          swatchDot,
          el('span', { class: 'conn-insp-tag', text: kicker }),
        ]),
        el('div', { class: 'mat-editor-title' }, [title, helpBtn]),
      ]),
      el('div', { class: 'mat-editor-head-actions' }, [
        el('button', {
          type: 'button',
          class: 'tool-btn conn-icon-btn',
          title: 'Close settings',
          'aria-label': 'Close settings',
          onclick: closeEditor,
        }, [icon('x', { size: 14 })]),
      ]),
    ]);

    const showConfirmFooter = Boolean(
      currentTaskState?.guided ||
      activeRoleId.startsWith('rigid_stop:') ||
      activeRoleId.startsWith('elastic:') ||
      isMountRole(activeRoleId),
    );
    const footer = createGuidedConfirmFooter({
      guided: showConfirmFooter,
      ready: itemReady,
      reason: itemReason,
      onConfirm: confirmCurrentEditor,
    });
    editorRoot.hidden = false;
    editorRoot.replaceChildren(...[head, inspector, footer].filter(Boolean));
    inspector.scrollTop = previousScroll;
  }

  let bodyContainer = null;

  function renderManualFaceIdPanel() {
    const targets = assignableTargets();
    if (!targets.length) return null;
    const validIds = new Set(targets.map((t) => t.id));
    const currentTarget = validIds.has(activeRoleId) ? activeRoleId : targets[0].id;

    const idInput = el('input', {
      type: 'text',
      inputmode: 'numeric',
      class: 'form-control',
      placeholder: 'CAD face IDs (e.g. 12, 14)',
      'aria-label': 'CAD face IDs',
    });
    const roleSelect = el('select', {
      class: 'form-control',
      'aria-label': 'Target support or constraint for CAD face IDs',
      onchange: () => {
        activatePickTarget(roleSelect.value, {
          openEditor: isMountRole(roleSelect.value) || roleSelect.value.startsWith('elastic:') || roleSelect.value.startsWith('rigid_stop:'),
        });
      },
    }, targets.map((t) => el('option', {
      value: t.id,
      text: t.label,
      selected: t.id === currentTarget ? '' : null,
    })));
    const noticeEl = el('div', {
      class: 'hint conn-manual-ids-notice',
      text: manualIdsNotice,
      hidden: manualIdsNotice ? null : '',
    });

    const submitFaceIds = () => {
      const tokens = idInput.value.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
      const parsed = [];
      const invalid = [];
      const modelFaceIds = new Set((currentModel?.faces ?? []).map((f) => f.id));
      for (const tok of tokens) {
        const n = Number(tok);
        if (Number.isInteger(n) && n > 0 && (!modelFaceIds.size || modelFaceIds.has(n))) {
          if (!parsed.includes(n)) parsed.push(n);
        } else {
          invalid.push(tok);
        }
      }
      if (!parsed.length) {
        manualIdsNotice = invalid.length ? `Face ID not found: ${invalid.join(', ')}` : 'Enter one or more CAD face IDs.';
        noticeEl.textContent = manualIdsNotice;
        noticeEl.hidden = false;
        return;
      }
      manualIdsNotice = invalid.length ? `Skipped unknown face ID: ${invalid.join(', ')}` : '';
      const targetId = roleSelect.value;
      if (activeRoleId !== targetId) {
        activatePickTarget(targetId, { openEditor: false });
      }
      idInput.value = '';
      for (const faceId of parsed) {
        callbacks.pickFaceForTarget?.(faceId, targetId);
      }
    };

    idInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submitFaceIds();
      }
    });

    const details = el('details', {
      class: 'conn-manual-ids conn-manual-ids-window',
      open: manualIdsOpen ? '' : null,
    }, [
      el('summary', { text: 'Assign by CAD face ID' }),
      el('div', { class: 'conn-manual-ids-body' }, [
        idInput,
        el('div', { class: 'setup-task-actions' }, [
          roleSelect,
          el('button', {
            type: 'button',
            class: 'tool-btn',
            text: 'Toggle',
            onclick: submitFaceIds,
          }),
        ]),
        noticeEl,
      ]),
    ]);
    details.addEventListener('toggle', () => { manualIdsOpen = details.open; });
    return details;
  }

  function renderBody() {
    if (!bodyContainer || !currentModel || !currentPhysical) return;
    const prevScroll = bodyContainer.querySelector('.conn-tree')?.scrollTop ?? 0;
    const tree = renderUnifiedTree();
    const manualPanel = renderManualFaceIdPanel();
    bodyContainer.replaceChildren(...[tree, manualPanel].filter(Boolean));
    tree.scrollTop = prevScroll;
    renderEditor();
  }

  function render() {
    if (!open || !currentModel || !currentPhysical) return;
    const reopenMenu = ui.prepareRender();
    root.classList.toggle('collapsed', collapsed);
    if (collapsed) {
      renderEditor();
      root.replaceChildren(renderHeader());
      if (reopenMenu) ui.reopenOverflow();
      return;
    }
    const prevScroll = root.querySelector('.conn-tree')?.scrollTop ?? 0;
    bodyContainer = el('div', { class: 'conn-win-body' });
    renderBody();

    const rawRestraint = checkRigidBodyRestraint(currentModel, currentPhysical);
    let restraint = rawRestraint;
    let summary = summarizeSupportCheck(currentModel, currentPhysical, rawRestraint);
    if (currentPhysical.screw_mount && !currentPhysical.screw_mount.backing_faces?.length && !rawRestraint.issues.length) {
      restraint = { status: 'contact' };
      summary = {
        message: 'Pick a flat backing surface for the screw mount to check restraint.',
        rows: [],
      };
    }

    const status = el('div', { class: 'conn-support-check hint', 'data-support-status': restraint.status });
    status.append(el('div', { class: 'conn-support-check-head' }, [
      el('span', { text: summary.message, role: 'status' }),
      el('button', {
        type: 'button',
        class: 'help-q',
        'data-glossary': 'rigid-body-restraint',
        title: 'Explain the free motion check',
        'aria-label': 'Explain the free motion check',
      }, [icon('circle-question-mark', { size: 13 })]),
    ]));
    if (summary.rows.length) {
      const details = el('details', { class: 'conn-support-check-details', open: supportDetailsOpen ? '' : null }, [
        el('summary', { text: 'Affected bodies' }),
        el('ul', { class: 'conn-support-check-list' }, summary.rows.map(({ name, reason, bodyIds }) => el('li', {}, [
          el('strong', { text: `${name} · ${formatCount(bodyIds.length)} ${bodyIds.length === 1 ? 'body' : 'bodies'}` }),
          el('div', { text: reason }),
          el('div', { text: `Body IDs: ${bodyIds.join(', ')}` }),
        ]))),
      ]);
      details.addEventListener('toggle', () => { supportDetailsOpen = details.open; });
      status.append(details);
    }

    root.replaceChildren(renderHeader(), status, bodyContainer);
    if (reopenMenu) ui.reopenOverflow();
    const tree = bodyContainer.querySelector('.conn-tree');
    if (tree) tree.scrollTop = prevScroll;
  }

  return {
    render(state) {
      const shouldOpen = Boolean(
        state.mode === 'setup' &&
        state.setupTask?.kind === 'supports' &&
        !state.mountingStep &&
        state.model &&
        state.draft?.physical,
      );
      const wasOpen = open;
      const justOpened = shouldOpen && !open;
      open = shouldOpen;
      if (!open) {
        supportDetailsOpen = false;
        ui.forgetOverflow();
        currentModel = null;
        currentPhysical = null;
        currentTaskState = null;
        lastMountScrew = null;
        if (wasOpen && editorRoot && !['geometry', 'material', 'print', 'connections', 'loads', 'solver'].includes(state.setupTask?.kind)) {
          editorRoot.hidden = true;
          editorRoot.textContent = '';
        }
        return false;
      }
      currentModel = state.model;
      currentPhysical = state.draft.physical;
      currentTaskState = state.setupTask;
      if (justOpened) {
        editorDismissed = false;
        selectedItem = null;
        ui.solo = null;
        hoveredRoleId = null;
        hoveredFaceId = null;
        for (const id of ['fixed', 'pinned_hole', 'sliding_plane', 'points']) {
          const count = id === 'points' ? (currentPhysical.point_restraints?.length ?? 0) : roleFaces(id).length;
          if (count) ui.expanded.add(id);
        }
        if (currentPhysical.screw_mount) ui.expanded.add('mount');
        if (currentPhysical.elastic_supports?.length) ui.expanded.add('elastic_group');
        if (currentPhysical.rigid_stops?.length) ui.expanded.add('rigid_stops');
      }
      if (!syncingTarget && currentTaskState?.activeSupportTarget && currentTaskState.activeSupportTarget !== activeRoleId) {
        activeRoleId = currentTaskState.activeSupportTarget;
        editorDismissed = false;
      }
      if (currentPhysical.screw_mount) {
        const screwIdx = activeMountScrewIndex();
        if (screwIdx !== lastMountScrew) {
          ui.expanded.add('mount');
          ui.expanded.add(`mount:screw:${screwIdx}`);
          ui.expanded.add(`mount:screw:${screwIdx}:bore_faces`);
          ui.expanded.add(`mount:screw:${screwIdx}:seat_faces`);
          lastMountScrew = screwIdx;
        }
      } else {
        lastMountScrew = null;
      }
      sanitizeActiveTarget();
      if (selectedItem?.role === 'points') {
        if (!currentPhysical.point_restraints?.[selectedItem.pointIndex]) selectedItem = null;
      } else if (selectedItem?.faceId != null) {
        if (!roleFaces(selectedItem.role).includes(selectedItem.faceId)) selectedItem = null;
      }
      render();
      syncOverlay();
      return true;
    },
    useNeutralClay: () => ui.neutralClay,
    rigidWallViewState,
    activePickTarget: () => activeRoleId,
    activePickLabel: () => targetLabel(activeRoleId),
    syncOverlay,
    closeEditor,
    handleViewportHover(faceId) {
      if (!open || faceId == null || !currentPhysical) return null;
      const hitRoles = [];
      if ((currentPhysical.fixed_faces ?? []).includes(faceId)) hitRoles.push('Fixed face');
      if ((currentPhysical.pinned_hole_faces ?? []).includes(faceId)) hitRoles.push('Pinned hole');
      for (const { id, label } of clampRoles) {
        if (clampRoleFaces(currentPhysical.screw_mount, id).includes(faceId)) hitRoles.push(`Screw mount · ${label}`);
      }
      for (const support of currentPhysical.elastic_supports ?? []) {
        if (support.faces.includes(faceId)) hitRoles.push(elasticLabel(support));
      }
      if ((currentPhysical.sliding_plane_faces ?? []).includes(faceId)) hitRoles.push('Sliding plane');
      for (const stop of currentPhysical.rigid_stops ?? []) {
        if (stop.faces.includes(faceId)) hitRoles.push(`Rigid stop · ${stopPrimaryTitle(stop)}`);
      }
      if ((currentPhysical.point_restraints ?? []).some((pt) => pt.face_id === faceId)) hitRoles.push('Point restraint');
      return hitRoles.length ? { detail: hitRoles.join(' · ') } : null;
    },
    resetSession() {
      ui.solo = null;
      hoveredRoleId = null;
      hoveredFaceId = null;
      hoveredPointIndex = null;
      hoveredMatchFaces = null;
      activeRoleId = null;
      selectedItem = null;
      editorDismissed = false;
      ui.peek = true;
      ui.neutralClay = true;
      ui.hideOverflow();
    },
  };
}
