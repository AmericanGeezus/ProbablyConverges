/** Saved support resultants that can be drawn without inferring a moment center. */

function finiteVec3(value) {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function norm(value) {
  return finiteVec3(value) ? Math.hypot(...value) : 0;
}

/**
 * Return the support reaction components that are unambiguous as viewport
 * arrows. A mixed load's saved moment is about the model centroid and includes
 * the force lever arm, so only pure-torque runs draw it as a free couple. Mixed
 * moments remain available in the numerical evidence.
 * @param {object|null|undefined} summary
 * @returns {{force: number[]|null, moment: number[]|null}}
 */
export function resultReactionVectors(summary) {
  if (!summary) return { force: null, moment: null };
  const loads = Array.isArray(summary.loads) ? summary.loads : [];
  const torqueScale = loads.reduce(
    (sum, entry) => sum + norm(entry?.moment_nmm), 0,
  );
  const forceScale = loads.reduce(
    (sum, entry) => sum + norm(entry?.resultant_n), 0,
  ) + norm(summary.self_weight_force_n);
  const pureTorque = torqueScale > 0 && forceScale <= 1e-12;
  // A symmetric squeeze can have a large scalar effort and only roundoff left
  // in the vector sum. Do not draw that residual as a full-size reaction arrow.
  const squeezeScale = Math.max(0,
    ...(summary.interference_fits ?? []).map(f => f.total_normal_force_n ?? 0),
    ...(summary.prescribed_displacements ?? []).filter(m => m.mode !== 'angular').map(m => Math.abs(m.applied_effort ?? 0)),
  );
  const reactionForce = summary.reaction_force_n;
  const force = !pureTorque && norm(reactionForce) >= Math.max(1e-12, 1e-6 * Math.max(forceScale, squeezeScale))
    ? reactionForce
    : null;
  const reactionMoment = summary.reaction_moment_nmm;
  const moment = pureTorque && norm(reactionMoment) >= 1e-6 * torqueScale
    ? reactionMoment
    : null;
  return { force, moment };
}

/**
 * Per-stop reaction resultant anchors for engaged rigid stop supports.
 * Each entry provides the solved force vector exerted by the stop on the part
 * together with its center of pressure on the rigid stop plane.
 * @param {object|null|undefined} summary
 * @returns {Array<{id: string, name: string|null, force: number[], position: number[], normal_force_n: number}>}
 */
export function rigidWallReactions(summary) {
  const walls = Array.isArray(summary?.rigid_stops) ? summary.rigid_stops : [];
  return walls
    .filter((wall) => wall?.engaged && finiteVec3(wall.reaction_force_n) && norm(wall.reaction_force_n) > 1e-9)
    .map((wall) => ({
      id: wall.id,
      name: wall.name ?? null,
      force: wall.reaction_force_n,
      position: finiteVec3(wall.center_of_pressure_mm) ? wall.center_of_pressure_mm : wall.stop_point_mm,
      normal_force_n: Number(wall.normal_force_n ?? norm(wall.reaction_force_n)),
    }))
    .filter((entry) => finiteVec3(entry.position));
}
