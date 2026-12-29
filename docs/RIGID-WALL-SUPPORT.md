# Rigid wall supports

A **rigid wall support** models a frictionless, stationary planar obstruction in
study coordinates so a part or compliant mechanism can move freely until it
meets a surrounding surface, resist penetration in compression, slide
tangentially without friction, and separate cleanly — without importing a
housing or chassis assembly.

## Motivation

Existing **wall-normal supports** (`surface_normal`) enforce a bilateral
zero-normal-displacement constraint (`*EQUATION`) on selected flat faces. That
prevents both penetration and separation, which overconstrains compliant
mechanisms such as snap fits, clips, and cantilevered springs that pull away
from or shift along an adjacent wall under load.

Rigid wall supports replace that bilateral constraint with unilateral
push-only contact against a stationary plane while preserving all existing
`surface_normal` behavior for cases that want bilateral roller restraint.

## Coordinate and geometry semantics

All rigid wall quantities live in **study coordinates (mm)**:

| Field | Meaning |
|---|---|
| `origin_mm` | Reference point on the un-offset wall plane `[x, y, z]` in study coordinates |
| `normal` | Direction pointing into the **permitted side** (normalized to unit `n`; `-n` is the blocked/solid side) |
| `clearance_mm` | Non-negative initial gap offset (`>= 0`, default `0`) moving the contact plane away from the permitted side |
| `faces` | Participating CAD contact faces on the part (flat or curved) |
| `name` | Optional display label (e.g. `Chassis wall`) |

- **Effective contact plane:** `wall_point_mm = origin_mm - clearance_mm * n`
  (`pc/rigid_wall.py :: wall_plane_point`).
- **Signed clearance:** for any point `x` in study coordinates,
  `d(x) = (x - wall_point_mm) · n = (x - origin_mm) · n + clearance_mm`.
  Points with `d(x) >= 0` lie on the permitted side; `d(x) < 0` is penetration
  into the blocked side.
- **Face-aligned default:** aligning a rigid wall to a flat CAD face in Setup
  (`web/workspace/rigid-walls.js :: rigidWallFromFace`) places `origin_mm` at
  the study-space face center and sets `normal = -outward_normal` directly
  from the outward face normal (never from body centroid), ensuring the wall
  sits outside the face even on concave or C-shaped parts.
- **Initial penetration check:** pre-solve validation (`pc/rigid_wall.py :: validate_rigid_walls`)
  and live Setup feedback reject walls whose selected contact faces start more
  than `1e-2 mm` (`INITIAL_PENETRATION_TOLERANCE_MM`) inside the blocked side.
  Only the selected participating faces are checked, allowing localized
  obstructions when other parts of the geometry extend beyond the plane.

## Solver formulation and engineering decisions

Owned by `pc/calculix_rigid_wall.py` (using shared numerics from
`pc/calculix_contact_numerics.py` and contact parsing from
`pc/calculix_contact.py`):

