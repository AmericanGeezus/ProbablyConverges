import { motionSetupIssue } from './motion-geometry.js';
import { setupRecord, surfaceFaces } from './structural-setup.js';
import { formatNumber, formatCount, formatPreciseNumber } from '../number-format.js';
import { elasticFaces } from './elastic-supports.js';
import {
  RIGID_WALL_PENETRATION_TOL_MM,
  measureRigidWallClearance,
  normalizeNormal,
  rigidWallFaces,
} from './rigid-walls.js';
import { clampFaces, clampIssue } from './wall-clamp.js';
import { checkRigidBodyRestraint } from './support-restraint.js';
import { orientationStudyOffset, orientedPoint } from '../viewer/reference-transform.js';
// Plain state records and pure physical-case logic for the unified workspace
// client. This module must stay free of DOM and fetch access so it can be
// evaluated without DOM or browser dependencies.
//
// Physical records mirror the solver RunInput fields implemented by the
// backend workspace API; the draft record is the browser's editable copy and
// the server's versioned PUT is authoritative for saved state.

import {
  solverCompatibilityIssues,
} from './solver-compatibility.js';
import {
  EDITABLE_LOAD_KINDS,
  GRAVITY_M_S2,
  isEditableLoadKind,
  loadDisplayAmount,
  loadDisplayUnit,
  loadSummaryText,
  loadUnitChoices,
  loadUnitIdOrFallback,
  setLoadDisplayAmount,
  switchLoadUnit,
} from './load-units.js';
import { normalizePartOrientation } from './part-orientation.js';
import { APPEARANCE_DEFAULTS } from '../viewer/appearance-settings.js';
import { printSettingsOf } from './print-settings.js';

export {
  EDITABLE_LOAD_KINDS,
  GRAVITY_M_S2,
  isEditableLoadKind,
  loadDisplayAmount,
  loadDisplayUnit,
  loadSummaryText,
  loadUnitChoices,
  setLoadDisplayAmount,
  switchLoadUnit,
};

/**
 * @typedef {Object} MaterialRecord
 * @property {string} id
 * @property {string} name
 * @property {number} young_mpa
 * @property {number} poisson
 * @property {number} density_kg_m3
 * @property {number|null} strength_mpa
 * @property {string|null} strength_type
 * @property {string} notes
 * @property {string|null} source
 * @property {string|null} family
 * @property {Object|null} layer_model
 * @property {Object|null} plasticity_model
 */

/**
 * @typedef {Object} PhysicalCase
 * @property {string} solver
 * @property {Object|null} part_orientation Reference-based part-to-study rotation
 *   and model placement. Null keeps the imported CAD frame.
 * @property {number[]} fixed_faces CAD face ids held fixed
 * @property {number[]} load_faces CAD face ids carrying the load
 * @property {number[]} pinned_hole_faces cylindrical bore faces held by pinned hole support
 * @property {number[]} sliding_plane_faces flat faces held on a sliding plane
 * @property {Array<{kind: 'elastic', id: string, faces: number[], parameters:
 *   {normal_stiffness_n_mm3: number, tangential_stiffness_n_mm3: number,
 *   preset_id?: string|null}}>} elastic_supports independently editable compliant support regions
 * @property {Array<{kind: 'rigid_stop', id: string, faces: number[], parameters:
 *   {origin_mm: number[], normal: number[], clearance_mm: number, name: string|null}}>} rigid_stops
 *   stationary one-way rigid stop barriers
 * @property {Object|null} screw_mount preloaded screw mount on one flat backing plane
 * @property {Array<{face_id: number, point: number[], axes: string[]}>} point_restraints
 * @property {OffsetLoadSpec|null} offset_load articulated offset shaft/bore
 *   case; null is the ordinary direct surface load. A pending record may hold
 *   null frame points while the bore is still being configured; submission is
 *   blocked by validation until the real bore frame and contact are complete.
 * @property {MeshRefinement|null} mesh_refinement optional local refinement;
 *   a separate role from fixed/load faces (one face can be fixed/loaded AND
 *   refined). null means refinement is off.
 * @property {MaterialRecord|null} material
 * @property {'force'|'mass'|'pressure'|'torque'} load_kind
 * @property {string|null} load_unit display load-unit id matching pc/units.py;
 *   the canonical `amount` stays in N, kg, MPa, or N·mm and the presentation converts
 * @property {number} amount
 * @property {number} multiplier
 * @property {number[]} direction load direction (length ignored)
 * @property {number} mesh_mm
 * @property {number} dof_limit
 * @property {boolean} self_weight
 * @property {boolean} large_deflection geometric nonlinearity (supported adapters only)
 * @property {boolean} plasticity isotropic von Mises plasticity with the material hardening curve
 * @property {number} threads
 * @property {number[]} study_up
 * @property {LayerOrientation|null} layer_orientation layer-aware print frame;
 *   null is the ordinary isotropic setup. While the bed face is still being
 *   picked the record may hold null face/build_direction — it is stripped to
 *   null on save (the server draft contract requires an int face and nonzero
 *   build_direction) and submission is blocked by validation until complete.
 */

/**
 * Physical layer frame recorded separately from the camera and study_up.
 * properties are the eight directional elastic/reference constants copied
 * from the material's layer_model preset; value_basis/source/assumptions
 * carry that preset's provenance when present.
 * @typedef {Object} LayerOrientation
 * @property {number|null} face print-bed CAD face id (null while unchosen)
 * @property {number[]|null} build_direction unit build direction away from the print bed
 * @property {string|null} model directional material model id
 * @property {Object|null} properties directional constants (see layerPropertyDefs)
 * @property {number[]|null} [bed_point] server-saved face center on runs
 * @property {Object|null} [value_basis] per-key preset provenance
 * @property {string|null} [source] preset source
 * @property {string|null} [assumptions] preset assumptions
 */

/**
 * @typedef {Object} DraftRecord
 * @property {string} id
 * @property {number} version server-side optimistic version
 * @property {string} name
 * @property {string|null} geometry_id
 * @property {string|null} model_id explicit preview model
 * @property {PhysicalCase|null} physical
 */

/**
 * @typedef {Object} MeshRefinement
 * @property {number[]} faces CAD face ids refined locally (empty allowed while
 *   editing; the server requires at least one face at submission)
 * @property {number} size_mm local element size near the selected faces
 * @property {number} distance_mm falloff distance for the size transition
 */

/**
 * @typedef {Object} AppearancePrefs
 * @property {boolean} model
 * @property {boolean} outlines
 * @property {boolean} mesh
 * @property {boolean} loads
 * @property {boolean} markers
 * @property {boolean} grid
 */

const DEFAULT_MATERIAL = {
  id: 'generic-petg',
  name: 'PETG (generic)',
  young_mpa: 1810,
  poisson: 0.38,
  density_kg_m3: 1280,
  strength_mpa: null,
  strength_type: null,
  notes: 'Common PETG grade values; edit to match your filament and note the source.',
  source: null,
  family: 'PETG',
  layer_model: null,
  plasticity_model: null,
};

/**
 * Build a material record from a preset returned by /api/materials, keeping
 * only the fields the solver material record accepts.
 * @param {Partial<MaterialRecord>|null} preset
 * @returns {MaterialRecord}
 */
export function materialRecordFromPreset(preset) {
  const source = preset ?? DEFAULT_MATERIAL;
  return {
    id: String(source.id ?? DEFAULT_MATERIAL.id),
    name: String(source.name ?? DEFAULT_MATERIAL.name),
    young_mpa: finiteOr(source.young_mpa, DEFAULT_MATERIAL.young_mpa),
    poisson: finiteOr(source.poisson, DEFAULT_MATERIAL.poisson),
    density_kg_m3: finiteOr(source.density_kg_m3, DEFAULT_MATERIAL.density_kg_m3),
    density_provenance: source.density_provenance ?? null,
    strength_mpa:
      typeof source.strength_mpa === 'number' && Number.isFinite(source.strength_mpa)
        ? source.strength_mpa
        : null,
    strength_type: source.strength_type ?? null,
    notes: String(source.notes ?? DEFAULT_MATERIAL.notes),
    source: source.source ?? null,
    family: source.family ?? null,
    ...(source.preset_status ? { preset_status: source.preset_status } : {}),
    // Copy so draft edits can never reach back into the shared preset data.
    layer_model: source.layer_model && typeof source.layer_model === 'object'
      ? { ...source.layer_model, properties: { ...source.layer_model.properties } }
      : null,
    plasticity_model: source.plasticity_model ?? null,
    is_default: source.is_default === true,
    solver_basis: source.solver_basis ?? {},
    reference_data: source.reference_data ?? {},
    parameter_choices: source.parameter_choices ?? {},
  };
}

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Assign one material preset to assembly instance ids and return the next
 * assembly_assignments record (the input is never mutated). A fresh
 * assignment resets the print-bed face and print configuration unless the new
 * material is layer-aware, and keeps each instance's elastoplastic flag.
 * Shared by the Materials window and the assembly editor so assignment
 * semantics never drift between the two entry points.
 * @param {Record<string, unknown>} assignments current assembly_assignments
 * @param {number[]} ids instance ids to assign
 * @param {Partial<MaterialRecord>} material the chosen material preset
 * @returns {Record<string, unknown>} the next assembly_assignments record
 */
export function assignAssemblyMaterial(assignments, ids, material) {
  const next = { ...assignments };
  for (const id of ids) {
    next[id] = {
      material: materialRecordFromPreset(material),
      print_bed_face: material.layer_model ? (next[id]?.print_bed_face ?? null) : null,
      print_configuration: material.layer_model ? (next[id]?.print_configuration ?? null) : null,
      plasticity: next[id]?.plasticity ?? false,
    };
  }
  return next;
}

/**
 * Default physical case for a fresh draft: one active built-in solver,
 * a small downward force in newtons, +Z up so gravity acts along −Z.
 * @param {{material?: Object|null, mesh_mm?: number, threads?: number}} [options]
 * @returns {PhysicalCase}
 */
export function createPhysical(options = {}) {
  return {
    solver: 'skfem-static',
    part_orientation: null,
    fixed_faces: [],
    load_faces: [],
    pinned_hole_faces: [],
    sliding_plane_faces: [],
    point_restraints: [],
    elastic_supports: [],
    rigid_stops: [],
    screw_mount: null,
    offset_load: null,
    mesh_refinement: null,
    material: materialRecordFromPreset(options.material ?? null),
    load_kind: 'force',
    load_unit: 'force',
    amount: 10,
    direction_label: 'Down',
    additional_loads: [],
    prescribed_displacements: [],
    interference_fits: [],
    instance_target_mm: {},
    multiplier: 1,
    direction: [0, 0, -1],
    mesh_mm: finiteOr(options.mesh_mm, 2.5),
    dof_limit: 250000,
    self_weight: false,
    large_deflection: false,
    plasticity: false,
    auto_step_growth: true,
    max_increment: null,
    threads: Number.isInteger(options.threads) && options.threads > 0 ? options.threads : 4,
    study_up: [0, 0, 1],
    layer_orientation: null,
  };
}

/**
 * @param {PhysicalCase|null} physical
 * @returns {PhysicalCase} a defensive copy with guaranteed field shapes
 */
