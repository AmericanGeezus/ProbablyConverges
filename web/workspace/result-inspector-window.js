// Movable stage window for per-item Results inspectors (Bodies and Connections). Presentation only: the window owns its position
// and a small browser preference for that position; it never holds physical,
// run, or selection state — callers project plain DOM nodes and decide what a
// close action means.

import { el, icon } from './dom.js';
import { makeDraggable } from './layer-window.js';

const STORAGE_KEY = 'pc-result-inspector-window';

/** Keep at least this much of the window inside the stage when clamping. */
const HEADER_REACH_PX = 120;
const EDGE_MARGIN_PX = 8;

/**
 * Build the draggable inspector window inside the stage host.
 * @param {HTMLElement} stageHost positioned stage container
 */
export function createResultInspectorWindow(stageHost) {
  const title = el('h2', { class: 'result-inspector-title' });
  const closeButton = el('button', {
    type: 'button',
    class: 'tool-btn icon-btn',
    'aria-label': 'Close details',
    title: 'Close details',
  }, [icon('x', { size: 14 })]);
  const content = el('div', { class: 'result-inspector-content' });
  const node = el('aside', {
    class: 'result-inspector-window',
    id: 'resultInspectorWindow',
    'aria-label': 'Result item details',
    hidden: '',
  }, [
    el('header', { class: 'result-inspector-head' }, [title, closeButton]),
    content,
  ]);
  stageHost.append(node);

  let closeHandler = null;

  function clampPosition(left, top) {
    const hostRect = stageHost.getBoundingClientRect();
    const width = node.offsetWidth || 320;
    const maxX = Math.max(EDGE_MARGIN_PX, hostRect.width - HEADER_REACH_PX);
    const minX = Math.min(EDGE_MARGIN_PX, -(width - HEADER_REACH_PX));
    return {
      left: Math.min(Math.max(left, minX), maxX),
      top: Math.min(Math.max(top, 0), Math.max(0, hostRect.height - 44)),
    };
  }

  // Dragging moves the window within the stage; the preference is written
  // once per completed move, never during render or while dragging.
  const header = node.querySelector('.result-inspector-head');
  const drag = makeDraggable(header, {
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
    const resolved = drag.value() ??
      clampPosition(stageHost.getBoundingClientRect().width - (node.offsetWidth || 320) - 12, 12);
    drag.setValue(clampPosition(resolved.left, resolved.top));
  }

  // Keep the header reachable when the stage (drawer layout) changes size.
  const observer = new ResizeObserver(() => {
    if (node.hidden) return;
    place();
  });
  observer.observe(stageHost);

  closeButton.addEventListener('click', () => {
    const handler = closeHandler;
    node.hidden = true;
    content.replaceChildren();
    closeHandler = null;
    handler?.();
  });

  return {
    node,
    /**
     * Project one inspector DOM node. Reuse the same window for every list;
     * the last projection wins. Position restores from the session value or
     * the saved browser preference and is clamped to the current stage.
     * @param {{title: string, content: Node, onClose?: Function}} payload
     */
    show({ title: titleText, content: contentNode, onClose = null }) {
      closeHandler = onClose;
      title.textContent = titleText;
      content.replaceChildren(contentNode);
      const wasHidden = node.hidden;
      node.hidden = false;
      // Re-clamp on every show (never writes storage); the position itself
      // only changes by dragging.
      place();
      return wasHidden;
    },
    /** Hide and clear the projected content (and its close action). */
    hide() {
      node.hidden = true;
      content.replaceChildren();
      closeHandler = null;
    },
  };
}
