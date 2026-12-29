"""Model-dependent run preparation: validation, resolution, frozen snapshot.

Boundary 2 of run submission (see ``pc.server._create_run``):

- Record-only validation (shape, solver/feature compatibility) already ran
  when the caller built :class:`pc.server.RunInput`; this module does not
  repeat it. ``pc.solver_compatibility`` owns those rules.
- Everything that needs the imported model's geometry happens here, in the
  study frame where ``part_orientation`` applies: model completeness,
  assembly/instance/material/contact checks, selected-face membership and
  CAD face types, point restraints, wall-clamp geometry vs. restraint
  review, assembly local-refinement targets, offset bore/shoulder/bearing
  and contact equilibrium, single-body layer face/normal/properties, and
  the built-in solver mesh-span limit.
- The frozen ``RunSnapshot`` dict is built and validated here via
  ``build_run_snapshot`` so what will be persisted is crystal clear.

``prepare_run_submission`` performs ZERO writes under ``DATA / "runs"`` and
ZERO worker launches. Durable persistence and launch/queueing belong to
``pc.server.persist_run_submission``. Failures raise
:class:`RunPreparationError` (a ``ValueError`` carrying an HTTP-style status
code) before anything is written.
"""

from __future__ import annotations

import datetime
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np

from .api.part_orientation import oriented_info
from .assembly_connections import validate_connections
from .assembly_fasteners import fastener_faces, resolve_assembly_fasteners
from .interference_fit import engagement_interval, select_exterior_cylindrical_faces
from .prescribed_displacement import (
    enabled_prescribed_displacements,
    validate_prescribed_displacements_setup,
)
from .print_configuration import configuration_record
from .run_snapshot import build_run_snapshot
from .storage import display_name, read_json
from .structural_setup import analysis_modes, loaded_faces, support_fields
from .wall_clamp import clamp_geometry

if TYPE_CHECKING:  # Type-only: pc.server imports this module lazily.
    from .server import RunInput

__all__ = ["PreparedRunSubmission", "RunPreparationError", "prepare_run_submission"]


class RunPreparationError(ValueError):
    """Model-dependent preparation failure with an HTTP-style status code."""

    def __init__(self, message, status_code=400):
        super().__init__(message)
        self.detail = message
        self.status_code = status_code


@dataclass
class PreparedRunSubmission:
    """A validated, frozen run ready for durable persistence (no writes yet)."""

    snapshot: dict
    restraint_warnings: list[str] = field(default_factory=list)
    model_path: Path = Path()
    run_name: str | None = None


def _fail(message, status_code=400):
    raise RunPreparationError(message, status_code)


def _resolve_model(model_path):
    """Accept a model folder or its ``model.json``; return (folder, info)."""
    path = Path(model_path)
    info_path = path if path.name == "model.json" else path / "model.json"
    if not info_path.exists():
        _fail("Import is not complete", 409)
    # Local import so tests patching ``pc.support_geometry`` take effect.
    from .support_geometry import with_support_geometry

    info = with_support_geometry(read_json(info_path), info_path)
    return info_path.parent, info


