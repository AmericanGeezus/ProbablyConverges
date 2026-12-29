import { el } from './dom.js';

/** Compact viewport legend picker for choosing existing pinned probe readings. */
export function createProbeFieldPicker() {
  const root = el('div', {
    class: 'probe-field-picker',
    role: 'dialog',
    'aria-label': 'Probe field picker',
    hidden: '',
  });
  document.body.append(root);
  let closeCallback = null;

  function close() {
    if (root.hidden) return;
    root.hidden = true;
    root.replaceChildren();
    document.removeEventListener('pointerdown', onOutsidePointerDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
    closeCallback?.();
    closeCallback = null;
  }

  function onOutsidePointerDown(event) {
    if (!root.contains(event.target)) close();
  }

  function onKeyDown(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  }

  function open({ anchor, targets, onClose = null }) {
    close();
    closeCallback = onClose;
    const header = el('div', { class: 'probe-field-picker-head', text: 'Viewport label fields' });
    const list = el('div', { class: 'probe-field-picker-list' });
    for (const target of targets) {
      const fields = el('div', { class: 'probe-field-picker-fields' });
      for (const field of target.fields) {
        const input = el('input', {
          type: 'checkbox',
          checked: field.included,
          'aria-label': `${field.label} for ${target.label}`,
        });
        input.addEventListener('change', () => {
          const selected = new Set(target.fields.filter((item) => item.included).map((item) => item.id));
          if (input.checked) selected.add(field.id);
          else selected.delete(field.id);
          field.included = input.checked;
          target.onSelect(target.fields.filter((item) => selected.has(item.id)).map((item) => item.id));
        });
        fields.append(el('label', { class: 'probe-field-picker-option' }, [
          input,
          el('span', { text: field.label }),
        ]));
      }
      if (!target.fields.length) fields.append(el('p', { class: 'hint', text: 'No pinned fields' }));
      list.append(el('section', { class: 'probe-field-picker-target' }, [
        el('header', { class: 'probe-field-picker-target-head' }, [
          el('span', { class: 'result-probe-swatch', style: `--probe-color: ${target.color ?? '#f59e0b'};`, 'aria-hidden': 'true' }),
          el('strong', { text: target.label }),
        ]),
        fields,
      ]));
    }
    if (!targets.length) list.append(el('p', { class: 'hint', text: 'No point probes in this view.' }));
    root.replaceChildren(header, list);
    root.hidden = false;
    const rect = root.getBoundingClientRect();
    const x = Math.max(8, Math.min(anchor?.x ?? 0, window.innerWidth - rect.width - 8));
    const y = Math.max(8, Math.min(anchor?.y ?? 0, window.innerHeight - rect.height - 8));
    root.style.left = `${Math.round(x)}px`;
    root.style.top = `${Math.round(y)}px`;
    document.addEventListener('pointerdown', onOutsidePointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
  }

  return { open, close };
}

let activeAddMenu = null;

/** Compact anchored menu for adding a result field from a probe/pair header `+` button. */
export function openProbeAddFieldMenu({ anchorEl, fields, onSelect }) {
  if (activeAddMenu) {
    activeAddMenu.close();
    activeAddMenu = null;
  }
  if (!anchorEl || !Array.isArray(fields) || !fields.length) return;
  const root = el('div', {
    class: 'probe-field-picker probe-add-field-menu',
    role: 'menu',
    'aria-label': 'Add result field',
  }, [
    el('div', { class: 'probe-field-picker-head', text: 'Add field' }),
    el('div', { class: 'probe-add-field-list' }, fields.map((field) => el('button', {
      type: 'button',
      role: 'menuitem',
      class: 'probe-add-field-item',
      onclick: () => {
        close();
        onSelect?.(field.id);
      },
    }, [
      el('span', { text: field.label }),
      field.unit ? el('span', { class: 'compare-metric-unit', text: field.unit }) : null,
    ]))),
  ]);
  document.body.append(root);
  const anchorRect = anchorEl.getBoundingClientRect();
  const rect = root.getBoundingClientRect();
  const left = Math.max(8, Math.min(anchorRect.right - rect.width, window.innerWidth - rect.width - 8));
  const below = anchorRect.bottom + 4;
  const top = below + rect.height <= window.innerHeight - 8
    ? below
    : Math.max(8, anchorRect.top - rect.height - 4);
  root.style.left = `${Math.round(left)}px`;
  root.style.top = `${Math.round(top)}px`;

  function close() {
    root.remove();
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
    if (activeAddMenu?.root === root) activeAddMenu = null;
  }
  function onOutside(event) {
    if (!root.contains(event.target) && !anchorEl.contains(event.target)) close();
  }
  function onKey(event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  }
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  activeAddMenu = { root, close };
}
