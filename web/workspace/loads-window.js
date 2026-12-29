import { fieldWithGlossary, glossaryButton } from './glossary-controls.js';
import { formatCount, formatNumber, formatPressureMpa } from '../number-format.js';
import { el, icon } from './dom.js';
import { partBaseName } from './assembly.js';
import { createGuidedConfirmFooter, createLayerWindowState, positionOverflowMenu } from './layer-window.js';
import {
  directionText,
  formatArea,
  switchLoadKind,
} from './state.js';
import {
  loadDisplayAmount,
  loadDisplayUnit,
  loadSummaryText,
  loadUnitChoices,
  setLoadDisplayAmount,
  switchLoadUnit,
} from './load-units.js';
import {
  createPrescribedDisplacement,
  duplicatePrescribedDisplacement,
  formatPrescribedAmount,
  PD_MODES,
  prescribedSignHint,
  removePrescribedDisplacement,
  togglePrescribedDisplacement,
  updatePrescribedDisplacement,
} from './prescribed-displacements.js';
import { createInterferenceFit } from './interference-fit.js';
import { fitEditor } from './fit-editor.js';
import { motionNumber, refreshMotionFields } from './motion-fields.js';
import { borePreview, displacementPreview } from './motion-preview.js';
import { axisLabel, pinGeometry, planeNormal } from './motion-geometry.js';
import { extractCylinderFaces } from './assembly-face-matching.js';
import { moveAxisThroughFrames } from './part-orientation.js';

const LOAD_COLORS = ['#fb923c', '#f59e0b', '#f472b6', '#fb7185', '#38bdf8', '#a78bfa'];

/**
 * Illustrator-Layers-style right-side window for Direct Loads (assembly & single-part).
 * Hierarchy: Load case (Load 1 Primary, Load 2, ...) › Loaded faces.
 */
