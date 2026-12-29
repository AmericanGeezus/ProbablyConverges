import { APPEARANCE_SETTINGS, appearanceSettingValue } from '../viewer/appearance-settings.js';
import { createAppearancePrefs } from './state.js';

const TEMPLATE_VERSION = 2;
const LEGACY_TEMPLATE_VERSION = 1;
const AXES = ['x', 'y', 'z'];
const AXIS_KEYS = AXES.map((axis) => `dock_${axis}_color`);
const defaults = createAppearancePrefs();
// Settings that existed in version-1 templates but no longer have a control or
// consumer. Drop them instead of rejecting an otherwise usable old preset.
const LEGACY_SETTINGS = new Set(['orientation_center']);

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function axisColor(value, axis) {
  if (typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value)) return value.toLowerCase();
  const rgb = typeof value === 'string'
    ? /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(value)?.slice(1).map(Number)
    : value;
  if (Array.isArray(rgb) && rgb.length === 3
    && rgb.every((channel) => Number.isInteger(channel) && channel >= 0 && channel <= 255))
    return `#${rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
  throw Error(`Axis ${axis.toUpperCase()} needs a #RRGGBB color or three RGB integers from 0 to 255.`);
}

function templateSettings(entry, version) {
  const settings = {};
  if (entry.settings !== undefined) {
    if (!object(entry.settings)) throw Error('Settings must be a JSON object.');
    for (const [key, value] of Object.entries(entry.settings)) {
      if (version === LEGACY_TEMPLATE_VERSION && LEGACY_SETTINGS.has(key)) continue;
      if (!Object.hasOwn(defaults, key)) throw Error(`Unknown Appearance setting "${key}".`);
      const setting = APPEARANCE_SETTINGS[key];
      const valid = !setting || setting.type === 'checkbox' ? typeof value === 'boolean'
        : setting.type === 'color' ? typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value)
        : setting.type === 'select' ? setting.options.some((option) => option.value === value)
        : Number.isFinite(value) && value >= setting.min && value <= setting.max;
      if (!valid) throw Error(`Invalid value for Appearance setting "${key}".`);
      settings[key] = setting ? appearanceSettingValue(key, value) : value;
    }
    // Version 1 had one legend text color for both the scale card and the
    // viewport overlay. Preserve that appearance when the old preset is loaded.
    if (version === LEGACY_TEMPLATE_VERSION &&
      Object.hasOwn(settings, 'legend_text_color') &&
      !Object.hasOwn(settings, 'overlay_legend_text_color'))
      settings.overlay_legend_text_color = settings.legend_text_color;
    // Migrate legacy group-wide arrow/marker scale keys into the new global
    // multipliers without double-scaling.
    if (Object.hasOwn(settings, 'force_arrow_scale') && !Object.hasOwn(settings, 'global_arrow_scale')) {
      if (settings.force_arrow_scale !== 1) {
        settings.global_arrow_scale = appearanceSettingValue('global_arrow_scale', settings.force_arrow_scale);
      }
      settings.force_arrow_scale = 1;
    }
    if (Object.hasOwn(settings, 'marker_scale') && !Object.hasOwn(settings, 'global_marker_scale')) {
      if (settings.marker_scale !== 1) {
        settings.global_marker_scale = appearanceSettingValue('global_marker_scale', settings.marker_scale);
      }
      settings.marker_scale = 1;
    }
  }
  for (const axis of AXES) {
    if (Object.hasOwn(entry, axis)) settings[`dock_${axis}_color`] = axisColor(entry[axis], axis);
  }
  if (!Object.keys(settings).length) throw Error('Give the template at least one axis color or Appearance setting.');
  return settings;
}

export function parseAppearanceTemplates(source) {
  const document = JSON.parse(source);
  if (!object(document)) throw Error('Start with a JSON object.');
  const supported = (version) => version === LEGACY_TEMPLATE_VERSION || version === TEMPLATE_VERSION;
  if (document.version !== undefined && !supported(document.version))
    throw Error('Use version 1 or 2 for Appearance templates.');
  const entries = document.templates ?? [document];
  if (!Array.isArray(entries) || !entries.length) throw Error('Include at least one template.');
  const names = new Set();
  return entries.map((entry) => {
    const name = object(entry) && typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name) throw Error('Give each template a name.');
    if (entry.version !== undefined && !supported(entry.version))
      throw Error('Use version 1 or 2 for Appearance templates.');
    const unknown = Object.keys(entry).find((key) =>
      !['version', 'name', 'settings', ...AXES].includes(key));
    if (unknown) throw Error(`Unknown template key "${unknown}".`);
    if (names.has(name)) throw Error(`The name "${name}" appears more than once in this JSON.`);
    names.add(name);
    const version = entry.version ?? document.version ?? LEGACY_TEMPLATE_VERSION;
    return { name, settings: templateSettings(entry, version) };
  });
}

function portableTemplate({ name, settings }) {
  const axisGizmo = {};
  const stageSettings = {};
  for (const [key, value] of Object.entries(settings)) {
    const axis = AXIS_KEYS.indexOf(key);
    if (axis >= 0) axisGizmo[AXES[axis]] = value;
    else stageSettings[key] = value;
  }
  return {
    name,
    ...axisGizmo,
    ...(Object.keys(stageSettings).length ? { settings: stageSettings } : {}),
  };
}

export function formatAppearanceTemplates(templates) {
  const entries = templates.map(portableTemplate);
  return JSON.stringify({
    version: TEMPLATE_VERSION,
    ...(entries.length === 1 ? entries[0] : { templates: entries }),
  }, null, 2);
}

export function formatCurrentAppearance(prefs, options = false) {
  const axesOnly = typeof options === 'boolean' ? options : Boolean(options?.axesOnly);
  const name = typeof options === 'string' && options.trim()
    ? options.trim()
    : (typeof options?.name === 'string' && options.name.trim()
      ? options.name.trim()
      : (axesOnly ? 'My axis colors' : 'My stage styles'));
  const settings = axesOnly ? Object.fromEntries(AXIS_KEYS.map((key) => [key, prefs[key]])) : prefs;
  return formatAppearanceTemplates([{ name, settings }]);
}