def _prepare_assembly(setup, info, original_info):
    """Validate assembly targets, materials, contacts, and print-bed faces.

    Returns ``(assignment_layers, faces_by_id)`` where ``assignment_layers``
    maps instance keys to resolved per-body layer evidence.
    """
    assembly = info.get("assembly")
    if not assembly:
        return {}, {}, []
    from .layer_material import material_layer_model

    instances = {item["id"] for item in assembly["instances"]}
    instance_keys = {str(item["id"]) for item in assembly["instances"]}
    if not set(setup.mesh.instance_target_mm) <= instances:
        _fail("Mesh sizing references an unknown assembly body.")
    faces_by_id = {face["id"]: face for face in info["faces"]}
    if set(setup.assembly_assignments) != instance_keys:
        _fail("Assign a material to each assembly instance.")
    try:
        from .calculix_contact import validate_contact_geometry

        validate_connections(
            setup.connections, {face: item["instance_id"] for face, item in faces_by_id.items()}
        )
        # Contact geometry is rigid-invariant, but ``oriented_info`` does not
        # transform nested cylinder samples (``cylinder_sample`` positions /
        # normals stay in original CAD coordinates), while it does move
        # preview points. Validating against the oriented copy would mix
        # frames inside ``fit_connected_cylinder``. ``original_info`` keeps every
        # quantity in one frame, preserving the original physical checks.
        validate_contact_geometry(setup.connections, original_info)
        resolved_fasteners = resolve_assembly_fasteners(
            info, setup.connections, require_explicit_preload=True
        )
    except ValueError as exc:
        _fail(str(exc))
    assignment_layers = {}
    for instance_key, assignment in setup.assembly_assignments.items():
        if assignment.print_bed_face is None:
            continue
        instance_id = int(instance_key)
        face = faces_by_id.get(assignment.print_bed_face, {})
        if face.get("instance_id") != instance_id or not face.get("outward_normal"):
            _fail(f"Choose a flat print-bed face on instance {instance_id}.")
        preset = material_layer_model(assignment.material)
        if not preset:
            _fail(f"Instance {instance_id} needs a material with a directional layer model.")
        assignment_layers[instance_key] = {
            "face": face["id"],
            "build_direction": [-x for x in face["outward_normal"]],
            "bed_point": face["center"],
            "properties": preset["properties"],
        }
        if assignment.print_configuration:
            assignment_layers[instance_key]["print_configuration"] = configuration_record(
                preset["properties"], assignment.print_configuration,
                (info.get("cavities") or {}).get(instance_key),
            )
    return assignment_layers, faces_by_id, resolved_fasteners


def _validate_face_selection(setup, info, selected, all_faces, refinement_faces, seat_faces):
    faces = {f["id"] for f in info["faces"]}
    if (
        not set(
            selected["fixed_faces"]
            + selected["pinned_hole_faces"]
            + selected["sliding_plane_faces"]
            + all_faces
            + refinement_faces
            + seat_faces
            + [face for support in selected["elastic_supports"] for face in support["faces"]]
            + [face for stop in selected["rigid_stops"] for face in stop["faces"]]
        )
        <= faces
    ):
        _fail("Face selection does not belong to this model")
    if selected["pinned_hole_faces"] and any(
        f["type"] != "Cylinder" for f in info["faces"] if f["id"] in selected["pinned_hole_faces"]
    ):
        _fail("Pinned hole supports require cylindrical faces.")
    if selected["sliding_plane_faces"] and any(
        f["type"] != "Plane" for f in info["faces"] if f["id"] in selected["sliding_plane_faces"]
    ):
        _fail("Sliding plane constraints require flat faces.")


def _enabled_motion_setup(setup):
    """Enabled prescribed displacements and interference fits of a setup."""
    prescribed = enabled_prescribed_displacements(setup.prescribed_displacements)
    fits = [item for item in setup.interference_fits if item.enabled]
    return prescribed, fits


