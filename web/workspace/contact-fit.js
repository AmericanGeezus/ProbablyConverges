// Shared physical fit conversion and editor. Unit factors and planar/cylindrical
// conventions come from web/contracts/contact-fit.json, read identically by
// pc/contact_fit.py.
import fitContract from '../contracts/contact-fit.json' with { type: 'json' };
import { el, icon } from './dom.js';
import { formatPreciseNumber } from '../number-format.js';

export const FIT_UNITS = fitContract.units;
export const FIT_CONVENTIONS = fitContract.conventions;
const parsedPenetrationTol = Number(fitContract.initial_penetration_tolerance_mm);
if (!Number.isFinite(parsedPenetrationTol) || parsedPenetrationTol <= 0) {
  throw new Error('Missing or invalid initial_penetration_tolerance_mm in contact-fit.json');
}
export const INITIAL_PENETRATION_TOLERANCE_MM = parsedPenetrationTol;

export function gapInMillimetres(value, unit, convention) {
  const unitSpec = FIT_UNITS[unit];
  const convSpec = FIT_CONVENTIONS[convention];
  if (!unitSpec || !convSpec) return NaN;
  return Number(value) * (Number(unitSpec.mm_per_unit) / Number(convSpec.divisor));
}

export function fitConventionGeometry(convention) {
  return FIT_CONVENTIONS[convention]?.geometry ?? null;
}

export function fitConventionsForGeometry(cylindrical) {
  const target = cylindrical ? 'cylindrical' : 'planar';
  return Object.entries(FIT_CONVENTIONS)
    .filter(([, spec]) => spec.geometry === target)
    .map(([id, spec]) => [id, spec.label]);
}

export function fitEditor(fit, cylindrical, edit, scope = '') {
  const modes = fitConventionsForGeometry(cylindrical);
  const unitEntries = Object.entries(FIT_UNITS).map(([id, spec]) => [id, spec.symbol]);
  const choices = (entries, value) => {
    const select = el(
      'select',
      { class: 'form-control' },
      entries.map(([id, text]) => el('option', { value: id, text })),
    );
    select.value = value;
    return select;
  };
  const amount = el('input', {
    type: 'number',
    step: 'any',
    required: '',
    class: 'form-control',
    value: !fit ? '' : fit.mode === 'specified' ? fit.entered_value : 0,
  });
  const unit = choices(unitEntries, fit?.unit ?? 'mm');
  const convention = choices(modes, fit?.convention ?? modes[0][0]);
  const label = (text, node) => el('label', { class: 'field-label' }, [text, node]);
  const echo = el('p', { class: 'hint', role: 'status' });
  const refresh = () => {
    const mm = gapInMillimetres(amount.valueAsNumber, unit.value, convention.value);
    const state =
      mm < 0 ? 'interference · adds a preload step' : mm > 0 ? 'clearance' : 'nominal touching';
    echo.textContent = Number.isFinite(mm)
      ? `Solver uses ${formatPreciseNumber(mm, 4)} mm ${cylindrical ? 'radially' : 'on this side'} · ${state}`
      : '';
  };
  const submitFit = () => {
    if (!amount.reportValidity() || !Number.isFinite(amount.valueAsNumber)) return;
    edit({
      mode: 'specified',
      entered_value: amount.valueAsNumber,
      unit: unit.value,
      convention: convention.value,
      gap_mm: gapInMillimetres(amount.valueAsNumber, unit.value, convention.value),
    });
  };
  amount.addEventListener('input', refresh);
  amount.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitFit();
    }
  });
  convention.addEventListener('change', refresh);
  unit.addEventListener('change', refresh);
  refresh();
  const title = !fit ? 'Mixed fits' : fit.mode === 'specified' ? 'Specified fit' : 'Fit uses CAD geometry';
  return el('details', { class: 'refine-area', open: !scope && fit?.mode === 'specified' ? '' : null }, [
    el('summary', { text: scope ? `${title} · ${scope}` : title }),
    label('Fit convention', convention),
    label('Signed value', amount),
    label('Unit', unit),
    echo,
    el('p', {
      class: 'hint',
      text: 'Positive values leave clearance. Negative values create interference. Total or diametral values are divided by two.',
    }),
    el('button', {
      type: 'button',
      class: 'tool-btn',
      text: 'Apply fit',
      onclick: submitFit,
    }),
    fit?.mode !== 'as_modeled'
      ? el('button', {
          type: 'button',
          class: 'tool-btn',
          text: 'Use CAD geometry',
          onclick: () => edit({ mode: 'as_modeled' }),
        })
      : null,
    el('button', {
      type: 'button',
      class: 'help-q',
      'data-glossary': 'contact-fit',
      'aria-label': 'Explain contact fit in the glossary',
      title: 'Explain contact fit in the glossary',
    }, [icon('circle-question-mark', { size: 14 })]),
  ]);
}
