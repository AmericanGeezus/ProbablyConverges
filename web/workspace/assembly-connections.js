import { formatCount } from '../number-format.js';
import { el, icon } from './dom.js';
import { asConnectionPair, connectionGroupSettingsIssue, pairKey, projectConnections } from './connection-groups.js';

const button = (text, onclick, extraClass = '') =>
  el('button', { type: 'button', class: `tool-btn${extraClass ? ` ${extraClass}` : ''}`, text, onclick });

/**
 * Minimal left-drawer summary for Connections mode.
 * All group/pair hierarchy, visibility toggles, drag-and-drop, and per-group physics
 * live in the right-side Illustrator-style Connections Window.
 */
export function connectionGestureItems(mode = 'default') {
  if (mode === 'fastener') {
    return [
      el('li', {}, [el('strong', { text: 'Left-click hole or seat:' }), ' add or remove it (split halves select together)']),
      el('li', {}, [el('strong', { text: 'Shift + left-click:' }), ' toggle one split-bore half only']),
      el('li', {}, [el('strong', { text: 'Click body chip:' }), ' focus that body solid']),
      el('li', {}, [el('strong', {}, ['Click ', icon('eye', { size: 12 }), ':']), ' hide a body to pick buried holes']),
    ];
  }
  if (mode === 'manual') {
    return [
      el('li', {}, [el('strong', { text: 'Left-click face:' }), ' pick reference or mating face']),
      el('li', {}, [el('strong', { text: 'Right-click:' }), ' cancel manual pairing']),
    ];
  }
  return [
    el('li', {}, [el('strong', { text: 'Left-click face:' }), ' select mating connection']),
    el('li', {}, [el('strong', { text: 'Shift + left-click:' }), ' select matching face-role slice']),
    el('li', {}, [el('strong', { text: 'Ctrl + left-click:' }), ' add / remove from selection']),
    el('li', {}, [el('strong', { text: 'Right-click:' }), ' start manual two-face pair']),
    el('li', {}, [el('strong', {}, ['Alt + ', icon('eye', { size: 12 }), ':']), ' solo group & ghost shell']),
  ];
}

export function createConnectionEditor(model, _parts, edit, _focus) {
  return (connections, organization = null) => {
    const projection = projectConnections(model, { connections }, organization);
    const { total, bonded, contact, unreviewed, dismissed, conflicts } = projection.summary;
    const unreviewedPairs = projection.groups.filter((group) => !group.settings)
      .flatMap((group) => group.unreviewedPairs);
    const configuredPairs = projection.groups.filter((group) => group.settings)
      .flatMap(({ settings, unreviewedPairs }) => unreviewedPairs
        .filter((entry) => !connectionGroupSettingsIssue(settings, [entry]))
        .map(({ pair }) => asConnectionPair(pair, settings.behavior, settings)));

    const addUnreviewed = (behavior) => {
      if (!unreviewedPairs.length) return;
      const existingKeys = new Set(connections.map(pairKey));
      const additions = [];
      for (const entry of unreviewedPairs) {
        if (existingKeys.has(entry.key)) continue;
        const effective = entry.cylindrical && behavior === 'bonded' ? 'contact' : behavior;
        additions.push(asConnectionPair(entry.pair, effective));
      }
      if (additions.length) edit({ connections: [...connections, ...additions] });
    };

    const summaryParts = [
      `${total} detected`,
      `${contact} contact`,
      `${bonded} bonded`,
      `${unreviewed} unreviewed`,
      dismissed ? `${dismissed} dismissed` : null,
    ].filter(Boolean);

    return el('div', { class: 'connection-controls connection-ledger-summary' }, [
      el('div', { class: 'conn-summary-card' }, [
        el('div', { class: 'conn-summary-title', text: 'Readiness summary' }),
        el('p', { class: 'conn-summary-line', text: summaryParts.join(' · ') }),
        conflicts
          ? el('p', { class: 'hint conn-summary-warn' }, [
              icon('triangle-exclamation-point', { size: 13 }),
              ` ${conflicts} ${conflicts === 1 ? 'warning' : 'warnings'} — review flagged groups in the Connections window.`,
            ])
          : null,
      ]),
      unreviewedPairs.length
        ? el('div', { class: 'connection-controls' }, [
            button(`Bond all ${formatCount(unreviewedPairs.length)} unreviewed`, () => addUnreviewed('bonded'), 'setup-confirm'),
            button(`Set all ${formatCount(unreviewedPairs.length)} unreviewed to contact`, () => addUnreviewed('contact')),
          ])
        : null,
      configuredPairs.length
        ? button(`Apply group settings to ${formatCount(configuredPairs.length)} unreviewed`, () =>
          edit({ connections: [...connections, ...configuredPairs] }))
        : null,
      connections.length
        ? button('Clear all configured connections', () => edit({ connections: [] }))
        : null,
      el('div', { class: 'conn-gesture-card', 'data-conn-gestures': 'default' }, [
        el('div', { class: 'conn-summary-title', text: '3D viewport gestures' }),
        el('ul', { class: 'conn-gesture-list' }, connectionGestureItems('default')),
      ]),
    ]);
  };
}
