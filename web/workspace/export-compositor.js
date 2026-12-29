// Pure Export Layout & Canvas 2D Compositor for the Visual Exporter.
// Converts captured viewer canvases + scene metadata into a single PNG-ready
// canvas with optional title header, metadata footer, color scale legend,
// overlay legend, study-frame axis gizmo, callout labels, and multi-view or
// Compare layouts.

import { studyAxisEndpoints, STUDY_AXIS_COLORS } from '../viewer/study-axis-gizmo.js';

export const RESOLUTION_PRESETS = [
  { id: 'viewport', label: 'Viewport' },
  { id: '1080p', label: '1080p', width: 1920, height: 1080 },
  { id: '1440p', label: '1440p', width: 2560, height: 1440 },
  { id: '4k', label: '4K', width: 3840, height: 2160 },
  { id: 'custom', label: 'Custom' },
];

export const BACKGROUND_PRESETS = [
  { id: 'dark', label: 'Dark', fill: '#0f141a' },
  { id: 'light', label: 'Light', fill: '#f6f8fa' },
  { id: 'transparent', label: 'Transparent', fill: null },
];

export const COMPARE_LAYOUTS = [
  { id: 'horizontal', label: 'Horizontal' },
  { id: 'vertical', label: 'Vertical' },
];

function normalizeVec3(v) {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-12) || !Number.isFinite(len)) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

export const VIEW_PRESETS = [
  {
    id: 'current',
    label: 'Current',
    cells: [{ label: '', direction: null }],
  },
  {
    id: 'iso',
    label: 'Isometric',
    cells: [{ label: 'Isometric', direction: normalizeVec3([1.3, 1.05, 1.5]) }],
  },
  {
    id: 'opposing',
    label: 'Opposing',
    cells: [
      { label: 'Front Iso', direction: normalizeVec3([1.3, 1.05, 1.5]) },
      { label: 'Rear Iso', direction: normalizeVec3([-1.3, -1.05, 0.9]) },
    ],
  },
  {
    id: 'triOrtho',
    label: 'Tri-Ortho',
    cells: [
      { label: 'Front (+Y)', direction: [0, 1, 0] },
      { label: 'Right (+X)', direction: [1, 0, 0] },
      { label: 'Top (+Z)', direction: [0, 0, 1] },
    ],
  },
  {
    id: 'ortho4',
    label: 'Ortho 4',
    cells: [
      { label: 'Front (+Y)', direction: [0, 1, 0] },
      { label: 'Right (+X)', direction: [1, 0, 0] },
      { label: 'Top (+Z)', direction: [0, 0, 1] },
      { label: 'Isometric', direction: normalizeVec3([1.3, 1.05, 1.5]) },
    ],
  },
  {
    id: 'sixView',
    label: '6-View',
    cells: [
      { label: '+X', direction: [1, 0, 0] },
      { label: '-X', direction: [-1, 0, 0] },
      { label: '+Y', direction: [0, 1, 0] },
      { label: '-Y', direction: [0, -1, 0] },
      { label: '+Z', direction: [0, 0, 1] },
      { label: '-Z', direction: [0, 0, -1] },
    ],
  },
];

const MIN_WIDTH = 320;
const MAX_WIDTH = 7680;
const MIN_HEIGHT = 240;
const MAX_HEIGHT = 4320;

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

/**
 * Resolve final output pixel dimensions for an export preset.
 * @param {string} presetId
 * @param {{width?: number, height?: number}} viewportSize
 * @param {number} customWidth
 * @param {number} customHeight
 * @returns {{width: number, height: number}}
 */
export function resolveExportDimensions(
  presetId,
  viewportSize = { width: 1280, height: 720 },
  customWidth = 1920,
  customHeight = 1080,
) {
  if (presetId === 'viewport') {
    return {
      width: clampInt(viewportSize?.width, MIN_WIDTH, MAX_WIDTH, 1280),
      height: clampInt(viewportSize?.height, MIN_HEIGHT, MAX_HEIGHT, 720),
    };
  }
  if (presetId === 'custom') {
    return {
      width: clampInt(customWidth, MIN_WIDTH, MAX_WIDTH, 1920),
      height: clampInt(customHeight, MIN_HEIGHT, MAX_HEIGHT, 1080),
    };
  }
  const preset = RESOLUTION_PRESETS.find((item) => item.id === presetId);
  if (preset?.width && preset?.height) {
    return { width: preset.width, height: preset.height };
  }
  return { width: 1920, height: 1080 };
}

/**
 * Resolve preview canvas pixel dimensions that preserve the full export aspect ratio
 * using a single uniform scale (never independently clamping width/height).
 * @param {{width?: number, height?: number}} full
 * @param {number} maxWidth
 * @param {number} maxHeight
 * @returns {{width: number, height: number, scale: number}}
 */
export function resolvePreviewDimensions(
  full,
  maxWidth = 1080,
  maxHeight = 720,
) {
  const fullW = Math.max(1, Math.round(Number(full?.width) || 1280));
  const fullH = Math.max(1, Math.round(Number(full?.height) || 720));
  const boundW = Math.max(1, Math.round(Number(maxWidth) || 1080));
  const boundH = Math.max(1, Math.round(Number(maxHeight) || 720));
  const scale = Math.min(1, boundW / fullW, boundH / fullH);
  return {
    width: Math.max(1, Math.round(fullW * scale)),
    height: Math.max(1, Math.round(fullH * scale)),
    scale,
  };
}

function chooseGrid(viewCount, rectW, rectH) {
  if (viewCount <= 1) return { cols: 1, rows: 1 };
  const tall = rectH > rectW * 1.15;
  if (viewCount === 2) return tall ? { cols: 1, rows: 2 } : { cols: 2, rows: 1 };
  if (viewCount === 3) return tall ? { cols: 1, rows: 3 } : { cols: 3, rows: 1 };
  if (viewCount === 4) {
    if (rectH > rectW * 2.2) return { cols: 1, rows: 4 };
    if (rectW > rectH * 2.5) return { cols: 4, rows: 1 };
    return { cols: 2, rows: 2 };
  }
  if (rectH > rectW * 2.8) return { cols: 1, rows: 6 };
  if (rectW > rectH * 3.0) return { cols: 6, rows: 1 };
  return tall ? { cols: 2, rows: 3 } : { cols: 3, rows: 2 };
}

function clampMarginPct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(35, n));
}

/**
 * Compute non-overlapping header, footer, shoulder margins, pane, and view-cell rectangles.
 */
