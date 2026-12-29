import { formatCount } from '../number-format.js';
import { el, icon } from './dom.js';
import { groupAssemblyParts, partBaseName } from './assembly.js';
import { CONNECTION_GROUP_COLORS } from './connection-groups.js';
import { formatArea } from './state.js';
import { PRINT_DEFAULTS, printConfigurationTag, printSettingsOf } from './print-settings.js';
import { createLayerWindowState, DEFAULT_ROW_BATCH, positionOverflowMenu } from './layer-window.js';

/**
 * Illustrator-Layers-style right-side window for Assembly Print-Bed Faces.
 * Hierarchy: Distinct printed part › Body instances (plus read-only isotropic parts).
 */

// Print-configuration numeric fields, mirroring the server contract encoded in
// print-settings.js (its FIELDS list is not exported). `short` is the dense
// matrix row label; aria labels and validation messages keep the full names.
const PRINT_FIELDS = [
  { key: 'wall_count', label: 'Walls', int: true, min: 1, max: 20, step: 1 },
  { key: 'line_width_mm', label: 'Line width (mm)', above: 0.05, max: 3, step: 0.01 },
  { key: 'top_layers', label: 'Top layers', short: 'Top skins', int: true, min: 0, max: 100, step: 1 },
  { key: 'bottom_layers', label: 'Bottom layers', short: 'Bottom skins', int: true, min: 0, max: 100, step: 1 },
  { key: 'layer_height_mm', label: 'Layer height (mm)', above: 0.01, max: 2, step: 0.01 },
  { key: 'infill_percent', label: 'Infill (%)', min: 5, max: 100, step: 1 },
];

