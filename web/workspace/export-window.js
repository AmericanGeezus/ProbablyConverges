// Visual Exporter — Sheet Composer modal styled around ProbablyConverges'
// dense matrix & layer-window patterns. Supports direct drag-to-reposition
// of annotation/probe labels right on the live preview canvas, discrete
// per-element × per-view visibility toggles, and PNG save/clipboard delivery.

import {
  RESOLUTION_PRESETS,
  BACKGROUND_PRESETS,
  VIEW_PRESETS,
  COMPARE_LAYOUTS,
  resolveExportDimensions,
  canvasToPngBlob,
  downloadPngBlob,
  copyPngBlobToClipboard,
  sanitizeExportFilename,
} from './export-compositor.js';
import { el, icon } from './dom.js';

const PREFS_KEY = 'pc-export-prefs';
const PREVIEW_DEBOUNCE_MS = 75;
const COPY_FLASH_MS = 1400;

const DIM_LIMITS = {
  width: { min: 320, max: 7680 },
  height: { min: 240, max: 4320 },
};

const DEFAULT_PREFS = {
  resolution: '1080p',
  customWidth: 1920,
  customHeight: 1080,
  background: 'dark',
  viewPreset: 'current',
  compareLayout: 'horizontal',
  autoFrame: false,
  padding: 12,
  showAnnotations: true,
  showProbes: true,
  showLoadArrows: true,
  showReactionArrows: true,
  showMarkers: true,
  showAxes: true,
  showGrid: false,
  showOutlines: true,
  showMesh: false,
  showModel: true,
  showSetupOutlines: false,
  showRigidWalls: true,
  showLayerFrames: false,
  showConnectionOverlay: false,
  showReferenceGuides: false,
  showLegend: true,
  showOverlayLegend: true,
  showTitle: true,
  showMaterial: true,
  showRunInfo: true,
  showDeformation: true,
  perViewHidden: {},
  perViewZoom: {},
  margins: { top: 0, right: 0, bottom: 0, left: 0 },
  labelOffsets: {},
  leaderModes: {},
  axesOverrides: {},
  paneNames: {},
  layerColors: {},
  layerScales: {},
  scalePos: null,
  overlayLegendPos: null,
  blockPositions: {},
  hiddenBlocks: [],
  blockAligns: {},
  customNotes: [],
};

const OVERLAY_FIELDS = [
  { key: 'showAnnotations', label: 'Annotations', flag: 'hasAnnotations' },
  { key: 'showProbes', label: 'Probes', flag: 'hasProbes' },
  { key: 'showLoadArrows', label: 'Load arrow', flag: 'hasLoadArrows' },
  { key: 'showReactionArrows', label: 'Reaction', flag: 'hasReactionArrows' },
  { key: 'showMarkers', label: 'Peaks', flag: 'hasMarkers' },
  { key: 'showAxes', label: 'Axes', flag: null },
  { key: 'showGrid', label: 'Grid', flag: null },
  { key: 'showOutlines', label: 'Outlines', flag: null },
  { key: 'showMesh', label: 'Calc mesh', flag: null },
  { key: 'showModel', label: 'Model', flag: null },
  { key: 'showSetupOutlines', label: 'Setup edges', flag: 'hasSetupOutlines' },
  { key: 'showRigidWalls', label: 'Stops', flag: 'hasRigidWalls' },
  { key: 'showLayerFrames', label: 'Print dir.', flag: 'hasLayerFrames' },
  { key: 'showConnectionOverlay', label: 'Connections', flag: 'hasConnections' },
  { key: 'showReferenceGuides', label: 'Ref guides', flag: 'hasReferenceGuides' },
];

const INFO_FIELDS = [
  { key: 'showLegend', label: 'Scale', flag: 'hasLegend' },
  { key: 'showOverlayLegend', label: 'Legend', flag: null },
  { key: 'showTitle', label: 'Title', flag: null },
];

function loadPrefs() {
  const prefs = { ...DEFAULT_PREFS };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null');
    if (saved && typeof saved === 'object') {
      for (const key of Object.keys(DEFAULT_PREFS)) {
        if (key === 'perViewHidden' || key === 'perViewZoom' || key === 'labelOffsets' || key === 'leaderModes' || key === 'axesOverrides' || key === 'paneNames' || key === 'layerColors' || key === 'layerScales' || key === 'scalePos' || key === 'overlayLegendPos' || key === 'blockPositions' || key === 'hiddenBlocks' || key === 'blockAligns' || key === 'customNotes') continue;
        if (saved[key] !== undefined) prefs[key] = saved[key];
      }
    }
  } catch {
    // Corrupt or unavailable storage: defaults are fine.
  }
  prefs.perViewHidden = {};
  prefs.perViewZoom = {};
  prefs.labelOffsets = {};
  prefs.leaderModes = {};
  prefs.axesOverrides = {};
  prefs.paneNames = {};
  prefs.layerColors = {};
  prefs.layerScales = {};
  prefs.scalePos = null;
  prefs.overlayLegendPos = null;
  prefs.blockPositions = {};
  prefs.hiddenBlocks = [];
  prefs.blockAligns = {};
  prefs.customNotes = [];
  return prefs;
}

function savePrefs(prefs) {
  try {
    const {
      customTitle: _t,
      customSubtitle: _st,
      perViewHidden: _h,
      perViewZoom: _z,
      labelOffsets: _o,
      leaderModes: _lm,
      axesOverrides: _ao,
      paneNames: _pn,
      layerColors: _lc,
      layerScales: _ls,
      scalePos: _s,
      overlayLegendPos: _ol,
      blockPositions: _b,
      hiddenBlocks: _hb,
      blockAligns: _ba,
      customNotes: _cn,
      ...persisted
    } = prefs;
    localStorage.setItem(PREFS_KEY, JSON.stringify(persisted));
  } catch {
    // Storage may be unavailable (private mode).
  }
}

function presetList(presets, fallbackIds = []) {
  const source = Array.isArray(presets) && presets.length ? presets : fallbackIds;
  return source.map((preset) => ({
    id: String(preset.id ?? preset),
    label: String(preset.label ?? preset.id ?? preset),
  }));
}

function shortViewLabel(label, id) {
  if (id === 'current') return 'Live';
  if (id === 'iso') return 'Iso';
  if (id === 'triOrtho') return 'Tri';
  if (id === 'ortho4') return 'Ortho 4';
  if (id === 'sixView') return '6-View';
  return label;
}

function shortColLabel(label, idx) {
  if (!label) return `${idx + 1}`;
  if (/front/i.test(label)) return 'F';
  if (/rear/i.test(label)) return 'Rr';
  if (/right/i.test(label)) return 'R';
  if (/left/i.test(label)) return 'L';
  if (/top/i.test(label)) return 'T';
  if (/bot/i.test(label)) return 'B';
  if (/iso/i.test(label)) return 'Iso';
  return label.slice(0, 3);
}

function clampDimension(value, limits) {
  if (!Number.isFinite(value)) return limits.min;
  return Math.min(limits.max, Math.max(limits.min, Math.round(value)));
}

