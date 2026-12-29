// Docked right-rail Appearance drawer: 2-level collapsible hierarchy,
// dense matrices with Blender-style scrubbable numeric cells, global
// multipliers, propagated modified indicators, scoped resets, cross-category
// search, Modified-only filter, and collapsible Templates utility.

import { el, icon } from './dom.js';
import {
  APPEARANCE_CATEGORIES,
  APPEARANCE_DEFAULTS,
  APPEARANCE_GROUPS,
  APPEARANCE_SETTINGS,
  appearanceSettingValue,
  isAppearanceStylingKey,
} from '../viewer/appearance-settings.js';
import {
  formatAppearanceTemplates,
  formatCurrentAppearance,
  parseAppearanceTemplates,
} from './appearance-templates.js';

const TEMPLATES_STORAGE_KEY = 'pc-appearance-templates';

function valuesEqual(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

function isModified(prefs, key) {
  if (!isAppearanceStylingKey(key)) return false;
  const def = APPEARANCE_DEFAULTS[key];
  const cur = prefs?.[key];
  if (cur === undefined) return false;
  return !valuesEqual(cur, def);
}

function formatRangeValue(setting, value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  if (setting.unit === '°') return `${Math.round(num)}°`;
  if (setting.unit === 'px') return `${num.toFixed(2).replace(/\.?0+$/, '')}px`;
  if (setting.unit === '×') return `${num.toFixed(2)}×`;
  if (setting.min === 0 && setting.max === 1 && !setting.unit) return `${Math.round(num * 100)}%`;
  return num.toFixed(2).replace(/\.?0+$/, '');
}

function fillPercent(setting, value) {
  const min = Number(setting.min ?? 0);
  const max = Number(setting.max ?? 1);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return 0;
  return Math.max(0, Math.min(100, ((Number(value) - min) / (max - min)) * 100));
}

function stepDecimals(step) {
  if (!Number.isFinite(step) || step >= 1) return 0;
  const str = String(step);
  const dot = str.indexOf('.');
  return dot === -1 ? 0 : str.length - dot - 1;
}

function quantize(setting, raw) {
  const min = Number(setting.min ?? 0);
  const max = Number(setting.max ?? 1);
  const clamped = Math.max(min, Math.min(max, raw));
  const step = Number(setting.step);
  if (!Number.isFinite(step) || step <= 0) return clamped;
  const snapped = Math.round((clamped - min) / step) * step + min;
  const decimals = stepDecimals(step);
  return Number(Math.max(min, Math.min(max, snapped)).toFixed(Math.min(decimals, 4)));
}

/**
 * Blender-style scrubbable numeric cell with subtle inline progress fill:
 * - Drag horizontally to scrub smoothly (live preview, commit on release)
 * - Click (without dragging) to type an exact value
 * - Double-click or Alt+click to reset this single setting to default
 */
function createScrubCell(setting, { onPreview, onCommit, onReset }) {
  const cell = el('div', {
    class: 'app-scrub',
    role: 'spinbutton',
    tabindex: '0',
    'aria-label': setting.label,
    'aria-valuemin': String(setting.min ?? 0),
    'aria-valuemax': String(setting.max ?? 1),
  });
  const label = el('span', { class: 'app-scrub-val mono' });
  cell.append(label);

  let currentValue = setting.value;
  let editing = false;
  let drag = null;

  function paint(value, modified, title) {
    currentValue = value;
    label.textContent = formatRangeValue(setting, value);
    cell.style.setProperty('--fill-pct', `${fillPercent(setting, value).toFixed(1)}%`);
    cell.setAttribute('aria-valuenow', String(value));
    cell.classList.toggle('is-modified', Boolean(modified));
    if (title !== undefined) cell.title = title;
  }

  function applyVisual(value, modified, title) {
    if (drag?.moved || editing) return;
    paint(value, modified, title);
  }

  function enterEdit() {
    if (editing) return;
    editing = true;
    const isPercent = setting.min === 0 && setting.max === 1 && !setting.unit;
    const displayVal = isPercent ? Math.round(currentValue * 100) : currentValue;
    const input = el('input', {
      type: 'number',
      class: 'app-scrub-input mono',
      value: String(displayVal),
      step: isPercent ? '1' : String(setting.step ?? 'any'),
      'aria-label': setting.label,
    });
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      editing = false;
      const raw = Number(input.value);
      input.remove();
      label.hidden = false;
      cell.classList.remove('is-editing');
      if (save && Number.isFinite(raw)) {
        const parsed = isPercent ? raw / 100 : raw;
        const next = quantize(setting, parsed);
        onCommit(setting.key, next);
      }
    };
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') { event.preventDefault(); finish(true); }
      else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    label.hidden = true;
    cell.classList.add('is-editing');
    cell.append(input);
    input.focus();
    input.select();
  }

  cell.addEventListener('pointerdown', (event) => {
    if (editing || event.button !== 0) return;
    if (event.altKey) {
      event.preventDefault();
      event.stopPropagation();
      onReset(setting.key);
      return;
    }
    event.preventDefault();
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startValue: currentValue,
      moved: false,
      lastValue: currentValue,
    };
    try { cell.setPointerCapture(event.pointerId); } catch {}
  });

  cell.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    if (!drag.moved && Math.abs(dx) < 3) return;
    if (!drag.moved) {
      drag.moved = true;
      cell.classList.add('is-scrubbing');
    }
    const span = (setting.max ?? 1) - (setting.min ?? 0);
    const sensitivity = event.shiftKey ? 0.25 : 1;
    const widthPx = Math.max(cell.offsetWidth || 72, 110);
    const next = quantize(setting, drag.startValue + (dx / widthPx) * span * sensitivity);
    if (!valuesEqual(next, drag.lastValue)) {
      drag.lastValue = next;
      paint(next, !valuesEqual(next, APPEARANCE_DEFAULTS[setting.key]));
      onPreview(setting.key, next);
    }
  });

  const endDrag = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { moved, lastValue } = drag;
    drag = null;
    cell.classList.remove('is-scrubbing');
    try { cell.releasePointerCapture(event.pointerId); } catch {}
    if (moved) onCommit(setting.key, lastValue);
    else enterEdit();
  };
  cell.addEventListener('pointerup', endDrag);
  cell.addEventListener('pointercancel', endDrag);
  cell.addEventListener('dblclick', (event) => {
    if (editing) return;
    event.preventDefault();
    event.stopPropagation();
    onReset(setting.key);
  });
  cell.addEventListener('keydown', (event) => {
    if (editing) return;
    const step = Number(setting.step) || ((setting.max - setting.min) / 100);
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      onCommit(setting.key, quantize(setting, currentValue + step * (event.shiftKey ? 5 : 1)));
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      onCommit(setting.key, quantize(setting, currentValue - step * (event.shiftKey ? 5 : 1)));
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      enterEdit();
    } else if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault();
      onReset(setting.key);
    }
  });

  return { el: cell, update: applyVisual };
}

