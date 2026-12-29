// Shared layer-window chrome for the Illustrator-style right-side windows,
// their overflow popovers, and the movable stage windows paired with them.
// Presentation-only: nothing here touches physical case state, and layer-window
// interaction state (solo, hidden, expanded, batch limits) is deliberately
// ephemeral — it is never persisted.

/** Rows shown per group before a "Show more…" disclosure. */
export const DEFAULT_ROW_BATCH = 60;

/**
 * Place an overflow popover as a fixed-position menu anchored under its toggle
 * button, clamped to the viewport with an 8 px margin. Call when the popover's
 * `beforetoggle` event reports `newState === 'open'`.
 *
 * @param {HTMLElement} menu popover menu element (`popover` attribute set)
 * @param {HTMLElement} button toggle button that anchors the menu
 */
export function positionOverflowMenu(menu, button) {
  menu.style.display = '';
  menu.style.position = 'fixed';
  menu.style.inset = 'auto';
  menu.style.margin = '0';
  const rect = button.getBoundingClientRect();
  const top = Math.max(8, Math.min(window.innerHeight - 16, Math.round(rect.bottom + 4)));
  const right = Math.max(8, Math.min(Math.round(window.innerWidth - rect.right), Math.max(8, window.innerWidth - 268)));
  menu.style.top = `${top}px`;
  menu.style.right = `${right}px`;
}

/**
 * Shared ephemeral interaction state for one layer window: the row-batch
 * limit, the expanded/hidden row sets, the solo/isolate target, the Peek
 * ghosting toggle, the neutral-clay override, and the currently open overflow
 * popover. Solo and hidden state are ephemeral and never saved. Window-specific
 * state (selections, hover, per-window query flags) stays in the window
 * factory; only the vocabulary every layer window shares lives here.
 *
 * @param {{
 *   batch?: number,
 *   expanded?: Iterable<string>,
 * }} [options]
 */
export function createLayerWindowState({ batch = DEFAULT_ROW_BATCH, expanded = [] } = {}) {
  const state = {
    /** Rows shown per group before a "Show more…" disclosure. */
    batch,
    /** Ephemeral solo/isolate target; shape is window-specific. Never persisted. */
    solo: null,
    /** Ghost surrounding context so buried rows stay visible and clickable. */
    peek: true,
    /** Neutral-clay shading override toggled from the overflow menu. */
    neutralClay: true,
    expanded: new Set(expanded),
    hidden: new Set(),
    rowLimits: new Map(),
    /** This render's overflow toggle button, if any. */
    overflowBtn: null,
    /** This render's overflow popover menu, if any. */
    overflowMenu: null,

    /** Rows currently shown for `key` before a "Show more…" disclosure. */
    rowLimit(key) {
      return state.rowLimits.get(key) ?? state.batch;
    },

    /** Extend the visible rows for `key` by one more batch. */
    showMoreRows(key) {
      state.rowLimits.set(key, state.rowLimit(key) + state.batch);
    },

    /** True when this render's overflow popover is open and still attached. */
    overflowOpen() {
      return Boolean(state.overflowMenu?.isConnected && state.overflowMenu.matches(':popover-open'));
    },

    /** Close the overflow popover while it is still attached. */
    hideOverflow() {
      if (state.overflowOpen()) state.overflowMenu.hidePopover();
    },

    /**
     * Escape handling for an open overflow popover: hides it, returns focus to
     * its toggle button, and reports whether the event was consumed.
     */
    closeOverflowOnEscape() {
      if (!state.overflowOpen()) return false;
      state.overflowMenu.hidePopover();
      state.overflowBtn?.focus();
      return true;
    },

    /**
     * Hide an open overflow popover before a re-render and report whether it
     * should be reopened afterwards via `reopenOverflow()`.
     */
    prepareRender() {
      const reopen = state.overflowOpen();
      if (reopen) state.overflowMenu.hidePopover();
      return reopen;
    },

    /** Reopen the popover after a re-render (pair with `prepareRender()`). */
    reopenOverflow() {
      if (state.overflowMenu) {
        try { state.overflowMenu.showPopover({ source: state.overflowBtn }); } catch { state.overflowMenu.showPopover?.(); }
      }
    },

    /** Close the overflow popover and drop both overflow references. */
    forgetOverflow() {
      state.hideOverflow();
      state.overflowBtn = null;
      state.overflowMenu = null;
    },

    /**
     * Clear the ephemeral collections for a fresh model or session, optionally
     * reseeding the expanded set.
     */
    reset({ expanded: seed = [] } = {}) {
      state.expanded = new Set(seed);
      state.hidden.clear();
      state.rowLimits.clear();
      state.solo = null;
    },
  };
  return state;
}