export function createExportWindow({
  renderPreview,
  renderExport,
  onSaveTemplates,
  onToast,
  onFieldChange,
  onPaletteChange,
  onScaleModeChange,
  onClose,
} = {}) {
  const prefs = loadPrefs();
  prefs.customTitle = '';
  prefs.customSubtitle = '';
  let context = {
    mode: 'results',
    viewportSize: { width: 1280, height: 720 },
    fields: [],
    activeFieldId: '',
    palettes: [],
    activePaletteId: '',
    scaleMode: 'global',
    hasPerBodyScale: false,
    hasAnnotations: false,
    hasProbes: false,
    hasLoadArrows: false,
    hasReactionArrows: false,
    hasMarkers: false,
    hasMaterial: false,
    hasSetupOutlines: false,
    hasRigidWalls: false,
    hasLayerFrames: false,
    hasConnections: false,
    hasReferenceGuides: false,
    hasRunInfo: true,
    hasLegend: true,
    annotations: [],
    probes: [],
  };

  let previewTimer = 0;
  let previewToken = 0;
  let exportBusy = false;
  let copyFlashTimer = 0;
  let activeCanvas = null;
  let dragState = null;

  const chipRegistry = new Map();
  const toggleRegistry = new Map();
  const dimInputs = {};

  // ---------- compact top toolbar ----------

  const titleInput = el('input', {
    type: 'text',
    class: 'export-bar-title',
    placeholder: 'Export title…',
    'aria-label': 'Export title',
  });
  titleInput.addEventListener('input', () => {
    prefs.customTitle = titleInput.value;
    schedulePreview();
  });

  const subtitleInput = el('input', {
    type: 'text',
    class: 'export-bar-subtitle',
    placeholder: 'Subtitle (optional)…',
    'aria-label': 'Export subtitle',
  });
  subtitleInput.addEventListener('input', () => {
    prefs.customSubtitle = subtitleInput.value;
    schedulePreview();
  });

  function compactStrip(key, items, ariaLabel, extraClass = '') {
    const row = el('div', { class: `export-strip ${extraClass}`.trim(), role: 'group', 'aria-label': ariaLabel });
    const btns = new Map();
    for (const item of items) {
      const btn = el('button', {
        type: 'button',
        class: 'export-strip-btn',
        text: item.display ?? item.label,
        title: item.title ?? item.label,
        onclick: () => {
          if (prefs[key] === item.id) return;
          prefs[key] = item.id;
          savePrefs(prefs);
          sync();
          schedulePreview();
        },
      });
      btns.set(item.id, btn);
      row.append(btn);
    }
    chipRegistry.set(key, btns);
    return row;
  }

  const viewStrip = compactStrip(
    'viewPreset',
    presetList(VIEW_PRESETS).map((p) => ({ ...p, display: shortViewLabel(p.label, p.id), title: p.label })),
    'Views',
  );

  const bgStrip = compactStrip(
    'background',
    presetList(BACKGROUND_PRESETS).map((b) => ({
      ...b,
      display: b.id === 'transparent' ? 'α' : b.label,
      title: b.label,
    })),
    'Background',
  );

  const resStrip = compactStrip(
    'resolution',
    presetList(RESOLUTION_PRESETS).map((r) => ({
      ...r,
      display: r.id === 'viewport' ? 'View' : r.label,
      title: r.label,
    })),
    'Resolution',
  );

  const copyButton = el('button', {
    class: 'tool-btn icon-btn export-action-icon',
    type: 'button',
    title: 'Copy PNG to clipboard',
    'aria-label': 'Copy PNG to clipboard',
  }, [icon('copy-plus', { size: 15 })]);
  const saveButton = el('button', {
    class: 'tool-btn icon-btn export-primary-btn export-action-icon',
    type: 'button',
    title: 'Save PNG file',
    'aria-label': 'Save PNG file',
  }, [icon('save', { size: 15 })]);

  const closeButton = el('button', {
    class: 'tool-btn icon-btn export-close-btn',
    type: 'button',
    'aria-label': 'Close export dialog',
    title: 'Close (Esc)',
    onclick: () => { if (dialog.open) dialog.close(); },
  }, [icon('x', { size: 15 })]);

  // ---------- study export templates (dropdown + save/update + delete) ----------
  let templates = [];
  let activeTemplateId = null;

  const templateSelect = el('select', {
    class: 'export-template-select',
    'aria-label': 'Export templates',
    title: 'Apply a saved study export template',
  });
  const saveTemplateBtn = el('button', {
    type: 'button',
    class: 'tool-btn icon-btn export-action-icon',
    title: 'Save current export settings as a study template',
    'aria-label': 'Save export template',
  }, [icon('plus', { size: 14 })]);
  const updateTemplateBtn = el('button', {
    type: 'button',
    class: 'tool-btn icon-btn export-action-icon',
    title: 'Update active template with current settings',
    'aria-label': 'Update active template',
    hidden: true,
  }, [icon('check', { size: 14 })]);
  const deleteTemplateBtn = el('button', {
    type: 'button',
    class: 'tool-btn icon-btn export-action-icon',
    title: 'Delete active template',
    'aria-label': 'Delete active template',
    hidden: true,
  }, [icon('trash-2', { size: 13 })]);

  function snapshotTemplateSettings() {
    const clone = (val) => {
      try { return structuredClone(val); } catch { return JSON.parse(JSON.stringify(val ?? null)); }
    };
    return clone({
      resolution: prefs.resolution,
      customWidth: prefs.customWidth,
      customHeight: prefs.customHeight,
      background: prefs.background,
      viewPreset: prefs.viewPreset,
      compareLayout: prefs.compareLayout,
      autoFrame: prefs.autoFrame,
      padding: prefs.padding,
      margins: prefs.margins,
      showModel: prefs.showModel,
      showAnnotations: prefs.showAnnotations,
      showProbes: prefs.showProbes,
      showLoadArrows: prefs.showLoadArrows,
      showReactionArrows: prefs.showReactionArrows,
      showMarkers: prefs.showMarkers,
      showAxes: prefs.showAxes,
      showGrid: prefs.showGrid,
      showOutlines: prefs.showOutlines,
      showMesh: prefs.showMesh,
      showSetupOutlines: prefs.showSetupOutlines,
      showRigidWalls: prefs.showRigidWalls,
      showLayerFrames: prefs.showLayerFrames,
      showConnectionOverlay: prefs.showConnectionOverlay,
      showReferenceGuides: prefs.showReferenceGuides,
      showLegend: prefs.showLegend,
      showOverlayLegend: prefs.showOverlayLegend,
      showTitle: prefs.showTitle,
      showMaterial: prefs.showMaterial,
      showRunInfo: prefs.showRunInfo,
      perViewHidden: prefs.perViewHidden,
      perViewZoom: prefs.perViewZoom,
      labelOffsets: prefs.labelOffsets,
      leaderModes: prefs.leaderModes,
      axesOverrides: prefs.axesOverrides,
      paneNames: prefs.paneNames,
      layerColors: prefs.layerColors,
      layerScales: prefs.layerScales,
      scalePos: prefs.scalePos,
      overlayLegendPos: prefs.overlayLegendPos,
      blockPositions: prefs.blockPositions,
      hiddenBlocks: prefs.hiddenBlocks,
      blockAligns: prefs.blockAligns,
      customNotes: prefs.customNotes,
      customTitle: prefs.customTitle,
      customSubtitle: prefs.customSubtitle,
    });
  }

  function applyTemplateSettings(settings) {
    if (!settings || typeof settings !== 'object') return;
    const clone = (val) => {
      try { return structuredClone(val); } catch { return JSON.parse(JSON.stringify(val ?? null)); }
    };
    for (const [key, val] of Object.entries(settings)) {
      if (val === undefined) continue;
      if (key === 'margins' && val && typeof val === 'object') {
        prefs.margins = {
          top: Number(val.top) || 0,
          right: Number(val.right) || 0,
          bottom: Number(val.bottom) || 0,
          left: Number(val.left) || 0,
        };
      } else if (key in prefs) {
        prefs[key] = clone(val);
      }
    }
    titleInput.value = prefs.customTitle ?? '';
    subtitleInput.value = prefs.customSubtitle ?? '';
    if (dimInputs.width) dimInputs.width.value = String(prefs.customWidth);
    if (dimInputs.height) dimInputs.height.value = String(prefs.customHeight);
  }

  function renderTemplateControls() {
    const options = [
      el('option', { value: '', text: templates.length ? 'Templates…' : 'No templates' }),
      ...templates.map((t) => el('option', { value: t.id, text: t.name })),
    ];
    templateSelect.replaceChildren(...options);
    templateSelect.value = activeTemplateId && templates.some((t) => t.id === activeTemplateId) ? activeTemplateId : '';
    const hasActive = Boolean(templateSelect.value);
    updateTemplateBtn.hidden = !hasActive;
    deleteTemplateBtn.hidden = !hasActive;
  }

  async function persistTemplates(nextTemplates, nextActiveId, message = null) {
    templates = nextTemplates;
    activeTemplateId = nextActiveId;
    renderTemplateControls();
    if (typeof onSaveTemplates === 'function') {
      try {
        await onSaveTemplates(templates, activeTemplateId);
        if (message) onToast?.(message, 'success');
      } catch (err) {
        onToast?.(`Could not save template: ${err?.message ?? err}`, 'error');
      }
    }
  }

  templateSelect.addEventListener('change', () => {
    const chosenId = templateSelect.value || null;
    if (!chosenId) {
      void persistTemplates(templates, null);
      return;
    }
    const tpl = templates.find((t) => t.id === chosenId);
    if (!tpl) return;
    applyTemplateSettings(tpl.settings);
    sync();
    void persistTemplates(templates, chosenId, `Applied template “${tpl.name}”`);
    schedulePreview();
  });

  saveTemplateBtn.addEventListener('click', () => {
    const defaultName = prefs.customTitle?.trim() || `${context.mode === 'compare' ? 'Compare' : 'Results'} sheet`;
    const name = globalThis.prompt?.('Save export template as:', defaultName)?.trim();
    if (!name) return;
    const existing = templates.find((t) => t.name.toLowerCase() === name.toLowerCase());
    const id = existing?.id || `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const record = {
      id,
      name,
      mode: context.mode === 'compare' ? 'compare' : 'results',
      settings: snapshotTemplateSettings(),
      updated: new Date().toISOString(),
    };
    const next = existing
      ? templates.map((t) => (t.id === existing.id ? record : t))
      : [...templates, record];
    void persistTemplates(next, id, existing ? `Updated template “${name}”` : `Saved template “${name}”`);
  });

  updateTemplateBtn.addEventListener('click', () => {
    const cur = templates.find((t) => t.id === activeTemplateId);
    if (!cur) return;
    const updated = {
      ...cur,
      mode: context.mode === 'compare' ? 'compare' : 'results',
      settings: snapshotTemplateSettings(),
      updated: new Date().toISOString(),
    };
    const next = templates.map((t) => (t.id === cur.id ? updated : t));
    void persistTemplates(next, cur.id, `Updated template “${cur.name}”`);
  });

  deleteTemplateBtn.addEventListener('click', () => {
    const cur = templates.find((t) => t.id === activeTemplateId);
    if (!cur) return;
    const next = templates.filter((t) => t.id !== cur.id);
    void persistTemplates(next, null, `Deleted template “${cur.name}”`);
  });

  const templateGroup = el('div', { class: 'export-template-bar' }, [
    templateSelect,
    saveTemplateBtn,
    updateTemplateBtn,
    deleteTemplateBtn,
  ]);

  const head = el('header', { class: 'export-head export-composer-head' }, [
    el('div', { class: 'export-head-left export-head-titles' }, [
      titleInput,
      subtitleInput,
    ]),
    el('div', { class: 'export-head-tools' }, [
      templateGroup,
      el('span', { class: 'export-sep' }),
      viewStrip,
      el('span', { class: 'export-sep' }),
      el('div', { class: 'export-head-actions' }, [copyButton, saveButton]),
      el('span', { class: 'export-head-gap' }),
      closeButton,
    ]),
  ]);

  // ---------- preview stage with direct label dragging ----------

  const previewFrame = el('div', { class: 'export-preview-frame' });
  const stage = el('section', { class: 'export-stage' }, [
    el('div', { class: 'export-stage-inner' }, [previewFrame]),
  ]);

  function canvasCoordsFromEvent(event) {
    if (!activeCanvas) return null;
    const rect = dragState?.canvasRect ?? activeCanvas.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return null;
    return {
      x: ((event.clientX - rect.left) / rect.width) * activeCanvas.width,
      y: ((event.clientY - rect.top) / rect.height) * activeCanvas.height,
    };
  }

  function findHitBox(pt) {
    const boxes = activeCanvas?._exportHitBoxes;
    if (!Array.isArray(boxes) || !pt) return null;
    for (let i = boxes.length - 1; i >= 0; i -= 1) {
      const b = boxes[i];
      if (pt.x >= b.x - 4 && pt.x <= b.x + b.w + 4 && pt.y >= b.y - 4 && pt.y <= b.y + b.h + 4) {
        return b;
      }
    }
    return null;
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (!(lenSq > 1e-6)) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function findLeaderHit(pt) {
    const leaders = activeCanvas?._exportLeaderHits;
    if (!Array.isArray(leaders) || !pt) return null;
    let best = null;
    let bestDist = 7;
    for (let i = leaders.length - 1; i >= 0; i -= 1) {
      const l = leaders[i];
      const pts = l?.points;
      if (!Array.isArray(pts) || pts.length < 2) continue;
      for (let j = 1; j < pts.length; j += 1) {
        const d = distToSegment(pt.x, pt.y, pts[j - 1].x, pts[j - 1].y, pts[j].x, pts[j].y);
        if (d < bestDist) {
          bestDist = d;
          best = l;
        }
      }
    }
    return best;
  }

  function hasAnyManualOffsets() {
    if (prefs.margins && Object.values(prefs.margins).some((v) => Number(v) > 0)) return true;
    if (prefs.scalePos || prefs.overlayLegendPos) return true;
    if (prefs.blockPositions && Object.keys(prefs.blockPositions).length > 0) return true;
    if (prefs.blockAligns && Object.keys(prefs.blockAligns).length > 0) return true;
    if (prefs.layerColors && Object.keys(prefs.layerColors).length > 0) return true;
    if (prefs.layerScales && Object.values(prefs.layerScales).some((v) => Math.abs((Number(v) || 1) - 1) > 0.01)) return true;
    const zMap = prefs.perViewZoom?.[prefs.viewPreset];
    if (zMap && Object.values(zMap).some((v) => Math.abs((Number(v) || 1) - 1) > 0.01)) return true;
    const presetAxes = prefs.axesOverrides?.[prefs.viewPreset];
    if (presetAxes && Object.keys(presetAxes).length > 0) return true;
    const presetLeaders = prefs.leaderModes?.[prefs.viewPreset];
    if (presetLeaders && Object.values(presetLeaders).some((m) => m && Object.keys(m).length > 0)) return true;
    if (prefs.paneNames && Object.keys(prefs.paneNames).length > 0) return true;
    const presetMap = prefs.labelOffsets?.[prefs.viewPreset];
    if (!presetMap) return false;
    return Object.values(presetMap).some((viewMap) => viewMap && Object.keys(viewMap).length > 0);
  }

  let dragRaf = 0;
  function scheduleDragRender() {
    if (dragRaf) return;
    dragRaf = requestAnimationFrame(() => {
      dragRaf = 0;
      void renderPreviewNow();
    });
  }

  previewFrame.addEventListener('pointermove', (event) => {
    if (dragState) {
      const pt = canvasCoordsFromEvent(event);
      if (!pt) return;
      if (dragState.isScale) {
        const x = (pt.x - dragState.startX + dragState.origCenterX - dragState.ax) / dragState.cellW;
        const y = (pt.y - dragState.startY + dragState.origCenterY - dragState.ay) / dragState.cellH;
        prefs.scalePos = {
          x: Math.max(0.02, Math.min(0.98, x)),
          y: Math.max(0.02, Math.min(0.98, y)),
        };
      } else if (dragState.isOverlayLegend) {
        const x = (pt.x - dragState.startX + dragState.origCenterX - dragState.ax) / dragState.cellW;
        const y = (pt.y - dragState.startY + dragState.origCenterY - dragState.ay) / dragState.cellH;
        prefs.overlayLegendPos = {
          x: Math.max(0.02, Math.min(0.98, x)),
          y: Math.max(0.02, Math.min(0.98, y)),
        };
      } else if (dragState.isBlock) {
        const x = (pt.x - dragState.startX + dragState.origCenterX - dragState.ax) / dragState.cellW;
        const y = (pt.y - dragState.startY + dragState.origCenterY - dragState.ay) / dragState.cellH;
        if (!prefs.blockPositions || typeof prefs.blockPositions !== 'object') prefs.blockPositions = {};
        prefs.blockPositions[dragState.id] = {
          x: Math.max(0.02, Math.min(0.98, x)),
          y: Math.max(0.02, Math.min(0.98, y)),
        };
      } else {
        const dx = (pt.x - dragState.startX + dragState.origCenterX - dragState.ax) / dragState.cellW;
        const dy = (pt.y - dragState.startY + dragState.origCenterY - dragState.ay) / dragState.cellH;
        const pk = `${dragState.paneIdx}:${dragState.viewIdx}`;
        if (!prefs.labelOffsets[prefs.viewPreset]) prefs.labelOffsets[prefs.viewPreset] = {};
        if (!prefs.labelOffsets[prefs.viewPreset][pk]) {
          prefs.labelOffsets[prefs.viewPreset][pk] = {};
        }
        prefs.labelOffsets[prefs.viewPreset][pk][dragState.id] = { dx, dy };
      }
      scheduleDragRender();
      return;
    }
    const pt = canvasCoordsFromEvent(event);
    const hit = findHitBox(pt);
    const leaderHit = hit ? null : findLeaderHit(pt);
    previewFrame.style.cursor = hit ? (hit.isAxes ? 'pointer' : 'grab') : (leaderHit ? 'pointer' : 'default');
  });

  previewFrame.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const pt = canvasCoordsFromEvent(event);
    const hit = findHitBox(pt);
    if (!hit || hit.isAxes) return;
    event.preventDefault();
    dragState = {
      id: hit.id,
      isScale: Boolean(hit.isScale),
      isOverlayLegend: Boolean(hit.isOverlayLegend),
      isBlock: Boolean(hit.isBlock),
      paneIdx: Number(hit.paneIdx) || 0,
      viewIdx: hit.viewIdx,
      startX: pt.x,
      startY: pt.y,
      origCenterX: hit.x + hit.w / 2,
      origCenterY: hit.y + hit.h / 2,
      ax: hit.ax,
      ay: hit.ay,
      cellW: hit.cellW,
      cellH: hit.cellH,
      stageBox: measureStageBox(),
      canvasRect: activeCanvas?.getBoundingClientRect() ?? null,
    };
    previewFrame.setPointerCapture?.(event.pointerId);
    previewFrame.style.cursor = 'grabbing';
  });

  const endDrag = (event) => {
    if (!dragState) return;
    dragState = null;
    previewFrame.releasePointerCapture?.(event.pointerId);
    previewFrame.style.cursor = 'default';
    syncResetButton();
    schedulePreview();
  };
  previewFrame.addEventListener('pointerup', endDrag);
  previewFrame.addEventListener('pointercancel', endDrag);

  previewFrame.addEventListener('contextmenu', (event) => {
    const pt = canvasCoordsFromEvent(event);
    const hit = findHitBox(pt);
    if (!hit) {
      const leaderHit = findLeaderHit(pt);
      if (!leaderHit) return;
      event.preventDefault();
      const modes = ['vh', 'hv', 'direct'];
      if (!prefs.leaderModes || typeof prefs.leaderModes !== 'object') prefs.leaderModes = {};
      if (!prefs.leaderModes[prefs.viewPreset]) prefs.leaderModes[prefs.viewPreset] = {};
      const pk = `${Number(leaderHit.paneIdx) || 0}:${leaderHit.viewIdx}`;
      if (!prefs.leaderModes[prefs.viewPreset][pk]) prefs.leaderModes[prefs.viewPreset][pk] = {};
      const cur = prefs.leaderModes[prefs.viewPreset][pk][leaderHit.id] || leaderHit.mode || 'vh';
      const next = modes[(modes.indexOf(cur) + 1) % modes.length];
      if (next === 'vh') delete prefs.leaderModes[prefs.viewPreset][pk][leaderHit.id];
      else prefs.leaderModes[prefs.viewPreset][pk][leaderHit.id] = next;
      syncResetButton();
      schedulePreview();
      return;
    }
    event.preventDefault();
    if (!prefs.blockAligns || typeof prefs.blockAligns !== 'object') prefs.blockAligns = {};
    const order = ['left', 'center', 'right'];
    if (hit.isAxes) {
      if (!prefs.axesOverrides || typeof prefs.axesOverrides !== 'object') prefs.axesOverrides = {};
      if (!prefs.axesOverrides[prefs.viewPreset]) prefs.axesOverrides[prefs.viewPreset] = {};
      const pk = `${Number(hit.paneIdx) || 0}:${hit.viewIdx}`;
      prefs.axesOverrides[prefs.viewPreset][pk] = !hit.isPrimary;
      syncResetButton();
    } else if (hit.isScale) {
      const scaleOrder = ['left', 'center', 'right', 'inline'];
      const cur = prefs.blockAligns['__scale__'] || 'left';
      prefs.blockAligns['__scale__'] = scaleOrder[(scaleOrder.indexOf(cur) + 1) % scaleOrder.length];
    } else if (hit.isOverlayLegend) {
      const cur = prefs.blockAligns['__overlay_legend__'] || 'left';
      prefs.blockAligns['__overlay_legend__'] = cur === 'right' ? 'left' : 'right';
    } else if (hit.isBlock) {
      const blockOrder = ['left', 'center', 'right', 'inline'];
      const cur = blockAlign(hit.id, hit.id.startsWith('note:') ? 'left' : 'right');
      prefs.blockAligns[hit.id] = blockOrder[(blockOrder.indexOf(cur) + 1) % blockOrder.length];
      renderBlocksList();
    } else {
      const cur = prefs.blockAligns[`label:${hit.id}`] || 'left';
      prefs.blockAligns[`label:${hit.id}`] = order[(order.indexOf(cur) + 1) % order.length];
    }
    schedulePreview();
  });

  previewFrame.addEventListener('dblclick', (event) => {
    const pt = canvasCoordsFromEvent(event);
    const hit = findHitBox(pt);
    if (!hit) {
      const leaderHit = findLeaderHit(pt);
      if (!leaderHit) return;
      const pk = `${Number(leaderHit.paneIdx) || 0}:${leaderHit.viewIdx}`;
      const viewMap = prefs.leaderModes?.[prefs.viewPreset]?.[pk];
      if (viewMap && leaderHit.id in viewMap) {
        delete viewMap[leaderHit.id];
        syncResetButton();
        schedulePreview();
      }
      return;
    }
    if (hit.isAxes) {
      const presetAxes = prefs.axesOverrides?.[prefs.viewPreset];
      const pk = `${Number(hit.paneIdx) || 0}:${hit.viewIdx}`;
      if (presetAxes && pk in presetAxes) {
        delete presetAxes[pk];
        syncResetButton();
        schedulePreview();
      }
      return;
    }
    if (hit.isScale) {
      prefs.margins = { top: 0, right: 0, bottom: 0, left: 0 };
      prefs.scalePos = null;
      syncResetButton();
      schedulePreview();
      return;
    }
    if (hit.isOverlayLegend) {
      prefs.overlayLegendPos = null;
      syncResetButton();
      schedulePreview();
      return;
    }
    if (hit.isBlock) {
      if (prefs.blockPositions && hit.id in prefs.blockPositions) delete prefs.blockPositions[hit.id];
      syncResetButton();
      schedulePreview();
      return;
    }
    const pk = `${Number(hit.paneIdx) || 0}:${hit.viewIdx}`;
    const viewMap = prefs.labelOffsets?.[prefs.viewPreset]?.[pk];
    if (viewMap && hit.id in viewMap) {
      delete viewMap[hit.id];
      syncResetButton();
      schedulePreview();
    }
  });

  // ---------- right inspector (dense matrix language) ----------

  const resetPositionsBtn = el('button', {
    type: 'button',
    class: 'export-inline-link is-hidden',
    text: 'Reset pos.',
    title: 'Reset dragged labels, scale position, overlay legend, sheet blocks, block alignments, and per-view zooms for this preset',
    onclick: () => {
      delete prefs.labelOffsets[prefs.viewPreset];
      delete prefs.leaderModes[prefs.viewPreset];
      delete prefs.axesOverrides[prefs.viewPreset];
      delete prefs.perViewZoom[prefs.viewPreset];
      prefs.paneNames = {};
      prefs.layerColors = {};
      prefs.layerScales = {};
      prefs.margins = { top: 0, right: 0, bottom: 0, left: 0 };
      prefs.scalePos = null;
      prefs.overlayLegendPos = null;
      prefs.blockPositions = {};
      prefs.blockAligns = {};
      renderMatrix();
      renderBlocksList();
      syncResetButton();
      schedulePreview();
    },
  });

  function syncResetButton() {
    const active = hasAnyManualOffsets();
    resetPositionsBtn.classList.toggle('is-hidden', !active);
    resetPositionsBtn.disabled = !active;
  }

  // Custom dimensions (shown only when resolution === 'custom')
  dimInputs.width = el('input', {
    type: 'number',
    class: 'form-control export-dim-input',
    min: String(DIM_LIMITS.width.min),
    max: String(DIM_LIMITS.width.max),
    step: '1',
    value: String(prefs.customWidth),
    'aria-label': 'Custom width in pixels',
  });
  dimInputs.height = el('input', {
    type: 'number',
    class: 'form-control export-dim-input',
    min: String(DIM_LIMITS.height.min),
    max: String(DIM_LIMITS.height.max),
    step: '1',
    value: String(prefs.customHeight),
    'aria-label': 'Custom height in pixels',
  });
  const applyDim = (key, input, limits) => {
    prefs[key] = clampDimension(Number(input.value), limits);
    input.value = String(prefs[key]);
    savePrefs(prefs);
    sync();
    schedulePreview();
  };
  dimInputs.width.addEventListener('change', () => applyDim('customWidth', dimInputs.width, DIM_LIMITS.width));
  dimInputs.height.addEventListener('change', () => applyDim('customHeight', dimInputs.height, DIM_LIMITS.height));
  const customDimsGroup = el('section', { class: 'export-group', hidden: true }, [
    el('h3', { class: 'export-group-label', text: 'Custom size (px)' }),
    el('div', { class: 'export-custom-dims' }, [
      dimInputs.width,
      el('span', { class: 'export-dim-times', text: '×' }),
      dimInputs.height,
    ]),
  ]);

  const compareGroup = el('section', { class: 'export-group', hidden: true }, [
    el('h3', { class: 'export-group-label', text: 'Compare layout' }),
    compactStrip('compareLayout', presetList(COMPARE_LAYOUTS), 'Compare layout'),
  ]);

  // Elements-by-view dense layer matrix (centerpiece!)
  const matrixEl = el('div', { class: 'export-matrix' });
  const matrixGroup = el('section', { class: 'export-group export-group-matrix', hidden: true }, [
    el('h3', { class: 'export-group-label', text: 'Elements by view' }),
    matrixEl,
  ]);

  function denseToggleChip(key, label) {
    const btn = el('button', {
      type: 'button',
      class: 'export-dense-chip',
      onclick: () => {
        if (btn.disabled) return;
        prefs[key] = !prefs[key];
        savePrefs(prefs);
        sync();
        schedulePreview();
      },
    }, [
      el('span', { class: 'export-chip-dot' }),
      el('span', { text: label }),
    ]);
    toggleRegistry.set(key, btn);
    return btn;
  }

  function collapsibleGroup(title, body, open = true) {
    const details = el('details', { class: 'export-collapse', ...(open ? { open: true } : {}) }, [
      el('summary', { class: 'export-collapse-head' }, [
        el('span', { class: 'export-collapse-chevron', text: '▾', 'aria-hidden': 'true' }),
        el('span', { class: 'export-group-label', text: title }),
      ]),
      el('div', { class: 'export-collapse-body' }, [body]),
    ]);
    return details;
  }

  const OVERLAY_GROUPS = [
    {
      title: 'Callouts & markers',
      keys: ['showAnnotations', 'showProbes', 'showMarkers'],
    },
    {
      title: 'Forces & constraints',
      keys: ['showLoadArrows', 'showReactionArrows', 'showRigidWalls', 'showConnectionOverlay'],
    },
    {
      title: 'Geometry & guides',
      keys: ['showModel', 'showOutlines', 'showMesh', 'showSetupOutlines', 'showGrid', 'showAxes', 'showLayerFrames', 'showReferenceGuides'],
    },
  ];
  const overlayFieldByKey = new Map(OVERLAY_FIELDS.map((f) => [f.key, f]));
  const overlayCollapseGroups = OVERLAY_GROUPS.map((group) =>
    collapsibleGroup(
      group.title,
      el('div', { class: 'export-dense-grid' },
        group.keys
          .map((k) => overlayFieldByKey.get(k))
          .filter(Boolean)
          .map((f) => denseToggleChip(f.key, f.label)),
      ),
      true,
    ),
  );

  const infoGroup = collapsibleGroup(
    'Sheet chrome',
    el('div', { class: 'export-dense-grid' }, INFO_FIELDS.map((f) => denseToggleChip(f.key, f.label))),
    true,
  );

  // Draggable sheet blocks list (unified Illustrator-layer matrix: Deformation,
  // Material, Run, plus inline-editable custom note rows).
  let addingInlineNote = false;
  let editingNoteId = null;
  const blocksListEl = el('div', { class: 'export-matrix' });

  const blocksGroup = el('section', { class: 'export-group' }, [
    el('h3', { class: 'export-group-label', text: 'Sheet blocks' }),
    blocksListEl,
  ]);

  function isBlockHidden(id) {
    return Array.isArray(prefs.hiddenBlocks) && prefs.hiddenBlocks.includes(id);
  }

  function toggleBlockHidden(id) {
    const next = new Set(Array.isArray(prefs.hiddenBlocks) ? prefs.hiddenBlocks : []);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    prefs.hiddenBlocks = [...next];
    renderBlocksList();
    schedulePreview();
  }

  function removeCustomNote(id) {
    prefs.customNotes = (prefs.customNotes ?? []).filter((n) => n.id !== id);
    prefs.hiddenBlocks = (prefs.hiddenBlocks ?? []).filter((h) => h !== id);
    if (prefs.blockPositions && id in prefs.blockPositions) delete prefs.blockPositions[id];
    if (editingNoteId === id) editingNoteId = null;
    renderBlocksList();
    syncResetButton();
    schedulePreview();
  }

  function commitInlineNote(text, existingId = null) {
    const trimmed = String(text ?? '').trim();
    if (existingId) {
      editingNoteId = null;
      if (trimmed) {
        prefs.customNotes = (prefs.customNotes ?? []).map((n) => (n.id === existingId ? { ...n, value: trimmed } : n));
      }
    } else {
      addingInlineNote = false;
      if (trimmed) {
        if (!Array.isArray(prefs.customNotes)) prefs.customNotes = [];
        prefs.customNotes.push({
          id: `note:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          label: 'Note',
          value: trimmed,
          isNote: true,
        });
      }
    }
    renderBlocksList();
    syncResetButton();
    schedulePreview();
  }

  function blockAlign(id, fallback = 'right') {
    const val = prefs.blockAligns?.[id];
    return val === 'left' || val === 'center' || val === 'right' || val === 'inline' ? val : fallback;
  }

  function cycleBlockAlign(id, fallback = 'right') {
    const order = ['left', 'center', 'right', 'inline'];
    const cur = blockAlign(id, fallback);
    const next = order[(order.indexOf(cur) + 1) % order.length];
    if (!prefs.blockAligns || typeof prefs.blockAligns !== 'object') prefs.blockAligns = {};
    prefs.blockAligns[id] = next;
    renderBlocksList();
    schedulePreview();
  }

  function renderBlocksList() {
    const builtins = [
      { id: 'block:deformation', label: 'Deformation', available: context.hasRunInfo },
      { id: 'block:material', label: 'Material', available: context.hasMaterial },
      { id: 'block:run', label: 'Run name', available: context.hasRunInfo },
    ];
    const custom = (prefs.customNotes ?? []).map((n) => ({
      id: n.id,
      label: n.value.split('\n')[0] || 'Note',
      value: n.value,
      available: true,
      isNote: true,
    }));
    const rows = [...builtins, ...custom].map((item) => {
      if (item.isNote && editingNoteId === item.id) {
        const input = el('input', {
          type: 'text',
          class: 'export-layer-inline-input',
          value: item.value,
          placeholder: 'Note text…',
          'aria-label': 'Edit note text',
        });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); commitInlineNote(input.value, item.id); }
          else if (e.key === 'Escape') { editingNoteId = null; renderBlocksList(); }
        });
        input.addEventListener('blur', () => commitInlineNote(input.value, item.id));
        const cancelBtn = el('button', {
          type: 'button',
          class: 'export-block-del',
          text: '×',
          title: 'Remove note',
          onmousedown: (e) => { e.preventDefault(); removeCustomNote(item.id); },
        });
        queueMicrotask(() => { input.focus(); input.select(); });
        return el('div', { class: 'export-matrix-row export-block-matrix-row is-editing' }, [
          el('div', { class: 'export-matrix-name' }, [
            el('span', { class: 'export-matrix-swatch is-note' }),
            input,
          ]),
          el('span'),
          cancelBtn,
          el('span', { class: 'export-matrix-cell is-on' }),
        ]);
      }
      const hidden = !item.available || isBlockHidden(item.id);
      const toggleBtn = el('button', {
        type: 'button',
        class: `export-matrix-name export-block-matrix-btn${hidden ? ' is-muted' : ''}`,
        title: item.isNote
          ? `${item.label} — click to edit, dot to show/hide`
          : (item.available ? `${item.label} — click to show/hide on sheet` : `${item.label} (unavailable)`),
        onclick: () => {
          if (item.isNote) {
            editingNoteId = item.id;
            renderBlocksList();
          } else {
            toggleBlockHidden(item.id);
          }
        },
      }, [
        el('span', { class: `export-matrix-swatch${item.isNote ? ' is-note' : ' is-block'}` }),
        el('span', { class: 'export-matrix-text', text: item.label }),
      ]);
      toggleBtn.disabled = !item.available;
      const dotBtn = eyeCell(
        hidden,
        item.available ? `${item.label}: ${hidden ? 'Hidden' : 'Shown'}` : `${item.label} (unavailable)`,
        !item.available,
        () => toggleBlockHidden(item.id),
      );
      const fallbackAlign = item.isNote ? 'left' : 'right';
      const curAlign = blockAlign(item.id, fallbackAlign);
      const alignBtn = el('button', {
        type: 'button',
        class: 'export-align-btn',
        text: curAlign === 'left' ? 'L' : curAlign === 'center' ? 'C' : curAlign === 'inline' ? 'I' : 'R',
        title: `Text alignment: ${curAlign} (click to cycle L / C / R / I)`,
        onclick: () => cycleBlockAlign(item.id, fallbackAlign),
      });
      alignBtn.disabled = !item.available;
      const delBtn = item.isNote ? el('button', {
        type: 'button',
        class: 'export-block-del',
        text: '×',
        title: 'Remove note',
        onclick: () => removeCustomNote(item.id),
      }) : el('span', { class: 'export-block-del-spacer' });
      return el('div', { class: 'export-matrix-row export-block-matrix-row' }, [toggleBtn, alignBtn, delBtn, dotBtn]);
    });

    if (addingInlineNote) {
      const input = el('input', {
        type: 'text',
        class: 'export-layer-inline-input',
        placeholder: 'New note layer…',
        'aria-label': 'New note text',
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); commitInlineNote(input.value); }
        else if (e.key === 'Escape') { addingInlineNote = false; renderBlocksList(); }
      });
      input.addEventListener('blur', () => commitInlineNote(input.value));
      const cancelBtn = el('button', {
        type: 'button',
        class: 'export-block-del',
        text: '×',
        title: 'Cancel',
        onmousedown: (e) => { e.preventDefault(); addingInlineNote = false; renderBlocksList(); },
      });
      queueMicrotask(() => input.focus());
      rows.push(el('div', { class: 'export-matrix-row export-block-matrix-row is-editing' }, [
        el('div', { class: 'export-matrix-name' }, [
          el('span', { class: 'export-matrix-swatch is-note' }),
          input,
        ]),
        el('span'),
        cancelBtn,
        el('span', { class: 'export-matrix-cell is-on' }),
      ]));
    }

    const addBtn = el('button', {
      type: 'button',
      class: 'export-layer-add-btn',
      text: '+',
      title: 'Add note layer',
      'aria-label': 'Add note layer',
      onclick: () => {
        editingNoteId = null;
        addingInlineNote = true;
        renderBlocksList();
      },
    });
    const headRow = el('div', { class: 'export-matrix-row export-matrix-head export-block-matrix-row' }, [
      el('span', { class: 'export-matrix-corner', text: 'Layer' }),
      el('span', { class: 'export-matrix-col', text: 'Aln' }),
      addBtn,
      el('span', { class: 'export-matrix-col', text: 'On' }),
    ]);
    blocksListEl.replaceChildren(headRow, ...rows);
  }

  // Framing inline row
  const autoFrameBtn = el('button', {
    type: 'button',
    class: 'export-dense-chip export-autoframe-btn',
    onclick: () => {
      prefs.autoFrame = !prefs.autoFrame;
      savePrefs(prefs);
      sync();
      schedulePreview();
    },
  }, [el('span', { class: 'export-chip-dot' }), el('span', { text: 'Auto' })]);
  const paddingRange = el('input', {
    type: 'range',
    class: 'export-range',
    min: '0',
    max: '30',
    step: '1',
    value: String(prefs.padding),
    'aria-label': 'Framing padding percentage',
  });
  const paddingOutput = el('span', { class: 'export-range-value', text: `${prefs.padding}%` });
  paddingRange.addEventListener('input', () => {
    prefs.padding = Number(paddingRange.value);
    paddingOutput.textContent = `${prefs.padding}%`;
    savePrefs(prefs);
    schedulePreview();
  });
  const framingGroup = collapsibleGroup(
    'Framing',
    el('div', { class: 'export-framing-inline' }, [autoFrameBtn, paddingRange, paddingOutput]),
    true,
  );

  // ---------- right drawer + native vertical icon rail ----------
  let activePane = 'layers';
  let drawerOpen = true;

  const drawerHeadTitle = el('span', { class: 'export-drawer-title', text: 'Layers' });
  const drawerHead = el('div', { class: 'export-drawer-head' }, [
    drawerHeadTitle,
    resetPositionsBtn,
  ]);

  const layersPane = el('div', { class: 'export-drawer-pane' }, [
    matrixGroup,
  ]);
  const blocksPane = el('div', { class: 'export-drawer-pane', hidden: true }, [
    blocksGroup,
  ]);
  const fieldSelect = el('select', {
    class: 'form-control export-select',
    'aria-label': 'Active result field',
  });
  fieldSelect.addEventListener('change', async () => {
    const nextId = fieldSelect.value;
    if (!nextId || nextId === context.activeFieldId) return;
    context.activeFieldId = nextId;
    status.textContent = 'Switching field…';
    fieldSelect.disabled = true;
    try {
      await onFieldChange?.(nextId);
      if (dialog.open) await renderPreviewNow();
    } catch (error) {
      onToast?.(error?.message ?? 'Could not switch field.', 'error');
    } finally {
      fieldSelect.disabled = (context.fields?.length ?? 0) <= 1;
    }
  });

  const paletteSelect = el('select', {
    class: 'form-control export-select',
    'aria-label': 'Color scale palette',
  });
  paletteSelect.addEventListener('change', async () => {
    const nextId = paletteSelect.value;
    if (!nextId || nextId === context.activePaletteId) return;
    context.activePaletteId = nextId;
    try {
      await onPaletteChange?.(nextId);
      if (dialog.open) await renderPreviewNow();
    } catch (error) {
      onToast?.(error?.message ?? 'Could not switch palette.', 'error');
    }
  });

  const scaleModeGlobalBtn = el('button', {
    type: 'button',
    class: 'export-strip-btn',
    text: 'Global',
    title: 'Single shared color scale across all bodies',
    onclick: async () => {
      if (context.scaleMode === 'global') return;
      context.scaleMode = 'global';
      syncFieldAndScale();
      await onScaleModeChange?.('global');
      if (dialog.open) await renderPreviewNow();
    },
  });
  const scaleModePerBodyBtn = el('button', {
    type: 'button',
    class: 'export-strip-btn',
    text: 'Per-body',
    title: 'Independent color scale range per body',
    onclick: async () => {
      if (context.scaleMode === 'per-body') return;
      context.scaleMode = 'per-body';
      syncFieldAndScale();
      await onScaleModeChange?.('per-body');
      if (dialog.open) await renderPreviewNow();
    },
  });
  const scaleModeRow = el('div', { class: 'export-strip', role: 'group', 'aria-label': 'Scale mode' }, [
    scaleModeGlobalBtn,
    scaleModePerBodyBtn,
  ]);

  function syncFieldAndScale() {
    const fields = Array.isArray(context.fields) ? context.fields : [];
    const palettes = Array.isArray(context.palettes) ? context.palettes : [];
    fieldSelect.replaceChildren(
      ...fields.map((f) => el('option', {
        value: f.id,
        text: f.unit ? `${f.label || f.id} (${f.unit})` : (f.label || f.id),
      })),
    );
    if (context.activeFieldId) fieldSelect.value = context.activeFieldId;
    fieldSelect.disabled = fields.length <= 1;

    paletteSelect.replaceChildren(
      ...palettes.map((p) => el('option', {
        value: p.id,
        text: p.label || p.id,
      })),
    );
    if (context.activePaletteId) paletteSelect.value = context.activePaletteId;
    paletteSelect.disabled = palettes.length <= 1;

    const showScaleMode = context.mode !== 'compare' && Boolean(context.hasPerBodyScale);
    scaleModeRow.hidden = !showScaleMode;
    scaleModeGlobalBtn.classList.toggle('is-active', context.scaleMode !== 'per-body');
    scaleModeGlobalBtn.setAttribute('aria-pressed', String(context.scaleMode !== 'per-body'));
    scaleModePerBodyBtn.classList.toggle('is-active', context.scaleMode === 'per-body');
    scaleModePerBodyBtn.setAttribute('aria-pressed', String(context.scaleMode === 'per-body'));
    fieldAndScaleGroup.hidden = fields.length === 0 && palettes.length === 0;
  }

  const fieldAndScaleGroup = collapsibleGroup(
    'Field & scale',
    el('div', { class: 'export-field-scale' }, [
      el('label', { class: 'export-field-row' }, [
        el('span', { class: 'export-field-label', text: 'Field' }),
        fieldSelect,
      ]),
      el('label', { class: 'export-field-row' }, [
        el('span', { class: 'export-field-label', text: 'Scale' }),
        paletteSelect,
      ]),
      scaleModeRow,
    ]),
    true,
  );

  const marginSliders = {};
  const marginOutputs = {};
  const marginRows = [
    ['top', 'Top'],
    ['right', 'Right'],
    ['bottom', 'Bottom'],
    ['left', 'Left'],
  ].map(([edge, label]) => {
    const val = Number(prefs.margins?.[edge] ?? 0);
    const out = el('span', { class: 'export-range-value', text: `${val}%` });
    const slider = el('input', {
      type: 'range',
      class: 'export-range',
      min: '0',
      max: '35',
      step: '1',
      value: String(val),
      'aria-label': `${label} sheet margin percentage`,
    });
    slider.addEventListener('input', () => {
      if (!prefs.margins || typeof prefs.margins !== 'object') {
        prefs.margins = { top: 0, right: 0, bottom: 0, left: 0 };
      }
      prefs.margins[edge] = Number(slider.value);
      out.textContent = `${prefs.margins[edge]}%`;
      savePrefs(prefs);
      syncResetButton();
      schedulePreview();
    });
    const resetLabel = el('button', {
      type: 'button',
      class: 'export-view-zoom-name',
      text: label,
      title: `Reset ${label.toLowerCase()} margin to 0%`,
      onclick: () => {
        if (!prefs.margins || typeof prefs.margins !== 'object') {
          prefs.margins = { top: 0, right: 0, bottom: 0, left: 0 };
        }
        prefs.margins[edge] = 0;
        slider.value = '0';
        out.textContent = '0%';
        savePrefs(prefs);
        syncResetButton();
        schedulePreview();
      },
    });
    marginSliders[edge] = slider;
    marginOutputs[edge] = out;
    return el('div', { class: 'export-range-row' }, [resetLabel, slider, out]);
  });
  const marginsGroup = collapsibleGroup(
    'Sheet margins',
    el('div', { class: 'export-margins-list' }, marginRows),
    false,
  );

  const resolutionGroup = collapsibleGroup('Resolution', el('div', { class: 'export-global-strip-wrap' }, [resStrip]), true);
  const backgroundGroup = collapsibleGroup('Background', el('div', { class: 'export-global-strip-wrap' }, [bgStrip]), true);

  const globalsPane = el('div', { class: 'export-drawer-pane', hidden: true }, [
    resolutionGroup,
    customDimsGroup,
    backgroundGroup,
    framingGroup,
    marginsGroup,
  ]);

  const sheetPane = el('div', { class: 'export-drawer-pane', hidden: true }, [
    fieldAndScaleGroup,
    compareGroup,
    ...overlayCollapseGroups,
    infoGroup,
  ]);

  const drawerBody = el('div', { class: 'export-drawer-scroll' }, [
    layersPane,
    blocksPane,
    sheetPane,
    globalsPane,
  ]);

  const controls = el('aside', { class: 'export-controls export-composer-drawer', 'aria-label': 'Export inspector' }, [
    drawerHead,
    drawerBody,
  ]);

  const RAIL_TABS = [
    { id: 'layers', title: 'Layers & views', iconName: 'layers', pane: layersPane },
    { id: 'blocks', title: 'Sheet blocks & notes', iconName: 'sticky-note', pane: blocksPane },
    { id: 'sheet', title: 'Overlays', iconName: 'sliders-horizontal', pane: sheetPane },
    { id: 'globals', title: 'Globals', iconName: 'maximize-2', pane: globalsPane },
  ];
  const railButtons = new Map();
  function syncDrawerRail() {
    controls.hidden = !drawerOpen;
    bodyEl.classList.toggle('is-drawer-collapsed', !drawerOpen);
    for (const tab of RAIL_TABS) {
      const btn = railButtons.get(tab.id);
      const isCurrent = tab.id === activePane;
      tab.pane.hidden = !isCurrent;
      if (isCurrent) drawerHeadTitle.textContent = tab.title;
      btn?.classList.toggle('is-active', drawerOpen && isCurrent);
      btn?.setAttribute('aria-pressed', String(drawerOpen && isCurrent));
    }
  }
  const rail = el('nav', { class: 'export-rail', 'aria-label': 'Export panels' },
    RAIL_TABS.map((tab) => {
      const btn = el('button', {
        type: 'button',
        class: 'rail-btn export-rail-btn',
        title: tab.title,
        'aria-label': tab.title,
        onclick: () => {
          if (drawerOpen && activePane === tab.id) {
            drawerOpen = false;
          } else {
            activePane = tab.id;
            drawerOpen = true;
          }
          syncDrawerRail();
        },
      }, [icon(tab.iconName, { size: 17 })]);
      railButtons.set(tab.id, btn);
      return btn;
    }),
  );

  // ---------- slim single-line status footer ----------

  const status = el('span', { class: 'export-status', text: '', role: 'status' });
  copyButton.addEventListener('click', () => void runExport('copy'));
  saveButton.addEventListener('click', () => void runExport('save'));

  const foot = el('footer', { class: 'export-foot export-composer-foot' }, [status]);

  const bodyEl = el('div', { class: 'export-body' }, [stage, controls, rail]);
  const dialog = el('dialog', { class: 'export-dialog export-composer', 'aria-label': 'Export image' }, [
    el('div', { class: 'export-shell' }, [
      head,
      bodyEl,
      foot,
    ]),
  ]);
  syncDrawerRail();
  document.body.append(dialog);

  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    clearTimeout(previewTimer);
    previewTimer = 0;
    if (dragRaf) { cancelAnimationFrame(dragRaf); dragRaf = 0; }
    previewToken += 1;
    dragState = null;
    onClose?.();
  });

  // ---------- matrix helpers ----------

  const paneKey = (pIdx, vIdx) => `${pIdx}:${vIdx}`;

  function isItemHiddenInView(presetId, pIdx, vIdx, itemId) {
    const arr = prefs.perViewHidden?.[presetId]?.[paneKey(pIdx, vIdx)];
    return Array.isArray(arr) && arr.includes(itemId);
  }

  function setItemHiddenInView(presetId, pIdx, vIdx, itemId, hidden) {
    if (!prefs.perViewHidden || typeof prefs.perViewHidden !== 'object') {
      prefs.perViewHidden = {};
    }
    const pk = paneKey(pIdx, vIdx);
    const presetMap = { ...(prefs.perViewHidden[presetId] ?? {}) };
    const next = new Set(Array.isArray(presetMap[pk]) ? presetMap[pk] : []);
    if (hidden) next.add(itemId);
    else next.delete(itemId);
    presetMap[pk] = [...next];
    prefs.perViewHidden[presetId] = presetMap;
    renderMatrix();
    schedulePreview();
  }

  function eyeCell(hidden, title, disabled, onclick) {
    const btn = el('button', {
      type: 'button',
      class: `export-eye-cell${hidden ? '' : ' is-on'}`,
      'aria-pressed': String(!hidden),
      title,
      onclick,
    }, [icon(hidden ? 'eye-off' : 'eye', { size: 13 })]);
    btn.disabled = Boolean(disabled);
    return btn;
  }

  const SCENE_LAYERS = [
    { id: '__layer:movement_marker__', prefKey: 'showMarkers', group: 'peaks', label: 'Movement', flag: 'hasMarkers', colorKey: 'movement_marker', defaultColor: '#38bdf8', scaleKey: 'movement_marker' },
    { id: '__layer:stress_marker__', prefKey: 'showMarkers', group: 'peaks', label: 'Stress', flag: 'hasMarkers', colorKey: 'stress_marker', defaultColor: '#ef4444', scaleKey: 'stress_marker' },
    { id: '__layer:layer_marker__', prefKey: 'showMarkers', group: 'peaks', label: 'Layer', flag: 'hasMarkers', colorKey: 'layer_marker', defaultColor: '#f59e0b', scaleKey: 'layer_marker' },
    { id: '__layer:load_arrows__', prefKey: 'showLoadArrows', group: 'forces', label: 'Load arrow', flag: 'hasLoadArrows', colorKey: 'load_arrows', defaultColor: '#f59e0b', scaleKey: 'load_arrows' },
    { id: '__layer:reaction_arrows__', prefKey: 'showReactionArrows', group: 'forces', label: 'Reaction', flag: 'hasReactionArrows', colorKey: 'reaction_arrows', defaultColor: '#38bdf8', scaleKey: 'reaction_arrows' },
    { id: '__layer:rigid_walls__', prefKey: 'showRigidWalls', group: 'forces', label: 'Stops', flag: 'hasRigidWalls', colorKey: 'rigid_walls', defaultColor: '#fb923c', scaleKey: null },
    { id: '__layer:connections__', prefKey: 'showConnectionOverlay', group: 'forces', label: 'Connections', flag: 'hasConnections', colorKey: 'connections', defaultColor: '#22d3ee', scaleKey: null },
    { id: '__layer:model__', prefKey: 'showModel', group: 'geometry', label: 'Model', flag: null, colorKey: null, defaultColor: '#64748b', scaleKey: null },
    { id: '__layer:outlines__', prefKey: 'showOutlines', group: 'geometry', label: 'Outlines', flag: null, colorKey: 'outlines', defaultColor: '#e2e8f0', scaleKey: null },
    { id: '__layer:mesh__', prefKey: 'showMesh', group: 'geometry', label: 'Calc mesh', flag: null, colorKey: 'mesh', defaultColor: '#94a3b8', scaleKey: null },
    { id: '__layer:setup_outlines__', prefKey: 'showSetupOutlines', group: 'geometry', label: 'Setup edges', flag: 'hasSetupOutlines', colorKey: 'setup_outlines', defaultColor: '#94a3b8', scaleKey: null },
    { id: '__layer:grid__', prefKey: 'showGrid', group: 'guides', label: 'Grid', flag: null, colorKey: 'grid', defaultColor: '#475569', scaleKey: null },
    { id: '__layer:layer_frames__', prefKey: 'showLayerFrames', group: 'guides', label: 'Print dir.', flag: 'hasLayerFrames', colorKey: 'layer_frames', defaultColor: '#a855f7', scaleKey: 'layer_frames' },
    { id: '__layer:reference_guides__', prefKey: 'showReferenceGuides', group: 'guides', label: 'Ref guides', flag: 'hasReferenceGuides', colorKey: 'reference_guides', defaultColor: '#38bdf8', scaleKey: null },
    { id: '__axes__', prefKey: 'showAxes', group: 'guides', label: 'Axis gizmo', flag: null, colorKey: 'axes', defaultColor: '#38bdf8', scaleKey: 'axes', isAxes: true },
  ];

  const LAYER_GROUPS = [
    { id: 'callouts', label: 'Callouts', defaultOpen: true },
    { id: 'peaks', label: 'Peaks', defaultOpen: false, prefKey: 'showMarkers', colorKey: 'markers', defaultColor: '#ef4444' },
    { id: 'forces', label: 'Forces & stops', defaultOpen: true },
    { id: 'geometry', label: 'Geometry', defaultOpen: true },
    { id: 'guides', label: 'Guides', defaultOpen: true },
  ];

  const openLayerGroups = new Map();
  function isLayerGroupOpen(pIdx, groupId, defaultOpen = true) {
    const key = `${pIdx}:${groupId}`;
    return openLayerGroups.has(key) ? openLayerGroups.get(key) : defaultOpen;
  }
  function toggleLayerGroupOpen(pIdx, groupId, defaultOpen = true) {
    const key = `${pIdx}:${groupId}`;
    openLayerGroups.set(key, !isLayerGroupOpen(pIdx, groupId, defaultOpen));
    renderMatrix();
  }

  function colorDot(colorKey, defaultColor, label, swatchClass = '') {
    if (!colorKey) {
      return el('span', { class: `export-matrix-swatch is-static ${swatchClass}`.trim(), style: `background:${defaultColor};` });
    }
    const override = prefs.layerColors?.[colorKey];
    const current = typeof override === 'string' && override ? override : defaultColor;
    const isConicAxes = swatchClass.includes('is-axes') && !override;
    const input = el('input', {
      type: 'color',
      class: 'export-color-dot-input',
      value: /^#[0-9a-fA-F]{6}$/.test(current) ? current : '#38bdf8',
      'aria-label': `${label} export color`,
      title: override ? `${label} color: ${override} (right-click to reset)` : `Set export color for ${label}`,
    });
    const dot = el('label', {
      class: `export-color-dot ${swatchClass}${override ? ' is-custom' : ''}`.trim(),
      style: isConicAxes ? '' : `background:${current};`,
      title: override ? `${label} color: ${override} (right-click to reset)` : `Set export color for ${label}`,
      onclick: (e) => e.stopPropagation(),
      oncontextmenu: (e) => {
        if (!prefs.layerColors?.[colorKey]) return;
        e.preventDefault();
        e.stopPropagation();
        delete prefs.layerColors[colorKey];
        renderMatrix();
        syncResetButton();
        schedulePreview();
      },
    }, [input]);
    input.addEventListener('input', (e) => {
      e.stopPropagation();
      const next = input.value;
      if (!prefs.layerColors || typeof prefs.layerColors !== 'object') prefs.layerColors = {};
      prefs.layerColors[colorKey] = next;
      dot.classList.add('is-custom');
      dot.style.background = next;
      syncResetButton();
      schedulePreview();
    });
    return dot;
  }

  function availableSceneLayers() {
    return SCENE_LAYERS.filter((layer) => !layer.flag || Boolean(context[layer.flag]));
  }

  function buildPaneMatrix(preset, cells, items, pIdx) {
    const cols = cells.length;
    const sceneLayers = availableSceneLayers();
    const allRowItems = [
      ...items,
      ...sceneLayers.map((l) => ({ id: l.id, label: l.label })),
    ];
    const gridStyle = `grid-template-columns: minmax(0, 1fr) repeat(${cols}, 21px);`;
    const headerRow = el('div', { class: 'export-matrix-row export-matrix-head', style: gridStyle }, [
      el('span', { class: 'export-matrix-corner', text: 'Layer' }),
      ...cells.map((cell, idx) => {
        const allHidden = allRowItems.length > 0 && allRowItems.every((it) => isItemHiddenInView(preset.id, pIdx, idx, it.id));
        return el('button', {
          type: 'button',
          class: `export-matrix-col${allHidden ? ' is-muted' : ''}`,
          text: shortColLabel(cell.label, idx),
          title: `Toggle all layers in ${cell.label || `View ${idx + 1}`}`,
          onclick: () => {
            const targetHidden = !allHidden;
            for (const it of allRowItems) setItemHiddenInView(preset.id, pIdx, idx, it.id, targetHidden);
          },
        });
      }),
    ]);

    const buildItemRow = (item) => {
      const enabledByCategory = item.group === 'annotation' ? prefs.showAnnotations : prefs.showProbes;
      const allHidden = cells.every((_, idx) => isItemHiddenInView(preset.id, pIdx, idx, item.id));
      const rowHead = el('div', { class: 'export-matrix-name-wrap' }, [
        colorDot(item.id, item.color, item.label, item.group === 'probe' ? 'is-probe' : ''),
        el('button', {
          type: 'button',
          class: `export-matrix-name${!enabledByCategory || allHidden ? ' is-muted' : ''}`,
          title: `${item.label} — click to toggle across all views`,
          onclick: () => {
            const catKey = item.group === 'annotation' ? 'showAnnotations' : 'showProbes';
            if (!prefs[catKey]) {
              prefs[catKey] = true;
              savePrefs(prefs);
              sync();
              schedulePreview();
              return;
            }
            const targetHidden = !allHidden;
            cells.forEach((_, idx) => setItemHiddenInView(preset.id, pIdx, idx, item.id, targetHidden));
          },
        }, [el('span', { class: 'export-matrix-text', text: item.label })]),
      ]);
      const eyeCells = cells.map((cell, idx) => {
        const hidden = !enabledByCategory || isItemHiddenInView(preset.id, pIdx, idx, item.id);
        return eyeCell(
          hidden,
          `${item.label} in ${cell.label || `View ${idx + 1}`}: ${hidden ? 'Hidden' : 'Shown'}`,
          false,
          () => {
            const catKey = item.group === 'annotation' ? 'showAnnotations' : 'showProbes';
            if (!prefs[catKey]) {
              prefs[catKey] = true;
              savePrefs(prefs);
              sync();
              schedulePreview();
              return;
            }
            setItemHiddenInView(preset.id, pIdx, idx, item.id, !isItemHiddenInView(preset.id, pIdx, idx, item.id));
          },
        );
      });
      return el('div', { class: 'export-matrix-row is-subrow', style: gridStyle }, [rowHead, ...eyeCells]);
    };

    const buildSceneRow = (layer) => {
      const globalOn = Boolean(prefs[layer.prefKey]);
      const allHidden = cells.every((_, idx) => isItemHiddenInView(preset.id, pIdx, idx, layer.id));
      const rowHead = el('div', { class: 'export-matrix-name-wrap' }, [
        colorDot(layer.colorKey, layer.defaultColor, layer.label, layer.isAxes ? 'is-axes' : ''),
        el('button', {
          type: 'button',
          class: `export-matrix-name${!globalOn || allHidden ? ' is-muted' : ''}`,
          title: `${layer.label} — click to toggle across all views`,
          onclick: () => {
            if (!prefs[layer.prefKey]) {
              prefs[layer.prefKey] = true;
              savePrefs(prefs);
              sync();
              schedulePreview();
              return;
            }
            const targetHidden = !allHidden;
            cells.forEach((_, idx) => setItemHiddenInView(preset.id, pIdx, idx, layer.id, targetHidden));
          },
        }, [el('span', { class: 'export-matrix-text', text: layer.label })]),
      ]);
      const eyeCells = cells.map((cell, idx) => {
        const hidden = !globalOn || isItemHiddenInView(preset.id, pIdx, idx, layer.id);
        return eyeCell(
          hidden,
          `${layer.label} in ${cell.label || `View ${idx + 1}`}: ${hidden ? 'Hidden' : 'Shown'}`,
          false,
          () => {
            if (!prefs[layer.prefKey]) {
              prefs[layer.prefKey] = true;
              savePrefs(prefs);
              sync();
              schedulePreview();
              return;
            }
            setItemHiddenInView(preset.id, pIdx, idx, layer.id, !isItemHiddenInView(preset.id, pIdx, idx, layer.id));
          },
        );
      });
      return el('div', { class: 'export-matrix-row is-subrow', style: gridStyle }, [rowHead, ...eyeCells]);
    };

    const rows = [headerRow];
    for (const grp of LAYER_GROUPS) {
      const grpItems = grp.id === 'callouts' ? items : [];
      const grpLayers = grp.id === 'callouts' ? [] : sceneLayers.filter((l) => l.group === grp.id);
      const childCount = grpItems.length + grpLayers.length;
      if (!childCount) continue;

      const isOpen = isLayerGroupOpen(pIdx, grp.id, grp.defaultOpen);
      const childIds = [...grpItems.map((it) => it.id), ...grpLayers.map((l) => l.id)];
      const groupHead = el('div', { class: 'export-matrix-name-wrap' }, [
        el('button', {
          type: 'button',
          class: `export-layer-group-toggle${isOpen ? ' is-open' : ''}`,
          'aria-expanded': String(isOpen),
          title: `${isOpen ? 'Collapse' : 'Expand'} ${grp.label}`,
          onclick: () => toggleLayerGroupOpen(pIdx, grp.id, grp.defaultOpen),
        }, [
          el('span', { class: 'export-layer-group-chevron', text: '▾', 'aria-hidden': 'true' }),
        ]),
        ...(grp.colorKey ? [colorDot(grp.colorKey, grp.defaultColor, grp.label)] : []),
        el('button', {
          type: 'button',
          class: 'export-layer-group-label',
          text: grp.label,
          title: `${isOpen ? 'Collapse' : 'Expand'} ${grp.label}`,
          onclick: () => toggleLayerGroupOpen(pIdx, grp.id, grp.defaultOpen),
        }),
      ]);
      const groupEyeCells = cells.map((cell, idx) => {
        const allHidden = grp.prefKey
          ? (!prefs[grp.prefKey] || childIds.every((id) => isItemHiddenInView(preset.id, pIdx, idx, id)))
          : childIds.every((id) => isItemHiddenInView(preset.id, pIdx, idx, id));
        return eyeCell(
          allHidden,
          `Toggle ${grp.label} in ${cell.label || `View ${idx + 1}`}`,
          false,
          () => {
            if (grp.prefKey && !prefs[grp.prefKey]) {
              prefs[grp.prefKey] = true;
              savePrefs(prefs);
              sync();
              schedulePreview();
              return;
            }
            const targetHidden = !allHidden;
            for (const id of childIds) setItemHiddenInView(preset.id, pIdx, idx, id, targetHidden);
          },
        );
      });
      rows.push(el('div', { class: 'export-matrix-row export-layer-group-row', style: gridStyle }, [groupHead, ...groupEyeCells]));

      if (isOpen) {
        rows.push(...grpItems.map(buildItemRow), ...grpLayers.map(buildSceneRow));
      }
    }

    return rows;
  }

  function discreteMatrixItems() {
    const items = [];
    for (const ann of context.annotations ?? []) {
      items.push({ id: ann.id, label: ann.label || 'Annotation', color: ann.color || '#a3e635', group: 'annotation' });
    }
    for (const probe of context.probes ?? []) {
      items.push({ id: probe.id, label: probe.label || 'Probe', color: probe.color || '#f59e0b', group: 'probe', role: probe.role });
    }
    return items;
  }

  function buildElementScaleSection() {
    const rows = [];
    const addScaleRow = (keys, label) => {
      const keyList = Array.isArray(keys) ? keys : [keys];
      const cur = Number(prefs.layerScales?.[keyList[0]] ?? 1);
      const valText = el('span', { class: 'export-view-zoom-val', text: `${cur.toFixed(2)}×` });
      const slider = el('input', {
        type: 'range',
        class: 'export-range export-view-zoom-range',
        min: '0.5',
        max: '2.5',
        step: '0.05',
        value: String(cur),
        'aria-label': `Scale for ${label}`,
      });
      slider.addEventListener('input', () => {
        const next = Number(slider.value);
        if (!prefs.layerScales || typeof prefs.layerScales !== 'object') prefs.layerScales = {};
        for (const key of keyList) prefs.layerScales[key] = next;
        valText.textContent = `${next.toFixed(2)}×`;
        syncResetButton();
        schedulePreview();
      });
      const labelBtn = el('button', {
        type: 'button',
        class: 'export-view-zoom-name',
        text: label,
        title: `${label} — click to reset to 1.00×`,
        onclick: () => {
          if (prefs.layerScales) {
            for (const key of keyList) delete prefs.layerScales[key];
          }
          slider.value = '1';
          valText.textContent = '1.00×';
          syncResetButton();
          schedulePreview();
        },
      });
      rows.push(el('div', { class: 'export-view-zoom-row' }, [labelBtn, slider, valText]));
    };

    const available = availableSceneLayers();
    if (available.some((l) => l.scaleKey === 'load_arrows' || l.scaleKey === 'reaction_arrows')) {
      addScaleRow(['load_arrows', 'reaction_arrows'], 'Resultants');
    }
    if (available.some((l) => l.group === 'peaks')) {
      addScaleRow(['markers', 'movement_marker', 'stress_marker', 'layer_marker'], 'Peaks');
    }
    for (const layer of available) {
      if (
        layer.scaleKey &&
        layer.scaleKey !== 'load_arrows' &&
        layer.scaleKey !== 'reaction_arrows' &&
        layer.group !== 'peaks'
      ) {
        addScaleRow(layer.scaleKey, layer.label);
      }
    }
    if (context.hasAnnotations) addScaleRow('annotations', 'Annotations');
    if (context.hasProbes) addScaleRow('probes', 'Probes');
    if (!rows.length) return null;
    return el('div', { class: 'export-view-zooms' }, [
      el('div', { class: 'export-view-zooms-head', text: 'Element scale' }),
      ...rows,
    ]);
  }

  function renderMatrix() {
    const preset = (VIEW_PRESETS ?? []).find((p) => p.id === prefs.viewPreset);
    const cells = preset?.cells ?? [];
    const items = discreteMatrixItems();
    const show = cells.length > 0;
    matrixGroup.hidden = !show;
    if (!show) return;

    const sections = [];
    if (context.mode === 'compare') {
      const paneDefs = [
        { pIdx: 0, label: 'BASELINE', color: '#38bdf8', colorKey: 'pane:baseline' },
        { pIdx: 1, label: 'VARIANT', color: '#a78bfa', colorKey: 'pane:variant' },
      ];
      for (const p of paneDefs) {
        const paneItems = p.pIdx === 0
          ? items.filter((item) => !item.role || item.role === 'baseline')
          : items.filter((item) => !item.role || item.role === 'variant');
        const defaultName = context.paneNames?.[p.pIdx] || p.label;
        const currentName = prefs.paneNames?.[p.pIdx] ?? defaultName;
        const nameInput = el('input', {
          type: 'text',
          class: 'export-pane-name-input',
          value: currentName,
          placeholder: defaultName,
          'aria-label': `${p.label} export label`,
          title: `${p.label}: ${currentName} — edit for export only (right-click to reset)`,
        });
        nameInput.addEventListener('input', () => {
          if (!prefs.paneNames || typeof prefs.paneNames !== 'object') prefs.paneNames = {};
          const val = nameInput.value;
          if (val === defaultName) delete prefs.paneNames[p.pIdx];
          else prefs.paneNames[p.pIdx] = val;
          syncResetButton();
          schedulePreview();
        });
        nameInput.addEventListener('blur', () => {
          if (!nameInput.value.trim()) {
            nameInput.value = defaultName;
            if (prefs.paneNames) delete prefs.paneNames[p.pIdx];
            syncResetButton();
            schedulePreview();
          }
        });
        nameInput.addEventListener('contextmenu', (e) => {
          if (!prefs.paneNames || !(p.pIdx in prefs.paneNames)) return;
          e.preventDefault();
          delete prefs.paneNames[p.pIdx];
          nameInput.value = defaultName;
          syncResetButton();
          schedulePreview();
        });
        sections.push(
          el('div', { class: 'export-pane-sec-head' }, [
            colorDot(p.colorKey, p.color, p.label),
            nameInput,
          ]),
          ...buildPaneMatrix(preset, cells, paneItems, p.pIdx),
        );
      }
    } else {
      sections.push(...buildPaneMatrix(preset, cells, items, 0));
    }

    const scaleBlock = buildElementScaleSection();

    // Per-view model scale / zoom sliders (multi-view presets only)
    const zoomBlock = cells.length > 1 ? el('div', { class: 'export-view-zooms' }, [
      el('div', { class: 'export-view-zooms-head', text: 'Scale by view' }),
      ...cells.map((cell, idx) => {
        const cur = Number(prefs.perViewZoom?.[preset.id]?.[idx] ?? 1);
        const valText = el('span', { class: 'export-view-zoom-val', text: `${cur.toFixed(2)}×` });
        const slider = el('input', {
          type: 'range',
          class: 'export-range export-view-zoom-range',
          min: '0.5',
          max: '2.0',
          step: '0.05',
          value: String(cur),
          'aria-label': `Scale for ${cell.label || `View ${idx + 1}`}`,
        });
        slider.addEventListener('input', () => {
          const next = Number(slider.value);
          if (!prefs.perViewZoom[preset.id]) prefs.perViewZoom[preset.id] = {};
          prefs.perViewZoom[preset.id][idx] = next;
          valText.textContent = `${next.toFixed(2)}×`;
          syncResetButton();
          schedulePreview();
        });
        const labelBtn = el('button', {
          type: 'button',
          class: 'export-view-zoom-name',
          text: shortColLabel(cell.label, idx),
          title: `${cell.label || `View ${idx + 1}`} — click to reset to 1.00×`,
          onclick: () => {
            if (prefs.perViewZoom[preset.id]) delete prefs.perViewZoom[preset.id][idx];
            slider.value = '1';
            valText.textContent = '1.00×';
            syncResetButton();
            schedulePreview();
          },
        });
        return el('div', { class: 'export-view-zoom-row' }, [labelBtn, slider, valText]);
      }),
    ]) : null;

    matrixEl.replaceChildren(...sections, ...(scaleBlock ? [scaleBlock] : []), ...(zoomBlock ? [zoomBlock] : []));
  }

  // ---------- state sync ----------

  function currentDims() {
    return resolveExportDimensions(prefs.resolution, context.viewportSize, prefs.customWidth, prefs.customHeight);
  }

  function backgroundLabel() {
    const found = presetList(BACKGROUND_PRESETS).find((item) => item.id === prefs.background);
    return found?.label ?? prefs.background;
  }

  function readyStatus() {
    try {
      const dims = currentDims();
      const hasDraggable = discreteMatrixItems().length > 0
        || prefs.showLegend
        || prefs.showOverlayLegend
        || context.hasRunInfo
        || context.hasMaterial
        || (prefs.customNotes?.length ?? 0) > 0;
      const hint = hasDraggable ? ' · Drag to move · Right-click to align · Double-click to reset' : '';
      return `${dims.width} × ${dims.height} · PNG · ${backgroundLabel()}${hint}`;
    } catch {
      return `PNG · ${backgroundLabel()} · Ready`;
    }
  }

  function sync() {
    for (const [key, btns] of chipRegistry) {
      for (const [id, btn] of btns) {
        const active = prefs[key] === id;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }
    customDimsGroup.hidden = prefs.resolution !== 'custom';
    compareGroup.hidden = context.mode !== 'compare';
    for (const field of [...OVERLAY_FIELDS, ...INFO_FIELDS]) {
      const btn = toggleRegistry.get(field.key);
      if (!btn) continue;
      const unavailable = field.flag ? !context[field.flag] : false;
      const active = Boolean(prefs[field.key]);
      btn.disabled = false;
      btn.classList.toggle('is-on', active);
      btn.classList.toggle('is-unavailable', unavailable);
      btn.setAttribute('aria-pressed', String(active));
      btn.title = unavailable
        ? `${field.label} — no data in current view (global export override)`
        : field.label;
    }
    autoFrameBtn.classList.toggle('is-on', Boolean(prefs.autoFrame));
    autoFrameBtn.setAttribute('aria-pressed', String(Boolean(prefs.autoFrame)));
    paddingRange.value = String(prefs.padding);
    paddingRange.disabled = !prefs.autoFrame;
    for (const edge of ['top', 'right', 'bottom', 'left']) {
      const mv = Number(prefs.margins?.[edge] ?? 0);
      if (marginSliders[edge]) marginSliders[edge].value = String(mv);
      if (marginOutputs[edge]) marginOutputs[edge].textContent = `${mv}%`;
    }
    paddingOutput.textContent = `${prefs.padding}%`;
    titleInput.disabled = !prefs.showTitle;
    subtitleInput.disabled = !prefs.showTitle;
    previewFrame.classList.toggle('is-transparent', prefs.background === 'transparent');
    renderMatrix();
    renderBlocksList();
    syncFieldAndScale();
    syncResetButton();
  }

  function exportPrefs() {
    return { ...prefs, mode: context.mode, viewportSize: { ...context.viewportSize } };
  }

  // ---------- preview ----------

  function measureStageBox() {
    const inner = stage.querySelector('.export-stage-inner');
    return {
      maxWidth: Math.max(inner.clientWidth, 320),
      maxHeight: Math.max(inner.clientHeight, 240),
    };
  }

  function schedulePreview() {
    if (!dialog.open) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => void renderPreviewNow(), PREVIEW_DEBOUNCE_MS);
  }

  async function renderPreviewNow() {
    if (!dialog.open) return;
    const token = ++previewToken;
    const box = dragState?.stageBox ?? measureStageBox();
    try {
      const result = await renderPreview({ prefs: exportPrefs(), maxWidth: box.maxWidth, maxHeight: box.maxHeight });
      if (token !== previewToken || !dialog.open) return;
      const { canvas } = result;
      if (activeCanvas && activeCanvas.width === canvas.width && activeCanvas.height === canvas.height && activeCanvas.isConnected) {
        const ctx = activeCanvas.getContext('2d');
        ctx.clearRect(0, 0, activeCanvas.width, activeCanvas.height);
        ctx.drawImage(canvas, 0, 0);
        activeCanvas._exportHitBoxes = canvas._exportHitBoxes;
        activeCanvas._exportLeaderHits = canvas._exportLeaderHits;
      } else {
        activeCanvas = canvas;
        canvas.className = 'export-preview-canvas';
        previewFrame.replaceChildren(canvas);
      }
      if (!dragState) status.textContent = readyStatus();
    } catch (error) {
      if (token !== previewToken || !dialog.open) return;
      const message = error?.message ?? 'Preview failed.';
      status.textContent = `Preview failed: ${message}`;
      onToast?.(`Preview failed: ${message}`, 'error');
    }
  }

  // ---------- export delivery ----------

  function setExportBusy(busy) {
    exportBusy = busy;
    saveButton.disabled = busy;
    copyButton.disabled = busy;
  }

  function flashCopied() {
    clearTimeout(copyFlashTimer);
    copyButton.replaceChildren(icon('check', { size: 15 }));
    copyFlashTimer = setTimeout(() => {
      copyFlashTimer = 0;
      copyButton.replaceChildren(icon('copy-plus', { size: 15 }));
    }, COPY_FLASH_MS);
  }

  async function runExport(action) {
    if (exportBusy) return;
    setExportBusy(true);
    const busyText = 'Exporting PNG…';
    status.textContent = busyText;
    try {
      const result = await renderExport({ prefs: exportPrefs() });
      const blob = await canvasToPngBlob(result.canvas);
      if (action === 'copy') {
        await copyPngBlobToClipboard(blob);
        status.textContent = 'Copied to clipboard';
        flashCopied();
        onToast?.('Exported PNG copied to clipboard.', 'success');
      } else {
        const filename = result.filename || `${sanitizeExportFilename(prefs.customTitle)}.png`;
        downloadPngBlob(blob, filename);
        status.textContent = `Saved ${filename}`;
        onToast?.(`Saved ${filename}`, 'success');
      }
    } catch (error) {
      const message = error?.message ?? 'Export failed.';
      status.textContent = message;
      onToast?.(message, 'error');
    } finally {
      setExportBusy(false);
      if (dialog.open && status.textContent === busyText) status.textContent = readyStatus();
    }
  }

  sync();

  return {
    open({
      mode = 'results',
      defaultTitle = '',
      viewportSize = { width: 1280, height: 720 },
      fields = [],
      activeFieldId = '',
      palettes = [],
      activePaletteId = '',
      scaleMode = 'global',
      hasPerBodyScale = false,
      paneNames = [],
      hasAnnotations = false,
      hasProbes = false,
      hasLoadArrows = false,
      hasReactionArrows = false,
      hasMarkers = false,
      hasMaterial = false,
      hasSetupOutlines = false,
      hasRigidWalls = false,
      hasLayerFrames = false,
      hasConnections = false,
      hasReferenceGuides = false,
      hasRunInfo = true,
      hasLegend = true,
      annotations = [],
      probes = [],
      initialOverrides = null,
      templates: incomingTemplates = [],
      activeTemplateId: incomingActiveTemplateId = null,
    } = {}) {
      templates = Array.isArray(incomingTemplates) ? incomingTemplates.slice() : [];
      activeTemplateId = typeof incomingActiveTemplateId === 'string' ? incomingActiveTemplateId : null;
      context = {
        mode,
        viewportSize: { width: viewportSize.width ?? 1280, height: viewportSize.height ?? 720 },
        fields: Array.isArray(fields) ? fields : [],
        activeFieldId: String(activeFieldId ?? ''),
        palettes: Array.isArray(palettes) ? palettes : [],
        activePaletteId: String(activePaletteId ?? ''),
        scaleMode: scaleMode === 'per-body' ? 'per-body' : 'global',
        hasPerBodyScale: Boolean(hasPerBodyScale),
        paneNames: Array.isArray(paneNames) ? paneNames : [],
        hasAnnotations,
        hasProbes,
        hasLoadArrows,
        hasReactionArrows,
        hasMarkers,
        hasMaterial,
        hasSetupOutlines,
        hasRigidWalls,
        hasLayerFrames,
        hasConnections,
        hasReferenceGuides,
        hasRunInfo,
        hasLegend,
        annotations: Array.isArray(annotations) ? annotations : [],
        probes: Array.isArray(probes) ? probes : [],
      };
      prefs.perViewHidden = {};
      prefs.perViewZoom = {};
      prefs.labelOffsets = {};
      prefs.leaderModes = {};
      prefs.axesOverrides = {};
      prefs.paneNames = {};
      prefs.layerColors = {};
      prefs.layerScales = {};
      prefs.margins = { top: 0, right: 0, bottom: 0, left: 0 };
      prefs.scalePos = null;
      prefs.overlayLegendPos = null;
      prefs.blockPositions = {};
      if (initialOverrides && typeof initialOverrides === 'object') {
        for (const [k, v] of Object.entries(initialOverrides)) {
          if (k in prefs && typeof v === 'boolean') prefs[k] = v;
        }
      }
      prefs.customTitle = String(defaultTitle ?? '');
      prefs.customSubtitle = '';
      titleInput.value = prefs.customTitle;
      subtitleInput.value = '';
      // Auto-apply the study's active saved export template (including on page reload).
      const activeTpl = activeTemplateId ? templates.find((t) => t.id === activeTemplateId) : null;
      if (activeTpl?.settings) applyTemplateSettings(activeTpl.settings);
      else activeTemplateId = null;
      renderTemplateControls();
      setExportBusy(false);
      sync();
      if (dialog.open) dialog.close();
      dialog.showModal();
      status.textContent = 'Rendering preview…';
      void renderPreviewNow();
    },
    close() {
      if (dialog.open) dialog.close();
    },
    isOpen() {
      return dialog.open;
    },
    refreshPreview() {
      if (dialog.open) schedulePreview();
    },
  };
}
