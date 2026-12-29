"""CalculiX adapter for surface-to-surface rigid-shaft bearing contact.

The accepted physical record is the ``offset_load.bearing`` selection: a
frictionless, ideal-fit rigid shaft in a mounting bore, with a shoulder pad and
an optional tail bearing. The shaft is the *master* side of native CalculiX
``*CONTACT PAIR,INTERACTION=...,TYPE=SURFACE TO SURFACE`` contact; the selected
part faces are the slaves. One rigid body (``*RIGID BODY``) carries the bore
ring, shoulder plate and tail ring, so the offset load applied at its
reference/rotation nodes is transferred to the part exclusively through
push-only penalty contact.

Deck conventions
----------------
- Local frame ``(x, y, axis)`` comes from ``pc.frames.y_projected_frame`` with
  ``bore_rotation_deg``. ``*TRANSFORM,NSET=SHAFTROT,TYPE=R`` uses ``[x,y]`` so
  local rotational DOF 3 is the shaft axis (the free spin direction, restrained
  by ``SHAFTROT,3,3`` because friction cannot resist it).
- The axial origin is ``entrance`` (shoulder plane projected onto the axis);
  ``z`` is along ``axis``. ``bore_depth`` is the distance to ``other_end``.
- Bore master arcs use ``pc.frames.BEARING_QUADRANT_SPECS[q].arc_start_rad``,
  i.e. quarter 0..3 covers ``[pi,3pi/2]``, ``[pi/2,pi]``, ``[0,pi/2]`` and
  ``[3pi/2,2pi]`` measured from ``x`` toward ``y``. This matches
  ``pc.frames.bearing_quarter_planes`` exactly (not a naive ``q*90 deg``).
- C3D8 faces (``gencontelem_f2f.f``): S1 = 4,3,2,1; S2 = 5,6,7,8;
  S4 = 2,3,7,6. The annular bricks therefore expose S4 with outward radial
  normal ``+r``, and the shoulder plate exposes S1 with outward normal
  ``-seat_normal`` facing the part's shoulder facets.

Step coexistence
----------------
Shaft contact pairs are removed in the first preload step with
``*MODEL CHANGE,TYPE=CONTACT PAIR,REMOVE`` and added in the working step with
``ADD``. CCX 2.23 rejects a ``*CONTACT PRINT,SLAVE=...,MASTER=...`` card for a
removed pair, so shaft CF/CSTR/CDIS requests are emitted only in the working
step. CCX's face-to-face contact activation also stores any polygonal
master/slave initial penetration as the strain-free reference clearance, so an
inscribed (rather than circumscribed) master polygon does not create a press
fit on a faceted bore.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .assembly_connections import exterior_element_faces, write_element_surface
from .calculix_contact import write_contact_output
from .calculix_contact_numerics import (
    SurfacePenaltyParameters,
    fixture_surface_penalty,
    write_surface_interaction,
)
from .calculix_rigid_wall import _parse_cstr_cdis
from .contact_fit import INITIAL_PENETRATION_TOLERANCE_MM
from .frames import BEARING_QUADRANT_SPECS, y_projected_frame
from .offset_load import assembly_points
from .shaft_bearing import tail_contact_nodes, validate_bearing_resultant

SHAFT_FIXTURE_MATERIAL = "SHAFT_FIXTURE"
SHAFT_FORMULATION = "surface-to-surface"
SHAFT_SPRING_STIFFNESS = 1e-6  # N/mm on SHAFTREF, N*mm/rad on SHAFTROT
SEGMENTS_PER_QUARTER = 30
PRESSURE_TOL_MPA = 1e-9


def surface_penalty_parameters(
    young_mpa: float, mesh_size_mm: float, *, formulation: str, friction=None
) -> SurfacePenaltyParameters:
    """Shaft penalty parameters from the shared contact numerics owner.

    ``friction`` is accepted as ``None`` only: the bearing is frictionless. The
    stiffness law (``50 E / h``) and friction stick slope belong to
    ``pc.calculix_contact_numerics``.
    """
    if friction is not None:
        raise ValueError("A rigid shaft bearing is frictionless; no Coulomb friction is accepted.")
    return fixture_surface_penalty(
        young_mpa, mesh_size_mm, friction_mu=None, formulation=formulation
    )


@dataclass
class ShaftPairContext:
    """One master/slave surface-to-surface contact pair in the shaft deck."""

    role: str
    master: str
    slave: str
    interaction: str
    faces: list[int]
    slave_nodes: np.ndarray = field(default_factory=lambda: np.array([], dtype=int))
    slave_faces: dict = field(default_factory=dict)


@dataclass
class ShaftSolverContext:
    """Prepared shaft geometry, numerics and fixture state for one run."""

    bearing: dict
    origin: np.ndarray
    axis: np.ndarray
    other_end: np.ndarray
    seat_point: np.ndarray
    seat_normal: np.ndarray
    entrance: np.ndarray
    bore_depth: float
    margin: float
    bore_radius_mm: float
    x: np.ndarray
    y: np.ndarray
    bore_quarters: list[int]
    bore_rotation_deg: float
    moment: np.ndarray
    penalty: SurfacePenaltyParameters
    bore_faces: list[int]
    loaded_facets: np.ndarray
    seat_facets: np.ndarray
    tail: dict | None
    tail_facets: np.ndarray
    tail_candidate_nodes: int
    tail_candidate_area_mm2: float
    tail_overlap: float
    arcs: list[tuple[float, float, int]]
    pairs: list[ShaftPairContext] = field(default_factory=list)
    contact_records: list[dict] = field(default_factory=list)
    reference_node: int | None = None
    rotation_node: int | None = None

    @property
    def tail_active(self) -> bool:
        return bool(
            self.tail
            and self.tail["length_mm"] > self.bore_depth
            and len(self.tail_facets)
        )


@dataclass(frozen=True)
class ShaftEvaluation:
    """Interpreted working-step shaft contact evidence and resultants."""

    active_nodes: int
    bore_reaction_n: np.ndarray
    shoulder_reaction_n: np.ndarray
    tail_reaction_n: np.ndarray
    shaft_bearing: dict
    tail_bearing: dict | None


def _merged_arcs(quarters) -> list[tuple[float, float, int]]:
    """Contiguous bore arcs from the selected quadrants, in the shared frame.

    A full 360 degree selection becomes one 120-segment closed ring; partial
    selections stay as independent 30-segment sectors. Angles are measured from
    ``x`` toward ``y`` using ``BEARING_QUADRANT_SPECS[q].arc_start_rad``.
    """
    arcs = []
    for quarter in sorted({int(q) for q in quarters}):
        if quarter not in range(len(BEARING_QUADRANT_SPECS)):
            raise ValueError("Select valid bore quarters (0..3).")
        start = BEARING_QUADRANT_SPECS[quarter].arc_start_rad
        arcs.append((start, start + np.pi / 2, SEGMENTS_PER_QUARTER))
    if not arcs:
        raise ValueError("Select at least one bore quarter.")
    arcs.sort()
    # The 270..360 degree sector wraps onto 0..90 degrees; shift it below zero
    # so a full circle is emitted as one continuous ring.
    if abs(arcs[-1][1] - 2 * np.pi) < 1e-9 and abs(arcs[0][0]) < 1e-9:
        start, end, count = arcs.pop(-1)
        arcs.insert(0, (start - 2 * np.pi, end - 2 * np.pi, count))
        arcs.sort()
    merged = []
    for start, end, count in arcs:
        if merged and abs(merged[-1][1] - start) < 1e-9:
            merged[-1] = (merged[-1][0], end, merged[-1][2] + count)
        else:
            merged.append((start, end, count))
    return merged


def prepare_shaft(config, offset, all_points, surface6, owners, loaded, surface_force):
    """Resolve the accepted bearing record into solver state.

    Keeps the physical policy in the owning domains: ``pc.shaft_bearing``
    validates the resultant and samples the tail, ``pc.frames`` owns the
    quadrant/frame convention, and ``pc.calculix_contact_numerics`` owns the
    penalty stiffness. Only solver-facing geometry is derived here.
    """
    bearing = offset["bearing"]
    origin = np.asarray(offset["origin"], float)
    axis = np.asarray(offset["axis"], float)
    axis /= np.linalg.norm(axis)
    other_end = np.asarray(offset["other_end"], float)
    bore_radius_mm = float(bearing["bore_radius_mm"])
    if bore_radius_mm <= 0:
        raise ValueError("The mounting bore radius must be positive.")
    seat_point = np.asarray(bearing["seat_point"], float)
    seat_normal = np.asarray(bearing["seat_normal"], float)
    seat_normal /= np.linalg.norm(seat_normal)
    if seat_normal @ axis <= 0:
        seat_normal = -seat_normal
    if seat_normal @ axis <= 0.1:
        raise ValueError("The shaft shoulder must cross the shaft axis.")
    entrance = origin + axis * ((seat_point - origin) @ seat_normal) / (axis @ seat_normal)
    bore_depth = max(0.0, float((entrance - other_end) @ axis))
    margin = min(0.5 * bore_radius_mm, max(0.5, 0.25 * bore_depth))

    offset_end = assembly_points(offset)[-1]
    moment = np.cross(offset_end - origin, surface_force)
    validate_bearing_resultant(surface_force, moment, axis, offset)
    moment = moment - axis * (moment @ axis)

    x, y, _ = y_projected_frame(axis, bearing.get("bore_rotation_deg", 0))
    penalty = surface_penalty_parameters(
        config["material"]["young_mpa"],
        config["mesh_mm"],
        formulation=SHAFT_FORMULATION,
        friction=None,
    )
    seat_facets = surface6[np.isin(owners, bearing["seat_faces"])]
    if not len(seat_facets):
        raise ValueError("The selected shoulder face has no mesh facets.")
    loaded_facets = np.asarray(loaded, dtype=int)
    if not len(loaded_facets):
        raise ValueError("The selected mounting bore has no mesh facets.")

    tail = bearing.get("tail")
    tail_facets = np.empty((0, 6), dtype=int)
    tail_candidate_nodes = 0
    tail_candidate_area_mm2 = 0.0
    tail_overlap = 0.0
    if tail:
        tail_facets = surface6[owners == tail["face"]]
        nodes, _, areas, _, tail_overlap = tail_contact_nodes(
            all_points, tail_facets, offset
        )
        if tail_overlap > INITIAL_PENETRATION_TOLERANCE_MM:
            overlap_text = f"{tail_overlap:.4f}" if tail_overlap < 0.1 else f"{tail_overlap:.2f}"
            raise ValueError(
                f"The extended shaft intersects shaft-end face {tail['face']} by {overlap_text} mm "
                f"(exceeds {INITIAL_PENETRATION_TOLERANCE_MM:g} mm geometry tolerance). "
                "Surface-to-surface contact would enforce this overlap as interference. "
                "Shorten shaft reach or choose a non-overlapping face."
            )
        tail_candidate_nodes = int(len(nodes))
        tail_candidate_area_mm2 = float(np.sum(areas))
    return ShaftSolverContext(
        bearing=bearing,
        origin=origin,
        axis=axis,
        other_end=other_end,
        seat_point=seat_point,
        seat_normal=seat_normal,
        entrance=entrance,
        bore_depth=bore_depth,
        margin=margin,
        bore_radius_mm=bore_radius_mm,
        x=x,
        y=y,
        bore_quarters=[int(q) for q in bearing.get("bore_quarters", [0, 1, 2, 3])],
        bore_rotation_deg=float(bearing.get("bore_rotation_deg", 0)),
        moment=moment,
        penalty=penalty,
        bore_faces=[int(face) for face in config["all_load_faces"]],
        loaded_facets=loaded_facets,
        seat_facets=seat_facets,
        tail=tail,
        tail_facets=tail_facets,
        tail_candidate_nodes=tail_candidate_nodes,
        tail_candidate_area_mm2=tail_candidate_area_mm2,
        tail_overlap=tail_overlap,
        arcs=_merged_arcs(bearing.get("bore_quarters", [0, 1, 2, 3])),
    )


def write_fixtures(
    line,
    context: ShaftSolverContext,
    next_node: int,
    next_element: int,
    all_points,
    elements,
    surface6,
    owners,
) -> tuple[int, int]:
    """Emit the rigid shaft masters, slave surfaces, contact pairs and springs."""
    context.pairs.clear()
    context.contact_records.clear()
    reference, rotation = next_node, next_node + 1
    next_node += 2
    context.reference_node, context.rotation_node = reference, rotation

    line(f"*MATERIAL,NAME={SHAFT_FIXTURE_MATERIAL}\n*ELASTIC\n210000.,0.3")
    line("*NODE,NSET=SHAFTREF")
    line(str(reference) + "," + ",".join(f"{v:.12g}" for v in context.origin))
    line("*NODE,NSET=SHAFTROT")
    line(f"{rotation},0,0,0")
    # Local x = x, local y = y, local z = x cross y = axis (right-handed).
    line("*TRANSFORM,NSET=SHAFTROT,TYPE=R")
    line(",".join(f"{v:.12g}" for v in np.r_[context.x, context.y]))
    # The reference node must appear in NALL for the deformed-position moment
    # balance and the *NODE PRINT,NSET=NALL displacement history.
    line("*NSET,NSET=NALL")
    line(str(reference))

    master_nodes: list[int] = []
    ring_basis = np.array([context.x, context.y, context.axis])

    def fixture(name, vertices, bricks, side, basis):
        nonlocal next_node, next_element
        node, element = next_node, next_element
        next_node += len(vertices)
        next_element += len(bricks)
        master_nodes.extend(range(node, node + len(vertices)))
        global_vertices = context.entrance + np.asarray(vertices, float) @ basis
        line(f"*NODE,NSET={name}N")
        for nid, xyz in enumerate(global_vertices, node):
            line(f"{nid}," + ",".join(f"{v:.12g}" for v in xyz))
        line(f"*ELEMENT,TYPE=C3D8,ELSET={name}E")
        for eid, brick in enumerate(bricks, element):
            line(f"{eid}," + ",".join(str(node + n) for n in brick))
        line(f"*SURFACE,NAME={name},TYPE=ELEMENT")
        line(f"{name}E,S{side}")
        line(f"*SOLID SECTION,ELSET={name}E,MATERIAL={SHAFT_FIXTURE_MATERIAL}")

    def ring(name, inner, outer, z_lo, z_hi, arcs):
        # Four vertices per angular station: (z_lo,inner), (z_lo,outer),
        # (z_hi,inner), (z_hi,outer). The brick connectivity mirrors
        # pc.calculix_wall_clamp.write_fixture's rings, so S4 (2,3,7,6) is the
        # outer radial face with outward normal +r. An inscribed polygon (all
        # vertices on the bore-radius circle) never sticks out past the circular
        # bore; CCX's strain-free contact activation removes the small
        # polygonal master/slave overlap at first contact.
        vertices, bricks = [], []
        for start, end, count in arcs:
            base = len(vertices)
            for angle in np.linspace(start, end, count + 1):
                for z, radius in (
                    (z_lo, inner), (z_lo, outer), (z_hi, inner), (z_hi, outer)
                ):
                    vertices.append((radius * np.cos(angle), radius * np.sin(angle), z))
            for i in range(count):
                a, b = base + 4 * i, base + 4 * (i + 1)
                bricks.append([a, a + 1, b + 1, b, a + 2, a + 3, b + 3, b + 2])
        fixture(name, np.asarray(vertices), bricks, 4, ring_basis)
        return name

    inner_radius = 0.5 * context.bore_radius_mm
    z_hi = context.margin
    z_lo = (
        -context.bore_depth
        if context.tail_active
        else -context.bore_depth - context.margin
    )
    ring("SHAFTBORE", inner_radius, context.bore_radius_mm, z_lo, z_hi, context.arcs)

    # Shoulder pad: exact seat extents on the entrance plane, extruded along
    # +seat_normal. Nodes 1..4 are CCW around +seat_normal at z=0, so face S1
    # (4,3,2,1) has outward normal -seat_normal toward the part's shoulder.
    half_w = float(context.bearing["seat_half_width_mm"])
    half_h = float(context.bearing["seat_half_height_mm"])
    thickness = max(0.5 * context.bore_radius_mm, 1.0)
    corners = ((-half_w, -half_h), (half_w, -half_h), (half_w, half_h), (-half_w, half_h))
    plate = np.asarray(
        [(cu, cv, 0.0) for cu, cv in corners]
        + [(cu, cv, thickness) for cu, cv in corners],
        float,
    )
    fixture(
        "SHAFTSHOULDER", plate, [list(range(8))], 1,
        np.array([context.x, context.y, context.seat_normal]),
    )
    if context.tail_active:
        ring(
            "SHAFTTAIL", inner_radius, context.bore_radius_mm,
            -context.tail["length_mm"], -context.bore_depth,
            [(0.0, 2 * np.pi, 4 * SEGMENTS_PER_QUARTER)],
        )

    line("*NSET,NSET=SHAFT_MASTER_N")
    for i in range(0, len(master_nodes), 16):
        line(",".join(str(node) for node in master_nodes[i : i + 16]))
    line(
        f"*RIGID BODY,NSET=SHAFT_MASTER_N,REF NODE={reference},ROT NODE={rotation}"
    )

    facets = [context.loaded_facets, context.seat_facets]
    if context.tail_active:
        facets.append(context.tail_facets)
    element_faces = exterior_element_faces(elements, np.vstack(facets))

    def pair(role, master, face_ids, slave_facets):
        slave = f"{master}S"
        interaction = f"{master}I"
        write_element_surface(line, slave, slave_facets, element_faces)
        write_surface_interaction(line, interaction, slave, master, context.penalty)
        face_map = {}
        for facet in slave_facets:
            key = element_faces[tuple(sorted(facet[:3]))]
            face_map[key] = np.unique(facet).astype(int)
        context.pairs.append(
            ShaftPairContext(
                role=role,
                master=master,
                slave=slave,
                interaction=interaction,
                faces=[int(face) for face in face_ids],
                slave_nodes=np.unique(slave_facets),
                slave_faces=face_map,
            )
        )
        context.contact_records.append(
            {
                "role": role,
                "master": master,
                "slave": slave,
                "faces": [int(face) for face in face_ids],
                "parameters": {"fit": {"mode": "as_modeled"}},
                "formulation": context.penalty.formulation,
                "normal_stiffness_n_mm3": context.penalty.normal_stiffness_n_mm3,
                "stick_slope_n_mm3": None,
            }
        )

    pair("bore", "SHAFTBORE", context.bore_faces, context.loaded_facets)
    pair("shoulder", "SHAFTSHOULDER", context.bearing["seat_faces"], context.seat_facets)
    if context.tail_active:
        pair("tail", "SHAFTTAIL", [context.tail["face"]], context.tail_facets)

    # Tiny stabilization springs keep the open-contact Jacobian nonsingular.
    # SHAFTREF uses translational DOFs 1..3 [N/mm]; SHAFTROT uses local
    # rotational DOFs 1..3 [N*mm/rad]. One ELSET/element per DOF.
    for node, prefix in ((reference, "SHAFTREF"), (rotation, "SHAFTROT")):
        for dof in (1, 2, 3):
            name = f"{prefix}_S{dof}"
            line(f"*ELEMENT,TYPE=SPRING1,ELSET={name}")
            line(f"{next_element},{node}")
            line(f"*SPRING,ELSET={name}\n{dof}\n{SHAFT_SPRING_STIFFNESS:.6e}")
            next_element += 1
    return next_node, next_element


def write_step_remove(line, context: ShaftSolverContext):
    """Deactivate shaft contact pairs in the first preload step."""
    for pair in context.pairs:
        line("*MODEL CHANGE,TYPE=CONTACT PAIR,REMOVE")
        line(f"{pair.slave},{pair.master}")


def write_step_add(line, context: ShaftSolverContext):
    """Reactivate shaft contact pairs in the working step."""
    for pair in context.pairs:
        line("*MODEL CHANGE,TYPE=CONTACT PAIR,ADD")
        line(f"{pair.slave},{pair.master}")


def write_boundaries(line, context: ShaftSolverContext, *, locked: bool = False):
    """Lock the whole shaft during preload, or only its free spin while working."""
    if locked:
        line("SHAFTREF,1,3\nSHAFTROT,1,3")
    else:
        line("SHAFTROT,3,3")


def write_loads(line, context: ShaftSolverContext, surface_force):
    """Emit *CLOAD data lines for the shaft reference and rotation nodes."""
    force = np.asarray(surface_force, float)
    for dof, value in enumerate(force, 1):
        if value:
            line(f"{context.reference_node},{dof},{value:.12g}")
    basis = np.array([context.x, context.y, context.axis])
    for dof, value in enumerate(basis @ context.moment, 1):
        if value:
            line(f"{context.rotation_node},{dof},{value:.12g}")


def _active_faces(pair: ShaftPairContext, stress_rows):
    """Slave element faces with positive native contact pressure."""
    return [
        key
        for key in pair.slave_faces
        if any(float(values[0]) > PRESSURE_TOL_MPA for values in stress_rows.get(key, ()))
    ]


def evaluate_shaft(
    context: ShaftSolverContext,
    dat_path,
    contact_by_step,
    working_step: int,
    all_points,
    u,
    surface6,
    owners,
) -> ShaftEvaluation:
    """Interpret working-step CF totals and CSTR/CDIS rows for every shaft pair.

    ``normal_force_on_secondary_n`` (CCX CFN/CFS statistics) is the force on
    the slave surface, i.e. on the *part*. The sum over shaft pairs is therefore
    an internal action between the rigid shaft and the part (equal and opposite
    to the load applied at the shaft reference), never an external reaction.
    """
    records = contact_by_step.get(working_step, [])
    by_master = {record["master"]: record for record in records}
    stress_rows, disp_rows = _parse_cstr_cdis(Path(dat_path), working_step)
    reactions: dict[str, np.ndarray] = {}
    active_nodes: dict[str, np.ndarray] = {}
    evidence: dict[str, dict] = {}
    for pair in context.pairs:
        record = by_master.get(pair.master)
        if record is None:
            raise ValueError(
                f"CalculiX did not report contact resultants for the shaft {pair.role} pair."
            )
        # CFN/CFS totals are forces ON THE SECONDARY (slave = part) surface.
        force_n = (
            np.asarray(record["normal_force_on_secondary_n"], float)
            + np.asarray(record["shear_force_on_secondary_n"], float)
        )
        reactions[pair.role] = force_n
        faces = _active_faces(pair, stress_rows)
        nodes = (
            np.unique(np.concatenate([pair.slave_faces[key] for key in faces]))
            if faces
            else np.array([], dtype=int)
        )
        if not len(nodes) and float(record["contact_area_mm2"]) > 0:
            # No native pressure rows printed (output-frequency fallback):
            # all slave nodes of the engaged pair are reported as active.
            nodes = pair.slave_nodes
        active_nodes[pair.role] = nodes
        max_pressure = 0.0
        max_slip = 0.0
        max_overclosure = 0.0
        for key in faces:
            for values in stress_rows.get(key, ()):
                max_pressure = max(max_pressure, max(0.0, float(values[0])))
            for values in disp_rows.get(key, ()):
                max_slip = max(max_slip, float(np.linalg.norm(values[1:])))
                max_overclosure = max(max_overclosure, max(0.0, -float(values[0])))
        evidence[pair.role] = {
            "master": pair.master,
            "slave": pair.slave,
            "faces": list(pair.faces),
            "contact_area_mm2": float(record["contact_area_mm2"]),
            "integrated_normal_force_n": float(record["integrated_normal_force_n"]),
            "reaction_force_n": force_n.tolist(),
            "max_contact_pressure_mpa": max_pressure,
            "max_tangential_movement_mm": max_slip,
            "max_overclosure_mm": max_overclosure,
            "active_nodes": int(len(nodes)),
            "normal_stiffness_n_mm3": context.penalty.normal_stiffness_n_mm3,
            "formulation": context.penalty.formulation,
        }

    bore = reactions.get("bore", np.zeros(3))
    shoulder = reactions.get("shoulder", np.zeros(3))
    tail = reactions.get("tail", np.zeros(3))
    total_nodes = sum(int(len(nodes)) for nodes in active_nodes.values())
    shaft_bearing = {
        "formulation": context.penalty.formulation,
        "bore": evidence.get("bore", {}),
        "shoulder": evidence.get("shoulder", {}),
        **({"tail": evidence["tail"]} if "tail" in evidence else {}),
        "active_nodes": total_nodes,
        "reaction_force_n": (bore + shoulder + tail).tolist(),
        "contact_area_mm2": sum(
            float(record["contact_area_mm2"]) for record in records
        ),
        "peak_pressure_mpa": max(
            (entry["max_contact_pressure_mpa"] for entry in evidence.values()), default=0.0
        ),
        "max_overclosure_mm": max(
            (entry["max_overclosure_mm"] for entry in evidence.values()), default=0.0
        ),
    }

    tail_bearing = None
    if context.tail is not None:
        def points_and_displacements(nodes):
            return all_points[nodes].tolist(), u[nodes].tolist()

        base_nodes = np.unique(
            np.concatenate([active_nodes.get("bore", np.array([], dtype=int)),
                            active_nodes.get("shoulder", np.array([], dtype=int))])
        ) if len(active_nodes) else np.array([], dtype=int)
        tail_nodes = active_nodes.get("tail", np.array([], dtype=int))
        tail_points, tail_u = points_and_displacements(tail_nodes)
        base_points, base_u = points_and_displacements(base_nodes)
        tail_bearing = {
            "candidate_nodes": context.tail_candidate_nodes,
            "candidate_area_mm2": context.tail_candidate_area_mm2,
            "active_nodes": int(len(tail_nodes)),
            "reaction_n": tail.tolist(),
            "bore_reaction_n": bore.tolist(),
            "shoulder_reaction_n": shoulder.tolist(),
            "bore_active_nodes": int(len(active_nodes.get("bore", []))),
            "shoulder_active_nodes": int(len(active_nodes.get("shoulder", []))),
            "initial_overlap_mm": context.tail_overlap,
            "active_points_mm": tail_points,
            "active_displacements_mm": tail_u,
            "base_active_points_mm": base_points,
            "base_active_displacements_mm": base_u,
        }
    return ShaftEvaluation(
        active_nodes=total_nodes,
        bore_reaction_n=bore,
        shoulder_reaction_n=shoulder,
        tail_reaction_n=tail,
        shaft_bearing=shaft_bearing,
        tail_bearing=tail_bearing,
    )