def _prepare_prescribed_and_interference(setup, info):
    """Validate prescribed-displacement/interference-fit faces and resolve pin geometry.

    Every face of an enabled item must belong to the imported model. When an
    enabled interference fit specifies a fit but no pin outer diameter, the
    diameter is measured from the model's exterior faces along the fit axis and
    returned so ``prepare_run_submission`` freezes the exact value into the
    immutable run snapshot.

    Returns ``(warnings, resolved_pin_diameters)`` where ``resolved_pin_diameters``
    maps item id -> measured pin outer diameter (mm).
    """
    warnings = []
    try:
        warnings.extend(validate_prescribed_displacements_setup(setup))
    except ValueError as exc:
        _fail(str(exc))
    model_faces = {face["id"] for face in info["faces"]}
    resolved_pin_diameters = {}
    for item in enabled_prescribed_displacements(setup.prescribed_displacements):
        missing = sorted(set(item["faces"]) - model_faces)
        if missing:
            _fail(
                f"Prescribed displacement {item['id']} references face(s) {missing[:10]} "
                "that do not belong to this model."
            )
    for item in setup.interference_fits:
        if not item.enabled:
            continue
        missing = sorted(set(item.faces) - model_faces)
        if missing:
            _fail(
                f"Interference fit {item.id} references face(s) {missing[:10]} "
                "that do not belong to this model."
            )
        if item.engagement_start_mm is not None or item.engagement_end_mm is not None:
            # Like the deck builder, measure along the study axis from the pin datum.
            mask = np.isin(info["face_ids"], item.faces)
            vertices = np.unique(np.asarray(info["triangles"], dtype=int)[mask])
            if not vertices.size:
                _fail(f"Interference fit {item.id} has no exterior triangles.")
            points = np.asarray(info["points"], dtype=float)[vertices]
            try:
                engagement_interval(
                    item.id, item.engagement_start_mm, item.engagement_end_mm,
                    (points - item.axis_origin_mm) @ item.axis_direction,
                )
            except ValueError as exc:
                _fail(str(exc))
        if item.pin_outer_diameter_mm is not None or item.fit is None:
            continue
        try:
            detected = select_exterior_cylindrical_faces(
                info, item.axis_origin_mm, item.axis_direction
            )
        except ValueError as exc:
            _fail(str(exc))
        diameter = detected.get("max_outer_diameter_mm")
        if not diameter or diameter <= 0:
            _fail(
                f"Interference fit {item.id} could not measure a pin outer diameter "
                "from the model's exterior faces."
            )
        resolved_pin_diameters[item.id] = float(diameter)
    return warnings, resolved_pin_diameters


def _prepare_supports_and_restraints(setup, info, supports):
    """Point-restraint and screw-mount/restraint-review checks.

    Returns ``(resolved_mount, restraint_warnings)``; ``resolved_mount`` is the
    resolved screw-mount geometry dict or ``None``.
    """
    restraint_warnings = []
    points = [restraint.model_dump() for restraint in setup.point_restraints]
    orientation = setup.part_orientation.model_dump() if setup.part_orientation else None
    if points:
        from .point_restraints import validate_point_restraints

        try:
            validate_point_restraints(info, points, orientation)
        except ValueError as exc:
            _fail(str(exc))
    from .structural_restraint import check_assembly_restraints

    resolved_mount = None
    if setup.screw_mount:
        if setup.connections:
            connection_faces = {
                getattr(connection, key).face_id
                for connection in setup.connections
                for key in ("primaryFaceRef", "secondaryFaceRef")
            } | set(fastener_faces(setup.connections))
            if set(setup.screw_mount.faces()) & connection_faces:
                _fail("Screw mount faces must be separate from assembly connection and fastener faces.")
        try:
            resolved_mount = clamp_geometry(info, setup.screw_mount)
        except ValueError as exc:
            _fail(str(exc))
    rigid_stops = [entry for entry in supports if entry.get("kind") == "rigid_stop"]
    if rigid_stops:
        from .rigid_wall import validate_rigid_walls

        try:
            validate_rigid_walls(
                info, rigid_stops, connections=setup.connections, screw_mount=setup.screw_mount,
            )
        except ValueError as exc:
            _fail(str(exc))
    issues, restraint_warnings = check_assembly_restraints(
        info, supports,
        [connection.model_dump() for connection in setup.connections],
        points, orientation, screw_mount=setup.screw_mount,
        prescribed_displacements=[item.model_dump() for item in setup.prescribed_displacements],
        interference_fits=[item.model_dump() for item in setup.interference_fits],
    )
    if issues:
        prescribed, fits = _enabled_motion_setup(setup)
        if prescribed or fits:
            # Enabled prescribed displacements/interference fits hold the part
            # at their faces. Exact node-level DOF conflicts and minimal bore
            # stabilization are the solver's job, so free-body estimates are
            # surfaced as informative notes instead of a hard error.
            if prescribed and fits:
                mechanism = "enabled prescribed displacement(s) and virtual bore interference fit(s)"
                checks = "node-level constraints and bore stabilization"
            elif fits:
                mechanism = "an enabled virtual bore interference fit"
                checks = "contact and standalone bore stabilization"
            else:
                mechanism = "enabled prescribed displacement(s)"
                checks = "node-level constraints"
            restraint_warnings = [
                *restraint_warnings,
                *(
                    f"Note: {issue.rstrip('.')} — {mechanism} constrain this part; "
                    f"the solver checks {checks} instead of this free-body estimate."
                    for issue in issues
                ),
            ]
        else:
            _fail(" ".join(issues) + " Add or adjust supports before calculating.")
    return resolved_mount, restraint_warnings


