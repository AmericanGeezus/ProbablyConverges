import { formatCount, formatNumber } from '../number-format.js';
import { el } from './dom.js';
import { printConfigurationTag } from './print-settings.js';

/** Group saved settings, not computed shell shares, so repeated bodies stay compact. */
export function createReceiptPrintSetup(summary) {
  const single = summary?.print_configuration;
  const entries = single?.settings
    ? [{ record: single, id: null }]
    : (summary?.assembly?.instances ?? [])
      .filter((body) => body.print_configuration?.settings)
      .map((body) => ({ record: body.print_configuration, id: body.instance_id }));
  if (!entries.length) return null;

  const groups = new Map();
  for (const entry of entries) {
    const settings = entry.record.settings;
    const key = JSON.stringify(Object.keys(settings).sort().map((name) => [name, settings[name]]));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }

  const content = el('div', { class: 'receipt-print-setup' });
  const addRow = (root, label, value) => {
    if (value == null || value === '') return;
    root.append(el('div', { class: 'form-row' }, [
      el('span', { class: 'form-label', text: label }),
      el('span', { class: 'form-value', text: value }),
    ]));
  };
  for (const members of groups.values()) {
    const settings = members[0].record.settings;
    const count = single?.settings ? null : `${formatCount(members.length)} ${members.length === 1 ? 'body' : 'bodies'}`;
    const details = el('details', { class: 'result-disclosure receipt-print-group' }, [
      el('summary', { text: [count, printConfigurationTag(settings),
        `${settings.top_layers} top / ${settings.bottom_layers} bottom layers`,
      ].filter(Boolean).join(' · ') }),
    ]);
    addRow(details, 'Line width', Number.isFinite(settings.line_width_mm) ? `${formatNumber(settings.line_width_mm)} mm` : null);
    addRow(details, 'Layer height', Number.isFinite(settings.layer_height_mm) ? `${formatNumber(settings.layer_height_mm)} mm` : null);
    const methods = [...new Set(members.map(({ record }) => record.shell_resolution).filter(Boolean))];
    addRow(details, 'Shell modeling', methods.join(' · '));
    const shares = members.map(({ record }) => record.shell_volume_fraction).filter(Number.isFinite);
    if (shares.length) {
      const low = Math.round(Math.min(...shares) * 100);
      const high = Math.round(Math.max(...shares) * 100);
      addRow(details, 'Modeled shell volume', `${low === high ? low : `${low}–${high}`}%${shares.length < members.length ? ' (available bodies)' : ''}`);
    }
    addRow(details, 'Bodies', members.filter(({ id }) => id != null).map(({ id }) => `#${id}`).join(', '));
    content.append(details);
  }
  return el('div', { class: 'receipt-print-row' }, [
    el('div', { class: 'form-label', text: 'Print setup' }), content,
  ]);
}