function createTemplatesSection(onApply) {
  let saved = new Map();
  try {
    const stored = localStorage.getItem(TEMPLATES_STORAGE_KEY);
    if (stored) saved = new Map(parseAppearanceTemplates(stored).map((entry) => [entry.name, entry]));
  } catch {}
  let currentPrefs = {};

  const status = el('p', { class: 'hint app-tpl-status', role: 'status', hidden: '' });
  const nameInput = el('input', { type: 'text', class: 'form-control app-tpl-input', placeholder: 'Template name', 'aria-label': 'Template name' });
  const select = el('select', { class: 'form-control app-tpl-select', 'aria-label': 'Saved appearance templates' });
  const jsonArea = el('textarea', { class: 'form-control mono app-tpl-json', rows: '4', 'aria-label': 'Appearance template JSON' });
  const fileInput = el('input', { type: 'file', accept: '.json,application/json', hidden: '' });

  function setStatus(text, error = false) {
    status.textContent = text;
    status.hidden = !text;
    status.classList.toggle('is-error', error);
  }
  function persist() {
    try { localStorage.setItem(TEMPLATES_STORAGE_KEY, formatAppearanceTemplates([...saved.values()])); } catch {}
  }
  function syncSelect(chosen = select.value) {
    const list = [...saved.values()];
    select.replaceChildren(
      el('option', { value: '', text: list.length ? 'Saved templates…' : 'No saved templates' }),
      ...list.map((entry) => el('option', { value: entry.name, text: entry.name })),
    );
    select.value = saved.has(chosen) ? chosen : '';
    applyBtn.disabled = removeBtn.disabled = !select.value;
    exportBtn.disabled = !list.length;
  }

  const saveBtn = el('button', {
    type: 'button', class: 'tool-btn', text: 'Save',
    onclick: () => {
      const name = nameInput.value.trim();
      if (!name) return setStatus('Enter a template name first.', true);
      const settings = Object.fromEntries(
        Object.keys(APPEARANCE_DEFAULTS)
          .filter((key) => isAppearanceStylingKey(key))
          .map((key) => [key, currentPrefs[key] ?? APPEARANCE_DEFAULTS[key]]),
      );
      saved.set(name, { name, settings });
      persist();
      syncSelect(name);
      jsonArea.value = formatCurrentAppearance(settings, { name });
      setStatus(`Saved "${name}".`);
    },
  });
  const applyBtn = el('button', {
    type: 'button', class: 'tool-btn', text: 'Apply',
    onclick: () => {
      const entry = saved.get(select.value);
      if (!entry) return;
      onApply(entry.settings);
      setStatus(`Applied "${entry.name}".`);
    },
  });
  const removeBtn = el('button', {
    type: 'button', class: 'tool-btn', text: 'Delete',
    onclick: () => {
      if (!saved.delete(select.value)) return;
      persist();
      syncSelect('');
      setStatus('Deleted template.');
    },
  });
  const exportBtn = el('button', {
    type: 'button', class: 'tool-btn', text: 'Export',
    onclick: () => {
      const blob = new Blob([formatAppearanceTemplates([...saved.values()])], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      el('a', { href: url, download: 'appearance-templates.json' }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(`Exported ${saved.size} template${saved.size === 1 ? '' : 's'}.`);
    },
  });
  const importBtn = el('button', { type: 'button', class: 'tool-btn', text: 'Import', onclick: () => fileInput.click() });
  const loadJsonBtn = el('button', {
    type: 'button', class: 'tool-btn', text: 'Apply JSON',
    onclick: () => {
      try {
        const parsed = parseAppearanceTemplates(jsonArea.value);
        for (const entry of parsed) saved.set(entry.name, entry);
        persist();
        const first = parsed[0];
        if (first) {
          syncSelect(first.name);
          onApply(first.settings);
          setStatus(`Applied "${first.name}".`);
        }
      } catch (err) {
        setStatus(err.message || 'Invalid template JSON.', true);
      }
    },
  });

  select.addEventListener('change', () => {
    applyBtn.disabled = removeBtn.disabled = !select.value;
    const entry = saved.get(select.value);
    if (entry) {
      nameInput.value = entry.name;
      jsonArea.value = formatCurrentAppearance(entry.settings, { name: entry.name });
    }
  });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const parsed = parseAppearanceTemplates(await file.text());
      for (const entry of parsed) saved.set(entry.name, entry);
      persist();
      syncSelect(parsed[0]?.name ?? '');
      if (parsed[0]) onApply(parsed[0].settings);
      setStatus(`Imported ${parsed.length} template${parsed.length === 1 ? '' : 's'}.`);
    } catch (err) {
      setStatus(err.message || 'Could not import templates.', true);
    }
  });

  const panel = el('section', { class: 'app-templates', hidden: '' }, [
    el('div', { class: 'app-tpl-row' }, [nameInput, saveBtn]),
    el('div', { class: 'app-tpl-row' }, [select, applyBtn, removeBtn]),
    el('details', { class: 'app-tpl-json-box' }, [
      el('summary', { text: 'Import / Export JSON' }),
      jsonArea,
      el('div', { class: 'app-tpl-row' }, [loadJsonBtn, importBtn, exportBtn]),
    ]),
    status,
    fileInput,
  ]);

  syncSelect('');
  return {
    el: panel,
    update(prefs) {
      currentPrefs = prefs ?? {};
      if (!panel.hidden && !jsonArea.value) {
        const stylingOnly = Object.fromEntries(
          Object.keys(APPEARANCE_DEFAULTS)
            .filter((key) => isAppearanceStylingKey(key))
            .map((key) => [key, currentPrefs[key] ?? APPEARANCE_DEFAULTS[key]]),
        );
        jsonArea.value = formatCurrentAppearance(stylingOnly, { name: nameInput.value.trim() || 'Current' });
      }
    },
  };
}

