/** Select the mesh associated with the current setup or opened results. */
export function meshInspectionTarget(state) {
  const tracked = state.trackedRun;
  const receipt = state.run?.receipt;
  if (state.mode === 'setup' && tracked && tracked.kind !== 'study_job' &&
      ['queued', 'running', 'complete'].includes(tracked.state)) {
    return tracked.details?.mesh_inspection_available ? tracked : null;
  }
  return receipt?.meshInspectionAvailable ? receipt : null;
}
