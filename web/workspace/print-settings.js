import { formatCount } from '../number-format.js';
import { el } from './dom.js';

/** Defaults offered when a user turns walls & infill on. */
export const PRINT_DEFAULTS = Object.freeze({
  wall_count: 3,
  line_width_mm: 0.42,
  top_layers: 5,
  bottom_layers: 5,
  layer_height_mm: 0.2,
  infill_percent: 15,
  pattern: 'gyroid',
  cavity: 'infill',
  near_wall_correction: false,
});

// Ranges follow the server print_configuration contract. `above` is an
// exclusive lower bound; `min` is inclusive.
const FIELDS = [
  { key: 'wall_count', label: 'Walls', int: true, min: 1, max: 20, step: 1 },
  { key: 'line_width_mm', label: 'Line width (mm)', above: 0.05, max: 3, step: 0.01 },
  { key: 'top_layers', label: 'Top layers', int: true, min: 0, max: 100, step: 1 },
  { key: 'bottom_layers', label: 'Bottom layers', int: true, min: 0, max: 100, step: 1 },
  { key: 'layer_height_mm', label: 'Layer height (mm)', above: 0.01, max: 2, step: 0.01 },
  { key: 'infill_percent', label: 'Infill (%)', min: 5, max: 100, step: 1 },
];

function fieldIssue(field, value) {
  if (!Number.isFinite(value)) return 'Enter a number.';
  if (field.int && !Number.isInteger(value)) return 'Enter a whole number.';
  const low = field.above ?? field.min;
  if (field.above != null ? value <= low : value < low)
    return `${field.label} must be ${field.above != null ? 'above' : 'at least'} ${low}.`;
  if (value > field.max) return `${field.label} must be at most ${field.max}.`;
  return null;
}

/**
 * Return editable print settings from a bare draft value or wrapped run evidence.
 * @param {object|null|undefined} config
 * @returns {object|null}
 */
export function printSettingsOf(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  if (Object.hasOwn(config, 'settings')) {
    return config.settings && typeof config.settings === 'object' && !Array.isArray(config.settings)
      ? config.settings
      : null;
  }
  return config;
}

/**
 * Short tag such as "Gyroid 15% · 3 walls", or null for solid / unset.
 * @param {object|null|undefined} config print_configuration record or its settings
 */
