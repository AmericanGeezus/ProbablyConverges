// Context-aware right-click radial menu for Setup, single part or assembly.
//
// Offers actions relevant to the clicked CAD face and active setup stage, plus
// an "Annotate ›" submenu for study annotations. Assembly contexts add body
// scoping (Isolate body / Show all bodies), per-instance print-bed picking,
// By ID load entry, and Face Workshop / mesh shortcuts; every single-part
// slice keeps its existing shape and action id. Holds no domain state;
// delegates all mutations to callbacks provided by app.js.

import { el, icon } from './dom.js';
import { createRadialMenu } from './radial-menu.js';

function spreadAngles(items) {
  const n = items.length;
  if (!n) return items;
  return items.map((item, idx) => ({
    ...item,
    angleDeg: -90 + (360 / n) * idx,
  }));
}

function annotationSubmenu(faceLabel) {
  return {
    id: 'annotate',
    code: 'Annotate',
    label: 'Note',
    color: '#38bdf8',
    title: 'Pin a study note to a bore, face, point, or edge',
    submenuTitle: 'Annotate',
    submenuSubtitle: faceLabel,
    submenuNote: 'Pick where to anchor this note',
    children: [
      {
        id: 'ann-bore',
        code: 'Bore',
        label: 'Center',
        angleDeg: -90,
        color: '#f59e0b',
        title: 'Snap to a hole or cylinder center',
      },
      {
        id: 'ann-face',
        code: 'Face',
        label: 'Center',
        angleDeg: 0,
        color: '#38bdf8',
        title: 'Snap to the center of this face',
      },
      {
        id: 'ann-point',
        code: 'Point',
        label: 'Here',
        angleDeg: 90,
        color: '#a78bfa',
        title: 'Pin right where you clicked',
      },
      {
        id: 'ann-edge',
        code: 'Edge',
        label: 'Pick edge',
        angleDeg: 180,
        color: '#4ade80',
        title: 'Pick a highlighted edge on this face',
      },
    ],
  };
}

function describeFace(face, faceId, bodyName = null) {
  const base = !face
    ? (faceId != null ? `Face #${faceId}` : 'Part')
    : `${face.type === 'Plane'
      ? 'Flat face'
      : face.type === 'Cylinder'
        ? 'Cylindrical face'
        : 'Face'} #${face.id}`;
  return bodyName ? `${bodyName} · ${base}` : base;
}

