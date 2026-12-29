import { el } from './dom.js';
import { axisLabel, measurement, pinGeometry, resolveFit } from './motion-geometry.js';
import { PD_MODES, formatPrescribedAmount } from './prescribed-displacements.js';

const pinColor = 'var(--motion-face, #b7a4ff)';
const boreColor = 'var(--bore-rim, #f9bd65)';
const arrowColor = 'var(--motion-arrow, #40dfd0)';
const guideColor = '#7f9bb4';
const sliceColor = 'var(--bore-section, #50ccff)';

function draw(parent, tag, attrs, text) {
  const shape = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value);
  if (text != null) shape.textContent = text;
  parent.append(shape);
  return shape;
}

function figure(card, height, label) {
  return draw(card, 'svg', {
    viewBox: `0 0 300 ${height}`,
    width: '100%',
    role: 'img',
    'aria-label': label,
    'stroke-linejoin': 'round',
    'stroke-linecap': 'round',
    fill: 'none',
  });
}

function line(svg, x1, y1, x2, y2, stroke, extra = {}) {
  draw(svg, 'line', { x1, x2, y1, y2, stroke, ...extra });
}

function label(svg, x, y, text, fill = 'currentColor', anchor = 'middle') {
  draw(
    svg,
    'text',
    { x, y, fill, 'text-anchor': anchor, 'font-size': 12, 'font-weight': 550 },
    text,
  );
}

function arrow(svg, x, y, dx, dy, color = arrowColor) {
  const length = Math.hypot(dx, dy);
  const g = draw(svg, 'g', {
    transform: `translate(${x} ${y}) rotate(${(Math.atan2(dy, dx) * 180) / Math.PI})`,
  });
  line(g, 0, 0, length - 5, 0, color, { 'stroke-width': 2 });
  draw(g, 'path', { d: `M${length} 0 l-8 -4 v8 Z`, fill: color });
}

// Cut the actual preview triangles, including internal walls. Each crossing
// contributes one segment. Chain coincident endpoints across CAD face seams.
// Keep any open chains as strokes rather than filling imaginary closures.
function section(pin, normal, offset, project) {
  const edges = new Map();
  const connect = (a, b) => {
    if (!edges.has(a)) edges.set(a, new Set());
    edges.get(a).add(b);
  };
  for (const tri of pin.triangles) {
    const hits = [];
    for (let i = 0; i < 3; i++) {
      const a = pin.points[tri[i]],
        b = pin.points[tri[(i + 1) % 3]];
      if (a[normal] > offset === b[normal] > offset) continue;
      const t = (offset - a[normal]) / (b[normal] - a[normal]);
      const point = project(a.map((v, j) => v + t * (b[j] - v)));
      hits.push(point.map((v) => v.toFixed(3)).join(','));
    }
    if (hits.length === 2 && hits[0] !== hits[1]) {
      connect(hits[0], hits[1]);
      connect(hits[1], hits[0]);
    }
  }
  let closed = '',
    open = '';
  for (const [start, neighbors] of edges) {
    while (neighbors.size) {
      let point = start,
        path = 'M' + start;
      while (edges.get(point)?.size) {
        const next = edges.get(point).values().next().value;
        edges.get(point).delete(next);
        edges.get(next).delete(point);
        point = next;
        if (point === start) break;
        path += ' L' + point;
      }
      if (point === start) closed += path + 'Z';
      else open += path;
    }
  }
  return { closed, open };
}

function pinSection(svg, ...args) {
  const { closed, open } = section(...args);
  draw(svg, 'path', {
    d: closed,
    fill: '#49476f',
    'fill-rule': 'evenodd',
    stroke: pinColor,
    'stroke-width': 1.4,
  });
  if (open) draw(svg, 'path', { d: open, stroke: pinColor, 'stroke-width': 1.4 });
}

