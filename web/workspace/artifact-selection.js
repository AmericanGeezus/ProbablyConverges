import { formatCount } from '../number-format.js';
import { el } from './dom.js';
import { studyDestination } from './name-dialog.js';

export function createArtifactSelection(body, state, operate, updated, status, setBusy) {
  const element = el('div', { class: 'artifact-bulk' });
  const selected = new Map();
  let panel = null;
  let busy = false;
  let generation = 0;

  function dismiss() {
    generation += 1;
    panel?.remove();
    panel = null;
  }
  function clear() {
    dismiss();
    selected.clear();
    render();
  }
  function render() {
    element.replaceChildren();
    if (!selected.size) return;
    const items = [...selected.values()];
    element.append(el('span', { text: `${formatCount(items.length)} selected` }));
    for (const [action, label] of [['move', 'Move to study'], ['reference', 'Add as reference'], ['delete', 'Delete']]) {
      const button = el('button', { type: 'button', class: 'tool-btn', text: label });
      button.disabled = (action === 'reference' && items.some(item => item.kind !== 'runs' || item.isReference)) ||
        (action === 'move' && items.some(item => item.isReference));
      button.addEventListener('click', () => review(action));
      element.append(button);
    }
    const clearButton = el('button', { type: 'button', class: 'tool-btn', text: 'Clear selection' });
    clearButton.addEventListener('click', () => {
      clear();
      body.querySelectorAll('.artifact-select').forEach(input => { input.checked = false; });
    });
    element.append(clearButton);
  }
  function review(action) {
    dismiss();
    const token = generation;
    const items = [...selected.values()];
    const artifacts = items.map(({ kind, id, studyId, isReference }) => ({
      kind, id, ...(isReference ? { study_id: studyId } : { owner_study_id: studyId }),
    }));
    const title = action === 'move' ? 'Move to study' : action === 'reference' ? 'Add as reference' : 'Delete selected artifacts';
    const choices = state().workspace.studies;
    const defaultStudy = choices.find(study => !items.some(item => item.studyId === study.id))?.id ?? '__new__';
    const picker = action !== 'delete' ? studyDestination(choices, defaultStudy) : null;
    const preview = el('div', { class: 'artifact-preview', 'aria-live': 'polite' });
    const cancel = el('button', { type: 'button', class: 'tool-btn', text: 'Cancel' });
    const submit = el('button', { type: 'submit', class: 'tool-btn', text: 'Review' });
    panel = el('form', { class: 'artifact-confirm' }, [
      el('strong', { text: title }),
      el('p', { text: items.map(item => `${item.name}${item.isReference ? ' (reference)' : ''}`).join(', ') }),
      picker?.element, preview, cancel, submit,
    ]);
    let reviewed = false;
    const invalidate = () => { reviewed = false; submit.textContent = 'Review'; preview.replaceChildren(); };
    picker?.element.addEventListener('change', invalidate);
    picker?.element.addEventListener('input', invalidate);
    cancel.addEventListener('click', dismiss);
    panel.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || (picker && !picker.valid())) return;
      const destination = picker?.value() ?? {};
      busy = true;
      setBusy(true);
      try {
        if (!reviewed) {
          const result = await operate({ action, artifacts, ...destination, preview: true });
          if (token !== generation) return;
          const message = action === 'reference'
            ? 'The selected runs and their dependencies will be available in the destination study.'
            : action === 'move'
              ? 'Required source drafts also move. Shared dependencies remain available as references.'
              : 'Owned artifacts are permanently deleted. References are removed from their study.';
          preview.replaceChildren(el('p', { text: message }));
          appendEffects(preview, result, state().workspace.studies);
          const changed = action === 'reference' ? result.run_ids?.length > 0
            : action === 'move' ? Object.values(result.moved || {}).some(values => values.length) : true;
          if (!changed) {
            preview.append(el('p', { text: action === 'reference' ? 'These runs are already available in this study.' : 'These artifacts already belong to this study.' }));
            return;
          }
          reviewed = true;
          submit.textContent = action === 'delete' ? 'Confirm delete' : action === 'move' ? 'Confirm move' : 'Add references';
        } else {
          const result = await operate({ action, artifacts, ...destination });
          if (token !== generation) return;
          clear();
          status.hidden = false;
          status.textContent = result.cleanup_pending ? 'Completed. Some files could not be removed from disk.' : 'Artifacts updated.';
          updated(result.state);
        }
      } catch (error) {
        if (token === generation) {
          preview.textContent = `Cannot ${action}: ${error.message}`;
          reviewed = false;
          submit.textContent = 'Review';
        }
      } finally {
        busy = false;
        setBusy(false);
      }
    });
    element.after(panel);
    cancel.focus();
  }
  return {
    element, clear,
    get busy() { return busy; },
    get reviewing() { return Boolean(panel); },
    dismiss,
    checkbox(kind, item, label, studyId) {
      if (item.is_reference && (kind !== 'runs' || !item.explicit_reference)) return null;
      const key = `${studyId}:${kind}:${item.id}`;
      const input = el('input', { type: 'checkbox', class: 'artifact-select', 'aria-label': `Select ${label}: ${item.name || 'Untitled'}` });
      input.checked = selected.has(key);
      input.dataset.selectionKey = key;
      input.addEventListener('change', () => {
        // Older revisions can be listed under multiple setups using the same geometry.
        for (const peer of body.querySelectorAll('.artifact-select')) {
          if (peer.dataset.selectionKey === key) peer.checked = input.checked;
        }
        if (input.checked) selected.set(key, { kind, id: item.id, name: item.name || label, studyId, isReference: Boolean(item.is_reference) });
        else selected.delete(key);
        dismiss();
        render();
      });
      return input;
    },
  };
}

function appendEffects(preview, result, studies) {
  const names = new Map();
  for (const study of studies) for (const kind of ['geometries', 'drafts', 'runs']) {
    for (const item of study[kind] ?? []) names.set(item.id, item.name || item.id);
  }
  const labels = { geometries: 'geometry revisions', drafts: 'drafts', runs: 'runs', studies: 'studies', models: 'models' };
  const studyNames = new Map(studies.map(study => [study.id, study.name]));
  if (result.run_ids?.length) preview.append(el('p', { text: `Adding ${formatCount(result.run_ids.length)} run references: ${result.run_ids.map(id => names.get(id) || id).join(', ')}` }));
  if (result.removed_references?.length) preview.append(el('p', { text: `Removing ${formatCount(result.removed_references.length)} references: ${result.removed_references.map(ref => `${names.get(ref.run_id) || ref.run_id} from ${studyNames.get(ref.study_id) || ref.study_id}`).join(', ')}` }));
  for (const [field, title] of [['moved', 'Moving'], ['shared', 'Shared in destination'], ['deleted', 'Deleting'], ['execution_deleted', 'Removing files']]) {
    const group = result[field];
    if (!group || typeof group !== 'object') continue;
    for (const [kind, values] of Object.entries(group)) {
      if (!Array.isArray(values) || !values.length) continue;
      const namesForKind = values.map(value => {
        const id = typeof value === 'string' ? value : value.id;
        return names.get(id) || value.name || id || String(value);
      });
      preview.append(el('p', { text: `${title}: ${formatCount(values.length)} ${labels[kind] || kind} — ${namesForKind.join(', ')}` }));
    }
  }
}