export function normalizePhysical(physical) {
  const base = createPhysical();
  if (!physical || typeof physical !== 'object') return base;
  const material = physical.material === null
    ? null
    : physical.material ? materialRecordFromPreset(physical.material) : base.material;
  return {
    ...base,
    ...physical,
    part_orientation: normalizePartOrientation(physical.part_orientation),
    fixed_faces: intList(physical.fixed_faces),
    load_faces: intList(physical.load_faces),
    pinned_hole_faces: intList(physical.pinned_hole_faces),
    sliding_plane_faces: intList(physical.sliding_plane_faces),
    point_restraints: Array.isArray(physical.point_restraints) ? physical.point_restraints : [],
    prescribed_displacements: Array.isArray(physical.prescribed_displacements)
      ? physical.prescribed_displacements.map((item) => ({ ...item, faces: intList(item?.faces) }))
      : [],
    interference_fits: Array.isArray(physical.interference_fits)
      ? physical.interference_fits.map((item) => ({ ...item, faces: intList(item?.faces) }))
      : [],
    elastic_supports: (physical.elastic_supports ?? []).map((support) => ({
      ...support, faces: intList(support.faces), parameters: { ...support.parameters },
    })),
    rigid_stops: (physical.rigid_stops ?? []).map((stop, index) => ({
      kind: 'rigid_stop',
      id: typeof stop?.id === 'string' && stop.id.trim() ? stop.id.trim() : `RS${index + 1}`,
      faces: intList(stop?.faces),
      parameters: {
        origin_mm: vector3(stop?.parameters?.origin_mm, [0, 0, 0]),
        normal: vector3(stop?.parameters?.normal, [0, 0, 1]),
        clearance_mm: Number.isFinite(Number(stop?.parameters?.clearance_mm)) && Number(stop?.parameters?.clearance_mm) >= 0
          ? Number(stop.parameters.clearance_mm)
          : 0,
        name: typeof stop?.parameters?.name === 'string' && stop.parameters.name.trim()
          ? stop.parameters.name.trim()
          : null,
      },
    })),
    screw_mount: normalizeScrewMount(physical.screw_mount),
    additional_loads: normalizeAdditionalLoads(physical.additional_loads),
    offset_load: offsetLoadOrNull(physical.offset_load),
    mesh_refinement: refineOrNull(physical.mesh_refinement),
    material,
    direction: vector3(physical.direction, base.direction),
    study_up: vector3(physical.study_up, base.study_up),
    load_kind: isEditableLoadKind(physical.load_kind) ? physical.load_kind : base.load_kind,
    load_unit: loadUnitIdOrFallback(
      physical.load_unit,
      isEditableLoadKind(physical.load_kind) ? physical.load_kind : base.load_kind,
    ),
    amount: positiveOr(physical.amount, base.amount),
    multiplier: positiveOr(physical.multiplier, base.multiplier),
    mesh_mm: positiveOr(physical.mesh_mm, base.mesh_mm),
    threads: integerOr(physical.threads, base.threads),
    self_weight: physical.self_weight === true,
    large_deflection: physical.large_deflection === true,
    plasticity: physical.plasticity === true,
    auto_step_growth: physical.auto_step_growth !== false,
    max_increment:
      Number.isFinite(physical.max_increment) && physical.max_increment > 0 && physical.max_increment <= 1
        ? physical.max_increment
        : null,
    layer_orientation: layerOrientationOrNull(physical.layer_orientation),
  };
}

function intList(value) {
  return Array.isArray(value)
    ? value.filter((id) => Number.isInteger(id)).slice().sort((a, b) => a - b)
    : [];
}

function normalizeScrewMount(mount) {
  if (!mount || typeof mount !== 'object') return null;
  const screws = Array.isArray(mount.screws) && mount.screws.length
    ? mount.screws.map((screw) => ({
        family: screw?.family === 'inch' ? 'inch' : 'metric',
        bore_faces: intList(screw?.bore_faces),
        seat_faces: intList(screw?.seat_faces),
        force_n: typeof screw?.force_n === 'number' && Number.isFinite(screw.force_n) && screw.force_n > 0
          ? screw.force_n
          : null,
        nominal_size: typeof screw?.nominal_size === 'string' && screw.nominal_size.trim()
          ? screw.nominal_size.trim()
          : null,
        shank_mm: typeof screw?.shank_mm === 'number' && Number.isFinite(screw.shank_mm) && screw.shank_mm > 0
          ? screw.shank_mm
          : null,
        head_mm: typeof screw?.head_mm === 'number' && Number.isFinite(screw.head_mm) && screw.head_mm > 0
          ? screw.head_mm
          : null,
        angle_deg: typeof screw?.angle_deg === 'number' && Number.isFinite(screw.angle_deg) && screw.angle_deg > 30
          ? screw.angle_deg
          : null,
        seating_offset_mm: typeof screw?.seating_offset_mm === 'number' && Number.isFinite(screw.seating_offset_mm) && screw.seating_offset_mm >= 0
          ? screw.seating_offset_mm
          : null,
      }))
    : [];
  if (!screws.length) return null;
  return {
    backing_faces: intList(mount.backing_faces),
    friction: typeof mount.friction === 'number' && Number.isFinite(mount.friction) && mount.friction >= 0
      ? mount.friction
      : null,
    friction_basis: typeof mount.friction_basis === 'string' ? mount.friction_basis : 'Assumed',
    screws,
  };
}

function normalizeAdditionalLoads(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((load) => load && typeof load === 'object').map((load, index) => {
    if (load.kind === 'self_weight') return { id: String(load.id ?? `G${index + 1}`), kind: 'self_weight' };
    const kind = isEditableLoadKind(load.kind) ? load.kind : 'force';
    return {
      id: String(load.id ?? `L${index + 2}`),
      kind,
      faces: intList(load.faces),
      amount: positiveOr(load.amount, 10),
      unit: loadUnitIdOrFallback(load.unit, kind),
      entered_amount: Number.isFinite(load.entered_amount) && load.entered_amount > 0
        ? load.entered_amount
        : null,
      multiplier: positiveOr(load.multiplier, 1),
      direction: vector3(load.direction, [0, 0, -1]),
      direction_label: typeof load.direction_label === 'string'
        ? load.direction_label
        : 'Down',
      offset_load: offsetLoadOrNull(load.offset_load),
    };
  });
}

/**
 * Keep null, or an explicit refinement record with an integer face list and
 * finite positive sizes. An empty face list stays valid so an enabled refinement
 * survives saves before a face is picked; validation blocks submission then.
 * Absent or malformed data normalizes to null — never to invented selections.
 * @param {unknown} value
 * @returns {MeshRefinement|null}
 */
function refineOrNull(value) {
  if (!value || typeof value !== 'object') return null;
  const size = value.size_mm;
  const distance = value.distance_mm;
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return null;
  if (typeof distance !== 'number' || !Number.isFinite(distance) || distance <= 0) return null;
  return { faces: intList(value.faces), size_mm: size, distance_mm: distance };
}

function vector3(value, fallback) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
    ? value
    : fallback;
}

function positiveOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function integerOr(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * Switch the load mechanism. Moving between
 * force and mass converts the canonical amount through standard gravity so the
 * resultant load stays the same physical scenario. Other switches keep the
 * number and update the units. Each kind uses its canonical display unit.
 * @param {PhysicalCase} physical
 * @param {'force'|'mass'|'pressure'|'torque'} kind
 * @returns {PhysicalCase}
 */
export function switchLoadKind(physical, kind) {
  if (!isEditableLoadKind(kind) || kind === physical.load_kind || (kind === 'torque' && physical.offset_load)) return physical;
  const next = { ...physical, load_kind: kind, load_unit: kind, entered_amount: null };
  if (kind === 'torque') next.direction_label = 'Custom axis';
  if (kind === 'mass' && physical.load_kind === 'force') next.amount = physical.amount / GRAVITY_M_S2;
  if (kind === 'force' && physical.load_kind === 'mass') next.amount = physical.amount * GRAVITY_M_S2;
  return next;
}

/**
 * Apply a direct viewport pick: toggle the face in one role and remove it
 * from the conflicting roles so a face never holds two physical meanings
 * (fixed/loaded picks also clear coupled/wall assignments).
 * @param {PhysicalCase} physical
 * @param {number} faceId
 * @param {'fixed'|'loaded'} role
 * @returns {PhysicalCase}
 */
export function applyFacePick(physical, faceId, role) {
  const fixedKey = 'fixed_faces';
  const loadKey = 'load_faces';
  const ownKey = role === 'fixed' ? fixedKey : loadKey;
  const otherKey = role === 'fixed' ? loadKey : fixedKey;
  const selected = physical[ownKey].includes(faceId);
  const own = selected ? physical[ownKey].filter((id) => id !== faceId) : [...physical[ownKey], faceId];
  return {
    ...physical,
    [ownKey]: own,
    [otherKey]: physical[otherKey].filter((id) => id !== faceId),
    pinned_hole_faces: physical.pinned_hole_faces.filter((id) => id !== faceId),
    sliding_plane_faces: physical.sliding_plane_faces.filter((id) => id !== faceId),
    elastic_supports: (physical.elastic_supports ?? []).map((support) => ({
      ...support, faces: support.faces.filter((id) => id !== faceId),
    })),
    rigid_stops: role === 'fixed'
      ? (physical.rigid_stops ?? []).map((stop) => ({
        ...stop, faces: stop.faces.filter((id) => id !== faceId),
      }))
      : (physical.rigid_stops ?? []),
    additional_loads: (physical.additional_loads ?? []).map((load) => ({
      ...load,
      faces: role === 'fixed' ? load.faces.filter((id) => id !== faceId) : load.faces,
    })),
  };
}

/**
 * Select or toggle one face in a support role. Fixed/loaded selections reuse
 * the direct pick; pinned holes require a cylindrical face and sliding planes
 * a flat face, and any new selection must be free of every other physical role
 * — a face never silently acquires a conflicting meaning.
 * Removing an already-selected face is always allowed.
 * @param {PhysicalCase} physical
 * @param {number} faceId
 * @param {'fixed'|'loaded'|'pinned_hole'|'sliding_plane'} role
 * @param {string} [faceType] actual CAD face type at pick time
 * @returns {PhysicalCase}
 */
export function selectSupportFace(physical, faceId, role, faceType) {
  if (!Number.isInteger(faceId) || faceId < 0) return physical;
  if (role === 'fixed') return applyFacePick(physical, faceId, 'fixed');
  if (role === 'loaded') return applyFacePick(physical, faceId, 'loaded');
  const key = role === 'pinned_hole' ? 'pinned_hole_faces' : role === 'sliding_plane' ? 'sliding_plane_faces' : null;
  if (!key) return physical;
  const current = physical[key];
  if (current.includes(faceId))
    return { ...physical, [key]: current.filter((id) => id !== faceId) };
  if (role === 'pinned_hole' && faceType !== 'Cylinder') return physical;
  if (role === 'sliding_plane' && faceType !== 'Plane') return physical;
  if (
    physical.fixed_faces.includes(faceId) ||
    physical.load_faces.includes(faceId) ||
    (physical.additional_loads ?? []).some((load) => load.faces.includes(faceId)) ||
    physical.sliding_plane_faces.includes(faceId) ||
    physical.pinned_hole_faces.includes(faceId) ||
    elasticFaces(physical).includes(faceId) ||
    rigidWallFaces(physical).includes(faceId) ||
    clampFaces(physical.screw_mount).includes(faceId)
  )
    return physical;
  return { ...physical, [key]: [...current, faceId] };
}

/**
 * Remove one face from a named role.
 * @param {PhysicalCase} physical
 * @param {'fixed'|'loaded'|'pinned_hole'|'sliding_plane'} role
 * @param {number} faceId
 */
export function removeFace(physical, role, faceId) {
  const key =
    role === 'fixed'
      ? 'fixed_faces'
      : role === 'pinned_hole'
        ? 'pinned_hole_faces'
        : role === 'sliding_plane'
          ? 'sliding_plane_faces'
          : 'load_faces';
  return { ...physical, [key]: physical[key].filter((id) => id !== faceId) };
}

/**
 * Remove all faces from every selection role.
 * @param {PhysicalCase} physical
 */
export function clearFaces(physical) {
  return {
    ...physical,
    fixed_faces: [],
    load_faces: [],
    pinned_hole_faces: [],
    sliding_plane_faces: [],
    elastic_supports: [],
    rigid_stops: [],
    screw_mount: null,
    additional_loads: (physical.additional_loads ?? []).map((load) => ({ ...load, faces: [] })),
  };
}

/**
 * Turn local mesh refinement on or off. Refinement is a separate role from the
 * fixed and loaded faces. Enabling starts from no selected faces — it never
 * silently picks one — with defaults derived from the current overall mesh
 * size; disabling records null, the off state in the RunInput contract.
 * @param {PhysicalCase} physical
 * @param {boolean} enabled
 * @returns {PhysicalCase}
 */
export function setRefinementEnabled(physical, enabled) {
  if (enabled === (physical.mesh_refinement !== null)) return physical;
  if (!enabled) return { ...physical, mesh_refinement: null };
  return {
    ...physical,
    mesh_refinement: {
      faces: [],
      size_mm: physical.mesh_mm / 2,
      distance_mm: physical.mesh_mm * 3,
    },
  };
}

/**
 * Toggle one face in the refinement role. Independent of fixed/loaded picks:
 * a face can be fixed or loaded AND refined, and toggling refinement never
 * touches the other roles.
 * @param {PhysicalCase} physical
 * @param {number} faceId
 * @returns {PhysicalCase}
 */
export function toggleRefinedFace(physical, faceId) {
  const refinement = physical.mesh_refinement;
  if (!refinement) return physical;
  const faces = refinement.faces.includes(faceId)
    ? refinement.faces.filter((id) => id !== faceId)
    : [...refinement.faces, faceId];
  return { ...physical, mesh_refinement: { ...refinement, faces } };
}

/**
 * Edit the refinement's numeric values while refinement is enabled; a no-op
 * when refinement is off.
 * @param {PhysicalCase} physical
 * @param {{size_mm?: number, distance_mm?: number}} patch
 * @returns {PhysicalCase}
 */
export function updateRefinement(physical, patch) {
  const refinement = physical.mesh_refinement;
  if (!refinement) return physical;
  const next = { ...refinement };
  if (typeof patch.size_mm === 'number' && Number.isFinite(patch.size_mm)) next.size_mm = patch.size_mm;
  if (typeof patch.distance_mm === 'number' && Number.isFinite(patch.distance_mm)) next.distance_mm = patch.distance_mm;
  return { ...physical, mesh_refinement: next };
}

/* ------------------------------------------------------------------ */
/* Layer-aware setup                                                   */
/* ------------------------------------------------------------------ */

/**
 * The eight directional constants of a layer_model preset, in display order.
 * kind 'positive' values must be finite and > 0; 'poisson' values must be
 * finite within the server's exclusive (-0.99, 0.99) bounds. Positive-definite
 * stability and exact face-normal verification stay server-side.
 */
const LAYER_PROPERTY_DEFS = [
  { key: 'e_in_plane_mpa', label: 'in-plane stiffness', unit: 'MPa', kind: 'positive' },
  { key: 'e_through_mpa', label: 'through-layer stiffness', unit: 'MPa', kind: 'positive' },
  { key: 'nu_in_plane', label: 'in-plane Poisson ratio', kind: 'poisson' },
  { key: 'nu_in_through', label: 'through-layer Poisson ratio', kind: 'poisson' },
  { key: 'g_in_through_mpa', label: 'through-layer shear modulus', unit: 'MPa', kind: 'positive' },
  { key: 'layer_tensile_mpa', label: 'layer opening reference', unit: 'MPa', kind: 'positive' },
  { key: 'layer_shear_mpa', label: 'layer shear strength', unit: 'MPa', kind: 'positive' },
  { key: 'yield_mpa', label: 'yield onset reference', unit: 'MPa', kind: 'positive' },
];

/** @returns {typeof LAYER_PROPERTY_DEFS} display metadata for the eight directional constants */
export function layerPropertyDefs() {
  return LAYER_PROPERTY_DEFS;
}

function finiteVec3(value) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function nonzeroVec3(value) {
  return finiteVec3(value) && Math.hypot(value[0], value[1], value[2]) >= 1e-12;
}

/**
 * The material's directional layer preset, or null when the material carries
 * no layer_model with directional properties (incompatible with layer-aware).
 * @param {MaterialRecord|null} material
 */
export function layerModelPreset(material) {
  const model = material?.layer_model;
  if (!model || typeof model !== 'object') return null;
  if (!model.properties || typeof model.properties !== 'object') return null;
  return model;
}

function copyLayerProperties(source) {
  const properties = {};
  for (const definition of LAYER_PROPERTY_DEFS) {
    const value = source?.[definition.key];
    if (typeof value === 'number' && Number.isFinite(value)) properties[definition.key] = value;
  }
  return properties;
}

/**
 * Turn the layer-aware setup on or off. Enabling starts from the current
 * material's actual directional preset — model id and the eight constants —
 * with NO fabricated bed face; the user picks one afterwards. Disabling
 * records null and never touches ordinary material metadata. When the
 * material has no directional model the record stays pending and validation
 * surfaces a correctable issue (choose a compatible material).
 * @param {PhysicalCase} physical
 * @param {boolean} enabled
 * @returns {PhysicalCase}
 */
export function setLayerAware(physical, enabled) {
  if (!enabled) {
    if (physical.layer_orientation == null) return physical;
    return { ...physical, layer_orientation: null };
  }
  if (physical.layer_orientation) return physical;
  const preset = layerModelPreset(physical.material);
  const orientation = {
    face: null,
    build_direction: null,
    model: preset ? String(preset.model ?? '') || null : null,
    properties: preset ? copyLayerProperties(preset.properties) : null,
  };
  if (preset?.value_basis && typeof preset.value_basis === 'object')
    orientation.value_basis = { ...preset.value_basis };
  if (typeof preset?.source === 'string' && preset.source) orientation.source = preset.source;
  if (typeof preset?.assumptions === 'string' && preset.assumptions)
    orientation.assumptions = preset.assumptions;
  return { ...physical, layer_orientation: orientation };
}

/**
 * Record a real bed-face choice: the CAD face id plus the canonical build
 * direction (pointing away from the print bed) derived from the viewer at pick
 * time. The caller must never pass an invented direction; a null/invalid one
 * leaves the record untouched.
 * @param {PhysicalCase} physical
 * @param {number} faceId
 * @param {number[]} buildDirection
 * @returns {PhysicalCase}
 */
export function applyLayerFace(physical, faceId, buildDirection) {
  const orientation = physical.layer_orientation;
  if (!orientation || !Number.isInteger(faceId) || !nonzeroVec3(buildDirection)) return physical;
  return {
    ...physical,
    layer_orientation: {
      ...orientation,
      face: faceId,
      build_direction: [buildDirection[0], buildDirection[1], buildDirection[2]],
    },
  };
}

/**
 * Explicitly negate the saved build direction. A no-op while no real build
 * direction is recorded.
 * @param {PhysicalCase} physical
 * @returns {PhysicalCase}
 */
export function flipLayerNormal(physical) {
  const orientation = physical.layer_orientation;
  if (!orientation || !nonzeroVec3(orientation.build_direction)) return physical;
  const build_direction = orientation.build_direction.map((component) => -component);
  return { ...physical, layer_orientation: { ...orientation, build_direction } };
}

/**
 * Edit the directional constants while layer-aware is on; a no-op otherwise.
 * Only finite numbers are accepted; range checks stay in validation.
 * @param {PhysicalCase} physical
 * @param {Record<string, number>} patch
 * @returns {PhysicalCase}
 */
export function updateLayerProperties(physical, patch) {
  const orientation = physical.layer_orientation;
  if (!orientation) return physical;
  const properties = { ...(orientation.properties ?? {}) };
  let touched = false;
  for (const definition of LAYER_PROPERTY_DEFS) {
    const value = patch[definition.key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      properties[definition.key] = value;
      touched = true;
    }
  }
  if (!touched) return physical;
  return { ...physical, layer_orientation: { ...orientation, properties } };
}

/**
 * Apply a deliberately chosen material to an already layer-aware setup: the
 * directional model id, constants, and preset provenance are refreshed from
 * the new preset so prior constants never mix with a new material identity.
 * The bed face and its real normal are geometry, so they are kept. When the
 * new material has no directional model the constants are cleared instead of
 * carried over, and validation asks for a compatible material.
 * @param {PhysicalCase} physical
 * @param {MaterialRecord} material the newly applied material record
 * @returns {PhysicalCase}
 */
export function refreshLayerMaterial(physical, material) {
  const orientation = physical.layer_orientation;
  if (!orientation) return physical;
  const preset = layerModelPreset(material);
  if (!preset) {
    const cleared = { ...orientation, model: null, properties: null };
    delete cleared.value_basis;
    delete cleared.source;
    delete cleared.assumptions;
    return { ...physical, layer_orientation: cleared };
  }
  const refreshed = {
    ...orientation,
    model: String(preset.model ?? '') || null,
    properties: copyLayerProperties(preset.properties),
  };
  if (preset.value_basis && typeof preset.value_basis === 'object')
    refreshed.value_basis = { ...preset.value_basis };
  else delete refreshed.value_basis;
  if (typeof preset.source === 'string' && preset.source) refreshed.source = preset.source;
  else delete refreshed.source;
  if (typeof preset.assumptions === 'string' && preset.assumptions)
    refreshed.assumptions = preset.assumptions;
  else delete refreshed.assumptions;
  return { ...physical, layer_orientation: refreshed };
}

/**
 * Deeply retain a real saved bed face and normal. Directional model id or
 * properties may still be pending while the material is incompatible; they
 * stay null rather than being invented. Provenance and the server-saved
 * bed_point are kept when present.
 * @param {unknown} value
 * @returns {LayerOrientation|null}
 */
function layerOrientationOrNull(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.face !== 'number' || !Number.isInteger(value.face) || value.face < 0) return null;
  if (!nonzeroVec3(value.build_direction)) return null;
  const model = typeof value.model === 'string' && value.model ? value.model : null;
  const properties =
    value.properties && typeof value.properties === 'object'
      ? copyLayerProperties(value.properties)
      : null;
  // Keep a genuine picked frame even while its material is incompatible, so
  // choosing a directional preset later does not silently discard that edit.
  const record = { face: value.face, build_direction: [...value.build_direction], model, properties };
  if (finiteVec3(value.bed_point)) record.bed_point = [...value.bed_point];
  if (value.print_configuration && typeof value.print_configuration === 'object')
    record.print_configuration = { ...value.print_configuration };
  // Canonical runs save per-value provenance inside properties; draft presets
  // retain it alongside. Prefer the canonical nested record when both exist.
  const savedBasis = value.properties?.value_basis ?? value.value_basis;
  if (savedBasis && typeof savedBasis === 'object') {
    const basis = {};
    for (const [key, text] of Object.entries(savedBasis))
      if (typeof text === 'string' && text) basis[key] = text;
    if (Object.keys(basis).length) record.value_basis = basis;
  }
  if (typeof value.source === 'string' && value.source) record.source = value.source;
  if (typeof value.assumptions === 'string' && value.assumptions) record.assumptions = value.assumptions;
  return record;
}

/**
 * The physical record as the server draft contract accepts it: a pending
 * layer_orientation without a chosen bed face is stripped to null. A genuine
 * face and normal survive while material constants are pending; submission
 * still requires a compatible directional material and stable properties.
 * @param {PhysicalCase} physical
 * @returns {PhysicalCase}
 */
export function physicalForSave(physical) {
  const orientation = physical.layer_orientation;
  const hasRealFrame = orientation &&
    Number.isInteger(orientation.face) && orientation.face >= 0 && nonzeroVec3(orientation.build_direction);
  const assignments = Object.fromEntries(
    Object.entries(physical.assembly_assignments ?? {}).map(([id, assignment]) => [id, {
      ...assignment,
      print_configuration: printSettingsOf(
        assignment.print_configuration ?? assignment.layer_orientation?.print_configuration,
      ),
    }]),
  );
  return setupRecord({
    ...physical,
    assembly_assignments: assignments,
    layer_orientation: hasRealFrame
      ? { ...orientation, print_configuration: printSettingsOf(orientation.print_configuration) }
      : null,
  });
}

/**
 * Compact layer-aware summary for receipts and the sub-bar, or null when the
 * setup is ordinary isotropic.
 * @param {PhysicalCase|null} physical
 * @returns {string|null}
 */