export function computeMultiViewLayout({
  width,
  height,
  viewCount = 1,
  paneCount = 1,
  compareLayout = 'horizontal',
  hasHeader = false,
  hasFooter = false,
  margins = null,
}) {
  const safeW = Math.max(1, Math.round(Number(width) || 1280));
  const safeH = Math.max(1, Math.round(Number(height) || 720));
  const safeViews = Math.max(1, Math.round(Number(viewCount) || 1));
  const safePanes = Math.max(1, Math.min(2, Math.round(Number(paneCount) || 1)));
  const scale = Math.max(0.6, Math.min(2.5, Math.min(safeW, safeH) / 900));

  const pad = Math.round(14 * scale);
  const gap = Math.round(10 * scale);
  const headerH = hasHeader ? Math.round(46 * scale) : 0;
  const footerH = 0;

  const headerRect = headerH > 0 ? { x: 0, y: 0, w: safeW, h: headerH } : null;
  const footerRect = null;

  const availW = safeW;
  const availH = Math.max(1, safeH - headerH - footerH);
  const marginTop = Math.round(availH * clampMarginPct(margins?.top) / 100);
  const marginBottom = Math.round(availH * clampMarginPct(margins?.bottom) / 100);
  const marginLeft = Math.round(availW * clampMarginPct(margins?.left) / 100);
  const marginRight = Math.round(availW * clampMarginPct(margins?.right) / 100);

  const contentX = marginLeft;
  const contentY = headerH + marginTop;
  const contentW = Math.max(Math.round(availW * 0.25), availW - marginLeft - marginRight);
  const contentH = Math.max(Math.round(availH * 0.25), availH - marginTop - marginBottom);

  const marginRects = {
    top: marginTop > 0 ? { x: 0, y: headerH, w: safeW, h: marginTop } : null,
    bottom: marginBottom > 0 ? { x: 0, y: contentY + contentH, w: safeW, h: Math.max(0, safeH - (contentY + contentH)) } : null,
    left: marginLeft > 0 ? { x: 0, y: contentY, w: marginLeft, h: contentH } : null,
    right: marginRight > 0 ? { x: contentX + contentW, y: contentY, w: Math.max(0, safeW - (contentX + contentW)), h: contentH } : null,
  };

  const paneRects = [];
  if (safePanes === 1) {
    paneRects.push({ x: contentX, y: contentY, w: contentW, h: contentH });
  } else if (compareLayout === 'vertical') {
    const vertGap = Math.round(4 * scale);
    const availableH = Math.max(2, contentH - vertGap);
    const h1 = Math.floor(availableH / 2);
    const h2 = availableH - h1;
    paneRects.push({ x: contentX, y: contentY, w: contentW, h: h1 });
    paneRects.push({ x: contentX, y: contentY + h1 + vertGap, w: contentW, h: h2 });
  } else {
    const availableW = Math.max(2, contentW - gap);
    const w1 = Math.floor(availableW / 2);
    const w2 = availableW - w1;
    paneRects.push({ x: contentX, y: contentY, w: w1, h: contentH });
    paneRects.push({ x: contentX + w1 + gap, y: contentY, w: w2, h: contentH });
  }

  const labelHeight = safePanes > 1 ? Math.round(30 * scale) : 0;
  const panes = paneRects.map((rect) => {
    const innerX = rect.x + (safePanes > 1 ? Math.round(pad * 0.4) : 0);
    const innerY = rect.y + labelHeight;
    const innerW = Math.max(1, rect.w - (safePanes > 1 ? Math.round(pad * 0.8) : 0));
    const innerH = Math.max(1, rect.h - labelHeight);
    const { cols, rows } = chooseGrid(safeViews, innerW, innerH);
    const cellGap = safeViews > 1 ? Math.max(4, Math.round(8 * scale)) : 0;
    const cellW = Math.max(1, Math.floor((innerW - cellGap * (cols - 1)) / cols));
    const cellH = Math.max(1, Math.floor((innerH - cellGap * (rows - 1)) / rows));
    const cells = [];
    for (let i = 0; i < safeViews; i += 1) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      cells.push({
        x: innerX + col * (cellW + cellGap),
        y: innerY + row * (cellH + cellGap),
        w: cellW,
        h: cellH,
      });
    }
    return { rect, labelHeight, cells };
  });

  return {
    headerRect,
    footerRect,
    marginRects,
    contentRect: { x: contentX, y: contentY, w: contentW, h: contentH },
    panes,
    scale,
  };
}

/**
 * Sanitize a user-provided label into a safe cross-platform filename base (without .png).
 */
export function sanitizeExportFilename(raw, fallback = 'probably-converges-export') {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 96);
  return cleaned || fallback;
}

export function formatExportTimestamp(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function getTheme(background) {
  if (background === 'light') {
    return {
      isLight: true,
      isTransparent: false,
      bg: '#f6f8fa',
      cardBg: 'rgba(255, 255, 255, 0.9)',
      cardBorder: 'rgba(15, 23, 42, 0.14)',
      barBg: 'rgba(255, 255, 255, 0.92)',
      divider: 'rgba(15, 23, 42, 0.14)',
      text: '#0f172a',
      muted: '#475569',
      accent: '#059669',
      pillBg: 'rgba(15, 23, 42, 0.06)',
    };
  }
  if (background === 'transparent') {
    return {
      isLight: false,
      isTransparent: true,
      bg: null,
      cardBg: 'rgba(17, 21, 26, 0.88)',
      cardBorder: 'rgba(148, 163, 184, 0.28)',
      barBg: 'rgba(17, 21, 26, 0.84)',
      divider: 'rgba(148, 163, 184, 0.26)',
      text: '#e6edf3',
      muted: '#9fb0c2',
      accent: '#10b981',
      pillBg: 'rgba(255, 255, 255, 0.07)',
    };
  }
  return {
    isLight: false,
    isTransparent: false,
    bg: '#0f141a',
    cardBg: 'rgba(21, 27, 35, 0.9)',
    cardBorder: 'rgba(148, 163, 184, 0.22)',
    barBg: 'rgba(17, 21, 26, 0.94)',
    divider: 'rgba(148, 163, 184, 0.18)',
    text: '#e6edf3',
    muted: '#94a3b8',
    accent: '#10b981',
    pillBg: 'rgba(255, 255, 255, 0.06)',
  };
}

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function formatScaleNumber(value, peerMax = null) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  const abs = Math.abs(num);
  if (abs === 0) return '0';
  const refMax = Number.isFinite(Number(peerMax)) ? Math.abs(Number(peerMax)) : 0;
  if (abs < 1e-5 || (refMax > 0 && abs / refMax < 1e-3)) return '≈0';
  if (abs >= 1000) return num.toFixed(0);
  if (abs >= 100) return num.toFixed(1);
  if (abs >= 1) return num.toFixed(2).replace(/\.?0+$/, '');
  return Number(num.toPrecision(2)).toString();
}

const FONT_STACK = 'Inter, "Segoe UI", system-ui, -apple-system, sans-serif';

function drawImageContained(ctx, img, x, y, w, h) {
  const srcW = img.width || 1;
  const srcH = img.height || 1;
  const srcAspect = srcW / srcH;
  const dstAspect = w / h;
  let drawW = w;
  let drawH = h;
  let drawX = x;
  let drawY = y;
  if (srcAspect > dstAspect) {
    drawH = w / srcAspect;
    drawY = y + (h - drawH) / 2;
  } else if (srcAspect < dstAspect) {
    drawW = h * srcAspect;
    drawX = x + (w - drawW) / 2;
  }
  ctx.drawImage(img, drawX, drawY, drawW, drawH);
  return { x: drawX, y: drawY, w: drawW, h: drawH, scaleX: drawW / srcW, scaleY: drawH / srcH };
}

