const diagnosticFields = new Set([
  'displacement',
  'von_mises',
  'strain',
  'layer_opening',
  'layer_shear',
  'layer_demand',
  'yield_demand',
  'plastic_strain',
]);

export function resultDiagnosticFields(run) {
  return (run?.fields ?? []).filter(({ id }) => diagnosticFields.has(id));
}

export function resultsDiagnosticsTarget(state) {
  const run = state.run;
  const id = run?.id ?? run?.receipt?.id;
  if (state.mode !== 'results' || !id || !run?.exterior) return null;
  const fields = resultDiagnosticFields(run);
  if (!fields.length) return null;
  return {
    id,
    name: run.name ?? run.receipt?.name ?? null,
    fields,
  };
}
