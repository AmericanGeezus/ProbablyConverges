// Ephemeral workflow guidance. Physical choices remain in the versioned draft.
export const OFFSET_STAGES = ['bore', 'shoulder', 'contact', 'tail'];

export const OFFSET_GUIDANCE = {
  bore: { title: 'Choose the shaft bore', question: 'Which hole receives the loaded shaft?', mouse: [['Left-click', 'Add or remove cylindrical faces of one shaft bore.']], mouseNote: 'Right / middle-click: no selection.', help: 'shaft-bore', next: 'Fit bore → shoulder' },
  shoulder: { title: 'Choose the shoulder contact', question: 'Which flat face does the shaft’s shoulder press against?', mouse: [['Left-click', 'Choose the flat shoulder contact face.']], mouseNote: 'Right / middle-click: no selection.', help: 'shoulder-contact', next: 'Confirm shoulder → contact area' },
  contact: { title: 'Check the contact area', question: 'Review which parts of the bore and shoulder can carry the shaft load.', mouse: [], mouseNote: 'Face selection is paused. Adjust the contact area below.', help: 'shoulder-contact', next: 'Continue → shaft-end contact' },
  tail: { title: 'Optional shaft-end contact', question: 'Does the far end of the shaft rest against another face on this part?', mouse: [['Left-click', 'Choose the shaft-end contact face.']], mouseNote: 'Right / middle-click: no selection.', help: 'shaft-end-contact', next: 'Finish shaft contact' },
  arms: { title: 'Build the load-carrying arms', question: 'Shape the assembly that carries the load into the shaft.', mouse: [], mouseNote: 'Face selection is paused. Adjust the arms below.', help: 'shaft-arm-loading', next: 'Finish load arrangement' },
};

const vector = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const positive = v => Number.isFinite(v) && v > 0;

/** Validate only the current task; later, incomplete tasks never block an earlier one. */
export function offsetStageIssue(physical, stage, faces = []) {
  const spec = physical?.offset_load;
  if (!spec) return 'Choose shaft & arm loading first.';
  const face = id => faces.find(f => f.id === id);
  if (stage === 'bore') {
    if (!physical.load_faces.length) return 'Left-click the cylindrical faces of one shaft bore.';
    if (physical.load_faces.some(id => face(id)?.type !== 'Cylinder')) return 'The shaft bore must use cylindrical faces.';
    return '';
  }
  if (!vector(spec.axis) || !vector(spec.origin) || !vector(spec.other_end)) return 'Fit the shaft bore first.';
  const bearing = spec.bearing;
  if (!bearing?.seat_faces?.length || bearing.seat_faces.some(id => face(id)?.type !== 'Plane') ||
      !vector(bearing.seat_point) || !vector(bearing.seat_normal)) return 'Left-click a flat shoulder contact face.';
  if (stage === 'shoulder') return '';
  if (!bearing.bore_quarters?.length || !positive(bearing.seat_half_width_mm) ||
      !positive(bearing.seat_half_height_mm) || !Number.isFinite(bearing.bore_rotation_deg))
    return 'Choose a bore contact sector and positive shoulder contact dimensions.';
  if (stage === 'contact') return '';
  const tail = bearing.tail;
  if (tail) {
    if (!Number.isInteger(tail.face) || !face(tail.face)) return 'Left-click the shaft-end contact face, or choose No extra contact.';
    const occupied = [...physical.load_faces, ...bearing.seat_faces,
      ...physical.pinned_hole_faces, ...physical.sliding_plane_faces];
    if (occupied.includes(tail.face)) return 'The shaft-end contact must be separate from the bore, shoulder, pinned hole, and sliding plane faces.';
    if (!positive(tail.length_mm) || !positive(tail.capture_mm)) return 'Enter positive insertion and contact search distances.';
  }
  return '';
}

/** Raw mouse buttons retain their identity until the active task assigns a role. */
export function setupPickRole({ button, offsetStep = 'direct', mountingStep = null,
  layerPickActive = false, refinementPickActive = false, supportMode = 'fixed', hasOffset = false, tailEnabled = false }) {
  if (refinementPickActive) return button === 0 ? 'refined' : null;
  if (layerPickActive) return button === 0 ? 'bed' : null;
  if (mountingStep === 'fixed') return button === 2 ? 'fixed' : null;
  if (mountingStep === 'holes') return button === 1 ? 'pinned_hole' : null;
  if (mountingStep === 'restraint') return ({ 0: 'sliding_plane', 1: 'pinned_hole', 2: 'fixed' })[button] ?? null;
  if (hasOffset && [...OFFSET_STAGES, 'arms'].includes(offsetStep)) {
    if (button !== 0) return null;
    if (offsetStep === 'bore') return 'bore';
    if (offsetStep === 'shoulder') return 'shoulder';
    if (offsetStep === 'tail' && tailEnabled) return 'tail';
    return null;
  }
  if (button === 2) return 'fixed';
  if (button === 1 && supportMode === 'pinned_hole') return 'pinned_hole';
  return button === 0 && !hasOffset ? 'loaded' : null;
}

/** Arm geometry is its own editor; unrelated contact settings do not gate it. */
export function armAssemblyIssue(physical) {
  const spec = physical?.offset_load;
  if (!spec || !vector(spec.axis) || !vector(spec.origin) || !vector(spec.other_end)) return 'Fit the shaft bore before configuring its arm assembly.';
  if (!spec.lengths_mm?.length || spec.lengths_mm.length > 3 || spec.lengths_mm.some(v => !positive(v))) return 'Use one to three arms with positive lengths.';
  if (spec.angles_deg?.length !== spec.lengths_mm.length - 1 || spec.angles_deg.some(v => !Number.isFinite(v) || v < 0 || v > 180)) return 'Enter an angle between 0° and 180° for each joint.';
  return Number.isFinite(spec.rotation_deg) ? '' : 'Enter a finite assembly rotation.';
}

export const MOUNTING_GUIDANCE = {
  fixed: { title: 'Choose fixed mounting faces', question: 'Which surfaces should stay completely still?', mouse: [['Right-click', 'Add or remove fixed mounting faces.']], mouseNote: 'Left / middle-click: no selection.', help: 'fixed-face' },
  holes: { title: 'Choose the mounting holes', question: 'Select the cylindrical faces of the holes held by pins or bolts.', mouse: [['Middle-click', 'Add or remove pinned hole faces.']], mouseNote: 'Left / right-click: no selection.', help: 'pinned-hole' },
  restraint: { title: 'Complete the mounting arrangement', question: 'Add a sliding plane or fixed region where appropriate for your mount.', mouse: [['Left-click', 'Add or remove sliding plane faces.'], ['Right-click', 'Add or remove fixed faces.'], ['Middle-click', 'Add or remove pinned hole faces.']], help: 'sliding-plane' },
};