function drawAxisGizmo(ctx, quaternion, cx, cy, radius, theme, { showLabels = true, colorOverride = null } = {}) {
  if (!Array.isArray(quaternion) || quaternion.length !== 4) return;
  let endpoints;
  try {
    endpoints = studyAxisEndpoints(quaternion);
  } catch {
    return;
  }
  const labels = ['X', 'Y', 'Z'];
  endpoints.sort((a, b) => a.depth - b.depth);
  const strokeW = Math.max(1.4, radius * 0.068);
  const arrowLen = Math.max(5.5, radius * 0.28);
  const arrowHalfW = Math.max(2.6, radius * 0.13);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const ep of endpoints) {
    const color = colorOverride || STUDY_AXIS_COLORS[ep.axis] || theme.muted;
    const ex = ep.x * radius;
    const ey = ep.y * radius;
    ctx.globalAlpha = ep.depth < -0.75 ? 0.45 : ep.sign > 0 ? 1 : 0.55;
    ctx.strokeStyle = color;
    ctx.lineWidth = strokeW;

    const projLen = Math.hypot(ep.x, ep.y);
    if (ep.sign > 0 && projLen > 0.18) {
      const ux = ep.x / projLen;
      const uy = ep.y / projLen;
      const headLen = Math.min(arrowLen, Math.hypot(ex, ey) * 0.65);
      const baseX = ex - ux * headLen;
      const baseY = ey - uy * headLen;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(baseX, baseY);
      ctx.stroke();

      // Filled triangular arrowhead pointing outward along the +axis
      const px = -uy * arrowHalfW;
      const py = ux * arrowHalfW;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(baseX + px, baseY + py);
      ctx.lineTo(baseX - px, baseY - py);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    }

    if (showLabels && ep.sign > 0) {
      const labelDist = radius + Math.max(9, radius * 0.34);
      const lx = ep.x * labelDist;
      const ly = ep.y * labelDist;
      ctx.font = `700 ${Math.max(9.5, Math.round(radius * 0.34))}px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = color;
      ctx.fillText(labels[ep.axis], lx, ly);
    }
  }
  ctx.restore();
}

function rectOverlapArea(a, b, pad = 0) {
  const ox = Math.min(a.x + a.w + pad, b.x + b.w + pad) - Math.max(a.x - pad, b.x - pad);
  const oy = Math.min(a.y + a.h + pad, b.y + b.h + pad) - Math.max(a.y - pad, b.y - pad);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function drawProjectedLabels(ctx, labels, drawRect, scale, options, theme, {
  modelBox = null,
  isPreset = false,
  avoidRects = [],
  hiddenIds = null,
  labelOffsets = null,
  leaderModes = null,
  hitBoxes = null,
  leaderHits = null,
  paneIdx = 0,
  viewIdx = 0,
  layerColors = null,
  layerScales = null,
} = {}) {
  if (!Array.isArray(labels) || !labels.length) return;
  const compactFactor = isPreset ? Math.max(0.72, Math.min(1, Math.min(drawRect.w, drawRect.h) / 560)) : 1;
  const baseLabelScale = scale * compactFactor;
  const edgePad = Math.max(6, Math.round(10 * scale));

  // Transform projected model box from capture canvas coords into cell draw coords.
  const box = modelBox ? {
    x: drawRect.x + modelBox.minX * drawRect.scaleX,
    y: drawRect.y + modelBox.minY * drawRect.scaleY,
    w: modelBox.w * drawRect.scaleX,
    h: modelBox.h * drawRect.scaleY,
    cx: drawRect.x + modelBox.cx * drawRect.scaleX,
    cy: drawRect.y + modelBox.cy * drawRect.scaleY,
  } : null;

  const placed = Array.isArray(avoidRects) ? [...avoidRects] : [];
  ctx.save();
  for (const item of labels) {
    if (item.isAnnotation && !options.annotations) continue;
    if (!item.isAnnotation && !options.probes) continue;
    if (hiddenIds && item.id && hiddenIds.has(item.id)) continue;
    const itemScaleRaw = Number(item.isAnnotation ? layerScales?.annotations : layerScales?.probes);
    const itemScaleMul = Number.isFinite(itemScaleRaw) ? Math.max(0.5, Math.min(2.5, itemScaleRaw)) : 1;
    const labelScale = baseLabelScale * itemScaleMul;
    const fontSize = Math.max(9.5, Math.round(11.5 * labelScale));
    const subSize = Math.max(8.5, Math.round(10.5 * labelScale));
    const padX = Math.max(5, Math.round(8 * labelScale));
    const padY = Math.max(3, Math.round(5 * labelScale));
    const lineH = Math.max(11, Math.round(14 * labelScale));
    const gap = Math.max(10, Math.round(16 * labelScale));
    const rawX = drawRect.x + item.x * drawRect.scaleX;
    const rawY = drawRect.y + item.y * drawRect.scaleY;
    const ax = Number.isFinite(item.anchorX) ? drawRect.x + item.anchorX * drawRect.scaleX : rawX;
    const ay = Number.isFinite(item.anchorY) ? drawRect.y + item.anchorY * drawRect.scaleY : rawY;
    const accent = (item.id && layerColors?.[item.id])
      || (item.isAnnotation ? layerColors?.annotations : layerColors?.probes)
      || item.color
      || (item.isAnnotation ? '#a3e635' : '#f59e0b');
    const lines = Array.isArray(item.lines) ? item.lines.filter(Boolean) : [];

    ctx.font = `600 ${fontSize}px ${FONT_STACK}`;
    let textW = ctx.measureText(item.name || '').width;
    ctx.font = `400 ${subSize}px ${FONT_STACK}`;
    for (const line of lines) {
      textW = Math.max(textW, ctx.measureText(String(line)).width);
    }
    const maxAllowedW = Math.max(48, Math.min(drawRect.w - edgePad * 2, Math.max(96, drawRect.w * 0.42)));
    const boxW = Math.ceil(Math.min(maxAllowedW, textW + padX * 2));
    const totalLines = (item.name ? 1 : 0) + lines.length;
    const boxH = Math.ceil(Math.max(1, totalLines) * lineH + padY * 2);

    const minBX = drawRect.x + edgePad;
    const maxBX = Math.max(minBX, drawRect.x + drawRect.w - boxW - edgePad);
    const minBY = drawRect.y + edgePad;
    const maxBY = Math.max(minBY, drawRect.y + drawRect.h - boxH - edgePad);
    const clampX = (v) => Math.max(minBX, Math.min(maxBX, v));
    const clampY = (v) => Math.max(minBY, Math.min(maxBY, v));

    let bx = clampX(item.flipLeft ? rawX - boxW : rawX);
    let by = clampY(rawY - boxH / 2);

    const manualOffset = item.id && labelOffsets?.[item.id];
    if (manualOffset && Number.isFinite(manualOffset.dx) && Number.isFinite(manualOffset.dy)) {
      bx = clampX(ax + manualOffset.dx * drawRect.w - boxW / 2);
      by = clampY(ay + manualOffset.dy * drawRect.h - boxH / 2);
    } else if (isPreset || (box && rectOverlapArea({ x: bx, y: by, w: boxW, h: boxH }, box, 2) > 0)) {
      const preferLeft = box ? ax < box.cx : Boolean(item.flipLeft);
      const preferUp = box ? ay < box.cy : ay < drawRect.y + drawRect.h * 0.5;
      const candidates = [];
      // Default offset position
      candidates.push({ x: clampX(bx), y: clampY(by) });
      // Outward positions clear of the projected model bounding box
      if (box) {
        const leftClear = clampX(box.x - gap - boxW);
        const rightClear = clampX(box.x + box.w + gap);
        const topClear = clampY(box.y - gap - boxH);
        const bottomClear = clampY(box.y + box.h + gap);
        const primaryX = preferLeft ? leftClear : rightClear;
        const secondaryX = preferLeft ? rightClear : leftClear;
        const primaryY = preferUp ? topClear : bottomClear;
        const secondaryY = preferUp ? bottomClear : topClear;
        candidates.push(
          { x: primaryX, y: clampY(ay - boxH / 2) },
          { x: clampX(ax - boxW / 2), y: primaryY },
          { x: primaryX, y: primaryY },
          { x: secondaryX, y: clampY(ay - boxH / 2) },
          { x: clampX(ax - boxW / 2), y: secondaryY },
          { x: primaryX, y: secondaryY },
        );
      }

      let best = candidates[0];
      let bestScore = Infinity;
      for (const cand of candidates) {
        const r = { x: cand.x, y: cand.y, w: boxW, h: boxH };
        const modelOv = box ? rectOverlapArea(r, box, 4) : 0;
        let labelOv = 0;
        for (const p of placed) labelOv += rectOverlapArea(r, p, 4);
        const dist = Math.hypot((cand.x + boxW / 2) - ax, (cand.y + boxH / 2) - ay);
        const score = modelOv * 100 + labelOv * 80 + dist * 0.25;
        if (score < bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      bx = best.x;
      by = best.y;

      // Gentle vertical nudge if still overlapping an already-placed label
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const r = { x: bx, y: by, w: boxW, h: boxH };
        const hit = placed.find((p) => rectOverlapArea(r, p, 3) > 0);
        if (!hit) break;
        const nextY = (by + boxH / 2) < (hit.y + hit.h / 2) ? hit.y - boxH - 6 : hit.y + hit.h + 6;
        by = clampY(nextY);
      }
    }

    placed.push({ x: bx, y: by, w: boxW, h: boxH });
    if (hitBoxes && item.id) {
      hitBoxes.push({
        id: item.id,
        paneIdx,
        viewIdx,
        x: bx,
        y: by,
        w: boxW,
        h: boxH,
        ax,
        ay,
        cellX: drawRect.x,
        cellY: drawRect.y,
        cellW: Math.max(1, drawRect.w),
        cellH: Math.max(1, drawRect.h),
        hasManual: Boolean(manualOffset),
      });
    }

    // Leader connecting cleanly to the nearest outer edge of the label
    // without ever crossing through or behind the label text.
    // Supports right-click cycling between:
    //   'vh'     — vertical exit from anchor, then horizontal to label edge (default)
    //   'hv'     — horizontal exit from anchor, then vertical to label edge
    //   'direct' — straight diagonal line from anchor to nearest label edge
    const textLeft = bx + padX;
    const textRight = bx + boxW - padX;
    const textMidY = by + boxH / 2;
    const labelMidX = bx + boxW / 2;
    const gapPx = Math.max(3, 4 * labelScale);
    const leaderMode = (item.id && leaderModes?.[item.id]) || 'vh';
    let pts = null;
    if (leaderMode === 'hv') {
      const targetY = ay < textMidY ? by : by + boxH;
      const targetX = Math.max(textLeft, Math.min(textRight, labelMidX));
      pts = [
        { x: ax, y: ay },
        { x: targetX, y: ay },
        { x: targetX, y: targetY },
      ];
    } else if (leaderMode === 'direct') {
      const targetX = ax < textLeft ? textLeft - gapPx : ax > textRight ? textRight + gapPx : ax;
      const targetY = ax < textLeft || ax > textRight
        ? textMidY
        : (ay < textMidY ? by : by + boxH);
      if (Math.hypot(targetX - ax, targetY - ay) > 4) {
        pts = [
          { x: ax, y: ay },
          { x: targetX, y: targetY },
        ];
      }
    } else if (ax < textLeft) {
      pts = [
        { x: ax, y: ay },
        { x: ax, y: textMidY },
        { x: textLeft - gapPx, y: textMidY },
      ];
    } else if (ax > textRight) {
      pts = [
        { x: ax, y: ay },
        { x: ax, y: textMidY },
        { x: textRight + gapPx, y: textMidY },
      ];
    } else {
      const targetY = ay < textMidY ? by : by + boxH;
      if (Math.abs(targetY - ay) > 4) {
        pts = [
          { x: ax, y: ay },
          { x: ax, y: targetY },
        ];
      }
    }
    if (pts && pts.length >= 2) {
      ctx.strokeStyle = accent;
      ctx.lineWidth = Math.max(1, 1.25 * labelScale);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(ax, ay, Math.max(2, 2.5 * labelScale), 0, Math.PI * 2);
      ctx.fill();
      if (leaderHits && item.id) {
        leaderHits.push({
          id: item.id,
          paneIdx,
          viewIdx,
          mode: leaderMode,
          points: pts,
        });
      }
    }

    // Minimalist engineering callout: no container pill, clean text with subtle
    // contrast halo so labels stay readable on dark, light, or transparent PNGs.
    const lAlign = item.align === 'center' ? 'center' : item.align === 'right' ? 'right' : 'left';
    const textMaxW = boxW - padX * 2;
    const tx = lAlign === 'center' ? bx + boxW / 2 : lAlign === 'right' ? bx + boxW - padX : bx + padX;
    let ty = by + padY + lineH * 0.72;
    ctx.textAlign = lAlign;
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(2.5, 3 * labelScale);
    ctx.strokeStyle = theme.isLight ? 'rgba(246, 248, 250, 0.92)' : 'rgba(15, 20, 26, 0.85)';
    if (item.name) {
      ctx.font = `600 ${fontSize}px ${FONT_STACK}`;
      if (!theme.isTransparent) ctx.strokeText(item.name, tx, ty, textMaxW);
      ctx.fillStyle = accent;
      ctx.fillText(item.name, tx, ty, textMaxW);
      ty += lineH;
    }
    ctx.font = `400 ${subSize}px ${FONT_STACK}`;
    ctx.fillStyle = theme.text;
    for (const line of lines) {
      if (!theme.isTransparent) ctx.strokeText(String(line), tx, ty, textMaxW);
      ctx.fillText(String(line), tx, ty, textMaxW);
      ty += lineH;
    }
  }
  ctx.restore();
}

function scaleCardRect(scaleMeta, rect, uiScale, scalePos = null, ctx = null) {
  if (!scaleMeta || !Array.isArray(scaleMeta.paletteStops) || scaleMeta.paletteStops.length < 2) return null;
  const margin = Math.round(16 * uiScale);
  const maxW = Math.max(1, rect.w - margin * 2);
  const maxH = Math.max(1, rect.h - margin * 2);
  const isInline = scaleMeta.align === 'inline';
  const barW = Math.min(maxW, Math.round(Math.min(220 * uiScale, Math.max(150 * uiScale, rect.w * 0.2))));
  let labelW = 0;
  let gap = 0;
  if (isInline) {
    const label = scaleMeta.unit ? `${scaleMeta.label} · ${scaleMeta.unit}` : scaleMeta.label;
    gap = Math.round(10 * uiScale);
    if (ctx) {
      ctx.save();
      ctx.font = `600 ${Math.round(11.5 * uiScale)}px ${FONT_STACK}`;
      labelW = Math.ceil(ctx.measureText(label).width);
      ctx.restore();
    } else {
      labelW = Math.ceil(label.length * 6.5 * uiScale);
    }
  }
  const w = Math.min(maxW, isInline ? labelW + gap + barW : barW);
  const h = Math.min(maxH, Math.round((isInline ? 28 : 48) * uiScale));
  if (scalePos && Number.isFinite(scalePos.x) && Number.isFinite(scalePos.y)) {
    const x = Math.max(rect.x + 6, Math.min(rect.x + rect.w - w - 6, rect.x + scalePos.x * rect.w - w / 2));
    const y = Math.max(rect.y + 6, Math.min(rect.y + rect.h - h - 6, rect.y + scalePos.y * rect.h - h / 2));
    return { x, y, w, h, isInline, labelW, gap, barW: Math.max(1, isInline ? w - labelW - gap : w) };
  }
  const defaultY = rect.y + margin + (rect.defaultInsetY ?? 0);
  const y = Math.max(rect.y + 6, Math.min(rect.y + rect.h - h - 6, defaultY));
  return { x: rect.x + margin, y, w, h, isInline, labelW, gap, barW: Math.max(1, isInline ? w - labelW - gap : w) };
}

function drawScaleCard(ctx, scaleMeta, rect, uiScale, theme, scalePos = null, hitBoxes = null, dragRect = null) {
  const sr = scaleCardRect(scaleMeta, rect, uiScale, scalePos, ctx);
  if (!sr) return null;
  if (hitBoxes) {
    const coordRect = dragRect ?? rect;
    hitBoxes.push({
      id: '__scale__',
      isScale: true,
      paneIdx: 0,
      viewIdx: 0,
      x: sr.x,
      y: sr.y,
      w: sr.w,
      h: sr.h,
      ax: coordRect.x,
      ay: coordRect.y,
      cellX: coordRect.x,
      cellY: coordRect.y,
      cellW: Math.max(1, coordRect.w),
      cellH: Math.max(1, coordRect.h),
      hasManual: Boolean(scalePos),
    });
  }

  ctx.save();
  const label = scaleMeta.unit ? `${scaleMeta.label} · ${scaleMeta.unit}` : scaleMeta.label;
  const barH = Math.round(9 * uiScale);
  const barX = sr.isInline ? sr.x + sr.labelW + sr.gap : sr.x;
  const barY = sr.isInline ? sr.y + Math.round(1 * uiScale) : sr.y + Math.round(18 * uiScale);
  const barW = sr.barW;

  ctx.font = `600 ${Math.round(11.5 * uiScale)}px ${FONT_STACK}`;
  ctx.fillStyle = theme.text;
  if (sr.isInline) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, sr.x, barY + barH / 2, sr.labelW);
  } else {
    const sAlign = scaleMeta.align === 'center' ? 'center' : scaleMeta.align === 'right' ? 'right' : 'left';
    const sLabelX = sAlign === 'center' ? sr.x + sr.w / 2 : sAlign === 'right' ? sr.x + sr.w : sr.x;
    ctx.textAlign = sAlign;
    ctx.textBaseline = 'top';
    ctx.fillText(label, sLabelX, sr.y, sr.w);
  }

  const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
  for (const s of scaleMeta.paletteStops) {
    grad.addColorStop(Math.max(0, Math.min(1, Number(s.stop) || 0)), s.color);
  }
  roundRect(ctx, barX, barY, barW, barH, 3 * uiScale);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.font = `500 ${Math.round(10.5 * uiScale)}px ${FONT_STACK}`;
  ctx.fillStyle = theme.muted;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(formatScaleNumber(scaleMeta.min, scaleMeta.max), barX, barY + barH + Math.round(4 * uiScale));
  ctx.textAlign = 'right';
  const maxText = scaleMeta.clamped ? `${formatScaleNumber(scaleMeta.max)} (clamped)` : formatScaleNumber(scaleMeta.max);
  ctx.fillText(maxText, barX + barW, barY + barH + Math.round(4 * uiScale));
  ctx.restore();
}

function visibleOverlayLegendEntries(entries) {
  return Array.isArray(entries) ? entries.filter((entry) => entry && entry.visible !== false) : [];
}

function overlayLegendRowHeight(uiScale) {
  return Math.round(18 * uiScale);
}

function drawOverlayLegendCard(ctx, entries, rect, uiScale, theme, legendPos = null, legendAlign = 'left', hitBoxes = null) {
  const shown = visibleOverlayLegendEntries(entries);
  if (!shown.length) return;
  const fontSize = Math.round(11 * uiScale);
  const rowH = overlayLegendRowHeight(uiScale);
  const symW = Math.round(16 * uiScale);
  const symGap = Math.round(6 * uiScale);
  const swatchW = Math.max(2, Math.round(4.8 * uiScale));
  const swatchH = Math.max(4, Math.round(7.5 * uiScale));
  const swatchGap = Math.max(1, Math.round(2 * uiScale));
  const swatchStripWidth = (entry) => {
    const swatches = Array.isArray(entry.swatches) && entry.swatches.length > 1 ? entry.swatches : null;
    if (!swatches) return 0;
    return swatches.length * swatchW + (swatches.length - 1) * swatchGap;
  };

  ctx.save();
  ctx.font = `500 ${fontSize}px ${FONT_STACK}`;
  let maxText = 0;
  let symbolColW = symW;
  for (const entry of shown) {
    maxText = Math.max(maxText, ctx.measureText(entry.label || '').width);
    symbolColW = Math.max(symbolColW, swatchStripWidth(entry));
  }
  const margin = Math.round(16 * uiScale);
  const maxBlockW = Math.max(1, rect.w - margin * 2);
  const blockW = Math.min(maxBlockW, Math.ceil(symbolColW + symGap + maxText));
  const blockH = Math.ceil(shown.length * rowH);
  const maxLabelW = Math.max(1, blockW - symbolColW - symGap);
  let x;
  let y;
  if (legendPos && Number.isFinite(legendPos.x) && Number.isFinite(legendPos.y)) {
    x = Math.max(rect.x + 6, Math.min(rect.x + rect.w - blockW - 6, rect.x + legendPos.x * rect.w - blockW / 2));
    y = Math.max(rect.y + 6, Math.min(rect.y + rect.h - blockH - 6, rect.y + legendPos.y * rect.h - blockH / 2));
  } else {
    x = Math.max(rect.x + 6, rect.x + rect.w - blockW - margin);
    y = Math.max(rect.y + 6, rect.y + rect.h - blockH - margin);
  }

  if (hitBoxes) {
    hitBoxes.push({
      id: '__overlay_legend__',
      isOverlayLegend: true,
      paneIdx: 0,
      viewIdx: 0,
      x,
      y,
      w: blockW,
      h: blockH,
      ax: rect.x,
      ay: rect.y,
      cellX: rect.x,
      cellY: rect.y,
      cellW: Math.max(1, rect.w),
      cellH: Math.max(1, rect.h),
      hasManual: Boolean(legendPos),
    });
  }

  const alignRight = legendAlign === 'right';
  shown.forEach((entry, i) => {
    const cy = y + i * rowH + rowH / 2;
    const swatches = Array.isArray(entry.swatches) && entry.swatches.length > 1 ? entry.swatches : null;
    if (swatches) {
      const stripW = swatchStripWidth(entry);
      const stripX = alignRight ? x + blockW - stripW : x;
      swatches.forEach((swatch, swatchIdx) => {
        const swatchColor = typeof swatch === 'string' ? swatch : swatch?.color;
        ctx.fillStyle = swatchColor || entry.color || theme.accent;
        ctx.fillRect(
          stripX + swatchIdx * (swatchW + swatchGap),
          cy - swatchH / 2,
          swatchW,
          swatchH,
        );
      });
    } else {
      const sx = alignRight ? x + blockW - symW / 2 : x + symW / 2;
      const color = entry.color || theme.accent;
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.2, 1.5 * uiScale);

      if (entry.symbol === 'arrow') {
        const half = Math.round(5 * uiScale);
        ctx.beginPath();
        ctx.moveTo(sx + half, cy);
        ctx.lineTo(sx - half, cy);
        ctx.moveTo(sx - half + 3.5 * uiScale, cy - 3 * uiScale);
        ctx.lineTo(sx - half, cy);
        ctx.lineTo(sx - half + 3.5 * uiScale, cy + 3 * uiScale);
        ctx.stroke();
      } else if (entry.symbol === 'square') {
        const s = Math.round(7.5 * uiScale);
        ctx.fillRect(sx - s / 2, cy - s / 2, s, s);
      } else if (entry.symbol === 'probe') {
        ctx.beginPath();
        ctx.arc(sx, cy, Math.round(3.8 * uiScale), 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sx, cy, Math.round(1.5 * uiScale), 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(sx, cy, Math.round(3.8 * uiScale), 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.textAlign = alignRight ? 'right' : 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = theme.text;
    const tx = alignRight ? x + blockW - symbolColW - symGap : x + symbolColW + symGap;
    ctx.fillText(entry.label || '', tx, cy + 0.5, maxLabelW);
  });
  ctx.restore();
}

function drawDraggableSheetBlocks(ctx, blocks, rect, uiScale, theme, blockPositions = null, hitBoxes = null, bottomOffset = 0) {
  if (!Array.isArray(blocks) || !blocks.length) return;
  const labelSize = Math.round(9.5 * uiScale);
  const valSize = Math.round(11.5 * uiScale);
  const padX = Math.round(8 * uiScale);
  const padY = Math.round(5 * uiScale);
  const margin = Math.round(16 * uiScale);
  const lineH = Math.round(valSize * 1.28);

  ctx.save();
  blocks.forEach((block, idx) => {
    if (!block?.id || !block?.value) return;
    const lines = String(block.value).split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return;
    ctx.font = `600 ${labelSize}px ${FONT_STACK}`;
    const lw = block.label ? ctx.measureText(block.label.toUpperCase()).width : 0;
    ctx.font = `600 ${valSize}px ${FONT_STACK}`;
    let vw = 0;
    for (const line of lines) vw = Math.max(vw, ctx.measureText(line).width);
    const isInline = block.align === 'inline' && Boolean(block.label) && lines.length === 1;
    const labelGap = Math.round(6 * uiScale);
    const maxBw = Math.max(1, rect.w - margin * 2);
    const bw = Math.min(
      maxBw,
      Math.ceil((isInline ? lw + labelGap + vw : Math.max(lw, vw)) + padX * 2),
    );
    const maxTextW = Math.max(1, bw - padX * 2);
    const bh = Math.ceil(
      isInline
        ? lineH + padY * 2
        : (block.label ? labelSize + Math.round(2 * uiScale) : 0) + lines.length * lineH + padY * 2,
    );

    const pos = blockPositions?.[block.id];
    let x;
    let y;
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      x = Math.max(rect.x + 6, Math.min(rect.x + rect.w - bw - 6, rect.x + pos.x * rect.w - bw / 2));
      y = Math.max(rect.y + 6, Math.min(rect.y + rect.h - bh - 6, rect.y + pos.y * rect.h - bh / 2));
    } else {
      // Default stack neatly in bottom-right of the content area (clear of the top-right axis gizmo)
      x = Math.max(rect.x + 6, rect.x + rect.w - bw - margin);
      y = Math.max(rect.y + 6, Math.min(
        rect.y + rect.h - bh - 6,
        rect.y + rect.h - margin - bottomOffset - bh - idx * (bh + Math.round(6 * uiScale)),
      ));
    }

    if (hitBoxes) {
      hitBoxes.push({
        id: block.id,
        isBlock: true,
        paneIdx: 0,
        viewIdx: 0,
        x,
        y,
        w: bw,
        h: bh,
        ax: rect.x,
        ay: rect.y,
        cellX: rect.x,
        cellY: rect.y,
        cellW: Math.max(1, rect.w),
        cellH: Math.max(1, rect.h),
        hasManual: Boolean(pos),
      });
    }

    if (isInline) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const cy = y + bh / 2;
      const labelText = block.label.toUpperCase();
      ctx.font = `600 ${labelSize}px ${FONT_STACK}`;
      const actualLw = Math.min(maxTextW, ctx.measureText(labelText).width);
      ctx.fillStyle = theme.muted;
      ctx.fillText(labelText, x + padX, cy, maxTextW);
      const valX = x + padX + actualLw + labelGap;
      const valMaxW = Math.max(1, x + bw - padX - valX);
      ctx.font = `${block.isNote ? '500' : '600'} ${valSize}px ${FONT_STACK}`;
      ctx.fillStyle = theme.text;
      ctx.fillText(lines[0], valX, cy, valMaxW);
    } else {
      const align = block.align === 'center' ? 'center' : block.align === 'right' ? 'right' : 'left';
      ctx.textAlign = align;
      ctx.textBaseline = 'top';
      const tx = align === 'center' ? x + bw / 2 : align === 'right' ? x + bw - padX : x + padX;
      let ty = y + padY;
      if (block.label) {
        ctx.font = `600 ${labelSize}px ${FONT_STACK}`;
        ctx.fillStyle = theme.muted;
        ctx.fillText(block.label.toUpperCase(), tx, ty, maxTextW);
        ty += labelSize + Math.round(2 * uiScale);
      }
      ctx.font = `${block.isNote ? '500' : '600'} ${valSize}px ${FONT_STACK}`;
      ctx.fillStyle = theme.text;
      for (const line of lines) {
        ctx.fillText(line, tx, ty, maxTextW);
        ty += lineH;
      }
    }
  });
  ctx.restore();
}

/**
 * Composite rendered viewer canvases, overlays, legends, and metadata onto one PNG canvas.
 */
export function composeExportCanvas(spec) {
  const {
    width = 1920,
    height = 1080,
    layoutWidth = width,
    layoutHeight = height,
    background = 'dark',
    mode = 'results',
    compareLayout = 'horizontal',
    panes = [],
    options = {},
    meta = {},
  } = spec || {};

  const outW = Math.max(1, Math.round(Number(width) || 1920));
  const outH = Math.max(1, Math.round(Number(height) || 1080));
  const logicalW = Math.max(1, Math.round(Number(layoutWidth) || outW));
  const logicalH = Math.max(1, Math.round(Number(layoutHeight) || outH));
  const sx = outW / logicalW;
  const sy = outH / logicalH;

  const theme = getTheme(background);
  const hasHeader = Boolean(options.title && (meta.title || meta.subtitle || meta.studyName));
  const footerParts = [];
  if (options.material && meta.material) footerParts.push({ label: 'Material', value: meta.material });
  if (options.runInfo) {
    if (meta.runLabel) footerParts.push({ label: mode === 'compare' ? 'Runs' : 'Run', value: meta.runLabel });
    if (meta.analysisSummary) footerParts.push({ label: 'Analysis', value: meta.analysisSummary });
    if (meta.deformationLabel) footerParts.push({ label: 'Deformation', value: meta.deformationLabel });
    if (mode === 'compare' && meta.compareSummary) footerParts.push({ label: 'Delta', value: meta.compareSummary });
  }
  const hasFooter = footerParts.length > 0;
  const viewCount = Math.max(1, panes[0]?.views?.length || 1);

  const layout = computeMultiViewLayout({
    width: logicalW,
    height: logicalH,
    viewCount,
    paneCount: Math.max(1, panes.length || 1),
    compareLayout,
    hasHeader,
    hasFooter,
    margins: spec?.margins ?? null,
  });
  const uiScale = layout.scale;
  // Keep manual positions relative to the sheet content, including pane headings.
  const scaleArea = {
    ...layout.contentRect,
    defaultInsetY: layout.panes[0].labelHeight,
  };

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  const hitBoxes = [];
  const leaderHits = [];

  ctx.save();
  if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);

  // 1. Background fill
  if (!theme.isTransparent && theme.bg) {
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, logicalW, logicalH);
  }

  // 1b. Subtle reserved shoulder / margin / footer divider hairlines when configured
  if (layout.marginRects) {
    const mr = layout.marginRects;
    ctx.save();
    ctx.strokeStyle = theme.divider;
    ctx.lineWidth = 1;
    if (mr.top) {
      ctx.beginPath();
      ctx.moveTo(0, mr.top.y + mr.top.h - 0.5);
      ctx.lineTo(logicalW, mr.top.y + mr.top.h - 0.5);
      ctx.stroke();
    }
    if (mr.bottom) {
      ctx.beginPath();
      ctx.moveTo(0, mr.bottom.y + 0.5);
      ctx.lineTo(logicalW, mr.bottom.y + 0.5);
      ctx.stroke();
    }
    if (mr.left) {
      ctx.beginPath();
      ctx.moveTo(mr.left.x + mr.left.w - 0.5, mr.left.y);
      ctx.lineTo(mr.left.x + mr.left.w - 0.5, mr.left.y + mr.left.h);
      ctx.stroke();
    }
    if (mr.right) {
      ctx.beginPath();
      ctx.moveTo(mr.right.x + 0.5, mr.right.y);
      ctx.lineTo(mr.right.x + 0.5, mr.right.y + mr.right.h);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 2. Panes and view cells
  panes.forEach((pane, paneIdx) => {
    const paneLayout = layout.panes[paneIdx];
    if (!paneLayout) return;

    if (panes.length > 1) {
      // Divider between side-by-side panes only (vertical compare relies on the
      // VARIANT heading itself for separation without an extra horizontal rule).
      if (paneIdx > 0 && compareLayout !== 'vertical') {
        ctx.save();
        ctx.strokeStyle = theme.divider;
        ctx.lineWidth = Math.max(1, Math.round(1.5 * uiScale));
        ctx.beginPath();
        const dx = paneLayout.rect.x - Math.round(5 * uiScale);
        ctx.moveTo(dx, paneLayout.rect.y + Math.round(8 * uiScale));
        ctx.lineTo(dx, paneLayout.rect.y + paneLayout.rect.h - Math.round(8 * uiScale));
        ctx.stroke();
        ctx.restore();
      }
      // Pane header label
      ctx.save();
      const lx = paneLayout.rect.x + Math.round(16 * uiScale);
      const ly = paneLayout.rect.y + Math.round(16 * uiScale);
      ctx.font = `700 ${Math.round(12 * uiScale)}px ${FONT_STACK}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = pane.color || theme.accent;
      const prefix = (pane.label || '').toUpperCase();
      ctx.fillText(prefix, lx, ly);
      if (pane.subtitle) {
        const offset = ctx.measureText(prefix).width + Math.round(10 * uiScale);
        ctx.font = `500 ${Math.round(12 * uiScale)}px ${FONT_STACK}`;
        ctx.fillStyle = theme.muted;
        ctx.fillText(pane.subtitle, lx + offset, ly, paneLayout.rect.w - offset - Math.round(24 * uiScale));
      }
      ctx.restore();
    }

    // Pick the single view with the most top-right corner clearance as the primary
    // labeled axis gizmo; all other views show compact lines + arrowheads only.
    let primaryGizmoIdx = 0;
    if (options.axes && (pane.views?.length || 0) > 1) {
      let bestClearance = -Infinity;
      pane.views.forEach((v, i) => {
        const c = paneLayout.cells[i];
        if (!c || !v?.axisQuaternion) return;
        let score = 0;
        if (v.modelBox && v.canvas) {
          const sx = c.w / Math.max(1, v.canvas.width);
          const rightClear = c.w - v.modelBox.maxX * sx;
          const topClear = v.modelBox.minY * (c.h / Math.max(1, v.canvas.height));
          score = Math.min(rightClear, topClear) * 2 + rightClear + topClear;
        }
        // Slight preference for 3D/isometric views when clearances are similar.
        if (/iso/i.test(v.label || '')) score += 18;
        if (v.showAxes !== false && score > bestClearance) {
          bestClearance = score;
          primaryGizmoIdx = i;
        }
      });
    }

    (pane.views || []).forEach((view, viewIdx) => {
      const cell = paneLayout.cells[viewIdx];
      if (!cell || !view?.canvas) return;
      const drawRect = drawImageContained(ctx, view.canvas, cell.x, cell.y, cell.w, cell.h);

      const avoidRects = [];
      if (options.legend && meta.scale) {
        const sr = scaleCardRect(meta.scale, scaleArea, uiScale, meta.scalePos ?? null);
        if (sr) {
          const scaleAvoid = { x: sr.x - 6, y: sr.y - 6, w: sr.w + 12, h: sr.h + 12 };
          if (rectOverlapArea(scaleAvoid, cell) > 0) avoidRects.push(scaleAvoid);
        }
      }
      if ((pane.views?.length || 0) > 1) {
        ctx.save();
        ctx.strokeStyle = theme.divider;
        ctx.lineWidth = 1;
        roundRect(ctx, cell.x + 0.5, cell.y + 0.5, cell.w - 1, cell.h - 1, 6 * uiScale);
        ctx.stroke();
        if (view.label) {
          const lx = cell.x + Math.round(12 * uiScale);
          const ly = cell.y + cell.h - Math.round(14 * uiScale);
          ctx.font = `600 ${Math.round(11 * uiScale)}px ${FONT_STACK}`;
          const tw = ctx.measureText(view.label).width;
          ctx.fillStyle = theme.muted;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          ctx.fillText(view.label, lx, ly);
          avoidRects.push({ x: lx - 4, y: ly - Math.round(14 * uiScale), w: tw + 8, h: Math.round(18 * uiScale) });
        }
        ctx.restore();
      }

      const showGizmo = Boolean((options.axes && view.showAxes !== false) && view.axisQuaternion);
      if (showGizmo) {
        const isPrimary = typeof view.primaryAxes === 'boolean'
          ? view.primaryAxes
          : (pane.views.length <= 1 || viewIdx === primaryGizmoIdx);
        const axesScaleRaw = Number(meta.layerScales?.axes);
        const axesScale = Number.isFinite(axesScaleRaw) ? Math.max(0.4, Math.min(2.5, axesScaleRaw)) : 1;
        const baseR = Math.max(14, Math.min(28, Math.min(cell.w, cell.h) * 0.068)) * axesScale;
        const radius = Math.round(isPrimary ? baseR : baseR * 0.78);
        const labelPad = isPrimary ? Math.max(13, Math.round(radius * 0.56)) : Math.round(6 * uiScale);
        const inset = Math.round(12 * uiScale);
        const gcx = cell.x + cell.w - radius - labelPad - inset;
        const gcy = cell.y + radius + labelPad + inset;
        drawAxisGizmo(ctx, view.axisQuaternion, gcx, gcy, radius, theme, {
          showLabels: isPrimary,
          colorOverride: meta.layerColors?.axes || null,
        });
        const avoidR = radius + labelPad + Math.round(4 * uiScale);
        avoidRects.push({ x: gcx - avoidR, y: gcy - avoidR, w: avoidR * 2, h: avoidR * 2 });
        hitBoxes.push({
          id: '__axes__',
          isAxes: true,
          isPrimary,
          paneIdx: Number.isFinite(pane.paneIdx) ? pane.paneIdx : paneIdx,
          viewIdx,
          x: gcx - avoidR,
          y: gcy - avoidR,
          w: avoidR * 2,
          h: avoidR * 2,
          ax: gcx,
          ay: gcy,
          cellX: cell.x,
          cellY: cell.y,
          cellW: Math.max(1, cell.w),
          cellH: Math.max(1, cell.h),
          hasManual: typeof view.primaryAxes === 'boolean',
        });
      }

      if (options.annotations || options.probes) {
        drawProjectedLabels(ctx, view.labels, drawRect, uiScale, options, theme, {
          modelBox: view.modelBox,
          isPreset: Boolean(view.isPreset),
          avoidRects,
          hiddenIds: view.hiddenItemIds ?? null,
          labelOffsets: view.labelOffsets ?? null,
          leaderModes: view.leaderModes ?? null,
          hitBoxes,
          leaderHits,
          paneIdx: Number.isFinite(pane.paneIdx) ? pane.paneIdx : paneIdx,
          viewIdx,
          layerColors: meta.layerColors ?? null,
          layerScales: meta.layerScales ?? null,
        });
      }
    });
  });

  // 3. Compact 2-line Header (Title/Study left — no duplicate run/deformation text!)
  if (layout.headerRect) {
    const hr = layout.headerRect;
    ctx.save();
    ctx.fillStyle = theme.barBg;
    ctx.fillRect(hr.x, hr.y, hr.w, hr.h);
    ctx.strokeStyle = theme.divider;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, hr.h - 0.5);
    ctx.lineTo(hr.w, hr.h - 0.5);
    ctx.stroke();

    const marginX = Math.round(18 * uiScale);
    const maxW = hr.w - marginX * 2;
    if (options.title && (meta.title || meta.subtitle || meta.studyName)) {
      const primaryTitle = meta.title || meta.studyName || '';
      const subText = String(meta.subtitle ?? '').trim();
      const hasSub = Boolean(subText);
      ctx.font = `700 ${Math.round(16 * uiScale)}px ${FONT_STACK}`;
      ctx.fillStyle = theme.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      if (primaryTitle) ctx.fillText(primaryTitle, marginX, hr.h * (hasSub ? 0.36 : 0.5), maxW);
      if (hasSub) {
        ctx.font = `500 ${Math.round(10.5 * uiScale)}px ${FONT_STACK}`;
        ctx.fillStyle = theme.muted;
        ctx.fillText(subText, marginX, hr.h * (primaryTitle ? 0.72 : 0.5), maxW);
      }
    }
    ctx.restore();
  }

  // 4. Shared Color Scale Legend (once, frameless, draggable anywhere including margins/shoulders/footer!)
  if (options.legend && meta.scale) {
    const fullSheetRect = { x: 0, y: 0, w: logicalW, h: logicalH };
    const scaleTargetRect = meta.scalePos && Number.isFinite(meta.scalePos.x) && Number.isFinite(meta.scalePos.y)
      ? fullSheetRect
      : scaleArea;
    drawScaleCard(ctx, meta.scale, scaleTargetRect, uiScale, theme, meta.scalePos ?? null, hitBoxes, fullSheetRect);
  }

  // 5. Draggable sheet blocks (Deformation, Material, Run, Notes — free to sit anywhere on the full sheet, including the header!)
  if (Array.isArray(meta.blocks) && meta.blocks.length) {
    const fullSheetRect = { x: 0, y: 0, w: logicalW, h: logicalH };
    const legendPos = meta.overlayLegendPos ?? null;
    const hasManualLegendPos = Boolean(
      legendPos && Number.isFinite(legendPos.x) && Number.isFinite(legendPos.y)
    );
    let blockBottomOffset = 0;
    if (options.overlayLegend && Array.isArray(meta.overlayEntries) && meta.overlayEntries.length && !hasManualLegendPos) {
      const visibleLegendCount = visibleOverlayLegendEntries(meta.overlayEntries).length;
      if (visibleLegendCount > 0) {
        blockBottomOffset = Math.ceil(visibleLegendCount * overlayLegendRowHeight(uiScale)) + Math.round(6 * uiScale);
      }
    }
    drawDraggableSheetBlocks(
      ctx,
      meta.blocks,
      fullSheetRect,
      uiScale,
      theme,
      meta.blockPositions ?? null,
      hitBoxes,
      blockBottomOffset,
    );
  }

  // 6. Shared Overlay Legend (once, frameless, draggable!)
  if (options.overlayLegend && Array.isArray(meta.overlayEntries) && meta.overlayEntries.length) {
    const fullSheetRect = { x: 0, y: 0, w: logicalW, h: logicalH };
    drawOverlayLegendCard(
      ctx,
      meta.overlayEntries,
      fullSheetRect,
      uiScale,
      theme,
      meta.overlayLegendPos ?? null,
      meta.overlayLegendAlign ?? 'left',
      hitBoxes,
    );
  }

  ctx.restore();

  canvas._exportLeaderHits = (sx !== 1 || sy !== 1)
    ? leaderHits.map((l) => ({
      ...l,
      points: l.points.map((p) => ({ x: p.x * sx, y: p.y * sy })),
    }))
    : leaderHits;
  canvas._exportHitBoxes = (sx !== 1 || sy !== 1)
    ? hitBoxes.map((b) => ({
      ...b,
      x: b.x * sx,
      y: b.y * sy,
      w: b.w * sx,
      h: b.h * sy,
      ax: b.ax * sx,
      ay: b.ay * sy,
      cellX: b.cellX * sx,
      cellY: b.cellY * sy,
      cellW: Math.max(1e-6, b.cellW * sx),
      cellH: Math.max(1e-6, b.cellH * sy),
    }))
    : hitBoxes;
  return canvas;
}

/**
 * Encode a canvas as a PNG Blob.
 * @param {HTMLCanvasElement} canvas
 * @returns {Promise<Blob>}
 */
export function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Could not encode PNG image.'));
    }, 'image/png');
  });
}

/**
 * Trigger a browser file download for a PNG Blob.
 */
export function downloadPngBlob(blob, filename = 'probably-converges-export.png') {
  const safeName = filename.endsWith('.png') ? filename : `${sanitizeExportFilename(filename)}.png`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Copy a PNG Blob to the system clipboard.
 */
export async function copyPngBlobToClipboard(blob) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('Image clipboard copy is not supported in this browser.');
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}
