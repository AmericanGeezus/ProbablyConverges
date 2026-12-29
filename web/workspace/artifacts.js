import { createArtifactSelection } from './artifact-selection.js';
import { el, icon } from './dom.js';

const localDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const localTimestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' });

function artifactDate(event, timestamp, compact = false) {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return null;
  return el('time', {
    datetime: date.toISOString(),
    text: (compact ? '' : event + ' ') + localDate.format(date),
    title: event + ' ' + localTimestamp.format(date),
  });
}

function geometryLabel(item) {
  const count = item.face_workshop?.operation_count;
  const kind = item.workshop_source_model_id || item.face_workshop ? 'Face Workshop'
    : item.subdivision_source_model_id ? 'Subdivision'
    : item.imprint_source_model_id ? 'Imprint' : 'Imported STEP';
  return [kind, count ? `${count} ${count === 1 ? 'cut' : 'cuts'}` : null,
    item.id.slice(0, 8)].filter(Boolean).join(' · ');
}

// Workshop records identify the source model, while drafts and runs pin a geometry ID.
export function geometryFamilies(records) {
  const models = new Map();
  const nodes = records.map(item => ({ item, label: geometryLabel(item), children: [] }));
  for (const node of nodes) {
    const id = node.item.model_id;
    if (id) models.set(id, models.has(id) ? null : node);
  }
  const roots = [];
  for (const node of nodes) {
    const g = node.item;
    const source = g.workshop_source_model_id || g.subdivision_source_model_id || g.imprint_source_model_id;
    const parent = models.get(source);
    let ancestor = parent;
    while (ancestor && ancestor !== node) ancestor = ancestor.parent;
    if (parent && !ancestor) {
      node.parent = parent;
      parent.children.push(node);
    } else {
      if (source) node.label += models.has(source) ? ' · Source ambiguous' : ' · Source outside this list';
      roots.push(node);
    }
  }
  return roots;
}

