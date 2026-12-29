import { groupAssemblyParts } from './assembly.js';
import { el } from './dom.js';
import { loadDisplayUnit, loadUnitChoices } from './load-units.js';

const button = (label, click) =>
  el('button', {
    type: 'button',
    class: 'tool-btn',
    text: label,
    onclick: click,
  });
const field = (label, input) => el('label', { class: 'field-label' }, [label, input]);

function number(value, change, attrs = {}) {
  return el('input', {
    type: 'number',
    class: 'form-control',
    step: 'any',
    ...attrs,
    value,
    onchange(event) {
      if (event.target.checkValidity() && Number.isFinite(event.target.valueAsNumber))
        change(event.target.valueAsNumber);
    },
  });
}

function choice(options, value, change) {
  const select = el(
    'select',
    { class: 'form-control', onchange: (event) => change(event.target.value) },
    options.map(([id, label]) => el('option', { value: id, text: label })),
  );
  select.value = value;
  return select;
}

const quantities = [
  ['force', 'Total force'],
  ['mass', 'Total object mass'],
  ['pressure', 'Pressure'],
];
const canonicalUnits = { force: 'N', mass: 'kg', pressure: 'MPa' };

export function createAssemblySetupOptions(root, actions) {
  let previous;
  return {
    render(model, physical, task, taskState) {
      // Loads and per-body mesh sizing now live in the right-side Layer Window;
      // keep only solver-level preload notice and geometric nonlinearity in the left drawer.
      // Single-part CalculiX studies use the same geometric-nonlinearity switch.
      root.hidden = !(
        physical &&
        task === 'solver' &&
        (model?.assembly || physical.solver === 'calculix-static')
      );
      if (root.hidden) {
        previous = null;
        return;
      }
      const signature = [
        model,
        task,
        physical.large_deflection,
        physical.auto_step_growth,
        physical.max_increment,
        physical.connections,
        physical.solver,
      ];
      if (previous?.every((value, index) => value === signature[index])) return;
      previous = signature;
      const preload = (physical.connections ?? []).some(
        (pair) => pair.behavior === 'contact' && pair.parameters.fit.gap_mm < 0,
      );
      const autoStepping = physical.auto_step_growth !== false;
      const maxPct = Math.round(
        ((Number.isFinite(physical.max_increment) && physical.max_increment > 0 && physical.max_increment <= 1)
          ? physical.max_increment
          : 0.1) * 1000,
      ) / 10;
      root.replaceChildren(...[
        preload
          ? el('p', {
              class: 'hint',
              text: 'The interference fit settles in a separate preload step before the working load is applied.',
            })
          : null,
        el('div', { class: 'refine-area' }, [
          el('label', { class: 'check' }, [
            el('input', {
              type: 'checkbox',
              checked: physical.large_deflection ? '' : null,
              onchange: (event) =>
                actions.editPhysical({ large_deflection: event.target.checked }),
            }),
            'Enable large deformation (geometric nonlinearity)',
          ]),
          el('p', {
            class: 'hint',
            text: 'Calculates equilibrium on the changing shape. Point restraints still require small deformation.',
          }),
        ]),
        el('div', { class: 'refine-area' }, [
          el('label', { class: 'check' }, [
            el('input', {
              type: 'checkbox',
              checked: autoStepping ? '' : null,
              onchange: (event) => {
                const checked = event.target.checked;
                actions.editPhysical({
                  auto_step_growth: checked,
                  max_increment: checked ? null : (physical.max_increment ?? 0.1),
                });
              },
            }),
            'Automatic load-step growth',
          ]),
          el('p', {
            class: 'hint',
            text: autoStepping
              ? 'Starts at 10%, or 20% for screw preload on small-deflection elastic assemblies without interference fits. Increments grow when convergence is smooth and shrink if needed.'
              : 'Limits the size of each increment in a nonlinear solve. A linear elastic solve can still finish in one increment.',
          }),
          (physical.rigid_stops?.length ?? 0) > 0
            ? el('p', {
                class: 'hint',
                text: physical.rigid_stops.some((s) => Number(s?.parameters?.clearance_mm ?? 0) > 0)
                  ? 'Rigid stop note: some early cutbacks are normal while auto-stepping crosses the clearance gap and searches for the landing point. If early steps struggle, turn off automatic growth and try a smaller max load step.'
                  : 'Rigid stop note: some early cutbacks can happen while contact settles against the stop. If early steps struggle, turn off automatic growth and try a smaller max load step.',
              })
            : null,
          !autoStepping
            ? field(
                'Max load step · %',
                number(
                  maxPct,
                  (pct) => {
                    const clamped = Math.min(100, Math.max(1, pct));
                    actions.editPhysical({
                      auto_step_growth: false,
                      max_increment: Math.round(clamped * 1000) / 100000,
                    });
                  },
                  { min: 1, max: 100, step: 1 },
                ),
              )
            : null,
        ]),
      ].filter(Boolean));
    },
  };
}