export function layerAwareText(physical) {
  const orientation = physical?.layer_orientation;
  if (!orientation) return null;
  return Number.isInteger(orientation.face)
    ? `layer-aware · print-bed face ${orientation.face}`
    : 'layer-aware · no print-bed face yet';
}

/* ------------------------------------------------------------------ */
/* Offset shaft/bore load                                              */
/* ------------------------------------------------------------------ */

/**
 * Shoulder seat contact of the offset case. seat_planes stays empty on the
 * draft: the server derives the canonical contact planes from the origin,
 * half widths, and bore-axis cross vectors at submission, and may enrich the
 * seat point/normal from the actual face triangles.
 * @typedef {Object} OffsetBearing
 * @property {number[]} seat_faces flat CAD face ids forming the shoulder
 * @property {Array} seat_planes server-canonical contact planes (draft keeps [])
 * @property {number[]} bore_quarters contact quarter indices (0..3)
 * @property {number} bore_rotation_deg contact plane rotation about the bore
 * @property {number} bore_radius_mm real fitted bore radius
 * @property {number} seat_half_width_mm
 * @property {number} seat_half_height_mm
 * @property {number[]|null} seat_point shoulder face center from the real face
 * @property {number[]|null} seat_normal shoulder face normal from the real face
 * @property {{face: number|null, length_mm: number, capture_mm: number}|null} tail
 */

/**
 * Articulated offset assembly anchored in one real mounting bore. The frame
 * (origin/other_end/axis) always comes from the server's bore fit over the
 * selected connected cylindrical faces — never from the DOM or an invention.
 * @typedef {Object} OffsetLoadSpec
 * @property {number[]|null} origin bore end the assembly starts at
 * @property {number[]|null} other_end opposite bore end
 * @property {number[]|null} axis bore direction (nonzero once confirmed)
 * @property {number[]} lengths_mm one to three positive arm lengths
 * @property {number[]} angles_deg count−1 joint angles (0..180)
 * @property {number[]} bend_sides ±1 per joint (record length 2)
 * @property {number} rotation_deg arm plane rotation about the bore
 * @property {OffsetBearing|null} bearing shoulder contact; null until picked
 * @property {number} [bore_radius_mm] real radius kept while bearing is pending
 * @property {string} [bore_model_id] model id the frame was confirmed for
 * @property {number[]} [bore_faces] connected CAD face ids used by that fit
 */

/**
 * Pending offset record after the explicit arrangement choice: a one-arm
 * starting assembly with no invented bore frame, contact, or tail.
 * @returns {OffsetLoadSpec}
 */
export function pendingOffsetLoad() {
  return {
    origin: null,
    other_end: null,
    axis: null,
    lengths_mm: [10],
    angles_deg: [],
    bend_sides: [1, 1],
    rotation_deg: 0,
    bearing: null,
  };
}

/**
 * Choose the load arrangement without changing the selected solver. Pressure
 * can never start an offset case; adapter compatibility is derived from the
 * completed physical setup beside Calculate instead.
 * @param {PhysicalCase} physical
 * @param {boolean} enabled
 * @returns {PhysicalCase}
 */
export function setOffsetMode(physical, enabled) {
  if (enabled) {
    if (!['force', 'mass'].includes(physical.load_kind)) return physical;
    if (physical.offset_load) return physical;
    return { ...physical, offset_load: pendingOffsetLoad() };
  }
  if (!physical.offset_load) return physical;
  return { ...physical, offset_load: null };
}

function finiteNumberList(value) {
  return Array.isArray(value)
    ? value.filter((entry) => typeof entry === 'number' && Number.isFinite(entry))
    : [];
}

/** @returns {OffsetBearing|null} */
function offsetBearingOrNull(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return {
    seat_faces: intList(value.seat_faces),
    seat_planes: Array.isArray(value.seat_planes) ? value.seat_planes : [],
    bore_quarters: intList(value.bore_quarters).filter(
      (quarter) => quarter >= 0 && quarter <= 3,
    ),
    bore_rotation_deg: finiteOr(value.bore_rotation_deg, 0),
    bore_radius_mm: finiteOr(value.bore_radius_mm, 0),
    seat_half_width_mm: finiteOr(value.seat_half_width_mm, 0),
    seat_half_height_mm: finiteOr(value.seat_half_height_mm, 0),
    seat_point: finiteVec3(value.seat_point) ? [...value.seat_point] : null,
    seat_normal: finiteVec3(value.seat_normal) ? [...value.seat_normal] : null,
    tail: offsetTailOrNull(value.tail),
  };
}

/** @returns {{face: number|null, length_mm: number, capture_mm: number}|null} */
function offsetTailOrNull(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return {
    face: Number.isInteger(value.face) && value.face >= 0 ? value.face : null,
    length_mm: finiteOr(value.length_mm, 0),
    capture_mm: finiteOr(value.capture_mm, 0),
  };
}

/**
 * @param {unknown} value
 * @returns {OffsetLoadSpec|null} the record with guaranteed field shapes; a
 *   pending frame keeps null points so editing never loses partial work
 */
function offsetLoadOrNull(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const spec = {
    origin: finiteVec3(value.origin) ? [...value.origin] : null,
    other_end: finiteVec3(value.other_end) ? [...value.other_end] : null,
    axis: finiteVec3(value.axis) ? [...value.axis] : null,
    lengths_mm: finiteNumberList(value.lengths_mm),
    angles_deg: finiteNumberList(value.angles_deg),
    bend_sides: (Array.isArray(value.bend_sides) ? value.bend_sides : [])
      .slice(0, 2)
      .map((side) => (side === -1 ? -1 : 1)),
    rotation_deg: finiteOr(value.rotation_deg, 0),
    bearing: offsetBearingOrNull(value.bearing),
  };
  if (typeof value.bore_radius_mm === 'number' && Number.isFinite(value.bore_radius_mm))
    spec.bore_radius_mm = value.bore_radius_mm;
  if (typeof value.bore_model_id === 'string' && value.bore_model_id)
    spec.bore_model_id = value.bore_model_id;
  if (Array.isArray(value.bore_faces)) spec.bore_faces = intList(value.bore_faces);
  return spec;
}

/**
 * The stored spec once its real bore frame and arms are complete, shaped for
 * viewer display and guidance previews; null while any part is pending.
 * @param {OffsetLoadSpec|unknown} spec
 * @returns {OffsetLoadSpec|null}
 */
export function viewerOffsetSpec(spec) {
  const record = offsetLoadOrNull(spec);
  if (!record) return null;
  if (!nonzeroVec3(record.axis) || !finiteVec3(record.origin) || !finiteVec3(record.other_end))
    return null;
  if (!record.lengths_mm.length || record.lengths_mm.length > 3) return null;
  if (record.lengths_mm.some((length) => !(length > 0))) return null;
  if (record.angles_deg.length !== record.lengths_mm.length - 1) return null;
  if (record.angles_deg.some((angle) => angle < 0 || angle > 180)) return null;
  return record;
}

function normalizeVec3(vector) {
  const length = Math.hypot(vector[0], vector[1], vector[2]);
  return vector.map((component) => component / length);
}

/**
 * Store the real bore frame returned by POST /api/models/{id}/offset-bore.
 * The origin/other_end come from the actual bore ends and the axis from the
 * actual fit; the radius is kept until a bearing record exists. A malformed
 * response leaves the record untouched — nothing is invented.
 * @param {PhysicalCase} physical
 * @param {{axis: number[], ends: number[][], radius_mm: number}} frame
 * @param {string} [modelId] model id the frame was confirmed for
 * @returns {PhysicalCase}
 */
export function applyBoreFrame(physical, frame, modelId) {
  if (!frame || typeof frame !== 'object') return physical;
  const ends =
    Array.isArray(frame.ends) && frame.ends.length === 2 && frame.ends.every(finiteVec3)
      ? frame.ends
      : null;
  const radius =
    typeof frame.radius_mm === 'number' && Number.isFinite(frame.radius_mm) && frame.radius_mm > 0
      ? frame.radius_mm
      : null;
  if (!nonzeroVec3(frame.axis) || !ends || !radius) return physical;
  const spec = physical.offset_load ? offsetLoadOrNull(physical.offset_load) : pendingOffsetLoad();
  const previousOrigin = spec.origin;
  const previousEnd = spec.other_end;
  const previousAxis = spec.axis;
  const sameValue = (a, b) =>
    Array.isArray(a) && a.length === b.length && a.every((value, index) => Math.abs(value - b[index]) < 1e-6);
  const next = {
    ...spec,
    origin: [...ends[1]],
    other_end: [...ends[0]],
    axis: normalizeVec3(frame.axis),
    bore_radius_mm: radius,
    bore_faces: physical.load_faces.slice().sort((a, b) => a - b),
  };
  const hadCompleteFrame =
    nonzeroVec3(previousAxis) && finiteVec3(previousOrigin) && finiteVec3(previousEnd);
  const sameFrame =
    hadCompleteFrame &&
    sameValue(previousOrigin, next.origin) &&
    sameValue(previousEnd, next.other_end) &&
    sameValue(previousAxis, next.axis);
  if (next.bearing && hadCompleteFrame && !sameFrame) {
    // A changed bore cannot inherit the previous shoulder/radius/contact fit.
    next.bearing = null;
  } else if (next.bearing) {
    const pending = next.bearing;
    next.bearing = { ...pending, seat_planes: [] };
    // Preserve deliberate contact extents even on a first fit; only missing
    // or invalid values derive from the newly confirmed real radius.
    if (!(pending.seat_half_width_mm > 0)) next.bearing.seat_half_width_mm = radius * 1.5;
    if (!(pending.seat_half_height_mm > 0)) next.bearing.seat_half_height_mm = radius * 1.5;
    next.bearing.bore_radius_mm = radius;
  }
  if (typeof modelId === 'string' && modelId) next.bore_model_id = modelId;
  return { ...physical, offset_load: next };
}

/** Invalidate a fit after the selected bore faces or geometry changes. */
export function invalidateBoreFrame(physical) {
  const spec = physical.offset_load;
  if (!spec) return physical;
  const next = { ...spec, origin: null, other_end: null, axis: null, bearing: null, bore_faces: [] };
  delete next.bore_model_id;
  delete next.bore_radius_mm;
  return { ...physical, offset_load: next };
}

/**
 * Explicitly negate the bore direction and swap the frame ends. A no-op while
 * no real frame is recorded.
 * @param {PhysicalCase} physical
 * @returns {PhysicalCase}
 */
export function flipBoreDirection(physical) {
  const spec = physical.offset_load;
  if (!spec || !nonzeroVec3(spec.axis) || !finiteVec3(spec.origin) || !finiteVec3(spec.other_end))
    return physical;
  return {
    ...physical,
    offset_load: {
      ...spec,
      axis: spec.axis.map((component) => -component),
      origin: [...spec.other_end],
      other_end: [...spec.origin],
    },
  };
}

/**
 * Edit the offset assembly's editable values (arms, joint angles, bend sides,
 * rotation). Unknown or malformed patches change nothing.
 * @param {PhysicalCase} physical
 * @param {{lengths_mm?: number[], angles_deg?: number[], bend_sides?: number[],
 *          rotation_deg?: number}} patch
 * @returns {PhysicalCase}
 */
export function updateOffsetSpec(physical, patch) {
  const spec = physical.offset_load;
  if (!spec) return physical;
  const next = { ...spec };
  let touched = false;
  if (Array.isArray(patch.lengths_mm)) {
    const lengths = patch.lengths_mm
      .filter((entry) => typeof entry === 'number' && Number.isFinite(entry))
      .slice(0, 3);
    if (lengths.length) {
      next.lengths_mm = lengths;
      touched = true;
    }
  }
  if (Array.isArray(patch.angles_deg)) {
    next.angles_deg = patch.angles_deg
      .filter((entry) => typeof entry === 'number' && Number.isFinite(entry))
      .slice(0, 2);
    touched = true;
  }
  if (Array.isArray(patch.bend_sides)) {
    next.bend_sides = patch.bend_sides.slice(0, 2).map((side) => (side === -1 ? -1 : 1));
    touched = true;
  }
  if (typeof patch.rotation_deg === 'number' && Number.isFinite(patch.rotation_deg)) {
    next.rotation_deg = patch.rotation_deg;
    touched = true;
  }
  return touched ? { ...physical, offset_load: next } : physical;
}

