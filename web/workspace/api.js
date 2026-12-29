import { setupControls } from './structural-setup.js';
// Workspace API access: request construction, decoding, and tolerant record
// normalization for the backend workspace contract. Server records are
// authoritative; normalizers only adapt minor field-shape differences and
// never invent data.

/**
 * @typedef {Object} StudySummary
 * @property {string} id
 * @property {string} name
 * @property {string|null} geometry_id
 * @property {string|null} draft_id
 * @property {{id: string, name: string, import_state: string}[]} geometries
 * @property {{id: string, name: string, geometry_id: string, version: number}[]} drafts
 * @property {{id: string, name?: string, state?: string, geometry_id?: string, failure_reason?: string|null}[]} runs
 * @property {string|null} updated
 */

/**
 * @typedef {Object} JobSummary
 * @property {string|null} id run id when this is a run job
 * @property {string} state
 * @property {string} message
 */

/**
 * @typedef {Object} RunReceipt
 * @property {string} id
 * @property {string} name
 * @property {string|null} created
 * @property {string} state
 * @property {Object|null} physical submitted physical snapshot
 * @property {Object} materialAppearance submitted viewer settings
 * @property {number|null} draft_version
 * @property {string|null} model_id
 * @property {string|null} geometry_id
 */

/**
 * @typedef {Object} DraftRecordDto
 * @property {string} id
 * @property {number} version
 * @property {string} name
 * @property {string|null} geometry_id
 * @property {string|null} model_id
 * @property {Object|null} physical
 * @property {Object} materialAppearance
 */

class ApiError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {any} [detail]
   */
  constructor(status, message, detail = null) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

const ERROR_FIELD_LABELS = {
  mesh_mm: 'Mesh size',
  dof_limit: 'DOF limit',
  run_name: 'Run name',
  young_mpa: 'Stiffness',
  poisson: 'Poisson ratio',
  density_kg_m3: 'Density',
  strength_mpa: 'Stress reference',
  fixed_faces: 'Fixed faces',
  load_faces: 'Load faces',
  pinned_hole_faces: 'Pinned hole faces',
  sliding_plane_faces: 'Sliding plane faces',
  screw_mount: 'Screw mount',
  point_restraints: 'Point restraints',
  elastic_supports: 'Compliant supports',
  rigid_stops: 'Rigid stops',
  normal_stiffness_n_mm3: 'Normal stiffness (N/mm³)',
  tangential_stiffness_n_mm3: 'Tangential stiffness (N/mm³)',
  load_kind: 'Load type',
  load_unit: 'Load unit',
  amount: 'Load amount',
  multiplier: 'Load multiplier',
  self_weight: 'Self-weight',
  large_deflection: 'Large bending',
  plasticity: 'Yielding (plasticity)',
  mesh_refinement: 'Local refinement',
  size_mm: 'Local mesh size',
  distance_mm: 'Transition distance',
  layer_orientation: 'Print-bed orientation',
  part_orientation: 'Part orientation',
  offset_load: 'Shaft & arm loading',
  lengths_mm: 'Arm lengths',
  angles_deg: 'Joint angles',
  rotation_deg: 'Arm rotation',
  bore_quarters: 'Bore contact quadrants',
  bore_rotation_deg: 'Bore contact rotation',
  seat_faces: 'Shoulder face',
  seat_half_width_mm: 'Shoulder half width',
  seat_half_height_mm: 'Shoulder half height',
  tail: 'Shaft-end contact',
  length_mm: 'Insertion length',
  capture_mm: 'Contact search distance',
  assembly_assignments: 'Assembly materials',
  print_bed_face: 'Print-bed face',
  instance_target_mm: 'Body mesh size',
};

const UNIT_CASE_MAP = {
  mpa: 'MPa',
  nmm: 'N·mm',
  dof: 'DOF',
};

function humanizeErrorSegment(segment) {
  if (typeof segment === 'number' || /^\d+$/.test(String(segment))) {
    return `#${Number(segment) + 1}`;
  }
  const key = String(segment ?? '').trim();
  if (!key) return '';
  if (Object.hasOwn(ERROR_FIELD_LABELS, key)) return ERROR_FIELD_LABELS[key];
  return key
    .replace(/_/g, ' ')
    .replace(/\b(mpa|nmm|dof)\b/gi, (unit) => UNIT_CASE_MAP[unit.toLowerCase()])
    .replace(/^\w/, (first) => first.toUpperCase());
}

