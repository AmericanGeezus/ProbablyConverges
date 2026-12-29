import { el } from './dom.js';


/** Collect a display name and keep validation errors next to the field. */
export function editName({ title, label, value, maxLength, submitLabel, save, destination, geometryRevision }) {
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const error = el('p', { class: 'name-dialog-error', role: 'alert', hidden: '' });
  const input = el('input', {
    class: 'form-control',
    type: 'text',
    value: value.slice(0, maxLength),
    maxlength: String(maxLength),
    autocomplete: 'off',
    required: '',
    oninput: () => input.setCustomValidity(''),
  });
  const cancel = el('button', { class: 'tool-btn', type: 'button', text: 'Cancel' });
  const submit = el('button', { class: 'tool-btn setup-confirm', type: 'submit', text: submitLabel });
  const picker = destination ? studyDestination(destination.studies, destination.currentStudyId) : null;
  const revision = geometryRevision
    ? geometryRevisionPicker(geometryRevision, picker)
    : null;
  const form = el('form', {}, [
    el('h2', { id: 'recordNameTitle', text: title }),
    el('label', { class: 'field-label' }, [label, input]),
    ...(picker ? [picker.element] : []),
    ...(revision ? [revision.element] : []),
    error,
    el('div', { class: 'dialog-actions' }, [cancel, submit]),
  ]);
  const dialog = el('dialog', { class: 'record-name-dialog', 'aria-labelledby': 'recordNameTitle' }, [form]);
  document.body.append(dialog);

  return new Promise((resolve) => {
    let result = null;
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (previousFocus?.isConnected && !previousFocus.disabled && !previousFocus.closest('[hidden]')) {
        previousFocus.focus();
      }
      resolve(result);
    });
    dialog.addEventListener('cancel', (event) => {
      if (submit.disabled) event.preventDefault();
    });
    cancel.onclick = () => dialog.close();
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      if (picker && !picker.valid()) return;
      if (revision && !revision.valid()) return;
      const name = input.value.trim();
      if (!name) {
        input.setCustomValidity('Enter a name.');
        input.reportValidity();
        return;
      }
      error.hidden = true;
      input.disabled = cancel.disabled = submit.disabled = true;
      if (picker) picker.element.inert = true;
      if (revision) revision.element.inert = true;
      try {
        result = await save(
          name,
          picker?.value(),
          revision?.value() ?? { mode: 'same' },
          (statusText) => { submit.textContent = statusText || submitLabel; },
        );
        dialog.close();
      } catch (failure) {
        error.textContent = failure.message;
        error.hidden = false;
        submit.textContent = submitLabel;
        input.disabled = cancel.disabled = submit.disabled = false;
        if (picker) picker.element.inert = false;
        if (revision) revision.element.inert = false;
        input.focus();
      }
    };
    dialog.showModal();
    input.focus();
    input.select();
  });
}


