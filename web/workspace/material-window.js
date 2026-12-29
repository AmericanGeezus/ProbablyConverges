import { formatCount } from '../number-format.js';
import { el, icon } from './dom.js';
import { groupAssemblyParts, partBaseName } from './assembly.js';
import { bodyMaterialOptions } from './assembly-material-options.js';
import { createMaterialResponseControls } from './material-response.js';
import { createMaterialPickerButton } from './material-picker.js';
import { createMaterialAppearanceControls } from './material-appearance.js';
import { assignAssemblyMaterial } from './state.js';
import { provenanceDetails } from './provenance.js';
import { createAppearanceBrush } from './appearance-brush.js';
import { createLayerWindowState, DEFAULT_ROW_BATCH, positionOverflowMenu } from './layer-window.js';

/**
 * Illustrator-Layers-style right-side window for Assembly Materials, paired with
 * a separate floating Material Selection window so material inputs stand out clearly.
 * Hierarchy: Distinct part › Body instances.
 * Keeps real model material colors visible (no neutral clay override) while allowing
 * Peek / Solo isolation and two-way 3D click selection.
 */
export function createMaterialWindow(root, editorRoot, callbacks) {
  let currentModel = null;
  let currentPhysical = null;
  let currentMaterials = [];
  let currentLooks = {};
  let defaultColor = '#8ea1b5';
  let open = false;
  let collapsed = false;
  let query = '';
  let activePartName = null;
  let selectedPartNames = new Set();
  let activeInstanceId = null;
  let userDismissedEditor = false;
  // Shared ephemeral layer-window state: ui.expanded (parts), ui.rowLimits,
  // ui.solo (null | { kind: 'part', name } | { kind: 'instance', id }), ui.peek.
  const ui = createLayerWindowState();
  let hoveredPartName = null;
  let hoveredInstanceId = null;
  let lastModelId = null;
  let lastEditorTrigger = null;
  let bodyResponse = null;
  let bodyResponseInstanceId = null;
  // Group-level response editor cache, keyed by the target body ids so the
  // hardening-curve draft survives re-renders while the same copies are edited.
  let groupResponse = null;
  let groupResponseKey = null;
  let brushActive = false;
  const brush = createAppearanceBrush(() => closeEditor());

  function findTreeRow(partName, instanceId) {
    if (!partName) return null;
    const rows = [...root.querySelectorAll('.conn-row[role="treeitem"]')];
    if (instanceId != null) {
      const match = rows.find(
        (n) => n.dataset.partName === partName && n.dataset.instanceId === String(instanceId),
      );
      if (match) return match;
    }
    return rows.find((n) => n.dataset.partName === partName && !n.dataset.instanceId) ?? null;
  }

  function closeEditor({ restoreFocus = true } = {}) {
    if (!open || !editorRoot || editorRoot.hidden) return false;
    const prevPart = activePartName;
    const prevInstance = activeInstanceId;
    brushActive = false;
    activePartName = null;
    selectedPartNames.clear();
    activeInstanceId = null;
    userDismissedEditor = true;
    bodyResponse = null;
    bodyResponseInstanceId = null;
    groupResponse = null;
    groupResponseKey = null;
    render();
    syncOverlay();
    if (restoreFocus) {
      const target = lastEditorTrigger?.isConnected
        ? lastEditorTrigger
        : findTreeRow(prevPart, prevInstance);
      target?.focus?.();
    }
    lastEditorTrigger = null;
    return true;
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
    closeEditor({ restoreFocus: true });
  }, { capture: true });

  function resetTransient() {
    brushActive = false;
    activePartName = null;
    selectedPartNames.clear();
    activeInstanceId = null;
    query = '';
    userDismissedEditor = false;
    ui.reset();
    hoveredPartName = null;
    hoveredInstanceId = null;
    lastEditorTrigger = null;
    bodyResponse = null;
    bodyResponseInstanceId = null;
    groupResponse = null;
    groupResponseKey = null;
    ui.hideOverflow();
  }

  function assignMaterial(ids, material) {
    const assignments = currentPhysical?.assembly_assignments ?? {};
    callbacks.editPhysical({
      assembly_assignments: assignAssemblyMaterial(assignments, ids, material),
    });
  }

  function patchAssignments(ids, patch) {
    const assignments = currentPhysical?.assembly_assignments ?? {};
    const next = { ...assignments };
    for (const id of ids) {
      if (!next[id]) continue;
      next[id] = { ...next[id], ...patch };
    }
    callbacks.editPhysical({ assembly_assignments: next });
  }

  function selectPart(name, additive = false, toggle = false) {
    if (brushActive) {
      const part = partSummaries().find((entry) => entry.name === name);
      if (part) callbacks.editMaterialAppearance(part.ids, brush.value());
      return;
    }
    brushActive = false;
    if (additive) {
      if (selectedPartNames.has(name)) selectedPartNames.delete(name);
      else selectedPartNames.add(name);
    } else if (toggle && activeInstanceId == null && selectedPartNames.size === 1 && selectedPartNames.has(name)) {
      selectedPartNames.clear();
    } else {
      selectedPartNames = new Set([name]);
    }
    activePartName = selectedPartNames.has(name) ? name : [...selectedPartNames].at(-1) ?? null;
    activeInstanceId = null;
    userDismissedEditor = !selectedPartNames.size;
    bodyResponse = null;
    bodyResponseInstanceId = null;
    render();
    syncOverlay();
  }

  function partSummaries() {
    const assignments = currentPhysical?.assembly_assignments ?? {};
    const parts = groupAssemblyParts(currentModel?.assembly?.instances ?? []);
    return [...parts].map(([name, members]) => {
      const ids = members.map(({ id }) => id);
      const assigned = ids.map((id) => assignments[id]?.material ?? null);
      const sameMaterial = assigned.every(
        (mat) => JSON.stringify(mat) === JSON.stringify(assigned[0]),
      );
      const sharedMaterial = sameMaterial ? assigned[0] : null;
      const plasticCount = ids.filter((id) => assignments[id]?.plasticity).length;
      const swatch = ids.map((id) => currentLooks?.[id]?.color).find(Boolean) ?? defaultColor;
      return {
        name,
        members,
        ids,
        sharedMaterial,
        sameMaterial,
        assignedCount: assigned.filter(Boolean).length,
        plasticCount,
        swatch: assigned.some(Boolean) ? swatch : '#f59e0b',
      };
    });
  }

  function computeOverlay() {
    if (!open || !currentModel?.assembly || brushActive) return null;
    const parts = partSummaries();
    const focusedBodyIds = new Set();
    if (ui.solo?.kind === 'instance') focusedBodyIds.add(ui.solo.id);
    else if (ui.solo?.kind === 'part') {
      const p = parts.find((entry) => entry.name === ui.solo.name);
      for (const id of p?.ids ?? []) focusedBodyIds.add(id);
    } else if (hoveredInstanceId != null) {
      focusedBodyIds.add(hoveredInstanceId);
    } else if (hoveredPartName) {
      const p = parts.find((entry) => entry.name === hoveredPartName);
      for (const id of p?.ids ?? []) focusedBodyIds.add(id);
    } else if (activeInstanceId != null) {
      focusedBodyIds.add(activeInstanceId);
    } else if (selectedPartNames.size) {
      for (const p of parts) {
        if (selectedPartNames.has(p.name)) for (const id of p.ids) focusedBodyIds.add(id);
      }
    }

    if (!focusedBodyIds.size) return null;

    const shouldGhost = Boolean(ui.solo || ui.peek);
    const ghostFaceIds = shouldGhost
      ? currentModel.faces.filter((face) => !focusedBodyIds.has(face.instance_id)).map((face) => face.id)
      : [];

    // Subtle crisp outline/glow on targeted bodies only when hovering (so true material colors stay un-tinted while editing appearance!)
    const patches = [];
    if (hoveredPartName || hoveredInstanceId != null) {
      const hoverFaces = currentModel.faces
        .filter((face) => focusedBodyIds.has(face.instance_id))
        .map((face) => face.id);
      if (hoverFaces.length) {
        patches.push({
          faceIds: hoverFaces,
          color: '#20d6a8',
          opacityFront: 0.28,
          opacityBack: 0.08,
          emphasized: true,
        });
      }
    }

    return {
      patches,
      primaryOutlines: null,
      ghostFaceIds,
      ghostOpacity: ui.solo ? 0.12 : 0.22,
    };
  }

  function syncOverlay() {
    callbacks.setOverlay(computeOverlay());
  }

  function handleViewportHover(faceId) {
    if (!open || !currentModel || !currentPhysical || faceId == null) return null;
    const face = currentModel.faces.find((f) => f.id === faceId);
    if (!face) return null;
    const mat = currentPhysical.assembly_assignments?.[face.instance_id]?.material;
    if (brushActive) return { detail: 'Click to paint this body’s appearance' };
    return { detail: mat ? mat.name : 'Unassigned material' };
  }

  function handleViewportPick(faceId, { button = 0, ctrlKey = false } = {}) {
    if (!open || button !== 0 || !currentModel) return;
    const face = currentModel.faces.find((f) => f.id === faceId);
    if (!face) return;
    if (brushActive) {
      callbacks.editMaterialAppearance([face.instance_id], brush.value());
      return;
    }
    const parts = partSummaries();
    const owner = parts.find((p) => p.ids.includes(face.instance_id));
    if (!owner) return;
    activePartName = owner.name;
    selectedPartNames = new Set([owner.name]);
    userDismissedEditor = false;
    if (ctrlKey) {
      activeInstanceId = face.instance_id;
      ui.expanded.add(owner.name);
    } else {
      activeInstanceId = null;
    }
    render();
    syncOverlay();
  }

  function renderHeader(parts) {
    const totalBodies = parts.reduce((sum, p) => sum + p.ids.length, 0);
    const totalAssigned = parts.reduce((sum, p) => sum + p.assignedCount, 0);
    const overflowBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-icon-btn',
      title: 'Materials window menu',
      'aria-label': 'Materials window menu',
      'aria-expanded': 'false',
      popovertarget: 'materialOverflowMenu',
    }, [icon('ellipsis-vertical', { size: 15 })]);
    const collapseBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-icon-btn',
      title: collapsed ? 'Expand Materials window' : 'Collapse Materials window',
      'aria-label': collapsed ? 'Expand Materials window' : 'Collapse Materials window',
      onclick: () => {
        collapsed = !collapsed;
        root.classList.toggle('collapsed', collapsed);
        render();
      },
    }, [icon(collapsed ? 'panel-right-open' : 'panel-right-close', { size: 15 })]);
    const head = el('div', { class: 'conn-win-head' }, [
      el('div', { class: 'conn-win-title-wrap' }, [
        el('div', { class: 'conn-win-title', text: 'Materials' }),
        el('div', { class: 'conn-win-subtitle', text: `${formatCount(parts.length)} parts · ${formatCount(totalAssigned)}/${formatCount(totalBodies)} assigned` }),
      ]),
      el('div', { class: 'conn-win-head-actions' }, [
        el('button', {
          type: 'button', class: `tool-btn conn-icon-btn${brushActive ? ' active' : ''}`,
          title: 'Paint body or group color and surface finish', 'aria-label': 'Appearance brush',
          'aria-pressed': String(brushActive),
          onclick: (event) => {
            lastEditorTrigger = event.currentTarget;
            brushActive = !brushActive;
            hoveredPartName = null;
            hoveredInstanceId = null;
            render();
            syncOverlay();
          },
        }, [icon('paintbrush', { size: 15 })]),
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
          : el('button', {
              type: 'button',
              class: `tool-btn conn-foot-btn${ui.peek ? ' active' : ''}`,
              'aria-pressed': String(ui.peek),
              title: 'Ghost other parts when hovering or selecting a part',
              text: 'Peek',
              onclick: () => {
                ui.peek = !ui.peek;
                render();
                syncOverlay();
              },
            }),
        el('button', {
          type: 'button',
          class: 'help-q',
          'data-glossary': 'material-preset',
          'aria-label': 'Explain material presets in the glossary',
          title: 'Explain material presets in the glossary',
        }, [icon('circle-question-mark', { size: 13 })]),
        overflowBtn,
        collapseBtn,
      ]),
    ]);
    const menu = el('div', {
      id: 'materialOverflowMenu',
      class: 'conn-overflow-menu',
      role: 'menu',
      popover: 'auto',
    }, [
      el('button', {
        type: 'button',
        class: 'conn-menu-item',
        role: 'menuitem',
        text: 'Show all parts overview',
        onclick: () => {
          if (menu.matches(':popover-open')) menu.hidePopover();
          ui.solo = null;
          activePartName = null;
          selectedPartNames.clear();
          activeInstanceId = null;
          render();
          syncOverlay();
        },
      }),
      el('button', {
        type: 'button',
        class: 'conn-menu-item',
        role: 'menuitem',
        text: 'Collapse all parts',
        onclick: () => {
          if (menu.matches(':popover-open')) menu.hidePopover();
          ui.expanded.clear();
          render();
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
    ui.overflowBtn = overflowBtn;
    ui.overflowMenu = menu;
    return el('div', { class: 'conn-win-head-wrap' }, [head, menu]);
  }

  function renderTree(parts) {
    const assignments = currentPhysical?.assembly_assignments ?? {};
    const tree = el('div', { class: 'conn-tree', role: 'tree', 'aria-label': 'Assembly parts', 'aria-multiselectable': 'true' });
    const q = query.trim().toLowerCase();

    for (const part of parts) {
      const matLabel = part.sharedMaterial?.name ?? (part.assignedCount ? 'Mixed' : 'Unassigned');
      const partMatches = !q || part.name.toLowerCase().includes(q) || matLabel.toLowerCase().includes(q);
      const matchingMembers = q && !partMatches
        ? part.members.filter(({ id, name }) =>
            partBaseName(name).toLowerCase().includes(q) ||
            name.toLowerCase().includes(q) ||
            String(id).includes(q))
        : part.members;
      if (q && !partMatches && !matchingMembers.length) continue;

      const isExpanded = ui.expanded.has(part.name);
      const isSelected = selectedPartNames.has(part.name) && activeInstanceId == null;
      const hasSelectedChild = activePartName === part.name && activeInstanceId != null;
      const isSolo = ui.solo?.kind === 'part' && ui.solo.name === part.name;

      const rail = el('span', { class: 'conn-color-rail' });
      const dot = el('span', { class: 'conn-target-dot' });

      const row = el('div', {
        class: `conn-row conn-group-row${isSelected ? ' is-selected' : ''}${hasSelectedChild ? ' has-selected-child' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        'aria-expanded': String(isExpanded),
        'aria-selected': String(isSelected),
        title: brushActive ? `Paint all ${formatCount(part.ids.length)} ${part.name} bodies` : null,
        dataset: { partName: part.name },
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
            if (isExpanded) ui.expanded.delete(part.name);
            else ui.expanded.add(part.name);
            renderBody();
          },
        }, [icon(isExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
        rail,
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-group-name', text: `${part.name} (${formatCount(part.ids.length)})` }),
          el('span', {
            class: `conn-row-meta${!part.assignedCount ? ' is-unreviewed' : ''}`,
            text: part.plasticCount ? `${matLabel} · EP` : matLabel,
          }),
        ]),
        el('button', {
          type: 'button',
          class: `conn-target-btn${isSelected ? ' selected' : hasSelectedChild ? ' partial' : ''}`,
          title: brushActive ? `Paint all ${formatCount(part.ids.length)} ${part.name} bodies`
            : `Target ${part.name} (all copies). Shift-click to add or remove this group.`,
          'aria-label': `Target ${part.name}`,
          onclick: (event) => {
            event.stopPropagation();
            lastEditorTrigger = event.currentTarget;
            selectPart(part.name, event.shiftKey);
          },
        }, [dot]),
      ]);
      row.style.setProperty('--row-color', part.swatch);

      row.addEventListener('click', (event) => {
        lastEditorTrigger = row;
        selectPart(part.name, event.shiftKey, true);
      });
      row.addEventListener('keydown', (event) => {
        if (event.target !== row) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (event.key === ' ') event.preventDefault();
        selectPart(part.name, event.shiftKey, true);
        findTreeRow(part.name, null)?.focus?.();
      });
      row.addEventListener('mouseenter', () => {
        hoveredPartName = part.name;
        syncOverlay();
      });
      row.addEventListener('mouseleave', () => {
        if (hoveredPartName === part.name) {
          hoveredPartName = null;
          syncOverlay();
        }
      });
      tree.append(row);

      if (isExpanded) {
        const limit = ui.rowLimit(part.name);
        const shown = matchingMembers.slice(0, limit);
        for (const member of shown) {
          const assignment = assignments[member.id];
          const isChildSelected = activeInstanceId === member.id;
          const isChildSolo = ui.solo?.kind === 'instance' && ui.solo.id === member.id;
          const lookColor = currentLooks?.[member.id]?.color ?? part.swatch;
          const childRail = el('span', { class: 'conn-color-rail conn-color-rail-child' });
          const sq = el('span', { class: `conn-target-square${isChildSelected ? ' selected' : ''}` });
          const memberLabel = `${partBaseName(member.name)} #${member.id}`;

          const childRow = el('div', {
            class: `conn-row conn-pair-row${isChildSelected ? ' is-selected' : ''}`,
            role: 'treeitem',
            tabindex: '0',
            'aria-selected': String(isChildSelected),
            dataset: { partName: part.name, instanceId: String(member.id) },
          }, [
            el('button', {
              type: 'button',
              class: `conn-eye-btn${isChildSolo ? ' solo on' : ' on'}`,
              'aria-pressed': String(isChildSolo),
              title: isChildSolo ? 'Solo active · click to exit' : 'Solo this body',
              'aria-label': `Solo ${memberLabel}`,
              onclick: (event) => {
                event.stopPropagation();
                ui.solo = isChildSolo ? null : { kind: 'instance', id: member.id };
                render();
                syncOverlay();
              },
            }, [icon('focus', { size: 13 })]),
            childRail,
            el('div', { class: 'conn-row-main' }, [
              el('span', { class: 'conn-pair-name', text: memberLabel }),
              el('span', {
                class: `conn-row-meta${!assignment?.material ? ' is-unreviewed' : ''}`,
                text: assignment?.material
                  ? (assignment.plasticity ? 'Elastoplastic' : 'Elastic')
                  : 'Unassigned',
              }),
            ]),
            el('span', { class: 'conn-target-btn' }, [sq]),
          ]);
          childRow.style.setProperty('--row-color', lookColor);
          childRow.addEventListener('click', () => {
            if (brushActive) {
              callbacks.editMaterialAppearance([member.id], brush.value());
              return;
            }
            lastEditorTrigger = childRow;
            activePartName = part.name;
            selectedPartNames = new Set([part.name]);
            activeInstanceId = member.id;
            userDismissedEditor = false;
            render();
            syncOverlay();
          });
          childRow.addEventListener('keydown', (event) => {
            if (event.target !== childRow) return;
            if (event.key !== 'Enter' && event.key !== ' ') return;
            if (event.key === ' ') event.preventDefault();
            childRow.click();
            findTreeRow(part.name, member.id)?.focus?.();
          });
          childRow.addEventListener('mouseenter', () => {
            hoveredInstanceId = member.id;
            syncOverlay();
          });
          childRow.addEventListener('mouseleave', () => {
            if (hoveredInstanceId === member.id) {
              hoveredInstanceId = null;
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
          ? `No parts match "${query.trim()}".`
          : 'No assembly parts available.',
      }));
    }
    return tree;
  }

  function renderEditorWindow(parts) {
    if (!editorRoot) return;
    if (brushActive) {
      brush.render((currentModel?.assembly?.instances ?? []).map(({ id }) => currentLooks[id]), defaultColor);
      editorRoot.hidden = false;
      editorRoot.replaceChildren(brush.root);
      return;
    }
    const assignments = currentPhysical?.assembly_assignments ?? {};
    const selectedParts = parts.filter((entry) => selectedPartNames.has(entry.name));
    const selectedIds = selectedParts.flatMap((entry) => entry.ids);
    const selectedMaterials = selectedIds.map((id) => assignments[id]?.material ?? null);
    const sameMaterial = selectedMaterials.every((material) => JSON.stringify(material) === JSON.stringify(selectedMaterials[0]));
    const multiple = activeInstanceId == null && selectedParts.length > 1;
    const part = multiple ? {
      name: `${formatCount(selectedParts.length)} selected groups`,
      ids: selectedIds,
      sharedMaterial: sameMaterial ? selectedMaterials[0] : null,
      sameMaterial,
      plasticCount: selectedIds.filter((id) => assignments[id]?.plasticity).length,
      swatch: selectedParts[0].swatch,
    } : parts.find((entry) => entry.name === activePartName);
    if (!open || !part) {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
      bodyResponse = null;
      bodyResponseInstanceId = null;
      groupResponse = null;
      groupResponseKey = null;
      return;
    }

    const isOverride = activeInstanceId != null;
    const targetIds = isOverride ? [activeInstanceId] : part.ids;
    const assigned = isOverride ? assignments[activeInstanceId]?.material ?? null : part.sharedMaterial;
    const choices = new Map(currentMaterials.map((mat) => [mat.id, mat]));
    if (assigned) choices.set(assigned.id, assigned);

    const picker = createMaterialPickerButton({
      label: `Material for ${part.name}`,
      choices: () => [...choices.values()],
      onSelect: (material) => assignMaterial(targetIds, material),
      focusScope: editorRoot,
    });
    picker.render(assigned, isOverride || part.sameMaterial ? 'Choose a material' : 'Mixed assignments');

    const appearance = createMaterialAppearanceControls(
      (patch) => callbacks.editMaterialAppearance(targetIds, patch),
      isOverride ? `${part.name} #${activeInstanceId}` : part.name,
    );
    appearance.render(targetIds.map((id) => currentLooks?.[id]), defaultColor);

    const swatchColor = isOverride
      ? (currentLooks?.[activeInstanceId]?.color ?? part.swatch)
      : part.swatch;
    const swatchDot = el('span', { class: 'mat-editor-swatch' });
    swatchDot.style.setProperty('--row-color', swatchColor);
    // Make the edit scope unmistakable: group-level edits hit every copy of a
    // part, body overrides hit one instance only.
    const scopeTag = isOverride
      ? 'Body override · This copy only'
      : multiple
        ? `Material selection · ${formatCount(part.ids.length)} bodies`
        : part.ids.length > 1
          ? `All ${formatCount(part.ids.length)} copies of ${part.name}`
          : 'Material selection · 1 body';

    const head = el('div', { class: 'mat-editor-head' }, [
      el('div', { class: 'mat-editor-title-wrap' }, [
        el('div', { class: 'mat-editor-kicker' }, [
          swatchDot,
          el('span', { class: 'conn-insp-tag', text: scopeTag }),
        ]),
        el('div', {
          class: 'mat-editor-title',
          text: isOverride ? `${part.name} #${activeInstanceId}` : part.name,
        }),
      ]),
      el('div', { class: 'mat-editor-head-actions' }, [
        isOverride
          ? el('button', {
              type: 'button',
              class: 'text-button conn-breadcrumb',
              title: `Edit all ${formatCount(part.ids.length)} ${part.name} bodies together`,
              onclick: () => {
                activeInstanceId = null;
                render();
                syncOverlay();
              },
            }, [`All ${part.name}`, icon('arrow-up-right', { size: 12 })])
          : null,
        el('button', {
          type: 'button',
          class: 'tool-btn conn-icon-btn',
          'aria-label': 'Close material selection window',
          title: 'Close',
          onclick: () => closeEditor({ restoreFocus: true }),
        }, [icon('x', { size: 14 })]),
      ]),
    ]);

    const body = el('div', { class: 'mat-editor-body' }, [
      multiple ? el('p', { class: 'hint', text: selectedParts.map((entry) => entry.name).join(' · ') }) : null,
      el('div', { class: 'field-label' }, ['Material preset', picker.root]),
      appearance.root,
    ]);

    if (isOverride) {
      if (bodyResponseInstanceId !== activeInstanceId) {
        bodyResponseInstanceId = activeInstanceId;
        bodyResponse = createMaterialResponseControls((patch) =>
          patchAssignments([activeInstanceId], patch),
        );
      }
      const bodyOpts = bodyMaterialOptions(
        activeInstanceId,
        assignments[activeInstanceId],
        (patch) => patchAssignments([activeInstanceId], patch),
        bodyResponse,
      );
      if (bodyOpts) body.append(bodyOpts);
    } else if (assigned) {
      bodyResponse = null;
      bodyResponseInstanceId = null;
      // Group-level edits apply one material record to every copy of this part
      // (or every selected group), so the response controls patch all targets.
      const ids = part.ids;
      const responseKey = ids.join(',');
      if (groupResponseKey !== responseKey) {
        groupResponseKey = responseKey;
        groupResponse = createMaterialResponseControls((patch) => patchAssignments(ids, patch));
      }
      const hasBedFace = ids.some((id) => assignments[id]?.print_bed_face);
      const allPlastic = part.plasticCount === ids.length;
      groupResponse.render({
        material: assigned,
        plasticity: allPlastic,
        // Printed bodies (walls & infill) use a 2-point layer-aware curve.
        layerAware: hasBedFace,
      });
      // A group where only some copies yield shows the tri-state marker; the
      // response controls own the enable/disable gating from the saved curve.
      const groupToggle = groupResponse.root?.querySelector('input[type="checkbox"]');
      if (groupToggle) groupToggle.indeterminate = part.plasticCount > 0 && !allPlastic;
      body.append(
        groupResponse.root,
        el('details', { class: 'refine-area' }, [
          el('summary', { text: 'Density & basis' }),
          el('label', { class: 'field-label' }, [
            'Density · kg/m³',
            el('input', {
              type: 'number',
              class: 'form-control',
              min: 0.001,
              max: 30000,
              step: 'any',
              value: assigned.density_kg_m3,
              onchange(event) {
                if (!event.target.checkValidity() || !Number.isFinite(event.target.valueAsNumber)) return;
                assignMaterial(ids, {
                  ...assigned,
                  density_kg_m3: event.target.valueAsNumber,
                  density_provenance: {
                    kind: 'user-entered',
                    source: null,
                    conditions: 'Entered in assembly material setup',
                    rationale: 'Density override for the selected part group',
                  },
                });
              },
            }),
          ]),
          provenanceDetails(assigned.density_provenance, 'density', 'Density basis'),
        ]),
      );
    }

    if (editorRoot.hidden && !lastEditorTrigger) {
      const activeEl = document.activeElement;
      if (activeEl && activeEl !== document.body && !editorRoot.contains(activeEl)) {
        lastEditorTrigger = activeEl;
      }
    }
    editorRoot.hidden = false;
    editorRoot.replaceChildren(head, body);
  }

  let bodyContainer = null;

  function renderBody() {
    if (!bodyContainer || !currentModel || !currentPhysical) return;
    const parts = partSummaries();
    const prevScroll = bodyContainer.querySelector('.conn-tree')?.scrollTop ?? 0;
    const tree = renderTree(parts);
    bodyContainer.replaceChildren(tree);
    tree.scrollTop = prevScroll;
    renderEditorWindow(parts);
  }

  function render() {
    if (!open || !currentModel || !currentPhysical) return;
    const reopenMenu = ui.prepareRender();
    const parts = partSummaries();
    root.classList.toggle('collapsed', collapsed);
    if (collapsed) {
      root.replaceChildren(renderHeader(parts));
      if (reopenMenu) ui.reopenOverflow();
      renderEditorWindow(parts);
      return;
    }
    const prevScroll = root.querySelector('.conn-tree')?.scrollTop ?? 0;
    const search = el('input', {
      type: 'search',
      class: 'form-control conn-search',
      placeholder: 'Filter by part or material…',
      'aria-label': 'Filter parts',
      value: query,
    });
    search.addEventListener('input', () => {
      query = search.value;
      renderBody();
    });
    bodyContainer = el('div', { class: 'conn-win-body' });
    renderBody();
    root.replaceChildren(
      renderHeader(parts),
      el('div', { class: 'conn-toolbar' }, [search,
        el('p', { class: 'hint', text: 'Shift-click groups to edit them together.' }),
      ]),
      bodyContainer,
    );
    if (reopenMenu) ui.reopenOverflow();
    const tree = bodyContainer.querySelector('.conn-tree');
    if (tree) tree.scrollTop = prevScroll;
  }

  return {
    render(state) {
      const shouldOpen = Boolean(
        state.mode === 'setup' &&
        state.setupTask?.kind === 'material' &&
        state.model?.assembly &&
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
        brushActive = false;
        ui.forgetOverflow();
        lastEditorTrigger = null;
        bodyResponse = null;
        bodyResponseInstanceId = null;
        groupResponse = null;
        groupResponseKey = null;
        currentModel = null;
        currentPhysical = null;
        if (editorRoot && !['geometry', 'solver', 'print', 'connections', 'supports', 'loads'].includes(state.setupTask?.kind)) {
          editorRoot.hidden = true;
          editorRoot.textContent = '';
        }
        return false;
      }
      if (justOpened) userDismissedEditor = false;
      currentModel = state.model;
      currentPhysical = state.draft.physical;
      currentMaterials = state.materials ?? [];
      currentLooks = state.draft.materialAppearance?.instances ?? {};
      defaultColor = state.appearance?.model_color ?? '#8ea1b5';
      render();
      syncOverlay();
      return true;
    },
    useNeutralClay: () => false, // Always keep real material colors visible while editing materials
    handleViewportPick,
    handleViewportHover,
    syncOverlay,
    closeEditor: () => closeEditor({ restoreFocus: true }),
    resetSession() {
      brushActive = false;
      ui.solo = null;
      hoveredPartName = null;
      hoveredInstanceId = null;
      query = '';
      ui.peek = true;
      userDismissedEditor = false;
      lastEditorTrigger = null;
      bodyResponse = null;
      bodyResponseInstanceId = null;
      groupResponse = null;
      groupResponseKey = null;
      ui.hideOverflow();
      if (editorRoot) {
        editorRoot.hidden = true;
        editorRoot.textContent = '';
      }
    },
  };
}
