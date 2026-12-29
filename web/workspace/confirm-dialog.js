import { el } from './dom.js';

/**
 * Show an accessible native `<dialog>` confirmation prompt.
 * Returns a Promise resolving to `true` when confirmed, `false` when cancelled
 * or dismissed via `Escape`, and restores focus to the previously active element.
 *
 * @param {{
 *   title: string,
 *   body: string,
 *   confirmLabel?: string,
 *   cancelLabel?: string,
 *   destructive?: boolean,
 * }} options
 * @returns {Promise<boolean>}
 */
export function confirmAction({
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
}) {
  return new Promise((resolve) => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const titleId = `confirmDialogTitle-${Math.random().toString(36).slice(2, 8)}`;
    const bodyId = `confirmDialogBody-${Math.random().toString(36).slice(2, 8)}`;

    let settled = false;
    const finish = (confirmed) => {
      if (settled) return;
      settled = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      if (previousFocus?.isConnected) previousFocus.focus();
      resolve(confirmed);
    };

    const cancelBtn = el('button', {
      type: 'button',
      class: 'tool-btn',
      text: cancelLabel,
      onclick: () => finish(false),
    });
    const confirmBtn = el('button', {
      type: 'button',
      class: `tool-btn ${destructive ? 'danger-btn' : 'setup-confirm'}`,
      text: confirmLabel,
      onclick: () => finish(true),
    });

    const dialog = el('dialog', {
      class: 'confirm-dialog',
      'aria-labelledby': titleId,
      'aria-describedby': bodyId,
    }, [
      el('h2', { id: titleId, text: title }),
      el('p', { id: bodyId, class: 'confirm-dialog-body', text: body }),
      el('div', { class: 'dialog-actions' }, [cancelBtn, confirmBtn]),
    ]);

    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    dialog.addEventListener('close', () => finish(false));

    document.body.append(dialog);
    dialog.showModal();
    confirmBtn.focus();
  });
}
