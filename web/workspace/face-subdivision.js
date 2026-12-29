import { formatCount } from '../number-format.js';
import { el, icon } from './dom.js';

export function createSubdivisionDialog({ preview, apply }) {
  const dialog = el('dialog', {
    id: 'subdivisionDialog',
    class: 'subdivision-dialog',
    'aria-labelledby': 'subdivisionTitle',
  });
  // Chrome can target the new modal backdrop after the stage's pointerup opens it.
  dialog.addEventListener('contextmenu', (event) => event.preventDefault());
  const title = el('h2', { id: 'subdivisionTitle' });
  const closeButton = el('button', {
    type: 'button',
    class: 'tool-btn icon-btn',
    'aria-label': 'Close subdivision dialog',
    title: 'Close',
  }, [icon('x', { size: 15 })]);
  const header = el('header', { class: 'drawer-head' }, [title, closeButton]);
  const status = el('p', { class: 'hint', role: 'status' });
  const viewport = el('div', { class: 'subdivision-viewport', hidden: '' });
  const grid = el('div', {
    class: 'subdivision-cells',
    role: 'group',
    'aria-label': 'Fixed support cells',
  });
  const number = (label) =>
    el('input', { type: 'number', class: 'form-control', min: 1, max: 10, step: 1, required: '', 'aria-label': label });
  const rows = number('Rows');
  const columns = number('Columns');
  const previewButton = el('button', { type: 'submit', class: 'tool-btn', text: 'Preview grid' });
  const applyButton = el('button', {
    type: 'button',
    class: 'primary-action-btn',
    text: 'Apply subdivision',
  });
  const cancel = el('button', { type: 'button', class: 'tool-btn', text: 'Cancel' });
  const clear = el('button', { type: 'button', class: 'tool-btn subdivision-clear', text: 'Clear selected cells' });
  const confirmMessage = el('p', { id: 'subdivisionConfirmText', class: 'subdivision-confirm-text' });
  const confirmCancel = el('button', { type: 'button', class: 'tool-btn', text: 'Cancel' });
  const confirmProceed = el('button', { type: 'button', class: 'tool-btn setup-confirm', text: 'Confirm' });
  const confirmBar = el('div', {
    class: 'subdivision-confirm',
    role: 'alertdialog',
    'aria-labelledby': 'subdivisionConfirmText',
    hidden: '',
  }, [
    confirmMessage,
    el('div', { class: 'subdivision-confirm-actions' }, [confirmCancel, confirmProceed]),
  ]);
  const form = el('form', { class: 'subdivision-controls' }, [
    el('label', { class: 'field-label' }, ['Rows', rows]),
    el('label', { class: 'field-label' }, ['Columns', columns]),
    previewButton,
  ]);
  const body = el('div', { class: 'subdivision-body' }, [
    form,
    status,
    viewport,
    grid,
    confirmBar,
    el('div', { class: 'dialog-actions subdivision-footer' }, [clear, cancel, applyButton]),
  ]);
  dialog.append(header, body);
  document.body.append(dialog);

  let session = null;
  let viewer = null;
  let controller = null;
  let busy = false;
  let saving = false;
  let currentGrid = null;
  let previousFocus = null;
  let pendingConfirm = null;
  const selected = new Set();

  function clearInlineConfirm(restoreFocus = false) {
    const restore = restoreFocus ? pendingConfirm?.restoreFocus : null;
    pendingConfirm = null;
    confirmBar.hidden = true;
    confirmMessage.textContent = '';
    if (restore?.isConnected && !restore.disabled) restore.focus();
  }

  function requestInlineConfirm({
    message,
    confirmLabel,
    cancelLabel = 'Cancel',
    destructive = false,
    restoreFocus = null,
    onConfirm,
  }) {
    confirmMessage.textContent = message;
    confirmCancel.textContent = cancelLabel;
    confirmProceed.textContent = confirmLabel;
    confirmProceed.className = `tool-btn ${destructive ? 'danger-btn' : 'setup-confirm'}`;
    pendingConfirm = { onConfirm, restoreFocus };
    confirmBar.hidden = false;
    (destructive ? confirmCancel : confirmProceed).focus();
  }

  function inputGrid() {
    return { rows: rows.valueAsNumber, columns: columns.valueAsNumber };
  }

  function currentPreview() {
    const dimensions = inputGrid();
    return currentGrid?.rows === dimensions.rows && currentGrid.columns === dimensions.columns;
  }

  function refresh() {
    rows.disabled = columns.disabled = previewButton.disabled = busy;
    cancel.disabled = closeButton.disabled = saving;
    confirmCancel.disabled = confirmProceed.disabled = busy || saving;
    applyButton.disabled = busy || !currentPreview();
    clear.disabled = busy || !selected.size;
    grid.inert = busy || !currentPreview();
    for (const button of grid.querySelectorAll('button[data-cell]')) {
      button.setAttribute('aria-pressed', String(selected.has(button.dataset.cell)));
    }
    if (viewer && currentGrid) {
      viewer.setSelections({ fixed: [...selected].flatMap((cell) => currentGrid.cells[cell]) });
    }
  }

  function toggle(cell) {
    if (!cell || busy || !currentPreview()) return;
    clearInlineConfirm();
    if (selected.has(cell)) selected.delete(cell);
    else selected.add(cell);
    refreshSelection();
  }

  function refreshSelection() {
    refresh();
    status.textContent = selected.size
      ? `${formatCount(selected.size)} fixed ${selected.size === 1 ? 'cell' : 'cells'} selected.` +
        (session.wasFixed ? ' These replace the whole-face fixed support.' : '')
      : 'Select cells to fix, or apply the grid and keep the current supports.';
  }

  async function executePreview(dimensions) {
    const active = session;
    const request = new AbortController();
    controller = request;
    busy = true;
    refresh();
    status.textContent = 'Building the STEP preview…';
    try {
      const response = await preview(active, dimensions, request.signal);
      if (session !== active) return;
      const { createUnifiedViewer } = await import('../viewer/unified-viewer.js');
      if (session !== active) return;
      viewport.hidden = false;
      viewer ??= createUnifiedViewer(viewport, {
        onFacePick(face, { button }) {
          if (button === 0) toggle(currentGrid?.byFace.get(face));
        },
      });
      viewer.setAppearance({ grid: false, outlines: true, loads: true });
      selected.clear();
      const byFace = new Map(
        Object.entries(response.cells).flatMap(([cell, faces]) =>
          faces.map((face) => [face, cell]),
        ),
      );
      currentGrid = { ...dimensions, cells: response.cells, byFace };
      viewer.setGeometry(response.model);
      viewer.viewFace(byFace.keys().next().value);
      grid.textContent = '';
      grid.style.setProperty('--columns', dimensions.columns);
      for (let row = dimensions.rows; row >= 1; row--) {
        for (let col = 1; col <= dimensions.columns; col++) {
          const cell = `${row},${col}`;
          grid.append(
            el('button', {
              type: 'button',
              class: 'tool-btn',
              text: `${row},${col}`,
              'aria-label': `Row ${row}, column ${col}`,
              dataset: { cell },
              disabled: response.cells[cell] ? null : '',
              onclick: () => toggle(cell),
            }),
          );
        }
      }
      status.textContent = 'Select cells to fix, or apply the grid and keep the current supports.';
    } catch (error) {
      if (session === active) status.textContent = `Could not preview subdivision: ${error.message}`;
    } finally {
      if (session === active) {
        controller = null;
        busy = false;
        refresh();
      }
    }
  }

  async function showPreview() {
    if (busy || !form.reportValidity()) return;
    const dimensions = inputGrid();
    if (dimensions.rows * dimensions.columns === 1) {
      status.textContent = 'Choose at least two rows or columns.';
      return;
    }
    if (currentPreview()) {
      status.textContent = 'Select cells in the preview to fix them.';
      return;
    }
    if (selected.size) {
      requestInlineConfirm({
        message: 'Clear the selected cells and preview the new grid?',
        confirmLabel: 'Clear & preview',
        restoreFocus: previewButton,
        onConfirm: () => executePreview(dimensions),
      });
      return;
    }
    await executePreview(dimensions);
  }

  async function applySubdivision(clearPrintBed) {
    if (busy || !currentPreview()) return;
    busy = saving = true;
    refresh();
    status.textContent = 'Saving a new STEP revision…';
    try {
      await apply(session, inputGrid(), [...selected], clearPrintBed);
      dialog.close();
    } catch (error) {
      status.textContent = `Could not apply subdivision: ${error.message}`;
    } finally {
      busy = saving = false;
      refresh();
    }
  }

  form.addEventListener('input', () => {
    clearInlineConfirm();
    refresh();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void showPreview();
  });
  clear.addEventListener('click', () => {
    clearInlineConfirm();
    selected.clear();
    refreshSelection();
  });
  confirmCancel.addEventListener('click', () => clearInlineConfirm(true));
  confirmProceed.addEventListener('click', () => {
    const onConfirm = pendingConfirm?.onConfirm;
    clearInlineConfirm();
    if (onConfirm) void onConfirm();
  });
  closeButton.addEventListener('click', () => {
    if (!saving) dialog.close();
  });
  cancel.addEventListener('click', () => {
    if (!saving) dialog.close();
  });
  dialog.addEventListener('cancel', (event) => {
    if (saving) {
      event.preventDefault();
      return;
    }
    if (pendingConfirm) {
      event.preventDefault();
      clearInlineConfirm(true);
    }
  });
  dialog.addEventListener('close', () => {
    clearInlineConfirm();
    controller?.abort();
    viewer?.dispose();
    viewer = controller = currentGrid = session = null;
    busy = saving = false;
    selected.clear();
    viewport.hidden = true;
    grid.textContent = '';
    const restore = previousFocus;
    previousFocus = null;
    if (restore?.isConnected && !restore.disabled && !restore.closest('[hidden]')) {
      restore.focus();
    }
  });
  applyButton.addEventListener('click', () => {
    if (busy || !currentPreview()) return;
    const clearPrintBed = session.isPrintBed === true;
    if (clearPrintBed) {
      requestInlineConfirm({
        message: `Face ${session.face} is selected as the print bed. Clear that selection and apply the subdivision? Choose a new print-bed face in Setup afterward.`,
        confirmLabel: 'Clear bed & apply',
        destructive: true,
        restoreFocus: applyButton,
        onConfirm: () => applySubdivision(true),
      });
      return;
    }
    void applySubdivision(false);
  });

  return {
    open(context) {
      if (dialog.open) return;
      previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      session = context;
      title.textContent = `Subdivide face ${context.face}`;
      rows.value = columns.value = '2';
      dialog.showModal();
      closeButton.focus();
      void showPreview();
    },
  };
}
