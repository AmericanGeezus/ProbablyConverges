import { measurement, pinGeometry, resolveFit } from './motion-geometry.js';
import { summarizeFasteners } from './assembly-fasteners.js';
import { el, icon } from './dom.js';
import { formatFoundationStiffnessPair, formatNumber, formatPressureMpa, formatSmallLengthMm } from '../number-format.js';
import {
  formatDimensions, formatSolverName, layerModelPreset, offsetLoadText, shortId, solverChoices,
} from './state.js';
import {
  GRAVITY_M_S2, loadDisplayAmount, loadDisplayUnit, setLoadDisplayAmount,
} from './load-units.js';
import { solverSupportsFeature } from './solver-compatibility.js';
import { analysisLabel, preloadStepLabel, setupControls } from './structural-setup.js';
import { rigidWallAxisLabel, rigidWallLabel } from './rigid-walls.js';
import { printSettingsOf } from './print-settings.js';
import {
  formatPrescribedAmount,
  PD_MODES,
  updatePrescribedDisplacement,
} from './prescribed-displacements.js';
import {
  DEFAULT_FRICTION_MU,
  previousFitValues,
  updateInterferenceFitBore,
  updateInterferenceFitFit,
} from './interference-fit.js';
import { FIT_UNITS } from './contact-fit.js';
import frictionContract from '../contracts/friction-presets.json' with { type: 'json' };

const FRICTION_PRESETS = Array.isArray(frictionContract?.presets) ? frictionContract.presets : [];

function signedNumberInput(label, value, update, { step = 'any', min = null } = {}) {
  const input = el('input', {
    type: 'number',
    step,
    class: 'form-control',
    'aria-label': label,
    value: Number.isFinite(Number(value)) ? value : '',
    ...(min !== null ? { min } : {}),
  });
  input.addEventListener('change', () => {
    const next = input.valueAsNumber;
    if (Number.isFinite(next) && (min === null || next >= min)) update(next);
    else input.value = Number.isFinite(Number(value)) ? value : '';
  });
  return input;
}

function shortAxisLabel(axis) {
  if (!Array.isArray(axis) || axis.length !== 3) return 'axis';
  const [x, y, z] = axis.map(Number);
  if (Math.abs(x - 1) < 1e-4 && Math.abs(y) < 1e-4 && Math.abs(z) < 1e-4) return '+X';
  if (Math.abs(x + 1) < 1e-4 && Math.abs(y) < 1e-4 && Math.abs(z) < 1e-4) return '−X';
  if (Math.abs(y - 1) < 1e-4 && Math.abs(x) < 1e-4 && Math.abs(z) < 1e-4) return '+Y';
  if (Math.abs(y + 1) < 1e-4 && Math.abs(x) < 1e-4 && Math.abs(z) < 1e-4) return '−Y';
  if (Math.abs(z - 1) < 1e-4 && Math.abs(x) < 1e-4 && Math.abs(y) < 1e-4) return '+Z';
  if (Math.abs(z + 1) < 1e-4 && Math.abs(x) < 1e-4 && Math.abs(y) < 1e-4) return '−Z';
  return vectorText([x, y, z]);
}

const list = (...items) => items.filter(Boolean);
const join = (...items) => list(...items).join(' · ');
const quantity = (count, noun, plural = `${noun}s`) => `${formatNumber(count, 0)} ${count === 1 ? noun : plural}`;
const row = (label, value, { unit = '', mono = false, title = null } = {}) => ({ label, unit, value, mono, title });
const groupRow = (label, meta = null) => ({ group: true, label, meta });
const noteRow = (note) => ({ note });

function vectorText(values) {
  return `(${values.map((component) => formatNumber(component)).join(', ')})`;
}

function orientationAxisLabel(axis) {
  const index = axis.findIndex((value) => value !== 0);
  return `${axis[index] > 0 ? '+' : '−'}${'XYZ'[index]}`;
}

function orientationSourceLabel(reference) {
  if (reference.kind === 'face') return `face ${reference.face_id}`;
  if (reference.kind === 'cylinder') return `bore face ${reference.face_id}`;
  if (reference.kind === 'edge') return `edge ${reference.edge_id}`;
  if (reference.kind === 'two_points') return 'two-point direction';
  return `model ${orientationAxisLabel(reference.model_axis)}`;
}

function orientationRows(physical) {
  const orientation = physical?.part_orientation;
  if (!orientation) return [row('Frame', 'Imported CAD')];
  if (!orientation.primary) {
    return [
      row('Frame', 'Imported CAD'),
      row('Origin', 'Bounds center'),
    ];
  }
  const primary = `${orientationSourceLabel(orientation.primary)} → ${orientationAxisLabel(orientation.primary.target_axis)}`;
  const secondary = orientation.secondary
    ? `${orientationSourceLabel(orientation.secondary)} → ${orientationAxisLabel(orientation.secondary.target_axis)}`
    : 'Closest';
  const origin = orientation.center_at_origin == null
    ? 'Imported bounds pivot'
    : orientation.center_at_origin
      ? 'Bounds center'
      : 'Imported position';
  return list(
    row('Primary', primary, { mono: true }),
    row('Secondary', secondary, { mono: Boolean(orientation.secondary) }),
    orientation.turn_over_180 ? row('In-plane', 'Turned 180°') : null,
    row('Origin', origin),
  );
}

export function faceEditsSummary(geometry) {
  const fw = geometry?.face_workshop;
  if (fw && typeof fw === 'object') {
    const planes = Number(fw.plane_count) || 0;
    const changed = Number(fw.changed_face_count) || 0;
    const split = Number(fw.split_face_count) || 0;
    const scoped = Number(fw.scoped_face_count) || 0;
    const affectedBodies = Array.isArray(fw.affected_bodies) ? fw.affected_bodies : [];
    const bodyLabel = affectedBodies.length
      ? affectedBodies
          .map(({ name, instance_count: count }) =>
            count > 1 ? `${name} (${quantity(count, 'instance')})` : name)
          .join(', ')
      : null;
    const scopeLabel = scoped > 0 ? quantity(scoped, 'selected face') : 'All crossed faces';
    const summary = join(
      bodyLabel,
      planes ? quantity(planes, 'cut plane') : null,
      changed && split ? `${quantity(changed, 'face')} → ${quantity(split, 'face')}` : null,
      scoped > 0 ? `scoped to ${quantity(scoped, 'face')}` : null,
    ) || 'Face workshop revision applied';
    return {
      hasEdits: true,
      badge: planes ? quantity(planes, 'cut') : 'Applied',
      summary,
      rows: [
        ['Bodies', bodyLabel],
        ['Cut planes', planes ? quantity(planes, 'plane') : null],
        ['Faces split', changed && split ? `${changed} → ${split} faces` : null],
        ['Scope', scopeLabel],
      ].filter(([, value]) => value),
    };
  }
  if (geometry?.workshop_source_model_id) {
    return {
      hasEdits: true,
      badge: 'Applied',
      summary: 'Face workshop revision applied',
      rows: [['Revision', 'Face workshop cut applied']],
    };
  }
  if (Number.isInteger(geometry?.subdivision_face)) {
    return {
      hasEdits: true,
      badge: 'Subdivided',
      summary: `Subdivided face ${geometry.subdivision_face}`,
      rows: [['Subdivided face', `Face ${geometry.subdivision_face}`]],
    };
  }
  return {
    hasEdits: false,
    badge: 'Optional',
    summary: 'No face edits',
    rows: [],
  };
}

function grouped(records, describe, project) {
  const groups = new Map();
  for (const record of records) {
    const configuration = describe(record);
    const key = JSON.stringify(configuration);
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { configuration, count: 1 });
  }
  return [...groups.values()].map(({ configuration, count }, index) => project(configuration, count, index));
}