// The workspace overview already contains all the metadata this browser needs.
export function createArtifactsBrowser(dialog, body, status, openRecord, deleteRecord, renameRecord, operateRecords) {
  let snapshot;
  const expanded = new Map();
  const filtered = new Map();
  let currentOnly;
  let busy = false;
  let confirmation = null;
  let previousFocus = null;
  const close = dialog.querySelector('form button');
  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'form-control';
  search.placeholder = 'Find a study or artifact';
  search.setAttribute('aria-label', search.placeholder);
  const studies = document.createElement('div');
  studies.className = 'artifact-studies';
  const scope = document.createElement('button');
  scope.type = 'button';
  scope.className = 'tool-btn';
  const tools = document.createElement('div');
  tools.className = 'artifact-tools';
  tools.append(search, scope);
  const selection = createArtifactSelection(body, () => snapshot, operateRecords, (state) => { snapshot = state; render(); }, status, setBusy);
  body.append(tools, selection.element, studies);

  search.addEventListener('input', () => { filtered.clear(); render(); });
  scope.addEventListener('click', () => {
    currentOnly = !currentOnly;
    render();
  });
  dialog.addEventListener('cancel', (event) => {
    if (busy || confirmation || selection.busy || selection.reviewing) event.preventDefault();
    if (!busy && !selection.busy && selection.reviewing) selection.dismiss();
    if (!busy && confirmation) confirmation.querySelector('[data-cancel-delete]').click();
  });
  dialog.addEventListener('close', () => {
    selection.clear();
    const restore = previousFocus;
    previousFocus = null;
    if (restore?.isConnected && !restore.disabled && !restore.closest('[hidden]')) {
      restore.focus();
    }
  });

  function setBusy(value) {
    busy = value;
    close.disabled = value;
    body.inert = value;
  }

  function bindOpen(node, destination) {
    node.type = 'button';
    node.addEventListener('click', async () => {
      if (busy) return;
      setBusy(true);
      status.hidden = false;
      status.textContent = destination.geometryId ? 'Creating setup…' : 'Opening…';
      try {
        if (await openRecord(destination)) dialog.close();
        else status.textContent = 'Could not open the selection. Check the current draft or try again.';
      } catch (error) {
        status.textContent = destination.geometryId ? `Could not start setup: ${error.message}`
          : `Could not open the selection: ${error.message}`;
      } finally {
        setBusy(false);
        if (dialog.open) node.focus();
      }
    });
  }

  function row(name, detail, destination, date, tag = destination ? 'button' : 'div') {
    const node = document.createElement(tag);
    node.className = 'artifact-row';
    const label = document.createElement('span');
    label.textContent = name;
    const caption = document.createElement('small');
    caption.textContent = detail;
    if (date) caption.append(' · ', date);
    node.append(label, caption);
    if (destination) bindOpen(node, destination);
    return node;
  }

  function withActions(content, kind, item, label, active = false, studyId = null) {
    const container = document.createElement('div');
    container.className = 'artifact-entry';
    if (kind !== 'studies' && snapshot.workspace.artifactOrganization) {
      const checkbox = selection.checkbox(kind, item, label, studyId);
      if (checkbox) { container.append(checkbox); container.classList.add('artifact-selectable'); }
    }
    const rename = document.createElement('button');
    rename.type = 'button';
    rename.className = 'tool-btn';
    rename.textContent = 'Rename';
    rename.setAttribute('aria-label', `Rename ${label}: ${item.name || 'Untitled'}`);
    if (item.is_reference) { rename.disabled = true; rename.title = 'Shared from another study.'; }
    rename.addEventListener('click', async () => {
      confirmation?.querySelector('[data-cancel-delete]').click();
      setBusy(true);
      let result;
      try {
        result = await renameRecord({ kind, id: item.id, name: item.name });
        if (!result) return;
        snapshot = result.state;
        status.hidden = false;
        status.textContent = `Renamed to “${result.name}”.`;
        render();
      } finally {
        setBusy(false);
        (result ? search : rename).focus();
      }
    });
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'tool-btn artifact-delete';
    action.textContent = 'Delete';
    action.setAttribute('aria-label', `Delete ${label}: ${item.name || 'Untitled'}`);
    action.disabled = active || Boolean(item.is_reference);
    if (item.is_reference) action.title = 'Select a run reference to remove it from this study.';
    if (active) action.title = 'Wait for the import or calculation to finish.';
    action.addEventListener('click', () => confirmDelete(container, action, kind, item, label));
    const actions = document.createElement('div');
    actions.className = 'artifact-actions';
    if (kind === 'geometries') {
      const start = el('button', {
        class: 'tool-btn artifact-new-setup', text: 'New setup',
        'aria-label': `New setup from ${item.name || 'geometry'} · ${item.id.slice(0, 8)}`,
      });
      start.disabled = item.import_state !== 'complete';
      start.title = start.disabled ? 'Requires a completed geometry import.'
        : 'Start a blank setup in this study using this geometry.';
      bindOpen(start, { studyId, geometryId: item.id });
      actions.append(start);
    }
    actions.append(rename, action);
    container.append(content, actions);
    return container;
  }

  function confirmDelete(container, action, kind, item, label) {
    confirmation?.querySelector('[data-cancel-delete]').click();
    const panel = document.createElement('div');
    panel.className = 'artifact-confirm';
    const prompt = document.createElement('p');
    const name = item.name || 'Untitled';
    prompt.textContent = kind === 'studies'
      ? `Permanently delete “${name}” and its geometry revisions, drafts, and runs? Artifacts used elsewhere are kept automatically.`
      : `Permanently delete this ${label}, “${name}”? Files used elsewhere are kept automatically.`;
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'tool-btn';
    cancel.dataset.cancelDelete = '';
    cancel.textContent = 'Cancel';
    const submit = document.createElement('button');
    submit.type = 'button';
    submit.className = 'tool-btn artifact-delete';
    submit.textContent = `Delete ${label}`;
    cancel.addEventListener('click', () => {
      panel.remove();
      confirmation = null;
      action.focus();
    });
    submit.addEventListener('click', async () => {
      setBusy(true);
      status.hidden = false;
      status.textContent = 'Deleting…';
      try {
        const result = await deleteRecord({ kind, id: item.id });
        snapshot = result.state;
        if (!snapshot.study) currentOnly = false;
        status.textContent = result.cleanupPending
          ? 'Deleted from Artifacts. Some files could not be removed from disk.'
          : `Deleted “${name}”.`;
        render();
      } catch (error) {
        status.textContent = `Could not delete the ${label}: ${error.message}`;
      } finally {
        setBusy(false);
        (panel.isConnected ? cancel : search).focus();
      }
    });
    panel.append(prompt, cancel, submit);
    (container.closest('.artifact-branch-header') ?? container).after(panel);
    confirmation = panel;
    cancel.focus();
  }

  function runRow(studyId, item, geometryName) {
    const name = (item.name || 'Run') + (item.is_reference ? ' (reference)' : '');
    const result = item.result_artifact;
    const caption = [
      item.id.slice(0, 8), geometryName, item.state,
      Number.isInteger(result?.total_triangle_count) ? `${result.total_triangle_count.toLocaleString()} exterior triangles` : null,
      Number.isInteger(result?.point_count) ? `${result.point_count.toLocaleString()} saved points` : null,
      Number.isInteger(result?.field_count)
        ? `${result.field_count.toLocaleString()} result ${result.field_count === 1 ? 'field' : 'fields'}` : null,
    ].filter(Boolean).join(' · ');
    if (item.state !== 'failed') {
      return row(name, caption, item.state === 'complete' ? { studyId, runId: item.id } : null,
        artifactDate('Submitted', item.created));
    }

    const details = document.createElement('details');
    details.className = 'artifact-failure';
    const reason = document.createElement('p');
    reason.textContent = item.failure_reason?.trim() || 'No failure reason was recorded for this run.';
    details.append(row(name, caption + ' · Why?', null, artifactDate('Submitted', item.created), 'summary'), reason);
    return details;
  }

  function branch(key, title, children, { entry, open = true, className = '' } = {}) {
    const state = search.value.trim() ? filtered : expanded;
    const panel = el('div', { class: 'artifact-children' }, children);
    const toggle = el('button', {
      type: 'button', class: 'artifact-toggle', 'aria-label': title,
    }, [icon('chevron-right', { size: 16 }), entry ? null : title]);
    function show(value) {
      panel.hidden = !value;
      toggle.setAttribute('aria-expanded', String(value));
    }
    show(state.get(key) ?? (state === filtered || open));
    toggle.addEventListener('click', () => {
      state.set(key, panel.hidden);
      show(panel.hidden);
    });
    const header = el('div', { class: 'artifact-branch-header' }, [toggle, entry]);
    return el('div', { class: 'artifact-branch ' + className }, [header, panel]);
  }

  function render() {
    const { workspace, study: current } = snapshot;
    scope.hidden = !current;
    scope.textContent = currentOnly ? 'Show all studies' : 'Current study only';
    const query = search.value.trim().toLowerCase();
    confirmation = null;
    studies.replaceChildren();
    for (const study of workspace.studies) {
      if (currentOnly && study.id !== current?.id) continue;
      const wholeStudy = study.name.toLowerCase().includes(query);
      const matches = item => wholeStudy || item.id.startsWith(query) ||
        (item.name ?? '').toLowerCase().includes(query);
      const groups = [];
      const setups = new Map((study.drafts ?? []).map(draft =>
        [draft.id, { draft, runs: [], revisions: [] }]));
      const unlinkedRuns = [];
      const uses = new Map();
      function track(id, setup) {
        if (!uses.has(id)) uses.set(id, new Set());
        uses.get(id).add(setup);
      }
      for (const setup of setups.values()) track(setup.draft.geometry_id, setup);
      // Run summaries are newest first. Their geometry can predate a draft edit.
      for (const run of study.runs) {
        const setup = setups.get(run.draft_id);
        if (!setup) { unlinkedRuns.push(run); continue; }
        setup.runs.push(run);
        track(run.geometry_id, setup);
      }

      const imports = [], unlinked = [];
      const geometry = new Map();
      function index(node, source) {
        const { item, label } = node;
        const derived = item.created_by_draft_id || item.workshop_source_model_id ||
          item.face_workshop || item.subdivision_source_model_id || item.imprint_source_model_id;
        node.source = source ?? (derived ? null : item);
        node.match = matches(item) || label.toLowerCase().includes(query) || node.parent?.match;
        geometry.set(item.id, node);
        if (!derived) imports.push(node);
        else {
          const owner = setups.get(item.created_by_draft_id);
          if (owner) owner.revisions.push(node);
          else if (uses.has(item.id)) {
            for (const setup of uses.get(item.id)) setup.revisions.push(node);
          } else unlinked.push(node);
        }
        for (const child of node.children) index(child, node.source);
      }
      for (const root of geometryFamilies(study.geometries ?? [])) index(root);
      const matchesGeometry = item => matches(item) || geometry.get(item.geometry_id)?.match;
      function geometryName(id) {
        const node = geometry.get(id);
        if (!node) return id?.slice(0, 8);
        return [node.source?.name ?? node.item.name, node.label].join(' · ');
      }
      function geometryEntry({ item, label, source }) {
        const name = (item.name || 'Geometry revision') + (item.is_reference ? ' (shared)' : '');
        const detail = [label, source && source !== item ? 'From ' + source.name : null,
          item.import_state !== 'complete' ? item.import_state : null].filter(Boolean).join(' · ');
        const date = artifactDate(source === item ? 'Imported' : 'Created', item.created);
        return withActions(row(name, detail, null, date), 'geometries', item,
          'geometry revision ' + item.id.slice(0, 8), ['queued', 'running'].includes(item.import_state), study.id);
      }
      function runEntry(item) {
        return withActions(runRow(study.id, item, geometryName(item.geometry_id)),
          'runs', item, 'run', ['queued', 'running'].includes(item.state), study.id);
      }
      function group(key, title, rows, open = true) {
        return branch(study.id + ':' + key, title + ' (' + rows.length + ')', rows,
          { open, className: 'artifact-' + key.split(':')[0] });
      }

      const recent = study.runs.filter(run => run.state === 'complete').slice(0, 2)
        .filter(run => matchesGeometry(run) || matches(setups.get(run.draft_id)?.draft ?? run));
      if (recent.length) groups.push(group('recent', 'Recent results', recent.map(run => {
        const setup = setups.get(run.draft_id)?.draft.name;
        const date = artifactDate('Submitted', run.created, true);
        const card = row((run.name || 'Run') + (run.is_reference ? ' (reference)' : ''),
          run.id.slice(0, 8), { studyId: study.id, runId: run.id }, date);
        card.title = [run.name || 'Run', setup && setup !== run.name && 'Setup · ' + setup,
          date?.title].filter(Boolean).join('\n');
        date?.removeAttribute('title');
        return card;
      })));

      const visibleSources = new Set();
      const setupRows = [];
      for (const { draft, runs, revisions } of setups.values()) {
        if (!matchesGeometry(draft) && !runs.some(matchesGeometry) && !revisions.some(node => node.match)) continue;
        for (const item of [draft, ...runs]) visibleSources.add(geometry.get(item.geometry_id)?.source);
        for (const node of revisions) visibleSources.add(node.source);
        const name = (draft.name || 'Setup draft') + (draft.is_reference ? ' (shared)' : '');
        const detail = [geometryName(draft.geometry_id), 'Version ' + draft.version,
          runs.length + (runs.length === 1 ? ' run' : ' runs')].filter(Boolean).join(' · ');
        const entry = withActions(row(name, detail, { studyId: study.id, draftId: draft.id },
          artifactDate('Updated', draft.updated)),
          'drafts', draft, 'draft', false, study.id);
        const children = [];
        if (runs.length) children.push(group('runs:' + draft.id, 'Runs', runs.map(runEntry)));
        if (revisions.length) children.push(group('revisions:' + draft.id, 'Geometry revisions', revisions.map(geometryEntry)));
        setupRows.push(children.length ? branch(study.id + ':setup:' + draft.id, 'Setup details for ' + name,
          children, { entry, open: false, className: 'artifact-setup' }) : entry);
      }
      const sources = imports.filter(node => node.match || visibleSources.has(node.item));
      if (setupRows.length) groups.push(group('setups', 'Setups', setupRows));
      if (sources.length) groups.push(group('imports', 'Geometry', sources.map(geometryEntry), false));
      const other = [...unlinked.filter(node => node.match).map(geometryEntry),
        ...unlinkedRuns.filter(matchesGeometry).map(runEntry)];
      if (other.length) groups.push(group('unlinked', 'Without a linked setup', other, false));
      if (!groups.length && !wholeStudy) continue;
      if (!groups.length) groups.push(el('p', { class: 'hint', text: 'No saved artifacts yet.' }));
      const heading = el('h3', {}, [row(study.name, 'Open study', { studyId: study.id },
        artifactDate('Updated', study.updated))]);
      const section = el('section', {}, [branch(study.id, 'Study details for ' + study.name, groups, {
        entry: withActions(heading, 'studies', study, 'study'), className: 'artifact-study',
      })]);
      studies.append(section);
    }
    if (!studies.childElementCount) {
      const message = document.createElement('p');
      message.textContent = workspace.error
        ? `Could not load artifacts: ${workspace.error}`
        : workspace.loaded ? 'No matching artifacts.' : 'Loading artifacts…';
      studies.append(message);
    }
  }

  return {
    open(state, onlyCurrent) {
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      snapshot = state;
      currentOnly = onlyCurrent;
      search.value = '';
      selection.clear();
      status.hidden = true;
      render();
      dialog.showModal();
    },
    refresh(state) {
      if (!dialog.open || busy || confirmation || selection.busy || selection.reviewing || snapshot.workspace === state.workspace) return;
      snapshot = state;
      render();
    },
  };
}
