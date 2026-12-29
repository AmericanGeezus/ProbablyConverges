// Single browser owner for solver/feature compatibility. Rules are the
// shared contract in web/contracts/solver-compatibility.json, evaluated
// identically in pc/solver_compatibility.py. Hardware availability
// (`available` from /api/capabilities) stays a separate concern.
import defaultRules from '../contracts/solver-compatibility.json' with { type: 'json' };

let activeRules = defaultRules;

/**
 * Refresh the active rules from a `/api/capabilities` payload (or a raw
 * contract). Payloads without a `compatibility` object leave the bundled
 * contract in place.
 * @param {unknown} payload
 */
export function installSolverCompatibility(payload) {
  const candidate =
    payload && typeof payload === 'object'
      ? payload.compatibility && typeof payload.compatibility === 'object'
        ? payload.compatibility
        : payload
      : null;
  if (candidate && typeof candidate === 'object' && Array.isArray(candidate.rules)) {
    activeRules = candidate;
  }
  return activeRules;
}

/** @returns {Object} the currently active compatibility contract */
export function solverCompatibilityRules() {
  return activeRules;
}

function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function truthy(value) {
  // Match Python truthiness for the record shapes both sides accept:
  // empty arrays/objects are absent, not present features.
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
}

function printConfigurationOf(record) {
  const entry = asRecord(record);
  if (truthy(entry.print_configuration)) return true;
  return truthy(asRecord(entry.layer_orientation).print_configuration);
}

/**
 * Active feature flags from a browser PhysicalCase, a canonical setup
 * record (supports/loads/analysis), or a prepared/flat config.
 * @param {Object|null|undefined} physical
 * @returns {Record<string, boolean>}
 */
export function extractCompatibilityFeatures(physical) {
  const data = asRecord(physical);
  const features = {
    assembly: false,
    assembly_contact: false,
    assembly_fasteners: false,
    unfastened_assembly_contact: false,
    screw_mount: false,
    offset_load: false,
    elastic_supports: false,
    point_restraints: false,
    pinned_hole_faces: false,
    sliding_plane_faces: false,
    rigid_stops: false,
    prescribed_displacements: false,
    interference_fits: false,
    torque: false,
    large_deflection: false,
    plasticity: false,
    assembly_plasticity: false,
    layer_orientation: false,
    print_configuration: false,
    assembly_print_plasticity: false,
  };
  if (!Object.keys(data).length) return features;

  const analysis = asRecord(data.analysis);
  features.large_deflection = truthy(
    analysis.large_deflection !== undefined ? analysis.large_deflection : data.large_deflection,
  );
  features.plasticity = truthy(
    analysis.plasticity !== undefined ? analysis.plasticity : data.plasticity,
  );

  let elastic = truthy(data.elastic_supports);
  let pinnedHole = truthy(data.pinned_hole_faces);
  let slidingPlane = truthy(data.sliding_plane_faces);
  let rigidStop = truthy(data.rigid_stops);
  for (const entry of Array.isArray(data.supports) ? data.supports : []) {
    const support = asRecord(entry);
    const faces = Array.isArray(support.faces) ? support.faces : [];
    if (support.kind === 'elastic') elastic = true;
    else if (support.kind === 'rigid_stop') rigidStop = true;
    else if (support.kind === 'pinned_hole') pinnedHole = pinnedHole || faces.length > 0;
    else if (support.kind === 'sliding_plane') slidingPlane = slidingPlane || faces.length > 0;
  }
  features.elastic_supports = elastic;
  features.pinned_hole_faces = pinnedHole;
  features.sliding_plane_faces = slidingPlane;
  features.rigid_stops = rigidStop;

  // Parity with pc/solver_compatibility.py: enabled defaults to true, so an
  // entry counts unless it is explicitly disabled.
  features.prescribed_displacements = (Array.isArray(data.prescribed_displacements) ? data.prescribed_displacements : [])
    .some((entry) => asRecord(entry).enabled !== false);
  features.interference_fits = (Array.isArray(data.interference_fits) ? data.interference_fits : [])
    .some((entry) => asRecord(entry).enabled !== false);

  features.point_restraints = truthy(data.point_restraints);
  features.screw_mount = truthy(data.screw_mount);

  let offset = truthy(data.offset_load);
  let torque = data.load_kind === 'torque';
  for (const key of ['loads', 'surface_loads', 'additional_loads']) {
    const group = Array.isArray(data[key]) ? data[key] : [];
    for (const entry of group) {
      const load = asRecord(entry);
      if (truthy(load.offset_load)) offset = true;
      if (load.kind === 'torque') torque = true;
    }
  }
  features.offset_load = offset;
  features.torque = torque;

  const assignments = asRecord(data.assembly_assignments);
  const assignmentEntries = Object.values(assignments);
  const connections = Array.isArray(data.connections) ? data.connections : [];
  features.assembly = assignmentEntries.length > 0 || connections.length > 0;
  features.assembly_contact = connections.some((entry) => asRecord(entry).behavior === 'contact');
  features.assembly_fasteners = connections.some((entry) => truthy(asRecord(entry).fasteners));
  features.unfastened_assembly_contact = connections.some((entry) => {
    const rec = asRecord(entry);
    if (rec.behavior !== 'contact') return false;
    const gap = asRecord(asRecord(rec.parameters).fit).gap_mm;
    const hasThreaded = Array.isArray(rec.fasteners) && rec.fasteners.some(
      (f) => (asRecord(f).receiver_role ?? 'threaded_hole') === 'threaded_hole',
    );
    return !hasThreaded || (typeof gap === 'number' && gap < 0);
  });

  let assemblyPlasticity = false;
  let printConfiguration = false;
  let assemblyPrintPlasticity = false;
  for (const assignment of assignmentEntries) {
    const body = asRecord(assignment);
    const bodyPlasticity = truthy(body.plasticity);
    const bodyPrint = printConfigurationOf(body);
    assemblyPlasticity = assemblyPlasticity || bodyPlasticity;
    printConfiguration = printConfiguration || bodyPrint;
    assemblyPrintPlasticity = assemblyPrintPlasticity || (bodyPlasticity && bodyPrint);
  }
  features.assembly_plasticity = assemblyPlasticity;
  features.assembly_print_plasticity = assemblyPrintPlasticity;

  features.layer_orientation = truthy(data.layer_orientation);
  if (features.layer_orientation && printConfigurationOf({ layer_orientation: data.layer_orientation }))
    printConfiguration = true;
  if (truthy(data.print_configuration)) printConfiguration = true;
  features.print_configuration = printConfiguration;
  return features;
}

