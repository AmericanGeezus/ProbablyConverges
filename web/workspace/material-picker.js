import { el, icon } from './dom.js';
import { formatNumber } from '../number-format.js';

const statusLabels = {
  og: ['OG', 'Original catalog values'],
  trial: ['Trial', 'Study sensitivity preset'],
  test: ['Test', 'Test preset'],
};
let groupBy = 'family';

function statusOf(material) {
  if (Object.hasOwn(statusLabels, material.preset_status)) return material.preset_status;
  if (material.id.startsWith('og-')) return 'og';
  return material.id.match(/-(trial|test)$/i)?.[1].toLowerCase() ?? '';
}

function manufacturerOf(material) {
  const manufacturer = material.reference_data?.manufacturer;
  return (typeof manufacturer === 'string' && manufacturer.trim()) || 'Manufacturer unspecified';
}

function nameOf(material) {
  const name = material.name.replace(/\s+·\s+(?:Trial|Test)$/i, '').replace(/^OG\s+/i, '');
  const manufacturerSuffix = ` · ${manufacturerOf(material)}`;
  return name.endsWith(manufacturerSuffix) ? name.slice(0, -manufacturerSuffix.length) : name;
}

function criticalValues(material) {
  const layer = material.layer_model?.properties;
  const curveOnset = material.plasticity_model?.points?.[0]?.[0];
  const reference = layer?.yield_mpa ?? material.strength_mpa;
  const label = layer ? 'Yield reference' : material.strength_type ?? 'Strength reference';
  return [
    [layer ? 'In-plane stiffness' : 'Stiffness', layer?.e_in_plane_mpa ?? material.young_mpa, 'MPa'],
    ['Through-layer stiffness', layer?.e_through_mpa, 'MPa'],
    ['Density', material.density_kg_m3, 'kg/m³'],
    ['Layer opening', layer?.layer_tensile_mpa, 'MPa'],
    ['Layer shear', layer?.layer_shear_mpa, 'MPa'],
    [label, reference, 'MPa'],
    ['Plasticity onset', curveOnset !== reference ? curveOnset : null, 'MPa'],
  ].filter(([, value]) => Number.isFinite(value));
}

function materialRow(material, selected, grouping, choose) {
  const status = statusOf(material);
  const badge = statusLabels[status];
  const manufacturer = manufacturerOf(material);
  const metadata = grouping === 'family' ? manufacturer : material.family;
  const values = criticalValues(material).map(([label, value, unit]) =>
    el('span', { class: 'material-picker-value' }, [
      el('span', { class: 'material-picker-value-label', text: label }),
      el('span', { class: 'material-picker-number', text: `${formatNumber(value)} ${unit}` }),
    ]),
  );
  return el('button', {
    type: 'button',
    class: 'material-picker-row',
    dataset: { presetId: material.id },
    'aria-current': selected ? 'true' : null,
    onclick: () => choose(material),
  }, [
    el('span', { class: 'material-picker-identity' }, [
      el('span', { class: 'material-picker-name' }, [
        nameOf(material),
        badge ? el('span', {
          class: `material-picker-status is-${status}`, text: badge[0], title: badge[1],
        }) : null,
      ]),
      metadata ? el('span', { class: 'material-picker-meta', text: metadata }) : null,
    ]),
    el('span', { class: 'material-picker-values' }, values),
  ]);
}

export function createMaterialPickerButton({ id, label, choices, onSelect, focusScope }) {
  const caption = el('span');
  let current = null;
  const root = el('button', {
    id,
    type: 'button',
    class: 'form-control material-picker-trigger',
    'aria-label': label,
    'aria-haspopup': 'dialog',
    onclick: () => openMaterialPicker(choices(), current?.id, onSelect, root, focusScope),
  }, [caption, icon('chevron-down', { size: 14 })]);

  return {
    root,
    render(material, empty = 'Choose a material') {
      current = material ?? null;
      caption.textContent = current?.name ?? empty;
      root.setAttribute('aria-description', caption.textContent);
      root.dataset.materialId = current?.id ?? '';
    },
  };
}

function openMaterialPicker(materials, currentId, onSelect, trigger, focusScope) {
  const search = el('input', {
    type: 'search', class: 'form-control', placeholder: 'Search materials…',
    'aria-label': 'Search materials', autocomplete: 'off',
  });
  const results = el('div', { class: 'material-picker-results' });
  const groups = [
    ['family', 'Family', (material) => material.family || 'Other materials'],
    ['manufacturer', 'Manufacturer', manufacturerOf],
  ].map(([key, label, getName]) => ({
    key,
    getName,
    button: el('button', {
      type: 'button', class: 'tool-btn', text: label,
      onclick: () => {
        groupBy = key;
        render();
      },
    }),
  }));
  const close = el('button', {
    type: 'button', class: 'tool-btn icon-btn', 'aria-label': 'Close material picker',
    onclick: () => finish(),
  }, [icon('x', { size: 16 })]);
  const dialog = el('dialog', { class: 'material-picker', 'aria-labelledby': 'materialPickerTitle' }, [
    el('header', { class: 'material-picker-header' }, [
      el('h2', { id: 'materialPickerTitle', text: 'Choose a material' }),
      close,
    ]),
    el('div', { class: 'material-picker-toolbar' }, [
      search,
      el('div', { class: 'material-picker-grouping', role: 'group', 'aria-label': 'Group materials by' },
        groups.map(({ button }) => button)),
    ]),
    results,
  ]);
  const finish = (material) => {
    dialog.close();
    dialog.remove();
    if (material) onSelect(material);
    const target = trigger.isConnected ? trigger : focusScope?.querySelector('.material-picker-trigger');
    if (target?.checkVisibility()) target.focus();
  };
  const render = () => {
    const grouping = groups.find(({ key }) => key === groupBy);
    const query = search.value.trim().toLowerCase();
    const sections = new Map();
    for (const { key, button } of groups) button.setAttribute('aria-pressed', String(key === groupBy));
    for (const material of materials) {
      const text = [material.name, material.family, manufacturerOf(material), statusOf(material)].join(' ');
      if (!text.toLowerCase().includes(query)) continue;
      const heading = grouping.getName(material);
      if (!sections.has(heading)) sections.set(heading, []);
      sections.get(heading).push(material);
    }
    results.replaceChildren(...[...sections].sort(([a], [b]) => a.localeCompare(b)).map(([name, entries]) =>
      el('section', { class: 'material-picker-group' }, [
        el('h3', { text: name }),
        ...entries.sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
          .map((material) => materialRow(material, material.id === currentId, groupBy, finish)),
      ]),
    ));
    if (!sections.size) results.append(el('p', { class: 'hint', text: 'No materials found.' }));
    results.scrollTop = 0;
  };
  search.addEventListener('input', render);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    finish();
  });
  render();
  document.body.append(dialog);
  dialog.showModal();
  search.focus();
}
