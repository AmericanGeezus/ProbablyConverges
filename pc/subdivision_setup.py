"""Carry setup selections to the verified faces of a subdivided STEP."""

import copy

from .face_reference_migration import SUBDIVISION_POLICIES, migrate_face_references


def patch_preview(model, cells):
    owners = {face for faces in cells.values() for face in faces}
    remap = {}
    points, triangles, face_ids = [], [], []
    for face, triangle in zip(model["face_ids"], model["triangles"], strict=True):
        if face not in owners:
            continue
        for node in triangle:
            if node not in remap:
                remap[node] = len(points)
                points.append(model["points"][node])
        triangles.append([remap[node] for node in triangle])
        face_ids.append(face)
    return {"points": points, "triangles": triangles, "face_ids": face_ids}


def remap_setup(physical, mapping, source_model_id, target_model_id, fixed_cells=()):
    migrated, _ = migrate_face_references(
        physical,
        face_map=mapping["faces"],
        edge_map=mapping.get("edges"),
        instance_map=mapping.get("instances"),
        source_model_id=source_model_id,
        target_model_id=target_model_id,
        policies=SUBDIVISION_POLICIES,
        strict_single=True,
        split_parent_face=mapping.get("face"),
        fixed_cells=fixed_cells,
        cell_map=mapping.get("cells"),
    )
    return migrated


def restore_setup(physical, mapping, source_model_id, target_model_id, discard_partial_fixed):
    """Collapse a grid only when each retained face assignment covers its parent."""
    physical = copy.deepcopy(physical)
    parent = mapping["face"]
    children = set(mapping["faces"][str(parent)])
    all_loads = [*(physical.get("loads") or []), *(physical.get("additional_loads") or [])]
    bearings = [
        (entry.get("offset_load") or {}).get("bearing") or {}
        for entry in all_loads
        if isinstance(entry, dict)
    ]
    refinement = (physical.get("mesh") or {}).get("face_refinement") or {}
    mount = physical.get("screw_mount")
    mount_entries = []
    if isinstance(mount, dict):
        if isinstance(mount.get("backing_faces"), list):
            mount_entries.append({"kind": "screw mount", "faces": mount["backing_faces"]})
        for screw in mount.get("screws") or []:
            if isinstance(screw, dict):
                for key in ("bore_faces", "seat_faces"):
                    if isinstance(screw.get(key), list):
                        mount_entries.append({"kind": "screw mount", "faces": screw[key]})
    roles = [
        *(physical.get("supports") or []),
        *(entry for entry in all_loads if isinstance(entry, dict) and "faces" in entry),
        *({"kind": "shaft shoulder", "faces": bearing.get("seat_faces", [])} for bearing in bearings),
        {"kind": "mesh refinement", "faces": refinement.get("faces", [])},
        *mount_entries,
    ]
    for entry in roles:
        selected = children.intersection(entry["faces"])
        if selected and selected != children:
            if entry["kind"] == "fixed" and discard_partial_fixed:
                entry["faces"] = [face for face in entry["faces"] if face not in children]
            else:
                raise ValueError(
                    f"Clear the partial {entry['kind']} on original face {parent} before restoring it."
                )
    # These references need a particular surface footprint even if their face is planar.
    if any((bearing.get("tail") or {}).get("face") in children for bearing in bearings):
        raise ValueError(
            f"Clear the tail-bearing selection before restoring original face {parent}."
        )
    reverse = {
        "face": parent,
        "cells": {},
        "faces": {
            str(child): [int(face)] for face, ids in mapping["faces"].items() for child in ids
        },
        "edges": {str(edge): int(old) for old, edge in mapping["edges"].items()},
    }
    return remap_setup(physical, reverse, source_model_id, target_model_id)