export function createLoadsWindow(root, editorRoot, callbacks) {
  let currentModel = null;
  let currentPhysical = null;
  let currentGuided = false;
  let selectedLoadId = null; // null = Overview; 'primary' | string = selected load row
  let selectedFace = null; // null | { loadId, faceId }
  let lastSyncedActiveLoad = null;
  let prevLoadFaces = null;
  let editorDismissed = false;
  let currentScopedBodies = new Set();
  let open = false;
  let collapsed = false;
  // Shared ephemeral layer-window state: ui.expanded (loads), ui.hidden (loads),
  // ui.solo (load id or null), ui.peek, and ui.neutralClay.
  const ui = createLayerWindowState({ expanded: ['primary'] });
  let hoveredLoadId = null;
  let hoveredFaceId = null;
  let manualIdsOpen = false;
  let manualTargetLoadId = null;
  let manualIdsNotice = '';
  // Prescribed displacements & virtual bore interference fit (motion records on
  // the same physical draft as the loads above; the DOM never owns the data).
  let selectedPDId = null; // open prescribed-displacement inspector, or null
  const cylinders = new WeakMap();
  let detection = null;
  let ifDetectError = '';
  const slice = { value: 0.5, onChange: callbacks.setBoreSection };
  let ifitEditing = false; // false = confirmed summary card, true = edit form
  let activeLoadMode = 'direct'; // 'direct' | 'prescribed' | 'interference'

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!open || !ui.closeOverflowOnEscape()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });

  function loadList() {
    if (!currentPhysical) return [];
    const primaryFaces = currentPhysical.load_faces ?? [];
    const rawExtras = currentPhysical.additional_loads ?? [];
    const showPrimary = primaryFaces.length > 0 || rawExtras.length > 0 || selectedLoadId === 'primary';
    const primary = showPrimary
      ? [{
          id: 'primary',
          rawId: null,
          name: 'Load 1 (Primary)',
          color: LOAD_COLORS[0],
          faces: primaryFaces,
          kind: currentPhysical.load_kind,
          unit: currentPhysical.load_unit,
          amount: currentPhysical.amount,
          entered_amount: currentPhysical.entered_amount,
          multiplier: currentPhysical.multiplier,
          direction: currentPhysical.direction,
          isPrimary: true,
        }]
      : [];
    const extras = rawExtras.map((load, index) => ({
      id: load.id,
      rawId: load.id,
      name: `Load ${index + 2}`,
      color: LOAD_COLORS[(index + 1) % LOAD_COLORS.length],
      faces: load.faces ?? [],
      kind: load.kind,
      unit: load.unit,
      amount: load.amount,
      entered_amount: load.entered_amount,
      multiplier: load.multiplier,
      direction: load.direction,
      isPrimary: false,
      raw: load,
    }));
    return [...primary, ...extras];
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

  function editLoad(load, patch) {
    if (load.isPrimary) {
      callbacks.editPhysical(patch);
      return;
    }
    const loads = currentPhysical.additional_loads ?? [];
    callbacks.editPhysical({
      additional_loads: loads.map((entry) => (entry.id === load.id ? { ...entry, ...patch } : entry)),
    });
  }

  function computeOverlay() {
    if (!open || !currentModel || !currentPhysical) return null;
    if (activeLoadMode === 'prescribed') {
      const prefs = callbacks.motionAppearance();
      if (!prefs.setup_items || !prefs.prescribed_displacements || !prefs.motion_face_opacity) return null;
      const patches = [];
      for (const item of pdItems()) {
        if (item?.enabled === false || !item?.faces?.length) continue;
        const emphasized = selectedPDId === item.id;
        patches.push({
          faceIds: item.faces,
          color: prefs.motion_face_color,
          opacityFront: prefs.motion_face_opacity * (emphasized ? 1 : 0.55),
          opacityBack: prefs.motion_face_opacity * (emphasized ? 0.39 : 0.17),
          emphasized,
        });
      }
      return { patches, primaryOutlines: null, ghostFaceIds: [], ghostOpacity: 0.16 };
    }
    // The sleeve alone shows the engagement. Tinting every CAD face would
    // falsely imply full-length contact on a partial fit.
    if (activeLoadMode === 'interference') return null;
    const loads = loadList();
    const patches = [];
    const focusedFaces = new Set();
    const hasFocus = Boolean(ui.solo || hoveredLoadId || hoveredFaceId != null || selectedLoadId || selectedFace);

    if (currentScopedBodies.size && currentModel.assembly) {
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

    for (const load of loads) {
      if (ui.solo && ui.solo !== load.id) continue;
      if (!ui.solo && ui.hidden.has(load.id)) continue;
      if (!load.faces.length) continue;

      const regular = [];
      const emphasized = [];
      for (const id of load.faces) {
        const isHit =
          hoveredFaceId === id ||
          (selectedFace?.loadId === load.id && selectedFace.faceId === id) ||
          ui.solo === load.id ||
          hoveredLoadId === load.id ||
          (!selectedFace && selectedLoadId === load.id && !hoveredLoadId);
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
          color: load.color,
          opacityFront: hasFocus ? 0.35 : 0.9,
          opacityBack: hasFocus ? 0 : 0.24,
          emphasized: false,
        });
      }
      if (emphasized.length) {
        patches.push({
          faceIds: emphasized,
          color: load.color,
          opacityFront: 0.94,
          opacityBack: 0.38,
          emphasized: true,
        });
      }
    }

    let ghostFaceIds = [];
    if ((ui.solo || ui.peek) && focusedFaces.size > 0 && currentModel.assembly) {
      const bodyIds = new Set();
      for (const id of focusedFaces) {
        const f = currentModel.faces.find((face) => face.id === id);
        if (f?.instance_id != null) bodyIds.add(f.instance_id);
      }
      ghostFaceIds = currentModel.faces
        .filter((f) => !bodyIds.has(f.instance_id) && !focusedFaces.has(f.id))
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

  function addAdditionalLoad() {
    const loads = currentPhysical?.additional_loads ?? [];
    const id = crypto.randomUUID();
    callbacks.editPhysical({
      additional_loads: [
        ...loads,
        {
          id,
          kind: 'force',
          faces: [],
          amount: 10,
          unit: 'force',
          multiplier: 1,
          direction: [0, 0, -1],
          direction_label: 'Custom direction',
          offset_load: null,
        },
      ],
    });
    ui.expanded.add(id);
    selectedLoadId = id;
    selectedFace = null;
    editorDismissed = false;
    lastSyncedActiveLoad = id;
    callbacks.pickAssemblyLoad(id);
  }

  function closeEditor() {
    editorDismissed = true;
    if (editorRoot) {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
    }
    root.querySelector('.conn-row.is-selected, .conn-row[aria-selected="true"]')?.focus?.();
  }

  function renderHeader(loads) {
    let titleText = 'Loads';
    let subtitleText = '';
    let glossaryTerm = 'load-region';
    if (activeLoadMode === 'prescribed') {
      const items = pdItems();
      const activeCount = items.filter((item) => item?.enabled !== false).length;
      const pdFaces = items.reduce((sum, item) => sum + (item?.faces?.length ?? 0), 0);
      titleText = 'Prescribed displacements';
      subtitleText = `${formatCount(activeCount)} active · ${formatCount(pdFaces)} ${pdFaces === 1 ? 'face' : 'faces'}`;
      glossaryTerm = 'prescribed-displacement';
    } else if (activeLoadMode === 'interference') {
      const fit = ifitItems()[0] ?? null;
      titleText = 'Interference fit';
      subtitleText = fit
        ? `${formatCount(fit.faces?.length ?? 0)} exterior ${fit.faces?.length === 1 ? 'face' : 'faces'}${fit.enabled === false ? ' · disabled' : ''}`
        : 'Not configured';
      glossaryTerm = 'interference-fit';
    } else {
      const totalFaces = loads.reduce((sum, l) => sum + l.faces.length, 0);
      subtitleText = loads.length
        ? `${formatCount(loads.length)} ${loads.length === 1 ? 'load' : 'loads'} · ${totalFaces} ${totalFaces === 1 ? 'face' : 'faces'}`
        : 'No surface loads yet';
    }
    const scopedCount = currentScopedBodies.size;
    const head = el('div', { class: 'conn-win-head' }, [
      el('div', { class: 'conn-win-title-wrap' }, [
        el('div', { class: 'conn-win-title', text: titleText }),
        el('div', {
          class: 'conn-win-subtitle',
          text: subtitleText,
        }),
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
          : currentModel?.assembly
            ? el('button', {
                type: 'button',
                class: `tool-btn conn-foot-btn${ui.peek ? ' active' : ''}`,
                'aria-pressed': String(ui.peek),
                title: 'Ghost unloaded bodies when inspecting a load',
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
          'data-glossary': glossaryTerm,
          'aria-label': `Explain ${titleText.toLowerCase()} in the glossary`,
          title: `Explain ${titleText.toLowerCase()} in the glossary`,
        }, [icon('circle-question-mark', { size: 13 })]),
        (() => {
          const overflowBtn = el('button', {
            type: 'button',
            class: 'tool-btn conn-icon-btn',
            title: 'Loads window menu',
            'aria-label': 'Loads window menu',
            'aria-expanded': 'false',
            popovertarget: 'loadsOverflowMenu',
          }, [icon('ellipsis-vertical', { size: 15 })]);
          ui.overflowBtn = overflowBtn;
          return overflowBtn;
        })(),
        el('button', {
          type: 'button',
          class: 'tool-btn conn-icon-btn',
          title: collapsed ? 'Expand Loads window' : 'Collapse Loads window',
          'aria-label': collapsed ? 'Expand Loads window' : 'Collapse Loads window',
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
      id: 'loadsOverflowMenu',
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
        text: 'Show all load overlays',
        onclick: () => {
          if (menu.matches(':popover-open')) menu.hidePopover();
          ui.hidden.clear();
          ui.solo = null;
          selectedLoadId = null;
          selectedFace = null;
          lastSyncedActiveLoad = null;
          callbacks.pickAssemblyLoad(null);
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

  function renderTree(loads) {
    const tree = el('div', { class: 'conn-tree', role: 'tree', 'aria-label': 'Load cases' });

    for (const load of loads) {
      const isExpanded = ui.expanded.has(load.id);
      const isSelected = selectedLoadId === load.id && !selectedFace;
      const hasSelectedChild = selectedFace?.loadId === load.id;
      const isSolo = ui.solo === load.id;
      const isVisible = ui.solo ? isSolo : !ui.hidden.has(load.id);
      const unit = loadDisplayUnit({ load_kind: load.kind, load_unit: load.unit });
      const displayVal = load.isPrimary
        ? loadDisplayAmount(currentPhysical)
        : (load.entered_amount ?? load.amount * unit.perDisplay);
      const faceCount = load.faces.length;
      const meta = `${formatNumber(displayVal)} ${unit.symbol} · ${faceCount} ${faceCount === 1 ? 'face' : 'faces'}`;

      const rail = el('span', { class: 'conn-color-rail' });
      const dot = el('span', { class: 'conn-target-dot' });

      const row = el('div', {
        class: `conn-row conn-group-row${isSelected ? ' is-selected' : ''}${hasSelectedChild ? ' has-selected-child' : ''}`,
        role: 'treeitem',
        tabindex: '0',
        'aria-expanded': String(isExpanded),
        dataset: { loadId: load.id },
      }, [
        el('button', {
          type: 'button',
          class: `conn-eye-btn${isVisible ? ' on' : ''}${isSolo ? ' solo' : ''}`,
          title: 'Click: toggle overlay · Alt + click: solo load',
          'aria-label': `Toggle ${load.name} visibility`,
          onclick: (event) => {
            event.stopPropagation();
            if (event.altKey) ui.solo = isSolo ? null : load.id;
            else {
              if (ui.solo) ui.solo = null;
              if (ui.hidden.has(load.id)) ui.hidden.delete(load.id);
              else ui.hidden.add(load.id);
            }
            render();
            syncOverlay();
          },
        }, [icon(isVisible ? 'eye' : 'eye-off', { size: 14 })]),
        el('button', {
          type: 'button',
          class: 'conn-twisty',
          'aria-label': isExpanded ? `Collapse ${load.name}` : `Expand ${load.name}`,
          onclick: (event) => {
            event.stopPropagation();
            if (isExpanded) ui.expanded.delete(load.id);
            else ui.expanded.add(load.id);
            renderBody();
          },
        }, [icon(isExpanded ? 'chevron-down' : 'chevron-right', { size: 13 })]),
        rail,
        el('div', { class: 'conn-row-main' }, [
          el('span', { class: 'conn-group-name', text: load.name }),
          el('span', {
            class: `conn-row-meta${!load.faces.length ? ' is-unreviewed' : ''}`,
            text: meta,
          }),
        ]),
        el('span', { class: `conn-target-btn${isSelected ? ' selected' : hasSelectedChild ? ' partial' : ''}` }, [dot]),
      ]);
      row.style.setProperty('--row-color', load.color);

      row.addEventListener('click', () => {
        if (isSelected && !editorDismissed) {
          selectedLoadId = null;
          selectedFace = null;
          lastSyncedActiveLoad = null;
          callbacks.pickAssemblyLoad(null);
        } else {
          selectedLoadId = load.id;
          selectedFace = null;
          editorDismissed = false;
          lastSyncedActiveLoad = load.rawId ?? null;
          callbacks.pickAssemblyLoad(load.rawId);
        }
        render();
        syncOverlay();
      });
      row.addEventListener('keydown', (event) => {
        if (event.target !== row) return;
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (event.key === ' ') event.preventDefault();
        row.click();
        [...root.querySelectorAll('.conn-row[role="treeitem"]')]
          .find((n) => n.dataset.loadId === load.id && !n.dataset.faceId)
          ?.focus?.();
      });
      row.addEventListener('mouseenter', () => {
        hoveredLoadId = load.id;
        syncOverlay();
      });
      row.addEventListener('mouseleave', () => {
        if (hoveredLoadId === load.id) {
          hoveredLoadId = null;
          syncOverlay();
        }
      });
      tree.append(row);

      if (isExpanded) {
        if (!load.faces.length) {
          tree.append(el('div', { class: 'conn-row conn-pair-row conn-dismissed-row' }, [
            el('span', { class: 'conn-eye-spacer' }),
            el('span', { class: 'hint', text: 'Left-click faces in 3D to add to this load.' }),
          ]));
        }
        for (const faceId of load.faces) {
          const childSelected = selectedFace?.loadId === load.id && selectedFace.faceId === faceId;
          const childRail = el('span', { class: 'conn-color-rail conn-color-rail-child' });
          const childRow = el('div', {
            class: `conn-row conn-pair-row${childSelected ? ' is-selected' : ''}`,
            role: 'treeitem',
            tabindex: '0',
            dataset: { loadId: load.id, faceId: String(faceId) },
          }, [
            el('span', { class: 'conn-eye-spacer' }),
            childRail,
            el('div', { class: 'conn-row-main' }, [
              el('span', { class: 'conn-pair-name', text: faceLabel(faceId) }),
            ]),
            el('button', {
              type: 'button',
              class: 'chip-del',
              title: 'Remove loaded face',
              'aria-label': `Remove loaded face ${faceId}`,
              onclick: (event) => {
                event.stopPropagation();
                if (load.isPrimary) callbacks.removeLoadFace(faceId);
                else editLoad(load, { faces: load.faces.filter((id) => id !== faceId) });
              },
            }, [icon('x', { size: 12 })]),
          ]);
          childRow.style.setProperty('--row-color', load.color);
          childRow.addEventListener('click', () => {
            selectedLoadId = load.id;
            selectedFace = { loadId: load.id, faceId };
            editorDismissed = false;
            lastSyncedActiveLoad = load.rawId ?? null;
            callbacks.pickAssemblyLoad(load.rawId);
            render();
            syncOverlay();
          });
          childRow.addEventListener('keydown', (event) => {
            if (event.target !== childRow) return;
            if (event.key !== 'Enter' && event.key !== ' ') return;
            if (event.key === ' ') event.preventDefault();
            childRow.click();
            [...root.querySelectorAll('.conn-row[role="treeitem"]')]
              .find((n) => n.dataset.loadId === load.id && n.dataset.faceId === String(faceId))
              ?.focus?.();
          });
          childRow.addEventListener('mouseenter', () => {
            hoveredFaceId = faceId;
            syncOverlay();
          });
          childRow.addEventListener('mouseleave', () => {
            if (hoveredFaceId === faceId) {
              hoveredFaceId = null;
              syncOverlay();
            }
          });
          tree.append(childRow);
        }
      }
    }

    const nextColor = LOAD_COLORS[loads.length % LOAD_COLORS.length];
    const addRow = el('button', {
      type: 'button',
      class: 'conn-row conn-group-row conn-add-row',
      title: `Add Load ${formatCount(loads.length + 1)}`,
      onclick: () => {
        if (loads.length) return addAdditionalLoad();
        // The first force uses the existing primary controls. Opening its
        // editor alone creates no load record or empty additional load.
        selectedLoadId = 'primary';
        selectedFace = null;
        editorDismissed = false;
        lastSyncedActiveLoad = null;
        callbacks.pickAssemblyLoad(null);
      },
    }, [
      el('span', { class: 'conn-eye-spacer', 'aria-hidden': 'true' }),
      el('span', { class: 'conn-twisty', 'aria-hidden': 'true' }, [icon('plus', { size: 13 })]),
      el('span', { class: 'conn-color-rail', 'aria-hidden': 'true' }),
      el('span', { class: 'conn-row-main' }, [
        el('span', { class: 'conn-group-name', text: 'New load' }),
      ]),
      el('span', { class: 'conn-target-btn', 'aria-hidden': 'true' }, [
        el('span', { class: 'conn-target-dot' }),
      ]),
    ]);
    addRow.style.setProperty('--row-color', nextColor);
    tree.append(addRow);

    return tree;
  }

  function renderActionBar(loads) {
    const active = loads.find((l) => l.id === selectedLoadId) ?? null;
    return el('div', { class: 'conn-action-bar' }, [
      el('button', {
        type: 'button',
        class: 'tool-btn conn-foot-btn',
        disabled: active?.faces.length ? null : '',
        text: 'Clear faces',
        onclick: () => {
          if (!active) return;
          if (active.isPrimary) callbacks.clearPrimaryLoadFaces();
          else editLoad(active, { faces: [] });
        },
      }),
      active && !active.isPrimary
        ? el('button', {
            type: 'button',
            class: 'tool-btn conn-foot-btn conn-icon-btn',
            title: `Remove ${active.name}`,
            'aria-label': `Remove ${active.name}`,
            onclick: () => {
              selectedLoadId = null;
              selectedFace = null;
              lastSyncedActiveLoad = null;
              callbacks.pickAssemblyLoad(null);
              callbacks.editPhysical({
                additional_loads: (currentPhysical.additional_loads ?? []).filter((entry) => entry.id !== active.id),
              });
            },
          }, [icon('trash-2', { size: 13 })])
        : null,
    ]);
  }

  function renderInspector(loads) {
    const inspector = el('div', { class: 'conn-inspector' });
    const load = loads.find((l) => l.id === selectedLoadId) ?? null;
    if (!load) {
      inspector.append(
        el('div', { class: 'conn-insp-head' }, [
          el('span', { class: 'conn-insp-tag', text: 'Overview · all load cases' }),
        ]),
        el('p', {
          class: 'hint',
          text: 'Select a load case above to adjust magnitude, units, or direction, or left-click faces in 3D to add to the primary load.',
        }),
      );
      return inspector;
    }

    const units = loadUnitChoices(load.kind, true);
    const unit = loadDisplayUnit({ load_kind: load.kind, load_unit: load.unit });
    const torque = load.kind === 'torque';
    const displayVal = load.isPrimary
      ? loadDisplayAmount(currentPhysical)
      : (load.entered_amount ?? load.amount * unit.perDisplay);

    const kindSelect = el('select', { class: 'form-control', 'aria-label': 'Load mechanism' }, [
      el('option', { value: 'force', text: 'Force' }),
      el('option', { value: 'mass', text: 'Object weight' }),
      el('option', { value: 'pressure', text: 'Pressure' }),
      el('option', { value: 'torque', text: 'Applied torque' }),
    ]);
    kindSelect.value = load.kind;
    kindSelect.addEventListener('change', () => {
      if (load.isPrimary) {
        callbacks.editPhysical((physical) => switchLoadKind(physical, kindSelect.value));
      } else {
        editLoad(load, {
          kind: kindSelect.value, unit: kindSelect.value, entered_amount: null,
          direction_label: kindSelect.value === 'torque' ? 'Custom axis' : load.direction_label,
        });
      }
    });

    const unitSelect = el('select', { class: 'form-control', 'aria-label': 'Display unit' },
      units.map(({ value, label }) => el('option', { value, text: label })),
    );
    unitSelect.value = load.unit;
    unitSelect.addEventListener('change', () => {
      if (load.isPrimary) {
        callbacks.editPhysical((physical) => switchLoadUnit(physical, unitSelect.value));
      } else {
        editLoad(load, { unit: unitSelect.value, entered_amount: null });
      }
    });

    const amountInput = el('input', {
      type: 'number', min: 1e-12, step: 'any', class: 'form-control',
      value: Number.isFinite(displayVal) ? Number(displayVal.toPrecision(7)) : '',
    });
    amountInput.addEventListener('change', () => {
      const value = amountInput.valueAsNumber;
      if (!Number.isFinite(value) || value <= 0) return;
      if (load.isPrimary) {
        callbacks.editPhysical((physical) => setLoadDisplayAmount(physical, value));
      } else {
        editLoad(load, { amount: value / unit.perDisplay, entered_amount: value });
      }
    });

    const multInput = el('input', {
      type: 'number', min: 0.01, step: 'any', class: 'form-control',
      value: load.multiplier,
    });
    multInput.addEventListener('change', () => {
      const value = multInput.valueAsNumber;
      if (Number.isFinite(value) && value > 0) editLoad(load, { multiplier: value });
    });

    const dirInputs = ['X', 'Y', 'Z'].map((axis, index) => {
      const input = el('input', {
        type: 'number', step: '0.1', class: 'form-control',
        'aria-label': `${torque ? 'Torque axis' : 'Direction'} ${axis}`,
        value: load.direction[index],
      });
      input.addEventListener('change', () => {
        if (!Number.isFinite(input.valueAsNumber)) return;
        const nextDir = load.direction.map((old, i) => (i === index ? input.valueAsNumber : old));
        editLoad(load, { direction: nextDir });
      });
      return input;
    });

    const summaryLoad = {
      ...load, load_kind: load.kind, load_unit: load.unit, study_up: currentPhysical.study_up,
    };
    const amountSummary = load.isPrimary || torque
      ? loadSummaryText(summaryLoad)
      : load.kind === 'pressure'
        ? `Solver amount ${formatPressureMpa(load.amount)}`
        : `Solver amount ${formatNumber(load.amount)} ${loadDisplayUnit({ load_kind: load.kind }).symbol}`;
    const summary = `${amountSummary} · ${directionText(summaryLoad)}`;

    inspector.append(...[
      selectedFace?.loadId === load.id
        ? el('p', { class: 'hint', text: `Focused face: ${faceLabel(selectedFace.faceId)}` })
        : null,
      el('div', { class: 'two-col' }, [
        el('label', { class: 'field-label' }, ['Mechanism', kindSelect]),
        el('label', { class: 'field-label' }, ['Display unit', unitSelect]),
      ]),
      el('div', { class: 'two-col' }, [
        el('label', { class: 'field-label' }, [`Amount · ${unit.symbol}`, amountInput]),
        el('label', { class: 'field-label' }, ['Multiply by', multInput]),
      ]),
      el('label', { class: 'field-label' }, [
        torque ? 'Torque axis (X, Y, Z)' : 'Direction (X, Y, Z)',
        el('div', { class: 'three-col' }, dirInputs),
      ]),
      el('div', { class: 'conn-insp-actions' }, [
        el('button', {
          type: 'button',
          class: 'text-button',
          text: torque ? 'Reverse twist' : 'Use downward (0, 0, −1)',
          onclick: () => editLoad(load, { direction: torque ? load.direction.map((value) => -value) : [0, 0, -1] }),
        }),
      ]),
      el('p', { class: 'hint conn-physics-note', text: summary.endsWith('.') ? summary : `${summary}.` }),
      torque ? el('p', {
        class: 'hint',
      }, [
        'Point your right thumb along the axis. Your fingers curl in the twist direction. ',
        el('button', {
          class: 'help-q summary-help-q', type: 'button', dataset: { glossary: 'applied-torque' },
          'aria-label': 'Explain applied torque in the glossary', title: 'Explain applied torque in the glossary',
        }, [icon('circle-question-mark', { size: 12 })]),
      ]) : null,
    ].filter((child) => child != null));
    return inspector;
  }

  function renderEditor(loads) {
    if (!editorRoot) return;
    const load = loads.find((l) => l.id === selectedLoadId) ?? null;
    if (!open || !load || editorDismissed) {
      editorRoot.hidden = true;
      editorRoot.textContent = '';
      return;
    }
    const previousScroll = editorRoot.querySelector('.conn-inspector')?.scrollTop ?? 0;
    const swatchDot = el('span', { class: 'mat-editor-swatch' });
    swatchDot.style.setProperty('--row-color', load.color);
    const head = el('div', { class: 'mat-editor-head' }, [
      el('div', { class: 'mat-editor-title-wrap' }, [
        el('div', { class: 'mat-editor-kicker' }, [
          swatchDot,
          el('span', { class: 'conn-insp-tag', text: `Active pick target · ${load.name}` }),
        ]),
        el('div', { class: 'mat-editor-title' }, [
          load.name,
          el('button', {
            type: 'button',
            class: 'help-q summary-help-q',
            'data-glossary': 'load-region',
            'aria-label': 'Explain loads in the glossary',
            title: 'Explain loads',
          }, [icon('circle-question-mark', { size: 13 })]),
        ]),
      ]),
      el('div', { class: 'mat-editor-head-actions' }, [
        el('button', {
          type: 'button',
          class: 'tool-btn conn-icon-btn',
          title: 'Close load settings',
          'aria-label': 'Close load settings',
          onclick: closeEditor,
        }, [icon('x', { size: 14 })]),
      ]),
    ]);
    const inspector = renderInspector(loads);
    const hasFaces = (load.faces?.length ?? 0) > 0;
    const hasAmount = Number.isFinite(load.amount) && load.amount > 0;
    const footer = createGuidedConfirmFooter({
      guided: currentGuided,
      ready: hasFaces && hasAmount,
      reason: !hasFaces
        ? 'Right-click or click a face on the part to apply this load.'
        : 'Enter an amount greater than 0.',
      onConfirm: closeEditor,
    });
    editorRoot.hidden = false;
    editorRoot.replaceChildren(...[head, inspector, footer].filter(Boolean));
    inspector.scrollTop = previousScroll;
  }

  let bodyContainer = null;

  function renderManualFaceIdPanel(loads) {
    if (!loads.length) return null;
    const validIds = new Set(loads.map((l) => l.id));
    const defaultLoad = validIds.has(selectedLoadId)
      ? selectedLoadId
      : (validIds.has(manualTargetLoadId) ? manualTargetLoadId : loads[0].id);
    manualTargetLoadId = defaultLoad;

    const idInput = el('input', {
      type: 'text',
      inputmode: 'numeric',
      class: 'form-control',
      placeholder: 'CAD face IDs (e.g. 12, 14)',
      'aria-label': 'CAD face IDs',
    });
    const loadSelect = el('select', {
      class: 'form-control',
      'aria-label': 'Load for CAD face IDs',
      onchange: () => { manualTargetLoadId = loadSelect.value; },
    }, loads.map((l) => el('option', {
      value: l.id,
      text: l.name,
      selected: l.id === defaultLoad ? '' : null,
    })));
    const noticeEl = el('div', { class: 'hint conn-manual-ids-notice', text: manualIdsNotice, hidden: manualIdsNotice ? null : '' });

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
      const targetId = loadSelect.value;
      manualTargetLoadId = targetId;
      selectedLoadId = targetId;
      const targetLoad = loads.find((l) => l.id === targetId);
      callbacks.pickAssemblyLoad(targetLoad ? targetLoad.rawId : null);
      idInput.value = '';
      for (const faceId of parsed) callbacks.pickFace(faceId, 0);
    };

    idInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submitFaceIds();
      }
    });

    const details = el('details', { class: 'conn-manual-ids conn-manual-ids-window', open: manualIdsOpen ? '' : null }, [
      el('summary', { text: 'Assign by CAD face ID' }),
      el('div', { class: 'conn-manual-ids-body' }, [
        idInput,
        el('div', { class: 'setup-task-actions' }, [
          loadSelect,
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

  /* ---------------------------------------------------------------- */
  /* Prescribed displacements & virtual bore interference fit          */
  /*                                                                   */
  const PD_MODE_BADGES = {
    linear: 'Linear',
    face_normal: 'Normal',
    radial: 'Radial',
    angular: 'Angular',
  };
  // Only these modes accept *RIGID BODY coupling in the CalculiX adapter;
  // face normals and radial travel stay per-node local.
  const RIGID_COUPLING_MODES = new Set(['linear', 'angular']);

  function pdItems() {
    return Array.isArray(currentPhysical?.prescribed_displacements)
      ? currentPhysical.prescribed_displacements
      : [];
  }

  function ifitItems() {
    return Array.isArray(currentPhysical?.interference_fits)
      ? currentPhysical.interference_fits
      : [];
  }

  function setPrescribedDisplacements(items) {
    callbacks.editPhysical((physical) => ({ ...physical, prescribed_displacements: items }));
    callbacks.onMotionOverlayChange?.();
  }

  function setInterferenceFits(items) {
    callbacks.editPhysical((physical) => ({ ...physical, interference_fits: items }));
    callbacks.onMotionOverlayChange?.();
  }

  function patchPrescribed(id, patch) {
    setPrescribedDisplacements(updatePrescribedDisplacement(pdItems(), id, patch));
  }

  function addPrescribed(mode) {
    const next = [...pdItems(), createPrescribedDisplacement(pdItems(), mode)];
    selectedPDId = next[next.length - 1]?.id ?? null;
    setPrescribedDisplacements(next);
  }

  function duplicatePrescribed(id) {
    const next = duplicatePrescribedDisplacement(pdItems(), id);
    selectedPDId = next[next.length - 1]?.id ?? null;
    setPrescribedDisplacements(next);
  }

  function removePrescribed(id) {
    if (selectedPDId === id) selectedPDId = null;
    setPrescribedDisplacements(removePrescribedDisplacement(pdItems(), id));
  }

  async function detectInterferenceFit(previous = null) {
    if (detection) return;
    const request = { model: currentModel, orientation: currentPhysical.part_orientation };
    detection = request;
    ifDetectError = '';
    render();
    try {
      const detected = await callbacks.selectCylindricalFaces();
      if (detection !== request || currentModel !== request.model || currentPhysical?.part_orientation !== request.orientation) return;
      const record = createInterferenceFit(detected, request.orientation, ifitItems()[0] ?? previous);
      if (!record.faces.length) throw Error('No exterior cylindrical faces were detected.');
      ifitEditing = true;
      setInterferenceFits([record]);
    } catch (error) {
      if (detection === request) ifDetectError = error?.message ?? 'Face detection failed.';
    } finally {
      if (detection === request) {
        detection = null;
        if (open) render();
      }
    }
  }

  function selectMotion(id) {
    selectedPDId = id;
    render();
    syncOverlay();
    callbacks.onMotionOverlayChange?.();
  }

  function pickMotionFace(faceId, match, clear) {
    if (!open || activeLoadMode === 'direct') return false;
    if (activeLoadMode === 'interference') {
      callbacks.notice('Use Detect pin to select the exterior faces.');
      return true;
    }
    const item = pdItems().find((entry) => entry.id === selectedPDId);
    if (!item || item.enabled === false) {
      callbacks.notice('Open an enabled displacement to pick its faces.');
      return true;
    }
    const faces = new Set(item.faces);
    const remove = faces.has(faceId);
    const candidates = match ? callbacks.matchedFaces(faceId) : [faceId];
    if (clear) {
      const body = currentModel.faces.find((f) => f.id === faceId)?.instance_id;
      for (const face of currentModel.faces) if (face.instance_id === body) faces.delete(face.id);
    } else {
      for (const id of candidates) {
        if (remove) faces.delete(id);
        else faces.add(id);
      }
    }
    patchPrescribed(item.id, { faces: [...faces] });
    return true;
  }

  function vectorInputs(label, vector, onCommit) {
    const values = vector ?? [0, 0, 0];
    const inputs = ['X', 'Y', 'Z'].map((axis, index) => motionNumber(
      `${label} ${axis}`, values[index],
      (next) => onCommit(values.map((v, i) => i === index ? next : v)),
      { step: '0.1' },
    ));
    return el('div', { class: 'three-col' }, inputs);
  }

  function renderPrescribedRow(item) {
    const enabled = item?.enabled !== false;
    const selected = selectedPDId === item.id;
    const faces = Array.isArray(item.faces) ? item.faces : [];
    const badge = PD_MODE_BADGES[item?.mode] ?? item?.mode ?? '—';
    const meta = `${formatPrescribedAmount(item)} · ${faces.length} ${faces.length === 1 ? 'face' : 'faces'}`;
    const row = el('div', {
      class: `conn-row conn-pair-row${selected ? ' is-selected' : ''}${enabled ? '' : ' is-disabled'}`,
      role: 'treeitem',
      tabindex: '0',
      dataset: { pdId: item.id },
    }, [
      el('button', {
        type: 'button',
        class: 'motion-enable',
        'aria-pressed': String(enabled),
        title: 'Enable or disable this prescribed motion',
        'aria-label': `${enabled ? 'Disable' : 'Enable'} prescribed motion ${item.id}`,
        onclick: (event) => {
          event.stopPropagation();
          setPrescribedDisplacements(togglePrescribedDisplacement(pdItems(), item.id));
        },
        text: enabled ? 'On' : 'Off',
      }),
      el('span', { class: 'conn-insp-tag', text: badge }),
      el('div', { class: 'conn-row-main' }, [
        el('span', { class: 'conn-pair-name', text: item.name || item.id }),
        el('span', { class: `conn-row-meta${faces.length ? '' : ' is-unreviewed'}`, text: meta }),
      ]),
      el('button', {
        type: 'button',
        class: 'chip-del',
        title: 'Duplicate prescribed motion',
        'aria-label': `Duplicate prescribed motion ${item.id}`,
        onclick: (event) => {
          event.stopPropagation();
          duplicatePrescribed(item.id);
        },
      }, [icon('copy-plus', { size: 12 })]),
      el('button', {
        type: 'button',
        class: 'chip-del',
        title: 'Remove prescribed motion',
        'aria-label': `Remove prescribed motion ${item.id}`,
        onclick: (event) => {
          event.stopPropagation();
          removePrescribed(item.id);
        },
      }, [icon('trash-2', { size: 12 })]),
    ]);
    row.addEventListener('click', (event) => {
      if (event.target.closest?.('[data-glossary]')) return;
      selectMotion(selected ? null : item.id);
    });
    row.addEventListener('keydown', (event) => {
      if (event.target !== row) return;
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      row.click();
    });
    return row;
  }

  function renderPrescribedInspector() {
    const items = pdItems();
    const item = items.find((entry) => entry?.id === selectedPDId) ?? null;
    if (!item) return null;
    const spec = PD_MODES[item.mode] ?? PD_MODES.linear;
    const faces = Array.isArray(item.faces) ? item.faces : [];

    const nameInput = el('input', {
      type: 'text',
      class: 'form-control',
      value: item.name ?? '',
      placeholder: 'Label (optional)',
      'aria-label': 'Prescribed motion label',
    });
    nameInput.addEventListener('input', () => {
      patchPrescribed(item.id, { name: nameInput.value.trim() || null });
    });

    nameInput.maxLength = 120;
    const modeSelect = el('select', { class: 'form-control', 'aria-label': 'Motion mode' },
      Object.entries(PD_MODES).map(([value, entry]) => el('option', { value, text: entry.label })));
    modeSelect.value = item.mode;
    modeSelect.addEventListener('change', () => {
      const mode = modeSelect.value;
      const patch = { mode, coupling: PD_MODES[mode].defaultCoupling };
      // Millimeters and degrees have no physical conversion.
      if ((mode === 'angular') !== (item.mode === 'angular')) patch.entered_amount = 0;
      patchPrescribed(item.id, patch);
    });

    const unitSelect = el('select', { class: 'form-control', 'aria-label': 'Motion unit' },
      spec.units.map((unit) => el('option', { value: unit, text: unit })));
    unitSelect.value = spec.units.includes(item.unit) ? item.unit : spec.units[0];
    unitSelect.addEventListener('change', () => {
      const unit = unitSelect.value;
      patchPrescribed(item.id, { unit, entered_amount: item.amount / (unit === 'in' ? 25.4 : 1) });
    });

    const amountInput = motionNumber(`Motion amount (${item.unit})`, item.entered_amount, (value) => {
      if (Number.isFinite(value)) patchPrescribed(item.id, { entered_amount: value });
    });

    const couplingValid = RIGID_COUPLING_MODES.has(item.mode);
    const couplingSelect = el('select', { class: 'form-control', 'aria-label': 'Coupling' }, [
      el('option', { value: 'local', text: 'Local travel' }),
      ...(couplingValid
        ? [el('option', { value: 'rigid', text: 'Move together' })]
        : []),
    ]);
    couplingSelect.value = couplingValid && item.coupling === 'rigid' ? 'rigid' : 'local';
    couplingSelect.addEventListener('change', () => {
      patchPrescribed(item.id, { coupling: couplingSelect.value });
    });

    const geometryRows = [];
    if (spec.needsAxis || spec.needsDirection) {
      const key = spec.needsAxis ? 'axis_direction' : 'direction';
      const title = spec.needsAxis ? 'Axis direction' : 'Direction';
      const quick = el('div', { class: 'segmented motion-axis', role: 'group', 'aria-label': title });
      for (const index of [0, 1, 2]) {
        for (const sign of [1, -1]) {
          const vector = [0, 0, 0];
          vector[index] = sign;
          const text = axisLabel(vector);
          quick.append(el('button', {
            type: 'button', class: 'seg-btn', text,
            'aria-pressed': String(text === axisLabel(item[key])),
            onclick: () => patchPrescribed(item.id, { [key]: vector }),
          }));
        }
      }
      geometryRows.push(el('div', { class: 'field-label', text: title }), quick);
      const face = currentModel.faces?.find((f) => f.id === faces[0]);
      if (face?.type === 'Cylinder' && !cylinders.has(currentModel)) {
        cylinders.set(currentModel, extractCylinderFaces(currentModel));
      }
      const cylinder = cylinders.get(currentModel)?.get(face?.id);
      const dir = cylinder?.axis ?? planeNormal(currentModel, face);
      const origin = cylinder?.origin ?? face?.center;
      if (dir && origin) {
        const basis = moveAxisThroughFrames({ axis_origin_mm: origin, axis_direction: dir }, null, currentPhysical.part_orientation);
        const cleaned = (values) => values.map((v) => Number(v.toFixed(9)));
        const patch = { [key]: cleaned(basis.axis_direction) };
        if (spec.needsAxis) patch.axis_origin_mm = cleaned(basis.axis_origin_mm);
        geometryRows.push(el('button', {
          type: 'button', class: 'text-button motion-align',
          text: cylinder ? `Use cylinder axis · Face ${face.id}` : spec.needsAxis
            ? `Use center and normal · Face ${face.id}` : `Use normal · Face ${face.id}`,
          onclick: () => patchPrescribed(item.id, patch),
        }));
      }
      geometryRows.push(el('div', { class: 'field-label' }, [
        el('span', { class: 'summary-label-wrap' }, [
          'Vector (X, Y, Z)', glossaryButton(title, 'motion-axis'),
        ]),
        vectorInputs(title, item[key], (next) => patchPrescribed(item.id, { [key]: next })),
      ]));
      if (spec.needsAxis) geometryRows.push(el('div', { class: 'field-label' }, [
        'Axis origin (mm · X, Y, Z)',
        vectorInputs('Axis origin', item.axis_origin_mm, (next) => patchPrescribed(item.id, { axis_origin_mm: next })),
      ]));
    }

    const primary = currentPhysical.load_faces ?? [];
    const removeFace = (id) => patchPrescribed(item.id, { faces: faces.filter((f) => f !== id) });
    const faceList = el('div', { class: 'motion-faces' });
    for (const id of faces.slice(0, 8)) {
      faceList.append(el('button', {
        class: 'tool-btn', type: 'button', text: `#${id} ×`, title: `Remove ${faceLabel(id)}`,
        onclick: () => removeFace(id),
      }));
    }
    if (faces.length > 8) faceList.append(el('span', { class: 'hint', text: '+' + formatCount(faces.length - 8) }));
    return el('div', { class: 'motion-editor' }, [
      el('div', { class: 'motion-heading' }, [
        el('span', { class: 'conn-summary-title', text: formatCount(faces.length) + (faces.length === 1 ? ' face' : ' faces') }),
        faces.length ? el('button', {
          type: 'button', class: 'text-button', text: 'Clear faces',
          onclick: () => patchPrescribed(item.id, { faces: [] }),
        }) : null,
      ]),
      el('p', { class: 'hint', text: item.enabled === false ? 'Enable this motion to pick faces.'
        : 'Click faces in 3D to add or remove them. Shift-click to match similar faces.' }),
      faces.length ? faceList : null,
      primary.length ? el('button', {
        type: 'button', class: 'text-button motion-align', text: 'Use primary load faces',
        onclick: () => patchPrescribed(item.id, { faces: [...primary] }),
      }) : null,
      fieldWithGlossary('Mode', modeSelect, 'motion-mode'),
      el('div', { class: 'two-col' }, [
        el('label', { class: 'field-label' }, [item.mode === 'angular' ? 'Angle (°)' : 'Travel', amountInput]),
        item.mode === 'angular' ? fieldWithGlossary('Coupling', couplingSelect, 'motion-coupling')
          : el('label', { class: 'field-label' }, ['Unit', unitSelect]),
      ]),
      el('p', { class: 'hint', text: prescribedSignHint(item) }),
      ...geometryRows,
      item.mode === 'linear' ? fieldWithGlossary('Coupling', couplingSelect, 'motion-coupling') : null,
      el('label', { class: 'field-label' }, ['Label (optional)', nameInput]),
      el('div', { class: 'conn-insp-actions motion-footer' }, [
        el('button', {
          type: 'button', class: 'tool-btn setup-confirm conn-foot-btn',
          text: 'Done', disabled: !faces.length ? '' : null,
          onclick: () => selectMotion(null),
        }),
      ]),
    ]);
  }

  function renderPrescribedSection() {
    const items = pdItems();
    const body = el('div', {});
    if (items.length) {
      const tree = el('div', { class: 'conn-tree', role: 'tree', 'aria-label': 'Prescribed displacements' });
      for (const item of items) tree.append(renderPrescribedRow(item));
      body.append(tree);
    }
    const actions = el('div', { class: 'conn-section-actions' });
    for (const [mode, label] of [
      ['linear', '+ Linear'],
      ['face_normal', '+ Normal'],
      ['radial', '+ Radial'],
      ['angular', '+ Angular'],
    ]) {
      actions.append(el('button', {
        type: 'button',
        class: 'tool-btn conn-foot-btn',
        text: label,
        title: `Add a ${PD_MODES[mode]?.label ?? mode} prescribed motion`,
        onclick: () => addPrescribed(mode),
      }));
    }
    body.append(actions);
    const inspector = renderPrescribedInspector();
    if (inspector) body.append(inspector);
    else if (!items.length) body.append(el('p', { class: 'hint', text:
      'Choose a motion, then select the faces to move. Each motion has its own face selection.' }));
    return body;
  }

  function renderInterferenceSection() {
    const fit = ifitItems()[0];
    const previous = !fit && callbacks.previousFitForRevision();
    return fitEditor(fit, pinGeometry(currentModel, fit, currentPhysical.part_orientation), {
      editing: ifitEditing,
      detecting: Boolean(detection),
      error: ifDetectError,
      detect: () => detectInterferenceFit(),
      reuse: previous ? () => detectInterferenceFit(previous) : null,
      edit: (editing) => {
        ifitEditing = editing;
        render();
        bodyContainer.scrollTop = 0;
      },
      change: (record) => setInterferenceFits([record]),
      remove: () => {
        detection = null;
        ifitEditing = false;
        ifDetectError = '';
        setInterferenceFits([]);
      },
    });
  }

  function renderBody() {
    if (!bodyContainer || !currentModel || !currentPhysical) return;
    if (activeLoadMode !== 'direct') {
      const prescribed = activeLoadMode === 'prescribed';
      const panel = el('div', { class: 'conn-motion-panel' }, [
        prescribed ? renderPrescribedSection() : renderInterferenceSection(),
      ]);
      bodyContainer.replaceChildren(panel);
      if (editorRoot) {
        editorRoot.hidden = true;
        editorRoot.textContent = '';
      }
      return;
    }
    const prevTreeScroll = bodyContainer.querySelector('.conn-tree')?.scrollTop ?? 0;
    const loads = loadList();
    if (!loads.length) {
      const empty = el('p', {
        class: 'hint conn-empty-hint',
        text: 'Left-click a face on the part or click + New load below to define a direct surface load.',
      });
      bodyContainer.replaceChildren(empty, renderTree(loads));
      if (editorRoot) {
        editorRoot.hidden = true;
        editorRoot.textContent = '';
      }
      return;
    }
    const tree = renderTree(loads);
    const bar = renderActionBar(loads);
    const manualPanel = renderManualFaceIdPanel(loads);
    bodyContainer.replaceChildren(...[tree, bar, manualPanel].filter(Boolean));
    tree.scrollTop = prevTreeScroll;
    renderEditor(loads);
  }

  function render() {
    if (!open || !currentModel || !currentPhysical) return;
    const reopenMenu = ui.prepareRender();
    if (callbacks.motionPreview) {
      if (activeLoadMode === 'interference') {
        callbacks.motionPreview.replaceChildren(borePreview(currentModel, currentPhysical, slice));
      } else if (activeLoadMode === 'prescribed') {
        const items = pdItems();
        const current = items.find((item) => item.id === selectedPDId) ?? (items.length === 1 ? items[0] : null);
        callbacks.motionPreview.replaceChildren(displacementPreview(current));
      } else callbacks.motionPreview.replaceChildren();
    }
    const loads = loadList();
    root.classList.toggle('collapsed', collapsed);
    if (collapsed) {
      renderEditor(activeLoadMode === 'direct' ? loads : []);
      root.replaceChildren(renderHeader(loads));
      if (reopenMenu) ui.reopenOverflow();
      return;
    }
    const scroll = root.querySelector('.conn-motion-panel')?.parentElement.scrollTop ?? 0;
    const prevTreeScroll = root.querySelector('.conn-tree')?.scrollTop ?? 0;
    const previousBody = bodyContainer;
    bodyContainer = el('div', { class: 'conn-win-body' });
    renderBody();
    const header = renderHeader(loads);
    if (activeLoadMode !== 'direct' && refreshMotionFields(previousBody, bodyContainer)) {
      bodyContainer = previousBody;
      root.firstElementChild.replaceWith(header);
    } else {
      root.replaceChildren(header, bodyContainer);
    }
    if (activeLoadMode !== 'direct') bodyContainer.scrollTop = scroll;
    const tree = bodyContainer.querySelector('.conn-tree');
    if (tree) tree.scrollTop = prevTreeScroll;
    if (reopenMenu) ui.reopenOverflow();
  }

  return {
    render(state) {
      const shouldOpen = Boolean(
        state.mode === 'setup' &&
        state.setupTask?.kind === 'loads' &&
        !state.draft?.physical?.offset_load &&
        state.model &&
        state.draft?.physical,
      );
      const wasOpen = open;
      const justOpened = shouldOpen && !open;
      open = shouldOpen;
      if (!open) {
        ui.forgetOverflow();
        currentModel = null;
        currentPhysical = null;
        prevLoadFaces = null;
        detection = null;
        ifitEditing = false;
        selectedPDId = null;
        ifDetectError = '';
        if (wasOpen && editorRoot && !['geometry', 'material', 'print', 'connections', 'supports', 'solver'].includes(state.setupTask?.kind)) {
          editorRoot.hidden = true;
          editorRoot.textContent = '';
        }
        return false;
      }
      currentModel = state.model;
      currentPhysical = state.draft.physical;
      const priorMode = activeLoadMode;
      activeLoadMode = state.loadMode === 'prescribed' || state.loadMode === 'interference'
        ? state.loadMode
        : 'direct';
      if (activeLoadMode !== 'interference') detection = null;
      if (activeLoadMode === 'prescribed' && (justOpened || priorMode !== activeLoadMode)) {
        selectedPDId = pdItems().find((item) => item.enabled !== false)?.id ?? null;
      }
      const incomingActiveLoad = state.setupTask?.activeLoad ?? null;
      currentGuided = Boolean(state.setupTask?.guided);
      if (justOpened || incomingActiveLoad !== lastSyncedActiveLoad) {
        selectedLoadId = incomingActiveLoad;
        selectedFace = null;
        editorDismissed = false;
      }
      lastSyncedActiveLoad = incomingActiveLoad;
      currentScopedBodies = state.setupTask?.scopedBodyIds ?? new Set();
      const loads = loadList();
      if (!justOpened && prevLoadFaces) {
        let added = null;
        for (const load of loads) {
          const prev = prevLoadFaces.get(load.id);
          const addedFace = load.faces.find((id) => !prev?.has(id));
          if (addedFace != null) {
            added = { loadId: load.id, faceId: addedFace };
            break;
          }
        }
        if (added) {
          ui.expanded.add(added.loadId);
          selectedLoadId = added.loadId;
          selectedFace = added;
          editorDismissed = false;
        }
      }
      prevLoadFaces = new Map(loads.map((l) => [l.id, new Set(l.faces)]));
      if (selectedLoadId && !loads.some((l) => l.id === selectedLoadId)) {
        selectedLoadId = null;
        selectedFace = null;
      } else if (selectedFace) {
        const owner = loads.find((l) => l.id === selectedFace.loadId);
        if (!owner || !owner.faces.includes(selectedFace.faceId)) {
          selectedFace = null;
        }
      }
      render();
      syncOverlay();
      return true;
    },
    pickMotionFace,
    sectionPosition: () => open && activeLoadMode === 'interference' ? slice.position : null,
    activeMotionId: () => open && activeLoadMode === 'prescribed' ? selectedPDId : null,
    useNeutralClay: () => ui.neutralClay,
    syncOverlay,
    closeEditor,
    handleViewportHover(faceId) {
      if (!open || faceId == null || !currentPhysical) return null;
      if (activeLoadMode === 'interference') {
        return ifitItems()[0]?.faces.includes(faceId) ? { detail: 'Pin exterior' } : null;
      }
      if (activeLoadMode === 'prescribed') {
        const names = pdItems().filter((item) => item.faces.includes(faceId)).map((item) => item.name || item.id);
        return names.length ? { detail: names.join(' · ') } : null;
      }
      const assigned = loadList().filter((load) => load.faces.includes(faceId)).map((load) => load.name);
      return assigned.length ? { detail: assigned.join(' · ') } : null;
    },
    resetSession() {
      ui.solo = null;
      hoveredLoadId = null;
      hoveredFaceId = null;
      selectedLoadId = null;
      selectedFace = null;
      lastSyncedActiveLoad = null;
      prevLoadFaces = null;
      editorDismissed = false;
      selectedPDId = null;
      detection = null;
      ifDetectError = '';
      slice.position = null;
      slice.value = 0.5;
      ifitEditing = false;
      ui.peek = true;
      ui.neutralClay = true;
      ui.hideOverflow();
    },
  };
}
