// Viewer-owned DOM labels and orthogonal (90-degree) SVG leaders for result
// point probes. The canvas remains the only pick/camera surface; the overlay
// layer is pointer-transparent except on visible labels, which can be dragged
// in screen space (double-click or hover reset button returns to automatic).
//
// Automatic placement prioritizes quadrant stability: once committed to a
// quadrant, a label slides smoothly along nearby obstacle/viewport edges by
// flexing its 90° leader within bounded clearance limits, and only switches
// quadrants under continuous proportional penalties + asymmetric hysteresis.
// DOM layout measurements are cached and never polled during camera orbit.

const SVG_NS = 'http://www.w3.org/2000/svg';
const BASE_STEM_Y = 56;
const BASE_ARM_X = 48;
const TEXT_GAP_X = 4;
const NO_LEADER_OFFSET_X = 10;
const NO_LEADER_OFFSET_Y = -10;
const TOOLTIP_OFFSET_X = 14;
const TOOLTIP_OFFSET_Y = 14;
const EDGE_PAD = 8;
const HUD_PAD = 6;
const HUD_SOFT_BUFFER = 14;
const LABEL_PAD = 4;
const OUTWARD_DEADBAND_PX = 36;
const SWITCH_MARGIN = 45;

const QUADRANTS = [
  { id: 'NE', dirX: 1, dirY: -1 },
  { id: 'NW', dirX: -1, dirY: -1 },
  { id: 'SE', dirX: 1, dirY: 1 },
  { id: 'SW', dirX: -1, dirY: 1 },
];

function setShown(element, shown) {
  element.hidden = !shown;
  element.style.display = shown ? '' : 'none';
}

function validAnchor(anchor) {
  return Boolean(anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y));
}

function itemKey(item) {
  if (typeof item?.probeId === 'string' && item.probeId) return item.probeId;
  if (item?.id != null) return `id:${item.id}`;
  return null;
}

function rectOverlapArea(a, b, pad = 0) {
  const ox = Math.min(a.right, b.right + pad) - Math.max(a.left, b.left - pad);
  if (ox <= 0) return 0;
  const oy = Math.min(a.bottom, b.bottom + pad) - Math.max(a.top, b.top - pad);
  return oy > 0 ? ox * oy : 0;
}

function rectGapDistance(a, b) {
  const dx = Math.max(0, b.left - a.right, a.left - b.right);
  const dy = Math.max(0, b.top - a.bottom, a.top - b.bottom);
  return Math.hypot(dx, dy);
}

/**
 * Create the bounded, pointer-transparent point-probe label and leader layer.
 * Items are the viewer's current point-probe visual records; identity keeps
 * labels bounded across synchronizations without retaining removed probes.
 * @param {HTMLElement} host
 * @param {{ renderSvgLeaders?: boolean, onLeadersChange?: (() => void) | null }} [options]
 */