def _prepare_offset_load(setup, info, offset, selected, all_faces):
    """Validate/resolve the offset bore/shoulder/bearing equilibrium in place."""
    if offset is None:
        return
    from .cad_features import fit_connected_cylinder
    from .frames import y_projected_frame
    from .offset_load import validate_bore_frame, validate_shaft_shoulder

    primary = next((load for load in setup.loads if load.kind != "self_weight"), None)
    if primary is None:
        _fail("An offset load requires a surface load.")
    seat_faces = offset.bearing.seat_faces if offset.bearing else []
    try:
        direction = validate_bore_frame(info, primary.faces, offset.model_dump())
        shoulder = validate_shaft_shoulder(info, offset.model_dump())
    except ValueError as exc:
        _fail(str(exc))
    offset.axis = direction.tolist()
    mount_faces = set(setup.screw_mount.faces()) if setup.screw_mount else set()
    if seat_faces:
        if any(f["type"] != "Plane" for f in info["faces"] if f["id"] in seat_faces):
            _fail("The shaft shoulder must use flat faces.")
        if set(seat_faces) & (set(selected["fixed_faces"] + selected["pinned_hole_faces"] + selected["sliding_plane_faces"] + all_faces) | mount_faces):
            _fail("Shaft shoulder faces must be separate from supports, screw mount, and bore faces.")
        from .shaft_bearing import (
            validate_bearing_resultant,
            validate_contact_equilibrium,
        )
        from .offset_load import assembly_points
        from .server import BearingPlane
        from .units import GRAVITY_M_S2

        load = np.asarray(primary.direction, float)
        load /= np.linalg.norm(load)
        load *= primary.amount * primary.multiplier * (GRAVITY_M_S2 if primary.kind == "mass" else 1)
        moment = np.cross(assembly_points(offset.model_dump())[-1] - offset.origin, load)
        try:
            validate_bearing_resultant(load, moment, direction, offset.model_dump())
        except ValueError as exc:
            _fail(str(exc))

        bearing = offset.bearing
        if bearing.tail:
            tail_face = bearing.tail.face
            if tail_face not in {f['id'] for f in info['faces']}:
                _fail("Select a valid tail-bearing face.")
            if tail_face in (set(all_faces + seat_faces) | mount_faces):
                _fail("Choose a tail-bearing face separate from the bore, shoulder, and screw mount.")
        bearing.bore_radius_mm = fit_connected_cylinder(info, primary.faces, feature_label="mounting bore")["radius_mm"]
        bearing.seat_point, bearing.seat_normal = shoulder
        x, y, _ = y_projected_frame(direction, bearing.bore_rotation_deg)
        origin = np.asarray(offset.origin)
        bearing.seat_planes = [
            BearingPlane(normal=vector.tolist(), offset=float(vector @ origin + extent))
            for vector, extent in ((x, bearing.seat_half_width_mm), (-x, bearing.seat_half_width_mm), (y, bearing.seat_half_height_mm), (-y, bearing.seat_half_height_mm))
        ]
        try:
            validate_contact_equilibrium(
                info, primary.faces, offset.model_dump(), load, moment
            )
        except ValueError as exc:
            _fail(str(exc))