function readStoredValue(storageKey, deserialize) {
  if (!storageKey) return null;
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw == null) return null;
    return deserialize(raw);
  } catch { /* ignore storage errors */ }
  return null;
}

/** Default stored payload for move drags: a `{ left, top }` JSON object. */
function defaultDeserializePosition(raw) {
  try {
    const saved = JSON.parse(raw ?? 'null');
    if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
      return { left: saved.left, top: saved.top };
    }
  } catch { /* ignore storage errors */ }
  return null;
}

/**
 * One shared pointer-driven move/resize gesture used by the floating stage
 * windows, the appearance legend, the result inspector, and the drawer/panel
 * resizers.
 *
 * Pointer movement is projected into a value — a `{ left, top }` position by
 * default, or any value via `project` (a width number for resizers) — then
 * normalized with `clamp`, rendered with `apply`, and persisted once per
 * completed drag under `storageKey`. Double-clicking the handle resets the
 * value to `null` (`apply` renders that as the default position/size) and
 * clears the stored preference.
 *
 * Callers keep their own click guard, clamping rule, storage payload, and
 * double-click extras; this helper owns the shared pointer plumbing: the
 * button-0 start, the movement threshold, pointer capture with `pointercancel`
 * cleanup, and the drag classes.
 *
 * @template T
 * @param {HTMLElement} node element whose `pointerdown` starts the gesture
 * @param {{
 *   handle?: string | HTMLElement | null,
 *   guard?: ((event: PointerEvent, handleEl: HTMLElement) => boolean) | null,
 *   threshold?: number,
 *   capture?: boolean,
 *   dragClass?: string | null,
 *   dragClassOnMove?: boolean,
 *   bodyClass?: string | null,
 *   readOrigin?: (() => T) | null,
 *   project?: ((context: { dx: number, dy: number, origin: T, node: HTMLElement }) => T) | null,
 *   clamp?: ((value: T) => T) | null,
 *   apply?: ((value: T | null) => void) | null,
 *   storageKey?: string | null,
 *   deserialize?: ((raw: string) => T | null) | null,
 *   serialize?: ((value: T) => string) | null,
 *   persist?: 'ifMoved' | 'always' | 'never',
 *   persistValue?: (() => T) | null,
 *   resetOnDoubleClick?: boolean,
 *   dblclickTarget?: string | HTMLElement | null,
 *   onDragEnd?: ((context: { value: T | null, moved: boolean }) => void) | null,
 *   onDoubleClickReset?: ((event: MouseEvent) => void) | null,
 * }} options
 * @returns {{ value(): T | null, setValue(next: T | null): void }}
 */
