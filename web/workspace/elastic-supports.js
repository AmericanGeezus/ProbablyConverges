// Accepted experiment defaults. Actual values and preset origin travel with runs.
export const GRIP_PRESETS = Object.freeze([
  Object.freeze({
    id: 'human-grip-tender',
    name: 'Human Grip (Tender)',
    normal: 0.02,
    tangential: 0.006,
    description: 'Light, compliant finger or palm hold.',
  }),
  Object.freeze({
    id: 'human-grip-hard',
    name: 'Human Grip (Hard)',
    normal: 0.08,
    tangential: 0.024,
    description: 'Firm, white-knuckle grip under heavy load.',
  }),
]);

export function gripPreset(id) {
  return GRIP_PRESETS.find((preset) => preset.id === id) ?? null;
}

export function elasticLabel(support) {
  const preset = gripPreset(support.parameters.preset_id);
  if (!preset) return 'Compliant support';
  const edited =
    preset.normal !== support.parameters.normal_stiffness_n_mm3 ||
    preset.tangential !== support.parameters.tangential_stiffness_n_mm3;
  return `${preset.name}${edited ? ' · edited' : ''}`;
}

export function newElasticSupport(supports, presetId = 'human-grip-tender') {
  const preset = gripPreset(presetId);
  let number = 1;
  while (supports.some(({ id }) => id === `E${number}`)) number += 1;
  return {
    kind: 'elastic',
    id: `E${number}`,
    faces: [],
    parameters: {
      normal_stiffness_n_mm3: preset.normal,
      tangential_stiffness_n_mm3: preset.tangential,
      preset_id: preset.id,
    },
  };
}

export function elasticFaces(physical) {
  return (physical?.elastic_supports ?? []).flatMap(({ faces }) => faces);
}

export function editElasticSupport(physical, id, patch) {
  return {
    ...physical,
    elastic_supports: (physical.elastic_supports ?? []).map((support) =>
      support.id === id ? { ...support, ...patch } : support,
    ),
  };
}

export function toggleElasticFace(physical, id, faceId) {
  const support = physical.elastic_supports?.find((entry) => entry.id === id);
  if (!support) return physical;
  const faces = support.faces.includes(faceId)
    ? support.faces.filter((face) => face !== faceId)
    : [...support.faces, faceId];
  return editElasticSupport(physical, id, { faces });
}
