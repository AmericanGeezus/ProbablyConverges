"""Canonical face-reference migration across geometry revision flows.

Subdivision, contact-patch imprinting, and face-workshop cuts all move a saved
physical setup onto a revised STEP geometry. This module holds the single
inventory of every face-bearing (and related instance/edge/model-id) field in a
physical setup record—including legacy ``additional_loads`` and
``resolved_screw_mount`` shapes—together with per-field policies and one unified
impact report.

Policies
--------
``remap``
    Every referenced face/edge must map cleanly onto the target revision.
    Missing mappings raise ``ValueError``. When ``strict_single=True``,
    single-valued face roles also raise ``ValueError`` if a face splits into
    multiple children.
``remap-or-drop``
    Remap references that survive in ``face_map`` (and are not listed in
    ``changed_faces``); drop and report any reference that cannot be carried.
``drop-and-report``
    Drop and report any reference whose face appears in ``changed_faces``, and
    remap surviving face IDs through ``face_map`` when provided.
``ignore``
    Leave the field untouched.
"""

from __future__ import annotations

import copy

from .assembly_connections import canonical_pair_key

POLICIES = ("remap", "remap-or-drop", "drop-and-report", "ignore")

FACE_BEARING_FIELDS = (
    "supports",
    "loads",
    "additional_loads",
    "point_restraints",
    "screw_mount",
    "resolved_screw_mount",
    "offset_load_bore_faces",
    "offset_load_bore_model_id",
    "offset_load_shoulder_seat_faces",
    "offset_load_tail_face",
    "mesh_face_refinement",
    "mesh_instance_target_mm",
    "layer_orientation",
    "assembly_assignments",
    "connections",
    "connection_organization",
    "part_orientation",
)

SUBDIVISION_POLICIES = {field: "remap" for field in FACE_BEARING_FIELDS}
IMPRINT_POLICIES = {field: "remap" for field in FACE_BEARING_FIELDS}
WORKSHOP_POLICIES = {
    field: (
        "remap"
        if field in ("offset_load_bore_model_id", "mesh_instance_target_mm")
        else "drop-and-report"
    )
    for field in FACE_BEARING_FIELDS
}

_SCREW_ROLES = ("bore_faces", "seat_faces")


def pair_key(pair: dict) -> str:
    """Canonical symmetric pair key matching contact-imprint organization keys.

    Delegates to :func:`pc.assembly_connections.canonical_pair_key` so Python
    and JavaScript share one numeric-sort identity (``"1:2<->1:10"``, never the
    lexicographic ``"1:10<->1:2"``).
    """
    return canonical_pair_key(pair)


def _short_pair_key(pair: dict) -> str | None:
    pf = (pair.get("primaryFaceRef") or {}).get("face_id")
    sf = (pair.get("secondaryFaceRef") or {}).get("face_id")
    if pf is None or sf is None:
        return None
    a, b = sorted((int(pf), int(sf)))
    return f"{a}:{b}"


def resolve_policies(policies=None, *, default_policy="remap") -> dict[str, str]:
    """Validate and expand a per-field policy map covering every canonical field."""
    if default_policy not in POLICIES:
        raise ValueError(f"Unsupported migration policy: {default_policy!r}")
    resolved = {field: default_policy for field in FACE_BEARING_FIELDS}
    if policies is not None:
        unknown = set(policies) - set(FACE_BEARING_FIELDS)
        if unknown:
            raise ValueError(f"Unknown face-bearing field(s): {', '.join(sorted(unknown))}")
        for field, policy in policies.items():
            if policy not in POLICIES:
                raise ValueError(f"Unsupported migration policy for {field}: {policy!r}")
            resolved[field] = policy
    return resolved


def _lookup(mapping, key):
    if not mapping:
        return None
    if key in mapping:
        return mapping[key]
    text = str(key)
    if text in mapping:
        return mapping[text]
    if isinstance(key, str) and key.isdigit():
        num = int(key)
        if num in mapping:
            return mapping[num]
    return None


def _lookup_faces(mapping, face):
    raw = _lookup(mapping, face)
    if raw is None:
        return None
    if isinstance(raw, (list, tuple)):
        return list(raw)
    return [raw]


def _all_load_entries(physical):
    return [
        *(physical.get("loads") or []),
        *(physical.get("additional_loads") or []),
    ]


