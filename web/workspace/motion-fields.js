import { el } from './dom.js';

// Keep partially typed values (e.g. "-" or "0.") local to the field. A
// complete number updates the sections and 3D overlay immediately.
export function motionNumber(title, value, commit, attrs = {}) {
  const input = el('input', {
    type: 'number',
    step: 'any',
    class: 'form-control',
    'aria-label': title,
    value: Number.isFinite(value) ? Number(value.toPrecision(10)) : '',
    ...attrs,
  });
  let last = input.valueAsNumber;
  const update = () => {
    if (!Number.isFinite(input.valueAsNumber) || input.valueAsNumber === last) return;
    last = input.valueAsNumber;
    commit(last);
  };
  input.oninput = update;
  input.onchange = () => {
    if (Number.isFinite(input.valueAsNumber)) update();
    else input.value = Number.isFinite(last) ? last : '';
  };
  return input;
}

// Replacing a focused input interrupts decimal entry and can consume the next
// click on Confirm. Keep its path mounted and refresh the siblings on each
// level (dependent values, warnings, actions and their current callbacks).
export function refreshMotionFields(body, replacement) {
  const focused = document.activeElement;
  if (!body?.contains(focused) || !focused.matches('.conn-motion-panel input[aria-label]'))
    return false;
  const match = [...replacement.querySelectorAll('input')].find(
    (node) => node.getAttribute('aria-label') === focused.getAttribute('aria-label'),
  );
  if (!match) return false;
  const path = [];
  let live = focused,
    fresh = match;
  while (live !== body && fresh !== replacement) {
    if (live.tagName !== fresh.tagName) return false;
    path.push([live, fresh]);
    live = live.parentNode;
    fresh = fresh.parentNode;
  }
  if (live !== body || fresh !== replacement) return false;
  for (const [current, next] of path) {
    const siblings = [...next.parentNode.childNodes];
    const index = siblings.indexOf(next);
    while (current.previousSibling) current.previousSibling.remove();
    while (current.nextSibling) current.nextSibling.remove();
    current.before(...siblings.slice(0, index));
    current.after(...siblings.slice(index + 1));
  }
  return true;
}