export function createResultProbeMarkerLayer(host, { renderSvgLeaders = true, onLeadersChange = null } = {}) {
  const previousHostPosition = host.style.position;
  const computedPosition = globalThis.getComputedStyle?.(host).position;
  const managesHostPosition = (!computedPosition || computedPosition === 'static') && previousHostPosition !== 'relative';
  if (managesHostPosition) host.style.position = 'relative';

  const layer = document.createElement('div');
  layer.className = 'result-probe-marker-layer';
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {
    position: 'absolute',
    inset: '0',
    overflow: 'hidden',
    pointerEvents: 'none',
    zIndex: '1',
  });

  let leaderSvg = null;
  if (renderSvgLeaders) {
    leaderSvg = document.createElementNS(SVG_NS, 'svg');
    leaderSvg.setAttribute('class', 'result-probe-leader-layer');
    leaderSvg.setAttribute('aria-hidden', 'true');
    Object.assign(leaderSvg.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      overflow: 'visible',
      pointerEvents: 'none',
    });
    layer.append(leaderSvg);
  }

  const tooltip = document.createElement('div');
  tooltip.className = 'result-probe-marker-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.style.position = 'absolute';
  tooltip.style.pointerEvents = 'none';
  tooltip.style.zIndex = '1';
  setShown(tooltip, false);
  layer.append(tooltip);
  host.append(layer);

  const entries = new Map();
  /** Manual screen-space offsets ({ dx, dy } from anchor to label top-left), keyed by stable probe id. */
  const manualOffsets = new Map();
  /** Per-viewer quadrant commitment history, keyed by stable probe id. */
  const lastQuadrants = new Map();
  let visible = false;
  let annotationsVisible = true;
  let sweepLabelsVisible = true;
  let tooltipItem = null;
  let showLeader = true;
  let leaderLength = 1;
  let annotationShowLeader = true;
  let annotationLeaderLength = 1;

  function entryLeaderConfig(entry) {
    return entry.isAnnotation
      ? { showLeader: annotationShowLeader, leaderLength: annotationLeaderLength }
      : { showLeader, leaderLength };
  }

  function isEntryVisible(entry) {
    if (entry.isAnnotation) return annotationsVisible;
    if (entry.isSweepLabel) return sweepLabelsVisible;
    return visible;
  }

  // Cached layout geometry so camera orbits perform zero DOM layout reads.
  let layoutDirty = true;
  let cachedHostWidth = 0;
  let cachedHostHeight = 0;
  let cachedHudRects = [];

  function findHudElements() {
    const stage = host.closest?.('.stage');
    if (!stage) return [];
    return ['#legendPanel', '#stageTopRight', '#stageCorner']
      .map((sel) => stage.querySelector(sel))
      .filter(Boolean);
  }

  function invalidateLayout({ dims = false } = {}) {
    layoutDirty = true;
    if (dims) {
      for (const entry of entries.values()) entry.dimsDirty = true;
    }
  }

  let resizeObserver = null;
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => invalidateLayout());
    resizeObserver.observe(host);
    for (const hudEl of findHudElements()) resizeObserver.observe(hudEl);
  }
  const onWindowResize = () => invalidateLayout();
  globalThis.addEventListener?.('resize', onWindowResize);

  function ensureLayoutCache() {
    if (!layoutDirty) return;
    layoutDirty = false;
    const hostRect = host.getBoundingClientRect();
    cachedHostWidth = hostRect.width || layer.clientWidth || 0;
    cachedHostHeight = hostRect.height || layer.clientHeight || 0;
    const rects = [];
    for (const hudEl of findHudElements()) {
      if (hudEl.hidden) continue;
      const r = hudEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const local = {
        left: r.left - hostRect.left,
        top: r.top - hostRect.top,
        right: r.right - hostRect.left,
        bottom: r.bottom - hostRect.top,
      };
      if (local.right > 0 && local.left < cachedHostWidth && local.bottom > 0 && local.top < cachedHostHeight) {
        rects.push(local);
      }
    }
    cachedHudRects = rects;
  }

  function ensureEntryDims(entry) {
    if (!entry.dimsDirty) return;
    entry.dimsDirty = false;
    // Measure at (0, 0) so labels with wrapping notes are never squished
    // against the right edge of the viewport during intrinsic measurement.
    const prevLeft = entry.label.style.left;
    const prevTop = entry.label.style.top;
    entry.label.style.left = '0px';
    entry.label.style.top = '0px';
    entry.labelWidth = entry.label.offsetWidth || 110;
    entry.labelHeight = entry.label.offsetHeight || 26;
    entry.titleHalfHeight = entry.nameRow.offsetTop + Math.round((entry.nameRow.offsetHeight || 14) / 2);
    entry.label.style.left = prevLeft;
    entry.label.style.top = prevTop;
  }

  function clamp(value, min, max) {
    if (max < min) return min;
    return Math.min(Math.max(value, min), max);
  }

  function applyPlacement(entry, anchor, labelLeft, labelTop, flipLeft, isManual) {
    entry.labelLeft = labelLeft;
    entry.labelTop = labelTop;
    entry.lastAnchor = anchor;
    entry.label.classList.toggle('is-left', flipLeft);
    entry.label.classList.toggle('is-custom-pos', isManual);
    entry.resetBtn.hidden = !isManual;
    entry.label.title = isManual
      ? 'Manually positioned · Drag to move · Double-click to return to auto'
      : 'Drag to reposition';
    entry.label.style.left = `${labelLeft}px`;
    entry.label.style.top = `${labelTop}px`;

    const { showLeader: entryShowLeader } = entryLeaderConfig(entry);
    if (entryShowLeader) {
      const x0 = Math.round(anchor.x) + 0.5;
      const y0 = Math.round(anchor.y) + 0.5;
      const y1 = Math.round(labelTop + entry.titleHalfHeight) + 0.5;
      const targetEdgeX = flipLeft ? (labelLeft + entry.labelWidth + TEXT_GAP_X) : (labelLeft - TEXT_GAP_X);
      const x1 = Math.round(targetEdgeX) + 0.5;
      entry.leaderSegment = {
        x0,
        y0,
        x1,
        y1,
        ndcZ: anchor.ndcZ,
        color: entry.color,
        isAnnotation: entry.isAnnotation,
      };
      if (entry.leader) {
        entry.leader.setAttribute('points', `${x0},${y0} ${x0},${y1} ${x1},${y1}`);
        entry.leader.style.display = '';
      }
    } else {
      entry.leaderSegment = null;
      if (entry.leader) entry.leader.style.display = 'none';
    }

    return {
      left: labelLeft,
      top: labelTop,
      right: labelLeft + entry.labelWidth,
      bottom: labelTop + entry.labelHeight,
    };
  }

  function placeFlushEntry(entry, anchor) {
    ensureEntryDims(entry);
    const w = entry.labelWidth;
    const h = entry.labelHeight;
    const flipLeft = Boolean(anchor.flipLeft);
    const gap = 6;
    let labelLeft = Math.round(flipLeft ? anchor.x - gap - w : anchor.x + gap);
    let labelTop = anchor.vAlign === 'top'
      ? Math.round(anchor.y)
      : anchor.vAlign === 'bottom'
        ? Math.round(anchor.y - h)
        : Math.round(anchor.y - h / 2);
    if (cachedHostWidth > 0) labelLeft = clamp(labelLeft, EDGE_PAD, cachedHostWidth - w - EDGE_PAD);
    if (cachedHostHeight > 0) labelTop = clamp(labelTop, EDGE_PAD, cachedHostHeight - h - EDGE_PAD);
    entry.labelLeft = labelLeft;
    entry.labelTop = labelTop;
    entry.lastAnchor = anchor;
    entry.leaderSegment = null;
    if (entry.leader) entry.leader.style.display = 'none';
    entry.label.classList.toggle('is-left', flipLeft);
    entry.label.classList.remove('is-custom-pos');
    entry.resetBtn.hidden = true;
    entry.label.title = '';
    entry.label.style.left = `${labelLeft}px`;
    entry.label.style.top = `${labelTop}px`;
    return {
      left: labelLeft,
      top: labelTop,
      right: labelLeft + w,
      bottom: labelTop + h,
    };
  }

  function placeManualEntry(entry, anchor, manual) {
    ensureEntryDims(entry);
    let labelLeft = Math.round(anchor.x + manual.dx);
    let labelTop = Math.round(anchor.y + manual.dy);
    if (cachedHostWidth > 0) labelLeft = clamp(labelLeft, EDGE_PAD, cachedHostWidth - entry.labelWidth - EDGE_PAD);
    if (cachedHostHeight > 0) labelTop = clamp(labelTop, EDGE_PAD, cachedHostHeight - entry.labelHeight - EDGE_PAD);
    const flipLeft = (labelLeft + entry.labelWidth / 2) < anchor.x;
    return applyPlacement(entry, anchor, labelLeft, labelTop, flipLeft, true);
  }

  /**
   * Evaluate one orthogonal quadrant with bounded leader contraction/extension
   * to slide smoothly along viewport edges and fixed HUD boundaries.
   */
  function evaluateQuadrant(q, anchor, w, h, th, modelCenter, placedRects, lengthScale = 1) {
    const prefStemY = Math.round(BASE_STEM_Y * lengthScale);
    const prefArmX = Math.round(BASE_ARM_X * lengthScale);
    const minArm = Math.max(12, Math.round(prefArmX * 0.35));
    const maxArm = Math.round(prefArmX * 1.45);
    const minStem = Math.max(14, Math.round(prefStemY * 0.4));
    const maxStem = Math.round(prefStemY * 1.45);

    const prefLeft = Math.round(q.dirX < 0
      ? anchor.x - prefArmX - TEXT_GAP_X - w
      : anchor.x + prefArmX + TEXT_GAP_X);
    const prefTop = Math.round(anchor.y + q.dirY * prefStemY - th);

    const minLeft = Math.round(q.dirX < 0 ? anchor.x - maxArm - TEXT_GAP_X - w : anchor.x + minArm + TEXT_GAP_X);
    const maxLeft = Math.round(q.dirX < 0 ? anchor.x - minArm - TEXT_GAP_X - w : anchor.x + maxArm + TEXT_GAP_X);
    const minTop = Math.round(q.dirY < 0 ? anchor.y - maxStem - th : anchor.y + minStem - th);
    const maxTop = Math.round(q.dirY < 0 ? anchor.y - minStem - th : anchor.y + maxStem - th);

    let left = prefLeft;
    let top = prefTop;

    // 1. Gently contract/extend leader to stay inside viewport edges when possible
    if (cachedHostWidth > 0) {
      if (left < EDGE_PAD) left = Math.min(maxLeft, EDGE_PAD);
      else if (left + w > cachedHostWidth - EDGE_PAD) left = Math.max(minLeft, cachedHostWidth - EDGE_PAD - w);
    }
    if (cachedHostHeight > 0) {
      if (top < EDGE_PAD) top = Math.min(maxTop, EDGE_PAD);
      else if (top + h > cachedHostHeight - EDGE_PAD) top = Math.max(minTop, cachedHostHeight - EDGE_PAD - h);
    }

    // 2. Slide smoothly along nearby fixed HUD boundaries within bounded leader flex
    for (const hud of cachedHudRects) {
      const cur = { left, top, right: left + w, bottom: top + h };
      const curOv = rectOverlapArea(cur, hud, HUD_PAD);
      if (curOv <= 0) continue;

      const proposals = [
        { l: clamp(hud.right + HUD_PAD, minLeft, maxLeft), t: top },
        { l: clamp(hud.left - HUD_PAD - w, minLeft, maxLeft), t: top },
        { l: left, t: clamp(hud.bottom + HUD_PAD, minTop, maxTop) },
        { l: left, t: clamp(hud.top - HUD_PAD - h, minTop, maxTop) },
      ];
      let bestSlide = null;
      for (const p of proposals) {
        const r = { left: p.l, top: p.t, right: p.l + w, bottom: p.t + h };
        const ov = rectOverlapArea(r, hud, HUD_PAD);
        const dist = Math.hypot(p.l - left, p.t - top);
        if (!bestSlide || ov < bestSlide.ov - 1 || (Math.abs(ov - bestSlide.ov) <= 1 && dist < bestSlide.dist)) {
          bestSlide = { l: p.l, t: p.t, ov, dist };
        }
      }
      if (bestSlide && bestSlide.ov < curOv) {
        left = bestSlide.l;
        top = bestSlide.t;
      }
    }

    const rect = { left, top, right: left + w, bottom: top + h };
    const labelArea = Math.max(1, w * h);

    // Proportional viewport clipping penalty
    let clipPx = 0;
    if (cachedHostWidth > 0 && cachedHostHeight > 0) {
      clipPx = Math.max(0, EDGE_PAD - rect.left)
        + Math.max(0, rect.right - (cachedHostWidth - EDGE_PAD))
        + Math.max(0, EDGE_PAD - rect.top)
        + Math.max(0, rect.bottom - (cachedHostHeight - EDGE_PAD));
    }

    // Proportional fixed-HUD overlap + soft clearance ramp (no step-function cliff)
    let hudOverlap = 0;
    let hudSoft = 0;
    for (const hud of cachedHudRects) {
      const ov = rectOverlapArea(rect, hud, HUD_PAD);
      if (ov > 0) hudOverlap += ov;
      else {
        const gap = rectGapDistance(rect, hud);
        if (gap < HUD_SOFT_BUFFER) hudSoft += (1 - gap / HUD_SOFT_BUFFER) * 14;
      }
    }

    // Proportional label-to-label overlap
    let labelOverlap = 0;
    for (const other of placedRects) {
      labelOverlap += rectOverlapArea(rect, other, LABEL_PAD);
    }

    // Outward radial bias from projected model center
    const hasCenter = validAnchor(modelCenter);
    const vx = hasCenter ? (anchor.x - modelCenter.x) : 0;
    const vy = hasCenter ? (anchor.y - modelCenter.y) : 0;
    const wx = hasCenter ? Math.min(1, Math.abs(vx) / OUTWARD_DEADBAND_PX) : 0;
    const wy = hasCenter ? Math.min(1, Math.abs(vy) / OUTWARD_DEADBAND_PX) : 0;
    const inwardX = hasCenter && vx !== 0 && Math.sign(vx) !== q.dirX;
    const inwardY = hasCenter && vy !== 0 && Math.sign(vy) !== q.dirY;
    const bothInward = inwardX && inwardY && wx > 0.45 && wy > 0.45;

    let outwardPenalty = 0;
    if (inwardX) outwardPenalty += 28 * wx;
    if (inwardY) outwardPenalty += 28 * wy;
    if (inwardX && inwardY) outwardPenalty += 95 * Math.min(wx, wy);

    const slideDist = Math.hypot(left - prefLeft, top - prefTop);
    const score = (clipPx * 12)
      + (hudOverlap / labelArea) * 320
      + hudSoft
      + (labelOverlap / labelArea) * 260
      + outwardPenalty
      + slideDist * 0.25;

    return { q, left, top, score, clipPx, hudOverlap, labelOverlap, bothInward };
  }

  function placeAutoEntry(entry, anchor, modelCenter, placedRects) {
    ensureEntryDims(entry);
    const w = entry.labelWidth;
    const h = entry.labelHeight;
    const th = entry.titleHalfHeight;
    const { showLeader: entryShowLeader, leaderLength: entryLeaderLength } = entryLeaderConfig(entry);

    if (!entryShowLeader) {
      const flipLeft = cachedHostWidth > 0 && anchor.x + NO_LEADER_OFFSET_X + w > cachedHostWidth - EDGE_PAD;
      const labelLeft = Math.round(flipLeft ? anchor.x - NO_LEADER_OFFSET_X - w : anchor.x + NO_LEADER_OFFSET_X);
      const labelTop = Math.round(anchor.y + NO_LEADER_OFFSET_Y - th);
      return applyPlacement(entry, anchor, labelLeft, labelTop, flipLeft, false);
    }

    const prevId = entry.key ? lastQuadrants.get(entry.key) : null;
    const prevQuad = prevId ? QUADRANTS.find((q) => q.id === prevId) : null;
    const prevEval = prevQuad ? evaluateQuadrant(prevQuad, anchor, w, h, th, modelCenter, placedRects, entryLeaderLength) : null;

    // Commit-first stability: if the already-committed quadrant sits cleanly
    // (after bounded leader sliding) and isn't pointing back through the model
    // on both axes, hold it without reconsidering other quadrants.
    let chosen = prevEval;
    if (!prevEval || prevEval.clipPx > 0 || prevEval.hudOverlap > 0 || prevEval.labelOverlap > 0 || prevEval.bothInward) {
      let best = prevEval;
      for (const q of QUADRANTS) {
        if (prevQuad && q.id === prevQuad.id) continue;
        const cand = evaluateQuadrant(q, anchor, w, h, th, modelCenter, placedRects, entryLeaderLength);
        if (!best || cand.score < best.score) best = cand;
      }
      // Asymmetric switch threshold: require a clear improvement before abandoning prevQuad.
      if (!prevEval || (best && best !== prevEval && prevEval.score - best.score > SWITCH_MARGIN)) {
        chosen = best;
      }
    }

    if (entry.key && chosen) lastQuadrants.set(entry.key, chosen.q.id);
    const labelLeft = cachedHostWidth > 0 ? clamp(chosen.left, EDGE_PAD, cachedHostWidth - w - EDGE_PAD) : chosen.left;
    const labelTop = cachedHostHeight > 0 ? clamp(chosen.top, EDGE_PAD, cachedHostHeight - h - EDGE_PAD) : chosen.top;
    return applyPlacement(entry, anchor, labelLeft, labelTop, chosen.q.dirX < 0, false);
  }

  function updateEntryText(entry, item) {
    const displayName = typeof item?.displayName === 'string' ? item.displayName : '';
    const color = typeof item?.color === 'string' && item.color ? item.color : '';
    const isAnnotation = Boolean(item?.isAnnotation);
    const isSweepLabel = Boolean(item?.isSweepLabel);
    const labelLines = Array.isArray(item?.labelLines)
      ? item.labelLines.filter((line) => typeof line === 'string')
      : [];
    entry.key = itemKey(item);
    if (entry.isAnnotation !== isAnnotation) {
      entry.isAnnotation = isAnnotation;
      entry.label.classList.toggle('is-annotation', isAnnotation);
      entry.leader?.classList.toggle('is-annotation', isAnnotation);
      entry.dimsDirty = true;
    }
    if (entry.isSweepLabel !== isSweepLabel) {
      entry.isSweepLabel = isSweepLabel;
      entry.label.classList.toggle('is-sweep-label', isSweepLabel);
      entry.dimsDirty = true;
    }
    if (entry.color !== color) {
      entry.color = color;
      if (color) {
        entry.label.style.setProperty('--probe-color', color);
        entry.leader?.style.setProperty('--probe-color', color);
      } else {
        entry.label.style.removeProperty('--probe-color');
        entry.leader?.style.removeProperty('--probe-color');
      }
    }
    if (entry.displayName !== displayName) {
      entry.displayName = displayName;
      entry.nameText.textContent = displayName;
      entry.dimsDirty = true;
    }
    const linesChanged = entry.labelLines.length !== labelLines.length ||
      entry.labelLines.some((line, index) => line !== labelLines[index]);
    if (linesChanged) {
      entry.labelLines = labelLines;
      entry.lines.replaceChildren(...labelLines.map((line) => {
        const row = document.createElement('span');
        row.className = 'result-probe-marker-line';
        row.style.display = 'block';
        row.textContent = line;
        return row;
      }));
      entry.dimsDirty = true;
    }
    entry.hasText = Boolean(displayName || labelLines.some((line) => line.length));
  }

  let lastModelCenter = null;

  function resetEntryToAuto(entry) {
    if (!entry.key || !entry.lastAnchor) return;
    manualOffsets.delete(entry.key);
    lastQuadrants.delete(entry.key);
    ensureLayoutCache();
    placeAutoEntry(entry, entry.lastAnchor, lastModelCenter, []);
    onLeadersChange?.();
  }

  function attachLabelDrag(entry) {
    let drag = null;
    entry.resetBtn.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
    });
    entry.resetBtn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      resetEntryToAuto(entry);
    });
    entry.label.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !entry.lastAnchor || !entry.key) return;
      if (event.target?.closest?.('.result-probe-label-reset')) return;
      event.preventDefault();
      event.stopPropagation();
      ensureLayoutCache();
      drag = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startDx: entry.labelLeft - entry.lastAnchor.x,
        startDy: entry.labelTop - entry.lastAnchor.y,
      };
      entry.label.classList.add('is-dragging');
      try { entry.label.setPointerCapture(event.pointerId); } catch {}
    });
    entry.label.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId || !entry.lastAnchor || !entry.key) return;
      event.preventDefault();
      event.stopPropagation();
      const manual = {
        dx: drag.startDx + (event.clientX - drag.startClientX),
        dy: drag.startDy + (event.clientY - drag.startClientY),
      };
      manualOffsets.set(entry.key, manual);
      placeManualEntry(entry, entry.lastAnchor, manual);
      onLeadersChange?.();
    });
    const endDrag = (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      event.stopPropagation();
      drag = null;
      entry.label.classList.remove('is-dragging');
      try { entry.label.releasePointerCapture(event.pointerId); } catch {}
    };
    entry.label.addEventListener('pointerup', endDrag);
    entry.label.addEventListener('pointercancel', endDrag);
    entry.label.addEventListener('dblclick', (event) => {
      if (!entry.key || !entry.lastAnchor) return;
      event.preventDefault();
      event.stopPropagation();
      resetEntryToAuto(entry);
    });
  }

  function createEntry(item) {
    let leader = null;
    if (leaderSvg) {
      leader = document.createElementNS(SVG_NS, 'polyline');
      leader.setAttribute('class', 'result-probe-leader');
      leader.setAttribute('fill', 'none');
      leader.setAttribute('stroke-linejoin', 'miter');
      leader.setAttribute('stroke-linecap', 'square');
      leader.style.display = 'none';
      leaderSvg.append(leader);
    }

    const label = document.createElement('div');
    label.className = 'result-probe-marker-label';
    label.title = 'Drag to reposition';
    label.style.position = 'absolute';
    const nameRow = document.createElement('div');
    nameRow.className = 'result-probe-marker-name';
    const nameText = document.createElement('span');
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'result-probe-label-reset';
    resetBtn.title = 'Return label to automatic placement';
    resetBtn.setAttribute('aria-label', 'Return label to automatic placement');
    resetBtn.hidden = true;
    const resetIcon = document.createElement('span');
    resetIcon.className = 'pc-icon';
    resetIcon.style.setProperty('--icon', "url('/icons/rotate-ccw.svg')");
    resetIcon.style.setProperty('--icon-size', '10px');
    resetIcon.setAttribute('aria-hidden', 'true');
    resetBtn.append(resetIcon);
    nameRow.append(nameText, resetBtn);
    const lines = document.createElement('div');
    lines.className = 'result-probe-marker-lines';
    label.append(nameRow, lines);
    setShown(label, false);
    layer.append(label);
    const entry = {
      label,
      leader,
      nameRow,
      nameText,
      resetBtn,
      lines,
      key: itemKey(item),
      isAnnotation: false,
      isSweepLabel: false,
      displayName: null,
      color: null,
      labelLines: [],
      hasText: false,
      dimsDirty: true,
      labelWidth: 110,
      labelHeight: 26,
      titleHalfHeight: 7,
      labelLeft: 0,
      labelTop: 0,
      lastAnchor: null,
      leaderSegment: null,
    };
    updateEntryText(entry, item);
    attachLabelDrag(entry);
    return entry;
  }

  function sync(items = []) {
    const current = new Set(items);
    const activeKeys = new Set();
    for (const [item, entry] of entries) {
      if (current.has(item)) continue;
      entry.label.remove();
      entry.leader?.remove();
      entries.delete(item);
    }
    for (const item of items) {
      const key = itemKey(item);
      if (key) activeKeys.add(key);
      let entry = entries.get(item);
      if (!entry) {
        entry = createEntry(item);
        entries.set(item, entry);
      } else {
        updateEntryText(entry, item);
      }
    }
    for (const key of manualOffsets.keys()) {
      if (!activeKeys.has(key)) manualOffsets.delete(key);
    }
    for (const key of lastQuadrants.keys()) {
      if (!activeKeys.has(key)) lastQuadrants.delete(key);
    }
    if (tooltipItem && !entries.has(tooltipItem)) hideTooltip();
  }

  function setVisible(next) {
    const nextVisible = Boolean(next);
    const becameVisible = nextVisible && !visible;
    visible = nextVisible;
    if (becameVisible) {
      invalidateLayout({ dims: true });
      return;
    }
    if (!visible) {
      for (const entry of entries.values()) {
        if (entry.isAnnotation || entry.isSweepLabel) continue;
        setShown(entry.label, false);
        entry.leaderSegment = null;
        if (entry.leader) entry.leader.style.display = 'none';
      }
    }
  }

  function setSweepLabelsVisible(next) {
    const nextVisible = Boolean(next);
    const becameVisible = nextVisible && !sweepLabelsVisible;
    sweepLabelsVisible = nextVisible;
    if (becameVisible) {
      invalidateLayout({ dims: true });
      return;
    }
    if (!sweepLabelsVisible) {
      for (const entry of entries.values()) {
        if (!entry.isSweepLabel) continue;
        setShown(entry.label, false);
        entry.leaderSegment = null;
        if (entry.leader) entry.leader.style.display = 'none';
      }
    }
  }

  function setAnnotationsVisible(next) {
    const nextVisible = Boolean(next);
    const becameVisible = nextVisible && !annotationsVisible;
    annotationsVisible = nextVisible;
    if (becameVisible) {
      invalidateLayout({ dims: true });
      return;
    }
    if (!annotationsVisible) {
      for (const entry of entries.values()) {
        if (!entry.isAnnotation) continue;
        setShown(entry.label, false);
        entry.leaderSegment = null;
        if (entry.leader) entry.leader.style.display = 'none';
      }
    }
  }

  function setStyle(opts = {}) {
    if ('showLeader' in opts) showLeader = opts.showLeader !== false;
    if ('leaderLength' in opts) {
      const len = Number(opts.leaderLength);
      leaderLength = Number.isFinite(len) ? Math.max(0.25, Math.min(3, len)) : 1;
    }
    if (!showLeader) {
      for (const entry of entries.values()) {
        if (!entry.isAnnotation) {
          entry.leaderSegment = null;
          if (entry.leader) entry.leader.style.display = 'none';
        }
      }
    }
  }

  function setAnnotationStyle(opts = {}) {
    if ('showLeader' in opts) annotationShowLeader = opts.showLeader !== false;
    if ('leaderLength' in opts) {
      const len = Number(opts.leaderLength);
      annotationLeaderLength = Number.isFinite(len) ? Math.max(0.25, Math.min(3, len)) : 1;
    }
    if (!annotationShowLeader) {
      for (const entry of entries.values()) {
        if (entry.isAnnotation) {
          entry.leaderSegment = null;
          if (entry.leader) entry.leader.style.display = 'none';
        }
      }
    }
  }

  function update(project, { modelCenter = null } = {}) {
    if (!visible && !annotationsVisible && !sweepLabelsVisible) return [];
    ensureLayoutCache();
    lastModelCenter = modelCenter;

    const flushPass = [];
    const manualPass = [];
    const autoPass = [];
    for (const [item, entry] of entries) {
      if (!isEntryVisible(entry)) {
        setShown(entry.label, false);
        entry.leaderSegment = null;
        if (entry.leader) entry.leader.style.display = 'none';
        entry.lastAnchor = null;
        continue;
      }
      const anchor = project(item);
      const shown = entry.hasText && validAnchor(anchor);
      setShown(entry.label, shown);
      if (!shown) {
        entry.leaderSegment = null;
        if (entry.leader) entry.leader.style.display = 'none';
        entry.lastAnchor = null;
        continue;
      }
      if (entry.isSweepLabel || anchor.flush) {
        flushPass.push({ entry, anchor });
        continue;
      }
      const manual = entry.key ? manualOffsets.get(entry.key) : null;
      if (manual) manualPass.push({ entry, anchor, manual });
      else autoPass.push({ entry, anchor });
    }

    const placedRects = [];
    const leaders = [];
    for (const { entry, anchor } of flushPass) {
      placedRects.push(placeFlushEntry(entry, anchor));
    }
    for (const { entry, anchor, manual } of manualPass) {
      placedRects.push(placeManualEntry(entry, anchor, manual));
      if (entry.leaderSegment) leaders.push(entry.leaderSegment);
    }
    for (const { entry, anchor } of autoPass) {
      placedRects.push(placeAutoEntry(entry, anchor, modelCenter, placedRects));
      if (entry.leaderSegment) leaders.push(entry.leaderSegment);
    }
    return leaders;
  }

  function showTooltip(item, anchor) {
    const entry = entries.get(item);
    if (!entry?.displayName || !validAnchor(anchor)) {
      hideTooltip();
      return;
    }
    if (tooltipItem !== item) {
      tooltip.textContent = entry.displayName;
      if (entry.color) tooltip.style.setProperty('--probe-color', entry.color);
      else tooltip.style.removeProperty('--probe-color');
    }
    tooltipItem = item;
    tooltip.style.left = `${anchor.x + TOOLTIP_OFFSET_X}px`;
    tooltip.style.top = `${anchor.y + TOOLTIP_OFFSET_Y}px`;
    setShown(tooltip, true);
  }

  function hideTooltip() {
    tooltipItem = null;
    setShown(tooltip, false);
  }

  function clear() {
    manualOffsets.clear();
    lastQuadrants.clear();
    sync([]);
    hideTooltip();
  }

  function dispose() {
    clear();
    resizeObserver?.disconnect();
    globalThis.removeEventListener?.('resize', onWindowResize);
    layer.remove();
    entries.clear();
    if (managesHostPosition && host.style.position === 'relative') host.style.position = previousHostPosition;
  }

  function getLayoutSnapshot() {
    const map = new Map();
    for (const [item, entry] of entries.entries()) {
      const key = entry.key;
      const manual = key ? manualOffsets.get(key) : null;
      const lastQ = key ? lastQuadrants.get(key) : null;
      map.set(item, {
        manual: manual ? { dx: manual.dx, dy: manual.dy } : null,
        lastQ: lastQ ? { ...lastQ } : null,
        hostWidth: cachedHostWidth || host.clientWidth || 0,
        hostHeight: cachedHostHeight || host.clientHeight || 0,
      });
    }
    return map;
  }

  return {
    sync, setVisible, setAnnotationsVisible, setSweepLabelsVisible, setStyle, setAnnotationStyle,
    invalidateLayout, update, showTooltip, hideTooltip, clear, dispose, getLayoutSnapshot,
  };
}