function sleeveSection(svg, pin, fit, at) {
  const { bore, start, end, direction } = fit;
  const maxD = Math.max(bore, pin.diameter);
  const lo = Math.min(pin.min, start),
    hi = Math.max(pin.max, end);
  const k = Math.min(144 / (hi - lo), 88 / maxD);
  const z = (v) => 101 - (v - (lo + hi) / 2) * k;
  const wall = (bore * k) / 2;
  const hatch = draw(draw(svg, 'defs', {}), 'pattern', {
    id: 'motion-bore-hatch',
    width: 6,
    height: 6,
    patternUnits: 'userSpaceOnUse',
  });
  draw(hatch, 'rect', { width: 6, height: 6, fill: '#604828' });
  draw(hatch, 'path', { d: 'M0 6L6 0', stroke: boreColor, opacity: 0.6 });
  label(svg, 80, 14, 'Along axis (mm)');
  label(svg, 227, 14, 'Cross section');
  // A diametral cut and an independent, enlarged transverse cut.
  pinSection(svg, pin, 1, 0, ([u, , w]) => [80 + k * u, z(w)]);
  for (const x of [80 - wall - 10, 80 + wall]) {
    draw(svg, 'rect', {
      x,
      y: z(end),
      width: 10,
      height: (end - start) * k,
      fill: 'url(#motion-bore-hatch)',
      stroke: boreColor,
      'stroke-width': 1.3,
    });
  }
  line(svg, 80, z(hi) - 6, 80, z(lo) + 6, guideColor, { 'stroke-dasharray': '6 3 1 3' });
  const sign = direction.reduce((sum, v, i) => sum + v * fit.axis[i], 0) > 0 ? 1 : -1;
  arrow(svg, 12, 101 + sign * 27, 0, -sign * 54);
  label(svg, 80, 194, 'Push ' + axisLabel(direction), arrowColor);
  line(svg, 21, z(at), 146, z(at), sliceColor, { 'stroke-dasharray': '4 3', 'stroke-width': 1.5 });
  draw(svg, 'circle', { cx: 146, cy: z(at), r: 3, fill: sliceColor });
  // Dimensions use the very same datum as the engagement fields.
  if (z(start) - z(end) > 15) {
    for (const limit of [start, end]) {
      const x = 80 + wall + 10;
      const y = z(limit);
      const text = measurement(limit);
      if (text.length * 7 + x < 156) {
        line(svg, x + 2, y, x + 7, y, boreColor);
        const offset = Math.abs(y - z(at)) < 8 ? (limit === end ? -9 : 9) : 0;
        label(svg, x + 10, y + 4 + offset, text, boreColor, 'start');
      }
    }
  }
  const scale = 108 / maxD;
  const epsilon = (pin.max - pin.min) * 1e-7;
  const plane = Math.min(pin.max - epsilon, Math.max(pin.min + epsilon, at));
  pinSection(svg, pin, 2, plane, ([u, v]) => [227 + u * scale, 101 - v * scale]);
  const inside = at >= start && at <= end;
  if (inside) {
    const r = (bore * scale) / 2;
    draw(svg, 'circle', {
      cx: 227,
      cy: 101,
      r: r + 5,
      stroke: 'url(#motion-bore-hatch)',
      'stroke-width': 10,
    });
    draw(svg, 'circle', { cx: 227, cy: 101, r, stroke: boreColor, 'stroke-width': 1.6 });
  }
  line(svg, 221, 101, 233, 101, guideColor);
  line(svg, 227, 95, 227, 107, guideColor);
  label(svg, 227, 194, inside ? 'Inside bore' : 'Outside bore', inside ? boreColor : guideColor);
}

function cardFor(title) {
  return el('div', { class: 'clamp-preview-card motion-card' }, [
    el('div', { class: 'conn-summary-title', text: title }),
  ]);
}

export function borePreview(model, physical, slice) {
  const fit = physical.interference_fits?.[0];
  const card = cardFor('Virtual bore');
  card.classList.add('is-bore');
  const pin = pinGeometry(model, fit, physical.part_orientation);
  if (!fit || !pin) {
    card.append(
      el('p', {
        class: 'hint',
        text: 'Detect a pin in the drawer to inspect its diameter, engagement and insertion direction.',
      }),
    );
    return card;
  }
  const result = resolveFit(fit, pin);
  const { diameter, bore, start, end, full, overlap, kind, radial } = result;
  if (!(end > start && bore > 0 && Number.isFinite(bore))) {
    card.append(el('p', { class: 'hint', text: 'Enter valid dimensions to preview the bore.' }));
    return card;
  }
  const title = result.outside
    ? `${measurement(overlap)} mm overlap · Check limits`
    : `${measurement(overlap)} of ${measurement(pin.max - pin.min)} mm · ${full ? 'Full' : 'Partial'} engagement`;
  card.append(el('strong', { text: title }));
  const svg = figure(
    card,
    202,
    'Pin and virtual bore sections at the selected distance from the pin datum',
  );
  const output = el('output', { class: 'motion-station' });
  const slider = el('input', {
    type: 'range',
    min: 0,
    max: 1000,
    value: Math.round(slice.value * 1000),
    'aria-label': 'Inspect pin cross section',
    step: 1,
  });
  const update = () => {
    slice.value = slider.valueAsNumber / 1000;
    const at = pin.min + slice.value * (pin.max - pin.min);
    output.textContent = measurement(at) + ' mm';
    slice.position = at;
    slice.onChange?.(at);
    slider.setAttribute('aria-valuetext', output.textContent);
    svg.replaceChildren();
    sleeveSection(svg, pin, { ...result, axis: fit.axis_direction }, at);
  };
  slider.oninput = update;
  update();
  card.append(
    el('label', { class: 'motion-slice' }, ['Section', slider, output]),
    el('div', { class: 'motion-key' }, [
      el('span', { text: `Pin Ø${measurement(diameter)} mm` }),
      el('span', { text: `Bore Ø${measurement(bore)} mm` }),
    ]),
    el('p', {
      class: 'hint',
      text: `${kind === 'line to line' ? 'Line-to-line fit' : measurement(Math.abs(radial)) + ' mm ' + kind + ' per side'} · Before deformation`,
    }),
  );
  return card;
}

