import { fieldWithGlossary, glossaryButton } from './glossary-controls.js';
import { el } from './dom.js';
import { motionNumber as numeric } from './motion-fields.js';
import { FIT_CONVENTIONS, FIT_UNITS } from './contact-fit.js';
import {
  DEFAULT_FRICTION_MU,
  FRICTION_PRESETS,
  frictionPresetById,
  updateInterferenceFitBore,
  updateInterferenceFitFit,
} from './interference-fit.js';
import { axisLabel, measurement, resolveFit } from './motion-geometry.js';

const field = (title, control) => el('label', { class: 'field-label' }, [title, control]);
const pair = (...items) => el('div', { class: 'two-col' }, items);
const hint = (text) => el('p', { class: 'hint', text });
const button = (text, onclick, attrs = {}) =>
  el('button', {
    type: 'button',
    class: 'tool-btn conn-foot-btn',
    text,
    onclick,
    ...attrs,
  });
const opt = (value, text) => el('option', { value, text });
const select = (title, value, choices, change) => {
  const input = el('select', { class: 'form-control', 'aria-label': title }, choices);
  input.value = value;
  input.onchange = () => change(input.value);
  return input;
};

function summaryRow(title, text) {
  return el('div', { class: 'ifit-summary-row' }, [
    el('span', { class: 'ifit-summary-label', text: title }),
    el('span', { class: 'ifit-summary-val', text }),
  ]);
}

