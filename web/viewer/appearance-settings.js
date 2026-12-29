const color = (key, label, value) => ({ key, label, value, type: 'color' });
const range = (key, label, value, min = 0, max = 1) =>
  ({ key, label, value, type: 'range', min, max, step: 0.01 });
const toggle = (key, label, value = true, extra = {}) => ({ key, label, value, type: 'checkbox', ...extra });
const visibilityToggle = (key, label, value = true, extra = {}) =>
  toggle(key, label, value, { visibilityOnly: true, ...extra });
const extent = (key, label) => ({
  key, label, value: 'auto', type: 'select',
  options: [
    { value: 'auto', label: 'Fit to model' },
    { value: 'fixed', label: 'Fixed distance' },
    { value: 'infinite', label: 'Infinite' },
  ],
});
const leaderPath = (key, label) => ({
  key, label, value: 'vh', type: 'select',
  options: [
    { value: 'vh', label: 'Vertical first' },
    { value: 'hv', label: 'Horizontal first' },
    { value: 'direct', label: 'Diagonal' },
  ],
});
const distance = (key, label, value, min, extentKey, modes) => ({
  key, label, value, min, max: 1e9, step: 'any', type: 'number',
  when: { key: extentKey, values: modes },
});

const FACE_ROLE_LOOKS = [
  ['loaded', 'Loaded face', '#ed9849'],
  ['fixed', 'Fixed face', '#46b6a6'],
  ['coupled', 'Pinned hole', '#2ec4f3'],
  ['wall', 'Sliding plane', '#70b981'],
  ['elastic', 'Compliant support', '#e879c8'],
  ['rigid_wall', 'Rigid stop contact', '#60a5fa'],
  ['clamp_wall', 'Backing surface', '#70b981'],
  ['clamp_bore', 'Screw hole', '#a78bfa'],
  ['clamp_seat', 'Head seat', '#e0bd64'],
  ['shoulder', 'Shaft shoulder', '#f06ba8'],
  ['tail', 'Shaft-end contact', '#e0bd64'],
  ['refined', 'Local refinement', '#b69aff'],
];

const loadGuideVisibility = ['setup_items', 'loads'];
const faceRoleVisibility = (role) => `${role}_faces`;
export const FACE_ROLE_VISIBILITY = Object.fromEntries(
  FACE_ROLE_LOOKS.map(([role]) => [faceRoleVisibility(role), true]),
);

const legendArrowColor = (prefix, value, label, visibility, parents = []) => ({
  ...color(`${prefix}_color`, 'Color', value),
  legend: { symbol: 'arrow', label, visibility, parents, amount: `${prefix}_opacity` },
});

export const AXIS_COLORS = ['#e5484d', '#46a758', '#3b82f6'];
const axisColors = (prefix) => ['X', 'Y', 'Z'].map((axis, index) =>
  color(`${prefix}_${axis.toLowerCase()}_color`, `${axis} color`, AXIS_COLORS[index]));

const STUDIO_LIGHTING = {
  ambient_light: 1.25,
  fill_sky_color: '#ffffff',
  fill_ground_color: '#7a8998',
  key_light: 2.1,
  key_light_color: '#ffffff',
  key_azimuth: 37,
  key_elevation: 50,
  reflection_intensity: 0.8,
  reflection_rotation: 0,
};
const LIGHTING_PRESETS = [
  { label: 'Studio lighting', settings: STUDIO_LIGHTING },
  { label: 'High contrast', settings: {
    ...STUDIO_LIGHTING,
    ambient_light: 0.3,
    key_light: 2.8,
    key_azimuth: -35,
    key_elevation: 30,
    reflection_intensity: 1.1,
  } },
];

export const APPEARANCE_CATEGORIES = [
  'Globals',
  'Spatial',
  'Model',
  'Setup',
  'Connections',
  'Results',
  'Diagnostics',
  'Probes',
  'Annotations',
];

/** Feature-mode keys stored alongside appearance that resets must preserve. */
const FEATURE_CONFIG_KEYS = new Set(['connection_overlay_mode', 'connection_overlay_visible']);

/**
 * Styling-only groups for the docked Appearance drawer (Results & Compare).
 * Visibility booleans marked `visibilityOnly: true` remain registered in
 * APPEARANCE_SETTINGS / APPEARANCE_DEFAULTS for persistence and templates,
 * while their interactive toggles live exclusively in the bottom control bar.
 */