/** Add a third arm (10 mm, 90° joint, +1 side as editable starting values). */
export function addOffsetArm(physical) {
  const spec = physical.offset_load;
  if (!spec || spec.lengths_mm.length >= 3) return physical;
  const sides = [...(spec.bend_sides ?? [])];
  while (sides.length < 2) sides.push(1);
  return {
    ...physical,
    offset_load: {
      ...spec,
      lengths_mm: [...spec.lengths_mm, 10],
      angles_deg: [...(spec.angles_deg ?? []), 90],
      bend_sides: sides.slice(0, 2),
    },
  };
}

/** Remove the last arm and its joint. */
export function removeOffsetArm(physical) {
  const spec = physical.offset_load;
  if (!spec || spec.lengths_mm.length <= 1) return physical;
  const angles = [...(spec.angles_deg ?? [])];
  angles.pop();
  return {
    ...physical,
    offset_load: {
      ...spec,
      lengths_mm: spec.lengths_mm.slice(0, -1),
      angles_deg: angles,
    },
  };
}

/**
 * Record a real flat shoulder face with its actual viewer normal and the
 * face's actual center. Defaults derive from the real fitted radius; bore
 * quarters and tail edits already made are kept.
 * @param {PhysicalCase} physical
 * @param {number} faceId
 * @param {number[]} normal actual face normal from the viewer
 * @param {number[]} center actual face center from the model metadata
 * @returns {PhysicalCase}
 */
export function applyShoulderFace(physical, faceId, normal, center) {
  const spec = physical.offset_load;
  if (!spec || !Number.isInteger(faceId) || faceId < 0) return physical;
  if (!nonzeroVec3(normal) || !finiteVec3(center)) return physical;
  const previous = spec.bearing;
  const radius = typeof spec.bore_radius_mm === 'number' && spec.bore_radius_mm > 0
    ? spec.bore_radius_mm
    : 0;
  const halfSize = radius > 0 ? radius * 1.5 : 0;
  return {
    ...physical,
    offset_load: {
      ...spec,
      bearing: {
        seat_faces: [faceId],
        seat_planes: [],
        bore_quarters: previous?.bore_quarters ?? [0, 1, 2, 3],
        bore_rotation_deg: previous?.bore_rotation_deg ?? 0,
        bore_radius_mm: previous?.bore_radius_mm ?? radius,
        seat_half_width_mm: previous?.seat_half_width_mm ?? halfSize,
        seat_half_height_mm: previous?.seat_half_height_mm ?? halfSize,
        seat_point: [...center],
        seat_normal: [...normal],
        tail: previous?.tail ?? null,
      },
    },
  };
}

/** Clear the shoulder and its contact configuration. */
export function clearShoulderFace(physical) {
  const spec = physical.offset_load;
  if (!spec?.bearing) return physical;
  return { ...physical, offset_load: { ...spec, bearing: null } };
}

/**
 * Edit shoulder contact values while a shoulder exists: distinct bore
 * quarters (0..3), contact plane rotation, and seat half sizes.
 * @param {PhysicalCase} physical
 * @param {{bore_quarters?: number[], bore_rotation_deg?: number,
 *          seat_half_width_mm?: number, seat_half_height_mm?: number}} patch
 * @returns {PhysicalCase}
 */
export function updateBearing(physical, patch) {
  const bearing = physical.offset_load?.bearing;
  if (!bearing) return physical;
  const next = { ...bearing };
  let touched = false;
  if (Array.isArray(patch.bore_quarters)) {
    next.bore_quarters = [
      ...new Set(
        patch.bore_quarters.filter(
          (quarter) => Number.isInteger(quarter) && quarter >= 0 && quarter <= 3,
        ),
      ),
    ].sort((a, b) => a - b);
    touched = true;
  }
  for (const key of ['bore_rotation_deg', 'seat_half_width_mm', 'seat_half_height_mm']) {
    const value = patch[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      next[key] = value;
      touched = true;
    }
  }
  return touched
    ? { ...physical, offset_load: { ...physical.offset_load, bearing: next } }
    : physical;
}

/**
 * Compute the shaft bore depth (mm) measured from the shoulder entrance plane
 * to the far end of the bore along `-axis`. Matches `pc/shaft_bearing.py`.
 */
export function shaftBoreDepthMm(spec) {
  if (!spec || !Array.isArray(spec.axis) || !Array.isArray(spec.origin) || !Array.isArray(spec.other_end)) {
    return 0;
  }
  const norm = (v) => {
    const len = Math.hypot(v[0], v[1], v[2]);
    return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : null;
  };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const axis = norm(spec.axis);
  if (!axis) return 0;
  const origin = spec.origin;
  const seatPoint = spec.bearing?.seat_point ?? origin;
  const seatNormal = norm(spec.bearing?.seat_normal ?? axis) ?? axis;
  const denom = dot(seatNormal, axis);
  const shift = Math.abs(denom) > 0.1
    ? dot(seatNormal, [seatPoint[0] - origin[0], seatPoint[1] - origin[1], seatPoint[2] - origin[2]]) / denom
    : 0;
  const entrance = [origin[0] + axis[0] * shift, origin[1] + axis[1] * shift, origin[2] + axis[2] * shift];
  const other = spec.other_end;
  return Math.max(0, dot([entrance[0] - other[0], entrance[1] - other[1], entrance[2] - other[2]], axis));
}

/**
 * Measure how a CAD face sits relative to the extended shaft cylinder past the
 * bore along `-axis` from the shoulder entrance plane.
 * Returns `{ minMm, maxMm, firstOverlapMm, fitLengthMm }` or null.
 * `fitLengthMm` stops just before geometric penetration whenever the face
 * curves into the shaft cylinder, or reaches the far edge of clear candidate
 * contact otherwise.
 */
export function shaftFaceReachMm(spec, model, faceId, captureMm = 2, orientation = null) {
  if (!spec || !model || !Number.isInteger(faceId)) return null;
  const toStudy = (p) => (
    orientation
      ? orientedPoint(orientation.rotation, orientation.source_center_mm, p, orientationStudyOffset(orientation))
      : p
  );
  const norm = (v) => {
    const len = Math.hypot(v[0], v[1], v[2]);
    return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : null;
  };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mid = (a, b) => [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5, (a[2] + b[2]) * 0.5];
  const cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const axis = norm(spec.axis);
  if (!axis || !Array.isArray(spec.origin)) return null;
  const origin = spec.origin;
  const seatPoint = spec.bearing?.seat_point ?? origin;
  const seatNormal = norm(spec.bearing?.seat_normal ?? axis) ?? axis;
  const denom = dot(seatNormal, axis);
  const shift = Math.abs(denom) > 0.1
    ? dot(seatNormal, sub(seatPoint, origin)) / denom
    : 0;
  const entrance = [origin[0] + axis[0] * shift, origin[1] + axis[1] * shift, origin[2] + axis[2] * shift];
  const boreDepth = shaftBoreDepthMm(spec);
  const radius = Number(spec.bearing?.bore_radius_mm ?? 0);
  const margin = Math.max(0.5, Number.isFinite(captureMm) && captureMm > 0 ? captureMm : 2);

  let minMm = Infinity;
  let maxMm = -Infinity;
  let firstOverlapMm = Infinity;
  let maxClearCandidateMm = -Infinity;
  const pts = model.points;
  const tris = model.triangles;
  const faceIds = model.face_ids;
  if (Array.isArray(pts) && Array.isArray(tris) && Array.isArray(faceIds)) {
    for (let i = 0; i < faceIds.length; i += 1) {
      if (faceIds[i] !== faceId) continue;
      const [ia, ib, ic] = tris[i];
      if (!pts[ia] || !pts[ib] || !pts[ic]) continue;
      const a = toStudy(pts[ia]);
      const b = toStudy(pts[ib]);
      const c = toStudy(pts[ic]);
      for (const p of [a, b, c]) {
        const depth = -dot(sub(p, entrance), axis);
        if (depth < minMm) minMm = depth;
        if (depth > maxMm) maxMm = depth;
      }
      if (!(radius > 0)) continue;
      const ab = mid(a, b);
      const bc = mid(b, c);
      const ca = mid(c, a);
      for (const [v0, v1, v2] of [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]) {
        const center = [
          (v0[0] + v1[0] + v2[0]) / 3,
          (v0[1] + v1[1] + v2[1]) / 3,
          (v0[2] + v1[2] + v2[2]) / 3,
        ];
        const rel = sub(center, entrance);
        const depth = -dot(rel, axis);
        if (depth < boreDepth) continue;
        const radial = [
          rel[0] + depth * axis[0],
          rel[1] + depth * axis[1],
          rel[2] + depth * axis[2],
        ];
        const distance = Math.hypot(radial[0], radial[1], radial[2]);
        if (distance < 1e-9 || distance > radius + margin) continue;
        const n = norm(cross(sub(v1, v0), sub(v2, v0)));
        if (!n) continue;
        const radialUnit = [radial[0] / distance, radial[1] / distance, radial[2] / distance];
        if (dot(n, radialUnit) >= -0.2) continue;
        // Target strict zero penetration: catch any inward-facing subtriangle
        // whose centroid or vertices enter inside the shaft cylinder radius.
        let subOverlaps = distance < radius;
        let subMinDepth = depth;
        if (subOverlaps) {
          for (const v of [v0, v1, v2]) {
            const vRel = sub(v, entrance);
            const vDepth = -dot(vRel, axis);
            const vRad = [
              vRel[0] + vDepth * axis[0],
              vRel[1] + vDepth * axis[1],
              vRel[2] + vDepth * axis[2],
            ];
            if (vDepth >= boreDepth && Math.hypot(vRad[0], vRad[1], vRad[2]) < radius && vDepth < subMinDepth) {
              subMinDepth = vDepth;
            }
          }
          if (subMinDepth < firstOverlapMm) firstOverlapMm = subMinDepth;
        } else {
          for (const v of [v0, v1, v2]) {
            const vRel = sub(v, entrance);
            const vDepth = -dot(vRel, axis);
            const vRad = [
              vRel[0] + vDepth * axis[0],
              vRel[1] + vDepth * axis[1],
              vRel[2] + vDepth * axis[2],
            ];
            if (vDepth >= boreDepth && Math.hypot(vRad[0], vRad[1], vRad[2]) < radius) {
              subOverlaps = true;
              if (vDepth < firstOverlapMm) firstOverlapMm = vDepth;
            }
          }
          if (!subOverlaps && depth > maxClearCandidateMm) {
            maxClearCandidateMm = depth;
          }
        }
      }
    }
  }
  if (!Number.isFinite(maxMm)) {
    const face = model.faces?.find((entry) => entry.id === faceId);
    if (!Array.isArray(face?.center)) return null;
    const d = -dot(sub(toStudy(face.center), entrance), axis);
    minMm = d;
    maxMm = d;
  }
  let fitLengthMm = null;
  if (Number.isFinite(firstOverlapMm) && firstOverlapMm > boreDepth) {
    // Stop strictly before the first zero-penetration touch depth (stepping to 0.1 mm).
    let candidate = Math.floor(firstOverlapMm * 10) / 10;
    if (candidate >= firstOverlapMm) candidate = Math.round((candidate - 0.1) * 10) / 10;
    fitLengthMm = Math.max(Math.round((boreDepth + 0.1) * 10) / 10, candidate);
  } else if (Number.isFinite(maxClearCandidateMm) && maxClearCandidateMm > boreDepth) {
    fitLengthMm = Math.ceil(maxClearCandidateMm * 10) / 10;
  } else if (maxMm > boreDepth) {
    fitLengthMm = Math.ceil(maxMm * 10) / 10;
  }
  return {
    minMm,
    maxMm,
    firstOverlapMm: Number.isFinite(firstOverlapMm) ? firstOverlapMm : null,
    fitLengthMm,
  };
}

