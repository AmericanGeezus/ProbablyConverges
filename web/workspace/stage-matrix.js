import { el, icon } from './dom.js';
import { formatNumber, formatSmallLengthMm } from '../number-format.js';

const AXES = [
  ['X', '#e5484d', 0],
  ['Y', '#46a758', 1],
  ['Z', '#3b82f6', 2],
];

const isVector = (v, len) => Array.isArray(v) && v.length === len && v.every(Number.isFinite);

export function stageMatrix(preload, working, metrics, firstStage = 'Seating') {
  const body = el('tbody');

  for (const [rawLabel, field, unit, mode] of metrics) {
    const rawA = preload?.[field];
    const rawB = working?.[field];
    const label = rawLabel.replace(/\s*\(X,\s*Y,\s*Z\)\s*$/i, '');

    const cell = (value, change = false) => {
      const format = (x) => {
        if (unit === 'mm') return formatSmallLengthMm(x, { signed: change });
        return (change && x > 0 ? '+' : '') + formatNumber(x);
      };
      const text = value != null && Number.isFinite(value)
        ? format(value) + (change && unit === '%' ? ' pp' : '')
        : '—';
      return el('td', { class: change ? 'num mono compare-delta' : 'num mono', text });
    };

    const appendScalarRow = (name, a, b, { subAxis = null, hidden = false } = {}) => {
      if (a == null && b == null) return null;
      const delta = a != null && b != null ? b - a : null;
      const nameContent = subAxis
        ? el('div', { class: 'compare-metric-name stage-matrix-sub-name' }, [
            el('span', { class: 'stage-matrix-axis-dot', style: `--axis-color: ${subAxis[1]}`, 'aria-hidden': 'true' }),
            el('span', { text: subAxis[0] }),
          ])
        : el('div', { class: 'compare-metric-name' }, [
            name,
            unit && unit !== 'mm' ? el('span', { class: 'compare-metric-unit', text: ` · ${unit}` }) : null,
          ]);
      const tr = el('tr', {
        class: `compare-metric-row${subAxis ? ' stage-matrix-sub-row' : ''}`,
        hidden: hidden ? '' : null,
      }, [el('td', {}, [nameContent]), cell(a), cell(b), cell(delta, true)]);
      body.append(tr);
      return tr;
    };

    // 3-component vector: magnitude summary row with click-to-expand X / Y / Z sub-rows
    const vec3 = mode !== 'mag' && (mode === 'vec' || isVector(rawA, 3) || isVector(rawB, 3));
    if (vec3) {
      const a = isVector(rawA, 3) ? rawA : null;
      const b = isVector(rawB, 3) ? rawB : null;
      if (!a && !b) continue;
      const magA = a ? Math.hypot(...a) : null;
      const magB = b ? Math.hypot(...b) : null;
      const magDelta = magA != null && magB != null ? magB - magA : null;
      let expanded = false;
      const twisty = el('span', { class: 'stage-matrix-twisty', 'aria-hidden': 'true' }, [icon('chevron-right', { size: 11 })]);
      const toggleBtn = el('button', {
        type: 'button',
        class: 'stage-matrix-toggle',
        'aria-expanded': 'false',
        title: `Expand ${label} X, Y, Z components`,
      }, [
        twisty,
        el('span', { class: 'compare-metric-name' }, [
          label,
          unit && unit !== 'mm' ? el('span', { class: 'compare-metric-unit', text: ` · ${unit}` }) : null,
        ]),
      ]);
      const parentRow = el('tr', { class: 'compare-metric-row stage-matrix-vec-row clickable' }, [
        el('td', {}, [toggleBtn]),
        cell(magA),
        cell(magB),
        cell(magDelta, true),
      ]);
      body.append(parentRow);
      const subRows = AXES.map(([axis, color, idx]) =>
        appendScalarRow(axis, a ? a[idx] : null, b ? b[idx] : null, { subAxis: [axis, color], hidden: true }),
      ).filter(Boolean);
      const toggle = () => {
        expanded = !expanded;
        toggleBtn.setAttribute('aria-expanded', String(expanded));
        toggleBtn.title = `${expanded ? 'Collapse' : 'Expand'} ${label} X, Y, Z components`;
        twisty.replaceChildren(icon(expanded ? 'chevron-down' : 'chevron-right', { size: 11 }));
        parentRow.classList.toggle('is-expanded', expanded);
        for (const sub of subRows) sub.hidden = !expanded;
      };
      parentRow.addEventListener('click', toggle);
      continue;
    }

    // 2-component [min, max] range: two clean scalar rows (never horizontal pairs)
    const range2 = mode === 'range' || isVector(rawA, 2) || isVector(rawB, 2);
    if (range2) {
      const a = isVector(rawA, 2) ? rawA : null;
      const b = isVector(rawB, 2) ? rawB : null;
      if (!a && !b) continue;
      const base = label.replace(/\s*\(min,\s*max\)\s*$/i, '');
      appendScalarRow(`${base} (min)`, a ? a[0] : null, b ? b[0] : null);
      appendScalarRow(`${base} (max)`, a ? a[1] : null, b ? b[1] : null);
      continue;
    }

    const readScalar = (v) => {
      if (Array.isArray(v) && v.length && v.every(Number.isFinite)) {
        return mode === 'mag' ? Math.hypot(...v) : null;
      }
      if (!Number.isFinite(v)) return null;
      if (mode === 'compression') return Math.max(0, -v);
      return unit === '%' ? v * 100 : v;
    };
    appendScalarRow(label, readScalar(rawA), readScalar(rawB));
  }

  return el('div', { class: 'stage-matrix-scroll' }, [el('table', { class: 'compare-table compare-matrix stage-matrix-table' }, [
    el('thead', {}, [el('tr', {}, ['Measure', firstStage, 'Working', 'Δ'].map((text, i) =>
      el('th', { scope: 'col', class: i ? 'num' : null, text, title: i === 3 ? `Working minus ${firstStage.toLowerCase()}` : null })))]),
    body,
  ])]);
}

export const contactMetrics = [
  ['Contact area', 'contact_area_mm2', 'mm²'],
  ['Normal force', 'normal_force_on_secondary_n', 'N', 'vec'],
  ['Shear force', 'shear_force_on_secondary_n', 'N', 'vec'],
  ['Force on part', 'force_n', 'N', 'vec'],
  ['Peak pressure', 'max_contact_pressure_mpa', 'MPa'],
  ['Peak friction', 'max_friction_demand', '%'],
  ['Peak slip', 'max_contact_tangential_movement_mm', 'mm'],
  ['Moment', 'moment_nmm', 'N·mm', 'vec'],
  ['Shear torque', 'shear_torque_about_screw_nmm', 'N·mm'],
  ['Bearing radius', 'bearing_face_radii_mm', 'mm', 'range'],
];