export function createSetupRadialController(stageHost, callbacks) {
  const radialMenu = createRadialMenu(stageHost);
  let faceIdPopover = null;

  function closeFaceIdPopover() {
    if (!faceIdPopover) return;
    faceIdPopover.cleanup();
    faceIdPopover.node.remove();
    faceIdPopover = null;
  }

  function openFaceIdPopover({ anchor, mode = 'support', defaultRole = 'fixed', defaultFaceId = null }) {
    closeFaceIdPopover();
    const isSupport = mode === 'support';
    const roleSelect = isSupport
      ? el('select', {
        class: 'form-control setup-face-id-select',
        'aria-label': 'Support or constraint type',
      }, [
        el('option', { value: 'fixed', text: 'Fixed face' }),
        el('option', { value: 'pinned_hole', text: 'Pinned hole' }),
        el('option', { value: 'sliding_plane', text: 'Sliding plane' }),
      ])
      : null;
    if (roleSelect) roleSelect.value = defaultRole;
    const idInput = el('input', {
      type: 'number',
      min: '1',
      step: '1',
      class: 'form-control mono setup-face-id-input',
      placeholder: 'Face ID',
      'aria-label': 'CAD face ID',
      value: defaultFaceId != null ? String(defaultFaceId) : '',
    });
    const submit = () => {
      const id = Number(idInput.value);
      if (!Number.isInteger(id) || id < 1) return;
      closeFaceIdPopover();
      callbacks.onAction?.(isSupport ? 'support-by-id' : 'load-by-id', {
        faceId: id,
        ...(isSupport ? { role: roleSelect.value } : {}),
      });
    };
    const form = el('form', {
      class: 'setup-face-id-form',
      onsubmit: (event) => {
        event.preventDefault();
        submit();
      },
    }, [
      el('div', { class: 'setup-face-id-head' }, [
        el('strong', { text: isSupport ? 'Toggle support by face ID' : 'Toggle load by face ID' }),
        el('button', {
          type: 'button',
          class: 'tool-btn conn-icon-btn',
          'aria-label': 'Close face ID entry',
          onclick: closeFaceIdPopover,
        }, [icon('x', { size: 12 })]),
      ]),
      el('div', { class: 'setup-face-id-row' }, [
        ...(roleSelect ? [roleSelect] : []),
        idInput,
        el('button', { type: 'submit', class: 'tool-btn setup-confirm', text: 'Toggle' }),
      ]),
    ]);
    const node = el('div', {
      class: 'setup-face-id-popover popover-card',
      role: 'dialog',
      'aria-label': isSupport ? 'Toggle support by face ID' : 'Toggle load by face ID',
    }, [form]);
    stageHost.append(node);

    const hostRect = stageHost.getBoundingClientRect();
    const popRect = node.getBoundingClientRect();
    const rawX = Number.isFinite(anchor?.x) ? anchor.x - hostRect.left : hostRect.width / 2;
    const rawY = Number.isFinite(anchor?.y) ? anchor.y - hostRect.top : hostRect.height / 2;
    const left = Math.max(12, Math.min(rawX - popRect.width / 2, hostRect.width - popRect.width - 12));
    const top = Math.max(12, Math.min(rawY - popRect.height / 2, hostRect.height - popRect.height - 12));
    node.style.left = `${Math.round(left)}px`;
    node.style.top = `${Math.round(top)}px`;

    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeFaceIdPopover();
      }
    };
    const onOutside = (event) => {
      if (!node.contains(event.target)) closeFaceIdPopover();
    };
    document.addEventListener('keydown', onKey, true);
    setTimeout(() => document.addEventListener('pointerdown', onOutside, true), 0);
    faceIdPopover = {
      node,
      cleanup: () => {
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('pointerdown', onOutside, true);
      },
    };
    idInput.focus();
    idInput.select();
  }

  function buildItems(ctx) {
    const {
      taskKind,
      face,
      faceId,
      physical,
      activeScrewMount,
      activeElasticId,
      activeRigidStopId,
      activeLoadId,
      canAnnotate,
      assembly,
      bodyName,
      printBedReady,
      scoped,
      scopedCount,
    } = ctx;

    const isPlane = face?.type === 'Plane';
    const isCylinder = face?.type === 'Cylinder';
    const isCone = face?.type === 'Cone';
    const faceLabel = describeFace(face, faceId, bodyName);
    const fixedFaces = physical?.fixed_faces ?? [];
    const pinnedFaces = physical?.pinned_hole_faces ?? [];
    const slidingFaces = physical?.sliding_plane_faces ?? [];
    const refinedFaces = physical?.mesh_refinement?.faces ?? [];
    const refinementEnabled = Boolean(physical?.mesh_refinement);
    // Single-part keeps its legacy resolution untouched; assemblies read the
    // real load records (primary `load_faces` plus `additional_loads`).
    const loads = assembly ? (physical?.additional_loads ?? []) : (physical?.loads ?? []);
    const activeLoad = assembly
      ? (activeLoadId != null ? loads.find((l) => l.id === activeLoadId) ?? null : null)
      : (loads.find((l) => l.id === activeLoadId) ?? loads[0] ?? null);
    const activeLoadFaces = assembly && activeLoad == null
      ? (physical?.load_faces ?? [])
      : (activeLoad?.faces ?? []);

    const items = [];

    if (taskKind === 'supports') {
      if (activeScrewMount) {
        if (isPlane) {
          const onBacking = (physical?.screw_mount?.backing_faces ?? []).includes(faceId);
          items.push({
            id: 'mount-backing',
            code: onBacking ? 'Unpick' : 'Backing',
            label: 'Flat surface',
            color: '#22d3ee',
            title: onBacking ? 'Remove from screw mount backing surface' : 'Use as screw mount backing surface',
          });
        }
        if (isCylinder) {
          items.push({
            id: 'mount-bore',
            code: 'Screw hole',
            label: 'Active screw',
            color: '#a78bfa',
            title: 'Assign this cylindrical hole to the active screw',
          });
        }
        if (isPlane || isCone) {
          items.push({
            id: 'mount-seat',
            code: 'Head seat',
            label: 'Active screw',
            color: '#f59e0b',
            title: 'Assign this face as the active screw head seat',
          });
        }
      }

      const isFixed = fixedFaces.includes(faceId);
      items.push({
        id: 'support-fixed',
        code: isFixed ? 'Unfix' : 'Fixed',
        label: isFixed ? 'Remove' : 'Hold still',
        color: '#28d17c',
        title: isFixed ? 'Remove fixed face support' : 'Hold this face completely still',
      });

      if (isCylinder && !activeScrewMount) {
        const isPinned = pinnedFaces.includes(faceId);
        items.push({
          id: 'support-pinned',
          code: isPinned ? 'Unpin' : 'Pinned hole',
          label: isPinned ? 'Remove' : 'Allow pivot',
          color: '#a78bfa',
          title: isPinned ? 'Remove pinned hole support' : 'Hold hole center while letting the part pivot',
        });
      } else if (isPlane && !activeScrewMount) {
        const isSliding = slidingFaces.includes(faceId);
        items.push({
          id: 'support-sliding',
          code: isSliding ? 'Remove' : 'Slide plane',
          label: isSliding ? 'Slide plane' : 'Flat guide',
          color: '#22d3ee',
          title: isSliding ? 'Remove sliding plane constraint' : 'Keep this flat face on its plane while allowing sliding',
        });
      }

      if (activeElasticId) {
        items.push({
          id: 'support-elastic',
          code: 'Compliant',
          label: 'Toggle face',
          color: '#e879c8',
          title: 'Add or remove this face on the selected compliant support',
        });
      } else if (activeRigidStopId) {
        if (isPlane) {
          items.push({
            id: 'support-rigid-stop-align',
            code: 'Align stop',
            label: 'Ref plane',
            color: '#52d7e3',
            title: 'Align the rigid stop plane flush to this flat face',
          });
        }
        items.push({
          id: 'support-rigid-stop',
          code: 'Stop face',
          label: 'Toggle face',
          color: '#60a5fa',
          title: 'Add or remove this face as a contact face for the rigid stop',
        });
      } else if (isPlane && !activeScrewMount) {
        items.push({
          id: 'support-point',
          code: 'Point',
          label: 'Pin spot',
          color: '#f59e0b',
          title: 'Pin a single point right where you clicked (locks X & Y)',
        });
      }

      const hasAnySupport = isFixed || pinnedFaces.includes(faceId) || slidingFaces.includes(faceId);
      if (hasAnySupport) {
        items.push({
          id: 'support-clear-face',
          code: 'Clear',
          label: 'This face',
          color: '#f87171',
          title: 'Remove the support or constraint from this face',
        });
      }
      items.push({
        id: 'support-by-id-open',
        code: 'By ID',
        label: 'Type #',
        color: '#94a3b8',
        title: 'Toggle a support or constraint by typing its CAD face ID',
      });
    } else if (taskKind === 'loads' && ctx.loadMode === 'prescribed') {
      const motion = physical.prescribed_displacements?.find((item) => item.id === ctx.motionId);
      if (motion && motion.enabled !== false) {
        const selected = motion.faces.includes(faceId);
        items.push({
          id: 'motion-toggle', code: selected ? 'Remove' : 'Move face',
          label: motion.id, color: '#2dd4bf',
          title: selected ? 'Remove this face from the displacement' : 'Apply the displacement to this face',
        });
      }
    } else if (taskKind === 'loads' && ctx.loadMode !== 'interference') {
      const isLoaded = activeLoadFaces.includes(faceId);
      items.push({
        id: 'load-toggle',
        code: isLoaded ? 'Remove' : 'Load face',
        label: isLoaded ? 'From load' : 'Push / pull',
        color: '#ed9849',
        title: isLoaded ? 'Remove this face from the active load' : 'Apply the active load to this face',
      });
      items.push({
        id: 'load-new',
        code: 'New load',
        label: 'Start here',
        color: '#f59e0b',
        title: 'Create a new separate load starting on this face',
      });
      if (activeLoadFaces.length) {
        items.push({
          id: 'load-clear',
          code: 'Clear',
          label: 'All faces',
          color: '#f87171',
          title: 'Clear all faces on the active load',
        });
      }
    } else if (taskKind === 'print') {
      if (assembly) {
        // Per-instance print beds: only the selected print instance's flat
        // faces can set a bed, and only for bodies opted into layer-aware
        // material. Assemblies have no single build-direction arrow to flip.
        if (isPlane && printBedReady) {
          items.push({
            id: 'print-bed-assembly',
            code: 'Print bed',
            label: 'Bottom face',
            color: '#52d7e3',
            title: 'Set this flat face as the face touching the build plate',
          });
        }
      } else {
        if (isPlane) {
          items.push({
            id: 'print-bed',
            code: 'Print bed',
            label: 'Bottom face',
            color: '#52d7e3',
            title: 'Set this flat face as the face touching the build plate',
          });
        }
        if (physical?.layer_orientation) {
          items.push({
            id: 'print-flip',
            code: 'Flip',
            label: 'Build dir.',
            color: '#f59e0b',
            title: 'Flip the print build-direction arrow',
          });
        }
      }
    } else if (taskKind === 'geometry') {
      if (isPlane) {
        items.push({
          id: 'geom-split',
          code: 'Split face',
          label: 'Grid cut',
          color: '#a78bfa',
          title: assembly
            ? 'Open Face Workshop to split faces on this assembly'
            : 'Open Face Workshop to split this flat face into smaller regions',
        });
      }
      if (isPlane || isCylinder) {
        items.push({
          id: 'geom-align',
          code: 'Align',
          label: 'Set up/axis',
          color: '#52d7e3',
          title: 'Align this face or bore to a study axis',
        });
      }
    } else if (taskKind === 'solver') {
      const isRefined = refinedFaces.includes(faceId);
      items.push({
        id: 'mesh-refine',
        code: isRefined ? 'Unrefine' : 'Refine',
        label: isRefined ? 'Remove' : 'Finer mesh',
        color: '#52d7e3',
        title: isRefined ? 'Remove local mesh refinement from this face' : 'Use a finer mesh on this face',
      });
      if (refinedFaces.length) {
        items.push({
          id: 'mesh-clear',
          code: 'Clear',
          label: 'All refined',
          color: '#f87171',
          title: 'Clear all local face refinements',
        });
      }
    } else if (taskKind === 'connections') {
      // Assembly-only task: geometry and mesh shortcuts that stay useful while
      // reviewing contact pairs, all backed by existing app.js actions. app.js
      // currently keeps the viewport right-click owned by the Connections
      // window's manual-pair gesture, so these slices render only if that
      // ownership ever changes; they stay wired and tested here.
      if (isPlane) {
        items.push({
          id: 'geom-split',
          code: 'Split',
          label: 'Face grid',
          color: '#a78bfa',
          title: 'Open Face Workshop to split this flat face',
        });
      }
      if (refinementEnabled) {
        const isRefined = refinedFaces.includes(faceId);
        items.push({
          id: 'mesh-refine',
          code: isRefined ? 'Unrefine' : 'Refine',
          label: isRefined ? 'Remove' : 'Finer mesh',
          color: '#52d7e3',
          title: isRefined ? 'Remove local mesh refinement from this face' : 'Use a finer mesh on this face',
        });
        if (refinedFaces.length) {
          items.push({
            id: 'mesh-clear',
            code: 'Clear',
            label: 'All refined',
            color: '#f87171',
            title: 'Clear all local face refinements',
          });
        }
      }
    } else if (taskKind == null) {
      // Ledger / overview: quick direct actions on the clicked face
      const isFixed = fixedFaces.includes(faceId);
      items.push({
        id: 'support-fixed',
        code: isFixed ? 'Unfix' : 'Fixed',
        label: 'Support',
        color: '#46b6a6',
        title: isFixed ? 'Remove fixed support from this face' : 'Hold this face completely still',
      });
      const isLoaded = activeLoadFaces.includes(faceId);
      items.push({
        id: 'load-toggle',
        code: isLoaded ? 'Unload' : 'Load',
        label: 'Force face',
        color: '#ed9849',
        title: isLoaded ? 'Remove this face from the primary load' : 'Apply load to this face',
      });
      if (isPlane) {
        items.push({
          id: 'geom-split',
          code: 'Split',
          label: 'Face grid',
          color: '#a78bfa',
          title: 'Split this flat face in Face Workshop',
        });
      }
      const isRefined = refinedFaces.includes(faceId);
      items.push({
        id: 'mesh-refine',
        code: isRefined ? 'Unrefine' : 'Refine',
        label: 'Mesh',
        color: '#52d7e3',
        title: isRefined ? 'Remove local mesh refinement from this face' : 'Use a finer mesh on this face',
      });
    }

    if (assembly) {
      // Body scoping reuses the active task's Ctrl+click match scope, which
      // lives on the task record, so it is only offered while a task is open.
      if (taskKind != null) {
        items.push({
          id: 'body-isolate',
          code: scoped ? 'Un-isolate' : 'Isolate',
          label: scoped ? 'Remove' : 'This body',
          color: '#38bdf8',
          title: scoped
            ? 'Remove this body from the match scope'
            : 'Limit match-picking to this body, like Ctrl+click body scoping',
        });
        if (scopedCount) {
          items.push({
            id: 'body-show-all',
            code: 'Show all',
            label: 'Bodies',
            color: '#94a3b8',
            title: 'Clear the body match scope so every body is pickable again',
          });
        }
      }
      if (taskKind === 'loads' && !['prescribed', 'interference'].includes(ctx.loadMode)) {
        items.push({
          id: 'load-by-id-open',
          code: 'By ID',
          label: 'Type #',
          color: '#94a3b8',
          title: 'Toggle a load by typing its CAD face ID',
        });
      }
    }

    if (canAnnotate) {
      if (items.length === 0) {
        // Material stage or curved face in Print-bed: show Annotate items directly
        return annotationSubmenu(faceLabel).children;
      }
      items.push(annotationSubmenu(faceLabel));
    }

    return spreadAngles(items);
  }

  function open({ anchor, hit, ctx }) {
    if (!hit || hit.faceId == null) return false;
    const items = buildItems(ctx);
    if (!items.length) return false;

    const faceLabel = describeFace(ctx.face, hit.faceId, ctx.bodyName);
    const stageTitles = {
      geometry: 'Geometry',
      material: 'Material',
      print: 'Print bed',
      connections: 'Connections',
      supports: 'Supports',
      loads: 'Loads',
      solver: 'Mesh',
    };
    const title = stageTitles[ctx.taskKind] ?? 'Setup';

    radialMenu.open({
      anchor,
      title,
      subtitle: faceLabel,
      ariaLabel: `${title} actions for ${faceLabel}`,
      note: 'Flick or click an action · Esc to cancel',
      items,
      onSelect: (item) => {
        if (item.id.startsWith('ann-')) {
          callbacks.onCreateAnnotation?.(item.id.slice(4), hit);
          return;
        }
        if (item.id === 'support-by-id-open') {
          const defaultRole = ctx.face?.type === 'Cylinder' ? 'pinned_hole' : 'fixed';
          openFaceIdPopover({ anchor, defaultRole, defaultFaceId: hit.faceId });
          return;
        }
        if (item.id === 'load-by-id-open') {
          openFaceIdPopover({ anchor, mode: 'load', defaultFaceId: hit.faceId });
          return;
        }
        callbacks.onAction?.(item.id, { faceId: hit.faceId, face: ctx.face, hit, anchor });
      },
    });
    return true;
  }

  return {
    open,
    close: () => {
      closeFaceIdPopover();
      radialMenu.close();
    },
    isOpen: () => radialMenu.isOpen() || Boolean(faceIdPopover),
    destroy: () => {
      closeFaceIdPopover();
      radialMenu.destroy();
    },
  };
}