/**
 * Turn optional shaft-end contact on or off. Enabling seeds a visible reach
 * past the bore and a 2 mm radial search margin so the 3D shaft ghost appears
 * immediately instead of hiding behind 0 mm defaults.
 * @param {PhysicalCase} physical
 * @param {boolean} enabled
 * @returns {PhysicalCase}
 */
export function setTailEnabled(physical, enabled) {
  const bearing = physical.offset_load?.bearing;
  if (!bearing || enabled === (bearing.tail !== null)) return physical;
  const boreDepth = shaftBoreDepthMm(physical.offset_load);
  const defaultLength = Math.round((boreDepth + Math.max(boreDepth * 0.6, 10)) * 10) / 10;
  const tail = enabled ? { face: null, length_mm: defaultLength, capture_mm: 2 } : null;
  return {
    ...physical,
    offset_load: { ...physical.offset_load, bearing: { ...bearing, tail } },
  };
}

/** Record an actual tail-bearing CAD face id and auto-fit reach on first pick if needed. */
export function setTailFace(physical, faceId, model = null) {
  const tail = physical.offset_load?.bearing?.tail;
  if (!tail || !Number.isInteger(faceId) || faceId < 0) return physical;
  const nextTail = { ...tail, face: faceId };
  const boreDepth = shaftBoreDepthMm(physical.offset_load);
  if (!(nextTail.capture_mm > 0)) nextTail.capture_mm = 2;
  if (model) {
    const reach = shaftFaceReachMm(physical.offset_load, model, faceId, nextTail.capture_mm, physical.part_orientation);
    if (reach && reach.fitLengthMm != null && reach.fitLengthMm > boreDepth) {
      if (
        tail.face === null ||
        nextTail.length_mm <= boreDepth + 0.5 ||
        nextTail.length_mm < reach.minMm ||
        (reach.firstOverlapMm != null && nextTail.length_mm > reach.firstOverlapMm)
      ) {
        nextTail.length_mm = reach.fitLengthMm;
      }
    }
  }
  return {
    ...physical,
    offset_load: {
      ...physical.offset_load,
      bearing: { ...physical.offset_load.bearing, tail: nextTail },
    },
  };
}

/** Clear the tail face (the tail contact itself stays enabled). */
export function clearTailFace(physical) {
  const tail = physical.offset_load?.bearing?.tail;
  if (!tail || tail.face === null) return physical;
  return {
    ...physical,
    offset_load: {
      ...physical.offset_load,
      bearing: { ...physical.offset_load.bearing, tail: { ...tail, face: null } },
    },
  };
}

/** Edit the tail's insertion length and contact search distance. */
export function updateTail(physical, patch) {
  const tail = physical.offset_load?.bearing?.tail;
  if (!tail) return physical;
  const next = { ...tail };
  let touched = false;
  for (const key of ['length_mm', 'capture_mm']) {
    const value = patch[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      next[key] = value;
      touched = true;
    }
  }
  if (!touched) return physical;
  return {
    ...physical,
    offset_load: {
      ...physical.offset_load,
      bearing: { ...physical.offset_load.bearing, tail: next },
    },
  };
}

/**
 * Canonical surface force in newtons: the explicit direction normalized and
 * scaled by amount × multiplier, with mass kinds converted through standard
 * gravity — exactly the resultant the server distributes over the bore.
 * @param {PhysicalCase} physical
 * @returns {number[]}
 */
export function surfaceForceVector(physical) {
  const length = norm(physical.direction);
  if (length < 1e-12) return [0, 0, 0];
  const scale =
    (physical.amount * physical.multiplier * (physical.load_kind === 'mass' ? GRAVITY_M_S2 : 1)) /
    length;
  return physical.direction.map((component) => component * scale);
}

/**
 * Concise offset summary for receipts and the sub-bar, or null for the direct
 * arrangement, e.g. "offset 15/10/5 mm · 90/90° · rot -90°".
 * @param {PhysicalCase|null} physical
 * @returns {string|null}
 */
export function offsetLoadText(physical) {
  const spec = physical?.offset_load;
  if (!spec) return null;
  const lengths = (spec.lengths_mm ?? []).map((value) => formatNumber(value)).join('/');
  const angles = (spec.angles_deg ?? []).map((value) => formatNumber(value)).join('/');
  return `offset ${lengths || '—'} mm${angles ? ` · ${angles}°` : ''} · rot ${formatNumber(spec.rotation_deg)}°`;
}

/**
 * Adapter-only restrictions, shared by the solver picker and final validation.
 * Physical setup remains editable before a compatible adapter is available.
 * @param {PhysicalCase} physical
 * @returns {string[]}
 */
function solverConfigurationIssues(physical, rules) {
  return solverCompatibilityIssues(physical, physical.solver, rules).map((issue) => issue.message);
}

/**
 * Project every advertised adapter against the current physical settings.
 * Choices stay visible but disabled when incompatible or locally unavailable;
 * no physical setting or selected solver is changed as a side effect.
 * @param {PhysicalCase} physical
 * @param {Array<{id: string, name?: string, available?: boolean}>|{solvers?: Array, compatibility?: Object}} capabilities
 * @returns {Array<{value: string, label: string, available: boolean,
 *   compatible: boolean, disabled: boolean, reason: string}>}
 */
export function solverChoices(physical, capabilities = []) {
  // Accept both a bare solver list (minimal fixtures) and a full
  // /api/capabilities payload whose compatibility contract is evaluated
  // directly without mutating global rules. Availability stays on each solver entry.
  const rules = capabilities && !Array.isArray(capabilities) ? capabilities : undefined;
  const solverList = Array.isArray(capabilities)
    ? capabilities
    : Array.isArray(capabilities?.solvers)
      ? capabilities.solvers
      : [];
  const choices = solverList.map((solver) => {
    const incompatibility = solverConfigurationIssues({ ...physical, solver: solver.id }, rules)[0] ?? null;
    const available = solver.available === true;
    const reason = available
      ? incompatibility ?? ''
      : `${solver.name || solver.id} is not installed or available.`;
    return {
      value: solver.id,
      label: solver.name || solver.id,
      available,
      compatible: incompatibility === null,
      disabled: !available || incompatibility !== null,
      reason,
    };
  });
  if (physical.solver && !choices.some((choice) => choice.value === physical.solver)) {
    choices.push({
      value: physical.solver,
      label: physical.solver,
      available: false,
      compatible: false,
      disabled: true,
      reason: 'The selected solver is not advertised by this server.',
    });
  }
  return choices;
}

/**
 * Offset-arrangement pre-submit feedback. Mirrors the server's own checks so
 * obviously incomplete setups never spend a solver slot; the server stays
 * authoritative for the bore fit, shoulder plane, and contact equilibrium.
 * Adapter compatibility is handled separately by solverConfigurationIssues.
 */
function offsetIssues(physical, spec, context, issues) {
  if (!['force', 'mass'].includes(physical.load_kind))
    issues.push('Offset loads require an object weight or force.');
  const faces = context.faces ?? [];
  for (const faceId of physical.load_faces) {
    const face = faces.find((entry) => entry?.id === faceId);
    if (!face)
      issues.push(
        `Bore face ${faceId} does not belong to this geometry; pick faces from the current model.`,
      );
    else if (face.type !== 'Cylinder')
      issues.push(
        `Bore face ${faceId} is not cylindrical; select the connected cylindrical faces of one bore.`,
      );
  }
  if (Array.isArray(spec.bore_faces) && spec.bore_faces.length) {
    const selected = physical.load_faces.slice().sort((a, b) => a - b);
    const confirmed = spec.bore_faces.slice().sort((a, b) => a - b);
    if (selected.length !== confirmed.length || selected.some((face, i) => face !== confirmed[i]))
      issues.push('The bore faces changed. Re-confirm the bore frame before submitting.');
  }
  if (!nonzeroVec3(spec.axis) || !finiteVec3(spec.origin) || !finiteVec3(spec.other_end))
    issues.push('Confirm the bore frame from the selected bore faces before submitting.');
  const lengths = spec.lengths_mm ?? [];
  if (!lengths.length || lengths.length > 3) issues.push('Use one to three offset arm lengths.');
  if (lengths.some((length) => !(length > 0)))
    issues.push('Enter offset arm lengths greater than zero.');
  const angles = spec.angles_deg ?? [];
  if (angles.length !== Math.max(0, lengths.length - 1))
    issues.push('Enter a joint angle for each arm joint.');
  if (angles.some((angle) => angle < 0 || angle > 180))
    issues.push('Joint angles must be between 0° and 180°.');
  if ((spec.bend_sides ?? []).some((side) => side !== 1 && side !== -1))
    issues.push('Choose a bend side (+1 or −1) for each arm joint.');
  const bearing = spec.bearing;
  if (!bearing || !bearing.seat_faces.length) {
    issues.push('Select a flat shaft shoulder face at one end of the bore.');
    return;
  }
  for (const seatFace of bearing.seat_faces) {
    const face = faces.find((entry) => entry?.id === seatFace);
    if (!face)
      issues.push(`Shoulder face ${seatFace} does not belong to this geometry.`);
    else if (face.type !== 'Plane')
      issues.push('The shaft shoulder must be a flat (Plane) CAD face.');
  }
  const mountFaceIds = clampFaces(physical.screw_mount);
  if (
    bearing.seat_faces.some(
      (faceId) =>
        physical.fixed_faces.includes(faceId) ||
        physical.load_faces.includes(faceId) ||
        physical.pinned_hole_faces.includes(faceId) ||
        physical.sliding_plane_faces.includes(faceId) ||
        mountFaceIds.includes(faceId),
    )
  )
    issues.push(
      'The shoulder face must be separate from fixed, screw mount, pinned hole, sliding plane, and loaded faces.',
    );
  if (!(bearing.bore_radius_mm > 0)) issues.push('Confirm the bore to record its real radius.');
  if (!(bearing.seat_half_width_mm > 0) || !(bearing.seat_half_height_mm > 0))
    issues.push('Enter shoulder half width and half height greater than zero.');
  if (!finiteVec3(bearing.seat_point) || !nonzeroVec3(bearing.seat_normal))
    issues.push('Pick the shoulder face to record its real position and normal.');
  if (!bearing.bore_quarters.length) issues.push('Choose at least one bore contact quarter.');
  const tail = bearing.tail;
  if (!tail) return;
  if (!Number.isInteger(tail.face)) {
    issues.push('Pick an actual CAD face for the shaft-end contact.');
  } else {
    if (!faces.some((entry) => entry?.id === tail.face))
      issues.push(`Shaft-end face ${tail.face} does not belong to this geometry.`);
    if (
      bearing.seat_faces.includes(tail.face) ||
      physical.load_faces.includes(tail.face) ||
      physical.pinned_hole_faces.includes(tail.face) ||
      physical.sliding_plane_faces.includes(tail.face) ||
      mountFaceIds.includes(tail.face)
    )
      issues.push('The shaft-end face must be separate from the bore, shoulder, screw mount, pinned hole, and sliding plane faces.');
  }
  if (!(tail.length_mm > 0)) issues.push('Enter a shaft insertion length greater than zero.');
  if (!(tail.capture_mm > 0))
    issues.push('Enter a shaft-end contact search distance greater than zero.');
}

/**
 * Offset-only pre-submit gate used while the guided bore/arms workflow runs,
 * before any support selection: it validates just the offset arrangement
 * (load kind, bore/shoulder/tail faces and contact values), never adds a
 * solver requirement, and never adds the other global validatePhysical checks.
 * @param {PhysicalCase} physical
 * @param {{faces?: Array<{id: number, type?: string}>}} [context] current
 *   model face metadata for the face-type checks
 * @returns {{ok: boolean, issues: string[]}}
 */
export function validateOffsetSetup(physical, context = {}) {
  const issues = [];
  const spec = physical?.offset_load;
  if (!spec) return { ok: true, issues };
  offsetIssues(physical, spec, context, issues);
  return { ok: issues.length === 0, issues };
}