def _prepare_single_layer(setup, info):
    """Validate the single-body print-bed face; return (face, build_direction)."""
    if not setup.layer_orientation:
        return None, None
    face = next((f for f in info["faces"] if f["id"] == setup.layer_orientation.face), None)
    if not face or face["type"] != "Plane":
        _fail("Select a flat print-bed face on this model")
    indices = [i for i, owner in enumerate(info["face_ids"]) if owner == face["id"]]
    if not indices:
        _fail("Print-bed face has no preview triangles")
    triangle = np.asarray(info["points"])[info["triangles"][indices[0]]]
    actual = np.cross(triangle[1] - triangle[0], triangle[2] - triangle[0])
    requested = np.asarray(setup.layer_orientation.build_direction, dtype=float)
    if (
        np.linalg.norm(actual) < 1e-12
        or abs(np.dot(actual / np.linalg.norm(actual), requested / np.linalg.norm(requested)))
        < 0.999
    ):
        _fail("Print orientation does not match the selected flat face")
    build_direction = (requested / np.linalg.norm(requested)).tolist()
    return face, build_direction


def _apply_solver_basis(data, setup, info, face):
    """Freeze derived solver basis/evidence into the snapshot dict in place."""
    if data.get("layer_orientation"):
        from .layer_material import material_layer_model

        preset = material_layer_model(data["material"])
        if preset is None:
            _fail("This material has no directional layer model")
        data["layer_orientation"]["bed_point"] = list(face["center"])
        data["layer_orientation"]["model"] = preset.get("model", setup.layer_orientation.model)
        properties = data["layer_orientation"]["properties"]
        preset_properties = preset["properties"]
        basis = preset.get("value_basis", {})
        data["layer_orientation"]["properties"] = {
            **preset_properties,
            **properties,
            "value_basis": {
                key: (
                    "preset: " + basis.get(key, "directional preset value")
                    if value == preset_properties.get(key)
                    else "user adjusted"
                )
                for key, value in {**preset_properties, **properties}.items()
            },
        }
        if setup.layer_orientation.print_configuration:
            data["layer_orientation"]["print_configuration"] = configuration_record(
                data["layer_orientation"]["properties"], setup.layer_orientation.print_configuration,
                next(iter((info.get("cavities") or {}).values()), None),
            )
        data["layer_orientation"]["source"] = preset.get("source")
        data["layer_orientation"]["assumptions"] = preset.get("assumptions")
        data["material"]["solver_basis"] = {
            **data["material"].get("solver_basis", {}),
            "constitutive_model": "transversely isotropic linear elastic",
            "properties": "See layer_orientation.properties for the saved directional constants and provenance",
            "layer_source": preset.get("source"),
            "layer_assumptions": preset.get("assumptions"),
        }
        data["material"]["parameter_choices"] = {}
    if setup.analysis.plasticity:
        model = data["material"].get("plasticity_model") or {}
        data["material"]["solver_basis"] = {
            **data["material"].get("solver_basis", {}),
            "plasticity": "Isotropic von Mises hardening, "
            + f"{len(model.get('points', []))} curve points; source and assumptions saved in plasticity_model",
        }


