// Shared viewer engine for setup and exterior result viewports.
// One scene per instance, bounded typed buffers, render-on-invalidation only.
// Physical payload values stay untouched here: exaggeration, palette, role
// colors, overlays, and camera are drawing state on top of retained payloads.
// Print-direction arrows use the saved or draft build frames as drawing inputs.
import * as THREE from 'three';
import { MATERIAL_FINISHES } from './material-finishes.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { mappedPaletteStops, paletteStops, samplePalette, scalePosition } from '../palettes.js';
import { cameraActions } from '../camera-controls.js';
import { physicalRoleForGesture } from '../support-selection.js';
// Pure geometry helpers only; their legacy scene controllers are never used here.
import { offsetAssemblyPoints } from '../offset-load-view.js';
import { shaftRegionGuides, shaftTailPreview } from '../shaft-bearing-view.js';
import {
  boundsBoxEdges,
  clampExaggeration,
  cornerNodeIndex,
  deformedPositions,
  geometryBounds,
  orientedDirection,
  orientedPoint,
  selectedSurfaceCentroid,
  sharpEdgePairs,
  surfaceOutlinePairs,
  transformedBounds,
  validateGeometryPayload,
} from './viewer-payload.js';
import { partOrientationFrame, rotationMatrix } from './reference-transform.js';
import { createStudyAxisGizmo } from './study-axis-gizmo.js';
import { createStudioEnvironment } from './studio-environment.js';
import { computeFaceAxisSweep } from './probe-sweep.js';
import { APPEARANCE_DEFAULTS, APPEARANCE_SETTINGS, FACE_ROLE_VISIBILITY, appearanceSettingValue } from './appearance-settings.js';
import { createExtendedGuide } from './extended-guide.js';
import { createNearestNodeIndex } from './result-field-sampler.js';
import { createResultProbeMarkerLayer } from './result-probe-markers.js';
import { createResultProbeLeaderMesh } from './result-probe-leaders.js';
import { ADAPTIVE_OUTLINE_TUNING, createAdaptiveContrastOutlines } from './adaptive-contrast-outlines.js';

const FACE_ROLE_ORDER = ['refined', 'shoulder', 'loaded', 'coupled', 'tail', 'wall', 'elastic',
  'rigid_wall', 'clamp_wall', 'clamp_bore', 'clamp_seat', 'fixed'];
const SURFACE_COLORS = ['model', ...FACE_ROLE_ORDER];
const OVERLAY_LEGEND_STYLES = Object.values(APPEARANCE_SETTINGS).filter(({ legend }) => legend);
const DEFAULT_MARKER_COLOR = '#ffc94d';
// Display-only neutral for field nodes without a real layer/yield indicator (exposed infill).
const NOT_EVALUATED_COLOR = '#9aa0a6';

// Blue -> green -> yellow -> red, used only when setField omits a palette
// reference. Explicit references resolve through the shared palette registry
// with paletteStops/samplePalette.
const DEFAULT_FIELD_STOPS = ['#1e4fd6', '#19a06b', '#e6c229', '#d63c2f'].map(
  (hex, i, all) => ({ position: i / (all.length - 1), color: new THREE.Color(hex) }),
);
const EDGE_ANGLE_DEGREES = 25;
const GRID_DIVISIONS = 10;
const CLICK_LIMIT_PX = 4;
const DEFAULT_DIRECTION = new THREE.Vector3(1.3, 1.05, 1.5).normalize();
const TURNTABLE_AXIS = new THREE.Vector3(0, 0, 1);
const TURNTABLE_RADIANS_PER_SECOND = Math.PI / 60;
// Print/build-direction guide: legacy cyan, and legacy proportions (arrow
// length 0.24 of model size, head 0.25/0.13 of that length).
const LAYER_ARROW_SCALE = 0.24;
const ASSEMBLY_LAYER_ARROW_SCALE = 0.07;
// Offset load guide (setOffsetLoad): orange drawing state in the spec's own
// physical coordinates (original CAD mm, never deformed). Guide overlays draw
// through the body like the legacy offset/bearing guides; dimmed bore quarters
// keep the legacy 0.2 contrast, and joint nodes follow the peak-marker scale.
const OFFSET_NODE_FRACTION = 0.012;
// Visual orientation reference guides (setOrientationGuide): presentation-only
// study-frame references drawn over the raw CAD/result coordinates of the
// current geometry. Six genuine model XYZ rays emanate from the actual CAD
// origin (raw [0, 0, 0], never the bbox center), one color per signed pair
// with an arrowhead marking the positive sign; a distinct bounding-box-center
// marker keeps origin and center unconfused; finite translucent study XZ/YZ
// reference planes sit centered at the global origin and are sized from the
// actual model bounds. Pure drawing state: never raycastable, never a model
// surface or physical geometry, never deformed.
const ORIGIN_MARKER_FRACTION = 0.012;
const CENTER_MARKER_FRACTION = 0.016;
const GUIDE_MIN_FRACTION = 0.05; // extent floor for degenerate axes
const GUIDE_RAY_FRACTION = 0.35; // ray-length floor against the geometry diagonal
// Reference-element drawing state (setReferenceElements/setReferenceVectors):
// real CAD edge chains and source reference vectors in original CAD
// coordinates, shown through the model root like the other source-frame
// guides. Candidate chains stay neutral; a referenced edge/face highlights in
// its vector's color without touching the physical role colors. Arrow lengths
// without an endpoint pair are bounded display fractions of the source
// diagonal (the pair's real length is used when provided).
const REFERENCE_VECTOR_FRACTION = 0.35;
const REFERENCE_LABEL_FRACTION = 0.055;
// Opt-in study-space motion/contact overlays. Magnitudes stay in labels;
// glyph lengths are bounded display proportions of the loaded model.
const PRESCRIBED_FACE_ARROW_LIMIT = 24;
const INTERFERENCE_FIT_RADIAL_SEGMENTS = 64;

// Validate an actual draft/immutable OffsetLoad spec without mutating it.
// Rejects shapes that would draw NaN geometry; bearing seat info and tail are
// optional here (other layers own their meaning) beyond what shaftRegionGuides
// consumes for the bore cross, quarter arcs, and seat rectangle.
function validateOffsetLoad(spec) {
  if (!spec || typeof spec !== 'object')
    throw Error('setOffsetLoad expects an OffsetLoad spec or null.');
  for (const name of ['origin', 'other_end', 'axis']) {
    const value = spec[name];
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      value.some((coordinate) => typeof coordinate !== 'number' || !Number.isFinite(coordinate))
    )
      throw Error('Offset load ' + name + ' needs three finite coordinates.');
  }
  if (!(Math.hypot(spec.axis[0], spec.axis[1], spec.axis[2]) > 0))
    throw Error('Offset load axis must be non-zero.');
  const { lengths_mm: lengths, angles_deg: angles } = spec;
  if (
    !Array.isArray(lengths) ||
    !lengths.length ||
    lengths.some((length) => typeof length !== 'number' || !(length > 0))
  )
    throw Error('Offset load lengths_mm needs at least one positive length.');
  if (
    !Array.isArray(angles) ||
    angles.length < lengths.length - 1 ||
    angles.some((angle) => typeof angle !== 'number' || !Number.isFinite(angle))
  )
    throw Error('Offset load angles_deg needs one finite angle per bend.');
  if (
    spec.bend_sides != null &&
    (!Array.isArray(spec.bend_sides) ||
      spec.bend_sides.some((side) => typeof side !== 'number' || !Number.isFinite(side)))
  )
    throw Error('Offset load bend_sides must hold finite side multipliers.');
  if (typeof spec.rotation_deg !== 'number' || !Number.isFinite(spec.rotation_deg))
    throw Error('Offset load rotation_deg must be finite.');
  const bearing = spec.bearing;
  if (bearing == null) return;
  if (typeof bearing !== 'object') throw Error('Offset load bearing must be an object.');
  if (typeof bearing.bore_radius_mm !== 'number' || !(bearing.bore_radius_mm > 0))
    throw Error('Offset load bearing bore_radius_mm must be positive.');
  if (typeof bearing.bore_rotation_deg !== 'number' || !Number.isFinite(bearing.bore_rotation_deg))
    throw Error('Offset load bearing bore_rotation_deg must be finite.');
  if (
    bearing.bore_quarters != null &&
    (!Array.isArray(bearing.bore_quarters) ||
      bearing.bore_quarters.some(
        (quarter) => !Number.isInteger(quarter) || quarter < 0 || quarter > 3,
      ))
  )
    throw Error('Offset load bearing bore_quarters must hold quarter indexes 0 to 3.');
  const seatPoint = bearing.seat_point,
    seatNormal = bearing.seat_normal;
  if ((seatPoint == null) !== (seatNormal == null))
    throw Error('Offset load bearing seat_point and seat_normal must appear together.');
  if (seatPoint == null) return;
  for (const [name, value] of [
    ['seat_point', seatPoint],
    ['seat_normal', seatNormal],
  ]) {
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      value.some((coordinate) => typeof coordinate !== 'number' || !Number.isFinite(coordinate))
    )
      throw Error('Offset load bearing ' + name + ' needs three finite coordinates.');
  }
  if (!(Math.hypot(seatNormal[0], seatNormal[1], seatNormal[2]) > 0))
    throw Error('Offset load bearing seat_normal must be non-zero.');
  for (const name of ['seat_half_width_mm', 'seat_half_height_mm']) {
    const value = bearing[name];
    if (typeof value !== 'number' || !(value >= 0))
      throw Error('Offset load bearing ' + name + ' must be a non-negative number.');
  }
}

// Validate one intentional visual reference-guide spec. Presentation only:
// overall visibility, the CAD-axis rays, and which study reference planes
// show. Rejects junk before any resource is built; the spec is read only.
function validateOrientationGuide(spec) {
  if (!spec || typeof spec !== 'object')
    throw Error('setOrientationGuide expects a guide spec or null.');
  if (typeof spec.visible !== 'boolean') throw Error('Orientation guide visible must be boolean.');
  if (typeof spec.model_axes !== 'boolean')
    throw Error('Orientation guide model_axes must be boolean.');
  if (spec.show_origin !== undefined && typeof spec.show_origin !== 'boolean')
    throw Error('Orientation guide show_origin must be boolean.');
  if (spec.show_center !== undefined && typeof spec.show_center !== 'boolean')
    throw Error('Orientation guide show_center must be boolean.');
  if (spec.source_bounds !== undefined) {
    const bounds = spec.source_bounds;
    if (!Array.isArray(bounds) || bounds.length !== 6 ||
        bounds.some((value) => typeof value !== 'number' || !Number.isFinite(value)) ||
        [0, 1, 2].some((axis) => bounds[axis] > bounds[axis + 3]))
      throw Error('Orientation guide source_bounds needs six ordered finite coordinates.');
  }
  const planes = spec.study_planes;
  if (!Array.isArray(planes))
    throw Error("Orientation guide study_planes must be an array of 'XZ', 'YZ' and 'XY'.");
  for (const plane of planes)
    if (plane !== 'XZ' && plane !== 'YZ' && plane !== 'XY')
      throw Error("Orientation guide study_planes accepts only 'XZ', 'YZ' and 'XY'.");
  if ((spec.guide_rotation === undefined) !== (spec.guide_center === undefined))
    throw Error('Orientation guide guide_rotation and guide_center must appear together.');
  if (spec.guide_rotation !== undefined) rotationMatrix(spec.guide_rotation); // throws on non-frames
  if (spec.guide_center !== undefined) {
    const center = spec.guide_center;
    if (
      !Array.isArray(center) ||
      center.length !== 3 ||
      center.some((coordinate) => typeof coordinate !== 'number' || !Number.isFinite(coordinate))
    )
      throw Error('Orientation guide guide_center needs three finite coordinates.');
  }
}

// Stable content signature for no-op spec comparison: property order never
// matters and the spec is read only, never rewritten or serialized in place.
function stableSignature(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return '[' + value.map(stableSignature).join(',') + ']';
  return (
    '{' +
    Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => JSON.stringify(key) + ':' + stableSignature(value[key]))
      .join(',') +
    '}'
  );
}

/**
 * Actual draft/immutable offset load spec in physical CAD coordinates (mm,
 * degrees, original frame, +Z up). Carried read-only: the viewer never
 * mutates it or derives physical state from drawing.
 * @typedef {Object} OffsetLoadSpec
 * @property {[number, number, number]} origin Mounting bore center.
 * @property {[number, number, number]} other_end Bore exit point.
 * @property {[number, number, number]} axis Bore exit direction.
 * @property {number[]} lengths_mm Arm segment lengths (one per segment).
 * @property {number[]} angles_deg Interior bend angles (one per bend).
 * @property {number[]} [bend_sides] Bend side multipliers (default +1).
 * @property {number} rotation_deg Assembly rotation about the axis.
 * @property {{seat_faces?: any[], seat_planes?: any[], bore_quarters?: number[] | null,
 *   bore_rotation_deg: number, bore_radius_mm: number, seat_half_width_mm: number,
 *   seat_half_height_mm: number, seat_point?: [number, number, number],
 *   seat_normal?: [number, number, number], tail?: object}} [bearing]
 *   Optional bore/seat state; seat geometry is drawn only when seat_point and
 *   seat_normal are both present, and tail state is carried but not drawn.
 */

/**
 * One shared reference vector as carried inside part-orientation records and
 * accepted by setReferenceVectors. `direction` is a unit vector in original
 * CAD coordinates; `target_axis` is a signed cardinal (integer triple).
 * @typedef {Object} PartReference
 * @property {'face' | 'model_axis' | 'edge' | 'cylinder' | 'two_points'} kind
 * @property {[number, number, number]} direction Unit direction, original CAD.
 * @property {[number, number, number]} target_axis Signed cardinal target.
 * @property {number} [face_id] CAD face id for kinds face/cylinder.
 * @property {number} [edge_id] CAD edge id for kind edge.
 * @property {[number, number, number]} [model_axis] CAD axis for kind model_axis.
 * @property {[[number, number, number], [number, number, number]]} [points]
 *   Original CAD endpoint pair for kind two_points.
 */

/**
 * Canonical physical part-orientation record (parent-owned draft state).
 * `rotation` maps source CAD coordinates into the displayed study frame:
 * study = R @ (p - source_center_mm) + offset. The viewer uses the saved frame
 * directly. Picking and guides treat the record as read only.
 * @typedef {Object} PartOrientation
 * @property {[number, number, number]} source_center_mm Rigid-transform pivot (original bbox center).
 * @property {boolean} [center_at_origin] Center the rotated geometry at the study origin.
 * @property {number[]} [study_offset_mm] Translation for the centered placement.
 * @property {number[][]} rotation Final 3x3 proper rotation (rows).
 * @property {PartReference} primary Primary reference.
 * @property {PartReference | null} secondary Optional secondary reference.
 * @property {boolean} turn_over_180 In-plane turn-over flag (record identity).
 */

/**
 * One actual CAD edge chain for reference picking/drawing. Points are the
 * real source endpoints supplied by the caller (original CAD); nothing is
 * derived from the tessellation.
 * @typedef {Object} ReferenceEdge
 * @property {any} id Opaque source edge identifier returned on picks.
 * @property {Array<[number, number, number]>} points Polyline chain (2+ points).
 */

/**
 * One displayed source reference vector (setReferenceVectors entry).
 * @typedef {Object} ReferenceVector
 * @property {[number, number, number]} origin Anchor, original CAD.
 * @property {[number, number, number]} direction Direction, original CAD (non-zero).
 * @property {string} [label] Display label (defaults to Primary/Secondary).
 * @property {number} [face_id] Source face to highlight with this vector.
 * @property {number} [edge_id] Source edge chain to highlight with this vector.
 * @property {[[number, number, number], [number, number, number]]} [points]
 *   Real endpoint pair: draws both point markers and the real vector length.
 */

/**
 * Structured reference pick reported to onReferenceSelect. `position` is the
 * world hit point on the displayed preview (tessellated surface point
 * semantics, not a CAD vertex); convert to original CAD with the parent
 * formula source = R^T @ (position - offset) + source_center_mm (sourcePointFromWorld in
 * reference-transform.js).
 * @typedef {Object} ReferenceSelection
 * @property {'face' | 'edge' | 'point'} kind
 * @property {any} [faceId] Actual CAD face id (kind 'face').
 * @property {any} [edgeId] Actual source edge id (kind 'edge').
 * @property {[number, number, number]} position World hit point.
 */

/** @typedef {{direction: number[], faceIds?: number[], position?: number[], moment?: boolean}} ForceVector
 * `moment` draws a curved right-hand-axis couple instead of a force arrow. */

/**
 * Rigid wall contact support record for setRigidWalls (drawing input only).
 * All coordinates are study-frame millimetres (+Z up) and are never
 * transformed by the model-root part orientation.
 * @typedef {Object} RigidWall
 * @property {string} id Stable wall identifier (object naming only).
 * @property {string | null} [name] Optional display name.
 * @property {[number, number, number]} origin_mm Referenced support point (mm).
 * @property {[number, number, number]} [wall_point_mm] Point on the wall
 *   plane; omitted means origin_mm - clearance_mm * unit(normal).
 * @property {[number, number, number]} normal Study direction pointing INTO
 *   the permitted (free) side; must be non-zero.
 * @property {number} [clearance_mm] Initial gap along the normal, >= 0.
 * @property {boolean} [active] Highlighted/focused wall.
 * @property {boolean} [penetrating] Setup warning: wall cuts into selected faces.
 * @property {boolean | null} [engaged] Results: true contact, false separated,
 *   null/undefined for setup.
 * @property {number | null} [normal_force_n] Results contact force magnitude (N).
 * @property {[number, number, number] | null} [center_of_pressure_mm] Results
 *   contact point on the wall plane (mm).
 * @property {[number, number, number] | null} [reaction_force_n] Results wall
 *   reaction vector (N).
 */

/**
 * One pre-solve prescribed-motion glyph in study coordinates (mm/degrees).
 * The viewer uses amount only for its sign and label; it never changes the
 * physical record or derives deformation from the display arrow length.
 * @typedef {Object} PrescribedDisplacement
 * @property {string} id Stable record identifier.
 * @property {string | null} [name] Optional display name.
 * @property {'linear' | 'face_normal' | 'radial' | 'angular'} mode Motion glyph mode.
 * @property {boolean} [enabled] False omits the record from the overlay.
 * @property {number} amount Signed physical magnitude (mm, or degrees for angular).
 * @property {string} [unit] Display unit; defaults to mm (deg for angular).
 * @property {[number, number, number]} [direction] Signed linear direction, study frame.
 * @property {[number, number, number]} [axis_origin_mm] Radial/angular axis point, study frame.
 * @property {[number, number, number]} [axis_direction] Radial/angular axis direction, study frame.
 * @property {ArrayLike<any>} [faces] Selected CAD face identifiers.
 * @property {boolean} [active] Focused record.
 * @property {boolean} [hovered] Hovered record.
 * @property {any} [applied_effort] Optional result value retained by the caller.
 * @property {any} [opposing_reaction] Optional result value retained by the caller.
 */

/**
 * One virtual interference-fit bore in study coordinates (mm). The sleeve is
 * display-only and uses the exact supplied diameter and axial engagement span.
 * @typedef {Object} InterferenceFit
 * @property {string} id Stable record identifier.
 * @property {string | null} [name] Optional display name.
 * @property {boolean} [enabled] False omits the record from the overlay.
 * @property {[number, number, number]} axis_origin_mm Point on the bore axis, study frame.
 * @property {[number, number, number]} axis_direction Non-zero bore axis, study frame.
 * @property {number} bore_diameter_mm Exact virtual bore diameter.
 * @property {number} engagement_start_mm Axial start measured from axis_origin_mm.
 * @property {number} engagement_end_mm Axial end measured from axis_origin_mm.
 * @property {[number, number, number]} insertion_direction Its sign along the axis selects insertion sense.
 * @property {number} [radial_gap_mm] Negative values indicate press-fit interference.
 * @property {boolean} [engaged] Results contact state.
 * @property {boolean} [active] Focused record.
 * @property {boolean} [hovered] Hovered record.
 */

/**
 * Connection display overlay descriptor (display state only; never physical
 * result data). Two shapes share the contract:
 * - Setup/highlight shape: `patches[{faceIds, color, opacityFront, opacityBack,
 *   emphasized}]` with optional `primaryOutlines`.
 * - Connection-condition shape: `mode: 'engagement' | 'friction' | 'pressure'`,
 *   `selectable`, and patches carrying `pairKey` and `value`. With
 *   `selectable: true`, those patches become deliberate left-click targets for
 *   the `onConnectionPick` callback. Condition patches batch per quantized
 *   color into at most one front and one x-ray mesh
 *   (`connection-patch-front-batch` / `connection-patch-xray-batch`, fixed
 *   0.85/0.28 look) regardless of pair count; each batch mesh retains a
 *   per-triangle `userData.pairKeys` (and `pairValues`) mapping aligned with
 *   the raycast `hit.faceIndex`.
 * `ghostFaceIds`/`ghostOpacity` ghost and dim the surrounding bodies in either
 * shape while buried patches stay visible through the x-ray pass. Ghost opacity
 * is bounded by the current model opacity without any rebuild.
 * `hiddenFaceIds` removes faces from both the solid and ghost surface views.
 * @typedef {Object} ConnectionOverlay
 * @property {'engagement' | 'friction' | 'pressure'} [mode] Connection-condition mode marker.
 * @property {boolean} [selectable] Make condition patches with a `pairKey` left-click pickable.
 * @property {Array<{pairKey?: string, faceIds: ArrayLike<any>, color?: string, value?: number,
 *   opacityFront?: number, opacityBack?: number, emphasized?: boolean}>} patches Tinted face patches.
 * @property {{faceIds: ArrayLike<any>, color?: string}} [primaryOutlines] Outline emphasis for primary faces.
 * @property {ArrayLike<any>} [ghostFaceIds] Faces to ghost/dim while the overlay is active.
 * @property {ArrayLike<any>} [hiddenFaceIds] Faces to exclude from the solid and ghost surface views.
 * @property {number} [ghostOpacity] Ghost opacity request, bounded by current model opacity.
 */

/**
 * @typedef {Object} UnifiedViewer
 * @property {(payload: {points: ArrayLike<ArrayLike<number>>, triangles: ArrayLike<ArrayLike<number>>,
 *   face_ids: ArrayLike, bounds?: number[], sharpOutlines?: boolean}, options?: {keepCamera?: boolean}) => void} setGeometry
 *   Setup/model or exterior result geometry (mm, +Z up). Retained until a
 *   different intentional payload arrives; invalid payloads throw and leave
 *   the current scene untouched.
 * @property {() => void} clearGeometry Release the surface and its overlays while retaining the camera.
 * @property {(field: {id: any, values: ArrayLike<number>, range: [number, number],
 *   palette?: any, notEvaluated?: Uint8Array} | null) => void} setField
 *   Recolor existing geometry from saved scalar values over one supplied
 *   range. Values cover every point or every triangle. A palette reference
 *   resolves through ../palettes.js; omitting it uses the built-in default
 *   ramp. Pass null for setup shading. For point values, an optional
 *   `notEvaluated` mask (1 = placeholder, no real indicator) paints those
 *   nodes neutral gray; the caller excludes them from the range it supplies.
 * @property {(vectors: ArrayLike<ArrayLike<number>> | null) => void} setDisplacement
 *   Save the actual per-point displacement vectors used for drawing:
 *   positions = original + displacement * exaggeration.
 * @property {(spec: {setupLoad?: ForceVector, setupLoads?: ForceVector[], load?: ForceVector, loads?: ForceVector[], reaction?: ForceVector, reactionMoment?: ForceVector} | null) => void} setForceVectors
 *   Draw the configured setup direction or measured resultants at a fixed
 *   display length. Anchors and directions use the current payload's coordinates.
 *   An explicit position or area-weighted centroid anchors each arrow. The setup
 *   arrow's tip touches its application point. Null clears the guides.
 * @property {(items?: PrescribedDisplacement[] | null, options?: {visible?: boolean,
 *   mode?: 'setup' | 'results'}) => void} setPrescribedDisplacements
 *   Draw opt-in pre-solve motion glyphs in study coordinates. Linear arrows are
 *   signed and anchored at the selected surface centroid; face-normal arrows are
 *   capped at 24 representative surface points. Radial and angular glyphs include their
 *   explicit study axis. Other motions dim when a record has focus.
 *   The Setup master and prescribed-displacement switches control both views.
 *   Null or an empty enabled set clears the retained records.
 * @property {(items?: InterferenceFit[] | null, options?: {visible?: boolean,
 *   mode?: 'setup' | 'results'}) => void} setInterferenceFits
 *   Draw opt-in open-ended virtual bore sleeves at exact supplied radii and axial
 *   spans, with end rings, a dashed axis, and a signed insertion arrow. Setup
 *   visibility and style are independent of solved loads and contact pressures.
 * @property {(distance: number | null) => void} setBoreSection
 *   Move the active bore inspection ring to an axial coordinate in mm, or hide it with null.
 * @property {(selections: {fixed?: ArrayLike, loaded?: ArrayLike,
 *   refined?: ArrayLike, coupled?: ArrayLike, shoulder?: ArrayLike, wall?: ArrayLike, elastic?: ArrayLike,
 *   rigid_wall?: ArrayLike, tail?: ArrayLike}) => void} setSelections
 *   Setup colors from actual face ownership: green fixed, cyan coupled bore
 *   (#2ec4f3), orange loaded, pink/coral shoulder (#f06ba8), violet refined
 *   (every role optional, defaults to none). When roles coincide on a face
 *   the colors take precedence fixed, coupled, loaded, shoulder, refined:
 *   refinement is not a physical load/support role and may share a face with
 *   one. Field coloring takes precedence while a field is active, and
 *   `appearance.loads` hides all role colors at once. Every selection must be
 *   a plain array of face ids; an invalid payload throws and leaves the
 *   previous selection unchanged. The caller owns face-type restrictions
 *   (coupled: Cylinder bore faces only; shoulder: Plane faces validated
 *   first); the viewer derives no roles from geometry.
 * @property {(walls?: RigidWall[] | null, options?: {visible?: boolean,
 *   mode?: 'setup' | 'results'}) => void} setRigidWalls
 *   Rigid wall contact supports as study-space drawing state (mm): the group
 *   hangs directly on the scene like the floor grid and study reference
 *   planes, so the model-root part orientation never double-transforms the
 *   walls and Setup and Results draw identically. Each wall draws a
 *   translucent double-sided plate on its wall plane (sized from the
 *   displayed model AABB's projected extent plus margin, centered at the
 *   projected displayed bounds center, falling back to wall_point_mm when no
 *   bounds are loaded), a crisp border and subtle 4x4 planar grid, a normal
 *   arrow rising into +n (the permitted side), ground-hatch ticks back along
 *   -n (the blocked side), a dashed bracket from origin_mm to wall_point_mm
 *   while clearance_mm > 0 in setup mode, and — for `mode: 'results'` with
 *   `engaged: true` — a contact ring at center_of_pressure_mm. Visual states:
 *   setup steel-blue '#60a5fa' (brighter when `active`, amber '#f59e0b' when
 *   `penetrating`), results cyan-blue '#38bdf8' when engaged and ghosted slate
 *   '#64748b' when separated. Identical (walls, options, displayed bounds)
 *   content is a no-op keyed by a stable signature; a changed displayed AABB
 *   (setGeometry swap, setModelOrientation, result focus) re-projects retained
 *   walls without caller re-apply; `appearance.setup_items` /
 *   `appearance.supports` and `options.visible` only flip group visibility
 *   (no rebuild); `releaseGeometry()` disposes every wall geometry and
 *   material exactly once (disposable via disposeRigidWalls); `clearGeometry`
 *   and `dispose` drop the retained wall records, so re-apply after the
 *   former. The records are read only and never mutated.
 * @property {(faceIds: number[] | null) => void} setConnectionHighlight
 *   Show selected CAD faces through the assembly. Null clears the display overlay.
 * @property {(overlay: ConnectionOverlay | null) => void} setConnectionOverlay
 *   Structured connection display overlay (setup/highlight patches or
 *   selectable connection-condition patches). Repeated identical descriptors
 *   are a no-op; null clears the overlay and restores the full surface.
 *   Geometry and field buffers are never rebuilt: patch, outline, and ghost
 *   views share the retained attributes.
 * @property {(appearance: {model?: boolean, outlines?: boolean, mesh?: boolean,
 *   loads?: boolean, markers?: boolean, grid?: boolean, layers?: boolean,
 *   setup_items?: boolean, load_arrows?: boolean, reaction_arrows?: boolean}) => void} setAppearance
 *   Visibility-only toggles for the surface, face outlines, triangulation
 *   wireframe, load/support role colors, peak markers, floor grid, print/build
 *   frame, setup items, and independent resultant arrows. Hiding
 *   `layers` preserves an applied build frame.
 * @property {(markers: ArrayLike<{id: any, position: [number, number, number], color?: any}>) => void} setMarkers
 *   Small sphere markers at provided peak locations in original coordinates.
 * @property {(probes: Array<{kind?: string, displayName?: string, labelLines?: string[], [key: string]: any}>) => void} setResultProbes
 *   Replace the current point-probe and face-sweep visuals. Point items may
 *   include a display name and already-formatted reading lines for marker labels.
 * @property {(visible: boolean) => void} setResultProbeOverlaysVisible
 *   Toggle point-probe markers, bridges, and labels together. Defaults to true;
 *   retained probe records and face-sweep/combs visuals are unchanged.
 * @property {(visible: boolean) => void} setResultProbeLabelsVisible
 *   Toggle compact DOM labels beside current point probes' deformed end markers.
 *   Labels are off by default and effectively visible only while point overlays
 *   are visible; hover names remain independent of this label toggle.
 * @property {(handler: ((event: {type: 'start' | 'move' | 'end' | 'click', id: any,
 *   side: 'start' | 'end', [key: string]: any}) => void) | null)} setResultProbeDrag
 *   Receive probe-dot drags. A stationary press reports only `click`; movement
 *   past CLICK_LIMIT_PX reports the existing start/move/end sequence.
 * @property {(handler: ((event: {anchor: {x: number, y: number}, hit: object | null}) => void) | null)} setResultProbePlacement
 *   Temporarily route stationary left clicks to surface placement. The handler
 *   remains active until cleared; misses report hit:null and cancels report nothing.
 * @property {(point: ArrayLike<number>, values: ArrayLike<number>) => number | null} sampleResultFieldAtPoint
 *   Nearest referenced-node sample from an already-loaded per-point field at an
 *   undeformed source point. The geometry-owned index is lazy and released with
 *   geometry; the caller retains ownership of values.
 * @property {(points: {position: number[], color: string}[]) => void} setPointOverlay
 *   Screen-sized diagnostic markers at model coordinates, in pick-index order.
 * @property {(corners?: number[][] | null, color?: string) => void} setTetrahedronHighlight
 *   Draw one element at its original corner coordinates, or clear the highlight.
 * @property {(elements: {corners: number[][], color: string, faceCorners?: number[][]}[]) => void} setTetrahedronHighlights
 *   Draw several elements with independent colors and optional emphasized triangular faces.
 * @property {(value: number) => void} setExaggeration
 *   Deformation drawing multiplier clamped to [0, 3]; 0 draws the undeformed
 *   payload and 1 the true scaled displacement. Drawing only.
 * @property {(faceId: any) => [number, number, number] | null} faceNormal
 *   Physical unit normal [x, y, z] in ORIGINAL CAD coordinates, derived on
 *   demand from the first retained triangle carrying `faceId`, using original
 *   payload points. Oriented toward camera.position like legacy faceNormal():
 *   a user viewing the face from outside sees the normal pointing at them.
 *   The camera-facing decision uses the world-transformed triangle and center
 *   (model root applied), so it stays correct under setModelOrientation while
 *   the returned normal stays physical and ready for physical records
 *   (displayed frame: world = R @ normal). A viewing convention only,
 *   computed when called (never on pointermove) and never persisted; clients
 *   flip and save explicitly. Null when there is no geometry, the face id is
 *   missing, or the first triangle is degenerate.
 * @property {(frames: {direction: number[], point: number[], faceId?: number}[]) => void} setLayerFrames
 *   Draw each print direction from its original CAD bed point. The arrows
 *   ignore deformation and the camera. A face id associates an assembly arrow
 *   with its owner during instance focus. Geometry replacement clears the guides.
 * @property {(spec: OffsetLoadSpec | null) => void} setOffsetLoad
 *   Draw the offset load guide for an actual draft/immutable spec: an orange
 *   articulated polyline through the actual assembly points (offsetAssemblyPoints)
 *   with small joint/endpoint nodes keyed by chain index, plus — when the spec
 *   carries a bearing — the bore cross, quarter arcs (unselected quarters
 *   dimmed by the spec's bore_quarters), and seat rectangle from
 *   shaftRegionGuides. Bounded guide geometry only: never a solid, structural
 *   payload, picking target, or simulation, drawn in physical coordinates and
 *   never deformed. A non-null spec needs geometry first (like setField);
 *   identical spec content is a no-op keyed by a stable signature;
 *   `appearance.loads` hides the group without rebuilding it; a replacement
 *   geometry payload drops the guide so no stale arm/bore survives onto
 *   another model or result (re-apply the spec afterwards); null clears it.
 *   The spec is read only and never mutated.
 * @property {(spec: {visible: boolean, model_axes: boolean,
 *   study_planes: ('XZ' | 'YZ' | 'XY')[], show_origin?: boolean,
 *   show_center?: boolean, source_bounds?: number[], guide_rotation?: number[][],
 *   guide_center?: [number, number, number]} | null) => void} setOrientationGuide
 *   Visual orientation reference guides over the raw CAD/result coordinates
 *   of the current geometry. The model-axis rays, CAD-origin anchor, bounding
 *   box center marker, and extents box live in the source frame and follow
 *   the model placement without ever rotating twice: by default they follow
 *   the setModelOrientation root; when `guide_rotation` + `guide_center` are
 *   supplied (both or neither) that explicit source placement is used instead
 *   - for result payloads with root null so the raw axes receive R separately
 *   from the payload. Presentation only: never raycastable, never a
 *   model surface or physical geometry, never deformed. Content: six genuine
 *   model XYZ rays emanating from the actual CAD origin (raw [0, 0, 0] of the
 *   retained payload, never the bbox center), one color per signed pair —
 *   X '#e5484d', Y '#46a758', Z '#3b82f6' — with a cone head marking the
 *   positive sign and a plain line of equal length for the negative sign; a
 *   near-white '#f5f8fa' anchor sphere at the CAD origin; a distinct magenta
 *   '#e879f9' sphere at the actual retained bounds center (correct even when
 *   nonzero; when origin and center coincide the markers share the true
 *   anchor, never an invented offset); and finite translucent study XZ/YZ/XY
 *   reference planes ('#5b8aa6', double-sided, with edges) centered at the
 *   global origin in study coordinates - study owned, they never rotate with
 *   any model state. Ray lengths and plane extents derive from the real bounds of the
 *   full geometry. Flags: `visible` gates the whole guide, `model_axes` gates
 *   the rays only; `show_origin` and `show_center` independently control the
 *   CAD-origin marker and the bbox center/extents box; `source_bounds` supplies
 *   matching original-CAD bounds when an explicit result-guide placement is
 *   used; `study_planes` selects reference planes (each at most once). The guide structure is built
 *   once per geometry payload; every spec call afterwards only flips
 *   visibility or updates the source-placement matrix (no geometry rebuild, no
 *   idle render); identical spec content
 *   is a no-op. Requires geometry first (sizes come from real bounds); null
 *   clears and disposes the guides; a replacement geometry payload drops them
 *   in releaseGeometry() so no stale rays or planes survive onto another
 *   model or result (re-apply afterwards). The spec is read only and never
 *   mutated.
 * @property {(record: PartOrientation | null) => void} setModelOrientation
 *   Place the current setup payload in the study frame with one model-root
 *   matrix: study = R @ (p - source_center_mm) + offset. The retained payload buffers
 *   stay in source coordinates and model, roles, deformation,
 *   markers, the layer/offset guides, reference edges, and reference vectors
 *   follow the root in their source coordinates. Null (the default) keeps
 *   legacy original coordinates; result payloads are already study output and
 *   use null so nothing is rotated twice. Camera fitting and clipping use the
 *   displayed AABB and its pivot; the floor grid and study reference planes
 *   stay global. The record is validated first (scale, shear, reflection,
 *   non-finite entries, and wrong source center are rejected before any scene
 *   change) and carried read only: this is current-setup preview state only,
 *   never worker/backend/solver mutation, and guide or pick selection never
 *   changes physics by itself. Identical record content is a no-op; a
 *   replacement geometry payload drops the orientation (identity root) in
 *   releaseGeometry(), so re-apply the record after each setGeometry swap.
 * @property {(rotation: number[][], center: number[]) => number[] | null} getRotatedBounds
 *   Bounds of the rotated preview geometry before its study-frame translation.
 * @property {() => number[] | null} getDisplayBounds Current displayed bounds in study coordinates.
 * @property {(spec: {edges: ReferenceEdge[]} | null) => void} setReferenceElements
 *   Draw the caller's actual CAD edge chains (setReferenceElements) as
 *   reference-pick candidates: one line per chain from the provided real
 *   source endpoints, in source coordinates under the model root so the lines
 *   survive the preview transform. Never fabricated from the tessellation and
 *   never part of physical model selection. Requires geometry first;
 *   identical spec content is a no-op; replaced or cleared sources are
 *   disposed; a replacement geometry payload drops them (re-apply after each
 *   setGeometry swap). The spec is read only.
 * @property {(config: {enabled: boolean, mode?: 'face' | 'edge' | 'point' | 'mixed'}) => void} setReferencePicking
 *   Route deliberate left-clicks to `onReferenceSelect` instead of ordinary
 *   physical role selection while enabled. Modes: 'face' returns the actual
 *   CAD face id of the hit triangle; 'edge' picks among the
 *   setReferenceElements chains and returns the source edge id; 'point'
 *   returns the hit world position on the tessellated preview surface (not a
 *   CAD vertex); 'mixed' prefers an edge chain within the click slop and
 *   otherwise behaves like 'face' (falling back to 'point' when the triangle
 *   carries no face id). Picks run only on deliberate clicks (never raw
 *   pointer scans); orbit and all other interaction are unaffected; while
 *   disabled the ordinary loaded/fixed picking is unchanged and reference
 *   edges take no part in physical selection. Pure viewer state: reporting a
 *   pick never mutates physics, workers, or backend state.
 * @property {(spec: {primary?: ReferenceVector | null, secondary?: ReferenceVector | null} | null) => void} setReferenceVectors
 *   Display one or both actual source reference vectors with their labels and
 *   colors. Vectors follow the model
 *   root (source frame), never the study vectors; with `points` the real
 *   endpoint pair draws two point markers and the real vector length,
 *   otherwise the arrow is a bounded display fraction of the source diagonal.
 *   A referenced `face_id`/`edge_id` is visibly highlighted in its vector's
 *   color through a separate display pass - the physical face roles are never
 *   mutated. Requires geometry first; identical spec content is a no-op;
 *   replaced or cleared vectors, markers, labels, and highlights are disposed;
 *   a replacement geometry payload drops them (re-apply after each
 *   setGeometry swap). The spec is read only.
 * @property {() => void} fit
 *   Frame the model in the viewport, keeping the current view direction.
 * @property {(axis: 'x' | 'y' | 'z', sign?: 1 | -1) => void} setAxis
 *   Signed-axis snapshot: look from +axis by default, or -axis with sign -1;
 *   X/Y use +Z upright, Z uses +Y upright. The optional SVG dock shares this
 *   exact mapping; selecting it never mutates physical coordinates.
 * @property {(degrees: number) => void} nudge
 *   Orbit left/right by a finite degree count around the view up axis.
 * @property {() => void} resize
 *   Re-read host size; ResizeObserver calls this automatically.
 * @property {() => void} dispose
 *   Dispose every GPU resource, controls, and observer this instance owns.
 */

/**
 * Create one shared viewer engine instance rendering into `host`.
 * @param {HTMLElement} host
 * @param {{onFaceSelect?: (faceId: any, role: 'loaded' | 'fixed' | 'coupled') => void,
 *   onFacePick?: (faceId: any, gesture: {button: number, ctrlKey: boolean, shiftKey: boolean, position: number[]}) => void,
 *   onReferenceSelect?: (selection: ReferenceSelection) => void,
 *   onFaceHover?: (faceId: any | null) => void,
 *   onPointPick?: (index: number | null) => void,
 *   onConnectionPick?: (pairKey: string) => void,
 *   axisHost?: HTMLElement | null}} [options]
 *   `onFacePick` receives raw left/right/middle click intent for task-owned
 *   selection. When omitted, `onFaceSelect` reports ordinary
 *   physical role picks (left loaded, right fixed) while reference picking is
 *   disabled; `onReferenceSelect` reports structured reference picks while
 *   setReferencePicking({enabled: true}) is active. Both only report intent -
 *   the caller decides what becomes physical state. When supplied, `axisHost`
 *   owns the external study-axis dock and its placement. Camera changes only
 *   mutate its fixed node attributes; dispose removes the gizmo SVG.
 *   If supplied, `onPointPick` handles left clicks on diagnostic overlays and
 *   receives null when a deliberate click misses every marker.
 *   `onConnectionPick` receives the `pairKey` of a deliberately clicked
 *   selectable connection-condition patch (setConnectionOverlay condition
 *   mode). Only overlay patch meshes are raycast at click time and the nearest
 *   hit wins; ordinary body/point picking stays untouched when no selectable
 *   patch is under the click.
 * @returns {UnifiedViewer}
 */
export function createUnifiedViewer(
  host,
  { onFaceSelect = () => {}, onFacePick = null, onReferenceSelect = () => {}, onReferenceHover = () => {}, onFaceHover = () => {}, onPointPick = null, onConnectionPick = null, onCameraChange = null, axisHost = null } = {},
) {
  if (!host || typeof host.appendChild !== 'function')
    throw Error('createUnifiedViewer needs a host element.');

  // --- renderer, scene, camera -------------------------------------------
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
  const style = { ...APPEARANCE_DEFAULTS };
  const unscaledSurfaceColor = new THREE.Color(style.unscaled_surface_color);
  const excludedValueColor = new THREE.Color(style.excluded_value_color);
  // Neutral fixed gray for nodes whose saved indicator is a placeholder (not evaluated).
  const notEvaluatedColor = new THREE.Color(NOT_EVALUATED_COLOR);
  const surfaceColors = Object.fromEntries(
    SURFACE_COLORS.map((role) => [role, new THREE.Color(style[`${role}_color`])]),
  );
  const overlayLooks = new WeakMap();
  const legendArrows = new Map();
  function bindLook(owner, keys, update) {
    if (!overlayLooks.has(owner)) overlayLooks.set(owner, []);
    overlayLooks.get(owner).push({ keys, update });
    update();
  }
  function restyle(owner, changed) {
    for (const { keys, update } of overlayLooks.get(owner) ?? []) {
      if (keys.some((key) => changed.has(key))) update();
    }
  }
  function bindMaterial(owner, material, colorKey, opacityKey, opacityFactor = 1) {
    bindLook(owner, [colorKey, opacityKey], () => {
      material.color.set(style[colorKey]);
      material.opacity = style[opacityKey] * opacityFactor;
    });
  }
  renderer.setClearColor(style.background_color, 1);
  host.appendChild(renderer.domElement);
  const resultProbeMarkerLayer = createResultProbeMarkerLayer(host, {
    renderSvgLeaders: false,
    onLeadersChange: () => invalidate(),
  });
  resultProbeMarkerLayer.setStyle({
    showLeader: style.result_probe_leader !== false,
    leaderLength: style.result_probe_leader_length ?? 1,
  });
  resultProbeMarkerLayer.setAnnotationStyle({
    showLeader: style.annotation_leader !== false,
    leaderLength: style.annotation_leader_length ?? 1,
  });

  const scene = new THREE.Scene();
  const resultProbeLeaders = createResultProbeLeaderMesh();
  scene.add(resultProbeLeaders.mesh);
  const fillLight = new THREE.HemisphereLight(0xffffff, 0x7a8998, style.ambient_light);
  fillLight.position.set(0, 0, 1);
  scene.add(fillLight);
  const keyLight = new THREE.DirectionalLight(0xffffff, style.key_light);
  function updateKeyDirection() {
    const azimuth = THREE.MathUtils.degToRad(style.key_azimuth);
    const elevation = THREE.MathUtils.degToRad(style.key_elevation);
    const horizontal = Math.cos(elevation);
    keyLight.position.set(horizontal * Math.cos(azimuth), horizontal * Math.sin(azimuth), Math.sin(elevation));
  }
  updateKeyDirection();
  scene.add(keyLight);

  const camera = new THREE.OrthographicCamera(-50, 50, 50, -50, 0.01, 100000);
  camera.up.set(0, 0, 1);
  camera.position.set(150, 120, 180);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.16;
  controls.screenSpacePanning = true;

  // --- model root placement (setModelOrientation) ------------------------
  // One root matrix maps source CAD coordinates into the displayed study
  // frame: q = R @ (p - source_center_mm) + offset. Setup raw CAD payloads are placed
  // by the canonical part-orientation record; result payloads are already
  // study output and use null (identity). Everything expressed in source
  // coordinates (surface, outlines, deformation buffers, markers, layer and
  // offset guides, reference edges/vectors, and the model-axis guides) hangs
  // off this root so one matrix moves the whole preview without payload
  // rewrites or vertex scans; study grids/planes stay global. Scene transform
  // only: never a physics, worker, or backend mutation.
  const modelRoot = new THREE.Group();
  let generatedBodies = null;
  let generatedMeshes = [];
  let generatedFocus = null;
  let generatedPartOnly = false;
  let hiddenGeneratedIds = null;
  let resultPartVisible = true;
  modelRoot.matrixAutoUpdate = false;
  scene.add(modelRoot);

  // Screen-space contrast rims are a sibling of modelRoot so they can share its
  // source->study transform without changing any probe geometry or pick target.
  const adaptiveContrast = createAdaptiveContrastOutlines({
    renderer,
    scene,
    getBackground: () => style.background_color,
  });
  const adaptiveSweepsGroup = adaptiveContrast.group;

  const focusSphereUniforms = {
    uFocusCenter: { value: new THREE.Vector3() },
    uFocusRadius: { value: 0 },
  };
  function attachFocusSphere(material, cacheKey) {
    material.customProgramCacheKey = () => cacheKey;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uFocusCenter = focusSphereUniforms.uFocusCenter;
      shader.uniforms.uFocusRadius = focusSphereUniforms.uFocusRadius;
      shader.vertexShader =
        `varying vec3 vFocusWorldPos;\n` +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vFocusWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
        );
      shader.fragmentShader =
        `uniform vec3 uFocusCenter;\nuniform float uFocusRadius;\nvarying vec3 vFocusWorldPos;\n` +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          if (uFocusRadius > 0.0) {
            float focusDist = distance(vFocusWorldPos, uFocusCenter);
            if (focusDist > uFocusRadius) discard;
            float focusFade = 1.0 - smoothstep(uFocusRadius * 0.78, uFocusRadius, focusDist);
            diffuseColor.a *= focusFade;
          }`,
        );
    };
  }

  const litMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    metalness: style.model_metalness,
    roughness: style.model_roughness,
    side: THREE.DoubleSide,
  });
  attachFocusSphere(litMaterial, 'focus-sphere-lit-v1');
  // Flat field material keeps palette colors exactly readable; setup shading
  // stays lit. Both are retained for the instance lifetime and swapped in
  // place, never rebuilt per field change.
  const fieldMaterial = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.DoubleSide,
  });
  attachFocusSphere(fieldMaterial, 'focus-sphere-field-v1');
  const edgeMaterial = new THREE.LineBasicMaterial({
    color: style.outline_color,
    transparent: true,
    opacity: style.outline_opacity,
    depthWrite: false,
  });
  attachFocusSphere(edgeMaterial, 'focus-sphere-edge-v1');
  const setupEdgeMaterial = new THREE.LineBasicMaterial({
    color: style.setup_outline_color,
    transparent: true,
    opacity: style.setup_outline_opacity,
    depthWrite: false,
  });
  const wireMaterial = new THREE.MeshBasicMaterial({
    color: style.mesh_color,
    wireframe: true,
    transparent: true,
    opacity: style.mesh_opacity,
    depthWrite: false,
  });
  attachFocusSphere(wireMaterial, 'focus-sphere-wire-v1');

  // --- retained payload and draw state -----------------------------------
  let geometryState = null; // { payload, points, triangles, faceIds, bounds, center, diag }
  let partColor = null;
  let faceColorsByMaterial = new Map();
  let finishTexture = null;
  let studioEnvironment = null;
  let studioEnvironmentPending = false;
  let nodeIndex = null; // Uint32Array corner -> node
  let surfaceGeometry = null;
  let positionAttribute = null; // shared with the outline overlay
  let colorAttribute = null;
  let surfaceMesh = null;
  let edgeLines = null; // lazily built outlines
  let setupEdgeLines = null; // lazily built static setup-geometry outlines
  let wireframeMesh = null; // lazily built triangulation overlay
  let resultFocus = null;
  let overviewCamera = null;
  let resultHover = null;
  let setupFaceHover = null;
  let setupEdgeHover = null;
  let wholeColorUpload = false;
  let gridHelper = null; // lazily built floor guide
  let extendedGrid = null;
  let layerGuideGroup = null;
  const markersGroup = new THREE.Group();
  modelRoot.add(markersGroup); // marker positions are source coordinates
  let markerGeometry = null;
  const resultProbesGroup = new THREE.Group();
  modelRoot.add(resultProbesGroup);
  let resultProbeItems = [];
  let resultProbeVisuals = [];
  let resultProbeSphereGeo = null;
  let resultProbeOverlaysVisible = true;
  let resultProbeLabelsVisible = false;
  const studyAnnotationsGroup = new THREE.Group();
  studyAnnotationsGroup.name = 'study-annotations';
  modelRoot.add(studyAnnotationsGroup);
  let studyAnnotationItems = [];
  let studyAnnotationVisuals = [];
  let studyAnnotationSphereGeo = null;
  let studyAnnotationsVisible = true;
  const faceDisplacementCache = new Map();
  let resultProbeHoverPoint = null;
  const resultProbeProjection = new THREE.Vector3();
  let resultContextPickHandler = null;
  let resultProbeDragHandler = null;
  let resultProbePlacementHandler = null;
  let resultProbePlacementCursor = null;
  let activeProbePlacement = null;
  let resultSweepHoverHandler = null;
  let activeProbeDrag = null;
  let resultFieldSpatialIndex = null; // one lazy nearest-node index per geometry
  let probeDragLockAxis = null; // null | 0 | 1 | 2 (X | Y | Z)
  let undeformedRayMesh = null;
  let unloadedDragGhostMesh = null;
  let unloadedDragGhostFaceId = null;
  let sweepHighlightMesh = null;
  let sweepHighlightFaceId = null;
  let sweepIsolation = null; // { resultFaceId, datumFaceId, group, resultGeo, resultMat, resultIndices, datumGeo, datumMat, datumEdgeGeo, datumEdgeMat }
  const markerMaterials = new Map(); // bounded by distinct marker colors
  let markers = [];
  let displacement = null; // caller-owned per-point vectors
  let exaggeration = 1;
  let fieldState = null; // { id, values, range, perPoint, stops, palette }
  let layerGuideSignature = null;
  let offsetGroup = null; // owned offset load guide root (drawing state only)
  let offsetGuideRadius = 0; // max distance of offset arm/load points from source center
  let offsetSignature = null; // stable spec content signature for no-op calls
  const offsetGeometries = []; // owned guide geometries, disposed exactly once
  const offsetMaterials = []; // owned guide materials, disposed exactly once
  const offsetLabelResources = []; // quadrant label textures/materials
  let offsetTailStats = null;
  let offsetLegendKinds = new Set();
  let tailFaceCache = null; // one selected face per geometry; not rescanned on length edits
  let forceGuideGroup = null;
  const forceGuideEntries = { setupLoad: null, load: null, reaction: null };
  const forceGuideCentroids = new Map(); // one face set per kind on the current payload
  let forceGuideSignature = null;
  let prescribedDisplacementGroup = null; // study-owned motion glyph root
  let prescribedDisplacementSpec = null; // normalized retained { items, options }
  let prescribedDisplacementSignature = null;
  const prescribedDisplacementResources = []; // owned geometries/materials/textures
  let interferenceFitGroup = null; // study-owned virtual bore root
  let interferenceFitSpec = null; // normalized retained { items, options }
  let interferenceFitSignature = null;
  const interferenceFitResources = []; // owned geometries/materials
  let referenceGuide = null; // owned visual orientation reference guide root
  let referenceGuideAxes = null; // CAD-axis ray group (visibility target)
  let referenceGuideOrigin = null; // actual source-CAD origin marker
  let referenceGuideCenter = null; // source bbox center marker + extents box
  let referenceGuideSourceRoot = null; // source-frame placement for axes/center/box
  let referenceGuidePlanes = null; // { XZ, YZ, XY } study-plane groups (visibility targets)
  let referenceGuidePlanePicks = null; // { XZ, YZ, XY } raycast targets for direct plane picking
  let referenceGuidePlaneBorders = null; // { XZ, YZ, XY } border loops for hover emphasis
  let hoveredStudyPlane = null;
  let referenceGuideSpec = null; // last applied { visible, model_axes, study_planes, ... }
  let referenceGuideSignature = null; // stable spec content signature for no-op calls
  const referenceGeometries = []; // owned guide geometries, disposed exactly once
  const referenceMaterials = []; // owned guide materials, disposed exactly once
  let orientation = null; // applied { center, rotation } source->study frame (read only)
  let orientationSignature = null; // stable record signature for no-op calls
  let referenceElementGroup = null; // owned CAD edge-chain lines (drawing/pick candidates)
  let referenceElementsSignature = null;
  const referenceElementResources = []; // owned chain geometries/materials, disposed once
  let referenceEdgesById = new Map(); // edge id -> chain line (highlight lookup)
  let referenceEdgeMaterials = null;
  let highlightedEdges = [];
  const referencePicking = { enabled: false, mode: 'face' }; // setReferencePicking state
  let referenceVectorGroup = null; // owned source reference vectors/labels/markers
  let referenceVectorsSignature = null;
  let referenceVectorsSpec = null; // normalized display entries driving highlights
  const referenceVectorResources = []; // owned arrows/labels/markers, disposed once
  let referenceHighlightFaces = new Map(); // faceId -> THREE.Color (display pass only)
  let connectionHighlight = null;
  let connectionOverlay = null;
  let selections = Object.fromEntries(FACE_ROLE_ORDER.map((role) => [role, new Set()]));
  const appearance = {
    model: true,
    outlines: true,
    setup_outlines: false,
    mesh: false,
    setup_items: true,
    loads: true,
    markers: true,
    grid: true,
    layers: true,
    load_arrows: true,
    reaction_arrows: true,
  };
  let extent = 100; // world height shown at zoom 1
  let studyGizmo = null; // study-frame SVG in the caller-owned external dock
  let screensaver = null;
  const snapAxis = { index: 0, sign: 1 };
  let fitted = false;
  let disposed = false;

  function syncStudioReflections() {
    litMaterial.envMapIntensity = style.reflection_intensity;
    litMaterial.envMapRotation.z = THREE.MathUtils.degToRad(style.reflection_rotation);
    if (studioEnvironment || studioEnvironmentPending || !surfaceMesh?.visible || fieldState || !style.reflection_intensity)
      return;
    // Geometry and its analytical field can arrive in the same update.
    // Wait for both before allocating a map for the first visible lit surface.
    studioEnvironmentPending = true;
    queueMicrotask(() => {
      studioEnvironmentPending = false;
      if (disposed || !surfaceMesh?.visible || fieldState || !style.reflection_intensity) return;
      studioEnvironment = createStudioEnvironment(renderer);
      litMaterial.envMap = studioEnvironment.texture;
      litMaterial.needsUpdate = true;
      invalidate();
    });
  }

  // --- render scheduling: on invalidation or live interaction only -------
  let dirty = true;
  let rafId = 0;
  let interacting = false;
  function invalidate() {
    dirty = true;
    ensureFrame();
  }
  function ensureFrame() {
    if (!rafId && !disposed) rafId = requestAnimationFrame(frame);
  }
  /** Shared live/capture render path, including the adaptive contrast post-pass. */
  function renderSceneView(view, { updateMarkers = false, refreshClipping = true } = {}) {
    if (refreshClipping) updateClipping(view);
    view.updateMatrixWorld();
    scene.updateMatrixWorld();
    if (updateMarkers) updateResultProbeMarkers(view);
    adaptiveSweepsGroup.matrix.copy(modelRoot.matrixWorld);
    adaptiveSweepsGroup.matrixWorldNeedsUpdate = true;
    adaptiveContrast.render(view);
  }
  function frame(time) {
    rafId = 0;
    if (disposed) return;
    const view = screensaver?.camera ?? camera;
    if (screensaver) advanceScreensaver(time);
    const moved = !screensaver && controls.update();
    if (moved || screensaver) dirty = true;
    if (dirty) {
      renderSceneView(view, { updateMarkers: true });
      if (!screensaver) studyGizmo?.render(camera.quaternion.toArray());
      dirty = false;
    }
    if (screensaver || interacting || moved) ensureFrame();
  }
  controls.addEventListener('start', () => {
    interacting = true;
    ensureFrame();
  });
  controls.addEventListener('end', () => {
    interacting = false;
    ensureFrame();
  });
  let suppressCameraEvent = false;
  function getCameraPose() {
    return {
      position: camera.position.toArray(),
      target: controls.target.toArray(),
      up: camera.up.toArray(),
      zoom: camera.zoom,
      extent,
    };
  }
  function setCameraPose(pose) {
    if (!pose || !Array.isArray(pose.position) || !Array.isArray(pose.target)) return;
    suppressCameraEvent = true;
    try {
      if (Number.isFinite(pose.extent) && pose.extent > 0 && pose.extent !== extent) {
        extent = pose.extent;
        resize();
      }
      camera.position.fromArray(pose.position);
      controls.target.fromArray(pose.target);
      if (Array.isArray(pose.up) && pose.up.length === 3) camera.up.fromArray(pose.up);
      if (Number.isFinite(pose.zoom) && pose.zoom > 0) camera.zoom = pose.zoom;
      camera.updateProjectionMatrix();
      controls.update();
    } finally {
      suppressCameraEvent = false;
    }
    invalidate();
  }
  controls.addEventListener('change', () => {
    invalidate();
    if (!suppressCameraEvent && typeof onCameraChange === 'function') onCameraChange(getCameraPose());
  });

  function updateClipping(view) {
    if (!geometryState) return;
    const distance = view.position.distanceTo(geometryState.center);
    const extent = Math.max(
      geometryState.diag,
      offsetGroup?.visible && offsetGuideRadius > 0 ? offsetGuideRadius + geometryState.diag * 0.5 : 0,
    );
    const near = view.isOrthographicCamera ? distance - extent : Math.max(0.01, distance - extent);
    const far = distance + extent;
    if (near !== view.near || far !== view.far) {
      view.near = near;
      view.far = far;
      view.updateProjectionMatrix();
    }
  }

  // --- coloring: selection roles and field palette passes ---------------
  // Reference highlights (setReferenceVectors) are display feedback in a
  // separate pass: they take visual precedence over field and role colors but
  // never enter the physical role sets.
  function baseSurfaceColor(face) {
    return faceColorsByMaterial.get(face) ?? partColor ?? surfaceColors.model;
  }

  function setupFaceColors() {
    const colors = new Map();
    if (!appearance.setup_items || !appearance.loads) return colors;
    for (const role of FACE_ROLE_ORDER) {
      if (!style[APPEARANCE_SETTINGS[`${role}_color`].legend.visibility]) continue;
      const tint = surfaceColors[role];
      const strength = style[`${role}_strength`];
      if (strength === 0) continue;
      for (const face of selections[role]) {
        const base = colors.get(face) ?? baseSurfaceColor(face);
        colors.set(face, strength === 1 ? tint : base.clone().lerp(tint, strength));
      }
    }
    return colors;
  }

  function paintColors(triangles = null, focusedRange = null) {
    if (!colorAttribute) return;
    const colors = colorAttribute.array;
    const corners = triangles ? triangles.length * 3 : nodeIndex.length;
    const field = fieldState;
    const faceColors = field ? null : setupFaceColors();
    const highlighted = referenceHighlightFaces.size > 0 && style.alignment_highlight > 0;
    for (let index = 0; index < corners; index++) {
      const corner = triangles ? triangles[(index / 3) | 0] * 3 + index % 3 : index;
      const face = geometryState.faceIds[(corner / 3) | 0];
      const highlight = highlighted ? referenceHighlightFaces.get(face) : undefined;
      let color;
      if (highlight && style.alignment_highlight === 1) {
        color = highlight;
      } else if (field) {
        const value = field.perPoint
          ? field.values[nodeIndex[corner]]
          : field.values[(corner / 3) | 0];
        const unevaluated = field.perPoint && field.notEvaluated?.[nodeIndex[corner]] === 1;
        const excluded =
          !Number.isFinite(value) ||
          (field.excludeMin != null && value < field.excludeMin) ||
          (field.excludeMax != null && value > field.excludeMax);
        const range = focusedRange ?? (field.faceRanges ? field.faceRanges.get(face) : field.range);
        color = unevaluated
          ? notEvaluatedColor
          : excluded
          ? excludedValueColor
          : range
            ? samplePalette(field.stops, scalePosition(value, range[0], range[1]))
            : unscaledSurfaceColor;
      } else {
        color = faceColors.get(face) ?? baseSurfaceColor(face);
      }
      const offset = corner * 3;
      const amount = style.alignment_highlight;
      if (highlight && amount < 1) {
        colors[offset] = color.r + (highlight.r - color.r) * amount;
        colors[offset + 1] = color.g + (highlight.g - color.g) * amount;
        colors[offset + 2] = color.b + (highlight.b - color.b) * amount;
      } else {
        colors[offset] = color.r;
        colors[offset + 1] = color.g;
        colors[offset + 2] = color.b;
      }
    }
    if (triangles && !wholeColorUpload) {
      let start = 0;
      for (let i = 1; i <= triangles.length; i++) {
        if (i < triangles.length && triangles[i] === triangles[i - 1] + 1) continue;
        colorAttribute.addUpdateRange(triangles[start] * 9, (i - start) * 9);
        start = i;
      }
    } else if (!triangles) {
      wholeColorUpload = true;
      colorAttribute.clearUpdateRanges();
    }
    colorAttribute.needsUpdate = true;
    updateSweepIsolationGeometry();
  }

  // --- lazy optional overlays -------------------------------------------
  function ensureEdges() {
    if (edgeLines || !geometryState) return;
    const { triangles, points, faceIds, payload } = geometryState;
    const pairs = payload.sharpOutlines
      ? sharpEdgePairs(triangles, points, EDGE_ANGLE_DEGREES)
      : surfaceOutlinePairs(triangles, faceIds, points.length);
    const edgeGeometry = new THREE.BufferGeometry();
    // Share the surface position attribute so outlines follow deformation
    // without copying or rebuilding the edge set.
    edgeGeometry.setAttribute('position', positionAttribute);
    edgeGeometry.setIndex(new THREE.BufferAttribute(pairs, 1));
    edgeLines = new THREE.LineSegments(edgeGeometry, edgeMaterial);
    edgeLines.name = 'model-outlines';
    edgeLines.frustumCulled = false;
    edgeLines.renderOrder = connectionOverlay ? 35 : 1; // Draw face outlines over triangulation and setup overlays.
    edgeLines.visible = appearance.outlines;
    modelRoot.add(edgeLines); // source coordinates: outlines follow the root
    if (resultFocus) applyFocusOutlines();
  }
  function ensureSetupEdges() {
    if (setupEdgeLines || !geometryState || !nodeIndex) return;
    const { triangles, points, faceIds, payload } = geometryState;
    const pairs = payload.sharpOutlines
      ? sharpEdgePairs(triangles, points, EDGE_ANGLE_DEGREES)
      : surfaceOutlinePairs(triangles, faceIds, points.length);
    const positions = new Float32Array(pairs.length * 3);
    for (let i = 0; i < pairs.length; i += 1) {
      const pt = points[nodeIndex[pairs[i]]];
      const o = i * 3;
      positions[o] = pt[0];
      positions[o + 1] = pt[1];
      positions[o + 2] = pt[2];
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    setupEdgeLines = new THREE.LineSegments(geo, setupEdgeMaterial);
    setupEdgeLines.name = 'setup-outlines';
    setupEdgeLines.frustumCulled = false;
    setupEdgeLines.renderOrder = 2;
    setupEdgeLines.visible = Boolean(appearance.setup_items && appearance.setup_outlines);
    modelRoot.add(setupEdgeLines);
  }
  function ensureWireframe() {
    if (wireframeMesh || !geometryState) return;
    wireframeMesh = new THREE.Mesh(resultFocus?.geometry ?? surfaceGeometry, wireMaterial);
    wireframeMesh.name = 'calculation-mesh';
    wireframeMesh.frustumCulled = false;
    wireframeMesh.visible = appearance.mesh;
    modelRoot.add(wireframeMesh); // source coordinates: overlay follows the root
  }
  function ensureGrid() {
    if (gridHelper || !geometryState) return;
    const { displayBounds, center, diag } = geometryState;
    const width = Math.max(displayBounds[3] - displayBounds[0], displayBounds[4] - displayBounds[1]);
    const span = Math.max(width, diag * 0.05) * 1.5;
    gridHelper = new THREE.GridHelper(span, GRID_DIVISIONS);
    const minor = gridHelper.material;
    minor.vertexColors = false;
    gridHelper.material = [minor, minor.clone()];
    // GridHelper emits four vertices per step, with the two center lines together.
    const centerStart = (GRID_DIVISIONS / 2) * 4;
    gridHelper.geometry.addGroup(0, centerStart, 0);
    gridHelper.geometry.addGroup(centerStart, 4, 1);
    gridHelper.geometry.addGroup(centerStart + 4, centerStart, 0);
    gridHelper.rotation.x = Math.PI / 2; // XY floor for +Z up
    gridHelper.position.set(center.x, center.y, displayBounds[2]);
    scene.add(gridHelper);
    bindLook(gridHelper, ['grid_color', 'grid_center_color', 'grid_minor_opacity',
      'grid_center_opacity', 'grid_opacity', 'grid_scale',
      'grid_extent', 'grid_width_mm', 'grid_spacing_mm'], () => {
      const [minor, center] = gridHelper.material;
      minor.color.set(style.grid_color);
      center.color.set(style.grid_center_color);
      setMaterialOpacity(minor, style.grid_opacity * style.grid_minor_opacity);
      setMaterialOpacity(center, style.grid_opacity * style.grid_center_opacity);
      gridHelper.scale.setScalar(style.grid_scale);
      if (style.grid_extent !== 'auto') {
        if (!extendedGrid) {
          extendedGrid = createExtendedGuide({ axes: [0, 1], grid: true });
          extendedGrid.name = 'extended-distance-grid';
          extendedGrid.material.uniforms.guideOrigin.value.copy(gridHelper.position);
          scene.add(extendedGrid);
        }
        const uniforms = extendedGrid.material.uniforms;
        uniforms.guideColor.value.copy(minor.color);
        uniforms.accentColor.value.copy(center.color);
        uniforms.guideOpacity.value = minor.opacity;
        uniforms.accentOpacity.value = center.opacity;
        uniforms.radius.value = style.grid_extent === 'fixed' ? style.grid_width_mm / 2 : 0;
        uniforms.spacing.value = style.grid_spacing_mm || (span * style.grid_scale) / GRID_DIVISIONS;
      }
      updateGridVisibility();
    });
  }
  function updateGridVisibility() {
    const auto = style.grid_extent === 'auto';
    if (gridHelper) gridHelper.visible = appearance.grid && auto;
    if (extendedGrid) extendedGrid.visible = appearance.grid && !auto;
  }
  // The floor grid is study-owned (never under the model root); only its
  // placement follows the displayed AABB when the orientation changes.
  function rebuildGrid() {
    if (!gridHelper) return;
    disposeGrid();
    ensureGrid();
  }
  function disposeGrid() {
    if (!gridHelper) return;
    scene.remove(gridHelper);
    gridHelper.geometry.dispose();
    for (const material of gridHelper.material) material.dispose();
    gridHelper = null;
    if (extendedGrid) {
      scene.remove(extendedGrid);
      extendedGrid.geometry.dispose();
      extendedGrid.material.dispose();
      extendedGrid = null;
    }
  }
  function applyAppearance() {
    const showPart = resultPartVisible && !generatedFocus && !sweepIsolation;
    if (surfaceMesh) surfaceMesh.visible = appearance.model && showPart;
    // The ghost view mirrors the surface's visibility without any rebuild.
    if (connectionOverlay) syncConnectionOverlayStyle();
    if (appearance.outlines) ensureEdges();
    if (edgeLines) edgeLines.visible = appearance.outlines && showPart;
    const showSetupOutlines = Boolean(appearance.setup_items && appearance.setup_outlines);
    if (showSetupOutlines) ensureSetupEdges();
    if (setupEdgeLines) setupEdgeLines.visible = showSetupOutlines && showPart;
    if (appearance.mesh) ensureWireframe();
    if (wireframeMesh) wireframeMesh.visible = appearance.mesh && showPart;
    if (appearance.grid) ensureGrid();
    updateGridVisibility();
    applyMarkerStyles();
    updateLayerVisibility();
    // The offset load guide group likewise survives ordinary visibility
    // toggles without any rebuild.
    if (offsetGroup) offsetGroup.visible = appearance.setup_items && appearance.loads;
    // Rigid wall supports follow appearance visibility the same way:
    // flipping visibility never rebuilds geometry.
    updateRigidWallVisibility();
    updatePrescribedDisplacementVisibility();
    updateInterferenceFitVisibility();
    if (forceGuideGroup) {
      forceGuideGroup.visible = showPart;
      if (forceGuideEntries.setupLoad) {
        forceGuideEntries.setupLoad.visible = appearance.setup_items && style.setup_load_arrow;
      }
      if (forceGuideEntries.load) forceGuideEntries.load.visible = appearance.load_arrows;
      if (forceGuideEntries.reaction) forceGuideEntries.reaction.visible = appearance.reaction_arrows;
    }
    syncGeneratedMeshes();
    invalidate();
  }

  function syncGeneratedMeshes() {
    for (const item of generatedMeshes) {
      const { body, mesh } = item;
      if (body.head_translation_mm && item.exaggeration !== exaggeration) {
        const positions = mesh.geometry.getAttribute('position');
        const [dx, dy, dz] = body.head_translation_mm;
        for (let i = body.head_point_start; i < positions.count; i++) {
          const [x, y, z] = body.points[i];
          positions.setXYZ(i, x + dx * exaggeration, y + dy * exaggeration, z + dz * exaggeration);
        }
        positions.needsUpdate = true;
        mesh.geometry.computeBoundingBox();
        mesh.geometry.computeBoundingSphere();
        item.exaggeration = exaggeration;
      }
      mesh.visible = appearance.model && !generatedPartOnly && !hiddenGeneratedIds?.includes(body.instance_id)
        && (!generatedFocus || generatedFocus === body.instance_id);
    }
  }

  function releaseGeneratedBodies() {
    for (const { mesh } of generatedMeshes) {
      modelRoot.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    generatedMeshes = [];
    generatedBodies = null;
    generatedFocus = null;
    generatedPartOnly = false;
    resultPartVisible = true;
  }

  function setGeneratedBodies(bodies, focus = null, partOnly = false, showPart = true, hiddenIds = null) {
    if (!geometryState) return;
    if (generatedBodies === bodies && generatedFocus === focus && generatedPartOnly === partOnly
      && resultPartVisible === showPart && hiddenGeneratedIds === hiddenIds) return;
    if (generatedFocus && (focus !== generatedFocus || bodies !== generatedBodies)) clearResultFocus(true);
    if (generatedBodies !== bodies) {
      releaseGeneratedBodies();
      generatedBodies = bodies;
      for (const body of bodies ?? []) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(body.points.flat(), 3));
        geometry.setIndex(body.triangles.flat());
        geometry.computeVertexNormals();
        geometry.computeBoundingBox();
        const color = '#aab5ca';
        const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: .45, flatShading: true }));
        mesh.name = body.name;
        modelRoot.add(mesh);
        generatedMeshes.push({ body, mesh, color, exaggeration: 0 });
      }
    }
    const changedFocus = generatedFocus !== focus;
    generatedFocus = focus;
    generatedPartOnly = partOnly;
    hiddenGeneratedIds = hiddenIds;
    resultPartVisible = showPart;
    applyAppearance();
    const item = generatedMeshes.find(({ body }) => body.instance_id === focus);
    if (item && changedFocus) {
      overviewCamera = {
        bounds: geometryState.displayBounds, extent, zoom: camera.zoom, target: controls.target.clone(),
        position: camera.position.clone(), quaternion: camera.quaternion.clone(), up: camera.up.clone(),
      };
      const box = item.mesh.geometry.boundingBox;
      updateFocusBounds([...box.min.toArray(), ...box.max.toArray()]);
      frameView(null);
    }
  }

  function setGeneratedBodyHover(idOrIds) {
    const hovered = Array.isArray(idOrIds) ? new Set(idOrIds) : null;
    for (const item of generatedMeshes) {
      const match = hovered ? hovered.has(item.body.instance_id) : item.body.instance_id === idOrIds;
      item.mesh.material.color.set(match ? style.alignment_primary_color : item.color);
    }
    if (generatedMeshes.length) invalidate();
  }

  function disposeForceGuides() {
    if (forceGuideGroup) {
      modelRoot.remove(forceGuideGroup);
      forceGuideGroup.traverse((object) => {
        if (typeof object.dispose === 'function') object.dispose();
      });
    }
    forceGuideGroup = null;
    forceGuideEntries.setupLoad = null;
    forceGuideEntries.load = null;
    forceGuideEntries.reaction = null;
    forceGuideSignature = null;
  }

  function setForceVectors(spec) {
    if (spec == null) {
      if (!forceGuideGroup) return;
      disposeForceGuides();
      invalidate();
      return;
    }
    if (!geometryState) throw Error('setGeometry must be called before setForceVectors.');
    const entries = [];
    const requested = [
      ['setupLoad', spec.setupLoad], ['load', spec.load], ['reaction', spec.reaction],
      ['reaction', spec.reactionMoment],
      ...(spec.setupLoads ?? []).map((entry) => ['setupLoad', entry]),
      ...(spec.loads ?? []).map((entry) => ['load', entry]),
    ];
    for (const [kind, entry] of requested) {
      if (!entry) continue;
      const direction = entry.direction;
      if (!Array.isArray(direction) || direction.length !== 3 || !direction.every(Number.isFinite))
        throw Error(`${kind} force direction must hold three finite coordinates.`);
      const length = Math.hypot(...direction);
      if (!Number.isFinite(length) || length < 1e-12) continue;
      let position = null;
      if (entry.position != null) {
        if (!Array.isArray(entry.position) || entry.position.length !== 3 || !entry.position.every(Number.isFinite))
          throw Error(`${kind} force position must hold three finite coordinates.`);
        position = [...entry.position];
      } else {
        const faceKey = `${kind}:${JSON.stringify(entry.faceIds ?? [])}`;
        if (forceGuideCentroids.has(faceKey)) position = forceGuideCentroids.get(faceKey);
        else {
          position = selectedSurfaceCentroid(
            geometryState.points, geometryState.triangles, geometryState.faceIds, entry.faceIds ?? [],
          );
          if (forceGuideCentroids.size >= 64) forceGuideCentroids.clear();
          forceGuideCentroids.set(faceKey, position);
        }
      }
      // Validate every entry before touching the current drawing.
      if (position) entries.push({ kind, direction: direction.map((value) => value / length), position, moment: entry.moment === true });
    }
    const signature = JSON.stringify(entries);
    if (signature === forceGuideSignature) return;
    disposeForceGuides();
    forceGuideGroup = new THREE.Group();
    for (const entry of entries) {
      const setup = entry.kind === 'setupLoad';
      const direction = new THREE.Vector3(...entry.direction);
      const position = new THREE.Vector3(...entry.position);
      const arrow = entry.moment ? curvedMomentArrow(direction, position) : new THREE.ArrowHelper(direction, position);
      prepareOverlayArrow(arrow, 22);
      bindArrowLook(forceGuideGroup, arrow, setup ? 'setup_load_arrow' : `${entry.kind}_arrow`,
        geometryState.diag * 0.28, 0.28, 0.16,
        setup ? { tip: !entry.moment } : { overallScale: 'force_arrow_scale' });
      const group = new THREE.Group();
      group.name = entry.moment ? `${entry.kind}-moment` : setup ? 'setup-load-direction' : `${entry.kind}-force-resultant`;
      group.add(arrow);
      if (setup) {
        if (!forceGuideEntries.setupLoad) {
          forceGuideEntries.setupLoad = new THREE.Group();
          forceGuideEntries.setupLoad.name = 'setup-load-directions';
          bindLook(forceGuideGroup, ['setup_load_arrow'], () => {
            forceGuideEntries.setupLoad.visible = appearance.setup_items && style.setup_load_arrow;
          });
          forceGuideGroup.add(forceGuideEntries.setupLoad);
        }
        forceGuideEntries.setupLoad.add(group);
      } else {
        if (!forceGuideEntries[entry.kind]) {
          forceGuideEntries[entry.kind] = new THREE.Group();
          forceGuideGroup.add(forceGuideEntries[entry.kind]);
        }
        forceGuideEntries[entry.kind].add(group);
      }
    }
    modelRoot.add(forceGuideGroup);
    forceGuideSignature = signature;
    applyAppearance();
  }

  function curvedMomentArrow(direction, position) {
    const arrow = new THREE.Group();
    arrow.position.copy(position);
    arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction);
    const points = Array.from({ length: 33 }, (_, index) => {
      const angle = index / 32 * 1.5 * Math.PI;
      return new THREE.Vector3(Math.cos(angle), Math.sin(angle), 0);
    });
    arrow.line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial());
    arrow.cone = new THREE.Mesh(new THREE.ConeGeometry(0.5, 1, 12), new THREE.MeshBasicMaterial());
    // Positive angles around local +Z follow the right-hand rule. The end
    // point is on −Y and its tangent heads along +X.
    arrow.cone.rotation.z = -Math.PI / 2;
    arrow.add(arrow.line, arrow.cone);
    arrow.setLength = (length, headLength, headWidth) => {
      const radius = length * 0.55;
      arrow.line.scale.setScalar(radius);
      arrow.cone.position.set(0, -radius, 0);
      arrow.cone.scale.set(headWidth, headLength, headWidth);
    };
    arrow.dispose = () => {
      for (const child of [arrow.line, arrow.cone]) {
        child.geometry.dispose();
        child.material.dispose();
      }
    };
    return arrow;
  }

  function prepareOverlayArrow(arrow, order) {
    for (const child of [arrow.line, arrow.cone]) {
      child.renderOrder = order;
      child.material.transparent = true;
      child.material.depthTest = false;
      child.material.depthWrite = false;
    }
  }

  function bindArrowLook(owner, arrow, prefix, baseLength, headRatio, widthRatio, { overallScale, tip } = {}) {
    const colorKey = `${prefix}_color`;
    if (APPEARANCE_SETTINGS[colorKey]?.legend) {
      if (!legendArrows.has(owner)) {
        legendArrows.set(owner, []);
        owner.addEventListener('removed', () => legendArrows.delete(owner));
      }
      legendArrows.get(owner).push({ colorKey, arrow });
    }
    const opacityKey = `${prefix}_opacity`;
    const scaleKey = `${prefix}_scale`;
    const widthKey = `${prefix}_width`;
    const anchor = tip ? arrow.position.clone() : null;
    bindLook(owner, [colorKey, opacityKey, scaleKey, widthKey, overallScale, 'global_arrow_scale', 'global_arrow_head_width'], () => {
      const length = baseLength * style[scaleKey] * (style[overallScale] ?? 1) * (style.global_arrow_scale ?? 1);
      arrow.setLength(length, length * headRatio, length * widthRatio * style[widthKey] * (style.global_arrow_head_width ?? 1));
      if (anchor) arrow.position.set(0, -length, 0).applyQuaternion(arrow.quaternion).add(anchor);
      arrow.line.material.color.set(style[colorKey]);
      arrow.cone.material.color.set(style[colorKey]);
      arrow.line.material.opacity = arrow.cone.material.opacity = style[opacityKey];
    });
  }

  function updateLayerVisibility() {
    if (!layerGuideGroup) return;
    layerGuideGroup.visible = appearance.setup_items && appearance.layers && resultPartVisible && !generatedFocus;
    for (const arrow of layerGuideGroup.children) {
      arrow.visible = !resultFocus || resultFocus.faces.has(arrow.userData.faceId);
    }
  }

  function disposeLayerGuides() {
    if (!layerGuideGroup) return;
    modelRoot.remove(layerGuideGroup);
    for (const arrow of layerGuideGroup.children) arrow.dispose();
    layerGuideGroup = null;
    layerGuideSignature = null;
  }

  // --- offset load guide (drawing state over the retained spec) ----------
  // One owned group at a time: an orange articulated polyline through the
  // actual assembly points with small joint/endpoint nodes, plus the bore
  // cross, quarter arcs, and seat rectangle from shaftRegionGuides. Bounded
  // guide geometry only — never a solid, structural payload, picking target,
  // or simulation. Tracked geometries/materials are disposed exactly once
  // even where meshes share one geometry (the joint nodes share a sphere),
  // and clearing the signature makes an equal spec re-applied after a
  // payload change rebuild against the new geometry.
  function disposeOffsetGuide() {
    if (offsetGroup) {
      modelRoot.remove(offsetGroup);
      offsetGroup = null;
    }
    for (const geometry of offsetGeometries) geometry.dispose();
    for (const material of offsetMaterials) material.dispose();
    for (const resource of offsetLabelResources) resource.dispose();
    offsetGeometries.length = 0;
    offsetMaterials.length = 0;
    offsetLabelResources.length = 0;
    offsetTailStats = null;
    offsetLegendKinds = new Set();
    offsetSignature = null;
    offsetGuideRadius = 0;
  }

  function buildOffsetGuide(spec) {
    const group = new THREE.Group();
    const trackGeometry = (geometry) => (offsetGeometries.push(geometry), geometry);
    const trackMaterial = (material) => (offsetMaterials.push(material), material);
    // Guide overlays draw through the body like the legacy offset/bearing
    // guides and the print-direction arrow. Colors and contrast are drawing
    // state; the geometry is the spec's own physical coordinates.
    const lineMaterial = (prefix) => {
      const material = trackMaterial(new THREE.LineBasicMaterial({
        transparent: true, depthTest: false, depthWrite: false,
      }));
      bindMaterial(group, material, `${prefix}_color`, `${prefix}_opacity`);
      return material;
    };
    const attach = (object, visibilityKey) => {
      group.add(object);
      offsetLegendKinds.add(visibilityKey);
      bindLook(group, [visibilityKey], () => { object.visible = style[visibilityKey]; });
    };
    const guideMaterial = lineMaterial('offset');
    const assembly = offsetAssemblyPoints(spec); // actual assembly points (mm)
    offsetGuideRadius = assembly.reduce(
      (maxDist, pt) => Math.max(maxDist, pt.distanceTo(geometryState.sourceCenter)),
      0,
    );
    const arm = new THREE.Line(
      trackGeometry(new THREE.BufferGeometry().setFromPoints(assembly)),
      guideMaterial,
    );
    arm.renderOrder = 30;
    attach(arm, 'offset_assembly');
    // Small joint/endpoint nodes at every assembly point, keyed by their
    // point index in the explicit spec chain.
    const nodeGeometry = trackGeometry(
      new THREE.SphereGeometry(Math.max(geometryState.sourceDiag * OFFSET_NODE_FRACTION, 0.05), 12, 8),
    );
    const nodeMaterial = trackMaterial(
      new THREE.MeshBasicMaterial({
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    );
    bindMaterial(group, nodeMaterial, 'offset_node_color', 'offset_node_opacity');
    assembly.forEach((point, pointIndex) => {
      const node = new THREE.Mesh(nodeGeometry, nodeMaterial);
      node.position.copy(point);
      node.userData.pointIndex = pointIndex;
      attach(node, 'offset_nodes');
      bindLook(group, ['offset_node_scale', 'global_marker_scale'], () => node.scale.setScalar((style.offset_node_scale ?? 1) * (style.global_marker_scale ?? 1)));
    });
    // Bore cross, quarter arcs, and seat rectangle from the actual computed
    // guides. Quarter dimming is keyed from the spec's bore_quarters (all
    // quarters bright when the field is absent); the seat rectangle is drawn
    // only when the guides return one.
    const guides = shaftRegionGuides(spec);
    if (guides) {
      const boreMaterial = lineMaterial('bore');
      const dimMaterial = lineMaterial('bore_inactive');
      const cross = new THREE.LineSegments(
        trackGeometry(new THREE.BufferGeometry().setFromPoints(guides.cross)),
        lineMaterial('bore_cross'),
      );
      cross.renderOrder = 31;
      attach(cross, 'bore_cross');
      const selected = new Set(spec.bearing.bore_quarters ?? [0, 1, 2, 3]);
      guides.quarters.forEach((quarterPoints, quarter) => {
        const arc = new THREE.Line(
          trackGeometry(new THREE.BufferGeometry().setFromPoints(quarterPoints)),
          selected.has(quarter) ? boreMaterial : dimMaterial,
        );
        arc.userData.quarter = quarter;
        arc.renderOrder = 31;
        attach(arc, 'bore_quarters');
        // Number the real solver quadrants. Camera-facing labels stay readable
        // from either end of the bore; positions follow contact-plane rotation.
        const label = makeLabelSprite(
          group,
          `Q${quarter + 1}`,
          Math.max(spec.bearing.bore_radius_mm * 0.32, geometryState.sourceDiag * 0.018),
          {
            color: 'bore_label_color', background: 'bore_label_background',
            scale: 'bore_label_scale', opacity: 'bore_label_opacity',
            opacityMultiplier: selected.has(quarter) ? 1 : 0.45,
          },
          offsetLabelResources,
        );
        const middle = quarterPoints[Math.floor(quarterPoints.length / 2)];
        label.position.copy(middle).sub(new THREE.Vector3(...spec.origin))
          .multiplyScalar(1.3).add(new THREE.Vector3(...spec.origin));
        label.renderOrder = 32;
        attach(label, 'bore_labels');
      });
      if (guides.seat.length) {
        const seat = new THREE.Line(
          trackGeometry(new THREE.BufferGeometry().setFromPoints(guides.seat)),
          lineMaterial('seat'),
        );
        seat.renderOrder = 31;
        attach(seat, 'bore_seat');
      }
    }
    const tail = spec.bearing?.tail;
    if (tail) {
      if (!tailFaceCache || tailFaceCache.face !== tail.face) {
        const indices = [];
        if (Number.isInteger(tail.face))
          for (let i = 0; i < geometryState.faceIds.length; i++)
            if (geometryState.faceIds[i] === tail.face) indices.push(i);
        tailFaceCache = { face: tail.face, indices };
      }
      const preview = shaftTailPreview(spec, !fieldState ? {
        points: geometryState.points, triangles: geometryState.triangles, face_ids: geometryState.faceIds,
      } : null, tailFaceCache.indices);
      if (preview) {
        offsetTailStats = {
          facePicked: preview.facePicked, length: preview.length, boreDepth: preview.boreDepth,
          candidateCount: preview.candidateCount, interferenceCount: preview.interferenceCount,
          maxOverlap: preview.maxOverlap,
        };
        const ghost = new THREE.Mesh(
          trackGeometry(new THREE.CylinderGeometry(preview.radius, preview.radius, preview.length, 48, 1, true)),
          trackMaterial(new THREE.MeshBasicMaterial({transparent: true,
            depthTest: false, depthWrite: false, side: THREE.DoubleSide})),
        );
        ghost.position.copy(preview.entrance).addScaledVector(preview.axis,-preview.length/2);
        ghost.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),preview.axis);
        ghost.renderOrder = 29;
        bindMaterial(group, ghost.material, 'tail_preview_color', 'tail_preview_opacity');
        attach(ghost, 'tail_preview');
        const end = preview.entrance.clone().addScaledVector(preview.axis,-preview.length);
        const side = new THREE.Vector3(0,1,0).cross(preview.axis);
        if (side.lengthSq() < 1e-12) side.set(1,0,0).cross(preview.axis);
        side.normalize();
        const across = new THREE.Vector3().crossVectors(preview.axis,side).normalize();
        const ring = Array.from({length:49},(_,i) => end.clone()
          .addScaledVector(side,preview.radius*Math.cos(i*Math.PI/24))
          .addScaledVector(across,preview.radius*Math.sin(i*Math.PI/24)));
        const endRing = new THREE.Line(trackGeometry(new THREE.BufferGeometry().setFromPoints(ring)),
          lineMaterial('tail_ring'));
        endRing.renderOrder = 31;
        attach(endRing, 'tail_ring');
        for (const [positions, role] of [[preview.candidate, 'tail_candidate'], [preview.interference, 'tail_interference']]) {
          if (!positions.length) continue;
          const geometry = trackGeometry(new THREE.BufferGeometry());
          geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
          const patch = new THREE.Mesh(geometry,trackMaterial(new THREE.MeshBasicMaterial({
            transparent:true,side:THREE.DoubleSide,depthTest:false,depthWrite:false})));
          patch.renderOrder = 33;
          bindMaterial(group, patch.material, `${role}_color`, `${role}_opacity`);
          attach(patch, role);
        }
      }
    }
    group.visible = appearance.setup_items && appearance.loads;
    modelRoot.add(group); // source coordinates: the guide follows the root
    offsetGroup = group;
  }

  // --- visual orientation reference guides (presentation state only) -----
  // Six genuine XYZ rays from the actual CAD origin (raw [0, 0, 0] of the
  // retained payload), a distinct bounding-box-center marker, and finite
  // study XZ/YZ reference planes centered at the global origin. Sized from
  // the current model bounds; built once per geometry payload so spec calls
  // only flip visibility. Never raycastable, never deformed, never physical
  // geometry, and never a claimed model surface or normal.
  function disposeReferenceGuide() {
    if (referenceGuide) {
      scene.remove(referenceGuide);
      referenceGuide = null;
    }
    referenceGuideAxes = null;
    referenceGuideOrigin = null;
    referenceGuideCenter = null;
    referenceGuideSourceRoot = null;
    referenceGuidePlanes = null;
    referenceGuidePlanePicks = null;
    referenceGuidePlaneBorders = null;
    hoveredStudyPlane = null;
    referenceGuideSpec = null;
    referenceGuideSignature = null;
    for (const geometry of referenceGeometries) geometry.dispose();
    for (const material of referenceMaterials) material.dispose();
    referenceGeometries.length = 0;
    referenceMaterials.length = 0;
  }

  function buildReferenceGuide(spec) {
    const group = new THREE.Group();
    const trackGeometry = (geometry) => (referenceGeometries.push(geometry), geometry);
    const trackMaterial = (material) => (referenceMaterials.push(material), material);
    const bounds = spec.source_bounds ?? geometryState.bounds;
    const sourceCenter = new THREE.Vector3(
      (bounds[0] + bounds[3]) / 2,
      (bounds[1] + bounds[4]) / 2,
      (bounds[2] + bounds[5]) / 2,
    );
    const sourceDiag = Math.max(
      Math.hypot(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2]),
      0.001,
    );
    // Actual model dimensions relative to the raw CAD origin. Everything is
    // bounded by the real bounds of the full geometry: ray lengths and plane
    // extents grow with the model, never to full-screen masses.
    const maxAbs = (axis) => Math.max(Math.abs(bounds[axis]), Math.abs(bounds[axis + 3]));
    const rayLength = (axis) => Math.max(maxAbs(axis), sourceDiag * GUIDE_RAY_FRACTION);
    const planeHalf = (axis) => Math.max(maxAbs(axis), sourceDiag * GUIDE_MIN_FRACTION);
    const guideMaterial = () =>
      trackMaterial(
        new THREE.LineBasicMaterial({
          transparent: true,
          depthTest: false,
          depthWrite: false,
        }),
      );
    const drawThrough = (object, order) => {
      object.traverse((child) => {
        if (child.material) {
          child.material.depthTest = false;
          child.material.depthWrite = false;
        }
        child.renderOrder = order;
      });
    };
    // Source-frame items (rays, origin anchor, bbox center, extents box) hang
    // off one placement root: they follow the setModelOrientation frame - or
    // the explicit guide_rotation/guide_center placement - exactly once and
    // never rotate twice with the payload. Study planes stay outside it.
    const sourceRoot = new THREE.Group();
    sourceRoot.matrixAutoUpdate = false;
    const sourceGroup = new THREE.Group();
    sourceRoot.add(sourceGroup);

    // CAD-axis rays: one color per signed pair; the positive ray carries a
    // cone head so the sign is unambiguous and the negative ray is a plain
    // line of the same length from the same anchor.
    const axesGroup = new THREE.Group();
    const origin = new THREE.Vector3(0, 0, 0);
    const up = new THREE.Vector3(0, 1, 0);
    for (let axis = 0; axis < 3; axis++) {
      const colorKey = `model_axis_${'xyz'[axis]}_color`;
      const length = rayLength(axis);
      const direction = new THREE.Vector3();
      direction.setComponent(axis, 1);
      const headLength = length * 0.18,
        headRadius = length * 0.07;
      const shaft = new THREE.Line(
        trackGeometry(
          new THREE.BufferGeometry().setFromPoints([
            origin,
            direction.clone().multiplyScalar(length - headLength),
          ]),
        ),
        guideMaterial(),
      );
      drawThrough(shaft, 24);
      axesGroup.add(shaft);
      const head = new THREE.Mesh(
        trackGeometry(new THREE.ConeGeometry(headRadius, headLength, 12)),
        trackMaterial(new THREE.MeshBasicMaterial({ transparent: true })),
      );
      head.quaternion.setFromUnitVectors(up, direction);
      head.position.copy(direction).multiplyScalar(length - headLength / 2);
      drawThrough(head, 24);
      axesGroup.add(head);
      const negative = new THREE.Line(
        trackGeometry(
          new THREE.BufferGeometry().setFromPoints([
            origin,
            direction.clone().multiplyScalar(-length),
          ]),
        ),
        guideMaterial(),
      );
      drawThrough(negative, 24);
      axesGroup.add(negative);
      for (const piece of [shaft, head, negative])
        bindMaterial(group, piece.material, colorKey, 'model_axis_opacity');
      bindLook(group, ['model_axis_head_scale'], () => {
        head.scale.set(style.model_axis_head_scale, 1, style.model_axis_head_scale);
      });
    }
    // Near-white anchor sphere at the actual CAD origin; it shares the ray
    // anchor exactly and is never nudged for cosmetics.
    const originMarker = new THREE.Mesh(
      trackGeometry(
        new THREE.SphereGeometry(Math.max(sourceDiag * ORIGIN_MARKER_FRACTION, 0.05), 12, 8),
      ),
      trackMaterial(new THREE.MeshBasicMaterial({ transparent: true })),
    );
    drawThrough(originMarker, 25);
    bindMaterial(group, originMarker.material, 'origin_color', 'origin_opacity');
    bindLook(group, ['origin_scale'], () => originMarker.scale.setScalar(style.origin_scale));
    sourceGroup.add(originMarker);
    referenceGuideOrigin = originMarker;
    referenceGuideAxes = axesGroup;
    sourceGroup.add(axesGroup);

    // Study reference planes centered at the global origin in study
    // coordinates: study owned, they never rotate with any model state and
    // imply no model surface or normal. XZ spans X/Z at y = 0; YZ spans Y/Z
    // at x = 0; XY spans X/Y at z = 0.
    referenceGuidePlanes = {};
    referenceGuidePlanePicks = {};
    referenceGuidePlaneBorders = {};
    const planeAxes = { XZ: [0, 2], YZ: [1, 2], XY: [0, 1] };
    for (const name of ['XZ', 'YZ', 'XY']) {
      const [axisA, axisB] = planeAxes[name];
      const halfA = planeHalf(axisA);
      const halfB = planeHalf(axisB);
      const corner = (signA, signB) => {
        const point = new THREE.Vector3(0, 0, 0);
        point.setComponent(axisA, signA * halfA);
        point.setComponent(axisB, signB * halfB);
        return point;
      };
      const corners = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
      const planeGroup = new THREE.Group();
      const quad = trackGeometry(new THREE.BufferGeometry().setFromPoints(corners));
      quad.setIndex([0, 1, 2, 0, 2, 3]);
      const mesh = new THREE.Mesh(
        quad,
        trackMaterial(
          new THREE.MeshBasicMaterial({
            transparent: true,
            side: THREE.DoubleSide,
            depthWrite: false,
          }),
        ),
      );
      mesh.renderOrder = 20;
      mesh.userData.studyPlane = name;
      referenceGuidePlanePicks[name] = mesh;
      planeGroup.add(mesh);
      const border = new THREE.LineLoop(
        trackGeometry(new THREE.BufferGeometry().setFromPoints(corners)),
        trackMaterial(
          new THREE.LineBasicMaterial({
            transparent: true,
            depthWrite: false,
          }),
        ),
      );
      border.renderOrder = 21;
      referenceGuidePlaneBorders[name] = border;
      planeGroup.add(border);
      const prefix = `plane_${name.toLowerCase()}`;
      for (const [object, part] of [[mesh, prefix], [border, `${prefix}_border`]]) {
        bindLook(group, [`${part}_color`, `${part}_opacity`, 'plane_opacity_scale'], () => {
          object.material.color.set(style[`${part}_color`]);
          const base = Math.min(1, style[`${part}_opacity`] * style.plane_opacity_scale);
          object.userData.baseOpacity = base;
          object.material.opacity = hoveredStudyPlane === name
            ? Math.min(1, part === prefix ? Math.max(base * 2.2, 0.22) : Math.max(base * 1.6, 0.95))
            : base;
        });
      }
      const extentKey = `${prefix}_extent`;
      const widthKey = `${prefix}_width_mm`;
      let extended = null;
      bindLook(group, [extentKey, widthKey, `${prefix}_color`, `${prefix}_opacity`,
        `${prefix}_border_color`, `${prefix}_border_opacity`, 'plane_opacity_scale'], () => {
        const mode = style[extentKey];
        mesh.visible = border.visible = mode === 'auto';
        if (mode !== 'auto') {
          if (!extended) {
            extended = createExtendedGuide({ axes: [axisA, axisB] });
            extended.name = `extended-study-plane-${name}`;
            extended.renderOrder = mesh.renderOrder;
            trackGeometry(extended.geometry);
            trackMaterial(extended.material);
            planeGroup.add(extended);
          }
          const uniforms = extended.material.uniforms;
          uniforms.radius.value = mode === 'fixed' ? style[widthKey] / 2 : 0;
          uniforms.guideColor.value.copy(mesh.material.color);
          uniforms.accentColor.value.copy(border.material.color);
          uniforms.guideOpacity.value = mesh.material.opacity;
          uniforms.accentOpacity.value = border.material.opacity;
        }
        if (extended) extended.visible = mode !== 'auto';
      });
      referenceGuidePlanes[name] = planeGroup;
      group.add(planeGroup);
    }

    // Distinct bounding-box-center marker at the actual retained bounds
    // center (correct even when it is far from the raw origin). If origin and
    // center coincide the markers share the true anchor with no fake offset;
    // the center marker draws last so it stays legible.
    const centerMarker = new THREE.Mesh(
      trackGeometry(
        new THREE.SphereGeometry(Math.max(sourceDiag * CENTER_MARKER_FRACTION, 0.06), 12, 8),
      ),
      trackMaterial(new THREE.MeshBasicMaterial({ transparent: true })),
    );
    centerMarker.position.copy(sourceCenter);
    drawThrough(centerMarker, 26);
    bindMaterial(group, centerMarker.material, 'bounds_color', 'bounds_center_opacity');
    bindLook(group, ['bounds_center', 'bounds_center_scale'], () => {
      centerMarker.visible = style.bounds_center;
      centerMarker.scale.setScalar(style.bounds_center_scale);
    });
    const centerGroup = new THREE.Group();
    centerGroup.add(centerMarker);

    // The marker means the axis-aligned bounding-box center, not the model's
    // CAD origin or center of mass. Twelve edges make that frame explicit.
    const boxPoints = boundsBoxEdges(bounds).flatMap(([a, b]) => [a, b]);
    const box = new THREE.LineSegments(
      trackGeometry(new THREE.BufferGeometry().setFromPoints(boxPoints.map((point) => new THREE.Vector3(...point)))),
      trackMaterial(new THREE.LineBasicMaterial({
        transparent: true,
        depthTest: false,
        depthWrite: false,
      })),
    );
    box.renderOrder = 23;
    bindMaterial(group, box.material, 'bounds_box_color', 'bounds_box_opacity');
    bindLook(group, ['bounds_box'], () => { box.visible = style.bounds_box; });
    centerGroup.add(box);
    sourceGroup.add(centerGroup);
    referenceGuideCenter = centerGroup;

    group.add(sourceRoot);
    referenceGuideSourceRoot = sourceRoot;
    updateSourceGuidePlacement();
    scene.add(group);
    referenceGuide = group;
  }

  function applyReferenceGuideVisibility() {
    const spec = referenceGuideSpec;
    referenceGuide.visible = spec.visible;
    referenceGuideAxes.visible = spec.model_axes;
    referenceGuideOrigin.visible = spec.show_origin !== false;
    referenceGuideCenter.visible = spec.show_center !== false;
    referenceGuidePlanes.XZ.visible = spec.study_planes.includes('XZ');
    referenceGuidePlanes.YZ.visible = spec.study_planes.includes('YZ');
    referenceGuidePlanes.XY.visible = spec.study_planes.includes('XY');
  }

  // --- markers ----------------------------------------------------------
  function clearUnloadedDragGhost() {
    unloadedDragGhostFaceId = null;
    if (!unloadedDragGhostMesh) return;
    modelRoot.remove(unloadedDragGhostMesh.group);
    unloadedDragGhostMesh.geo.dispose();
    unloadedDragGhostMesh.mat.dispose();
    unloadedDragGhostMesh.edgeGeo.dispose();
    unloadedDragGhostMesh.edgeMat.dispose();
    unloadedDragGhostMesh = null;
  }

  function clearSweepHighlightMesh() {
    sweepHighlightFaceId = null;
    if (!sweepHighlightMesh) return;
    modelRoot.remove(sweepHighlightMesh);
    sweepHighlightMesh.geometry.dispose();
    sweepHighlightMesh.material.dispose();
    sweepHighlightMesh = null;
  }

  function setResultSweepHighlightFace(faceId) {
    const nextId = faceId == null ? null : faceId;
    if (nextId === sweepHighlightFaceId) return;
    clearSweepHighlightMesh();
    if (nextId == null || !geometryState || !positionAttribute) {
      invalidate();
      return;
    }
    const faceIds = geometryState.faceIds;
    if (!faceIds) return;
    const coords = [];
    for (let tri = 0; tri < faceIds.length; tri++) {
      if (faceIds[tri] !== nextId) continue;
      for (let corner = 0; corner < 3; corner++) {
        const vi = tri * 3 + corner;
        coords.push(
          positionAttribute.getX(vi),
          positionAttribute.getY(vi),
          positionAttribute.getZ(vi),
        );
      }
    }
    if (!coords.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
    const mat = new THREE.MeshBasicMaterial({
      color: '#2dd4bf',
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    sweepHighlightMesh = new THREE.Mesh(geo, mat);
    sweepHighlightMesh.renderOrder = 7;
    modelRoot.add(sweepHighlightMesh);
    sweepHighlightFaceId = nextId;
    invalidate();
  }

  function clearSweepIsolation() {
    if (!sweepIsolation) return;
    modelRoot.remove(sweepIsolation.group);
    sweepIsolation.resultGeo?.dispose();
    sweepIsolation.resultMat?.dispose();
    sweepIsolation.datumGeo?.dispose();
    sweepIsolation.datumMat?.dispose();
    sweepIsolation.datumEdgeGeo?.dispose();
    sweepIsolation.datumEdgeMat?.dispose();
    sweepIsolation = null;
  }

  function updateSweepIsolationGeometry() {
    if (!sweepIsolation || !positionAttribute || !colorAttribute) return;
    const { resultGeo, resultIndices } = sweepIsolation;
    if (!resultGeo || !resultIndices?.length) return;
    const posAttr = resultGeo.getAttribute('position');
    const colAttr = resultGeo.getAttribute('color');
    for (let i = 0; i < resultIndices.length; i++) {
      const vi = resultIndices[i];
      posAttr.setXYZ(i, positionAttribute.getX(vi), positionAttribute.getY(vi), positionAttribute.getZ(vi));
      colAttr.setXYZ(i, colorAttribute.getX(vi), colorAttribute.getY(vi), colorAttribute.getZ(vi));
    }
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    resultGeo.computeVertexNormals();
  }

  function applySweepIsolationStyle() {
    if (!sweepIsolation) return;
    const datumColor = style.sweep_datum_face_color || '#4ade80';
    const datumOpacity = style.sweep_datum_face_opacity ?? 0.22;
    const resultOpacity = style.sweep_result_face_opacity ?? 0.88;
    if (sweepIsolation.datumMat) {
      sweepIsolation.datumMat.color.set(datumColor);
      sweepIsolation.datumMat.opacity = datumOpacity;
    }
    if (sweepIsolation.datumEdgeMat) {
      sweepIsolation.datumEdgeMat.color.set(datumColor);
      sweepIsolation.datumEdgeMat.opacity = Math.min(1, datumOpacity * 2.2 + 0.35);
    }
    if (sweepIsolation.resultMat) {
      sweepIsolation.resultMat.opacity = resultOpacity;
      sweepIsolation.resultMat.transparent = resultOpacity < 0.999;
      sweepIsolation.resultMat.depthWrite = resultOpacity >= 0.999;
      sweepIsolation.resultMat.needsUpdate = true;
    }
  }

  function setResultSweepIsolation(spec) {
    if (!spec || spec.resultFaceId == null || !geometryState || !positionAttribute || !colorAttribute || !nodeIndex) {
      if (sweepIsolation) {
        clearSweepIsolation();
        applyAppearance();
        invalidate();
      }
      return;
    }
    const resultFaceId = spec.resultFaceId;
    const datumFaceId = spec.datumFaceId ?? resultFaceId;
    if (
      sweepIsolation &&
      sweepIsolation.resultFaceId === resultFaceId &&
      sweepIsolation.datumFaceId === datumFaceId
    ) {
      return;
    }
    clearSweepIsolation();

    const faceIds = geometryState.faceIds;
    if (!faceIds) return;
    const group = new THREE.Group();

    // 1. Deformed result face (live vertex positions & field/material colors).
    const resultIndices = [];
    for (let tri = 0; tri < faceIds.length; tri++) {
      if (faceIds[tri] !== resultFaceId) continue;
      resultIndices.push(tri * 3, tri * 3 + 1, tri * 3 + 2);
    }
    let resultGeo = null, resultMat = null;
    if (resultIndices.length) {
      const posArr = new Float32Array(resultIndices.length * 3);
      const colArr = new Float32Array(resultIndices.length * 3);
      for (let i = 0; i < resultIndices.length; i++) {
        const vi = resultIndices[i];
        posArr[i * 3] = positionAttribute.getX(vi);
        posArr[i * 3 + 1] = positionAttribute.getY(vi);
        posArr[i * 3 + 2] = positionAttribute.getZ(vi);
        colArr[i * 3] = colorAttribute.getX(vi);
        colArr[i * 3 + 1] = colorAttribute.getY(vi);
        colArr[i * 3 + 2] = colorAttribute.getZ(vi);
      }
      resultGeo = new THREE.BufferGeometry();
      resultGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      resultGeo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
      resultGeo.computeVertexNormals();
      const resultOpacity = style.sweep_result_face_opacity ?? 0.88;
      resultMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: style.model_roughness ?? 0.55,
        metalness: style.model_metalness ?? 0.08,
        side: THREE.DoubleSide,
        transparent: resultOpacity < 0.999,
        opacity: resultOpacity,
        depthWrite: resultOpacity >= 0.999,
      });
      const resultMesh = new THREE.Mesh(resultGeo, resultMat);
      resultMesh.renderOrder = 3;
      group.add(resultMesh);
    }

    // 2. Undeformed datum face + crisp edges.
    const datumCoords = [];
    for (let tri = 0; tri < faceIds.length; tri++) {
      if (faceIds[tri] !== datumFaceId) continue;
      for (let corner = 0; corner < 3; corner++) {
        const pt = geometryState.points[nodeIndex[tri * 3 + corner]];
        if (!pt) continue;
        datumCoords.push(pt[0], pt[1], pt[2]);
      }
    }
    let datumGeo = null, datumMat = null, datumEdgeGeo = null, datumEdgeMat = null;
    if (datumCoords.length) {
      datumGeo = new THREE.BufferGeometry();
      datumGeo.setAttribute('position', new THREE.Float32BufferAttribute(datumCoords, 3));
      const datumColor = style.sweep_datum_face_color || '#4ade80';
      const datumOpacity = style.sweep_datum_face_opacity ?? 0.22;
      datumMat = new THREE.MeshBasicMaterial({
        color: datumColor,
        transparent: true,
        opacity: datumOpacity,
        depthWrite: false,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      const datumMesh = new THREE.Mesh(datumGeo, datumMat);
      datumMesh.renderOrder = 4;
      datumEdgeGeo = new THREE.EdgesGeometry(datumGeo, 20);
      datumEdgeMat = new THREE.LineBasicMaterial({
        color: datumColor,
        transparent: true,
        opacity: Math.min(1, datumOpacity * 2.2 + 0.35),
      });
      const datumEdges = new THREE.LineSegments(datumEdgeGeo, datumEdgeMat);
      datumEdges.renderOrder = 5;
      group.add(datumMesh, datumEdges);
    }

    modelRoot.add(group);
    sweepIsolation = {
      resultFaceId,
      datumFaceId,
      group,
      resultGeo,
      resultMat,
      resultIndices,
      datumGeo,
      datumMat,
      datumEdgeGeo,
      datumEdgeMat,
    };
    applyAppearance();
    invalidate();
  }

  function clearUndeformedRayMesh() {
    clearUnloadedDragGhost();
    clearSweepHighlightMesh();
    clearSweepIsolation();
    if (!undeformedRayMesh) return;
    modelRoot.remove(undeformedRayMesh);
    undeformedRayMesh.geometry.dispose();
    undeformedRayMesh.material.dispose();
    undeformedRayMesh = null;
  }

  function ensureUndeformedRayMesh() {
    if (undeformedRayMesh) return undeformedRayMesh;
    if (!geometryState || !nodeIndex) return null;
    const count = nodeIndex.length;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const pt = geometryState.points[nodeIndex[i]];
      positions[i * 3] = pt[0];
      positions[i * 3 + 1] = pt[1];
      positions[i * 3 + 2] = pt[2];
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
    undeformedRayMesh = new THREE.Mesh(geo, mat);
    modelRoot.add(undeformedRayMesh);
    undeformedRayMesh.updateMatrixWorld(true);
    return undeformedRayMesh;
  }

  function setUnloadedDragFaceGhost(faceId) {
    if (faceId === unloadedDragGhostFaceId) return;
    clearUnloadedDragGhost();
    if (faceId == null || !geometryState || !nodeIndex) return;
    const faceIds = geometryState.faceIds;
    if (!faceIds) return;
    const coords = [];
    for (let tri = 0; tri < faceIds.length; tri++) {
      if (faceIds[tri] !== faceId) continue;
      for (let corner = 0; corner < 3; corner++) {
        const pt = geometryState.points[nodeIndex[tri * 3 + corner]];
        if (!pt) continue;
        coords.push(pt[0], pt[1], pt[2]);
      }
    }
    if (!coords.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
    const datumColor = style.sweep_datum_face_color || style.result_probe_start_color || '#4ade80';
    const datumOpacity = style.sweep_datum_face_opacity ?? 0.22;
    const mat = new THREE.MeshBasicMaterial({
      color: datumColor,
      transparent: true,
      opacity: datumOpacity,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 6;
    const edgeGeo = new THREE.EdgesGeometry(geo, 20);
    const edgeMat = new THREE.LineBasicMaterial({
      color: datumColor,
      transparent: true,
      opacity: Math.min(1, datumOpacity * 2.2 + 0.35),
    });
    const edges = new THREE.LineSegments(edgeGeo, edgeMat);
    edges.renderOrder = 7;
    const group = new THREE.Group();
    group.add(mesh, edges);
    unloadedDragGhostMesh = { group, geo, mat, edgeGeo, edgeMat };
    modelRoot.add(group);
    unloadedDragGhostFaceId = faceId;
    invalidate();
  }

  function nearestOutlinePointLocal(targetLocal) {
    if (!setupEdgeLines || !setupEdgeLines.geometry) return null;
    const pos = setupEdgeLines.geometry.getAttribute('position');
    if (!pos) return null;
    const index = setupEdgeLines.geometry.index;
    const segCount = index ? Math.floor(index.count / 2) : Math.floor(pos.count / 2);
    const [tx, ty, tz] = targetLocal;
    let best = null;
    let bestDistSq = Infinity;
    for (let s = 0; s < segCount; s++) {
      const ia = index ? index.getX(s * 2) : s * 2;
      const ib = index ? index.getX(s * 2 + 1) : s * 2 + 1;
      const ax = pos.getX(ia), ay = pos.getY(ia), az = pos.getZ(ia);
      const bx = pos.getX(ib), by = pos.getY(ib), bz = pos.getZ(ib);
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const lenSq = abx * abx + aby * aby + abz * abz;
      const t = lenSq > 1e-12
        ? Math.max(0, Math.min(1, ((tx - ax) * abx + (ty - ay) * aby + (tz - az) * abz) / lenSq))
        : 0;
      const px = ax + abx * t;
      const py = ay + aby * t;
      const pz = az + abz * t;
      const dSq = (tx - px) ** 2 + (ty - py) ** 2 + (tz - pz) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = [px, py, pz];
      }
    }
    return best;
  }

  function clearResultProbeMeshes({ syncMarkers = true } = {}) {
    clearResultProbeHover();
    for (const item of resultProbeVisuals) {
      item.lineGeo?.dispose();
      item.lineMat?.dispose();
      item.startMat?.dispose();
      item.endMat?.dispose();
      if (item.sweepVisual) {
        const sv = item.sweepVisual;
        for (const outline of Object.values(sv.outline ?? {})) outline?.dispose();
        sv.spineGeo.dispose();
        sv.spineMat.dispose();
        sv.rungsGeo?.dispose();
        sv.rungsMat?.dispose();
        sv.minLineGeo.dispose();
        sv.minLineMat.dispose();
        sv.tickMat?.dispose();
        sv.minTickMat.dispose();
        if (sv.extraTickMats) {
          for (const m of sv.extraTickMats) m.dispose();
        }
      }
    }
    resultProbeVisuals = [];
    resultProbesGroup.clear();
    if (resultProbeSphereGeo) {
      resultProbeSphereGeo.dispose();
      resultProbeSphereGeo = null;
    }
    if (syncMarkers) syncResultProbeMarkerItems();
  }

  function updateResultProbeDeformation() {
    for (const item of resultProbeVisuals) {
      const [x0, y0, z0] = item.undeformed;
      item.startMesh.position.set(x0, y0, z0);
      if (item.endMesh && item.lineGeo) {
        const [e0, e1, e2] = item.endUndeformed;
        const [dx, dy, dz] = item.endDisplacement;
        const x1 = e0 + dx * exaggeration;
        const y1 = e1 + dy * exaggeration;
        const z1 = e2 + dz * exaggeration;
        item.endMesh.position.set(x1, y1, z1);
        const pos = item.lineGeo.getAttribute('position');
        pos.setXYZ(0, x0, y0, z0);
        pos.setXYZ(1, x1, y1, z1);
        pos.needsUpdate = true;
      }

      if (item.sweepVisual) {
        const sv = item.sweepVisual;
        let segIdx = 0;
        for (let i = 0; i < sv.stations.length; i++) {
          const st = sv.stations[i];
          const [sx, sy, sz] = st.datum;
          const ex = st.endUndeformed[0] + st.endDisplacement[0] * exaggeration;
          const ey = st.endUndeformed[1] + st.endDisplacement[1] * exaggeration;
          const ez = st.endUndeformed[2] + st.endDisplacement[2] * exaggeration;
          sv.ticks[i].position.set(ex, ey, ez);
          if (i === sv.minIndex) {
            sv.minArr[0] = sx; sv.minArr[1] = sy; sv.minArr[2] = sz;
            sv.minArr[3] = ex; sv.minArr[4] = ey; sv.minArr[5] = ez;
          } else if (sv.rungsArr) {
            const off = segIdx * 6;
            sv.rungsArr[off] = sx; sv.rungsArr[off + 1] = sy; sv.rungsArr[off + 2] = sz;
            sv.rungsArr[off + 3] = ex; sv.rungsArr[off + 4] = ey; sv.rungsArr[off + 5] = ez;
            segIdx += 1;
          }
        }
        if (sv.rungsGeo && sv.rungsArr) sv.rungsGeo.setPositions(sv.rungsArr);
        sv.minLineGeo.setPositions(sv.minArr);
        syncAdaptiveSweepOutline(item, { positions: true });
      }
    }
  }

  function syncAdaptiveSweepOutline(item, { positions = false } = {}) {
    const sv = item.sweepVisual;
    if (!sv?.outline) return;
    if (positions) {
      sv.outline.spine.setPositions(sv.spineGeo.getAttribute('position').array);
      if (sv.rungsArr) sv.outline.rungs.setPositions(sv.rungsArr);
      sv.outline.minLine.setPositions(sv.minArr);
    }
    sv.outline.spine.setAppearance({ color: sv.spineMat.color, opacity: sv.spineMat.opacity });
    const rungCoreRadius = Math.max(0.5, Number(style.sweep_rung_width ?? 1.25) || 1.25) * 0.5;
    if (sv.rungsMat) {
      sv.outline.rungs.setAppearance({
        color: sv.hasColorScale ? undefined : sv.rungsMat.color,
        opacity: sv.rungsMat.opacity,
        coreRadiusCss: rungCoreRadius,
      });
    }
    if (sv.hasColorScale && sv.rungsColors) {
      sv.outline.rungs.setColors(sv.rungsColors);
    }
    sv.outline.minLine.setAppearance({
      color: sv.minLineMat.color,
      opacity: sv.minLineMat.opacity,
      coreRadiusCss: rungCoreRadius,
    });
    if (!resultProbeSphereGeo) return;
    const radius = resultProbeSphereGeo.parameters.radius;
    const dots = [];
    if (item.startMesh.visible) {
      dots.push({
        position: item.startMesh.position.toArray(),
        radius: radius * item.startMesh.scale.x,
        color: item.startMat.color,
        opacity: item.startMat.opacity,
      });
    }
    for (const tick of sv.ticks) {
      dots.push({
        position: tick.position.toArray(),
        radius: radius * tick.scale.x,
        color: tick.material.color,
        opacity: tick.material.opacity,
      });
    }
    sv.outline.dots.setEntries(dots);
  }

  function applyResultProbeStyles() {
    const scale = (style.result_probe_scale ?? 1) * (style.global_marker_scale ?? 1);
    const baseOpacity = style.result_probe_opacity ?? 0.95;
    const bridgeOpacity = style.result_probe_bridge_opacity ?? 0.9;
    const startColor = style.result_probe_start_color || '#4ade80';
    for (const item of resultProbeVisuals) {
      const previewFactor = item.preview ? 0.72 : 1;
      if (item.kind === 'sweep') {
        item.startMesh.visible = style.sweep_datum_dot !== false && item.showDatumDot !== false;
      }
      item.startMesh.scale.setScalar((item.kind === 'sweep' ? 0.95 : 0.82) * scale);
      item.startMat.color.set(startColor);
      item.startMat.opacity = baseOpacity * previewFactor;
      if (item.endMesh && item.endMat && item.lineMat) {
        item.endMesh.scale.setScalar(scale);
        item.endMat.opacity = baseOpacity * previewFactor;
        item.lineMat.opacity = bridgeOpacity * baseOpacity * previewFactor;
      }
      if (item.sweepVisual) {
        const sv = item.sweepVisual;
        const spineColor = style.sweep_spine_color || startColor;
        const spineOpacity = style.sweep_spine_opacity ?? 0.65;
        const rungColor = item.color || style.sweep_rung_color || '#f59e0b';
        const rungOpacity = style.sweep_rung_opacity ?? 0.65;
        const rungWidth = Math.max(0.5, Number(style.sweep_rung_width ?? 1.25) || 1.25);
        const minColor = sv.minCrossed
          ? (style.sweep_crossed_color || '#ef4444')
          : (style.sweep_min_color || '#f43f5e');
        const tickScale = style.sweep_tick_scale ?? 1;
        sv.spineMat.color.set(spineColor);
        sv.spineMat.opacity = Math.min(1, baseOpacity * spineOpacity);
        if (!sv.hasColorScale) {
          if (sv.rungsMat) sv.rungsMat.color.set(rungColor);
          sv.minLineMat.color.set(minColor);
          if (sv.tickMat) sv.tickMat.color.set(rungColor);
          sv.minTickMat.color.set(minColor);
        }
        if (sv.rungsMat) {
          sv.rungsMat.linewidth = rungWidth;
          sv.rungsMat.opacity = Math.min(1, baseOpacity * rungOpacity);
        }
        sv.minLineMat.linewidth = rungWidth;
        sv.minLineMat.opacity = Math.min(1, baseOpacity * Math.max(rungOpacity, 0.85));
        const tickOpacity = Math.min(1, baseOpacity * Math.min(1, rungOpacity + 0.1));
        if (sv.tickMat) sv.tickMat.opacity = tickOpacity;
        if (sv.extraTickMats) {
          for (const m of sv.extraTickMats) m.opacity = tickOpacity;
        }
        sv.minTickMat.opacity = baseOpacity;
        for (let i = 0; i < sv.ticks.length; i++) {
          sv.ticks[i].scale.setScalar((i === sv.minIndex ? 0.68 : 0.42) * scale * tickScale);
        }
        syncAdaptiveSweepOutline(item);
      }
    }
  }

  function syncResultProbeMarkerItems() {
    const probes = resultProbeVisuals.filter(
      (item) => item.kind === 'point' && !item.preview && item.endMesh,
    );
    const sweeps = resultProbeVisuals.filter(
      (item) => item.kind === 'sweep' && !item.preview && item.sweepVisual && item.labelLines?.length,
    );
    const annotations = studyAnnotationVisuals.filter(
      (item) => item.visible && item.mesh,
    );
    resultProbeMarkerLayer.sync([...probes, ...sweeps, ...annotations]);
  }

  function syncResultProbeLabelVisibility() {
    resultProbeMarkerLayer.setVisible(resultProbeOverlaysVisible && resultProbeLabelsVisible);
    resultProbeMarkerLayer.setSweepLabelsVisible(resultProbeOverlaysVisible);
    resultProbeMarkerLayer.setAnnotationsVisible(studyAnnotationsVisible);
  }

  function applyResultProbeOverlayVisibility() {
    for (const item of resultProbeVisuals) {
      if (item.kind !== 'point') continue;
      item.startMesh.visible = resultProbeOverlaysVisible;
      if (item.endMesh) item.endMesh.visible = resultProbeOverlaysVisible;
      if (item.bridgeMesh) item.bridgeMesh.visible = resultProbeOverlaysVisible;
    }
    syncResultProbeLabelVisibility();
  }

  function rebuildResultProbes() {
    clearResultProbeMeshes({ syncMarkers: false });
    if (!resultProbeItems.length || !geometryState) {
      syncResultProbeMarkerItems();
      return;
    }
    const radius = Math.max(geometryState.sourceDiag * 0.0042, 0.02);
    resultProbeSphereGeo = new THREE.SphereGeometry(radius, 12, 8);
    const startColor = style.result_probe_start_color || '#4ade80';
    for (const probe of resultProbeItems) {
      const kind = probe.kind === 'sweep' ? 'sweep' : 'point';
      const [x0, y0, z0] = probe.undeformed;
      const endUndeformed = probe.endUndeformed ?? probe.undeformed;
      const endDisplacement = probe.endDisplacement ?? probe.displacement ?? [0, 0, 0];
      const [e0, e1, e2] = endUndeformed;
      const [dx, dy, dz] = endDisplacement;
      const x1 = e0 + dx * exaggeration;
      const y1 = e1 + dy * exaggeration;
      const z1 = e2 + dz * exaggeration;
      const accent = probe.preview ? '#38bdf8' : (probe.color || '#f59e0b');

      const startMat = new THREE.MeshBasicMaterial({
        color: startColor,
        transparent: true,
        opacity: 1,
        depthTest: false,
      });
      const startMesh = new THREE.Mesh(resultProbeSphereGeo, startMat);
      startMesh.position.set(x0, y0, z0);
      startMesh.renderOrder = 13;
      resultProbesGroup.add(startMesh);

      let endMesh = null, endMat = null, lineGeo = null, lineMat = null, bridgeMesh = null;
      if (kind !== 'sweep') {
        endMat = new THREE.MeshBasicMaterial({
          color: accent,
          transparent: true,
          opacity: 1,
          depthTest: false,
        });
        endMesh = new THREE.Mesh(resultProbeSphereGeo, endMat);
        endMesh.position.set(x1, y1, z1);
        endMesh.renderOrder = 14;

        lineGeo = new THREE.BufferGeometry();
        lineGeo.setAttribute('position', new THREE.Float32BufferAttribute([x0, y0, z0, x1, y1, z1], 3));
        lineMat = new THREE.LineBasicMaterial({
          color: accent,
          transparent: true,
          opacity: 1,
          depthTest: false,
        });
        const line = new THREE.Line(lineGeo, lineMat);
        line.renderOrder = 12;
        bridgeMesh = line;
        resultProbesGroup.add(line, endMesh);
      }

      let sweepVisual = null;
      if (probe.sweep?.stations?.length) {
        const sw = probe.sweep;
        const spineGeo = new THREE.BufferGeometry();
        spineGeo.setAttribute('position', new THREE.Float32BufferAttribute([
          ...sw.spineStart, ...sw.spineEnd,
        ], 3));
        const spineMat = new THREE.LineBasicMaterial({
          color: startColor,
          transparent: true,
          opacity: 0.65,
          depthTest: false,
        });
        const spine = new THREE.Line(spineGeo, spineMat);
        spine.renderOrder = 11;

        const otherCount = Math.max(0, sw.stations.length - 1);
        const rungsArr = new Float32Array(otherCount * 6);
        const minArr = new Float32Array(6);

        let scaleStops = null;
        if (probe.sweepConfig?.colorScale) {
          try {
            scaleStops = mappedPaletteStops(probe.sweepConfig.colorScale, {
              inverted: Boolean(probe.sweepConfig.colorScaleInvert),
            });
          } catch {
            scaleStops = null;
          }
        }
        const hasColorScale = Boolean(scaleStops);
        const useSigned = sw.signMode === 'reference';
        const scaleMinVal = sw.min;
        const scaleMaxVal = sw.max;
        const sampleStationColor = (st) => {
          const val = useSigned ? st.signedDistance : st.distance;
          const t = scaleMaxVal > scaleMinVal ? scalePosition(val, scaleMinVal, scaleMaxVal) : 0.5;
          return samplePalette(scaleStops, t);
        };

        const rungsColors = hasColorScale ? new Float32Array(otherCount * 6) : null;
        const tickMat = hasColorScale
          ? null
          : new THREE.MeshBasicMaterial({
            color: accent,
            transparent: true,
            opacity: 0.75,
            depthTest: false,
          });
        const extraTickMats = hasColorScale ? [] : null;
        const minColor = hasColorScale
          ? sampleStationColor(sw.stations[sw.minIndex])
          : (sw.stations[sw.minIndex]?.crossed ? '#ef4444' : '#f43f5e');
        const minTickMat = new THREE.MeshBasicMaterial({
          color: minColor,
          transparent: true,
          opacity: 1,
          depthTest: false,
        });
        const ticks = [];
        let segIdx = 0;
        for (let i = 0; i < sw.stations.length; i++) {
          const st = sw.stations[i];
          const [sx, sy, sz] = st.datum;
          const ex = st.endUndeformed[0] + st.endDisplacement[0] * exaggeration;
          const ey = st.endUndeformed[1] + st.endDisplacement[1] * exaggeration;
          const ez = st.endUndeformed[2] + st.endDisplacement[2] * exaggeration;
          let thisTickMat = minTickMat;
          let stCol = null;
          if (i !== sw.minIndex) {
            if (hasColorScale) {
              stCol = sampleStationColor(st);
              thisTickMat = new THREE.MeshBasicMaterial({
                color: stCol,
                transparent: true,
                opacity: 0.75,
                depthTest: false,
              });
              extraTickMats.push(thisTickMat);
            } else {
              thisTickMat = tickMat;
            }
          }
          const tick = new THREE.Mesh(resultProbeSphereGeo, thisTickMat);
          tick.position.set(ex, ey, ez);
          tick.renderOrder = i === sw.minIndex ? 14 : 13;
          ticks.push(tick);
          if (i === sw.minIndex) {
            minArr[0] = sx; minArr[1] = sy; minArr[2] = sz;
            minArr[3] = ex; minArr[4] = ey; minArr[5] = ez;
          } else {
            const off = segIdx * 6;
            rungsArr[off] = sx; rungsArr[off + 1] = sy; rungsArr[off + 2] = sz;
            rungsArr[off + 3] = ex; rungsArr[off + 4] = ey; rungsArr[off + 5] = ez;
            if (rungsColors && stCol) {
              rungsColors[off] = stCol.r; rungsColors[off + 1] = stCol.g; rungsColors[off + 2] = stCol.b;
              rungsColors[off + 3] = stCol.r; rungsColors[off + 4] = stCol.g; rungsColors[off + 5] = stCol.b;
            }
            segIdx += 1;
          }
        }
        const resW = host.clientWidth || 1;
        const resH = host.clientHeight || 1;
        const rungWidth = Math.max(0.5, Number(style.sweep_rung_width ?? 1.25) || 1.25);
        let rungsGeo = null, rungsMat = null, rungs = null;
        if (otherCount > 0) {
          rungsGeo = new LineSegmentsGeometry();
          rungsGeo.setPositions(rungsArr);
          if (rungsColors) rungsGeo.setColors(rungsColors);
          rungsMat = new LineMaterial({
            color: hasColorScale ? 0xffffff : accent,
            vertexColors: hasColorScale,
            linewidth: rungWidth,
            transparent: true,
            opacity: 0.6,
            depthTest: false,
            resolution: new THREE.Vector2(resW, resH),
          });
          rungs = new LineSegments2(rungsGeo, rungsMat);
          rungs.renderOrder = 11;
        }

        const minLineGeo = new LineSegmentsGeometry();
        minLineGeo.setPositions(minArr);
        const minLineMat = new LineMaterial({
          color: minColor,
          linewidth: rungWidth,
          transparent: true,
          opacity: 1,
          depthTest: false,
          resolution: new THREE.Vector2(resW, resH),
        });
        const minLine = new LineSegments2(minLineGeo, minLineMat);
        minLine.renderOrder = 12;

        // Rings only: the original lines/spheres above remain the authoritative
        // foreground, preserving palette colors, sizing, opacity and picking.
        const outline = {
          spine: adaptiveContrast.createLineRing({
            positions: spineGeo.getAttribute('position').array,
            color: startColor,
            opacity: 0,
            opacityScale: ADAPTIVE_OUTLINE_TUNING.datumOpacityScale,
          }),
          rungs: adaptiveContrast.createLineRing({
            positions: rungsArr,
            colors: rungsColors,
            color: accent,
            opacity: 0,
            coreRadiusCss: rungWidth * 0.5,
          }),
          minLine: adaptiveContrast.createLineRing({
            positions: minArr,
            color: minColor,
            opacity: 0,
            coreRadiusCss: rungWidth * 0.5,
          }),
          dots: adaptiveContrast.createDotRing(),
        };

        if (rungs) resultProbesGroup.add(spine, rungs, minLine, ...ticks);
        else resultProbesGroup.add(spine, minLine, ...ticks);
        sweepVisual = {
          axis: sw.axis,
          stations: sw.stations,
          rungsArr: otherCount > 0 ? rungsArr : null,
          rungsColors,
          minArr,
          spineStart: sw.spineStart.slice(0, 3),
          spineEnd: sw.spineEnd.slice(0, 3),
          spineMid: [
            (sw.spineStart[0] + sw.spineEnd[0]) * 0.5,
            (sw.spineStart[1] + sw.spineEnd[1]) * 0.5,
            (sw.spineStart[2] + sw.spineEnd[2]) * 0.5,
          ],
          minIndex: sw.minIndex,
          minCrossed: Boolean(sw.stations[sw.minIndex]?.crossed),
          hasColorScale,
          spineGeo,
          spineMat,
          rungsGeo,
          rungsMat,
          minLineGeo,
          minLineMat,
          tickMat,
          extraTickMats,
          minTickMat,
          ticks,
          outline,
          objects: [spine, rungs, minLine, ...ticks].filter(Boolean),
        };
      }

      resultProbeVisuals.push({
        id: probe.id,
        probeId: typeof probe.probeId === 'string' && probe.probeId ? probe.probeId : null,
        kind,
        isSweepLabel: kind === 'sweep',
        labelAlign: kind === 'sweep' ? (probe.sweepConfig?.labelAlign || 'center') : 'center',
        color: accent,
        displayName: typeof probe.displayName === 'string' ? probe.displayName : '',
        labelLines: Array.isArray(probe.labelLines) ? probe.labelLines.slice() : [],
        linked: kind === 'sweep' ? false : probe.linked !== false,
        showDatumDot: kind === 'sweep' ? (probe.sweepConfig?.showDatumDot !== false) : true,
        undeformed: probe.undeformed,
        endUndeformed,
        endDisplacement,
        preview: Boolean(probe.preview),
        startMesh,
        endMesh,
        bridgeMesh,
        lineGeo,
        lineMat,
        startMat,
        endMat,
        sweepVisual,
      });
    }
    applyResultProbeStyles();
    syncResultProbeMarkerItems();
    applyResultProbeOverlayVisibility();
  }

  function setResultProbes(probes) {
    resultProbeItems = Array.isArray(probes) ? probes : [];
    rebuildResultProbes();
    invalidate();
  }

  function setResultProbeOverlaysVisible(visible) {
    const next = Boolean(visible);
    if (next === resultProbeOverlaysVisible) return;
    resultProbeOverlaysVisible = next;
    if (!next) clearResultProbeHover();
    applyResultProbeOverlayVisibility();
    invalidate();
  }

  function setResultProbeLabelsVisible(visible) {
    const next = Boolean(visible);
    if (next === resultProbeLabelsVisible) return;
    resultProbeLabelsVisible = next;
    syncResultProbeLabelVisibility();
    invalidate();
  }

  // --- Study-level annotations (separate from measurement probes) -----------
  function meanFaceDisplacement(faceId) {
    if (faceId == null || !geometryState || !displacement) return [0, 0, 0];
    if (faceDisplacementCache.has(faceId)) return faceDisplacementCache.get(faceId);
    const { triangles, faceIds } = geometryState;
    const seen = new Set();
    let sx = 0, sy = 0, sz = 0, count = 0;
    for (let t = 0; t < faceIds.length; t++) {
      if (faceIds[t] !== faceId) continue;
      const tri = triangles[t];
      for (let k = 0; k < 3; k++) {
        const vi = tri[k];
        if (seen.has(vi)) continue;
        seen.add(vi);
        const d = displacement[vi];
        if (!d) continue;
        sx += d[0];
        sy += d[1];
        sz += d[2];
        count += 1;
      }
    }
    const result = count > 0 ? [sx / count, sy / count, sz / count] : [0, 0, 0];
    faceDisplacementCache.set(faceId, result);
    return result;
  }

  function resolveAnnotationSnap(kind, hit) {
    const fallbackPoint = Array.isArray(hit?.undeformed) && hit.undeformed.length === 3
      ? [...hit.undeformed]
      : [0, 0, 0];
    const faceId = hit?.faceId ?? null;
    const safeKind = kind === 'bore' || kind === 'edge' || kind === 'point' ? kind : 'face';
    if (!geometryState || faceId == null) {
      return { kind: safeKind, face_id: faceId, point: fallbackPoint, normal: [0, 0, 1] };
    }
    const { points, triangles, faceIds } = geometryState;

    // Collect triangles belonging to the clicked CAD face
    const faceTris = [];
    let areaSum = 0;
    let cxSum = 0, cySum = 0, czSum = 0;
    let nxSum = 0, nySum = 0, nzSum = 0;
    const faceVerts = new Set();
    for (let t = 0; t < faceIds.length; t++) {
      if (faceIds[t] !== faceId) continue;
      const tri = triangles[t];
      const p0 = points[tri[0]], p1 = points[tri[1]], p2 = points[tri[2]];
      const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
      const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const dblArea = Math.hypot(nx, ny, nz);
      if (dblArea <= 1e-12) continue;
      const area = dblArea * 0.5;
      const ux = nx / dblArea, uy = ny / dblArea, uz = nz / dblArea;
      const mcx = (p0[0] + p1[0] + p2[0]) / 3;
      const mcy = (p0[1] + p1[1] + p2[1]) / 3;
      const mcz = (p0[2] + p1[2] + p2[2]) / 3;
      faceTris.push({ cx: mcx, cy: mcy, cz: mcz, nx: ux, ny: uy, nz: uz, area });
      faceVerts.add(tri[0]);
      faceVerts.add(tri[1]);
      faceVerts.add(tri[2]);
      areaSum += area;
      cxSum += mcx * area;
      cySum += mcy * area;
      czSum += mcz * area;
      nxSum += nx;
      nySum += ny;
      nzSum += nz;
    }

    const nLen = Math.hypot(nxSum, nySum, nzSum);
    const avgNormal = nLen > 1e-12 ? [nxSum / nLen, nySum / nLen, nzSum / nLen] : [0, 0, 1];
    const centroid = areaSum > 0 ? [cxSum / areaSum, cySum / areaSum, czSum / areaSum] : fallbackPoint;

    if (safeKind === 'point') {
      return { kind: 'point', face_id: faceId, point: fallbackPoint, normal: avgNormal };
    }

    if (safeKind === 'face') {
      // Snap centroid to the closest point on the face's actual triangles so
      // non-convex faces (cutouts, U-bends, C-clips) never float in empty space.
      const target = new THREE.Vector3(centroid[0], centroid[1], centroid[2]);
      const triObj = new THREE.Triangle();
      const cand = new THREE.Vector3();
      let bestPoint = centroid;
      let bestDistSq = Infinity;
      for (let t = 0; t < faceIds.length; t++) {
        if (faceIds[t] !== faceId) continue;
        const tri = triangles[t];
        const p0 = points[tri[0]], p1 = points[tri[1]], p2 = points[tri[2]];
        triObj.a.set(p0[0], p0[1], p0[2]);
        triObj.b.set(p1[0], p1[1], p1[2]);
        triObj.c.set(p2[0], p2[1], p2[2]);
        triObj.closestPointToPoint(target, cand);
        const dSq = cand.distanceToSquared(target);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestPoint = [cand.x, cand.y, cand.z];
          if (dSq <= 1e-10) break;
        }
      }
      return { kind: 'face', face_id: faceId, point: bestPoint, normal: avgNormal };
    }

    if (safeKind === 'bore' && faceTris.length >= 2) {
      // Find the two most-orthogonal triangle normals on the face to detect cylinder axis
      const n0 = faceTris[0];
      let n1 = null;
      let minAbsDot = 1;
      for (let i = 1; i < faceTris.length; i++) {
        const ti = faceTris[i];
        const d = Math.abs(n0.nx * ti.nx + n0.ny * ti.ny + n0.nz * ti.nz);
        if (d < minAbsDot) {
          minAbsDot = d;
          n1 = ti;
        }
      }
      if (n1) {
        let ax = n0.ny * n1.nz - n0.nz * n1.ny;
        let ay = n0.nz * n1.nx - n0.nx * n1.nz;
        let az = n0.nx * n1.ny - n0.ny * n1.nx;
        const aLen = Math.hypot(ax, ay, az);
        if (aLen > 0.15) {
          ax /= aLen; ay /= aLen; az /= aLen;
          // Orthonormal basis (u, v) perpendicular to axis a
          const ref = Math.abs(ax) < 0.8 ? [1, 0, 0] : [0, 1, 0];
          let ux = ay * ref[2] - az * ref[1];
          let uy = az * ref[0] - ax * ref[2];
          let uz = ax * ref[1] - ay * ref[0];
          const uLen = Math.hypot(ux, uy, uz) || 1;
          ux /= uLen; uy /= uLen; uz /= uLen;
          const vx = ay * uz - az * uy;
          const vy = az * ux - ax * uz;
          const vz = ax * uy - ay * ux;

          // Least-squares intersection of projected normal lines c_i + t * n_i in (u, v)
          // Each normal line has perpendicular direction q_i = (-ny2, nx2): q_i · x = q_i · c_i
          let m00 = 0, m01 = 0, m11 = 0, b0 = 0, b1 = 0;
          for (const tri of faceTris) {
            const nu = tri.nx * ux + tri.ny * uy + tri.nz * uz;
            const nv = tri.nx * vx + tri.ny * vy + tri.nz * vz;
            const n2 = Math.hypot(nu, nv);
            if (n2 < 0.2) continue;
            const qu = -nv / n2;
            const qv = nu / n2;
            const cu = tri.cx * ux + tri.cy * uy + tri.cz * uz;
            const cv = tri.cx * vx + tri.cy * vy + tri.cz * vz;
            const rhs = qu * cu + qv * cv;
            const w = tri.area;
            m00 += w * qu * qu;
            m01 += w * qu * qv;
            m11 += w * qv * qv;
            b0 += w * qu * rhs;
            b1 += w * qv * rhs;
          }
          let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
          let minA = Infinity, maxA = -Infinity;
          for (const vi of faceVerts) {
            const p = points[vi];
            const pu = p[0] * ux + p[1] * uy + p[2] * uz;
            const pv = p[0] * vx + p[1] * vy + p[2] * vz;
            const pa = p[0] * ax + p[1] * ay + p[2] * az;
            if (pu < minU) minU = pu;
            if (pu > maxU) maxU = pu;
            if (pv < minV) minV = pv;
            if (pv > maxV) maxV = pv;
            if (pa < minA) minA = pa;
            if (pa > maxA) maxA = pa;
          }
          const bboxCenterU = (minU + maxU) * 0.5;
          const bboxCenterV = (minV + maxV) * 0.5;
          const bboxDiagUV = Math.hypot(maxU - minU, maxV - minV);
          const det = m00 * m11 - m01 * m01;
          let centerU = bboxCenterU;
          let centerV = bboxCenterV;
          if (Math.abs(det) > 1e-10) {
            const fitU = (m11 * b0 - m01 * b1) / det;
            const fitV = (-m01 * b0 + m00 * b1) / det;
            // Guard against near-parallel normals shooting the fitted center far from the face
            if (Math.hypot(fitU - bboxCenterU, fitV - bboxCenterV) <= Math.max(bboxDiagUV * 2.5, 1e-3)) {
              centerU = fitU;
              centerV = fitV;
            }
          }
          const midA = (minA + maxA) * 0.5;

          // Check whether normals point inward (void/bore) or outward (solid boss/pin)
          let inwardScore = 0;
          for (const tri of faceTris) {
            const cu = tri.cx * ux + tri.cy * uy + tri.cz * uz;
            const cv = tri.cx * vx + tri.cy * vy + tri.cz * vz;
            const nu = tri.nx * ux + tri.ny * uy + tri.nz * uz;
            const nv = tri.nx * vx + tri.ny * vy + tri.nz * vz;
            inwardScore += ((centerU - cu) * nu + (centerV - cv) * nv) * tri.area;
          }
          let chosenA = midA;
          if (inwardScore < 0) {
            // Solid cylinder/boss: snap to the end face nearest the click
            const hitA = fallbackPoint[0] * ax + fallbackPoint[1] * ay + fallbackPoint[2] * az;
            chosenA = Math.abs(hitA - maxA) <= Math.abs(hitA - minA) ? maxA : minA;
          }

          const pt = [
            centerU * ux + centerV * vx + chosenA * ax,
            centerU * uy + centerV * vy + chosenA * ay,
            centerU * uz + centerV * vz + chosenA * az,
          ];
          return { kind: 'bore', face_id: faceId, point: pt, normal: [ax, ay, az] };
        }
      }
      // Planar circular cap fallback
      return { kind: 'bore', face_id: faceId, point: centroid, normal: avgNormal };
    }

    if (safeKind === 'edge') {
      // Find boundary edges between distinct CAD faces, preferring edges on the clicked face
      const edgeMap = new Map();
      const addEdge = (va, vb, fId) => {
        const lo = va < vb ? va : vb;
        const hi = va < vb ? vb : va;
        const key = `${lo}_${hi}`;
        let rec = edgeMap.get(key);
        if (!rec) {
          rec = { a: lo, b: hi, f0: fId, f1: null };
          edgeMap.set(key, rec);
        } else if (rec.f1 == null && rec.f0 !== fId) {
          rec.f1 = fId;
        }
      };
      for (let t = 0; t < triangles.length; t++) {
        const tri = triangles[t];
        const fId = faceIds[t];
        addEdge(tri[0], tri[1], fId);
        addEdge(tri[1], tri[2], fId);
        addEdge(tri[2], tri[0], fId);
      }
      const boundary = [];
      for (const rec of edgeMap.values()) {
        if (rec.f1 === null || rec.f0 !== rec.f1) {
          if (faceId == null || rec.f0 === faceId || rec.f1 === faceId) boundary.push(rec);
        }
      }
      if (boundary.length) {
        const [hx, hy, hz] = fallbackPoint;
        let bestSeg = null;
        let bestDistSq = Infinity;
        for (const rec of boundary) {
          const pa = points[rec.a], pb = points[rec.b];
          const abx = pb[0] - pa[0], aby = pb[1] - pa[1], abz = pb[2] - pa[2];
          const abLenSq = abx * abx + aby * aby + abz * abz;
          let t = 0.5;
          if (abLenSq > 1e-12) {
            t = Math.max(0, Math.min(1, ((hx - pa[0]) * abx + (hy - pa[1]) * aby + (hz - pa[2]) * abz) / abLenSq));
          }
          const px = pa[0] + abx * t, py = pa[1] + aby * t, pz = pa[2] + abz * t;
          const dSq = (hx - px) ** 2 + (hy - py) ** 2 + (hz - pz) ** 2;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestSeg = rec;
          }
        }
        if (bestSeg) {
          // Group all boundary segments sharing the same unordered (f0, f1) CAD face pair
          const pairKey = (r) => {
            const a = r.f0 ?? -1, b = r.f1 ?? -1;
            return a < b ? `${a}:${b}` : `${b}:${a}`;
          };
          const targetPair = pairKey(bestSeg);
          const samePair = boundary.filter((r) => pairKey(r) === targetPair);
          // Compute length-weighted midpoint of this CAD edge chain
          let lenSum = 0, mx = 0, my = 0, mz = 0;
          for (const r of samePair) {
            const pa = points[r.a], pb = points[r.b];
            const segLen = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
            if (segLen <= 1e-12) continue;
            lenSum += segLen;
            mx += (pa[0] + pb[0]) * 0.5 * segLen;
            my += (pa[1] + pb[1]) * 0.5 * segLen;
            mz += (pa[2] + pb[2]) * 0.5 * segLen;
          }
          // If the edge is a closed loop (centroid lies off the chain), snap to the midpoint of the closest segment
          const chainCenter = lenSum > 0 ? [mx / lenSum, my / lenSum, mz / lenSum] : fallbackPoint;
          let minSegToCenter = Infinity;
          for (const r of samePair) {
            const pa = points[r.a], pb = points[r.b];
            const d = Math.hypot(
              (pa[0] + pb[0]) * 0.5 - chainCenter[0],
              (pa[1] + pb[1]) * 0.5 - chainCenter[1],
              (pa[2] + pb[2]) * 0.5 - chainCenter[2],
            );
            if (d < minSegToCenter) minSegToCenter = d;
          }
          const pa = points[bestSeg.a], pb = points[bestSeg.b];
          const segMid = [(pa[0] + pb[0]) * 0.5, (pa[1] + pb[1]) * 0.5, (pa[2] + pb[2]) * 0.5];
          const chosenPoint = minSegToCenter < Math.max(geometryState.sourceDiag * 0.015, 0.25)
            ? chainCenter
            : segMid;
          return { kind: 'edge', face_id: faceId, point: chosenPoint, normal: avgNormal };
        }
      }
      return { kind: 'edge', face_id: faceId, point: fallbackPoint, normal: avgNormal };
    }

    return { kind: safeKind, face_id: faceId, point: fallbackPoint, normal: avgNormal };
  }

  function clearStudyAnnotationMeshes({ syncMarkers = true } = {}) {
    for (const item of studyAnnotationVisuals) {
      item.mat.dispose();
    }
    studyAnnotationVisuals = [];
    studyAnnotationsGroup.clear();
    studyAnnotationSphereGeo?.dispose();
    studyAnnotationSphereGeo = null;
    if (syncMarkers) syncResultProbeMarkerItems();
  }

  function updateStudyAnnotationDeformation() {
    for (const item of studyAnnotationVisuals) {
      const [x0, y0, z0] = item.point;
      const [dx, dy, dz] = meanFaceDisplacement(item.faceId);
      item.mesh.position.set(x0 + dx * exaggeration, y0 + dy * exaggeration, z0 + dz * exaggeration);
    }
  }

  function applyStudyAnnotationStyles() {
    const scale = (style.annotation_marker_scale ?? 1) * (style.global_marker_scale ?? 1);
    const opacity = style.annotation_marker_opacity ?? 0.95;
    for (const item of studyAnnotationVisuals) {
      item.mesh.scale.setScalar(scale);
      item.mat.opacity = opacity;
    }
  }

  function applyStudyAnnotationVisibility() {
    for (const item of studyAnnotationVisuals) {
      item.mesh.visible = studyAnnotationsVisible && item.visible;
    }
    syncResultProbeLabelVisibility();
  }

  function rebuildStudyAnnotations() {
    clearStudyAnnotationMeshes({ syncMarkers: false });
    if (!studyAnnotationItems.length || !geometryState) {
      syncResultProbeMarkerItems();
      return;
    }
    const radius = Math.max(geometryState.sourceDiag * 0.0046, 0.022);
    studyAnnotationSphereGeo = new THREE.SphereGeometry(radius, 12, 8);
    for (const ann of studyAnnotationItems) {
      if (!Array.isArray(ann?.point) || ann.point.length !== 3) continue;
      const [x0, y0, z0] = ann.point;
      const [dx, dy, dz] = meanFaceDisplacement(ann.faceId ?? null);
      const accent = ann.color || '#f59e0b';
      const mat = new THREE.MeshBasicMaterial({
        color: accent,
        transparent: true,
        opacity: 1,
        depthTest: true,
      });
      const mesh = new THREE.Mesh(studyAnnotationSphereGeo, mat);
      mesh.position.set(x0 + dx * exaggeration, y0 + dy * exaggeration, z0 + dz * exaggeration);
      mesh.renderOrder = 15;
      studyAnnotationsGroup.add(mesh);
      studyAnnotationVisuals.push({
        isAnnotation: true,
        probeId: `ann:${ann.id}`,
        id: ann.id,
        faceId: ann.faceId ?? null,
        point: [x0, y0, z0],
        color: accent,
        displayName: ann.title || '',
        labelLines: ann.showDescription && ann.description ? [ann.description] : [],
        visible: ann.visible !== false,
        mesh,
        mat,
      });
    }
    applyStudyAnnotationStyles();
    syncResultProbeMarkerItems();
    applyStudyAnnotationVisibility();
  }

  function setStudyAnnotations(items) {
    studyAnnotationItems = Array.isArray(items) ? items : [];
    rebuildStudyAnnotations();
    invalidate();
  }

  function setStudyAnnotationsVisible(visible) {
    const next = Boolean(visible);
    if (next === studyAnnotationsVisible) return;
    studyAnnotationsVisible = next;
    applyStudyAnnotationVisibility();
    invalidate();
  }

  // --- Face-driven interactive edge picking for study annotations -----------
  let annotationEdgePick = null; // { faceId, chains, group, hoverLine, hoverDot, hoveredIndex, onPick, onCancel, cleanup }

  function extractFaceEdgeChains(faceId) {
    if (!geometryState || faceId == null) return [];
    const { points, triangles, faceIds } = geometryState;
    const edgeMap = new Map();
    let nxSum = 0, nySum = 0, nzSum = 0;
    const addEdge = (va, vb, fId) => {
      const lo = va < vb ? va : vb;
      const hi = va < vb ? vb : va;
      const key = `${lo}_${hi}`;
      let rec = edgeMap.get(key);
      if (!rec) {
        rec = { a: lo, b: hi, f0: fId, f1: null };
        edgeMap.set(key, rec);
      } else if (rec.f1 == null && rec.f0 !== fId) {
        rec.f1 = fId;
      }
    };
    for (let t = 0; t < triangles.length; t++) {
      const tri = triangles[t];
      const fId = faceIds[t];
      addEdge(tri[0], tri[1], fId);
      addEdge(tri[1], tri[2], fId);
      addEdge(tri[2], tri[0], fId);
      if (fId === faceId) {
        const p0 = points[tri[0]], p1 = points[tri[1]], p2 = points[tri[2]];
        const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
        const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
        nxSum += e1y * e2z - e1z * e2y;
        nySum += e1z * e2x - e1x * e2z;
        nzSum += e1x * e2y - e1y * e2x;
      }
    }
    const nLen = Math.hypot(nxSum, nySum, nzSum);
    const avgNormal = nLen > 1e-12 ? [nxSum / nLen, nySum / nLen, nzSum / nLen] : [0, 0, 1];

    // Group boundary segments touching `faceId` by their neighbor faceId
    const byNeighbor = new Map();
    for (const rec of edgeMap.values()) {
      if (rec.f1 !== null && rec.f0 === rec.f1) continue;
      if (rec.f0 !== faceId && rec.f1 !== faceId) continue;
      const neighbor = rec.f0 === faceId ? (rec.f1 ?? -1) : rec.f0;
      let list = byNeighbor.get(neighbor);
      if (!list) {
        list = [];
        byNeighbor.set(neighbor, list);
      }
      list.push(rec);
    }

    // Split each neighbor group into vertex-connected edge chains and compute exact arc-length midpoint
    const chains = [];
    for (const segs of byNeighbor.values()) {
      const vertAdj = new Map();
      for (let i = 0; i < segs.length; i++) {
        const { a, b } = segs[i];
        if (!vertAdj.has(a)) vertAdj.set(a, []);
        if (!vertAdj.has(b)) vertAdj.set(b, []);
        vertAdj.get(a).push(i);
        vertAdj.get(b).push(i);
      }
      const visited = new Uint8Array(segs.length);
      for (let i = 0; i < segs.length; i++) {
        if (visited[i]) continue;
        const compIdx = [];
        const queue = [i];
        visited[i] = 1;
        while (queue.length) {
          const cur = queue.pop();
          compIdx.push(cur);
          const s = segs[cur];
          for (const v of [s.a, s.b]) {
            for (const nxt of vertAdj.get(v) || []) {
              if (!visited[nxt]) {
                visited[nxt] = 1;
                queue.push(nxt);
              }
            }
          }
        }
        // Order segments along the chain starting from an endpoint vertex (degree 1) if open
        const compVerts = new Map();
        for (const idx of compIdx) {
          const s = segs[idx];
          if (!compVerts.has(s.a)) compVerts.set(s.a, []);
          if (!compVerts.has(s.b)) compVerts.set(s.b, []);
          compVerts.get(s.a).push(idx);
          compVerts.get(s.b).push(idx);
        }
        let startVert = segs[compIdx[0]].a;
        for (const [v, list] of compVerts) {
          if (list.length === 1) {
            startVert = v;
            break;
          }
        }
        const usedSeg = new Set();
        const ordered = [];
        let curVert = startVert;
        while (usedSeg.size < compIdx.length) {
          const nextIdx = (compVerts.get(curVert) || []).find((idx) => !usedSeg.has(idx));
          if (nextIdx == null) {
            // Fallback for branched vertices: pick any remaining segment
            const rem = compIdx.find((idx) => !usedSeg.has(idx));
            if (rem == null) break;
            usedSeg.add(rem);
            const s = segs[rem];
            ordered.push([points[s.a], points[s.b]]);
            curVert = s.b;
            continue;
          }
          usedSeg.add(nextIdx);
          const s = segs[nextIdx];
          const nextVert = s.a === curVert ? s.b : s.a;
          ordered.push([points[curVert], points[nextVert]]);
          curVert = nextVert;
        }
        if (!ordered.length) continue;
        let totalLen = 0;
        const lens = ordered.map(([p0, p1]) => {
          const d = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
          totalLen += d;
          return d;
        });
        let midpoint = ordered[0][0];
        if (totalLen > 1e-9) {
          let target = totalLen * 0.5;
          for (let k = 0; k < ordered.length; k++) {
            const d = lens[k];
            if (target <= d || k === ordered.length - 1) {
              const t = d > 1e-12 ? Math.max(0, Math.min(1, target / d)) : 0.5;
              const [p0, p1] = ordered[k];
              midpoint = [
                p0[0] + (p1[0] - p0[0]) * t,
                p0[1] + (p1[1] - p0[1]) * t,
                p0[2] + (p1[2] - p0[2]) * t,
              ];
              break;
            }
            target -= d;
          }
        }
        chains.push({ segments: ordered, midpoint, normal: avgNormal });
      }
    }
    return chains;
  }

  function cancelAnnotationEdgePick({ notify = false } = {}) {
    if (!annotationEdgePick) return;
    const prev = annotationEdgePick;
    annotationEdgePick = null;
    prev.cleanup();
    modelRoot.remove(prev.group);
    prev.group.traverse((obj) => {
      obj.geometry?.dispose?.();
      obj.material?.dispose?.();
    });
    renderer.domElement.style.cursor = '';
    invalidate();
    if (notify) prev.onCancel?.();
  }

  function startAnnotationEdgePick(faceId, { onPick = null, onCancel = null } = {}) {
    cancelAnnotationEdgePick();
    if (!geometryState || faceId == null) return false;
    const chains = extractFaceEdgeChains(faceId);
    if (!chains.length) return false;

    const group = new THREE.Group();
    group.name = 'annotation-edge-pick';
    const [dx, dy, dz] = meanFaceDisplacement(faceId);
    const ox = dx * exaggeration;
    const oy = dy * exaggeration;
    const oz = dz * exaggeration;

    // Draw all candidate edges of the face in bright cyan
    const allCoords = [];
    for (const ch of chains) {
      for (const [p0, p1] of ch.segments) {
        allCoords.push(p0[0] + ox, p0[1] + oy, p0[2] + oz, p1[0] + ox, p1[1] + oy, p1[2] + oz);
      }
    }
    const allGeo = new THREE.BufferGeometry();
    allGeo.setAttribute('position', new THREE.Float32BufferAttribute(allCoords, 3));
    const allMat = new THREE.LineBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    const allLines = new THREE.LineSegments(allGeo, allMat);
    allLines.renderOrder = 16;
    group.add(allLines);

    // Highlight mesh for hovered edge chain + preview dot at its midpoint
    const hoverGeo = new THREE.BufferGeometry();
    hoverGeo.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
    const hoverMat = new THREE.LineBasicMaterial({
      color: '#4ade80',
      transparent: true,
      opacity: 1,
      depthTest: false,
    });
    const hoverLine = new THREE.LineSegments(hoverGeo, hoverMat);
    hoverLine.renderOrder = 17;
    hoverLine.visible = false;
    group.add(hoverLine);

    const dotRadius = Math.max(geometryState.sourceDiag * 0.006, 0.03);
    const dotGeo = new THREE.SphereGeometry(dotRadius, 12, 8);
    const dotMat = new THREE.MeshBasicMaterial({
      color: '#4ade80',
      transparent: true,
      opacity: 1,
      depthTest: false,
    });
    const hoverDot = new THREE.Mesh(dotGeo, dotMat);
    hoverDot.renderOrder = 18;
    hoverDot.visible = false;
    group.add(hoverDot);

    modelRoot.add(group);
    renderer.domElement.style.cursor = 'crosshair';

    const pA = new THREE.Vector3();
    const pB = new THREE.Vector3();
    let downPt = null;

    const projectLocal = (pt, out, rect) => {
      out.set(pt[0] + ox, pt[1] + oy, pt[2] + oz).applyMatrix4(modelRoot.matrixWorld).project(camera);
      out.x = (out.x * 0.5 + 0.5) * rect.width;
      out.y = (-out.y * 0.5 + 0.5) * rect.height;
    };

    const pickChainAt = (clientX, clientY) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return -1;
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      modelRoot.updateMatrixWorld();
      camera.updateMatrixWorld();
      let bestIdx = -1;
      let bestDistSq = 24 * 24;
      for (let ci = 0; ci < chains.length; ci++) {
        for (const [s0, s1] of chains[ci].segments) {
          projectLocal(s0, pA, rect);
          projectLocal(s1, pB, rect);
          const abx = pB.x - pA.x;
          const aby = pB.y - pA.y;
          const abLenSq = abx * abx + aby * aby;
          let t = 0.5;
          if (abLenSq > 1e-6) {
            t = Math.max(0, Math.min(1, ((mx - pA.x) * abx + (my - pA.y) * aby) / abLenSq));
          }
          const cx = pA.x + abx * t;
          const cy = pA.y + aby * t;
          const dSq = (mx - cx) ** 2 + (my - cy) ** 2;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIdx = ci;
          }
        }
      }
      return bestIdx;
    };

    const setHovered = (idx) => {
      if (!annotationEdgePick || annotationEdgePick.hoveredIndex === idx) return;
      annotationEdgePick.hoveredIndex = idx;
      if (idx < 0) {
        hoverLine.visible = false;
        hoverDot.visible = false;
      } else {
        const ch = chains[idx];
        const coords = [];
        for (const [s0, s1] of ch.segments) {
          coords.push(s0[0] + ox, s0[1] + oy, s0[2] + oz, s1[0] + ox, s1[1] + oy, s1[2] + oz);
        }
        hoverLine.geometry.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
        hoverLine.visible = true;
        hoverDot.position.set(ch.midpoint[0] + ox, ch.midpoint[1] + oy, ch.midpoint[2] + oz);
        hoverDot.visible = true;
      }
      invalidate();
    };

    const onPointerMove = (event) => {
      if (!annotationEdgePick) return;
      setHovered(pickChainAt(event.clientX, event.clientY));
    };
    const onPointerDown = (event) => {
      if (!annotationEdgePick || event.button !== 0) return;
      const idx = pickChainAt(event.clientX, event.clientY);
      setHovered(idx);
      if (idx >= 0) {
        downPt = { x: event.clientX, y: event.clientY, idx };
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const onPointerUp = (event) => {
      if (!annotationEdgePick || !downPt || event.button !== 0) return;
      const moved = Math.hypot(event.clientX - downPt.x, event.clientY - downPt.y) > 6;
      const idx = downPt.idx;
      downPt = null;
      if (moved) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const chosen = chains[idx];
      const cb = annotationEdgePick.onPick;
      cancelAnnotationEdgePick({ notify: false });
      cb?.({ kind: 'edge', face_id: faceId, point: chosen.midpoint, normal: chosen.normal });
    };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancelAnnotationEdgePick({ notify: true });
    };

    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerdown', onPointerDown, { capture: true });
    renderer.domElement.addEventListener('pointerup', onPointerUp, { capture: true });
    window.addEventListener('keydown', onKeyDown, true);

    annotationEdgePick = {
      faceId,
      chains,
      group,
      hoverLine,
      hoverDot,
      hoveredIndex: -1,
      onPick,
      onCancel,
      cleanup: () => {
        renderer.domElement.removeEventListener('pointermove', onPointerMove);
        renderer.domElement.removeEventListener('pointerdown', onPointerDown, { capture: true });
        renderer.domElement.removeEventListener('pointerup', onPointerUp, { capture: true });
        window.removeEventListener('keydown', onKeyDown, true);
      },
    };
    invalidate();
    return true;
  }

  function clearResultProbeHover() {
    resultProbeHoverPoint = null;
    resultProbeMarkerLayer.hideTooltip();
  }

  function setResultContextPick(handler) {
    resultContextPickHandler = typeof handler === 'function' ? handler : null;
  }

  function setResultProbeDrag(handler) {
    resultProbeDragHandler = typeof handler === 'function' ? handler : null;
  }

  /** Enable temporary left-click surface placement; null restores normal pointer behavior. */
  function setResultProbePlacement(handler) {
    const next = typeof handler === 'function' ? handler : null;
    if (resultProbePlacementHandler === next) return;
    if (activeProbePlacement) finishResultProbePlacement();
    if (activeProbeDrag) finishProbeDrag(activeProbeDrag.pointerId);
    if (next) clearResultProbeHover();
    if (next && !resultProbePlacementHandler) resultProbePlacementCursor = renderer.domElement.style.cursor;
    resultProbePlacementHandler = next;
    renderer.domElement.style.cursor = next ? 'crosshair' : (resultProbePlacementCursor ?? '');
    if (!next) resultProbePlacementCursor = null;
  }

  /**
   * Sample one already-loaded per-point field at an undeformed source point.
   * Returns the nearest referenced node's finite value, or null when the
   * geometry, point, or values cannot provide a sample. Values are never retained.
   * @param {ArrayLike<number>} point
   * @param {ArrayLike<number>} values
   * @returns {number | null}
   */
  function sampleResultFieldAtPoint(point, values) {
    if (!geometryState || !nodeIndex || !values || typeof values.length !== 'number') return null;
    if (values.length !== geometryState.points.length) return null;
    if (!point || point.length !== 3 || !Number.isFinite(point[0]) ||
        !Number.isFinite(point[1]) || !Number.isFinite(point[2])) return null;
    if (!resultFieldSpatialIndex) resultFieldSpatialIndex = createNearestNodeIndex(geometryState.points, nodeIndex);
    const node = resultFieldSpatialIndex?.nearestNode(point);
    if (node == null) return null;
    const value = values[node];
    return Number.isFinite(value) ? value : null;
  }

  function setResultSweepHover(handler) {
    resultSweepHoverHandler = typeof handler === 'function' ? handler : null;
  }

  function computeProbeSweep(options) {
    if (!geometryState || !nodeIndex) return null;
    return computeFaceAxisSweep({
      points: geometryState.points,
      nodeIndex,
      faceIds: geometryState.faceIds,
      displacement,
      ...options,
    });
  }

  function clearMarkerMeshes() {
    markersGroup.clear();
    if (markerGeometry) {
      markerGeometry.dispose();
      markerGeometry = null;
    }
  }
  function rebuildMarkers() {
    clearMarkerMeshes();
    if (!markers.length) return;
    const radius = geometryState ? Math.max(geometryState.sourceDiag * 0.012, 0.05) : 1;
    markerGeometry = new THREE.SphereGeometry(radius, 12, 8);
    for (const marker of markers) {
      const key = marker.appearanceKey ?? marker.color ?? DEFAULT_MARKER_COLOR;
      let material = markerMaterials.get(key);
      if (!material) {
        material = new THREE.MeshBasicMaterial();
        markerMaterials.set(key, material);
      }
      const mesh = new THREE.Mesh(markerGeometry, material);
      mesh.position.set(marker.position[0], marker.position[1], marker.position[2]);
      mesh.userData.markerId = marker.id;
      mesh.userData.styleKey = key;
      markersGroup.add(mesh);
    }
    applyMarkerStyles();
  }

  function applyMarkerStyles() {
    markersGroup.visible = true;
    for (const mesh of markersGroup.children) {
      const colorKey = mesh.userData.styleKey;
      const prefix = colorKey.replace(/_color$/, '');
      const isSetupPoint = colorKey === 'point_restraint_marker_color';
      mesh.material.color.set(style[colorKey] ?? colorKey);
      const baseOpacity = isSetupPoint ? 1 : style.marker_opacity;
      const baseScale = (isSetupPoint ? 1 : style.marker_scale) * (style.global_marker_scale ?? 1);
      setMaterialOpacity(mesh.material, baseOpacity * (style[`${prefix}_opacity`] ?? 1));
      mesh.scale.setScalar(baseScale * (style[`${prefix}_scale`] ?? 1));
      mesh.visible = (isSetupPoint ? appearance.setup_items : appearance.markers) && style[prefix] !== false;
    }
  }

  let sectionGuide = null;
  let sectionGuideSignature = null;

  function disposeSectionGuide() {
    if (!sectionGuide) return;
    scene.remove(sectionGuide);
    for (const line of sectionGuide.children) {
      line.geometry.dispose();
      line.material.dispose();
    }
    sectionGuide = sectionGuideSignature = null;
  }

  function setSectionGuide(bounds, planes = []) {
    const signature = bounds ? JSON.stringify([bounds, planes]) : null;
    if (signature === sectionGuideSignature) return;
    disposeSectionGuide();
    if (bounds) {
      sectionGuide = new THREE.Group();
      sectionGuide.name = 'result-section-guide';
      const draw = (edges, color, opacity) => {
        const points = edges.flatMap(([a, b]) => [new THREE.Vector3(...a), new THREE.Vector3(...b)]);
        const line = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points),
          new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false }));
        line.renderOrder = 30;
        sectionGuide.add(line);
      };
      draw(boundsBoxEdges(bounds), 0x9fb0c4, 0.65);
      const selection = [...bounds];
      for (const [axis, side, coordinate] of planes) {
        const i = 'XYZ'.indexOf(axis);
        const [u, v] = [0, 1, 2].filter((index) => index !== i);
        const corners = [[0, 0], [3, 0], [3, 3], [0, 3]].map(([du, dv]) => {
          const point = [0, 0, 0];
          point[i] = coordinate;
          point[u] = bounds[u + du];
          point[v] = bounds[v + dv];
          return point;
        });
        draw(corners.map((point, index) => [point, corners[(index + 1) % 4]]), 0x9fb0c4, 0.5);
        selection[i + (side === 'lower' ? 3 : 0)] = coordinate;
      }
      if (planes.length) draw(boundsBoxEdges(selection), 0x37d7c7, 1);
      scene.add(sectionGuide);
      sectionGuideSignature = signature;
    }
    invalidate();
  }

  // --- face workshop section planes & live cut overlays (drawing only) ---
  let workshopPlanesGroup = null;
  let workshopOverlayGroup = null;
  const workshopPlaneHits = { handles: [], borders: [], fills: [] };

  function clearWorkshopOverlay() {
    if (workshopOverlayGroup) {
      scene.remove(workshopOverlayGroup);
      workshopOverlayGroup.traverse((object) => {
        object.geometry?.dispose();
        if (Array.isArray(object.material)) object.material.forEach((m) => m.dispose());
        else object.material?.dispose();
      });
      workshopOverlayGroup = null;
    }
  }

  function setWorkshopOverlay({
    cutLines = null,
    activeCutLines = null,
    activeColor = 0x5ff0e0,
    regionHighlightTriangles = null,
    snapEdgeLines = null,
    snapEdgeColor = 0xffd166,
    showCutLines = true,
    showHighlights = true,
  } = {}) {
    clearWorkshopOverlay();
    if (!geometryState) {
      invalidate();
      return;
    }
    const group = new THREE.Group();
    group.name = 'workshop-live-overlay';

    if (showHighlights && regionHighlightTriangles && regionHighlightTriangles.length >= 9) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(regionHighlightTriangles), 3));
      const mat = new THREE.MeshBasicMaterial({
        color: 0xb69aff,
        transparent: true,
        opacity: 0.42,
        side: THREE.DoubleSide,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 18;
      group.add(mesh);
    }

    if (showCutLines && cutLines && cutLines.length >= 6) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(cutLines), 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0x9fd3e6,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
      });
      const lines = new THREE.LineSegments(geo, mat);
      lines.renderOrder = 23;
      group.add(lines);
    }

    if (showCutLines && activeCutLines && activeCutLines.length >= 6) {
      const pos = new Float32Array(activeCutLines);
      const backGeo = new THREE.BufferGeometry();
      backGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const backMat = new THREE.LineBasicMaterial({
        color: activeColor,
        transparent: true,
        opacity: 0.28,
        depthTest: false,
        depthWrite: false,
      });
      const backLines = new THREE.LineSegments(backGeo, backMat);
      backLines.renderOrder = 24;
      group.add(backLines);

      const frontGeo = new THREE.BufferGeometry();
      frontGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
      const frontMat = new THREE.LineBasicMaterial({
        color: activeColor,
        transparent: true,
        opacity: 1.0,
        depthTest: true,
        depthWrite: false,
      });
      const frontLines = new THREE.LineSegments(frontGeo, frontMat);
      frontLines.renderOrder = 25;
      group.add(frontLines);
    }

    if (snapEdgeLines && snapEdgeLines.length >= 6) {
      const segCount = Math.floor(snapEdgeLines.length / 6);
      const pos = new Float32Array(snapEdgeLines);
      const lineGeo = new THREE.BufferGeometry();
      lineGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const lineMat = new THREE.LineBasicMaterial({
        color: snapEdgeColor,
        transparent: true,
        opacity: 0.98,
        depthTest: false,
        depthWrite: false,
      });
      const snapLines = new THREE.LineSegments(lineGeo, lineMat);
      snapLines.renderOrder = 36;
      group.add(snapLines);

      // Instanced 3D tubes keep snapped CAD edges unmistakably crisp on
      // Windows/ANGLE WebGL where gl.lineWidth is clamped to 1px.
      const maxTubes = Math.min(segCount, 400);
      const radius = Math.max(geometryState.diag * 0.0042, 0.035);
      const tubeGeo = new THREE.CylinderGeometry(radius, radius, 1, 8, 1, false);
      const tubeMat = new THREE.MeshBasicMaterial({
        color: snapEdgeColor,
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        depthWrite: false,
      });
      const instanced = new THREE.InstancedMesh(tubeGeo, tubeMat, maxTubes);
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const mid = new THREE.Vector3();
      const delta = new THREE.Vector3();
      const upVec = new THREE.Vector3(0, 1, 0);
      const quat = new THREE.Quaternion();
      const scale = new THREE.Vector3(1, 1, 1);
      const mat4 = new THREE.Matrix4();
      let written = 0;
      for (let i = 0; i < maxTubes; i++) {
        const o = i * 6;
        a.set(pos[o], pos[o + 1], pos[o + 2]);
        b.set(pos[o + 3], pos[o + 4], pos[o + 5]);
        delta.subVectors(b, a);
        const len = delta.length();
        if (!(len > 1e-6)) continue;
        mid.addVectors(a, b).multiplyScalar(0.5);
        quat.setFromUnitVectors(upVec, delta.divideScalar(len));
        scale.set(1, len, 1);
        mat4.compose(mid, quat, scale);
        instanced.setMatrixAt(written++, mat4);
      }
      instanced.count = written;
      instanced.instanceMatrix.needsUpdate = true;
      instanced.frustumCulled = false;
      instanced.renderOrder = 37;
      group.add(instanced);
    }

    if (group.children.length) {
      scene.add(group);
      workshopOverlayGroup = group;
    }
    invalidate();
  }

  function clearWorkshopPlanes() {
    if (workshopPlanesGroup) {
      scene.remove(workshopPlanesGroup);
      workshopPlanesGroup.traverse((object) => {
        object.geometry?.dispose();
        if (Array.isArray(object.material)) object.material.forEach((m) => m.dispose());
        else object.material?.dispose();
      });
      workshopPlanesGroup = null;
    }
    workshopPlaneHits.handles.length = 0;
    workshopPlaneHits.borders.length = 0;
    workshopPlaneHits.fills.length = 0;
  }

  function planeTangentBasis(normal) {
    if (Math.abs(normal.x) > 0.99) return [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
    if (Math.abs(normal.y) > 0.99) return [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)];
    if (Math.abs(normal.z) > 0.99) return [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)];
    const seed = Math.abs(normal.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const u = seed.clone().addScaledVector(normal, -seed.dot(normal)).normalize();
    const v = new THREE.Vector3().crossVectors(normal, u).normalize();
    return [u, v];
  }

  function setWorkshopPlanes(specs = [], { activeId = null, hoveredId = null, visible = true, bounds = null } = {}) {
    clearWorkshopPlanes();
    if (!visible || !Array.isArray(specs) || !specs.length || !geometryState) {
      invalidate();
      return;
    }
    const b = (Array.isArray(bounds) && bounds.length === 6)
      ? bounds
      : (geometryState.displayBounds ?? geometryState.bounds);
    const diag = (Array.isArray(bounds) && bounds.length === 6)
      ? Math.max(Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]), 1)
      : Math.max(geometryState.diag || 1, 1);
    const corners3 = [];
    for (const x of [b[0], b[3]])
      for (const y of [b[1], b[4]])
        for (const z of [b[2], b[5]]) corners3.push(new THREE.Vector3(x, y, z));
    const pad = Math.max(diag * 0.14, 1);
    const group = new THREE.Group();
    group.name = 'workshop-section-planes';
    const upY = new THREE.Vector3(0, 1, 0);

    for (const spec of specs) {
      if (!spec?.origin || !spec?.normal) continue;
      const normal = new THREE.Vector3(...spec.normal);
      if (!(normal.lengthSq() > 0)) continue;
      normal.normalize();
      const [u, v] = planeTangentBasis(normal);
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (const corner of corners3) {
        const pu = corner.dot(u);
        const pv = corner.dot(v);
        if (pu < minU) minU = pu;
        if (pu > maxU) maxU = pu;
        if (pv < minV) minV = pv;
        if (pv > maxV) maxV = pv;
      }
      const midU = (minU + maxU) / 2;
      const midV = (minV + maxV) / 2;
      const halfU = Math.max((maxU - minU) / 2, diag * 0.12) + pad;
      const halfV = Math.max((maxV - minV) / 2, diag * 0.12) + pad;
      const d = new THREE.Vector3(...spec.origin).dot(normal);
      const planeCenter = new THREE.Vector3()
        .addScaledVector(normal, d)
        .addScaledVector(u, midU)
        .addScaledVector(v, midV);

      const opId = spec.opId ?? spec.id;
      const isActive = spec.active ?? (opId === activeId);
      const isDraft = Boolean(spec.draft);
      const isDraggable = spec.draggable !== undefined ? Boolean(spec.draggable) : isActive;
      const isHovered = spec.hovered ?? (opId === hoveredId);
      const fillHex = isDraft ? 0xffc857 : (isActive ? 0x37d7c7 : 0x56c2d6);
      const borderHex = isDraft ? 0xffd578 : (isActive ? 0x62f2e2 : (isHovered ? 0x7be0ef : 0x56b6cc));

      const quadCorners = [
        planeCenter.clone().addScaledVector(u, -halfU).addScaledVector(v, -halfV),
        planeCenter.clone().addScaledVector(u, halfU).addScaledVector(v, -halfV),
        planeCenter.clone().addScaledVector(u, halfU).addScaledVector(v, halfV),
        planeCenter.clone().addScaledVector(u, -halfU).addScaledVector(v, halfV),
      ];
      const fillGeo = new THREE.BufferGeometry().setFromPoints(quadCorners);
      fillGeo.setIndex([0, 1, 2, 0, 2, 3]);
      const fillMat = new THREE.MeshBasicMaterial({
        color: fillHex,
        transparent: true,
        opacity: isActive ? (isHovered ? 0.18 : 0.1) : (isHovered ? 0.11 : 0.045),
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const fill = new THREE.Mesh(fillGeo, fillMat);
      fill.renderOrder = isActive ? 22 : 21;
      fill.userData.workshopPlaneId = opId;
      fill.userData.workshopDraggable = isDraggable;
      fill.userData.workshopPlaneSign = spec.sign ?? 1;
      if (opId != null) workshopPlaneHits.fills.push(fill);
      group.add(fill);

      const borderGeo = new THREE.BufferGeometry().setFromPoints(quadCorners);
      const borderMat = new THREE.LineBasicMaterial({
        color: borderHex,
        transparent: true,
        opacity: isActive ? (spec.isMirror ? 0.72 : 0.95) : (isHovered ? 0.85 : 0.42),
        depthWrite: false,
      });
      const border = new THREE.LineLoop(borderGeo, borderMat);
      border.renderOrder = isActive ? 23 : 22;
      border.userData.workshopPlaneId = opId;
      border.userData.workshopDraggable = isDraggable;
      border.userData.workshopPlaneSign = spec.sign ?? 1;
      if (opId != null) workshopPlaneHits.borders.push(border);
      group.add(border);

      if (isActive && isDraggable && !spec.isMirror) {
        const handleLen = Math.max(diag * 0.11, 2.5);
        const shaftRadius = Math.max(diag * 0.0055, 0.14);
        const coneRadius = shaftRadius * 3.1;
        const coneHeight = handleLen * 0.42;
        const hitRadius = coneRadius * 2.2;
        const handleQuat = new THREE.Quaternion().setFromUnitVectors(upY, normal);
        const accentColor = isHovered ? 0x9efcf1 : 0x4be8d8;
        for (const side of [1, -1]) {
          const anchor = planeCenter.clone().addScaledVector(u, side * halfU);
          const handleGroup = new THREE.Group();
          handleGroup.position.copy(anchor);
          handleGroup.quaternion.copy(handleQuat);

          const shaft = new THREE.Mesh(
            new THREE.CylinderGeometry(shaftRadius, shaftRadius, handleLen * 2, 10),
            new THREE.MeshBasicMaterial({
              color: accentColor, transparent: true, opacity: 0.95,
              depthTest: false, depthWrite: false,
            }),
          );
          shaft.renderOrder = 25;
          handleGroup.add(shaft);

          for (const dir of [1, -1]) {
            const cone = new THREE.Mesh(
              new THREE.ConeGeometry(coneRadius, coneHeight, 12),
              new THREE.MeshBasicMaterial({
                color: accentColor, transparent: true, opacity: 0.98,
                depthTest: false, depthWrite: false,
              }),
            );
            cone.position.y = dir * (handleLen + coneHeight * 0.35);
            if (dir < 0) cone.rotation.z = Math.PI;
            cone.renderOrder = 25;
            handleGroup.add(cone);
          }

          const bead = new THREE.Mesh(
            new THREE.SphereGeometry(shaftRadius * 2.3, 12, 8),
            new THREE.MeshBasicMaterial({
              color: 0xffffff, transparent: true, opacity: 0.95,
              depthTest: false, depthWrite: false,
            }),
          );
          bead.renderOrder = 26;
          handleGroup.add(bead);

          const hitMesh = new THREE.Mesh(
            new THREE.CylinderGeometry(hitRadius, hitRadius, handleLen * 2 + coneHeight * 2.2, 8),
            new THREE.MeshBasicMaterial({ visible: false }),
          );
          hitMesh.userData.workshopPlaneId = opId;
          hitMesh.userData.workshopDraggable = true;
          workshopPlaneHits.handles.push(hitMesh);
          handleGroup.add(hitMesh);

          group.add(handleGroup);
        }
      }
    }

    scene.add(group);
    workshopPlanesGroup = group;
    invalidate();
  }

  function setHoveredStudyPlane(name = null) {
    if (hoveredStudyPlane === name) return;
    hoveredStudyPlane = name;
    if (!referenceGuidePlanePicks || !referenceGuidePlaneBorders) return;
    for (const key of ['XZ', 'YZ', 'XY']) {
      const mesh = referenceGuidePlanePicks[key];
      const border = referenceGuidePlaneBorders[key];
      const active = key === name;
      if (mesh?.material) {
        const base = mesh.userData.baseOpacity ?? mesh.material.opacity;
        mesh.material.opacity = active ? Math.min(1, Math.max(base * 2.2, 0.22)) : base;
      }
      if (border?.material) {
        const base = border.userData.baseOpacity ?? border.material.opacity;
        border.material.opacity = active ? Math.min(1, Math.max(base * 1.6, 0.95)) : base;
      }
    }
    invalidate();
  }

  function rayFromClient(clientX, clientY) {
    const rect = renderer.domElement.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return null;
    raycaster.setFromCamera(
      new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    return rect;
  }

  function hitTestWorkshop(clientX, clientY, { allowStudyPlanes = true } = {}) {
    const rect = rayFromClient(clientX, clientY);
    if (!rect) return { kind: 'background' };

    if (workshopPlaneHits.handles.length) {
      const handleHit = raycaster.intersectObjects(workshopPlaneHits.handles, false)[0];
      if (handleHit) {
        return {
          kind: 'cut-plane',
          via: 'handle',
          id: handleHit.object.userData.workshopPlaneId,
          draggable: Boolean(handleHit.object.userData.workshopDraggable),
          planeSign: handleHit.object.userData.workshopPlaneSign ?? 1,
          point: handleHit.point.toArray(),
        };
      }
    }

    let modelHit = null;
    if (surfaceMesh && (surfaceMesh.visible || connectionOverlay?.ghostMesh?.visible)) {
      const hit = intersectSetupSurface();
      if (hit && hit.faceId != null) modelHit = hit;
    }

    if (workshopPlaneHits.borders.length) {
      raycaster.params.Line.threshold = clickSlopWorld(rect) * 2.2;
      const borderHit = raycaster.intersectObjects(workshopPlaneHits.borders, false)[0];
      if (borderHit && (!modelHit || borderHit.distance <= modelHit.hit.distance + 1e-3)) {
        return {
          kind: 'cut-plane',
          via: 'border',
          id: borderHit.object.userData.workshopPlaneId,
          draggable: Boolean(borderHit.object.userData.workshopDraggable),
          planeSign: borderHit.object.userData.workshopPlaneSign ?? 1,
          point: borderHit.point.toArray(),
        };
      }
    }

    if (modelHit) {
      return {
        kind: 'model',
        faceId: modelHit.faceId,
        point: modelHit.hit.point.toArray(),
      };
    }

    if (workshopPlaneHits.fills.length) {
      const fillHit = raycaster.intersectObjects(workshopPlaneHits.fills, false)[0];
      if (fillHit) {
        return {
          kind: 'cut-plane',
          via: 'plane',
          id: fillHit.object.userData.workshopPlaneId,
          draggable: Boolean(fillHit.object.userData.workshopDraggable),
          planeSign: fillHit.object.userData.workshopPlaneSign ?? 1,
          point: fillHit.point.toArray(),
        };
      }
    }

    if (allowStudyPlanes && referenceGuide?.visible && referenceGuidePlanePicks) {
      const targets = Object.entries(referenceGuidePlanePicks)
        .filter(([key, mesh]) => mesh.visible && referenceGuidePlanes?.[key]?.visible)
        .map(([, mesh]) => mesh);
      if (targets.length) {
        const studyHit = raycaster.intersectObjects(targets, false)[0];
        if (studyHit?.object?.userData?.studyPlane) {
          return {
            kind: 'study-plane',
            name: studyHit.object.userData.studyPlane,
            point: studyHit.point.toArray(),
          };
        }
      }
    }

    return { kind: 'background' };
  }

  function hitTestWorkshopEdge(clientX, clientY, targets) {
    if (!geometryState || !Array.isArray(targets) || !targets.length) return null;
    const rect = rayFromClient(clientX, clientY);
    if (!rect) return null;
    const ray = raycaster.ray;
    const slop = clickSlopWorld(rect) * 1.65;
    const slopSq = slop * slop;
    const surfaceHit = surfaceMesh && (surfaceMesh.visible || connectionOverlay?.ghostMesh?.visible)
      ? intersectSetupSurface()
      : null;
    const depthTol = Math.max(slop * 1.5, geometryState.diag * 0.008);
    const maxDepth = surfaceHit ? surfaceHit.hit.distance + depthTol : Infinity;

    const v0 = new THREE.Vector3();
    const v1 = new THREE.Vector3();
    const onRay = new THREE.Vector3();
    const onSeg = new THREE.Vector3();
    let best = null;

    for (let tIdx = 0; tIdx < targets.length; tIdx++) {
      const segs = targets[tIdx]?.segments;
      if (!segs || segs.length < 6) continue;
      for (let o = 0; o + 5 < segs.length; o += 6) {
        v0.set(segs[o], segs[o + 1], segs[o + 2]);
        v1.set(segs[o + 3], segs[o + 4], segs[o + 5]);
        const distSq = ray.distanceSqToSegment(v0, v1, onRay, onSeg);
        if (distSq > slopSq) continue;
        const along = onRay.clone().sub(ray.origin).dot(ray.direction);
        if (along < 0 || along > maxDepth) continue;
        if (!best || distSq < best.distSq - 1e-9 || (Math.abs(distSq - best.distSq) <= 1e-9 && along < best.distance)) {
          best = {
            targetIndex: tIdx,
            distSq,
            distance: along,
            point: onSeg.toArray(),
          };
        }
      }
    }
    return best;
  }

  function projectPointerToAxis(clientX, clientY, anchor, normal) {
    if (!rayFromClient(clientX, clientY)) return { exact: false };
    const n = new THREE.Vector3(...normal);
    if (!(n.lengthSq() > 0)) return { exact: false };
    n.normalize();
    const d = raycaster.ray.direction;
    const b = n.dot(d);
    const denom = 1 - b * b;
    if (denom <= 0.02) return { exact: false };
    const w = new THREE.Vector3(...anchor).sub(raycaster.ray.origin);
    const t = (b * w.dot(d) - w.dot(n)) / denom;
    return Number.isFinite(t) ? { exact: true, t } : { exact: false };
  }

  function alignCamera(direction) {
    if (!geometryState || !Array.isArray(direction) || direction.length !== 3) return;
    const raw = new THREE.Vector3(...direction);
    if (!(raw.lengthSq() > 0)) return;
    raw.normalize();
    const dir = safeTurntableDirection(raw);
    const distance = Math.max(camera.position.distanceTo(controls.target), Math.max(100, geometryState.diag * 3));
    camera.position.copy(controls.target).addScaledVector(dir, distance);
    syncControlsImmediate();
    invalidate();
  }

  // --- rigid wall supports (setRigidWalls, study-space overlay) ----------
  // Rigid wall records are study coordinates (mm): the group hangs directly
  // on the scene like the floor grid and study reference planes, so the
  // model-root part orientation never double-transforms them and Setup and
  // Results draw identically. Pure drawing state over the retained support
  // record: never raycastable, never a model surface, never deformed.
  // Placement/framing reads the displayed AABB only (projected center and
  // extents); physical wall data stays untouched. Geometry is cached against
  // a stable signature of (walls, options, displayed bounds) so unchanged
  // calls do zero GPU work, and every replaced resource is disposed exactly
  // once through disposeRigidWalls().
  let rigidWallsGroup = null;
  let rigidWallSpec = null; // normalized retained { walls, options }, read only
  let rigidWallSignature = null;
  const rigidWallResources = []; // owned geometries/materials, disposed once

  function disposeRigidWalls() {
    if (rigidWallsGroup) {
      scene.remove(rigidWallsGroup);
      rigidWallsGroup = null;
    }
    for (const resource of rigidWallResources) resource.dispose();
    rigidWallResources.length = 0;
    rigidWallSignature = null; // a retained spec must rebuild against new bounds
  }

  const RIGID_WALL_GEOMETRY_STYLE_KEYS = [
    'rigid_wall_normal_arrow_scale',
    'rigid_wall_normal_arrow_width',
    'rigid_wall_contact_scale',
    'rigid_wall_reaction_arrow_scale',
    'rigid_wall_reaction_arrow_width',
  ];

  function rigidWallGeometryStyleKey() {
    return RIGID_WALL_GEOMETRY_STYLE_KEYS.map((key) => style[key]);
  }

  function resolveRigidWallPalette(mode, wallState) {
    const activeColor = style.rigid_wall_plane_color ?? '#38bdf8';
    const openColor = style.rigid_wall_open_color ?? '#64748b';
    const basePlate = style.rigid_wall_plate_opacity ?? 0.16;
    const baseBorder = style.rigid_wall_border_opacity ?? 0.7;
    const baseHatch = style.rigid_wall_hatch_opacity ?? 0.65;
    const openPlate = style.rigid_wall_open_opacity ?? 0.06;
    if (wallState === 'penetrating') {
      return {
        color: '#f59e0b',
        plateOpacity: Math.min(1, Math.max(basePlate, 0.18)),
        borderOpacity: Math.min(1, Math.max(baseBorder, 0.9)),
        gridOpacity: Math.min(1, Math.max(baseBorder, 0.9) * 0.35),
        hatchOpacity: Math.min(1, Math.max(baseHatch, 0.75)),
        normalArrowColor: '#f59e0b',
        normalArrowOpacity: style.rigid_wall_normal_arrow_opacity ?? 0.9,
      };
    }
    if (mode === 'results' && wallState === 'open') {
      return {
        color: openColor,
        plateOpacity: openPlate,
        borderOpacity: Math.min(baseBorder, 0.45),
        gridOpacity: Math.min(baseBorder, 0.45) * 0.35,
        hatchOpacity: Math.min(baseHatch, 0.35),
        normalArrowColor: openColor,
        normalArrowOpacity: Math.min(style.rigid_wall_normal_arrow_opacity ?? 0.9, 0.45),
      };
    }
    const boost = wallState === 'active' ? 1.35 : 1;
    return {
      color: activeColor,
      plateOpacity: Math.min(1, basePlate * boost),
      borderOpacity: Math.min(1, wallState === 'active' ? Math.max(baseBorder, 0.95) : baseBorder),
      gridOpacity: Math.min(1, baseBorder * 0.35),
      hatchOpacity: Math.min(1, wallState === 'active' ? Math.max(baseHatch, 0.85) : baseHatch),
      normalArrowColor: style.rigid_wall_normal_arrow_color ?? activeColor,
      normalArrowOpacity: style.rigid_wall_normal_arrow_opacity ?? 0.9,
    };
  }

  // Visibility-only: appearance and options.visible flips never rebuild
  // geometry (applyAppearance routes here; a rebuild happens on content or
  // displayed-bounds changes through syncRigidWalls()).
  function updateRigidWallVisibility() {
    if (!rigidWallsGroup || !rigidWallSpec) return;
    const baseVisible = Boolean(rigidWallSpec.options.visible);
    rigidWallsGroup.visible = baseVisible;
    if (!baseVisible) return;
    const wallVisible = appearance.setup_items !== false && style.rigid_walls !== false;
    const showPlate = wallVisible && style.rigid_wall_plate !== false;
    const showHatch = wallVisible && style.rigid_wall_hatch !== false;
    const showNormalArrow = wallVisible && style.rigid_wall_normal_arrow !== false;
    const showClearance = wallVisible && style.rigid_wall_clearance !== false;
    const showContactMarker = style.rigid_wall_contact_marker !== false;
    const showReactionArrow = style.rigid_wall_reaction_arrow !== false;
    for (const wallGroup of rigidWallsGroup.children) {
      for (const child of wallGroup.children) {
        const part = child.userData.rigidWallPart;
        if (part === 'plate' || part === 'grid' || part === 'border') child.visible = showPlate;
        else if (part === 'hatch') child.visible = showHatch;
        else if (part === 'normal_arrow') child.visible = showNormalArrow;
        else if (part === 'clearance') child.visible = showClearance;
        else if (part === 'contact_marker') child.visible = showContactMarker;
        else if (part === 'reaction_arrow') child.visible = showReactionArrow;
      }
    }
  }

  function applyRigidWallStyles(changed) {
    if (!rigidWallSpec) return;
    if (RIGID_WALL_GEOMETRY_STYLE_KEYS.some((key) => changed.has(key))) {
      syncRigidWalls();
      return;
    }
    if (!rigidWallsGroup) return;
    const mode = rigidWallSpec.options.mode;
    const contactColor = style.rigid_wall_contact_color ?? '#7dd3fc';
    const contactOpacity = style.rigid_wall_contact_opacity ?? 0.95;
    const reactionColor = style.rigid_wall_reaction_arrow_color ?? '#34d399';
    const reactionOpacity = style.rigid_wall_reaction_arrow_opacity ?? 0.95;
    for (const wallGroup of rigidWallsGroup.children) {
      const palette = resolveRigidWallPalette(mode, wallGroup.userData.rigidWallState);
      for (const child of wallGroup.children) {
        const part = child.userData.rigidWallPart;
        const mat = child.material;
        if (!mat) continue;
        if (part === 'plate') {
          mat.color.set(palette.color);
          mat.opacity = palette.plateOpacity;
        } else if (part === 'grid') {
          mat.color.set(palette.color);
          mat.opacity = palette.gridOpacity;
        } else if (part === 'border' || part === 'clearance') {
          mat.color.set(palette.color);
          mat.opacity = palette.borderOpacity;
        } else if (part === 'hatch') {
          mat.color.set(palette.color);
          mat.opacity = palette.hatchOpacity;
        } else if (part === 'normal_arrow') {
          mat.color.set(palette.normalArrowColor);
          mat.opacity = palette.normalArrowOpacity;
        } else if (part === 'contact_marker') {
          mat.color.set(contactColor);
          mat.opacity = contactOpacity;
        } else if (part === 'reaction_arrow') {
          mat.color.set(reactionColor);
          mat.opacity = reactionOpacity;
        }
      }
    }
    updateRigidWallVisibility();
  }

  function rigidWallBoundsKey() {
    return geometryState ? [geometryState.displayBounds, geometryState.diag] : null;
  }

  function syncRigidWalls() {
    if (!rigidWallSpec) return;
    const { walls, options } = rigidWallSpec;
    const signature = stableSignature([walls, options, rigidWallBoundsKey(), rigidWallGeometryStyleKey()]);
    if (signature !== rigidWallSignature) {
      disposeRigidWalls();
      rigidWallSignature = signature;
      if (options.visible) {
        buildRigidWalls(walls, options);
        updateRigidWallVisibility();
      }
      invalidate();
    }
  }

  function rigidWallPoint(label, value) {
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      value.some((coordinate) => typeof coordinate !== 'number' || !Number.isFinite(coordinate))
    )
      throw Error('Rigid wall ' + label + ' needs three finite coordinates.');
    return [value[0], value[1], value[2]];
  }

  function normalizeRigidWall(wall, index) {
    if (!wall || typeof wall !== 'object')
      throw Error('Rigid wall ' + index + ' must be an object.');
    if (typeof wall.id !== 'string' || !wall.id)
      throw Error('Rigid wall ' + index + ' needs a non-empty string id.');
    const origin_mm = rigidWallPoint(wall.id + ' origin_mm', wall.origin_mm);
    const normal = rigidWallPoint(wall.id + ' normal', wall.normal);
    if (!(Math.hypot(normal[0], normal[1], normal[2]) > 0))
      throw Error('Rigid wall ' + wall.id + ' normal must be non-zero.');
    const clearance_mm = wall.clearance_mm ?? 0;
    if (typeof clearance_mm !== 'number' || !Number.isFinite(clearance_mm) || clearance_mm < 0)
      throw Error('Rigid wall ' + wall.id + ' clearance_mm must be finite and >= 0.');
    for (const key of ['active', 'penetrating']) {
      if (wall[key] != null && typeof wall[key] !== 'boolean')
        throw Error('Rigid wall ' + wall.id + ' ' + key + ' must be boolean.');
    }
    if (wall.engaged != null && typeof wall.engaged !== 'boolean')
      throw Error('Rigid wall ' + wall.id + ' engaged must be boolean or null.');
    const normal_force_n = wall.normal_force_n ?? null;
    if (normal_force_n != null && (typeof normal_force_n !== 'number' || !Number.isFinite(normal_force_n)))
      throw Error('Rigid wall ' + wall.id + ' normal_force_n must be finite or null.');
    return {
      id: wall.id,
      name: typeof wall.name === 'string' ? wall.name : null,
      origin_mm,
      wall_point_mm: wall.wall_point_mm == null
        ? null
        : rigidWallPoint(wall.id + ' wall_point_mm', wall.wall_point_mm),
      normal,
      clearance_mm,
      active: Boolean(wall.active),
      penetrating: Boolean(wall.penetrating),
      engaged: wall.engaged === true || wall.engaged === false ? wall.engaged : null,
      normal_force_n,
      center_of_pressure_mm: wall.center_of_pressure_mm == null
        ? null
        : rigidWallPoint(wall.id + ' center_of_pressure_mm', wall.center_of_pressure_mm),
      reaction_force_n: wall.reaction_force_n == null
        ? null
        : rigidWallPoint(wall.id + ' reaction_force_n', wall.reaction_force_n),
    };
  }

  // Apply the retained rigid wall records (see the UnifiedViewer typedef).
  // Validation throws before any scene change; identical normalized content
  // and displayed bounds is a zero-GPU no-op.
  function setRigidWalls(walls = [], options = {}) {
    if (options === null || typeof options !== 'object')
      throw Error('setRigidWalls options must be an object.');
    const { visible = true, mode = 'setup' } = options;
    if (typeof visible !== 'boolean') throw Error('Rigid wall visible must be boolean.');
    if (mode !== 'setup' && mode !== 'results')
      throw Error("Rigid wall mode must be 'setup' or 'results'.");
    if (walls == null || (Array.isArray(walls) && !walls.length)) {
      if (!rigidWallSpec && !rigidWallsGroup) return;
      rigidWallSpec = null;
      disposeRigidWalls();
      invalidate();
      return;
    }
    if (!Array.isArray(walls)) throw Error('setRigidWalls expects an array of rigid wall records.');
    const normalized = walls.map(normalizeRigidWall); // throws before any scene change
    rigidWallSpec = { walls: normalized, options: { visible, mode } };
    syncRigidWalls();
  }

  // Right-handed (u, v, n) frame on the wall plane, matching the section
  // plane frame rule: project +X when |n_x| < 0.9, else +Y; v = n x u.
  function rigidWallFrame(normal) {
    const n = normal.clone().normalize();
    const seed = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const u = seed.addScaledVector(n, -seed.dot(n)).normalize();
    const v = new THREE.Vector3().crossVectors(n, u);
    return { n, u, v };
  }

  function buildRigidWalls(walls, options) {
    const group = new THREE.Group();
    group.name = 'rigid-wall-supports';
    const trackGeometry = (geometry) => (rigidWallResources.push(geometry), geometry);
    const trackMaterial = (material) => (rigidWallResources.push(material), material);
    const bounds = geometryState?.displayBounds ?? null;
    const span = geometryState ? geometryState.diag : 0;
    const modelCenter = geometryState ? geometryState.center : null;
    const mode = options.mode;
    for (const wall of walls) {
      const { n, u, v } = rigidWallFrame(new THREE.Vector3(...wall.normal));
      const origin = new THREE.Vector3(...wall.origin_mm);
      // Wall plane anchor: the explicit wall point, or origin backed off the
      // wall by the initial clearance along -n (normal points to the free side).
      const wallPoint = wall.wall_point_mm
        ? new THREE.Vector3(...wall.wall_point_mm)
        : origin.clone().addScaledVector(n, -wall.clearance_mm);
      // Frame the part: the displayed AABB center projected onto the wall
      // plane centers the plate (its projected extent is centered there too),
      // falling back to the wall point itself without model bounds.
      const center = modelCenter
        ? modelCenter.clone().addScaledVector(n, -modelCenter.clone().sub(wallPoint).dot(n))
        : wallPoint.clone();
      let extentU = 0;
      let extentV = 0;
      if (bounds) {
        let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
        for (let corner = 0; corner < 8; corner++) {
          const point = new THREE.Vector3(
            bounds[corner & 1 ? 3 : 0],
            bounds[corner & 2 ? 4 : 1],
            bounds[corner & 4 ? 5 : 2],
          );
          const pu = point.dot(u);
          const pv = point.dot(v);
          if (pu < minU) minU = pu;
          if (pu > maxU) maxU = pu;
          if (pv < minV) minV = pv;
          if (pv > maxV) maxV = pv;
        }
        extentU = maxU - minU;
        extentV = maxV - minV;
      }
      // Projected model extent + 25% margin, floored at max(0.45 * span, 2)
      // and capped near the model diagonal so the plate frames without
      // dwarfing the viewport (the floor also bounds the no-bounds fallback).
      const minHalf = Math.max(0.45 * span, 2);
      const cap = Math.max(1.25 * span, minHalf * 1.25);
      const halfU = Math.min(Math.max(extentU / 2, minHalf) * 1.25, cap);
      const halfV = Math.min(Math.max(extentV / 2, minHalf) * 1.25, cap);

      // Visual state: colors and opacities are display state only.
      const wallState = mode === 'results'
        ? (wall.engaged === true ? 'engaged' : wall.engaged === false ? 'open' : 'setup')
        : (wall.penetrating ? 'penetrating' : wall.active ? 'active' : 'setup');
      const palette = resolveRigidWallPalette(mode, wallState);
      const normalArrowScale = (style.rigid_wall_normal_arrow_scale ?? 1) * (style.global_arrow_scale ?? 1);
      const normalArrowWidth = (style.rigid_wall_normal_arrow_width ?? 1) * (style.global_arrow_head_width ?? 1);
      const contactScale = (style.rigid_wall_contact_scale ?? 1) * (style.global_marker_scale ?? 1);
      const contactColor = style.rigid_wall_contact_color ?? '#7dd3fc';
      const contactOpacity = style.rigid_wall_contact_opacity ?? 0.95;
      const reactionColor = style.rigid_wall_reaction_arrow_color ?? '#34d399';
      const reactionOpacity = style.rigid_wall_reaction_arrow_opacity ?? 0.95;
      const reactionScale = (style.rigid_wall_reaction_arrow_scale ?? 1) * (style.global_arrow_scale ?? 1);
      const reactionWidth = (style.rigid_wall_reaction_arrow_width ?? 1) * (style.global_arrow_head_width ?? 1);

      const wallGroup = new THREE.Group();
      wallGroup.name = 'rigid-wall:' + (wall.name ?? wall.id);
      wallGroup.userData.rigidWallId = wall.id;
      wallGroup.userData.rigidWallState = wallState;
      const tagPart = (obj, part) => ((obj.userData.rigidWallPart = part), obj);
      const cornerPoint = (du, dv) => center.clone()
        .addScaledVector(u, du * halfU)
        .addScaledVector(v, dv * halfV);
      const quadCorners = [cornerPoint(-1, -1), cornerPoint(1, -1), cornerPoint(1, 1), cornerPoint(-1, 1)];

      // Translucent double-sided plate on the wall plane: depth-tested so
      // tilt/depth read against the model, never writing depth.
      const fill = tagPart(new THREE.Mesh(
        trackGeometry(new THREE.BufferGeometry().setFromPoints(quadCorners)),
        trackMaterial(new THREE.MeshBasicMaterial({
          color: palette.color,
          transparent: true,
          opacity: palette.plateOpacity,
          side: THREE.DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        })),
      ), 'plate');
      fill.geometry.setIndex([0, 1, 2, 0, 2, 3]);
      fill.renderOrder = 20;
      wallGroup.add(fill);

      // Subtle 4x4 planar grid (3 interior dividers per axis).
      const gridPoints = [];
      for (const t of [-0.5, 0, 0.5]) {
        gridPoints.push(cornerPoint(t, -1), cornerPoint(t, 1));
        gridPoints.push(cornerPoint(-1, t), cornerPoint(1, t));
      }
      const grid = tagPart(new THREE.LineSegments(
        trackGeometry(new THREE.BufferGeometry().setFromPoints(gridPoints)),
        trackMaterial(new THREE.LineBasicMaterial({
          color: palette.color,
          transparent: true,
          opacity: palette.gridOpacity,
          depthWrite: false,
        })),
      ), 'grid');
      grid.renderOrder = 21;
      wallGroup.add(grid);

      // Crisp border: drawn through the model so a penetrating wall stays
      // unmistakable even where the plate hides inside the solid.
      const border = tagPart(new THREE.LineLoop(
        trackGeometry(new THREE.BufferGeometry().setFromPoints(quadCorners)),
        trackMaterial(new THREE.LineBasicMaterial({
          color: palette.color,
          transparent: true,
          opacity: palette.borderOpacity,
          depthTest: false,
          depthWrite: false,
        })),
      ), 'border');
      border.renderOrder = 23;
      wallGroup.add(border);

      // Blocked side (-n): classic engineering ground-hatch ticks leaning
      // back behind the wall plane along the border.
      const tickDepth = Math.min(halfU, halfV) * 0.16;
      const hatchPoints = [];
      const spacing = Math.max(halfU, halfV) / 4;
      for (let edge = 0; edge < 4; edge++) {
        const a = quadCorners[edge];
        const b = quadCorners[(edge + 1) % 4];
        const tangent = b.clone().sub(a);
        const length = tangent.length() || 1;
        tangent.divideScalar(length);
        const count = Math.min(8, Math.max(2, Math.round(length / Math.max(spacing, 1e-6))));
        for (let i = 0; i <= count; i++) {
          const start = a.clone().addScaledVector(tangent, (length * i) / count);
          hatchPoints.push(
            start,
            start.clone().addScaledVector(n, -tickDepth).addScaledVector(tangent, tickDepth * 0.6),
          );
        }
      }
      const hatch = tagPart(new THREE.LineSegments(
        trackGeometry(new THREE.BufferGeometry().setFromPoints(hatchPoints)),
        trackMaterial(new THREE.LineBasicMaterial({
          color: palette.color,
          transparent: true,
          opacity: palette.hatchOpacity,
          depthTest: false,
          depthWrite: false,
        })),
      ), 'hatch');
      hatch.renderOrder = 24;
      wallGroup.add(hatch);

      // Permitted side (+n): crisp normal arrow rising from the wall anchor.
      const arrowLength = Math.max(halfU, halfV) * 0.5 * normalArrowScale;
      const headLength = arrowLength * 0.28;
      const shaft = tagPart(new THREE.Line(
        trackGeometry(new THREE.BufferGeometry().setFromPoints([
          center,
          center.clone().addScaledVector(n, arrowLength - headLength),
        ])),
        trackMaterial(new THREE.LineBasicMaterial({
          color: palette.normalArrowColor,
          transparent: true,
          opacity: palette.normalArrowOpacity,
          depthTest: false,
          depthWrite: false,
        })),
      ), 'normal_arrow');
      shaft.renderOrder = 25;
      wallGroup.add(shaft);
      const head = tagPart(new THREE.Mesh(
        trackGeometry(new THREE.ConeGeometry(arrowLength * 0.11 * normalArrowWidth, headLength, 12)),
        trackMaterial(new THREE.MeshBasicMaterial({
          color: palette.normalArrowColor,
          transparent: true,
          opacity: palette.normalArrowOpacity,
          depthTest: false,
          depthWrite: false,
        })),
      ), 'normal_arrow');
      head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
      head.position.copy(center).addScaledVector(n, arrowLength - headLength / 2);
      head.renderOrder = 25;
      wallGroup.add(head);

      // Setup clearance: dashed bracket from origin_mm to wall_point_mm
      // showing the initial gap when the wall stands off the support point.
      if (mode === 'setup' && wall.clearance_mm > 1e-4) {
        const gapEnd = wallPoint.clone();
        const gap = origin.clone().sub(gapEnd);
        const gapLength = gap.length();
        if (gapLength > 1e-4) {
          const gapDir = gap.clone().divideScalar(gapLength);
          const dashMaterial = trackMaterial(new THREE.LineDashedMaterial({
            color: palette.color,
            transparent: true,
            opacity: palette.borderOpacity,
            dashSize: gapLength * 0.14,
            gapSize: gapLength * 0.08,
            depthTest: false,
            depthWrite: false,
          }));
          const gapLine = tagPart(new THREE.Line(
            trackGeometry(new THREE.BufferGeometry().setFromPoints([gapEnd, origin])),
            dashMaterial,
          ), 'clearance');
          gapLine.computeLineDistances();
          gapLine.renderOrder = 25;
          wallGroup.add(gapLine);
          const capDir = Math.abs(u.dot(gapDir)) < 0.9 ? u : v;
          const capHalf = Math.min(halfU, halfV) * 0.09;
          const capPoints = [];
          for (const end of [gapEnd, origin]) {
            capPoints.push(
              end.clone().addScaledVector(capDir, -capHalf),
              end.clone().addScaledVector(capDir, capHalf),
            );
          }
          const bracket = tagPart(new THREE.LineSegments(
            trackGeometry(new THREE.BufferGeometry().setFromPoints(capPoints)),
            trackMaterial(new THREE.LineBasicMaterial({
              color: palette.color,
              transparent: true,
              opacity: palette.borderOpacity,
              depthTest: false,
              depthWrite: false,
            })),
          ), 'clearance');
          bracket.renderOrder = 25;
          wallGroup.add(bracket);
        }
      }

      // Results contact: compact ring/disc marker on the wall plane at the
      // center of pressure for an engaged wall, plus reaction direction arrow.
      if (mode === 'results' && wall.engaged === true && wall.center_of_pressure_mm) {
        const contact = new THREE.Vector3(...wall.center_of_pressure_mm);
        contact.addScaledVector(n, -contact.clone().sub(wallPoint).dot(n));
        const outer = Math.max(halfU, halfV) * 0.1 * contactScale;
        const ringQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
        const ring = tagPart(new THREE.Mesh(
          trackGeometry(new THREE.RingGeometry(outer * 0.62, outer, 32)),
          trackMaterial(new THREE.MeshBasicMaterial({
            color: contactColor,
            transparent: true,
            opacity: contactOpacity,
            side: THREE.DoubleSide,
            depthTest: false,
            depthWrite: false,
          })),
        ), 'contact_marker');
        ring.quaternion.copy(ringQuat);
        ring.position.copy(contact);
        ring.renderOrder = 26;
        wallGroup.add(ring);
        const core = tagPart(new THREE.Mesh(
          trackGeometry(new THREE.CircleGeometry(outer * 0.34, 24)),
          trackMaterial(new THREE.MeshBasicMaterial({
            color: contactColor,
            transparent: true,
            opacity: contactOpacity,
            side: THREE.DoubleSide,
            depthTest: false,
            depthWrite: false,
          })),
        ), 'contact_marker');
        core.quaternion.copy(ringQuat);
        core.position.copy(contact);
        core.renderOrder = 26;
        wallGroup.add(core);
        if (wall.reaction_force_n) {
          const rf = new THREE.Vector3(...wall.reaction_force_n);
          if (rf.length() > 1e-9) {
            const rfDir = rf.normalize();
            const rfLen = Math.max(halfU, halfV) * 0.55 * reactionScale;
            const rfHeadLen = rfLen * 0.28;
            const rfShaft = tagPart(new THREE.Line(
              trackGeometry(new THREE.BufferGeometry().setFromPoints([
                contact,
                contact.clone().addScaledVector(rfDir, rfLen - rfHeadLen),
              ])),
              trackMaterial(new THREE.LineBasicMaterial({
                color: reactionColor,
                transparent: true,
                opacity: reactionOpacity,
                depthTest: false,
                depthWrite: false,
              })),
            ), 'reaction_arrow');
            rfShaft.renderOrder = 27;
            wallGroup.add(rfShaft);
            const rfHead = tagPart(new THREE.Mesh(
              trackGeometry(new THREE.ConeGeometry(rfLen * 0.11 * reactionWidth, rfHeadLen, 12)),
              trackMaterial(new THREE.MeshBasicMaterial({
                color: reactionColor,
                transparent: true,
                opacity: reactionOpacity,
                depthTest: false,
                depthWrite: false,
              })),
            ), 'reaction_arrow');
            rfHead.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), rfDir);
            rfHead.position.copy(contact).addScaledVector(rfDir, rfLen - rfHeadLen / 2);
            rfHead.renderOrder = 27;
            wallGroup.add(rfHead);
          }
        }
      }

      group.add(wallGroup);
    }
    scene.add(group); // study owned: never under the model root
    rigidWallsGroup = group;
  }

  // --- prescribed displacements and interference fits -------------------
  // Both APIs are opt-in study-space drawing state. They never alter payload
  // points, physical result values, deformation, or the model-root transform.
  // Prescribed glyphs derive anchors/normals from the retained source geometry
  // and explicitly map those local values into the displayed study frame;
  // caller-supplied directions and axes are already study-space values.
  function normalizeOverlayOptions(options, apiName) {
    if (options === null || typeof options !== 'object')
      throw Error(apiName + ' options must be an object.');
    const { visible = true, mode = 'setup' } = options;
    if (typeof visible !== 'boolean') throw Error(apiName + ' visible must be boolean.');
    if (mode !== 'setup' && mode !== 'results')
      throw Error(apiName + " mode must be 'setup' or 'results'.");
    return { visible, mode };
  }

  function studyOverlayPoint(label, value) {
    if (!Array.isArray(value) || value.length !== 3 ||
        value.some((coordinate) => typeof coordinate !== 'number' || !Number.isFinite(coordinate)))
      throw Error(label + ' needs three finite coordinates.');
    return [value[0], value[1], value[2]];
  }

  function studyOverlayDirection(label, value) {
    const direction = studyOverlayPoint(label, value);
    if (!(Math.hypot(direction[0], direction[1], direction[2]) > 1e-12))
      throw Error(label + ' must be non-zero.');
    return direction;
  }

  function validateOverlayBooleans(record, keys, label) {
    for (const key of keys) {
      if (record[key] != null && typeof record[key] !== 'boolean')
        throw Error(label + ' ' + key + ' must be boolean.');
    }
  }

  function normalizePrescribedDisplacement(item, index) {
    if (!item || typeof item !== 'object')
      throw Error('Prescribed displacement ' + index + ' must be an object.');
    if (typeof item.id !== 'string' || !item.id)
      throw Error('Prescribed displacement ' + index + ' needs a non-empty string id.');
    const label = 'Prescribed displacement ' + item.id;
    if (item.name != null && typeof item.name !== 'string')
      throw Error(label + ' name must be a string.');
    if (!['linear', 'face_normal', 'radial', 'angular'].includes(item.mode))
      throw Error(label + " mode must be 'linear', 'face_normal', 'radial', or 'angular'.");
    if (typeof item.amount !== 'number' || !Number.isFinite(item.amount))
      throw Error(label + ' amount must be finite.');
    if (item.unit != null && typeof item.unit !== 'string')
      throw Error(label + ' unit must be a string.');
    validateOverlayBooleans(item, ['active', 'hovered'], label);
    const faces = item.faces ?? [];
    if (!Array.isArray(faces)) throw Error(label + ' faces must be an array.');
    const needsAxis = item.mode === 'radial' || item.mode === 'angular';
    return {
      id: item.id,
      name: typeof item.name === 'string' ? item.name : null,
      mode: item.mode,
      amount: item.amount,
      unit: item.unit ?? (item.mode === 'angular' ? 'deg' : 'mm'),
      direction: item.mode === 'linear'
        ? studyOverlayDirection(label + ' direction', item.direction)
        : item.direction == null ? null : studyOverlayPoint(label + ' direction', item.direction),
      axis_origin_mm: needsAxis ? studyOverlayPoint(label + ' axis_origin_mm', item.axis_origin_mm) : null,
      axis_direction: needsAxis ? studyOverlayDirection(label + ' axis_direction', item.axis_direction) : null,
      faces: [...faces],
      active: item.active === true,
      hovered: item.hovered === true,
    };
  }

  function normalizeInterferenceFit(item, index) {
    if (!item || typeof item !== 'object')
      throw Error('Interference fit ' + index + ' must be an object.');
    if (typeof item.id !== 'string' || !item.id)
      throw Error('Interference fit ' + index + ' needs a non-empty string id.');
    const label = 'Interference fit ' + item.id;
    if (item.name != null && typeof item.name !== 'string')
      throw Error(label + ' name must be a string.');
    validateOverlayBooleans(item, ['engaged', 'active', 'hovered'], label);
    const bore_diameter_mm = item.bore_diameter_mm;
    if (typeof bore_diameter_mm !== 'number' || !Number.isFinite(bore_diameter_mm) || bore_diameter_mm <= 0)
      throw Error(label + ' bore_diameter_mm must be finite and > 0.');
    const engagement_start_mm = item.engagement_start_mm;
    const engagement_end_mm = item.engagement_end_mm;
    if (typeof engagement_start_mm !== 'number' || !Number.isFinite(engagement_start_mm))
      throw Error(label + ' engagement_start_mm must be finite.');
    if (typeof engagement_end_mm !== 'number' || !Number.isFinite(engagement_end_mm))
      throw Error(label + ' engagement_end_mm must be finite.');
    if (engagement_end_mm <= engagement_start_mm)
      throw Error(label + ' engagement_end_mm must exceed engagement_start_mm.');
    const radial_gap_mm = item.radial_gap_mm ?? 0;
    if (typeof radial_gap_mm !== 'number' || !Number.isFinite(radial_gap_mm))
      throw Error(label + ' radial_gap_mm must be finite.');
    const axis_direction = studyOverlayDirection(label + ' axis_direction', item.axis_direction);
    const insertion_direction = studyOverlayDirection(label + ' insertion_direction', item.insertion_direction);
    const axis = new THREE.Vector3(...axis_direction).normalize();
    const insertion = new THREE.Vector3(...insertion_direction).normalize();
    if (Math.abs(Math.abs(axis.dot(insertion)) - 1) > 1e-6)
      throw Error(label + ' insertion_direction must run along or opposite axis_direction.');
    return {
      id: item.id,
      name: typeof item.name === 'string' ? item.name : null,
      axis_origin_mm: studyOverlayPoint(label + ' axis_origin_mm', item.axis_origin_mm),
      axis_direction,
      insertion_direction,
      bore_diameter_mm,
      engagement_start_mm,
      engagement_end_mm,
      radial_gap_mm,
      engaged: item.engaged === true,
      active: item.active === true,
      hovered: item.hovered === true,
    };
  }

  function disposePrescribedDisplacements() {
    if (prescribedDisplacementGroup) {
      scene.remove(prescribedDisplacementGroup);
      prescribedDisplacementGroup = null;
    }
    for (const resource of prescribedDisplacementResources) resource.dispose();
    prescribedDisplacementResources.length = 0;
    prescribedDisplacementSignature = null;
  }

  function disposeInterferenceFits() {
    if (interferenceFitGroup) {
      scene.remove(interferenceFitGroup);
      interferenceFitGroup = null;
    }
    for (const resource of interferenceFitResources) resource.dispose();
    interferenceFitResources.length = 0;
    interferenceFitSignature = null;
  }

  function studyOverlayPartVisible() {
    return resultPartVisible && !generatedFocus && !sweepIsolation;
  }

  function updatePrescribedDisplacementVisibility() {
    if (!prescribedDisplacementGroup || !prescribedDisplacementSpec) return false;
    const appearanceVisible = appearance.setup_items && style.prescribed_displacements;
    const visible = Boolean(
      prescribedDisplacementSpec.options.visible && appearanceVisible && studyOverlayPartVisible(),
    );
    if (prescribedDisplacementGroup.visible === visible) return false;
    prescribedDisplacementGroup.visible = visible;
    return true;
  }

  function updateInterferenceFitVisibility() {
    if (!interferenceFitGroup || !interferenceFitSpec) return false;
    const appearanceVisible = appearance.setup_items && style.interference_fits;
    const visible = Boolean(
      interferenceFitSpec.options.visible && appearanceVisible && studyOverlayPartVisible(),
    );
    if (interferenceFitGroup.visible === visible) return false;
    interferenceFitGroup.visible = visible;
    return true;
  }

  function prescribedDisplacementGeometryKey() {
    return geometryState
      ? stableSignature([geometryState.bounds, geometryState.diag, orientationSignature])
      : null;
  }

  function syncPrescribedDisplacements() {
    if (!prescribedDisplacementSpec) return;
    const signature = stableSignature([
      prescribedDisplacementSpec.items,
      prescribedDisplacementSpec.options.mode,
      prescribedDisplacementGeometryKey(),
      style.motion_arrow_scale * style.global_arrow_scale,
      style.motion_arrow_width * style.global_arrow_head_width,
    ]);
    let changed = false;
    if (signature !== prescribedDisplacementSignature) {
      disposePrescribedDisplacements();
      prescribedDisplacementSignature = signature;
      if (prescribedDisplacementSpec.options.visible && geometryState)
        buildPrescribedDisplacements(prescribedDisplacementSpec.items, prescribedDisplacementSpec.options);
      changed = true;
    } else if (prescribedDisplacementSpec.options.visible && geometryState && !prescribedDisplacementGroup) {
      buildPrescribedDisplacements(prescribedDisplacementSpec.items, prescribedDisplacementSpec.options);
      changed = true;
    }
    if (updatePrescribedDisplacementVisibility()) changed = true;
    if (changed) invalidate();
  }

  function setPrescribedDisplacements(items = [], options = {}) {
    const normalizedOptions = normalizeOverlayOptions(options, 'setPrescribedDisplacements');
    if (items == null || (Array.isArray(items) && !items.length)) {
      if (!prescribedDisplacementSpec && !prescribedDisplacementGroup) return;
      prescribedDisplacementSpec = null;
      disposePrescribedDisplacements();
      invalidate();
      return;
    }
    if (!Array.isArray(items)) throw Error('setPrescribedDisplacements expects an array of records.');
    const enabledItems = [];
    for (const item of items) {
      if (!item || typeof item !== 'object')
        throw Error('Prescribed displacement records must be objects.');
      if (item.enabled != null && typeof item.enabled !== 'boolean')
        throw Error('Prescribed displacement enabled must be boolean.');
      if (item.enabled === false) continue;
      enabledItems.push(item);
    }
    if (!enabledItems.length) {
      if (!prescribedDisplacementSpec && !prescribedDisplacementGroup) return;
      prescribedDisplacementSpec = null;
      disposePrescribedDisplacements();
      invalidate();
      return;
    }
    if (!geometryState) throw Error('setGeometry must be called before setPrescribedDisplacements.');
    const normalized = enabledItems.map(normalizePrescribedDisplacement); // validate before scene changes
    prescribedDisplacementSpec = { items: normalized, options: normalizedOptions };
    syncPrescribedDisplacements();
  }

  function syncInterferenceFits() {
    if (!interferenceFitSpec) return;
    const signature = stableSignature([interferenceFitSpec.items, interferenceFitSpec.options.mode]);
    let changed = false;
    if (signature !== interferenceFitSignature) {
      disposeInterferenceFits();
      interferenceFitSignature = signature;
      if (interferenceFitSpec.options.visible)
        buildInterferenceFits(interferenceFitSpec.items, interferenceFitSpec.options);
      changed = true;
    } else if (interferenceFitSpec.options.visible && !interferenceFitGroup) {
      buildInterferenceFits(interferenceFitSpec.items, interferenceFitSpec.options);
      changed = true;
    }
    if (updateInterferenceFitVisibility()) changed = true;
    if (changed) invalidate();
  }

  function setInterferenceFits(items = [], options = {}) {
    const normalizedOptions = normalizeOverlayOptions(options, 'setInterferenceFits');
    if (items == null || (Array.isArray(items) && !items.length)) {
      if (!interferenceFitSpec && !interferenceFitGroup) return;
      interferenceFitSpec = null;
      disposeInterferenceFits();
      invalidate();
      return;
    }
    if (!Array.isArray(items)) throw Error('setInterferenceFits expects an array of records.');
    const enabledItems = [];
    for (const item of items) {
      if (!item || typeof item !== 'object')
        throw Error('Interference fit records must be objects.');
      if (item.enabled != null && typeof item.enabled !== 'boolean')
        throw Error('Interference fit enabled must be boolean.');
      if (item.enabled === false) continue;
      enabledItems.push(item);
    }
    if (!enabledItems.length) {
      if (!interferenceFitSpec && !interferenceFitGroup) return;
      interferenceFitSpec = null;
      disposeInterferenceFits();
      invalidate();
      return;
    }
    const normalized = enabledItems.map(normalizeInterferenceFit); // validate before scene changes
    interferenceFitSpec = { items: normalized, options: normalizedOptions };
    syncInterferenceFits();
  }

  function overlayAxisFrame(axis) {
    const seed = Math.abs(axis.z) < 0.9
      ? new THREE.Vector3(0, 0, 1)
      : new THREE.Vector3(0, 1, 0);
    const u = seed.addScaledVector(axis, -seed.dot(axis)).normalize();
    const v = new THREE.Vector3().crossVectors(axis, u).normalize();
    return { u, v }; // u x v == axis: increasing angle is the right-hand rule
  }

  function addOverlayArrow(parent, origin, direction, length, lineMaterial, headMaterial,
    shaftGeometry, headGeometry, width = 1) {
    const arrow = new THREE.Group();
    arrow.position.copy(origin);
    arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.clone().normalize());
    const headLength = length * 0.28;
    const shaft = new THREE.Line(shaftGeometry, lineMaterial);
    shaft.scale.y = Math.max(length - headLength, 1e-9);
    shaft.renderOrder = 25;
    const head = new THREE.Mesh(headGeometry, headMaterial);
    head.scale.set(length * 0.11 * width, headLength, length * 0.11 * width);
    head.position.y = length - headLength / 2;
    head.renderOrder = 25;
    arrow.add(shaft, head);
    parent.add(arrow);
    return arrow;
  }

  function addOverlayDashedAxis(owner, parent, start, end, diag, trackGeometry, trackMaterial, emphasis) {
    const delta = end.clone().sub(start);
    const length = delta.length();
    if (!(length > 1e-9)) return;
    const dashSize = Math.max(diag * 0.025, length * 0.035);
    const line = new THREE.Line(
      trackGeometry(new THREE.BufferGeometry().setFromPoints([start, end])),
      trackMaterial(new THREE.LineDashedMaterial({
        transparent: true,
        dashSize,
        gapSize: dashSize * 0.65,
        depthTest: false,
        depthWrite: false,
      })),
    );
    bindMaterial(owner, line.material, 'motion_arrow_color', 'motion_arrow_opacity', 0.65 * emphasis);
    line.computeLineDistances();
    line.renderOrder = 23;
    parent.add(line);
    return end;
  }

  function makeCompactOverlayLabel(owner, parent, text, position, worldHeight,
    trackTexture, trackMaterial, emphasis) {
    const canvas = document.createElement('canvas');
    let context = canvas.getContext('2d');
    if (!context) throw Error('Viewer overlay labels need a 2D canvas context.');
    const font = '600 48px system-ui, sans-serif';
    context.font = font;
    const width = Math.max(Math.ceil(context.measureText(text).width) + 32, 64);
    canvas.width = width;
    canvas.height = 72;
    context = canvas.getContext('2d');
    context.font = font;
    context.textBaseline = 'middle';
    context.fillStyle = 'rgba(15, 23, 42, 0.82)';
    context.fillRect(0, 0, width, 72);
    context.globalAlpha = 0.9;
    context.strokeStyle = '#ffffff';
    context.lineWidth = 2;
    context.strokeRect(1, 1, width - 2, 70);
    context.globalAlpha = 1;
    context.fillStyle = '#ffffff';
    context.fillText(text, 16, 36);
    const texture = trackTexture(new THREE.CanvasTexture(canvas));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    const material = trackMaterial(new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    }));
    const sprite = new THREE.Sprite(material);
    sprite.position.copy(position);
    sprite.name = 'motion-value';
    bindMaterial(owner, material, 'motion_label_color', 'motion_label_opacity', emphasis);
    bindLook(owner, ['motion_labels', 'motion_label_scale', 'global_text_scale'], () => {
      const height = worldHeight * style.motion_label_scale * style.global_text_scale;
      sprite.scale.set(height * width / 72, height, 1);
      sprite.visible = style.motion_labels;
    });
    sprite.renderOrder = 30;
    parent.add(sprite);
    return sprite;
  }

  function formatPrescribedDisplacementLabel(item) {
    const value = item.unit === 'in' ? item.amount / 25.4 : item.amount;
    const rounded = Number(Math.abs(value).toPrecision(5));
    const sign = item.amount < 0 ? '−' : item.amount > 0 ? '+' : '';
    if (item.mode === 'angular') return sign + String(rounded) + '°';
    return sign + String(rounded) + ' ' + (item.unit || 'mm');
  }

  function selectedPrescribedFaceSamples(points, triangles, faces, faceSpans) {
    const selected = new Set(faces);
    const samples = [];
    for (const [faceId, spans] of faceSpans) {
      if (!selected.has(faceId)) continue;
      let areaWeight = 0;
      const centroid = [0, 0, 0];
      const normal = [0, 0, 0];
      const directions = new Map();
      for (const [start, end] of spans) {
        for (let index = start; index < end; index += 1) {
          const triangle = triangles[index];
          const a = points[triangle[0]], b = points[triangle[1]], c = points[triangle[2]];
          const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
          const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
          const nx = uy * vz - uz * vy;
          const ny = uz * vx - ux * vz;
          const nz = ux * vy - uy * vx;
          const weight = Math.hypot(nx, ny, nz);
          if (!(weight > 1e-12)) continue;
          // A complete cylindrical face has a zero average normal. Retain
          // representative surface points around it for local travel arrows.
          const azimuth = Math.round(Math.atan2(ny, nx) * 4 / Math.PI);
          const elevation = Math.round(nz / weight * 2);
          const key = (azimuth + 8) % 8 + 8 * elevation;
          if (weight > (directions.get(key)?.weight ?? 0)) {
            directions.set(key, {
              weight,
              centroid: new THREE.Vector3(...a).add(new THREE.Vector3(...b)).add(new THREE.Vector3(...c)).divideScalar(3),
              normal: new THREE.Vector3(nx, ny, nz).divideScalar(weight),
            });
          }
          areaWeight += weight;
          normal[0] += nx;
          normal[1] += ny;
          normal[2] += nz;
          for (let axis = 0; axis < 3; axis += 1)
            centroid[axis] += (a[axis] + b[axis] + c[axis]) / 3 * weight;
        }
      }
      if (!(areaWeight > 0)) continue;
      const faceNormal = new THREE.Vector3(
        normal[0] / areaWeight, normal[1] / areaWeight, normal[2] / areaWeight,
      );
      if (faceNormal.lengthSq() < 0.99) {
        samples.push(...directions.values());
        continue;
      }
      samples.push({
        centroid: new THREE.Vector3(
          centroid[0] / areaWeight, centroid[1] / areaWeight, centroid[2] / areaWeight,
        ),
        normal: faceNormal.normalize(),
      });
    }
    return samples;
  }

  function addOverlayRotationArc(parent, center, axis, radius, sign, diag, scale, width,
    headMaterial, headGeometry, trackGeometry) {
    const { u, v } = overlayAxisFrame(axis);
    const sweep = Math.PI * 1.5;
    const headLength = Math.min(Math.max(diag * 0.021, radius * 0.2) * scale, radius * 0.7);
    const arc = new THREE.Mesh(
      trackGeometry(new THREE.TorusGeometry(radius, headLength * 0.085, 8, 64, sweep - 0.55 * headLength / radius)),
      headMaterial,
    );
    // Orient the sweep in a right-handed frame for either sign.
    arc.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, v.multiplyScalar(sign), axis.clone().multiplyScalar(sign)));
    arc.position.copy(center);
    arc.renderOrder = 25;
    parent.add(arc);
    const end = center.clone().addScaledVector(v, -radius);
    const tangent = u;
    const head = new THREE.Mesh(headGeometry, headMaterial);
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent);
    head.scale.set(headLength * 0.9 * width, headLength, headLength * 0.9 * width);
    head.position.copy(end).addScaledVector(tangent, -headLength / 2);
    head.renderOrder = 25;
    parent.add(head);
    return end;
  }

  function buildPrescribedDisplacements(items, options) {
    const group = new THREE.Group();
    group.name = 'prescribed-displacements';
    const trackGeometry = (geometry) => (prescribedDisplacementResources.push(geometry), geometry);
    const trackMaterial = (material) => (prescribedDisplacementResources.push(material), material);
    const trackTexture = (texture) => (prescribedDisplacementResources.push(texture), texture);
    const shaftGeometry = trackGeometry(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0),
    ]));
    const headGeometry = trackGeometry(new THREE.ConeGeometry(0.5, 1, 12));
    const scale = style.motion_arrow_scale * style.global_arrow_scale;
    const width = style.motion_arrow_width * style.global_arrow_head_width;
    const paint = { transparent: true, depthTest: false, depthWrite: false };
    const focused = options.mode === 'setup' && items.some((item) => item.active || item.hovered);
    const motionMaterials = (emphasis) => {
      const line = trackMaterial(new THREE.LineBasicMaterial(paint));
      const head = trackMaterial(new THREE.MeshBasicMaterial(paint));
      for (const material of [line, head])
        bindMaterial(group, material, 'motion_arrow_color', 'motion_arrow_opacity', emphasis);
      return { line, head, emphasis };
    };
    const normal = motionMaterials(1);
    const dimmed = focused && items.length > 1 ? motionMaterials(0.55) : null;
    const centroidCache = new Map();
    const faceSampleCache = new Map();
    const centroidFor = (faces) => {
      const key = JSON.stringify(faces);
      if (!centroidCache.has(key)) {
        if (centroidCache.size >= 64) centroidCache.clear();
        centroidCache.set(key, selectedSurfaceCentroid(
          geometryState.points, geometryState.triangles, geometryState.faceIds, faces,
        ));
      }
      return centroidCache.get(key);
    };
    const samplesFor = (faces) => {
      const key = JSON.stringify(faces);
      if (!faceSampleCache.has(key)) {
        if (faceSampleCache.size >= 8) faceSampleCache.clear();
        faceSampleCache.set(key, selectedPrescribedFaceSamples(
          geometryState.points, geometryState.triangles, faces, indexedFaceSpans(),
        ));
      }
      return faceSampleCache.get(key);
    };
    const diag = geometryState.diag;
    for (const item of items) {
      const materials = dimmed && !item.active && !item.hovered ? dimmed : normal;
      const itemGroup = new THREE.Group();
      itemGroup.name = 'prescribed-displacement:' + (item.name ?? item.id);
      itemGroup.userData.prescribedDisplacementId = item.id;
      itemGroup.renderOrder = 40; // keep motion and its value above the selected face tint
      const sign = Math.sign(item.amount);
      let labelAnchor = null;
      if (!sign) {
        const sourceAnchor = centroidFor(item.faces);
        if (!sourceAnchor) continue;
        labelAnchor = modelRoot.localToWorld(new THREE.Vector3(...sourceAnchor));
      } else if (item.mode === 'linear') {
        const sourceAnchor = centroidFor(item.faces);
        if (!sourceAnchor) continue;
        const anchor = modelRoot.localToWorld(new THREE.Vector3(...sourceAnchor));
        const direction = new THREE.Vector3(...item.direction).normalize().multiplyScalar(sign);
        const length = diag * 0.14 * scale;
        addOverlayArrow(itemGroup, anchor, direction, length, materials.line, materials.head,
          shaftGeometry, headGeometry, width);
        labelAnchor = anchor.clone().addScaledVector(direction, length * 1.08)
          .add(new THREE.Vector3(0, 0, diag * 0.025));
      } else if (item.mode === 'face_normal') {
        const samples = samplesFor(item.faces);
        if (!samples.length) continue;
        const count = Math.min(samples.length, PRESCRIBED_FACE_ARROW_LIMIT);
        const tipSum = new THREE.Vector3();
        for (let index = 0; index < count; index += 1) {
          const sampleIndex = count === 1 ? 0 : Math.floor(index * (samples.length - 1) / (count - 1));
          const sample = samples[sampleIndex];
          const center = modelRoot.localToWorld(sample.centroid.clone());
          const normal = sample.normal.clone().transformDirection(modelRoot.matrixWorld)
            .normalize().multiplyScalar(sign);
          const length = diag * 0.075 * scale;
          addOverlayArrow(itemGroup, center, normal, length, materials.line, materials.head,
            shaftGeometry, headGeometry, width);
          tipSum.add(center).addScaledVector(normal, length);
        }
        labelAnchor = tipSum.divideScalar(count).add(new THREE.Vector3(0, 0, diag * 0.025));
      } else {
        const samples = samplesFor(item.faces);
        if (!samples.length) continue;
        const axis = new THREE.Vector3(...item.axis_direction).normalize();
        const origin = new THREE.Vector3(...item.axis_origin_mm);
        let axialSum = 0;
        for (const sample of samples) {
          const center = modelRoot.localToWorld(sample.centroid.clone());
          const relative = center.sub(origin);
          const axial = relative.dot(axis);
          axialSum += axial;
        }
        const meanAxial = axialSum / samples.length;
        // A cap's centroid is on the axis. Use the selected surface extent
        // for the ring, including on flat and annular end faces.
        const point = new THREE.Vector3();
        let radius = 0;
        const spans = indexedFaceSpans();
        for (const face of item.faces) {
          for (const [start, end] of spans.get(face) ?? []) {
            for (let i = start; i < end; i++) {
              for (const vertex of geometryState.triangles[i]) {
                point.fromArray(geometryState.points[vertex]).applyMatrix4(modelRoot.matrixWorld).sub(origin);
                radius = Math.max(radius, point.addScaledVector(axis, -point.dot(axis)).length());
              }
            }
          }
        }
        if (radius < diag * 1e-6) radius = diag * 0.15;
        const center = origin.clone().addScaledVector(axis, meanAxial);
        const axisHalf = Math.max(diag * 0.75, Math.abs(meanAxial) + radius + diag * 0.2);
        const axisEnd = addOverlayDashedAxis(group, itemGroup, origin.clone().addScaledVector(axis, -axisHalf),
          origin.clone().addScaledVector(axis, axisHalf), diag, trackGeometry, trackMaterial, materials.emphasis);
        const axisHeadLength = diag * 0.025 * scale;
        const axisHead = new THREE.Mesh(headGeometry, materials.head);
        axisHead.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
        axisHead.scale.set(axisHeadLength * 0.9 * width, axisHeadLength, axisHeadLength * 0.9 * width);
        axisHead.position.copy(axisEnd).addScaledVector(axis, -axisHeadLength / 2);
        axisHead.renderOrder = 25;
        itemGroup.add(axisHead);
        if (item.mode === 'radial') {
          const { u, v } = overlayAxisFrame(axis);
          const length = Math.min(Math.max(radius * 0.35, diag * 0.05), diag * 0.25) * scale;
          for (let index = 0; index < 8; index += 1) {
            const angle = index / 8 * Math.PI * 2;
            const radial = u.clone().multiplyScalar(Math.cos(angle))
              .addScaledVector(v, Math.sin(angle)).normalize();
            const start = center.clone().addScaledVector(radial, radius);
            addOverlayArrow(itemGroup, start, radial.multiplyScalar(sign), length,
              materials.line, materials.head, shaftGeometry, headGeometry, width);
          }
          labelAnchor = center.clone().addScaledVector(u, radius + length)
            .addScaledVector(axis, diag * 0.04);
        } else {
          const arcRadius = Math.min(Math.max(radius * 1.12, diag * 0.06), diag * 0.5);
          const arcEnd = addOverlayRotationArc(itemGroup, center, axis, arcRadius, sign, diag, scale, width,
            materials.head, headGeometry, trackGeometry);
          labelAnchor = arcEnd.addScaledVector(arcEnd.clone().sub(center).normalize(), diag * 0.085)
            .addScaledVector(axis, diag * 0.035);
        }
      }
      if (labelAnchor) {
        makeCompactOverlayLabel(group, itemGroup, formatPrescribedDisplacementLabel(item), labelAnchor,
          diag * 0.035, trackTexture, trackMaterial, materials.emphasis);
      }
      group.add(itemGroup);
    }
    scene.add(group); // study owned: caller axes/directions are never root-rotated
    prescribedDisplacementGroup = group;
    updatePrescribedDisplacementVisibility();
  }

  // Only move the retained section guide when scrubbing the cross section.
  function setBoreSection(distance) {
    const guide = interferenceFitGroup?.getObjectByName('bore-section');
    if (!guide) return;
    guide.userData.hasPosition = Number.isFinite(distance);
    const visible = guide.userData.hasPosition && style.bore_section;
    const y = guide.userData.hasPosition ? distance - guide.userData.midpoint : 0;
    if (guide.visible === visible && guide.position.y === y) return;
    guide.visible = visible;
    guide.position.y = y;
    invalidate();
  }

  function buildInterferenceFits(items, options) {
    const group = new THREE.Group();
    group.name = 'interference-fits';
    const trackGeometry = (geometry) => (interferenceFitResources.push(geometry), geometry);
    const trackMaterial = (material) => (interferenceFitResources.push(material), material);
    const shaftGeometry = trackGeometry(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0),
    ]));
    const headGeometry = trackGeometry(new THREE.ConeGeometry(0.5, 1, 12));
    const sleeveGeometry = trackGeometry(new THREE.CylinderGeometry(1, 1, 1,
      INTERFERENCE_FIT_RADIAL_SEGMENTS, 1, true));
    const ringGeometry = trackGeometry(new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: INTERFERENCE_FIT_RADIAL_SEGMENTS }, (_, index) => {
        const angle = index / INTERFERENCE_FIT_RADIAL_SEGMENTS * Math.PI * 2;
        return new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
      }),
    ));
    for (const item of items) {
      const axis = new THREE.Vector3(...item.axis_direction).normalize();
      const radius = item.bore_diameter_mm / 2;
      const length = item.engagement_end_mm - item.engagement_start_mm;
      const midpoint = (item.engagement_start_mm + item.engagement_end_mm) / 2;
      const emphasized = item.active || item.hovered;
      const fitGroup = new THREE.Group();
      fitGroup.name = 'interference-fit:' + (item.name ?? item.id);
      fitGroup.userData.interferenceFitId = item.id;
      fitGroup.position.copy(new THREE.Vector3(...item.axis_origin_mm)).addScaledVector(axis, midpoint);
      fitGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);

      const sleeve = new THREE.Mesh(
        sleeveGeometry,
        trackMaterial(new THREE.MeshBasicMaterial({
          transparent: true,
          side: THREE.DoubleSide,
          depthWrite: false,
          forceSinglePass: true,
        })),
      );
      sleeve.name = 'virtual-bore';
      bindMaterial(group, sleeve.material, 'virtual_bore_color', 'virtual_bore_opacity');
      sleeve.scale.set(radius, length, radius);
      sleeve.renderOrder = 20;
      fitGroup.add(sleeve);

      const ringMaterial = trackMaterial(new THREE.LineBasicMaterial({
        transparent: true, depthTest: false, depthWrite: false,
      }));
      bindMaterial(group, ringMaterial, 'virtual_bore_rim_color', 'virtual_bore_rim_opacity');
      for (const y of [-length / 2, length / 2]) {
        const ring = new THREE.LineLoop(ringGeometry, ringMaterial);
        ring.scale.set(radius, 1, radius);
        ring.position.y = y;
        ring.renderOrder = 23;
        fitGroup.add(ring);
      }

      if (emphasized && options.mode === 'setup') {
        const guide = new THREE.LineLoop(ringGeometry, trackMaterial(new THREE.LineBasicMaterial({
          transparent: true, depthTest: false, depthWrite: false,
        })));
        guide.name = 'bore-section';
        guide.userData.midpoint = midpoint;
        guide.scale.set(radius * 1.05, 1, radius * 1.05);
        bindMaterial(group, guide.material, 'bore_section_color', 'bore_section_opacity');
        bindLook(group, ['bore_section'], () => {
          guide.visible = style.bore_section && Boolean(guide.userData.hasPosition);
        });
        guide.renderOrder = 24;
        fitGroup.add(guide);
        // Annular lips reveal a sub-surface bore while keeping the true inner radius.
        const lip = trackGeometry(new THREE.RingGeometry(radius, radius * 1.055, INTERFERENCE_FIT_RADIAL_SEGMENTS));
        const lipMaterial = trackMaterial(new THREE.MeshBasicMaterial({
          transparent: true, side: THREE.DoubleSide, depthWrite: false, depthTest: false,
        }));
        bindMaterial(group, lipMaterial, 'virtual_bore_rim_color', 'virtual_bore_rim_opacity', 0.52);
        for (const y of [-length / 2, length / 2]) {
          const rim = new THREE.Mesh(lip, lipMaterial);
          rim.rotation.x = Math.PI / 2;
          rim.position.y = y;
          rim.renderOrder = 22;
          fitGroup.add(rim);
        }
      }
      const extension = Math.max(length * 0.1, radius * 0.32);
      const axisLine = new THREE.Line(
        trackGeometry(new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, -length / 2 - extension, 0),
          new THREE.Vector3(0, length / 2 + extension, 0),
        ])),
        trackMaterial(new THREE.LineDashedMaterial({
          transparent: true,
          dashSize: Math.max(length * 0.035, radius * 0.18),
          gapSize: Math.max(length * 0.02, radius * 0.1),
          depthTest: false,
          depthWrite: false,
        })),
      );
      bindMaterial(group, axisLine.material, 'virtual_bore_rim_color', 'virtual_bore_rim_opacity', 0.7);
      axisLine.computeLineDistances();
      axisLine.renderOrder = 23;
      fitGroup.add(axisLine);

      const insertionSign = new THREE.Vector3(...item.insertion_direction).dot(axis) < 0 ? -1 : 1;
      const arrowLength = Math.min(length * 0.65, Math.max(radius, length * 0.24));
      const arrowStyle = { transparent: true, depthTest: false, depthWrite: false };
      const arrowLineMaterial = trackMaterial(new THREE.LineBasicMaterial(arrowStyle));
      const arrowHeadMaterial = trackMaterial(new THREE.MeshBasicMaterial(arrowStyle));
      bindMaterial(group, arrowLineMaterial, 'insertion_arrow_color', 'insertion_arrow_opacity');
      bindMaterial(group, arrowHeadMaterial, 'insertion_arrow_color', 'insertion_arrow_opacity');
      const arrow = addOverlayArrow(fitGroup,
        new THREE.Vector3(),
        new THREE.Vector3(0, insertionSign, 0), arrowLength,
        arrowLineMaterial, arrowHeadMaterial, shaftGeometry, headGeometry);
      arrow.name = 'bore-insertion-arrow';
      bindLook(group, ['insertion_arrow', 'insertion_arrow_scale', 'insertion_arrow_width',
        'global_arrow_scale', 'global_arrow_head_width'], () => {
        const scale = style.insertion_arrow_scale * style.global_arrow_scale;
        const width = scale * style.insertion_arrow_width * style.global_arrow_head_width;
        arrow.visible = style.insertion_arrow;
        arrow.position.y = -insertionSign * arrowLength * scale / 2;
        arrow.scale.set(width, scale, width);
      });
      group.add(fitGroup);
    }
    scene.add(group); // exact study-space sleeve placement; never under modelRoot
    interferenceFitGroup = group;
    updateInterferenceFitVisibility();
  }

  // --- geometry lifetime ------------------------------------------------
  function releaseGeometry() {
    releaseGeneratedBodies();
    if (pointOverlay) setPointOverlay([]);
    setPointHighlight(null);
    if (tetrahedronHighlight) setTetrahedronHighlight(null);
    setConnectionOverlay(null);
    setResultHover(null);
    setSetupFaceHover(null);
    setSetupEdgeHover(null);
    clearResultFocus(false);
    disposeSectionGuide();
    clearWorkshopPlanes();
    clearWorkshopOverlay();
    // Wall GPU resources go with the payload; the retained wall records stay
    // valid study supports and re-project against the next displayed bounds
    // (clearGeometry() and dispose() drop the records themselves).
    disposeRigidWalls();
    // Motion glyph anchors depend on the retained surface, so their GPU work
    // follows the same payload lifetime while their normalized records remain.
    disposePrescribedDisplacements();
    if (edgeLines) {
      modelRoot.remove(edgeLines);
      edgeLines.geometry.dispose();
      edgeLines = null;
    }
    if (setupEdgeLines) {
      modelRoot.remove(setupEdgeLines);
      setupEdgeLines.geometry.dispose();
      setupEdgeLines = null;
    }
    if (wireframeMesh) {
      modelRoot.remove(wireframeMesh);
      wireframeMesh = null; // shares surfaceGeometry, disposed below
    }
    if (surfaceMesh) {
      modelRoot.remove(surfaceMesh);
      surfaceMesh = null;
    }
    if (surfaceGeometry) {
      surfaceGeometry.dispose();
      surfaceGeometry = null;
    }
    disposeGrid();
    disposeLayerGuides();
    disposeOffsetGuide(); // stale arm/bore guides must not survive a payload change
    disposeForceGuides();
    forceGuideCentroids.clear();
    tailFaceCache = null;
    disposeReferenceGuide(); // stale rays/planes/marker must not survive a payload change
    disposeReferenceElements(); // stale CAD edge chains must not survive a payload change
    disposeReferenceVectors(); // stale vectors/labels/highlights must not survive either
    clearMarkerMeshes();
    clearResultProbeMeshes({ syncMarkers: false });
    clearStudyAnnotationMeshes({ syncMarkers: false });
    cancelAnnotationEdgePick();
    resultProbeMarkerLayer.clear();
    resultProbeLeaders.clear();
    clearUndeformedRayMesh();
    resultProbeItems = [];
    studyAnnotationItems = [];
    faceDisplacementCache.clear();
    positionAttribute = null;
    colorAttribute = null;
    nodeIndex = null;
    resultFieldSpatialIndex = null;
    geometryState = null;
    partColor = null;
    faceColorsByMaterial.clear();
    useFinishTexture(false);
    displacement = null; // old point-indexed vectors cannot deform a replacement payload
    fieldState = null; // old field values likewise cannot color a replacement payload
    // The applied orientation is draft state of the previous payload: drop it
    // (identity root) so result geometry can never be rotated twice, and
    // re-apply setModelOrientation after every setGeometry swap.
    orientation = null;
    orientationSignature = null;
    modelRoot.matrix.identity();
    modelRoot.matrixWorldNeedsUpdate = true;
    fitted = false;
  }

  function applyDeformation() {
    if (!surfaceGeometry) return;
    deformedPositions(
      positionAttribute.array,
      geometryState.points,
      nodeIndex,
      displacement,
      exaggeration,
    );
    positionAttribute.needsUpdate = true;
    surfaceGeometry.computeVertexNormals();
    surfaceGeometry.computeBoundingSphere(); // conservative draw bounds
    updateResultProbeDeformation();
    updateStudyAnnotationDeformation();
    updateSweepIsolationGeometry();
    if (resultFocus) updateFocusBounds();
  }

  function disposeSharedGeometry(geometry) {
    // Keep GPU buffers owned by the complete exterior when disposing an index view.
    for (const name of Object.keys(geometry.attributes)) geometry.deleteAttribute(name);
    geometry.dispose();
  }

  function applyFocusOutlines() {
    if (!edgeLines || resultFocus.outlines) return;
    const source = edgeLines.geometry;
    const edges = source.index.array;
    const pairs = [];
    for (let i = 0; i < edges.length; i += 2) {
      if (resultFocus.faces.has(geometryState.faceIds[Math.floor(edges[i] / 3)]))
        pairs.push(edges[i], edges[i + 1]);
    }
    const focused = new THREE.BufferGeometry();
    focused.setAttribute('position', positionAttribute);
    copySourceBounds(focused, surfaceGeometry);
    focused.setIndex(new THREE.BufferAttribute(Uint32Array.from(pairs), 1));
    resultFocus.outlines = { source, focused };
    edgeLines.geometry = focused;
  }

  function updateFocusBounds(bounds = null) {
    if (!bounds) {
      bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      const positions = positionAttribute.array;
      for (const corner of resultFocus.geometry.index.array) {
        for (let axis = 0; axis < 3; axis++) {
          const value = positions[3 * corner + axis];
          if (value < bounds[axis]) bounds[axis] = value;
          if (value > bounds[axis + 3]) bounds[axis + 3] = value;
        }
      }
    }
    geometryState.displayBounds = bounds;
    geometryState.center.set(...bounds.slice(0, 3).map((low, index) => (low + bounds[index + 3]) / 2));
    geometryState.diag = Math.max(0.001, Math.hypot(...bounds.slice(0, 3).map((low, index) => bounds[index + 3] - low)));
    if (resultFocus) resultFocus.geometry.boundingSphere = new THREE.Sphere(geometryState.center.clone(), geometryState.diag / 2);
    rebuildGrid();
    syncRigidWalls(); // retained walls re-frame to the new displayed AABB
    syncPrescribedDisplacements(); // keep bounded glyph sizes aligned with the focused viewport
  }

  function clearResultFocus(restoreCamera) {
    if (resultFocus) {
      if (restoreCamera && resultFocus.range) paintColors(resultFocus.triangles);
      surfaceMesh.geometry = surfaceGeometry;
      if (wireframeMesh) wireframeMesh.geometry = surfaceGeometry;
      if (resultFocus.outlines) {
        edgeLines.geometry = resultFocus.outlines.source;
        disposeSharedGeometry(resultFocus.outlines.focused);
      }
      disposeSharedGeometry(resultFocus.geometry);
      resultFocus = null;
      updateLayerVisibility();
    }
    if (!overviewCamera || !restoreCamera) {
      if (!restoreCamera) overviewCamera = null;
      return;
    }
    const saved = overviewCamera;
    overviewCamera = null;
    updateFocusBounds(saved.bounds);
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = damping;
    extent = saved.extent;
    camera.position.copy(saved.position);
    camera.up.copy(saved.up);
    camera.quaternion.copy(saved.quaternion);
    camera.zoom = saved.zoom;
    controls.target.copy(saved.target);
    resize();
    invalidate();
  }

  function indexedFaceSpans() {
    // Index contiguous runs once so later selections only visit their own triangles.
    if (!geometryState.faceSpans) {
      const spans = new Map();
      const ids = geometryState.faceIds;
      for (let start = 0, end; start < ids.length; start = end) {
        end = start + 1;
        while (end < ids.length && ids[end] === ids[start]) end++;
        if (!spans.has(ids[start])) spans.set(ids[start], []);
        spans.get(ids[start]).push([start, end]);
      }
      geometryState.faceSpans = spans;
    }
    return geometryState.faceSpans;
  }

  function faceSpans(faceIds) {
    const spansByFace = indexedFaceSpans();
    const spans = [];
    // `faceIds` is ArrayLike: avoid flatMap's array-only contract and its
    // intermediate arrays. The per-face ranges are built once per geometryState.
    for (let index = 0; index < faceIds.length; index += 1) {
      const ranges = spansByFace.get(faceIds[index]);
      if (!ranges) continue;
      for (const range of ranges) spans.push(range);
    }
    return spans.sort((a, b) => a[0] - b[0]);
  }

  function sameFaceIdArray(value, retained) {
    if (value == null) return retained.length === 0;
    if (value.length !== retained.length) return false;
    for (let index = 0; index < retained.length; index += 1) {
      const next = value[index];
      const previous = retained[index];
      if (next !== previous && !(Number.isNaN(next) && Number.isNaN(previous))) return false;
    }
    return true;
  }

  function sameOverlayValue(next, previous) {
    return next === previous || (Number.isNaN(next) && Number.isNaN(previous));
  }

  function connectionPatchMatches(patch, retained) {
    if (patch == null || retained == null) return patch == null && retained == null;
    return sameFaceIdArray(patch.faceIds, retained.faceIds) &&
      sameOverlayValue(patch.pairKey ?? null, retained.pairKey) &&
      sameOverlayValue(patch.color ?? '#33e5ed', retained.color) &&
      sameOverlayValue(patch.value ?? null, retained.value) &&
      (Number.isFinite(patch.opacityFront) ? patch.opacityFront : 0.85) === retained.opacityFront &&
      (Number.isFinite(patch.opacityBack) ? patch.opacityBack : 0.28) === retained.opacityBack &&
      Boolean(patch.emphasized) === retained.emphasized;
  }

  function connectionPrimaryOutlinesMatches(outlines, retained) {
    if (outlines == null || retained == null) return outlines == null && retained == null;
    return sameFaceIdArray(outlines.faceIds, retained.faceIds) &&
      sameOverlayValue(outlines.color ?? '#f8fafc', retained.color);
  }

  // Exact content comparison against an immutable snapshot. Unlike a JSON
  // signature this neither serializes large ghost lists nor aliases caller
  // arrays, so in-place ArrayLike edits still invalidate the overlay.
  function connectionOverlayMatches(overlay, retained) {
    if (overlay == null || retained == null) return overlay == null && retained == null;
    const patches = Array.isArray(overlay.patches) ? overlay.patches : [];
    if (patches.length !== retained.patches.length) return false;
    for (let index = 0; index < patches.length; index += 1) {
      if (!connectionPatchMatches(patches[index], retained.patches[index])) return false;
    }
    const primaryOutlines = overlay.primaryOutlines ?? null;
    if (!connectionPrimaryOutlinesMatches(primaryOutlines, retained.primaryOutlines)) return false;
    const ghostFaceIds = Array.isArray(overlay.ghostFaceIds) ? overlay.ghostFaceIds : [];
    const hiddenFaceIds = overlay.hiddenFaceIds?.length ? overlay.hiddenFaceIds : [];
    return sameFaceIdArray(ghostFaceIds, retained.ghostFaceIds) &&
      sameFaceIdArray(hiddenFaceIds, retained.hiddenFaceIds) &&
      sameOverlayValue(overlay.mode ?? null, retained.mode) &&
      (overlay.selectable === true) === retained.selectable &&
      (Number.isFinite(overlay.ghostOpacity) ? overlay.ghostOpacity : 0.15) === retained.ghostOpacity &&
      (Number.isFinite(overlay.ghostDesaturate) ? overlay.ghostDesaturate : 0) === retained.ghostDesaturate &&
      (overlay.useAppearanceGhost === true) === retained.useAppearanceGhost;
  }

  function snapshotConnectionPatch(patch) {
    if (patch == null) return null;
    return {
      faceIds: patch.faceIds?.length ? Array.from(patch.faceIds) : [],
      pairKey: patch.pairKey ?? null,
      color: patch.color ?? '#33e5ed',
      value: patch.value ?? null,
      opacityFront: Number.isFinite(patch.opacityFront) ? patch.opacityFront : 0.85,
      opacityBack: Number.isFinite(patch.opacityBack) ? patch.opacityBack : 0.28,
      emphasized: Boolean(patch.emphasized),
    };
  }

  function snapshotConnectionOverlay(overlay, retained) {
    const patches = Array.isArray(overlay.patches) ? overlay.patches : [];
    const previousPatches = retained?.patches ?? [];
    const ghostFaceIds = Array.isArray(overlay.ghostFaceIds) ? overlay.ghostFaceIds : [];
    const hiddenFaceIds = overlay.hiddenFaceIds?.length ? overlay.hiddenFaceIds : [];
    const primaryOutlines = overlay.primaryOutlines ?? null;
    return {
      patches: patches.map((patch, index) => connectionPatchMatches(patch, previousPatches[index])
        ? previousPatches[index]
        : snapshotConnectionPatch(patch)),
      primaryOutlines: primaryOutlines == null
        ? null
        : retained?.primaryOutlines && connectionPrimaryOutlinesMatches(primaryOutlines, retained.primaryOutlines)
          ? retained.primaryOutlines
          : {
            faceIds: primaryOutlines.faceIds?.length ? Array.from(primaryOutlines.faceIds) : [],
            color: primaryOutlines.color ?? '#f8fafc',
          },
      // Reuse unchanged immutable lists (and therefore their identity can key
      // partition reuse) while still comparing every caller-owned element.
      ghostFaceIds: retained && sameFaceIdArray(ghostFaceIds, retained.ghostFaceIds)
        ? retained.ghostFaceIds
        : Array.from(ghostFaceIds),
      hiddenFaceIds: retained && sameFaceIdArray(hiddenFaceIds, retained.hiddenFaceIds)
        ? retained.hiddenFaceIds
        : Array.from(hiddenFaceIds),
      mode: overlay.mode ?? null,
      selectable: overlay.selectable === true,
      ghostOpacity: Number.isFinite(overlay.ghostOpacity) ? overlay.ghostOpacity : 0.15,
      ghostDesaturate: Number.isFinite(overlay.ghostDesaturate) ? overlay.ghostDesaturate : 0,
      useAppearanceGhost: overlay.useAppearanceGhost === true,
    };
  }

  function copySourceBounds(target, source = surfaceGeometry) {
    if (!source) return target;
    if (!source.boundingSphere) source.computeBoundingSphere();
    if (source.boundingSphere) target.boundingSphere = source.boundingSphere.clone();
    if (source.boundingBox) target.boundingBox = source.boundingBox.clone();
    return target;
  }

  function connectionIndexGeometry(index) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', positionAttribute);
    geometry.setIndex(index);
    return copySourceBounds(geometry, surfaceGeometry);
  }

  function disposeConnectionOverlayChild(child) {
    if (child.geometry) disposeSharedGeometry(child.geometry);
    // Cached materials hold their compiled program across hover replacements.
    // The bounded overlay-owned cache releases them when the overlay clears.
    if (child.material && !child.material.userData.connectionOverlayCached) child.material.dispose();
  }

  const connectionOverlayMaterials = new Map();
  const CONNECTION_OVERLAY_MATERIAL_LIMIT = 128;
  function retainConnectionOverlayMaterial(key, create) {
    const cached = connectionOverlayMaterials.get(key);
    if (cached) return cached;
    const material = create();
    // Bound rare caller-defined color/opacity combinations. Once full, new
    // combinations use ordinary disposable materials rather than growing the
    // cache or evicting a program still referenced by a live overlay mesh.
    if (connectionOverlayMaterials.size < CONNECTION_OVERLAY_MATERIAL_LIMIT) {
      material.userData.connectionOverlayCached = true;
      connectionOverlayMaterials.set(key, material);
    }
    return material;
  }

  function disposeConnectionOverlayMaterials() {
    for (const material of connectionOverlayMaterials.values()) material.dispose();
    connectionOverlayMaterials.clear();
  }

  function clearConnectionOverlayChildren(group) {
    if (!group) return;
    for (const child of group.children) disposeConnectionOverlayChild(child);
    group.clear();
  }

  /** Plain overlay data for the viewport legend and capture composition. */
  function overlayLegend(prefs = { ...style, ...appearance }, overlayHidden = null) {
    if (generatedFocus) return [];
    if (!geometryState || !prefs.result_legend) return [];
    const arrowColors = new Set();
    for (const arrows of legendArrows.values()) {
      for (const { colorKey, arrow } of arrows) {
        const face = arrow.userData.faceId;
        if (!resultFocus || face == null || resultFocus.faces.has(face)) arrowColors.add(colorKey);
      }
    }
    const markerColors = new Set(markers.map((marker) => marker?.appearanceKey).filter(Boolean));
    const hasRigidWalls = Boolean(rigidWallSpec?.options.visible && rigidWallSpec.walls.length > 0);
    const hasRigidWallContact = hasRigidWalls && rigidWallSpec.options.mode === 'results' &&
      rigidWallSpec.walls.some((w) => w.engaged === true && Boolean(w.center_of_pressure_mm));
    const hasRigidWallReaction = hasRigidWalls && rigidWallSpec.options.mode === 'results' &&
      rigidWallSpec.walls.some(
        (w) => w.engaged === true && Boolean(w.center_of_pressure_mm) &&
          Array.isArray(w.reaction_force_n) && Math.hypot(...w.reaction_force_n) > 1e-9,
      );
    const entries = [];
    for (const { key, legend } of OVERLAY_LEGEND_STYLES) {
      const { label, symbol, kind, role, marker, visibility, parents, amount } = legend;
      const available = Boolean(prefs[visibility] ?? style[visibility] ?? appearance[visibility]);
      // Control panel toggles decide availability in Results/Compare (unchecked
      // items are omitted). Clicking a legend row toggles quick visibility via
      // overlayHidden while keeping the row dimmed so it can be restored.
      if (fieldState && (!available || visibility === 'setup_load_arrow' || visibility === 'point_restraint_marker')) continue;
      const visible = available && !((fieldState || kind === 'motion') && overlayHidden?.has(visibility));
      const amountActive = key === 'rigid_wall_plane_color'
        ? Boolean(prefs[amount] || prefs.rigid_wall_border_opacity)
        : Boolean(prefs[amount]);
      if (!parents.every((parent) => prefs[parent]) || !amountActive) continue;
      if (kind === 'motion') {
        const spec = visibility === 'prescribed_displacements' ? prescribedDisplacementSpec : interferenceFitSpec;
        if (!spec?.options.visible || !studyOverlayPartVisible() || parents.some((parent) => overlayHidden?.has(parent))) continue;
        // On the ledger a click changes the switch itself. Keep the arrow row
        // available to restore it while its bore is still shown.
        const keepDimmed = visibility === 'insertion_arrow' && spec.options.mode === 'setup';
        if (!available && !keepDimmed) continue;
      } else if (kind === 'offset') {
        if (!offsetLegendKinds.has(visibility)) continue;
      } else if (kind === 'rigid_wall') {
        if (!hasRigidWalls) continue;
      } else if (kind === 'rigid_wall_result') {
        if (visibility === 'rigid_wall_contact_marker' && !hasRigidWallContact) continue;
        if (visibility === 'rigid_wall_reaction_arrow' && !hasRigidWallReaction) continue;
      } else if (role) {
        if (fieldState || !selections[role]?.size) continue;
        const faces = indexedFaceSpans();
        let present = false;
        for (const face of selections[role]) {
          if (faces.has(face) && (!resultFocus || resultFocus.faces.has(face))) {
            present = true;
            break;
          }
        }
        if (!present) continue;
      } else if (marker) {
        if (!markerColors.has(key)) continue;
      } else if (!arrowColors.has(key)) continue;
      entries.push({ label, symbol, key: visibility, color: prefs[key], visible });
    }
    return entries;
  }

  function cornerIndices(spans, count) {
    const corners = new Uint32Array(count * 3);
    let index = 0;
    for (const [start, end] of spans) {
      for (let corner = start * 3; corner < end * 3; corner++) corners[index++] = corner;
    }
    return corners;
  }

  function clearConnectionOverlay({ retainMaterials = false } = {}) {
    if (!connectionOverlay) return;
    if (connectionOverlay.group) {
      modelRoot.remove(connectionOverlay.group);
      clearConnectionOverlayChildren(connectionOverlay.group);
    }
    if (!retainMaterials) disposeConnectionOverlayMaterials();
    if (connectionOverlay.ghostMesh) {
      modelRoot.remove(connectionOverlay.ghostMesh);
      disposeSharedGeometry(connectionOverlay.ghostMesh.geometry);
      connectionOverlay.ghostMesh.material.dispose();
    }
    if (connectionOverlay.solidGeometry) {
      const restoreGeometry = connectionOverlay.sourceGeometry;
      if (restoreGeometry && surfaceMesh) {
        surfaceMesh.geometry = restoreGeometry;
        if (wireframeMesh) wireframeMesh.geometry = restoreGeometry;
        if (connectionOverlay.hideEmptySolid) {
          surfaceMesh.visible = appearance.model && resultPartVisible && !generatedFocus && !sweepIsolation;
        }
      }
      disposeSharedGeometry(connectionOverlay.solidGeometry);
    }
    connectionOverlay = null;
    connectionHighlight = null;
    if (edgeLines) edgeLines.renderOrder = 1;
    invalidate();
  }

  /**
   * Apply one connection display overlay (see ConnectionOverlay). Condition
   * patches (pairKey) batch per quantized color into at most two meshes, each
   * carrying a per-triangle pairKeys/pairValues mapping for O(1) left-click
   * picking through `onConnectionPick`; identical descriptors are content
   * no-ops. Null clears the overlay and restores the visible focused or full
   * surface. Patch, outline, and ghost views share the retained surface
   * attributes: no geometry or field buffer is ever rebuilt here.
   */
  function syncConnectionOverlayStyle() {
    if (!connectionOverlay) return;
    const showPart = resultPartVisible && !generatedFocus && !sweepIsolation;
    const surfaceVisible = Boolean(surfaceMesh) && appearance.model && showPart &&
      (!connectionOverlay.hideEmptySolid || connectionOverlay.solidTriangles.length > 0);
    // A hidden-face filter may remove every solid triangle. Keep the stale
    // source surface hidden while allowing a separately retained ghost view
    // to remain visible and pickable.
    if (connectionOverlay.solidGeometry && surfaceMesh) surfaceMesh.visible = surfaceVisible;
    if (connectionOverlay.ghostMesh) {
      const baseOpacity = connectionOverlay.useAppearanceGhost && Number.isFinite(style.connection_overlay_ghost_opacity)
        ? style.connection_overlay_ghost_opacity
        : connectionOverlay.ghostOpacity;
      const opacity = Math.max(0, Math.min(baseOpacity, style.model_opacity));
      const desaturate = connectionOverlay.useAppearanceGhost && Number.isFinite(style.connection_overlay_ghost_desaturate)
        ? style.connection_overlay_ghost_desaturate
        : connectionOverlay.ghostDesaturate;
      connectionOverlay.ghostMesh.material.opacity = opacity;
      if (connectionOverlay.ghostMesh.material.userData?.desaturateUniform) {
        connectionOverlay.ghostMesh.material.userData.desaturateUniform.value = Math.max(0, Math.min(1, desaturate));
      }
      connectionOverlay.ghostMesh.visible = surfaceVisible && opacity > 0;
    }
    if (connectionOverlay.useAppearanceGhost && connectionOverlay.group) {
      const frontOpacity = Number.isFinite(style.connection_overlay_patch_opacity)
        ? Math.max(0, Math.min(1, style.connection_overlay_patch_opacity))
        : 0.85;
      const xrayOpacity = Number.isFinite(style.connection_overlay_xray_opacity)
        ? Math.max(0, Math.min(1, style.connection_overlay_xray_opacity))
        : 0.28;
      const outlineOpacity = Number.isFinite(style.connection_overlay_outline_opacity)
        ? Math.max(0, Math.min(1, style.connection_overlay_outline_opacity))
        : 1;
      for (const child of connectionOverlay.group.children) {
        if (child.name === 'connection-patch-front-batch') {
          child.material.opacity = frontOpacity;
          child.visible = frontOpacity > 0;
        } else if (child.name === 'connection-patch-xray-batch') {
          child.material.opacity = xrayOpacity;
          child.visible = xrayOpacity > 0;
        } else if (child.name === 'connection-primary-outline') {
          if (typeof style.connection_overlay_outline_color === 'string') {
            child.material.color.set(style.connection_overlay_outline_color);
          }
          child.material.opacity = outlineOpacity;
          child.visible = outlineOpacity > 0;
        }
      }
    }
  }

  function setConnectionOverlay(overlay) {
    if (!geometryState || overlay == null) {
      clearConnectionOverlay();
      return;
    }
    if (connectionOverlay?.geometryState === geometryState &&
        connectionOverlayMatches(overlay, connectionOverlay.descriptor)) return;

    // Snapshot only changed content. Unchanged face lists retain identity, which
    // makes the subsequent solid/ghost partition-reuse check both fast and exact.
    const descriptor = snapshotConnectionOverlay(overlay, connectionOverlay?.descriptor);
    const patches = descriptor.patches;
    const primaryOutlines = descriptor.primaryOutlines;
    const ghostFaceIds = descriptor.ghostFaceIds;
    const hiddenFaceIds = descriptor.hiddenFaceIds;
    const ghostOpacity = descriptor.ghostOpacity;
    const ghostDesaturate = descriptor.ghostDesaturate;
    const useAppearanceGhost = descriptor.useAppearanceGhost;
    const selectable = descriptor.selectable;
    const pickMeshes = []; // condition batch meshes (userData.pairKeys), nearest-hit pick candidates
    if (!patches.length && !primaryOutlines?.faceIds?.length && !ghostFaceIds.length && !hiddenFaceIds.length) {
      clearConnectionOverlay();
      return;
    }

    const visibleGeometry = resultFocus?.geometry ?? surfaceGeometry;
    const retained = connectionOverlay &&
      connectionOverlay.geometryState === geometryState &&
      connectionOverlay.partitionGeometry === visibleGeometry &&
      connectionOverlay.descriptor.ghostFaceIds === ghostFaceIds &&
      connectionOverlay.descriptor.hiddenFaceIds === hiddenFaceIds
      ? connectionOverlay
      : null;
    const previous = retained;
    const previousChildren = previous ? previous.group.children.slice() : [];
    const reusedChildren = new Set();
    if (previous) {
      for (let index = 0; index < patches.length; index += 1) {
        const resource = previous.patchResources?.[index];
        if (patches[index] === previous.descriptor.patches[index] && resource) {
          for (const mesh of resource.meshes) reusedChildren.add(mesh);
        }
      }
      if (primaryOutlines === previous.descriptor.primaryOutlines && previous.outlineResource) {
        reusedChildren.add(previous.outlineResource);
      }
      // Release replaced geometry before allocating successors. Cached
      // materials stay alive so Three.js retains their compiled programs.
      for (const child of previousChildren) {
        if (!reusedChildren.has(child)) disposeConnectionOverlayChild(child);
      }
      previous.group.clear();
    } else {
      // An overlay-to-overlay partition change (for example peek ghosts) is
      // still the same display interaction; keep the bounded material/program
      // cache alive until the overlay actually clears.
      clearConnectionOverlay({ retainMaterials: true });
    }
    connectionHighlight = null;

    const group = previous?.group ?? new THREE.Group();
    group.name = 'connection-overlay';
    const materialMode = useAppearanceGhost ? 'appearance' : 'fixed';
    // Condition patches (pairKey) batch by quantized color: at most one front
    // and one x-ray mesh per distinct color instead of one mesh pair per pair.
    // Each batch mesh carries a per-triangle pair-key mapping (userData.pairKeys
    // aligned with the raycast hit.faceIndex) so a click resolves its pair in
    // O(1). The fixed two-pass look (front 0.85, x-ray 0.28) keeps that mesh
    // bound exact; per-patch opacity control stays in the legacy shape below.
    const batchByColor = new Map(); // quantized hex -> { indexChunks, cornerCount, pairKeys, pairValues }
    const patchResources = [];
    for (let patchIndex = 0; patchIndex < patches.length; patchIndex += 1) {
      const patch = patches[patchIndex];
      patchResources[patchIndex] = null;
      const previousResource = previous?.patchResources[patchIndex];
      if (previous && patch === previous.descriptor.patches[patchIndex] && previousResource) {
        for (const mesh of previousResource.meshes) group.add(mesh);
        patchResources[patchIndex] = previousResource;
        continue;
      }
      if (!patch?.faceIds?.length) continue;
      const spans = faceSpans(patch.faceIds);
      const count = spans.reduce((sum, [start, end]) => sum + end - start, 0);
      if (!count) continue;
      const pairKey = patch.pairKey ?? null;

      if (pairKey != null) {
        const hex = new THREE.Color(patch.color ?? '#33e5ed').getHexString();
        let batch = batchByColor.get(hex);
        if (!batch) {
          batch = { indexChunks: [], cornerCount: 0, pairKeys: [], pairValues: [] };
          batchByColor.set(hex, batch);
        }
        const corners = cornerIndices(spans, count);
        batch.indexChunks.push(corners);
        batch.cornerCount += corners.length;
        for (let triangle = 0; triangle < count; triangle++) {
          batch.pairKeys.push(pairKey);
          batch.pairValues.push(patch.value ?? null);
        }
        continue;
      }

      const color = patch.color ?? '#33e5ed';
      const opacityFront = patch.opacityFront;
      const opacityBack = patch.opacityBack;
      const emphasized = patch.emphasized;
      if (opacityFront <= 0 && opacityBack <= 0) continue;

      const meshes = [];
      // Both passes use the same triangle order and index buffer. Previously
      // this allocated and filled a second full corner array for every patch.
      const index = new THREE.BufferAttribute(cornerIndices(spans, count), 1);
      if (opacityBack > 0) {
        const materialKey = `${materialMode}:connection-patch-xray:${color}:${opacityBack}`;
        const backMat = retainConnectionOverlayMaterial(materialKey, () => new THREE.MeshBasicMaterial({
          color,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: opacityBack,
          depthTest: false,
          depthWrite: false,
          forceSinglePass: true,
        }));
        const backMesh = new THREE.Mesh(connectionIndexGeometry(index), backMat);
        backMesh.name = 'connection-patch-xray';
        backMesh.frustumCulled = false;
        backMesh.renderOrder = emphasized ? 32 : 30;
        group.add(backMesh);
        meshes.push(backMesh);
      }

      if (opacityFront > 0) {
        const materialKey = `${materialMode}:connection-patch-front:${color}:${opacityFront}`;
        const frontMat = retainConnectionOverlayMaterial(materialKey, () => new THREE.MeshBasicMaterial({
          color,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: opacityFront,
          depthTest: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
          forceSinglePass: true,
        }));
        const frontMesh = new THREE.Mesh(connectionIndexGeometry(index), frontMat);
        frontMesh.name = 'connection-patch-front';
        frontMesh.frustumCulled = false;
        frontMesh.renderOrder = emphasized ? 34 : 31;
        group.add(frontMesh);
        meshes.push(frontMesh);
      }
      patchResources[patchIndex] = { meshes };
    }

    // Condition batches: at most one x-ray and one front mesh per quantized
    // color. Both passes share the retained position attribute and the exact
    // same triangle order, so pairKeys/pairValues align with hit.faceIndex on
    // either mesh. Disposal detaches the shared attribute first.
    for (const [hex, batch] of batchByColor) {
      if (!batch.pairKeys.length) continue;
      const color = '#' + hex;
      const corners = new Uint32Array(batch.cornerCount);
      let cornerOffset = 0;
      for (const chunk of batch.indexChunks) {
        corners.set(chunk, cornerOffset);
        cornerOffset += chunk.length;
      }
      batch.indexChunks.length = 0;
      const index = new THREE.BufferAttribute(corners, 1);
      const batchGeometry = () => connectionIndexGeometry(index);
      const xrayMaterialKey = `${materialMode}:connection-patch-xray-batch:${hex}`;
      const xrayMat = retainConnectionOverlayMaterial(xrayMaterialKey, () => new THREE.MeshBasicMaterial({
        color,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.28,
        depthTest: false,
        depthWrite: false,
        forceSinglePass: true,
      }));
      const xrayMesh = new THREE.Mesh(batchGeometry(), xrayMat);
      xrayMesh.name = 'connection-patch-xray-batch';
      xrayMesh.frustumCulled = false;
      xrayMesh.renderOrder = 30;
      xrayMesh.userData.pairKeys = batch.pairKeys;
      xrayMesh.userData.pairValues = batch.pairValues;
      group.add(xrayMesh);
      pickMeshes.push(xrayMesh);

      const frontMaterialKey = `${materialMode}:connection-patch-front-batch:${hex}`;
      const frontMat = retainConnectionOverlayMaterial(frontMaterialKey, () => new THREE.MeshBasicMaterial({
        color,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
        depthTest: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        forceSinglePass: true,
      }));
      const frontMesh = new THREE.Mesh(batchGeometry(), frontMat);
      frontMesh.name = 'connection-patch-front-batch';
      frontMesh.frustumCulled = false;
      frontMesh.renderOrder = 31;
      frontMesh.userData.pairKeys = batch.pairKeys;
      frontMesh.userData.pairValues = batch.pairValues;
      group.add(frontMesh);
      pickMeshes.push(frontMesh);
    }

    let outlineResource = null;
    if (primaryOutlines?.faceIds?.length) {
      const previousOutline = previous?.outlineResource;
      if (previous && primaryOutlines === previous.descriptor.primaryOutlines && previousOutline) {
        group.add(previousOutline);
        outlineResource = previousOutline;
      } else {
        const outlineFaces = new Set(primaryOutlines.faceIds);
        const outlineColor = primaryOutlines.color ?? '#f8fafc';
        if (!edgeLines) {
          ensureEdges();
          if (edgeLines) edgeLines.visible = appearance.outlines;
        }
        if (edgeLines?.geometry?.index) {
          const edges = edgeLines.geometry.index.array;
          const pairs = [];
          for (let i = 0; i < edges.length; i += 2) {
            const faceA = geometryState.faceIds[Math.floor(edges[i] / 3)];
            const faceB = geometryState.faceIds[Math.floor(edges[i + 1] / 3)];
            if (outlineFaces.has(faceA) || outlineFaces.has(faceB)) {
              pairs.push(edges[i], edges[i + 1]);
            }
          }
          if (pairs.length) {
            const lineGeo = connectionIndexGeometry(new THREE.BufferAttribute(Uint32Array.from(pairs), 1));
            const materialKey = `${materialMode}:connection-primary-outline:${outlineColor}`;
            const lineMat = retainConnectionOverlayMaterial(materialKey, () => new THREE.LineBasicMaterial({
              color: outlineColor,
              transparent: true,
              opacity: 1,
              depthTest: false,
              depthWrite: false,
            }));
            const lines = new THREE.LineSegments(lineGeo, lineMat);
            lines.name = 'connection-primary-outline';
            lines.frustumCulled = false;
            lines.renderOrder = 36;
            group.add(lines);
            outlineResource = lines;
          }
        } else {
          const spans = faceSpans(primaryOutlines.faceIds);
          const count = spans.reduce((sum, [start, end]) => sum + end - start, 0);
          if (count) {
            const tintGeo = connectionIndexGeometry(new THREE.BufferAttribute(cornerIndices(spans, count), 1));
            const materialKey = `${materialMode}:connection-primary-tint:${outlineColor}`;
            const tintMat = retainConnectionOverlayMaterial(materialKey, () => new THREE.MeshBasicMaterial({
              color: outlineColor,
              side: THREE.DoubleSide,
              transparent: true,
              opacity: 0.2,
              depthTest: true,
              depthWrite: false,
              polygonOffset: true,
              polygonOffsetFactor: -1,
              polygonOffsetUnits: -1,
            }));
            const tintMesh = new THREE.Mesh(tintGeo, tintMat);
            tintMesh.name = 'connection-primary-tint';
            tintMesh.frustumCulled = false;
            tintMesh.renderOrder = 29;
            group.add(tintMesh);
            outlineResource = tintMesh;
          }
        }
      }
    }

    let solidGeometry = retained?.solidGeometry ?? null;
    let solidTriangles = retained?.solidTriangles ?? null;
    let ghostMesh = retained?.ghostMesh ?? null;
    let sourceGeometry = retained?.sourceGeometry ?? null;
    const visibleIndex = visibleGeometry?.index?.array;
    const hasHiddenFaceIds = hiddenFaceIds.length > 0;
    if (!retained && (ghostFaceIds.length || hasHiddenFaceIds) && surfaceMesh && visibleGeometry && visibleIndex) {
      const ghostSet = new Set(ghostFaceIds);
      const hiddenSet = new Set(hiddenFaceIds);
      const triangleCount = visibleIndex.length / 3;
      let solidCount = 0;
      let ghostCount = 0;
      for (let triangle = 0; triangle < triangleCount; triangle += 1) {
        const globalTriangle = resultFocus ? resultFocus.triangles[triangle] : triangle;
        const faceId = geometryState.faceIds[globalTriangle];
        if (hiddenSet.has(faceId)) continue;
        if (ghostSet.has(faceId)) ghostCount += 1;
        else solidCount += 1;
      }
      // Preserve the legacy ghost-only no-op when no ghost triangles matched,
      // but hidden filtering must still install an index view with no ghosts.
      if (ghostCount > 0 || hasHiddenFaceIds) {
        const solidCorners = new Uint32Array(solidCount * 3);
        const ghostCorners = new Uint32Array(ghostCount * 3);
        solidTriangles = new Uint32Array(solidCount);
        let sIdx = 0;
        let gIdx = 0;
        let solidTriangle = 0;
        for (let triangle = 0; triangle < triangleCount; triangle += 1) {
          const globalTriangle = resultFocus ? resultFocus.triangles[triangle] : triangle;
          const faceId = geometryState.faceIds[globalTriangle];
          if (hiddenSet.has(faceId)) continue;
          const isGhost = ghostSet.has(faceId);
          const target = isGhost ? ghostCorners : solidCorners;
          let offset = isGhost ? gIdx : sIdx;
          for (let corner = 0; corner < 3; corner += 1)
            target[offset++] = visibleIndex[triangle * 3 + corner];
          if (isGhost) gIdx = offset;
          else {
            sIdx = offset;
            solidTriangles[solidTriangle++] = globalTriangle;
          }
        }
        sourceGeometry = visibleGeometry;
        solidGeometry = new THREE.BufferGeometry();
        for (const [name, attr] of Object.entries(sourceGeometry.attributes)) {
          solidGeometry.setAttribute(name, attr);
        }
        solidGeometry.setIndex(new THREE.BufferAttribute(solidCorners, 1));
        copySourceBounds(solidGeometry, sourceGeometry);
        surfaceMesh.geometry = solidGeometry;
        if (wireframeMesh) wireframeMesh.geometry = solidGeometry;

        if (ghostCount > 0) {
          const ghostGeometry = new THREE.BufferGeometry();
          for (const [name, attr] of Object.entries(sourceGeometry.attributes)) {
            ghostGeometry.setAttribute(name, attr);
          }
          ghostGeometry.setIndex(new THREE.BufferAttribute(ghostCorners, 1));
          copySourceBounds(ghostGeometry, sourceGeometry);
          const ghostMaterial = new THREE.MeshStandardMaterial({
            vertexColors: true,
            metalness: 0.05,
            roughness: 0.85,
            side: THREE.DoubleSide,
            transparent: true,
            // Opacity and desaturation are updated in place by syncConnectionOverlayStyle()
            // without rebuilding any geometry or overlay buffers.
            opacity: Math.min(ghostOpacity, style.model_opacity),
            depthWrite: false,
          });
          const desaturateUniform = { value: Math.max(0, Math.min(1, ghostDesaturate)) };
          ghostMaterial.userData.desaturateUniform = desaturateUniform;
          ghostMaterial.customProgramCacheKey = () => 'connection-ghost-desaturate-v1';
          ghostMaterial.onBeforeCompile = (shader) => {
            shader.uniforms.uGhostDesaturate = desaturateUniform;
            shader.fragmentShader =
              `uniform float uGhostDesaturate;\n` +
              shader.fragmentShader.replace(
                '#include <color_fragment>',
                `#include <color_fragment>
                float ghostLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(ghostLuma), uGhostDesaturate);`,
              );
          };
          ghostMesh = new THREE.Mesh(ghostGeometry, ghostMaterial);
          ghostMesh.name = 'connection-ghost-bodies';
          ghostMesh.visible = surfaceMesh.visible;
          ghostMesh.frustumCulled = false;
          ghostMesh.renderOrder = 4;
          modelRoot.add(ghostMesh);
        }
      }
    }

    if (group.children.length) {
      if (!group.parent) modelRoot.add(group);
    } else if (group.parent) {
      group.parent.remove(group);
    }
    connectionOverlay = {
      descriptor,
      geometryState,
      partitionGeometry: visibleGeometry,
      group,
      patchResources,
      outlineResource,
      solidGeometry,
      solidTriangles,
      ghostMesh,
      selectable,
      pickMeshes,
      ghostOpacity,
      ghostDesaturate,
      useAppearanceGhost,
      sourceGeometry,
      hideEmptySolid: hasHiddenFaceIds,
    };
    if (edgeLines) edgeLines.renderOrder = 35;
    syncConnectionOverlayStyle();
    invalidate();
  }

  function setConnectionHighlight(faceIds) {
    if ((connectionHighlight?.faceIds ?? null) === faceIds) return;
    if (!faceIds?.length) {
      setConnectionOverlay(null);
      return;
    }
    setConnectionOverlay({
      patches: [{ faceIds, color: '#33e5ed', opacityFront: 0.85, opacityBack: 0.32 }],
    });
    connectionHighlight = { faceIds };
  }

  function setResultFocus(faceIds) {
    if (!geometryState) return;
    if ((resultFocus?.faceIds ?? null) === faceIds) return;
    setConnectionOverlay(null);
    setResultHover(null);
    if (!faceIds) return clearResultFocus(true);
    const spans = faceSpans(faceIds);
    const count = spans.reduce((sum, [start, end]) => sum + end - start, 0);
    if (!count) return clearResultFocus(true);
    if (resultFocus?.range) paintColors(resultFocus.triangles);
    const saved = overviewCamera;
    clearResultFocus(false);
    overviewCamera = saved ?? {
      bounds: geometryState.displayBounds, extent, zoom: camera.zoom, target: controls.target.clone(),
      position: camera.position.clone(), quaternion: camera.quaternion.clone(), up: camera.up.clone(),
    };
    const triangles = new Uint32Array(count);
    const corners = cornerIndices(spans, count);
    for (let i = 0; i < count; i++) triangles[i] = corners[i * 3] / 3;
    const geometry = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(surfaceGeometry.attributes)) geometry.setAttribute(name, attribute);
    copySourceBounds(geometry, surfaceGeometry);
    geometry.setIndex(new THREE.BufferAttribute(corners, 1));
    resultFocus = { faceIds, faces: new Set(faceIds), geometry, triangles, range: null };
    updateLayerVisibility();
    surfaceMesh.geometry = geometry;
    if (wireframeMesh) wireframeMesh.geometry = geometry;
    applyFocusOutlines();
    updateFocusBounds();
    frameView(null);
  }

  function setResultHover(faceIds) {
    if ((resultHover?.faceIds ?? null) === faceIds) return;
    if (resultHover) {
      modelRoot.remove(resultHover.mesh);
      disposeSharedGeometry(resultHover.mesh.geometry);
      resultHover.mesh.material.dispose();
      resultHover = null;
      invalidate();
    }
    if (!geometryState || !faceIds || (resultFocus && resultFocus.faceIds !== faceIds)) return;
    const spans = faceSpans(faceIds);
    const count = spans.reduce((sum, [start, end]) => sum + end - start, 0);
    if (!count) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', positionAttribute);
    geometry.setIndex(new THREE.BufferAttribute(cornerIndices(spans, count), 1));
    const material = new THREE.MeshBasicMaterial({ color: style.alignment_primary_color, transparent: true,
      opacity: 0.45, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'result-instance-highlight';
    mesh.frustumCulled = false;
    mesh.renderOrder = 8;
    modelRoot.add(mesh);
    resultHover = { faceIds, mesh };
    invalidate();
  }

  function setSetupFaceHover(faceId) {
    const nextId = faceId ?? null;
    if ((setupFaceHover?.faceId ?? null) === nextId) return;
    if (setupFaceHover) {
      modelRoot.remove(setupFaceHover.group);
      for (const child of setupFaceHover.group.children) {
        if (child.geometry) disposeSharedGeometry(child.geometry);
        if (child.material) child.material.dispose();
      }
      setupFaceHover = null;
      invalidate();
    }
    if (nextId == null || !geometryState || !positionAttribute) return;
    const spans = faceSpans([nextId]);
    const count = spans.reduce((sum, [start, end]) => sum + end - start, 0);
    if (!count) return;
    const group = new THREE.Group();
    group.name = 'setup-face-hover';

    const fillGeo = new THREE.BufferGeometry();
    fillGeo.setAttribute('position', positionAttribute);
    fillGeo.setIndex(new THREE.BufferAttribute(cornerIndices(spans, count), 1));
    const fillMat = new THREE.MeshBasicMaterial({
      color: '#f1f5f9',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.16,
      depthTest: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      forceSinglePass: true,
    });
    const fillMesh = new THREE.Mesh(fillGeo, fillMat);
    fillMesh.name = 'setup-face-hover-fill';
    fillMesh.frustumCulled = false;
    fillMesh.renderOrder = 36;
    group.add(fillMesh);

    // Extract boundary edges of only the hovered face in O(face triangles).
    const edgeCounts = new Map();
    const { triangles, points } = geometryState;
    const pointCount = points.length;
    for (const [start, end] of spans) {
      for (let t = start; t < end; t += 1) {
        const tri = triangles[t];
        const offset = t * 3;
        for (let e = 0; e < 3; e += 1) {
          const next = (e + 1) % 3;
          const a = tri[e];
          const b = tri[next];
          const key = a < b ? a * pointCount + b : b * pointCount + a;
          if (!edgeCounts.has(key)) edgeCounts.set(key, [offset + e, offset + next]);
          else edgeCounts.set(key, null);
        }
      }
    }
    const outlinePairs = [];
    for (const pair of edgeCounts.values()) {
      if (pair) outlinePairs.push(pair[0], pair[1]);
    }
    if (outlinePairs.length) {
      const lineGeo = new THREE.BufferGeometry();
      lineGeo.setAttribute('position', positionAttribute);
      lineGeo.setIndex(new THREE.BufferAttribute(Uint32Array.from(outlinePairs), 1));
      const lineMat = new THREE.LineBasicMaterial({
        color: '#f8fafc',
        transparent: true,
        opacity: 0.9,
        depthTest: true,
        depthWrite: false,
      });
      const lineSegs = new THREE.LineSegments(lineGeo, lineMat);
      lineSegs.name = 'setup-face-hover-outline';
      lineSegs.frustumCulled = false;
      lineSegs.renderOrder = 37;
      group.add(lineSegs);
    }

    modelRoot.add(group);
    setupFaceHover = { faceId: nextId, group };
    invalidate();
  }

  function setSetupEdgeHover(edgeId) {
    const nextId = edgeId ?? null;
    if ((setupEdgeHover?.edgeId ?? null) === nextId) return;
    if (setupEdgeHover) {
      modelRoot.remove(setupEdgeHover.group);
      for (const child of setupEdgeHover.group.children) {
        child.geometry?.dispose?.();
        child.material?.dispose?.();
      }
      setupEdgeHover = null;
      invalidate();
    }
    if (nextId == null || !geometryState) return;
    const line = referenceEdgesById.get(nextId);
    const pos = line?.geometry?.getAttribute?.('position');
    if (!pos || pos.count < 2) return;
    const start = new THREE.Vector3().fromBufferAttribute(pos, 0);
    const end = new THREE.Vector3().fromBufferAttribute(pos, pos.count - 1);
    const delta = new THREE.Vector3().subVectors(end, start);
    const length = delta.length();
    if (!(length > 1e-6)) return;

    const group = new THREE.Group();
    group.name = 'setup-edge-hover';
    const radius = Math.max(geometryState.sourceDiag * 0.0055, 0.04);
    const tubeGeo = new THREE.CylinderGeometry(radius, radius, length, 10, 1, false);
    const tubeMat = new THREE.MeshBasicMaterial({
      color: '#5eead4',
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
    });
    const tube = new THREE.Mesh(tubeGeo, tubeMat);
    tube.position.copy(start).add(end).multiplyScalar(0.5);
    tube.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.clone().divideScalar(length));
    tube.renderOrder = 38;
    group.add(tube);

    const capGeo = new THREE.SphereGeometry(radius * 1.35, 10, 8);
    const capMat = new THREE.MeshBasicMaterial({
      color: '#ccfbf1',
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    });
    for (const pt of [start, end]) {
      const cap = new THREE.Mesh(capGeo, capMat);
      cap.position.copy(pt);
      cap.renderOrder = 39;
      group.add(cap);
    }

    modelRoot.add(group);
    setupEdgeHover = { edgeId: nextId, group };
    invalidate();
  }

  function resultFocusRange(values, notEvaluated = null) {
    if (!resultFocus || !values) return null;
    let min = Infinity, max = -Infinity;
    for (const corner of resultFocus.geometry.index.array) {
      const node = nodeIndex[corner];
      const value = values[node];
      if (Number.isFinite(value) && notEvaluated?.[node] !== 1) {
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }
    return Number.isFinite(min) ? { min, max } : null;
  }

  function setResultFocusRange(range) {
    if (!resultFocus) return;
    const next = range ? [range.min, range.max] : null;
    if (next?.[0] === resultFocus.range?.[0] && next?.[1] === resultFocus.range?.[1]) return;
    resultFocus.range = next;
    paintColors(resultFocus.triangles, next);
    invalidate();
  }

  // --- camera operations ------------------------------------------------
  function startScreensaver() {
    if (disposed || !geometryState) return false;
    if (screensaver) return true;
    const view = camera.clone();
    screensaver = {
      camera: view,
      center: geometryState.center.clone(),
      offset: view.position.clone().sub(controls.target),
      up: view.up.clone(),
      controlsEnabled: controls.enabled,
      angle: 0,
      lastTime: null,
    };
    controls.enabled = false;
    down = null;
    interacting = false;
    clearResultProbeHover();
    resize();
    return true;
  }

  function advanceScreensaver(time) {
    const spin = screensaver;
    const elapsed = spin.lastTime === null ? 0 : Math.min((time - spin.lastTime) / 1000, 0.1);
    spin.lastTime = time;
    spin.angle = (spin.angle + elapsed * TURNTABLE_RADIANS_PER_SECOND) % (2 * Math.PI);
    spin.camera.position.copy(spin.offset).applyAxisAngle(TURNTABLE_AXIS, spin.angle).add(spin.center);
    spin.camera.up.copy(spin.up).applyAxisAngle(TURNTABLE_AXIS, spin.angle);
    spin.camera.lookAt(spin.center);
  }

  function stopScreensaver() {
    if (!screensaver) return;
    controls.enabled = screensaver.controlsEnabled;
    screensaver = null;
    // Clear any pending orbit inertia while preserving the inspected pose.
    const position = camera.position.clone();
    const quaternion = camera.quaternion.clone();
    const target = controls.target.clone();
    const zoom = camera.zoom;
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    controls.enableDamping = damping;
    controls.target.copy(target);
    camera.position.copy(position);
    camera.quaternion.copy(quaternion);
    camera.zoom = zoom;
    resize();
  }

  const WORLD_UP = new THREE.Vector3(0, 0, 1);

  /** Flush pending OrbitControls damping and keep camera.up locked to +Z so OrbitControls never corkscrews. */
  function syncControlsImmediate() {
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    camera.up.copy(WORLD_UP);
    camera.lookAt(controls.target);
    controls.update();
    controls.enableDamping = damping;
  }

  /** Keep view rays strictly off the ±Z pole so camera.up = +Z stays well-defined (+Y upright on top/bottom views). */
  function safeTurntableDirection(vector) {
    const dir = vector.clone().normalize();
    if (Math.abs(dir.z) > 0.9999) {
      dir.set(0, -1e-4 * Math.sign(dir.z || 1), Math.sign(dir.z || 1)).normalize();
    }
    return dir;
  }

  function frameView(direction, _resetUp, customBounds = null) {
    if (!geometryState) return;
    let center = geometryState.center;
    let diag = geometryState.diag;
    if (Array.isArray(customBounds) && customBounds.length === 6) {
      center = new THREE.Vector3(
        (customBounds[0] + customBounds[3]) / 2,
        (customBounds[1] + customBounds[4]) / 2,
        (customBounds[2] + customBounds[5]) / 2,
      );
      diag = Math.max(
        Math.hypot(
          customBounds[3] - customBounds[0],
          customBounds[4] - customBounds[1],
          customBounds[5] - customBounds[2],
        ),
        1,
      );
    }
    let view = direction;
    if (!view && fitted) {
      view = camera.position.clone().sub(controls.target);
      if (!(view.lengthSq() > 1e-12)) view = null;
      else view.normalize();
    }
    if (!view) view = DEFAULT_DIRECTION.clone();
    view = safeTurntableDirection(view);
    extent =
      (diag * 1.22) /
      Math.min(Math.max(host.clientWidth, 1) / Math.max(host.clientHeight, 1), 1);
    camera.zoom = 1;
    camera.position.copy(center).addScaledVector(view, Math.max(100, diag * 3));
    controls.target.copy(center);
    fitted = true;
    resize();
    syncControlsImmediate();
    invalidate();
  }

  function setFocusSphere(spec) {
    if (!spec || !Array.isArray(spec.center) || !(Number(spec.radius) > 0)) {
      focusSphereUniforms.uFocusRadius.value = 0;
    } else {
      focusSphereUniforms.uFocusCenter.value.set(spec.center[0], spec.center[1], spec.center[2]);
      focusSphereUniforms.uFocusRadius.value = Number(spec.radius);
    }
    invalidate();
  }

  function focusOnPoint(position, radius) {
    if (!geometryState || !Array.isArray(position) || position.length !== 3) return;
    const target = new THREE.Vector3(position[0], position[1], position[2]);
    let view = camera.position.clone().sub(controls.target);
    if (!(view.lengthSq() > 1e-12)) view = DEFAULT_DIRECTION.clone();
    else view.normalize();
    const dist = Math.max(100, geometryState.diag * 3);
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(view, dist);
    if (Number(radius) > 0 && extent > 0) {
      const aspect = Math.max(host.clientWidth, 1) / Math.max(host.clientHeight, 1);
      const minExtent = extent * Math.min(aspect, 1);
      camera.zoom = Math.max(1, minExtent / (Number(radius) * 2.4));
    }
    camera.updateProjectionMatrix();
    syncControlsImmediate();
    invalidate();
  }

  const actions = cameraActions({
    camera,
    controls,
    getBounds: () => geometryState?.displayBounds,
    axis: (index) => {
      const direction = new THREE.Vector3();
      direction.setComponent(index, index === snapAxis.index ? snapAxis.sign : 1);
      return direction;
    },
    onChange: invalidate,
    enabled: () => !!geometryState,
  });
  if (axisHost) {
    studyGizmo = createStudyAxisGizmo(axisHost, {
      onPick: (axis, sign) => setAxis(axis, sign),
    });
    const colors = ['dock_x_color', 'dock_y_color', 'dock_z_color'];
    bindLook(studyGizmo, [...colors, 'axis_dock_labels', 'axis_dock_size', 'axis_dock_opacity'], () => {
      studyGizmo.setAppearance({
        colors: colors.map((key) => style[key]),
        detailed: style.axis_dock_labels,
        size: style.axis_dock_size,
        opacity: style.axis_dock_opacity,
      });
    });
  }
  studyGizmo?.render(camera.quaternion.toArray());

  function resize() {
    const width = host.clientWidth,
      height = host.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height);
    adaptiveContrast.resize();
    for (const item of resultProbeVisuals) {
      const sv = item.sweepVisual;
      if (!sv) continue;
      sv.rungsMat?.resolution?.set(width, height);
      sv.minLineMat?.resolution?.set(width, height);
    }
    const half = extent / 2;
    for (const view of [camera, screensaver?.camera]) {
      if (!view) continue;
      view.left = (-half * width) / height;
      view.right = (half * width) / height;
      view.top = half;
      view.bottom = -half;
      view.updateProjectionMatrix();
    }
    invalidate();
  }

  /**
   * Render one immutable, independently sized frame without changing the live
   * canvas CSS size, camera, appearance flags, or retained physical payloads.
   * All renderer/scene overrides are restored in `finally`; the returned canvas
   * and label DTOs are caller-owned capture records.
   */
  function captureView({
    width = Math.max(1, Math.round(host.clientWidth || 1280)),
    height = Math.max(1, Math.round(host.clientHeight || 720)),
    background = 'dark',
    direction = null,
    up = null,
    autoFrame = false,
    padding = 0.08,
    zoom = 1,
    showAnnotations = undefined,
    showProbes = undefined,
    showProbeLabels = undefined,
    showVectors = undefined,
    showLoadArrows = undefined,
    showReactionArrows = undefined,
    showMarkers = undefined,
    showGrid = undefined,
    showOutlines = undefined,
    showMesh = undefined,
    showModel = undefined,
    showSetupOutlines = undefined,
    showRigidWalls = undefined,
    showRigidWallContact = undefined,
    showLayerFrames = undefined,
    showConnectionOverlay = undefined,
    showReferenceGuides = undefined,
    hiddenItemIds = null,
    layerColors = null,
    layerScales = null,
  } = {}) {
    if (disposed) throw Error('captureView cannot run after dispose.');
    if (showOutlines === true && !edgeLines) ensureEdges?.();
    if (showMesh === true && !wireframeMesh) ensureWireframe?.();
    if (showGrid === true && !gridHelper && !extendedGrid) ensureGrid?.();
    if (showSetupOutlines === true && !setupEdgeLines) ensureSetupEdges?.();
    const numericWidth = Number(width);
    const numericHeight = Number(height);
    const targetW = Number.isFinite(numericWidth)
      ? Math.max(1, Math.round(numericWidth))
      : Math.max(1, Math.round(host.clientWidth || 1280));
    const targetH = Number.isFinite(numericHeight)
      ? Math.max(1, Math.round(numericHeight))
      : Math.max(1, Math.round(host.clientHeight || 720));
    const pad = Math.max(0, Math.min(0.45, Number(padding) || 0));
    const zoomFactor = Math.max(0.4, Math.min(2.5, Number(zoom) || 1));

    function readVector(value, label) {
      if (value == null) return null;
      let components;
      if (typeof value.toArray === 'function') components = value.toArray();
      else if (typeof value.length === 'number' && value.length === 3) components = value;
      if (!components || components.length !== 3) throw Error(label + ' must be a three-component vector.');
      const vector = new THREE.Vector3(Number(components[0]), Number(components[1]), Number(components[2]));
      if (![vector.x, vector.y, vector.z].every(Number.isFinite) || vector.lengthSq() <= 1e-20)
        throw Error(label + ' must be finite and non-zero.');
      return vector;
    }
    const captureDirection = readVector(direction, 'captureView direction');
    const captureUp = readVector(up, 'captureView up');

    function validBounds(bounds) {
      return Array.isArray(bounds) && bounds.length === 6 && bounds.every(Number.isFinite) &&
        bounds[3] >= bounds[0] && bounds[4] >= bounds[1] && bounds[5] >= bounds[2];
    }

    // Deformation updates the shared position buffer but intentionally does not
    // rescan bounds on every exaggeration tick. Only an explicitly framed capture
    // pays for one bounded scan of those already-retained positions; focus mode
    // scans its existing index view so the exported frame matches what is shown.
    function currentCaptureBounds() {
      const fallback = geometryState?.displayBounds ?? geometryState?.bounds;
      if (!displacement || !positionAttribute) return validBounds(fallback) ? fallback.slice() : null;
      modelRoot.updateWorldMatrix(true, false);
      const positions = positionAttribute.array;
      const sourceIndex = resultFocus?.geometry?.index?.array ?? surfaceGeometry?.index?.array;
      const count = sourceIndex?.length ? sourceIndex.length : positionAttribute.count;
      if (!count) return validBounds(fallback) ? fallback.slice() : null;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let index = 0; index < count; index++) {
        const vertex = sourceIndex?.length ? sourceIndex[index] : index;
        const offset = vertex * 3;
        const x = positions[offset], y = positions[offset + 1], z = positions[offset + 2];
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
      if (![minX, minY, minZ, maxX, maxY, maxZ].every(Number.isFinite))
        return validBounds(fallback) ? fallback.slice() : null;
      const sourceMinX = minX, sourceMinY = minY, sourceMinZ = minZ;
      const sourceMaxX = maxX, sourceMaxY = maxY, sourceMaxZ = maxZ;
      minX = minY = minZ = Infinity;
      maxX = maxY = maxZ = -Infinity;
      const corner = new THREE.Vector3();
      for (let bits = 0; bits < 8; bits++) {
        corner.set(
          bits & 1 ? sourceMaxX : sourceMinX,
          bits & 2 ? sourceMaxY : sourceMinY,
          bits & 4 ? sourceMaxZ : sourceMinZ,
        ).applyMatrix4(modelRoot.matrixWorld);
        if (corner.x < minX) minX = corner.x;
        if (corner.y < minY) minY = corner.y;
        if (corner.z < minZ) minZ = corner.z;
        if (corner.x > maxX) maxX = corner.x;
        if (corner.y > maxY) maxY = corner.y;
        if (corner.z > maxZ) maxZ = corner.z;
      }
      return [minX, minY, minZ, maxX, maxY, maxZ];
    }

    const prevSize = new THREE.Vector2();
    renderer.getSize(prevSize);
    const prevPixelRatio = renderer.getPixelRatio();
    const prevClear = new THREE.Color();
    renderer.getClearColor(prevClear);
    const prevClearAlpha = renderer.getClearAlpha();
    const prevCamera = {
      position: camera.position.clone(),
      quaternion: camera.quaternion.clone(),
      up: camera.up.clone(),
      zoom: camera.zoom,
      left: camera.left,
      right: camera.right,
      top: camera.top,
      bottom: camera.bottom,
      near: camera.near,
      far: camera.far,
      projection: camera.projectionMatrix.clone(),
      projectionInverse: camera.projectionMatrixInverse.clone(),
    };
    const prevTarget = controls.target.clone();
    const prevFlags = {
      studyAnnotationsVisible,
      resultProbeOverlaysVisible,
      resultProbeLabelsVisible,
      rigidWallSpec,
    };
    const savedVisibility = new Map();
    const savedColors = new Map();
    const savedScales = new Map();
    const rememberVisible = (object) => {
      if (object && !savedVisibility.has(object)) savedVisibility.set(object, object.visible);
    };
    const overrideVisible = (object, visible) => {
      rememberVisible(object);
      object.visible = visible;
    };
    const overrideMaterialColor = (root, hex) => {
      if (!root || typeof hex !== 'string' || !hex) return;
      root.traverse((obj) => {
        const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
        for (const mat of mats) {
          if (mat?.color && typeof mat.color.set === 'function') {
            if (!savedColors.has(mat)) savedColors.set(mat, mat.color.clone());
            try { mat.color.set(hex); } catch { /* ignore invalid CSS color */ }
          }
        }
      });
    };
    const overrideObjectScale = (obj, factor) => {
      const f = Number(factor);
      if (!obj || !Number.isFinite(f) || f <= 0 || Math.abs(f - 1) < 1e-4) return;
      const clamped = Math.max(0.25, Math.min(4, f));
      if (!savedScales.has(obj)) savedScales.set(obj, obj.scale.clone());
      obj.scale.multiplyScalar(clamped);
    };
    const overrideChildrenScale = (group, factor) => {
      if (!group) return;
      for (const child of group.children) {
        const target = child.isGroup && child.children.length === 1 ? child.children[0] : child;
        overrideObjectScale(target, factor);
      }
    };
    const rigidWallReactionArrows = [];
    const rigidWallContactMarkers = [];
    for (const object of [
      studyAnnotationsGroup,
      ...studyAnnotationVisuals.map((item) => item.mesh),
      resultProbesGroup,
      ...resultProbeVisuals.flatMap((item) => [item.startMesh, item.endMesh, item.bridgeMesh]),
      forceGuideGroup,
      ...Object.values(forceGuideEntries),
      markersGroup,
      ...markersGroup.children,
      gridHelper,
      extendedGrid,
      edgeLines,
      wireframeMesh,
      setupEdgeLines,
      surfaceMesh,
      rigidWallsGroup,
      layerGuideGroup,
      connectionOverlay?.group,
      connectionOverlay?.ghostMesh,
      referenceGuideAxes,
      referenceGuideOrigin,
      referenceGuideCenter,
      ...Object.values(referenceGuidePlanes ?? {}),
      resultProbeLeaders.mesh,
    ]) rememberVisible(object);
    for (const item of resultProbeVisuals) {
      const outline = item.sweepVisual?.outline;
      for (const key of ['spine', 'rungs', 'minLine', 'dots']) rememberVisible(outline?.[key]?.mesh);
    }
    rigidWallsGroup?.traverse((object) => {
      rememberVisible(object);
      if (object.userData?.rigidWallPart === 'reaction_arrow') rigidWallReactionArrows.push(object);
      else if (object.userData?.rigidWallPart === 'contact_marker') rigidWallContactMarkers.push(object);
    });
    const sweepResolutions = new Map();
    for (const item of resultProbeVisuals) {
      for (const material of [item.sweepVisual?.rungsMat, item.sweepVisual?.minLineMat]) {
        if (material?.resolution && !sweepResolutions.has(material))
          sweepResolutions.set(material, material.resolution.clone());
      }
    }

    try {
      renderer.setPixelRatio(1);
      renderer.setSize(targetW, targetH, false);
      adaptiveContrast.resize();
      for (const [material, resolution] of sweepResolutions) material.resolution.set(targetW, targetH);

      if (background === 'transparent') renderer.setClearColor(0x000000, 0);
      else if (background === 'light') renderer.setClearColor(0xf6f8fa, 1);
      else if (background === 'dark') renderer.setClearColor(style.background_color || '#0f141a', 1);
      else renderer.setClearColor(background, 1);

      const aspect = targetW / targetH;
      const shouldFrame = Boolean(autoFrame || captureDirection);
      if (shouldFrame) {
        const bounds = currentCaptureBounds();
        const center = bounds
          ? new THREE.Vector3(
            (bounds[0] + bounds[3]) * 0.5,
            (bounds[1] + bounds[4]) * 0.5,
            (bounds[2] + bounds[5]) * 0.5,
          )
          : controls.target.clone();
        const diag = bounds
          ? Math.max(1e-6, Math.hypot(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2]))
          : Math.max(1, camera.position.distanceTo(center) * 2);
        let dir;
        if (captureDirection) {
          dir = safeTurntableDirection(captureDirection.clone().normalize());
          if (captureUp) camera.up.copy(captureUp).normalize();
          else if (Math.abs(dir.z) > 0.9999) camera.up.set(0, dir.z < 0 ? -1 : 1, 0);
          else camera.up.copy(WORLD_UP);
        } else {
          dir = camera.position.clone().sub(controls.target);
          if (dir.lengthSq() <= 1e-20) dir.copy(DEFAULT_DIRECTION);
          else dir.normalize();
        }
        const distance = Math.max(1, camera.position.distanceTo(controls.target), diag * 3);
        camera.position.copy(center).addScaledVector(dir, distance);
        controls.target.copy(center);
        camera.lookAt(center);
        camera.zoom = 1;
        camera.updateMatrixWorld(true);
        if (bounds) {
          let minX = Infinity, minY = Infinity, minZ = Infinity;
          let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
          const corner = new THREE.Vector3();
          for (let bits = 0; bits < 8; bits++) {
            corner.set(
              bits & 1 ? bounds[3] : bounds[0],
              bits & 2 ? bounds[4] : bounds[1],
              bits & 4 ? bounds[5] : bounds[2],
            ).applyMatrix4(camera.matrixWorldInverse);
            if (corner.x < minX) minX = corner.x;
            if (corner.y < minY) minY = corner.y;
            if (corner.z < minZ) minZ = corner.z;
            if (corner.x > maxX) maxX = corner.x;
            if (corner.y > maxY) maxY = corner.y;
            if (corner.z > maxZ) maxZ = corner.z;
          }
          const paddedWidth = (Math.max(maxX - minX, diag * 1e-6) * (1 + pad * 2)) / zoomFactor;
          const paddedHeight = (Math.max(maxY - minY, diag * 1e-6) * (1 + pad * 2)) / zoomFactor;
          const viewWidth = Math.max(paddedWidth, paddedHeight * aspect);
          const viewHeight = viewWidth / aspect;
          const centerX = (minX + maxX) * 0.5;
          const centerY = (minY + maxY) * 0.5;
          camera.left = centerX - viewWidth * 0.5;
          camera.right = centerX + viewWidth * 0.5;
          camera.top = centerY + viewHeight * 0.5;
          camera.bottom = centerY - viewHeight * 0.5;
          const depthMargin = Math.max(diag, maxZ - minZ, 1e-6);
          camera.near = Math.max(1e-6, -maxZ - depthMargin);
          camera.far = Math.max(camera.near + depthMargin, -minZ + depthMargin);
        } else {
          const halfHeight = Math.max(1e-6, (camera.top - camera.bottom) * 0.5);
          camera.left = -halfHeight * aspect;
          camera.right = halfHeight * aspect;
        }
        camera.updateProjectionMatrix();
      } else {
        // Preserve the live vertical frustum and zoom exactly; only widen the
        // horizontal frustum to the export aspect so geometry is not stretched.
        const halfHeight = (camera.top - camera.bottom) * 0.5;
        camera.left = -halfHeight * aspect;
        camera.right = halfHeight * aspect;
        camera.updateProjectionMatrix();
      }
      camera.updateMatrixWorld(true);

      if (typeof showAnnotations === 'boolean') {
        overrideVisible(studyAnnotationsGroup, showAnnotations);
        for (const item of studyAnnotationVisuals)
          overrideVisible(item.mesh, showAnnotations && item.visible !== false);
      }
      if (typeof showProbes === 'boolean') {
        overrideVisible(resultProbesGroup, showProbes);
        for (const item of resultProbeVisuals) {
          overrideVisible(item.startMesh, showProbes && (item.kind !== 'sweep' || item.showDatumDot !== false));
          if (item.endMesh) overrideVisible(item.endMesh, showProbes);
          if (item.bridgeMesh) overrideVisible(item.bridgeMesh, showProbes);
          const outline = item.sweepVisual?.outline;
          for (const key of ['spine', 'rungs', 'minLine', 'dots'])
            if (outline?.[key]?.mesh) overrideVisible(outline[key].mesh, showProbes);
        }
      }
      const loadArrowVis = typeof showLoadArrows === 'boolean' ? showLoadArrows : showVectors;
      const reactionArrowVis = typeof showReactionArrows === 'boolean' ? showReactionArrows : showVectors;
      if ((loadArrowVis === true || reactionArrowVis === true) && forceGuideGroup)
        overrideVisible(forceGuideGroup, true);
      if (typeof loadArrowVis === 'boolean' && forceGuideEntries.load) {
        overrideVisible(forceGuideEntries.load, loadArrowVis);
      }
      if (typeof reactionArrowVis === 'boolean') {
        if (forceGuideEntries.reaction) overrideVisible(forceGuideEntries.reaction, reactionArrowVis);
        for (const arrow of rigidWallReactionArrows) overrideVisible(arrow, reactionArrowVis);
      }
      if (typeof showMarkers === 'boolean') {
        overrideVisible(markersGroup, showMarkers);
        for (const marker of markersGroup.children) {
          const prefix = marker.userData.styleKey?.replace(/_color$/, '');
          const isSetupPoint = prefix === 'point_restraint_marker';
          if (!showMarkers) overrideVisible(marker, false);
          else if (!isSetupPoint) overrideVisible(marker, true);
        }
      }
      if (typeof showGrid === 'boolean') {
        // Mirror updateGridVisibility(): the finite and extended grids are
        // alternate implementations, never simultaneous capture layers.
        const activeGrid = style.grid_extent === 'auto'
          ? (gridHelper ?? extendedGrid)
          : (extendedGrid ?? gridHelper);
        if (gridHelper) overrideVisible(gridHelper, showGrid && activeGrid === gridHelper);
        if (extendedGrid) overrideVisible(extendedGrid, showGrid && activeGrid === extendedGrid);
      }
      if (typeof showOutlines === 'boolean' && edgeLines) overrideVisible(edgeLines, showOutlines);
      if (typeof showMesh === 'boolean' && wireframeMesh) overrideVisible(wireframeMesh, showMesh);
      if (typeof showModel === 'boolean' && surfaceMesh) overrideVisible(surfaceMesh, showModel);
      if (typeof showSetupOutlines === 'boolean' && setupEdgeLines)
        overrideVisible(setupEdgeLines, showSetupOutlines);
      if (typeof showRigidWalls === 'boolean' && rigidWallsGroup)
        overrideVisible(rigidWallsGroup, showRigidWalls);
      if (typeof showRigidWallContact === 'boolean') {
        for (const marker of rigidWallContactMarkers) overrideVisible(marker, showRigidWallContact);
      }
      if (typeof showLayerFrames === 'boolean' && layerGuideGroup)
        overrideVisible(layerGuideGroup, showLayerFrames);
      if (typeof showConnectionOverlay === 'boolean') {
        if (connectionOverlay?.group) overrideVisible(connectionOverlay.group, showConnectionOverlay);
        if (connectionOverlay?.ghostMesh) overrideVisible(connectionOverlay.ghostMesh, showConnectionOverlay);
      }
      if (typeof showReferenceGuides === 'boolean') {
        for (const object of [
          referenceGuideAxes,
          referenceGuideOrigin,
          referenceGuideCenter,
          ...Object.values(referenceGuidePlanes ?? {}),
        ]) {
          if (object) overrideVisible(object, showReferenceGuides);
        }
      }
      // Text and leaders are returned as export DTOs; never reuse screen-space
      // leader quads generated for the live DOM viewport.
      overrideVisible(resultProbeLeaders.mesh, false);

      // Hide face-sweep combs when looking nearly straight down their spine axis
      // (they collapse into a thin sliver and clutter face-on orthographic views),
      // and hide any discrete probe or annotation toggled off for this view.
      const hiddenIdSet = hiddenItemIds
        ? (hiddenItemIds instanceof Set ? hiddenItemIds : new Set(hiddenItemIds))
        : null;
      const parallelSweeps = new Set();
      for (const item of resultProbeVisuals) {
        const isHiddenItem = Boolean(hiddenIdSet && (
          (item.id && hiddenIdSet.has(item.id)) ||
          (item.probeId && hiddenIdSet.has(item.probeId))
        ));
        const isParallelSweep = Boolean(
          direction && item.kind === 'sweep' && item.sweepVisual &&
          isCameraParallelToSweepSpine(item.sweepVisual, camera),
        );
        if (!isHiddenItem && !isParallelSweep) continue;
        parallelSweeps.add(item);
        if (item.startMesh) overrideVisible(item.startMesh, false);
        if (item.endMesh) overrideVisible(item.endMesh, false);
        if (item.bridgeMesh) overrideVisible(item.bridgeMesh, false);
        for (const obj of item.sweepVisual?.objects ?? []) overrideVisible(obj, false);
        const outline = item.sweepVisual?.outline;
        if (outline) {
          for (const part of [outline.spine, outline.rungs, outline.minLine, outline.dots]) {
            if (!part) continue;
            overrideVisible(part.mesh ?? part, false);
          }
        }
      }
      if (hiddenIdSet) {
        for (const item of studyAnnotationVisuals) {
          if (item.id && hiddenIdSet.has(item.id) && item.mesh) {
            overrideVisible(item.mesh, false);
          }
        }
        const hideLayer = (key, targets) => {
          if (!hiddenIdSet.has(`__layer:${key}__`)) return;
          for (const target of targets) {
            if (target) overrideVisible(target, false);
          }
        };
        hideLayer('load_arrows', [forceGuideEntries.load]);
        hideLayer('reaction_arrows', [forceGuideEntries.reaction, ...rigidWallReactionArrows]);
        hideLayer('markers', [markersGroup]);
        hideLayer('outlines', [edgeLines]);
        hideLayer('mesh', [wireframeMesh]);
        hideLayer('grid', [gridHelper, extendedGrid]);
        hideLayer('model', [surfaceMesh]);
        hideLayer('setup_outlines', [setupEdgeLines]);
        hideLayer('rigid_walls', [rigidWallsGroup]);
        hideLayer('layer_frames', [layerGuideGroup]);
        hideLayer('connections', [connectionOverlay?.group, connectionOverlay?.ghostMesh]);
        hideLayer('reference_guides', [
          referenceGuideAxes,
          referenceGuideOrigin,
          referenceGuideCenter,
          ...Object.values(referenceGuidePlanes ?? {}),
        ]);
        for (const marker of markersGroup.children) {
          const prefix = marker.userData.styleKey?.replace(/_color$/, '');
          if (prefix && hiddenIdSet.has(`__layer:${prefix}__`)) overrideVisible(marker, false);
        }
      }

      if (layerColors && typeof layerColors === 'object') {
        const colorLayer = (key, targets) => {
          const hex = layerColors[key];
          if (typeof hex !== 'string' || !hex) return;
          for (const target of targets) {
            if (target) overrideMaterialColor(target, hex);
          }
        };
        colorLayer('load_arrows', [forceGuideEntries.load]);
        colorLayer('reaction_arrows', [forceGuideEntries.reaction, ...rigidWallReactionArrows]);
        colorLayer('markers', [markersGroup]);
        for (const marker of markersGroup.children) {
          const prefix = marker.userData.styleKey?.replace(/_color$/, '');
          const hex = prefix && layerColors[prefix];
          if (typeof hex === 'string' && hex) overrideMaterialColor(marker, hex);
        }
        colorLayer('outlines', [edgeLines]);
        colorLayer('mesh', [wireframeMesh]);
        colorLayer('grid', [gridHelper, extendedGrid]);
        colorLayer('setup_outlines', [setupEdgeLines]);
        colorLayer('rigid_walls', [rigidWallsGroup]);
        colorLayer('layer_frames', [layerGuideGroup]);
        colorLayer('connections', [connectionOverlay?.group, connectionOverlay?.ghostMesh]);
        colorLayer('reference_guides', [
          referenceGuideAxes,
          referenceGuideOrigin,
          referenceGuideCenter,
          ...Object.values(referenceGuidePlanes ?? {}),
        ]);
        for (const item of studyAnnotationVisuals) {
          if (item.id && layerColors[item.id] && item.mesh) {
            overrideMaterialColor(item.mesh, layerColors[item.id]);
          } else if (layerColors.annotations && item.mesh) {
            overrideMaterialColor(item.mesh, layerColors.annotations);
          }
        }
        for (const item of resultProbeVisuals) {
          const probeHex = (item.id && layerColors[item.id]) || (item.probeId && layerColors[item.probeId]) || layerColors.probes;
          if (!probeHex) continue;
          overrideMaterialColor(item.startMesh, probeHex);
          overrideMaterialColor(item.endMesh, probeHex);
          overrideMaterialColor(item.bridgeMesh, probeHex);
          const outline = item.sweepVisual?.outline;
          for (const key of ['spine', 'rungs', 'minLine', 'dots']) {
            if (outline?.[key]?.mesh) overrideMaterialColor(outline[key].mesh, probeHex);
          }
        }
      }

      if (layerScales && typeof layerScales === 'object') {
        const hasLoad = Boolean(forceGuideEntries.load);
        const hasReaction = Boolean(forceGuideEntries.reaction || rigidWallReactionArrows.length);
        const loadUser = Number(layerScales.load_arrows);
        const reactUser = Number(layerScales.reaction_arrows);
        const loadFactor = Number.isFinite(loadUser) && loadUser > 0 ? loadUser : 1;
        const reactFactor = Number.isFinite(reactUser) && reactUser > 0 ? reactUser : 1;
        if (hasLoad && hasReaction) {
          const ownLoad = Number(style.load_arrow_scale) || 1;
          const ownReact = Number(style.reaction_arrow_scale) || 1;
          const avgResultant = (ownLoad + ownReact) * 0.5;
          overrideChildrenScale(forceGuideEntries.load, (avgResultant / ownLoad) * loadFactor);
          overrideChildrenScale(forceGuideEntries.reaction, (avgResultant / ownReact) * reactFactor);
          for (const arrow of rigidWallReactionArrows) {
            const ownStop = Number(style.rigid_wall_reaction_arrow_scale) || 1;
            overrideObjectScale(arrow, (avgResultant / ownStop) * reactFactor);
          }
        } else {
          overrideChildrenScale(forceGuideEntries.load, loadFactor);
          overrideChildrenScale(forceGuideEntries.reaction, reactFactor);
          for (const arrow of rigidWallReactionArrows) overrideObjectScale(arrow, reactFactor);
        }
        for (const marker of markersGroup.children) {
          const prefix = marker.userData.styleKey?.replace(/_color$/, '');
          const individual = prefix ? Number(layerScales[prefix]) : Number.NaN;
          const factor = Number.isFinite(individual) && individual > 0 ? individual : layerScales.markers;
          overrideObjectScale(marker, factor);
        }
        overrideChildrenScale(layerGuideGroup, layerScales.layer_frames);
      }

      renderSceneView(camera, { refreshClipping: false });
      const out = document.createElement('canvas');
      out.width = targetW;
      out.height = targetH;
      const outCtx = out.getContext('2d');
      if (!outCtx) throw Error('captureView needs a 2D canvas context.');
      outCtx.drawImage(renderer.domElement, 0, 0, targetW, targetH);
      const probesVisible = typeof showProbes === 'boolean' ? showProbes : resultProbeOverlaysVisible;
      const pointLabelsVisible = typeof showProbeLabels === 'boolean' ? showProbeLabels : resultProbeLabelsVisible;
      const annotationsVisible = typeof showAnnotations === 'boolean' ? showAnnotations : studyAnnotationsVisible;
      const isPresetView = Boolean(direction);
      const labels = collectCaptureLabels(camera, { width: targetW, height: targetH }, {
        probesVisible,
        pointLabelsVisible,
        annotationsVisible,
        cullOccluded: isPresetView,
        hiddenSweeps: parallelSweeps,
      });
      const modelBox = computeProjectedModelBox(camera, { width: targetW, height: targetH });
      const axisQuaternion = camera.quaternion.toArray();
      return { canvas: out, width: targetW, height: targetH, axisQuaternion, labels, modelBox, isPreset: isPresetView };
    } finally {
      for (const [object, visible] of savedVisibility) object.visible = visible;
      for (const [material, color] of savedColors) material.color.copy(color);
      for (const [object, scale] of savedScales) object.scale.copy(scale);
      for (const [material, resolution] of sweepResolutions) material.resolution.copy(resolution);
      camera.position.copy(prevCamera.position);
      camera.quaternion.copy(prevCamera.quaternion);
      camera.up.copy(prevCamera.up);
      camera.zoom = prevCamera.zoom;
      camera.left = prevCamera.left;
      camera.right = prevCamera.right;
      camera.top = prevCamera.top;
      camera.bottom = prevCamera.bottom;
      camera.near = prevCamera.near;
      camera.far = prevCamera.far;
      camera.updateProjectionMatrix();
      camera.projectionMatrix.copy(prevCamera.projection);
      camera.projectionMatrixInverse.copy(prevCamera.projectionInverse);
      controls.target.copy(prevTarget);
      renderer.setPixelRatio(prevPixelRatio);
      renderer.setSize(prevSize.x, prevSize.y, false);
      renderer.setClearColor(prevClear, prevClearAlpha);
      adaptiveContrast.resize();
      camera.updateMatrixWorld(true);
      const liveView = screensaver?.camera ?? camera;
      renderSceneView(liveView, { updateMarkers: true, refreshClipping: false });
      if (!screensaver) studyGizmo?.render(camera.quaternion.toArray());
      studyAnnotationsVisible = prevFlags.studyAnnotationsVisible;
      resultProbeOverlaysVisible = prevFlags.resultProbeOverlaysVisible;
      resultProbeLabelsVisible = prevFlags.resultProbeLabelsVisible;
      rigidWallSpec = prevFlags.rigidWallSpec;
      dirty = false;
    }
  }

  // --- deliberate click picking (never on raw pointermove) --------------
  const raycaster = new THREE.Raycaster();
  let down = null;
  // A marking-menu gesture owns the initiating right-button cycle end to end.
  // Its original pick is passed once, at pointerdown, to the menu consumer.
  let contextGesture = null; // { pointerId, kind: 'result' | 'reference' }
  let rejectedReferencePick = null; // selection owned by a consumer that opened no menu
  // Face inspection is a setup-only, frame-scheduled hover raycast. It never
  // scans geometry per pointer event and is disabled entirely for results.
  let faceHoverEnabled = false;
  let hoverPoint = null;
  let hoverFrame = 0;
  function hitFaceId(mesh, hit) {
    if (!hit || hit.faceIndex == null || !geometryState) return null;
    if (mesh === surfaceMesh && resultFocus) {
      const triangles = connectionOverlay?.solidGeometry === mesh.geometry
        ? connectionOverlay.solidTriangles
        : resultFocus.triangles;
      return geometryState.faceIds[triangles?.[hit.faceIndex] ?? resultFocus.triangles[hit.faceIndex]] ?? null;
    }
    const index = mesh.geometry?.index;
    const triIndex = index ? Math.floor(index.array[hit.faceIndex * 3] / 3) : hit.faceIndex;
    return geometryState.faceIds[triIndex] ?? null;
  }
  function intersectSetupSurface() {
    if (!surfaceMesh) return null;
    if (surfaceMesh.visible) {
      const [solidHit] = raycaster.intersectObject(surfaceMesh, false);
      if (solidHit && solidHit.faceIndex != null) {
        return { hit: solidHit, faceId: hitFaceId(surfaceMesh, solidHit) };
      }
    }
    const ghost = connectionOverlay?.ghostMesh;
    if (ghost?.visible) {
      const [ghostHit] = raycaster.intersectObject(ghost, false);
      if (ghostHit && ghostHit.faceIndex != null) {
        return { hit: ghostHit, faceId: hitFaceId(ghost, ghostHit) };
      }
    }
    return null;
  }
  function intersectReferenceEdge(rect, maxDistance = Infinity) {
    if (!referenceElementGroup) return null;
    raycaster.params.Line.threshold = clickSlopWorld(rect);
    let edgeHit = null;
    for (const line of referenceElementGroup.children) {
      const [hit] = raycaster.intersectObject(line, false);
      if (hit && hit.distance <= maxDistance && (!edgeHit || hit.distance < edgeHit.distance)) {
        edgeHit = { id: line.userData.edgeId, hit };
      }
    }
    return edgeHit;
  }
  function reportHoveredFace() {
    hoverFrame = 0;
    if (!faceHoverEnabled || !geometryState || !surfaceMesh ||
        (!surfaceMesh.visible && !connectionOverlay?.ghostMesh?.visible)) {
      setSetupEdgeHover(null);
      onReferenceHover(null);
      onFaceHover(null);
      return;
    }
    const rect = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(
      new THREE.Vector2(
        ((hoverPoint.x - rect.left) / rect.width) * 2 - 1,
        1 - ((hoverPoint.y - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    const result = intersectSetupSurface();
    if (referencePicking.enabled) {
      const mode = referencePicking.mode;
      if (mode === 'edge' || mode === 'mixed') {
        const edgeDepthTol = Math.max(clickSlopWorld(rect) * 1.5, geometryState.sourceDiag * 0.004);
        const maxDist = mode === 'mixed' && result?.hit ? result.hit.distance + edgeDepthTol : Infinity;
        const edgeHit = intersectReferenceEdge(rect, maxDist);
        if (edgeHit) {
          setSetupFaceHover(null);
          setSetupEdgeHover(edgeHit.id);
          onReferenceHover({ kind: 'edge', edgeId: edgeHit.id });
          return;
        }
      }
      setSetupEdgeHover(null);
      if (mode === 'edge') {
        onReferenceHover(null);
        onFaceHover(null);
        return;
      }
      const faceId = result?.faceId ?? null;
      onReferenceHover(faceId != null ? { kind: 'face', faceId } : null);
      onFaceHover(faceId);
      return;
    }
    setSetupEdgeHover(null);
    onFaceHover(result?.faceId ?? null);
  }
  function scheduleFaceHover(event) {
    if (screensaver || !faceHoverEnabled) return;
    if (down) {
      setSetupEdgeHover(null);
      onReferenceHover(null);
      onFaceHover(null);
      return;
    }
    hoverPoint = { x: event.clientX, y: event.clientY };
    if (!hoverFrame) hoverFrame = requestAnimationFrame(reportHoveredFace);
  }
  function hitTestResultSweepRung(clientX, clientY) {
    if (!resultSweepHoverHandler || !resultProbeVisuals.length) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    const thresholdSq = 10 * 10;
    let best = null;
    let bestDistSq = thresholdSq;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    for (const item of resultProbeVisuals) {
      const sv = item.sweepVisual;
      if (!sv) continue;
      for (let i = 0; i < sv.stations.length; i++) {
        const st = sv.stations[i];
        a.set(st.datum[0], st.datum[1], st.datum[2]);
        b.set(
          st.endUndeformed[0] + st.endDisplacement[0] * exaggeration,
          st.endUndeformed[1] + st.endDisplacement[1] * exaggeration,
          st.endUndeformed[2] + st.endDisplacement[2] * exaggeration,
        );
        modelRoot.localToWorld(a).project(camera);
        modelRoot.localToWorld(b).project(camera);
        if ((a.z < -1 || a.z > 1) && (b.z < -1 || b.z > 1)) continue;
        const ax = rect.left + (a.x + 1) * 0.5 * rect.width;
        const ay = rect.top + (1 - a.y) * 0.5 * rect.height;
        const bx = rect.left + (b.x + 1) * 0.5 * rect.width;
        const by = rect.top + (1 - b.y) * 0.5 * rect.height;
        const abx = bx - ax;
        const aby = by - ay;
        const lenSq = abx * abx + aby * aby;
        const t = lenSq > 1e-6
          ? Math.max(0, Math.min(1, ((clientX - ax) * abx + (clientY - ay) * aby) / lenSq))
          : 0;
        const px = ax + abx * t;
        const py = ay + aby * t;
        const dSq = (clientX - px) ** 2 + (clientY - py) ** 2;
        if (dSq <= bestDistSq) {
          bestDistSq = dSq;
          best = { x: px, y: py, axis: sv.axis, station: st, isMin: i === sv.minIndex };
        }
      }
    }
    return best;
  }

  function projectResultProbeMesh(mesh, view, rect) {
    if (!mesh || !rect.width || !rect.height) return false;
    mesh.getWorldPosition(resultProbeProjection);
    resultProbeProjection.applyMatrix4(view.matrixWorldInverse);
    if (resultProbeProjection.z >= 0) return false; // behind the camera
    resultProbeProjection.applyMatrix4(view.projectionMatrix);
    const { x, y, z } = resultProbeProjection;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || z < -1 || z > 1) return false;
    const screenX = (x + 1) * 0.5 * rect.width;
    const screenY = (1 - y) * 0.5 * rect.height;
    if (screenX < 0 || screenX > rect.width || screenY < 0 || screenY > rect.height) return false;
    resultProbeProjection.set(screenX, screenY, z);
    return true;
  }

  const resultProbeCenterProjection = new THREE.Vector3();
  const sweepLabelStartProjection = new THREE.Vector3();
  const sweepLabelEndProjection = new THREE.Vector3();
  const sweepLabelMidProjection = new THREE.Vector3();
  const sweepLabelTeethProjection = new THREE.Vector3();

  function projectLocalPoint(localVec, view, rect, out) {
    if (!rect.width || !rect.height) return false;
    out.copy(localVec).applyMatrix4(modelRoot.matrixWorld);
    out.applyMatrix4(view.matrixWorldInverse);
    if (out.z >= 0) return false;
    out.applyMatrix4(view.projectionMatrix);
    const { x, y, z } = out;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || z < -1 || z > 1) return false;
    const screenX = (x + 1) * 0.5 * rect.width;
    const screenY = (1 - y) * 0.5 * rect.height;
    if (screenX < 0 || screenX > rect.width || screenY < 0 || screenY > rect.height) return false;
    out.set(screenX, screenY, z);
    return true;
  }

  /**
   * Project the same active probe/annotation text that the live DOM marker layer
   * owns, but return export-space coordinates instead of touching live labels.
   * The caller supplies effective visibility so capture overrides never mutate
   * the retained visibility flags.
   */
  /** Choose the physical sweep spine endpoint matching `top` (min) or `bottom` (max) along the comb's dominant study axis so the label never jumps ends when the camera rotates. */
  function chooseSweepLabelEndpoint(spineStart, spineEnd, vAlign) {
    const dx = Math.abs(spineEnd[0] - spineStart[0]);
    const dy = Math.abs(spineEnd[1] - spineStart[1]);
    const dz = Math.abs(spineEnd[2] - spineStart[2]);
    const axis = dx >= dy && dx >= dz ? 0 : dy >= dz ? 1 : 2;
    const minEnd = spineStart[axis] <= spineEnd[axis] ? spineStart : spineEnd;
    const maxEnd = spineStart[axis] <= spineEnd[axis] ? spineEnd : spineStart;
    return vAlign === 'top' ? minEnd : maxEnd;
  }

  /** Project the displayed AABB corners into export canvas pixel coordinates. */
  function computeProjectedModelBox(view, rect) {
    const bounds = geometryState?.displayBounds ?? geometryState?.bounds;
    if (!bounds) return null;
    let xs, ys, zs;
    if (Array.isArray(bounds) && bounds.length === 6) {
      xs = [bounds[0], bounds[3]];
      ys = [bounds[1], bounds[4]];
      zs = [bounds[2], bounds[5]];
    } else if (bounds.min && bounds.max) {
      xs = [bounds.min.x ?? bounds.min[0], bounds.max.x ?? bounds.max[0]];
      ys = [bounds.min.y ?? bounds.min[1], bounds.max.y ?? bounds.max[1]];
      zs = [bounds.min.z ?? bounds.min[2], bounds.max.z ?? bounds.max[2]];
    } else if (Array.isArray(bounds[0]) && Array.isArray(bounds[1])) {
      xs = [bounds[0][0], bounds[1][0]];
      ys = [bounds[0][1], bounds[1][1]];
      zs = [bounds[0][2], bounds[1][2]];
    } else {
      return null;
    }
    const corner = new THREE.Vector3();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const x of xs) {
      for (const y of ys) {
        for (const z of zs) {
          corner.set(x, y, z);
          if (modelRoot) corner.applyMatrix4(modelRoot.matrixWorld);
          corner.project(view);
          const sx = (corner.x + 1) * 0.5 * rect.width;
          const sy = (1 - corner.y) * 0.5 * rect.height;
          if (sx < minX) minX = sx;
          if (sx > maxX) maxX = sx;
          if (sy < minY) minY = sy;
          if (sy > maxY) maxY = sy;
        }
      }
    }
    if (!Number.isFinite(minX)) return null;
    return {
      minX, minY, maxX, maxY,
      w: Math.max(1, maxX - minX),
      h: Math.max(1, maxY - minY),
      cx: (minX + maxX) * 0.5,
      cy: (minY + maxY) * 0.5,
    };
  }

  /** Orthographic occlusion test: returns false when `surfaceMesh` blocks `worldPoint` from `view`. */
  function isPointVisibleInCaptureView(worldPoint, view) {
    if (!surfaceMesh?.visible || !worldPoint) return true;
    const camDir = new THREE.Vector3();
    view.getWorldDirection(camDir).normalize();
    const diag = Math.max(1e-3, geometryState?.diag ?? 100);
    const origin = worldPoint.clone().addScaledVector(camDir, -diag * 4);
    const distToPoint = origin.distanceTo(worldPoint);
    const ray = new THREE.Raycaster(origin, camDir, 0, distToPoint + diag * 0.1);
    const hits = ray.intersectObject(surfaceMesh, false);
    if (!hits.length) return true;
    // Allow a small tolerance so points resting on a front-facing face or edge are never falsely culled.
    const epsilon = Math.max(0.05, diag * 0.012);
    return hits[0].distance >= distToPoint - epsilon;
  }

  /** True when the camera looks nearly straight up or down a sweep comb's spine axis. */
  function isCameraParallelToSweepSpine(sv, view) {
    if (!sv?.spineStart || !sv?.spineEnd) return false;
    const spineDir = new THREE.Vector3(
      sv.spineEnd[0] - sv.spineStart[0],
      sv.spineEnd[1] - sv.spineStart[1],
      sv.spineEnd[2] - sv.spineStart[2],
    );
    if (spineDir.lengthSq() < 1e-12) return false;
    if (modelRoot) spineDir.transformDirection(modelRoot.matrixWorld);
    else spineDir.normalize();
    const camDir = new THREE.Vector3();
    view.getWorldDirection(camDir).normalize();
    return Math.abs(camDir.dot(spineDir)) > 0.96;
  }

  function collectCaptureLabels(view, rect, { probesVisible, pointLabelsVisible, annotationsVisible, cullOccluded = false, hiddenSweeps = null }) {
    const labels = [];
    const centerProjection = new THREE.Vector3();
    const startProjection = new THREE.Vector3();
    const endProjection = new THREE.Vector3();
    const midProjection = new THREE.Vector3();
    const teethProjection = new THREE.Vector3();
    let centerX = rect.width * 0.5;
    let centerY = rect.height * 0.5;
    if (geometryState?.center) {
      centerProjection.copy(geometryState.center).project(view);
      if (Number.isFinite(centerProjection.x) && Number.isFinite(centerProjection.y)) {
        centerX = (centerProjection.x + 1) * 0.5 * rect.width;
        centerY = (1 - centerProjection.y) * 0.5 * rect.height;
      }
    }

    const layoutSnapshot = resultProbeMarkerLayer.getLayoutSnapshot?.() ?? new Map();
    function addLabel(item, anchorX, anchorY, { isAnnotation = false, flush = false, vAlign = 'center', flipLeft: preferredFlip } = {}) {
      const name = typeof item.displayName === 'string' ? item.displayName : '';
      const lines = Array.isArray(item.labelLines)
        ? item.labelLines.filter((line) => typeof line === 'string')
        : [];
      if (!name && !lines.some((line) => line.length)) return;
      const textScale = Number(isAnnotation
        ? (style.annotation_text_scale ?? style.global_text_scale ?? 1)
        : flush
          ? (style.sweep_text_scale ?? style.global_text_scale ?? 1)
          : (style.result_probe_text_scale ?? style.global_text_scale ?? 1)) || 1;
      const longest = Math.max(8, name.length, ...lines.map((line) => line.length));
      const labelWidth = Math.max(72, Math.min(rect.width * 0.45, longest * 7 * textScale + 20));
      const labelHeight = Math.max(24, 16 + lines.length * 15 * textScale);
      const titleHalfHeight = 8 * textScale;
      const snap = layoutSnapshot.get(item);
      let flipLeft = typeof preferredFlip === 'boolean' ? preferredFlip : anchorX < centerX;
      let x;
      let y;
      if (flush) {
        x = flipLeft ? anchorX - 6 - labelWidth : anchorX + 6;
        y = vAlign === 'top'
          ? anchorY
          : vAlign === 'bottom'
            ? anchorY - labelHeight
            : anchorY - labelHeight * 0.5;
      } else if (!cullOccluded && snap?.manual) {
        const sx = snap.hostWidth > 0 ? rect.width / snap.hostWidth : 1;
        const sy = snap.hostHeight > 0 ? rect.height / snap.hostHeight : 1;
        x = anchorX + snap.manual.dx * sx;
        y = anchorY + snap.manual.dy * sy;
        flipLeft = (x + labelWidth * 0.5) < anchorX;
      } else {
        const dirX = snap?.lastQ?.dirX;
        const dirY = snap?.lastQ?.dirY;
        if (dirX === -1 || dirX === 1) flipLeft = dirX < 0;
        const showLeader = isAnnotation
          ? style.annotation_leader !== false
          : style.result_probe_leader !== false;
        const leaderLength = Number(isAnnotation
          ? (style.annotation_leader_length ?? 1)
          : (style.result_probe_leader_length ?? 1)) || 1;
        if (showLeader) {
          const arm = 48 * leaderLength;
          const stem = 56 * leaderLength;
          const signY = (dirY === -1 || dirY === 1) ? dirY : (anchorY < centerY ? -1 : 1);
          x = flipLeft ? anchorX - arm - 4 - labelWidth : anchorX + arm + 4;
          y = anchorY + signY * stem - titleHalfHeight;
        } else {
          x = flipLeft ? anchorX - 10 - labelWidth : anchorX + 10;
          y = anchorY - 10 - titleHalfHeight;
        }
      }
      const maxX = Math.max(8, rect.width - labelWidth - 8);
      const maxY = Math.max(8, rect.height - labelHeight - 8);
      labels.push({
        id: item.id ?? item.probeId ?? name,
        x: Math.round(Math.max(8, Math.min(maxX, x))),
        y: Math.round(Math.max(8, Math.min(maxY, y))),
        anchorX: Math.round(anchorX),
        anchorY: Math.round(anchorY),
        name,
        lines,
        color: typeof item.color === 'string' ? item.color : '',
        isAnnotation,
        flipLeft,
        vAlign,
      });
    }

    const anchorWorld = new THREE.Vector3();
    if (probesVisible && pointLabelsVisible) {
      for (const item of resultProbeVisuals) {
        if (item.kind !== 'point' || item.preview) continue;
        if (hiddenSweeps?.has(item)) continue;
        const targetMesh = item.endMesh || item.startMesh;
        if (!targetMesh?.visible || !projectResultProbeMesh(targetMesh, view, rect)) continue;
        if (cullOccluded) {
          targetMesh.getWorldPosition(anchorWorld);
          if (!isPointVisibleInCaptureView(anchorWorld, view)) continue;
        }
        addLabel(item, resultProbeProjection.x, resultProbeProjection.y);
      }
    }
    if (probesVisible) {
      for (const item of resultProbeVisuals) {
        if (item.kind !== 'sweep' || item.preview || !item.sweepVisual) continue;
        if (hiddenSweeps?.has(item)) continue;
        const sv = item.sweepVisual;
        const vAlign = item.labelAlign === 'top' || item.labelAlign === 'bottom' ? item.labelAlign : 'center';
        let sx = 0, sy = 0;
        let projected = false;
        if (vAlign !== 'center' && sv.spineStart && sv.spineEnd) {
          const target = chooseSweepLabelEndpoint(sv.spineStart, sv.spineEnd, vAlign);
          startProjection.set(target[0], target[1], target[2]);
          if (cullOccluded) {
            anchorWorld.copy(startProjection);
            if (modelRoot) anchorWorld.applyMatrix4(modelRoot.matrixWorld);
            if (!isPointVisibleInCaptureView(anchorWorld, view)) continue;
          }
          if (projectLocalPoint(startProjection, view, rect, startProjection)) {
            sx = startProjection.x;
            sy = startProjection.y;
            projected = true;
          }
        } else if (sv.spineMid) {
          midProjection.set(sv.spineMid[0], sv.spineMid[1], sv.spineMid[2]);
          if (cullOccluded) {
            anchorWorld.copy(midProjection);
            if (modelRoot) anchorWorld.applyMatrix4(modelRoot.matrixWorld);
            if (!isPointVisibleInCaptureView(anchorWorld, view)) continue;
          }
          if (projectLocalPoint(midProjection, view, rect, midProjection)) {
            sx = midProjection.x;
            sy = midProjection.y;
            projected = true;
          }
        }
        if (!projected) continue;
        let flipLeft;
        if (sv.stations?.length) {
          let tx = 0, ty = 0, tz = 0;
          for (const station of sv.stations) {
            tx += station.endUndeformed[0] + station.endDisplacement[0] * exaggeration;
            ty += station.endUndeformed[1] + station.endDisplacement[1] * exaggeration;
            tz += station.endUndeformed[2] + station.endDisplacement[2] * exaggeration;
          }
          const inverse = 1 / sv.stations.length;
          teethProjection.set(tx * inverse, ty * inverse, tz * inverse);
          if (projectLocalPoint(teethProjection, view, rect, teethProjection))
            flipLeft = teethProjection.x - sx >= 0;
        }
        addLabel(item, sx, sy, { flush: true, vAlign, flipLeft });
      }
    }
    if (annotationsVisible) {
      for (const item of studyAnnotationVisuals) {
        if (!item.visible || !item.mesh?.visible || !projectResultProbeMesh(item.mesh, view, rect)) continue;
        if (cullOccluded) {
          item.mesh.getWorldPosition(anchorWorld);
          if (!isPointVisibleInCaptureView(anchorWorld, view)) continue;
        }
        addLabel(item, resultProbeProjection.x, resultProbeProjection.y, { isAnnotation: true });
      }
    }
    return labels;
  }

  function updateResultProbeMarkers(view) {
    const rect = renderer.domElement.getBoundingClientRect();
    let modelCenter = null;
    if (geometryState?.center && rect.width > 0 && rect.height > 0) {
      resultProbeCenterProjection.copy(geometryState.center).project(view);
      if (Number.isFinite(resultProbeCenterProjection.x) && Number.isFinite(resultProbeCenterProjection.y)) {
        modelCenter = {
          x: (resultProbeCenterProjection.x * 0.5 + 0.5) * rect.width,
          y: (-resultProbeCenterProjection.y * 0.5 + 0.5) * rect.height,
        };
      }
    }
    const leaders = resultProbeMarkerLayer.update((item) => {
      if (item.isSweepLabel && item.sweepVisual?.spineMid) {
        const sv = item.sweepVisual;
        const vAlign = item.labelAlign === 'top' || item.labelAlign === 'bottom' ? item.labelAlign : 'center';
        let sx, sy;
        if (vAlign !== 'center' && sv.spineStart && sv.spineEnd) {
          const target = chooseSweepLabelEndpoint(sv.spineStart, sv.spineEnd, vAlign);
          sweepLabelStartProjection.set(target[0], target[1], target[2]);
          if (projectLocalPoint(sweepLabelStartProjection, view, rect, sweepLabelStartProjection)) {
            sx = sweepLabelStartProjection.x;
            sy = sweepLabelStartProjection.y;
          } else {
            return null;
          }
        } else {
          sweepLabelMidProjection.set(sv.spineMid[0], sv.spineMid[1], sv.spineMid[2]);
          if (!projectLocalPoint(sweepLabelMidProjection, view, rect, sweepLabelMidProjection)) return null;
          sx = sweepLabelMidProjection.x;
          sy = sweepLabelMidProjection.y;
        }
        // Place stacked Max/Avg on the opposite side of the datum line from the comb teeth.
        let flipLeft = true;
        if (sv.stations?.length) {
          let tx = 0, ty = 0, tz = 0;
          for (const st of sv.stations) {
            tx += st.endUndeformed[0] + st.endDisplacement[0] * exaggeration;
            ty += st.endUndeformed[1] + st.endDisplacement[1] * exaggeration;
            tz += st.endUndeformed[2] + st.endDisplacement[2] * exaggeration;
          }
          const inv = 1 / sv.stations.length;
          sweepLabelTeethProjection.set(tx * inv, ty * inv, tz * inv)
            .applyMatrix4(modelRoot.matrixWorld)
            .project(view);
          if (Number.isFinite(sweepLabelTeethProjection.x)) {
            const teethScreenX = (sweepLabelTeethProjection.x + 1) * 0.5 * rect.width;
            flipLeft = (teethScreenX - sx) >= 0;
          }
        }
        return { x: sx, y: sy, flipLeft, vAlign, flush: true };
      }
      const targetMesh = item.endMesh || item.mesh;
      if (!targetMesh || !projectResultProbeMesh(targetMesh, view, rect)) return null;
      return { x: resultProbeProjection.x, y: resultProbeProjection.y, ndcZ: resultProbeProjection.z };
    }, { modelCenter });
    resultProbeLeaders.update(leaders, rect.width, rect.height, style);
    if (!resultProbeOverlaysVisible || screensaver || activeProbeDrag || activeProbePlacement || down || !resultProbeHoverPoint) {
      resultProbeMarkerLayer.hideTooltip();
      return;
    }
    const hit = hitTestResultProbe(resultProbeHoverPoint.x, resultProbeHoverPoint.y, {
      view,
      pointsOnly: true,
      requireHandler: false,
    });
    resultProbeMarkerLayer.showTooltip(hit?.item ?? null, hit ? { x: hit.x, y: hit.y } : null);
  }

  function hitTestResultProbe(clientX, clientY, { view = camera, pointsOnly = false, requireHandler = true } = {}) {
    if (!resultProbeVisuals.length || (requireHandler && !resultProbeDragHandler)) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    view.updateMatrixWorld();
    const thresholdPx = 13;
    let best = null;
    let bestDistSq = thresholdPx * thresholdPx;
    for (const item of resultProbeVisuals) {
      if (item.preview || (requireHandler && item.id == null) || (pointsOnly && item.kind !== 'point') ||
          (item.kind === 'point' && !resultProbeOverlaysVisible)) continue;
      const candidates = item.endMesh
        ? [['end', item.endMesh], ['start', item.startMesh]]
        : [['start', item.startMesh]];
      for (const [side, mesh] of candidates) {
        if (!mesh.visible || !projectResultProbeMesh(mesh, view, rect)) continue;
        const sx = rect.left + resultProbeProjection.x;
        const sy = rect.top + resultProbeProjection.y;
        const dSq = (clientX - sx) ** 2 + (clientY - sy) ** 2;
        if (dSq <= bestDistSq) {
          bestDistSq = dSq;
          best = { item, side, x: resultProbeProjection.x, y: resultProbeProjection.y };
        }
      }
    }
    return best;
  }

  function projectPointerToPlaneLocal(clientX, clientY, anchorLocal, lockAxis = null) {
    const rect = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(
      new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    const anchorWorld = modelRoot.localToWorld(new THREE.Vector3(...anchorLocal));
    const camDir = new THREE.Vector3();
    camera.getWorldDirection(camDir);
    let plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camDir, anchorWorld);
    if (lockAxis !== null) {
      const axisVec = new THREE.Vector3(lockAxis === 0 ? 1 : 0, lockAxis === 1 ? 1 : 0, lockAxis === 2 ? 1 : 0);
      axisVec.applyQuaternion(modelRoot.quaternion).normalize();
      if (Math.abs(axisVec.dot(camDir)) > 0.2) {
        plane = new THREE.Plane().setFromNormalAndCoplanarPoint(axisVec, anchorWorld);
      }
    }
    const worldPt = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(plane, worldPt)) return anchorLocal.slice();
    return modelRoot.worldToLocal(worldPt).toArray();
  }

  function pickUnloadedSurfaceLocal(clientX, clientY) {
    const rect = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(
      new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    const undeformedMesh = ensureUndeformedRayMesh();
    const [surfaceHit] = undeformedMesh ? raycaster.intersectObject(undeformedMesh, false) : [];
    const faceId = surfaceHit && surfaceHit.faceIndex != null
      ? (geometryState?.faceIds?.[surfaceHit.faceIndex] ?? null)
      : null;

    // Gentle edge magnet on visible unloaded outlines (~6 px), never stealing from behind the front face.
    let edgeHit = null;
    if (setupEdgeLines && setupEdgeLines.visible) {
      const prevThreshold = raycaster.params.Line.threshold;
      raycaster.params.Line.threshold = clickSlopWorld(rect) * 1.1;
      [edgeHit] = raycaster.intersectObject(setupEdgeLines, false);
      raycaster.params.Line.threshold = prevThreshold;
    }
    const depthTol = geometryState ? Math.max(clickSlopWorld(rect) * 1.5, geometryState.diag * 0.008) : 1;
    if (edgeHit && (!surfaceHit || edgeHit.distance <= surfaceHit.distance + depthTol)) {
      return {
        point: modelRoot.worldToLocal(edgeHit.point.clone()).toArray(),
        faceId,
      };
    }
    if (surfaceHit) {
      return {
        point: modelRoot.worldToLocal(surfaceHit.point.clone()).toArray(),
        faceId,
      };
    }
    return null;
  }

  function computeProbeDragUpdate(dragState, clientX, clientY, altKey) {
    const independent = !dragState.linked || Boolean(altKey);
    const lockAxis = probeDragLockAxis;
    if (!independent) {
      const hit = pickResultSurfacePoint({ clientX, clientY });
      if (!hit) {
        clearUnloadedDragGhost();
        return null;
      }
      if (dragState.side === 'start') setUnloadedDragFaceGhost(hit.faceId ?? null);
      else clearUnloadedDragGhost();
      const undeformed = hit.undeformed.slice();
      const disp = hit.displacement.slice();
      if (lockAxis !== null) {
        undeformed[lockAxis] = dragState.originStart[lockAxis];
        disp[lockAxis] = 0;
      }
      return {
        linked: true,
        lockAxis,
        undeformed,
        endUndeformed: undeformed,
        endDisplacement: disp,
        endFaceId: hit.faceId,
        fieldValue: hit.fieldValue,
      };
    }

    if (dragState.side === 'end') {
      clearUnloadedDragGhost();
      const other = dragState.undeformed;
      const hit = pickResultSurfacePoint({ clientX, clientY });
      if (hit) {
        const endUndeformed = hit.undeformed.slice();
        const endDisplacement = hit.displacement.slice();
        if (lockAxis !== null) {
          const trueEnd = endUndeformed[lockAxis] + endDisplacement[lockAxis];
          endUndeformed[lockAxis] += other[lockAxis] - trueEnd;
        }
        return {
          linked: false,
          lockAxis,
          undeformed: other,
          endUndeformed,
          endDisplacement,
          endFaceId: hit.faceId,
          fieldValue: hit.fieldValue,
        };
      }
      const anchor = [
        dragState.endUndeformed[0] + dragState.endDisplacement[0] * exaggeration,
        dragState.endUndeformed[1] + dragState.endDisplacement[1] * exaggeration,
        dragState.endUndeformed[2] + dragState.endDisplacement[2] * exaggeration,
      ];
      if (lockAxis !== null) anchor[lockAxis] = other[lockAxis];
      const pt = projectPointerToPlaneLocal(clientX, clientY, anchor, lockAxis);
      if (lockAxis !== null) pt[lockAxis] = other[lockAxis];
      return {
        linked: false,
        lockAxis,
        undeformed: other,
        endUndeformed: pt,
        endDisplacement: [0, 0, 0],
        fieldValue: null,
      };
    }

    // Dragging the unloaded start dot independently: glide on the full undeformed
    // exterior surface with a gentle edge magnet on the unloaded outline, and
    // ghost only the single CAD face under the pointer.
    const endTrue = [
      dragState.endUndeformed[0] + dragState.endDisplacement[0],
      dragState.endUndeformed[1] + dragState.endDisplacement[1],
      dragState.endUndeformed[2] + dragState.endDisplacement[2],
    ];
    const unloadedHit = pickUnloadedSurfaceLocal(clientX, clientY);
    setUnloadedDragFaceGhost(unloadedHit?.faceId ?? null);
    const anchor = dragState.undeformed.slice();
    if (lockAxis !== null) anchor[lockAxis] = endTrue[lockAxis];
    const pt = unloadedHit?.point ?? projectPointerToPlaneLocal(clientX, clientY, anchor, lockAxis);
    if (lockAxis !== null) pt[lockAxis] = endTrue[lockAxis];
    return {
      linked: false,
      lockAxis,
      undeformed: pt,
      datumFaceId: unloadedHit?.faceId ?? null,
      endUndeformed: dragState.endUndeformed,
      endDisplacement: dragState.endDisplacement,
      fieldValue: null,
    };
  }

  function finishProbeDrag(pointerId, outcome = 'end') {
    if (!activeProbeDrag) return;
    const ended = activeProbeDrag;
    activeProbeDrag = null;
    probeDragLockAxis = null;
    clearUnloadedDragGhost();
    controls.enabled = ended.controlsEnabled;
    renderer.domElement.style.cursor = resultProbePlacementHandler ? 'crosshair' : '';
    if (pointerId != null) {
      try { renderer.domElement.releasePointerCapture(pointerId); } catch {}
    }
    window.removeEventListener('keydown', onProbeDragKeyDown);
    window.removeEventListener('keyup', onProbeDragKeyUp);
    if (outcome === 'click') {
      resultProbeDragHandler?.({ type: 'click', id: ended.id, side: ended.side });
    } else if (ended.moved) {
      resultProbeDragHandler?.({ type: 'end', id: ended.id, side: ended.side, lockAxis: null });
    }
    if (outcome !== 'click' && ended.moved) invalidate();
  }

  function startProbeDrag() {
    if (!activeProbeDrag || activeProbeDrag.moved) return;
    activeProbeDrag.moved = true;
    resultProbeDragHandler?.({
      type: 'start',
      id: activeProbeDrag.id,
      side: activeProbeDrag.side,
      linked: activeProbeDrag.linked,
      lockAxis: probeDragLockAxis,
    });
  }

  function moveProbeDrag(event) {
    if (!activeProbeDrag) return;
    activeProbeDrag.lastX = event.clientX;
    activeProbeDrag.lastY = event.clientY;
    activeProbeDrag.altKey = event.altKey;
    const update = computeProbeDragUpdate(activeProbeDrag, event.clientX, event.clientY, event.altKey);
    if (!update) return;
    activeProbeDrag.linked = update.linked;
    activeProbeDrag.undeformed = update.undeformed;
    activeProbeDrag.endUndeformed = update.endUndeformed;
    activeProbeDrag.endDisplacement = update.endDisplacement;
    resultProbeDragHandler?.({ type: 'move', id: activeProbeDrag.id, side: activeProbeDrag.side, ...update });
  }

  function axisFromKey(key) {
    const k = String(key || '').toLowerCase();
    return k === 'x' ? 0 : k === 'y' ? 1 : k === 'z' ? 2 : null;
  }

  function onProbeDragKeyDown(event) {
    if (!activeProbeDrag) return;
    const axis = axisFromKey(event.key);
    if (axis === null || probeDragLockAxis === axis) return;
    event.preventDefault();
    probeDragLockAxis = axis;
    if (!activeProbeDrag.moved) return;
    const update = computeProbeDragUpdate(activeProbeDrag, activeProbeDrag.lastX, activeProbeDrag.lastY, activeProbeDrag.altKey);
    if (update) {
      activeProbeDrag.linked = update.linked;
      activeProbeDrag.undeformed = update.undeformed;
      activeProbeDrag.endUndeformed = update.endUndeformed;
      activeProbeDrag.endDisplacement = update.endDisplacement;
      resultProbeDragHandler?.({ type: 'move', id: activeProbeDrag.id, side: activeProbeDrag.side, ...update });
    }
  }

  function onProbeDragKeyUp(event) {
    if (!activeProbeDrag) return;
    const axis = axisFromKey(event.key);
    if (axis === null || probeDragLockAxis !== axis) return;
    probeDragLockAxis = null;
    if (!activeProbeDrag.moved) return;
    const update = computeProbeDragUpdate(activeProbeDrag, activeProbeDrag.lastX, activeProbeDrag.lastY, activeProbeDrag.altKey);
    if (update) {
      activeProbeDrag.linked = update.linked;
      activeProbeDrag.undeformed = update.undeformed;
      activeProbeDrag.endUndeformed = update.endUndeformed;
      activeProbeDrag.endDisplacement = update.endDisplacement;
      resultProbeDragHandler?.({ type: 'move', id: activeProbeDrag.id, side: activeProbeDrag.side, ...update });
    }
  }

  function finishContextGesture() {
    contextGesture = null;
  }

  function finishResultProbePlacement(event) {
    const placement = activeProbePlacement;
    if (!placement || (event?.pointerId != null && event.pointerId !== placement.pointerId)) return;
    activeProbePlacement = null;
    controls.enabled = placement.controlsEnabled;
    try { renderer.domElement.releasePointerCapture(placement.pointerId); } catch {}
  }

  // Placement owns one left-pointer cycle before OrbitControls, probe dragging,
  // or deliberate click picking can observe it. The mode itself stays active
  // until its consumer clears it, including after a surface hit.
  renderer.domElement.addEventListener('pointerdown', (event) => {
    if (!resultProbePlacementHandler || screensaver || event.button !== 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (activeProbePlacement) return;
    activeProbePlacement = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      controlsEnabled: controls.enabled,
    };
    controls.enabled = false;
    renderer.domElement.style.cursor = 'crosshair';
    try { renderer.domElement.setPointerCapture(event.pointerId); } catch {}
  }, { capture: true });

  renderer.domElement.addEventListener('pointermove', (event) => {
    const placement = activeProbePlacement;
    if (!placement || placement.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (Math.hypot(event.clientX - placement.startX, event.clientY - placement.startY) >= CLICK_LIMIT_PX)
      placement.moved = true;
  }, { capture: true });

  renderer.domElement.addEventListener('pointerup', (event) => {
    const placement = activeProbePlacement;
    if (!placement || placement.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const hit = placement.moved ? null : pickResultSurfacePoint(event);
    finishResultProbePlacement();
    if (!placement.moved) {
      resultProbePlacementHandler?.({
        anchor: { x: event.clientX, y: event.clientY },
        hit,
      });
    }
  }, { capture: true });

  renderer.domElement.addEventListener('pointercancel', (event) => {
    if (activeProbePlacement?.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    finishResultProbePlacement();
  }, { capture: true });
  renderer.domElement.addEventListener('lostpointercapture', (event) => {
    if (activeProbePlacement?.pointerId === event.pointerId) finishResultProbePlacement();
  });
  window.addEventListener('pointerup', finishResultProbePlacement);
  window.addEventListener('pointercancel', finishResultProbePlacement);
  window.addEventListener('blur', finishResultProbePlacement);
  window.addEventListener('blur', clearResultProbeHover);

  renderer.domElement.addEventListener('pointerdown', (event) => {
    contextGesture = null;
    rejectedReferencePick = null;
    if (screensaver || event.button !== 2) return;
    if (resultContextPickHandler && !event.ctrlKey) {
      const hit = pickResultSurfacePoint(event);
      // Only a surface hit can open an actionable radial gesture. Empty-space
      // right-drag remains entirely owned by the camera controls.
      if (!hit) return;
      const opened = resultContextPickHandler({
        anchor: { x: event.clientX, y: event.clientY },
        hit,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
      });
      if (opened) {
        event.preventDefault();
        event.stopImmediatePropagation();
        contextGesture = { pointerId: event.pointerId, kind: 'result' };
      }
      return;
    }
    // Orientation is the other radial-menu consumer. Ctrl+right remains the
    // established Face Workshop subdivision gesture; all unrelated controls
    // keep their existing pointer-up/camera behavior.
    if (referencePicking.enabled && !event.ctrlKey) {
      const pick = pickReferenceElement(event);
      if (pick.accepted) {
        event.preventDefault();
        event.stopImmediatePropagation();
        contextGesture = { pointerId: event.pointerId, kind: 'reference' };
      } else if (pick.selected) {
        // The consumer reported the invalid pick on pointer-down. Let camera
        // controls keep this gesture, but do not repeat the toast on pointer-up.
        rejectedReferencePick = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      }
    }
  }, { capture: true });

  renderer.domElement.addEventListener('pointermove', (event) => {
    if (!contextGesture || contextGesture.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });

  renderer.domElement.addEventListener('pointerup', (event) => {
    if (!contextGesture || contextGesture.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    finishContextGesture();
  }, { capture: true });

  renderer.domElement.addEventListener('pointercancel', (event) => {
    if (contextGesture?.pointerId === event.pointerId) finishContextGesture();
  }, { capture: true });
  // Release over a radial option is outside the canvas. Let the radial menu
  // observe that release first, then forget the gesture at the window boundary.
  window.addEventListener('pointerup', finishContextGesture);
  window.addEventListener('pointercancel', finishContextGesture);
  window.addEventListener('blur', finishContextGesture);

  renderer.domElement.addEventListener('pointerdown', (event) => {
    if (contextGesture || screensaver || event.button !== 0 || !resultProbeDragHandler) return;
    const hit = hitTestResultProbe(event.clientX, event.clientY);
    if (!hit) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clearResultProbeHover();
    activeProbeDrag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      id: hit.item.id,
      side: hit.side,
      linked: hit.item.linked && !event.altKey,
      altKey: event.altKey,
      originStart: hit.item.undeformed.slice(),
      undeformed: hit.item.undeformed.slice(),
      endUndeformed: hit.item.endUndeformed.slice(),
      endDisplacement: hit.item.endDisplacement.slice(),
      controlsEnabled: controls.enabled,
      lastX: event.clientX,
      lastY: event.clientY,
    };
    controls.enabled = false;
    renderer.domElement.style.cursor = 'grabbing';
    try { renderer.domElement.setPointerCapture(event.pointerId); } catch {}
    window.addEventListener('keydown', onProbeDragKeyDown);
    window.addEventListener('keyup', onProbeDragKeyUp);
  }, { capture: true });

  renderer.domElement.addEventListener('pointermove', (event) => {
    if (activeProbeDrag) {
      if (activeProbeDrag.pointerId !== event.pointerId) return;
      event.stopImmediatePropagation();
      if (!activeProbeDrag.moved) {
        if (Math.hypot(event.clientX - activeProbeDrag.startX, event.clientY - activeProbeDrag.startY) < CLICK_LIMIT_PX)
          return;
        startProbeDrag();
      }
      moveProbeDrag(event);
      return;
    }
    if (screensaver || resultProbePlacementHandler || down || !resultProbeVisuals.length) {
      clearResultProbeHover();
      return;
    }
    resultProbeHoverPoint = { x: event.clientX, y: event.clientY };
    const dotHit = resultProbeDragHandler ? hitTestResultProbe(event.clientX, event.clientY) : null;
    if (resultProbeDragHandler) renderer.domElement.style.cursor = dotHit ? 'grab' : '';
    const hoverHit = hitTestResultProbe(event.clientX, event.clientY, {
      pointsOnly: true,
      requireHandler: false,
    });
    resultProbeMarkerLayer.showTooltip(hoverHit?.item ?? null, hoverHit ? { x: hoverHit.x, y: hoverHit.y } : null);
    if (resultProbeDragHandler && resultSweepHoverHandler) {
      resultSweepHoverHandler(dotHit ? null : hitTestResultSweepRung(event.clientX, event.clientY));
    }
  }, { capture: true });

  renderer.domElement.addEventListener('pointerup', (event) => {
    if (!activeProbeDrag || activeProbeDrag.pointerId !== event.pointerId) return;
    event.stopImmediatePropagation();
    if (!activeProbeDrag.moved &&
        Math.hypot(event.clientX - activeProbeDrag.startX, event.clientY - activeProbeDrag.startY) >= CLICK_LIMIT_PX) {
      startProbeDrag();
      moveProbeDrag(event);
    }
    finishProbeDrag(event.pointerId, activeProbeDrag?.moved ? 'end' : 'click');
  }, { capture: true });

  renderer.domElement.addEventListener('pointercancel', (event) => {
    if (!activeProbeDrag || activeProbeDrag.pointerId !== event.pointerId) return;
    finishProbeDrag(event.pointerId);
  }, { capture: true });

  renderer.domElement.addEventListener('pointerdown', (event) => {
    clearResultProbeHover();
    if (screensaver || contextGesture) return;
    if (event.button === 1 && onFacePick) event.preventDefault();
    down = {
      pointerId: event.pointerId,
      x: event.clientX, y: event.clientY, button: event.button,
      ctrlKey: event.ctrlKey || event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey, moved: false,
      cameraPos: camera.position.clone(), targetPos: controls.target.clone(),
    };
    if (faceHoverEnabled) {
      setSetupEdgeHover(null);
      onReferenceHover(null);
      onFaceHover(null);
    }
  });
  renderer.domElement.addEventListener('pointermove', (event) => {
    if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) >= CLICK_LIMIT_PX)
      down.moved = true;
    scheduleFaceHover(event);
  });
  renderer.domElement.addEventListener('pointerleave', () => {
    clearResultProbeHover();
    if (resultSweepHoverHandler) resultSweepHoverHandler(null);
    if (hoverFrame) {
      cancelAnimationFrame(hoverFrame);
      hoverFrame = 0;
    }
    hoverPoint = null;
    if (faceHoverEnabled) {
      setSetupEdgeHover(null);
      onReferenceHover(null);
      onFaceHover(null);
    }
  });
  renderer.domElement.addEventListener('pointerup', (event) => {
    interacting = false; // belt-and-braces if a controls 'end' is missed
    const start = down;
    down = null;
    const rejectedPick = rejectedReferencePick?.pointerId === event.pointerId ? rejectedReferencePick : null;
    if (rejectedPick) rejectedReferencePick = null;
    if (!start || start.moved || start.button !== event.button) return;
    // A deliberate click (<6 px) must not nudge the camera or walk controls.target off the model center.
    camera.position.copy(start.cameraPos);
    controls.target.copy(start.targetPos);
    syncControlsImmediate();
    invalidate();
    if (rejectedPick && Math.hypot(event.clientX - rejectedPick.x, event.clientY - rejectedPick.y) < CLICK_LIMIT_PX) return;
    // A selectable connection-condition patch owns the deliberate left click
    // before any point-pick handler can claim it.
    if (start.button === 0 && pickConnectionPatch(event)) return;
    if (start.button === 0 && onPointPick) {
      onPointPick(pickOverlayPoint(event));
      return;
    }
    if (referencePicking.enabled) {
      // Reference selection owns deliberate left clicks; allow Ctrl + right-click
      // to fall through so face subdivision remains available during geometry edits.
      if (start.button === 0) {
        pickReferenceElement(event);
        return;
      }
      if (!(start.button === 2 && start.ctrlKey)) return;
    }
    const role = physicalRoleForGesture({ button: start.button }, true);
    if (!role || !surfaceMesh || (!surfaceMesh.visible && !connectionOverlay?.ghostMesh?.visible)) return;
    const rect = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(
      new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((event.clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    const result = intersectSetupSurface();
    if (!result || result.faceId == null) return;
    const { hit, faceId } = result;
    // The workflow owns the button's meaning. A click is distinct from a
    // middle/right drag, so camera gestures retain their existing behavior.
    if (onFacePick) onFacePick(faceId, {
      button: start.button, ctrlKey: start.ctrlKey, shiftKey: start.shiftKey, altKey: start.altKey,
      position: modelRoot.worldToLocal(hit.point.clone()).toArray(),
    });
    else onFaceSelect(faceId, role);
  });
  renderer.domElement.addEventListener('pointercancel', () => {
    clearResultProbeHover();
    down = null;
    rejectedReferencePick = null;
    interacting = false;
  });
  // Suppress the context menu on the canvas only; right-click picks a fix.
  renderer.domElement.addEventListener('contextmenu', (event) => event.preventDefault());

  function pickResultSurfacePoint(event) {
    if (!geometryState || !surfaceMesh || !surfaceMesh.visible || !positionAttribute || !nodeIndex) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(
      new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((event.clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    const [hit] = raycaster.intersectObject(surfaceMesh, false);
    if (!hit || !hit.face) return null;
    const { a, b, c } = hit.face;
    const vA = new THREE.Vector3().fromBufferAttribute(positionAttribute, a);
    const vB = new THREE.Vector3().fromBufferAttribute(positionAttribute, b);
    const vC = new THREE.Vector3().fromBufferAttribute(positionAttribute, c);
    const localHit = modelRoot.worldToLocal(hit.point.clone());
    const bary = new THREE.Vector3();
    if (!THREE.Triangle.getBarycoord(localHit, vA, vB, vC, bary)) bary.set(1 / 3, 1 / 3, 1 / 3);
    const wa = bary.x, wb = bary.y, wc = bary.z;
    const ia = nodeIndex[a], ib = nodeIndex[b], ic = nodeIndex[c];
    const pA = geometryState.points[ia], pB = geometryState.points[ib], pC = geometryState.points[ic];
    if (!pA || !pB || !pC) return null;
    const undeformed = [
      wa * pA[0] + wb * pB[0] + wc * pC[0],
      wa * pA[1] + wb * pB[1] + wc * pC[1],
      wa * pA[2] + wb * pB[2] + wc * pC[2],
    ];
    let disp = [0, 0, 0];
    if (displacement) {
      const dA = displacement[ia], dB = displacement[ib], dC = displacement[ic];
      if (dA && dB && dC) {
        disp = [
          wa * dA[0] + wb * dB[0] + wc * dC[0],
          wa * dA[1] + wb * dB[1] + wc * dC[1],
          wa * dA[2] + wb * dB[2] + wc * dC[2],
        ];
      }
    }
    let fieldValue = null;
    if (fieldState?.values) {
      const fA = fieldState.values[ia], fB = fieldState.values[ib], fC = fieldState.values[ic];
      if (Number.isFinite(fA) && Number.isFinite(fB) && Number.isFinite(fC)) {
        fieldValue = wa * fA + wb * fB + wc * fC;
      }
    }
    const deformedTrue = [
      undeformed[0] + disp[0],
      undeformed[1] + disp[1],
      undeformed[2] + disp[2],
    ];
    return {
      undeformed,
      displacement: disp,
      magnitude: Math.hypot(disp[0], disp[1], disp[2]),
      nearestOutline: nearestOutlinePointLocal(deformedTrue),
      fieldValue,
      faceId: hitFaceId(surfaceMesh, hit),
    };
  }

  // Screen-size click slop in world units for line-chain picks (deliberate
  // clicks only; no raw-pointer mesh scans ever run).
  function clickSlopWorld(rect) {
    return (CLICK_LIMIT_PX * (camera.top - camera.bottom)) / Math.max(rect.height, 1);
  }

  // Structured reference pick for one deliberate click (setReferencePicking).
  // Face picks report the actual CAD face id; edge picks report the source
  // edge id of the closest line chain; point picks report the tessellated
  // preview surface hit (world position, never a snapped CAD vertex).
  function pickReferenceElement(event) {
    if (!geometryState) return;
    const rect = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(
      new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((event.clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    const mode = referencePicking.mode;
    let surfaceHit = null;
    if (mode !== 'edge' && surfaceMesh && surfaceMesh.visible) {
      [surfaceHit] = raycaster.intersectObject(surfaceMesh, false);
      if (surfaceHit && surfaceHit.faceIndex == null) surfaceHit = null;
    }
    let edgeHit = null;
    if ((mode === 'edge' || mode === 'mixed') && referenceElementGroup) {
      const edgeDepthTol = Math.max(clickSlopWorld(rect) * 1.5, geometryState.sourceDiag * 0.004);
      const maxDist = mode === 'mixed' && surfaceHit ? surfaceHit.distance + edgeDepthTol : Infinity;
      edgeHit = intersectReferenceEdge(rect, maxDist);
    }
    let selection = null;
    if (mode === 'edge') {
      if (edgeHit)
        selection = {
          kind: 'edge',
          edgeId: edgeHit.id,
          position: [edgeHit.hit.point.x, edgeHit.hit.point.y, edgeHit.hit.point.z],
          clientX: event.clientX,
          clientY: event.clientY,
        };
    } else if (mode === 'point') {
      if (surfaceHit)
        selection = {
          kind: 'point',
          position: [surfaceHit.point.x, surfaceHit.point.y, surfaceHit.point.z],
          clientX: event.clientX,
          clientY: event.clientY,
        };
    } else {
      // 'face' and 'mixed': a chain within the click slop is the deliberate
      // thin target in mixed mode; the surface yields the face id (or a bare
      // point when the triangle carries no face id).
      if (mode === 'mixed' && edgeHit)
        selection = {
          kind: 'edge',
          edgeId: edgeHit.id,
          position: [edgeHit.hit.point.x, edgeHit.hit.point.y, edgeHit.hit.point.z],
          clientX: event.clientX,
          clientY: event.clientY,
        };
      else if (surfaceHit) {
        const faceId = geometryState.faceIds[surfaceHit.faceIndex];
        const position = [surfaceHit.point.x, surfaceHit.point.y, surfaceHit.point.z];
        if (faceId != null) selection = { kind: 'face', faceId, position, clientX: event.clientX, clientY: event.clientY };
        else if (mode === 'mixed') selection = { kind: 'point', position, clientX: event.clientX, clientY: event.clientY };
      }
    }
    if (!selection) return { accepted: false, selected: false };
    return { accepted: onReferenceSelect(selection) !== false, selected: true };
  }

  // Structured pick for one deliberate left click on a selectable
  // connection-condition patch (setConnectionOverlay({mode, selectable: true})).
  // Only overlay patch meshes are raycast and the nearest hit wins; body,
  // point, and reference picking stay untouched when no selectable patch is
  // under the click.
  function pickConnectionPatch(event) {
    if (!connectionOverlay?.selectable || typeof onConnectionPick !== 'function') return false;
    const meshes = connectionOverlay.pickMeshes;
    if (!meshes.length) return false;
    const rect = renderer.domElement.getBoundingClientRect();
    modelRoot.updateMatrixWorld(true);
    camera.updateMatrixWorld();
    raycaster.setFromCamera(
      new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((event.clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    // intersectObjects returns hits sorted by distance: nearest patch first.
    // Batch meshes resolve the clicked triangle's pair in O(1) through the
    // pairKeys array aligned with hit.faceIndex; no per-click patch scan.
    for (const hit of raycaster.intersectObjects(meshes, false)) {
      const { pairKeys, pairKey } = hit.object.userData;
      const resolved = pairKeys ? pairKeys[hit.faceIndex] : pairKey;
      if (resolved != null) {
        onConnectionPick(resolved);
        return true;
      }
    }
    return false;
  }

  const observer = new ResizeObserver(() => resize());
  observer.observe(host);

  // --- public contract ---------------------------------------------------
  function setGeometry(payload, { keepCamera = false } = {}) {
    const checked = validateGeometryPayload(payload);
    if (
      geometryState &&
      geometryState.points === checked.points &&
      geometryState.triangles === checked.triangles &&
      geometryState.faceIds === checked.faceIds &&
      Boolean(geometryState.payload.sharpOutlines) === Boolean(payload.sharpOutlines)
    )
      return; // same intentional payload: keep retained buffers
    releaseGeometry();
    const { points, triangles, faceIds, bounds } = checked;
    const sizeX = bounds[3] - bounds[0],
      sizeY = bounds[4] - bounds[1],
      sizeZ = bounds[5] - bounds[2];
    const diag = Math.max(Math.hypot(sizeX, sizeY, sizeZ), 0.001);
    const sourceCenter = new THREE.Vector3(
      (bounds[0] + bounds[3]) / 2,
      (bounds[1] + bounds[4]) / 2,
      (bounds[2] + bounds[5]) / 2,
    );
    // `center`/`diag`/`displayBounds` describe the displayed AABB;
    // `sourceCenter`/`sourceDiag` size the source-frame guides.
    geometryState = {
      payload,
      points,
      triangles,
      faceIds,
      bounds,
      sourceCenter,
      sourceDiag: diag,
      center: sourceCenter.clone(),
      diag,
      displayBounds: [bounds[0], bounds[1], bounds[2], bounds[3], bounds[4], bounds[5]],
    };
    nodeIndex = cornerNodeIndex(triangles);
    const positions = new Float32Array(nodeIndex.length * 3);
    deformedPositions(positions, points, nodeIndex, displacement, exaggeration);
    positionAttribute = new THREE.BufferAttribute(positions, 3);
    positionAttribute.setUsage(THREE.DynamicDrawUsage);
    colorAttribute = new THREE.BufferAttribute(new Float32Array(positions.length), 3);
    colorAttribute.onUpload(() => { wholeColorUpload = false; });
    surfaceGeometry = new THREE.BufferGeometry();
    surfaceGeometry.setAttribute('position', positionAttribute);
    surfaceGeometry.setAttribute('color', colorAttribute);
    surfaceGeometry.computeVertexNormals();
    surfaceMesh = new THREE.Mesh(surfaceGeometry, fieldState ? fieldMaterial : litMaterial);
    surfaceMesh.visible = appearance.model;
    modelRoot.add(surfaceMesh); // source coordinates: the model follows the root
    paintColors();
    rebuildMarkers(); // marker size follows the payload scale
    applyAppearance(); // lazily builds enabled overlays
    syncRigidWalls(); // retained walls re-project onto the new displayed bounds
    syncPrescribedDisplacements(); // retained motion glyphs re-anchor to the new surface
    syncStudioReflections();
    if (keepCamera) fitted = true;
    else frameView(DEFAULT_DIRECTION, true);
  }

  function setField(field) {
    if (field === null || field === undefined) {
      if (!fieldState) return;
      fieldState = null;
      if (surfaceMesh) surfaceMesh.material = litMaterial;
      syncStudioReflections();
      paintColors();
      invalidate();
      return;
    }
    if (!geometryState) throw Error('setGeometry must be called before setField.');
    const { id, values, range } = field;
    if (!values || typeof values.length !== 'number')
      throw Error('setField needs a values array.');
    const perPoint = values.length === geometryState.points.length;
    if (!perPoint && values.length !== geometryState.triangles.length)
      throw Error('Field values must cover every point or every triangle.');
    if (
      !range ||
      range.length !== 2 ||
      typeof range[0] !== 'number' ||
      !Number.isFinite(range[0]) ||
      typeof range[1] !== 'number' ||
      !Number.isFinite(range[1]) ||
      range[1] < range[0]
    )
      throw Error('Field range needs two finite numbers with maximum at least minimum.');
    const stops = field.palette ? paletteStops(field.palette) : DEFAULT_FIELD_STOPS;
    const notEvaluated =
      perPoint && field.notEvaluated?.length === values.length ? field.notEvaluated : null;
    const excludeMin = Number.isFinite(field.excludeMin) ? field.excludeMin : null;
    const excludeMax = Number.isFinite(field.excludeMax) ? field.excludeMax : null;
    if (
      fieldState &&
      fieldState.id === id &&
      fieldState.values === values &&
      fieldState.palette === field.palette &&
      fieldState.faceRanges === field.faceRanges &&
      fieldState.notEvaluated === notEvaluated &&
      fieldState.excludeMin === excludeMin &&
      fieldState.excludeMax === excludeMax &&
      fieldState.range[0] === range[0] &&
      fieldState.range[1] === range[1]
    )
      return; // identical field request: no rescan
    fieldState = {
      id,
      values,
      range: [range[0], range[1]],
      perPoint,
      stops,
      palette: field.palette,
      faceRanges: field.faceRanges,
      notEvaluated,
      excludeMin,
      excludeMax,
    };
    surfaceMesh.material = fieldMaterial;
    paintColors();
    if (resultFocus?.range) paintColors(resultFocus.triangles, resultFocus.range);
    invalidate();
  }

  function updateFinishLighting() {
    if (litMaterial.roughnessMap) {
      const values = finishTexture.image.data;
      values[1] = Math.round(style.model_roughness * 255);
      values[2] = Math.round(style.model_metalness * 255);
      finishTexture.needsUpdate = true;
      litMaterial.roughness = litMaterial.metalness = 1;
    } else {
      litMaterial.roughness = style.model_roughness;
      litMaterial.metalness = style.model_metalness;
    }
  }

  function useFinishTexture(enabled) {
    if (Boolean(litMaterial.roughnessMap) === enabled) return;
    if (enabled && !finishTexture) {
      // Three reads roughness from green and metalness from blue. The first
      // texel follows the global viewer settings and the rest are fixed finishes.
      const data = Uint8Array.from([0, 0, 0, 255, ...MATERIAL_FINISHES.flatMap(
        ({ roughness, metalness }) => [0, Math.round(roughness * 255), Math.round(metalness * 255), 255],
      )]);
      finishTexture = new THREE.DataTexture(data, MATERIAL_FINISHES.length + 1, 1);
    }
    litMaterial.roughnessMap = litMaterial.metalnessMap = enabled ? finishTexture : null;
    litMaterial.needsUpdate = true;
    updateFinishLighting();
  }

  function setMaterialAppearance(part, faceLooks) {
    if (!surfaceGeometry) return;
    if (!part && !faceLooks.size && !partColor && !faceColorsByMaterial.size && !litMaterial.roughnessMap) return;
    partColor = part?.color ? new THREE.Color(part.color) : null;
    const materialColors = new Map();
    const faceFinish = new Map();
    faceColorsByMaterial.clear();
    const finishIndex = (finish) => MATERIAL_FINISHES.findIndex(({ id }) => id === finish) + 1;
    const partFinish = finishIndex(part?.finish);
    for (const [face, look] of faceLooks) {
      if (look.color) {
        if (!materialColors.has(look.color)) materialColors.set(look.color, new THREE.Color(look.color));
        faceColorsByMaterial.set(face, materialColors.get(look.color));
      }
      const index = finishIndex(look.finish);
      if (index) faceFinish.set(face, index);
    }
    const hasFinish = Boolean(partFinish || faceFinish.size);
    if (hasFinish) {
      let uv = surfaceGeometry.getAttribute('uv');
      if (!uv) {
        uv = new THREE.BufferAttribute(new Float32Array(nodeIndex.length * 2), 2);
        surfaceGeometry.setAttribute('uv', uv);
      }
      // Each triangle samples the center of one texel. The existing mesh,
      // vertex colors, and draw call are reused across all material finishes.
      for (let i = 0; i < geometryState.faceIds.length; i++) {
        const u = ((faceFinish.get(geometryState.faceIds[i]) ?? partFinish) + 0.5) /
          (MATERIAL_FINISHES.length + 1);
        for (let corner = i * 3; corner < i * 3 + 3; corner++) uv.setXY(corner, u, 0.5);
      }
      uv.needsUpdate = true;
    }
    useFinishTexture(hasFinish);
    if (!fieldState) paintColors();
    invalidate();
  }

  function setDisplacement(vectors) {
    if (vectors === displacement) return;
    faceDisplacementCache.clear();
    if (vectors === null || vectors === undefined) {
      displacement = null;
      applyDeformation();
      invalidate();
      return;
    }
    if (!geometryState) throw Error('setGeometry must be called before setDisplacement.');
    if (!vectors || vectors.length !== geometryState.points.length)
      throw Error('Displacement needs one [x, y, z] vector per point.');
    for (let i = 0; i < vectors.length; i++) {
      const vector = vectors[i];
      if (!vector || vector.length !== 3)
        throw Error('Displacement vector ' + i + ' must hold three coordinates.');
      for (const value of vector)
        if (typeof value !== 'number' || !Number.isFinite(value))
          throw Error('Displacement vector ' + i + ' must hold three finite coordinates.');
    }
    displacement = vectors;
    applyDeformation();
    invalidate();
  }

  function setSelections(next = {}) {
    selections = Object.fromEntries(FACE_ROLE_ORDER.map((role) => {
      const faces = next[role] ?? [];
      if (!Array.isArray(faces)) throw Error('setSelections expects a face-id array for ' + role + '.');
      return [role, new Set(faces)];
    }));
    if (!fieldState) paintColors(); // results coloring takes precedence
    invalidate();
  }

  function setAppearance(next) {
    if (!next || typeof next !== 'object')
      throw Error('setAppearance expects an appearance object.');
    let rolesChanged = false;
    let visibilityChanged = false;
    for (const key of ['model', 'outlines', 'setup_outlines', 'mesh', 'setup_items', 'loads', 'markers', 'grid', 'layers', 'load_arrows', 'reaction_arrows']) {
      const value = next[key];
      if (value === undefined) continue;
      if (typeof value !== 'boolean') throw Error('Appearance flag ' + key + ' must be boolean.');
      if (appearance[key] !== value) {
        appearance[key] = value;
        visibilityChanged = true;
        if (key === 'setup_items' || key === 'loads') rolesChanged = true;
      }
    }
    const changed = new Set();
    for (const key of Object.keys(APPEARANCE_DEFAULTS)) {
      if (next[key] === undefined) continue;
      const value = appearanceSettingValue(key, next[key]);
      if (style[key] === value) continue;
      style[key] = value;
      changed.add(key);
    }
    for (const role of SURFACE_COLORS) {
      const key = `${role}_color`;
      if (changed.has(key)) surfaceColors[role].set(style[key]);
      if (changed.has(key) || changed.has(`${role}_strength`)) rolesChanged = true;
    }
    if (Object.keys(FACE_ROLE_VISIBILITY).some((key) => changed.has(key))) rolesChanged = true;
    if (changed.size) applyAppearanceStyle(changed);
    if (visibilityChanged) {
      applyAppearance();
      syncStudioReflections();
    }
    const highlightChanged = changed.has('alignment_highlight') ||
      changed.has('alignment_primary_color') || changed.has('alignment_secondary_color');
    if (highlightChanged) applyReferenceHighlights();
    else if ((rolesChanged && !fieldState) ||
      (fieldState?.faceRanges && changed.has('unscaled_surface_color')) ||
      (fieldState && changed.has('excluded_value_color'))) paintColors();
    if (changed.size) invalidate();
  }

  function setMaterialOpacity(material, opacity) {
    material.opacity = opacity;
    const transparent = opacity < 1;
    if (material.transparent !== transparent) {
      material.transparent = transparent;
      material.needsUpdate = true;
    }
    material.depthWrite = !transparent;
  }

  function applyAppearanceStyle(changed) {
    if (changed.has('background_color')) renderer.setClearColor(style.background_color, 1);
    if (changed.has('unscaled_surface_color')) unscaledSurfaceColor.set(style.unscaled_surface_color);
    if (changed.has('excluded_value_color')) excludedValueColor.set(style.excluded_value_color);
    if (changed.has('ambient_light')) fillLight.intensity = style.ambient_light;
    if (changed.has('fill_sky_color')) fillLight.color.set(style.fill_sky_color);
    if (changed.has('fill_ground_color')) fillLight.groundColor.set(style.fill_ground_color);
    if (changed.has('key_light')) keyLight.intensity = style.key_light;
    if (changed.has('key_light_color')) keyLight.color.set(style.key_light_color);
    if (changed.has('key_azimuth') || changed.has('key_elevation')) updateKeyDirection();
    if (changed.has('reflection_intensity') || changed.has('reflection_rotation')) syncStudioReflections();
    if (changed.has('model_roughness') || changed.has('model_metalness')) updateFinishLighting();
    if (changed.has('model_opacity')) {
      for (const material of [litMaterial, fieldMaterial]) setMaterialOpacity(material, style.model_opacity);
    }
    if (
      changed.has('model_opacity') ||
      changed.has('connection_overlay_ghost_opacity') ||
      changed.has('connection_overlay_ghost_desaturate') ||
      changed.has('connection_overlay_patch_opacity') ||
      changed.has('connection_overlay_xray_opacity') ||
      changed.has('connection_overlay_outline_color') ||
      changed.has('connection_overlay_outline_opacity')
    ) {
      // Material/uniform-only update; never rebuilds overlay or geometry buffers.
      syncConnectionOverlayStyle();
    }
    if (changed.has('outline_color')) edgeMaterial.color.set(style.outline_color);
    if (changed.has('outline_opacity')) edgeMaterial.opacity = style.outline_opacity;
    if (changed.has('setup_outline_color')) setupEdgeMaterial.color.set(style.setup_outline_color);
    if (changed.has('setup_outline_opacity')) setupEdgeMaterial.opacity = style.setup_outline_opacity;
    if (
      changed.has('global_marker_scale') ||
      changed.has('result_probe_scale') ||
      changed.has('result_probe_opacity') ||
      changed.has('result_probe_start_color') ||
      changed.has('result_probe_bridge_opacity') ||
      changed.has('sweep_datum_dot') ||
      changed.has('sweep_spine_color') ||
      changed.has('sweep_spine_opacity') ||
      changed.has('sweep_rung_color') ||
      changed.has('sweep_rung_opacity') ||
      changed.has('sweep_rung_width') ||
      changed.has('sweep_min_color') ||
      changed.has('sweep_crossed_color') ||
      changed.has('sweep_tick_scale')
    ) {
      applyResultProbeStyles();
    }
    if (
      changed.has('global_marker_scale') ||
      changed.has('annotation_marker_scale') ||
      changed.has('annotation_marker_opacity')
    ) {
      applyStudyAnnotationStyles();
    }
    if (changed.has('result_probe_leader') || changed.has('result_probe_leader_length')) {
      resultProbeMarkerLayer.setStyle({
        showLeader: style.result_probe_leader !== false,
        leaderLength: style.result_probe_leader_length ?? 1,
      });
    }
    if (changed.has('annotation_leader') || changed.has('annotation_leader_length')) {
      resultProbeMarkerLayer.setAnnotationStyle({
        showLeader: style.annotation_leader !== false,
        leaderLength: style.annotation_leader_length ?? 1,
      });
    }
    if (
      changed.has('result_probe_text_scale') ||
      changed.has('sweep_text_scale') ||
      changed.has('annotation_text_scale') ||
      changed.has('global_text_scale') ||
      changed.has('axis_dock_size') ||
      changed.has('legend_width') ||
      changed.has('result_legend') ||
      changed.has('study_axes')
    ) {
      resultProbeMarkerLayer.invalidateLayout({
        dims: changed.has('result_probe_text_scale') || changed.has('sweep_text_scale') || changed.has('annotation_text_scale') || changed.has('global_text_scale'),
      });
    }
    if (
      changed.has('sweep_datum_face_color') ||
      changed.has('sweep_datum_face_opacity') ||
      changed.has('sweep_result_face_opacity')
    ) {
      applySweepIsolationStyle();
    }
    if (changed.has('mesh_color')) wireMaterial.color.set(style.mesh_color);
    if (changed.has('mesh_opacity')) wireMaterial.opacity = style.mesh_opacity;
    if ([...changed].some((key) => key === 'marker_scale' || key === 'global_marker_scale' || key === 'marker_opacity' || /_marker(?:_|$)/.test(key)))
      applyMarkerStyles();
    if ([...changed].some((key) => key.startsWith('rigid_wall') || key === 'global_arrow_scale' || key === 'global_arrow_head_width' || key === 'global_marker_scale'))
      applyRigidWallStyles(changed);
    if (changed.has('prescribed_displacements')) updatePrescribedDisplacementVisibility();
    if (changed.has('interference_fits')) updateInterferenceFitVisibility();
    if (changed.has('motion_arrow_scale') || changed.has('motion_arrow_width') ||
        changed.has('global_arrow_scale') || changed.has('global_arrow_head_width')) syncPrescribedDisplacements();
    for (const owner of [gridHelper, forceGuideGroup, layerGuideGroup, offsetGroup, interferenceFitGroup, prescribedDisplacementGroup, referenceGuide,
      referenceElementGroup, referenceVectorGroup, studyGizmo]) restyle(owner, changed);
    if (changed.has('reference_edge_opacity') || changed.has('reference_edge_color')) updateHighlightedEdges();
  }

  function setMarkers(list = []) {
    if (!Array.isArray(list)) throw Error('setMarkers expects an array of markers.');
    for (const marker of list) {
      const position = marker?.position;
      if (
        !position ||
        position.length !== 3 ||
        position.some((value) => typeof value !== 'number' || !Number.isFinite(value))
      )
        throw Error('Each marker needs a finite [x, y, z] position.');
    }
    markers = list;
    rebuildMarkers();
    invalidate();
  }

  function setExaggeration(value) {
    const next = clampExaggeration(value);
    if (next === exaggeration) return;
    exaggeration = next;
    applyDeformation();
    syncGeneratedMeshes();
    invalidate();
  }

  // Physical unit normal of the first retained triangle carrying `faceId` in
  // ORIGINAL CAD coordinates, from original payload points. The camera-facing
  // orientation is legacy faceNormal()'s viewing convention and uses the
  // world-transformed triangle and center (model root applied), so it stays
  // correct under setModelOrientation; the returned normal stays physical
  // (displayed frame: world = R @ normal). Computed on demand, never
  // persisted, so camera motion cannot mutate saved physics; clients flip and
  // save explicitly. Null when geometry or the face id is missing, or the
  // first triangle is degenerate.
  function faceNormal(faceId) {
    if (!geometryState) return null;
    const { points, triangles, faceIds } = geometryState;
    let first = -1;
    for (let i = 0; i < faceIds.length; i++)
      if (faceIds[i] === faceId) {
        first = i;
        break;
      }
    if (first < 0) return null;
    const triangle = triangles[first];
    const a = points[triangle[0]],
      b = points[triangle[1]],
      c = points[triangle[2]];
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2];
    const vx = c[0] - a[0],
      vy = c[1] - a[1],
      vz = c[2] - a[2];
    let nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (!(length > 0)) return null;
    nx /= length;
    ny /= length;
    nz /= length;
    // Orient toward the camera using the displayed triangle and center:
    // viewed from outside, the normal points at the viewer.
    const worldCenter = new THREE.Vector3(
      (a[0] + b[0] + c[0]) / 3,
      (a[1] + b[1] + c[1]) / 3,
      (a[2] + b[2] + c[2]) / 3,
    ).applyMatrix4(modelRoot.matrix);
    const worldNormal = new THREE.Vector3(nx, ny, nz).transformDirection(modelRoot.matrix);
    const toward = worldNormal.dot(camera.position.clone().sub(worldCenter));
    if (toward < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    return [nx, ny, nz];
  }

  function setLayerFrames(frames) {
    const list = Array.isArray(frames) ? frames : [];
    if (!list.length && !layerGuideGroup) return;
    const signature = JSON.stringify(list);
    if (signature === layerGuideSignature) return;
    disposeLayerGuides();
    if (list.length) {
      if (!geometryState) throw Error('setGeometry must be called before setLayerFrames.');
      layerGuideGroup = new THREE.Group();
      layerGuideGroup.name = 'print-direction-guides';
      for (const { direction, point, faceId } of list) {
        const arrow = new THREE.ArrowHelper(new THREE.Vector3(...direction).normalize(), new THREE.Vector3(...point));
        arrow.userData.faceId = faceId;
        prepareOverlayArrow(arrow, 20);
        const scale = faceId == null ? LAYER_ARROW_SCALE : ASSEMBLY_LAYER_ARROW_SCALE;
        bindArrowLook(layerGuideGroup, arrow, 'layer_arrow', geometryState.sourceDiag * scale, 0.25, 0.13);
        layerGuideGroup.add(arrow);
      }
      modelRoot.add(layerGuideGroup);
      layerGuideSignature = signature;
      updateLayerVisibility();
    }
    invalidate();
  }

  // Apply an actual draft/immutable offset load spec as bounded drawing state
  // (see the OffsetLoadSpec/UnifiedViewer typedefs). Identical spec content is
  // a no-op keyed by a stable signature; an intentional change rebuilds the
  // one owned guide; `appearance.loads` only hides it; a replacement payload
  // drops it in releaseGeometry() so no stale arm/bore survives onto another
  // model or result. Null clears the guide safely. The spec is read only.
  function setOffsetLoad(spec) {
    if (spec === null || spec === undefined) {
      if (!offsetGroup) return;
      disposeOffsetGuide();
      invalidate();
      return;
    }
    if (!geometryState) throw Error('setGeometry must be called before setOffsetLoad.');
    validateOffsetLoad(spec);
    const signature = stableSignature(spec);
    if (signature === offsetSignature) return; // same spec content: keep the guide
    disposeOffsetGuide();
    buildOffsetGuide(spec);
    offsetSignature = signature;
    invalidate();
  }

  // Apply the visual orientation reference guides (see the UnifiedViewer
  // typedef). The guide structure is built once per geometry payload from the
  // real model bounds; every spec call afterwards only flips visibility (no
  // geometry rebuild, no idle rendering). Identical spec content is a no-op
  // keyed by a stable signature; null clears and disposes the guides; a
  // replacement geometry payload drops them in releaseGeometry() so no stale
  // rays/planes survive onto another model or result (re-apply afterwards).
  // Requires geometry first (sizes come from real bounds). The spec is read
  // only and never mutated.
  function setOrientationGuide(spec) {
    if (spec === null || spec === undefined) {
      if (!referenceGuide) return;
      disposeReferenceGuide();
      invalidate();
      return;
    }
    if (!geometryState) throw Error('setGeometry must be called before setOrientationGuide.');
    validateOrientationGuide(spec);
    const signature = stableSignature(spec);
    if (signature === referenceGuideSignature) return; // identical request: no work
    const normalized = {
      visible: spec.visible,
      model_axes: spec.model_axes,
      show_origin: spec.show_origin !== false,
      show_center: spec.show_center !== false,
      study_planes: [...spec.study_planes],
      sourceBounds: spec.source_bounds ? [...spec.source_bounds] : null,
      ...(spec.guide_rotation !== undefined
        ? {
            guideRotation: rotationMatrix(spec.guide_rotation),
            guideCenter: [...spec.guide_center],
          }
        : {}),
    };
    if (JSON.stringify(referenceGuideSpec?.sourceBounds ?? null) !== JSON.stringify(normalized.sourceBounds))
      disposeReferenceGuide();
    referenceGuideSpec = normalized;
    if (!referenceGuide) buildReferenceGuide(spec);
    referenceGuideSignature = signature;
    updateSourceGuidePlacement(); // explicit placement replaces root following
    applyReferenceGuideVisibility();
    invalidate();
  }

  // --- model placement (setModelOrientation) -----------------------------
  // Root matrix for a validated frame. Payload buffers stay in source coordinates.
  function placementMatrix(rotation, center, offset = [0, 0, 0]) {
    const matrix = new THREE.Matrix4();
    const rotatedCenter = orientedDirection(rotation, center);
    matrix.set(
      rotation[0][0], rotation[0][1], rotation[0][2], offset[0] - rotatedCenter[0],
      rotation[1][0], rotation[1][1], rotation[1][2], offset[1] - rotatedCenter[1],
      rotation[2][0], rotation[2][1], rotation[2][2], offset[2] - rotatedCenter[2],
      0, 0, 0, 1,
    );
    return matrix;
  }
  // Source-guide placement: the explicit guide_rotation/guide_center wins
  // when supplied (result payloads with a null root); otherwise the guides
  // follow the model orientation. Never both - nothing rotates twice.
  function guidePlacement() {
    if (referenceGuideSpec?.guideRotation)
      return { rotation: referenceGuideSpec.guideRotation, center: referenceGuideSpec.guideCenter };
    return orientation;
  }
  function updateSourceGuidePlacement() {
    if (!referenceGuideSourceRoot) return;
    const placement = guidePlacement();
    referenceGuideSourceRoot.matrix.copy(
      placement ? placementMatrix(placement.rotation, placement.center, placement.offset) : new THREE.Matrix4(),
    );
    referenceGuideSourceRoot.matrixWorldNeedsUpdate = true;
  }
  // Preview and placement share a single scan per rotation. Changing only the
  // centering option can reuse the same pre-translation bounds.
  function getRotatedBounds(rotation, center) {
    if (!geometryState) return null;
    const signature = JSON.stringify([rotation, center]);
    if (geometryState.rotatedBounds?.signature !== signature) {
      const bounds = geometryBounds(geometryState.points, (point) => orientedPoint(rotation, center, point));
      geometryState.rotatedBounds = { bounds, signature };
    }
    return geometryState.rotatedBounds.bounds;
  }

  function applyOrientation() {
    const frame = orientation;
    modelRoot.matrix.copy(frame ? placementMatrix(frame.rotation, frame.center, frame.offset) : new THREE.Matrix4());
    modelRoot.matrixWorldNeedsUpdate = true;
    updateSourceGuidePlacement();
    if (!geometryState) return;
    let displayBounds = geometryState.bounds;
    if (frame) {
      displayBounds = frame.usePointBounds
        ? getRotatedBounds(frame.rotation, frame.center).map((value, index) => value + frame.offset[index % 3])
        : transformedBounds(displayBounds, frame.rotation, frame.center);
    }
    geometryState.displayBounds = displayBounds;
    geometryState.center.set(
      (displayBounds[0] + displayBounds[3]) / 2,
      (displayBounds[1] + displayBounds[4]) / 2,
      (displayBounds[2] + displayBounds[5]) / 2,
    );
    geometryState.diag = Math.max(
      Math.hypot(
        displayBounds[3] - displayBounds[0],
        displayBounds[4] - displayBounds[1],
        displayBounds[5] - displayBounds[2],
      ),
      0.001,
    );
    rebuildGrid(); // study floor stays global; placement follows the displayed AABB
    syncRigidWalls(); // rigid walls stay global too and re-frame the same AABB
    syncPrescribedDisplacements(); // map retained source anchors/normals into the new study frame
  }

  // Place the current setup payload in the study frame with one root matrix
  // (see the UnifiedViewer typedef). Preview state only: no payload rewrite,
  // no worker/backend/solver mutation. Identical record content is a no-op; a
  // replacement geometry payload drops the orientation in releaseGeometry().
  function setModelOrientation(record) {
    if (record === null || record === undefined) {
      if (!orientation) return;
      orientation = null;
      orientationSignature = null;
      applyOrientation();
      if (geometryState) frameView(null);
      invalidate();
      return;
    }
    if (!geometryState) throw Error('setGeometry must be called before setModelOrientation.');
    const frame = partOrientationFrame(record); // rejects junk before any scene change
    const signature = stableSignature(record);
    if (signature === orientationSignature) return; // same record content: no work
    orientation = frame;
    orientationSignature = signature;
    applyOrientation();
    frameView(null); // keep the view direction; fit the displayed AABB
    invalidate();
  }

  // Toggle structured reference picking (see the UnifiedViewer typedef).
  // Pure viewer interaction state: reporting a pick never mutates physics.
  function setReferencePicking(config) {
    if (!config || typeof config !== 'object')
      throw Error('setReferencePicking expects {enabled, mode?}.');
    const { enabled, mode = 'face' } = config;
    if (typeof enabled !== 'boolean') throw Error('Reference picking enabled must be boolean.');
    if (!['face', 'edge', 'point', 'mixed'].includes(mode))
      throw Error("Reference picking mode must be 'face', 'edge', 'point' or 'mixed'.");
    if (referencePicking.enabled === enabled && referencePicking.mode === mode) return;
    referencePicking.enabled = enabled;
    referencePicking.mode = mode;
    if (!enabled || (mode !== 'edge' && mode !== 'mixed')) setSetupEdgeHover(null);
  }

  // --- reference elements (actual CAD edge chains) ------------------------
  // Caller-supplied source endpoints only: never fabricated from the
  // tessellation, never part of physical model selection.
  function disposeReferenceElements() {
    setSetupEdgeHover(null);
    if (referenceElementGroup) {
      modelRoot.remove(referenceElementGroup);
      referenceElementGroup = null;
    }
    for (const resource of referenceElementResources) resource.dispose();
    referenceElementResources.length = 0;
    referenceEdgesById = new Map();
    referenceEdgeMaterials = null;
    highlightedEdges = [];
    referenceElementsSignature = null;
  }
  function validateReferenceElements(spec) {
    if (!spec || typeof spec !== 'object' || !Array.isArray(spec.edges))
      throw Error('setReferenceElements expects {edges: [...]} or null.');
    const ids = new Set();
    spec.edges.forEach((edge, index) => {
      const id = edge?.id;
      if (id === null || id === undefined) throw Error('Reference edge ' + index + ' needs an id.');
      if (ids.has(id)) throw Error('Reference edge ids must be unique.');
      ids.add(id);
      const points = edge.points;
      if (!Array.isArray(points) || points.length < 2)
        throw Error('Reference edge ' + index + ' needs at least two points.');
      for (const point of points)
        if (
          !Array.isArray(point) ||
          point.length !== 3 ||
          point.some((value) => typeof value !== 'number' || !Number.isFinite(value))
        )
          throw Error('Reference edge ' + index + ' points need three finite coordinates.');
    });
  }
  function buildReferenceElements(spec) {
    const group = new THREE.Group();
    referenceEdgeMaterials = Object.fromEntries(['candidate', 'primary', 'secondary'].map((kind) => {
      const material = new THREE.LineBasicMaterial({
        // Candidate straight edges respect surface depth so back edges never
        // bleed X-ray through solid parts; active primary/secondary edge rules
        // remain visible through the part so committed references stay legible.
        transparent: true,
        depthTest: kind === 'candidate',
        depthWrite: false,
      });
      referenceElementResources.push(material);
      return [kind, material];
    }));
    bindMaterial(group, referenceEdgeMaterials.candidate, 'reference_edge_color', 'reference_edge_opacity');
    for (const edge of spec.edges) {
      const points = edge.points.map((point) => new THREE.Vector3(point[0], point[1], point[2]));
      const geometry = new THREE.BufferGeometry().setFromPoints(points);
      referenceElementResources.push(geometry);
      const line = new THREE.Line(geometry, referenceEdgeMaterials.candidate);
      line.renderOrder = 25;
      line.userData.edgeId = edge.id;
      group.add(line);
      referenceEdgesById.set(edge.id, line);
    }
    modelRoot.add(group); // source coordinates: the chains follow the root
    referenceElementGroup = group;
    updateHighlightedEdges(); // a later chain may serve an existing vector
  }
  function setReferenceElements(spec) {
    if (spec === null || spec === undefined) {
      if (!referenceElementGroup) return;
      disposeReferenceElements();
      invalidate();
      return;
    }
    if (!geometryState) throw Error('setGeometry must be called before setReferenceElements.');
    validateReferenceElements(spec); // rejects junk before any scene change
    const signature = stableSignature(spec);
    if (signature === referenceElementsSignature) return; // same spec content: no work
    disposeReferenceElements();
    referenceElementsSignature = signature;
    buildReferenceElements(spec);
    invalidate();
  }

  // --- reference vectors (source reference display) ----------------------
  // Actual rawCAD vectors with labels/colors through the model root; the
  // referenced face/edge highlight is display state only and never enters the
  // physical role sets.
  function disposeReferenceVectors() {
    if (referenceVectorGroup) {
      modelRoot.remove(referenceVectorGroup);
      referenceVectorGroup = null;
    }
    for (const resource of referenceVectorResources) resource.dispose();
    referenceVectorResources.length = 0;
    referenceVectorsSpec = null;
    referenceVectorsSignature = null;
    referenceHighlightFaces = new Map(); // never adopted by a replacement payload
  }
  function validateReferenceVectorEntry(name, value) {
    if (!value || typeof value !== 'object')
      throw Error('Reference vector ' + name + ' needs {origin, direction}.');
    const { origin, direction } = value;
    if (
      !Array.isArray(origin) ||
      origin.length !== 3 ||
      origin.some((coordinate) => typeof coordinate !== 'number' || !Number.isFinite(coordinate))
    )
      throw Error('Reference vector ' + name + ' origin needs three finite coordinates.');
    const length = Array.isArray(direction) ? Math.hypot(direction[0], direction[1], direction[2]) : 0;
    if (
      !Array.isArray(direction) ||
      direction.length !== 3 ||
      direction.some((coordinate) => typeof coordinate !== 'number' || !Number.isFinite(coordinate)) ||
      !(length > 0)
    )
      throw Error('Reference vector ' + name + ' direction needs three finite non-zero coordinates.');
    if (value.label !== undefined && typeof value.label !== 'string')
      throw Error('Reference vector ' + name + ' label must be a string.');
    for (const key of ['face_id', 'edge_id'])
      if (value[key] !== undefined && (!Number.isInteger(value[key]) || value[key] < 0))
        throw Error('Reference vector ' + name + ' ' + key + ' must be a non-negative integer.');
    if (value.points !== undefined) {
      const points = value.points;
      if (
        !Array.isArray(points) ||
        points.length !== 2 ||
        points.some(
          (point) =>
            !Array.isArray(point) ||
            point.length !== 3 ||
            point.some((coordinate) => typeof coordinate !== 'number' || !Number.isFinite(coordinate)),
        )
      )
        throw Error('Reference vector ' + name + ' points need two [x, y, z] endpoints.');
      const delta = [0, 1, 2].map((axis) => points[1][axis] - points[0][axis]);
      const span = Math.hypot(delta[0], delta[1], delta[2]);
      if (!(span > 0)) throw Error('Reference vector ' + name + ' points must be distinct.');
      const along = (delta[0] * direction[0] + delta[1] * direction[1] + delta[2] * direction[2]) / (span * length);
      if (along < 1 - 1e-6)
        throw Error('Reference vector ' + name + ' direction must run along its endpoint pair.');
    }
  }
  // Camera-facing text; each bounded guide owns and disposes its resources.
  function makeLabelSprite(owner, text, worldHeight, look, resources = referenceVectorResources) {
    const canvas = document.createElement('canvas');
    let context = canvas.getContext('2d');
    const font = '600 48px system-ui, sans-serif';
    context.font = font;
    const width = Math.max(Math.ceil(context.measureText(text).width) + 32, 64);
    canvas.width = width;
    canvas.height = 72;
    context = canvas.getContext('2d'); // resizing resets the context state
    context.font = font;
    context.textBaseline = 'middle';
    const texture = new THREE.CanvasTexture(canvas);
    resources.push(texture);
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    resources.push(material);
    const sprite = new THREE.Sprite(material);
    sprite.renderOrder = 28;
    bindLook(owner, [look.color, look.background], () => {
      context.clearRect(0, 0, width, 72);
      context.globalAlpha = 0.72;
      context.fillStyle = style[look.background];
      context.fillRect(0, 0, width, 72);
      context.globalAlpha = 1;
      context.fillStyle = style[look.color];
      context.fillText(text, 16, 36);
      texture.needsUpdate = true;
    });
    bindLook(owner, [look.scale, look.opacity, 'global_text_scale'], () => {
      const size = worldHeight * style[look.scale] * (style.global_text_scale ?? 1);
      sprite.scale.set((size * width) / 72, size, 1);
      material.opacity = style[look.opacity] * (look.opacityMultiplier ?? 1);
    });
    return sprite;
  }
  function buildReferenceVectors(spec) {
    const group = new THREE.Group();
    const sourceDiag = geometryState.sourceDiag;
    const entries = [];
    for (const [name, value] of [
      ['primary', spec.primary],
      ['secondary', spec.secondary],
    ]) {
      if (!value) continue;
      const colorKey = `alignment_${name}_color`;
      const opacityKey = `alignment_${name}_opacity`;
      const direction = new THREE.Vector3(...value.direction).normalize();
      const origin = new THREE.Vector3(...value.origin);
      const entry = {
        origin: [...value.origin],
        direction: [...value.direction],
        label: value.label ?? (name === 'primary' ? 'Primary' : 'Secondary'),
        faceId: value.face_id,
        edgeId: value.edge_id,
        points: value.points ? value.points.map((point) => [...point]) : undefined,
        kind: name,
        colorKey,
      };
      entries.push(entry);
      // Real vector when an endpoint pair is provided; otherwise a bounded
      // display length along the direction (the direction itself is unit).
      const length = entry.points
        ? Math.hypot(
            entry.points[1][0] - entry.points[0][0],
            entry.points[1][1] - entry.points[0][1],
            entry.points[1][2] - entry.points[0][2],
          )
        : sourceDiag * REFERENCE_VECTOR_FRACTION;
      const arrow = new THREE.ArrowHelper(direction, origin, length);
      prepareOverlayArrow(arrow, 27);
      bindLook(group, ['alignment_head_width'], () => {
        arrow.setLength(length, length * 0.18, length * 0.07 * style.alignment_head_width);
      });
      for (const part of [arrow.line, arrow.cone]) bindMaterial(group, part.material, colorKey, opacityKey);
      referenceVectorResources.push(arrow); // ArrowHelper.dispose() covers its parts
      group.add(arrow);
      if (entry.points) {
        // Point markers for the real endpoint pair plus the real vector above.
        const markerGeometry = new THREE.SphereGeometry(Math.max(sourceDiag * 0.012, 0.05), 12, 8);
        referenceVectorResources.push(markerGeometry);
        const markerMaterial = new THREE.MeshBasicMaterial({
          transparent: true,
          depthTest: false,
          depthWrite: false,
        });
        referenceVectorResources.push(markerMaterial);
        bindMaterial(group, markerMaterial, colorKey, opacityKey);
        for (const point of entry.points) {
          const marker = new THREE.Mesh(markerGeometry, markerMaterial);
          marker.position.set(point[0], point[1], point[2]);
          marker.renderOrder = 28;
          group.add(marker);
          bindLook(group, ['alignment_points', 'alignment_point_size'], () => {
            marker.visible = style.alignment_points;
            marker.scale.setScalar(style.alignment_point_size);
          });
        }
      }
      const label = makeLabelSprite(group, entry.label, sourceDiag * REFERENCE_LABEL_FRACTION, {
        color: colorKey, background: 'alignment_label_background', scale: 'alignment_label_scale',
        opacity: opacityKey,
      });
      bindLook(group, ['alignment_labels'], () => { label.visible = style.alignment_labels; });
      label.position.copy(origin).addScaledVector(direction, length);
      group.add(label);
    }
    modelRoot.add(group); // source coordinates: the vectors follow the root
    referenceVectorGroup = group;
    referenceVectorsSpec = entries;
  }
  // Highlight the source plane/edge that received each vector in its vector's
  // color, through a separate display pass; physical roles are never mutated.
  function applyReferenceHighlights(hadFaces = referenceHighlightFaces.size > 0) {
    referenceHighlightFaces = new Map();
    for (const entry of referenceVectorsSpec ?? []) {
      if (entry.faceId !== undefined && !referenceHighlightFaces.has(entry.faceId))
        referenceHighlightFaces.set(entry.faceId, new THREE.Color(style[entry.colorKey]));
    }
    updateHighlightedEdges();
    if (hadFaces || referenceHighlightFaces.size) paintColors();
  }
  function updateHighlightedEdges() {
    if (!referenceEdgeMaterials) return;
    const neutral = referenceEdgeMaterials.candidate;
    for (const line of highlightedEdges) line.material = neutral;
    highlightedEdges = [];
    for (const entry of referenceVectorsSpec ?? []) {
      const line = referenceEdgesById.get(entry.edgeId);
      if (!line || line.material !== neutral) continue;
      const material = referenceEdgeMaterials[entry.kind];
      const strength = style.alignment_highlight;
      material.color.copy(neutral.color).lerp(new THREE.Color(style[entry.colorKey]), strength);
      material.opacity = neutral.opacity + (1 - neutral.opacity) * strength;
      line.material = material;
      highlightedEdges.push(line);
    }
  }
  function setReferenceVectors(spec) {
    if (spec === null || spec === undefined) {
      if (!referenceVectorGroup) return;
      const hadFaces = referenceHighlightFaces.size > 0;
      disposeReferenceVectors();
      applyReferenceHighlights(hadFaces);
      invalidate();
      return;
    }
    if (!geometryState) throw Error('setGeometry must be called before setReferenceVectors.');
    if (!spec || typeof spec !== 'object' || (!spec.primary && !spec.secondary))
      throw Error('setReferenceVectors needs at least one named reference.');
    if (spec.primary !== null && spec.primary !== undefined)
      validateReferenceVectorEntry('primary', spec.primary);
    if (spec.secondary !== null && spec.secondary !== undefined)
      validateReferenceVectorEntry('secondary', spec.secondary);
    const signature = stableSignature(spec);
    if (signature === referenceVectorsSignature) return; // same spec content: no work
    const hadFaces = referenceHighlightFaces.size > 0;
    disposeReferenceVectors();
    referenceVectorsSignature = signature;
    buildReferenceVectors(spec);
    applyReferenceHighlights(hadFaces);
    invalidate();
  }

  function setAxis(axis, sign = 1) {
    const index = { x: 0, y: 1, z: 2 }[axis];
    if (index === undefined) throw Error("setAxis expects 'x', 'y' or 'z'.");
    if (sign !== 1 && sign !== -1) throw Error('setAxis sign must be +1 or -1.');
    snapAxis.index = index;
    snapAxis.sign = sign;
    if (!geometryState) return;
    const rawDir = new THREE.Vector3().setComponent(index, sign);
    const dir = safeTurntableDirection(rawDir);
    const distance = Math.max(camera.position.distanceTo(controls.target), Math.max(100, geometryState.diag * 3));
    camera.position.copy(controls.target).addScaledVector(dir, distance);
    syncControlsImmediate();
    invalidate();
  }

  function nudge(degrees) {
    if (typeof degrees !== 'number' || !Number.isFinite(degrees))
      throw Error('nudge needs a finite degree count.');
    if (!geometryState) return;
    const offset = camera.position.clone().sub(controls.target);
    offset.applyAxisAngle(WORLD_UP, THREE.MathUtils.degToRad(degrees));
    camera.position.copy(controls.target).add(offset);
    syncControlsImmediate();
    invalidate();
  }

  function setFaceHoverEnabled(enabled) {
    if (typeof enabled !== 'boolean') throw Error('setFaceHoverEnabled expects a boolean.');
    if (faceHoverEnabled === enabled) return;
    faceHoverEnabled = enabled;
    if (enabled) return;
    if (hoverFrame) {
      cancelAnimationFrame(hoverFrame);
      hoverFrame = 0;
    }
    hoverPoint = null;
    setSetupEdgeHover(null);
    onReferenceHover(null);
    onFaceHover(null);
  }

  let pointOverlay = null;
  let pointHighlightGroup = null;
  let pointRingTexture = null;
  let pointPulseRaf = 0;
  let tetrahedronHighlight = null;

  function ensurePointRingTexture() {
    if (pointRingTexture) return pointRingTexture;
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const c = size / 2;
    ctx.clearRect(0, 0, size, size);
    // Crisp outer halo ring + inner core dot (tinted via SpriteMaterial.color)
    ctx.beginPath();
    ctx.arc(c, c, 24, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 4.5;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(c, c, 8, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.fill();
    pointRingTexture = new THREE.CanvasTexture(canvas);
    pointRingTexture.needsUpdate = true;
    return pointRingTexture;
  }

  function clearPointHighlight() {
    if (pointPulseRaf) {
      cancelAnimationFrame(pointPulseRaf);
      pointPulseRaf = 0;
    }
    if (pointHighlightGroup) {
      modelRoot.remove(pointHighlightGroup);
      pointHighlightGroup.traverse((child) => {
        if (child.geometry) child.geometry.dispose();
        if (child.material) child.material.dispose();
      });
      pointHighlightGroup = null;
    }
  }

  function setPointHighlight(spec) {
    clearPointHighlight();
    if (!spec?.position) {
      invalidate();
      return;
    }
    const tex = ensurePointRingTexture();
    const group = new THREE.Group();
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(spec.position), 3));

    // Steady crisp reticle ring in exact screen pixels (works identically on Orthographic & Perspective cameras)
    const steadyMat = new THREE.PointsMaterial({
      map: tex,
      color: new THREE.Color(spec.color || '#ffffff'),
      size: 22,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
    });
    const steady = new THREE.Points(geom, steadyMat);
    steady.renderOrder = 12;
    group.add(steady);

    pointHighlightGroup = group;
    modelRoot.add(group);

    if (spec.pulse) {
      const pulseGeom = new THREE.BufferGeometry();
      pulseGeom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(spec.position), 3));
      const pulseMat = new THREE.PointsMaterial({
        map: tex,
        color: new THREE.Color('#ffffff'),
        size: 18,
        sizeAttenuation: false,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
      });
      const pulse = new THREE.Points(pulseGeom, pulseMat);
      pulse.renderOrder = 13;
      group.add(pulse);

      const start = performance.now();
      const duration = 460;
      const tick = (now) => {
        if (disposed || pointHighlightGroup !== group) {
          pointPulseRaf = 0;
          return;
        }
        const t = Math.min(1, (now - start) / duration);
        const eased = 1 - (1 - t) ** 3;
        pulseMat.size = 18 + eased * 42;
        pulseMat.opacity = (1 - eased) * 0.95;
        invalidate();
        if (t < 1) {
          pointPulseRaf = requestAnimationFrame(tick);
        } else {
          pointPulseRaf = 0;
          group.remove(pulse);
          pulseGeom.dispose();
          pulseMat.dispose();
          invalidate();
        }
      };
      pointPulseRaf = requestAnimationFrame(tick);
    }
    invalidate();
  }

  function pickOverlayPoint(event) {
    if (!pointOverlay) return null;
    const rect = renderer.domElement.getBoundingClientRect();
    modelRoot.updateWorldMatrix(true, false);
    camera.updateMatrixWorld();
    const positions = pointOverlay.geometry.getAttribute('position');
    const projected = new THREE.Vector3();
    const focusRadius = focusSphereUniforms.uFocusRadius.value;
    const focusCenter = focusSphereUniforms.uFocusCenter.value;
    let closest = null;
    let distanceSquared = 8 ** 2;
    for (let index = 0; index < positions.count; index++) {
      projected.fromBufferAttribute(positions, index).applyMatrix4(modelRoot.matrixWorld);
      if (focusRadius > 0 && projected.distanceTo(focusCenter) > focusRadius) continue;
      projected.project(camera);
      if (projected.z < -1 || projected.z > 1) continue;
      const dx = rect.left + (projected.x + 1) * rect.width / 2 - event.clientX;
      const dy = rect.top + (1 - projected.y) * rect.height / 2 - event.clientY;
      const squared = dx * dx + dy * dy;
      if (squared <= distanceSquared) {
        distanceSquared = squared;
        closest = index;
      }
    }
    return closest;
  }

  function setTetrahedronHighlight(corners, color) {
    setTetrahedronHighlights(corners ? [{ corners, color }] : []);
  }

  function setTetrahedronHighlights(elements) {
    if (tetrahedronHighlight) {
      modelRoot.remove(tetrahedronHighlight);
      for (const child of tetrahedronHighlight.children) {
        child.geometry.dispose();
        child.material.dispose();
      }
      tetrahedronHighlight = null;
    }
    if (elements.length) {
      tetrahedronHighlight = new THREE.Group();
      for (const { corners, color, faceCorners } of elements) {
        if (faceCorners) {
          const faceGeometry = new THREE.BufferGeometry();
          faceGeometry.setAttribute('position', new THREE.Float32BufferAttribute(faceCorners.flat(), 3));
          const face = new THREE.Mesh(faceGeometry, new THREE.MeshBasicMaterial({
            color, side: THREE.DoubleSide, transparent: true, opacity: 0.5, depthTest: false, depthWrite: false,
          }));
          face.name = 'inspection-face-highlight';
          face.renderOrder = 8;
          tetrahedronHighlight.add(face);
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners.flat(), 3));
        geometry.setIndex([0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3]);
        const look = { color, transparent: true, depthTest: false, depthWrite: false };
        const fill = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
          ...look, side: THREE.DoubleSide, opacity: 0.2,
        }));
        fill.name = 'inspected-tetrahedron';
        const edges = new THREE.LineSegments(new THREE.WireframeGeometry(geometry), new THREE.LineBasicMaterial(look));
        fill.renderOrder = 8;
        edges.renderOrder = 9;
        tetrahedronHighlight.add(fill, edges);
      }
      modelRoot.add(tetrahedronHighlight);
    }
    invalidate();
  }

  function setPointOverlay(points) {
    if (pointOverlay) {
      modelRoot.remove(pointOverlay);
      pointOverlay.geometry.dispose();
      pointOverlay.material.dispose();
      pointOverlay = null;
    }
    if (points.length) {
      const positions = new Float32Array(points.length * 3);
      const colors = new Float32Array(points.length * 3);
      const color = new THREE.Color();
      points.forEach(({ position, color: tint }, index) => {
        positions.set(position, index * 3);
        color.set(tint).toArray(colors, index * 3);
      });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      const material = new THREE.PointsMaterial({
        size: 6,
        sizeAttenuation: false,
        vertexColors: true,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      });
      attachFocusSphere(material, 'focus-sphere-points-v1');
      pointOverlay = new THREE.Points(geometry, material);
      pointOverlay.renderOrder = 10;
      modelRoot.add(pointOverlay);
    }
    invalidate();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    screensaver = null;
    cancelAnimationFrame(rafId);
    if (hoverFrame) cancelAnimationFrame(hoverFrame);
    observer.disconnect();
    setResultProbePlacement(null);
    cancelAnnotationEdgePick();
    if (activeProbeDrag) finishProbeDrag(activeProbeDrag.pointerId);
    controls.dispose();
    releaseGeometry();
    resultProbeMarkerLayer.dispose();
    resultProbeLeaders.dispose();
    adaptiveContrast.dispose();
    disposeRigidWalls(); // idempotent; drops the retained wall records below
    rigidWallSpec = null;
    disposePrescribedDisplacements();
    prescribedDisplacementSpec = null;
    // Interference sleeves are payload-independent study geometry; releaseGeometry
    // deliberately retains them across surface swaps, so final teardown owns them.
    disposeInterferenceFits();
    interferenceFitSpec = null;
    pointRingTexture?.dispose();
    pointRingTexture = null;
    for (const material of markerMaterials.values()) material.dispose();
    markerMaterials.clear();
    litMaterial.dispose();
    studioEnvironment?.dispose();
    finishTexture?.dispose();
    fieldMaterial.dispose();
    edgeMaterial.dispose();
    setupEdgeMaterial.dispose();
    wireMaterial.dispose();
    finishContextGesture();
    window.removeEventListener('pointerup', finishContextGesture);
    window.removeEventListener('pointercancel', finishContextGesture);
    window.removeEventListener('blur', finishContextGesture);
    window.removeEventListener('pointerup', finishResultProbePlacement);
    window.removeEventListener('pointercancel', finishResultProbePlacement);
    window.removeEventListener('blur', finishResultProbePlacement);
    window.removeEventListener('blur', clearResultProbeHover);
    renderer.dispose();
    renderer.domElement.remove();
    studyGizmo?.dispose();
    studyGizmo = null;
  }

  invalidate(); // first frame shows the dark clear color immediately
  return {
    setGeometry,
    clearGeometry() {
      releaseGeometry();
      // Scene teardown clears the wall records too (re-apply with
      // setRigidWalls after clearing; setGeometry swaps keep them).
      rigidWallSpec = null;
      prescribedDisplacementSpec = null;
      interferenceFitSpec = null;
      disposeInterferenceFits();
      invalidate();
    },
    setRigidWalls,
    setPrescribedDisplacements,
    setInterferenceFits,
    setBoreSection,
    setField,
    setMaterialAppearance,
    setDisplacement,
    setSelections,
    overlayLegend,
    setConnectionHighlight,
    setConnectionOverlay,
    setAppearance,
    setMarkers,
    setResultProbes,
    setResultProbeOverlaysVisible,
    setResultProbeLabelsVisible,
    setStudyAnnotations,
    setStudyAnnotationsVisible,
    resolveAnnotationSnap,
    startAnnotationEdgePick,
    cancelAnnotationEdgePick,
    setResultContextPick,
    setResultProbeDrag,
    setResultProbePlacement,
    sampleResultFieldAtPoint,
    setResultSweepHover,
    setResultSweepHighlightFace,
    setResultSweepIsolation,
    computeProbeSweep,
    setPointOverlay,
    setPointHighlight,
    setFocusSphere,
    focusOnPoint,
    getBounds: () => (geometryState ? { diag: geometryState.diag, bounds: geometryState.displayBounds } : null),
    setTetrahedronHighlight,
    setTetrahedronHighlights,
    setExaggeration,
    faceNormal,
    setLayerFrames,
    setOffsetLoad,
    getTailPreviewStats: () => offsetTailStats ? { ...offsetTailStats } : null,
    viewFace(faceId) {
      const normal = faceNormal(faceId);
      if (!normal) return;
      frameView(new THREE.Vector3(...normal), false);
    },
    setModelOrientation,
    setSectionGuide,
    setWorkshopPlanes,
    setWorkshopOverlay,
    setHoveredStudyPlane,
    hitTestWorkshop,
    hitTestWorkshopEdge,
    projectPointerToAxis,
    alignCamera,
    setResultFocus,
    resultFocusRange,
    setResultFocusRange,
    setResultHover,
    setGeneratedBodies,
    setGeneratedBodyHover,
    setSetupFaceHover,
    setSetupEdgeHover,
    getRotatedBounds,
    getDisplayBounds: () => geometryState?.displayBounds ?? null,
    setOrientationGuide,
    setReferenceElements,
    setReferencePicking,
    setReferenceVectors,
    setFaceHoverEnabled,
    setForceVectors,
    fit: (bounds = null) => frameView(null, false, bounds),
    captureView,
    getCameraPose,
    setCameraPose,
    setAxis,
    nudge,
    startScreensaver,
    stopScreensaver,
    resize,
    dispose,
  };
}
