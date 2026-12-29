"""Small-sliding contact for exterior C3D10 element faces."""

import re
from collections import defaultdict
from itertools import chain, combinations, product
from math import isfinite, isnan

import numpy as np

from .assembly_connections import canonical_pair_key, exterior_element_faces, write_element_surface
from .cad_features import fit_connected_cylinder
from .calculix_contact_numerics import pair_surface_penalty, write_surface_interaction
from .contact_fit import validate_fit_for_geometry
from .frames import min_component_frame

FACE_KEYS = ("primaryFaceRef", "secondaryFaceRef")

# Scalar contact resultants that are either all available or all unavailable;
# an unavailable value is null, never a physical 0 or a vector magnitude.
CONTACT_SCALAR_KEYS = ("contact_area_mm2", "integrated_normal_force_n", "integrated_shear_force_n")


def mark_unavailable_scalars(record, reason):
    """Mark one contact record's integrated scalars as unavailable, never zero.

    ``contact_area_mm2``, ``integrated_normal_force_n`` and
    ``integrated_shear_force_n`` all come from the same solver scalar rows, so
    they are unavailable as a set: each becomes null with
    ``scalars_available: False`` and the factual reason.
    """
    for key in CONTACT_SCALAR_KEYS:
        record[key] = None
    record["scalars_available"] = False
    record["scalars_unavailable_reason"] = reason
    return record


def mark_available_scalars(record):
    """Mark one contact record's integrated scalars as solver-reported."""
    record["scalars_available"] = True
    record["scalars_unavailable_reason"] = None
    return record


def validate_cylinders(faces, info):
    a, b = faces
    geometry = [fit_connected_cylinder(info, [face["id"]]) for face in faces]
    axis = np.asarray(geometry[0]["axis"])
    base, ends = [np.asarray(cylinder["ends"]) for cylinder in geometry]
    displacement = ends[0] - base[0]
    offset = displacement - (displacement @ axis) * axis
    axial_a, axial_b = sorted(base @ axis), sorted(ends @ axis)
    if (
        abs(axis @ geometry[1]["axis"]) < 0.999999
        or np.linalg.norm(offset) > 0.01
        or min(axial_a[1], axial_b[1]) - max(axial_a[0], axial_b[0]) <= 1e-6
    ):
        raise ValueError("Cylindrical contact requires overlapping coaxial surfaces.")
    radial_signs = []
    for face, cylinder in zip((a, b), (base, ends), strict=True):
        sample = face["cylinder_sample"]
        relative = np.asarray(sample["position"]) - cylinder[0]
        radial = relative - (relative @ axis) * axis
        radial_signs.append(radial @ sample["normal"])
    if radial_signs[0] * radial_signs[1] >= 0:
        raise ValueError("Pair an outside cylinder with the inside surface of a bore.")
    outside = 0 if radial_signs[0] > 0 else 1
    inside = 1 - outside
    if geometry[outside]["radius_mm"] - geometry[inside]["radius_mm"] > 1e-5:
        raise ValueError(
            "Export cylinders with room to mesh, then specify interference in the fit."
        )


def require_separate_master_patches(info, faces, shared_contacts, bonded_patches):
    """Certify separated planar patches from their projected preview extents."""
    if not shared_contacts:
        return
    needed = {
        face
        for master, contacts in shared_contacts.items()
        for face in chain(contacts, bonded_patches.get(master, ()))
    }
    nodes = defaultdict(set)
    for owner, triangle in zip(info["face_ids"], info["triangles"], strict=True):
        if owner in needed:
            nodes[owner].update(triangle)
    points = np.asarray(info["points"])
    for master, contacts in shared_contacts.items():
        bonds = bonded_patches.get(master, ())
        normal = np.asarray(faces[master]["outward_normal"])
        axis_x, axis_y, _ = min_component_frame(normal, x_rule="axis_cross_seed")
        basis = np.column_stack((axis_x, axis_y))
        bounds = {}
        for patch in chain(contacts, bonds):
            if not nodes[patch]:
                raise ValueError(f"Connection face {patch} has no preview facets.")
            projected = points[list(nodes[patch])] @ basis
            bounds[patch] = projected.min(axis=0), projected.max(axis=0)
        # Both formulations project from their secondary surfaces onto the
        # primary. Compare all contact footprints with each other and with bonds.
        for a, b in chain(combinations(contacts, 2), product(contacts, bonds)):
            lo_a, hi_a = bounds[a]
            lo_b, hi_b = bounds[b]
            overlap = np.minimum(hi_a, hi_b) - np.maximum(lo_a, lo_b)
            if np.all(overlap > 1e-5):
                raise ValueError(
                    f"Contact patch {a} and {'bonded' if b in bonds else 'contact'} patch {b} "
                    f"may overlap on primary face {master}. Choose separate regions."
                )


