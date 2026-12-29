// Dynamic intuition cheatsheet renderer.
//
// Consumes canonical data from intuition-data.js and produces recomposed HTML
// tables and compact inline cues. All unit conversions and fixed-geometry force
// calculations happen here — the data file stores only SI magnitudes.
//
// Two public surfaces:
//   renderCheatsheetCard(cardId, unitSystem) → HTMLElement  (full reference card)
//   createCheatsheetPopover(root, getUnitSystem)  (quick-access card switcher)

import { UNIT_SYSTEMS, CHEATSHEETS, VON_MISES_NOTE, anchorFor, cheatsheetById } from './intuition-data.js';
import { el, icon } from './workspace/dom.js';
import { formatCount, formatNumber, formatPreciseNumber } from './number-format.js';

// ---------------------------------------------------------------------------
// Shared unit-system preference (persisted in localStorage)
// ---------------------------------------------------------------------------

const UNIT_PREF_KEY = 'pc-intuition-units';
let _unitSystem = null;

/** Current intuition unit system: 'metric' or 'us-customary'. */
export function intuitionUnitSystem() {
  if (_unitSystem === null) {
    try { _unitSystem = localStorage.getItem(UNIT_PREF_KEY); } catch { /* private browsing */ }
    if (_unitSystem !== 'metric' && _unitSystem !== 'us-customary') _unitSystem = 'us-customary';
  }
  return _unitSystem;
}

/** Set and persist the intuition unit system. */
export function setIntuitionUnitSystem(system) {
  _unitSystem = system === 'metric' ? 'metric' : 'us-customary';
  try { localStorage.setItem(UNIT_PREF_KEY, _unitSystem); } catch { /* private browsing */ }
}

// ---------------------------------------------------------------------------
// Unit conversion helpers
// ---------------------------------------------------------------------------

const MPA_TO_PSI = 145.038;

/** Format MPa as a familiar US string (psi or ksi). */
function familiarStress(mpa) {
  const psi = mpa * MPA_TO_PSI;
  if (psi >= 10000) {
    return `${roundClean(psi / 1000, 0, 3)} ksi`;
  }
  return `${roundClean(psi, 0, 3)} psi`;
}

/** Format a force value with the system's native unit and rounding. */
function formatForce(newtons, sys) {
  const display = newtons * sys.stress.forceScale;
  // Spec §4: prefer clean, approximate numbers (~9 lb, ~75 lb, ~1,800 lb).
  // Under a kilogram, grams read better; under 10 units, round to the nearest half.
  if (sys.id === 'metric' && display < 1) return `~${Math.round(display * 20) * 50} g`; // nearest 50 g
  if (display < 10) return `~${Math.round(display * 2) / 2} ${sys.stress.forceUnit}`;
  return `~${roundClean(Math.round(display))} ${sys.stress.forceUnit}`;
}

/**
 * Compute force on a patch: stress × area, in newtons.
 * @param {number} mpa stress in MPa (= N/mm²)
 * @param {number} area_mm2 patch area
 */
function patchForce(mpa, area_mm2) {
  return mpa * area_mm2;  // N/mm² × mm² = N
}

/**
 * Tip sag of a rectangular cantilever arm: δ = F·L³ / (3·E·I), I = b·h³/12, in mm.
 * @param {number} mpa Young's modulus in MPa (= N/mm²)
 * @param {object} geo stiffness geometry from UNIT_SYSTEMS
 */
function cantileverSag_mm(mpa, geo) {
  const I = (geo.armWidth_mm * (geo.armThickness_mm ** 3)) / 12;
  return (geo.hangForce_N * (geo.armLength_mm ** 3)) / (3 * mpa * I);
}

function formatTipSag(mm, geo, sys) {
  if (mm > geo.armLength_mm * 0.5) return 'Folds over';
  if (sys.id === 'us-customary') {
    const inches = mm / 25.4;
    if (inches >= 0.01) return `~${inches.toFixed(2)}"`;
    return `~${inches.toFixed(3)}"`;
  }
  if (mm >= 0.1) return `~${mm >= 1 ? mm.toFixed(1) : mm.toFixed(2)} mm`;
  return `~${mm.toFixed(2)} mm`;
}

/**
 * Compute stretch distance in mm: ε × L.
 * @param {number} strain decimal strain
 * @param {number} barLength_mm
 */
function stretchDistance(strain, barLength_mm) {
  return strain * barLength_mm;
}