function motionDiagram(svg, item) {
  const sign = Math.sign(item.amount);
  const shape = { fill: '#49476f', stroke: pinColor, 'stroke-width': 1.5 };
  const ghost = { stroke: arrowColor, 'stroke-dasharray': '4 3', 'stroke-width': 1.5 };
  if (item.mode === 'linear') {
    const x = 117 + 64 * sign;
    draw(svg, 'rect', { x: 117, y: 24, width: 66, height: 66, rx: 4, ...shape });
    if (sign) {
      draw(svg, 'rect', { x, y: 24, width: 66, height: 66, rx: 4, ...ghost });
      arrow(svg, 150, 57, 64 * sign, 0);
    }
    label(svg, 150, 111, 'Positive direction  →  ' + axisLabel(item.direction));
  } else if (item.mode === 'face_normal') {
    draw(svg, 'path', { d: 'M74 85 Q150 -10 226 85 L226 95 H74 Z', ...shape });
    if (sign)
      for (const t of [-0.8, -0.4, 0, 0.4, 0.8]) {
        const a = Math.atan(1.25 * t);
        arrow(
          svg,
          150 + 76 * t,
          37.5 + 47.5 * t * t,
          sign * 29 * Math.sin(a),
          -sign * 29 * Math.cos(a),
        );
      }
  } else {
    draw(svg, 'circle', { cx: 150, cy: 56, r: 34, ...shape });
    if (item.mode === 'radial' && sign) {
      draw(svg, 'circle', { cx: 150, cy: 56, r: 34 + sign * 18, ...ghost });
      for (let i = 0; i < 8; ++i) {
        const u = Math.cos((i * Math.PI) / 4),
          v = Math.sin((i * Math.PI) / 4);
        arrow(svg, 150 + 34 * u, 56 + 34 * v, 18 * sign * u, 18 * sign * v);
      }
    } else if (item.mode === 'angular' && sign) {
      line(svg, 150, 56, 184, 56, pinColor, { 'stroke-width': 2 });
      line(svg, 150, 56, 150, 56 - sign * 34, arrowColor, ghost);
      draw(svg, 'path', {
        d: `M194 56 A44 44 0 0 ${sign > 0 ? 0 : 1} 150 ${56 - sign * 44}`,
        stroke: arrowColor,
        'stroke-width': 2,
      });
      arrow(svg, 153, 56 - sign * 44, -10, 0);
    }
    draw(svg, 'circle', { cx: 150, cy: 56, r: 5, stroke: pinColor });
    draw(svg, 'circle', { cx: 150, cy: 56, r: 1.5, fill: pinColor });
    label(svg, 150, 124, 'Viewed from ' + axisLabel(item.axis_direction));
  }
}

export function displacementPreview(item) {
  const card = cardFor('Motion preview');
  if (!item) {
    card.append(
      el('p', { class: 'hint', text: 'Add a displacement or open a row to pick its faces in 3D.' }),
    );
    return card;
  }
  const name = item.name || PD_MODES[item.mode].label;
  const sign = Math.sign(item.amount);
  const direction = item.mode === 'linear' ? axisLabel(item.direction?.map((v) => v * sign)) : '';
  const sense = {
    linear: 'Move along ' + direction,
    radial: sign > 0 ? 'Expand' : 'Contract',
    angular: sign > 0 ? 'Counterclockwise' : 'Clockwise',
    face_normal: sign > 0 ? 'Outward' : 'Inward',
  }[item.mode];
  const description = sign
    ? sense + ' · ' + formatPrescribedAmount(item)
    : item.mode === 'angular'
      ? 'Hold at zero rotation'
      : 'Hold at zero travel';
  card.append(el('strong', { text: description }));
  motionDiagram(figure(card, 134, name + ' · ' + description), item);
  card.append(
    el('p', { class: 'hint', text: 'Arrows show direction only. The value sets the motion.' }),
    el('strong', {
      text:
        item.enabled === false
          ? 'Motion is off'
          : item.mode === 'angular'
            ? 'Find the required torque'
            : 'Find the required force',
    }),
    el('p', {
      class: 'hint',
      text:
        item.coupling === 'rigid'
          ? 'The selected faces move together and keep their shape.'
          : 'Each point can move freely perpendicular to its prescribed direction unless restrained elsewhere.',
    }),
  );
  return card;
}
