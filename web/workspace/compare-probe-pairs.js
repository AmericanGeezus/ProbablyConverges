// Pure run-pair pairing state and neutral point-measurement comparisons.
// Pairings reference stable probe ids in individual run records; they never
// embed themselves in those records or infer geometric correspondence.

export function canonicalRunPairKey(baselineRunId, variantRunId) {
  return [baselineRunId, variantRunId].filter(Boolean).sort().join('\u0000');
}

function uniqueStrings(values, max = 16) {
  if (!Array.isArray(values)) return [];
  return [...new Set(values.filter((value) => typeof value === 'string' && value))].slice(0, max);
}

function optionalName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name || null;
}

function optionalLabelFields(value) {
  if (value == null) return null;
  return uniqueStrings(value.map((item) => (typeof item === 'string' ? item.trim() : '')));
}

export function comparePairDisplayName(pair) {
  if (pair?.name) return pair.name;
  const numbered = String(pair?.id ?? '').replace(/^P/, '');
  return numbered ? `Pair ${numbered}` : 'Point pair';
}

export function normalizeCompareProbePairs(records, baselineRunId, variantRunId) {
  if (!Array.isArray(records)) return [];
  const expected = new Set([baselineRunId, variantRunId]);
  const ids = new Set();
  const baselineProbes = new Set();
  const variantProbes = new Set();
  const pairs = [];
  for (const record of records.slice(0, 32)) {
    if (!record || typeof record.id !== 'string' || !record.id || ids.has(record.id)) continue;
    if (record.baseline_run_id === record.variant_run_id) continue;
    if (!expected.has(record.baseline_run_id) || !expected.has(record.variant_run_id)) continue;
    if (typeof record.baseline_probe_id !== 'string' || typeof record.variant_probe_id !== 'string') continue;
    if (!record.baseline_probe_id || !record.variant_probe_id) continue;
    if (baselineProbes.has(record.baseline_probe_id) || variantProbes.has(record.variant_probe_id)) continue;
    ids.add(record.id);
    baselineProbes.add(record.baseline_probe_id);
    variantProbes.add(record.variant_probe_id);
    pairs.push({
      id: record.id,
      baseline_run_id: record.baseline_run_id,
      variant_run_id: record.variant_run_id,
      baseline_probe_id: record.baseline_probe_id,
      variant_probe_id: record.variant_probe_id,
      field_ids: uniqueStrings(record.field_ids),
      color: typeof record.color === 'string' ? record.color : null,
      name: optionalName(record.name),
      label_field_ids: optionalLabelFields(record.label_field_ids),
    });
  }
  return pairs;
}

export function nextComparePairId(pairs) {
  const used = new Set(pairs.map((pair) => pair.id));
  for (let index = 1; index < 100; index += 1) {
    const id = `P${index}`;
    if (!used.has(id)) return id;
  }
  return `P${used.size + 1}`;
}

export function pairProbeIdsForRoles(pair, baselineRunId) {
  return pair.baseline_run_id === baselineRunId
    ? { baselineProbeId: pair.baseline_probe_id, variantProbeId: pair.variant_probe_id }
    : { baselineProbeId: pair.variant_probe_id, variantProbeId: pair.baseline_probe_id };
}

export function probeFieldValue(probe, fieldId) {
  const field = probe?.fields?.find((item) => item.field_id === fieldId);
  return field && Number.isFinite(field.value) ? field.value : null;
}

/** Absolute difference only: no ratio, ranking, or favorable/unfavorable tone. */
export function compareProbeValues(baseline, variant) {
  const base = Number.isFinite(baseline) ? baseline : null;
  const other = Number.isFinite(variant) ? variant : null;
  return {
    baseline: base,
    variant: other,
    delta: base != null && other != null ? other - base : null,
  };
}

export function buildCompareProbeRows({
  pairs,
  baselineRunId,
  baselineProbes,
  variantProbes,
  baselineFields = [],
  variantFields = [],
}) {
  const baselineById = new Map(baselineProbes.map((probe) => [probe.probeId, probe]));
  const variantById = new Map(variantProbes.map((probe) => [probe.probeId, probe]));
  const baselineFieldMap = new Map(baselineFields.map((field) => [field.id, field]));
  const variantFieldMap = new Map(variantFields.map((field) => [field.id, field]));
  return pairs.flatMap((pair) => {
    const ids = pairProbeIdsForRoles(pair, baselineRunId);
    const baselineProbe = baselineById.get(ids.baselineProbeId);
    const variantProbe = variantById.get(ids.variantProbeId);
    if (!baselineProbe || !variantProbe) return [];
    const fields = pair.field_ids.map((fieldId) => {
      const meta = baselineFieldMap.get(fieldId) ?? variantFieldMap.get(fieldId) ?? null;
      return {
        fieldId,
        label: meta?.label ?? fieldId,
        unit: meta?.unit ?? '',
        baselineAvailable: baselineFieldMap.has(fieldId),
        variantAvailable: variantFieldMap.has(fieldId),
        ...compareProbeValues(probeFieldValue(baselineProbe, fieldId), probeFieldValue(variantProbe, fieldId)),
      };
    });
    return [{
      pair,
      baselineProbe,
      variantProbe,
      movement: compareProbeValues(baselineProbe.magnitude, variantProbe.magnitude),
      fields,
    }];
  });
}
