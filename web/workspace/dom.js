import { formatNumber } from '../number-format.js';

/** Create an element with attributes and children. */
export function el(tag, attributes = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = typeof value === 'number' ? formatNumber(value) : value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function')
      node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined) continue;
    node.append(child instanceof Node ? child : document.createTextNode(typeof child === 'number' ? formatNumber(child) : String(child)));
  }
  return node;
}

/**
 * Create a theme-tinted SVG icon backed by a static asset in /icons/<name>.svg.
 * Uses CSS mask-image so icons inherit currentColor cleanly with zero build step.
 * @param {string} name icon filename without .svg extension
 * @param {{ size?: number, class?: string, title?: string }} [opts]
 */
export function icon(name, opts = {}) {
  const classes = ['pc-icon'];
  if (opts.class) classes.push(opts.class);
  const node = document.createElement('span');
  node.className = classes.join(' ');
  node.setAttribute('aria-hidden', 'true');
  node.style.setProperty('--icon', `url('/icons/${name}.svg')`);
  if (opts.size) node.style.setProperty('--icon-size', `${opts.size}px`);
  if (opts.title) node.title = opts.title;
  return node;
}
