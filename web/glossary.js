// Glossary page: renders all terms (via definitions-page.js populateGrids on
// data-terms="*") and wires the tag filter chips.

import { TAGS } from '/glossary-data.js';

const filters = document.getElementById('tagFilters');
const grid = document.getElementById('glossaryGrid');
const empty = document.getElementById('glossaryEmpty');
const search = document.getElementById('glossarySearch');
const chips = [];
let activeTag = 'all';
let query = '';

function applyFilter() {
  let visible = 0;
  for (const card of grid.querySelectorAll('.glossary-term')) {
    const tagOk = activeTag === 'all' || card.dataset.tags.split(' ').includes(activeTag);
    const textOk = !query || card.textContent.toLowerCase().includes(query);
    card.hidden = !(tagOk && textOk);
    if (!card.hidden) visible += 1;
  }
  empty.hidden = visible > 0;
  for (const chip of chips) chip.setAttribute('aria-pressed', String(chip.dataset.tag === activeTag));
}

function addChip(tagId, label) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.dataset.tag = tagId;
  chip.textContent = label;
  chip.setAttribute('aria-pressed', 'false');
  chip.addEventListener('click', () => {
    activeTag = tagId;
    applyFilter();
  });
  filters.append(chip);
  chips.push(chip);
}

search.addEventListener('input', () => {
  query = search.value.trim().toLowerCase();
  applyFilter();
});

// Tag links inside cards activate the filter in place instead of navigating.
grid.addEventListener('click', (event) => {
  const link = event.target.closest('a[data-tag]');
  if (!link) return;
  event.preventDefault();
  activeTag = link.dataset.tag;
  applyFilter();
});

let highlighted = null;
function revealTerm(id) {
  const card = document.getElementById(`term-${id}`);
  if (!card) return;
  // Reveal the destination even if the active tag/search filters would hide it.
  if (card.hidden) {
    activeTag = 'all';
    query = '';
    search.value = '';
    applyFilter();
  }
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  card.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  if (highlighted) highlighted.classList.remove('term-highlight');
  card.classList.add('term-highlight');
  highlighted = card;
}

// Related-term links stay in place: reveal and highlight the destination card.
grid.addEventListener('click', (event) => {
  const link = event.target.closest('a[data-term]');
  if (!link) return;
  event.preventDefault();
  revealTerm(link.dataset.term);
});

addChip('all', 'All');
for (const tag of TAGS) addChip(tag.id, tag.label);
const params = new URLSearchParams(location.search);
const requestedTag = params.get('tag');
if (requestedTag === 'all' || TAGS.some((tag) => tag.id === requestedTag)) activeTag = requestedTag;
applyFilter();
const requestedTerm = params.get('term');
if (requestedTerm) revealTerm(requestedTerm);
