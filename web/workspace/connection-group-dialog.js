import { frictionEditor } from './assembly-contact.js';
import { connectionGroupSettingsIssue } from './connection-groups.js';
import { fitEditor } from './contact-fit.js';
import { el } from './dom.js';

export function requestConnectionGroupSettings({ entries, name, save }) {
  const first = entries[0];
  const hasCylinders = entries.some(({ cylindrical }) => cylindrical);
  const mixedGeometry = hasCylinders && entries.some(({ cylindrical }) => !cylindrical);
  const nameInput = el('input', {
    class: 'form-control', type: 'text', maxlength: 160,
    value: name.slice(0, 160), placeholder: 'Custom group',
  });
  const behavior = el('select', { class: 'form-control' }, [
    el('option', { value: '', text: 'Choose a behavior', disabled: '' }),
    el('option', { value: 'bonded', text: 'Glued / fused together (Bonded)', disabled: hasCylinders ? '' : null }),
    el('option', { value: 'contact', text: 'Resting / sliding / pressing (Push-only contact)' }),
  ]);
  const geometry = el('select', { class: 'form-control' }, [
    el('option', { value: 'planar', text: 'Planar' }),
    el('option', { value: 'cylindrical', text: 'Cylindrical' }),
  ]);
  const tolerance = el('input', {
    type: 'number', class: 'form-control', step: 'any', min: 1e-10, required: '', value: 0.05,
  });
  const controls = el('div', { class: 'connection-controls' });
  const frictionControls = el('div');
  const fitControls = el('div');
  const error = el('p', { class: 'name-dialog-error', role: 'alert' });
  const create = el('button', {
    type: 'button', class: 'tool-btn setup-confirm', text: 'Create group', disabled: '',
  });
  let friction = { mode: 'frictionless' };
  let fit = { mode: 'as_modeled' };
  let frictionPending = false;
  let fitPending = false;
  const label = (text, field) => el('label', { class: 'field-label' }, [text, field]);
  const dialog = el('dialog', { class: 'confirm-dialog', 'aria-labelledby': 'connectionGroupTitle' }, [
    el('h2', { id: 'connectionGroupTitle', text: 'New connection group' }),
    label('Group name', nameInput),
    el('p', { class: 'hint', text: 'Pairs added to this group take its settings.' }),
    first?.saved ? el('button', {
      type: 'button',
      class: 'tool-btn',
      text: 'Use first selected pair’s settings',
      onclick() {
        const issue = connectionGroupSettingsIssue(first.pair, entries);
        if (issue) {
          error.textContent = issue;
          return;
        }
        behavior.value = first.pair.behavior;
        if (first.pair.behavior === 'contact') {
          ({ friction, fit } = structuredClone(first.pair.parameters));
        } else {
          tolerance.value = first.pair.parameters.position_tolerance_mm ?? 0.05;
        }
        refresh();
      },
    }) : null,
    label('Connection behavior', behavior),
    hasCylinders ? el('p', {
      class: 'hint',
      text: 'Bonded connections between cylindrical surfaces aren’t currently available in Guided Setup. These pairs use push-only contact.',
    }) : null,
    controls,
    error,
    el('div', { class: 'dialog-actions' }, [
      el('button', { type: 'button', class: 'tool-btn', text: 'Cancel', onclick: () => dialog.close() }),
      create,
    ]),
  ]);

  function renderFriction() {
    frictionPending = false;
    frictionControls.replaceChildren(frictionEditor(friction, (value) => {
      friction = value;
      renderFriction();
    }));
  }

  function renderFit() {
    fitPending = false;
    fitControls.replaceChildren(fitEditor(fit, entries.length ? hasCylinders : geometry.value === 'cylindrical', (value) => {
      fit = value;
      renderFit();
    }));
  }

  function refresh() {
    error.textContent = '';
    create.disabled = !behavior.value;
    controls.replaceChildren();
    if (behavior.value === 'bonded') {
      controls.append(label('Position tolerance (mm)', tolerance));
      controls.append(el('p', {
        class: 'hint',
        text: 'Faces within this distance are pulled together and glued.',
      }));
    }
    if (behavior.value === 'contact') {
      renderFriction();
      controls.append(frictionControls);
      if (!entries.length) controls.append(label('Fit geometry', geometry));
      if (mixedGeometry) {
        controls.append(el('p', { class: 'hint', text: 'This selection uses CAD geometry for fit. Use separate planar and cylindrical groups to specify a fit.' }));
      } else {
        renderFit();
        controls.append(fitControls);
      }
    }
  }

  behavior.addEventListener('change', refresh);
  tolerance.addEventListener('input', () => tolerance.setCustomValidity(''));
  frictionControls.addEventListener('input', (event) => {
    if (event.target.matches('input')) frictionPending = true;
  });
  frictionControls.addEventListener('change', (event) => {
    if (event.target.value === 'custom') frictionPending = true;
  });
  fitControls.addEventListener('input', () => { fitPending = true; });
  fitControls.addEventListener('change', () => { fitPending = true; });
  geometry.addEventListener('change', () => {
    fit = { mode: 'as_modeled' };
    renderFit();
  });
  create.addEventListener('click', () => {
    if (behavior.value === 'bonded') {
      tolerance.setCustomValidity(tolerance.valueAsNumber === 1e-10 ? 'Enter a tolerance greater than 1e-10 mm.' : '');
      if (!tolerance.reportValidity()) return;
    } else if (frictionPending || (!mixedGeometry && fitPending)) {
      error.textContent = 'Apply the edited friction or fit before creating the group.';
      return;
    }
    const settings = behavior.value === 'bonded'
      ? { behavior: 'bonded', parameters: { position_tolerance_mm: tolerance.valueAsNumber } }
      : { behavior: 'contact', parameters: { friction, fit } };
    const issue = connectionGroupSettingsIssue(settings, entries);
    if (issue) {
      error.textContent = issue;
      return;
    }
    dialog.close();
    save(nameInput.value.trim(), settings);
  });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  behavior.value = '';
  dialog.showModal();
}
