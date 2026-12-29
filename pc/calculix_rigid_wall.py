"""CalculiX adapter for frictionless, stationary rigid stops.

Formulation
-----------
Each rigid stop is emitted as a stationary rigid planar master surface
(one single oversized C3D8 brick extruded into the blocked ``-normal`` side,
with all 8 nodes fixed in DOFs 1..3 via ``*BOUNDARY``) paired against the
user-selected C3D10 participating contact faces using CalculiX finite-sliding
surface-to-surface linear penalty contact (``*CONTACT PAIR, TYPE=SURFACE TO
SURFACE`` with ``*SURFACE BEHAVIOR, PRESSURE-OVERCLOSURE=LINEAR`` and no
``*FRICTION``).

Why this formulation:
- Supports large deformation (``*STEP, NLGEOM``) and changing contact locations
  because CalculiX ``TYPE=SURFACE TO SURFACE`` updates slave-master projections
  at every increment (finite sliding) and allows arbitrary tangential sliding
  without friction.
- Exact zero tensile adhesion at any positive clearance (unlike node-to-surface
  linear penalty which requires non-zero tension at infinity).
- Shares ``pc.calculix_contact_numerics.fixture_surface_penalty`` and
  ``write_surface_interaction``, and stays compatible with assembly contact
  (same ``mortar=1`` surface-to-surface contact type).
- Provides authoritative contact area, normal force vector, shear force vector
  (sanity check ~0), contact moment about the study origin (``CFN, CFS``), and
  peak contact pressure / relative movement (``CSTR, CDIS``), plus exact
  geometric clearance/penetration and center-of-pressure reconstruction.

The active contact plane is reported as ``stop_point_mm`` in study coordinates.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

import numpy as np

from .assembly_connections import exterior_element_faces, write_element_surface
from .calculix_contact import (
    contact_tension_warnings,
    write_contact_output,
)
from .calculix_contact_numerics import (
    SurfacePenaltyParameters,
    fixture_surface_penalty,
    write_surface_interaction,
)
from .frames import normalize_axis, plane_xy_frame

RIGID_STOP_FORMULATION = "finite-sliding face-to-face penalty (rigid stop)"
RIGID_STOP_MATERIAL = "RIGID_STOP_FIXTURE"


def _stop_plane_point(origin_mm, normal, clearance_mm=0.0):
    """``(unit_normal, stop_point_mm)`` in study coordinates.

    ``unit_normal`` points into the permitted side; the stop plane is
    ``origin_mm - clearance_mm * unit_normal``. Kept local so the adapter does
    not depend on the naming of the geometry validator's helper.
    """
    from math import isfinite

    origin = np.asarray(origin_mm, dtype=float)
    if origin.shape != (3,) or not np.isfinite(origin).all():
        raise ValueError("Rigid stop origin must be a finite 3D point.")
    unit_normal = normalize_axis(
        normal,
        min_norm=1e-12,
        error="Rigid stop normal must be a finite nonzero 3D vector.",
    )
    clearance = float(clearance_mm)
    if not isfinite(clearance) or clearance < 0:
        raise ValueError("Rigid stop initial clearance must be finite and non-negative.")
    return unit_normal, origin - clearance * unit_normal


@dataclass
class RigidStopEntryContext:
    """Prepared solver metadata for one rigid stop support."""

    stop_id: str
    name: str | None
    index: int
    faces: list[int]
    origin_mm: np.ndarray
    stop_point_mm: np.ndarray
    normal: np.ndarray
    clearance_mm: float
    penalty: SurfacePenaltyParameters
    master: str
    slave: str
    interaction: str
    node_set: str
    element_set: str
    body_ids: list[int] = field(default_factory=list)
    slave_nodes: np.ndarray = field(default_factory=lambda: np.array([], dtype=int))
    slave_element_faces: dict[tuple[int, int], int | None] = field(default_factory=dict)


@dataclass
class RigidStopSolverContext:
    """Prepared state for all rigid stop supports in a CalculiX run."""

    stops: list[RigidStopEntryContext] = field(default_factory=list)
    contact_records: list[dict] = field(default_factory=list)


@dataclass(frozen=True)
class RigidStopEvaluation:
    """Interpreted contact/reaction evidence and equilibrium contributions."""

    stops: list[dict]
    reaction_force_n: np.ndarray
    reaction_moment_nmm: np.ndarray
    body_reactions_n: dict[int, np.ndarray]
    warnings: list[str]


def _stop_body_ids_and_penalty(
    stop,
    config,
    *,
    assembly: bool,
    elements,
    cell_instances,
    surface6,
    owners,
):
    if not assembly:
        young = float(config["material"]["young_mpa"])
        mesh_size = float(config["mesh_mm"])
        refinement = config.get("mesh_refinement")
        if refinement and set(stop["faces"]) <= set(refinement.get("faces") or []):
            mesh_size = min(mesh_size, float(refinement["size_mm"]))
        penalty = fixture_surface_penalty(
            young, mesh_size, friction_mu=None, formulation=RIGID_STOP_FORMULATION
        )
        return [], penalty

    facets = surface6[np.isin(owners, stop["faces"])]
    if not len(facets):
        raise ValueError(f"Rigid stop {stop['id']} contact faces did not survive meshing.")
    element_faces = exterior_element_faces(elements, facets)
    elem_indices = sorted({elem_id - 1 for elem_id, _ in element_faces.values()})
    body_ids = sorted({int(cell_instances[idx]) for idx in elem_indices})
    if not body_ids:
        raise ValueError(f"Rigid stop {stop['id']} could not resolve owning assembly bodies.")
    assignments = config["assembly_assignments"]
    instance_sizes = {int(body): float(size) for body, size in config.get("instance_target_mm", {}).items()}
    moduli = [float(assignments[str(body)]["material"]["young_mpa"]) for body in body_ids]
    sizes = [instance_sizes.get(body, float(config["mesh_mm"])) for body in body_ids]
    refinement = config.get("mesh_refinement")
    if refinement and set(stop["faces"]) <= set(refinement.get("faces") or []):
        sizes = [min(size, float(refinement["size_mm"])) for size in sizes]
    penalty = fixture_surface_penalty(
        min(moduli), min(sizes), friction_mu=None, formulation=RIGID_STOP_FORMULATION
    )
    return body_ids, penalty


def prepare_rigid_stops(
    config,
    *,
    assembly: bool = False,
    elements=None,
    cell_instances=None,
    surface6=None,
    owners=None,
) -> RigidStopSolverContext | None:
    """Resolve rigid stop geometry and penalty parameters for CalculiX."""
    raw_stops = config.get("rigid_stops") or []
    if not raw_stops:
        return None
    entries = []
    for index, stop in enumerate(raw_stops, start=1):
        params = stop["parameters"]
        unit_normal, stop_point = _stop_plane_point(
            params["origin_mm"], params["normal"], params.get("clearance_mm", 0.0)
        )
        body_ids, penalty = _stop_body_ids_and_penalty(
            stop,
            config,
            assembly=assembly,
            elements=elements,
            cell_instances=cell_instances,
            surface6=surface6,
            owners=owners,
        )
        prefix = f"RSTOP{index}"
        entries.append(
            RigidStopEntryContext(
                stop_id=str(stop["id"]),
                name=params.get("name"),
                index=index,
                faces=[int(f) for f in stop["faces"]],
                origin_mm=np.asarray(params["origin_mm"], dtype=float),
                stop_point_mm=stop_point,
                normal=unit_normal,
                clearance_mm=float(params.get("clearance_mm", 0.0)),
                penalty=penalty,
                master=prefix,
                slave=f"{prefix}S",
                interaction=f"{prefix}I",
                node_set=f"{prefix}N",
                element_set=f"{prefix}E",
                body_ids=body_ids,
            )
        )
    return RigidStopSolverContext(stops=entries)


def write_fixtures(
    line,
    context: RigidStopSolverContext,
    next_node: int,
    next_element: int,
    all_points,
    elements,
    surface6,
    owners,
    *,
    cell_instances=None,
) -> tuple[int, int]:
    """Emit rigid stop C3D8 master fixtures, slave surfaces, and penalty interactions."""
    context.contact_records.clear()
    span = float(max(np.linalg.norm(np.ptp(all_points, axis=0)), 1.0))
    thickness = float(min(max(0.05 * span, 1.0), 20.0))
    margin = float(max(2.0 * span, 20.0))

    line(f"*MATERIAL,NAME={RIGID_STOP_MATERIAL}\n*ELASTIC\n210000.,0.3")

    for entry in context.stops:
        facets = surface6[np.isin(owners, entry.faces)]
        present_faces = set(int(f) for f in owners[np.isin(owners, entry.faces)])
        missing_faces = sorted(set(entry.faces) - present_faces)
        if missing_faces or not len(facets):
            raise ValueError(
                f"Rigid stop {entry.stop_id} contact face(s) {missing_faces or entry.faces} "
                "did not survive volume meshing."
            )

        u_axis, v_axis, n_axis = plane_xy_frame(entry.normal)
        # Center the master plate on the model's projection onto the stop plane
        # and extend generously beyond the model span so large sliding never
        # leaves the rigid master quad.
        rel = all_points - entry.stop_point_mm
        proj_u = rel @ u_axis
        proj_v = rel @ v_axis
        u_mid = 0.5 * (float(proj_u.min()) + float(proj_u.max()))
        v_mid = 0.5 * (float(proj_v.min()) + float(proj_v.max()))
        half_u = 0.5 * (float(proj_u.max()) - float(proj_u.min())) + margin
        half_v = 0.5 * (float(proj_v.max()) - float(proj_v.min())) + margin
        plate_center = entry.stop_point_mm + u_mid * u_axis + v_mid * v_axis

        # C3D8 node ordering: nodes 1..4 on blocked back face (-thickness * n),
        # nodes 5..8 on active contact plane (0 * n) in CCW order around +n so
        # element face S2 (nodes 5-6-7-8) has exact outward normal +n.
        corners = (
            (-half_u, -half_v),
            (half_u, -half_v),
            (half_u, half_v),
            (-half_u, half_v),
        )
        back = [plate_center + cu * u_axis + cv * v_axis - thickness * n_axis for cu, cv in corners]
        front = [plate_center + cu * u_axis + cv * v_axis for cu, cv in corners]
        vertices = back + front

        wall_first_node = next_node
        wall_elem_id = next_element
        next_node += 8
        next_element += 1

        line(f"*NODE,NSET={entry.node_set}")
        for nid, xyz in enumerate(vertices, wall_first_node):
            line(f"{nid}," + ",".join(f"{val:.12g}" for val in xyz))
        line(f"*ELEMENT,TYPE=C3D8,ELSET={entry.element_set}")
        line(f"{wall_elem_id}," + ",".join(str(wall_first_node + k) for k in range(8)))
        line(f"*SURFACE,NAME={entry.master},TYPE=ELEMENT")
        line(f"{entry.element_set},S2")
        line(f"*SOLID SECTION,ELSET={entry.element_set},MATERIAL={RIGID_STOP_MATERIAL}")

        element_faces = exterior_element_faces(elements, facets)
        write_element_surface(line, entry.slave, facets, element_faces)
        write_surface_interaction(
            line, entry.interaction, entry.slave, entry.master, entry.penalty
        )

        entry.slave_nodes = np.unique(facets)
        entry.slave_element_faces = {
            key: (int(cell_instances[key[0] - 1]) if cell_instances is not None else None)
            for key in element_faces.values()
        }
        context.contact_records.append(
            {
                "role": f"rigid_stop_{entry.index}",
                "id": entry.stop_id,
                "name": entry.name,
                "master": entry.master,
                "slave": entry.slave,
                "faces": list(entry.faces),
                "origin_mm": entry.origin_mm.tolist(),
                "stop_point_mm": entry.stop_point_mm.tolist(),
                "normal": entry.normal.tolist(),
                "clearance_mm": entry.clearance_mm,
                "formulation": entry.penalty.formulation,
                "normal_stiffness_n_mm3": entry.penalty.normal_stiffness_n_mm3,
                "stick_slope_n_mm3": None,
            }
        )

    return next_node, next_element


def write_boundaries(line, context: RigidStopSolverContext):
    """Fix all nodes of every rigid stop brick in all 3 translational DOFs."""
    for entry in context.stops:
        line(f"{entry.node_set},1,3")


def write_output(line, context: RigidStopSolverContext, *, include_cstr_cdis: bool = True):
    """Request per-stop CFN/CFS resultants and CSTR/CDIS surface contact rows."""
    write_contact_output(line, context.contact_records)
    if include_cstr_cdis:
        line("*CONTACT PRINT,FREQUENCY=200\nCSTR,CDIS")


def _parse_cstr_cdis(dat_path, target_step: int):
    """Parse final-step ``CSTR`` and ``CDIS`` rows keyed by ``(elem_id, face_id)``."""
    stress_rows = defaultdict(list)
    disp_rows = defaultdict(list)
    field_kind = None
    with dat_path.open(errors="replace") as stream:
        for raw in stream:
            text = raw.strip()
            if not text:
                continue
            if text.startswith(
                (
                    "contact stress (slave element+face",
                    "relative contact displacement (slave element+face",
                )
            ):
                time_val = float(text.split()[-1].replace("D", "E"))
                if abs(time_val - target_step) < 1e-6:
                    field_kind = "stress" if text.startswith("contact stress") else "movement"
                else:
                    field_kind = None
                continue
            if not field_kind:
                continue
            parts = text.split()
            if len(parts) != 5 or not all(token.isdecimal() for token in parts[:2]):
                field_kind = None
                continue
            key = (int(parts[0]), int(parts[1]))
            try:
                values = np.asarray([float(v.replace("D", "E")) for v in parts[2:]], dtype=float)
            except ValueError:
                continue
            if not np.isfinite(values).all():
                continue
            if field_kind == "stress":
                stress_rows[key].append(values)
            else:
                disp_rows[key].append(values)
    return stress_rows, disp_rows


def _center_of_pressure(stop_point_mm, normal, normal_force_vec, normal_moment_vec):
    """Exact center of pressure on a planar frictionless stop.

    For ``F = F_n * n`` with ``F_n > 0`` acting on the plane ``(r - p0) · n = 0``
    and moment about the origin ``M = r_cp x F``,
    ``r_cp = (p0 · n) * n + (n x M) / F_n``.
    """
    fn = float(normal_force_vec @ normal)
    if abs(fn) <= 1e-9:
        return None
    plane_offset = float(stop_point_mm @ normal)
    point = plane_offset * normal + np.cross(normal, normal_moment_vec) / fn
    return point.tolist() if np.all(np.isfinite(point)) else None


def evaluate_rigid_stops(
    context: RigidStopSolverContext,
    dat_path,
    contact_by_step: dict,
    step_count: int,
    all_points,
    u,
    *,
    force_scale: float = 1.0,
    assembly: bool = False,
    elements=None,
    cell_instances=None,
) -> RigidStopEvaluation:
    """Interpret rigid stop contact resultants, clearances, sliding, and reactions."""
    step_records = contact_by_step.get(step_count, [])
    by_master = {record["master"]: record for record in step_records}
    stress_rows, disp_rows = _parse_cstr_cdis(dat_path, step_count)

    # Precompute deformed coordinates once.
    deformed = all_points + u
    total_force = np.zeros(3)
    total_moment = np.zeros(3)
    body_reactions: dict[int, np.ndarray] = {}
    warnings = list(contact_tension_warnings(contact_by_step, force_scale))
    evidence_list = []

    for entry in context.stops:
        rec = by_master.get(entry.master)
        if rec is None:
            raise ValueError(f"CalculiX did not report contact resultants for rigid stop {entry.stop_id}.")

        normal_force_vec = np.asarray(rec["normal_force_on_secondary_n"], dtype=float)
        shear_force_vec = np.asarray(rec["shear_force_on_secondary_n"], dtype=float)
        reaction_vec = normal_force_vec + shear_force_vec
        normal_moment_vec = np.asarray(rec.get("normal_moment_about_origin_nmm", [0.0, 0.0, 0.0]), dtype=float)
        shear_moment_vec = np.asarray(rec.get("shear_moment_about_origin_nmm", [0.0, 0.0, 0.0]), dtype=float)
        moment_vec = normal_moment_vec + shear_moment_vec

        total_force += reaction_vec
        total_moment += moment_vec

        contact_area = float(rec["contact_area_mm2"])
        normal_scalar = float(reaction_vec @ entry.normal)
        shear_mag = float(np.linalg.norm(shear_force_vec))
        engaged = bool(contact_area > 1e-12 or abs(normal_scalar) > 1e-9)

        # Geometric clearances and tangential motion from solved nodal coordinates.
        nodes = entry.slave_nodes
        d_initial = (all_points[nodes] - entry.stop_point_mm) @ entry.normal
        d_final = (deformed[nodes] - entry.stop_point_mm) @ entry.normal
        min_initial_clearance = float(d_initial.min())
        min_final_clearance = float(d_final.min())
        max_penetration = float(max(0.0, -min_final_clearance))

        # Nodes considered actively touching the stop at final load.
        contact_tol = max(1e-4, 1.5 * max_penetration)
        active_mask = d_final <= contact_tol if engaged else np.zeros(len(nodes), dtype=bool)
        active_nodes = int(np.count_nonzero(active_mask))

        if engaged and active_nodes > 0:
            u_active = u[nodes[active_mask]]
            u_tangent = u_active - np.outer(u_active @ entry.normal, entry.normal)
            nodal_slip = float(np.linalg.norm(u_tangent, axis=1).max())
        else:
            nodal_slip = 0.0

        # Peak contact pressure & tangential movement from CalculiX CSTR/CDIS.
        # When multiple rigid stops share a slave face, filter CSTR/CDIS rows to
        # element faces whose deformed centroid is near this stop's plane.
        max_pressure = 0.0
        cdis_slip = 0.0
        shared_slave = len(context.stops) > 1
        for elem_face in entry.slave_element_faces:
            if shared_slave and elements is not None:
                elem_nodes = elements[elem_face[0] - 1, :4]
                elem_min_d = float(((deformed[elem_nodes] - entry.stop_point_mm) @ entry.normal).min())
                if elem_min_d > max(1e-2, 2.0 * max_penetration):
                    continue
            for val in stress_rows.get(elem_face, ()):
                pressure = max(0.0, float(val[0]))
                if pressure > max_pressure:
                    max_pressure = pressure
            for val in disp_rows.get(elem_face, ()):
                slip_val = float(np.linalg.norm(val[1:]))
                if slip_val > cdis_slip:
                    cdis_slip = slip_val

        max_tangential_slip = max(nodal_slip, cdis_slip) if engaged else 0.0
        cop = (
            _center_of_pressure(entry.stop_point_mm, entry.normal, normal_force_vec, normal_moment_vec)
            if engaged
            else None
        )

        # Warn if penalty overclosure is large relative to mesh size (suggests
        # mesh refinement or very high local contact pressure).
        mesh_size = entry.penalty.mesh_size_mm or 1.0
        if engaged and max_penetration > 0.05 * mesh_size:
            label = entry.name or entry.stop_id
            warnings.append(
                f"Rigid stop {label} had {max_penetration:.3g} mm penalty overclosure "
                f"(>5% of the {mesh_size:.3g} mm mesh size). Refine the mesh near the contact faces "
                "if tighter stop accuracy is needed."
            )

        # Attribute assembly body reaction force.
        if assembly and entry.body_ids:
            if len(entry.body_ids) == 1:
                bid = entry.body_ids[0]
                body_reactions[bid] = body_reactions.get(bid, np.zeros(3)) + reaction_vec
            elif elements is not None and cell_instances is not None and engaged:
                # Split reaction across participating bodies weighted by active
                # contacting slave element faces on each body.
                counts = defaultdict(int)
                for elem_face, bid in entry.slave_element_faces.items():
                    if bid is None:
                        continue
                    elem_nodes = elements[elem_face[0] - 1, :4]
                    if float(((deformed[elem_nodes] - entry.stop_point_mm) @ entry.normal).min()) <= contact_tol:
                        counts[bid] += 1
                total_count = sum(counts.values())
                if total_count > 0:
                    for bid, count in counts.items():
                        body_reactions[bid] = body_reactions.get(bid, np.zeros(3)) + reaction_vec * (count / total_count)
                else:
                    bid = entry.body_ids[0]
                    body_reactions[bid] = body_reactions.get(bid, np.zeros(3)) + reaction_vec

        evidence_list.append(
            {
                "id": entry.stop_id,
                "name": entry.name,
                "faces": list(entry.faces),
                "origin_mm": entry.origin_mm.tolist(),
                "stop_point_mm": entry.stop_point_mm.tolist(),
                "normal": entry.normal.tolist(),
                "clearance_mm": entry.clearance_mm,
                "engaged": engaged,
                "contact_area_mm2": contact_area,
                "reaction_force_n": reaction_vec.tolist(),
                "normal_force_n": normal_scalar,
                "integrated_normal_force_n": float(rec["integrated_normal_force_n"]),
                "shear_force_n": shear_mag,
                "moment_about_origin_nmm": moment_vec.tolist(),
                "center_of_pressure_mm": cop,
                "max_contact_pressure_mpa": max_pressure if engaged else 0.0,
                "max_tangential_slip_mm": max_tangential_slip,
                "min_initial_clearance_mm": min_initial_clearance,
                "min_final_clearance_mm": min_final_clearance,
                "max_penetration_mm": max_penetration,
                "active_contact_nodes": active_nodes,
                "normal_stiffness_n_mm3": entry.penalty.normal_stiffness_n_mm3,
                "formulation": entry.penalty.formulation,
            }
        )

    return RigidStopEvaluation(
        stops=evidence_list,
        reaction_force_n=total_force,
        reaction_moment_nmm=total_moment,
        body_reactions_n=body_reactions,
        warnings=warnings,
    )