function geometryRevisionPicker({ studies = [], currentStudyId = null, currentGeometryId = null, hasMotion = false }, destinationPicker) {
  const sameRadio = el('input', { type: 'radio', name: 'copyGeometryMode', value: 'same', checked: '' });
  const newRadio = el('input', { type: 'radio', name: 'copyGeometryMode', value: 'new' });
  const sourceSelect = el('select', { class: 'form-control', 'aria-label': 'Revision geometry source' });
  const sourceWrap = el('label', { class: 'field-label', hidden: '' }, ['Geometry source', sourceSelect]);
  const fileInput = el('input', {
    class: 'form-control',
    type: 'file',
    accept: '.step,.stp',
    'aria-label': 'STEP geometry revision',
    onchange: () => fileInput.setCustomValidity(''),
  });
  const fileWrap = el('label', { class: 'field-label' }, ['STEP file', fileInput]);
  const note = el('p', {
    class: 'hint',
    text: 'Keeps material, solver, analysis, mesh target, and surface load values. Reselect orientation, supports, loaded faces, and connections.' +
      (hasMotion ? ' Recreate displacements and interference fits in Loads using the original setup for reference.' : ''),
  });
  const panel = el('div', { class: 'copy-geometry-panel', hidden: '' }, [sourceWrap, fileWrap, note]);
  const element = el('fieldset', { class: 'copy-geometry-choice' }, [
    el('legend', { text: 'Geometry' }),
    el('div', { class: 'copy-geometry-radios' }, [
      el('label', { class: 'copy-geometry-option' }, [sameRadio, el('span', { text: 'Same geometry' })]),
      el('label', { class: 'copy-geometry-option' }, [newRadio, el('span', { text: 'New geometry revision' })]),
    ]),
    panel,
  ]);

  function selectedStudyId() {
    const dest = destinationPicker?.value();
    if (dest && 'new_study_name' in dest) return null;
    return dest?.study_id ?? currentStudyId;
  }

  function syncChoices() {
    const studyId = selectedStudyId();
    const study = studies.find((s) => s.id === studyId);
    const saved = (study?.geometries ?? []).filter(
      (g) => g.import_state === 'complete' && g.id !== currentGeometryId,
    );
    const previousValue = sourceSelect.value;
    sourceSelect.replaceChildren(
      el('option', { value: '__import__', text: 'Import STEP file…' }),
      ...saved.map((g) => el('option', {
        value: g.id,
        text: `${g.name}${saved.some((o) => o.id !== g.id && o.name === g.name) ? ` · ${g.id.slice(0, 8)}` : ''}`,
      })),
    );
    sourceSelect.value = saved.some((g) => g.id === previousValue) ? previousValue : '__import__';
    sourceWrap.hidden = saved.length === 0;
    syncVisibility();
  }

  function syncVisibility() {
    const isNew = newRadio.checked;
    panel.hidden = !isNew;
    const importing = !sourceWrap.hidden ? sourceSelect.value === '__import__' : true;
    fileWrap.hidden = !isNew || !importing;
    fileInput.setCustomValidity('');
  }

  sameRadio.addEventListener('change', syncVisibility);
  newRadio.addEventListener('change', syncVisibility);
  sourceSelect.addEventListener('change', syncVisibility);
  destinationPicker?.element.querySelector('select')?.addEventListener('change', syncChoices);
  syncChoices();

  return {
    element,
    valid() {
      if (!newRadio.checked) return true;
      const importing = sourceWrap.hidden || sourceSelect.value === '__import__';
      if (importing && !fileInput.files?.[0]) {
        fileInput.setCustomValidity('Choose a STEP file.');
        fileInput.reportValidity();
        return false;
      }
      return true;
    },
    value() {
      if (!newRadio.checked) return { mode: 'same' };
      const importing = sourceWrap.hidden || sourceSelect.value === '__import__';
      return importing
        ? { mode: 'new', file: fileInput.files?.[0] ?? null }
        : { mode: 'new', geometryId: sourceSelect.value };
    },
  };
}


/** Destination selector shared by copy and artifact operations. */
export function studyDestination(studies, currentStudyId = null) {
  const select = el('select', { class: 'form-control', 'aria-label': 'Destination study' });
  for (const study of studies) {
    const option = el('option', { value: study.id, text: study.name });
    if (study.id === currentStudyId) option.selected = true;
    select.append(option);
  }
  const newOption = el('option', { value: '__new__', text: 'New study…' });
  select.append(newOption);
  if (currentStudyId === '__new__') newOption.selected = true;
  const name = el('input', { class: 'form-control', type: 'text', maxlength: '120', placeholder: 'New study name', 'aria-label': 'New study name' });
  const update = () => { name.hidden = select.value !== '__new__'; name.required = !name.hidden; };
  select.addEventListener('change', update);
  update();
  return {
    element: el('label', { class: 'field-label artifact-destination' }, ['Destination study', select, name]),
    value: () => select.value === '__new__' ? { new_study_name: name.value.trim() } : { study_id: select.value },
    valid: () => select.value === '__new__' ? name.reportValidity() : Boolean(select.value),
  };
}
