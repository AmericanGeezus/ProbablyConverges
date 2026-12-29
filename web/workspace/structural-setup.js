import { printSettingsOf } from './print-settings.js';

// The ordinary setup controls edit the primary surface load. Resolve their
// inputs into the same collections used by the assembly editor at save time.
const supportKeys = {
  fixed: 'fixed_faces',
  sliding_plane: 'sliding_plane_faces',
  pinned_hole: 'pinned_hole_faces',
};

export function setupControls(record) {
  const {
    supports, loads, mesh, analysis, steps,
    prescribed_displacements, interference_fits,
    ...rest
  } = record ?? {};
  const savedLoads = Array.isArray(loads) ? loads : [];
  const [primary, ...extra] = savedLoads.filter((load) => load.kind !== 'self_weight');
  const weightIndex = savedLoads.findIndex((load) => load.kind === 'self_weight');
  return {
    ...rest,
    elastic_supports: supports.filter((support) => support.kind === 'elastic'),
    rigid_stops: supports.filter((support) => support.kind === 'rigid_stop'),
    ...Object.fromEntries(
      Object.entries(supportKeys).map(([kind, key]) => [
        key,
        supports.find((support) => support.kind === kind)?.faces ?? [],
      ]),
    ),
    // Keep the absence of a primary load through edits to an unfinished
    // revision, even when the old geometry's motion records were cleared.
    load_id: primary?.id ?? null,
    load_faces: primary?.faces ?? [],
    load_kind: primary?.kind ?? 'force',
    load_unit: primary?.unit ?? 'force',
    amount: primary?.amount ?? 0,
    entered_amount: primary?.entered_amount ?? null,
    multiplier: primary?.multiplier ?? 1,
    direction: primary?.direction ?? [0, 0, -1],
    direction_label: primary?.direction_label ?? 'Down',
    offset_load: primary?.offset_load ?? null,
    additional_loads: extra,
    prescribed_displacements: prescribed_displacements ?? [],
    interference_fits: interference_fits ?? [],
    self_weight: weightIndex >= 0,
    self_weight_id: loads[weightIndex]?.id ?? null,
    self_weight_index: weightIndex >= 0 ? weightIndex : null,
    mesh_mm: mesh.target_mm,
    mesh_refinement: mesh.face_refinement,
    instance_target_mm: mesh.instance_target_mm,
    large_deflection: analysis.large_deflection,
    plasticity: analysis.plasticity,
    auto_step_growth: analysis.auto_step_growth,
    max_increment: analysis.max_increment,
  };
}

/**
 * Allocate a self-weight load id that matches `pc/workspace.py` `copy_run`:
 * start at `G`, then `G2`, `G3`, … skipping ids already used by other loads.
 * @param {Array<{ id?: string }>} loads
 */
function selfWeightLoadId(loads) {
  const ids = new Set(loads.map((load) => load.id));
  let id = 'G';
  let suffix = 2;
  while (ids.has(id)) {
    id = `G${suffix}`;
    suffix += 1;
  }
  return id;
}

function additionalLoadRecord(load, index) {
  if (load.kind === 'self_weight') return { id: load.id, kind: 'self_weight' };
  return {
    id: load.id ?? `L${index + 2}`,
    kind: load.kind,
    faces: load.faces ?? [],
    amount: load.amount,
    unit: load.unit ?? load.kind,
    entered_amount: load.entered_amount ?? null,
    multiplier: load.multiplier,
    direction: load.direction,
    direction_label: load.direction_label,
    offset_load: load.offset_load ?? null,
  };
}

function editableLayerOrientation(layer) {
  if (!layer || typeof layer !== 'object') return null;
  const hasProps = layer.properties && typeof layer.properties === 'object';
  const properties = hasProps ? { ...layer.properties } : null;
  const nestedBasis = properties?.value_basis;
  if (properties) delete properties.value_basis;
  const editable = {
    ...layer,
    properties,
    print_configuration: printSettingsOf(layer.print_configuration),
  };
  if (!editable.value_basis && nestedBasis && typeof nestedBasis === 'object')
    editable.value_basis = { ...nestedBasis };
  return editable;
}

