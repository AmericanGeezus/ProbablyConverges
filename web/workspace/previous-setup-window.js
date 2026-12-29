// Lightweight floating crib-sheet window for comparing against a previous setup
// while configuring a new geometry revision. Presentation only: owns open/scope
// state and saved stage position; callers supply rendered section nodes.

import { el, icon } from './dom.js';
import { makeDraggable } from './layer-window.js';

const STORAGE_KEY = 'pc-previous-setup-window';
const HEADER_REACH_PX = 100;
const EDGE_MARGIN_PX = 8;

const STEP_LABELS = {
  geometry: 'geometry',
  material: 'material',
  print: 'print-bed',
  connections: 'connections',
  supports: 'supports',
  loads: 'loads',
  solver: 'mesh & solver',
};

/**
 * Bind the floating Previous setup crib sheet and its left-rail toggle button.
 * @param {{node: HTMLElement, toggle: HTMLButtonElement, stageHost: HTMLElement}} options
 */
export function createPreviousSetupWindow({ node, toggle, stageHost }) {
  const title = el('h2', { class: 'previous-setup-title' });
  const scopeBtn = el('button', {
    type: 'button',
    class: 'tool-btn previous-setup-scope',
    hidden: '',
  });
  const closeBtn = el('button', {
    type: 'button',
    class: 'tool-btn icon-btn',
    'aria-label': 'Close previous setup',
    title: 'Close previous setup',
  }, [icon('x', { size: 14 })]);
  const head = el('header', { class: 'previous-setup-head' }, [
    title,
    el('div', { class: 'previous-setup-actions' }, [scopeBtn, closeBtn]),
  ]);
  const body = el('div', { class: 'previous-setup-body', tabindex: '0' });
  const emptyNote = el('p', { class: 'hint previous-setup-empty', hidden: '' });

  node.classList.add('previous-setup-window');
  node.replaceChildren(head, body);

  let available = false;
  let open = false;
  let inSetupMode = false;
  let activeTask = null;
  let showAllInTask = false;
  let onOpenHandler = null;

  function clampPosition(left, top) {
    const hostRect = stageHost.getBoundingClientRect();
    const width = node.offsetWidth || 300;
    const maxX = Math.max(EDGE_MARGIN_PX, hostRect.width - HEADER_REACH_PX);
    const minX = Math.min(EDGE_MARGIN_PX, -(width - HEADER_REACH_PX));
    return {
      left: Math.min(Math.max(left, minX), maxX),
      top: Math.min(Math.max(top, 0), Math.max(0, hostRect.height - 40)),
    };
  }

  const drag = makeDraggable(head, {
    guard: (event) => Boolean(event.target.closest('button')),
    dragClass: null,
    storageKey: STORAGE_KEY,
    deserialize: (raw) => {
      try {
        const saved = JSON.parse(raw ?? 'null');
        if (!saved || typeof saved !== 'object') return null;
        const left = Number(saved.left);
        const top = Number(saved.top);
        if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
        return { left, top };
      } catch {
        return null;
      }
    },
    clamp: ({ left, top }) => clampPosition(left, top),
    apply: (pos) => {
      node.style.left = `${pos.left}px`;
      node.style.top = `${pos.top}px`;
    },
    readOrigin: () => {
      const hostRect = stageHost.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      return { left: rect.left - hostRect.left, top: rect.top - hostRect.top };
    },
    resetOnDoubleClick: false,
  });

  function place() {
    const resolved = drag.value() ?? clampPosition(12, 12);
    drag.setValue(clampPosition(resolved.left, resolved.top));
  }

  const observer = new ResizeObserver(() => {
    if (node.hidden) return;
    place();
  });
  observer.observe(stageHost);

  function applyScope() {
    const scoped = Boolean(activeTask) && !showAllInTask;
    const sections = body.querySelectorAll('[data-section-kind]');
    let visibleCount = 0;
    for (const section of sections) {
      const match = !scoped || section.dataset.sectionKind === activeTask;
      section.hidden = !match;
      if (match) visibleCount += 1;
    }
    scopeBtn.hidden = !activeTask || !sections.length;
    if (!scopeBtn.hidden) {
      scopeBtn.textContent = showAllInTask ? 'This step' : 'All';
      scopeBtn.title = showAllInTask
        ? `Show only ${STEP_LABELS[activeTask] ?? activeTask}`
        : 'Show all sections of previous setup';
    }
    if (scoped && sections.length && visibleCount === 0) {
      emptyNote.textContent = `No saved ${STEP_LABELS[activeTask] ?? activeTask} in previous setup.`;
      emptyNote.hidden = false;
    } else {
      emptyNote.hidden = true;
    }
  }

  function syncVisibility() {
    const showToggle = available && inSetupMode;
    const showWindow = showToggle && open;
    toggle.hidden = !showToggle;
    toggle.classList.toggle('active', showWindow);
    toggle.setAttribute('aria-expanded', String(showWindow));
    const wasHidden = node.hidden;
    node.hidden = !showWindow;
    if (showWindow) {
      applyScope();
      if (wasHidden) {
        place();
        onOpenHandler?.();
      }
    }
  }

  toggle.addEventListener('click', () => {
    if (!available || !inSetupMode) return;
    open = !open;
    syncVisibility();
  });

  closeBtn.addEventListener('click', () => {
    open = false;
    syncVisibility();
  });

  scopeBtn.addEventListener('click', () => {
    showAllInTask = !showAllInTask;
    applyScope();
  });

  return {
    node,
    /** Set whether the workspace is in Setup mode and which setup step (if any) is active. */
    setContext({ mode, task }) {
      const taskChanged = task !== activeTask;
      inSetupMode = mode === 'setup';
      activeTask = task ?? null;
      if (taskChanged) showAllInTask = false;
      syncVisibility();
    },
    /** Provide or clear the reference payload. */
    setReference(payload, { openWindow } = {}) {
      if (!payload) {
        available = false;
        open = false;
        onOpenHandler = null;
        title.textContent = '';
        body.replaceChildren();
        syncVisibility();
        return;
      }
      available = true;
      onOpenHandler = payload.onOpen ?? null;
      title.textContent = payload.title || 'Previous setup';
      body.replaceChildren(
        ...(payload.nodes ?? []),
        emptyNote,
      );
      if (typeof openWindow === 'boolean') open = openWindow;
      syncVisibility();
    },
    /** Update just the rendered body nodes (e.g., when an async origin run finishes loading). */
    setContent(titleText, nodes) {
      if (titleText) title.textContent = titleText;
      body.replaceChildren(...nodes, emptyNote);
      applyScope();
    },
    /** Open or close programmatically if available. */
    setOpen(nextOpen) {
      if (!available) return;
      open = Boolean(nextOpen);
      syncVisibility();
    },
    isOpen() {
      return available && inSetupMode && open;
    },
  };
}
