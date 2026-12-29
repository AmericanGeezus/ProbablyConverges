// Fixed-position study-frame axis gizmo. The SVG is viewport chrome, not
// another model or another physical coordinate system. A signed ray snaps the
// camera to look from that signed study axis; orbiting only changes the SVG.
import { AXIS_COLORS } from './appearance-settings.js';
export const STUDY_AXIS_COLORS = AXIS_COLORS;
const AXES = ['x', 'y', 'z'];
let nextGizmoId = 0;

/**
 * Project the three signed study axes into camera-local XY. `depth > 0`
 * points toward the viewer. Quaternion order is [x,y,z,w], as in Three.js.
 * @param {number[]} quaternion camera world quaternion
 * @returns {{axis: number, sign: number, x: number, y: number, depth: number}[]}
 */
export function studyAxisEndpoints(quaternion) {
  if (!Array.isArray(quaternion) || quaternion.length !== 4 || !quaternion.every(Number.isFinite))
    throw Error('Study-axis projection needs a finite camera quaternion.');
  const length = Math.hypot(...quaternion);
  if (!(length > 1e-12)) throw Error('Study-axis projection needs a nonzero camera quaternion.');
  const [x, y, z, w] = quaternion.map((value) => -value / (length * length));
  const inverseW = -w;
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const rotation = (vector) => {
    const twice = cross([x, y, z], vector).map((value) => value * 2);
    const folded = cross([x, y, z], twice);
    return vector.map((value, index) => value + inverseW * twice[index] + folded[index]);
  };
  const endpoints = [];
  for (let axis = 0; axis < 3; axis += 1) {
    for (const sign of [1, -1]) {
      const source = [0, 0, 0];
      source[axis] = sign;
      const [screenX, screenY, depth] = rotation(source);
      // SVG +Y points down; camera +Y points up.
      endpoints.push({ axis, sign, x: screenX, y: -screenY, depth });
    }
  }
  return endpoints;
}

function svgElement(document, name, attributes = {}, text = null) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  if (text !== null) node.textContent = text;
  return node;
}

/**
 * Attach one study-frame gizmo to a viewer host. No renderer, scene geometry,
 * storage, or per-frame DOM recreation. Camera updates mutate a bounded set
 * of attributes on existing nodes only. The default `arrows` style draws only
 * axis lines and positive arrowheads. The detailed dock also shows signed
 * labels and terminal markers.
 */