export function connectionLines(connections) {
  return grouped(connections, ({ behavior, parameters, fasteners }) => behavior === 'bonded'
    ? [behavior, parameters.position_tolerance_mm ?? 0.05, '']
    : [behavior, parameters.friction?.mu ?? 0, parameters.fit?.gap_mm ?? null, summarizeFasteners(fasteners)],
  ([behavior, value, gap, fastenerSummary], count) => {
    if (behavior === 'bonded')
      return join(quantity(count, 'bonded pair'), `${formatSmallLengthMm(value)} tie tolerance`);
    const friction = value ? `μ = ${formatNumber(value)}` : 'frictionless';
    const fit = gap === null ? 'CAD fit'
      : gap < 0 ? `${formatSmallLengthMm(-gap)} interference`
      : gap > 0 ? `${formatSmallLengthMm(gap)} clearance` : '0 mm gap';
    return join(quantity(count, 'push-only contact'), friction, fit, fastenerSummary || null);
  });
}

function connectionRows(connections) {
  return grouped(connections, ({ behavior, parameters, fasteners }) => behavior === 'bonded'
    ? [behavior, parameters.position_tolerance_mm ?? 0.05, '']
    : [behavior, parameters.friction?.mu ?? 0, parameters.fit?.gap_mm ?? null, summarizeFasteners(fasteners)],
  ([behavior, value, gap, fastenerSummary], count) => {
    if (behavior === 'bonded') {
      return [
        groupRow('Bonded', quantity(count, 'pair')),
        row('Tie tolerance', formatSmallLengthMm(value), { mono: true }),
      ];
    }
    const friction = value ? `μ = ${formatNumber(value)}` : 'Frictionless';
    const fit = gap === null ? 'CAD fit'
      : gap < 0 ? `${formatSmallLengthMm(-gap)} interference`
      : gap > 0 ? `${formatSmallLengthMm(gap)} clearance` : '0 mm gap';
    return [
      groupRow('Push-only contact', quantity(count, 'pair')),
      row('Friction', friction, { mono: Boolean(value) }),
      row('Fit', fit, { mono: gap !== null }),
      ...(fastenerSummary ? [row('Fasteners', fastenerSummary)] : []),
    ];
  }).flat();
}

/**
 * Assembly body that the screw mount holds against its backing surface,
 * resolved from the backing face owners. No body name is guessed without a
 * loaded assembly model.
 * @param {{ backing_faces?: number[] }|null|undefined} mount
 * @param {Object|null|undefined} model
 * @returns {{ name: string|null, instanceId: number|null }}
 */
function screwMountBackingBody(mount, model) {
  if (!mount || !model?.assembly) return { name: null, instanceId: null };
  const faceMap = new Map((model.faces ?? []).map((face) => [face.id, face]));
  const bodyNames = new Map((model.assembly.instances ?? []).map((inst) => [inst.id, inst.name || `Body ${inst.id}`]));
  const instanceIds = [...new Set((mount.backing_faces ?? [])
    .map((id) => faceMap.get(id)?.instance_id)
    .filter((id) => id != null))];
  const instanceId = instanceIds[0] ?? null;
  return {
    instanceId,
    name: instanceId != null ? (bodyNames.get(instanceId) ?? `Body ${instanceId}`) : null,
  };
}

function screwMountFamilyLabel(mount) {
  const family = (mount?.screws ?? []).find((screw) => screw?.family)?.family;
  if (family === 'inch') return 'Inch';
  if (family === 'metric') return 'Metric';
  return null;
}

function printConfigKey(config) {
  const s = printSettingsOf(config);
  if (!s) return null;
  return [
    s.pattern === 'grid' ? 'Grid' : 'Gyroid',
    s.infill_percent,
    s.wall_count,
    Boolean(s.near_wall_correction),
    s.cavity === 'empty',
  ];
}

function materialConfiguration({ material, print_bed_face, print_configuration, layer_orientation, plasticity }, selfWeight) {
  const properties = Number.isInteger(print_bed_face)
    ? layer_orientation?.properties ?? layerModelPreset(material)?.properties
    : null;
  const density = selfWeight ? material.density_kg_m3 : null;
  const curve = plasticity ? material.plasticity_model?.points ?? [] : null;
  return [
    material.name, properties ? null : [material.young_mpa, material.poisson],
    properties ? Object.entries(properties).sort() : null, density, curve,
    Number.isInteger(print_bed_face) ? printConfigKey(print_configuration) : null,
  ];
}

function materialGroupRows([name, elastic, directional, density, curve, printConfig], count) {
  const layer = directional ? Object.fromEntries(directional) : null;
  return list(
    groupRow(name, count ? quantity(count, 'body', 'bodies') : null),
    row('Model', layer ? 'Layer-aware' : 'Isotropic'),
    layer
      ? row('E (in-plane / Z)', `${formatNumber(layer.e_in_plane_mpa)} / ${formatNumber(layer.e_through_mpa)}`, { unit: 'MPa', mono: true })
      : row('E', formatNumber(elastic[0]), { unit: 'MPa', mono: true }),
    !layer ? row('ν', formatNumber(elastic[1]), { mono: true }) : null,
    density ? row('Density', formatNumber(density), { unit: 'kg/m³', mono: true }) : null,
    curve ? row('Response', 'Elastoplastic') : null,
    curve?.length ? row('Yield start', formatNumber(curve[0][0]), { unit: 'MPa', mono: true }) : null,
    printConfig ? row('Infill', `${printConfig[0]} ${printConfig[1]}%`, { mono: true }) : null,
    printConfig ? row('Walls', formatNumber(printConfig[2], 0), { mono: true }) : null,
    printConfig?.[3] ? row('Near-wall', 'Wall-support trial') : null,
    printConfig?.[4] ? row('Cavity', 'Empty') : null,
  );
}

/**
 * Rows for one applied-load entry in the setup ledger. Exported as the test
 * seam for the ledger's total-amount semantics.
 */
export function loadEntryRows(load, count, index, showHeader, studyUp, editAmount) {
  const unit = loadDisplayUnit({ load_kind: load.load_kind, load_unit: load.load_unit });
  const multiplier = Number.isFinite(load.multiplier) ? load.multiplier : 1;
  const total = load.amount * multiplier;
  const display = loadDisplayAmount({ ...load, load_kind: load.load_kind, load_unit: load.load_unit }) * multiplier;
  let amountLabel = 'Force';
  let equivalent = unit.symbol === 'N' ? '' : `(≈ ${formatNumber(total)} N)`;
  let basis = null;
  if (load.load_kind === 'mass') {
    amountLabel = 'Amount';
    equivalent = `(≈ ${formatNumber(total * GRAVITY_M_S2)} N)`;
    basis = 'Weight-equivalent';
  } else if (load.load_kind === 'pressure') {
    amountLabel = 'Pressure';
    equivalent = unit.symbol === 'MPa' ? '' : `(≈ ${formatPressureMpa(total)})`;
  } else if (load.load_kind === 'torque') {
    amountLabel = 'Torque';
    equivalent = unit.id === 'torque_nm' ? `(≈ ${formatNumber(total)} N·mm)` : '';
  }

  const down = studyUp.map((axis) => -axis);
  const isDown = load.load_kind !== 'torque'
    && load.direction.every((component, axis) => Math.abs(component - down[axis]) < 1e-9);
  const vec = vectorText(load.direction);
  const offset = offsetLoadText(load);
  const headerLabel = load.isPrimary
    ? 'Load 1'
    : count > 1
      ? `${count} loads (each)`
      : `Load ${index + 1}`;

  const amountRow = row(amountLabel, [formatNumber(display), equivalent].filter(Boolean).join(' '), { unit: unit.symbol, mono: true });
  if (editAmount) {
    const value = loadDisplayAmount(load);
    const input = numberInput(`Load ${index + 1} amount · ${unit.symbol}`, value, editAmount);
    input.classList.add('ledger-load-amount');
    const totalText = multiplier === 1 ? equivalent : [`= ${formatNumber(display)} ${unit.symbol}`, equivalent].filter(Boolean).join(' ');
    amountRow.content = [input, totalText ? el('small', { class: 'ledger-load-equivalent', text: totalText }) : null];
  }
  return list(
    showHeader ? groupRow(headerLabel, quantity(load.faceCount, 'face')) : null,
    amountRow,
    basis ? row('Basis', basis) : null,
    !showHeader ? row('Applied to', quantity(load.faceCount, 'face'), { mono: true }) : null,
    load.multiplier !== 1 ? row('Multiplier', `×${formatNumber(load.multiplier)}`, { mono: true }) : null,
    load.load_kind === 'torque'
      ? row('Axis', vec, { mono: true })
      : isDown
        ? row('Direction', '↓ study down')
        : row('Direction', vec, { mono: true }),
    isDown ? row('Vector', vec, { mono: true }) : null,
    offset ? row('Offset arm', offset, { mono: true }) : null,
    load.offset_load?.bearing
      ? row('Bearing', load.offset_load.bearing.tail ? 'Shaft + end contact' : 'Shaft contact')
      : null,
  );
}