def _validate_fixed_cells(physical, split_parent_face, fixed_cells, cell_map):
    if not fixed_cells:
        return
    if not cell_map or not set(fixed_cells) <= set(cell_map.keys()):
        raise ValueError(
            "A selected support cell is empty or no longer exists. Preview the grid again."
        )
    if split_parent_face is None:
        return
    parent = split_parent_face
    mount = physical.get("screw_mount")
    has_load_conflict = any(
        parent in (entry.get("faces") or [])
        for entry in _all_load_entries(physical)
        if isinstance(entry, dict) and "faces" in entry
    )
    has_support_conflict = any(
        parent in (entry.get("faces") or [])
        for entry in (physical.get("supports") or [])
        if isinstance(entry, dict) and entry.get("kind") != "fixed"
    )
    has_bearing_conflict = False
    for entry in _all_load_entries(physical):
        if not isinstance(entry, dict):
            continue
        bearing = (entry.get("offset_load") or {}).get("bearing") or {}
        tail = bearing.get("tail") or {}
        if parent in (bearing.get("seat_faces") or []) or parent == tail.get("face"):
            has_bearing_conflict = True
            break
    has_clamp_conflict = False
    if isinstance(mount, dict):
        if parent in (mount.get("backing_faces") or []):
            has_clamp_conflict = True
        else:
            has_clamp_conflict = any(
                isinstance(screw, dict)
                and any(parent in (screw.get(role) or []) for role in _SCREW_ROLES)
                for screw in (mount.get("screws") or [])
            )
    if has_load_conflict or has_support_conflict or has_bearing_conflict or has_clamp_conflict:
        raise ValueError("Remove the load or other support on this face before fixing its cells.")