function resolveRules(rules) {
  if (rules && typeof rules === 'object' && Array.isArray(rules.rules)) return rules;
  if (rules && typeof rules === 'object' && rules.compatibility) return resolveRules(rules.compatibility);
  return activeRules;
}

function allowedSolversForRule(contract, rule) {
  if (Array.isArray(rule.solvers)) return rule.solvers;
  const featureSolvers = contract.features?.[rule.feature]?.supported_solvers;
  if (Array.isArray(featureSolvers) && featureSolvers.length) return featureSolvers;
  return rule.solver ? [rule.solver] : [];
}

function evaluateRules(contract, rules, active, solver) {
  const issues = [];
  const seen = new Set();
  for (const rule of rules) {
    let triggered = false;
    if (rule.type === 'requires_solver') {
      triggered = Boolean(active[rule.feature]) && !allowedSolversForRule(contract, rule).includes(solver);
    } else if (rule.type === 'requires_solver_small_deformation') {
      triggered =
        Boolean(active[rule.feature]) &&
        (!allowedSolversForRule(contract, rule).includes(solver) || Boolean(active.large_deflection));
    } else if (rule.type === 'incompatible') {
      triggered = (rule.features ?? []).every((feature) => Boolean(active[feature]));
    }
    if (!triggered) continue;
    const message = rule.message ?? '';
    if (seen.has(message)) continue;
    seen.add(message);
    issues.push({ id: rule.id, message });
  }
  return issues;
}

/**
 * Structured compatibility issues for a setup and solver choice.
 * @param {Object} physical browser physical record or canonical setup
 * @param {string} [solverId] defaults to the record's own solver
 * @param {Object} [rules] contract override (defaults to the active contract)
 * @returns {Array<{id: string, message: string}>}
 */
export function solverCompatibilityIssues(physical, solverId, rules) {
  const contract = resolveRules(rules);
  const data = asRecord(physical);
  const solver = solverId || data.solver || 'skfem-static';
  const active = extractCompatibilityFeatures(data);
  return evaluateRules(contract, contract.rules ?? [], active, solver);
}

/**
 * Structured compatibility issues for proposing one feature on the current
 * setup, even when that feature is not yet populated (e.g. zero point
 * restraints so far). Only rules referencing `featureId` are evaluated so
 * unrelated incomplete-draft issues do not block using the control.
 * @param {Object|null|undefined} physical
 * @param {string} featureId
 * @param {string} [solverId]
 * @param {Object} [rules]
 * @returns {Array<{id: string, message: string}>}
 */
export function proposedFeatureIssues(physical, featureId, solverId, rules) {
  const contract = resolveRules(rules);
  const data = asRecord(physical);
  const solver = solverId || data.solver || 'skfem-static';
  const active = { ...extractCompatibilityFeatures(data), [featureId]: true };
  const applicable = (contract.rules ?? []).filter(
    (rule) => rule.feature === featureId || (Array.isArray(rule.features) && rule.features.includes(featureId)),
  );
  return evaluateRules(contract, applicable, active, solver);
}

/**
 * Whether a solver supports a feature on its own, per the contract's
 * per-feature `supported_solvers`. Combination-only restrictions (torque
 * with large deflection) do not make the feature itself unsupported.
 * @param {string} solverId
 * @param {string} featureId
 * @param {Object} [rules]
 * @returns {boolean}
 */
export function solverSupportsFeature(solverId, featureId, rules) {
  const contract = resolveRules(rules);
  const feature = contract.features?.[featureId];
  if (!feature) return false;
  return Array.isArray(feature.supported_solvers) && feature.supported_solvers.includes(solverId);
}
