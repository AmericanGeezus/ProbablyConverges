import { formatCount } from '../number-format.js';
import { assignAssemblyMaterial } from './state.js';
import { provenanceDetails } from './provenance.js';
import { createConnectionEditor } from './assembly-connections.js';
import { bodyMaterialOptions } from './assembly-material-options.js';
import { createMaterialAppearanceControls } from './material-appearance.js';
import { el, icon } from './dom.js';
import { printConfigurationTag } from './print-settings.js';

/**
 * Display name for an assembly instance with its STEP copy suffix removed.
 * A copy marker must leave a non-empty stem behind, and bare trailing digits
 * are only stripped for label-like names (`Bracket1`); compact size or part
 * codes (`M8`, `M10`, `M8x20`, `AB12`) keep their trailing digits so distinct
 * parts never collapse into one material or print-bed group.
 * @param {unknown} name Imported instance name.
 * @returns {string}
 */
export function partBaseName(name) {
  const text = String(name ?? '').trim();
  if (!text) return text;
  // Copy markers that are always explicit: "Bracket (1)", "Bracket<2>".
  const marked = text.replace(/[\s_.-]*(?:\(\d+\)|<\d+>)$/, '').trim();
  if (marked && marked !== text) return marked;
  // Preserve compact size/part codes (M8, M10, M2.5, M8x20, SHCS-M10, AB12)
  // before stripping separator-delimited or bare trailing copy indices.
  if (/(?:^|[\s_.-])[A-Za-z]{1,3}\d+(?:\.\d+)?(?:[xX×]\d+(?:\.\d+)?)?$/.test(text)) return text;
  // Separator-delimited copy index: "Bracket_1", "Bracket-2", "Bracket 3".
  const separated = text.replace(/[\s_.-]+\d+$/, '').trim();
  if (separated && separated !== text) return separated;
  return text.replace(/\d+$/, '') || text;
}

/**
 * Stable grouping key for an assembly instance. The STEP product definition is
 * the authoritative part identity; names are only a fallback because distinct
 * parts can share a name or differ by a copy suffix.
 * @param {{ name?: string, step_product_definition?: unknown }} instance
 * @returns {number|string}
 */
export function partGroupKey(instance) {
  const definition = instance?.step_product_definition;
  return Number.isInteger(definition) ? definition : partBaseName(instance?.name);
}