function formatErrorLocation(loc) {
  if (!Array.isArray(loc)) return '';
  let index = 0;
  while (index < loc.length && ['body', 'query', 'path', 'physical'].includes(loc[index])) {
    index += 1;
  }
  return loc.slice(index).map(humanizeErrorSegment).filter(Boolean).join(' · ');
}

/** FastAPI validation errors carry a list, rather than a string detail. */
export function apiErrorMessage(data, fallback) {
  const detail = data?.detail ?? data?.message;
  if (typeof detail === 'string' && detail.trim()) return detail;
  if (typeof detail?.message === 'string' && detail.message.trim()) return detail.message;
  if (Array.isArray(detail)) {
    const messages = detail.slice(0, 4).map(error => {
      if (typeof error?.msg !== 'string') return '';
      const field = formatErrorLocation(error.loc);
      return `${field ? `${field}: ` : ''}${error.msg.replace(/^Value error, /, '')}`;
    }).filter(Boolean);
    if (messages.length) return messages.join('; ');
  }
  return fallback;
}

/**
 * Single request policy for the workspace client.
 * @param {string} path
 * @param {{method?: string, body?: unknown, formData?: FormData, signal?: AbortSignal, headers?: Record<string, string>}} [options]
 */
async function request(path, options = {}) {
  const { method = 'GET', body, formData, signal } = options;
  /** @type {RequestInit} */
  const init = { method, signal, headers: options.headers };
  if (formData) init.body = formData;
  else if (body !== undefined) {
    init.headers = { ...options.headers, 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    throw new ApiError(0, 'Cannot reach the local server.');
  }
  if (!response.ok) {
    const fallback = response.status >= 500
      ? `Server error (HTTP ${response.status}). Check the local worker logs.`
      : `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
    let detail = fallback;
    let payloadDetail = null;
    try {
      const data = await response.json();
      payloadDetail = data?.detail ?? null;
      detail = apiErrorMessage(data, fallback);
    } catch {
      // Non-JSON error body; keep the clean fallback message.
    }
    throw new ApiError(response.status, detail, payloadDetail);
  }
  if (response.status === 204) return null;
  return response.json();
}

function appendResultScope(query, scope) {
  if (!scope) return;
  query.set('scope', scope.kind);
  for (const [axis, side, coordinate] of scope.planes ?? []) query.append('plane', `${axis}:${side}:${coordinate}`);
  for (const body of scope.bodies ?? []) query.append('body', String(body));
  if (scope.kind === 'radius') {
    query.set('radius', String(scope.radius));
    for (const { body, point } of scope.peaks) query.append('hotspot', [body, ...point].join(':'));
  }
}

export const api = {
  lifecycle() {
    return request('/api/lifecycle');
  },
  shutdown() {
    return request('/api/shutdown', { method: 'POST', body: {} });
  },
  /** @returns {Promise<{schema_version: number, studies: unknown[], active_jobs: unknown[]}>} */
  workspace(options = {}) {
    return request('/api/workspace', options);
  },
  /** @param {{kind: 'studies'|'geometries'|'drafts'|'runs', id: string}} artifact */
  deleteArtifact({ kind, id }) {
    return request(`/api/workspace/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
  renameArtifact({ kind, id }, name) {
    return request(`/api/workspace/${kind}/${encodeURIComponent(id)}/name`, { method: 'PATCH', body: { name } });
  },
  operateArtifacts({ action, ...body }) {
    return request(`/api/workspace/artifacts/${action}`, { method: 'POST', body });
  },
  /** @param {string} name */
  createStudy(name, options = {}) {
    return request('/api/workspace/studies', { ...options, method: 'POST', body: { name } });
  },
  /**
   * @param {string} studyId
   * @param {string|null} runId
   */
  setStudyBaseline(studyId, runId, options = {}) {
    return request(`/api/workspace/studies/${encodeURIComponent(studyId)}/baseline`, {
      ...options,
      method: 'PATCH',
      body: { run_id: runId ?? null },
    });
  },
  /**
   * @param {string} studyId
   * @param {Array<object>} annotations
   */
  saveStudyAnnotations(studyId, annotations, options = {}) {
    return request(`/api/workspace/studies/${encodeURIComponent(studyId)}/annotations`, {
      ...options,
      method: 'PUT',
      body: { annotations },
    });
  },
  /**
   * Persist study-level export configuration templates and active template selection.
   * @param {string} studyId
   * @param {Array<object>} exportTemplates
   * @param {string | null} activeExportTemplateId
   */
  saveStudyExportTemplates(studyId, exportTemplates, activeExportTemplateId = null, options = {}) {
    return request(`/api/workspace/studies/${encodeURIComponent(studyId)}/export-templates`, {
      ...options,
      method: 'PUT',
      body: {
        export_templates: exportTemplates,
        active_export_template_id: activeExportTemplateId,
      },
    });
  },
  /**
   * @param {string} studyId
   * @param {File} file
   */
  importGeometry(studyId, file, { createDraft = true, ...options } = {}) {
    const form = new FormData();
    form.append('file', file);
    const path = `/api/workspace/studies/${studyId}/geometries`;
    return request(createDraft ? path : path + '/import-only', {
      ...options,
      method: 'POST',
      formData: form,
    });
  },
  changeDraftGeometry(draftId, version, geometryId) {
    return request(`/api/workspace/drafts/${draftId}/geometry`, {
      method: 'POST', body: { version, geometry_id: geometryId },
    });
  },
  /** @param {string} geometryId */
  geometryStatus(geometryId, options = {}) {
    return request(`/api/workspace/geometries/${geometryId}/status`, options);
  },
  /** @param {string} draftId */
  getDraft(draftId, options = {}) {
    return request(`/api/workspace/drafts/${draftId}`, options);
  },
  startSetup(studyId, geometryId) {
    return request(`/api/workspace/studies/${studyId}/drafts`, {
      method: 'POST', body: { geometry_id: geometryId },
    });
  },
  /**
   * @param {string} draftId
   * @param {{version: number, physical: unknown, material_appearance?: unknown}} body
   */
  putDraft(draftId, body, options = {}) {
    return request(`/api/workspace/drafts/${draftId}`, { ...options, method: 'PUT', body });
  },
  previewSubdivision(draftId, body, options = {}) {
    return request(`/api/workspace/drafts/${draftId}/subdivision/preview`, { ...options, method: 'POST', body });
  },
  applySubdivision(draftId, body) {
    return request(`/api/workspace/drafts/${draftId}/subdivision`, { method: 'POST', body });
  },
  useSubdivision(draftId, body) {
    return request(`/api/workspace/drafts/${draftId}/subdivision/use`, { method: 'POST', body });
  },
  getFaceWorkshop(draftId, options = {}) {
    return request(`/api/workspace/drafts/${draftId}/face-workshop`, options);
  },
  getRunFaceWorkshop(runId, options = {}) {
    return request(`/api/workspace/runs/${runId}/face-workshop`, options);
  },
  previewFaceWorkshop(draftId, body, options = {}) {
    return request(`/api/workspace/drafts/${draftId}/face-workshop/preview`, { ...options, method: 'POST', body });
  },
  applyFaceWorkshop(draftId, body) {
    return request(`/api/workspace/drafts/${draftId}/face-workshop`, { method: 'POST', body });
  },
  imprintConnections(draftId, body) {
    return request(`/api/workspace/drafts/${draftId}/imprint-connections`, { method: 'POST', body });
  },
  /**
   * @param {string} draftId
   * @param {{version: number, run_name?: string, review_restraints?: boolean}} body
   */
  submit(draftId, body, options = {}) {
    return request(`/api/workspace/drafts/${draftId}/submit`, {
      ...options,
      method: 'POST',
      headers: { ...options.headers, 'X-ProbablyConverges-Client': 'workspace-ui' },
      body,
    });
  },
  /** @param {string} runId */
  run(runId, options = {}) {
    return request(`/api/workspace/runs/${runId}`, options);
  },
  /** @param {string} runId */
  runStatus(runId, options = {}) {
    return request(`/api/workspace/runs/${runId}/status`, options);
  },
  stopRun(runId) {
    return request(`/api/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST' });
  },
  /**
   * @param {string} runId
   * @param {string} name
   * @param {{study_id?: string, new_study_name?: string, include_self_weight?: boolean}} [options]
   */
  copyRun(runId, name, options = {}) {
    return request(`/api/workspace/runs/${runId}/copy`, { method: 'POST', body: { name, ...options } });
  },
  /** @param {string} runId @param {Array<object>} probes */
  saveRunProbes(runId, probes) {
    return request(`/api/workspace/runs/${runId}/probes`, { method: 'PUT', body: { probes } });
  },
  /**
   * Compare pairings for one unordered run pair.
   * @param {string} baselineRunId
   * @param {string} variantRunId
   */
  compareProbePairs(baselineRunId, variantRunId, options = {}) {
    return request(
      `/api/workspace/run-pairs/${encodeURIComponent(baselineRunId)}/${encodeURIComponent(variantRunId)}/probes`,
      options,
    );
  },
  /**
   * Replace the compare pairings saved for one unordered run pair.
   * @param {string} baselineRunId
   * @param {string} variantRunId
   * @param {Array<object>} pairs
   */
  saveCompareProbePairs(baselineRunId, variantRunId, pairs) {
    return request(
      `/api/workspace/run-pairs/${encodeURIComponent(baselineRunId)}/${encodeURIComponent(variantRunId)}/probes`,
      { method: 'PUT', body: { pairs } },
    );
  },
  /** @param {string} runId */
  resultSummary(runId, options = {}) {
    return request(`/api/workspace/runs/${runId}/result/summary`, options);
  },
  resultHardware(runId) {
    return request(`/api/workspace/runs/${runId}/result/generated-hardware`);
  },
  appliedSupports(runId, { maxTriangles, scope, unlimited, ...options }) {
    const query = new URLSearchParams();
    if (maxTriangles !== undefined) query.set('max_triangles', String(maxTriangles));
    if (unlimited) query.set('unlimited', 'true');
    appendResultScope(query, scope);
    return request(`/api/workspace/runs/${runId}/result/applied-supports?${query}`, options);
  },
  /**
   * Bounded exterior and one field, or values for a previously loaded exterior.
   * @param {string} runId
   * @param {string} field
   */
  resultExterior(runId, field, { includeGeometry = true, maxTriangles, scope, unlimited, ...options } = {}) {
    const query = new URLSearchParams({ field, include_geometry: String(includeGeometry) });
    if (maxTriangles !== undefined) query.set('max_triangles', String(maxTriangles));
    if (unlimited) query.set('unlimited', 'true');
    appendResultScope(query, scope);
    return request(
      `/api/workspace/runs/${runId}/result/exterior?${query}`,
      options,
    );
  },
  resultHotspots(runId, { radius, ...options }) {
    const query = new URLSearchParams({ radius });
    return request(`/api/workspace/runs/${runId}/result/hotspots?${query}`, options);
  },
  materials(options = {}) {
    return request('/api/materials', options);
  },
  capabilities(options = {}) {
    return request('/api/capabilities', options);
  },
  /** Explicit geometry preview load for an intentionally opened draft. */
  model(modelId, options = {}) {
    return request(`/api/models/${modelId}`, options);
  },
  /** Exact source-CAD lines and cylindrical/conical faces for orientation. */
  orientationElements(modelId, options = {}) {
    return request(`/api/models/${modelId}/orientation-elements`, options);
  },
  /**
   * Real bore frame for the selected connected cylindrical faces of one
   * mounting bore: {axis, ends: [two points], radius_mm}. Server errors
   * (400) carry the fit's own diagnosis; nothing is inferred client-side.
   * @param {string} modelId
   * @param {number[]} faces all connected selected cylinder ids
   */
  /**
   * Real backing-plane fit for a screw mount preview: backing footprint,
   * per-screw hardware, and seating state. Server errors (400) carry the
   * fit's own diagnosis; nothing is inferred client-side.
   * @param {string} modelId
   * @param {Object} screwMount the draft `screw_mount` record under preview
   * @param {number} screwIndex zero-based index of the active screw
   * @param {Object|null} [partOrientation]
   * @param {number[]} [excludeFaces] faces hidden from the fit (e.g. being edited)
   */
  previewScrewMount(modelId, screwMount, screwIndex, partOrientation, excludeFaces = []) {
    return request(`/api/models/${modelId}/screw-mount`, {
      method: 'POST',
      body: {
        screw_mount: screwMount,
        screw_index: screwIndex,
        part_orientation: partOrientation ?? null,
        exclude_faces: excludeFaces,
      },
    });
  },
  previewAssemblyFasteners(modelId, payload, options = {}) {
    return request(`/api/models/${modelId}/assembly-fasteners/preview`, {
      ...options,
      method: 'POST',
      body: payload,
    });
  },
  /**
   * Detect the cylindrical outer surface of a pin/dowel/shaft: connected
   * exterior cylinder faces, the bore axis and radius, axial span, and any
   * coaxial inner through-bore. Server errors (400) carry their own
   * diagnosis; nothing is inferred client-side.
   * @param {string} modelId
   * @param {Object} payload face-selection probe (e.g. seed face ids)
   * @param {{signal?: AbortSignal}} [options]
   */
  selectCylindricalFaces(modelId, payload, options = {}) {
    return request(`/api/models/${encodeURIComponent(modelId)}/select-cylindrical-faces`, {
      ...options,
      method: 'POST',
      body: payload,
    });
  },
  offsetBore(modelId, faces, partOrientation = null, options = {}) {
    return request(`/api/models/${modelId}/offset-bore`, {
      ...options,
      method: 'POST',
      body: {
        faces,
        ...(partOrientation ? { part_orientation: partOrientation } : {}),
      },
    });
  },
};

/**
 * Normalize a study summary from /api/workspace (pc/workspace.py
 * `study_summary`). Anything absent stays null/empty.
 * @param {any} raw
 * @returns {StudySummary}
 */
export function normalizeStudy(raw) {
  const runs = Array.isArray(raw?.runs) ? raw.runs : [];
  const geometries = Array.isArray(raw?.geometries) ? raw.geometries : [];
  const drafts = Array.isArray(raw?.drafts) ? raw.drafts : [];
  // The summary has no active geometry/draft fields; the newest geometry and
  // the study's own newest draft stand in until an explicit selection.
  const geometry = geometries[0];
  const ownDraft = drafts.find((draft) => !draft.is_reference) ?? drafts[0];
  return {
    id: String(raw?.id ?? ''),
    name: String(raw?.name ?? ''),
    geometry_id: typeof geometry?.id === 'string' ? geometry.id : null,
    draft_id: typeof ownDraft?.id === 'string' ? ownDraft.id : null,
    geometries,
    drafts,
    runs: runs.filter((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string'),
    baseline_run_id: typeof raw?.baseline_run_id === 'string' ? raw.baseline_run_id : null,
    baseline_run_explicit: raw?.baseline_run_explicit === true,
    annotations: Array.isArray(raw?.annotations) ? raw.annotations : [],
    export_templates: Array.isArray(raw?.export_templates) ? raw.export_templates : [],
    active_export_template_id: typeof raw?.active_export_template_id === 'string' ? raw.active_export_template_id : null,
    updated: typeof raw?.updated === 'string' ? raw.updated : null,
  };
}

/**
 * Normalize an active job summary from /api/workspace `active_jobs`
 * (pc/workspace.py `active_job_summaries`). `kind` stays a passthrough for
 * the queued-study-job hook; run jobs normalize to kind "run".
 * @param {any} raw
 * @returns {JobSummary}
 */
export function normalizeJob(raw) {
  return {
    id: typeof raw?.id === 'string' ? raw.id : null,
    kind: typeof raw?.kind === 'string' ? raw.kind : 'run',
    study_id: typeof raw?.study_id === 'string' ? raw.study_id : null,
    name: typeof raw?.name === 'string' ? raw.name : null,
    state: String(raw?.state ?? 'unknown'),
    message: String(raw?.message ?? ''),
  };
}

function normalizeConnectionOrganization(raw) {
  const groups = Array.isArray(raw?.groups)
    ? raw.groups
      .filter((entry) => entry && typeof entry.id === 'string' && typeof entry.name === 'string')
      .map((entry) => ({
        id: entry.id,
        name: entry.name,
        color: typeof entry.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(entry.color) ? entry.color : '#38bdf8',
        custom: Boolean(entry.custom),
        pair_keys: Array.isArray(entry.pair_keys) ? entry.pair_keys.filter((key) => typeof key === 'string') : [],
        settings: entry.settings ?? null,
      }))
    : [];
  const dismissed_pairs = Array.isArray(raw?.dismissed_pairs)
    ? raw.dismissed_pairs.filter((key) => typeof key === 'string')
    : [];
  return { groups, dismissed_pairs };
}

/**
 * Normalize a workspace draft record.
 * @param {any} raw
 * @returns {DraftRecordDto}
 */
export function normalizeDraft(raw) {
  return {
    id: String(raw?.id ?? ''),
    version: Number.isInteger(raw?.version) ? raw.version : 0,
    name: String(raw?.name ?? ''),
    study_id: typeof raw?.study_id === 'string' ? raw.study_id : null,
    copied_from_run_id: typeof raw?.copied_from_run_id === 'string' ? raw.copied_from_run_id : null,
    geometry_id: typeof raw?.geometry_id === 'string' ? raw.geometry_id : null,
    model_id: typeof raw?.model_id === 'string' ? raw.model_id : null,
    physical: raw?.physical && typeof raw.physical === 'object' ? raw.physical : null,
    materialAppearance: raw?.material_appearance ?? {},
    connectionOrganization: normalizeConnectionOrganization(raw?.connection_organization),
    probes: Array.isArray(raw?.probes) ? raw.probes : [],
  };
}

/**
 * Normalize an immutable run receipt from /api/workspace/runs/{id}
 * (pc/workspace.py `run_view` plus state and mesh-inspection availability).
 * @param {any} raw
 * @returns {RunReceipt}
 */
export function normalizeRunReceipt(raw) {
  return {
    id: String(raw?.id ?? ''),
    name: String(raw?.name ?? ''),
    created: typeof raw?.created === 'string' ? raw.created : null,
    state: String(raw?.state ?? 'unknown'),
    meshInspectionAvailable: raw?.mesh_inspection_available === true,
    physical: raw?.physical ? setupControls(raw.physical) : null,
    materialAppearance: raw?.material_appearance ?? {},
    connectionOrganization: normalizeConnectionOrganization(raw?.connection_organization),
    probes: Array.isArray(raw?.probes) ? raw.probes : [],
    study_id: typeof raw?.study_id === 'string' ? raw.study_id : null,
    draft_id: typeof raw?.draft_id === 'string' ? raw.draft_id : null,
    draft_version: Number.isInteger(raw?.draft_version) ? raw.draft_version : null,
    model_id: typeof raw?.model_id === 'string' ? raw.model_id : null,
    geometry_id: typeof raw?.geometry_id === 'string' ? raw.geometry_id : null,
  };
}

/**
 * Normalize a status record. Geometry import status nests under `import`
 * (pc/workspace.py `geometry_status`); run and import status records
 * themselves carry `state` and `message` (pc/storage.py `status`).
 * @param {any} raw
 * @returns {{state: string, message: string}}
 */
export function normalizeStatus(raw) {
  const status = raw?.import && typeof raw.import === 'object' ? raw.import : raw;
  return {
    state: String(status?.state ?? 'unknown'),
    message: String(status?.message ?? ''),
  };
}

export function normalizeRunStatus(raw) {
  return {
    ...normalizeStatus(raw),
    solver: raw?.solver ?? null,
    run_elapsed_seconds: raw?.run_elapsed_seconds ?? null,
    mesh_metrics: raw?.mesh_metrics ?? null,
    mesh_inspection_available: raw?.mesh_inspection_available === true,
    solver_progress: raw?.solver_progress ?? null,
  };
}

/**
 * Normalize one available-field descriptor from the result summary's
 * `exterior.fields` (pc/result_access/fields.py `detect_fields`, which emits
 * `id`, `name`, `label`, `kind`, `unit`, `location`, `coordinate_frame`,
 * `glossary_term`, `range`, `range_kind`, and `not_evaluated_possible`).
 * Everything the payload omits stays an honest null instead of a guess.
 * @param {any} raw
 * @returns {{id: string, label: string, unit: string, kind: string|null,
 *   location: string|null, coordinate_frame: string|null,
 *   glossary_term: string|null, range: number[]|null,
 *   range_kind: string|null, not_evaluated_possible: boolean}}
 */
export function normalizeFieldMeta(raw) {
  const id = String(raw?.id ?? raw?.name ?? '');
  const labels = {
    displacement: 'Movement',
    von_mises: 'Material stress',
    strain: 'Strain tensor norm',
    layer_opening: 'Layer opening',
    layer_shear: 'Layer shear',
    layer_demand: 'Layer demand',
    yield_demand: 'Yield onset',
    plastic_strain: 'Permanent strain',
  };
  const text = (value) => (typeof value === 'string' && value ? value : null);
  const range = Array.isArray(raw?.range) && raw.range.length === 2
    && Number.isFinite(raw.range[0]) && Number.isFinite(raw.range[1])
    ? [raw.range[0], raw.range[1]]
    : null;
  return {
    id,
    label: String(raw?.label ?? labels[id] ?? id.replaceAll('_', ' ')),
    unit: String(raw?.unit ?? ''),
    kind: raw?.kind === 'vector' || raw?.kind === 'scalar' ? raw.kind : null,
    location: text(raw?.location),
    coordinate_frame: text(raw?.coordinate_frame),
    glossary_term: text(raw?.glossary_term),
    range,
    range_kind: raw?.range_kind === 'magnitude' || raw?.range_kind === 'value' ? raw.range_kind : null,
    not_evaluated_possible: raw?.not_evaluated_possible === true,
  };
}

