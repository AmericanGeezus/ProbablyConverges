# Layer-aware structural workflow

The layer workflow is a solid-continuum approximation. Click the planar face that was on the print bed before or after choosing the study
orientation. The selection follows the part when the study orientation changes.
Its normal is saved in study coordinates and does not change the study frame, load,
gravity, or camera. It represents the normal to all layers; rotation within the layer
plane is deliberately ignored. Both solvers use the same transversely isotropic
linear-elastic constants in this frame: the built-in solver assembles the rotated
stiffness tensor (small-deformation only), while CalculiX receives the equivalent
orthotropic constants with a local orientation aligned to the layer normal, which
also works with large bending, coupled bolt-hole support, and optional yielding.
Mesh, stress, displacement,
strain and reaction results use the existing structural result format.

Every material record has the same top-level `layer_model` field. It is `null` when
the material has no directional preset; otherwise it contains the model name,
eight directional/indicator properties, per-property `value_basis`, source, and
assumptions. Bundled layer-aware presets currently cover Bambu PETG HF, Bambu
PETG-CF and Bambu PLA Basic. Each uses the TDS X-Y and Z tensile moduli with 100%
infill and the manufacturer's conditioning; Poisson ratios and through-layer shear
remain estimates. The opening reference starts from the printed Z tensile strength.
Shear and yield-onset references are editable starting estimates. The selected
preset, edited values, per-value basis, source and assumptions are snapshotted in
every new run.

The material panel exposes all five directional elastic inputs and three editable
indicator references. Choosing another layer-aware material fills the fields from
its preset; edits are saved with the run. Positive references and a positive-definite
elastic compliance are required.

