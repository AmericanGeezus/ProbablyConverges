// Reusable stage-anchored radial context menu with marking-menu gesture support.
//
// Pure presentation widget: owns screen positioning, viewport clamping, hover
// previews, keyboard Escape/outside-click dismissal, and selection events.
// Holds zero physical or domain state.
//
// Two interaction modes, chosen automatically at open():
//
// - Press session (marking menu). The viewer calls open() synchronously from
//   the right-button pointerdown that opens the menu. A capture-phase window
//   tracker reports the still-held pointer, and the gesture owns the choice:
//   pointermove highlights the option under the pointer once the drag leaves a
//   small press-origin threshold (exact button hit first, then the nearest
//   radial sector for gaps and overshoot). pointerup executes the highlighted
//   option; releasing before the drag threshold (even when viewport clamping
//   shifts the menu off the cursor) or inside the central hub keeps the menu
//   open in click mode; releasing outside the ring cancels. Escape cancels too.
//   During the session pointermove propagation is stopped at window capture so
//   no camera control or surface picking sees the drag. The concluding
//   pointerup is deliberately left to propagate: the viewer clears its gesture
//   state on a bubble-phase window pointerup that runs after this handler, and
//   the widget swallows only the derived click/auxclick once to prevent
//   click-through.
//
// - Click/keyboard session. open() after the press completed (or via
//   keyboard/programmatic invocation) keeps the original behavior: focusable
//   option buttons with hover and click, hub click cancels, Escape closes,
//   outside pointerdown dismisses.

import { el, icon } from './dom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const R_IN = 46;
const R_OUT = 114;
const R_LABEL = (R_IN + R_OUT) * 0.5;
const R_ACCENT = R_OUT - 2.5;
const SLICE_GAP_PX = 6;
const EXPLODE_REST_PX = 4;
const EXPLODE_HOVER_PX = 10;
const SVG_HALF = R_OUT + EXPLODE_HOVER_PX + 10;
const MENU_HALF_EXTENT_PX = R_OUT + EXPLODE_HOVER_PX + 8;
const STAGE_MARGIN_PX = 14;
// Release radii relative to the menu center: inside the hub cancels, past the
// sector band carries no highlight. Between them the nearest option wins.
const DEAD_ZONE_RADIUS_PX = 40;
const OUTER_ZONE_RADIUS_PX = 148;
// Movement required from pointerdown before marking-menu selection arms.
// Keeps a quick right-click pinning into click mode even near clamped edges.
const MARK_DRAG_THRESHOLD_PX = 12;

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) node.setAttribute(k, String(v));
  }
  return node;
}

function normDeg(deg) {
  return ((deg % 360) + 360) % 360;
}

function computeSectors(items) {
  const indexed = items.map((item, idx) => ({ item, idx, deg: normDeg(item.angleDeg) }));
  indexed.sort((a, b) => a.deg - b.deg);
  const n = indexed.length;
  const byId = new Map();
  for (let i = 0; i < n; i++) {
    const cur = indexed[i];
    if (n === 1) {
      byId.set(cur.item.id, { startDeg: cur.deg - 165, endDeg: cur.deg + 165, midDeg: cur.deg });
      continue;
    }
    const prev = indexed[(i - 1 + n) % n];
    const next = indexed[(i + 1) % n];
    const prevSpan = ((cur.deg - prev.deg) + 360) % 360 || 360 / n;
    const nextSpan = ((next.deg - cur.deg) + 360) % 360 || 360 / n;
    const halfLeft = Math.min(prevSpan * 0.5, 80);
    const halfRight = Math.min(nextSpan * 0.5, 80);
    const startDeg = cur.deg - halfLeft;
    const endDeg = cur.deg + halfRight;
    byId.set(cur.item.id, { startDeg, endDeg, midDeg: (startDeg + endDeg) * 0.5 });
  }
  return byId;
}