export function fitEditor(fit, pin, { editing, detecting, error, detect, reuse, edit, change, remove }) {
  const body = el('div', { class: editing ? 'ifit-edit-form' : 'ifit-summary-card' });
  const detectButton = button(detecting ? 'Detecting…' : fit ? 'Re-detect' : 'Detect pin', detect, {
    class: 'tool-btn conn-foot-btn' + (fit ? '' : ' setup-confirm'),
    disabled: detecting ? '' : null,
    title: 'Find the axis, diameter and exterior faces from the current part',
  });
  if (error) body.append(el('p', { class: 'motion-warning', text: error }));
  if (!fit) {
    body.append(
      hint(
        'Use the longest CAD axis to find the pin and its exterior faces. Check the detected shape before confirming.',
      ),
      detectButton,
    );
    if (reuse) {
      body.append(
        button('Detect with previous fit', reuse, { disabled: detecting ? '' : null }),
        hint('Reuse the fit or bore diameter, friction and push direction. Check the new axis and full engagement length before confirming.'),
      );
    }
    return body;
  }
  const { bore, start, end, direction, full, span, kind, radial, issue } = resolveFit(fit, pin);
  const mu = fit.friction_mu ?? DEFAULT_FRICTION_MU;
  const mus = fit.static_friction_mu ?? mu;
  const preset = frictionPresetById(fit.friction_preset_id);
  const patch = (values) => change({ ...fit, ...values });
  const problem = issue || (!pin ? 'Re-detect the pin to refresh its exterior faces.' : '');
  if (fit.enabled === false) {
    body.append(
      hint('This fit is off and will be skipped in the solve.'),
      button('Enable fit', () => patch({ enabled: true })),
    );
  }
  if (problem) body.append(el('p', { class: 'motion-warning', text: problem }));
  const length = (v) => (Number.isFinite(v) ? measurement(v) + ' mm' : '—');
  const range = `${measurement(start)} → ${length(end)}`;
  const positive = axisLabel(fit.axis_direction);
  const negative = axisLabel(fit.axis_direction?.map((v) => -v));
  const travel =
    fit.insertion_direction === 'negative' ? `${measurement(end)} → ${length(start)}` : range;
  const contact =
    kind === 'line to line'
      ? 'Line-to-line fit'
      : length(Math.abs(2 * radial)) + ' diametral ' + kind;
  const reset = (title, values) => button(title, () => patch(values), { class: 'text-button' });
  if (!editing) {
    body.append(
      summaryRow('Fit', contact),
      summaryRow('Bore', 'Ø' + length(bore) + ' · Rigid'),
      summaryRow('Engagement', `${range} along ${positive}${full ? ' · Full length' : ''}`),
      summaryRow('Insertion', `Push ${axisLabel(direction)} (${travel})`),
      summaryRow('Surfaces', preset?.label ?? fit.friction_label ?? 'Custom friction'),
      summaryRow('Friction', `${measurement(mu)} sliding · ${measurement(mus)} breakaway`),
      el('div', { class: 'conn-insp-actions ifit-summary-actions' }, [
        button('Edit', () => edit(true)),
        detectButton,
        button('Remove', remove),
      ]),
    );
    return body;
  }
  const signed = Boolean(fit.fit);
  const unit = signed ? fit.fit.unit : fit.bore_unit;
  const factor = FIT_UNITS[unit]?.mm_per_unit ?? 1;
  const byFit = (v, u = unit, convention = fit.fit?.convention ?? 'diametral') =>
    change(updateInterferenceFitFit(fit, v, u, convention));
  const byBore = (v, u = unit) => change(updateInterferenceFitBore(fit, v, u));
  const toggle = (text, active, onclick) =>
    button(text, active ? null : onclick, {
      class: 'seg-btn',
      'aria-pressed': String(active),
    });
  body.append(
    el('div', { class: 'segmented motion-method', role: 'group', 'aria-label': 'Define fit by' }, [
      toggle('Signed fit', signed, () => byFit((2 * radial) / factor)),
      toggle('Mating bore Ø', !signed, () => byBore(bore / factor)),
    ]),
  );
  const units = select(
    'Unit',
    unit,
    ['mm', 'in'].map((u) => opt(u, u)),
    (u) => {
      const scale = factor / FIT_UNITS[u].mm_per_unit;
      if (signed) byFit(fit.fit.entered_value * scale, u);
      else byBore(bore / FIT_UNITS[u].mm_per_unit, u);
    },
  );
  if (signed) {
    const spec = fit.fit;
    const convention = select(
      'Fit convention',
      spec.convention,
      ['diametral', 'radial'].map((v) => opt(v, FIT_CONVENTIONS[v].label)),
      (v) => byFit((spec.gap_mm * FIT_CONVENTIONS[v].divisor) / factor, unit, v),
    );
    body.append(
      fieldWithGlossary('Fit convention', convention, 'signed-fit'),
      pair(
        field('Signed fit value', numeric('Fit value', spec.entered_value, byFit)),
        field('Unit', units),
      ),
      hint('Negative for interference, positive for clearance.'),
    );
  } else {
    body.append(
      pair(
        fieldWithGlossary('Bore diameter', numeric('Mating bore diameter', bore / factor, byBore, { min: 0 }), 'signed-fit'),
        field('Unit', units),
      ),
    );
  }
  const heading = (title, term, action) =>
    el('div', { class: 'motion-heading' }, [
      el('span', { class: 'conn-summary-title summary-label-wrap' }, [
        title, glossaryButton(title, term),
      ]),
      action,
    ]);
  body.append(
    heading(
      'Engagement', 'bore-engagement',
      fit.engagement_start_mm != null || fit.engagement_end_mm != null
        ? reset('Full length', { engagement_start_mm: null, engagement_end_mm: null })
        : null,
    ),
    pair(
      field(
        'Start (mm)',
        numeric('Engagement start (mm)', start, (engagement_start_mm) =>
          patch({ engagement_start_mm }),
        ),
      ),
      field(
        'End (mm)',
        numeric('Engagement end (mm)', end, (engagement_end_mm) => patch({ engagement_end_mm })),
      ),
    ),
    hint(`Measured along ${positive} from the pin datum · ${length(span)} selected`),
    field(
      'Insertion direction',
      select(
        'Insertion direction',
        fit.insertion_direction,
        [
          opt('positive', `Push along ${positive} (${range})`),
          opt('negative', `Push along ${negative} (${measurement(end)} → ${length(start)})`),
        ],
        (insertion_direction) => patch({ insertion_direction }),
      ),
    ),
    heading(
      'Friction', 'fit-friction',
      fit.static_friction_mu != null
        ? reset('Link to sliding', { static_friction_mu: null })
        : null,
    ),
    field(
      'Material pair',
      select(
        'Friction preset',
        preset?.id ?? 'custom',
        [
          opt('custom', 'Custom friction value'),
          ...FRICTION_PRESETS.map((p) => opt(p.id, `${p.label} (μ = ${p.mu})`)),
        ],
        (id) => {
          const chosen = frictionPresetById(id);
          patch({
            friction_preset_id: chosen?.id ?? null,
            friction_label: chosen?.label ?? null,
            ...(chosen ? { friction_mu: chosen.mu } : {}),
          });
        },
      ),
    ),
    pair(
      field(
        'Sliding μ',
        numeric(
          'Kinetic friction μ',
          mu,
          (friction_mu) => patch({ friction_mu, friction_preset_id: null, friction_label: null }),
          { min: 0, max: 2 },
        ),
      ),
      field(
        'Breakaway μₛ',
        numeric('Static friction μs', mus, (static_friction_mu) => patch({ static_friction_mu }), {
          min: 0,
          max: 2,
        }),
      ),
    ),
    hint(
      (preset ? 'Preset is a starting estimate. ' : '') +
        (fit.static_friction_mu == null
          ? 'Breakaway follows sliding until edited.'
          : 'Breakaway set separately.'),
    ),
    el('div', { class: 'conn-insp-actions motion-footer' }, [
      button('Confirm fit', () => edit(false), {
        class: 'tool-btn setup-confirm conn-foot-btn',
        disabled: problem || detecting ? '' : null,
      }),
      detectButton,
      button('Remove fit', remove),
    ]),
  );
  return body;
}