function printFieldIssue(field, value) {
  if (!Number.isFinite(value)) return 'Enter a number.';
  if (field.int && !Number.isInteger(value)) return 'Enter a whole number.';
  const low = field.above ?? field.min;
  if (field.above != null ? value <= low : value < low)
    return `${field.label} must be ${field.above != null ? 'above' : 'at least'} ${low}.`;
  if (value > field.max) return `${field.label} must be at most ${field.max}.`;
  return null;
}
export function createPrintWindow(root, editorRoot, callbacks) {
  let currentModel = null;
  let currentPhysical = null;
  let open = false;
  let collapsed = false;
  let query = '';
  let activePartName = null;
  let selectedPartNames = new Set();
  let activeInstanceId = null; // null = whole part group; number = single-body override
  // Shared ephemeral layer-window state: ui.expanded (parts), ui.hidden (parts),
  // ui.rowLimits, ui.solo (null | { kind: 'part', name } | { kind: 'instance', id }),
  // ui.peek, and ui.neutralClay.
  const ui = createLayerWindowState();
  let hoveredPartName = null;
  let hoveredInstanceId = null;
  let lastModelId = null;
  let editorDismissed = false;
  let reuseSourceName = '';

  function closeEditor() {
    editorDismissed = true;
    editorRoot.hidden = true;
    root.querySelector('.conn-row[aria-selected="true"]')?.focus();
  }

  function selectPart(name, additive = false, toggle = false) {
    if (additive) {
      if (selectedPartNames.has(name)) selectedPartNames.delete(name);
      else selectedPartNames.add(name);
    } else if (toggle && !editorDismissed && activeInstanceId == null && selectedPartNames.size === 1 && selectedPartNames.has(name)) {
      selectedPartNames.clear();
    } else selectedPartNames = new Set([name]);
    activePartName = selectedPartNames.has(name) ? name : [...selectedPartNames].at(-1) ?? null;
    activeInstanceId = null;
    editorDismissed = false;
    // Bed-face matching remains scoped to one distinct part. Print settings
    // use the union of selected bodies separately in the floating editor.
    syncTaskTarget(partitionParts(currentModel, currentPhysical).printed);
    render();
    syncOverlay();
  }

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!open || !ui.closeOverflowOnEscape()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });

  function resetTransient() {
    editorDismissed = false;
    reuseSourceName = '';
    activePartName = null;
    selectedPartNames.clear();
    activeInstanceId = null;
    query = '';
    ui.reset();
    hoveredPartName = null;
    hoveredInstanceId = null;
    ui.hideOverflow();
  }

  function partitionParts(model, physical) {
    const assignments = physical?.assembly_assignments ?? {};
    const parts = groupAssemblyParts(model?.assembly?.instances ?? []);
    const printed = [];
    const isotropic = [];
    let colorIndex = 0;
    for (const [name, members] of parts) {
      const eligible = members.filter(({ id }) => assignments[id]?.material?.layer_model);
      const color = CONNECTION_GROUP_COLORS[colorIndex % CONNECTION_GROUP_COLORS.length];
      colorIndex += 1;
      if (eligible.length) {
        const assignedCount = eligible.filter(({ id }) => Number.isInteger(assignments[id]?.print_bed_face)).length;
        printed.push({ name, members: eligible, allMembers: members, color, assignedCount });
      } else {
        isotropic.push({ name, members, color: '#64748b' });
      }
    }
    return { printed, isotropic };
  }

  function syncTaskTarget(printed) {
    if (!open || !currentModel) return;
    const part = printed.find((entry) => entry.name === activePartName) ?? null;
    if (!part) {
      callbacks.setPrintTarget(null, []);
      return;
    }
    if (activeInstanceId != null && part.members.some(({ id }) => id === activeInstanceId)) {
      callbacks.setPrintTarget(activeInstanceId, [activeInstanceId]);
    } else {
      const ids = part.members.map(({ id }) => id);
      callbacks.setPrintTarget(ids[0] ?? null, ids);
    }
  }

  function computeOverlay() {
    if (!open || !currentModel?.assembly || !currentPhysical) return null;
    const assignments = currentPhysical.assembly_assignments ?? {};
    const { printed } = partitionParts(currentModel, currentPhysical);
    const facesByInstance = new Map();
    for (const face of currentModel.faces ?? []) {
      if (!facesByInstance.has(face.instance_id)) facesByInstance.set(face.instance_id, []);
      facesByInstance.get(face.instance_id).push(face.id);
    }

    const patches = [];
    const focusedBodyIds = new Set();

    // Determine focused bodies (solo > hover > active selection)
    if (ui.solo?.kind === 'instance') {
      focusedBodyIds.add(ui.solo.id);
    } else if (ui.solo?.kind === 'part') {
      const p = printed.find((entry) => entry.name === ui.solo.name);
      for (const m of p?.members ?? []) focusedBodyIds.add(m.id);
    } else if (hoveredInstanceId != null) {
      focusedBodyIds.add(hoveredInstanceId);
    } else if (hoveredPartName) {
      const p = printed.find((entry) => entry.name === hoveredPartName);
      for (const m of p?.members ?? []) focusedBodyIds.add(m.id);
    } else if (activeInstanceId != null) {
      focusedBodyIds.add(activeInstanceId);
    } else if (selectedPartNames.size) {
      for (const p of printed) {
        if (selectedPartNames.has(p.name)) for (const m of p.members) focusedBodyIds.add(m.id);
      }
    }

    const hasFocus = focusedBodyIds.size > 0;

    // Highlight assigned print-bed faces crisply per part color, and subtly tint focused bodies.
    for (const part of printed) {
      if (ui.solo) {
        if (ui.solo.kind === 'part' && ui.solo.name !== part.name) continue;
        if (ui.solo.kind === 'instance' && !part.members.some(({ id }) => id === ui.solo.id)) continue;
      } else if (ui.hidden.has(part.name)) {
        continue;
      }

      const bedFaces = [];
      const emphasizedBeds = [];
      const focusedFaces = [];
      for (const member of part.members) {
        const bed = assignments[member.id]?.print_bed_face;
        if (focusedBodyIds.has(member.id)) {
          if (Number.isInteger(bed)) emphasizedBeds.push(bed);
          for (const id of facesByInstance.get(member.id) ?? []) {
            if (id !== bed) focusedFaces.push(id);
          }
        } else if (Number.isInteger(bed)) {
          bedFaces.push(bed);
        }
      }
      if (bedFaces.length) {
        patches.push({
          faceIds: bedFaces,
          color: part.color,
          opacityFront: hasFocus ? 0.35 : 0.88,
          opacityBack: hasFocus ? 0 : 0.24,
          emphasized: false,
        });
      }
      if (emphasizedBeds.length) {
        patches.push({
          faceIds: emphasizedBeds,
          color: '#20d6a8',
          opacityFront: 0.92,
          opacityBack: 0.38,
          emphasized: true,
        });
      }
      if (focusedFaces.length) {
        patches.push({
          faceIds: focusedFaces,
          color: part.color,
          opacityFront: 0.22,
          opacityBack: 0,
          emphasized: false,
        });
      }
    }

    // Ghost non-focused bodies so tucked-away print-bed faces are visible and directly clickable!
    let ghostFaceIds = [];
    if ((ui.solo || (ui.peek && hasFocus)) && focusedBodyIds.size > 0) {
      ghostFaceIds = currentModel.faces
        .filter((face) => !focusedBodyIds.has(face.instance_id))
        .map((face) => face.id);
    }

    return {
      patches,
      primaryOutlines: null,
      ghostFaceIds,
      ghostOpacity: ui.solo ? 0.12 : 0.16,
    };
  }

  function syncOverlay() {
    callbacks.setOverlay(computeOverlay());
  }

  function handleViewportHover(faceId) {
    if (!open || !currentModel || !currentPhysical) return null;
    if (faceId == null) return null;
    const face = currentModel.faces.find((f) => f.id === faceId);
    if (!face) return null;
    const assignment = currentPhysical.assembly_assignments?.[face.instance_id];
    const isPrinted = Boolean(assignment?.material?.layer_model);
    if (!isPrinted) return { detail: 'Isotropic (no print-bed face needed)' };
    const bed = assignment.print_bed_face;
    return {
      detail: bed === faceId
        ? 'Current print-bed face'
        : Number.isInteger(bed)
          ? `Print-bed face: Face ${bed}`
          : face.type === 'Plane'
            ? 'Left-click to set as print-bed face'
            : 'Non-flat face',
    };
  }

  function handleViewportPick(faceId, { button = 0 } = {}) {
    if (!open || button !== 0 || !currentModel || !currentPhysical) return;
    const face = currentModel.faces.find((entry) => entry.id === faceId);
    if (!face) return;
    const { printed } = partitionParts(currentModel, currentPhysical);
    const owner = printed.find((part) => part.members.some(({ id }) => id === face.instance_id));
    if (!owner) {
      callbacks.toast?.('That body uses an isotropic material and does not need a print-bed face.');
      return;
    }
    if (!face.outward_normal || face.type !== 'Plane') {
      callbacks.toast?.('Choose a flat planar face for the print bed.', 'error');
      return;
    }

    // If the user clicked a face on the currently targeted single instance, apply to that instance only.
    // Otherwise target the clicked body's distinct part and apply across all matching copies!
    const targetingSingle = activePartName === owner.name && activeInstanceId === face.instance_id;
    activePartName = owner.name;
    selectedPartNames = new Set([owner.name]);
    editorDismissed = false;
    if (!targetingSingle) activeInstanceId = null;
    const targets = targetingSingle ? [face.instance_id] : owner.members.map(({ id }) => id);
    callbacks.setPrintTarget(face.instance_id, targets);
    callbacks.setAssemblyPrintBed(faceId);
  }

  function renderHeader(printed) {
    const totalPrinted = printed.reduce((sum, p) => sum + p.members.length, 0);
    const totalAssigned = printed.reduce((sum, p) => sum + p.assignedCount, 0);

    const overflowBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-icon-btn',
      title: 'Print-bed view menu',
      'aria-label': 'Print-bed view menu',
      'aria-expanded': 'false',
      popovertarget: 'printOverflowMenu',
    }, [icon('ellipsis-vertical', { size: 15 })]);
    const collapseBtn = el('button', {
      type: 'button',
      class: 'tool-btn conn-icon-btn',
      title: collapsed ? 'Expand Print-bed window' : 'Collapse Print-bed window',
      'aria-label': collapsed ? 'Expand Print-bed window' : 'Collapse Print-bed window',
      onclick: () => {
        collapsed = !collapsed;
        root.classList.toggle('collapsed', collapsed);
        render();
      },
    }, [icon(collapsed ? 'panel-right-open' : 'panel-right-close', { size: 15 })]);
    const head = el('div', { class: 'conn-win-head' }, [
      el('div', { class: 'conn-win-title-wrap' }, [
        el('div', { class: 'conn-win-title', text: 'Print-bed faces' }),
        el('div', { class: 'conn-win-subtitle', text: `${formatCount(totalAssigned)}/${formatCount(totalPrinted)} printed bodies set` }),
      ]),
      el('div', { class: 'conn-win-head-actions' }, [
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
              title: 'Ghost other bodies when targeting a part so tucked-away flat faces are easy to click',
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
          'data-glossary': 'print-bed-face',
          'aria-label': 'Explain print-bed faces in the glossary',
          title: 'Explain print-bed faces in the glossary',
        }, [icon('circle-question-mark', { size: 13 })]),
        overflowBtn,
        collapseBtn,
      ]),
    ]);
    const menu = el('div', {
      id: 'printOverflowMenu',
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
        text: 'Show all parts overview',
        onclick: () => {
          if (menu.matches(':popover-open')) menu.hidePopover();
          ui.hidden.clear();
          ui.solo = null;
          activePartName = null;
          selectedPartNames.clear();
          activeInstanceId = null;
          syncTaskTarget(printed);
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

  function renderTree(printed, isotropic) {
    const assignments = currentPhysical?.assembly_assignments ?? {};
    const tree = el('div', { class: 'conn-tree', role: 'tree', 'aria-label': 'Printed parts', 'aria-multiselectable': 'true' });
    const q = query.trim().toLowerCase();

    for (const part of printed) {
      const matchingMembers = q
        ? part.members.filter(({ id, name }) =>
            part.name.toLowerCase().includes(q) ||
            partBaseName(name).toLowerCase().includes(q) ||
            name.toLowerCase().includes(q) ||
            String(id).includes(q) ||
            String(assignments[id]?.print_bed_face ?? '').includes(q))
        : part.members;
      if (q && !part.name.toLowerCase().includes(q) && !matchingMembers.length) continue;

      const isExpanded = ui.expanded.has(part.name);
      const isSelectedPart = selectedPartNames.has(part.name) && activeInstanceId == null;
      const hasSelectedChild = activePartName === part.name && activeInstanceId != null;
      const isSolo = ui.solo?.kind === 'part' && ui.solo.name === part.name;
      const isVisible = ui.solo ? isSolo : !ui.hidden.has(part.name);
      const allSet = part.assignedCount === part.members.length;

      const eyeBtn = el('button', {
        type: 'button',
        class: `conn-eye-btn${isVisible ? ' on' : ''}${isSolo ? ' solo' : ''}`,
        title: 'Click: toggle overlay · Alt + click: solo part',
        'aria-label': `Toggle ${part.name} visibility`,
        onclick: (event) => {
          event.stopPropagation();
          if (event.altKey) ui.solo = isSolo ? null : { kind: 'part', name: part.name };
          else {
            if (ui.solo) ui.solo = null;
            if (ui.hidden.has(part.name)) ui.hidden.delete(part.name);
            else ui.hidden.add(part.name);
          }
          render();
          syncOverlay();
        },
      }, [icon(isVisible ? 'eye' : 'eye-off', { size: 14 })]);

      const twisty = el('button', {
        type: 'button',
        class: 'conn-twisty',
        'aria-label': isExpanded ? `Collapse ${part.name}` : `Expand ${part.name}`,
        onclick: (event) => {
          event.stopPropagation();
          if (isExpanded) ui.expanded.delete(part.name);
          else ui.expanded.add(part.name);
          renderBody();
        },
      }, [icon(isExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]);

      const rail = el('span', { class: 'conn-color-rail' });

      const targetDot = el('span', { class: 'conn-target-dot' });

      const row = el('div', {
        class: `conn-row conn-group-row${isSelectedPart ? ' is-selected' : ''}${hasSelectedChild ? ' has-selected-child' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        'aria-expanded': String(isExpanded),
        'aria-selected': String(isSelectedPart),
        dataset: { partName: part.name },
      }, [
        eyeBtn,
        twisty,
        rail,
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-group-name', text: part.name }),
          el('span', {
            class: `conn-row-meta${!allSet ? ' is-unreviewed' : ''}`,
            text: [`${formatCount(part.assignedCount)}/${formatCount(part.members.length)} set`,
              groupConfiguration(part) === undefined ? 'Mixed settings' : printConfigurationTag(groupConfiguration(part))].filter(Boolean).join(' · '),
          }),
        ]),
        el('button', {
          type: 'button',
          class: `conn-target-btn${isSelectedPart ? ' selected' : hasSelectedChild ? ' partial' : ''}`,
          title: 'Target all copies. Shift-click to add or remove a group.',
          'aria-label': `Target ${part.name}`,
          onclick: (event) => {
            event.stopPropagation();
            selectPart(part.name, event.shiftKey);
          },
        }, [targetDot]),
      ]);
      row.style.setProperty('--row-color', part.color);

      row.addEventListener('click', (event) => {
        selectPart(part.name, event.shiftKey, true);
      });
      row.addEventListener('keydown', (event) => {
        if (event.target !== row) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (event.key === ' ') event.preventDefault();
        selectPart(part.name, event.shiftKey, true);
        [...root.querySelectorAll('.conn-row[role="treeitem"]')]
          .find((n) => n.dataset.partName === part.name && !n.dataset.instanceId)
          ?.focus?.();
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
          const bed = assignments[member.id]?.print_bed_face;
          const isChildSelected = activeInstanceId === member.id;
          const isChildSolo = ui.solo?.kind === 'instance' && ui.solo.id === member.id;
          const childRail = el('span', { class: 'conn-color-rail conn-color-rail-child' });
          const sq = el('span', { class: `conn-target-square${isChildSelected ? ' selected' : ''}` });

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
              title: isChildSolo ? 'Solo active · click to exit' : 'Solo this body instance',
              'aria-label': `Solo ${partBaseName(member.name)} #${member.id}`,
              onclick: (event) => {
                event.stopPropagation();
                ui.solo = isChildSolo ? null : { kind: 'instance', id: member.id };
                render();
                syncOverlay();
              },
            }, [icon('focus', { size: 13 })]),
            childRail,
            el('div', { class: 'conn-row-main' }, [
              el('span', { class: 'conn-pair-name', text: `${partBaseName(member.name)} #${member.id}` }),
              el('span', {
                class: `conn-row-meta${!Number.isInteger(bed) ? ' is-unreviewed' : ''}`,
                text: Number.isInteger(bed)
                  ? [`Face ${bed}`, printConfigurationTag(assignments[member.id]?.print_configuration)].filter(Boolean).join(' · ')
                  : 'Isotropic',
              }),
            ]),
            el('span', { class: 'conn-target-btn' }, [sq]),
          ]);
          childRow.style.setProperty('--row-color', part.color);
          childRow.addEventListener('click', () => {
            activePartName = part.name;
            selectedPartNames = new Set([part.name]);
            activeInstanceId = member.id;
            editorDismissed = false;
            syncTaskTarget(printed);
            render();
            syncOverlay();
          });
          childRow.addEventListener('keydown', (event) => {
            if (event.target !== childRow) return;
            if (event.key !== 'Enter' && event.key !== ' ') return;
            if (event.key === ' ') event.preventDefault();
            childRow.click();
            [...root.querySelectorAll('.conn-row[role="treeitem"]')]
              .find((n) => n.dataset.instanceId === String(member.id))
              ?.focus?.();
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

    if (isotropic.length && !q) {
      const isoExpanded = ui.expanded.has('__isotropic__');
      tree.append(el('div', {
        class: 'conn-row conn-group-row conn-dismissed-row',
        onclick: () => {
          if (isoExpanded) ui.expanded.delete('__isotropic__');
          else ui.expanded.add('__isotropic__');
          renderBody();
        },
      }, [
        el('span', { class: 'conn-eye-spacer' }),
        el('span', { class: 'conn-twisty' }, [icon(isoExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
        el('span', { class: 'conn-color-rail conn-rail-muted' }),
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-group-name', text: 'Isotropic parts (no print-bed face)' }),
          el('span', { class: 'conn-row-meta', text: `${formatCount(isotropic.length)}` }),
        ]),
      ]));
      if (isoExpanded) {
        for (const item of isotropic) {
          tree.append(el('div', { class: 'conn-row conn-pair-row conn-dismissed-row' }, [
            el('span', { class: 'conn-eye-spacer' }),
            el('span', { class: 'conn-color-rail conn-color-rail-child conn-rail-muted' }),
            el('div', { class: 'conn-row-main' }, [
              el('span', { class: 'conn-pair-name', text: item.name }),
              el('span', { class: 'conn-row-meta', text: `${formatCount(item.members.length)} isotropic` }),
            ]),
          ]));
        }
      }
    }

    if (!printed.length) {
      tree.append(el('p', {
        class: 'hint conn-empty',
        text: 'None of the assigned materials use a directional layer model.',
      }));
    } else if (query.trim() && !tree.childElementCount) {
      tree.append(el('p', {
        class: 'hint conn-empty',
        text: `No parts match "${query.trim()}".`,
      }));
    }
    return tree;
  }

  function configurationKey(config) {
    const settings = printSettingsOf(config);
    return settings == null ? 'solid' : JSON.stringify(settings, Object.keys(settings).sort());
  }

  function groupConfiguration(part) {
    const assignments = currentPhysical.assembly_assignments;
    const configs = part.members.map(({ id }) => printSettingsOf(assignments[id]?.print_configuration));
    return configs.every((config) => configurationKey(config) === configurationKey(configs[0]))
      ? configs[0] : undefined;
  }

  function renderEditor(printed) {
    const assignments = currentPhysical?.assembly_assignments ?? {};
    const part = printed.find((entry) => entry.name === activePartName);
    if (!part || editorDismissed) {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
      return;
    }
    const isOverride = activeInstanceId != null;
    const selectedParts = printed.filter((entry) => selectedPartNames.has(entry.name));
    const members = isOverride ? part.members.filter(({ id }) => id === activeInstanceId)
      : selectedParts.flatMap((entry) => entry.members);
    const ids = members.map(({ id }) => id);
    const multiple = !isOverride && selectedParts.length > 1;
    const repInstance = members[0];
    const configs = ids.map((id) => printSettingsOf(assignments[id]?.print_configuration));
    const mixed = !configs.every((config) => configurationKey(config) === configurationKey(configs[0]));
    const missingBed = ids.filter((id) => !Number.isInteger(assignments[id]?.print_bed_face)).length;
    const plastic = ids.filter((id) => assignments[id]?.plasticity).length;
    const blocked = [
      missingBed ? `Set print-bed faces on ${formatCount(missingBed)} selected bodies before applying print settings.` : null,
      plastic ? `Walls & infill are not available on ${formatCount(plastic)} selected bodies with plasticity.` : null,
    ].filter(Boolean).join(' ');
    const applySettings = (config) => {
      callbacks.setPrintTarget(repInstance.id, ids);
      callbacks.setAssemblyPrintConfiguration(config);
    };
    const settings = blocked ? null : printSettingsOf(mixed ? null : configs[0]);
    const cavityData = currentModel?.cavities?.[String(repInstance.id)] ?? null;
    const content = el('div', { class: 'mat-editor-body' });

    // Dense label/value matrix keeps the card compact below the print-bed tree.
    const matrix = el('table', { class: 'setup-prop-matrix', 'aria-label': 'Print settings' });
    const tbody = el('tbody');
    const labelCell = (text) => el('th', { class: 'setup-matrix-label', text });

    if (multiple) {
      content.append(el('p', {
        class: 'hint',
        text: `${selectedParts.map(({ name }) => name).join(' · ')} · Print settings apply to all selected bodies. Select one group to change its print-bed faces.`,
      }));
    } else {
      const flatFaces = (currentModel?.faces ?? []).filter(({ instance_id, outward_normal, type, cavity }) =>
        instance_id === repInstance.id && outward_normal && type === 'Plane' && !cavity)
        .sort((a, b) => b.area_mm2 - a.area_mm2);
      const bedSelect = el('select', {
        class: 'setup-matrix-select',
        'aria-label': `Print-bed face (${partBaseName(repInstance.name)} #${repInstance.id})`,
        title: `Flat face of ${partBaseName(repInstance.name)} #${repInstance.id} resting on the print bed`,
      }, [
        el('option', { value: '', text: 'Isotropic · no print-bed face' }),
        ...flatFaces.map((face) => el('option', { value: face.id, text: `Face ${face.id} · ${formatArea(face.area_mm2)}` })),
      ]);
      bedSelect.value = assignments[repInstance.id]?.print_bed_face ?? '';
      bedSelect.addEventListener('change', () => {
        callbacks.setPrintTarget(repInstance.id, ids);
        callbacks.setAssemblyPrintBed(Number(bedSelect.value) || null);
      });
      tbody.append(el('tr', {}, [
        isOverride
          ? el('th', { class: 'setup-matrix-label' }, [
              el('span', { text: 'Bed face' }),
              el('span', { class: 'setup-matrix-branch', text: `· #${repInstance.id}` }),
            ])
          : labelCell('Bed face'),
        el('td', {}, [bedSelect]),
      ]));
    }

    const modeSelect = el('select', { class: 'setup-matrix-select', 'aria-label': 'Fill' }, [
      mixed ? el('option', { value: 'mixed', disabled: '', text: 'Mixed settings' }) : null,
      el('option', { value: 'solid', text: 'Solid (100%)' }),
      el('option', { value: 'walls', text: 'Walls & infill' }),
    ]);
    modeSelect.value = mixed ? 'mixed' : settings ? 'walls' : 'solid';
    modeSelect.disabled = Boolean(blocked);
    modeSelect.addEventListener('change', () =>
      applySettings(modeSelect.value === 'walls' ? { ...PRINT_DEFAULTS } : null));
    tbody.append(el('tr', {}, [labelCell('Fill'), el('td', {}, [modeSelect])]));

    const extras = [];
    if (settings) {
      const fieldInput = (field) => {
        const input = el('input', {
          type: 'number',
          class: 'setup-matrix-input',
          step: String(field.step),
          min: String(field.min ?? field.above),
          max: String(field.max),
          'aria-label': field.label,
          value: String(settings[field.key]),
        });
        input.addEventListener('change', () => {
          const value = input.value.trim() === '' ? NaN : Number(input.value);
          const issue = printFieldIssue(field, value);
          input.setCustomValidity(issue ?? '');
          if (issue) return input.reportValidity();
          if (value !== settings[field.key]) applySettings({ ...settings, [field.key]: value });
        });
        return input;
      };
      for (const field of PRINT_FIELDS) {
        tbody.append(el('tr', {}, [labelCell(field.short ?? field.label), el('td', {}, [fieldInput(field)])]));
      }
      const patternSelect = el('select', { class: 'setup-matrix-select', 'aria-label': 'Infill pattern' }, [
        el('option', { value: 'gyroid', text: 'Gyroid' }),
        el('option', { value: 'grid', text: 'Grid' }),
      ]);
      patternSelect.value = settings.pattern;
      patternSelect.addEventListener('change', () => {
        const next = { ...settings, pattern: patternSelect.value };
        if (next.pattern !== 'gyroid') next.near_wall_correction = false;
        applySettings(next);
      });
      tbody.append(el('tr', {}, [labelCell('Infill pattern'), el('td', {}, [patternSelect])]));

      const wallCorrection = el('input', { type: 'checkbox' });
      wallCorrection.checked = settings.pattern === 'gyroid' && settings.near_wall_correction === true;
      wallCorrection.addEventListener('change', () =>
        applySettings({ ...settings, near_wall_correction: wallCorrection.checked }));
      const correctionRow = el('tr', {}, [
        labelCell('Wall correction'),
        el('td', {}, [el('label', { class: 'check' }, [
          wallCorrection,
          el('span', { text: 'Experimental wall-support correction' }),
        ])]),
      ]);
      const correctionHint = el('p', {
        class: 'hint',
        text: 'Softens gyroid near planar and concave walls, then ramps back over 4 mm. Empirical calibration; convex walls keep more baseline stiffness.',
      });
      correctionRow.hidden = correctionHint.hidden = patternSelect.value !== 'gyroid';
      tbody.append(correctionRow);
      extras.push(correctionHint);

      if (cavityData?.cavities?.length) {
        const choice = el('select', { class: 'setup-matrix-select', 'aria-label': 'Inside of CAD cavity' }, [
          el('option', { value: 'infill', text: 'Model the void as sparse infill' }),
          el('option', { value: 'empty', text: 'Leave the void empty' }),
        ]);
        choice.value = settings.cavity;
        choice.addEventListener('change', () => applySettings({ ...settings, cavity: choice.value }));
        const wall = cavityData.wall_thickness_mm;
        const expected = Number((settings.wall_count * settings.line_width_mm).toPrecision(4));
        tbody.append(el('tr', {}, [
          labelCell(`CAD cavity · ${formatCount(cavityData.cavities.length)}`),
          el('td', {}, [choice]),
        ]));
        extras.push(el('p', {
          class: 'hint',
          text: Number.isFinite(wall)
            ? `This controls only the enclosed void. The CAD wall is dense material; its ${Number(wall.toPrecision(3))} mm thickness should be about walls × line width (${expected} mm).`
            : `This controls only the enclosed void. The CAD wall is dense material and should be about walls × line width (${expected} mm).`,
        }));
      }
    }

    matrix.append(tbody);
    content.append(matrix);
    if (blocked) {
      content.append(el('p', { class: 'hint', text: blocked }));
    } else {
      content.append(...extras.filter((node) => !node.hidden));
    }

    const otherGroups = printed
      .filter((entry) => !selectedPartNames.has(entry.name) && groupConfiguration(entry) !== undefined);
    if (otherGroups.length) {
      const source = el('select', { class: 'form-control', 'aria-label': 'Reuse print settings from group' }, [
        el('option', { value: '', text: 'Choose a source group…' }),
        ...otherGroups.map((entry) => el('option', {
          value: entry.name,
          text: `${entry.name} · ${printConfigurationTag(groupConfiguration(entry)) ?? 'Solid (100%)'}`,
        })),
      ]);
      const reuse = el('button', {
        type: 'button', class: 'tool-btn', text: 'Apply settings from group', disabled: '',
        onclick: () => {
          const from = printed.find(({ name }) => name === source.value);
          const config = from && groupConfiguration(from);
          if (from && config !== undefined && !blocked) applySettings(config);
        },
      });
      const sourceGroup = otherGroups.find(({ name }) => name === reuseSourceName);
      source.value = sourceGroup ? reuseSourceName : '';
      reuse.disabled = !source.value || Boolean(blocked);
      source.addEventListener('change', () => {
        reuseSourceName = source.value;
        reuse.disabled = !source.value || Boolean(blocked);
      });
      content.append(el('details', { class: 'conn-manual-ids' }, [
        el('summary', { text: 'Copy from another group…' }),
        el('div', { class: 'setup-task-actions' }, [source, reuse]),
      ]));
    }
    content.append(el('div', { class: 'setup-task-actions' }, [
      ...(isOverride ? [el('button', {
        type: 'button', class: 'text-button', text: `All ${part.name}`,
        onclick: () => selectPart(part.name),
      })] : []),
      el('button', {
        type: 'button', class: 'tool-btn',
        text: isOverride
          ? 'Clear this body’s print-bed face'
          : ids.length === 1 ? 'Clear print-bed face' : `Clear all ${formatCount(ids.length)} copies`,
        disabled: ids.some((id) => Number.isInteger(assignments[id]?.print_bed_face)) ? null : '',
        onclick: () => {
          callbacks.setPrintTarget(repInstance.id, ids);
          callbacks.setAssemblyPrintBed(null);
        },
      }),
    ]));
    editorRoot.hidden = false;
    editorRoot.replaceChildren(el('div', { class: 'mat-editor-head' }, [
      el('div', { class: 'mat-editor-title-wrap' }, [
        el('div', { class: 'conn-insp-tag', text: isOverride
          ? 'This copy only · 1 body'
          : multiple
            ? `${formatCount(selectedParts.length)} groups · ${formatCount(ids.length)} ${ids.length === 1 ? 'body' : 'bodies'}`
            : ids.length === 1 ? '1 body' : `All ${formatCount(ids.length)} copies of ${part.name}` }),
        el('div', { class: 'mat-editor-title', text: multiple ? `${formatCount(selectedParts.length)} selected groups` : part.name }),
      ]),
      el('div', { class: 'mat-editor-head-actions' }, [el('button', {
        type: 'button', class: 'tool-btn conn-icon-btn', title: 'Close print settings',
        'aria-label': 'Close print settings', onclick: closeEditor,
      }, [icon('x', { size: 14 })])]),
    ]), content);
  }

  let bodyContainer = null;

  function renderBody() {
    if (!bodyContainer || !currentModel || !currentPhysical) return;
    const { printed, isotropic } = partitionParts(currentModel, currentPhysical);
    const prevScroll = bodyContainer.querySelector('.conn-tree')?.scrollTop ?? 0;
    const tree = renderTree(printed, isotropic);
    bodyContainer.replaceChildren(tree);
    renderEditor(printed);
    tree.scrollTop = prevScroll;
  }

  function render() {
    if (!open || !currentModel || !currentPhysical) return;
    const reopenMenu = ui.prepareRender();
    const { printed } = partitionParts(currentModel, currentPhysical);
    root.classList.toggle('collapsed', collapsed);
    if (collapsed) {
      renderEditor(printed);
      root.replaceChildren(renderHeader(printed));
      if (reopenMenu) ui.reopenOverflow();
      return;
    }
    const prevScroll = root.querySelector('.conn-tree')?.scrollTop ?? 0;
    const search = el('input', {
      type: 'search',
      class: 'form-control conn-search',
      placeholder: 'Filter by part, body #, or face ID…',
      'aria-label': 'Filter printed parts',
      value: query,
    });
    search.addEventListener('input', () => {
      query = search.value;
      renderBody();
    });
    bodyContainer = el('div', { class: 'conn-win-body' });
    renderBody();
    root.replaceChildren(
      renderHeader(printed),
      el('div', { class: 'conn-toolbar' }, [search, el('p', { class: 'hint', text: 'Shift-click groups to edit print settings together.' })]),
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
        state.setupTask?.kind === 'print' &&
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
        if (!['geometry', 'material', 'solver', 'connections', 'supports', 'loads'].includes(state.setupTask?.kind)) {
          editorRoot.hidden = true;
          editorRoot.textContent = '';
        }
        ui.forgetOverflow();
        currentModel = null;
        currentPhysical = null;
        return false;
      }
      currentModel = state.model;
      currentPhysical = state.draft.physical;
      const { printed } = partitionParts(currentModel, currentPhysical);
      if (activePartName && !printed.some((p) => p.name === activePartName)) {
        activePartName = null;
        selectedPartNames.clear();
        activeInstanceId = null;
      }
      if (justOpened) {
        editorDismissed = false;
      }
      syncTaskTarget(printed);
      render();
      syncOverlay();
      return true;
    },
    closeEditor,
    useNeutralClay: () => ui.neutralClay,
    handleViewportPick,
    handleViewportHover,
    syncOverlay,
    resetSession() {
      editorDismissed = false;
      ui.solo = null;
      hoveredPartName = null;
      hoveredInstanceId = null;
      query = '';
      ui.peek = true;
      ui.neutralClay = true;
      ui.hideOverflow();
    },
  };
}