function editableAssemblyAssignments(assignments) {
  return Object.fromEntries(Object.entries(assignments ?? {}).map(([id, assignment]) => {
    if (!assignment || typeof assignment !== 'object') return [id, assignment];
    const record = assignment.print_configuration ?? assignment.layer_orientation?.print_configuration;
    return [id, {
      material: assignment.material ?? null,
      print_bed_face: assignment.print_bed_face ?? null,
      plasticity: assignment.plasticity === true,
      print_configuration: printSettingsOf(record),
    }];
  }));
}

export function setupLoads(controls) {
  const {
    load_faces,
    load_id,
    load_kind,
    load_unit,
    amount,
    entered_amount,
    multiplier,
    direction,
    direction_label,
    offset_load,
    additional_loads,
    prescribed_displacements,
    interference_fits,
    self_weight,
    self_weight_id,
  } = controls;
  const extraLoads = (additional_loads ?? []).map(additionalLoadRecord);
  // A blank revision and a motion-only setup both omit the unused force.
  // Keep an existing surface load's values while its faces are reselected.
  const motionFeaturesActive =
    (prescribed_displacements ?? []).some((item) => item?.enabled !== false) ||
    (interference_fits ?? []).some((item) => item?.enabled !== false);
  const primaryLoadUnused =
    (motionFeaturesActive || load_id === null) &&
    !offset_load &&
    !(load_faces ?? []).length &&
    !extraLoads.length;
  const primaryLoad = primaryLoadUnused
    ? []
    : [{
        id: load_id ?? 'L1',
        kind: load_kind ?? 'force',
        faces: load_faces ?? [],
        amount,
        unit: load_unit ?? (load_kind ?? 'force'),
        entered_amount: entered_amount ?? null,
        multiplier,
        direction,
        direction_label,
        offset_load: offset_load ?? null,
      }];
  const loads = [...primaryLoad, ...extraLoads];
  if (self_weight && !loads.some((load) => load.kind === 'self_weight')) {
    const id = self_weight_id && !loads.some((load) => load.id === self_weight_id)
      ? self_weight_id
      : selfWeightLoadId(loads);
    const position = controls.self_weight_index ?? loads.length;
    loads.splice(Math.max(1, position), 0, { id, kind: 'self_weight' });
  }
  return loads;
}

export function setupSupports(controls) {
  return [
    ...Object.entries(supportKeys)
      .filter(([kind, key]) => kind === 'fixed' || controls[key]?.length)
      .map(([kind, key]) => ({ kind, faces: controls[key] ?? [] })),
    ...(controls.elastic_supports ?? []),
    ...(controls.rigid_stops ?? []),
  ];
}

