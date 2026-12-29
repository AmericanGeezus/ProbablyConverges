"""CalculiX adapter for generated screw-mount fixtures and reaction evidence.

Owns screw-mount solver preparation (clamped-body stiffness/mesh resolution,
mesh-level bonded connectivity verification via ``pc.structural_restraint``),
rigid fixture and boundary/preload/working-lock deck emission, cutback failure
diagnosis, seating verification, contact-sample summarization, and body-level
screw-mount reaction attribution.

The resolved mount record (``resolved_screw_mount``) is the geometry dict of
screw 1 carrying a clean ``screws`` list of all resolved screw geometries and
``backing_footprint``; ``screw_mount.screws`` is the uniform list of physical
screw specifications. Contact roles are ``backing``, ``head``/``shank`` and
``head_N``/``shank_N`` for later screws.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field

import numpy as np

from .assembly_connections import exterior_element_faces, write_element_surface
from .calculix_contact_numerics import (
    SurfacePenaltyParameters,
    fixture_surface_penalty,
    surface_penalty_from_stiffness,
    write_surface_interaction,
)
from .calculix_steps import accepted_increments
from .structural_restraint import unreached_linked_bodies


@dataclass(frozen=True)
class ScrewDrive:
    """Global axial drive metadata for one rigid screw-head reference node."""

    prefix: str
    reference_node: int
    axial_dof: int


@dataclass
class ClampSolverContext:
    """Prepared screw-mount solver state shared across deck generation and evaluation."""

    definition: dict
    spec: dict
    screws: list[dict]
    hardware: list[dict]
    clamped_instance_id: int | None
    friction: float
    friction_basis: str
    backing_penalty: SurfacePenaltyParameters
    frictionless_penalty: SurfacePenaltyParameters
    contact_records: list[dict] = field(default_factory=list)
    face_samples: dict[tuple[int, int], tuple[str, float]] = field(default_factory=dict)
    drives: list[ScrewDrive] = field(default_factory=list)

    @property
    def total_screw_force_n(self) -> float:
        return float(sum(screw["force_n"] for screw in self.screws))


@dataclass(frozen=True)
class ClampEvaluation:
    """Interpreted screw seating, contact evidence, and external reaction attribution."""

    evidence: dict
    reaction_force_n: np.ndarray
    reaction_moment_nmm: np.ndarray
    working_force_error_n: float
    total_screw_force_n: float
    body_reactions_n: dict[int, np.ndarray]


def validate_assembly_mesh_connectivity(clamp, cell_instances, connections) -> int:
    """Verify the meshed assembly bodies are all linked to the clamped body.

    Delegates graph reachability to ``pc.structural_restraint`` (bonded joints
    or threaded assembly fasteners) while keeping the mesh-level safeguard
    against ``cell_instances`` from the volume mesh.
    """
    clamped_id = clamp.get("clamped_instance_id")
    if clamped_id is None:
        raise ValueError("Resolved assembly screw mount is missing its clamped body identity.")
    body_ids = {int(body) for body in np.unique(cell_instances)}
    unrestrained = unreached_linked_bodies(body_ids, {int(clamped_id)}, connections)
    if unrestrained:
        raise ValueError(
            f"Assembly bodies {unrestrained} are not connected to the clamped body through bonded or fastened joints."
        )
    return int(clamped_id)


def _is_unfastened_or_interference_contact(entry: dict) -> bool:
    if entry.get("behavior") != "contact":
        return False
    gap = ((entry.get("parameters") or {}).get("fit") or {}).get("gap_mm") or 0
    has_threaded = any(
        (f.get("receiver_role", "threaded_hole") == "threaded_hole")
        for f in (entry.get("fasteners") or ())
    )
    return not has_threaded or gap < 0


def prepare_clamp(
    config,
    *,
    assembly: bool = False,
    cell_instances=None,
    contacts=(),
) -> ClampSolverContext | None:
    """Validate screw-mount solver preconditions and resolve body-specific contact numerics."""
    clamp = config.get("resolved_screw_mount")
    if not clamp:
        return None
    if any(_is_unfastened_or_interference_contact(entry) for entry in contacts):
        raise ValueError(
            "A screw mount currently supports bonded assembly connections only "
            "(or contact joints secured by assembly fasteners); remove unfastened "
            "sliding contact or interference pairs."
        )
    spec = config["screw_mount"]
    screws = spec["screws"]
    hardware = clamp["screws"]
    if len(screws) != len(hardware):
        raise ValueError("Resolved screw mount hardware count does not match the screw setup.")
    if assembly:
        clamped_id = validate_assembly_mesh_connectivity(
            clamp, cell_instances, config.get("connections", [])
        )
        clamped_assignment = config["assembly_assignments"][str(clamped_id)]
        clamp_young = clamped_assignment["material"]["young_mpa"]
        instance_sizes = {
            int(body): size for body, size in config.get("instance_target_mm", {}).items()
        }
        clamp_mesh = instance_sizes.get(clamped_id, config["mesh_mm"])
    else:
        clamped_id = None
        clamp_young = config["material"]["young_mpa"]
        clamp_mesh = config["mesh_mm"]
    friction = spec["friction"]
    backing_penalty = fixture_surface_penalty(clamp_young, clamp_mesh, friction_mu=friction)
    frictionless_penalty = fixture_surface_penalty(clamp_young, clamp_mesh, friction_mu=None)
    return ClampSolverContext(
        definition=clamp,
        spec=spec,
        screws=screws,
        hardware=hardware,
        clamped_instance_id=clamped_id,
        friction=friction,
        friction_basis=spec["friction_basis"],
        backing_penalty=backing_penalty,
        frictionless_penalty=frictionless_penalty,
    )


def write_fixture(
    line,
    definition,
    spec,
    backing_faces,
    next_node,
    next_element,
    points,
    elements,
    surface,
    owners,
    stiffness,
    index,
    *,
    friction=None,
    backing_penalty: SurfacePenaltyParameters | None = None,
    frictionless_penalty: SurfacePenaltyParameters | None = None,
):
    origin, x, y, axis = (np.asarray(definition[key]) for key in ("origin_mm", "x", "y", "axis"))
    head = definition["head_diameter_mm"] / 2
    shank = definition["shank_diameter_mm"] / 2
    top = definition["head_top_mm"]
    slope = definition["head_slope"]
    lo, hi = definition["bore_axial_mm"]
    prefix = "CLAMP" if index == 0 else f"CLAMP{index + 1}"
    suffix = "" if index == 0 else f"_{index + 1}"
    groups = []

    def fixture(name, vertices, bricks, side, element_type="C3D8"):
        nonlocal next_node, next_element
        node, element = next_node, next_element
        next_node += len(vertices)
        next_element += len(bricks)
        line(f"*NODE,NSET={name}N")
        for i, xyz in enumerate(vertices @ np.array([x, y, axis]) + origin, node):
            line(f"{i}," + ",".join(f"{value:.12g}" for value in xyz))
        line(f"*ELEMENT,TYPE={element_type},ELSET={name}E")
        for i, brick in enumerate(bricks, element):
            line(f"{i}," + ",".join(str(node + n) for n in brick))
        line(f"*SURFACE,NAME={name},TYPE=ELEMENT")
        line(f"{name}E,S{side}")
        line(f"*SOLID SECTION,ELSET={name}E,MATERIAL=CLAMP_FIXTURE")
        groups.append(name)

    # Extrude the trimmed planar backing footprint behind the backing plane so
    # the rigid master surface matches the selected CAD region and its openings.
    if index == 0:
        patch = surface[np.isin(owners, backing_faces), :3]
        if not len(patch):
            raise ValueError("The screw mount backing selection did not survive meshing.")
        nodes = np.unique(patch)
        coords = (points[nodes] - origin) @ np.column_stack((x, y, axis))
        coords[:, 2] = 0.0
        indices = np.searchsorted(nodes, patch)
        tri = coords[indices]
        clockwise = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])[:, 2] < 0
        indices[clockwise] = indices[clockwise][:, [0, 2, 1]]
        (xmin, xmax), (ymin, ymax) = definition["wall_extents_mm"]
        thickness = max(shank, min(max(xmax - xmin, ymax - ymin) * 0.1, 10.0), 1.0)
        bottom = coords - np.array([0.0, 0.0, thickness])
        fixture(
            "CLAMPWALL",
            np.vstack((bottom, coords)),
            np.column_stack((indices, indices + len(coords))),
            2,
            "C3D6",
        )

    def ring(name, inner, outer, bottom, ceiling, side, *, count):
        # Thin annular bricks give CalculiX explicit master faces. Their nodes
        # are fixed or rigidly driven, so material compliance is excluded.
        vertices, bricks = [], []
        for t in np.arange(count) * (2 * np.pi / count):
            vertices.extend(
                (r * np.cos(t), r * np.sin(t), z(r))
                for z in (bottom, ceiling)
                for r in (inner, outer)
            )
        for i in range(count):
            a, b = i * 4, ((i + 1) % count) * 4
            bricks.append([a, a + 1, b + 1, b, a + 2, a + 3, b + 3, b + 2])
        fixture(name, np.asarray(vertices), bricks, side)

    # Fewer rigid shank facets reduce contact preparation work at each increment.
    ring(f"{prefix}SHANK", shank / 2, shank, lambda _: lo - shank, lambda _: hi + shank, 4, count=60)
    inner, outside = np.asarray(definition["seat_diameters_mm"]) / 2
    matching_cone = (
        definition["seat_angle_deg"] is not None
        and abs(definition["seat_angle_deg"] - definition["head_angle_deg"]) < 0.001
        and shank <= inner + 0.001
        and abs(head - outside) < 0.001
    )
    if matching_cone:
        # Exact mating cones must share a facet approximation. Two independent
        # polygonal cones would otherwise start with artificial overlap and
        # pressure wherever the flatter triangles cross the other cone.
        patch = surface[np.isin(owners, spec["seat_faces"]), :3]
        nodes = np.unique(patch)
        coords = (points[nodes] - origin) @ np.column_stack((x, y, axis))
        gap = spec["seating_offset_mm"] or 0.0
        coords[:, 2] += gap
        indices = np.searchsorted(nodes, patch)
        tri = coords[indices]
        clockwise = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])[:, 2] < 0
        indices[clockwise] = indices[clockwise][:, [0, 2, 1]]
        cap = coords + np.array([0.0, 0.0, max(shank / 2, 0.5)])
        fixture(
            f"{prefix}HEAD",
            np.vstack((coords, cap)),
            np.column_stack((indices, indices + len(coords))),
            1,
            "C3D6",
        )
    else:
        ring(
            f"{prefix}HEAD",
            shank,
            head,
            lambda r: top - slope * (head - r),
            lambda _: top + max(shank / 2, 0.5),
            1,
            count=240,
        )
    if index == 0:
        line("*MATERIAL,NAME=CLAMP_FIXTURE\n*ELASTIC\n210000.,0.3")
    reference = next_node
    line(f"*NODE,NSET={prefix}REF")
    line(f"{reference}," + ",".join(f"{value:.12g}" for value in origin + top * axis))
    line(f"*NODE,NSET={prefix}ROT")
    line(f"{reference + 1},0,0,0")
    line(f"*RIGID BODY,NSET={prefix}HEADN,REF NODE={reference},ROT NODE={reference + 1}")
    # Keep the free coordinate global so *BOUNDARY,FIXED captures it correctly
    # on CalculiX versions that use global values for transformed nodes.
    axial = int(np.argmax(np.abs(axis)))
    for direction, component in enumerate(axis):
        if direction != axial and abs(component) > 1e-12:
            line(
                f"*EQUATION\n2\n{reference},{direction + 1},1,"
                f"{reference},{axial + 1},{-component / axis[axial]:.12g}"
            )
    records, face_samples = [], {}
    regions = [(f"shank{suffix}", spec["bore_faces"]), (f"head{suffix}", spec["seat_faces"])]
    if index == 0:
        regions.insert(0, ("backing", backing_faces))
    for (role, ids), master in zip(regions, groups, strict=True):
        slave = f"{master}S"
        facets = surface[np.isin(owners, ids)]
        if set(ids) - set(owners[np.isin(owners, ids)]):
            raise ValueError(f"The screw mount {role} selection did not survive meshing.")
        element_faces = exterior_element_faces(elements, facets)
        write_element_surface(line, slave, facets, element_faces)
        for facet in facets:
            key = element_faces[tuple(sorted(facet[:3]))]
            center = points[facet[:3]].mean(axis=0) - origin
            face_samples[key] = role, float(np.linalg.norm(center - axis * (center @ axis)))
        if role == "backing" and backing_penalty is not None:
            penalty = backing_penalty
        elif role != "backing" and frictionless_penalty is not None:
            penalty = frictionless_penalty
        else:
            penalty = surface_penalty_from_stiffness(
                stiffness, friction_mu=friction if role == "backing" else None
            )
        interaction = f"{master}I"
        write_surface_interaction(line, interaction, slave, master, penalty)
        records.append(
            {
                "role": role,
                "master": master,
                "slave": slave,
                "faces": ids,
                "parameters": {"fit": {"mode": "as_modeled"}},
                "normal_stiffness_n_mm3": penalty.normal_stiffness_n_mm3,
                "stick_slope_n_mm3": penalty.stick_slope_n_mm3,
            }
        )
    line("*NSET,NSET=NALL")
    line(str(reference))
    return records, face_samples, (prefix, reference, axial + 1), reference + 2, next_element


def write_fixtures(
    line,
    context: ClampSolverContext,
    next_node: int,
    next_element: int,
    points,
    elements,
    surface,
    owners,
) -> tuple[int, int]:
    """Emit all backing and screw fixtures and populate ``context`` records."""
    context.contact_records.clear()
    context.face_samples.clear()
    context.drives.clear()
    for index, (screw, geometry) in enumerate(zip(context.screws, context.hardware, strict=True)):
        records, samples, drive, next_node, next_element = write_fixture(
            line,
            geometry,
            screw,
            context.spec["backing_faces"],
            next_node,
            next_element,
            points,
            elements,
            surface,
            owners,
            context.backing_penalty.normal_stiffness_n_mm3,
            index,
            friction=context.friction,
            backing_penalty=context.backing_penalty,
            frictionless_penalty=context.frictionless_penalty,
        )
        context.contact_records.extend(records)
        context.face_samples.update(samples)
        context.drives.append(ScrewDrive(prefix=drive[0], reference_node=drive[1], axial_dof=drive[2]))
    return next_node, next_element


def write_boundary(line, prefix, axis):
    line(f"{prefix}SHANKN,1,3\n{prefix}ROT,1,3")
    for dof, component in enumerate(axis, start=1):
        if abs(component) <= 1e-12:
            line(f"{prefix}REF,{dof},{dof}")


def write_boundaries(line, context: ClampSolverContext):
    """Emit rigid boundary conditions for the backing plane and all screw fixtures."""
    line("CLAMPWALLN,1,3")
    for drive, geometry in zip(context.drives, context.hardware, strict=True):
        write_boundary(line, drive.prefix, geometry["axis"])


def write_preload_loads(line, context: ClampSolverContext):
    """Emit step-1 axial seating loads for all screws."""
    line("*CLOAD,OP=NEW")
    # The free global DOF moves by this component of the axial travel.
    # Scale its force to apply the requested axial work.
    for drive, geometry, screw in zip(context.drives, context.hardware, context.screws, strict=True):
        axial_force = -screw["force_n"] / geometry["axis"][drive.axial_dof - 1]
        line(f"{drive.prefix}REF,{drive.axial_dof},{axial_force:.12g}")


def write_working_head_lock(line, context: ClampSolverContext):
    """Lock seated screw head reference nodes at their step-1 position during working load."""
    line("*BOUNDARY,FIXED")
    for drive in context.drives:
        line(f"{drive.prefix}REF,{drive.axial_dof},{drive.axial_dof}")


def write_clamp_output(line):
    """Request CalculiX surface contact pressure and relative movement rows for mount evidence."""
    line("*CONTACT PRINT,FREQUENCY=200\nCSTR,CDIS")


def diagnose_cutback_failure(status_path) -> ValueError:
    """Distinguish step-1 screw seating failure from step-2 working-load failure."""
    seated = status_path.exists() and any(
        row[0] == 1 and abs(row[5] - 1) < 1e-6
        for row in accepted_increments(status_path.read_text())
    )
    if seated:
        return ValueError(
            "The screw seated, but CalculiX could not balance the working load. "
            "Check backing friction, screw force, and whether the mount is free to slide or turn."
        )
    return ValueError(
        "CalculiX could not seat the screw and the backing plane. Check the hardware preview, "
        "the selected bearing faces, and the contact mesh."
    )


def contact_evidence(records, hardware, coordinates, force):
    """Summarize one step's screw-mount contact resultants by contact role."""
    loads = {}
    for record in records:
        def vector(key):
            return np.asarray(record[key])

        _, _, number = record["role"].partition("_")
        geometry = hardware[int(number or "1") - 1]
        origin, axis = (np.asarray(geometry[key]) for key in ("origin_mm", "axis"))
        normal = vector("normal_force_on_secondary_n")
        shear = vector("shear_force_on_secondary_n")
        moment = vector("normal_moment_about_origin_nmm") + vector("shear_moment_about_origin_nmm")
        loads[record["role"]] = {
            **record,
            "force_n": (normal + shear).tolist(),
            "moment_nmm": moment.tolist(),
            "shear_torque_about_screw_nmm": float(
                (vector("shear_moment_about_origin_nmm") - np.cross(origin, shear)) @ axis
            ),
        }
    reaction = sum((np.asarray(r["force_n"]) for r in loads.values()), np.zeros(3))
    moment = sum((np.asarray(r["moment_nmm"]) for r in loads.values()), np.zeros(3))
    force_error = float(np.linalg.norm(force.sum(axis=0) + reaction))
    moment_error = float(np.linalg.norm(np.cross(coordinates, force).sum(axis=0) + moment))
    return (
        {"contacts": loads, "force_error_n": force_error, "moment_error_nmm": moment_error},
        reaction,
        moment,
    )