function loadRows(physical, editPhysical, model) {
  const hasExtra = Boolean(physical.additional_loads?.length);
  const primary = physical.load_faces.length ? { ...physical, isPrimary: hasExtra } : null;
  const loads = (physical.additional_loads ?? []).map((load, index) => ({
    ...load,
    index: index + 1,
    load_kind: load.kind,
    load_unit: load.unit,
    load_faces: load.faces,
    isPrimary: false,
  })).filter(load => load.faces.length);
  const activeLoads = list(primary, ...loads);
  const groupedLoads = editPhysical ? activeLoads.map(load => ({
    configuration: { ...load, faceCount: load.load_faces.length }, count: 1,
  })) : grouped(
    activeLoads,
    ({ load_kind, load_unit, amount, multiplier, direction, load_faces, offset_load, isPrimary }) => ({
      load_kind, load_unit, amount, multiplier, direction, faceCount: load_faces.length, offset_load, isPrimary,
    }),
    (configuration, count) => ({ configuration, count }),
  );
  const showHeaders = editPhysical ? hasExtra
    : groupedLoads.length > 1 || (groupedLoads[0]?.count ?? 0) > 1 || Boolean(groupedLoads[0]?.configuration.isPrimary);
  const rows = groupedLoads.flatMap(({ configuration, count }, index) => {
    function updateAmount(amount) {
      editPhysical(current => {
        if (!configuration.index) return setLoadDisplayAmount(current, amount);
        const additional_loads = current.additional_loads.map(load =>
          load.id === configuration.id ? setLoadDisplayAmount(load, amount) : load);
        return { ...current, additional_loads };
      });
    }
    return loadEntryRows(configuration, count, configuration.index ?? index, showHeaders,
      physical.study_up, editPhysical ? updateAmount : null);
  });
  if (physical.self_weight) {
    const down = physical.study_up.map((axis) => -axis);
    if (showHeaders) {
      rows.push(
        groupRow('Self-weight'),
        row('Direction', '↓ study down'),
        row('Vector', vectorText(down), { mono: true }),
      );
    } else {
      rows.push(row('Self-weight', `↓ study down ${vectorText(down)}`, { mono: true }));
    }
  }

  for (const item of physical.prescribed_displacements ?? []) {
    const enabled = item?.enabled !== false;
    const spec = PD_MODES[item.mode] ?? PD_MODES.linear;
    const label = `${item.name || item.id} · ${spec.label}`;
    const meta = enabled ? quantity(item.faces?.length ?? 0, 'face') : 'Disabled';
    rows.push(groupRow(label, meta));
    const amountRow = row('Travel', formatPrescribedAmount(item), { unit: item.unit, mono: true });
    if (editPhysical) {
      const input = signedNumberInput(
        `${item.name || item.id} travel (${item.unit})`,
        item.entered_amount,
        (next) => editPhysical((current) => ({
          ...current,
          prescribed_displacements: updatePrescribedDisplacement(
            current.prescribed_displacements ?? [],
            item.id,
            { entered_amount: next },
          ),
        })),
      );
      input.classList.add('ledger-load-amount');
      amountRow.content = [input, el('small', { class: 'ledger-load-equivalent', text: item.unit })];
    }
    rows.push(amountRow);
    const axisInfo = spec.needsDirection
      ? shortAxisLabel(item.direction)
      : spec.needsAxis
        ? `axis ${shortAxisLabel(item.axis_direction)}`
        : 'local normal';
    rows.push(row('Coupling', `${item.coupling === 'rigid' ? 'Rigid' : 'Local'} · ${axisInfo}`));
  }

  for (const fit of physical.interference_fits ?? []) {
    const enabled = fit?.enabled !== false;
    const meta = enabled ? quantity(fit.faces?.length ?? 0, 'face') : 'Disabled';
    rows.push(groupRow('Interference fit', meta));
    const fitSpec = fit.fit ?? null;
    const pin = pinGeometry(model, fit, physical.part_orientation);
    const { diameter: pinMm, bore: boreMm, start, end, full, issue } = resolveFit(fit, pin);

    if (fitSpec) {
      const gapMm = Number(fitSpec.gap_mm);
      const kindText = gapMm < -1e-9 ? 'interference' : gapMm > 1e-9 ? 'clearance' : 'nominal';
      const fitRow = row('Fit', `${formatNumber(fitSpec.entered_value)} ${fitSpec.unit} ${fitSpec.convention} (${kindText})`, { mono: true });
      if (editPhysical) {
        const input = signedNumberInput(
          `Interference fit (${fitSpec.unit} ${fitSpec.convention})`,
          fitSpec.entered_value,
          (next) => editPhysical((current) => ({
            ...current,
            interference_fits: (current.interference_fits ?? []).map((entry) =>
              entry.id === fit.id ? updateInterferenceFitFit(entry, next, fitSpec.unit, fitSpec.convention) : entry),
          })),
          { step: '0.01' },
        );
        input.classList.add('ledger-load-amount');
        fitRow.content = [input, el('small', { class: 'ledger-load-equivalent', text: `${fitSpec.unit} ${fitSpec.convention} · ${kindText}` })];
      }
      rows.push(fitRow);
    } else if (boreMm !== null) {
      const boreUnit = fit.bore_unit ?? 'mm';
      const mmPerUnit = Number(FIT_UNITS[boreUnit]?.mm_per_unit) || 1;
      const boreRow = row('Mating bore Ø', formatNumber(boreMm / mmPerUnit), { unit: boreUnit, mono: true });
      if (editPhysical) {
        const input = signedNumberInput(
          `Mating bore diameter (${boreUnit})`,
          Number((boreMm / mmPerUnit).toFixed(4)),
          (next) => {
            if (next <= 0) return;
            editPhysical((current) => ({
              ...current,
              interference_fits: (current.interference_fits ?? []).map((entry) =>
                entry.id === fit.id ? updateInterferenceFitBore(entry, next, boreUnit) : entry),
            }));
          },
          { step: '0.01', min: 0.001 },
        );
        input.classList.add('ledger-load-amount');
        boreRow.content = [input, el('small', { class: 'ledger-load-equivalent', text: boreUnit })];
      }
      rows.push(boreRow);
    }
    if (boreMm !== null) {
      rows.push(row('Virtual bore', `Ø${measurement(boreMm)} mm${pinMm != null ? ` (pin Ø${measurement(pinMm)} mm)` : ''}`, { mono: true }));
    }
    const axLabel = shortAxisLabel(fit.axis_direction);
    if (issue) rows.push(row('Check fit', issue));
    else if (start == null || end == null) rows.push(row('Engagement',
      `${start == null ? 'Start of pin' : measurement(start) + ' mm'} → ${end == null ? 'end of pin' : measurement(end) + ' mm'} (${axLabel})`));
    else rows.push(row('Engagement', `${measurement(start)} → ${measurement(end)} mm (${axLabel})${full ? ' · Full' : ''}`, { mono: true }));
    const negAx = Array.isArray(fit.axis_direction) ? shortAxisLabel(fit.axis_direction.map((v) => -Number(v))) : '−axis';
    rows.push(row('Insertion', fit.insertion_direction === 'negative' ? `Push in ${negAx}` : `Push in ${axLabel}`));
    const muVal = Number.isFinite(Number(fit.friction_mu)) ? Number(fit.friction_mu) : DEFAULT_FRICTION_MU;
    const musVal = Number.isFinite(Number(fit.static_friction_mu)) && fit.static_friction_mu !== null
      ? Number(fit.static_friction_mu)
      : muVal;
    const presetObj = fit.friction_preset_id ? FRICTION_PRESETS.find((p) => p.id === fit.friction_preset_id) : null;
    const muRow = row('Sliding μ', formatNumber(muVal), { mono: true });
    if (editPhysical) {
      const input = signedNumberInput(
        'Kinetic friction coefficient μ',
        muVal,
        (next) => editPhysical((current) => ({
          ...current,
          interference_fits: (current.interference_fits ?? []).map((entry) =>
            entry.id === fit.id
              ? {
                  ...entry,
                  friction_mu: next,
                  friction_preset_id: null,
                  friction_label: null,
                }
              : entry),
        })),
        { step: '0.01', min: 0 },
      );
      input.classList.add('ledger-load-amount');
      muRow.content = [input, presetObj ? el('small', { class: 'ledger-load-equivalent', text: presetObj.label }) : null];
    }
    rows.push(muRow);
    const musRow = row('Breakaway μₛ', formatNumber(musVal), { mono: true });
    if (editPhysical) {
      const input = signedNumberInput(
        'Static friction coefficient μs',
        musVal,
        (next) => editPhysical((current) => ({
          ...current,
          interference_fits: (current.interference_fits ?? []).map((entry) =>
            entry.id === fit.id ? { ...entry, static_friction_mu: next } : entry),
        })),
        { step: '0.01', min: 0 },
      );
      input.classList.add('ledger-load-amount');
      musRow.content = [input, fit.static_friction_mu == null ? el('small', { class: 'ledger-load-equivalent', text: 'Linked' }) : null];
    }
    rows.push(musRow);
    rows.push(row('Bore model', 'Rigid cylindrical bore'));
  }
  return rows;
}