/**
 * Client-side pre-submit feedback. The server stays authoritative; this only
 * catches obviously incomplete setups before spending a solver slot.
 * @param {PhysicalCase} physical
 * @param {{faces?: Array<{id: number, type?: string}>}} [context] current
 *   model face metadata, used for layer-aware bed-face and offset bore/
 *   shoulder/tail face-type checks
 * @returns {{ok: boolean, issues: string[]}}
 */
export function validatePhysical(physical, context = {}) {
  const issues = [];
  const faces = context.faces ?? [];
  const motionIssue = motionSetupIssue(context, physical);
  if (motionIssue) issues.push(motionIssue);
  const hasMotionRestraint =
    (physical.prescribed_displacements ?? []).some((item) => item?.enabled !== false && item?.faces?.length) ||
    (physical.interference_fits ?? []).some((item) => item?.enabled !== false && item?.faces?.length);
  if (
    !physical.fixed_faces.length &&
    !physical.pinned_hole_faces.length &&
    !physical.sliding_plane_faces.length &&
    !physical.point_restraints?.length &&
    !elasticFaces(physical).length &&
    !physical.screw_mount &&
    !hasMotionRestraint
  )
    issues.push('Choose at least one support.');
  issues.push(...solverConfigurationIssues(physical));
  const restraint = (!hasMotionRestraint && (!physical.screw_mount || physical.screw_mount.backing_faces?.length))
    ? checkRigidBodyRestraint(context, physical)
    : { issues: [] };
  issues.push(...restraint.issues);
  const mountFaces = clampFaces(physical.screw_mount);
  if (physical.screw_mount) {
    const issue = clampIssue(physical.screw_mount, context, physical.connections);
    if (issue && !issues.includes(issue)) issues.push(issue);
    if (mountFaces.some((id) => surfaceFaces(physical).includes(id)))
      issues.push('Choose working load faces outside the screw mount.');
  }
  for (const support of physical.elastic_supports ?? []) {
    if (!support.faces.length) issues.push(`Choose faces for compliant support ${support.id}.`);
    const p = support.parameters;
    if (![p.normal_stiffness_n_mm3, p.tangential_stiffness_n_mm3].every((value) => Number.isFinite(value) && value >= 0)
      || !(p.normal_stiffness_n_mm3 > 0 || p.tangential_stiffness_n_mm3 > 0))
      issues.push(`Enter a positive normal or tangential stiffness for ${support.id}.`);
  }
  const supportOccupied = new Set([
    ...physical.fixed_faces,
    ...physical.sliding_plane_faces,
    ...physical.pinned_hole_faces,
    ...elasticFaces(physical),
    ...mountFaces,
  ]);
  const occupied = new Set([
    ...physical.fixed_faces,
    ...physical.sliding_plane_faces,
    ...physical.pinned_hole_faces,
    ...surfaceFaces(physical),
  ]);
  for (const face of mountFaces) {
    if (occupied.has(face)) {
      const msg = `Face ${face} belongs to both the screw mount and another support or load.`;
      if (!issues.includes(msg)) issues.push(msg);
    }
    occupied.add(face);
  }
  for (const support of physical.elastic_supports ?? []) for (const face of support.faces) {
    if (occupied.has(face)) issues.push(`Face ${face} belongs to more than one load or support region.`);
    occupied.add(face);
  }
  for (const stop of physical.rigid_stops ?? []) {
    const label = stop.parameters?.name || stop.id;
    if (!stop.faces?.length) issues.push(`Choose participating contact faces for rigid stop ${label}.`);
    const params = stop.parameters ?? {};
    if (!normalizeNormal(params.normal)) issues.push(`Set a nonzero direction for rigid stop ${label}.`);
    if (!Number.isFinite(Number(params.clearance_mm ?? 0)) || Number(params.clearance_mm ?? 0) < 0)
      issues.push(`Enter a non-negative initial clearance for rigid stop ${label}.`);
    for (const face of stop.faces ?? []) {
      if (supportOccupied.has(face))
        issues.push(`Face ${face} on rigid stop ${label} cannot also belong to another support.`);
    }
    if (stop.faces?.length && context.points?.length) {
      const clearance = measureRigidWallClearance(context, stop, physical.part_orientation);
      if (clearance.hasGeometry && clearance.penetratingMm > RIGID_WALL_PENETRATION_TOL_MM) {
        issues.push(
          `Rigid stop ${label} cuts into its selected contact faces by ${formatNumber(clearance.penetratingMm)} mm on the blocked side. Flip the blocked side, adjust position, or increase clearance.`,
        );
      }
    }
  }
  if (restraint.status === 'incomplete' && context.points?.length) issues.push(restraint.message);
  // CAD types and conflicting physical roles are checked separately from rank.
  if (physical.pinned_hole_faces.length || physical.sliding_plane_faces.length) {
    const supportAndLoad = [
      ...physical.fixed_faces,
      ...surfaceFaces(physical),
      ...physical.sliding_plane_faces,
    ];
    if (
      physical.pinned_hole_faces.some((id) => supportAndLoad.includes(id)) ||
      physical.sliding_plane_faces.some((id) => [...physical.fixed_faces, ...surfaceFaces(physical)].includes(id))
    )
      issues.push('Pinned hole and sliding plane faces must be separate from fixed and loaded faces.');
    for (const faceId of physical.pinned_hole_faces) {
      const face = faces.find((entry) => entry?.id === faceId);
      if (face && face.type !== 'Cylinder')
        issues.push(`Pinned hole face ${faceId} is not cylindrical; pinned holes need cylindrical faces.`);
    }
    for (const faceId of physical.sliding_plane_faces) {
      const face = faces.find((entry) => entry?.id === faceId);
      if (face && face.type !== 'Plane')
        issues.push(`Sliding plane face ${faceId} is not flat; sliding planes need flat faces.`);
    }
  }
  if (physical.load_faces.length) {
    if (!(physical.amount > 0)) issues.push('Enter a load amount greater than zero.');
    if (norm(physical.direction) < 1e-9) issues.push('Set a load direction.');
  } else if (!hasMotionRestraint) {
    issues.push('Load at least one face: left-click a surface.');
    if (!(physical.amount > 0)) issues.push('Enter a load amount greater than zero.');
    if (norm(physical.direction) < 1e-9) issues.push('Set a load direction.');
  }
  if (!(physical.mesh_mm > 0)) issues.push('Enter a mesh size greater than zero.');
  if (context.assembly) {
    if (context.assembly.instances.some(({ id }) => !physical.assembly_assignments?.[id]?.material))
      issues.push('Assign a material to each assembly instance.');
    if (!physical.connections?.length) issues.push('Confirm connections for the assembly.');
    for (const { id, name } of context.assembly.instances) {
      const assignment = physical.assembly_assignments?.[id];
      if (!assignment?.plasticity) continue;
      const curve = assignment.material?.plasticity_model;
      if (!curve?.provenance || !Array.isArray(curve.points))
        issues.push(`${name} (${id}) needs a hardening curve with its source or assumption.`);
      else if (assignment.print_bed_face && curve.points.length !== 2)
        issues.push(`${name} (${id}) needs a two-point hardening curve for layer-aware plasticity.`);
      if (assignment.print_configuration)
        issues.push(`${name} (${id}) uses walls & infill, which are elastic only; turn off yielding or remove print settings.`);
    }
  } else if (!physical.material) issues.push('Choose a material.');
  else if (!(physical.material.young_mpa > 0)) issues.push('Enter a material stiffness.');
  else if (physical.plasticity) {
    const curve = physical.material.plasticity_model;
    if (!curve?.provenance || !Array.isArray(curve.points))
      issues.push('Elastoplastic response needs a hardening curve with its source or assumption.');
    else if (physical.layer_orientation && curve.points.length !== 2)
      issues.push('Layer-aware plasticity needs a two-point hardening curve.');
    if (physical.layer_orientation?.print_configuration)
      issues.push('Walls & infill are elastic only; turn them off before enabling yielding.');
  }
  if (physical.self_weight) {
    if (!context.assembly) {
      if (!(physical.material?.density_kg_m3 > 0))
        issues.push('Self-weight needs a material density.');
    } else {
      // Assembly materials carry the same density_kg_m3 field as the
      // single-part material record.
      const missing = context.assembly.instances
        .filter(({ id }) => !(physical.assembly_assignments?.[id]?.material?.density_kg_m3 > 0))
        .map(({ name, id }) => name || `Body ${id}`);
      if (missing.length)
        issues.push(
          `Self-weight needs a material density: choose a material that provides one for ${
            [...new Set(missing)].join(', ')
          }.`,
        );
    }
  }
  for (const load of physical.additional_loads ?? []) {
    if (!load.faces.length) issues.push('Choose faces for each additional load.');
    if (!(load.amount > 0) || !load.direction.some((value) => value !== 0))
      issues.push('Set a positive amount and nonzero direction for each additional load.');
  }
  const refinement = physical.mesh_refinement;
  if (refinement) {
    if (!refinement.faces.length)
      issues.push('Local refinement is on: pick at least one face to refine.');
    if (!(refinement.size_mm > 0))
      issues.push('Enter a local refinement size greater than zero.');
    if (!(refinement.distance_mm > 0))
      issues.push('Enter a refinement transition distance greater than zero.');
    if (refinement.size_mm >= physical.mesh_mm)
      issues.push('The local refinement size must be smaller than the overall mesh size.');
  }
  const layer = physical.layer_orientation;
  if (layer) {
    if (!layerModelPreset(physical.material))
      issues.push(
        'Layer-aware setup needs a material with a directional layer model; choose a compatible preset.',
      );
    if (!Number.isInteger(layer.face)) {
      issues.push('Pick a flat print-bed face to define the layer frame.');
    } else {
      const face = (context.faces ?? []).find((entry) => entry?.id === layer.face);
      if (!face)
        issues.push(`Print-bed face ${layer.face} does not belong to this geometry; pick a face from the current model.`);
      else if (face.type !== 'Plane')
        issues.push('The print bed must be a flat (Plane) CAD face; pick another face.');
    }
    if (!nonzeroVec3(layer.build_direction))
      issues.push('The build direction is not recorded yet; pick the print-bed face to set it.');
    if (typeof layer.model !== 'string' || !layer.model)
      issues.push('The directional layer model is unset; choose a material that provides one.');
    const properties = layer.properties ?? {};
    for (const definition of LAYER_PROPERTY_DEFS) {
      const value = properties[definition.key];
      if (definition.kind === 'poisson') {
        if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) >= 0.99)
          issues.push(`Enter a finite ${definition.label} between −0.99 and 0.99.`);
      } else if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        issues.push(`Enter a ${definition.label} greater than zero${definition.unit ? ` in ${definition.unit}` : ''}.`);
      }
    }
  }
  const offset = physical.offset_load;
  if (offset) offsetIssues(physical, offset, context, issues);
  return { ok: issues.length === 0, issues };
}

function norm(vector) {
  return Math.hypot(vector[0] ?? 0, vector[1] ?? 0, vector[2] ?? 0);
}

/**
 * Concise summary of the saved local refinement, or null when refinement is
 * off, e.g. "local 1.2 mm over 3 faces".
 * @param {PhysicalCase|null} physical
 * @returns {string|null}
 */
export function localRefinementText(physical) {
  const refinement = physical?.mesh_refinement;
  if (!refinement) return null;
  const count = refinement.faces.length;
  return `local ${formatNumber(refinement.size_mm, 2)} mm over ${formatCount(count)} face${count === 1 ? '' : 's'}`;
}

/**
 * Short direction label such as "↓ (0, 0, −1)".
 * @param {PhysicalCase} physical
 */
export function directionText(physical) {
  if (physical.load_kind === 'torque') {
    return `Axis (${physical.direction.map((component) => formatNumber(component)).join(', ')})`;
  }
  const down = physical.study_up.map((axis) => -axis);
  const isDown = physical.direction.every((component, index) => Math.abs(component - down[index]) < 1e-9);
  const arrow = isDown ? '↓ study down' : '';
  return `${arrow ? arrow + ' · ' : ''}(${physical.direction.map((component) => formatNumber(component)).join(', ')})`;
}

