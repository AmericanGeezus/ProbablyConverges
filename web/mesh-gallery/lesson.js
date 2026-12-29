import { createMeshInspection, loadJson } from './mesh-inspection.js';

const status = document.querySelector('.gallery-status');
const panel = document.querySelector('.lesson-mesh');

function text(selector, value) {
  const element = document.querySelector(selector);
  if (element) element.textContent = value;
}

function list(selector, values) {
  const element = document.querySelector(selector);
  if (!element) return;
  element.replaceChildren();
  for (const value of values) {
    const item = document.createElement('li');
    item.textContent = value;
    element.append(item);
  }
}

try {
  const manifest = await loadJson('manifest.json');
  const params = new URLSearchParams(location.search);
  const requested = params.get('id') || 'reference';
  const index = manifest.findIndex((example) => example.id === requested);
  if (index < 0) throw new Error(`Unknown lesson ${requested}.`);
  const example = manifest[index];

  document.title = `${example.title} · Mesh lesson`;
  text('[data-lesson-group]', example.group || 'Mesh lesson');
  text('[data-lesson-title]', example.title);
  text('[data-lesson-summary]', example.summary);
  text('[data-mesh-name]', example.title);
  text('[data-problem]', example.problem);
  text('[data-practical-check]', example.practicalCheck);
  text('[data-takeaway]', example.takeaway);
  list('[data-result-impact]', example.resultImpact);
  list('[data-look-for]', example.lookFor);

  const invalid = document.querySelector('[data-lesson-invalid]');
  if (invalid) invalid.hidden = !example.invalid;

  const companion = manifest.find((item) => item.id === example.companion);
  const companionLink = document.querySelector('[data-companion-link]');
  if (companion && companionLink) {
    companionLink.href = `lesson.html?id=${encodeURIComponent(companion.id)}`;
    companionLink.textContent = `Compare: ${companion.title}`;
    companionLink.hidden = false;
  }

  const previous = manifest[index - 1];
  const next = manifest[index + 1];
  const previousLink = document.querySelector('[data-previous-link]');
  const nextLink = document.querySelector('[data-next-link]');
  if (previous && previousLink) {
    previousLink.href = `lesson.html?id=${encodeURIComponent(previous.id)}`;
    previousLink.textContent = `Previous: ${previous.title}`;
    previousLink.hidden = false;
  }
  if (next && nextLink) {
    nextLink.href = `lesson.html?id=${encodeURIComponent(next.id)}`;
    nextLink.textContent = `Next: ${next.title}`;
    nextLink.hidden = false;
  }

  await createMeshInspection(panel)(example);
} catch (error) {
  status.textContent = error.message || 'Could not load this lesson.';
}