function ledgerSections(physical, model, geometryName, capabilities, bodyCount, geometry = null, editPhysical = null) {
  const { connections = [], assembly_assignments = {}, layer_orientation: layer, mesh_refinement: refinement } = physical;
  const instances = model?.assembly?.instances;
  const assembly = Boolean(instances || bodyCount || Object.keys(assembly_assignments).length || connections.length);
  const assignments = instances
    ? instances.map(({ id }) => assembly_assignments[id]).filter(Boolean)
    : Object.values(assembly_assignments);
  const assigned = assignments.filter(({ material }) => material);
  const savedBeds = assignments.filter(({ print_bed_face }) => Number.isInteger(print_bed_face));
  const activeBeds = savedBeds.filter(({ material }) => layerModelPreset(material)).length;
  const showPrint = assembly
    ? savedBeds.length || assigned.some(({ material }) => layerModelPreset(material))
    : layer || layerModelPreset(physical.material);

  const supports = list(
    physical.fixed_faces.length ? row('Fixed', quantity(physical.fixed_faces.length, 'face'), { mono: true }) : null,
    physical.pinned_hole_faces.length ? row('Pinned hole', quantity(physical.pinned_hole_faces.length, 'hole face'), { mono: true }) : null,
    physical.sliding_plane_faces.length ? row('Sliding plane', quantity(physical.sliding_plane_faces.length, 'face'), { mono: true }) : null,
    ...(physical.screw_mount ? (() => {
      const mount = physical.screw_mount;
      const screws = mount.screws ?? [];
      const boreCount = screws.reduce((count, screw) => count + (screw.bore_faces?.length ?? 0), 0);
      const seatCount = screws.reduce((count, screw) => count + (screw.seat_faces?.length ?? 0), 0);
      const body = assembly ? screwMountBackingBody(mount, model) : null;
      const totalForce = screws.length && screws.every((s) => s.force_n > 0)
        ? screws.reduce((sum, s) => sum + s.force_n, 0)
        : null;
      const forceRows = screws.length > 3
        ? [row(
            `Screws (${screws.length})`,
            totalForce != null ? `${formatNumber(totalForce)} total` : 'Enter screw clamp forces',
            totalForce != null ? { unit: 'N', mono: true } : {},
          )]
        : screws.map((screw, index) => row(
            screws.length > 1 ? `Screw ${index + 1} · Clamp force` : 'Clamp force',
            screw.force_n ? formatNumber(screw.force_n) : 'Choose clamp force',
            screw.force_n ? { unit: 'N', mono: true } : {},
          ));
      return [
        groupRow('Screw mount', screwMountFamilyLabel(mount)),
        ...(body?.name ? [row('Clamped body', body.name)] : []),
        ...forceRows,
        mount.friction != null
          ? row('Surface friction', formatNumber(mount.friction), { mono: true })
          : null,
        row(
          'Faces',
          `Backing ${mount.backing_faces?.length ?? 0} · Screw hole ${boreCount} · Head seat ${seatCount}`,
          { mono: true },
        ),
      ];
    })() : []),
    ...(physical.elastic_supports ?? []).flatMap((support) => {
      const p = support.parameters;
      const label = p.preset_id === 'human-grip-hard' ? 'Human Grip (Hard)' : p.preset_id === 'human-grip-tender' ? 'Human Grip (Tender)' : 'Compliant support';
      const stiffness = formatFoundationStiffnessPair(p.normal_stiffness_n_mm3, p.tangential_stiffness_n_mm3);
      return [
        groupRow(label, quantity(support.faces.length, 'face')),
        row('Stiffness (N / T)', stiffness.value, { unit: stiffness.unit, mono: true }),
      ];
    }),
    ...(physical.rigid_stops ?? []).flatMap((stop) => {
      const p = stop.parameters ?? {};
      const axis = rigidWallAxisLabel(p.normal);
      const clearance = Number(p.clearance_mm ?? 0);
      return [
        groupRow(rigidWallLabel(stop), quantity(stop.faces?.length ?? 0, 'face')),
        row('Free side', axis, { mono: true }),
        row('Position', vectorText(p.origin_mm ?? [0, 0, 0]), { unit: 'mm', mono: true }),
        row('Initial clearance', formatNumber(clearance), { unit: 'mm', mono: true }),
      ];
    }),
    ...grouped(physical.point_restraints ?? [], ({ axes }) => axes.join(' + '),
      (axes, count) => row(`Point (${axes})`, quantity(count, 'restraint'), { mono: true })),
  );

  const bodyMeshRows = grouped(Object.values(physical.instance_target_mm ?? {}), (size) => size,
    (size, count) => row('Body target', `${formatNumber(size, 2)} (${quantity(count, 'body', 'bodies')})`, { unit: 'mm', mono: true }));

  const materialRows = assembly
    ? grouped(assigned, (assignment) => materialConfiguration(assignment, physical.self_weight), materialGroupRows).flat()
    : physical.material
      ? materialGroupRows(materialConfiguration({
          material: physical.material, print_bed_face: layer?.face, print_configuration: layer?.print_configuration, layer_orientation: layer, plasticity: physical.plasticity,
        }, physical.self_weight), 0)
      : [];

  const hasFaceSelections = Boolean(
    supports.length
    || physical.load_faces?.length
    || physical.additional_loads?.some(({ faces }) => faces?.length)
    || physical.offset_load?.bore_faces?.length
    || Number.isInteger(layer?.face)
    || savedBeds.length
    || (physical.connections?.length)
    || refinement?.faces?.length,
  );
  const faceEdits = faceEditsSummary(geometry);
  const faceEditRows = faceEdits.rows.length
    ? faceEdits.rows.map(([label, value]) => row(label, value, { mono: !['Scope', 'Revision', 'Bodies'].includes(label) }))
    : [row('Status', faceEdits.summary)];

  const dims = formatDimensions(model?.bounds);
  const dimsText = dims ? dims.replace(/\s*mm$/, '') : null;
  const geomLabel = geometryName ?? model?.name;
  const totalBodies = instances?.length ?? bodyCount ?? assignments.length;

  const activeIF = (physical.interference_fits ?? []).some((item) => item?.enabled !== false && item?.faces?.length);
  const activePD = (physical.prescribed_displacements ?? []).some((item) => item?.enabled !== false && item?.faces?.length);
  const supportsOptional = !supports.length && (activeIF || activePD);
  const supportsOptionalNote = activeIF
    ? 'Not required for virtual-bore interference fit'
    : 'Not required for prescribed displacement';
  const hasAnyLoadOrMotion = Boolean(
    physical.load_faces.length
    || physical.additional_loads?.some(({ faces }) => faces.length)
    || physical.prescribed_displacements?.length
    || physical.interference_fits?.length,
  );

  return [
    {
      kind: 'geometry-group',
      title: 'Geometry',
      rows: list(
        geomLabel ? row('File', geomLabel, { title: geomLabel }) : null,
        dimsText ? row('Bounds', dimsText, { unit: 'mm', mono: true }) : null,
        assembly && totalBodies ? row('Bodies', formatNumber(totalBodies, 0), { mono: true }) : null,
      ),
      children: [
        {
          kind: 'geometry',
          title: 'Orientation',
          clear: 'Clear part orientation',
          selected: physical.part_orientation,
          rows: orientationRows(physical),
        },
        {
          kind: 'face-edits',
          title: 'Face edits',
          rows: faceEditRows,
          caution: hasFaceSelections
            ? 'Changing faces saves a new STEP revision — supports, loads, or other selections on changed faces will need to be redone.'
            : null,
        },
      ],
    },
    {
      kind: 'material',
      title: 'Materials',
      clear: 'Clear materials',
      selected: assembly ? assigned.length : physical.material,
      rows: materialRows,
    },
    ...(showPrint ? [{
      kind: 'print',
      title: assembly ? 'Print-bed faces' : 'Print-bed face',
      clear: assembly ? 'Clear print-bed faces' : 'Clear print-bed face',
      selected: assembly ? savedBeds.length : Boolean(layer),
      rows: assembly
        ? list(activeBeds ? row('Layer-aware', quantity(activeBeds, 'body', 'bodies'), { mono: true }) : null)
        : list(
            Number.isInteger(layer?.face) ? row('Bed face', `Face ${layer.face}`, { mono: true }) : null,
            Number.isInteger(layer?.face) ? row('Model', 'Layer-aware') : null,
          ),
    }] : []),
    ...(assembly ? [{
      kind: 'connections',
      title: 'Connections',
      clear: connections.some(({ behavior }) => behavior === 'contact') ? 'Clear connections' : 'Clear bonded connections',
      selected: connections.length,
      rows: connectionRows(connections),
    }] : []),
    {
      kind: 'supports',
      title: 'Supports',
      clear: 'Clear supports',
      selected: supports.length,
      disabled: supportsOptional,
      disabledReason: supportsOptional ? supportsOptionalNote : null,
      rows: supportsOptional ? [noteRow(supportsOptionalNote)] : supports,
    },
    {
      kind: 'loads',
      title: 'Loads',
      clear: 'Clear loads',
      selected: hasAnyLoadOrMotion,
      rows: loadRows(physical, editPhysical, model),
    },
    {
      kind: 'solver',
      title: 'Mesh & solver',
      clear: bodyMeshRows.length ? 'Clear mesh refinements and overrides' : 'Clear refinement faces',
      selected: refinement || bodyMeshRows.length,
      rows: list(
        row('Solver', capabilities?.find(({ id }) => id === physical.solver)?.name ?? formatSolverName(physical.solver)),
        row('Analysis', analysisLabel(physical)),
        physical.solver === 'calculix-static' && physical.auto_step_growth === false
          ? row('Load stepping', `≤ ${formatNumber((physical.max_increment ?? 0.1) * 100, 1)}% max`, { mono: true })
          : null,
        (() => {
          const steps = preloadStepLabel(physical);
          return steps ? row('Steps', steps) : null;
        })(),
        refinement?.faces.length
          ? row('Local mesh', `${formatNumber(refinement.size_mm, 2)} (${quantity(refinement.faces.length, 'face')})`, { unit: 'mm', mono: true })
          : null,
        refinement?.faces.length
          ? row('Local reach', formatNumber(refinement.distance_mm, 2), { unit: 'mm', mono: true })
          : null,
        ...bodyMeshRows,
        physical.threads ? row('Worker threads', formatNumber(physical.threads, 0), { mono: true }) : null,
        physical.solver === 'skfem-static' && physical.dof_limit
          ? row('Movement-value limit', physical.dof_limit.toLocaleString(), { mono: true })
          : null,
      ),
    },
  ];
}