def validate_planar_pair(a, b, label):
    na, nb = (np.asarray(face.get("outward_normal", [])) for face in (a, b))
    if (
        a["type"] != "Plane"
        or b["type"] != "Plane"
        or na.size != 3
        or nb.size != 3
        or na @ nb > -0.999999
    ):
        raise ValueError(f"{label} requires opposed planar faces.")
    if (np.asarray(b["center"]) - a["center"]) @ na < -1e-5:
        raise ValueError(f"{label} faces point away from each other.")


def _connection_role_uses(connections):
    """Index every face role with its mating face and bonded tie-group identity."""
    uses = defaultdict(list)
    for index, entry in enumerate(connections):
        primary, secondary = (getattr(entry, key) for key in FACE_KEYS)
        tie_group = None
        if entry.behavior == "bonded":
            tie_group = (
                primary.instance_id,
                secondary.instance_id,
                entry.parameters.position_tolerance_mm,
            )
        for role, face, mating in (
            ("primary", primary.face_id, secondary.face_id),
            ("secondary", secondary.face_id, primary.face_id),
        ):
            uses[face].append(
                {
                    "index": index,
                    "behavior": entry.behavior,
                    "role": role,
                    "mating_face": mating,
                    "tie_group": tie_group,
                }
            )
    return uses


def _describe_role_use(use):
    description = f"{use['behavior']} {use['role']} with mating face {use['mating_face']}"
    if use["tie_group"] is not None:
        primary, secondary, tolerance = use["tie_group"]
        description += (
            f" in tie group (primary_instance={primary}, secondary_instance={secondary}, "
            f"position_tolerance_mm={tolerance})"
        )
    return description


def _shared_primary_correction(face, current, other):
    pairs = "both conflicting pairs" if current["role"] == other["role"] == "secondary" else (
        "the pair where it is secondary"
    )
    return (
        f"Keep Face {face} as primary in both connections by reversing {pairs}, "
        f"or split/imprint Face {face} into separate mating patches."
    )


def _role_error(prefix, face, current, other, correction):
    return ValueError(
        f"{prefix} Face {face} is {_describe_role_use(current)}, but Face {face} is also "
        f"{_describe_role_use(other)}. {correction}"
    )


def validate_contact_geometry(connections, info):
    """Validate connection roles and geometry for every assembly connection."""
    faces = {face["id"]: face for face in info["faces"]}
    uses = _connection_role_uses(connections)
    masters = defaultdict(list)
    bonded_patches = defaultdict(list)
    for entry in connections:
        if entry.behavior == "bonded":
            bonded_patches[entry.primaryFaceRef.face_id].append(entry.secondaryFaceRef.face_id)

    # Check roles before asking OCC or preview facets to certify geometry. This
    # makes every rejected shared-face orientation identify the conflicting use.
    for index, entry in enumerate(connections):
        if entry.behavior != "contact":
            continue
        master, slave = (getattr(entry, key).face_id for key in FACE_KEYS)
        current = {
            face: next(
                use for use in uses[face] if use["index"] == index and use["role"] == role
            )
            for face, role in ((master, "primary"), (slave, "secondary"))
        }
        for face in (master, slave):
            for other in uses[face]:
                if other["behavior"] != "bonded":
                    continue
                invalid = (
                    current[face]["role"] == "secondary"
                    or other["role"] == "secondary"
                )
                if invalid:
                    raise _role_error(
                        f"Contact pair {master} / {slave} shares a secondary face with a bond. ",
                        face,
                        current[face],
                        other,
                        _shared_primary_correction(face, current[face], other),
                    )
        for face in (slave, master):
            for other in uses[face]:
                if (
                    other["index"] >= index
                    or other["behavior"] != "contact"
                    or (current[face]["role"] == "primary" and other["role"] == "primary")
                ):
                    continue
                raise _role_error(
                    f"Contact pair {master} / {slave} reuses a secondary face. "
                    "Only a planar primary face can serve separate contact patches. ",
                    face,
                    current[face],
                    other,
                    _shared_primary_correction(face, current[face], other),
                )
        cylindrical = faces[master]["type"] == faces[slave]["type"] == "Cylinder"
        if cylindrical and masters[master]:
            other = next(
                use
                for use in uses[master]
                if use["index"] < index
                and use["behavior"] == "contact"
                and use["role"] == "primary"
            )
            raise _role_error(
                f"Cylindrical primary face {master} needs a single contact pair. ",
                master,
                current[master],
                other,
                f"Keep only one contact pair on cylindrical Face {master}, or split/imprint "
                f"Face {master} into separate single-pair patches.",
            )
        masters[master].append(slave)

    for face, face_uses in uses.items():
        bonded = [use for use in face_uses if use["behavior"] == "bonded"]
        primaries = [use for use in bonded if use["role"] == "primary"]
        secondaries = [use for use in bonded if use["role"] == "secondary"]
        if primaries and secondaries:
            primary, secondary = primaries[0], secondaries[0]
            raise _role_error(
                f"Bonded face {face} cannot be both primary and secondary. ",
                face,
                primary,
                secondary,
                _shared_primary_correction(face, primary, secondary),
            )
        groups = {use["tie_group"] for use in secondaries}
        if len(groups) > 1:
            first = secondaries[0]
            other = next(use for use in secondaries[1:] if use["tie_group"] != first["tie_group"])
            raise _role_error(
                f"Bonded secondary face {face} is reused across different tie groups. ",
                face,
                first,
                other,
                f"Reverse every pair that uses Face {face} as secondary so it is primary "
                f"throughout, or split/imprint Face {face} into a separate secondary patch for "
                "each tie group; pairs with matching instance directions and position tolerances "
                "may instead be merged into one tie group.",
            )

    for entry in connections:
        if entry.behavior != "contact":
            continue
        master, slave = (getattr(entry, key).face_id for key in FACE_KEYS)
        a, b = faces[master], faces[slave]
        fit = entry.parameters.fit
        cylindrical = a["type"] == b["type"] == "Cylinder"
        validate_fit_for_geometry(fit, cylindrical=cylindrical)
        if cylindrical:
            validate_cylinders((a, b), info)
            continue
        validate_planar_pair(a, b, "Planar contact")
    shared_contacts = {
        master: patches
        for master, patches in masters.items()
        if len(patches) > 1 or master in bonded_patches
    }
    for master in shared_contacts.keys() & bonded_patches.keys():
        for patch in bonded_patches[master]:
            validate_planar_pair(
                faces[master], faces[patch], f"Bonded patch {patch} sharing primary face {master}"
            )
    require_separate_master_patches(
        info, faces, shared_contacts, bonded_patches
    )