def contact_samples(path, face_samples, friction):
    """Summarize CalculiX's native surface-to-surface contact rows by stage."""
    collected = defaultdict(lambda: defaultdict(dict))
    step = field_kind = None
    with path.open(errors="replace") as stream:
        for line in stream:
            text = line.strip()
            if not text:
                continue
            if text.startswith(
                (
                    "contact stress (slave element+face",
                    "relative contact displacement (slave element+face",
                )
            ):
                time = float(text.split()[-1])
                step = round(time)
                field_kind = (
                    ("stress" if text.startswith("contact stress") else "movement")
                    if abs(time - step) < 1e-6
                    else None
                )
                continue
            if not field_kind:
                continue
            parts = text.split()
            if len(parts) != 5 or not all(n.isdecimal() for n in parts[:2]):
                field_kind = None
                continue
            face = tuple(map(int, parts[:2]))
            if face not in face_samples:
                continue
            values = np.asarray(parts[2:], float)
            if not np.isfinite(values).all():
                continue
            role, radius = face_samples[face]
            evidence = collected[step][role]
            tangent = float(np.linalg.norm(values[1:]))
            if field_kind == "movement":
                evidence["max_contact_tangential_movement_mm"] = max(
                    evidence.get("max_contact_tangential_movement_mm", 0.0), tangent
                )
            else:
                pressure = max(0.0, float(values[0]))
                if pressure <= 1e-9:
                    continue
                evidence["max_contact_pressure_mpa"] = max(
                    evidence.get("max_contact_pressure_mpa", 0.0), pressure
                )
                if role.split("_")[0] == "head":
                    low, high = evidence.get("bearing_face_radii_mm", [radius, radius])
                    evidence["bearing_face_radii_mm"] = [min(low, radius), max(high, radius)]
                if role == "backing" and friction > 0:
                    evidence["max_friction_demand"] = max(
                        evidence.get("max_friction_demand", 0.0),
                        tangent / (friction * pressure),
                    )
    return collected


