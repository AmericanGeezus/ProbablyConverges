# Prescribed displacements & virtual bore interference fits

A **prescribed displacement** imposes a known linear, face-normal, radial, or
angular motion on selected faces and reports the generalized force or torque
required to achieve it — answering *"How much force would it take to move this
that far?"* or *"How much torque would it take to twist this that far?"*

A **virtual cylindrical bore interference fit** builds on CalculiX unilateral
surface-to-surface contact so a single profiled part (such as an
interference-fit pin, dowel, or bushing) can be studied inside a rigid mating
bore without modeling and importing the mating bore CAD.

## Preview a setup

Open **Loads** from the setup ledger. Guided setup still asks for a support.
A displacement or a virtual bore can be the only load in a CalculiX study.

- **Prescribed displacement** — choose Linear, Normal, Radial, or Angular and
  click faces on the model. Shift-click matches similar faces. A plane can
  supply its center and normal, and a cylinder can supply its axis. The arrows
  illustrate direction. The entered amount sets the actual travel or angle.
- **Interference fit** — choose **Detect pin**. The amber sleeve shows the
  selected engagement. Move **Section** to inspect the pin and bore at the
  blue ring. The sketch cuts the undeformed CAD, including hollow walls.
  A 5.9 mm pin in a 5.8 mm bore has a −0.1 mm diametral fit, or 0.05 mm of
  interference per side. Switching conventions or units preserves the fit.
- Start and end are measured along the detected axis from the pin datum.
  **Full length** restores automatic limits. **Link to sliding** makes the
  breakaway coefficient follow the sliding coefficient again. Material pair
  presets are estimates. **Confirm fit** shows a summary, then **Confirm**
  saves the Loads changes.

Loads temporarily shows the guides for the arrangement you’re editing.
Leaving Loads restores your visibility settings. To bring the guides back,
open **Setup** in the bottom bar, turn on **Show all setup items**, then
choose **Virtual bore** or **Prescribed displacement**. The insertion arrow
and motion values have separate switches. The section ring follows the
**Section** slider while editing a fit.

In Results or Compare, open **Appearance → Setup → Displacement & interference fit**
to style the guides, including the section ring and selected face highlight.
Arrow and text sizes change only the display. Appearance templates save
the styles and leave visibility choices alone.

**Copy to Draft → New geometry revision** clears face assignments and opens
the previous setup for reference. In **Loads → Interference fit**, choose
**Detect with previous fit** to reuse the signed fit or mating bore diameter,
friction and push direction relative to the new pin axis. Detection finds
the new faces and diameter and starts with full engagement. Check the arrow
and adjust any partial engagement before confirming. Prescribed displacements
need new face and direction selections.

For a previously centered or rotated pin, check the engagement length and
direction. If the bore extends beyond the pin, use **Re-detect** to refresh
the axis and datum. Recheck custom limits before solving. The preview shows
the intended seated position. The solve determines where pressure develops
within that span. It does not simulate the insertion stroke.

## Modes and coordinate semantics

All geometry and directions live in **study coordinates (mm)**. Length units
reuse `web/contracts/contact-fit.json` (`mm`, `in`); angular motion uses
degrees (`deg`).

| Mode | Sign convention | Default coupling | What is restrained | What stays free |
|---|---|---|---|---|
| `linear` | `+` along `direction`; `−` opposite | `local` | Translation along `direction` only (or all relative face motion for `rigid`) | Transverse Poisson contraction and orthogonal motion (local) |
| `face_normal` | `+` outward along surface normal; `−` inward | `local` | Local outward normal component at each node (curved geometry supported) | Tangential motion along the surface |
| `radial` | `+` outward from axis; `−` inward toward axis | `local` | Local radial component relative to `(axis_origin_mm, axis_direction)` | Axial and circumferential motion |
| `angular` | Right-hand rule about `axis_direction` (`deg`) | `rigid` | Local rotation `ROT 3` about the axis (plus relative deformation within the rigid face) | Unprescribed 5 global rigid-body DOFs (`rigid`), or radial/axial motion (`local`, small angle only) |