- **Master surface:** Each rigid wall is emitted as one fixed, oversized
  `C3D8` rigid master brick extruded strictly into the blocked `-n` side
  (thickness `clamp(0.05 * span, 1, 20) mm`, half-extent padded by
  `max(2 * span, 20) mm` around the model's projection onto the plane) with
  all 8 nodes locked via `*BOUNDARY` in DOFs `1..3`. Element face `S2` lies
  exactly on `wall_point_mm` with outward normal `+n`.
- **Contact formulation:** CalculiX finite-sliding face-to-face linear penalty
  contact (`*CONTACT PAIR, TYPE=SURFACE TO SURFACE` with
  `*SURFACE BEHAVIOR, PRESSURE-OVERCLOSURE=LINEAR` and no `*FRICTION`).
  Penalty stiffness reuses `fixture_surface_penalty` (`k_n = 50 * E / h`,
  using the deformable body's modulus and mesh size — or `min(E) / min(h)`
  across participating bodies in assemblies).
- **Why `TYPE=SURFACE TO SURFACE` (`mortar=1`):**
  - Supports finite sliding and changing contact locations under `*STEP, NLGEOM`
    (CalculiX re-evaluates slave–master projections at every increment).
  - Integrates cleanly over quadratic `C3D10` slave faces with zero tensile
    adhesion at positive clearance (whereas `TYPE=NODE TO SURFACE` linear
    penalty in CalculiX requires nonzero tension at infinity).
  - Uses the same CalculiX contact type (`mortar=1`) as assembly contact and
    screw wall clamps, keeping rigid walls compatible with assembly contact in
    the same deck.
- **Rigid-body restraint policy:** Because a frictionless unilateral wall only
  resists penetration in one direction and may begin with positive clearance,
  rigid walls add **no** rows to the 6-DOF rigid-body restraint checks
  (`pc/structural_restraint.py`, `web/workspace/support-restraint.js`, and
  `pc/calculix.py`). A part still requires mounting supports (or bonded
  connectivity to a supported body) to prevent free rigid-body motion.
- **Small-deformation moment balance (`NLGEOM` off):** In CalculiX
  (`printoutcontact.f`), `CFN`/`CFS` moments about the origin are integrated
  at deformed slave coordinates (`co + vold`) even in small-deformation steps,
  whereas linear elasticity balances nodal forces in the undeformed
  configuration (`co`). When `large_deflection` is enabled (`NLGEOM`), both
  sides use deformed coordinates and `pc/calculix.py` enforces the strict
  `1e-3` moment balance tolerance. Only when `large_deflection` is off does
  `pc/calculix.py` add a bounded allowance proportional to
  `sum(||F_wall|| * (max_slip + max_penetration))` (capped at `2e-2`),
  matching the exact `O(u × F_wall)` coordinate offset while keeping force
  balance strict (`1e-3`).

## Contact and reaction evidence

For every rigid wall, `summary["rigid_walls"]` records:

- `engaged`, `contact_area_mm2`, `active_contact_nodes`
- `reaction_force_n`, `normal_force_n`, `integrated_normal_force_n`,
  `shear_force_n` (near zero for frictionless walls), `moment_about_origin_nmm`
- `center_of_pressure_mm` — reconstructed analytically on the contact plane
  from `(wall_point_mm · n) n + (n × M_normal) / F_n` when engaged
- `max_contact_pressure_mpa` (from CalculiX `CSTR`)
- `max_tangential_slip_mm` (from solved nodal tangential displacement and `CDIS`)
- `min_initial_clearance_mm`, `min_final_clearance_mm`, `max_penetration_mm`
- `normal_stiffness_n_mm3`, `formulation`, and wall geometry echo

Rigid wall reaction forces and moments are included in global equilibrium checks
and attributed to participating bodies in assembly results.

## Known limitations

- **CalculiX only:** Not supported by the built-in `skfem-static` solver.
- **Incompatible with screw wall clamp (`wall_clamp`):** Screw wall clamps
  require exclusive mounting ownership.
- **Frictionless, stationary, unbounded plane:** No wall friction, prescribed
  wall motion, wall compliance, or finite-extent wall clipping; only the
  selected participating faces interact with the wall.
- **Normal pairing angle (~45°):** CalculiX `slavintpoints.f` pairs slave
  facets whose outward normal opposes the wall normal within ~45°
  (`anglesm < -0.7`). Faces grazing a wall beyond ~45° may not engage unless
  facing facets are included in the contact selection.
- **Penalty overclosure:** Linear penalty contact permits small elastic
  overclosure (`pressure / k_n`). Results flag a warning if penetration
  exceeds `5%` of the contact mesh size so the user can refine the contact
  region when tighter stop accuracy is needed.
- **No self-contact:** Rigid walls do not detect part-to-part or self-contact
  beyond explicitly configured assembly contact pairs.
