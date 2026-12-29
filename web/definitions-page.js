// Shared renderer for definition cards. All definitions pages and the glossary
// render from glossary-data.js so a definition has exactly one home.
// Pages opt in with <div class="definition-grid field-definitions" data-terms="id1 id2">;
// the glossary uses data-terms="*" for every term sorted by name.

import { TERMS, TAGS } from '/glossary-data.js';

const byId = new Map(TERMS.map((term) => [term.id, term]));
const tagLabels = new Map(TAGS.map((tag) => [tag.id, tag.label]));

// Contrasts are symmetric: declaring A contrasts B also shows A on B's card.
const contrastBacklinks = new Map();
for (const term of TERMS) {
  for (const target of term.contrasts || []) {
    if (!contrastBacklinks.has(target)) contrastBacklinks.set(target, []);
    contrastBacklinks.get(target).push(term.id);
  }
}

function lookup(id) {
  const term = byId.get(id);
  if (!term) console.warn(`Unknown glossary term id "${id}"`);
  return term;
}

function el(tag, className, html) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html !== undefined) node.innerHTML = html;
  return node;
}

export function renderTermCard(term) {
  const card = el('article', 'glossary-term');
  card.id = `term-${term.id}`;
  card.dataset.tags = term.tags.join(' ');

  const heading = el('h3');
  heading.append(term.term);
  if (term.unit) heading.append(' ', el('span', '', term.unit));
  card.append(heading);

  if (term.question) card.append(el('p', 'field-question', term.question));

  const paragraphs = Array.isArray(term.body) ? term.body : [term.body];
  for (const paragraph of paragraphs) card.append(el('p', '', paragraph));

  if (term.items?.length) {
    const list = el('ul', 'term-list');
    for (const item of term.items) {
      const li = document.createElement('li');
      const strong = document.createElement('strong');
      strong.textContent = `${item.label}:`;
      li.append(strong, ` ${item.text}`);
      list.append(li);
    }
    card.append(list);
  }

  if (term.whenExpected || term.howToCheck) {
    const triage = el('dl', 'term-triage');
    if (term.whenExpected) {
      const dt = el('dt', 'term-triage-label');
      dt.textContent = 'Often expected when';
      const dd = el('dd', 'term-triage-text');
      dd.textContent = term.whenExpected;
      triage.append(dt, dd);
    }
    if (term.howToCheck) {
      const dt = el('dt', 'term-triage-label');
      dt.textContent = 'How to tell if it needs attention';
      const dd = el('dd', 'term-triage-text');
      dd.textContent = term.howToCheck;
      triage.append(dt, dd);
    }
    card.append(triage);
  }

  if (term.technical) {
    const details = el('details');
    details.append(el('summary', '', 'Technical definition'), el('p', '', term.technical));
    card.append(details);
  }

  const relatedRows = [
    ['See also:', term.seeAlso || []],
    ['Distinct from:', [...new Set([...(term.contrasts || []), ...(contrastBacklinks.get(term.id) || [])])]],
  ];
  for (const [label, ids] of relatedRows) {
    const relatedTags = label === 'See also:' ? term.seeAlsoTags || [] : [];
    if (!ids.length && !relatedTags.length) continue;
    const row = el('p', 'term-related');
    row.append(el('span', 'term-related-label', label));
    ids.map(lookup).filter(Boolean).forEach((target) => {
      const link = el('a', 'term-tag term-related-link', target.term);
      link.href = `/glossary.html?term=${target.id}`;
      link.dataset.term = target.id;
      row.append(' ', link);
    });
    relatedTags.forEach((tagId) => {
      const link = el('a', 'term-tag term-related-link', tagLabels.get(tagId) || tagId);
      link.href = `/glossary.html?tag=${tagId}`;
      link.dataset.tag = tagId;
      row.append(' ', link);
    });
    card.append(row);
  }

  const tagRow = el('p', 'term-tags');
  term.tags.forEach((tagId, index) => {
    if (index) tagRow.append(' ');
    const link = el('a', 'term-tag', tagLabels.get(tagId) || tagId);
    link.href = `/glossary.html?tag=${tagId}`;
    link.dataset.tag = tagId;
    tagRow.append(link);
  });
  card.append(tagRow);
  return card;
}

export function populateGrids(root = document) {
  for (const grid of root.querySelectorAll('[data-terms]')) {
    const requested = grid.dataset.terms.trim();
    const terms =
      requested === '*'
        ? [...TERMS].sort((a, b) => a.term.localeCompare(b.term))
        : requested.split(/[\s,]+/).filter(Boolean).map(lookup).filter(Boolean);
    for (const term of terms) grid.append(renderTermCard(term));
  }
  // Point related-term links at a local anchor when the target is on this page.
  for (const link of root.querySelectorAll('a.term-related-link')) {
    if (root.getElementById(`term-${link.dataset.term}`)) link.href = `#term-${link.dataset.term}`;
  }
}

populateGrids();

// Cards render after the browser's native fragment jump has already run, so
// honor a #term-<id> hash manually (used by point-of-use deep links).
if (location.hash.length > 1) {
  const target = document.getElementById(location.hash.slice(1));
  if (target) {
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    target.classList.add('term-highlight');
  }
}
