import { APPEARANCE_DEFAULTS } from '../viewer/appearance-settings.js';
import { createOverlayLegend } from './panels.js';
import { el } from './dom.js';

/**
 * Attach saved load/reaction arrows and print-direction (layer) frames to a
 * diagnostic modal's viewer, with a clickable corner legend to toggle each
 * guide's visibility independently of the main viewport's preferences.
 * @param {HTMLElement} viewport
 * @param {Object} viewer
 * @param {{forceVectors?: Object|null, layerFrames?: Array|null}|null} guides
 * @param {{printDirections?: boolean}} options
 */
export function attachDiagnosticGuides(viewport, viewer, guides = null, { printDirections = true } = {}) {
  let root = viewport.querySelector('.diag-overlay-legend');
  if (!root) {
    root = el('div', { class: 'overlay-legend diag-overlay-legend', hidden: '' });
    viewport.append(root);
  }
  const prefs = {
    ...APPEARANCE_DEFAULTS,
    setup_items: true,
    loads: true,
    load_arrows: true,
    reaction_arrows: true,
    setup_load_arrow: true,
    layers: printDirections,
  };
  const renderLegend = createOverlayLegend(root, (key) => {
    prefs[key] = !prefs[key];
    viewer.setAppearance({ [key]: prefs[key] });
    renderLegend(viewer.overlayLegend(prefs));
  });
  viewer.setForceVectors(guides?.forceVectors ?? null);
  viewer.setLayerFrames(printDirections ? guides?.layerFrames ?? [] : []);
  viewer.setAppearance({
    setup_items: true,
    loads: true,
    load_arrows: prefs.load_arrows,
    reaction_arrows: prefs.reaction_arrows,
    setup_load_arrow: prefs.setup_load_arrow,
    layers: prefs.layers,
  });
  renderLegend(viewer.overlayLegend(prefs));
  return () => {
    root.hidden = true;
    root.replaceChildren();
  };
}
