import { formatCount, formatNumber } from '../number-format.js';
import { el, icon } from './dom.js';
import { groupAssemblyParts, partBaseName } from './assembly.js';
import { CONNECTION_GROUP_COLORS, pairKey, projectConnections } from './connection-groups.js';
import { formatArea, updateRefinement } from './state.js';
import { createGuidedConfirmFooter, createLayerWindowState, DEFAULT_ROW_BATCH, positionOverflowMenu } from './layer-window.js';

/**
 * Illustrator-Layers-style right-side window for Mesh & Sizing, paired with
 * a separate floating Setup Editor window for Local Mesh Refinement and per-part sizing.
 * Hierarchy:
 *  - Local mesh refinement (violet rail) › Refined faces
 *  - Per-body mesh sizing (assembly): Distinct part › Body instances
 */
export function applySuggestedInstanceSizes(model, physical) {
  const sizes = physical?.instance_target_mm ?? {};
  const suggestedEntries = (model?.assembly?.instances ?? [])
    .filter((inst) => Number.isFinite(inst.suggested_mesh_mm) && inst.suggested_mesh_mm > 0)
    .map((inst) => [inst.id, inst.suggested_mesh_mm]);
  const ref = physical?.mesh_refinement;
  const refSize = Number.isFinite(ref?.size_mm) ? ref.size_mm : null;
  const refinedBodies = new Set(
    (ref?.faces ?? [])
      .map((fid) => model?.faces?.find((f) => f.id === fid)?.instance_id)
      .filter((id) => id != null),
  );
  // Start from existing overrides so skipped/conflicting and unsuggested bodies
  // keep their current values when editPhysical replaces instance_target_mm.
  const next = { ...sizes };
  const skipped = [];
  for (const [id, val] of suggestedEntries) {
    if (refSize !== null && refinedBodies.has(id) && val <= refSize) {
      skipped.push(model.assembly.instances.find((i) => i.id === id)?.name ?? `Body ${id}`);
      continue;
    }
    next[id] = val;
  }
  return { next, skipped, refSize };
}

