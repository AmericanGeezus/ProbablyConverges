import { loadJson } from './mesh-inspection.js';

const status = document.querySelector('.gallery-status');
const groupsRoot = document.querySelector('#lesson-groups');

function comparisonUrl(example) {
  const right = example.companion ?? example.id;
  return `index.html?left=reference&right=${encodeURIComponent(right)}`;
}

function lessonCard(example) {
  const article = document.createElement('article');
  article.className = 'lesson-card';
  article.dataset.level = example.decision.level;

  const heading = document.createElement('h3');
  const link = document.createElement('a');
  link.href = `lesson.html?id=${encodeURIComponent(example.id)}`;
  link.textContent = example.title;
  heading.append(link);

  const summary = document.createElement('p');
  summary.textContent = example.summary;

  const decision = document.createElement('p');
  decision.className = 'lesson-card-decision';
  const strong = document.createElement('strong');
  strong.textContent = example.decision.label;
  decision.append(strong, document.createTextNode(` — ${example.decision.reason}`));

  const actions = document.createElement('p');
  actions.className = 'gallery-nav';
  const lesson = document.createElement('a');
  lesson.href = `lesson.html?id=${encodeURIComponent(example.id)}`;
  lesson.textContent = 'Read lesson';
  const compare = document.createElement('a');
  compare.href = comparisonUrl(example);
  compare.textContent = 'Compare in gallery';
  actions.append(lesson, compare);

  article.append(heading, summary, decision, actions);
  return article;
}

try {
  const manifest = await loadJson('manifest.json');
  const groups = new Map();
  for (const example of manifest) {
    const label = example.group || 'Examples';
    if (!groups.has(label)) {
      const section = document.createElement('section');
      section.className = 'lesson-group';
      const heading = document.createElement('h3');
      heading.textContent = label;
      const grid = document.createElement('div');
      grid.className = 'lesson-grid';
      section.append(heading, grid);
      groups.set(label, grid);
    }
    groups.get(label).append(lessonCard(example));
  }
  groupsRoot.append(...[...groups.values()].map((grid) => grid.parentElement));
} catch (error) {
  status.textContent = error.message || 'Could not load the lesson manifest.';
}