## Solver formulation (CalculiX only)

Owned by `pc/calculix_prescribed_displacement.py` and
`pc/calculix_interference_fit.py`, backed by shared schemas in
`pc/prescribed_displacement.py` and `pc/interference_fit.py`.

### Prescribed displacements
- **Aligned `linear` (`local`):** Direct single-DOF `*BOUNDARY` (`FIXED`-free
  transverse contraction). Global reaction vector is `(sign * RF_dof) * unit_dir`.
- **Non-aligned `linear`, `face_normal`, `radial`, `angular` (`local`):**
  Pivot-first `*EQUATION` (`equations.f` eliminates the first term) paired
  with a scalar dummy node carrying `*BOUNDARY` `dummy,1,1,rhs`. CalculiX
  reports the exact Lagrange multiplier on `RF[dummy,1]`, recovering generalized
  effort even when net Cartesian force cancels to zero (e.g., uniform bore
  expansion).
- **`linear`/`angular` (`rigid`):** `*RIGID BODY` with `*TRANSFORM,TYPE=R`
  aligned to the prescribed axis/direction and weak `1e-6` `SPRING1`
  stabilization on the 5 unprescribed global rigid-body DOFs. Because CalculiX
  2.23 reports `0` on `ROT`/`REF` nodes in `*NODE PRINT RF`, reactions are
  recovered from the coupled surface nodes (minus any applied nodal loads) and
  angular moments use the deformed `REF` node arm under `NLGEOM`.
- **Curve history:** Each item writes `*NODE PRINT,NSET=PD_MON{k},GLOBAL=YES,FREQUENCY=1`
  for `U,RF` across accepted increments without bloating `NALL`/`EALL`. Final
  evaluation requires an exact final-time block (no fallback to earlier
  increments).
- **Large deflection (`NLGEOM`):** Supported for `linear` and `angular`
  (`rigid`). Rejected for local `face_normal`, `radial`, and `angular` because
  reference-configuration constraint directions do not rotate with the deformed
  surface.

### Virtual cylindrical bore interference fit
- **Fit semantics:** Reuses `web/contracts/contact-fit.json` via
  `pc/contact_fit.py` (positive = clearance, negative = interference;
  `diametral` divides by `2` to yield radial gap in mm). Specify **either**
  `fit` **or** `bore_diameter_mm` (mutually exclusive).
- **Exterior auto-selection:** `POST /api/models/{id}/select-cylindrical-faces`
  detects bounding OD, axial span, outward exterior faces (avoiding manual
  selection on 1,200+-face profiled pins), and any coaxial inward through-bore
  using vertex radii to avoid chord-centroid sag.
- **Master bore sleeve:** 120-segment circumscribed `C3D8` rigid master ring
  (`r_poly = bore_r / cos(π/120)`, inward face `S6`) so line-to-line `0.00 mm`
  clearance produces `0.0 N` / `0.0 MPa`.
- **Curved slave geometry:** `project_cylindrical_midside_nodes` projects C3D10
  midside nodes onto analytic cylinders **only** on true curved cylindrical
  faces (constant corner radius and curvature spread > 0.5°), preserving flat
  rib crests on profiled pins.
- **Contact & stabilization:** Frictionless linear penalty
  `TYPE=SURFACE TO SURFACE` (`k_n = 50 * E / h`) so radial seating does not
  lock axially. When no nodal/bilateral support exists, `1e-4 N/mm` `SPRING1`
  stabilization springs are added to 3 spread nodes; unilateral rigid stops do
  not suppress this stabilization.

## Directly solved vs. derived estimates vs. not determined

### Directly solved (fitted static state)
- Specified radial/diametral interference and achieved radial compression.
- Inner-bore contraction (area-weighted on hollow pins).
- Total normal contact force and radial compression force.
- **Nominal bore mean pressure** (`F_r / 2πrL`, directly comparable to Lamé)
  and **active-patch mean pressure** (`F_n / A_active`), plus peak `CSTR`
  pressure, CFN active contact area, and axial contact extent.
- Stress, strain, and equivalent plastic strain (`PEEQ`) when plasticity is
  enabled.

