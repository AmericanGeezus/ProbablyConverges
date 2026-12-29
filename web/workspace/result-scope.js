import { el } from './dom.js';
import { formatFieldValue, SETUP_SUPPORTS_FIELD } from './state.js';
import { createTriangleBudgetForm } from './triangle-budget.js';

const AXES = [['X', 'YZ'], ['Y', 'XZ'], ['Z', 'XY']];
const LABELS = {
  printed: 'Printed / layer-aware bodies only',
  hotspot: 'Peak stress body + bonded neighbors',
  bodies: 'Selected bodies',
  section: 'Plane subsection',
  radius: 'Body hotspot regions',
};

export function createResultScopePanel(host, actions) {
  const button = (text, onclick) => el('button', { type: 'button', class: 'tool-btn', text, onclick });
  const number = (label, input) => el('label', { class: 'field-label' }, [label, input]);
  const title = el('h3', { class: 'lab-card-title', hidden: '' });
  const panel = el('section', { id: 'resultScope', class: 'result-scope', 'aria-labelledby': 'resultScopeHeading', hidden: '' }, [title]);
  const message = el('p', { class: 'hint' });
  const error = el('p', { class: 'hint', role: 'status' });
  const { form: budget, budgetInput, unlimited, applyBudget } = createTriangleBudgetForm(
    (amount, noLimit) => actions.setTriangleBudget(amount, noLimit), () => run,
  );
  const useFull = button('', () => actions.setTriangleBudget(run.exteriorTriangleCount));
  const printed = button(LABELS.printed, () => {
    const bodies = run.summary.assembly.instances.filter((body) => body.layer_normal);
    const count = bodies.reduce((sum, body) => sum + (run.bodyTriangleCounts[body.instance_id] ?? 0), 0);
    if (!run.unlimitedBudget && count > run.triangleBudget) actions.openResultBodyPicker(true);
    else actions.setResultScope({ kind: 'printed' });
  });
  const hotspot = button(LABELS.hotspot, () => actions.setResultScope({ kind: 'hotspot' }));
  const bodies = button('Choose bodies…', () => actions.openResultBodyPicker(false));
  const section = button('Slice by planes…', () => actions.openSectionPicker());
  const radius = button('Hotspot radius by body…', () => {
    if (!radiusInput.checkValidity()) radiusInput.value = 20;
    actions.openHotspotPicker(radiusInput.valueAsNumber);
  });
  const full = button('Complete exterior', () => actions.setResultScope(null));
  const choices = el('div', { class: 'result-scope-choices' }, [printed, hotspot, bodies, section, radius, full]);

  const planeChecks = AXES.map(([axis, plane], index) => {
    const input = el('input', { type: 'checkbox', value: index, 'aria-label': `${plane} section plane` });
    input.addEventListener('change', () => updateRegions());
    return { input, axis, index, node: el('label', { class: 'switch-item' }, [input, plane]) };
  });
  const regionPicker = el('select', { class: 'form-control' });
  regionPicker.addEventListener('change', () => previewRegion());
  const loadRegion = button('Load section', () => actions.setResultScope({ kind: 'section', planes: selectedRegion() }));
  const planesPanel = el('section', { class: 'result-scope-options', hidden: '' }, [
    el('p', { class: 'hint', text: 'Choose planes through the center of the CAD bounds. Each plane doubles the number of sections.' }),
    el('div', { class: 'result-scope-choices' }, planeChecks.map(({ node }) => node)),
    number('Keep section', regionPicker),
    el('div', { class: 'result-scope-choices' }, [loadRegion, button('Cancel', () => actions.closeResultPicker())]),
  ]);

  const radiusInput = el('input', { type: 'number', min: '0.001', step: 'any', value: 20, required: '', class: 'form-control' });
  const peaksList = el('div', { class: 'result-scope-peaks' });
  const radiusNote = el('p', { class: 'hint' });
  const regionCount = el('p', { class: 'hint', role: 'status' });
  const measure = button('Update triangle counts', () => actions.openHotspotPicker(radiusInput.valueAsNumber));
  const loadPeaks = el('button', { type: 'submit', class: 'tool-btn', text: 'Load selected regions' });
  const peaksPanel = el('form', { class: 'result-scope-options', hidden: '' }, [
    el('div', { class: 'result-scope-budget' }, [number('Radius · mm', radiusInput), measure]),
    radiusNote, peaksList, regionCount,
    el('div', { class: 'result-scope-choices' }, [loadPeaks, button('Cancel', () => actions.closeResultPicker())]),
  ]);
  peaksPanel.addEventListener('submit', (event) => {
    event.preventDefault();
    if (loadPeaks.disabled) return;
    const peaks = selectedPeaks().map(({ body, point }) => ({ body, point }));
    actions.setResultScope({ kind: 'radius', radius: radiusInput.valueAsNumber, peaks });
  });
  peaksList.addEventListener('change', () => updateLoadPeaks());
  radiusInput.addEventListener('input', () => updateLoadPeaks());

  const bodyList = el('div', { class: 'result-scope-peaks' });
  const bodyCount = el('p', { class: 'hint', role: 'status' });
  const loadBodies = button('Load selected bodies', () => actions.setResultScope({ kind: 'bodies', bodies: selectedBodies() }));
  const bodiesPanel = el('section', { class: 'result-scope-options', hidden: '' }, [
    bodyCount, bodyList,
    el('div', { class: 'result-scope-choices' }, [loadBodies, button('Cancel', () => actions.closeResultPicker())]),
  ]);
  bodyList.addEventListener('change', () => updateBodyCount());
  panel.append(message, budget, useFull, choices, error, planesPanel, peaksPanel, bodiesPanel);
  host.append(panel);
  let run, lastRun, lastBudget, lastUnlimited, lastSections, lastPeaks, lastPicker;
  let regions = [];

  function selectedRegion() {
    return regions[Number(regionPicker.value)] ?? [];
  }

  function updateRegions(notify = true) {
    const bounds = run?.sectionModel?.bounds;
    const selected = planeChecks.filter(({ input }) => input.checked && !input.disabled);
    regions = bounds && selected.length ? Array.from({ length: 2 ** selected.length }, (_, mask) =>
      selected.map(({ axis, index }, bit) => [axis, mask & (1 << bit) ? 'upper' : 'lower',
        (bounds[index] + bounds[index + 3]) / 2])) : [];
    regionPicker.replaceChildren(...regions.map((region, index) => el('option', {
      value: index, text: region.map(([axis, side]) => `${side === 'lower' ? 'Lower' : 'Upper'} ${axis}`).join(' · '),
    })));
    regionPicker.disabled = !regions.length;
    loadRegion.disabled = !regions.length || !!run?.fieldLoading;
    if (notify) previewRegion();
  }

  function previewRegion() {
    actions.previewResultSection(selectedRegion());
  }

  function selectedPeaks() {
    const ids = new Set([...peaksList.querySelectorAll('input:checked')].map((input) => Number(input.value)));
    return (run?.hotspotRegions?.peaks ?? []).filter(({ body }) => ids.has(body));
  }

  function updateLoadPeaks() {
    const current = run?.hotspotRegions?.radius === radiusInput.valueAsNumber;
    const count = selectedPeaks().reduce((total, peak) => total + peak.triangles, 0);
    measure.disabled = !!run?.fieldLoading || current || !radiusInput.checkValidity();
    loadPeaks.disabled = !!run?.fieldLoading || !current || !count || (!run.unlimitedBudget && count > run.triangleBudget);
    regionCount.textContent = current ? triangleSelection(count)
      : 'Update the triangle counts for this radius.';
  }

  function selectedBodies() {
    return [...bodyList.querySelectorAll('input:checked')].map((input) => Number(input.value));
  }

  function updateBodyCount() {
    const selected = selectedBodies();
    const count = selected.reduce((sum, id) => sum + run.bodyTriangleCounts[id], 0);
    bodyCount.textContent = triangleSelection(count);
    loadBodies.disabled = !selected.length || (!run.unlimitedBudget && count > run.triangleBudget) || !!run.fieldLoading;
  }

  function triangleSelection(count) {
    const limit = run.unlimitedBudget ? '' : ` of ${run.triangleBudget.toLocaleString()}`;
    return `${count.toLocaleString()}${limit} triangles selected`;
  }

  return {
    render(state) {
      run = state.run;
      const id = run?.receipt?.id;
      const blocked = !run?.unlimitedBudget && run?.exteriorTriangleCount > run?.triangleBudget;
      const loaded = run?.shownTriangleCount;
      const choosing = run?.resultPicker;
      panel.hidden = state.mode !== 'results' || !run?.fieldId || run.fieldId === SETUP_SUPPORTS_FIELD ||
        !Number.isInteger(run.exteriorTriangleCount) || !Number.isInteger(run.triangleBudget);
      if (panel.hidden) return false;
      if (id !== lastRun || run.triangleBudget !== lastBudget) budgetInput.value = run.triangleBudget;
      if (id !== lastRun || run.unlimitedBudget !== lastUnlimited) unlimited.checked = !!run.unlimitedBudget;
      if (lastSections !== run.sectionModel || id !== lastRun || choosing === 'section' && lastPicker !== choosing) {
        lastSections = run.sectionModel;
        planeChecks.forEach(({ input, index }) => {
          const bounds = run.sectionModel?.bounds;
          input.disabled = !bounds || !(bounds[index + 3] > bounds[index]);
          input.checked = false;
        });
        updateRegions(false);
      }
      if (run.hotspotRegions !== lastPeaks || id !== lastRun) {
        const checked = new Set(id === lastRun ? [...peaksList.querySelectorAll('input:checked')].map((input) => input.value) : []);
        lastPeaks = run.hotspotRegions;
        peaksList.replaceChildren(...(lastPeaks?.peaks ?? []).map(({ body, stress_mpa: stress, basis, triangles }) => {
          const material = run.summary.assembly?.instances.find(({ instance_id }) => instance_id === body)?.material;
          const text = body ? `Body ${body}${material ? ` · ${material}` : ''}` : 'Single body';
          return el('label', { class: 'switch-item' }, [el('input', { type: 'checkbox', value: body, checked: checked.has(String(body)) ? '' : null }),
            `${text} · ${formatFieldValue('von_mises', stress, { unit: 'MPa' })} · ${basis} · ${triangles.toLocaleString()} triangles`]);
        }));
      }
      const assembly = run.summary?.assembly?.instances ?? [];
      if (choosing === 'bodies' && (lastPicker !== choosing || id !== lastRun)) {
        bodyList.replaceChildren(...assembly.filter(({ instance_id, layer_normal }) =>
          run.bodyTriangleCounts[instance_id] && (!run.printedOnly || layer_normal)).map(({ instance_id: body, material }) => {
          const input = el('input', { type: 'checkbox', value: body });
          return el('label', { class: 'switch-item' }, [input,
            `Body ${body} · ${material} · ${run.bodyTriangleCounts[body].toLocaleString()} triangles`]);
        }));
      }
      lastRun = id;
      lastBudget = run.triangleBudget;
      lastUnlimited = run.unlimitedBudget;
      lastPicker = choosing;
      const count = run.exteriorTriangleCount.toLocaleString();
      const cap = run.maxTriangleBudget.toLocaleString();
      title.textContent = choosing === 'section' ? 'CAD section preview'
        : choosing === 'radius' ? 'Body hotspot regions'
        : choosing === 'bodies' ? (run.printedOnly ? 'Choose printed bodies' : 'Choose assembly bodies')
        : run.resultScope && loaded ? `${LABELS[run.resultScope.kind]} · ${loaded.toLocaleString()} triangles`
        : '';
      title.hidden = !title.textContent;
      message.textContent = run.unlimitedBudget ? `Unlimited budget · Full exterior has ${count} triangles.`
        : blocked ? `The full exterior needs ${count} triangles. Increase the budget up to ${cap}, use Unlimited, or choose a subsection.`
        : `Complete exterior · ${count} triangles.`;
      useFull.hidden = !blocked || !!choosing || run.exteriorTriangleCount > run.maxTriangleBudget;
      useFull.disabled = !!run.fieldLoading;
      useFull.textContent = `Use ${count} triangles`;
      error.textContent = run.error ?? (run.fieldLoading && choosing !== 'radius'
        ? (choosing === 'section' && !run.sectionModel ? 'Loading the CAD preview…' : 'Loading the selected exterior…') : '');
      error.hidden = !error.textContent;
      printed.hidden = !assembly.some((body) => body.layer_normal);
      hotspot.hidden = !assembly.length;
      bodies.hidden = !Object.values(run.bodyTriangleCounts).some(Boolean);
      radius.hidden = !run.fields.some(({ id }) => id === 'von_mises');
      full.hidden = !run.resultScope;
      full.textContent = blocked ? 'Full exterior options' : 'Complete exterior';
      choices.hidden = !!choosing;
      for (const option of [printed, hotspot, bodies, section, radius, full]) option.disabled = !!run.fieldLoading;
      planesPanel.hidden = choosing !== 'section';
      peaksPanel.hidden = choosing !== 'radius';
      bodiesPanel.hidden = choosing !== 'bodies';
      radiusNote.textContent = run.fieldLoading ? 'Preparing hotspot regions…'
        : 'Select bodies to load their exterior triangles within the chosen radius of each von Mises peak.';
      applyBudget.disabled = !!run.fieldLoading;
      unlimited.disabled = !!run.fieldLoading;
      budgetInput.disabled = unlimited.checked || !!run.fieldLoading;
      loadRegion.disabled = !regions.length || !!run.fieldLoading;
      updateLoadPeaks();
      if (choosing === 'bodies') updateBodyCount();
      return blocked && !loaded && !choosing;
    },
  };
}