export function makeDraggable(node, {
  handle = null,
  guard = null,
  threshold = 0,
  capture = true,
  dragClass = 'is-dragging',
  dragClassOnMove = false,
  bodyClass = null,
  readOrigin = null,
  project = null,
  clamp = null,
  apply = null,
  storageKey = null,
  deserialize = defaultDeserializePosition,
  serialize = null,
  persist = 'ifMoved',
  persistValue = null,
  resetOnDoubleClick = true,
  dblclickTarget = null,
  onDragEnd = null,
  onDoubleClickReset = null,
} = {}) {
  const writeValue = apply ?? ((next) => {
    if (!next) {
      node.style.left = '';
      node.style.top = '';
      return;
    }
    node.style.left = `${next.left}px`;
    node.style.top = `${next.top}px`;
  });
  const projectValue = project
    ?? (({ origin, dx, dy }) => ({ left: origin.left + dx, top: origin.top + dy }));
  const readOriginValue = readOrigin ?? (() => ({ left: node.offsetLeft, top: node.offsetTop }));
  const serializeValue = serialize ?? JSON.stringify;

  let value = readStoredValue(storageKey, deserialize);
  let active = null; // { pointerId, startX, startY, origin, moved }

  function resolveTarget(event, target) {
    if (!target) return node;
    if (typeof target === 'string') return event.target?.closest?.(target) ?? null;
    return target;
  }

  function shouldIgnore(event, handleEl) {
    if (event.button !== 0) return true;
    if (!handleEl) return true;
    return Boolean(guard?.(event, handleEl));
  }

  const onMove = (event) => {
    if (!active || event.pointerId !== active.pointerId) return;
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    if (!active.moved && Math.hypot(dx, dy) < threshold) return;
    if (!active.moved) {
      active.moved = true;
      if (dragClass && dragClassOnMove) node.classList.add(dragClass);
    }
    let next = projectValue({ dx, dy, origin: active.origin, node });
    if (clamp) next = clamp(next);
    value = next;
    writeValue(next);
  };

  const onEnd = (event) => {
    if (!active || event.pointerId !== active.pointerId) return;
    const { moved, listenTarget } = active;
    active = null;
    listenTarget.removeEventListener('pointermove', onMove);
    listenTarget.removeEventListener('pointerup', onEnd);
    listenTarget.removeEventListener('pointercancel', onEnd);
    if (dragClass) node.classList.remove(dragClass);
    if (bodyClass) document.body.classList.remove(bodyClass);
    if (storageKey && (persist === 'always' || (persist === 'ifMoved' && moved))) {
      try { localStorage.setItem(storageKey, serializeValue(persistValue ? persistValue() : value)); } catch { /* ignore storage errors */ }
    }
    onDragEnd?.({ value, moved });
  };

  node.addEventListener('pointerdown', (event) => {
    if (active) return;
    const handleEl = resolveTarget(event, handle);
    if (shouldIgnore(event, handleEl)) return;
    event.preventDefault();
    // With pointer capture the move/end events retarget to the handle;
    // otherwise (uncaptured drags) they are observed at the window.
    const listenTarget = capture ? handleEl : window;
    active = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: readOriginValue(),
      moved: false,
      listenTarget,
    };
    if (dragClass && !dragClassOnMove) node.classList.add(dragClass);
    if (bodyClass) document.body.classList.add(bodyClass);
    if (capture) handleEl.setPointerCapture(event.pointerId);
    listenTarget.addEventListener('pointermove', onMove);
    listenTarget.addEventListener('pointerup', onEnd);
    listenTarget.addEventListener('pointercancel', onEnd);
  });

  if (resetOnDoubleClick) {
    node.addEventListener('dblclick', (event) => {
      const handleEl = resolveTarget(event, dblclickTarget ?? handle);
      if (shouldIgnore(event, handleEl)) return;
      event.preventDefault();
      if (storageKey) {
        try { localStorage.removeItem(storageKey); } catch { /* ignore storage errors */ }
      }
      value = null;
      writeValue(null);
      onDoubleClickReset?.(event);
    });
  }

  return {
    value: () => value,
    setValue(next) {
      value = next;
      writeValue(next);
    },
  };
}

/**
 * Shared footer for floating item detail windows (#setupEditorWindow) in Guided
 * setup mode. Renders a concise readiness hint and a Confirm button that closes
 * the item editor once its requirements are met. Returns null in Ledger mode so
 * familiar users confirm once from the docked task bar.
 *
 * @param {{
 *   guided: boolean,
 *   ready: boolean,
 *   reason?: string,
 *   label?: string,
 *   onConfirm: () => void,
 * }} options
 * @returns {HTMLElement | null}
 */
export function createGuidedConfirmFooter({ guided, ready, reason = '', label = 'Confirm', onConfirm }) {
  if (!guided) return null;
  const footer = document.createElement('div');
  footer.className = 'setup-editor-footer';

  const status = document.createElement('span');
  status.className = `setup-editor-footer-hint${ready ? '' : ' is-missing'}`;
  status.textContent = ready ? 'Ready' : (reason || 'Complete required selections first.');

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tool-btn setup-confirm setup-editor-confirm';
  btn.textContent = label;
  btn.disabled = !ready;
  btn.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || btn.disabled) return;
    const editor = footer.parentElement;
    const active = document.activeElement;
    if (
      active &&
      active !== btn &&
      editor?.contains(active) &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT')
    ) {
      if (typeof active.reportValidity === 'function' && !active.reportValidity()) {
        event.preventDefault();
        return;
      }
      // Flush the pending input change (which may synchronously re-render and
      // replace this button) and then immediately run Confirm on the first click.
      event.preventDefault();
      active.blur();
      onConfirm?.();
    }
  });
  btn.addEventListener('click', () => {
    if (!btn.disabled) onConfirm?.();
  });

  footer.append(status, btn);
  return footer;
}