def migrate_face_references(
    physical,
    *,
    face_map=None,
    changed_faces=(),
    face_children=None,
    instance_map=None,
    edge_map=None,
    pair_faces=None,
    source_model_id=None,
    target_model_id=None,
    policies=None,
    default_policy="remap",
    strict_single=False,
    split_parent_face=None,
    fixed_cells=(),
    cell_map=None,
    clear_dismissed_pairs=False,
    connection_organization=None,
):
    """Migrate every face-bearing field in ``physical`` according to per-field policies.

    Returns ``(migrated_physical, impact)`` where ``impact`` has the unified shape::

        {
            "dropped": [{"field": str, "label": str, "faces": [int, ...]}, ...],
            "remapped": [{"field": str, "label": str, "from_faces": [int, ...], "to_faces": [int, ...]}, ...],
            "policies": {field: policy, ...},
        }
    """
    resolved = resolve_policies(policies, default_policy=default_policy)
    changed = {int(face) for face in (changed_faces or ())}
    physical = copy.deepcopy(physical)

    dropped_events = []
    remapped_events = []

    def record_drop(field, label, faces):
        unique = sorted({int(face) for face in faces if face is not None})
        if unique:
            dropped_events.append({"field": field, "label": label, "faces": unique})

    def record_drop_edge(field, label, edge_id):
        dropped_events.append({"field": field, "label": label, "faces": [], "edges": [int(edge_id)]})

    def record_remap(field, label, old_faces, new_faces):
        old_clean = [int(face) for face in old_faces if face is not None]
        new_clean = [int(face) for face in new_faces if face is not None]
        if old_clean != new_clean and (old_clean or new_clean):
            remapped_events.append({
                "field": field,
                "label": label,
                "from_faces": old_clean,
                "to_faces": new_clean,
            })

    def mapped_required(face, label):
        children = _lookup_faces(face_map, face)
        if not children:
            raise ValueError(f"Review {label} face {face} before switching geometry.")
        return children

    def mapped_single_required(face, label):
        children = mapped_required(face, label)
        if strict_single and len(children) != 1:
            raise ValueError(
                f"Clear the {label} selection before splitting face {face}, then reselect it."
            )
        return children[0]

    def mapped_instance(instance_id):
        if not instance_map:
            return instance_id
        mapped = _lookup(instance_map, instance_id)
        return instance_id if mapped is None else mapped

    def migrate_face_list(faces, field, policy, label):
        if policy == "ignore":
            return faces
        original = list(faces or [])
        if policy == "remap":
            out = list(dict.fromkeys(child for face in original for child in mapped_required(face, label)))
            record_remap(field, label, original, out)
            return out
        if policy == "remap-or-drop":
            out = []
            lost = []
            for face in original:
                if int(face) in changed:
                    lost.append(face)
                    continue
                if face_map is not None:
                    children = _lookup_faces(face_map, face)
                    if not children:
                        lost.append(face)
                        continue
                    out.extend(children)
                else:
                    out.append(face)
            out = list(dict.fromkeys(out))
            record_drop(field, label, lost)
            record_remap(field, label, [f for f in original if f not in set(lost)], out)
            return out
        # drop-and-report
        out = []
        lost = []
        surviving_old = []
        for face in original:
            if int(face) in changed:
                lost.append(face)
                continue
            surviving_old.append(face)
            children = _lookup_faces(face_map, face)
            out.append(children[0] if children else face)
        record_drop(field, label, lost)
        record_remap(field, label, surviving_old, out)
        return out

    def migrate_single_face(face, field, policy, label):
        """Return ``(new_face, kept)`` for a single-valued face reference."""
        if face is None or policy == "ignore":
            return face, True
        if policy == "remap":
            new_face = mapped_single_required(face, label)
            record_remap(field, label, [face], [new_face])
            return new_face, True
        if policy == "remap-or-drop":
            if int(face) in changed:
                record_drop(field, label, [face])
                return None, False
            if face_map is not None:
                children = _lookup_faces(face_map, face)
                if not children or (strict_single and len(children) != 1):
                    record_drop(field, label, [face])
                    return None, False
                new_face = children[0]
            else:
                new_face = face
            record_remap(field, label, [face], [new_face])
            return new_face, True
        # drop-and-report
        if int(face) in changed:
            record_drop(field, label, [face])
            return None, False
        children = _lookup_faces(face_map, face)
        new_face = children[0] if children else face
        record_remap(field, label, [face], [new_face])
        return new_face, True

    # Validate subdivision fixed-cell conflicts before mutating supports.
    if fixed_cells:
        _validate_fixed_cells(physical, split_parent_face, fixed_cells, cell_map)

    # 1. supports
    policy = resolved["supports"]
    if policy != "ignore" and ("supports" in physical or fixed_cells):
        supports = physical.get("supports") or []
        kept_supports = []
        for entry in supports:
            if not isinstance(entry, dict):
                kept_supports.append(entry)
                continue
            kind = entry.get("kind", "support")
            label = (
                kind
                if policy == "remap"
                else f"{kind.replace('_', ' ').title()} support"
            )
            faces = list(entry.get("faces") or [])
            replace_parent = bool(fixed_cells and kind == "fixed" and policy == "remap")
            if replace_parent and split_parent_face is not None:
                faces = [face for face in faces if face != split_parent_face]
            migrated = migrate_face_list(faces, "supports", policy, label)
            if replace_parent:
                migrated.extend(child for cell in fixed_cells for child in cell_map[cell])
                migrated = list(dict.fromkeys(migrated))
            entry["faces"] = migrated
            if policy in ("drop-and-report", "remap-or-drop"):
                if entry["faces"] or kind == "rigid_stop":
                    kept_supports.append(entry)
            else:
                kept_supports.append(entry)
        if fixed_cells and policy == "remap" and not any(
            isinstance(entry, dict) and entry.get("kind") == "fixed" for entry in kept_supports
        ):
            kept_supports.append({
                "kind": "fixed",
                "faces": [child for cell in fixed_cells for child in cell_map[cell]],
            })
        physical["supports"] = kept_supports

    # 2. loads (collection loads including primary; skip SelfWeight entries without "faces")
    policy = resolved["loads"]
    if policy != "ignore" and physical.get("loads"):
        label = "load" if policy == "remap" else "Load"
        for entry in physical["loads"]:
            if isinstance(entry, dict) and "faces" in entry:
                entry["faces"] = migrate_face_list(entry["faces"], "loads", policy, label)

    # 3. additional_loads (legacy shape)
    policy = resolved["additional_loads"]
    if policy != "ignore" and physical.get("additional_loads"):
        label = "additional load" if policy == "remap" else "Additional load"
        for entry in physical["additional_loads"]:
            if isinstance(entry, dict) and "faces" in entry:
                entry["faces"] = migrate_face_list(entry["faces"], "additional_loads", policy, label)

    # 4. point_restraints
    policy = resolved["point_restraints"]
    if policy != "ignore" and "point_restraints" in physical and physical["point_restraints"] is not None:
        label = "point restraint" if policy == "remap" else "Point restraint"
        kept_restraints = []
        for entry in physical["point_restraints"]:
            if not isinstance(entry, dict):
                kept_restraints.append(entry)
                continue
            face_id = entry.get("face_id")
            if face_id is None:
                kept_restraints.append(entry)
                continue
            new_face, kept = migrate_single_face(face_id, "point_restraints", policy, label)
            if kept:
                entry["face_id"] = new_face
                kept_restraints.append(entry)
        physical["point_restraints"] = kept_restraints

    # 5. screw_mount
    screw_mount_dropped = False
    policy = resolved["screw_mount"]
    mount = physical.get("screw_mount")
    if policy != "ignore" and isinstance(mount, dict) and mount:
        label = "screw mount" if policy == "remap" else "Screw mount"
        dropped_before = len(dropped_events)
        if isinstance(mount.get("backing_faces"), list):
            mount["backing_faces"] = migrate_face_list(mount["backing_faces"], "screw_mount", policy, label)
        for screw in mount.get("screws") or []:
            if not isinstance(screw, dict):
                continue
            for role in _SCREW_ROLES:
                if role in screw and screw[role] is not None:
                    screw[role] = migrate_face_list(screw[role], "screw_mount", policy, label)
        screw_mount_dropped = len(dropped_events) > dropped_before

    # 6. resolved_screw_mount (derived mount record)
    policy = resolved["resolved_screw_mount"]
    resolved_mount = physical.get("resolved_screw_mount")
    if policy != "ignore" and isinstance(resolved_mount, dict) and resolved_mount:
        if screw_mount_dropped and policy in ("drop-and-report", "remap-or-drop"):
            physical["resolved_screw_mount"] = None

    # 7-10. offset_load fields across all loads and legacy additional_loads
    bore_policy = resolved["offset_load_bore_faces"]
    bore_model_policy = resolved["offset_load_bore_model_id"]
    shoulder_policy = resolved["offset_load_shoulder_seat_faces"]
    tail_policy = resolved["offset_load_tail_face"]
    for entry in _all_load_entries(physical):
        if not isinstance(entry, dict):
            continue
        offset = entry.get("offset_load")
        if not isinstance(offset, dict) or not offset:
            continue

        # 7. offset_load.bore_faces
        if bore_policy != "ignore" and offset.get("bore_faces"):
            if bore_policy == "remap" and strict_single:
                original = list(offset["bore_faces"])
                remapped_bores = [
                    mapped_single_required(face, "confirmed bore") for face in original
                ]
                record_remap("offset_load_bore_faces", "confirmed bore", original, remapped_bores)
                offset["bore_faces"] = remapped_bores
            else:
                label = "confirmed bore" if bore_policy == "remap" else "Offset-load bore"
                offset["bore_faces"] = migrate_face_list(
                    offset["bore_faces"], "offset_load_bore_faces", bore_policy, label
                )

        # 8. offset_load.bore_model_id
        if (
            bore_model_policy != "ignore"
            and source_model_id is not None
            and target_model_id is not None
            and offset.get("bore_model_id") == source_model_id
        ):
            offset["bore_model_id"] = target_model_id

        bearing = offset.get("bearing")
        if not isinstance(bearing, dict) or not bearing:
            continue

        # 9. offset_load.bearing.seat_faces
        if shoulder_policy != "ignore" and bearing.get("seat_faces"):
            label = "shaft shoulder" if shoulder_policy == "remap" else "Shaft shoulder"
            bearing["seat_faces"] = migrate_face_list(
                bearing["seat_faces"], "offset_load_shoulder_seat_faces", shoulder_policy, label
            )

        # 10. offset_load.bearing.tail.face
        tail = bearing.get("tail")
        if tail_policy != "ignore" and isinstance(tail, dict) and tail.get("face") is not None:
            label = "tail bearing" if tail_policy == "remap" else "Shaft-end contact"
            new_face, kept = migrate_single_face(
                tail["face"], "offset_load_tail_face", tail_policy, label
            )
            if kept:
                tail["face"] = new_face
            else:
                bearing["tail"] = None

    # 11. mesh.face_refinement
    mesh = physical.get("mesh")
    policy = resolved["mesh_face_refinement"]
    if policy != "ignore" and isinstance(mesh, dict):
        refinement = mesh.get("face_refinement")
        if isinstance(refinement, dict) and refinement:
            label = "refinement" if policy == "remap" else "Mesh refinement"
            refinement["faces"] = migrate_face_list(
                refinement.get("faces") or [], "mesh_face_refinement", policy, label
            )
            if policy in ("drop-and-report", "remap-or-drop") and not refinement["faces"]:
                mesh["face_refinement"] = None

    # 12. mesh.instance_target_mm
    policy = resolved["mesh_instance_target_mm"]
    if policy != "ignore" and isinstance(mesh, dict) and mesh.get("instance_target_mm"):
        if instance_map:
            mesh["instance_target_mm"] = {
                str(mapped_instance(instance_id)): size
                for instance_id, size in mesh["instance_target_mm"].items()
            }

    # 13. layer_orientation (single-body print-bed face)
    policy = resolved["layer_orientation"]
    layer = physical.get("layer_orientation")
    if policy != "ignore" and isinstance(layer, dict) and layer.get("face") is not None:
        label = "print-bed" if policy == "remap" else "Print-bed face"
        new_face, kept = migrate_single_face(
            layer["face"], "layer_orientation", policy, label
        )
        if kept:
            layer["face"] = new_face
        else:
            physical["layer_orientation"] = None

    # 14. assembly_assignments (assembly print-bed faces + instance renumbering)
    policy = resolved["assembly_assignments"]
    if policy != "ignore" and isinstance(physical.get("assembly_assignments"), dict) and physical["assembly_assignments"]:
        label = "print-bed" if policy == "remap" else "Print-bed face"
        updated_assignments = {}
        for instance_id, assignment in physical["assembly_assignments"].items():
            if isinstance(assignment, dict):
                if assignment.get("print_bed_face") is not None:
                    new_face, kept = migrate_single_face(
                        assignment["print_bed_face"], "assembly_assignments", policy, label
                    )
                    assignment["print_bed_face"] = new_face if kept else None
                inst_layer = assignment.get("layer_orientation")
                if isinstance(inst_layer, dict) and inst_layer.get("face") is not None:
                    new_face, kept = migrate_single_face(
                        inst_layer["face"], "assembly_assignments", policy, label
                    )
                    if kept:
                        inst_layer["face"] = new_face
                    else:
                        assignment["layer_orientation"] = None
            target_key = str(mapped_instance(instance_id)) if instance_map else str(instance_id)
            updated_assignments[target_key] = assignment
        physical["assembly_assignments"] = updated_assignments

    def _migrate_connection_fasteners(updated_conn, policy_mode, *, allow_fasteners=True):
        fasteners = updated_conn.get("fasteners")
        if not isinstance(fasteners, list) or not fasteners:
            return
        if not allow_fasteners:
            updated_conn["fasteners"] = []
            return
        kept_fasteners = []
        for fastener in fasteners:
            if not isinstance(fastener, dict):
                continue
            item = copy.deepcopy(fastener)
            valid = True
            lost_faces = []
            for role_key in ("receiver_bore_faces", "clearance_bore_faces", "head_seat_faces"):
                raw_faces = item.get(role_key)
                if not raw_faces:
                    continue
                migrated_faces = migrate_face_list(
                    raw_faces, "connections", policy_mode, "Assembly fastener"
                )
                item[role_key] = migrated_faces
                if not migrated_faces and (
                    role_key != "head_seat_faces"
                    or item.get("receiver_role", "threaded_hole") == "threaded_hole"
                ):
                    valid = False
                    lost_faces.extend(raw_faces)
            if valid:
                kept_fasteners.append(item)
            else:
                record_drop("connections", f"Assembly fastener {item.get('id', '')}".strip(), lost_faces)
        updated_conn["fasteners"] = kept_fasteners

    # 15. connections
    old_to_new_pair_key: dict[str, list[str]] = {}
    dropped_pair_keys: set[str] = set()
    conn_policy = resolved["connections"]
    if conn_policy != "ignore" and "connections" in physical and physical["connections"] is not None:
        new_connections = []
        pair_imprints = pair_faces or {}
        for idx, conn in enumerate(physical["connections"]):
            if not isinstance(conn, dict):
                new_connections.append(conn)
                continue
            p_ref = conn.get("primaryFaceRef") or {}
            s_ref = conn.get("secondaryFaceRef") or {}
            p_face = p_ref.get("face_id")
            s_face = s_ref.get("face_id")
            old_canonical = pair_key(conn) if ("primaryFaceRef" in conn and "secondaryFaceRef" in conn) else None
            old_short = _short_pair_key(conn)

            if conn_policy == "remap":
                p_inst = mapped_instance(p_ref["instance_id"])
                s_inst = mapped_instance(s_ref["instance_id"])
                imprint = _lookup(pair_imprints, idx)
                p_faces = (
                    list(imprint["faces"])
                    if imprint and imprint.get("role") == "primary"
                    else mapped_required(p_face, "connection primary")
                )
                s_faces = (
                    list(imprint["faces"])
                    if imprint and imprint.get("role") == "secondary"
                    else mapped_required(s_face, "connection secondary")
                )
                record_remap("connections", "connection primary", [p_face], p_faces)
                record_remap("connections", "connection secondary", [s_face], s_faces)
                first_copy = True
                for pf in p_faces:
                    for sf in s_faces:
                        updated_conn = copy.deepcopy(conn)
                        updated_conn["primaryFaceRef"] = {"instance_id": p_inst, "face_id": pf}
                        updated_conn["secondaryFaceRef"] = {"instance_id": s_inst, "face_id": sf}
                        _migrate_connection_fasteners(updated_conn, "remap", allow_fasteners=first_copy)
                        first_copy = False
                        new_canonical = pair_key(updated_conn)
                        if old_canonical is not None:
                            old_to_new_pair_key.setdefault(old_canonical, []).append(new_canonical)
                        new_short = _short_pair_key(updated_conn)
                        if old_short is not None and new_short is not None:
                            old_to_new_pair_key.setdefault(old_short, []).append(new_short)
                        new_connections.append(updated_conn)
            elif conn_policy == "remap-or-drop":
                imprint = _lookup(pair_imprints, idx)
                p_lost = p_face is not None and int(p_face) in changed
                s_lost = s_face is not None and int(s_face) in changed
                p_faces = (
                    list(imprint["faces"])
                    if (not p_lost and imprint and imprint.get("role") == "primary")
                    else (
                        None
                        if p_lost
                        else (_lookup_faces(face_map, p_face) if face_map is not None else [p_face])
                    )
                )
                s_faces = (
                    list(imprint["faces"])
                    if (not s_lost and imprint and imprint.get("role") == "secondary")
                    else (
                        None
                        if s_lost
                        else (_lookup_faces(face_map, s_face) if face_map is not None else [s_face])
                    )
                )
                if not p_faces or not s_faces:
                    lost_faces = []
                    if not p_faces and p_face is not None:
                        lost_faces.append(p_face)
                    if not s_faces and s_face is not None:
                        lost_faces.append(s_face)
                    record_drop("connections", "Connection pair", lost_faces)
                    if old_canonical is not None:
                        dropped_pair_keys.add(old_canonical)
                    if old_short is not None:
                        dropped_pair_keys.add(old_short)
                else:
                    p_inst = mapped_instance(p_ref["instance_id"])
                    s_inst = mapped_instance(s_ref["instance_id"])
                    record_remap("connections", "Connection pair", [p_face], p_faces)
                    record_remap("connections", "Connection pair", [s_face], s_faces)
                    first_copy = True
                    for pf in p_faces:
                        for sf in s_faces:
                            updated_conn = copy.deepcopy(conn)
                            updated_conn["primaryFaceRef"] = {"instance_id": p_inst, "face_id": pf}
                            updated_conn["secondaryFaceRef"] = {"instance_id": s_inst, "face_id": sf}
                            _migrate_connection_fasteners(
                                updated_conn, "remap-or-drop", allow_fasteners=first_copy
                            )
                            first_copy = False
                            new_canonical = pair_key(updated_conn)
                            if old_canonical is not None:
                                old_to_new_pair_key.setdefault(old_canonical, []).append(new_canonical)
                            new_short = _short_pair_key(updated_conn)
                            if old_short is not None and new_short is not None:
                                old_to_new_pair_key.setdefault(old_short, []).append(new_short)
                            new_connections.append(updated_conn)
            else:
                # drop-and-report
                hit = [f for f in (p_face, s_face) if f is not None and int(f) in changed]
                if hit:
                    record_drop("connections", "Connection pair", hit)
                    if old_canonical is not None:
                        dropped_pair_keys.add(old_canonical)
                    if old_short is not None:
                        dropped_pair_keys.add(old_short)
                else:
                    if p_face is not None:
                        mapped_p = _lookup_faces(face_map, p_face)
                        new_p = mapped_p[0] if mapped_p else p_face
                        record_remap("connections", "Connection pair", [p_face], [new_p])
                        p_ref["face_id"] = new_p
                    if s_face is not None:
                        mapped_s = _lookup_faces(face_map, s_face)
                        new_s = mapped_s[0] if mapped_s else s_face
                        record_remap("connections", "Connection pair", [s_face], [new_s])
                        s_ref["face_id"] = new_s
                    if instance_map:
                        if "instance_id" in p_ref:
                            p_ref["instance_id"] = mapped_instance(p_ref["instance_id"])
                        if "instance_id" in s_ref:
                            s_ref["instance_id"] = mapped_instance(s_ref["instance_id"])
                    _migrate_connection_fasteners(conn, "drop-and-report")
                    new_canonical = pair_key(conn) if ("primaryFaceRef" in conn and "secondaryFaceRef" in conn) else None
                    if old_canonical is not None and new_canonical is not None:
                        old_to_new_pair_key.setdefault(old_canonical, []).append(new_canonical)
                    new_short = _short_pair_key(conn)
                    if old_short is not None and new_short is not None:
                        old_to_new_pair_key.setdefault(old_short, []).append(new_short)
                    new_connections.append(conn)
        physical["connections"] = new_connections
    if isinstance(physical.get("steps"), list) and isinstance(physical.get("loads"), list) and physical["loads"]:
        from .structural_setup import expected_steps

        physical["steps"] = expected_steps(physical)

    # 16. connection_organization (inside physical and/or sibling draft organization)
    org_policy = resolved["connection_organization"]

    def _migrate_org(org_record):
        if org_policy == "ignore" or not isinstance(org_record, dict):
            return org_record
        for group in org_record.get("groups") or []:
            if not isinstance(group, dict):
                continue
            remapped_keys = []
            for key in group.get("pair_keys") or []:
                if key in dropped_pair_keys:
                    continue
                if key in old_to_new_pair_key:
                    remapped_keys.extend(old_to_new_pair_key[key])
                elif org_policy == "remap":
                    # Unconfigured candidate pairs in custom groups never enter
                    # the connection remap. Carry them onto the target geometry
                    # when both endpoints map cleanly instead of dropping them.
                    carried = _remap_candidate_pair_key(key, mapped_instance, face_map)
                    if carried:
                        remapped_keys.extend(carried)
                elif not _pair_key_hits_changed(key, changed):
                    # In drop/remap-or-drop flows, keep uninvolved keys only if
                    # they do not reference a changed face, remapping surviving
                    # face and instance IDs when revision renumbering occurs.
                    if face_map is not None or instance_map:
                        carried = _remap_candidate_pair_key(key, mapped_instance, face_map)
                        if carried:
                            remapped_keys.extend(carried)
                        elif "<->" not in str(key):
                            remapped_keys.append(key)
                    else:
                        remapped_keys.append(key)
            group["pair_keys"] = list(dict.fromkeys(remapped_keys))
        if isinstance(org_record.get("dismissed_pairs"), list):
            if clear_dismissed_pairs:
                org_record["dismissed_pairs"] = []
            else:
                remapped_dismissed = []
                for key in org_record["dismissed_pairs"]:
                    if key in dropped_pair_keys or _pair_key_hits_changed(key, changed):
                        continue
                    if key in old_to_new_pair_key:
                        remapped_dismissed.extend(old_to_new_pair_key[key])
                    elif org_policy == "remap":
                        carried = _remap_candidate_pair_key(key, mapped_instance, face_map)
                        if carried:
                            remapped_dismissed.extend(carried)
                    elif face_map is not None or instance_map:
                        carried = _remap_candidate_pair_key(key, mapped_instance, face_map)
                        if carried:
                            remapped_dismissed.extend(carried)
                        elif "<->" not in str(key):
                            remapped_dismissed.append(key)
                    else:
                        remapped_dismissed.append(key)
                org_record["dismissed_pairs"] = list(dict.fromkeys(remapped_dismissed))
        return org_record

    if isinstance(physical.get("connection_organization"), dict):
        _migrate_org(physical["connection_organization"])
    migrated_org = (
        _migrate_org(copy.deepcopy(connection_organization))
        if isinstance(connection_organization, dict)
        else connection_organization
    )

    # 17. part_orientation
    policy = resolved["part_orientation"]
    orientation = physical.get("part_orientation")
    if policy != "ignore" and isinstance(orientation, dict):
        dropped_primary = False
        for key in ("primary", "secondary"):
            reference = orientation.get(key)
            if not isinstance(reference, dict):
                continue
            face_id = reference.get("face_id")
            if face_id is not None:
                if policy == "remap":
                    if face_id == split_parent_face and reference.get("kind") == "face":
                        # Verified grid children share the original plane; keep the
                        # saved direction and rigid transform, updating the face ID.
                        new_face = mapped_required(face_id, "part orientation")[0]
                    else:
                        new_face = mapped_single_required(face_id, "part orientation")
                    record_remap("part_orientation", f"Part orientation ({key})", [face_id], [new_face])
                    reference["face_id"] = new_face
                elif policy == "remap-or-drop":
                    if int(face_id) in changed:
                        children = (
                            _lookup_faces(face_children, face_id)
                            if reference.get("kind") == "face"
                            else None
                        )
                        if children:
                            record_remap(
                                "part_orientation", f"Part orientation ({key})", [face_id], [children[0]]
                            )
                            reference["face_id"] = children[0]
                        else:
                            record_drop("part_orientation", f"Part orientation ({key})", [face_id])
                            orientation[key] = None
                            if key == "primary":
                                dropped_primary = True
                            continue
                    else:
                        children = _lookup_faces(face_map, face_id) if face_map is not None else [face_id]
                        if not children or (
                            strict_single and len(children) != 1 and reference.get("kind") != "face"
                        ):
                            record_drop("part_orientation", f"Part orientation ({key})", [face_id])
                            orientation[key] = None
                            if key == "primary":
                                dropped_primary = True
                            continue
                        record_remap(
                            "part_orientation", f"Part orientation ({key})", [face_id], [children[0]]
                        )
                        reference["face_id"] = children[0]
                else:
                    # drop-and-report
                    if int(face_id) not in changed:
                        children = _lookup_faces(face_map, face_id)
                        new_face = children[0] if children else face_id
                        record_remap(
                            "part_orientation", f"Part orientation ({key})", [face_id], [new_face]
                        )
                        reference["face_id"] = new_face
                    else:
                        # Cutting a planar face preserves the plane and rigid rotation;
                        # carry the orientation forward onto one of its verified coplanar children.
                        children = (
                            _lookup_faces(face_children, face_id)
                            if reference.get("kind") == "face"
                            else None
                        )
                        if children:
                            record_remap(
                                "part_orientation", f"Part orientation ({key})", [face_id], [children[0]]
                            )
                            reference["face_id"] = children[0]
                        else:
                            record_drop("part_orientation", f"Part orientation ({key})", [face_id])
                            orientation[key] = None
                            if key == "primary":
                                dropped_primary = True
                            continue

            edge_id = reference.get("edge_id")
            if edge_id is not None:
                if policy == "remap":
                    mapped_edge = _lookup(edge_map, edge_id)
                    if mapped_edge is None:
                        raise ValueError(
                            "Clear the part orientation before switching geometry, then reselect its edge."
                        )
                    reference["edge_id"] = mapped_edge
                elif edge_map is not None:
                    mapped_edge = _lookup(edge_map, edge_id)
                    if mapped_edge is not None:
                        reference["edge_id"] = mapped_edge
                    else:
                        record_drop_edge("part_orientation", f"Part orientation ({key})", edge_id)
                        orientation[key] = None
                        if key == "primary":
                            dropped_primary = True
        if dropped_primary:
            # A non-identity rotation without a primary reference fails PartOrientation
            # validation; drop the whole record cleanly when primary cannot be carried.
            physical["part_orientation"] = None

    impact = {
        "dropped": dropped_events,
        "remapped": remapped_events,
        "policies": resolved,
        **({"connection_organization": migrated_org} if connection_organization is not None else {}),
    }
    return physical, impact