/** Format a stretch distance (strain and stiffness cards). */
function formatStretch(mm, sys) {
  if (sys.id === 'us-customary') {
    const inches = mm / 25.4;
    return formatInches(inches);
  }
  if (mm >= 10) return `~${roundClean(Math.round(mm))} mm`;
  if (mm >= 0.1) return `~${Math.round(mm * 10) / 10} mm`;
  return `${mm !== 0 && Math.abs(mm) < 0.01 ? '' : '~'}${formatNumber(mm)} mm`;
}

/** Format inches with fraction-friendly rounding, using the inch mark (") so units read clearly beside fractions. */
function formatInches(inches) {
  // Try common fractions first for readability
  const fractions = [
    [1/8, '⅛'], [1/4, '¼'], [3/8, '⅜'], [1/2, '½'],
    [5/8, '⅝'], [3/4, '¾'], [7/8, '⅞'],
  ];
  for (const [val, sym] of fractions) {
    if (Math.abs(inches - val) < 0.03) return `~${sym}"`;
  }
  if (inches >= 1) {
    // Check n + fraction (looser tolerance for compound fractions)
    const whole = Math.floor(inches);
    const remainder = inches - whole;
    for (const [val, sym] of fractions) {
      if (Math.abs(remainder - val) < 0.06) return `~${whole}${sym}"`;
    }
    if (remainder < 0.06) return `~${whole}"`;
    return `~${roundClean(inches)}"`;
  }
  return `${inches !== 0 && Math.abs(inches) < 0.01 ? '' : '~'}${formatNumber(inches)}"`;
}

/**
 * Round to a clean, memorable number.
 * @param {number} value
 * @param {number} maxDecimals for values < 1
 * @param {number} sigFigs significant figures for values >= 100 (default 2)
 */
function roundClean(value, maxDecimals = 0, sigFigs = 2) {
  if (value === 0) return '0';
  const abs = Math.abs(value);
  let result;
  if (abs >= 100) {
    const digits = Math.max(1, sigFigs);
    const magnitude = Math.pow(10, Math.floor(Math.log10(abs)) - (digits - 1));
    result = Math.round(value / magnitude) * magnitude;
    return formatWithCommas(result);
  }
  if (abs >= 10) {
    result = Math.round(value);
    return formatWithCommas(result);
  }
  if (abs >= 1) {
    result = Math.round(value);
    return String(result);
  }
  // Small values: keep up to maxDecimals
  const factor = Math.pow(10, Math.max(1, maxDecimals));
  result = Math.round(value * factor) / factor;
  return String(result);
}

