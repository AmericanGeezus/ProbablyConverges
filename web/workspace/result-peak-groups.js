import { groupAssemblyParts } from './assembly.js';

/** Group result bodies by distinct STEP part and rank by the selected field's peak. */
export function groupResultPeakBodies(bodies, { sortField = null, fields = [] } = {}) {
  const records = new Map(bodies.map((body) => [body.body, body]));
  const instances = bodies.map((body) => ({
    id: body.body,
    name: body.name ?? `Body #${body.body}`,
    step_product_definition: body.step_product_definition,
  }));
  const field = fields.some(({ id }) => id === sortField)
    ? sortField
    : (fields[0]?.id ?? sortField);
  const peak = (body) => {
    const value = body?.peaks?.[field]?.[0]?.value;
    return Number.isFinite(value) ? value : -Infinity;
  };
  const groups = [...groupAssemblyParts(instances)].map(([name, members]) => {
    const recordsInGroup = members
      .map(({ id }) => records.get(id))
      .filter(Boolean)
      .sort((a, b) => peak(b) - peak(a) || a.body - b.body);
    return {
      name,
      bodies: recordsInGroup,
      peak: peak(recordsInGroup[0]),
    };
  });
  return groups.sort((a, b) => b.peak - a.peak || a.name.localeCompare(b.name));
}
