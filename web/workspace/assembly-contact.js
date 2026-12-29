// Surface-pair Coulomb friction presets and provenance come from
// web/contracts/friction-presets.json, shared identically with
// pc/contact_friction.py.
import frictionContract from '../contracts/friction-presets.json' with { type: 'json' };
import { el } from './dom.js';
import { provenanceDetails } from './provenance.js';

const presets = frictionContract.presets;
const presetIdByMaterialPair = new Map(
  presets
    .filter((entry) => Array.isArray(entry.material_pair) && entry.material_pair.length === 2)
    .map((entry) => [[...entry.material_pair].sort().join('|'), entry.id]),
);

export const frictionPresets = presets;

export function frictionPresetForMaterialPair(familyA, familyB) {
  if (!familyA || !familyB) return null;
  return presetIdByMaterialPair.get([familyA, familyB].sort().join('|')) ?? null;
}

export function frictionPresetById(id) {
  const preset = presets.find((entry) => entry.id === id);
  return preset ? { mode: preset.mode, mu: preset.mu, provenance: preset.provenance } : null;
}

export function connectionBehavior(pair, behavior) {
  return pair.behavior === behavior
    ? pair
    : {
        ...pair,
        behavior,
        parameters:
          behavior === 'contact'
            ? { friction: { mode: 'frictionless' }, fit: { mode: 'as_modeled' } }
            : {},
      };
}

export function frictionEditor(friction, edit, label = 'Friction', saved = [], recommendedId = null) {
  const orderedPresets = recommendedId
    ? [
        ...presets.filter(({ id }) => id === recommendedId),
        ...presets.filter(({ id }) => id !== recommendedId),
      ]
    : presets;
  const select = el('select', { class: 'form-control', 'aria-label': label }, [
    !friction ? el('option', { value: '', disabled: '', text: 'Mixed friction settings' }) : null,
    ...saved.map((value, index) => el('option', { value: `saved-${index}`,
      text: `Use saved μ = ${value.mu} · ${value.provenance.rationale}` })),
    el('option', { value: 'frictionless', text: 'Frictionless' }),
    ...orderedPresets.map(({ id, label: presetLabel }) => el('option', {
      value: id,
      text: id === recommendedId ? `${presetLabel} (Recommended)` : presetLabel,
    })),
    el('option', { value: 'custom', text: 'Enter a coefficient' }),
  ]);
  const sameBasis = ({ mu, provenance }) =>
    mu === friction?.mu &&
    provenance.kind === friction.provenance?.kind &&
    provenance.source === friction.provenance?.source;
  const selected =
    presets.find(
      (preset) =>
        sameBasis(preset) && preset.provenance.rationale === friction.provenance?.rationale,
    ) ?? presets.find(sameBasis);
  select.value = !friction ? '' : friction.mode === 'frictionless' ? 'frictionless' : (selected?.id ?? 'custom');
  const coefficient = el('input', {
    type: 'number',
    step: 'any',
    min: 1e-9,
    required: '',
    class: 'form-control',
    value: friction?.mu ?? '',
  });
  const note = el('input', {
    type: 'text',
    required: '',
    class: 'form-control',
    value: friction?.provenance?.kind === 'user-entered' ? friction.provenance.rationale : '',
  });
  const submitCustomFriction = () => {
    note.value = note.value.trim();
    if (!coefficient.reportValidity() || !note.reportValidity()) return;
    edit({
      mode: 'coulomb',
      mu: coefficient.valueAsNumber,
      provenance: {
        kind: 'user-entered',
        source: null,
        conditions: 'Entered for this surface pair',
        rationale: note.value,
      },
    });
  };
  const onEnter = (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitCustomFriction();
    }
  };
  coefficient.addEventListener('keydown', onEnter);
  note.addEventListener('keydown', onEnter);
  const form = el('div', { hidden: select.value === 'custom' ? null : '' }, [
    el('label', { class: 'field-label' }, ['Coulomb coefficient μ', coefficient]),
    el('label', { class: 'field-label' }, ['Source or assumption', note]),
    el('button', {
      type: 'button',
      class: 'tool-btn',
      text: 'Apply coefficient',
      onclick: submitCustomFriction,
    }),
  ]);
  select.addEventListener('change', () => {
    if (select.value.startsWith('saved-')) {
      edit(saved[Number(select.value.slice(6))]);
      return;
    }
    if (select.value === 'custom') {
      form.hidden = false;
      coefficient.focus();
      return;
    }
    form.hidden = true;
    const preset = presets.find(({ id }) => id === select.value);
    edit(
      preset
        ? { mode: preset.mode, mu: preset.mu, provenance: preset.provenance }
        : { mode: 'frictionless' },
    );
  });
  return el('div', {}, [
    el('label', { class: 'field-label' }, [label, select]),
    form,
    provenanceDetails(friction?.provenance, 'contact-friction', 'Friction basis'),
    friction?.mode === 'coulomb'
      ? el('span', { text: `Solver uses μ = ${friction.mu} (dimensionless)` })
      : null,
  ]);
}