/**
 * Bounding-box dimensions string, e.g. "84.0 × 46.0 × 32.5 mm".
 * @param {number[]|null} bounds [minX, minY, minZ, maxX, maxY, maxZ]
 */
export function formatDimensions(bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 6 || !bounds.every(Number.isFinite)) return null;
  const size = [bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2]];
  return `${size.map((value) => formatNumber(value, 1)).join(' × ')} mm`;
}

/**
 * Humanize a snake_case record key for fallback summary rows.
 * @param {string} key
 */
export function humanizeKey(key) {
  return String(key ?? '')
    .replace(/_/g, ' ')
    .replace(/\b(mm|mpa|nmm|n)\b/g, (unit) => unit.toUpperCase())
    .replace(/^\w/, (first) => first.toUpperCase());
}

/**
 * Format a surface area in mm².
 * @param {number} mm2
 * @returns {string}
 */
export function formatArea(mm2) {
  if (typeof mm2 !== 'number' || !Number.isFinite(mm2)) return '—';
  return `${formatNumber(mm2, mm2 >= 100 ? 0 : 1)} mm²`;
}

const SOLVER_NAMES = new Map([
  ['calculix-static', 'CalculiX'],
  ['skfem-static', 'scikit-fem'],
]);

/**
 * Format a solver identifier for display.
 * @param {string|null|undefined} id
 * @returns {string}
 */
export function formatSolverName(id) {
  return SOLVER_NAMES.get(id) ?? String(id ?? '—');
}

const STRESS_FIELD_IDS = new Set([
  'von_mises',
  'stress',
  'mpa',
  'layer_opening',
  'layer_opening_stress',
  'layer_shear',
  'layer_shear_stress',
  'max_principal',
]);
const DISPLACEMENT_FIELD_IDS = new Set(['displacement', 'movement', 'u_mag', 'mm']);
const RATIO_FIELD_IDS = new Set([
  'strain',
  'strain_norm',
  'plastic_strain',
  'layer_opening_ratio',
  'layer_shear_ratio',
  'yield_ratio',
]);
const PERCENT_FIELD_IDS = new Set(['pct', 'percent', 'contact_pct', 'layer_demand', 'yield_demand']);

function fieldDecimals(fieldId, value) {
  const id = String(fieldId ?? '').toLowerCase();
  if (PERCENT_FIELD_IDS.has(id) || id.endsWith('_pct') || id.endsWith('_percent')) return 1;
  if (
    STRESS_FIELD_IDS.has(id) ||
    id.includes('von_mises') ||
    id.endsWith('_stress') ||
    id.endsWith('_mpa')
  ) {
    return Math.abs(value) >= 100 ? 1 : 2;
  }
  if (
    DISPLACEMENT_FIELD_IDS.has(id) ||
    id.includes('displacement') ||
    id.includes('movement') ||
    id.endsWith('_mm')
  ) {
    return 2;
  }
  if (RATIO_FIELD_IDS.has(id) || id.includes('strain') || id.endsWith('_ratio')) {
    return 2;
  }
  return 2;
}

/**
 * Format a field or summary measurement with consistent decimal precision.
 * @param {string} fieldId
 * @param {number} value
 * @param {{unit?: string}} [options]
 * @returns {string}
 */
export function formatFieldValue(fieldId, value, { unit = '' } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const decimals = fieldDecimals(fieldId, value);
  return `${formatNumber(value, decimals)}${unit ? ` ${unit}` : ''}`;
}

const CONSTITUTIVE_MODEL_LABELS = new Map([
  ['linear_elastic', 'Linear elastic'],
  ['elastic', 'Elastic'],
  ['elastoplastic', 'Elastoplastic'],
  ['orthotropic', 'Orthotropic'],
  ['transversely_isotropic', 'Transversely isotropic'],
  ['transversely_isotropic_linear_elastic', 'Transversely isotropic linear elastic'],
]);

const CONTACT_FORMULATION_LABELS = new Map([
  ['penalty', 'Penalty'],
  ['tied', 'Tied'],
  ['bonded', 'Bonded'],
  ['small-sliding face-to-face penalty', 'Small-sliding face-to-face penalty'],
  ['pinned-rigid-body', 'Pinned rigid body'],
]);

/**
 * Format a backend constitutive model identifier for display.
 * @param {string|null|undefined} model
 * @returns {string}
 */
export function formatConstitutiveModel(model) {
  if (model == null || model === '') return '—';
  const key = String(model).trim();
  if (!key) return '—';
  return CONSTITUTIVE_MODEL_LABELS.get(key.toLowerCase()) ?? humanizeKey(key);
}

/**
 * Format a backend contact formulation identifier for display.
 * @param {string|null|undefined} formulation
 * @returns {string}
 */
export function formatContactFormulation(formulation) {
  if (formulation == null || formulation === '') return '—';
  const key = String(formulation).trim();
  if (!key) return '—';
  return CONTACT_FORMULATION_LABELS.get(key.toLowerCase()) ?? humanizeKey(key);
}

/**
 * Format a value for an evidence row; long arrays are truncated, short
 * vectors render as coordinates.
 * @param {unknown} value
 */
export function formatEvidenceValue(value) {
  if (typeof value === 'number') return formatPreciseNumber(value, 4);
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) {
    if (value.length === 3 && value.every(Number.isFinite))
      return `(${value.map((entry) => formatPreciseNumber(entry, 6)).join(', ')})`;
    if (value.length <= 8) return value.map((entry) => formatEvidenceValue(entry)).join(', ');
    return `${formatCount(value.length)} items`;
  }
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .map(([key, entry]) => `${humanizeKey(key)}: ${formatEvidenceValue(entry)}`)
      .join(' · ');
  }
  return String(value ?? '');
}

/**
 * Short display form of a server record id.
 * @param {string|null} id
 */
export function shortId(id) {
  return typeof id === 'string' ? id.slice(0, 8) : '—';
}

/**
 * Minimal observable store. State is one plain object; updates replace it.
 * @template T
 * @param {T} initial
 */
export function createStore(initial) {
  let state = initial;
  /** @type {Set<(state: T, metadata?: object) => void>} */
  const listeners = new Set();
  return {
    get: () => state,
    /**
     * @param {Partial<T> | ((state: T) => Partial<T>)} patch
     * @param {object} [metadata] Presentation hint for subscribers.
     */
    set(patch, metadata) {
      const delta = typeof patch === 'function' ? patch(state) : patch;
      state = { ...state, ...delta };
      listeners.forEach((listener) => listener(state, metadata));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const SETUP_SUPPORTS_FIELD = 'setup_supports';
export const APPLIED_SUPPORTS_FIELD = 'applied_supports';
export const MATERIAL_APPEARANCE_VIEW = 'material_appearance';

export function canShowMaterialAppearance(run) {
  return Boolean(run?.exterior && run.resultPicker !== 'section');
}

export function showingMaterialAppearance(run) {
  return canShowMaterialAppearance(run) && run.showMaterialAppearance === true;
}

export function resultViewOptions(run) {
  const options = (run?.fields ?? []).map(({ id, label, unit }) => ({
    value: id, label: unit ? `${label} · ${unit}` : label,
  }));
  if (canShowMaterialAppearance(run))
    options.push({ value: MATERIAL_APPEARANCE_VIEW, label: 'Material appearance' });
  return options;
}

export function visibleGlobalRange(run) {
  const ranges = run?.exterior?.instanceRanges;
  if (ranges && run?.summary?.assembly?.instances?.length) {
    let min = Infinity;
    let max = -Infinity;
    for (const { instance_id: id } of resultInspectableInstances(run)) {
      const interval = ranges[id];
      if (!Array.isArray(interval) || interval.length !== 2) continue;
      if (Number.isFinite(interval[0]) && interval[0] < min) min = interval[0];
      if (Number.isFinite(interval[1]) && interval[1] > max) max = interval[1];
    }
    if (Number.isFinite(min) && Number.isFinite(max) && max >= min) return { min, max };
  }
  return run?.range ?? null;
}

export function activeFieldFilter(run) {
  if (!run?.fieldId || showingMaterialAppearance(run) || run?.resultPicker === 'section') return null;
  const filter = run.fieldFilters?.[run.fieldId];
  if (!filter) return null;
  const min = Number.isFinite(filter.min) ? filter.min : null;
  const max = Number.isFinite(filter.max) ? filter.max : null;
  return min == null && max == null ? null : { min, max };
}

export function effectiveFieldBaseRange(run) {
  if (showingMaterialAppearance(run) || run?.resultPicker === 'section') return null;
  const filtered = run?.fieldId ? run.filteredRanges?.[run.fieldId] : null;
  return filtered ?? visibleGlobalRange(run) ?? run?.range ?? null;
}

export function displayedFieldRange(run, scaleMode = 'global') {
  if (showingMaterialAppearance(run)) return null;
  if (run?.focusRange) return run.focusRange;
  if (scaleMode === 'per-body' && run?.exterior?.instanceRanges) return run?.range ?? null;
  return run?.rangeOverrides?.[run.fieldId] ?? effectiveFieldBaseRange(run) ?? null;
}

export function resultInspectableInstances(run) {
  if (run?.generatedBodies?.length) {
    if ((!run.exterior && !run.setupModel) || run.resultPicker === 'section' ||
        run.fieldId === APPLIED_SUPPORTS_FIELD) return [];
    return resultBodyInstances(run).filter(({ instance_id }) => resultBodyVisible(run, instance_id));
  }
  if (!run?.exterior?.loadedInstances || run.resultPicker === 'section') return [];
  const hidden = new Set(run.hiddenBodyIds ?? []);
  const ranges = run.exterior.instanceRanges;
  return (run.summary?.assembly?.instances ?? []).filter(({ instance_id: id }) =>
    run.exterior.loadedInstances.has(id) && !hidden.has(id) && (!ranges || Object.hasOwn(ranges, id)));
}

export function resultBodyVisible(run, id) {
  return !run?.hiddenBodyIds?.includes(id);
}

export const CLAMP_PART_BODY_ID = -1;

export function focusedGeneratedBody(run) {
  const ids = focusedResultInstances(run);
  return ids.length === 1 ? run?.generatedBodies?.find((body) => body.instance_id === ids[0]) ?? null : null;
}

export function resultBodyInstances(run) {
  if (!run?.generatedBodies?.length) return run?.summary?.assembly?.instances ?? [];
  return [{
    instance_id: CLAMP_PART_BODY_ID,
    name: run.receipt?.physical?.model_name ?? 'Imported part',
    material: run.receipt?.physical?.material?.name ?? 'Imported material',
    peak_von_mises_mpa: run.summary.max_von_mises_mpa,
  }, ...run.generatedBodies.map(({ instance_id, name, role, screw_index, head_translation_mm }) => ({
    instance_id, name, role, screw_index, head_translation_mm, material: 'Rigid hardware',
  }))];
}

/** Canonical multi-body result focus, with a fallback for older single-body state. */
export function focusedResultInstances(run) {
  if (Array.isArray(run?.focusedInstances))
    return [...new Set(run.focusedInstances.filter(Number.isInteger))].sort((a, b) => a - b);
  return Number.isInteger(run?.focusedInstance) ? [run.focusedInstance] : [];
}

/** Default appearance prefs (all presentation-only). */
export function createAppearancePrefs() {
  return {
    ...APPEARANCE_DEFAULTS,
    model: true,
    outlines: true,
    setup_outlines: false,
    mesh: false,
    setup_items: true,
    loads: true,
    load_arrows: true,
    reaction_arrows: true,
    markers: true,
    grid: true,
    layers: true,
    study_axes: true,
    orientation: false,
    orientation_model_references: true,
    orientation_study_planes: true,
    orientation_model_axes: false,
    orientation_origin: false,
    bounds_center: false,
    bounds_box: false,
    orientation_xz: false,
    orientation_yz: false,
    orientation_xy: false,
    orientation_alignment: false,
  };
}
