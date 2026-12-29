import { el } from './dom.js';

/** Shared budget entry behavior for Results and each Compare pane. */
export function createTriangleBudgetForm(onApply, getRun) {
  const budgetInput = el('input', { type: 'number', min: 1, step: 1, required: '', class: 'form-control' });
  const unlimited = el('input', { type: 'checkbox' });
  const applyBudget = el('button', { type: 'submit', class: 'tool-btn', text: 'Apply budget' });
  const form = el('form', {}, [
    el('div', { class: 'result-scope-budget' }, [
      el('label', { class: 'field-label' }, ['Triangle budget', budgetInput]), applyBudget,
    ]),
    el('label', { class: 'switch-item', title: 'Load the complete selection regardless of size' }, [unlimited, 'Unlimited']),
  ]);
  unlimited.addEventListener('change', () => { budgetInput.disabled = unlimited.checked; });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const run = getRun();
    if (!run) return;
    const requested = unlimited.checked ? run.triangleBudget : budgetInput.valueAsNumber;
    if (!Number.isInteger(requested) || requested < 1) return;
    if (requested > run.maxTriangleBudget) budgetInput.value = run.maxTriangleBudget;
    onApply(Math.min(requested, run.maxTriangleBudget), unlimited.checked);
  });
  return { form, budgetInput, unlimited, applyBudget };
}