export function createStudyAxisGizmo(host, { onPick, style = 'arrows' } = {}) {
  if (!host || typeof host.appendChild !== 'function' || typeof onPick !== 'function')
    throw Error('Study-axis gizmo needs a host and an axis-pick callback.');
  if (!['arrows', 'detailed'].includes(style)) throw Error('Unknown study-axis gizmo style.');
  const markerPrefix = `study-axis-arrow-${++nextGizmoId}`;
  const document = host.ownerDocument;
  const root = svgElement(document, 'svg', {
    class: 'study-axis-gizmo',
    viewBox: '0 0 120 120',
    role: 'group',
    'aria-label': 'Study frame axis selector',
  });
  root.append(svgElement(document, 'title', {},
    'Study X/Y/Z: arrowheads are positive; unmarked ends are negative. Select either signed axis to align the camera.'));
  const defs = svgElement(document, 'defs');
  const arrowheads = [];
  for (let axis = 0; axis < 3; axis += 1) {
    const marker = svgElement(document, 'marker', {
      id: `${markerPrefix}-${AXES[axis]}`,
      viewBox: '0 0 10 10', refX: 8, refY: 5,
      markerWidth: 5, markerHeight: 5, orient: 'auto-start-reverse',
    });
    const head = svgElement(document, 'path', { d: 'M 0 0 L 10 5 L 0 10 z' });
    arrowheads.push(head);
    marker.append(head);
    defs.append(marker);
  }
  root.append(defs);
  const center = svgElement(document, 'circle', {
    cx: 60, cy: 60, r: 2.4, fill: '#8d9cab', 'pointer-events': 'none',
  });
  root.append(center);
  const entries = studyAxisEndpoints([0, 0, 0, 1]).map((projection) => {
    const id = AXES[projection.axis];
    const signLabel = projection.sign > 0 ? '+' : '−';
    const opposite = projection.sign > 0 ? '−' : '+';
    const group = svgElement(document, 'g', {
      class: 'study-axis-endpoint',
      tabindex: 0,
      role: 'button',
      'data-axis': id,
      'data-sign': projection.sign,
      'aria-label': `View from study ${signLabel}${id.toUpperCase()}, looking toward ${opposite}${id.toUpperCase()}`,
    });
    const hit = svgElement(document, 'line', {
      x1: 60, y1: 60, x2: 60, y2: 60,
      stroke: 'transparent', 'stroke-width': 13,
    });
    const line = svgElement(document, 'line', {
      x1: 60, y1: 60, x2: 60, y2: 60,
      'stroke-width': 2,
      ...(projection.sign > 0 ? { 'marker-end': `url(#${markerPrefix}-${id})` } : {}),
    });
    const terminal = svgElement(document, 'circle', {
      cx: 60, cy: 60, r: 3.1,
      fill: '#111820', 'stroke-width': 1.2,
    });
    const label = svgElement(document, 'text', {
      x: 60, y: 60,
      'text-anchor': 'middle', 'dominant-baseline': 'middle',
    }, `${signLabel}${id.toUpperCase()}`);
    const pick = (event) => {
      event.stopPropagation();
      onPick(id, projection.sign);
    };
    group.addEventListener('click', pick);
    group.addEventListener('pointerdown', (event) => event.stopPropagation());
    group.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      onPick(id, projection.sign);
    });
    group.append(hit, line, terminal, label);
    root.append(group);
    return { projection, group, hit, line, terminal, label };
  });
  host.append(root);
  function setAppearance({ colors, detailed, size, opacity }) {
    host.classList.toggle('study-axis-detailed', detailed);
    host.style.setProperty('--axis-dock-size', `${104 * size}px`);
    host.style.opacity = opacity;
    host.toggleAttribute('inert', opacity === 0);
    center.setAttribute('display', detailed ? 'inline' : 'none');
    arrowheads.forEach((head, axis) => head.setAttribute('fill', colors[axis]));
    for (const { projection, line, terminal, label } of entries) {
      const color = colors[projection.axis];
      line.setAttribute('stroke', color);
      terminal.setAttribute('stroke', color);
      label.setAttribute('fill', color);
      terminal.setAttribute('display', detailed ? 'inline' : 'none');
      label.setAttribute('display', detailed ? 'inline' : 'none');
    }
  }
  setAppearance({ colors: STUDY_AXIS_COLORS, detailed: style === 'detailed', size: 1, opacity: 1 });
  return {
    setAppearance,
    render(quaternion) {
      const projected = studyAxisEndpoints(quaternion).sort((a, b) => a.depth - b.depth);
      for (const current of projected) {
        const entry = entries.find((entry) =>
          entry.projection.axis === current.axis && entry.projection.sign === current.sign);
        const x = 60 + current.x * 41;
        const y = 60 + current.y * 41;
        for (const line of [entry.hit, entry.line]) {
          line.setAttribute('x2', x);
          line.setAttribute('y2', y);
        }
        entry.terminal.setAttribute('cx', x);
        entry.terminal.setAttribute('cy', y);
        entry.label.setAttribute('x', x);
        entry.label.setAttribute('y', y - (current.sign > 0 ? 9 : -9));
        entry.group.setAttribute('data-depth', current.depth);
        entry.group.style.opacity = current.depth < -0.75 ? '0.58' : '1';
        root.append(entry.group); // far axes first; existing nodes move only
      }
    },
    dispose() {
      root.remove();
      host.classList.remove('study-axis-detailed');
      host.style.removeProperty('--axis-dock-size');
      host.style.removeProperty('opacity');
      host.removeAttribute('inert');
    },
  };
}