def prepare_run_submission(
    setup: "RunInput",
    model_path,
    *,
    model_display_name: str | None = None,
    created: str | None = None,
) -> PreparedRunSubmission:
    """Validate against the model and freeze the snapshot. Writes nothing.

    ``model_path`` is the imported model folder (or its ``model.json``).
    Raises :class:`RunPreparationError` (400/409) on any model-dependent
    failure, before any durable state exists.
    """
    model_dir, info = _resolve_model(model_path)
    original_info = info

    surfaces = [load for load in setup.loads if load.kind != "self_weight"]
    primary = surfaces[0] if surfaces else None
    offset = primary.offset_load.model_copy(deep=True) if primary and primary.offset_load else None
    supports = [entry.model_dump() for entry in setup.supports]
    selected = support_fields(supports)
    all_faces = loaded_faces(load.faces for load in surfaces)

    assembly = info.get("assembly")
    if bool(assembly) != bool(setup.assembly_assignments) or (setup.connections and not assembly):
        _fail("Assembly assignments and connections must match the imported STEP.")
    if setup.part_orientation is not None:
        try:
            # Validate and derive quantities in the same frame the worker meshes.
            info = oriented_info(info, setup.part_orientation.model_dump())
        except ValueError as exc:
            _fail(str(exc))

    assignment_layers, faces_by_id, resolved_fasteners = _prepare_assembly(setup, info, original_info)

    refinement_faces = setup.mesh.face_refinement.faces if setup.mesh.face_refinement else []
    seat_faces = offset.bearing.seat_faces if offset and offset.bearing else []
    _validate_face_selection(setup, info, selected, all_faces, refinement_faces, seat_faces)
    motion_warnings, resolved_pin_diameters = _prepare_prescribed_and_interference(setup, info)
    if resolved_fasteners:
        f_faces = set(fastener_faces(setup.connections))
        support_and_load_faces = set(
            selected["fixed_faces"]
            + selected["pinned_hole_faces"]
            + selected["sliding_plane_faces"]
            + all_faces
            + [face for support in selected["elastic_supports"] for face in support["faces"]]
            + [face for stop in selected["rigid_stops"] for face in stop["faces"]]
        )
        if f_faces & support_and_load_faces:
            _fail(
                "Assembly fastener bore and head seat faces must be separate from supports and loads."
            )

    resolved_mount, restraint_warnings = _prepare_supports_and_restraints(setup, info, supports)
    restraint_warnings = [*motion_warnings, *restraint_warnings]

    if assembly:
        if setup.mesh.face_refinement:
            for face in setup.mesh.face_refinement.faces:
                target = setup.mesh.instance_target_mm.get(
                    faces_by_id[face]["instance_id"], setup.mesh.target_mm
                )
                if setup.mesh.face_refinement.size_mm >= target:
                    _fail("Local refinement must be finer than its body target.")

    _prepare_offset_load(setup, info, offset, selected, all_faces)

    face, build_direction = _prepare_single_layer(setup, info)

    span = max(np.array(info["bounds"][3:]) - np.array(info["bounds"][:3]))
    if setup.solver == "skfem-static" and setup.mesh.target_mm < span / 150:
        _fail(
            "Mesh size is too small for the built-in solver. Use at least model span / 150 or select CalculiX."
        )

    data = setup.model_dump()
    for support_entry in data.get("supports", []):
        if support_entry.get("kind") == "rigid_stop":
            params = support_entry["parameters"]
            normal_vec = np.asarray(params["normal"], dtype=float)
            params["normal"] = (normal_vec / np.linalg.norm(normal_vec)).tolist()
    if resolved_mount:
        data["resolved_screw_mount"] = resolved_mount
    if resolved_fasteners:
        data["resolved_assembly_fasteners"] = resolved_fasteners
    # Freeze measured pin geometry into the immutable snapshot so run history
    # records exact values instead of re-deriving them later.
    for entry in data.get("interference_fits") or ():
        measured = resolved_pin_diameters.get(entry["id"])
        if measured is not None:
            entry["pin_outer_diameter_mm"] = measured
    if offset:
        next(
            entry for entry in data["loads"] if entry["kind"] != "self_weight"
        )["offset_load"] = offset.model_dump()
    if setup.layer_orientation:
        data["layer_orientation"]["build_direction"] = build_direction
    if assembly:
        for instance, layer in assignment_layers.items():
            data["assembly_assignments"][instance]["layer_orientation"] = layer
    _apply_solver_basis(data, setup, info, face)
    data.update(
        {
            "analysis_modes": analysis_modes(data),
            "restraint_warnings": restraint_warnings,
            "model_name": model_display_name
            if model_display_name is not None
            else display_name(model_dir, info["name"]),
            "model_sha256": info["sha256"],
            "created": created
            if created is not None
            else datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }
    )
    snapshot = build_run_snapshot(data)
    return PreparedRunSubmission(
        snapshot=snapshot,
        restraint_warnings=list(restraint_warnings),
        model_path=model_dir,
        run_name=setup.run_name,
    )