function metricTable(rows) {
  if (!rows?.length) return null;
  const tbody = el('tbody', {}, rows.map((entry) => {
    if (entry.group) {
      return el('tr', { class: 'ledger-group-row' }, [
        el('td', { colspan: '2' }, [
          el('div', { class: 'ledger-group-head' }, [
            el('span', { text: entry.label }),
            entry.meta ? el('span', { class: 'ledger-group-meta', text: entry.meta }) : null,
          ]),
        ]),
      ]);
    }
    if (entry.note) {
      return el('tr', { class: 'ledger-note-row' }, [
        el('td', { colspan: '2', text: entry.note }),
      ]);
    }
    return el('tr', { class: 'ledger-metric-row' }, [
      el('td', {}, [
        el('div', { class: 'ledger-metric-name' }, [
          entry.label,
          entry.unit ? el('span', { class: 'ledger-metric-unit', text: ` · ${entry.unit}` }) : null,
        ]),
      ]),
      el('td', {
        class: `ledger-metric-val${entry.mono ? ' mono' : ''}`,
        title: entry.title || null,
      }, entry.content ?? [entry.value]),
    ]);
  }));
  return el('table', { class: 'ledger-table ledger-values' }, [tbody]);
}

function submittedSections(physical, model, geometryName, capabilities, bodyCount, geometry = null) {
  return ledgerSections(physical, model, geometryName, capabilities, bodyCount, geometry).flatMap(({ kind, title, rows, children }) => {
    if (children?.length) {
      const childNodes = children
        .filter((child) => child.rows?.length)
        .map((child) => el('div', { class: 'ledger-child' }, [
          el('h4', { text: child.title }),
          metricTable(child.rows),
        ]));
      return (rows.length || childNodes.length)
        ? [el('section', { class: 'ledger-section', 'data-section-kind': kind }, [el('h3', { text: title }), metricTable(rows), ...childNodes])]
        : [];
    }
    const values = list(
      kind === 'solver' && physical.mesh_mm ? row('Global target', formatNumber(physical.mesh_mm, 2), { unit: 'mm', mono: true }) : null,
      ...rows,
    );
    return values.length
      ? [el('section', { class: 'ledger-section', 'data-section-kind': kind }, [el('h3', { text: title }), metricTable(values)])]
      : [];
  });
}