/**
 * Create the docked Appearance drawer UI. Can be moved between
 * `#resultAppearanceDrawer` and `#compareAppearanceDrawer` while preserving
 * open accordions, active tabs, and filter state.
 */
export function createAppearanceDrawer({ onPreview, onCommit, onBatch }) {
  const root = el('div', { class: 'app-drawer-root' });

  let filterText = '';
  let modifiedOnly = false;
  let lastState = null;

  const filterInput = el('input', {
    type: 'search',
    class: 'form-control app-filter-input',
    placeholder: 'Filter settings…',
    'aria-label': 'Filter appearance settings',
  });
  const templatesBtn = el('button', {
    type: 'button',
    class: 'tool-btn app-tpl-toggle',
    'aria-expanded': 'false',
    title: 'Saved appearance templates and JSON import/export',
    text: 'Templates',
  });
  const modifiedOnlyCheckbox = el('input', { type: 'checkbox' });
  const resetAllBtn = el('button', {
    type: 'button',
    class: 'result-probe-ghost-btn app-reset-all',
    text: 'Reset all',
    title: 'Reset all styling settings to defaults (preserves visibility and feature modes)',
  });

  const templates = createTemplatesSection((settings) => {
    const filtered = {};
    for (const [key, val] of Object.entries(settings)) {
      if (isAppearanceStylingKey(key)) filtered[key] = appearanceSettingValue(key, val);
    }
    if (Object.keys(filtered).length) onBatch(filtered);
  });

  templatesBtn.addEventListener('click', () => {
    const open = templates.el.hidden;
    templates.el.hidden = !open;
    templatesBtn.classList.toggle('active', open);
    templatesBtn.setAttribute('aria-expanded', String(open));
    if (open && lastState) templates.update(lastState.appearance);
  });

  const toolbar = el('div', { class: 'app-drawer-toolbar' }, [
    el('div', { class: 'app-drawer-search-row' }, [filterInput, templatesBtn]),
    el('div', { class: 'app-drawer-meta-row' }, [
      el('label', { class: 'app-modified-toggle' }, [modifiedOnlyCheckbox, el('span', { text: 'Modified only' })]),
      resetAllBtn,
    ]),
  ]);

  const tree = el('div', { class: 'app-tree' });
  const emptyMsg = el('p', { class: 'app-empty-msg', hidden: '' });
  root.append(toolbar, templates.el, tree, emptyMsg);

  function resetKeys(keys) {
    const patch = {};
    for (const key of keys) {
      if (isAppearanceStylingKey(key)) patch[key] = APPEARANCE_DEFAULTS[key];
    }
    if (Object.keys(patch).length) onBatch(patch);
  }

  function resetSingle(key) {
    if (!isAppearanceStylingKey(key)) return;
    onCommit(key, APPEARANCE_DEFAULTS[key]);
  }

  // Track user's manual open/closed state per category & subgroup so filtering
  // can auto-expand matches and cleanly restore when cleared.
  const userCatOpen = new Map([['Globals', true]]);
  const userSubOpen = new Map();
  const activeTabs = new Map();

  // Control registry built once from APPEARANCE_GROUPS so render() only updates
  // values, visibility, and modified dots without tearing down DOM or losing focus.
  const categoryNodes = new Map();
  const allStylingKeys = Object.keys(APPEARANCE_DEFAULTS).filter(isAppearanceStylingKey);

  function buildControlWidget(setting) {
    if (setting.type === 'color') {
      const input = el('input', {
        type: 'color',
        class: 'app-color-input',
        'aria-label': setting.label,
      });
      input.addEventListener('input', () => onPreview(setting.key, input.value));
      input.addEventListener('change', () => onCommit(setting.key, input.value));
      input.addEventListener('dblclick', (e) => { e.preventDefault(); resetSingle(setting.key); });
      return {
        el: input,
        update(prefs) {
          const val = prefs[setting.key] ?? setting.value;
          if (input.value.toLowerCase() !== String(val).toLowerCase()) input.value = val;
          const mod = isModified(prefs, setting.key);
          input.classList.toggle('is-modified', mod);
          input.title = `${setting.label}: ${val}${mod ? ' (modified · Alt-click or reset subgroup)' : ''}`;
        },
      };
    }
    if (setting.type === 'range') {
      const scrub = createScrubCell(setting, {
        onPreview,
        onCommit,
        onReset: resetSingle,
      });
      return {
        el: scrub.el,
        update(prefs) {
          const val = prefs[setting.key] ?? setting.value;
          const mod = isModified(prefs, setting.key);
          const gKey = setting.globalKey;
          const gVal = gKey ? (prefs[gKey] ?? 1) : 1;
          const gActive = Boolean(gKey) && Math.abs(gVal - 1) > 1e-4;
          const eff = gActive ? val * gVal : val;
          const baseTip = `${setting.label}: ${formatRangeValue(setting, val)}`;
          const tip = gActive
            ? `${baseTip} · Global ${gVal.toFixed(2)}× · Effective ${formatRangeValue(setting, eff)} · Drag to scrub, click to type, double-click to reset`
            : `${baseTip} · Drag to scrub, click to type, double-click to reset`;
          scrub.update(val, mod, tip);
        },
      };
    }
    if (setting.type === 'checkbox') {
      const input = el('input', { type: 'checkbox', class: 'app-check-input', 'aria-label': setting.label });
      input.addEventListener('change', () => onCommit(setting.key, input.checked));
      return {
        el: input,
        update(prefs) {
          input.checked = Boolean(prefs[setting.key] ?? setting.value);
          input.classList.toggle('is-modified', isModified(prefs, setting.key));
        },
      };
    }
    if (setting.type === 'select') {
      const select = el('select', { class: 'form-control app-select-input', 'aria-label': setting.label },
        setting.options.map((opt) => el('option', { value: opt.value, text: opt.label })));
      select.addEventListener('change', () => onCommit(setting.key, select.value));
      return {
        el: select,
        update(prefs) {
          select.value = prefs[setting.key] ?? setting.value;
          select.classList.toggle('is-modified', isModified(prefs, setting.key));
        },
      };
    }
    if (setting.type === 'number') {
      const input = el('input', {
        type: 'number',
        class: 'form-control mono app-num-input',
        min: String(setting.min ?? 0),
        max: String(setting.max ?? 1e9),
        step: String(setting.step ?? 'any'),
        'aria-label': setting.label,
      });
      input.addEventListener('change', () => {
        const num = Number(input.value);
        if (Number.isFinite(num)) onCommit(setting.key, appearanceSettingValue(setting.key, num));
      });
      return {
        el: input,
        update(prefs) {
          if (document.activeElement !== input) input.value = String(prefs[setting.key] ?? setting.value);
          input.classList.toggle('is-modified', isModified(prefs, setting.key));
        },
      };
    }
    return { el: el('span'), update() {} };
  }

  function buildSubgroup(group) {
    const subKey = `${group.category}::${group.label}`;
    const body = el('div', { class: 'app-sub-body' });
    const items = []; // { rowEl, keys, searchText, available, mode, tab, when, update(prefs) }
    const tabButtons = new Map();
    const matrixHeaders = [];

    if (group.presets?.length) {
      const presetRow = el('div', { class: 'app-preset-row' }, group.presets.map((preset) => el('button', {
        type: 'button',
        class: 'tool-btn app-preset-btn',
        text: preset.label,
        onclick: () => onBatch(preset.settings),
      })));
      body.append(presetRow);
    }

    let tabBar = null;
    if (group.tabs?.length) {
      activeTabs.set(subKey, group.tabs[0]);
      tabBar = el('div', { class: 'app-tab-bar', role: 'tablist' });
      for (const tabName of group.tabs) {
        const dot = el('span', { class: 'app-mod-dot', 'aria-hidden': 'true', hidden: '' });
        const btn = el('button', {
          type: 'button',
          role: 'tab',
          class: `app-tab-btn${tabName === group.tabs[0] ? ' active' : ''}`,
          'aria-selected': String(tabName === group.tabs[0]),
          onclick: () => {
            activeTabs.set(subKey, tabName);
            if (lastState) render(lastState);
          },
        }, [el('span', { text: tabName }), dot]);
        tabButtons.set(tabName, { btn, dot });
        tabBar.append(btn);
      }
      body.append(tabBar);
    }

    if (group.matrix) {
      const cols = group.matrix.columns; // ['color', 'opacity'] or ['color', 'scale', 'opacity']
      const table = el('div', { class: `app-matrix cols-${cols.length}` });
      const scaleHead = cols.includes('scale') ? el('span', { text: 'Scale' }) : null;
      if (scaleHead && group.matrix.globalScaleKey) {
        matrixHeaders.push({ el: scaleHead, base: 'Scale', globalKey: group.matrix.globalScaleKey });
      }
      const head = el('div', { class: 'app-matrix-row is-head' }, [
        el('span', { text: 'Element' }),
        cols.includes('color') ? el('span', { class: 'is-center', text: 'Col' }) : null,
        scaleHead,
        cols.includes('opacity') ? el('span', { class: 'is-right', text: group.matrix.opacityLabel ?? 'Opac.' }) : null,
      ]);
      table.append(head);

      for (const row of group.matrix.rows) {
        const keys = [row.color, row.scale, row.opacity].filter(Boolean);
        const widgets = [];
        const colorW = row.color ? buildControlWidget(APPEARANCE_SETTINGS[row.color]) : null;
        const scaleW = row.scale ? buildControlWidget(APPEARANCE_SETTINGS[row.scale]) : null;
        const opacityW = row.opacity ? buildControlWidget(APPEARANCE_SETTINGS[row.opacity]) : null;
        if (colorW) widgets.push(colorW);
        if (scaleW) widgets.push(scaleW);
        if (opacityW) widgets.push(opacityW);
        const rowEl = el('div', { class: 'app-matrix-row' }, [
          el('span', { class: 'app-matrix-label', title: row.title ?? row.label, text: row.label }),
          cols.includes('color') ? el('span', { class: 'app-matrix-cell is-center' }, [colorW?.el ?? null]) : null,
          cols.includes('scale') ? el('span', { class: 'app-matrix-cell' }, [scaleW?.el ?? null]) : null,
          cols.includes('opacity') ? el('span', { class: 'app-matrix-cell' }, [opacityW?.el ?? null]) : null,
        ]);
        table.append(rowEl);
        items.push({
          rowEl,
          keys,
          searchText: `${group.category} ${group.label} ${row.label} ${keys.join(' ')}`.toLowerCase(),
          available: row.available ?? null,
          mode: row.mode ?? null,
          tab: null,
          when: null,
          update(prefs) {
            for (const w of widgets) w.update(prefs);
            rowEl.classList.toggle('is-modified', keys.some((k) => isModified(prefs, k)));
          },
        });
      }
      body.append(table);

      if (group.matrix.secondary?.length) {
        const secWrap = el('details', { class: 'app-secondary-overrides' }, [
          el('summary', { text: 'Individual head widths' }),
        ]);
        const secBody = el('div', { class: 'app-prop-list' });
        secWrap.append(secBody);
        for (const entry of group.matrix.secondary) {
          const setting = APPEARANCE_SETTINGS[entry.key];
          if (!setting) continue;
          const widget = buildControlWidget(setting);
          const rowEl = el('div', { class: 'app-prop-row' }, [
            el('span', { class: 'app-prop-label', title: setting.label, text: setting.label }),
            el('span', { class: 'app-prop-control' }, [widget.el]),
          ]);
          secBody.append(rowEl);
          items.push({
            rowEl,
            keys: [setting.key],
            searchText: `${group.category} ${group.label} ${setting.label} head width`.toLowerCase(),
            available: entry.available ?? null,
            mode: null,
            tab: null,
            when: null,
            secondaryContainer: secWrap,
            update(prefs) {
              widget.update(prefs);
              rowEl.classList.toggle('is-modified', isModified(prefs, setting.key));
            },
          });
        }
        body.append(secWrap);
      }
    } else {
      const list = el('div', { class: 'app-prop-list' });
      const visibleSettings = group.settings.filter((s) => !s.visibilityOnly && !s.setupOnly);
      // Pair adjacent color + opacity settings in the same tab/when into one compact row
      for (let i = 0; i < visibleSettings.length; i += 1) {
        const setting = visibleSettings[i];
        const next = visibleSettings[i + 1];
        const canPair = setting.type === 'color'
          && next?.type === 'range'
          && next.min === 0 && next.max === 1 && !next.unit
          && next.tab === setting.tab
          && next.available === setting.available
          && JSON.stringify(next.when ?? null) === JSON.stringify(setting.when ?? null)
          && /opacity/i.test(next.label);

        if (canPair) {
          i += 1;
          const colorW = buildControlWidget(setting);
          const rangeW = buildControlWidget(next);
          const keys = [setting.key, next.key];
          const rowEl = el('div', { class: 'app-prop-row is-paired' }, [
            el('span', { class: 'app-prop-label', title: `${setting.label} & opacity`, text: setting.label }),
            el('span', { class: 'app-prop-control is-paired' }, [colorW.el, rangeW.el]),
          ]);
          list.append(rowEl);
          items.push({
            rowEl,
            keys,
            searchText: `${group.category} ${group.label} ${setting.tab ?? ''} ${setting.label} ${next.label}`.toLowerCase(),
            available: setting.available ?? null,
            mode: setting.mode ?? null,
            tab: setting.tab ?? null,
            when: setting.when ?? null,
            update(prefs) {
              colorW.update(prefs);
              rangeW.update(prefs);
              rowEl.classList.toggle('is-modified', keys.some((k) => isModified(prefs, k)));
            },
          });
          continue;
        }

        const widget = buildControlWidget(setting);
        const globalBadge = setting.globalKey ? el('span', { class: 'app-global-tag mono', hidden: '' }) : null;
        const rowEl = el('div', { class: 'app-prop-row' }, [
          el('span', { class: 'app-prop-label', title: setting.title || setting.label }, [
            el('span', { text: setting.label }),
            globalBadge,
          ]),
          el('span', { class: 'app-prop-control' }, [widget.el]),
        ]);
        list.append(rowEl);
        items.push({
          rowEl,
          keys: [setting.key],
          searchText: `${group.category} ${group.label} ${setting.tab ?? ''} ${setting.label}`.toLowerCase(),
          available: setting.available ?? null,
          mode: setting.mode ?? null,
          tab: setting.tab ?? null,
          when: setting.when ?? null,
          update(prefs) {
            widget.update(prefs);
            rowEl.classList.toggle('is-modified', isModified(prefs, setting.key));
            if (globalBadge && setting.globalKey) {
              const gVal = prefs[setting.globalKey] ?? 1;
              const active = Math.abs(gVal - 1) > 1e-4;
              globalBadge.hidden = !active;
              if (active) globalBadge.textContent = `×${gVal.toFixed(2)}`;
            }
          },
        });
      }
      body.append(list);
    }

    const subKeys = items.flatMap((it) => it.keys).filter(isAppearanceStylingKey);
    if (group.flat) {
      return {
        group,
        subKey,
        el: body,
        subKeys,
        items,
        tabBar,
        tabButtons,
        matrixHeaders,
        dot: null,
        resetBtn: null,
        details: null,
      };
    }

    const dot = el('span', { class: 'app-mod-dot', 'aria-hidden': 'true', hidden: '' });
    const resetBtn = el('button', {
      type: 'button',
      class: 'result-probe-ghost-btn app-scoped-reset',
      text: 'Reset',
      title: `Reset ${group.label} styling to defaults`,
      hidden: '',
      onclick: (event) => {
        event.preventDefault();
        event.stopPropagation();
        resetKeys(subKeys);
      },
    });
    const summary = el('summary', { class: 'app-sub-summary' }, [
      el('span', { class: 'app-sub-title', text: group.label }),
      dot,
      resetBtn,
    ]);
    const details = el('details', { class: 'app-sub' }, [summary, body]);
    details.addEventListener('toggle', () => {
      if (!filterText && !modifiedOnly) userSubOpen.set(subKey, details.open);
    });

    return {
      group,
      subKey,
      el: details,
      subKeys,
      items,
      tabBar,
      tabButtons,
      matrixHeaders,
      dot,
      resetBtn,
      details,
    };
  }

  for (const category of APPEARANCE_CATEGORIES) {
    const catGroups = APPEARANCE_GROUPS.filter((g) => g.category === category);
    if (!catGroups.length) continue;
    const catBody = el('div', { class: 'app-cat-body' });
    const subs = catGroups.map(buildSubgroup);
    for (const sub of subs) catBody.append(sub.el);
    const catKeys = subs.flatMap((s) => s.subKeys);
    const dot = el('span', { class: 'app-mod-dot', 'aria-hidden': 'true', hidden: '' });
    const resetBtn = el('button', {
      type: 'button',
      class: 'result-probe-ghost-btn app-scoped-reset',
      text: 'Reset',
      title: `Reset all ${category} styling to defaults`,
      hidden: '',
      onclick: (event) => {
        event.preventDefault();
        event.stopPropagation();
        resetKeys(catKeys);
      },
    });
    const summary = el('summary', { class: 'app-cat-summary' }, [
      el('span', { class: 'app-cat-title', text: category }),
      dot,
      resetBtn,
    ]);
    const details = el('details', { class: 'app-cat', open: userCatOpen.get(category) ?? false }, [summary, catBody]);
    details.addEventListener('toggle', () => {
      if (!filterText && !modifiedOnly) userCatOpen.set(category, details.open);
    });
    tree.append(details);
    categoryNodes.set(category, { category, details, dot, resetBtn, subs, catKeys });
  }

  resetAllBtn.addEventListener('click', () => resetKeys(allStylingKeys));
  filterInput.addEventListener('input', () => {
    filterText = filterInput.value.trim().toLowerCase();
    if (lastState) render(lastState);
  });
  modifiedOnlyCheckbox.addEventListener('change', () => {
    modifiedOnly = modifiedOnlyCheckbox.checked;
    if (lastState) render(lastState);
  });

  function isAvailable(flag, availability) {
    if (!flag) return true;
    if (flag === 'setupGuides') return Boolean(availability.setupLoad || availability.layerFrame || availability.pointRestraints);
    if (flag === 'shaftGuides') return Boolean(availability.offset || availability.bearing || availability.tail);
    if (flag === 'forcesOrWallReaction') return Boolean(availability.forces || availability.rigidWallContact);
    if (flag === 'sweeps') return Boolean(availability.setupOutlines && !availability.isCompare);
    return Boolean(availability[flag]);
  }

  function render({ appearance: prefs, mode, available }) {
    lastState = { appearance: prefs, mode, available };
    const effectiveMode = mode === 'compare' ? 'results' : mode;
    const filtering = Boolean(filterText || modifiedOnly);
    let anyModifiedAnywhere = false;
    let visibleCategories = 0;

    for (const cat of categoryNodes.values()) {
      let visibleSubs = 0;
      let catModified = false;

      for (const sub of cat.subs) {
        const groupAvail = (!sub.group.mode || sub.group.mode === effectiveMode)
          && isAvailable(sub.group.available, available);
        if (!groupAvail) {
          sub.el.hidden = true;
          continue;
        }

        // Update matrix global multiplier column headers
        for (const h of sub.matrixHeaders) {
          const gVal = prefs[h.globalKey] ?? 1;
          h.el.textContent = Math.abs(gVal - 1) > 1e-4 ? `${h.base} ×${gVal.toFixed(2)}` : h.base;
        }

        // Determine available tabs & active tab
        let currentTab = activeTabs.get(sub.subKey) ?? null;
        if (sub.tabBar) {
          const availableTabs = [];
          for (const [tabName, { btn, dot }] of sub.tabButtons) {
            const tabItems = sub.items.filter((it) => it.tab === tabName);
            const tabAvail = tabItems.some((it) => (!it.mode || it.mode === effectiveMode) && isAvailable(it.available, available));
            btn.hidden = !tabAvail;
            if (tabAvail) availableTabs.push(tabName);
            dot.hidden = !tabItems.some((it) => it.keys.some((k) => isModified(prefs, k)));
          }
          if (!availableTabs.includes(currentTab)) {
            currentTab = availableTabs[0] ?? null;
            activeTabs.set(sub.subKey, currentTab);
          }
          for (const [tabName, { btn }] of sub.tabButtons) {
            const active = tabName === currentTab;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-selected', String(active));
          }
          sub.tabBar.hidden = availableTabs.length <= 1 || filtering;
        }

        let subVisibleItems = 0;
        let subModified = false;
        const secondaryContainers = new Map();

        for (const item of sub.items) {
          const itemAvail = (!item.mode || item.mode === effectiveMode) && isAvailable(item.available, available);
          const whenOk = !item.when || item.when.values.includes(prefs[item.when.key]);
          const itemMod = item.keys.some((k) => isModified(prefs, k));
          if (itemAvail && itemMod) subModified = true;
          const tabOk = !item.tab || filtering || item.tab === currentTab;
          const textOk = !filterText || item.searchText.includes(filterText);
          const modOk = !modifiedOnly || itemMod;
          const show = itemAvail && whenOk && tabOk && textOk && modOk;
          item.rowEl.hidden = !show;
          if (show) {
            item.update(prefs);
            subVisibleItems += 1;
          }
          if (item.secondaryContainer) {
            secondaryContainers.set(item.secondaryContainer, (secondaryContainers.get(item.secondaryContainer) ?? 0) + (show ? 1 : 0));
          }
        }
        for (const [secEl, count] of secondaryContainers) {
          secEl.hidden = count === 0;
          if (filtering && count > 0) secEl.open = true;
        }

        sub.el.hidden = subVisibleItems === 0;
        if (subVisibleItems > 0) visibleSubs += 1;
        if (subModified) catModified = true;
        if (sub.dot) sub.dot.hidden = !subModified;
        if (sub.resetBtn) sub.resetBtn.hidden = !subModified;
        if (sub.details) {
          sub.details.open = filtering ? subVisibleItems > 0 : (userSubOpen.get(sub.subKey) ?? false);
        }
      }

      if (catModified) anyModifiedAnywhere = true;
      cat.details.hidden = visibleSubs === 0;
      if (visibleSubs > 0) visibleCategories += 1;
      cat.dot.hidden = !catModified;
      cat.resetBtn.hidden = !catModified;
      cat.details.open = filtering ? visibleSubs > 0 : (userCatOpen.get(cat.category) ?? false);
    }

    resetAllBtn.disabled = !anyModifiedAnywhere;
    emptyMsg.hidden = visibleCategories > 0;
    if (visibleCategories === 0) {
      emptyMsg.textContent = modifiedOnly && !filterText
        ? 'No customized appearance settings.'
        : 'No settings match this filter.';
    }
    templates.update(prefs);
  }

  return {
    el: root,
    mount(host) {
      if (host && root.parentElement !== host) host.replaceChildren(root);
    },
    render,
  };
}