export function createMeshWindow(root, editorRoot, callbacks) {
  let currentModel = null;
  let currentPhysical = null;
  let currentGuided = false;
  let currentOrganization = null;
  let currentRefinementPicking = false;
  let currentRefinementNotice = '';
  let currentScopedBodies = new Set();
  let open = false;
  let collapsed = false;
  let query = '';
  let activeNode = null; // null | { kind: 'refinement', faceId? } | { kind: 'part', name } | { kind: 'instance', name, id }
  let userDismissedEditor = false;
  // Shared ephemeral layer-window state: ui.expanded (nodes), ui.rowLimits,
  // ui.solo (null | { kind: 'refinement' } | { kind: 'part', name } | { kind: 'instance', id }),
  // ui.peek, and ui.neutralClay.
  const ui = createLayerWindowState({ expanded: ['refinement'] });
  let hoveredTarget = null; // null | { kind: 'refinement' } | { kind: 'refined-face', faceId } | { kind: 'part', name } | { kind: 'instance', id }
  let connectionFaceMode = 'both'; // 'both' | 'secondary'
  let lastModelId = null;
  let lastEditorTrigger = null;

  function findTreeRow(node) {
    if (!node) return null;
    const rows = [...root.querySelectorAll('.conn-row[role="treeitem"]')];
    if (node.kind === 'refinement') {
      if (node.faceId != null) {
        const match = rows.find(
          (n) => n.dataset.meshNode === 'refinement-face' && n.dataset.meshFaceId === String(node.faceId),
        );
        if (match) return match;
      }
      return rows.find((n) => n.dataset.meshNode === 'refinement') ?? null;
    }
    if (node.kind === 'instance') {
      const match = rows.find(
        (n) => n.dataset.meshPart === node.name && n.dataset.meshInstanceId === String(node.id),
      );
      if (match) return match;
    }
    return rows.find((n) => n.dataset.meshPart === node.name && !n.dataset.meshInstanceId) ?? null;
  }

  function closeEditor({ restoreFocus = true } = {}) {
    if (!open || !editorRoot || editorRoot.hidden) return false;
    const prevNode = activeNode;
    activeNode = null;
    userDismissedEditor = true;
    if (prevNode?.kind === 'refinement' && currentRefinementPicking) {
      callbacks.setRefinementPicking?.(false);
    }
    render();
    syncOverlay();
    if (restoreFocus) {
      const target = lastEditorTrigger?.isConnected
        ? lastEditorTrigger
        : findTreeRow(prevNode);
      target?.focus?.();
    }
    lastEditorTrigger = null;
    return true;
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !open) return;
    if (ui.closeOverflowOnEscape()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    if (!editorRoot || editorRoot.hidden) return;
    if (document.fullscreenElement || document.querySelector('[popover]:popover-open')) return;
    event.preventDefault();
    closeEditor({ restoreFocus: true });
  }, { capture: true });

  function resetTransient() {
    activeNode = null;
    userDismissedEditor = false;
    ui.reset({ expanded: ['refinement'] });
    hoveredTarget = null;
    lastEditorTrigger = null;
    ui.hideOverflow();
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

  function partsList() {
    if (!currentModel?.assembly) return [];
    const sizes = currentPhysical?.instance_target_mm ?? {};
    let idx = 0;
    return [...groupAssemblyParts(currentModel.assembly.instances)].map(([name, members]) => {
      const ids = members.map(({ id }) => id);
      const values = ids.map((id) => sizes[id] ?? null);
      const same = values.every((v) => v === values[0]);
      const sharedSize = same ? values[0] : null;
      const customCount = values.filter((v) => v != null).length;
      const color = CONNECTION_GROUP_COLORS[idx % CONNECTION_GROUP_COLORS.length];
      idx += 1;
      return { name, members, ids, sharedSize, same, customCount, color };
    });
  }

  function updateInstanceSizes(ids, value) {
    const next = { ...(currentPhysical?.instance_target_mm ?? {}) };
    for (const id of ids) {
      if (value === '' || value == null) delete next[id];
      else next[id] = Number(value);
    }
    callbacks.editPhysical({ instance_target_mm: next });
  }

  function computeOverlay() {
    if (!open || !currentModel || !currentPhysical) return null;
    const patches = [];
    const refinedFaces = currentPhysical.mesh_refinement?.faces ?? [];
    const parts = partsList();
    const target = ui.solo ?? hoveredTarget ?? (activeNode && activeNode.kind !== 'refinement' ? activeNode : null);
    const hoveredRefinement = hoveredTarget?.kind === 'refinement';
    const hoveredRefinedFace = hoveredTarget?.kind === 'refined-face' ? hoveredTarget.faceId : null;
    const selectedRefinedFace = activeNode?.kind === 'refinement' ? (activeNode.faceId ?? null) : null;
    const activeRefinedFace = hoveredRefinedFace ?? (hoveredRefinement ? null : selectedRefinedFace);

    // Highlight Ctrl-selected body scope first so refined faces glow cleanly on top
    if (currentScopedBodies.size && currentModel.assembly && !ui.solo) {
      const scopedFaces = currentModel.faces
        .filter((f) => currentScopedBodies.has(f.instance_id))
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

    // Draw local refinement faces in crisp violet unless soloing a part/body
    if (refinedFaces.length && (!ui.solo || ui.solo.kind === 'refinement')) {
      const focusedRefined = [];
      const regularRefined = [];
      for (const id of refinedFaces) {
        const isHit =
          ui.solo?.kind === 'refinement' ||
          hoveredRefinement ||
          activeRefinedFace === id;
        if (isHit) focusedRefined.push(id);
        else regularRefined.push(id);
      }
      if (regularRefined.length) {
        patches.push({
          faceIds: regularRefined,
          color: '#a78bfa',
          opacityFront: activeRefinedFace != null ? 0.35 : 0.88,
          opacityBack: activeRefinedFace != null ? 0 : 0.24,
          emphasized: false,
        });
      }
      if (focusedRefined.length) {
        patches.push({
          faceIds: focusedRefined,
          color: '#a78bfa',
          opacityFront: 0.94,
          opacityBack: 0.38,
          emphasized: true,
        });
      }
    }

    // Highlight targeted/hovered part or instance bodies on assemblies
    const focusedBodyIds = new Set();
    let highlightColor = '#38bdf8';
    if (target?.kind === 'part') {
      const part = parts.find((p) => p.name === target.name);
      if (part) {
        highlightColor = part.color;
        for (const id of part.ids) focusedBodyIds.add(id);
      }
    } else if (target?.kind === 'instance') {
      focusedBodyIds.add(target.id);
      const part = parts.find((p) => p.ids.includes(target.id));
      if (part) highlightColor = part.color;
    }

    if (focusedBodyIds.size) {
      const bodyFaces = currentModel.faces
        .filter((f) => focusedBodyIds.has(f.instance_id))
        .map((f) => f.id);
      if (bodyFaces.length) {
        patches.push({
          faceIds: bodyFaces,
          color: highlightColor,
          opacityFront: 0.32,
          opacityBack: 0.08,
          emphasized: true,
        });
      }
    }

    let ghostFaceIds = [];
    if ((ui.solo || ui.peek) && focusedBodyIds.size && currentModel.assembly) {
      ghostFaceIds = currentModel.faces
        .filter((f) => !focusedBodyIds.has(f.instance_id))
        .map((f) => f.id);
    } else if (
      (ui.solo?.kind === 'refinement' || (ui.peek && (hoveredRefinement || hoveredRefinedFace != null || selectedRefinedFace != null))) &&
      refinedFaces.length
    ) {
      const keepSet = activeRefinedFace != null && !hoveredRefinement && ui.solo?.kind !== 'refinement'
        ? new Set([activeRefinedFace])
        : new Set(refinedFaces);
      ghostFaceIds = currentModel.faces
        .filter((f) => !keepSet.has(f.id))
        .map((f) => f.id);
    }

    return {
      patches,
      primaryOutlines: null,
      ghostFaceIds,
      ghostOpacity: 0.16,
    };
  }

  function syncOverlay() {
    callbacks.setOverlay(computeOverlay());
  }

  function renderHeader(parts) {
    const refinedCount = currentPhysical?.mesh_refinement?.faces?.length ?? 0;
    const customBodies = Object.keys(currentPhysical?.instance_target_mm ?? {}).length;
    const scopedCount = currentScopedBodies.size;
    const subtitle = [
      `${formatNumber(currentPhysical?.mesh_mm, 2)} mm global`,
      refinedCount ? `${refinedCount} refined` : null,
      customBodies ? `${formatCount(customBodies)} body override${customBodies === 1 ? '' : 's'}` : null,
    ].filter(Boolean).join(' · ');

    const head = el('div', { class: 'conn-win-head' }, [
      el('div', { class: 'conn-win-title-wrap' }, [
        el('div', { class: 'conn-win-title', text: 'Mesh & solver' }),
        el('div', { class: 'conn-win-subtitle', text: subtitle }),
      ]),
      el('div', { class: 'conn-win-head-actions' }, [
        scopedCount
          ? el('button', {
              type: 'button',
              class: 'tool-btn conn-scope-badge',
              title: 'Shift + left-click matches only within these Ctrl-selected bodies · click to clear scope',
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
          : parts.length
            ? el('button', {
                type: 'button',
                class: `tool-btn conn-foot-btn${ui.peek ? ' active' : ''}`,
                'aria-pressed': String(ui.peek),
                title: 'Ghost other bodies when targeting a part for mesh sizing',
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
          'data-glossary': 'choosing-mesh-size',
          'aria-label': 'Help choosing mesh size',
          title: 'Help choosing mesh size',
        }, [icon('circle-question-mark', { size: 13 })]),
        (() => {
          const overflowBtn = el('button', {
            type: 'button',
            class: 'tool-btn conn-icon-btn',
            title: 'Mesh window menu',
            'aria-label': 'Mesh window menu',
            'aria-expanded': 'false',
            popovertarget: 'meshOverflowMenu',
          }, [icon('ellipsis-vertical', { size: 15 })]);
          ui.overflowBtn = overflowBtn;
          return overflowBtn;
        })(),
        el('button', {
          type: 'button',
          class: 'tool-btn conn-icon-btn',
          title: collapsed ? 'Expand Mesh window' : 'Collapse Mesh window',
          'aria-label': collapsed ? 'Expand Mesh window' : 'Collapse Mesh window',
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
      id: 'meshOverflowMenu',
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
        text: 'Clear all per-body mesh overrides',
        onclick: () => {
          if (menu.matches(':popover-open')) menu.hidePopover();
          callbacks.editPhysical({ instance_target_mm: {} });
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

  function renderTree(parts) {
    const tree = el('div', { class: 'conn-tree', role: 'tree', 'aria-label': 'Mesh sizing layers' });
    const refinement = currentPhysical?.mesh_refinement;
    const refinedFaces = refinement?.faces ?? [];
    const q = query.trim().toLowerCase();

    // Layer 1: Local mesh refinement
    const refinementTitleMatches = !q || 'local mesh refinement'.includes(q) || 'refinement'.includes(q);
    const matchingRefinedFaces = q && !refinementTitleMatches
      ? refinedFaces.filter((faceId) => String(faceId).includes(q) || faceLabel(faceId).toLowerCase().includes(q))
      : refinedFaces;
    const showRefinement = !q || refinementTitleMatches || matchingRefinedFaces.length > 0;

    if (showRefinement) {
      const refExpanded = ui.expanded.has('refinement');
      const refSelected = activeNode?.kind === 'refinement' && activeNode.faceId == null;
      const hasSelectedRefinedChild = activeNode?.kind === 'refinement' && activeNode.faceId != null;
      const refSolo = ui.solo?.kind === 'refinement';
      const refRail = el('span', { class: 'conn-color-rail' });
      const refDot = el('span', { class: 'conn-target-dot' });

      const refRow = el('div', {
        class: `conn-row conn-group-row${refSelected ? ' is-selected' : ''}${hasSelectedRefinedChild ? ' has-selected-child' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        'aria-expanded': String(refExpanded),
        dataset: { meshNode: 'refinement' },
      }, [
        el('button', {
          type: 'button',
          class: `conn-eye-btn${refSolo ? ' solo on' : ' on'}`,
          'aria-pressed': String(refSolo),
          title: refSolo ? 'Solo active · click to exit' : 'Solo refined faces',
          'aria-label': 'Solo refined faces',
          onclick: (event) => {
            event.stopPropagation();
            ui.solo = refSolo ? null : { kind: 'refinement' };
            render();
            syncOverlay();
          },
        }, [icon('focus', { size: 13 })]),
        el('button', {
          type: 'button',
          class: 'conn-twisty',
          'aria-label': refExpanded ? 'Collapse Local mesh refinement' : 'Expand Local mesh refinement',
          onclick: (event) => {
            event.stopPropagation();
            if (refExpanded) ui.expanded.delete('refinement');
            else ui.expanded.add('refinement');
            renderBody();
          },
        }, [icon(refExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
        refRail,
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-group-name', text: 'Local mesh refinement' }),
          el('span', {
            class: 'conn-row-meta',
            text: refinement
              ? `${formatNumber(refinement.size_mm, 2)} mm · ${formatCount(refinedFaces.length)} ${refinedFaces.length === 1 ? 'face' : 'faces'}`
              : 'Off',
          }),
        ]),
        ...(refinement ? [
          el('button', {
            type: 'button',
            class: 'conn-inline-clear',
            text: 'Off',
            title: 'Disable local mesh refinement',
            'aria-label': 'Disable local mesh refinement',
            onclick: (event) => {
              event.stopPropagation();
              activeNode = null;
              userDismissedEditor = true;
              lastEditorTrigger = null;
              if (currentRefinementPicking) callbacks.setRefinementPicking?.(false);
              callbacks.setRefinementEnabled?.(false);
              render();
              syncOverlay();
            },
          }),
        ] : []),
        el('span', { class: `conn-target-btn${refSelected ? ' selected' : hasSelectedRefinedChild ? ' partial' : ''}` }, [refDot]),
      ]);
      refRow.style.setProperty('--row-color', 'var(--violet-accent)');
      refRow.addEventListener('click', () => {
        if (refSelected) {
          activeNode = null;
          userDismissedEditor = true;
          lastEditorTrigger = null;
          if (currentRefinementPicking) callbacks.setRefinementPicking?.(false);
        } else {
          lastEditorTrigger = refRow;
          activeNode = { kind: 'refinement' };
          userDismissedEditor = false;
          if (!currentPhysical?.mesh_refinement) {
            callbacks.setRefinementEnabled?.(true);
          } else if (!currentRefinementPicking) {
            callbacks.setRefinementPicking?.(true);
          }
        }
        render();
        syncOverlay();
      });
      refRow.addEventListener('keydown', (event) => {
        if (event.target !== refRow) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (event.key === ' ') event.preventDefault();
        refRow.click();
        findTreeRow({ kind: 'refinement' })?.focus?.();
      });
      refRow.addEventListener('mouseenter', () => {
        hoveredTarget = { kind: 'refinement' };
        syncOverlay();
      });
      refRow.addEventListener('mouseleave', () => {
        if (hoveredTarget?.kind === 'refinement') {
          hoveredTarget = null;
          syncOverlay();
        }
      });
      tree.append(refRow);

      if (refExpanded && matchingRefinedFaces.length) {
        for (const faceId of matchingRefinedFaces) {
          const isRefChildSelected = activeNode?.kind === 'refinement' && activeNode.faceId === faceId;
          const childRail = el('span', { class: 'conn-color-rail conn-color-rail-child' });
          const refinedRow = el('div', {
            class: `conn-row conn-pair-row${isRefChildSelected ? ' is-selected' : ''}`,
            role: 'treeitem',
            tabindex: '0',
            dataset: { meshNode: 'refinement-face', meshFaceId: String(faceId) },
          }, [
            el('span', { class: 'conn-eye-spacer' }),
            childRail,
            el('div', { class: 'conn-row-main' }, [
              el('span', { class: 'conn-pair-name', text: faceLabel(faceId) }),
            ]),
            el('button', {
              type: 'button',
              class: 'chip-del',
              title: 'Remove refined face',
              'aria-label': `Remove refined face ${faceId}`,
              onclick: (event) => {
                event.stopPropagation();
                callbacks.toggleRefinedFace(faceId, false);
              },
            }, [icon('x', { size: 12 })]),
          ]);
          refinedRow.style.setProperty('--row-color', 'var(--violet-accent)');
          refinedRow.addEventListener('click', () => {
            const wasRefinement = activeNode?.kind === 'refinement';
            lastEditorTrigger = refinedRow;
            activeNode = { kind: 'refinement', faceId };
            userDismissedEditor = false;
            if (!wasRefinement && currentPhysical?.mesh_refinement && !currentRefinementPicking) {
              callbacks.setRefinementPicking?.(true);
            }
            render();
            syncOverlay();
          });
          refinedRow.addEventListener('keydown', (event) => {
            if (event.target !== refinedRow) return;
            if (event.key !== 'Enter' && event.key !== ' ') return;
            if (event.key === ' ') event.preventDefault();
            refinedRow.click();
            findTreeRow({ kind: 'refinement', faceId })?.focus?.();
          });
          refinedRow.addEventListener('mouseenter', () => {
            hoveredTarget = { kind: 'refined-face', faceId };
            syncOverlay();
          });
          refinedRow.addEventListener('mouseleave', () => {
            if (hoveredTarget?.kind === 'refined-face' && hoveredTarget.faceId === faceId) {
              hoveredTarget = null;
              syncOverlay();
            }
          });
          tree.append(refinedRow);
        }
      }
    }

    // Assembly per-body mesh sizing layers
    const sizes = currentPhysical?.instance_target_mm ?? {};
    const suggestedEntries = (currentModel?.assembly?.instances ?? [])
      .filter((inst) => Number.isFinite(inst.suggested_mesh_mm) && inst.suggested_mesh_mm > 0)
      .map((inst) => [inst.id, inst.suggested_mesh_mm]);
    if (suggestedEntries.length) {
      const hasOverride = Object.keys(sizes).length > 0;
      const matchesSuggested = suggestedEntries.every(([id, val]) => {
        const current = sizes[id];
        return Number.isFinite(current) && Math.abs(current - val) <= 0.005;
      }) && Object.keys(sizes).length === suggestedEntries.length;
      const strip = el('div', { class: 'conn-insp-actions mesh-suggest-strip' }, [
        ...(!matchesSuggested ? [
          el('button', {
            type: 'button',
            class: 'tool-btn',
            text: 'Use suggested per-body sizes',
            title: 'Apply each body’s characteristic-thickness suggestion as an explicit per-body override',
            onclick: () => {
              const { next, skipped, refSize } = applySuggestedInstanceSizes(currentModel, currentPhysical);
              if (skipped.length) {
                callbacks.toast?.(
                  `Skipped ${skipped.join(', ')} because local refinement (${formatNumber(refSize, 2)} mm) must stay finer than its body target.`,
                  'warning',
                );
              }
              callbacks.editPhysical({ instance_target_mm: next });
            },
          }),
        ] : []),
        ...(hasOverride ? [
          el('button', {
            type: 'button',
            class: 'tool-btn',
            text: 'Reset all',
            title: 'Clear all per-body overrides and use the global mesh size',
            onclick: () => callbacks.editPhysical({ instance_target_mm: {} }),
          }),
        ] : []),
      ]);
      if (strip.children.length) tree.append(strip);
    }
    for (const part of parts) {
      const partMatches = !q || part.name.toLowerCase().includes(q);
      const matchingMembers = q && !partMatches
        ? part.members.filter(({ id, name }) =>
            partBaseName(name).toLowerCase().includes(q) ||
            name.toLowerCase().includes(q) ||
            String(id).includes(q))
        : part.members;
      if (q && !partMatches && !matchingMembers.length) continue;
      const key = `part:${part.name}`;
      const isExpanded = ui.expanded.has(key);
      const isSelected = activeNode?.kind === 'part' && activeNode.name === part.name;
      const hasSelectedChild = activeNode?.kind === 'instance' && activeNode.name === part.name;
      const isSolo = ui.solo?.kind === 'part' && ui.solo.name === part.name;

      const rail = el('span', { class: 'conn-color-rail' });
      const dot = el('span', { class: 'conn-target-dot' });

      const metaChildren = part.sharedSize != null
        ? [
            `${formatNumber(part.sharedSize, 2)} mm `,
            icon('star', { size: 11, class: 'conn-custom-star', title: 'Custom per-part mesh size' }),
          ]
        : [part.customCount ? `Mixed (${part.customCount} custom)` : 'Global'];

      const row = el('div', {
        class: `conn-row conn-group-row${isSelected ? ' is-selected' : ''}${hasSelectedChild ? ' has-selected-child' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        'aria-expanded': String(isExpanded),
        dataset: { meshPart: part.name },
      }, [
        el('button', {
          type: 'button',
          class: `conn-eye-btn${isSolo ? ' solo on' : ' on'}`,
          'aria-pressed': String(isSolo),
          title: isSolo ? 'Solo active · click to exit' : 'Solo this part',
          'aria-label': `Solo ${part.name}`,
          onclick: (event) => {
            event.stopPropagation();
            ui.solo = isSolo ? null : { kind: 'part', name: part.name };
            render();
            syncOverlay();
          },
        }, [icon('focus', { size: 13 })]),
        el('button', {
          type: 'button',
          class: 'conn-twisty',
          'aria-label': isExpanded ? `Collapse ${part.name}` : `Expand ${part.name}`,
          onclick: (event) => {
            event.stopPropagation();
            if (isExpanded) ui.expanded.delete(key);
            else ui.expanded.add(key);
            renderBody();
          },
        }, [icon(isExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
        rail,
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-group-name', text: `${part.name} (${formatCount(part.ids.length)})` }),
          el('span', { class: 'conn-row-meta' }, metaChildren),
        ]),
        el('span', { class: `conn-target-btn${isSelected ? ' selected' : hasSelectedChild ? ' partial' : ''}` }, [dot]),
      ]);
      row.style.setProperty('--row-color', part.color);
      row.addEventListener('click', () => {
        if (isSelected) {
          activeNode = null;
          userDismissedEditor = true;
          lastEditorTrigger = null;
        } else {
          lastEditorTrigger = row;
          activeNode = { kind: 'part', name: part.name };
          userDismissedEditor = false;
          if (currentRefinementPicking) callbacks.setRefinementPicking?.(false);
        }
        render();
        syncOverlay();
      });
      row.addEventListener('keydown', (event) => {
        if (event.target !== row) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (event.key === ' ') event.preventDefault();
        row.click();
        findTreeRow({ kind: 'part', name: part.name })?.focus?.();
      });
      row.addEventListener('mouseenter', () => {
        hoveredTarget = { kind: 'part', name: part.name };
        syncOverlay();
      });
      row.addEventListener('mouseleave', () => {
        if (hoveredTarget?.kind === 'part' && hoveredTarget.name === part.name) {
          hoveredTarget = null;
          syncOverlay();
        }
      });
      tree.append(row);

      if (isExpanded) {
        const limit = ui.rowLimit(part.name);
        for (const member of matchingMembers.slice(0, limit)) {
          const customSize = sizes[member.id];
          const childSelected = activeNode?.kind === 'instance' && activeNode.id === member.id;
          const childScoped = currentScopedBodies.has(member.id);
          const childRail = el('span', { class: 'conn-color-rail conn-color-rail-child' });
          const sq = el('span', { class: `conn-target-square${childSelected ? ' selected' : ''}` });

          const childRow = el('div', {
            class: `conn-row conn-pair-row${childSelected ? ' is-selected' : ''}${childScoped ? ' is-scoped' : ''}`,
            role: 'treeitem',
            tabindex: '0',
            title: 'Click: edit body mesh · Ctrl + left-click: toggle body in Shift-match scope',
            dataset: { meshPart: part.name, meshInstanceId: String(member.id) },
          }, [
            el('span', { class: 'conn-eye-spacer' }),
            childRail,
            el('div', { class: 'conn-row-main' }, [
              el('span', { class: 'conn-pair-name', text: `${partBaseName(member.name)} #${member.id}` }),
              el('span', { class: 'conn-row-meta' }, customSize != null
                ? [
                    `${formatNumber(customSize, 2)} mm `,
                    icon('star', { size: 11, class: 'conn-custom-star', title: 'Custom per-body mesh size' }),
                  ]
                : ['Global']),
            ]),
            el('span', { class: 'conn-target-btn' }, [sq]),
          ]);
          childRow.style.setProperty('--row-color', part.color);
          childRow.addEventListener('click', (event) => {
            if (event.ctrlKey || event.metaKey) {
              callbacks.toggleScopedBodyId?.(member.id);
              return;
            }
            lastEditorTrigger = childRow;
            activeNode = { kind: 'instance', name: part.name, id: member.id };
            userDismissedEditor = false;
            if (currentRefinementPicking) callbacks.setRefinementPicking?.(false);
            render();
            syncOverlay();
          });
          childRow.addEventListener('keydown', (event) => {
            if (event.target !== childRow) return;
            if (event.key !== 'Enter' && event.key !== ' ') return;
            if (event.key === ' ') event.preventDefault();
            childRow.click();
            findTreeRow({ kind: 'instance', name: part.name, id: member.id })?.focus?.();
          });
          childRow.addEventListener('mouseenter', () => {
            hoveredTarget = { kind: 'instance', id: member.id };
            syncOverlay();
          });
          childRow.addEventListener('mouseleave', () => {
            if (hoveredTarget?.kind === 'instance' && hoveredTarget.id === member.id) {
              hoveredTarget = null;
              syncOverlay();
            }
          });
          tree.append(childRow);
        }
        if (matchingMembers.length > limit) {
          tree.append(el('button', {
            type: 'button',
            class: 'conn-more-btn',
            text: `Show ${Math.min(DEFAULT_ROW_BATCH, matchingMembers.length - limit)} more…`,
            onclick: () => {
              ui.showMoreRows(part.name);
              renderBody();
            },
          }));
        }
      }
    }
    if (!tree.childElementCount) {
      tree.append(el('p', {
        class: 'hint conn-empty',
        text: query.trim()
          ? `No items match "${query.trim()}".`
          : 'No mesh layers available.',
      }));
    }
    return tree;
  }

  function showEditor(head, body, footer = null) {
    if (editorRoot.hidden && !lastEditorTrigger) {
      const activeEl = document.activeElement;
      if (activeEl && activeEl !== document.body && !editorRoot.contains(activeEl)) {
        lastEditorTrigger = activeEl;
      }
    }
    editorRoot.hidden = false;
    editorRoot.replaceChildren(...[head, body, footer].filter(Boolean));
  }

  function renderEditorWindow(parts) {
    if (!editorRoot) return;
    if (!open || !activeNode) {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
      return;
    }

    const closeBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-icon-btn',
      'aria-label': 'Close mesh configuration window',
      title: 'Close',
      onclick: () => closeEditor({ restoreFocus: true }),
    }, [icon('x', { size: 14 })]);

    if (activeNode.kind === 'refinement') {
      const refinement = currentPhysical?.mesh_refinement;
      const refinedFaces = refinement?.faces ?? [];
      const swatchDot = el('span', { class: 'mat-editor-swatch' });
      swatchDot.style.setProperty('--row-color', 'var(--violet-accent)');

      const head = el('div', { class: 'mat-editor-head' }, [
        el('div', { class: 'mat-editor-title-wrap' }, [
          el('div', { class: 'mat-editor-kicker' }, [
            swatchDot,
            el('span', {
              class: 'conn-insp-tag',
              text: refinement
                ? `Local refinement · ${formatCount(refinedFaces.length)} ${refinedFaces.length === 1 ? 'face' : 'faces'}`
                : 'Local refinement · off',
            }),
            el('button', {
              type: 'button',
              class: 'help-q summary-help-q',
              'data-glossary': 'local-refinement',
              'aria-label': 'Explain local mesh refinement in the glossary',
              title: 'Explain local mesh refinement',
            }, [icon('circle-question-mark', { size: 13 })]),
          ]),
          el('div', { class: 'mat-editor-title', text: 'Local mesh refinement' }),
        ]),
        el('div', { class: 'mat-editor-head-actions' }, [
          activeNode.faceId != null
            ? el('button', {
                type: 'button',
                class: 'text-button conn-breadcrumb',
                onclick: () => {
                  activeNode = { kind: 'refinement' };
                  render();
                  syncOverlay();
                },
              }, ['All refined faces', icon('arrow-up-right', { size: 12 })])
            : null,
          closeBtn,
        ]),
      ]);

      const body = el('div', { class: 'mat-editor-body' }, [
        activeNode.faceId != null
          ? el('p', { class: 'hint', text: `Focused face: ${faceLabel(activeNode.faceId)}` })
          : null,
      ].filter(Boolean));

      if (refinement) {
        const sizeInput = el('input', {
          type: 'number', min: 0.01, step: 'any', class: 'form-control support-matrix-num',
          'aria-label': 'Local mesh size (mm)',
          value: refinement.size_mm,
        });
        sizeInput.addEventListener('change', () => {
          if (sizeInput.valueAsNumber > 0) {
            callbacks.editPhysical((physical) => updateRefinement(physical, { size_mm: sizeInput.valueAsNumber }));
          }
        });
        const distInput = el('input', {
          type: 'number', min: 0.01, step: 'any', class: 'form-control support-matrix-num',
          'aria-label': 'Transition distance (mm)',
          value: refinement.distance_mm,
        });
        distInput.addEventListener('change', () => {
          if (distInput.valueAsNumber > 0) {
            callbacks.editPhysical((physical) => updateRefinement(physical, { distance_mm: distInput.valueAsNumber }));
          }
        });
        const idInput = el('input', {
          type: 'number', min: 1, step: 1, class: 'form-control',
          placeholder: 'CAD face ID', 'aria-label': 'Toggle refinement face by ID',
        });
        const submitRefinedFace = () => {
          if (Number.isInteger(idInput.valueAsNumber) && idInput.valueAsNumber > 0) {
            callbacks.toggleRefinedFace(idInput.valueAsNumber, false);
            idInput.value = '';
          }
        };
        idInput.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            submitRefinedFace();
          }
        });

        const matrix = el('table', { class: 'setup-prop-matrix support-prop-matrix' }, [
          el('tbody', {}, [
            el('tr', {}, [
              el('th', { class: 'setup-matrix-label', text: 'Local size' }),
              el('td', { class: 'support-matrix-cell support-matrix-inline' }, [
                sizeInput,
                el('span', { class: 'hint', text: `mm (< ${formatNumber(currentPhysical.mesh_mm, 2)})` }),
              ]),
            ]),
            el('tr', {}, [
              el('th', { class: 'setup-matrix-label', text: 'Transition' }),
              el('td', { class: 'support-matrix-cell support-matrix-inline' }, [
                distInput,
                el('span', { class: 'hint', text: 'mm' }),
              ]),
            ]),
          ]),
        ]);

        body.append(...[
          matrix,
          el('p', {
            class: 'hint conn-physics-note',
            text: currentModel?.assembly
              ? 'Left-click faces in 3D · Shift to match symmetric faces · Ctrl to scope bodies · Alt to clear.'
              : 'Left-click faces in 3D · Shift to match symmetric faces · Alt to clear.',
          }),
          currentScopedBodies.size
            ? el('div', { class: 'setup-task-actions' }, [
                el('span', {
                  class: 'hint',
                  text: `Match scope: ${formatCount(currentScopedBodies.size)} ${currentScopedBodies.size === 1 ? 'body' : 'bodies'} selected`,
                }),
                el('button', {
                  type: 'button',
                  class: 'tool-btn conn-scope-badge',
                  onclick: () => callbacks.clearScopedBodies?.(),
                }, ['Clear scope', icon('x', { size: 12 })]),
              ])
            : null,
          currentRefinementNotice
            ? el('p', { class: 'hint', role: 'status', text: currentRefinementNotice })
            : null,
          el('div', { class: 'conn-insp-actions' }, [
            el('button', {
              type: 'button',
              class: 'tool-btn',
              disabled: refinement.faces.length ? null : '',
              text: 'Clear faces',
              onclick: () => callbacks.clearRefinementFaces(),
            }),
            el('button', {
              type: 'button',
              class: 'tool-btn',
              text: 'Turn off',
              onclick: () => {
                callbacks.setRefinementEnabled(false);
                closeEditor({ restoreFocus: true });
              },
            }),
          ]),
          el('details', { class: 'conn-manual-ids' }, [
            el('summary', { text: 'Assign by CAD face ID' }),
            el('div', { class: 'setup-task-actions' }, [
              idInput,
              el('button', {
                type: 'button',
                class: 'tool-btn',
                text: 'Toggle',
                onclick: submitRefinedFace,
              }),
            ]),
          ]),
        ].filter(Boolean));

        const configuredConnections = currentPhysical?.connections ?? [];
        if (currentModel?.assembly && configuredConnections.length) {
          const savedByKey = new Map(configuredConnections.map((pair) => [pairKey(pair), pair]));
          const projection = projectConnections(
            currentModel,
            currentPhysical,
            currentOrganization,
          );
          const facesForPairs = (pairs) => {
            const set = new Set();
            for (const pair of pairs) {
              const sec = pair?.secondaryFaceRef?.face_id;
              const pri = pair?.primaryFaceRef?.face_id;
              if (Number.isInteger(sec) && sec > 0) set.add(sec);
              if (connectionFaceMode === 'both' && Number.isInteger(pri) && pri > 0) set.add(pri);
            }
            return [...set];
          };
          const refinedSet = new Set(refinedFaces);
          const applyConnectionFaces = (targetFaces, add) => {
            callbacks.editPhysical((physical) => {
              if (!physical.mesh_refinement) return physical;
              const next = new Set(physical.mesh_refinement?.faces ?? []);
              for (const faceId of targetFaces) {
                if (add) next.add(faceId);
                else next.delete(faceId);
              }
              return {
                ...physical,
                mesh_refinement: { ...physical.mesh_refinement, faces: [...next].sort((a, b) => a - b) },
              };
            });
          };
          const makeTargetRow = (label, color, pairs) => {
            const targetFaces = facesForPairs(pairs);
            if (!targetFaces.length) return null;
            const included = targetFaces.filter((id) => refinedSet.has(id)).length;
            const allIncluded = included === targetFaces.length;
            const dot = el('span', { class: 'mat-editor-swatch' });
            dot.style.setProperty('--row-color', color);
            return el('div', { class: 'mesh-conn-target-row' }, [
              dot,
              el('div', { class: 'mesh-conn-target-main' }, [
                el('span', { class: 'mesh-conn-target-name', text: label }),
                el('span', {
                  class: 'conn-row-meta',
                  text: `${included}/${formatCount(targetFaces.length)} ${targetFaces.length === 1 ? 'face' : 'faces'} refined`,
                }),
              ]),
              el('button', {
                type: 'button',
                class: `tool-btn${allIncluded ? ' setup-confirm' : ''}`,
                text: allIncluded ? 'Remove' : 'Add',
                onclick: () => applyConnectionFaces(targetFaces, !allIncluded),
              }),
            ]);
          };

          const contactPairs = configuredConnections.filter((p) => p.behavior === 'contact');
          const groupRows = projection.groups
            .map((group) => {
              const pairs = group.pairs
                .map((entry) => savedByKey.get(entry.key))
                .filter(Boolean);
              return makeTargetRow(group.name, group.color, pairs);
            })
            .filter(Boolean);
          const allContactRow = contactPairs.length
            ? makeTargetRow('All contact pairs', 'var(--teal-bright)', contactPairs)
            : null;
          const modeBar = el('div', { class: 'conn-filter-bar' }, [
            ['both', 'Both faces'],
            ['secondary', 'Secondary only'],
          ].map(([mode, text]) => el('button', {
            type: 'button',
            class: `conn-filter-pill${connectionFaceMode === mode ? ' active' : ''}`,
            'aria-pressed': String(connectionFaceMode === mode),
            text,
            onclick: () => {
              connectionFaceMode = mode;
              renderBody();
            },
          })));

          body.append(
            el('details', { class: 'conn-manual-ids mesh-conn-targets', open: '' }, [
              el('summary', { text: 'Refine from connections' }),
              el('div', { class: 'mesh-conn-targets-body' }, [
                modeBar,
                allContactRow,
                ...groupRows,
              ].filter(Boolean)),
            ]),
          );
        }
      }
      const footer = createGuidedConfirmFooter({
        guided: true,
        ready: !refinement || refinedFaces.length > 0,
        reason: 'Left-click or right-click a face in 3D to refine it.',
        onConfirm: () => closeEditor({ restoreFocus: true }),
      });
      showEditor(head, body, footer);
      return;
    }

    const sizes = currentPhysical?.instance_target_mm ?? {};
    const isInstance = activeNode.kind === 'instance';
    const part = parts.find((p) => p.name === activeNode.name);
    if (!part) {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
      return;
    }
    const ids = isInstance ? [activeNode.id] : part.ids;
    const currentVal = isInstance ? sizes[activeNode.id] : part.sharedSize;

    const sizeInput = el('input', {
      type: 'number', min: 0.001, max: 10000, step: 'any', class: 'form-control',
      placeholder: `Global (${formatNumber(currentPhysical.mesh_mm, 2)} mm)`,
      value: currentVal ?? '',
    });
    sizeInput.addEventListener('change', () => {
      if (sizeInput.value === '') updateInstanceSizes(ids, '');
      else if (sizeInput.checkValidity() && Number.isFinite(sizeInput.valueAsNumber)) {
        updateInstanceSizes(ids, sizeInput.valueAsNumber);
      }
    });

    const swatchDot = el('span', { class: 'mat-editor-swatch' });
    swatchDot.style.setProperty('--row-color', part.color);

    const head = el('div', { class: 'mat-editor-head' }, [
      el('div', { class: 'mat-editor-title-wrap' }, [
        el('div', { class: 'mat-editor-kicker' }, [
          swatchDot,
          el('span', {
            class: 'conn-insp-tag',
            text: isInstance
              ? `Body mesh · #${activeNode.id}`
              : `Part mesh · ${formatCount(part.ids.length)} ${part.ids.length === 1 ? 'body' : 'bodies'}`,
          }),
        ]),
        el('div', {
          class: 'mat-editor-title',
          text: isInstance ? `${part.name} #${activeNode.id}` : part.name,
        }),
      ]),
      el('div', { class: 'mat-editor-head-actions' }, [
        isInstance
          ? el('button', {
              type: 'button',
              class: 'text-button conn-breadcrumb',
              onclick: () => {
                activeNode = { kind: 'part', name: part.name };
                render();
                syncOverlay();
              },
            }, [`All ${part.name}`, icon('arrow-up-right', { size: 12 })])
          : null,
        closeBtn,
      ]),
    ]);

    const body = el('div', { class: 'mat-editor-body' }, [
      el('label', { class: 'field-label' }, ['Target mesh size · mm (blank = global)', sizeInput]),
      el('div', { class: 'conn-insp-actions' }, [
        el('button', {
          type: 'button',
          class: 'tool-btn',
          disabled: ids.some((id) => sizes[id] != null) ? null : '',
          text: 'Reset to global target',
          onclick: () => updateInstanceSizes(ids, ''),
        }),
      ]),
    ]);

    showEditor(head, body);
  }

  let bodyContainer = null;

  function renderBody() {
    if (!bodyContainer || !currentModel || !currentPhysical) return;
    const parts = partsList();
    const prevScroll = bodyContainer.querySelector('.conn-tree')?.scrollTop ?? 0;
    const tree = renderTree(parts);
    bodyContainer.replaceChildren(tree);
    tree.scrollTop = prevScroll;
    renderEditorWindow(parts);
  }

  function render() {
    if (!open || !currentModel || !currentPhysical) return;
    const reopenMenu = ui.prepareRender();
    const parts = partsList();
    root.classList.toggle('collapsed', collapsed);
    if (collapsed) {
      root.replaceChildren(renderHeader(parts));
      if (reopenMenu) ui.reopenOverflow();
      renderEditorWindow(parts);
      return;
    }
    const prevScroll = root.querySelector('.conn-tree')?.scrollTop ?? 0;
    const toolbar = parts.length
      ? el('div', { class: 'conn-toolbar' }, [
          (() => {
            const search = el('input', {
              type: 'search',
              class: 'form-control conn-search',
              placeholder: 'Filter parts or body #…',
              'aria-label': 'Filter parts',
              value: query,
            });
            search.addEventListener('input', () => {
              query = search.value;
              renderBody();
            });
            return search;
          })(),
        ])
      : null;
    bodyContainer = el('div', { class: 'conn-win-body' });
    renderBody();
    root.replaceChildren(...[renderHeader(parts), toolbar, bodyContainer].filter(Boolean));
    if (reopenMenu) ui.reopenOverflow();
    const tree = bodyContainer.querySelector('.conn-tree');
    if (tree) tree.scrollTop = prevScroll;
  }

  return {
    render(state) {
      const shouldOpen = Boolean(
        state.mode === 'setup' &&
        state.setupTask?.kind === 'solver' &&
        state.model &&
        state.draft?.physical,
      );
      const modelId = state.geometry?.model_id ?? state.model?.name ?? null;
      if (modelId !== lastModelId) {
        lastModelId = modelId;
        resetTransient();
      }
      const justOpened = shouldOpen && !open;
      open = shouldOpen;
      if (!open) {
        ui.forgetOverflow();
        lastEditorTrigger = null;
        currentModel = null;
        currentPhysical = null;
        currentOrganization = null;
        if (editorRoot && !['geometry', 'material', 'print', 'connections', 'supports', 'loads'].includes(state.setupTask?.kind)) {
          editorRoot.hidden = true;
          editorRoot.textContent = '';
        }
        return false;
      }
      if (justOpened) {
        userDismissedEditor = false;
        activeNode = null;
      }
      currentModel = state.model;
      currentPhysical = state.draft.physical;
      currentOrganization = state.draft.connectionOrganization ?? null;
      currentRefinementPicking = Boolean(state.refinementPickActive);
      currentRefinementNotice = state.setupTask?.refinementNotice ?? '';
      currentGuided = Boolean(state.setupTask?.guided);
      currentScopedBodies = state.setupTask?.scopedBodyIds ?? new Set();
      if (activeNode?.kind === 'refinement' && activeNode.faceId != null) {
        const refinedFaces = currentPhysical.mesh_refinement?.faces ?? [];
        if (!refinedFaces.includes(activeNode.faceId)) {
          activeNode = { kind: 'refinement' };
        }
      }
      render();
      syncOverlay();
      if (
        justOpened &&
        activeNode?.kind === 'refinement' &&
        currentPhysical?.mesh_refinement &&
        !currentRefinementPicking
      ) {
        callbacks.setRefinementPicking?.(true);
      }
      return true;
    },
    useNeutralClay: () => ui.neutralClay,
    syncOverlay,
    openRefinementEditor() {
      if (!open) return;
      activeNode = { kind: 'refinement' };
      userDismissedEditor = false;
      ui.expanded.add('refinement');
      render();
      syncOverlay();
    },
    closeEditor: () => closeEditor({ restoreFocus: true }),
    resetSession() {
      ui.solo = null;
      hoveredTarget = null;
      query = '';
      ui.peek = true;
      ui.neutralClay = true;
      activeNode = null;
      userDismissedEditor = false;
      lastEditorTrigger = null;
      ui.hideOverflow();
      if (editorRoot) {
        editorRoot.hidden = true;
        editorRoot.textContent = '';
      }
    },
  };
}
