import { el, icon } from './dom.js';
import { createMaterialAppearanceControls } from './material-appearance.js';

/** Appearance-only paint settings; body targeting stays with the Materials window. */
export function createAppearanceBrush(close) {
  let look = null;
  let fallbackColor = '#8ea1b5';
  const rgbInputs = [];
  const controls = createMaterialAppearanceControls((patch) => {
    look = { ...look, ...patch, color: patch.color === null ? fallbackColor : patch.color ?? look.color };
    syncInputs();
  }, 'appearance brush');
  function syncInputs() {
    controls.render([look], fallbackColor);
    rgbInputs.forEach((input, index) => {
      input.value = parseInt(look.color.slice(1 + index * 2, 3 + index * 2), 16);
    });
    for (const swatch of swatches.children) swatch.setAttribute('aria-pressed', String(swatch.dataset.color === look.color));
  }
  const rgb = el('div', { class: 'appearance-brush-rgb' }, ['R', 'G', 'B'].map((channel, index) => {
    const input = el('input', {
      type: 'number', class: 'form-control', min: 0, max: 255, step: 1,
      'aria-label': `Brush ${channel}`,
      onchange: () => {
        if (!input.checkValidity() || !Number.isInteger(input.valueAsNumber)) return;
        const hex = input.valueAsNumber.toString(16).padStart(2, '0');
        const start = 1 + index * 2;
        look = { ...look, color: look.color.slice(0, start) + hex + look.color.slice(start + 2) };
        syncInputs();
      },
    });
    rgbInputs.push(input);
    return el('label', { class: 'field-label' }, [channel, input]);
  }));
  const swatches = el('div', { class: 'appearance-brush-swatches', 'aria-label': 'Model colors' });
  const root = el('div', { class: 'appearance-brush-window' }, [
    el('div', { class: 'mat-editor-head' }, [
      el('div', { class: 'mat-editor-title', text: 'Appearance brush' }),
      el('div', { class: 'mat-editor-head-actions' }, [el('button', {
        type: 'button', class: 'tool-btn conn-icon-btn',
        title: 'Stop appearance brush', 'aria-label': 'Close appearance brush', onclick: close,
      }, [icon('x', { size: 14 })])]),
    ]),
    el('div', { class: 'mat-editor-body' }, [
      el('p', { class: 'hint', text: 'Click a body in 3D or a body row to paint it. Click a group row or its target button to paint all its bodies. Escape or the brush button stops painting.' }),
      controls.root, rgb,
      el('div', { class: 'form-label', text: 'Model colors' }), swatches,
    ]),
  ]);
  return {
    root,
    value: () => ({ ...look }),
    render(looks, defaultColor) {
      fallbackColor = defaultColor;
      look ??= { color: defaultColor, finish: null };
      syncInputs();
      const colors = new Set(looks.map((entry) => entry?.color ?? defaultColor));
      swatches.replaceChildren(...[...colors].map((color) => {
        const button = el('button', {
          type: 'button', class: 'appearance-brush-swatch',
          title: color, 'aria-label': `Use color ${color}`, 'aria-pressed': String(color === look.color),
          dataset: { color },
          onclick: () => {
            look = { ...look, color };
            syncInputs();
            for (const swatch of swatches.children) swatch.setAttribute('aria-pressed', String(swatch === button));
          },
        });
        button.style.setProperty('--swatch-color', color);
        return button;
      }));
    },
  };
}