export function setupRecord(controls) {
  const { mesh_mm, mesh_refinement, instance_target_mm, large_deflection,
    plasticity, auto_step_growth, max_increment } = controls;
  const loads = setupLoads(controls);
  const connections = controls.connections ?? [];
  const screwMount = controls.screw_mount ?? null;
  const hasFastenerPreload = connections.some(
    (entry) =>
      entry.behavior === 'contact' &&
      (entry.fasteners ?? []).some(
        (fastener) =>
          (fastener.receiver_role ?? 'threaded_hole') === 'threaded_hole' &&
          Number(fastener.preload_n) > 0,
      ),
  );
  const preload = connections.some(
    (entry) => entry.behavior === 'contact' && entry.parameters.fit?.gap_mm < 0,
  );
  return {
    // Explicit DraftPhysical projection: run metadata and derived fields must
    // never be submitted back as editable physical inputs.
    solver: controls.solver ?? 'skfem-static',
    supports: setupSupports(controls),
    screw_mount: screwMount,
    point_restraints: controls.point_restraints ?? [],
    prescribed_displacements: controls.prescribed_displacements ?? [],
    interference_fits: controls.interference_fits ?? [],
    loads,
    steps: [
      ...(screwMount ? [{ kind: 'screw_preload', load_ids: [] }] : []),
      ...(hasFastenerPreload && !screwMount ? [{ kind: 'fastener_preload', load_ids: [] }] : []),
      ...(preload ? [{ kind: 'fit_preload', load_ids: [] }] : []),
      { kind: 'working', load_ids: loads.map((load) => load.id) },
    ],
    connections,
    mesh: {
      target_mm: mesh_mm,
      face_refinement: mesh_refinement ?? null,
      instance_target_mm: instance_target_mm ?? {},
    },
    analysis: {
      large_deflection: Boolean(large_deflection),
      plasticity: Boolean(plasticity),
      auto_step_growth: auto_step_growth !== false,
      max_increment:
        auto_step_growth === false
          ? (Number.isFinite(max_increment) && max_increment > 0 && max_increment <= 1 ? max_increment : 0.1)
          : null,
    },
    dof_limit: controls.dof_limit ?? 250000,
    threads: controls.threads ?? 4,
    study_up: controls.study_up ?? [0, 0, 1],
    material: controls.material ?? null,
    assembly_assignments: editableAssemblyAssignments(controls.assembly_assignments),
    layer_orientation: editableLayerOrientation(controls.layer_orientation),
    part_orientation: controls.part_orientation ?? null,
  };
}

export function surfaceFaces(controls) {
  return [
    ...new Set([
      ...controls.load_faces,
      ...(controls.additional_loads ?? []).flatMap((load) => load.faces ?? []),
    ]),
  ];
}

/**
 * Display labels for the preload stages that run ahead of the working step.
 * A screw mount and preloaded threaded-hole fasteners act together in the
 * same first step, so both present means one combined stage, not two
 * sequential ones. Display only: never used to build `steps`.
 * @param {Record<string, unknown>} controls setup controls (screw_mount, connections)
 * @returns {string[]} stage labels, e.g. ['Screw & fastener preload', 'Interference preload']
 */
export function preloadStages(controls) {
  const connections = controls.connections ?? [];
  const threadedPreloaded = connections.some(
    (entry) =>
      entry.behavior === 'contact' &&
      (entry.fasteners ?? []).some(
        (fastener) =>
          (fastener.receiver_role ?? 'threaded_hole') === 'threaded_hole' &&
          Number(fastener.preload_n) > 0,
      ),
  );
  return [
    controls.screw_mount
      ? (threadedPreloaded ? 'Screw & fastener preload' : 'Screw preload')
      : threadedPreloaded
        ? 'Fastener preload'
        : null,
    connections.some((entry) => entry.parameters?.fit?.gap_mm < 0) ? 'Interference preload' : null,
  ].filter(Boolean);
}

/**
 * One-line step plan for ledger rows and summary pills, or null when the run
 * goes straight to the working loads.
 * @param {Record<string, unknown>} controls setup controls
 * @returns {string|null}
 */
export function preloadStepLabel(controls) {
  const stages = preloadStages(controls);
  return stages.length ? `${stages.join(' + ')}, then working loads` : null;
}

export function analysisLabel(controls) {
  const effects = [
    (controls.screw_mount || controls.rigid_stops?.length || controls.connections?.some((pair) => pair.behavior === 'contact') ||
      controls.offset_load?.bearing) &&
      'contact',
    controls.large_deflection && 'large deformation',
    (controls.plasticity ||
      Object.values(controls.assembly_assignments ?? {}).some(
        (assignment) => assignment.plasticity,
      )) &&
      'plasticity',
  ].filter(Boolean);
  return effects.length ? `Nonlinear · ${effects.join(' + ')}` : 'Linear elastic';
}