export function groupAssemblyParts(instances) {
  const groups = new Map();
  for (const instance of instances) {
    const key = partGroupKey(instance);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(instance);
  }

  // Keep the familiar short label where it identifies one group. Restore the
  // imported name when shortening it would give distinct groups the same label.
  const labelCounts = new Map();
  for (const [first] of groups.values()) {
    const label = partBaseName(first.name);
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  const parts = new Map();
  for (const members of groups.values()) {
    const [first] = members;
    const base = partBaseName(first.name);
    let label = base;
    if (labelCounts.get(base) > 1) {
      label = first.name;
      while (parts.has(label) || labelCounts.get(label) === 1) {
        label = `${label} #${first.id}`;
      }
    }
    parts.set(label, members);
  }
  return parts;
}

/** Build the assignment and tie editor for the current imported assembly. */
export function createAssemblyEditor(root, edit, focus, setPrintBed, editMaterialAppearance) {
  let previous, previousModel, previousTask, printPart, printId, overrideId;
  let connectionEditor;
  return {
    render(model, physical, materials, task, instanceLooks, defaultColor, connectionOrganization = null) {
      if (model !== previousModel || task !== previousTask) {
        connectionEditor = null;
        printPart = printId = overrideId = null;
        previousModel = model;
        previousTask = task;
      }
      root.hidden =
        !model?.assembly || !physical || !['material', 'print', 'connections'].includes(task);
      if (root.hidden) {
        previous = null;
        return;
      }
      const signature = [
        model,
        physical.assembly_assignments,
        physical.connections,
        materials,
        physical.material,
        task,
        task === 'material' ? instanceLooks : null,
        task === 'material' ? defaultColor : null,
        task === 'connections' ? connectionOrganization : null,
      ];
      if (previous?.every((item, index) => item === signature[index])) return;
      previous = signature;
      const assignments = physical.assembly_assignments ?? {};
      const connections = physical.connections ?? [];
      const { instances } = model.assembly;
      const parts = groupAssemblyParts(instances);
      if (task === 'connections') {
        connectionEditor ??= createConnectionEditor(model, parts, edit, focus);
        root.replaceChildren(connectionEditor(connections, connectionOrganization));
        return;
      }
      const button = (name, onclick, extraClass = '') =>
        el('button', { type: 'button', class: `tool-btn${extraClass ? ` ${extraClass}` : ''}`, text: name, onclick });
      const assign = (ids, material) => {
        edit({ assembly_assignments: assignAssemblyMaterial(assignments, ids, material) });
      };

      if (task === 'material') {
        const allIds = instances.map(({ id }) => id);
        const assignedIds = allIds.filter((id) => assignments[id]?.material);
        const unassignedIds = allIds.filter((id) => !assignments[id]?.material);
        const plasticCount = allIds.filter((id) => assignments[id]?.plasticity).length;
        const summary = [
          `${formatCount(assignedIds.length)} of ${formatCount(allIds.length)} bodies assigned`,
          `${parts.size} distinct ${parts.size === 1 ? 'part' : 'parts'}`,
          plasticCount ? `${plasticCount} elastoplastic` : null,
        ].filter(Boolean).join(' · ');

        root.replaceChildren(
          el('div', { class: 'connection-controls connection-ledger-summary' }, [
            el('div', { class: 'conn-summary-card' }, [
              el('div', { class: 'conn-summary-title', text: 'Readiness summary' }),
              el('p', { class: 'conn-summary-line', text: summary }),
              unassignedIds.length
                ? el('p', {
                    class: 'hint conn-summary-warn',
                    text: `${formatCount(unassignedIds.length)} ${unassignedIds.length === 1 ? 'body still needs' : 'bodies still need'} a material in the Materials window.`,
                  })
                : null,
            ]),
            unassignedIds.length && physical.material
              ? button(`Assign ${physical.material.name} to ${unassignedIds.length} unassigned`, () => assign(unassignedIds, physical.material), 'setup-confirm')
              : null,
            assignedIds.length
              ? button('Clear all material assignments', () => edit({
                  assembly_assignments: Object.fromEntries(
                    allIds.map((id) => [id, { ...assignments[id], material: null, print_bed_face: null, print_configuration: null }]),
                  ),
                }))
              : null,
            el('div', { class: 'conn-gesture-card' }, [
              el('div', { class: 'conn-summary-title', text: '3D viewport gestures' }),
              el('ul', { class: 'conn-gesture-list' }, [
                el('li', {}, [el('strong', { text: 'Left-click body:' }), ' select its distinct part layer']),
                el('li', {}, [el('strong', { text: 'Ctrl + left-click:' }), ' select one body instance']),
                el('li', {}, [el('strong', {}, ['Click ', icon('focus', { size: 12 }), ':']), ' solo part in 3D view']),
              ]),
            ]),
          ]),
        );
        return;
      }

      if (task === 'print') {
        const printedIds = [];
        const isotropicCount = instances.filter(({ id }) => !assignments[id]?.material?.layer_model).length;
        for (const members of parts.values()) {
          for (const { id } of members) {
            if (assignments[id]?.material?.layer_model) printedIds.push(id);
          }
        }
        const assignedBeds = printedIds.filter((id) => Number.isInteger(assignments[id]?.print_bed_face));
        const unsetCount = printedIds.length - assignedBeds.length;
        const tags = new Map();
        for (const id of assignedBeds) {
          const tag = printConfigurationTag(assignments[id].print_configuration);
          if (tag) tags.set(tag, (tags.get(tag) ?? 0) + 1);
        }
        const summary = printedIds.length
          ? [
              `${formatCount(assignedBeds.length)} of ${formatCount(printedIds.length)} printed bodies set`,
              isotropicCount ? `${isotropicCount} isotropic` : null,
            ].filter(Boolean).join(' · ')
          : 'All assigned materials use isotropic behavior.';

        root.replaceChildren(
          el('div', { class: 'connection-controls connection-ledger-summary' }, [
            el('div', { class: 'conn-summary-card' }, [
              el('div', { class: 'conn-summary-title', text: 'Readiness summary' }),
              el('p', { class: 'conn-summary-line', text: summary }),
              ...[...tags].map(([tag, count]) => el('p', { class: 'conn-summary-line', text: `${count} × ${tag}` })),
              unsetCount
                ? el('p', {
                    class: 'hint',
                    text: `${unsetCount} printed ${unsetCount === 1 ? 'body has' : 'bodies have'} no print-bed face yet (treated as isotropic until set).`,
                  })
                : null,
            ]),
            assignedBeds.length
              ? button('Clear all print-bed faces', () => {
                  const next = { ...assignments };
                  for (const id of printedIds) next[id] = { ...next[id], print_bed_face: null, print_configuration: null };
                  edit({ assembly_assignments: next });
                })
              : null,
            el('div', { class: 'conn-gesture-card' }, [
              el('div', { class: 'conn-summary-title', text: '3D viewport gestures' }),
              el('ul', { class: 'conn-gesture-list' }, [
                el('li', {}, [el('strong', { text: 'Left-click flat face:' }), ' set print bed on part & matching copies']),
                el('li', {}, [el('strong', { text: 'Select body #:' }), ' override one instance only']),
                el('li', {}, [el('strong', {}, ['Alt + ', icon('eye', { size: 12 }), ':']), ' solo part or body instance']),
              ]),
            ]),
          ]),
        );
        return;
      }
    },
  };
}
