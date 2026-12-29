import { el, icon } from './dom.js';

export function provenanceDetails(basis, term, label) {
  if (!basis) return null;
  const linkable =
    /^https?:\/\//.test(basis.source ?? '') || /^\/material-sources\//.test(basis.source ?? '');
  const id = `provenance-${crypto.randomUUID()}`;
  const trigger = el('button', {
    type: 'button',
    class: 'help-q',
    title: label,
    'aria-label': label,
    popovertarget: id,
  }, [icon('info', { size: 13 })]);
  const panel = el(
    'div',
    { id, popover: 'auto', class: 'provenance-popover popover-card', 'aria-label': label },
    [
      el('p', { text: `${basis.kind} · ${basis.conditions}` }),
      el('p', { text: basis.rationale }),
      linkable
        ? el('a', { href: basis.source, target: '_blank', rel: 'noopener', text: 'Source' })
        : null,
      el('a', {
        href: `/glossary.html#term-${term}`,
        target: '_blank',
        rel: 'noopener',
        text: 'Glossary definition',
      }),
    ],
  );
  panel.addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'open') return;
    const rect = trigger.getBoundingClientRect();
    panel.style.left = `${Math.max(12, Math.min(rect.left, innerWidth - 396))}px`;
    panel.style.top = `${Math.max(12, Math.min(rect.bottom + 8, innerHeight - 230))}px`;
  });
  return el('span', {}, [trigger, panel]);
}