For each integration point, opening is the tensile part of normal traction on the
layer plane; shear is the magnitude of tangential traction. Layer demand is 100 times
the larger of opening/opening reference and shear/shear reference at the same point.
It does not account for opening/shear interaction. Yield demand is 100 times von Mises
stress / assumed yield reference; it is an isotropic onset proxy, not directional
plasticity. Reported peaks are unsmoothed integration-point values; surface colors
are averaged. Peak locations, element-average tensors and indicators, and the full
integration-point stress tensors, positions and weights are saved with the run. Neither indicator models plasticity, layer separation or crack
propagation. Toolpaths are not modeled; walls, skins and infill are homogenized when a
[print configuration](#print-configuration-walls-skins-infill) is set. The existing supports remain idealized; a full clamp or contact
with the aluminum inserts is not modeled. Coupled bolt-hole supports stay
small-deformation; CalculiX large deflection combines with layer orientation and
yielding, but not with the coupled-hole support.

An earlier layer-aware smoke test used the retired `FEM-CornerTestBracket.step`
fixture. Its
STEP-coordinate face 55 is a large flat diagonal face with normal approximately
(0.577, -0.577, 0.577). Face IDs can
change after study reorientation; the user should select the intended bed face on
the reoriented model rather than relying on this ID. A smoke solve on the original
geometry with face 55 as the layer plane, face 19 fixed, face 21 loaded, and 10 N in
-Z solved on a 5 mm target mesh (3,122 tetrahedra) with relative force imbalance
1.3e-13. This is a software check with illustrative supports and loading, not a
capacity prediction or a validation of the print approximation.

The results Appearance panel has a **Print layers** group for layer-aware runs.
Its layer height, offset, visibility, color, opacity and line width change only a
surface guide anchored at the saved bed plane; they do not change mesh, stiffness,
strength references, or the solver. Lines interpolate undeformed coordinates and
follow the displayed deformation. They represent ideal parallel layers, not slicer
toolpaths or actual layer defects. Older layer-aware runs can display the guide using
their saved model's selected face, but must be recalculated to produce new indicators.

Detailed Analysis supports the saved layer opening, shear, layer-demand and yield-onset
fields on the surface and in internal regions. Internal inspection reconstructs these
values from the saved integration-point stress tensors and the references snapshotted
with the run. For the built-in solver, each integration point gets an equal share of
its element volume when calculating region averages and percentiles: the solver's
quadrature includes a negative weight, which cannot represent a probability percentile.
The result is an approximate sample-volume weighting; peaks use the actual raw samples.
Earlier layer-aware runs without saved tensors/indicator arrays require recalculation.

In Design Studies, print-bed orientation is recorded per revision; layer material
properties and loads remain shared. Existing revisions made from saved runs recover
their orientation from those runs. Imported revisions require a flat print-bed face
before calculation. Comparisons offer the four layer/yield fields when both saved runs
contain them, a shared reference scale when their references agree, peak annotations,
and view-only layer lines and a print-direction arrow. The arrow points away from the
bed face; the lines and arrow do not affect the calculation.

## Print configuration (walls, skins, infill)

A printed body can carry a print configuration: wall count, line width, top and bottom
skin layers (0 allowed, meaning exposed infill), layer height, infill percentage
(5-100), infill pattern (gyroid or grid), and cavity treatment (infill or empty). It
requires a layer-aware material and a print-bed face, works with CalculiX only, and
covers elastic behavior only (no yielding). Bodies with isotropic materials stay solid.
The bed face is entered for each distinct part and propagates to matching copies
unless a body is overridden.

Perimeters and skins use the body's printed layer card. The core is homogenized:

- Gyroid: layer stiffness × density^1.6 (basis: assumed).
- Grid: two families of vertical walls. Through-layer modulus = density × E-through;
  in-plane = density/3 × E-in-plane; through-layer shear = density/2 × G (basis:
  derived). It is meant for ordinary densities and does not approach solid near 100%.

Gyroid also offers an opt-in **experimental wall-support correction**. Signed curvature
is estimated from neighboring mesh facets in the printed-layer plane. The core tensor
is multiplied by 0.482 at the inner perimeter and ramps linearly back to 1 over 4 mm.
Planar and concave walls receive the full correction; smoothstep reduces it on convex
walls. Only the core contribution changes: perimeter/skin stiffness, density, infill
percentage, and empty-cavity treatment are unchanged. The correction uses four bounded
material bins in addition to the shell-fraction bins. Where curvature cannot be estimated,
baseline core stiffness is used and the fallback fraction is recorded in the result.
This is an empirical calibration for wall support, not a toolpath or contact model.

Default path, element blend: each element is classified by 20 interior sample points.
Perimeters are measured in the layer plane, so the wall band scales with how upright
the face is. Skins are found by crossing the surface within the top and bottom
thickness along the build direction. The shell fraction is rounded to 10% bins, and
stiffness is blended assuming equal strain. Skin assignment is recomputed per run from
the build direction, so the same face can be a perimeter or a skin depending on
orientation.

Optional hollowed export: export the part shelled inward by its wall thickness (walls ×
line width). The cavity's own faces bound an infill core created at meshing, with no
offsets or Booleans, giving a conformal shell/core interface. The cavity choice controls
only the enclosed void: it can be modeled as sparse infill or left empty. The surrounding
CAD wall is dense material, not infill. The preview reports cavities and measured CAD wall
thickness; the run records whether it matches the entered walls within one line width.
Cavity faces become internal, and loads or supports on them are rejected while filled.
Skins thinner or thicker than the CAD wall are still assigned by the classifier.

Results: in elements that contain shell, stress is the recovered perimeter/skin stress
(printed layer stiffness × element strain). Infill-only elements keep homogenized stress
and are excluded from layer and yield indicators, including internal inspection. Nodes
with no evaluation are listed in the result (`layer_not_evaluated`) and shown as not
evaluated. Self-weight uses the infill density for the core.

The run summary gives, per body, the settings, derived values, value basis, shell volume
fraction, shell resolution (hollowed export or element blend), median element edge, and
thinnest shell ratio. A blended body below 60% shell gets a note suggesting a hollowed
export. There are no directional error warnings.

Software checks under illustrative fixtures (not validation):

- PETG-HF cantilever, 100 × 20 × 10 mm, 15% gyroid, 3 walls, 5/5 skins, against a
  sandwich-beam hand calculation. Element blend deflected 36% more at a 4 mm mesh, 21%
  more at 2.5 mm and 8% more at 1.6 mm. Hollowed export deflected about 7% more at both
  4 and 2.5 mm.
- Matched comparisons on real parts: bodies with 66-88% shell changed 2-5% when shell
  placement was exact. A 33.5%-shell lamp mount changed about 10-11%. The sign depends
  on the load path.
- Skin choice and print orientation can matter as much as or more than infill. On the
  lamp mount, 1 mm skins against a dense 2.5 mm wall increased deflection by 11-25%,
  depending on build direction.
