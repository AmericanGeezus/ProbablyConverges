import { formatCount, formatNumber } from '../number-format.js';
import { el, icon } from './dom.js';
import { provenanceDetails } from './provenance.js';

const label = (text, input) => el('label', { class: 'field-label' }, [text, input]);

/** Parse the shared yield-stress / plastic-strain editor format. */
export function parseHardeningCurve(value, { layerAware = false } = {}) {
  const lines = String(value ?? '')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean);
  const points = lines.map((line) =>
    line
      .trim()
      .split(/\s*,\s*|\s+/)
      .filter(Boolean)
      .map(Number),
  );
  const valid =
    points.length >= 2 &&
    points.length <= 50 &&
    (!layerAware || points.length === 2) &&
    points[0].length === 2 &&
    points[0][1] === 0 &&
    points.every(
      ([stress, strain], index) =>
        points[index].length === 2 &&
        Number.isFinite(stress) &&
        Number.isFinite(strain) &&
        stress > 0 &&
        strain >= 0 &&
        (!index || (stress >= points[index - 1][0] && strain > points[index - 1][1])),
    );
  return {
    points,
    valid,
    error: valid
      ? ''
      : layerAware
        ? 'Use exactly two points, starting at zero plastic strain, with increasing strain and positive nondecreasing stress. Add a source or assumption.'
        : 'Start at zero plastic strain. Use two to fifty points with increasing strains, positive nondecreasing stress, and a source or assumption.',
  };
}

/**
 * Shared elastic/elastoplastic selector and hardening-curve editor for a single
 * part or one assembly body. The caller owns the material and response records.
 */
export function createMaterialResponseControls(edit) {
  let current = null;
  let previousCurve = null;
  let previousProvenance = null;
  let previousMaterial = null;
  let wasPlastic = false;

  const toggle = el('input', { type: 'checkbox', 'aria-label': 'Enable elastoplastic response' });
  toggle.addEventListener('change', () => {
    if (!current?.material) return;
    edit({ plasticity: toggle.checked });
  });

  const hint = el('p', { class: 'hint' });
  const provenanceHost = el('span', { class: 'material-response-prov' });
  const curve = el('textarea', {
    rows: 3,
    class: 'form-control',
    'aria-label': 'Hardening curve points',
  });
  const basis = el('input', {
    type: 'text',
    class: 'form-control',
    required: '',
    'aria-label': 'Hardening curve source or assumption',
  });
  const status = el('p', { class: 'hint', role: 'status' });
  const apply = el('button', {
    type: 'button',
    class: 'tool-btn',
    text: 'Apply hardening curve',
    onclick: () => {
      if (!current?.material) return;
      const parsed = parseHardeningCurve(curve.value, { layerAware: current.layerAware });
      if (!parsed.valid || !basis.value.trim()) {
        status.textContent = parsed.error || 'Add a source or assumption for this hardening curve.';
        return;
      }
      status.textContent = '';
      edit({
        material: {
          ...current.material,
          plasticity_model: {
            type: 'isotropic-hardening-v1',
            points: parsed.points,
            assumptions: basis.value.trim(),
            provenance: {
              kind: 'user-entered',
              source: null,
              conditions: 'Entered in material setup',
              rationale: basis.value.trim(),
            },
          },
        },
      });
    },
  });
  const curveDetails = el('details', {}, [
    el('summary', { text: 'Enter or replace hardening curve' }),
    label('Stress in MPa, equivalent plastic strain · one pair per line', curve),
    label('Source or assumption', basis),
    apply,
    status,
  ]);

  const root = el('div', { class: 'material-response' }, [
    el('div', { class: 'summary-label-wrap' }, [
      el('label', { class: 'check' }, [toggle, 'Permanent bending (yielding)']),
      el(
        'button',
        {
          type: 'button',
          class: 'help-q',
          'data-glossary': 'plasticity',
          'aria-label': 'Explain elastoplastic response in the glossary',
          title: 'Explain permanent bending (yielding)',
        },
        [icon('circle-question-mark', { size: 13 })],
      ),
      provenanceHost,
    ]),
    hint,
    curveDetails,
  ]);

  function setDraftInput(input, value) {
    if (document.activeElement === input) return;
    const next = value ?? '';
    if (input.value !== next) input.value = next;
  }

  return {
    root,
    render({
      material,
      plasticity = false,
      printBedFace = null,
      printConfiguration = null,
      layerAware = Number.isInteger(printBedFace),
    }) {
      current = { material, layerAware: layerAware === true };
      root.hidden = !material;
      if (!material) {
        previousMaterial = null;
        previousCurve = null;
        previousProvenance = null;
        wasPlastic = false;
        toggle.checked = false;
        provenanceHost.replaceChildren();
        return;
      }

      const savedCurve = material.plasticity_model;
      const curveUsable = Boolean(
        savedCurve?.provenance &&
        Array.isArray(savedCurve.points) &&
        (!current.layerAware || savedCurve.points.length === 2),
      );
      toggle.checked = plasticity === true;
      toggle.disabled = !plasticity && (!curveUsable || Boolean(printConfiguration));
      toggle.title = printConfiguration
        ? 'Walls & infill are elastic only; turn them off before enabling yielding.'
        : !curveUsable
          ? 'Enter a hardening curve with its source or assumption first.'
          : '';

      hint.textContent = printConfiguration
        ? 'Turn off walls & infill before enabling yielding.'
        : plasticity
          ? 'Models permanent bending once the material yields.'
          : curveUsable
            ? 'Elastic spring-back by default.'
            : current.layerAware
              ? 'Enter a 2-point hardening curve below to enable yielding.'
              : 'Enter a hardening curve below to enable yielding.';

      if (savedCurve?.points?.length)
        hint.textContent += ` Yields at ${formatNumber(savedCurve.points[0][0])} MPa (${formatCount(savedCurve.points.length)} pts).`;

      const materialChanged = previousMaterial?.id !== material.id;
      if (materialChanged) {
        setDraftInput(curve, savedCurve?.points?.map((point) => point.join(', ')).join('\n') ?? '');
        setDraftInput(
          basis,
          savedCurve?.provenance?.kind === 'user-entered' ? savedCurve.provenance.rationale : '',
        );
        status.textContent = '';
      } else if (previousCurve !== savedCurve) {
        setDraftInput(curve, savedCurve?.points?.map((point) => point.join(', ')).join('\n') ?? '');
        if (savedCurve?.provenance?.kind === 'user-entered')
          setDraftInput(basis, savedCurve.provenance.rationale);
      }
      previousMaterial = material;
      previousCurve = savedCurve;
      if (previousProvenance !== savedCurve?.provenance) {
        previousProvenance = savedCurve?.provenance;
        const provenance = provenanceDetails(
          savedCurve?.provenance,
          'plasticity',
          'Hardening curve basis',
        );
        provenanceHost.replaceChildren(...(provenance ? [provenance] : []));
      }
      if (plasticity && !wasPlastic) curveDetails.open = true;
      wasPlastic = plasticity === true;
    },
  };
}