function formatWithCommas(n) {
  return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

// ---------------------------------------------------------------------------
// Full card renderer
// ---------------------------------------------------------------------------

/**
 * Build a complete cheatsheet card.
 * @param {string} cardId
 * @param {string} unitSystem 'metric' | 'us-customary'
 * @returns {HTMLElement}
 */
export function renderCheatsheetCard(cardId, unitSystem, { context = null } = {}) {
  const card = cheatsheetById(cardId);
  if (!card) return el('div', { class: 'intuition-card', text: 'Unknown cheatsheet.' });

  const sys = UNIT_SYSTEMS[unitSystem] ?? UNIT_SYSTEMS['us-customary'];

  if (card.quantity === null) {
    return renderProseCard(card, sys);
  }
  if (card.quantity === 'strain') {
    return renderStrainCard(card, sys);
  }
  if (card.quantity === 'force') {
    return renderForceCard(card, sys);
  }
  const node = renderNumericCard(card, sys);
  // The von Mises caveat is about reading a result, so it only appears when the
  // card is opened from results, not from material setup inputs.
  if (card.id === 'stress-strength' && context === 'results') {
    const callout = renderVonMisesNote();
    const footer = node.querySelector?.('.intuition-footer');
    if (footer) node.insertBefore(callout, footer);
    else node.append(callout);
  }
  return node;
}

function renderNumericCard(card, sys) {
  const isMetric = sys.id === 'metric';
  const isStiffness = card.quantity === 'stiffness';

  const subtitle = typeof card.subtitle === 'function' ? card.subtitle(sys) : card.subtitle;
  const fixedGeoHeader = typeof card.columns.fixedGeometry === 'function'
    ? card.columns.fixedGeometry(sys) : card.columns.fixedGeometry;
  const contextHeader = typeof card.columns.context === 'function'
    ? card.columns.context(sys) : card.columns.context;

  if (isStiffness) {
    const scenarioHeader = [
      el('th', { class: 'intuition-scenario-heading', text: contextHeader }),
      el('th', { text: card.columns.onScreen }),
      el('th', { text: fixedGeoHeader }),
    ];
    const scenarioRows = card.rows.map(row => {
      const mpa = row.mpa;
      const modulusText = isMetric
        ? formatOnScreen(mpa)
        : `${formatOnScreen(mpa)} (${familiarStress(mpa)})`;
      return el('tr', {}, [
        el('td', { class: 'intuition-val' }, [el('strong', { text: row.context })]),
        el('td', { class: 'intuition-val', text: modulusText }),
        el('td', { class: 'intuition-val' }, [
          el('strong', { text: formatTipSag(cantileverSag_mm(mpa, sys.stiffness), sys.stiffness, sys) }),
        ]),
      ]);
    });
    const scenario = el('div', { class: 'intuition-scenario' }, [
      el('p', { class: 'intuition-scenario-text', text: subtitle }),
    ]);
    return buildCardShell(null, scenario, scenarioHeader, scenarioRows, card.glossaryLinks, card.scaleNote?.(sys));
  }

  // Build header row
  const headerCells = [
    el('th', { text: card.columns.onScreen }),
  ];
  if (!isMetric) {
    headerCells.push(el('th', { text: 'In psi / ksi' }));
  }
  headerCells.push(el('th', { text: fixedGeoHeader }));
  if (card.columns.easyToPicture) headerCells.push(el('th', { text: card.columns.easyToPicture }));
  headerCells.push(el('th', { text: contextHeader }));

  // Build data rows
  const bodyRows = card.rows.map(row => {
    const mpa = row.mpa;
    const cells = [
      el('td', { class: 'intuition-val' }, [
        el('strong', { text: formatOnScreen(mpa) }),
      ]),
    ];
    if (!isMetric) {
      cells.push(el('td', { text: familiarStress(mpa) }));
    }
    // Fixed-geometry result: stiffness shows the stretch under a hanging weight,
    // stress shows the weight that loads a patch.
    cells.push(el('td', {
      text: isStiffness
        ? formatStretch(hangStretch_mm(mpa, sys.stiffness), sys)
        : formatForce(patchForce(mpa, sys.stress.patchArea_mm2), sys),
    }));
    if (card.columns.easyToPicture) cells.push(el('td', { text: anchorFor(row, sys) }));
    cells.push(el('td', { class: 'intuition-context', text: row.context }));
    return el('tr', {}, cells);
  });

  return buildCardShell(card.title, subtitle, headerCells, bodyRows, card.glossaryLinks, card.scaleNote?.(sys));
}

function renderStrainCard(card, sys) {
  const isMetric = sys.id === 'metric';
  const subtitle = typeof card.subtitle === 'function' ? card.subtitle(sys) : card.subtitle;
  const fixedGeoHeader = typeof card.columns.fixedGeometry === 'function'
    ? card.columns.fixedGeometry(sys) : card.columns.fixedGeometry;

  const headerCells = [
    el('th', { text: card.columns.onScreen }),
    el('th', { text: card.columns.percent }),
    el('th', { text: fixedGeoHeader }),
    el('th', { text: card.columns.easyToPicture }),
    el('th', { text: card.columns.context }),
  ];

  const bodyRows = card.rows.map(row => {
    const strain = row.strain;
    const stretch = stretchDistance(strain, sys.strain.barLength_mm);
    return el('tr', {}, [
      // Authored reference magnitudes keep their exact decimal so the 0.002
      // aluminum yield-strain row reads 0.002, not a display floor.
      el('td', { class: 'intuition-val' }, [el('strong', { text: formatPreciseNumber(strain, 3) })]),
      el('td', { text: `${roundClean(strain * 100, 1)}%` }),
      el('td', { text: formatStretch(stretch, sys) }),
      el('td', { text: anchorFor(row, sys) }),
      el('td', { class: 'intuition-context', text: row.context }),
    ]);
  });

  return buildCardShell(card.title, subtitle, headerCells, bodyRows, card.glossaryLinks, card.scaleNote?.(sys));
}

function renderForceCard(card, sys) {
  const subtitle = typeof card.subtitle === 'function' ? card.subtitle(sys) : card.subtitle;
  const eqHeader = typeof card.columns.equivalent === 'function'
    ? card.columns.equivalent(sys) : card.columns.equivalent;

  const headerCells = [
    el('th', { text: card.columns.onScreen }),
    el('th', { text: eqHeader }),
    el('th', { text: card.columns.easyToPicture }),
    el('th', { text: card.columns.context }),
  ];

  const bodyRows = card.rows.map(row => el('tr', {}, [
    el('td', { class: 'intuition-val' }, [el('strong', { text: `${formatCount(row.newtons)} N` })]),
    el('td', { text: formatForce(row.newtons, sys) }),
    el('td', { text: anchorFor(row, sys) }),
    el('td', { class: 'intuition-context', text: row.context }),
  ]));

  return buildCardShell(card.title, subtitle, headerCells, bodyRows, card.glossaryLinks, card.scaleNote?.(sys));
}

function renderProseCard(card, _sys) {
  const subtitle = typeof card.subtitle === 'function' ? card.subtitle(_sys) : card.subtitle;

  const columns = Object.entries(card.columns ?? {
    action: 'Load Action', picture: 'Physical Picture', meaning: 'Practical Meaning',
  });
  const headerCells = columns.map(([, text]) => el('th', { text }));
  const bodyRows = card.rows.map(row => el('tr', {}, columns.map(([key], index) =>
    index === 0
      ? el('td', { class: 'intuition-val' }, [el('strong', { text: row[key] })])
      : el('td', { text: row[key] })
  )));

  return buildCardShell(card.title, subtitle, headerCells, bodyRows, card.glossaryLinks);
}

function buildCardShell(title, subtitle, headerCells, bodyRows, glossaryLinks, note = null) {
  const thead = el('thead', {}, [el('tr', {}, headerCells)]);
  const tbody = el('tbody', {}, bodyRows);
  const table = el('table', { class: 'intuition-table' }, [thead, tbody]);

  const footer = [];
  if (glossaryLinks?.length) {
    const links = glossaryLinks.map(id =>
      el('button', {
        type: 'button',
        class: 'intuition-glossary-link',
        dataset: { glossary: id },
      }, [icon('book-open', { size: 12 }), ` ${id.replace(/-/g, ' ')}`])
    );
    footer.push(el('div', { class: 'intuition-footer' }, links));
  }

  return el('div', { class: 'intuition-card' }, [
    title ? el('div', { class: 'intuition-title' }, [title]) : null,
    typeof subtitle === 'string' ? el('div', { class: 'intuition-subtitle' }, [subtitle]) : subtitle,
    table,
    note ? el('p', { class: 'intuition-scale-note', text: note }) : null,
    ...footer,
  ]);
}

/** Format an on-screen MPa value the way the app shows it. */
function formatOnScreen(mpa) {
  if (mpa >= 1000) {
    const gpa = mpa / 1000;
    if (gpa % 1 === 0) return `${gpa} GPa`;
    // Keep one decimal for fractional GPa (e.g. 3.3 GPa, not 3 GPa)
    const rounded = Math.round(gpa * 10) / 10;
    return `${rounded} GPa`;
  }
  if (mpa % 1 === 0) return `${formatWithCommas(mpa)} MPa`;
  return `${mpa} MPa`;
}

// ---------------------------------------------------------------------------
// Von Mises interpretive callout
// ---------------------------------------------------------------------------

// Shown in the stress-strength card (results context) and the material-stress glossary entry.
export function renderVonMisesNote() {
  const rows = VON_MISES_NOTE.examples.map(ex =>
    el('div', { class: 'intuition-vm-row' }, [
      el('div', { class: 'intuition-vm-action' }, [
        el('strong', { text: ex.action }),
        ` → ${formatOnScreen(ex.mpa)} von Mises`,
      ]),
      el('div', { class: `intuition-vm-risk ${ex.risk.startsWith('Lower') ? 'low' : 'high'}` }, [
        ex.risk,
      ]),
    ])
  );

  return el('div', { class: 'intuition-callout' }, [
    el('div', { class: 'intuition-callout-title' }, [VON_MISES_NOTE.title]),
    ...VON_MISES_NOTE.body.map(p => el('p', { text: p })),
    ...rows,
    el('p', { class: 'intuition-takeaway', text: VON_MISES_NOTE.takeaway }),
  ]);
}

// ---------------------------------------------------------------------------
// Full-card popover controller
// ---------------------------------------------------------------------------

const LAST_CARD_KEY = 'pc-intuition-card';
function lastCardId() {
  let id = null;
  try { id = localStorage.getItem(LAST_CARD_KEY); } catch { /* private browsing */ }
  return cheatsheetById(id) ? id : CHEATSHEETS[0].id;
}
function rememberCard(id) {
  try { localStorage.setItem(LAST_CARD_KEY, id); } catch { /* private browsing */ }
}

/**
 * Wire a cheatsheet popover. Returns a controller with show() and handleEvent().
 * @param {HTMLElement} root - the [popover] element
 * @param {() => string} getUnitSystem - returns current unit system id
 */
export function createCheatsheetPopover(root, getUnitSystem) {
  const content = el('div', { class: 'intuition-popover-body' });
  let trigger = null;
  let activeCard = null;
  let suppressedClickAnchor = null;

  // Unit toggle lives inside the popover
  const unitToggle = el('button', {
    type: 'button',
    class: 'intuition-unit-toggle',
  });
  // One tab per card so any card is a click away once the panel is open.
  const tabs = new Map(CHEATSHEETS.map((card) => [
    card.id,
    el('button', {
      type: 'button',
      class: 'intuition-tab',
      text: card.tab ?? card.title,
      title: card.title,
      onclick: () => show(card.id, trigger),
    }),
  ]));
  const tabStrip = el('div', { class: 'intuition-tabs', role: 'group', 'aria-label': 'Reference cards' }, [...tabs.values()]);
  const header = el('div', { class: 'intuition-popover-header' }, [tabStrip, unitToggle]);

  root.append(header, content);

  unitToggle.addEventListener('click', () => {
    const current = unitToggle.dataset.system;
    const next = current === 'metric' ? 'us-customary' : 'metric';
    setIntuitionUnitSystem(next);
    unitToggle.dataset.system = next;
    if (activeCard) show(activeCard, trigger, next);
  });

  // Suppress reopen on same trigger (matches glossary pattern)
  document.addEventListener('pointerdown', (event) => {
    const anchor = event.target?.closest?.('[data-cheatsheet]');
    suppressedClickAnchor = root.matches(':popover-open') && anchor && anchor === trigger ? anchor : null;
  }, true);

  root.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'closed') {
      trigger = null;
      activeCard = null;
    }
  });

  function show(cardId, anchor, unitSystemOverride) {
    const sys = unitSystemOverride ?? getUnitSystem();
    unitToggle.dataset.system = sys;
    unitToggle.textContent = sys === 'metric' ? 'Switch to US Customary' : 'Switch to Metric';

    content.textContent = '';
    const cardEl = renderCheatsheetCard(cardId, sys, { context: anchor?.dataset?.cheatsheetContext ?? null });
    content.append(cardEl);

    activeCard = cardId;
    trigger = anchor;
    rememberCard(cardId);
    for (const [id, tab] of tabs) {
      tab.classList.toggle('is-active', id === cardId);
      tab.setAttribute('aria-pressed', String(id === cardId));
    }

    if (!root.matches(':popover-open')) {
      root.showPopover(anchor ? { source: anchor } : undefined);
    }

    // Position near the trigger, or centered when opened by shortcut
    if (!anchor) {
      root.style.top = `${Math.max(12, (window.innerHeight - root.offsetHeight) / 3)}px`;
      root.style.left = `${Math.max(12, (window.innerWidth - root.offsetWidth) / 2)}px`;
    } else {
      const rect = anchor.getBoundingClientRect();
      const top = Math.max(12, Math.min(
        window.innerHeight - root.offsetHeight - 12,
        rect.bottom + 8
      ));
      root.style.top = `${top}px`;
      const left = Math.max(12, Math.min(
        window.innerWidth - root.offsetWidth - 12,
        rect.left
      ));
      root.style.left = `${left}px`;
    }
  }

  return {
    /** Open the most recently viewed card, or close the panel if it is open. */
    toggleLast(anchor = null) {
      if (root.matches(':popover-open')) root.hidePopover();
      else show(lastCardId(), anchor);
    },

    show(cardId, anchor) {
      if (cardId === 'last') cardId = lastCardId();
      if (root.matches(':popover-open') && activeCard === cardId && trigger === anchor) {
        root.hidePopover();
        return;
      }
      if (root.matches(':popover-open')) root.hidePopover();
      show(cardId, anchor);
    },

    handleEvent(event) {
      const anchor = event.target?.closest?.('[data-cheatsheet]');
      if (!anchor) return;
      if (anchor === suppressedClickAnchor) {
        suppressedClickAnchor = null;
        return;
      }
      suppressedClickAnchor = null;
      event.preventDefault();
      const cardId = anchor.dataset.cheatsheet;
      if (cardId) this.show(cardId, anchor);
    },
  };
}