### Derived Coulomb estimates (fitted state)
Explicitly labeled as **derived estimates** from the solved contact state and
literal radial master normals (`e_r`, zero axial wedging from the cylinder
itself), NOT simulated peak push-in forces:
- Steady-state axial sliding resistance (`μ_k`) and breakaway resistance (`μ_s`).
- Insertion and extraction resistance estimates (extraction clamped at `0` and
  flagged `self_ejecting` if geometric chamfer wedging exceeds friction).
- Rotational breakaway and sliding torque (`Σ μ F_n r sin θ`).
- Separate geometric chamfer wedging force (computed from slave-facet normals
  for transparency).

### Not determined from a fitted-state rigid-bore solve
- **Transient peak insertion force** during entry and progressive engagement
  (requires a full axial push-in simulation with entry contact and friction).
- **Rib ploughing, shaving, or localized galling** during entry.
- **Mating bore compliance, expansion, or yielding** (rigid bore is assumed).
- **Time-dependent creep, stress relaxation, or thermal drift.**
- **Note on elastic runs:** Linear-elastic interference fits overestimate peak
  stress and contact force whenever local crest pressure exceeds yield. Enable
  material plasticity to estimate permanent deformation and yielding-limited
  retention.

### Quadrature note
CalculiX `TYPE=SURFACE TO SURFACE` uses a 7-point unequal-weight Gauss rule on
triangular slave faces, and `CFN`'s scalar `normal force` is vector-projected
(`printoutcontact.f:271`), which cancels to zero on a closed symmetric cylinder.
Active `CSTR` row weights are normalized to the solver's authoritative `CFN`
active contact area — exact for uniform pressure and approximate when pressure
varies strongly inside a single facet.

## Supported and unsupported combinations

- **CalculiX only:** Both `prescribed_displacements` and `interference_fits`
  require `calculix-static` (rejected on `skfem-static` via
  `web/contracts/solver-compatibility.json`).
- **Disjoint MPC ownership:** Prescribed displacements (both `local` and
  `rigid`) cannot share nodes with fixed supports, pinned-hole rigid bodies, or
  sliding-plane equations. Orthogonal local PDs on the same node are allowed;
  inconsistent redundant equations are rejected.
- **Contact CSTR separation:** Because CalculiX writes one global `CSTR/CDIS`
  block, interference-fit slave faces cannot overlap rigid-stop or screw-mount
  contact faces.
- **Single-part virtual bore:** One virtual cylindrical bore per study; use
  assembly contact for multi-part fits or offset shaft/bore loading.

## Reading the results

Summary shows signed motion effort and opposing reaction for each prescribed
item. A radial squeeze can require substantial effort while the Cartesian
forces on opposite sides cancel. Use the motion and bore guide buttons to
check the original setup against the result. These guides depict the setup,
not a spatial distribution of solved forces.

For a verified history with multiple samples, the effort plot covers the
first through last saved increment. Secant stiffness uses the change in
effort divided by the change in travel. Work sums trapezoids in step order,
using radians for rotation and reporting N·mm as mJ. No unloaded point is
assumed. New rigid histories use the deformed moment arm for nonlinear
rotation. If intermediate coupled reactions cannot be recovered reliably,
only the final point is reported. Older rigid curves without a recovery
basis are omitted from the plot.

For a virtual bore, select a pressure band to read the active area, force
and patch mean at that position along the axis. The total contact area as
a percentage of nominal sleeve area is different from the percentage of
engagement length carrying load. The bands give no circumferential detail.
Older inner-radius contraction estimates give extra weight to shared nodes.
New results count each node once with its accumulated tributary area.

Compare matches prescribed items by ID and mode. Check the setup differences
before interpreting a change. Fit compression uses micrometres in Compare
to preserve small differences between pins. Empty cells mean unavailable.

## Glossary entries

Start at `load-arrangement` in `web/glossary-data.js`. The arrangement
cards link to the individual settings. Results also links to
`generalized-reaction`, `motion-history`, `bore-pressure-profile` and
`derived-friction-estimate`.
