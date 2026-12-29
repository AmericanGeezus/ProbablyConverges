import { formatCount } from '../number-format.js';
import { partBaseName } from './assembly.js';

/** Compact presentation of the existing check; never changes restraint decisions. */
export function summarizeSupportCheck(model, physical, restraint) {
  const hasHold = Boolean(
    physical?.fixed_faces?.length ||
    physical?.sliding_plane_faces?.length ||
    physical?.pinned_hole_faces?.length ||
    physical?.point_restraints?.length ||
    physical?.elastic_supports?.some(({ faces }) => faces.length) ||
    physical?.screw_mount?.backing_faces?.length,
  );
  const hasRigidStops = Boolean(physical?.rigid_stops?.length);

  if (!model?.assembly) {
    if (restraint.status === 'incomplete') {
      return { message: restraint.message, rows: [] };
    }
    if (!hasHold) {
      return {
        message: hasRigidStops
          ? 'Rigid stops are one-way barriers that may start with a gap and never engage. Add a support to hold your part in place.'
          : 'No supports assigned yet. Show what holds your part in place.',
        rows: [],
      };
    }
    if (restraint.status === 'restrained') {
      const mountNote = physical?.screw_mount
        ? 'All free drift is stopped; screw tightening and backing friction are checked during calculation.'
        : 'Held against free drift and tipping.';
      return { message: mountNote, rows: [] };
    }
    return { message: restraint.message, rows: [] };
  }

  if (restraint.status === 'incomplete') {
    return { message: restraint.message, rows: [] };
  }
  const bodies = new Map(model.assembly.instances.map((body) => [body.id, body]));
  const grouped = new Map();
  let freeCount = 0;
  let contactCount = 0;
  for (const group of restraint.groups) {
    if (!group.freeModes.length) continue;
    if (group.contactDependent) contactCount += group.bodyIds.length;
    else freeCount += group.bodyIds.length;
    for (const id of group.bodyIds) {
      const name = partBaseName(bodies.get(id)?.name ?? 'Body');
      const reason = group.contactDependent ? `${group.motion} Restraint depends on contact.` : group.motion;
      const key = JSON.stringify([name, reason]);
      if (!grouped.has(key)) grouped.set(key, { name, reason, bodyIds: [] });
      grouped.get(key).bodyIds.push(id);
    }
  }
  const message = !hasHold
    ? (hasRigidStops
        ? 'Rigid stops are one-way barriers that may never engage; add a support to hold the assembly.'
        : 'No supports assigned. Choose how the assembly is held.')
    : [
        freeCount ? `${formatCount(freeCount)} ${freeCount === 1 ? 'body still has' : 'bodies still have'} free motion.` : null,
        contactCount ? `${formatCount(contactCount)} ${contactCount === 1 ? 'body depends' : 'bodies depend'} on contact for restraint.` : null,
      ].filter(Boolean).join(' ') || (
        physical?.screw_mount
          ? 'All bodies are restrained; screw tightening and backing friction are checked during calculation.'
          : 'Held against free drift and tipping.'
      );
  return { message, rows: [...grouped.values()] };
}