export function printConfigurationTag(config) {
  const settings = printSettingsOf(config);
  if (!settings) return null;
  const pattern = settings.pattern === 'grid' ? 'Grid' : 'Gyroid';
  const walls = settings.wall_count;
  return [
    `${pattern} ${settings.infill_percent}%`,
    `${walls} ${walls === 1 ? 'wall' : 'walls'}`,
    settings.near_wall_correction ? 'wall-support trial' : null,
    settings.cavity === 'empty' ? 'empty cavity' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Print settings group. State stays with the caller: every committed edit calls
 * onChange(nextConfigOrNull). Numbers commit on change so a redraw never steals
 * focus mid-typing.
 * @param {{config: object|null, cavity?: object|null, onChange: Function, onApplyAll?: Function|null, blocked?: string|null, note?: string|null, compact?: boolean, mixed?: boolean}} options
 */
export function createPrintSettings({
  config,
  cavity = null,
  onChange,
  onApplyAll = null,
  blocked = null,
  note = null,
  compact = false,
  mixed = false,
}) {
  const group = el('div', { class: 'print-settings' }, [
    el('div', { class: 'print-settings-title', text: 'Print settings' }),
  ]);
  if (blocked) {
    group.append(el('p', { class: 'hint', text: blocked }));
    return group;
  }
  const settings = printSettingsOf(config);
  const mode = el('select', { class: 'form-control', 'aria-label': 'Print settings mode' }, [
    mixed ? el('option', { value: 'mixed', disabled: '', text: 'Mixed settings' }) : null,
    el('option', { value: 'solid', text: 'Solid (100%)' }),
    el('option', { value: 'walls', text: 'Walls & infill' }),
  ]);
  mode.value = mixed ? 'mixed' : settings ? 'walls' : 'solid';
  mode.addEventListener('change', () =>
    onChange(mode.value === 'walls' ? { ...PRINT_DEFAULTS } : null),
  );
  group.append(el('label', { class: 'field-label' }, ['Fill', mode]));
  if (!settings || compact) return group;

  const grid = el('div', { class: 'print-settings-grid' });
  for (const field of FIELDS) {
    const input = el('input', {
      type: 'number',
      class: 'form-control',
      step: String(field.step),
      min: String(field.min ?? field.above),
      max: String(field.max),
      'aria-label': field.label,
      value: String(settings[field.key]),
    });
    input.addEventListener('change', () => {
      const value = input.value.trim() === '' ? NaN : Number(input.value);
      const issue = fieldIssue(field, value);
      input.setCustomValidity(issue ?? '');
      if (issue) return input.reportValidity();
      if (value !== settings[field.key]) onChange({ ...settings, [field.key]: value });
    });
    grid.append(el('label', { class: 'field-label' }, [field.label, input]));
  }
  const pattern = el('select', { class: 'form-control', 'aria-label': 'Infill pattern' }, [
    el('option', { value: 'gyroid', text: 'Gyroid' }),
    el('option', { value: 'grid', text: 'Grid' }),
  ]);
  pattern.value = settings.pattern;
  grid.append(el('label', { class: 'field-label' }, ['Pattern', pattern]));
  group.append(grid);

  const wallCorrection = el('input', { type: 'checkbox' });
  wallCorrection.checked = settings.pattern === 'gyroid' && settings.near_wall_correction === true;
  wallCorrection.addEventListener('change', () =>
    onChange({ ...settings, near_wall_correction: wallCorrection.checked }),
  );
  const wallCorrectionLabel = el('label', { class: 'check' }, [
    wallCorrection,
    el('span', { text: 'Experimental wall-support correction' }),
  ]);
  const wallCorrectionHelp = el('p', {
    class: 'hint',
    text: 'Softens gyroid near planar and concave walls, then ramps back over 4 mm. Empirical calibration; convex walls keep more baseline stiffness.',
  });
  wallCorrectionLabel.hidden = wallCorrectionHelp.hidden = settings.pattern !== 'gyroid';
  pattern.addEventListener('change', () => {
    const next = { ...settings, pattern: pattern.value };
    if (next.pattern !== 'gyroid') next.near_wall_correction = false;
    wallCorrectionLabel.hidden = wallCorrectionHelp.hidden = next.pattern !== 'gyroid';
    onChange(next);
  });
  group.append(wallCorrectionLabel, wallCorrectionHelp);

  if (cavity?.cavities?.length) {
    const choice = el('select', { class: 'form-control', 'aria-label': 'Inside of CAD cavity' }, [
      el('option', { value: 'infill', text: 'Model the void as sparse infill' }),
      el('option', { value: 'empty', text: 'Leave the void empty' }),
    ]);
    choice.value = settings.cavity;
    choice.addEventListener('change', () => onChange({ ...settings, cavity: choice.value }));
    const wall = cavity.wall_thickness_mm;
    const expected = Number((settings.wall_count * settings.line_width_mm).toPrecision(4));
    group.append(
      el('label', { class: 'field-label' }, [`Inside of CAD cavity (${formatCount(cavity.cavities.length)} found)`, choice]),
      el('p', {
        class: 'hint',
        text: Number.isFinite(wall)
          ? `This controls only the enclosed void. The CAD wall is dense material; its ${Number(wall.toPrecision(3))} mm thickness should be about walls × line width (${expected} mm).`
          : `This controls only the enclosed void. The CAD wall is dense material and should be about walls × line width (${expected} mm).`,
      }),
    );
  }
  if (onApplyAll) {
    group.append(
      el('button', {
        type: 'button',
        class: 'tool-btn',
        text: 'Use these settings for all printed parts',
        onclick: onApplyAll,
      }),
    );
  }
  if (note) {
    group.append(el('p', { class: 'hint', text: note }));
  }
  return group;
}
