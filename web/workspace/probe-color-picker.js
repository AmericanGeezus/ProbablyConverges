import { el } from './dom.js';
import { PROBE_COLORS } from './result-probe-records.js';
import { mappedPaletteStops, paletteCss, palettes } from '../palettes.js';

let activePicker = null;

/**
 * Open a compact color-dot swatch popover anchored to `anchorEl`.
 * Shares the workspace's default probe palette plus a custom color input.
 * When `allowScale` is true (face sweeps), also shows a Color scale section
 * with the workspace's loaded colormaps and an Invert toggle.
 * @param {{
 *   anchorEl: HTMLElement,
 *   currentColor?: string | null,
 *   usedColors?: Iterable<string>,
 *   onSelect: (color: string) => void,
 *   allowScale?: boolean,
 *   currentScale?: string | null,
 *   currentScaleInvert?: boolean,
 *   onSelectScale?: ((scaleId: string | null, invert: boolean) => void) | null,
 * }} opts
 */
export function openProbeColorPicker({
  anchorEl,
  currentColor = null,
  usedColors = [],
  onSelect,
  allowScale = false,
  currentScale = null,
  currentScaleInvert = false,
  onSelectScale = null,
}) {
  closeProbeColorPicker();
  if (!anchorEl || typeof onSelect !== 'function') return;

  const currentNorm = typeof currentColor === 'string' ? currentColor.trim().toLowerCase() : '';
  const activeScaleId = allowScale && typeof currentScale === 'string' && currentScale ? currentScale : null;
  let invert = Boolean(currentScaleInvert);
  const usedSet = new Set();
  for (const c of usedColors ?? []) {
    if (typeof c === 'string' && c.trim()) usedSet.add(c.trim().toLowerCase());
  }

  const root = el('div', {
    class: `probe-color-picker${allowScale ? ' has-scale' : ''}`,
    role: 'dialog',
    'aria-label': allowScale ? 'Choose sweep color or scale' : 'Choose probe color',
  });

  const swatches = el('div', { class: 'probe-color-picker-grid' }, PROBE_COLORS.map((hex) => {
    const norm = hex.toLowerCase();
    const isCurrent = !activeScaleId && norm === currentNorm;
    const inUse = !isCurrent && usedSet.has(norm);
    return el('button', {
      type: 'button',
      class: `probe-color-swatch-opt${isCurrent ? ' is-current' : ''}${inUse ? ' is-used' : ''}`,
      style: `--swatch-color: ${hex};`,
      'aria-label': inUse ? `Select color ${hex} (in use)` : `Select color ${hex}`,
      'aria-pressed': String(isCurrent),
      title: isCurrent ? `${hex} (current)` : inUse ? `${hex} (in use)` : hex,
      onclick: () => {
        onSelect(hex);
        closeProbeColorPicker();
      },
    });
  }));

  const customInput = el('input', {
    type: 'color',
    class: 'probe-color-custom-input',
    value: /^#[0-9a-f]{6}$/i.test(currentNorm) ? currentNorm : PROBE_COLORS[0],
    'aria-label': 'Custom probe color',
  });
  customInput.addEventListener('input', () => onSelect(customInput.value));
  customInput.addEventListener('change', () => {
    onSelect(customInput.value);
    closeProbeColorPicker();
  });

  const customRow = el('label', { class: 'probe-color-custom-row' }, [
    customInput,
    el('span', { text: 'Custom color…' }),
  ]);

  root.append(
    el('div', { class: 'probe-color-picker-head', text: allowScale ? 'Solid color' : 'Probe color' }),
    swatches,
    customRow,
  );

  if (allowScale && typeof onSelectScale === 'function') {
    const paletteDefs = Object.values(palettes);
    if (paletteDefs.length) {
      const scaleButtons = [];
      const updateScaleGradients = () => {
        for (const item of scaleButtons) {
          try {
            const stops = mappedPaletteStops(item.id, { inverted: invert });
            item.bar.style.background = paletteCss(stops);
          } catch {
            // Keep previous background if palette disappears.
          }
        }
      };

      const invertBtn = el('button', {
        type: 'button',
        class: `probe-scale-invert-btn${invert ? ' is-active' : ''}`,
        'aria-pressed': String(invert),
        title: 'Invert scale direction (low ↔ high)',
        text: 'Invert',
        onclick: () => {
          invert = !invert;
          invertBtn.classList.toggle('is-active', invert);
          invertBtn.setAttribute('aria-pressed', String(invert));
          updateScaleGradients();
          if (activeScaleId) onSelectScale(activeScaleId, invert);
        },
      });

      const scaleHead = el('div', { class: 'probe-color-scale-head' }, [
        el('span', { class: 'probe-color-picker-head', text: 'Color scale' }),
        invertBtn,
      ]);

      const scaleList = el('div', { class: 'probe-color-scale-list' }, paletteDefs.map((def) => {
        const isCurrent = activeScaleId === def.id;
        const bar = el('span', { class: 'probe-color-scale-bar', 'aria-hidden': 'true' });
        scaleButtons.push({ id: def.id, bar });
        return el('button', {
          type: 'button',
          class: `probe-color-scale-opt${isCurrent ? ' is-current' : ''}`,
          'aria-pressed': String(isCurrent),
          title: `Color comb teeth and dots with ${def.name} scale`,
          onclick: () => {
            onSelectScale(def.id, invert);
            closeProbeColorPicker();
          },
        }, [
          bar,
          el('span', { class: 'probe-color-scale-name', text: def.name }),
        ]);
      }));
      updateScaleGradients();

      root.append(scaleHead, scaleList);
    }
  }
  document.body.append(root);

  const anchorRect = anchorEl.getBoundingClientRect();
  const popRect = root.getBoundingClientRect();
  const left = Math.max(8, Math.min(anchorRect.left, window.innerWidth - popRect.width - 8));
  const belowTop = anchorRect.bottom + 6;
  const top = belowTop + popRect.height <= window.innerHeight - 8
    ? belowTop
    : Math.max(8, anchorRect.top - popRect.height - 6);
  root.style.left = `${Math.round(left)}px`;
  root.style.top = `${Math.round(top)}px`;

  const onOutsidePointerDown = (event) => {
    if (!root.contains(event.target) && !anchorEl.contains(event.target)) closeProbeColorPicker();
  };
  const onKeyDown = (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    closeProbeColorPicker();
  };
  document.addEventListener('pointerdown', onOutsidePointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  activePicker = {
    close() {
      root.remove();
      document.removeEventListener('pointerdown', onOutsidePointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    },
  };
}

export function closeProbeColorPicker() {
  if (!activePicker) return;
  activePicker.close();
  activePicker = null;
}