export function createResultSetupLedger(root) {
  let previous;
  return function render({ run, geometry, model, study, workspace }) {
    const receipt = run?.receipt;
    if (!receipt?.physical) return;
    const studySummary = workspace.studies.find(({ id }) => id === study?.id);
    const savedGeometry = studySummary?.geometries.find(({ id }) => id === receipt.geometry_id);
    const matchingModel = geometry?.model_id === receipt.model_id ? model : null;
    const geometryName = savedGeometry?.name ?? receipt.physical.model_name ?? matchingModel?.name;
    const bodyCount = run.summary?.assembly?.instances?.length;
    const signature = [receipt, geometryName, matchingModel, bodyCount, savedGeometry?.face_workshop, savedGeometry?.subdivision_face];
    if (previous?.every((value, index) => value === signature[index])) return;
    const changedRun = previous?.[0].id !== receipt.id;
    previous = signature;
    root.replaceChildren(
      el('div', { class: 'result-setup-identity' }, [
        el('strong', { text: receipt.name || 'Run' }),
        el('p', { text: join(shortId(receipt.id), receipt.draft_version === null ? null : `Submitted draft version ${receipt.draft_version}`) }),
      ]),
      ...submittedSections(receipt.physical, matchingModel, geometryName, null, bodyCount, savedGeometry),
    );
    if (changedRun) root.scrollTop = 0;
  };
}

function numberInput(label, value, update) {
  const input = el('input', { type: 'number', step: 'any', class: 'form-control', 'aria-label': label, value });
  input.addEventListener('change', () => {
    if (input.valueAsNumber > 0) update(input.valueAsNumber);
    else input.value = value;
  });
  return input;
}

function numberEdit(label, value, update) {
  return el('label', { class: 'field-label ledger-inline' }, [label, numberInput(label, value, update)]);
}

/**
 * Solver choices shown by the setup ledger. On assemblies, keep every adapter
 * the shared compatibility contract marks as supporting assemblies (including
 * unavailable ones) plus any explicitly selected solver.
 * @param {Object} physical
 * @param {Array|Object} capabilities
 * @param {boolean} [assembly]
 */
export function ledgerSolverChoices(physical, capabilities = [], assembly = false) {
  return solverChoices(physical, capabilities ?? []).filter(
    (choice) => !assembly
      || solverSupportsFeature(choice.value, 'assembly', capabilities)
      || choice.value === physical?.solver,
  );
}

function previousCuts(info) {
  const groups = info?.body_edits?.length ? info.body_edits : [info];
  const rows = [];
  for (const group of groups) {
    const body = group?.assembly_target?.reference_instance_id;
    for (const [index, op] of (group?.operations ?? []).entries()) {
      const ids = [...new Set([...(op.faces ?? []), ...(op.targets ?? []).map(t => t.source_face_id)].filter(Number.isInteger))];
      const scope = ids.length ? ids.map(id => '#' + id).join(', ')
        : op.targets?.length ? 'Selected faces (IDs unavailable)' : 'All crossed faces';
      const r = op.recipe;
      let cut = op.label;
      if (r?.plane && Number.isFinite(r.coord)) {
        const axis = { YZ: 'X', XZ: 'Y', XY: 'Z' }[r.plane];
        cut = `${r.plane} cut · ${axis} ${formatNumber(r.coord)} mm${r.mirrored ? ' · mirrored' : ''}`;
      }
      if (!cut) cut = (op.planes ?? []).map(p =>
        `STEP origin (${p.origin.map(v => formatNumber(v)).join(', ')}) mm · normal (${p.normal.map(v => formatNumber(v)).join(', ')})`).join(' / ');
      rows.push(el('p', {
        text: `${body ? 'Body #' + body + ' · ' : ''}${index + 1}. ${cut} · ${scope}`,
        title: Number.isFinite(r?.coord) ? `Saved position · ${r.coord} mm` : null,
      }));
    }
  }
  return el('details', { class: 'previous-cuts', 'data-section-kind': 'geometry' }, [
    el('summary', { text: 'Previous face cuts' }),
    el('p', { class: 'hint', text: rows.length
      ? 'Original face IDs and cut settings. Check alignment and reselect faces on the new geometry.'
      : 'The saved cut settings are unavailable.' }),
    ...rows,
  ]);
}