function annularWedgePath(startDeg, endDeg, rIn, rOut, gapPx) {
  const startRad = (startDeg * Math.PI) / 180;
  const endRad = (endDeg * Math.PI) / 180;
  const span = endRad - startRad;
  const gapIn = Math.min(span * 0.35, (gapPx * 0.5) / rIn);
  const gapOut = Math.min(span * 0.35, (gapPx * 0.5) / rOut);
  const a0In = startRad + gapIn;
  const a1In = endRad - gapIn;
  const a0Out = startRad + gapOut;
  const a1Out = endRad - gapOut;
  const p0x = rIn * Math.cos(a0In);
  const p0y = rIn * Math.sin(a0In);
  const p1x = rOut * Math.cos(a0Out);
  const p1y = rOut * Math.sin(a0Out);
  const p2x = rOut * Math.cos(a1Out);
  const p2y = rOut * Math.sin(a1Out);
  const p3x = rIn * Math.cos(a1In);
  const p3y = rIn * Math.sin(a1In);
  const largeOut = (a1Out - a0Out) > Math.PI ? 1 : 0;
  const largeIn = (a1In - a0In) > Math.PI ? 1 : 0;
  return [
    `M ${p0x.toFixed(2)} ${p0y.toFixed(2)}`,
    `L ${p1x.toFixed(2)} ${p1y.toFixed(2)}`,
    `A ${rOut} ${rOut} 0 ${largeOut} 1 ${p2x.toFixed(2)} ${p2y.toFixed(2)}`,
    `L ${p3x.toFixed(2)} ${p3y.toFixed(2)}`,
    `A ${rIn} ${rIn} 0 ${largeIn} 0 ${p0x.toFixed(2)} ${p0y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

function accentArcPath(startDeg, endDeg, radius, gapPx) {
  const startRad = (startDeg * Math.PI) / 180;
  const endRad = (endDeg * Math.PI) / 180;
  const span = endRad - startRad;
  const gap = Math.min(span * 0.38, ((gapPx * 0.5) + 3) / radius);
  const a0 = startRad + gap;
  const a1 = endRad - gap;
  const x0 = radius * Math.cos(a0);
  const y0 = radius * Math.sin(a0);
  const x1 = radius * Math.cos(a1);
  const y1 = radius * Math.sin(a1);
  const large = (a1 - a0) > Math.PI ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${radius} ${radius} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/**
 * Create a reusable radial context menu mounted inside `host` (typically `.stage`).
 * @param {HTMLElement} host
 */
export function createRadialMenu(host) {
  const root = el('div', {
    class: 'radial-menu',
    role: 'menu',
    hidden: '',
  });
  // A release landing on a menu item must never surface the native context
  // menu; the host stage and viewer suppress it elsewhere.
  root.addEventListener('contextmenu', (event) => event.preventDefault());
  host.append(root);

  let session = null;
  let hoveredItemId = null;
  let pressedNode = null;

  // Pointer currently holding a button, tracked at window capture so the
  // widget observes the initiating press before any canvas or viewer handler
  // consumes it. Cleared when that pointer releases.
  let heldPointer = null;
  function trackPointerPress(event) {
    heldPointer = {
      pointerId: event.pointerId,
      button: event.button,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
  }
  function trackPointerRelease(event) {
    if (heldPointer?.pointerId === event.pointerId) heldPointer = null;
  }
  window.addEventListener('pointerdown', trackPointerPress, true);
  window.addEventListener('pointerup', trackPointerRelease, true);
  window.addEventListener('pointercancel', trackPointerRelease, true);

  function clearListeners() {
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
    window.removeEventListener('pointermove', onPressPointerMove, true);
    window.removeEventListener('pointerup', onPressPointerEnd, true);
    window.removeEventListener('pointercancel', onPressPointerEnd, true);
  }

  function close({ notify = true } = {}) {
    if (!session) return;
    const prev = session;
    session = null;
    hoveredItemId = null;
    if (pressedNode) {
      pressedNode.classList.remove('is-active');
      pressedNode = null;
    }
    clearListeners();
    root.hidden = true;
    root.textContent = '';
    if (notify) {
      prev.onHover?.(null);
      prev.onClose?.();
    }
  }

  function onDocumentPointerDown(event) {
    if (!session) return;
    if (root.contains(event.target)) return;
    close({ notify: true });
  }

  function onDocumentKeyDown(event) {
    if (!session) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      close({ notify: true });
    }
  }

  // --- press-session (marking menu) gesture handling ---------------------

  /**
   * Resolve the option under a client point during a press session. An exact
   * hit on an option button always wins; otherwise the pointer's radial
   * sector (nearest option angle) applies, bounded by the dead and outer
   * release radii.
   */
  function itemAtClientPoint(clientX, clientY) {
    if (!session) return null;
    const under = document.elementFromPoint(clientX, clientY);
    const hitId = under?.closest?.('.radial-menu-item')?.dataset.radialId ?? null;
    if (hitId) return session.items.find((item) => item.id === hitId) ?? null;

    const dx = clientX - session.hostRect.left - session.cx;
    const dy = clientY - session.hostRect.top - session.cy;
    const dist = Math.hypot(dx, dy);
    if (!(dist >= DEAD_ZONE_RADIUS_PX && dist <= OUTER_ZONE_RADIUS_PX)) return null;
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    let best = null;
    let bestDiff = Infinity;
    for (const item of session.items) {
      let diff = Math.abs(angle - item.angleDeg) % 360;
      if (diff > 180) diff = 360 - diff;
      if (diff < bestDiff) {
        bestDiff = diff;
        best = item;
      }
    }
    return best;
  }

  /** Shared highlight state for press-session sectors and pointer hover. */
  function setGestureItem(item) {
    if (!session) return;
    const next = item && !item.disabled ? item : null;
    if (hoveredItemId === (next?.id ?? null)) return;
    hoveredItemId = next?.id ?? null;
    const nextNode = next ? session.itemNodes.get(next.id) ?? null : null;
    if (pressedNode && pressedNode !== nextNode) pressedNode.classList.remove('is-active');
    pressedNode = nextNode;
    if (pressedNode) pressedNode.classList.add('is-active');
    if (next) {
      session.noteEl.textContent = next.roleHint
        ? `${next.label} (${next.code}) · ${next.roleHint}`
        : (next.title ?? session.note);
      session.onHover?.(next);
    } else {
      session.noteEl.textContent = session.note;
      session.onHover?.(null);
    }
  }

  function onPressPointerMove(event) {
    if (!session?.press || event.pointerId !== session.press.pointerId) return;
    // Keep the whole viewport quiet for the gesture: no camera control, no
    // surface hover, no canvas capture handler needs this move.
    event.stopImmediatePropagation();
    if (!session.press.moved) {
      const dist = Math.hypot(event.clientX - session.press.startX, event.clientY - session.press.startY);
      if (dist < MARK_DRAG_THRESHOLD_PX) return;
      session.press.moved = true;
    }
    setGestureItem(itemAtClientPoint(event.clientX, event.clientY));
  }

  function switchToClickMode() {
    if (!session) return;
    session.press = null;
    window.removeEventListener('pointermove', onPressPointerMove, true);
    window.removeEventListener('pointerup', onPressPointerEnd, true);
    window.removeEventListener('pointercancel', onPressPointerEnd, true);
    if (pressedNode) {
      pressedNode.classList.remove('is-active');
      pressedNode = null;
    }
    hoveredItemId = null;
    session.noteEl.textContent = session.note;
    session.onHover?.(null);
  }

  function triggerItem(item) {
    if (!session || !item || item.disabled) return;
    if (Array.isArray(item.children) && item.children.length) {
      session.stack.push({
        title: session.title,
        subtitle: session.subtitle,
        note: session.note,
        items: session.items,
      });
      switchToClickMode();
      renderRing({
        title: item.submenuTitle ?? item.label ?? item.code ?? '',
        subtitle: item.submenuSubtitle ?? '',
        note: item.submenuNote ?? item.title ?? session.note,
        items: item.children,
      });
      return;
    }
    const callback = session.onSelect;
    close({ notify: false });
    callback?.(item);
  }

  /**
   * Conclude the marking gesture.
   * - Releasing before crossing MARK_DRAG_THRESHOLD_PX keeps the menu open in
   *   click mode regardless of whether viewport clamping shifted the ring.
   * - Releasing on an enabled option executes it (or opens its submenu in click mode).
   * - Releasing inside the central hub keeps the menu open in click mode so
   *   users can click options and navigate submenus comfortably.
   * - Releasing outside the ring or on pointercancel dismisses the menu.
   */
  function onPressPointerEnd(event) {
    if (!session?.press || event.pointerId !== session.press.pointerId) return;
    const canceled = event.type === 'pointercancel' || event.button !== session.press.button;
    swallowDerivedClick();
    if (canceled) {
      close({ notify: true });
      return;
    }
    if (!session.press.moved) {
      const dist = Math.hypot(event.clientX - session.press.startX, event.clientY - session.press.startY);
      if (dist < MARK_DRAG_THRESHOLD_PX) {
        switchToClickMode();
        return;
      }
      session.press.moved = true;
    }
    const item = itemAtClientPoint(event.clientX, event.clientY);
    if (item && !item.disabled) {
      triggerItem(item);
      return;
    }
    const dx = event.clientX - (session.hostRect.left + session.cx);
    const dy = event.clientY - (session.hostRect.top + session.cy);
    if (Math.hypot(dx, dy) < DEAD_ZONE_RADIUS_PX) {
      switchToClickMode();
      return;
    }
    close({ notify: true });
  }

  /** Stop the one click/auxclick synthesized right after the gesture release. */
  function swallowDerivedClick() {
    const gestureButton = session?.press?.button ?? 2;
    const swallow = (event) => {
      if (event.type === 'auxclick' && event.button !== gestureButton) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cleanup();
    };
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('click', swallow, true);
      window.removeEventListener('auxclick', swallow, true);
    };
    const timer = setTimeout(cleanup, 350);
    window.addEventListener('click', swallow, true);
    window.addEventListener('auxclick', swallow, true);
  }

  function open({
    anchor,
    title = '',
    subtitle = '',
    note = '',
    ariaLabel = '',
    items = [],
    onHover = null,
    onSelect = null,
    onClose = null,
  }) {
    close({ notify: false });
    if (!items.length) return;

    const hostRect = host.getBoundingClientRect();
    const rawX = Number.isFinite(anchor?.x) ? anchor.x - hostRect.left : hostRect.width / 2;
    const rawY = Number.isFinite(anchor?.y) ? anchor.y - hostRect.top : hostRect.height / 2;
    const minX = Math.min(MENU_HALF_EXTENT_PX + STAGE_MARGIN_PX, hostRect.width / 2);
    const maxX = Math.max(minX, hostRect.width - MENU_HALF_EXTENT_PX - STAGE_MARGIN_PX);
    const minY = Math.min(MENU_HALF_EXTENT_PX + STAGE_MARGIN_PX, hostRect.height / 2);
    const maxY = Math.max(minY, hostRect.height - MENU_HALF_EXTENT_PX - STAGE_MARGIN_PX - 26);
    const cx = Math.round(Math.min(Math.max(rawX, minX), maxX));
    const cy = Math.round(Math.min(Math.max(rawY, minY), maxY));

    session = {
      onHover,
      onSelect,
      onClose,
      title,
      subtitle,
      note,
      noteEl: null,
      items,
      stack: [],
      hostRect,
      cx,
      cy,
      itemNodes: new Map(),
      press: heldPointer ? { ...heldPointer } : null,
    };

    root.style.left = `${cx}px`;
    root.style.top = `${cy}px`;
    root.setAttribute('aria-label', ariaLabel || (title ? `Options for ${title}` : 'Context options'));
    renderRing({ title, subtitle, note, items });
    root.hidden = false;

    // Arm outside-click dismissal after the current pointer cycle finishes;
    // the initiating press has already passed document capture.
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    document.addEventListener('keydown', onDocumentKeyDown, true);
    if (session.press) {
      window.addEventListener('pointermove', onPressPointerMove, true);
      window.addEventListener('pointerup', onPressPointerEnd, true);
      window.addEventListener('pointercancel', onPressPointerEnd, true);
    }
  }

  function renderRing({ title = '', subtitle = '', note = '', items = [] }) {
    if (!session) return;
    session.title = title;
    session.subtitle = subtitle;
    session.note = note;
    session.items = items;
    session.itemNodes.clear();
    hoveredItemId = null;
    pressedNode = null;

    const isSubmenu = session.stack.length > 0;
    const sectors = computeSectors(items);
    const svg = svgEl('svg', {
      class: 'radial-menu-donut',
      viewBox: `${-SVG_HALF} ${-SVG_HALF} ${SVG_HALF * 2} ${SVG_HALF * 2}`,
      width: SVG_HALF * 2,
      height: SVG_HALF * 2,
      role: 'presentation',
    });
    const noteEl = el('div', { class: 'radial-menu-note', text: note });
    session.noteEl = noteEl;

    const hub = el('button', {
      type: 'button',
      class: `radial-menu-hub${isSubmenu ? ' is-back' : ''}`,
      title: isSubmenu ? 'Back to previous menu' : 'Cancel (Esc)',
      'aria-label': isSubmenu ? 'Back to previous menu' : `Cancel selection for ${title || 'item'}`,
      onclick: () => {
        if (session?.stack.length) {
          const parent = session.stack.pop();
          session.onHover?.(null);
          renderRing(parent);
          return;
        }
        close({ notify: true });
      },
    }, [
      el('span', { class: 'radial-menu-hub-title', text: title }),
      subtitle ? el('span', { class: 'radial-menu-hub-sub', text: subtitle }) : null,
      el('span', { class: 'radial-menu-hub-cancel' }, isSubmenu
        ? [icon('arrow-left', { size: 11 }), 'Back']
        : [icon('x', { size: 11 }), 'Esc']),
    ]);

    for (const item of items) {
      const sector = sectors.get(item.id);
      const midRad = (sector.midDeg * Math.PI) / 180;
      const cosM = Math.cos(midRad);
      const sinM = Math.sin(midRad);
      const restX = (cosM * EXPLODE_REST_PX).toFixed(2);
      const restY = (sinM * EXPLODE_REST_PX).toFixed(2);
      const hoverX = (cosM * EXPLODE_HOVER_PX).toFixed(2);
      const hoverY = (sinM * EXPLODE_HOVER_PX).toFixed(2);
      const lx = (cosM * R_LABEL).toFixed(2);
      const ly = (sinM * R_LABEL).toFixed(2);
      const hasChildren = Array.isArray(item.children) && item.children.length > 0;
      const primaryText = `${item.code ?? item.label}${hasChildren ? ' ›' : ''}`;
      const secondaryText = item.label && item.label !== item.code ? item.label : '';

      const group = svgEl('g', {
        class: `radial-menu-item${item.disabled ? ' is-disabled' : ''}${item.insertAtTop ? ' is-priority-replace' : ''}`,
        role: 'menuitem',
        tabindex: item.disabled ? '-1' : '0',
        'aria-disabled': item.disabled ? 'true' : null,
        'aria-label': item.title ?? `${item.label} ${item.code ?? ''}`.trim(),
        'data-radial-id': item.id,
      });
      group.style.setProperty('--ex', `${restX}px`);
      group.style.setProperty('--ey', `${restY}px`);
      group.style.setProperty('--ex-hover', `${hoverX}px`);
      group.style.setProperty('--ey-hover', `${hoverY}px`);
      if (item.color) group.style.setProperty('--axis-color', item.color);

      group.append(
        svgEl('path', {
          class: 'radial-menu-wedge',
          d: annularWedgePath(sector.startDeg, sector.endDeg, R_IN, R_OUT, SLICE_GAP_PX),
        }),
        svgEl('path', {
          class: 'radial-menu-accent',
          d: accentArcPath(sector.startDeg, sector.endDeg, R_ACCENT, SLICE_GAP_PX),
        }),
      );

      const codeEl = svgEl('text', {
        class: 'radial-menu-svg-code',
        x: lx,
        y: secondaryText ? (Number(ly) - 3).toFixed(2) : (Number(ly) + 3).toFixed(2),
        'text-anchor': 'middle',
      });
      codeEl.textContent = primaryText;
      group.append(codeEl);

      if (secondaryText) {
        const subEl = svgEl('text', {
          class: 'radial-menu-svg-label',
          x: lx,
          y: (Number(ly) + 10).toFixed(2),
          'text-anchor': 'middle',
        });
        subEl.textContent = secondaryText;
        group.append(subEl);
      }

      session.itemNodes.set(item.id, group);

      group.addEventListener('click', (event) => {
        event.stopPropagation();
        triggerItem(item);
      });
      group.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          triggerItem(item);
        }
      });

      const enter = () => {
        if (!session) return;
        if (session.press) return setGestureItem(item);
        if (item.disabled || hoveredItemId === item.id) return;
        hoveredItemId = item.id;
        noteEl.textContent = item.roleHint
          ? `${item.label} (${item.code}) · ${item.roleHint}`
          : (item.title ?? note);
        session.onHover?.(item);
      };
      const leave = () => {
        if (!session) return;
        if (session.press) {
          if (hoveredItemId === item.id) setGestureItem(null);
          return;
        }
        if (!session || hoveredItemId !== item.id) return;
        hoveredItemId = null;
        noteEl.textContent = note;
        session.onHover?.(null);
      };
      group.addEventListener('pointerenter', enter);
      group.addEventListener('focus', enter);
      group.addEventListener('pointerleave', leave);
      group.addEventListener('blur', leave);
      svg.append(group);
    }

    root.replaceChildren(svg, hub, noteEl);
  }

  return {
    open,
    close: () => close({ notify: true }),
    isOpen: () => Boolean(session),
    destroy() {
      close({ notify: false });
      window.removeEventListener('pointerdown', trackPointerPress, true);
      window.removeEventListener('pointerup', trackPointerRelease, true);
      window.removeEventListener('pointercancel', trackPointerRelease, true);
      root.remove();
    },
  };
}
