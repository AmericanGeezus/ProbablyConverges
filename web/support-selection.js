// Physical roles are exclusive; mesh refinement remains an independent selection.
import { solverSupportsFeature } from './workspace/solver-compatibility.js';

export function selectPhysicalFace(selections, id, role, faceType) {
  if (!selections[role]) throw Error('Unknown face-selection role.');
  if (role === 'pinned_hole' && faceType !== 'Cylinder')
    throw Error(
      'Pinned hole support accepts cylindrical faces. Use a fixed face or keying patch for the key.',
    );
  if (role === 'sliding_plane' && faceType !== 'Plane')
    throw Error('Sliding plane support requires a flat face.');
  const target = selections[role];
  if (target.has(id)) target.delete(id);
  else {
    target.add(id);
    for (const [name, selection] of Object.entries(selections))
      if (name !== role) selection.delete(id);
  }
}

function solverList(solvers) {
  if (Array.isArray(solvers)) return solvers;
  if (Array.isArray(solvers?.solvers)) return solvers.solvers;
  return [];
}

export function hasPinnedHoleSupport(solvers) {
  return solverList(solvers).some(
    (solver) => solver.available && solverSupportsFeature(solver.id, 'pinned_hole_faces'),
  );
}

export function physicalRoleForGesture({ button }, holeEnabled = false) {
  if (button === 0) return 'loaded';
  if (button === 2) return 'fixed';
  if (button === 1 && holeEnabled) return 'pinned_hole';
  return null;
}

export function isFaceClick(down, event, face) {
  return (
    !!down &&
    down.select &&
    !down.moved &&
    down.face != null &&
    face === down.face &&
    Math.hypot(event.clientX - down.x, event.clientY - down.y) < 4
  );
}

export function supportSolverChoice(solver, holeEnabled) {
  if (holeEnabled && !solverSupportsFeature(solver.id, 'pinned_hole_faces'))
    return { disabled: true, reason: 'Pinned hole support requires CalculiX.' };
  if (!solver.available) return { disabled: true, reason: 'Not installed' };
  return { disabled: false, reason: '' };
}

export function holeSupportSetupIssue({ enabled, solver, capabilities }) {
  if (!enabled) return null;
  if (!hasPinnedHoleSupport(capabilities))
    return {
      message: 'Install CalculiX before using pinned hole support.',
      canFix: false,
    };
  if (!solverSupportsFeature(solver, 'pinned_hole_faces'))
    return {
      message:
        'Pinned hole support requires CalculiX. Apply the supported settings below before starting this run.',
      canFix: true,
    };
  return null;
}
