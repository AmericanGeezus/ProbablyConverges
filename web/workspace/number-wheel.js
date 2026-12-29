function fieldLabel(input) {
  return input.getAttribute('aria-label') ?? input.labels?.[0]?.textContent.trim();
}

export function stepNumberWithWheel(event) {
  const input = event.target;
  if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey ||
    !Number.isFinite(event.deltaY) || event.deltaY === 0 ||
    !(input instanceof HTMLInputElement) || input.type !== 'number' ||
    input !== document.activeElement || input.disabled || input.readOnly) return;

  event.preventDefault();
  const previous = input.value;
  const direction = event.deltaY < 0 ? 1 : -1;
  if (input.step === 'any') {
    const min = input.min === '' ? -Infinity : Number(input.min);
    const max = input.max === '' ? Infinity : Number(input.max);
    const value = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : 0;
    const stepped = Number((value + direction).toPrecision(15));
    const next = Math.max(min, Math.min(max, stepped));
    if (Number.isFinite(next)) input.valueAsNumber = next;
  } else {
    input.stepUp(direction);
  }
  if (input.value === previous) return;

  const container = input.parentElement?.closest('[id]');
  const label = fieldLabel(input);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));

  // A committed draft edit can rebuild the inspector. Keep the same field
  // active for consecutive wheel steps when its replacement is identifiable.
  if (input.isConnected || document.activeElement !== document.body || !container) return;
  const replacementContainer = document.getElementById(container.id);
  if (!replacementContainer) return;
  const fields = [...replacementContainer.querySelectorAll('input[type="number"]')]
    .filter((field) => !field.disabled && !field.readOnly && field.checkVisibility());
  const sameId = input.id && fields.find((field) => field.id === input.id);
  const sameLabel = label ? fields.filter((field) => fieldLabel(field) === label) : [];
  const replacement = sameId || (sameLabel.length === 1 ? sameLabel[0] : null);
  replacement?.focus({ preventScroll: true });
}