def attribute_body_reactions(
    context: ClampSolverContext,
    reaction_force_n,
) -> dict[int, np.ndarray]:
    """Map external screw-mount reaction forces to their owning assembly body."""
    if context.clamped_instance_id is None:
        return {}
    return {int(context.clamped_instance_id): np.asarray(reaction_force_n, dtype=float)}


def evaluate_clamp(
    context: ClampSolverContext,
    dat_path,
    clamp_contact_by_step,
    step_count: int,
    points,
    all_points,
    coordinates,
    surface6,
    owners,
    force,
    u,
    raw_u_rows,
    *,
    preload_step: int = 1,
    preload_coordinates=None,
    preload_nodal_reactions=None,
    preload_stop_force_n=None,
    preload_stop_moment_nmm=None,
) -> ClampEvaluation:
    """Verify screw seating and assemble preload, working, and body-attributed evidence.

    The step-1 equilibrium check includes every external reaction: screw-mount
    contact resultants, the step-1 nodal ``RF``/spring reactions, and step-1
    rigid-stop contact forces/moments. Seating evidence stays separate: each
    screw head must reach its requested force and the backing contact must carry
    at least 99% of the total screw force along the screw axis.
    """
    clamp = context.definition
    preload_coords = all_points if preload_coordinates is None else preload_coordinates
    preload, preload_reaction, preload_moment = contact_evidence(
        clamp_contact_by_step[preload_step], context.hardware, preload_coords, np.zeros_like(force)
    )
    working, reaction, clamp_moment = contact_evidence(
        clamp_contact_by_step[step_count], context.hardware, coordinates, force
    )
    clamp_force = context.total_screw_force_n

    # Step-1 equilibrium: external reactions from nodal supports (RF plus
    # elastic springs) and rigid stops supplement the screw-mount contacts.
    nodal = (
        np.zeros_like(force)
        if preload_nodal_reactions is None
        else np.asarray(preload_nodal_reactions, dtype=float)
    )
    stop_force = (
        np.zeros(3) if preload_stop_force_n is None else np.asarray(preload_stop_force_n, dtype=float)
    )
    stop_moment = (
        np.zeros(3)
        if preload_stop_moment_nmm is None
        else np.asarray(preload_stop_moment_nmm, dtype=float)
    )
    external_force = nodal.sum(axis=0) + stop_force
    external_moment = np.cross(preload_coords, nodal).sum(axis=0) + stop_moment
    preload_force_error = float(np.linalg.norm(preload_reaction + external_force))
    preload_moment_error = float(np.linalg.norm(preload_moment + external_moment))
    preload["force_error_n"] = preload_force_error
    preload["moment_error_nmm"] = preload_moment_error
    preload["external_reaction_force_n"] = external_force.tolist()
    preload["external_reaction_moment_nmm"] = external_moment.tolist()
    span = float(np.linalg.norm(np.ptp(points, axis=0)))
    if (
        preload_force_error > 1e-3 * clamp_force
        or preload_moment_error > 1e-3 * clamp_force * span
    ):
        raise ValueError(
            "The screw preload step did not balance force and moment across the screw mount "
            "and the other supports or rigid stops."
        )

    samples = contact_samples(dat_path, context.face_samples, context.friction)
    for number, evidence in ((preload_step, preload), (step_count, working)):
        for role, values in samples.get(number, {}).items():
            evidence["contacts"][role].update(values)

    backing_nodes = np.unique(surface6[np.isin(owners, context.spec["backing_faces"])])
    axis = np.asarray(clamp["axis"])
    backing_motion = u[backing_nodes]
    backing_tangent = backing_motion - np.outer(backing_motion @ axis, axis)
    centers = all_points[backing_nodes] - all_points[backing_nodes].mean(axis=0)
    turn = np.cross(axis, centers)
    turn_denom = float(np.sum(turn * turn))
    turn_rad = float(np.sum(turn * backing_tangent) / turn_denom) if turn_denom > 0 else 0.0
    clamp_evidence = {
        "hardware": clamp,
        "force_n": clamp_force,
        "friction": context.friction,
        "friction_basis": context.friction_basis,
        "preload": preload,
        "working": working,
        "max_backing_motion_mm": float(np.max(np.linalg.norm(backing_tangent, axis=1))),
        "max_backing_opening_mm": max(0.0, float(np.max(backing_motion @ axis))),
        "backing_rotation_deg": float(np.degrees(turn_rad)),
    }
    screw_evidence = []
    for index, (drive, geometry, screw) in enumerate(
        zip(context.drives, context.hardware, context.screws, strict=True)
    ):
        screw_axis = np.asarray(geometry["axis"])
        head = "head" if index == 0 else f"head_{index + 1}"
        seated = -np.dot(preload["contacts"][head]["force_n"], screw_axis)
        if abs(seated - screw["force_n"]) > 1e-3 * screw["force_n"]:
            raise ValueError(f"Screw {index + 1} did not reach its requested seating force.")
        entry = {
            "hardware": dict(geometry),
            "force_n": screw["force_n"],
            "seated_force_n": float(seated),
        }
        reference_row = raw_u_rows[raw_u_rows[:, 0].astype(int) == drive.reference_node]
        if len(reference_row) == 1:
            travel = float(reference_row[0, 1:4] @ screw_axis)
            entry["head_travel_mm"] = travel
            if geometry["head_angle_deg"] is not None:
                entry["head_above_seat_rim_mm"] = (
                    geometry["head_top_mm"] + travel - geometry["seat_rim_mm"]
                )
        screw_evidence.append(entry)

    # Seating evidence is kept separate from step-1 equilibrium: a balanced
    # step with a weak backing contact means another support carried part of
    # the tightening load before any working load was applied.
    backing_force = float(np.dot(preload["contacts"]["backing"]["force_n"], axis))
    if backing_force < 0.99 * clamp_force:
        raise ValueError(
            "Another support or rigid stop carried part of the screw tightening load before "
            f"working loads were applied: backing contact force {backing_force:.4g} N is below "
            f"99% of the total screw force {clamp_force:.4g} N. Adjust the screw mount, "
            "stop clearances, or the other supports so the screws seat the part against the backing plane."
        )
    clamp_evidence["screws"] = screw_evidence
    return ClampEvaluation(
        evidence=clamp_evidence,
        reaction_force_n=reaction,
        reaction_moment_nmm=clamp_moment,
        working_force_error_n=working["force_error_n"],
        total_screw_force_n=clamp_force,
        body_reactions_n=attribute_body_reactions(context, reaction),
    )
