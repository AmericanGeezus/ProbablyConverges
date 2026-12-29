import { MATERIAL_FINISHES } from '../viewer/material-finishes.js';
import { el } from './dom.js';
import { canShowMaterialAppearance, SETUP_SUPPORTS_FIELD } from './state.js';

export function canEditResultMaterialLooks(run) {
  return canShowMaterialAppearance(run) || Boolean(run?.fieldId === SETUP_SUPPORTS_FIELD &&
    run.setupModel && run.resultPicker !== 'section');
}

export function resultMaterialGroups(run) {
  const groups = new Map();
  const assembly = run?.summary?.assembly;
  if (assembly) {
    for (const { instance_id: id, material } of assembly.instances) {
      if (!material || !run.assemblyFaceIds?.[id]?.length) continue;
      if (!groups.has(material)) groups.set(material, []);
      groups.get(material).push(id);
    }
  } else {
    const physical = run?.receipt?.physical;
    const name = Object.keys(physical?.assembly_assignments ?? {}).length ? null : physical?.material?.name;
    if (name) groups.set(name, []);
  }
  return groups;
}

export function resultMaterialLook(run, name, instanceId = null) {
  const saved = run.receipt.materialAppearance;
  const instance = saved?.instances?.[instanceId];
  return {
    color: instance?.color ?? saved?.part?.color,
    finish: instance?.finish ?? saved?.part?.finish,
    ...run.resultMaterialLooks?.get(name),
  };
}

export function createMaterialAppearanceControls(edit, name = null) {
  const label = (text, input) => el('label', { class: 'field-label' }, [text, input]);
  const accessibleName = (text) => name ? `${text} for ${name}` : text;
  const color = el('input', {
    type: 'color',
    'aria-label': accessibleName('Surface color'),
    onchange: () => edit({ color: color.value }),
  });
  const mixedColor = el('span', { class: 'hint', text: 'Mixed colors', hidden: '' });
  const reset = el('button', {
    type: 'button', class: 'text-button',
    text: 'Use viewer color',
    'aria-label': accessibleName('Use viewer color'),
    onclick: () => edit({ color: null }),
  });
  const mixedFinish = el('option', { value: 'mixed', disabled: '', hidden: '', text: 'Mixed finishes' });
  const finish = el('select', {
    class: 'form-control',
    'aria-label': accessibleName('Surface finish'),
    onchange: () => edit({ finish: finish.value || null }),
  }, [
    el('option', { value: '', text: 'Use viewer finish' }),
    mixedFinish,
    ...MATERIAL_FINISHES.map(({ id, label }) => el('option', { value: id, text: label })),
  ]);
  const root = el('div', { class: 'two-col material-appearance' }, [
    el('div', {}, [label('Surface color', color), reset, mixedColor]),
    label('Surface finish', finish),
  ]);
  return {
    root,
    render(looks, defaultColor) {
      const colors = new Set(looks.map((look) => look?.color ?? null));
      const finishes = new Set(looks.map((look) => look?.finish ?? ''));
      const [savedColor] = colors;
      color.value = colors.size === 1 && savedColor ? savedColor : defaultColor;
      mixedColor.hidden = colors.size < 2;
      reset.hidden = colors.size < 2 && !savedColor;
      mixedFinish.hidden = finishes.size < 2;
      finish.value = finishes.size > 1 ? 'mixed' : [...finishes][0] ?? '';
    },
  };
}