export function createSetupLedger(root, actions, readRun, { previousSetupWindow }) {
  const draftRows = el('div', { class: 'ledger-draft' });
  const geometrySelect = el('select', { class: 'form-control', 'aria-label': 'Starting geometry' });
  const start = el('button', { type: 'button', class: 'tool-btn', text: 'Create setup' });
  const revisionFile = el('input', { type: 'file', accept: '.step,.stp', hidden: '' });
  const importRevision = el('button', {
    type: 'button', class: 'tool-btn', text: 'Import STEP as new setup',
    onclick: () => revisionFile.click(),
  });
  const savedSource = el('div', {}, [
    el('label', { class: 'field-label' }, ['Starting geometry', geometrySelect]),
    start,
  ]);
  const newSetup = el('details', { class: 'ledger-section', hidden: '' }, [
    el('summary', { text: 'New setup' }),
    savedSource,
    el('p', { class: 'hint', text: 'Import a STEP file to start a fresh setup in this study. Existing setups and results stay unchanged.' }),
    importRevision, revisionFile,
  ]);
  const replacement = el('select', { class: 'form-control', 'aria-label': 'Replacement geometry' });
  const useSaved = el('button', { type: 'button', class: 'tool-btn', text: 'Use saved geometry' });
  const savedReplacement = el('div', {}, [
    el('label', { class: 'field-label' }, ['Saved geometry', replacement]), useSaved,
  ]);
  const changeFile = el('input', { type: 'file', accept: '.step,.stp', hidden: '' });
  const changeImport = el('button', {
    type: 'button', class: 'tool-btn', text: 'Import STEP revision', onclick: () => changeFile.click(),
  });
  const changeGeometry = el('details', { class: 'ledger-section', hidden: '' }, [
    el('summary', { text: 'Change geometry on this setup' }),
    el('p', { class: 'hint', text: 'Keep this draft and its settings. Reselect geometry after switching.' }),
    changeImport, changeFile, savedReplacement,
  ]);
  let sessionRef = null;
  let currentDraftId = null;
  let currentOriginRunId = null;
  let activeRefKey = null;
  let pendingAutoOpenDraftId = null;
  let captureReference = null;
  let latestState = null;
  const originRunCache = new Map();
  const originCutsCache = new Map();
  let originController = null;

  function findGeometryById(workspace, geometryId) {
    if (!geometryId || !workspace?.studies) return null;
    for (const study of workspace.studies) {
      const match = study.geometries?.find((g) => g.id === geometryId);
      if (match) return match;
    }
    return null;
  }

  function hasWorkshopCuts(info) {
    return Boolean(info && ((info.operations && info.operations.length) || (info.body_edits && info.body_edits.length)));
  }

  async function loadOriginCuts(runId, signal) {
    if (!runId || !actions.readRunFaceWorkshop) return null;
    if (originCutsCache.has(runId)) return originCutsCache.get(runId);
    try {
      const info = await actions.readRunFaceWorkshop(runId, signal);
      if (signal?.aborted) return null;
      const node = hasWorkshopCuts(info) ? previousCuts(info) : null;
      originCutsCache.set(runId, node);
      return node;
    } catch {
      return null;
    }
  }

  function renderOriginRunNodes(receipt, cutsNode = null) {
    const geometry = findGeometryById(latestState?.workspace, receipt.geometry_id);
    const model = latestState?.draft?.model_id === receipt.model_id ? latestState.model : null;
    const physical = setupControls(receipt.physical);
    return [
      cutsNode ? cutsNode.cloneNode(true) : null,
      ...submittedSections(
        physical,
        model,
        geometry?.name ?? receipt.physical?.model_name,
        latestState?.capabilities,
        null,
        geometry,
      ),
    ].filter(Boolean);
  }

  async function loadOriginRun(runId) {
    if (!runId) return;
    if (originRunCache.has(runId)) {
      const receipt = originRunCache.get(runId);
      const cutsNode = originCutsCache.has(runId)
        ? originCutsCache.get(runId)
        : await loadOriginCuts(runId);
      if (currentOriginRunId === runId) {
        previousSetupWindow.setContent(
          `Previous setup · ${receipt.name || 'Origin run'}`,
          renderOriginRunNodes(receipt, cutsNode),
        );
      }
      return;
    }
    originController?.abort();
    const controller = new AbortController();
    originController = controller;
    previousSetupWindow.setContent(null, [el('p', { class: 'hint', text: 'Loading origin setup…' })]);
    try {
      const [receipt, cutsNode] = await Promise.all([
        readRun(runId, controller.signal),
        loadOriginCuts(runId, controller.signal),
      ]);
      if (controller.signal.aborted) return;
      originRunCache.set(runId, receipt);
      if (currentOriginRunId === runId) {
        if (receipt.physical?.interference_fits?.length) actions.render();
        previousSetupWindow.setContent(
          `Previous setup · ${receipt.name || 'Origin run'}`,
          renderOriginRunNodes(receipt, cutsNode),
        );
      }
    } catch {
      if (controller.signal.aborted || currentOriginRunId !== runId) return;
      previousSetupWindow.setContent(null, [
        el('p', { class: 'hint', text: 'Could not load the origin setup.' }),
        el('button', { type: 'button', class: 'tool-btn', text: 'Retry', onclick: () => loadOriginRun(runId) }),
      ]);
    }
  }

  function syncReference() {
    const useSession = Boolean(sessionRef && sessionRef.draftId === currentDraftId);
    const useOrigin = !useSession && Boolean(currentOriginRunId);
    const nextKey = useSession
      ? `session:${sessionRef.draftId}:${sessionRef.seq}`
      : useOrigin
        ? `origin:${currentDraftId}:${currentOriginRunId}`
        : null;
    const autoOpen = Boolean(pendingAutoOpenDraftId && pendingAutoOpenDraftId === currentDraftId && nextKey);
    if (autoOpen) pendingAutoOpenDraftId = null;
    if (nextKey === activeRefKey) {
      if (autoOpen) previousSetupWindow.setOpen(true);
      return;
    }
    activeRefKey = nextKey;
    originController?.abort();
    originController = null;
    if (useSession) {
      const dismiss = el('button', { type: 'button', class: 'tool-btn', text: 'Dismiss' });
      dismiss.onclick = () => {
        sessionRef = null;
        syncReference();
      };
      previousSetupWindow.setReference({
        title: sessionRef.title,
        nodes: [
          sessionRef.cuts,
          ...sessionRef.sections,
          el('div', { class: 'previous-setup-footer' }, [
            el('p', { class: 'hint', text: 'Reference for this tab.' }),
            dismiss,
          ]),
        ].filter(Boolean),
      }, { openWindow: autoOpen });
      return;
    }
    if (useOrigin) {
      const cached = originRunCache.get(currentOriginRunId);
      const cachedCuts = originCutsCache.get(currentOriginRunId) ?? null;
      const runId = currentOriginRunId;
      previousSetupWindow.setReference({
        title: cached ? `Previous setup · ${cached.name || 'Origin run'}` : 'Previous setup',
        nodes: cached
          ? renderOriginRunNodes(cached, cachedCuts)
          : [el('p', { class: 'hint', text: 'Loading origin setup…' })],
        onOpen: () => loadOriginRun(runId),
      }, { openWindow: autoOpen });
      return;
    }
    previousSetupWindow.setReference(null);
  }

  let sessionSeq = 0;
  start.addEventListener('click', () => createSetup({ geometryId: geometrySelect.value }));
  useSaved.addEventListener('click', () => createSetup({
    geometryId: replacement.value, name: replacement.selectedOptions[0]?.textContent,
  }, true));
  changeFile.addEventListener('change', () => {
    const file = changeFile.files?.[0];
    changeFile.value = '';
    if (file) createSetup({ file }, true);
  });
  revisionFile.addEventListener('change', () => {
    const file = revisionFile.files?.[0];
    revisionFile.value = '';
    if (file) createSetup({ file });
  });
  async function createSetup(source, changeCurrent = false) {
    if (start.disabled || !(source.geometryId || source.file)) return;
    start.disabled = importRevision.disabled = useSaved.disabled = changeImport.disabled = true;
    const button = changeCurrent ? changeImport : importRevision;
    const label = button.textContent;
    if (source.file) button.textContent = 'Importing STEP…';
    try {
      const card = captureReference?.();
      const createdId = changeCurrent ? await actions.changeDraftGeometry(source) : await actions.startSetup(source);
      if (card && createdId) {
        const cuts = card.cuts ? previousCuts(await card.cuts) : null;
        if (createdId !== currentDraftId) return;
        sessionSeq += 1;
        sessionRef = {
          draftId: createdId,
          seq: sessionSeq,
          title: card.title,
          cuts,
          sections: card.sections,
          fitValues: card.fitValues,
        };
        syncReference();
      }
    }
    finally {
      start.disabled = importRevision.disabled = useSaved.disabled = changeImport.disabled = false;
      button.textContent = label;
    }
  }
  root.replaceChildren(changeGeometry, newSetup, draftRows);
  let choicesKey, selectionKey;
  let previous;
  return {
    previousFitForRevision() {
      if (sessionRef?.draftId === currentDraftId) return sessionRef.fitValues;
      // After a reload the reference window can still be closed. Fetch the
      // origin once when the user enters the empty fit editor.
      if (currentOriginRunId && !originController && !originRunCache.has(currentOriginRunId))
        void loadOriginRun(currentOriginRunId);
      const origin = originRunCache.get(currentOriginRunId);
      if (!origin || origin.geometry_id === latestState?.draft?.geometry_id) return null;
      return previousFitValues(origin.physical);
    },
    async previousCutsFor(draftId) {
      if (sessionRef?.draftId === draftId && sessionRef.cuts) {
        return sessionRef.cuts.cloneNode(true);
      }
      if (draftId && draftId === currentDraftId && currentOriginRunId) {
        const cuts = await loadOriginCuts(currentOriginRunId);
        return cuts ? cuts.cloneNode(true) : null;
      }
      return null;
    },
    openPreviousSetupFor(draftId) {
      pendingAutoOpenDraftId = draftId;
      if (draftId && draftId === currentDraftId) syncReference();
    },
    render(state) {
      latestState = state;
      const physical = state.draft?.physical;
      const { model, draftSave, capabilities, submitBusy } = state;
      const studySummary = state.workspace?.studies?.find(({ id }) => id === state.study?.id);
      const savedGeometry = studySummary?.geometries?.find(({ id }) => id === state.geometry?.id) ?? state.geometry;
      currentDraftId = state.draft?.id ?? null;
      currentOriginRunId = state.draft?.copied_from_run_id ?? null;
      syncReference();
      captureReference = physical ? () => ({
        cuts: savedGeometry?.workshop_source_model_id || savedGeometry?.face_workshop
          ? actions.readFaceWorkshop(state.draft.id).catch(() => null) : null,
        title: `Previous setup · ${state.draft.name}`,
        fitValues: previousFitValues(physical),
        sections: submittedSections(physical, model, savedGeometry?.name, capabilities, null, savedGeometry),
      }) : null;
      const choices = (studySummary?.geometries ?? []).filter(g => g.import_state === 'complete');
      const key = JSON.stringify(choices.map(g => [g.id, g.name]));
      const context = [studySummary?.id, state.draft?.id, savedGeometry?.id].join('/');
      newSetup.hidden = !studySummary;
      changeGeometry.hidden = !currentDraftId || !savedGeometry || state.geometryPolling || submitBusy;
      savedSource.hidden = !choices.length;
      if (key !== choicesKey || context !== selectionKey) {
        const previousChoice = context === selectionKey ? geometrySelect.value : null;
        const parentModel = g => g.workshop_source_model_id || g.subdivision_source_model_id || g.imprint_source_model_id;
        let original = choices.find(g => g.id === savedGeometry?.id) ?? choices[0];
        const seen = new Set();
        while (original && parentModel(original) && !seen.has(original.id)) {
          seen.add(original.id);
          const parent = choices.find(g => g.model_id === parentModel(original));
          if (!parent) break;
          original = parent;
        }
        geometrySelect.replaceChildren(...choices.map(g => el('option', {
          value: g.id,
          text: `${parentModel(g) ? 'Revision' : 'Original import'} · ${g.name}${choices.some(other => other.id !== g.id && other.name === g.name) ? ` · ${shortId(g.id)}` : ''}`,
        })));
        geometrySelect.value = choices.some(g => g.id === previousChoice) ? previousChoice : original?.id ?? '';
        const previousReplacement = replacement.value;
        replacement.replaceChildren(...Array.from(geometrySelect.options)
          .filter(option => option.value !== savedGeometry?.id).map(option => option.cloneNode(true)));
        savedReplacement.hidden = !replacement.options.length;
        if (context !== selectionKey) changeGeometry.open = false;
        else if (Array.from(replacement.options).some(option => option.value === previousReplacement))
          replacement.value = previousReplacement;
        if (context !== selectionKey) newSetup.open = !state.draft;
        choicesKey = key;
        selectionKey = context;
      }
      const geometryName = savedGeometry?.name ?? state.geometry?.name;
      const signature = [
        physical, model, state.geometry?.state, geometryName, state.draft?.id, draftSave.status, submitBusy, capabilities,
        savedGeometry?.face_workshop, savedGeometry?.workshop_source_model_id, savedGeometry?.subdivision_face, choices.length,
      ];
      if (previous?.every((value, index) => value === signature[index])) return;
      previous = signature;
      if (!physical) {
        draftRows.replaceChildren(el('p', { class: 'hint', text: choices.length
          ? 'Choose a saved geometry to start a fresh setup.'
          : 'Open or import geometry to begin a setup.' }));
        return;
      }
      const sections = ledgerSections(physical, model, geometryName, capabilities, null, savedGeometry, actions.editPhysical);
      const assembly = Boolean(model?.assembly);
      const adapters = ledgerSolverChoices(physical, capabilities ?? [], assembly);
      const selectedAdapter = adapters.find((choice) => choice.value === physical.solver);
      const noCompatibleAdapter = adapters.every((choice) => choice.disabled);
      const calcDisabledReason = !model || state.geometry?.state !== 'complete'
        ? 'Wait for geometry import and preview to load before calculating'
        : submitBusy
          ? 'Calculation submission is in progress'
          : noCompatibleAdapter
            ? (selectedAdapter?.reason
                ? `${selectedAdapter.reason}${selectedAdapter.reason.endsWith('No compatible solver is currently available.') ? '' : ' No compatible solver is currently available.'}`
                : 'No compatible solver is currently available.')
            : '';
      const inline = {
        solver: numberEdit('Mesh size · mm', physical.mesh_mm, (mesh_mm) => actions.editPhysical({ mesh_mm })),
      };
      draftRows.replaceChildren(...list(
        ...sections.map(({ kind, title, clear, selected, rows, children, disabled, disabledReason }) => {
          if (children?.length) {
            return el('section', { class: 'ledger-section' }, [
              el('h3', { text: title }),
              metricTable(rows),
              el('div', { class: 'ledger-children' }, children.map((child) => {
                if (child.kind === 'face-edits') {
                  return el('div', { class: 'ledger-child' }, [
                    el('div', { class: 'ledger-edit-row' }, [
                      el('h4', { text: child.title }),
                      el('div', { class: 'ledger-edit-actions' }, [
                        child.caution ? el('span', {
                          class: 'ledger-caution-icon',
                          title: child.caution,
                          'aria-label': child.caution,
                          role: 'img',
                          tabindex: '0',
                        }, [icon('triangle-exclamation-point', { size: 14 })]) : null,
                        el('button', {
                          type: 'button',
                          class: 'tool-btn',
                          text: 'Edit faces…',
                          'aria-label': 'Open face workshop',
                          disabled: model ? null : '',
                          onclick: () => actions.openFaceWorkshop?.(),
                        }),
                      ]),
                    ]),
                    metricTable(child.rows),
                  ]);
                }
                return el('div', { class: 'ledger-child' }, [
                  el('div', { class: 'ledger-edit-row' }, [
                    el('h4', { text: child.title }),
                    el('div', { class: 'ledger-edit-actions' }, [
                      el('button', {
                        type: 'button', class: 'tool-btn', text: 'Edit', 'aria-label': `Edit ${child.title}`,
                        disabled: model ? null : '', dataset: { editTask: child.kind },
                        onclick: () => actions.beginSetupTask(child.kind),
                      }),
                      el('button', {
                        type: 'button', class: 'tool-btn', text: 'Clear', 'aria-label': child.clear, title: child.clear,
                        disabled: model && child.selected ? null : '', onclick: () => {
                          actions.clearSetupSelection(child.kind);
                          root.querySelector(`[data-edit-task="${child.kind}"]`)?.focus();
                        },
                      }),
                    ]),
                  ]),
                  metricTable(child.rows),
                ]);
              })),
            ]);
          }
          return el('section', {
            class: `ledger-section${disabled ? ' is-optional-muted' : ''}`,
            title: disabledReason || null,
          }, [
            el('div', { class: 'ledger-edit-row' }, [
              el('h3', { text: title }),
              el('div', { class: 'ledger-edit-actions' }, [
                el('button', { type: 'button', class: 'tool-btn', text: 'Edit', 'aria-label': `Edit ${title}`,
                  disabled: model && !disabled ? null : '', title: disabledReason || null,
                  dataset: { editTask: kind }, onclick: () => actions.beginSetupTask(kind) }),
                el('button', { type: 'button', class: 'tool-btn', text: 'Clear', 'aria-label': clear, title: disabledReason || clear,
                  disabled: model && selected && !disabled ? null : '', onclick: () => {
                    actions.clearSetupSelection(kind);
                    root.querySelector(`[data-edit-task="${kind}"]`)?.focus();
                  } }),
              ]),
            ]),
            metricTable(rows),
            inline[kind],
          ]);
        }),
        el('button', {
          class: 'primary-action-btn',
          type: 'button',
          disabled: calcDisabledReason ? '' : null,
          title: calcDisabledReason || null,
          onclick: () => actions.submitRun(),
        }, [
          icon('play', { size: 13 }), 'Calculate',
        ]),
        draftSave.status === 'conflict' && el('button', { type: 'button', class: 'tool-btn',
          text: 'Reload server draft', onclick: () => actions.resolveConflict() }),
        draftSave.status === 'error' && el('button', { type: 'button', class: 'tool-btn',
          text: 'Retry draft save', onclick: () => actions.retryDraftSave() }),
      ));
    },
  };
}