export const APPEARANCE_GROUPS = [
  // ---- Globals ----
  {
    category: 'Globals', label: 'Global multipliers', flat: true, toggles: [], settings: [
      { ...range('global_arrow_scale', 'Arrow scale', 1, 0.25, 2.5), unit: '×' },
      { ...range('global_arrow_head_width', 'Arrow head width', 1, 0.25, 2.5), unit: '×' },
      { ...range('global_marker_scale', 'Marker size', 1, 0.25, 3), unit: '×' },
      { ...range('global_text_scale', 'Label text size', 1, 0.5, 2), unit: '×' },
    ],
  },

  // ---- Spatial ----
  {
    category: 'Spatial', label: 'Stage & grid', toggles: ['grid'], settings: [
      color('background_color', 'Stage background', '#11151a'),
      extent('grid_extent', 'Grid extent'),
      distance('grid_width_mm', 'Grid width · mm', 100, 0.001, 'grid_extent', ['fixed']),
      { ...distance('grid_spacing_mm', 'Grid spacing · mm', 0, 0, 'grid_extent', ['fixed', 'infinite']),
        title: 'Set to 0 to use model-based spacing' },
      color('grid_center_color', 'Center lines', '#2c3540'),
      range('grid_center_opacity', 'Center line opacity', 1),
      color('grid_color', 'Other lines', '#1f272e'),
      range('grid_minor_opacity', 'Other line opacity', 1),
      range('grid_opacity', 'Grid opacity', 1),
      { ...range('grid_scale', 'Grid size', 1, 0.5, 2), unit: '×', when: { key: 'grid_extent', values: ['auto'] } },
    ],
  },
  {
    category: 'Spatial', label: 'Study-axis dock', toggles: ['study_axes'], settings: [
      toggle('axis_dock_labels', 'Signed axis labels', false),
      ...axisColors('dock'),
      { ...range('axis_dock_size', 'Dock size', 1, 0.55, 1.8), unit: '×' },
      range('axis_dock_opacity', 'Dock opacity', 1),
    ],
  },
  {
    category: 'Spatial', label: 'Study planes', available: 'geometry',
    tabs: ['XZ', 'YZ', 'XY'],
    toggles: ['orientation_xz', 'orientation_yz', 'orientation_xy'],
    settings: [
      { ...range('plane_opacity_scale', 'All plane opacity', 1, 0, 2), unit: '×' },
      ...['XZ', 'YZ', 'XY'].flatMap((name) => {
        const plane = name.toLowerCase();
        const extentKey = `plane_${plane}_extent`;
        const borderWhen = { key: extentKey, values: ['auto', 'fixed'] };
        return [
          { ...extent(extentKey, 'Extent'), tab: name },
          { ...distance(`plane_${plane}_width_mm`, 'Width · mm', 100, 0.001, extentKey, ['fixed']), tab: name },
          { ...color(`plane_${plane}_color`, 'Fill', '#5b8aa6'), tab: name },
          { ...range(`plane_${plane}_opacity`, 'Fill opacity', 0.12), tab: name },
          { ...color(`plane_${plane}_border_color`, 'Border', '#5b8aa6'), tab: name, when: borderWhen },
          { ...range(`plane_${plane}_border_opacity`, 'Border opacity', 0.5), tab: name, when: borderWhen },
        ];
      }),
    ],
  },
  {
    category: 'Spatial', label: 'Alignment references', available: 'alignment', toggles: ['orientation_alignment'], settings: [
      ...[['primary', 'Primary', '#ffd166'], ['secondary', 'Secondary', '#8be9fd']].flatMap(
        ([kind, name, hue]) => [
          color(`alignment_${kind}_color`, `${name} reference`, hue),
          range(`alignment_${kind}_opacity`, `${name} opacity`, 1),
        ],
      ),
      { ...range('alignment_head_width', 'Arrowhead width', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_head_width' },
      range('alignment_highlight', 'Selection highlight', 1),
      toggle('alignment_points', 'Endpoint markers'),
      { ...range('alignment_point_size', 'Endpoint size', 1, 0.25, 3), unit: '×', globalKey: 'global_marker_scale' },
      toggle('alignment_labels', 'Reference labels'),
      color('alignment_label_background', 'Label background', '#0a0e12'),
      { ...range('alignment_label_scale', 'Label size', 1, 0.5, 2), unit: '×', globalKey: 'global_text_scale' },
    ],
  },

  // ---- Model ----
  {
    category: 'Model', label: 'Surface & outlines', toggles: ['model', 'outlines', 'mesh', 'setup_outlines'],
    matrix: {
      columns: ['color', 'opacity'],
      rows: [
        { label: 'Shaded surface', opacity: 'model_opacity' },
        { label: 'Face outlines', color: 'outline_color', opacity: 'outline_opacity' },
        { label: 'Mesh wireframe', color: 'mesh_color', opacity: 'mesh_opacity' },
        { label: 'Unloaded outlines', color: 'setup_outline_color', opacity: 'setup_outline_opacity', mode: 'results', available: 'setupOutlines' },
      ],
    },
    settings: [
      range('model_opacity', 'Surface opacity', 1),
      color('outline_color', 'Outline color', '#1d2b36'),
      range('outline_opacity', 'Outline opacity', 0.8),
      color('mesh_color', 'Mesh color', '#22323d'),
      range('mesh_opacity', 'Mesh opacity', 0.45),
      color('setup_outline_color', 'Unloaded outline color', '#94a3b8'),
      range('setup_outline_opacity', 'Unloaded outline opacity', 0.55),
    ],
  },
  {
    category: 'Model', label: 'Lighting & finish', available: 'litSurface', toggles: [],
    presets: LIGHTING_PRESETS, settings: [
      range('ambient_light', 'Fill light', STUDIO_LIGHTING.ambient_light, 0, 5),
      color('fill_sky_color', 'Fill light · upper', STUDIO_LIGHTING.fill_sky_color),
      color('fill_ground_color', 'Fill light · lower', STUDIO_LIGHTING.fill_ground_color),
      range('key_light', 'Key light', STUDIO_LIGHTING.key_light, 0, 5),
      color('key_light_color', 'Key light color', STUDIO_LIGHTING.key_light_color),
      { ...range('key_azimuth', 'Key azimuth', STUDIO_LIGHTING.key_azimuth, -180, 180), step: 1, unit: '°' },
      { ...range('key_elevation', 'Key elevation', STUDIO_LIGHTING.key_elevation, -90, 90), step: 1, unit: '°' },
      range('reflection_intensity', 'Studio reflections', STUDIO_LIGHTING.reflection_intensity, 0, 2.5),
      { ...range('reflection_rotation', 'Reflection rotation', STUDIO_LIGHTING.reflection_rotation, -180, 180), step: 1, unit: '°' },
      color('model_color', 'Default surface color', '#94b6c9'),
      range('model_roughness', 'Default roughness', 0.62),
      range('model_metalness', 'Default metalness', 0.05),
    ],
  },

  // ---- Setup ----
  {
    category: 'Setup', label: 'Direction & restraint guides', available: 'setupGuides', toggles: [],
    matrix: {
      columns: ['color', 'scale', 'opacity'],
      rows: [
        { label: 'Applied load', color: 'setup_load_arrow_color', scale: 'setup_load_arrow_scale', opacity: 'setup_load_arrow_opacity', available: 'setupLoad', globalScaleKey: 'global_arrow_scale' },
        { label: 'Print direction', color: 'layer_arrow_color', scale: 'layer_arrow_scale', opacity: 'layer_arrow_opacity', available: 'layerFrame', globalScaleKey: 'global_arrow_scale' },
        { label: 'Point restraints', color: 'point_restraint_marker_color', scale: 'point_restraint_marker_scale', opacity: 'point_restraint_marker_opacity', available: 'pointRestraints', globalScaleKey: 'global_marker_scale' },
      ],
      secondary: [
        { key: 'setup_load_arrow_width', available: 'setupLoad' },
        { key: 'layer_arrow_width', available: 'layerFrame' },
      ],
    },
    settings: [
      visibilityToggle('setup_load_arrow', 'Show direction arrow'),
      legendArrowColor('setup_load_arrow', '#ed9849', 'Applied load direction', 'setup_load_arrow', ['setup_items']),
      range('setup_load_arrow_opacity', 'Opacity', 1),
      { ...range('setup_load_arrow_scale', 'Size', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_scale' },
      { ...range('setup_load_arrow_width', 'Applied load head width', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_head_width' },
      legendArrowColor('layer_arrow', '#52d7e3', 'Print direction', 'layers', ['setup_items']),
      { ...range('layer_arrow_scale', 'Arrow size', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_scale' },
      { ...range('layer_arrow_width', 'Print arrow head width', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_head_width' },
      range('layer_arrow_opacity', 'Arrow opacity', 1),
      visibilityToggle('point_restraint_marker', 'Show point restraints'),
      {
        ...color('point_restraint_marker_color', 'Color', '#46b6a6'),
        legend: {
          symbol: 'dot', label: 'Point restraint', marker: true, visibility: 'point_restraint_marker',
          parents: ['setup_items'], amount: 'point_restraint_marker_opacity',
        },
      },
      { ...range('point_restraint_marker_scale', 'Size', 1, 0.25, 3), unit: '×', globalKey: 'global_marker_scale' },
      range('point_restraint_marker_opacity', 'Opacity', 1),
    ],
  },
  {
    category: 'Setup', label: 'Displacement & interference fit', available: 'motionGuides', toggles: [],
    matrix: {
      columns: ['color', 'scale', 'opacity'],
      rows: [
        { label: 'Motion arrows', color: 'motion_arrow_color', scale: 'motion_arrow_scale', opacity: 'motion_arrow_opacity', available: 'prescribedMotion' },
        { label: 'Motion values', color: 'motion_label_color', scale: 'motion_label_scale', opacity: 'motion_label_opacity', available: 'prescribedMotion' },
        { label: 'Selected faces', title: 'Face highlight while editing a prescribed displacement', color: 'motion_face_color', opacity: 'motion_face_opacity', available: 'prescribedMotion' },
        { label: 'Virtual bore', color: 'virtual_bore_color', opacity: 'virtual_bore_opacity', available: 'virtualBore' },
        { label: 'Rims & axis', color: 'virtual_bore_rim_color', opacity: 'virtual_bore_rim_opacity', available: 'virtualBore' },
        { label: 'Insertion arrow', color: 'insertion_arrow_color', scale: 'insertion_arrow_scale', opacity: 'insertion_arrow_opacity', available: 'virtualBore' },
        { label: 'Section ring', title: 'Cross section while editing an interference fit', color: 'bore_section_color', opacity: 'bore_section_opacity', available: 'virtualBore' },
      ],
      secondary: [
        { key: 'motion_arrow_width', available: 'prescribedMotion' },
        { key: 'insertion_arrow_width', available: 'virtualBore' },
      ],
    },
    settings: [
      // Only the editor turns these on automatically. The toolbar stores explicit visibility.
      visibilityToggle('prescribed_displacements', 'Prescribed displacement', false),
      visibilityToggle('motion_labels', 'Motion values'),
      visibilityToggle('interference_fits', 'Virtual bore', false),
      visibilityToggle('insertion_arrow', 'Insertion arrow'),
      visibilityToggle('bore_section', 'Section ring'),
      {
        ...color('motion_arrow_color', 'Motion arrows', '#2dd4bf'),
        legend: { symbol: 'arrow', label: 'Prescribed displacement', kind: 'motion', visibility: 'prescribed_displacements', parents: ['setup_items'], amount: 'motion_arrow_opacity' },
      },
      range('motion_arrow_opacity', 'Motion arrow opacity', 0.96),
      { ...range('motion_arrow_scale', 'Arrow size', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_scale' },
      { ...range('motion_arrow_width', 'Motion arrow head width', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_head_width' },
      color('motion_label_color', 'Motion values', '#40dfd0'),
      range('motion_label_opacity', 'Value opacity', 1),
      { ...range('motion_label_scale', 'Value size', 1, 0.5, 2), unit: '×', globalKey: 'global_text_scale' },
      color('motion_face_color', 'Selected faces', '#b7a4ff'),
      range('motion_face_opacity', 'Selected face opacity', 0.72),
      {
        ...color('virtual_bore_color', 'Virtual bore', '#f9b547'),
        legend: { symbol: 'square', label: 'Virtual bore', kind: 'motion', visibility: 'interference_fits', parents: ['setup_items'], amount: 'virtual_bore_opacity' },
      },
      range('virtual_bore_opacity', 'Bore opacity', 0.18),
      color('virtual_bore_rim_color', 'Rims & axis', '#f9bd65'),
      range('virtual_bore_rim_opacity', 'Rim & axis opacity', 1),
      {
        ...color('insertion_arrow_color', 'Insertion arrow', '#40dfd0'),
        legend: { symbol: 'arrow', label: 'Insertion arrow', kind: 'motion', visibility: 'insertion_arrow', parents: ['setup_items', 'interference_fits'], amount: 'insertion_arrow_opacity' },
      },
      range('insertion_arrow_opacity', 'Insertion arrow opacity', 1),
      { ...range('insertion_arrow_scale', 'Insertion arrow size', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_scale' },
      { ...range('insertion_arrow_width', 'Insertion arrow head width', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_head_width' },
      color('bore_section_color', 'Section ring', '#50ccff'),
      range('bore_section_opacity', 'Section ring opacity', 0.95),
    ],
  },
  {
    category: 'Setup', label: 'Face role colors', available: 'setupSurface', toggles: [],
    matrix: {
      columns: ['color', 'opacity'],
      opacityLabel: 'Strength',
      rows: FACE_ROLE_LOOKS.map(([role, name]) => ({
        label: name,
        color: `${role}_color`,
        opacity: `${role}_strength`,
      })),
    },
    settings: [
      ...FACE_ROLE_LOOKS.map(([role, name, hue]) => ({
        ...color(`${role}_color`, name, hue),
        alongside: range(`${role}_strength`, `${name} strength`, 1),
        legend: {
          symbol: 'square', label: name, role, visibility: faceRoleVisibility(role),
          parents: [...loadGuideVisibility, 'model', 'model_opacity'], amount: `${role}_strength`,
        },
      })),
    ],
  },
  {
    category: 'Setup', label: 'Shaft & bore guides', available: 'shaftGuides', toggles: [],
    tabs: ['Shaft', 'Bore', 'End'],
    settings: [
      visibilityToggle('offset_assembly', 'Shaft & arm lines'),
      {
        ...color('offset_color', 'Line color', '#ed9849'), tab: 'Shaft', available: 'offset',
        legend: { symbol: 'square', label: 'Shaft & arm lines', kind: 'offset', visibility: 'offset_assembly', parents: loadGuideVisibility, amount: 'offset_opacity' },
      },
      { ...range('offset_opacity', 'Line opacity', 1), tab: 'Shaft', available: 'offset' },
      visibilityToggle('offset_nodes', 'Joint markers'),
      {
        ...color('offset_node_color', 'Joint color', '#ed9849'), tab: 'Shaft', available: 'offset',
        legend: { symbol: 'dot', label: 'Shaft & arm joints', kind: 'offset', visibility: 'offset_nodes', parents: loadGuideVisibility, amount: 'offset_node_opacity' },
      },
      { ...range('offset_node_opacity', 'Joint opacity', 1), tab: 'Shaft', available: 'offset' },
      { ...range('offset_node_scale', 'Joint size', 1, 0.25, 3), unit: '×', tab: 'Shaft', available: 'offset', globalKey: 'global_marker_scale' },
      visibilityToggle('bore_cross', 'Bore cross'),
      visibilityToggle('bore_quarters', 'Quadrant arcs'),
      visibilityToggle('bore_seat', 'Seat outline'),
      {
        ...color('bore_cross_color', 'Cross color', '#ed9849'), tab: 'Bore', available: 'bearing',
        legend: { symbol: 'square', label: 'Bore cross', kind: 'offset', visibility: 'bore_cross', parents: loadGuideVisibility, amount: 'bore_cross_opacity' },
      },
      { ...range('bore_cross_opacity', 'Cross opacity', 1), tab: 'Bore', available: 'bearing' },
      {
        ...color('bore_color', 'Active arcs', '#ed9849'), tab: 'Bore', available: 'bearing',
        legend: { symbol: 'square', label: 'Bore quadrants', kind: 'offset', visibility: 'bore_quarters', parents: loadGuideVisibility, amount: 'bore_opacity' },
      },
      { ...color('bore_inactive_color', 'Inactive arcs', '#ed9849'), tab: 'Bore', available: 'bearing' },
      { ...range('bore_opacity', 'Active arc opacity', 1), tab: 'Bore', available: 'bearing' },
      { ...range('bore_inactive_opacity', 'Inactive arc opacity', 0.2), tab: 'Bore', available: 'bearing' },
      {
        ...color('seat_color', 'Seat outline', '#ed9849'), tab: 'Bore', available: 'bearing',
        legend: { symbol: 'square', label: 'Bore seat', kind: 'offset', visibility: 'bore_seat', parents: loadGuideVisibility, amount: 'seat_opacity' },
      },
      { ...range('seat_opacity', 'Seat opacity', 1), tab: 'Bore', available: 'bearing' },
      visibilityToggle('bore_labels', 'Quadrant labels'),
      { ...color('bore_label_color', 'Label text', '#ed9849'), tab: 'Bore', available: 'bearing' },
      { ...color('bore_label_background', 'Label background', '#0a0e12'), tab: 'Bore', available: 'bearing' },
      { ...range('bore_label_opacity', 'Label opacity', 1), tab: 'Bore', available: 'bearing' },
      { ...range('bore_label_scale', 'Label size', 1, 0.5, 2), unit: '×', tab: 'Bore', available: 'bearing', globalKey: 'global_text_scale' },
      visibilityToggle('tail_preview', 'Shaft-end surface'),
      {
        ...color('tail_preview_color', 'Surface color', '#70d6e8'), tab: 'End', available: 'tail',
        legend: { symbol: 'square', label: 'Shaft-end surface', kind: 'offset', visibility: 'tail_preview', parents: loadGuideVisibility, amount: 'tail_preview_opacity' },
      },
      { ...range('tail_preview_opacity', 'Surface opacity', 0.18), tab: 'End', available: 'tail' },
      visibilityToggle('tail_ring', 'End ring'),
      {
        ...color('tail_ring_color', 'End ring color', '#70d6e8'), tab: 'End', available: 'tail',
        legend: { symbol: 'square', label: 'Shaft-end ring', kind: 'offset', visibility: 'tail_ring', parents: loadGuideVisibility, amount: 'tail_ring_opacity' },
      },
      { ...range('tail_ring_opacity', 'End ring opacity', 0.9), tab: 'End', available: 'tail' },
      visibilityToggle('tail_candidate', 'Candidate contact', true, { setupOnly: true }),
      { ...color('tail_candidate_color', 'Candidate color', '#32cbe0'), setupOnly: true, tab: 'End', available: 'tail' },
      { ...range('tail_candidate_opacity', 'Candidate opacity', 0.8), setupOnly: true, tab: 'End', available: 'tail' },
      visibilityToggle('tail_interference', 'Interference patch', true, { setupOnly: true }),
      { ...color('tail_interference_color', 'Interference color', '#ff596b'), setupOnly: true, tab: 'End', available: 'tail' },
      { ...range('tail_interference_opacity', 'Interference opacity', 0.8), setupOnly: true, tab: 'End', available: 'tail' },
    ],
  },

  // ---- Connections ----
  {
    category: 'Connections', label: 'Connection overlay', mode: 'results', available: 'connections', toggles: [], settings: [
      visibilityToggle('connection_overlay', 'Show connection condition overlay', false),
      toggle('connection_overlay_visible', 'Draw connection condition', true),
      {
        key: 'connection_overlay_mode', label: 'Overlay mode', value: 'engagement', type: 'select',
        options: [
          { value: 'engagement', label: 'Engagement' },
          { value: 'friction', label: 'Friction demand' },
          { value: 'pressure', label: 'Patch-average pressure' },
        ],
      },
      range('connection_overlay_patch_opacity', 'Patch opacity', 0.85, 0, 1),
      range('connection_overlay_xray_opacity', 'See-through opacity', 0.28, 0, 1),
      color('connection_overlay_unavailable_color', 'Unavailable patch', '#64748b'),
    ],
  },
  {
    category: 'Connections', label: 'Ghost model & selection', mode: 'results', available: 'connections', toggles: [], settings: [
      range('connection_overlay_ghost_opacity', 'Model ghost opacity', 0.08, 0, 0.4),
      range('connection_overlay_ghost_desaturate', 'Model desaturation', 0.85, 0, 1),
      color('connection_overlay_outline_color', 'Selected outline', '#ffffff'),
      range('connection_overlay_outline_opacity', 'Outline opacity', 1, 0, 1),
    ],
  },
  {
    category: 'Connections', label: 'Rigid stops', available: 'rigidWalls', toggles: [], settings: [
      visibilityToggle('rigid_walls', 'Show rigid stops'),
      visibilityToggle('rigid_wall_plate', 'Stop plane & grid'),
      {
        ...color('rigid_wall_plane_color', 'Stop plane', '#38bdf8'),
        legend: {
          symbol: 'square', label: 'Rigid stop', kind: 'rigid_wall', visibility: 'rigid_walls',
          parents: ['setup_items'], amount: 'rigid_wall_plate_opacity',
        },
      },
      range('rigid_wall_plate_opacity', 'Plane opacity', 0.16),
      range('rigid_wall_border_opacity', 'Border & grid opacity', 0.7),
      visibilityToggle('rigid_wall_hatch', 'Blocked-side hatch'),
      range('rigid_wall_hatch_opacity', 'Hatch opacity', 0.65),
      color('rigid_wall_open_color', 'Unengaged stop', '#64748b'),
      range('rigid_wall_open_opacity', 'Unengaged opacity', 0.06),
      visibilityToggle('rigid_wall_clearance', 'Clearance bracket'),
      visibilityToggle('rigid_wall_normal_arrow', 'Show free-side arrow'),
      {
        ...color('rigid_wall_normal_arrow_color', 'Free-side arrow', '#38bdf8'),
        legend: {
          symbol: 'arrow', label: 'Free side', kind: 'rigid_wall', visibility: 'rigid_wall_normal_arrow',
          parents: ['setup_items', 'rigid_walls'], amount: 'rigid_wall_normal_arrow_opacity',
        },
      },
      range('rigid_wall_normal_arrow_opacity', 'Arrow opacity', 0.9),
      { ...range('rigid_wall_normal_arrow_scale', 'Arrow size', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_scale' },
      { ...range('rigid_wall_normal_arrow_width', 'Arrow head width', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_head_width' },
    ],
  },

  // ---- Results ----
  {
    category: 'Results', label: 'Surfaces & legend', mode: 'results', available: 'fields', toggles: [], settings: [
      { ...color('unscaled_surface_color', 'Unscaled surface', '#94b6c9'), available: 'unscaledSurface' },
      { ...color('excluded_value_color', 'Excluded values', '#1d2530'), available: 'unscaledSurface' },
      visibilityToggle('result_legend', 'Show legend'),
      color('legend_background', 'Scale panel background', '#101822'),
      range('legend_background_opacity', 'Scale panel opacity', 0.92),
      color('legend_text_color', 'Scale text color', '#9fb0c4'),
      color('overlay_legend_text_color', 'Viewport legend text', '#9fb0c4'),
      { ...range('legend_width', 'Scale panel width', 1, 0.75, 1.7), unit: '×' },
    ],
  },
  {
    category: 'Results', label: 'Peak markers', mode: 'results', available: 'markers', toggles: ['markers'],
    matrix: {
      columns: ['color', 'scale', 'opacity'],
      globalScaleKey: 'global_marker_scale',
      rows: [
        { label: 'Movement', color: 'movement_marker_color', scale: 'movement_marker_scale', opacity: 'movement_marker_opacity', available: 'movementPeak' },
        { label: 'Stress', color: 'stress_marker_color', scale: 'stress_marker_scale', opacity: 'stress_marker_opacity', available: 'stressPeak' },
        { label: 'Layer', color: 'layer_marker_color', scale: 'layer_marker_scale', opacity: 'layer_marker_opacity', available: 'layerPeak' },
      ],
    },
    settings: [
      ...[['movement', 'Movement peak', '#2ec4f3'], ['stress', 'Stress peak', '#f43f5e'],
        ['layer', 'Layer field peak', '#f59e0b']].flatMap(([kind, label, hue]) => [
        visibilityToggle(`${kind}_marker`, `Show ${label.toLowerCase()}`),
        {
          ...color(`${kind}_marker_color`, `${label} color`, hue),
          legend: {
            symbol: 'dot', label, marker: true, visibility: `${kind}_marker`,
            parents: ['markers', 'marker_opacity'], amount: `${kind}_marker_opacity`,
          },
        },
        { ...range(`${kind}_marker_scale`, `${label} size`, 1, 0.25, 3), unit: '×', globalKey: 'global_marker_scale' },
        range(`${kind}_marker_opacity`, `${label} opacity`, 1),
      ]),
    ],
  },

  // ---- Diagnostics ----
  {
    category: 'Diagnostics', label: 'Force resultants', mode: 'results', available: 'forcesOrWallReaction', toggles: [],
    matrix: {
      columns: ['color', 'scale', 'opacity'],
      globalScaleKey: 'global_arrow_scale',
      rows: [
        { label: 'Load', color: 'load_arrow_color', scale: 'load_arrow_scale', opacity: 'load_arrow_opacity', available: 'load' },
        { label: 'Reaction', color: 'reaction_arrow_color', scale: 'reaction_arrow_scale', opacity: 'reaction_arrow_opacity', available: 'reaction' },
        { label: 'Stop reaction', color: 'rigid_wall_reaction_arrow_color', scale: 'rigid_wall_reaction_arrow_scale', opacity: 'rigid_wall_reaction_arrow_opacity', available: 'rigidWallContact' },
      ],
      secondary: [
        { key: 'load_arrow_width', available: 'load' },
        { key: 'reaction_arrow_width', available: 'reaction' },
        { key: 'rigid_wall_reaction_arrow_width', available: 'rigidWallContact' },
      ],
    },
    settings: [
      ...[['load', 'Load resultant', '#ed9849'], ['reaction', 'Reaction resultant', '#46b6a6']].flatMap(
        ([kind, label, hue]) => [
          visibilityToggle(`${kind}_arrows`, `Show ${label.toLowerCase()} arrow`),
          legendArrowColor(`${kind}_arrow`, hue, label, `${kind}_arrows`, []),
          range(`${kind}_arrow_opacity`, `${label} opacity`, 1),
          { ...range(`${kind}_arrow_scale`, `${label} size`, 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_scale' },
          { ...range(`${kind}_arrow_width`, `${label} head width`, 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_head_width' },
        ],
      ),
      visibilityToggle('rigid_wall_reaction_arrow', 'Show stop reaction arrow'),
      {
        ...color('rigid_wall_reaction_arrow_color', 'Stop reaction color', '#34d399'),
        legend: {
          symbol: 'arrow', label: 'Stop reaction', kind: 'rigid_wall_result',
          visibility: 'rigid_wall_reaction_arrow', parents: [], amount: 'rigid_wall_reaction_arrow_opacity',
        },
      },
      range('rigid_wall_reaction_arrow_opacity', 'Stop reaction opacity', 0.95),
      { ...range('rigid_wall_reaction_arrow_scale', 'Stop reaction size', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_scale' },
      { ...range('rigid_wall_reaction_arrow_width', 'Stop reaction head width', 1, 0.25, 2), unit: '×', globalKey: 'global_arrow_head_width' },
    ],
  },
  {
    category: 'Diagnostics', label: 'Stop contact point', mode: 'results', available: 'rigidWallContact', toggles: [],
    matrix: {
      columns: ['color', 'scale', 'opacity'],
      globalScaleKey: 'global_marker_scale',
      rows: [
        { label: 'Contact point', color: 'rigid_wall_contact_color', scale: 'rigid_wall_contact_scale', opacity: 'rigid_wall_contact_opacity' },
      ],
    },
    settings: [
      visibilityToggle('rigid_wall_contact_marker', 'Show stop contact point'),
      {
        ...color('rigid_wall_contact_color', 'Color', '#7dd3fc'),
        legend: {
          symbol: 'dot', label: 'Stop contact point', kind: 'rigid_wall_result',
          visibility: 'rigid_wall_contact_marker', parents: [], amount: 'rigid_wall_contact_opacity',
        },
      },
      range('rigid_wall_contact_opacity', 'Opacity', 0.95),
      { ...range('rigid_wall_contact_scale', 'Size', 1, 0.25, 3), unit: '×', globalKey: 'global_marker_scale' },
    ],
  },

  // ---- Probes ----
  {
    category: 'Probes', label: 'Markers & bridge', mode: 'results', available: 'setupOutlines', toggles: [], settings: [
      visibilityToggle('result_probes', 'Show point probes'),
      { ...range('result_probe_scale', 'Marker size', 1, 0.25, 3), unit: '×', globalKey: 'global_marker_scale' },
      range('result_probe_opacity', 'Marker opacity', 0.95),
      color('result_probe_start_color', 'Unloaded dot color', '#4ade80'),
      range('result_probe_bridge_opacity', 'Bridge line opacity', 0.9),
    ],
  },
  {
    category: 'Probes', label: 'Labels & leaders', mode: 'results', available: 'setupOutlines', toggles: [], settings: [
      color('result_probe_text_color', 'Text color', '#d8e2ee'),
      range('result_probe_text_opacity', 'Text opacity', 0.95),
      { ...range('result_probe_text_scale', 'Text size', 1, 0.75, 1.5), unit: '×', globalKey: 'global_text_scale' },
      toggle('result_probe_leader', 'Show leader', true),
      leaderPath('result_probe_leader_mode', 'Leader path'),
      { ...range('result_probe_leader_width', 'Leader width', 1.25, 0.5, 3), unit: 'px' },
      range('result_probe_leader_opacity', 'Leader opacity', 0.85),
      { ...range('result_probe_leader_length', 'Leader length', 1, 0.25, 3), unit: '×' },
    ],
  },
  {
    category: 'Probes', label: 'Sweep comb', mode: 'results', available: 'sweeps', toggles: [], settings: [
      toggle('sweep_datum_dot', 'Show datum dot', true),
      color('sweep_spine_color', 'Datum spine', '#4ade80'),
      range('sweep_spine_opacity', 'Spine opacity', 0.65),
      color('sweep_rung_color', 'Rung color', '#f59e0b'),
      range('sweep_rung_opacity', 'Rung opacity', 0.65),
      { ...range('sweep_rung_width', 'Tooth width', 1.25, 0.5, 4), unit: 'px' },
      color('sweep_min_color', 'Minimum rung', '#f43f5e'),
      color('sweep_crossed_color', 'Crossed rung', '#ef4444'),
      { ...range('sweep_tick_scale', 'Rung dot size', 1, 0.25, 3), unit: '×', globalKey: 'global_marker_scale' },
      { ...range('sweep_text_scale', 'Text size', 1, 0.75, 1.5), unit: '×', globalKey: 'global_text_scale' },
      color('sweep_datum_face_color', 'Isolated datum face', '#4ade80'),
      range('sweep_datum_face_opacity', 'Datum face opacity', 0.22),
      range('sweep_result_face_opacity', 'Result face opacity', 0.88, 0.1, 1),
    ],
  },

  // ---- Annotations ----
  {
    category: 'Annotations', label: 'Markers', mode: 'results', available: 'setupOutlines', toggles: [], settings: [
      { ...range('annotation_marker_scale', 'Marker size', 1, 0.25, 3), unit: '×', globalKey: 'global_marker_scale' },
      range('annotation_marker_opacity', 'Marker opacity', 0.95),
    ],
  },
  {
    category: 'Annotations', label: 'Labels & leaders', mode: 'results', available: 'setupOutlines', toggles: [], settings: [
      color('annotation_text_color', 'Text color', '#d8e2ee'),
      range('annotation_text_opacity', 'Text opacity', 0.95),
      { ...range('annotation_text_scale', 'Text size', 1, 0.75, 1.5), unit: '×', globalKey: 'global_text_scale' },
      toggle('annotation_leader', 'Show leader', true),
      leaderPath('annotation_leader_mode', 'Leader path'),
      { ...range('annotation_leader_width', 'Leader width', 1.25, 0.5, 3), unit: 'px' },
      range('annotation_leader_opacity', 'Leader opacity', 0.85),
      { ...range('annotation_leader_length', 'Leader length', 1, 0.25, 3), unit: '×' },
    ],
  },
];

// Setup-only and legacy compatibility style keys remain registered for viewer
// defaults and saved templates.
const SETUP_STYLE_DEFAULTS = [
  range('marker_scale', 'All marker sizes', 1, 0.25, 3),
  range('marker_opacity', 'All marker opacity', 1),
  range('force_arrow_scale', 'Both arrow sizes', 1, 0.25, 2),
  ...axisColors('model_axis'),
  range('model_axis_opacity', 'Axis opacity', 1),
  range('model_axis_head_scale', 'Axis head width', 1, 0.25, 2),
  color('origin_color', 'CAD origin', '#f5f8fa'),
  range('origin_opacity', 'Origin opacity', 1),
  range('origin_scale', 'Origin size', 1, 0.25, 3),
  visibilityToggle('bounds_center', 'Center marker', false),
  color('bounds_color', 'Bounds center', '#e879f9'),
  range('bounds_center_opacity', 'Center opacity', 1),
  range('bounds_center_scale', 'Center size', 1, 0.25, 3),
  visibilityToggle('bounds_box', 'Extents box', false),
  color('bounds_box_color', 'Extents box color', '#e879f9'),
  range('bounds_box_opacity', 'Extents box opacity', 0.65),
  color('reference_edge_color', 'Color', '#8be9fd'),
  range('reference_edge_opacity', 'Opacity', 0.85),
  visibilityToggle('face_probe', 'Show hovered face ID'),
  color('probe_background', 'Panel background', '#101822'),
  range('probe_background_opacity', 'Panel opacity', 0.92),
  color('probe_text_color', 'Text color', '#ecf2f8'),
];

const FACE_ROLE_VISIBILITY_KEYS = new Set(Object.keys(FACE_ROLE_VISIBILITY));

/** True when `key` is a pure visual styling setting (not visibility or feature mode). */
export function isAppearanceStylingKey(key) {
  const setting = APPEARANCE_SETTINGS[key];
  if (!setting) return false;
  if (setting.visibilityOnly) return false;
  if (FACE_ROLE_VISIBILITY_KEYS.has(key)) return false;
  if (FEATURE_CONFIG_KEYS.has(key)) return false;
  return true;
}

export const APPEARANCE_SETTINGS = Object.fromEntries(
  APPEARANCE_GROUPS.flatMap(({ settings }) => settings.flatMap((setting) =>
    (setting.alongside ? [setting, setting.alongside] : [setting]).map((entry) => [entry.key, entry]),
  )).concat(
    SETUP_STYLE_DEFAULTS.map((entry) => [entry.key, entry]),
    FACE_ROLE_LOOKS.map(([role, label]) => {
      const key = faceRoleVisibility(role);
      return [key, toggle(key, `Show ${label.toLowerCase()}`)];
    }),
  ),
);
export const APPEARANCE_DEFAULTS = Object.fromEntries(
  Object.values(APPEARANCE_SETTINGS).map(({ key, value }) => [key, value]),
);

export function appearanceSettingValue(key, value) {
  const setting = APPEARANCE_SETTINGS[key];
  if (setting.type === 'color') {
    return typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value)
      ? value.toLowerCase() : setting.value;
  }
  if (setting.type === 'checkbox') return typeof value === 'boolean' ? value : setting.value;
  if (setting.type === 'select')
    return setting.options.some((option) => option.value === value) ? value : setting.value;
  return Number.isFinite(value) ? Math.max(setting.min, Math.min(setting.max, value)) : setting.value;
}

/**
 * Legend color partners that must always stay synchronized when any member is
 * updated. Visibility booleans remain independent per item and per view.
 */
export const LINKED_LEGEND_COLOR_GROUPS = [
  [
    'load_arrow_color',
    'setup_load_arrow_color',
    'loaded_color',
    'offset_color',
    'offset_node_color',
    'bore_cross_color',
    'bore_color',
    'seat_color',
  ],
  [
    'reaction_arrow_color',
    'fixed_color',
    'point_restraint_marker_color',
  ],
  [
    'rigid_wall_plane_color',
    'rigid_wall_normal_arrow_color',
  ],
  [
    'tail_preview_color',
    'tail_ring_color',
  ],
];

const LINKED_COLOR_MAP = new Map();
for (const group of LINKED_LEGEND_COLOR_GROUPS) {
  for (const key of group) LINKED_COLOR_MAP.set(key, group);
}

/** Expand an appearance patch so updating any linked legend color updates all of its partners. */
export function expandLinkedColorPatch(patch) {
  if (!patch || typeof patch !== 'object') return patch;
  const expanded = { ...patch };
  for (const [key, value] of Object.entries(patch)) {
    const group = LINKED_COLOR_MAP.get(key);
    if (!group || typeof value !== 'string') continue;
    for (const partner of group) expanded[partner] = value;
  }
  return expanded;
}

/** Normalize saved appearance preferences so each linked legend color group shares one color. */
export function syncLinkedLegendColors(appearance) {
  if (!appearance || typeof appearance !== 'object') return appearance;
  const synced = { ...appearance };
  for (const group of LINKED_LEGEND_COLOR_GROUPS) {
    const primary = group.find((key) => typeof synced[key] === 'string' && /^#[a-f\d]{6}$/i.test(synced[key]));
    if (!primary) continue;
    const value = synced[primary].toLowerCase();
    for (const key of group) {
      if (key in synced) synced[key] = value;
    }
  }
  return synced;
}
