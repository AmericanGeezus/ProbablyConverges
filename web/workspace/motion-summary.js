import { el } from './dom.js';
import { glossaryButton } from './glossary-controls.js';
import { formatNumber, formatPreciseNumber } from '../number-format.js';
import { fitValues, fitMetrics, resistanceMetrics, motionMetrics, motionHistory } from './motion-results.js';
import { PD_MODES } from './prescribed-displacements.js';
import { INSERTION_FORCES, insertionForceN, interferenceFitRealWorldRef } from './interference-fit.js';

const heading = (text, id) => el('div', { class: 'result-section-label summary-label-wrap' },
  [text, glossaryButton(text, id)]);
const fmt = (n, unit) => (unit === 'mm' ? formatPreciseNumber(n, 4) : formatNumber(n)) + ' ' + unit;

function measurement(label, value, unit, title, text) {
  if (!Number.isFinite(value)) return null;
  return el('div', { class: 'form-row', title }, [
    el('span', { class: 'form-label', text: label }),
    el('span', { class: 'form-value evidence-value', text: text ?? fmt(value, unit), title: value + ' ' + unit }),
  ]);
}

function guide(key, label, appearance, actions) {
  const on = appearance.setup_items && appearance[key];
  return el('button', {
    type: 'button', class: 'text-button', text: (on ? 'Hide ' : 'Show ') + label,
    'aria-pressed': String(Boolean(on)),
    onclick: () => actions.setAppearance(on ? { [key]: false } : { setup_items: true, [key]: true }),
  });
}

function scaleEnds(left, right) {
  return el('div', { class: 'motion-heading' }, [
    el('span', { text: left }), el('span', { text: right }),
  ]);
}

function pressureChart(fit) {
  const bins = fit.surface_contact_pressure_mpa;
  if (!bins?.length || !bins.every(b => [b.z_start_mm, b.z_end_mm, b.pressure_mpa, b.area_mm2, b.force_n].every(Number.isFinite))) return null;
  const peak = Math.max(...bins.map(b => b.pressure_mpa));
  if (!(peak > 0)) return null;
  const readout = el('output', { class: 'fit-readout' });
  const bars = el('div', { class: 'fit-bands', role: 'group', 'aria-label': 'Mean contact pressure along pin' });
  function select(index) {
    readout.textContent = bars.children[index].getAttribute('aria-label');
    for (const bar of bars.children) bar.setAttribute('aria-pressed', String(bar === bars.children[index]));
  }
  bins.forEach((b, i) => {
    const text = formatNumber(b.z_start_mm) + '–' + formatNumber(b.z_end_mm) + ' mm' + ' · ' +
      (b.area_mm2 > 0 ? [fmt(b.pressure_mpa, 'MPa'), fmt(b.area_mm2, 'mm²'), fmt(b.force_n, 'N')].join(' · ') : 'No active area');
    const activate = () => select(i);
    bars.append(el('button', {
      type: 'button', 'aria-label': text, onfocus: activate, onclick: activate, onpointerenter: activate,
    }, [el('span', { style: 'height:' + (100 * b.pressure_mpa / peak) + '%' })]));
  });
  select(bins.findIndex(b => b.pressure_mpa === peak));
  return el('div', { class: 'motion-plot' }, [
    scaleEnds('Mean pressure along pin', '0–' + fmt(peak, 'MPa')),
    bars,
    scaleEnds(fmt(bins[0].z_start_mm, 'mm'), fmt(bins.at(-1).z_end_mm, 'mm')),
    readout,
    el('p', { class: 'hint' }, [
      'Select a band to see pressure, area and force. Distance follows the pin axis from its datum. ',
      glossaryButton('Contact along the pin', 'bore-pressure-profile'),
    ]),
  ]);
}

function effortPlot(pd) {
  const history = motionHistory(pd);
  if (!history) return null;
  const { points, work, stiffness } = history;
  const angular = pd.mode === 'angular';
  const xUnit = angular ? '°' : 'mm', yUnit = angular ? 'N·mm' : 'N';
  const xs = points.map(p => p.displacement), ys = points.map(p => p.effort);
  const xmin = Math.min(...xs), xmax = Math.max(...xs), ymin = Math.min(...ys), ymax = Math.max(...ys);
  if (xmin === xmax) return null;
  const plot = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  plot.setAttribute('viewBox', '0 0 280 85');
  plot.setAttribute('role', 'img');
  plot.setAttribute('aria-label', angular ? 'Torque against angle' : 'Effort against travel');
  const line = document.createElementNS(plot.namespaceURI, 'polyline');
  line.setAttribute('points', points.map(({ displacement, effort }) => [
    3 + 274 * (displacement - xmin) / (xmax - xmin),
    ymax === ymin ? 42 : 82 - 79 * (effort - ymin) / (ymax - ymin),
  ].join(',')).join(' '));
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', 'currentColor');
  line.setAttribute('stroke-width', '2');
  plot.append(line);
  return el('div', { class: 'motion-plot' }, [
    scaleEnds(angular ? 'Torque vs angle' : 'Effort vs travel', formatNumber(ymin) + ' to ' + fmt(ymax, yUnit)),
    plot,
    scaleEnds(fmt(xmin, xUnit), fmt(xmax, xUnit)),
    measurement('Secant stiffness', stiffness, angular ? 'N·mm/rad' : 'N/mm'),
    measurement('Estimated work', work, 'mJ'),
    el('p', { class: 'hint' }, [
      'From the first to the last saved point (' + points.length + ' increments). ',
      glossaryButton('Stiffness and work', 'motion-history'),
    ]),
  ]);
}

export function motionSummary(summary, appearance, actions) {
  const motions = summary.prescribed_displacements ?? [];
  const fit = summary.interference_fits?.[0];
  const block = el('div', { class: 'motion-results' });
  if (motions.length) {
    block.append(heading('Prescribed displacement', 'prescribed-displacement'),
      guide('prescribed_displacements', 'motion guides', appearance, actions));
    for (const pd of motions) {
      block.append(el('div', { class: 'motion-item' }, [
        el('strong', { text: [pd.name || pd.id, PD_MODES[pd.mode]?.label ?? pd.mode].join(' · ') }),
        glossaryButton('Generalized reaction', 'generalized-reaction'),
        ...motionMetrics(pd).map(([, label, unit, value]) => measurement(label, value, unit)),
        effortPlot(pd),
      ]));
    }
  }
  if (fit) {
    const values = fitValues(fit);
    const estimates = INSERTION_FORCES.flatMap(({ key, label, description }) => {
      const n = insertionForceN(fit, key);
      if (n == null) return [];
      return [measurement(label, n, 'N', description, fmt(n, 'N') + ' · ' + interferenceFitRealWorldRef(n, null).forceKgf)];
    });
    if (estimates.length) block.append(heading('Estimated insertion force', 'derived-friction-estimate'),
      ...estimates);
    const resistance = resistanceMetrics.map(([key, label, unit]) => measurement(label, values[key], unit)).filter(Boolean);
    if (resistance.length) block.append(el('details', {}, [
      el('summary', { text: 'Seated pull and twist estimates' }), ...resistance,
    ]));
    block.append(heading('Seated fit', 'interference-fit'), guide('interference_fits', 'bore guide', appearance, actions));
    if (fit.engaged === false) block.append(el('div', { class: 'form-label', text: 'No contact detected' }));
    block.append(...fitMetrics.map(([key, label, unit]) => measurement(label, values[key], unit)).filter(Boolean));
    const chart = pressureChart(fit);
    if (chart) block.append(chart);
  }
  return block;
}