def _pair_key_hits_changed(key: str, changed: set[int]) -> bool:
    """Return True if a canonical ('inst:face<->inst:face') or short ('f1:f2') pair key hits changed faces.

    Canonical keys carry an instance id and a face id on each side; only the
    face id (the part after ``:``) may match a changed face, so an instance id
    equal to a changed face number never counts as a hit.
    """
    if not changed or not isinstance(key, str):
        return False
    if "<->" in key:
        for side in key.split("<->"):
            parts = side.split(":")
            if len(parts) == 2 and parts[1].isdigit() and int(parts[1]) in changed:
                return True
        return False
    parts = key.split(":")
    if len(parts) == 2 and all(part.isdigit() for part in parts):
        return int(parts[0]) in changed or int(parts[1]) in changed
    return False


def _remap_candidate_pair_key(key, mapped_instance, face_map):
    """Carry an unconfigured candidate-pair key onto the target geometry.

    Custom groups and dismissed lists hold candidate pairs that never became a
    configured connection, so they have no entry in the connection remap.
    When both endpoints of a canonical ``i1:f1<->i2:f2`` key map cleanly —
    1-to-1 or the cross-product of split faces — return the remapped canonical
    keys; otherwise return None so the caller drops the stale key.
    """
    if not isinstance(key, str) or "<->" not in key:
        return None
    sides = key.split("<->")
    if len(sides) != 2:
        return None
    endpoints = []
    for side in sides:
        parts = side.split(":")
        if len(parts) != 2 or not all(part.isdigit() for part in parts):
            return None
        endpoints.append((int(parts[0]), int(parts[1])))
    mapped = []
    for instance, face in endpoints:
        faces = _lookup_faces(face_map, face) if face_map is not None else [face]
        if not faces:
            return None
        mapped.append((mapped_instance(instance), faces))
    (primary_instance, primary_faces), (secondary_instance, secondary_faces) = mapped
    return [
        canonical_pair_key({
            "primaryFaceRef": {"instance_id": primary_instance, "face_id": primary_face},
            "secondaryFaceRef": {"instance_id": secondary_instance, "face_id": secondary_face},
        })
        for primary_face in primary_faces
        for secondary_face in secondary_faces
    ]