def write_contact_pairs(line, points, elements, surface6, owners, config, pairs):
    faces = {entry[key]["face_id"] for entry in pairs for key in FACE_KEYS}
    element_faces = exterior_element_faces(elements, surface6[np.isin(owners, list(faces))])
    sizes = {int(body): size for body, size in config["instance_target_mm"].items()}
    assignments = {int(body): entry for body, entry in config["assembly_assignments"].items()}
    records = []
    master_names = {}
    for index, entry in enumerate(pairs, 1):
        primary = entry["primaryFaceRef"]["face_id"]
        secondary = entry["secondaryFaceRef"]["face_id"]
        slave, interaction = f"CONTACT_S{index}", f"INTERACTION_{index}"
        if primary not in master_names:
            master_names[primary] = f"CONTACT_M{index}"
            write_element_surface(
                line, master_names[primary], surface6[owners == primary], element_faces
            )
        master = master_names[primary]
        secondary_facets = surface6[owners == secondary]
        write_element_surface(line, slave, secondary_facets, element_faces)
        body_ids = [entry[key]["instance_id"] for key in FACE_KEYS]
        friction = entry["parameters"]["friction"]
        mu = friction["mu"] if friction["mode"] == "coulomb" else None
        penalty = pair_surface_penalty(
            [assignments[body]["material"]["young_mpa"] for body in body_ids],
            [sizes.get(body, config["mesh_mm"]) for body in body_ids],
            friction_mu=mu,
        )
        fit = entry["parameters"]["fit"]
        write_surface_interaction(
            line,
            interaction,
            slave,
            master,
            penalty,
            clearance_mm=fit["gap_mm"] if fit["mode"] == "specified" else None,
        )
        corners = points[secondary_facets[:, :3]]
        area = np.linalg.norm(
            np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), axis=1
        )
        records.append(
            {
                **entry,
                "pair_key": canonical_pair_key(entry),
                "master": master,
                "slave": slave,
                "coordinate_frame": "study",
                "formulation": penalty.formulation,
                "normal_stiffness_n_mm3": penalty.normal_stiffness_n_mm3,
                "stick_slope_n_mm3": penalty.stick_slope_n_mm3,
                "undeformed_secondary_area_mm2": float(area.sum() / 2),
            }
        )
    return records


def write_contact_output(line, records):
    for record in records:
        line(f"*CONTACT PRINT,MASTER={record['master']},SLAVE={record['slave']}\nCFN,CFS")


