import { el, icon } from './dom.js';

let nextFieldId = 0;

export function glossaryButton(label, termId, { compact = true } = {}) {
  return el('button', {
    class: compact ? 'help-q summary-help-q' : 'help-q',
    type: 'button',
    dataset: { glossary: termId },
    'aria-label': `Explain ${label} in the glossary`,
    title: `Explain ${label} in the glossary`,
  }, [icon('circle-question-mark', { size: compact ? 12 : 14 })]);
}

export function cheatsheetButton(label, cardId) {
  return el('button', {
    class: 'intuition-trigger',
    type: 'button',
    dataset: { cheatsheet: cardId },
    'aria-label': `${label} intuition cheatsheet`,
    title: `${label} — intuition cheatsheet`,
  }, [icon('scale', { size: 11 })]);
}

export function fieldWithGlossary(label, input, termId = null, cheatsheetId = null) {
  if (!termId) return el('label', { class: 'field-label' }, [el('span', { text: label }), input]);
  if (!input.id) input.id = `setupField-${++nextFieldId}`;
  return el('div', { class: 'field-label' }, [
    el('span', { class: 'summary-label-wrap' }, [
      el('label', { for: input.id, text: label }),
      glossaryButton(label, termId),
      cheatsheetId ? cheatsheetButton(label, cheatsheetId) : null,
    ]),
    input,
  ]);
}