def contact_results(path, records, step_count, *, include_moments=None):
    header = re.compile(r"statistics for slave set (\S+), master set (\S+) and time\s+(\S+)")
    vector = re.compile(r"total (normal|shear) surface force")
    want_moments = (
        bool(records and "role" in records[0])
        if include_moments is None
        else bool(include_moments)
    )
    results = {}
    normal_block_areas = {}
    key = component = block = None
    with path.open(errors="replace") as stream:
        for line in stream:
            match = header.search(line)
            if match:
                slave, master, total_time = match.groups()
                time = float(total_time.replace("D", "E"))
                step = round(time)
                key = (
                    (step, master, slave)
                    if 1 <= step <= step_count and abs(step - time) <= 1e-6
                    else None
                )
                component = None
                block = None
            elif key:
                match = vector.search(line)
                if match:
                    component = f"{match[1]}_force_on_secondary_n"
                elif "area,  normal force" in line or "area, normal force" in line:
                    component = "contact_scalars"
                elif component and line.strip():
                    values = [float(value.replace("D", "E")) for value in line.split()]
                    if component == "contact_scalars":
                        if len(values) != 3:
                            raise ValueError(
                                "CalculiX returned invalid contact resultants: " + repr(line.strip())
                            )
                        area, normal, shear = values
                        if not isfinite(area):
                            raise ValueError(
                                "CalculiX returned invalid contact resultants: " + repr(line.strip())
                            )
                        if area == 0 and all(isnan(value) or value == 0 for value in (normal, shear)):
                            # Open contact prints NaN integrals. With zero area
                            # and zero force vectors the physical integrals are
                            # zero; keep the canonical JSON fields finite.
                            normal = shear = 0.0
                        elif not all(map(isfinite, (normal, shear))):
                            raise ValueError(
                                "CalculiX returned invalid contact resultants: " + repr(line.strip())
                            )
                        target = results.setdefault(key, {})
                        # The normal and shear vector blocks each print one
                        # scalar row. The signed normal integral is values[1]
                        # in the normal block; the shear magnitude is
                        # values[2] in the shear block. Both rows restate the
                        # contact area, and the two areas must agree.
                        if block == "normal_force_on_secondary_n":
                            target["integrated_normal_force_n"] = normal
                            normal_block_areas[key] = area
                        elif block == "shear_force_on_secondary_n":
                            if shear < -1e-12:
                                raise ValueError("CalculiX returned a negative shear-force magnitude.")
                            target["integrated_shear_force_n"] = max(0.0, shear)
                            normal_area = normal_block_areas.pop(key, None)
                            if normal_area is not None and _areas_disagree(normal_area, area):
                                raise ValueError(
                                    f"CalculiX reported inconsistent contact areas for pair "
                                    f"{key[2]} / {key[1]}: {normal_area:.6g} mm² in the normal "
                                    f"block and {area:.6g} mm² in the shear block."
                                )
                        target["contact_area_mm2"] = area
                    else:
                        if len(values) != 6 or not all(map(isfinite, values[:3])):
                            raise ValueError(
                                "CalculiX returned invalid contact resultants: " + repr(line.strip())
                            )
                        results.setdefault(key, {})[component] = values[:3]
                        if want_moments and all(map(isfinite, values[3:])):
                            axis = component.split("_", 1)[0]
                            results[key][f"{axis}_moment_about_origin_nmm"] = values[3:]
                    # `component` resets after each row; retain the active
                    # normal/shear vector block for the scalar row that follows.
                    block = component if component != "contact_scalars" else block
                    component = None
    output = {}
    for step in range(1, step_count + 1):
        output[step] = []
        for record in records:
            forces = results.get((step, record["master"], record["slave"]), {})
            required = {
                "normal_force_on_secondary_n",
                "shear_force_on_secondary_n",
                "contact_area_mm2",
                "integrated_normal_force_n",
                "integrated_shear_force_n",
            }
            if not required <= forces.keys():
                raise ValueError(
                    f"CalculiX did not report complete contact resultants at the end of step {step}."
                )
            if (
                step == 1
                and step_count > 1
                and (record.get("parameters", {}).get("fit", {}).get("gap_mm") or 0) < 0
                and not forces.get("contact_area_mm2", 0)
            ):
                raise ValueError(
                    f"Interference pair {record['slave']} developed no preload contact area."
                )
            output[step].append(mark_available_scalars({**record, **forces}))
    return output


def _areas_disagree(first, second):
    """True when two solver-reported contact areas disagree beyond round-off."""
    return abs(first - second) > max(1e-6, 1e-4 * max(abs(first), abs(second)))


def contact_tension_warnings(contact_by_step, force_scale):
    """Flag tensile scalar normal force above a model-load-relative noise floor."""
    floor = max(1e-7, 1e-7 * max(float(force_scale), 0.0))
    warnings = []
    for step, records in contact_by_step.items():
        for record in records:
            normal = record["integrated_normal_force_n"]
            if normal > floor:
                warnings.append(
                    f"Contact pair {record['slave']} / {record['master']} reported "
                    f"{normal:.6g} N tensile normal force at the end of step {step} "
                    "(+ = tension). Push-only contact should be compressive; "
                    "check the contact orientation and solution."
                )
    return warnings
