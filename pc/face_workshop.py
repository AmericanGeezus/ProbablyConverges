"""Split CAD solid faces along planes without changing solid volumes.

Supports single-solid parts and multi-solid assemblies (editing a distinct body
once and replicating the ordered cut stack rigidly across every verified
instance of that body), as well as legacy single-cut specs and ordered top-down
operation stacks.
"""

import json
import math
import sys
import tempfile
from pathlib import Path

import gmsh
import numpy as np

from .assembly_correspondence import (
    CorrespondenceError,
    compute_instance_placements,
    extract_body_descriptors,
    part_base_name,
    read_assembly_identities,
    resolve_instance_group,
    transform_operation,
)
from .face_subdivision import boundary_faces, correspondence, signatures, straight_edges
from .geometry import opened, preview
from .storage import write_json


class OperationError(ValueError):
    """Failure attributed to a specific operation in the workshop stack."""

    def __init__(self, operation_id, message):
        super().__init__(message)
        self.operation_id = operation_id


def _basis(normal):
    from .frames import plane_xy_frame

    u, v, _ = plane_xy_frame(normal, error="A section plane needs a nonzero normal.")
    return u.tolist(), v.tolist()


def plane_sheet(origin, normal, size):
    occ = gmsh.model.occ
    u, v = _basis(normal)
    points = []
    for a, b in [(-1, -1), (1, -1), (1, 1), (-1, 1)]:
        point = [origin[i] + size * (a * u[i] + b * v[i]) for i in range(3)]
        points.append(occ.addPoint(*point))
    lines = [occ.addLine(points[i], points[(i + 1) % 4]) for i in range(4)]
    return occ.addPlaneSurface([occ.addCurveLoop(lines)])


def _solid_boundary(solid):
    return sorted(
        {(dim, tag) for dim, tag in gmsh.model.getBoundary([solid], oriented=False) if dim == 2}
    )


def _assembly_boundaries():
    volumes = sorted(gmsh.model.getEntities(3))
    if not volumes:
        raise ValueError("The STEP file contains no solid bodies.")
    face_to_vol = {}
    vol_faces = {}
    for vol in volumes:
        boundary = _solid_boundary(vol)
        vol_faces[vol[1]] = [tag for _, tag in boundary]
        for _, tag in boundary:
            if tag in face_to_vol:
                raise ValueError("Assembly solids share a CAD face; export separate solid bodies.")
            face_to_vol[tag] = vol[1]
    all_faces = [(2, tag) for tag in sorted(face_to_vol)]
    if {tag for _, tag in gmsh.model.getEntities(2)} != set(face_to_vol):
        raise ValueError("The model contains surfaces outside its solid boundaries.")
    return volumes, vol_faces, face_to_vol, all_faces


def _volume_straight_edges(vol_faces):
    """Per-volume straight-line edge signatures so touching bodies never collide."""
    occ = gmsh.model.occ
    per_vol = {}
    for vol_tag, face_tags in vol_faces.items():
        curves = gmsh.model.getBoundary([(2, f) for f in face_tags], combined=False, oriented=False)
        edge_tags = sorted({tag for dim, tag in curves if dim == 1 and gmsh.model.getType(1, tag) == "Line"})
        per_vol[vol_tag] = {
            tag: ("Line", occ.getMass(1, tag), occ.getCenterOfMass(1, tag))
            for tag in edge_tags
        }
    return per_vol


def _face_plane_descriptors(boundary):
    """Record geometric descriptors for original planar faces so split children can be matched."""
    occ = gmsh.model.occ
    planes = {}
    for _, tag in boundary:
        if gmsh.model.getType(2, tag) != "Plane":
            continue
        com = occ.getCenterOfMass(2, tag)
        bbox = occ.getBoundingBox(2, tag)
        try:
            _, uv = gmsh.model.getClosestPoint(2, tag, com)
            normal = gmsh.model.getNormal(tag, uv)
            nlen = math.sqrt(sum(v * v for v in normal))
            if nlen > 0:
                normal = [v / nlen for v in normal]
                planes[tag] = (com, normal, bbox)
        except Exception:
            continue
    return planes


def _match_plane_children(changed, orig_planes, child_tags):
    """Map changed planar parent tags to their coplanar child face tags."""
    occ = gmsh.model.occ
    result = {}
    child_planes = {}
    for tag in child_tags:
        if gmsh.model.getType(2, tag) != "Plane":
            continue
        com = occ.getCenterOfMass(2, tag)
        try:
            _, uv = gmsh.model.getClosestPoint(2, tag, com)
            normal = gmsh.model.getNormal(tag, uv)
            nlen = math.sqrt(sum(v * v for v in normal))
            if nlen > 0:
                child_planes[tag] = (com, [v / nlen for v in normal])
        except Exception:
            continue

    for old_tag in sorted(changed):
        if old_tag not in orig_planes:
            continue
        orig_com, orig_n, bbox = orig_planes[old_tag]
        pad = max(1e-2, 1e-3 * math.sqrt(sum((bbox[i + 3] - bbox[i]) ** 2 for i in range(3))))
        matched = []
        for ctag, (c_com, c_n) in child_planes.items():
            align = abs(sum(orig_n[i] * c_n[i] for i in range(3)))
            if align < 1.0 - 1e-3:
                continue
            plane_dist = abs(sum((c_com[i] - orig_com[i]) * orig_n[i] for i in range(3)))
            if plane_dist > pad:
                continue
            if all(bbox[i] - pad <= c_com[i] <= bbox[i + 3] + pad for i in range(3)):
                matched.append(ctag)
        if matched:
            result[old_tag] = sorted(matched)
    return result


def _match_target_point(point, boundary, diag):
    """Find the current boundary face tag containing or closest to a 3D point."""
    occ = gmsh.model.occ
    tol = max(diag * 0.015, 0.5)
    best_tag = None
    best_dist = float("inf")
    for _, tag in boundary:
        bbox = occ.getBoundingBox(2, tag)
        if any(point[i] < bbox[i] - tol or point[i] > bbox[i + 3] + tol for i in range(3)):
            continue
        try:
            closest, _ = gmsh.model.getClosestPoint(2, tag, point)
        except Exception:
            continue
        dist = math.dist(point, closest)
        if dist < best_dist:
            best_dist = dist
            best_tag = tag
    if best_tag is None or best_dist > tol:
        return None
    return best_tag


def _imprint_selected_faces(solid, selected, planes, size, operation_id=None):
    """Split only the selected boundary faces of ``solid`` where section planes cross them.

    Safe inside multi-solid assemblies: untouched solids are never passed to
    ``occ.fragment`` and their boundary faces are never pruned.
    Returns the updated ``(3, vol_tag)`` entity for ``solid``.
    """
    occ = gmsh.model.occ
    copies = occ.copy([(2, tag) for tag in selected])
    sheets = [(2, plane_sheet(plane["origin"], plane["normal"], size)) for plane in planes]
    pieces, history = occ.fragment(copies, sheets)
    occ.synchronize()
    tools = set()
    for mapped in history[: len(copies)]:
        faces = [item for item in mapped if item[0] == 2]
        if len(faces) > 1:
            tools.update(faces)
    junk = [item for item in pieces if item not in tools]
    if junk:
        occ.remove(junk, recursive=True)
        occ.synchronize()
    if not tools:
        msg = "The section planes do not divide the selected faces."
        raise OperationError(operation_id, msg) if operation_id is not None else ValueError(msg)
    _, frag_history = occ.fragment([solid], sorted(tools))
    occ.synchronize()
    new_vols = [item for item in frag_history[0] if item[0] == 3]
    if len(new_vols) != 1:
        msg = "Sectioning the selected faces did not preserve one solid."
        raise OperationError(operation_id, msg) if operation_id is not None else ValueError(msg)
    kept = {tag for _, tag in gmsh.model.getBoundary(occ.getEntities(3), oriented=False)}
    stray = [(2, tag) for _, tag in occ.getEntities(2) if tag not in kept]
    if stray:
        occ.remove(stray, recursive=True)
        occ.synchronize()
    return new_vols[0]


def _volume_bounds(volumes):
    occ = gmsh.model.occ
    return {tag: occ.getBoundingBox(dim, tag) for dim, tag in volumes}


# OCC integrates volume and surface properties over trimmed CAD surfaces.
# Splitting or serializing the same boundary can change those integrals.
_VOLUME_RTOL = 5e-5
_CENTER_TOL_MM = 1e-3


def _match_volumes(src_sigs, src_bounds, tgt_sigs, tgt_bounds):
    """Map volumes uniquely by (mass, COM), disambiguating ties via bounding box."""
    matched = correspondence(src_sigs, tgt_sigs)
    # A unique mass and centroid identify most bodies. OCC bounding boxes can
    # change on STEP export when the serializer rewrites spline control points.
    for tag, other in correspondence(
        src_sigs, tgt_sigs, relative_tolerance=_VOLUME_RTOL, center_tolerance=_CENTER_TOL_MM
    ).items():
        matched.setdefault(tag, other)
    if len(set(matched.values())) != len(matched):
        return {}
    used_tgt = set(matched.values())
    for src_tag, (kind, mass, com) in src_sigs.items():
        if src_tag in matched:
            continue
        tol_m = max(abs(mass) * _VOLUME_RTOL, 1e-7)
        sb = src_bounds[src_tag]
        cands = []
        for tgt_tag, (tkind, tmass, tcom) in tgt_sigs.items():
            if tgt_tag in used_tgt or tkind != kind:
                continue
            if abs(mass - tmass) > tol_m or math.dist(com, tcom) > _CENTER_TOL_MM:
                continue
            tb = tgt_bounds[tgt_tag]
            if all(abs(sb[i] - tb[i]) <= 1e-4 for i in range(6)):
                cands.append(tgt_tag)
        if len(cands) == 1:
            matched[src_tag] = cands[0]
            used_tgt.add(cands[0])
    return matched


def _section_whole_solid(solid, planes, size, operation_id=None):
    """Section one solid along ``planes`` and rebuild its outer shell as one solid.

    Safe inside multi-solid assemblies: only ``solid`` is fragmented, and faces
    belonging to other solids in the model are never removed.
    Returns the rebuilt ``(3, vol_tag)`` entity for ``solid``.
    """
    occ = gmsh.model.occ
    sheets = [(2, plane_sheet(plane["origin"], plane["normal"], size)) for plane in planes]
    pieces, _ = occ.fragment([solid], sheets)
    occ.synchronize()
    volumes = [item for item in pieces if item[0] == 3]
    leftovers = [item for item in pieces if item[0] != 3]
    if leftovers:
        occ.remove(leftovers, recursive=True)
        occ.synchronize()
    if len(volumes) < 2:
        msg = "The section planes do not divide the solid."
        raise OperationError(operation_id, msg) if operation_id is not None else ValueError(msg)
    volume_set = set(volumes)
    other_volumes = [entry for entry in occ.getEntities(3) if entry not in volume_set]
    other_faces = (
        {tag for _, tag in gmsh.model.getBoundary(other_volumes, oriented=False)}
        if other_volumes
        else set()
    )
    # The cut creates shared internal interface faces between sub-volumes of
    # this solid. Remove them, then rebuild one solid from the outer shell.
    boundary_by_volume = [
        set(gmsh.model.getBoundary([entry], oriented=False)) for entry in volumes
    ]
    signature = lambda tag: (
        gmsh.model.getType(2, tag),
        round(occ.getMass(2, tag), 6),
        tuple(round(value, 5) for value in occ.getCenterOfMass(2, tag)),
    )
    other = {}
    for entry in boundary_by_volume:
        for _, tag in entry:
            other[signature(tag)] = other.get(signature(tag), 0) + 1
    interface = {
        tag for entry in boundary_by_volume for _, tag in entry
        if other[signature(tag)] > 1
    }
    shell = {tag for _, tag in set().union(*boundary_by_volume)} - interface
    occ.remove(volumes, recursive=False)
    if interface:
        occ.remove([(2, tag) for tag in interface], recursive=True)
    protected = shell | other_faces
    extra = [(2, tag) for _, tag in occ.getEntities(2) if tag not in protected]
    if extra:
        occ.remove(extra, recursive=True)
    occ.synchronize()
    if not shell:
        msg = "The sectioned shell is empty."
        raise OperationError(operation_id, msg) if operation_id is not None else ValueError(msg)
    new_vol_tag = occ.addVolume([occ.addSurfaceLoop(sorted(shell))])
    occ.synchronize()
    kept = {tag for _, tag in gmsh.model.getBoundary(occ.getEntities(3), oriented=False)}
    stray = [(2, tag) for _, tag in occ.getEntities(2) if tag not in kept]
    if stray:
        occ.remove(stray, recursive=True)
        occ.synchronize()
    return (3, new_vol_tag)


def _apply_operations_to_solid(solid, operations):
    """Apply an ordered list of cut operations to one OCC solid and return the final solid."""
    occ = gmsh.model.occ
    bounds = occ.getBoundingBox(*solid)
    diag = max(1.0, math.sqrt(sum((bounds[i + 3] - bounds[i]) ** 2 for i in range(3))))
    size = 2.0 * diag
    boundary = _solid_boundary(solid)
    all_planes = []

    for op in operations:
        op_id = op.get("id")
        planes = op.get("planes") or []
        if not planes:
            raise OperationError(op_id, "This operation has no cut planes.")
        all_planes.extend(planes)
        targets = op.get("targets") or []
        explicit_faces = op.get("faces") or []
        boundary_tags = [tag for _, tag in boundary]
        if targets:
            matched = []
            for entry in targets:
                point = entry.get("point")
                if point is None or len(point) != 3:
                    raise OperationError(op_id, "A target face reference is missing its 3D point.")
                hit = _match_target_point(point, boundary, diag)
                if hit is None:
                    raise OperationError(
                        op_id,
                        "A targeted split face does not exist at this step in the stack.",
                    )
                matched.append(hit)
            selected = sorted(set(matched))
            solid = _imprint_selected_faces(solid, selected, planes, size, operation_id=op_id)
        elif explicit_faces:
            selected = sorted(set(int(face) for face in explicit_faces))
            if any(face not in boundary_tags for face in selected):
                raise OperationError(op_id, "Every section face must belong to the solid boundary.")
            solid = _imprint_selected_faces(solid, selected, planes, size, operation_id=op_id)
        else:
            solid = _section_whole_solid(solid, planes, size, operation_id=op_id)
        boundary = _solid_boundary(solid)

    return solid, boundary, all_planes


def _build_assembly_stack(
    source,
    target,
    edits,
    previous_step=None,
    *,
    source_instances=None,
):
    """Evaluate each distinct body's stack on its instances, then export one revision."""
    source = Path(source)
    target = Path(target)

    with opened(source, allow_assembly=True):
        volumes, orig_vol_faces, _, orig_all_faces = _assembly_boundaries()
        identities = read_assembly_identities(source, volumes, source_instances=source_instances)
        descriptors = extract_body_descriptors(volumes)
        orig_vol_sigs = signatures(volumes)
        orig_face_sigs = signatures(orig_all_faces)
        orig_face_planes = _face_plane_descriptors(orig_all_faces)
        orig_vol_edges = _volume_straight_edges(orig_vol_faces)

        # Authoritatively resolve the full distinct-body group and verify rigid placements BEFORE mutating OCC.
        current_vol = {tag: tag for _, tag in volumes}
        edited_volumes = set()
        groups = []
        all_planes = []
        for edit in edits:
            ref_id = edit["assembly_target"]["reference_instance_id"]
            operations = edit["operations"]
            instance_ids = resolve_instance_group(identities, ref_id)
            if edited_volumes.intersection(instance_ids):
                raise ValueError(f"Body #{ref_id} belongs to a group already in this workshop.")
            if not operations:
                raise ValueError(f"Body #{ref_id} has no cut operations.")
            edited_volumes.update(instance_ids)
            placements = compute_instance_placements(
                ref_id, instance_ids, descriptors, identities, operations=operations,
            )
            groups.append((ref_id, instance_ids, placements, operations))

        for ref_id, instance_ids, placements, operations in groups:
            for iid in instance_ids:
                placement = placements[iid]
                transformed_ops = [
                    transform_operation(op, placement["R"], placement["t"], placement["face_map"])
                    for op in operations
                ]
                new_solid, _, applied_planes = _apply_operations_to_solid(
                    (3, current_vol[iid]), transformed_ops,
                )
                current_vol[iid] = new_solid[1]
                if iid == ref_id:
                    all_planes.extend(applied_planes)

        # Verify every solid volume, placement (COM), and per-volume face integrity.
        imp_volumes, imp_vol_faces, _, imp_all_faces = _assembly_boundaries()
        if len(imp_volumes) != len(volumes):
            raise ValueError("Sectioning changed the number of solid bodies in the assembly.")
        imp_vol_sigs = signatures(imp_volumes)
        imp_vol_bounds = _volume_bounds(imp_volumes)
        imp_face_sigs = signatures(imp_all_faces)

        orig_to_imp_matches: dict[int, int] = {}
        orig_changed_by_vol: dict[int, set[int]] = {}
        orig_children_by_vol: dict[int, set[int]] = {}
        plane_children_imprinted: dict[int, list[int]] = {}

        for orig_v, cur_v in current_vol.items():
            if cur_v not in imp_vol_sigs:
                raise ValueError(f"Solid body #{orig_v} was lost during sectioning.")
            if not math.isclose(imp_vol_sigs[cur_v][1], orig_vol_sigs[orig_v][1], rel_tol=_VOLUME_RTOL):
                raise ValueError(
                    f"Sectioning changed the solid volume of Body #{orig_v} ({identities[orig_v]['name']})."
                )
            if math.dist(imp_vol_sigs[cur_v][2], orig_vol_sigs[orig_v][2]) > _CENTER_TOL_MM:
                raise ValueError(
                    f"Sectioning shifted the placement of Body #{orig_v} ({identities[orig_v]['name']})."
                )
            old_vol_face_sigs = {f: orig_face_sigs[f] for f in orig_vol_faces[orig_v]}
            new_vol_face_sigs = {f: imp_face_sigs[f] for f in imp_vol_faces[cur_v]}
            matched = correspondence(old_vol_face_sigs, new_vol_face_sigs)
            changed_on_vol = set(old_vol_face_sigs) - set(matched)
            child_on_vol = set(new_vol_face_sigs) - set(matched.values())

            if orig_v not in edited_volumes:
                if changed_on_vol or child_on_vol:
                    raise ValueError(
                        f"Untouched Body #{orig_v} ({identities[orig_v]['name']}) changed unexpectedly."
                    )
            else:
                if not changed_on_vol:
                    raise ValueError(
                        f"The section planes do not divide Body #{orig_v} ({identities[orig_v]['name']})."
                    )
                original_area = sum(old_vol_face_sigs[f][1] for f in changed_on_vol)
                child_area = sum(new_vol_face_sigs[f][1] for f in child_on_vol)
                if not math.isclose(original_area, child_area, rel_tol=5e-5):
                    raise ValueError(
                        f"The sectioned face area on Body #{orig_v} ({identities[orig_v]['name']}) "
                        "does not match the original."
                    )
                plane_children_imprinted.update(
                    _match_plane_children(changed_on_vol, orig_face_planes, child_on_vol)
                )

            orig_to_imp_matches.update(matched)
            orig_changed_by_vol[orig_v] = changed_on_vol
            orig_children_by_vol[orig_v] = child_on_vol

        # Confirm consistent replication counts across all copies of the edited distinct body.
        for ref_id, instance_ids, _, _ in groups:
            ref_changed_n = len(orig_changed_by_vol[ref_id])
            ref_child_n = len(orig_children_by_vol[ref_id])
            for iid in instance_ids:
                if (
                    len(orig_changed_by_vol[iid]) != ref_changed_n
                    or len(orig_children_by_vol[iid]) != ref_child_n
                ):
                    raise CorrespondenceError(
                        f"Replicated cuts on Body #{iid} ({identities[iid]['name']}) did not match "
                        f"Body #{ref_id} ({identities[ref_id]['name']}).",
                        body_id=iid,
                        body_name=identities[iid]["name"],
                    )

        all_orig_changed = set().union(*(orig_changed_by_vol[v] for v in orig_changed_by_vol))
        gmsh.write(str(target))

    # Optional previous revision (for clean draft migration on re-edit).
    prev_vol_sigs = None
    prev_vol_bounds = None
    prev_vol_faces = None
    prev_face_sigs = None
    prev_face_planes = None
    prev_vol_edges = None
    if previous_step is not None and Path(previous_step).is_file():
        with opened(previous_step, allow_assembly=True):
            prev_vols, prev_vol_faces, _, prev_all_faces = _assembly_boundaries()
            prev_vol_sigs = signatures(prev_vols)
            prev_vol_bounds = _volume_bounds(prev_vols)
            prev_face_sigs = signatures(prev_all_faces)
            prev_face_planes = _face_plane_descriptors(prev_all_faces)
            prev_vol_edges = _volume_straight_edges(prev_vol_faces)

    # Re-import exported STEP and verify full per-volume round-trip correspondence.
    with opened(target, allow_assembly=True):
        exp_volumes, exp_vol_faces, _, exp_all_faces = _assembly_boundaries()
        exp_vol_sigs = signatures(exp_volumes)
        exp_vol_bounds = _volume_bounds(exp_volumes)
        exp_face_sigs = signatures(exp_all_faces)
        exp_vol_edges = _volume_straight_edges(exp_vol_faces)

        reimported_vols = _match_volumes(imp_vol_sigs, imp_vol_bounds, exp_vol_sigs, exp_vol_bounds)
        if len(reimported_vols) != len(imp_vol_sigs) or set(reimported_vols.values()) != set(exp_vol_sigs):
            raise ValueError("The exported STEP did not preserve all assembly solid bodies.")

        reimported_faces = {}
        for imp_v, exp_v in reimported_vols.items():
            if not math.isclose(exp_vol_sigs[exp_v][1], imp_vol_sigs[imp_v][1], rel_tol=_VOLUME_RTOL):
                raise ValueError("The exported STEP altered an assembly solid volume.")
            source_faces = {f: imp_face_sigs[f] for f in imp_vol_faces[imp_v]}
            target_faces = {f: exp_face_sigs[f] for f in exp_vol_faces[exp_v]}
            matched = correspondence(source_faces, target_faces)
            if len(matched) < len(source_faces):
                remaining = set(target_faces) - set(matched.values())
                matched.update(correspondence(
                    {f: sig for f, sig in source_faces.items() if f not in matched},
                    {f: target_faces[f] for f in remaining},
                    relative_tolerance=1e-4,
                    center_tolerance=_CENTER_TOL_MM,
                ))
            if (len(matched) != len(imp_vol_faces[imp_v])
                    or len(matched) != len(exp_vol_faces[exp_v])
                    or set(matched.values()) != set(exp_vol_faces[exp_v])):
                raise ValueError(f"The exported STEP did not preserve all faces on solid #{exp_v}.")
            reimported_faces.update(matched)

        parent_to_exp_vol = {
            orig_v: reimported_vols[cur_v] for orig_v, cur_v in current_vol.items()
        }
        parent_split = sorted(
            set(exp_face_sigs) - {reimported_faces[tag] for tag in orig_to_imp_matches.values()}
        )

        if prev_vol_sigs is not None:
            prev_to_exp_vol = _match_volumes(prev_vol_sigs, prev_vol_bounds, exp_vol_sigs, exp_vol_bounds)
            if len(prev_to_exp_vol) != len(prev_vol_sigs):
                raise ValueError("Could not match assembly solid bodies from the previous revision.")
            remap_instances = {str(pv): ev for pv, ev in prev_to_exp_vol.items()}
            prev_matches = {}
            remap_children = {}
            remap_edges = {}
            for pv, ev in prev_to_exp_vol.items():
                p_fs = {f: prev_face_sigs[f] for f in prev_vol_faces[pv]}
                e_fs = {f: exp_face_sigs[f] for f in exp_vol_faces[ev]}
                matched_v = correspondence(p_fs, e_fs)
                prev_matches.update(matched_v)
                changed_v = set(p_fs) - set(matched_v)
                unmatched_new_v = set(e_fs) - set(matched_v.values())
                if changed_v and unmatched_new_v:
                    remap_children.update(_match_plane_children(changed_v, prev_face_planes, unmatched_new_v))
                edge_m = correspondence(prev_vol_edges[pv], exp_vol_edges[ev])
                remap_edges.update({str(k): v for k, v in edge_m.items()})
            remap_changed = sorted(set(prev_face_sigs) - set(prev_matches))
            remap_faces = {tag: [new] for tag, new in prev_matches.items()}
        else:
            remap_instances = {str(orig_v): exp_v for orig_v, exp_v in parent_to_exp_vol.items()}
            remap_changed = sorted(all_orig_changed)
            remap_faces = {tag: [reimported_faces[new]] for tag, new in orig_to_imp_matches.items()}
            remap_children = {
                tag: sorted(reimported_faces[child] for child in children if child in reimported_faces)
                for tag, children in plane_children_imprinted.items()
            }
            remap_edges = {}
            for orig_v, exp_v in parent_to_exp_vol.items():
                edge_m = correspondence(orig_vol_edges[orig_v], exp_vol_edges[exp_v])
                remap_edges.update({str(k): v for k, v in edge_m.items()})

    info = preview(target)
    if set(info["face_ids"]) != set(exp_face_sigs):
        raise ValueError("A section face has no preview triangles.")

    # Restore original human part names and STEP product definitions lost by OCC STEP export.
    exp_to_orig_vol = {exp_v: orig_v for orig_v, exp_v in parent_to_exp_vol.items()}
    if info.get("assembly") and info["assembly"].get("instances"):
        for inst in info["assembly"]["instances"]:
            orig_v = exp_to_orig_vol.get(inst["id"])
            if orig_v is None or orig_v not in identities:
                continue
            inst["name"] = identities[orig_v]["name"]
            if identities[orig_v].get("step_product_definition") is not None:
                inst["step_product_definition"] = identities[orig_v]["step_product_definition"]

    affected_bodies = [{
        "name": part_base_name(identities[ref_id]["name"]),
        "reference_instance_id": parent_to_exp_vol[ref_id],
        "source_reference_instance_id": ref_id,
        "instance_ids": sorted(parent_to_exp_vol[i] for i in instance_ids),
        "source_instance_ids": list(instance_ids),
        "instance_count": len(instance_ids),
        "changed_face_count": sum(len(orig_changed_by_vol[i]) for i in instance_ids),
        "split_face_count": sum(len(orig_children_by_vol[i]) for i in instance_ids),
    } for ref_id, instance_ids, _, _ in groups]
    stacks = {"body_edits": edits}
    if len(groups) == 1:
        ref_id, instance_ids, _, operations = groups[0]
        stacks.update(operations=operations, assembly_target={
            "reference_instance_id": ref_id, "instance_ids": instance_ids,
            "part_name": affected_bodies[0]["name"],
            "step_product_definition": identities[ref_id].get("step_product_definition"),
        })

    return info, {
        **stacks,
        "affected_bodies": affected_bodies,
        "planes": all_planes,
        "changed_faces": remap_changed,
        "parent_changed_count": len(all_orig_changed),
        "split_faces": parent_split,
        "faces": remap_faces,
        "face_children": remap_children,
        "instances": remap_instances,
        "edges": remap_edges,
    }


def _rim_signature(tag):
    """Perimeter and wire centroid survive STEP splitting a trim curve into pieces."""
    edges = gmsh.model.getBoundary([(2, tag)], oriented=False)
    curves = signatures(edges).values()
    perimeter = sum(length for _, length, _ in curves)
    if perimeter <= 0:
        raise ValueError("The exported STEP has an unverifiable face boundary.")
    center = tuple(
        sum(length * point[i] for _, length, point in curves) / perimeter for i in range(3)
    )
    kind = gmsh.model.getType(2, tag)
    return ("Torus" if kind == "Surface of Revolution" else kind, perimeter, center)


def _cone_surface(tag):
    lo, hi = gmsh.model.getParametrizationBounds(2, tag)
    uv = [[u, v] for u in np.linspace(lo[0], hi[0], 5)
          for v in np.linspace(lo[1], hi[1], 3)]
    return gmsh.model.getValue(2, tag, np.ravel(uv))


def _cone_samples(tag):
    """Sample the underlying cone and each nondegenerate 3D trim curve."""
    model = gmsh.model
    curves = []
    for edge in model.getBoundary([(2, tag)], oriented=False):
        if model.occ.getMass(*edge) > 0:
            start, end = model.getParametrizationBounds(*edge)
            curves.append(model.getValue(*edge, np.linspace(start[0], end[0], 11)))
    return _cone_surface(tag), np.concatenate(curves).reshape(-1, 3)


def _same_cone(tag, samples):
    # STEP can split a trim curve. Compare points against the union of the
    # original edges rather than requiring identical edge counts or ordering.
    surface, points = samples
    if not np.allclose(_cone_surface(tag), surface, rtol=0, atol=1e-5):
        return False
    pending = points
    for edge in gmsh.model.getBoundary([(2, tag)], oriented=False):
        if gmsh.model.occ.getMass(*edge) <= 0:
            continue
        xyz, _ = gmsh.model.getClosestPoint(*edge, pending.ravel())
        distances = np.linalg.norm(pending - np.reshape(xyz, (-1, 3)), axis=1)
        pending = pending[~(distances <= 1e-5)]
        if not len(pending):
            return True
    return False


def _check_uncut_export(source, volume, original, missing, exported, rims, cones):
    """Check unchanged curved faces against the same STEP writer without any cuts.

    OCC can rewrite a spindle torus as a surface of revolution and reintegrate
    adjacent trimmed cones differently. Never infer a new cut face this way.
    """
    with tempfile.TemporaryDirectory() as directory:
        control = Path(directory) / "uncut.step"
        with opened(source):
            original_rims = {tag: _rim_signature(tag) for tag in missing}
            by_rim = correspondence(original_rims, rims)
            for old, new in by_rim.items():
                _, area, center = original[old]
                _, exported_area, exported_center = exported[new]
                if not math.isclose(area, exported_area, rel_tol=5e-3) or (
                    math.dist(center, exported_center) > 0.005
                    and (new not in cones or not _same_cone(old, cones[new]))
                ):
                    raise ValueError(f"Could not verify unchanged face #{old} after STEP export.")
            gmsh.write(str(control))
        with opened(control):
            solid, boundary = boundary_faces()
            baseline = signatures(boundary)
            baseline_volume = gmsh.model.occ.getMass(*solid)
            verified = correspondence(baseline, exported)
            control_rims = {new: _rim_signature(tag) for tag, new in verified.items()}
    # Limit the writer's own drift even when both exports agree.
    if len(baseline) != len(original) or not math.isclose(volume, baseline_volume, rel_tol=2e-4):
        raise ValueError("The uncut STEP did not preserve face count or volume on export.")
    if (len(set(by_rim.values())) != len(missing) or len(verified) != len(exported)
            or set(verified.values()) != set(exported)
            or correspondence(original_rims, control_rims) != by_rim):
        raise ValueError("The exported STEP did not preserve the uncut face boundaries.")
    return by_rim, baseline_volume


def build_stack(
    source,
    target,
    operations,
    previous_step=None,
    *,
    assembly_target=None,
    body_edits=None,
    source_instances=None,
):
    """Evaluate ordered cut stacks and export a single part or assembly revision.

    When ``previous_step`` is supplied (re-editing an existing Face Workshop
    revision against its clean parent ``source``), face correspondence and
    ``changed_faces`` are computed from ``previous_step`` to ``target`` so
    unchanged setup selections on the draft carry forward cleanly while
    ``split_faces`` and ``parent_changed_count`` still describe the revision
    relative to ``source``.
    """
    with opened(source, allow_assembly=True):
        volume_count = len(gmsh.model.getEntities(3))

    if body_edits and volume_count == 1:
        raise ValueError("Body edits require an assembly.")
    if volume_count > 1:
        if not body_edits and not assembly_target:
            raise ValueError("Choose a body to edit in this assembly.")
        return _build_assembly_stack(
            source,
            target,
            body_edits or [{"assembly_target": assembly_target, "operations": operations}],
            previous_step=previous_step,
            source_instances=source_instances,
        )

    if not operations:
        raise ValueError("Add at least one cut operation.")
    with opened(source):
        occ = gmsh.model.occ
        solid, boundary = boundary_faces()
        original = signatures(boundary)
        orig_planes = _face_plane_descriptors(boundary)
        orig_edges = straight_edges()
        volume = occ.getMass(*solid)

        solid, boundary, all_planes = _apply_operations_to_solid(solid, operations)
        solid, boundary = boundary_faces()

        imprinted = signatures(boundary)
        section_volume = occ.getMass(*solid)
        if not math.isclose(section_volume, volume, rel_tol=_VOLUME_RTOL):
            raise ValueError(
                f"Sectioning changed the solid volume from {volume:.7g} to "
                f"{section_volume:.7g} mm³. Face cuts should preserve volume."
            )
        matches = correspondence(original, imprinted)
        changed = set(original) - set(matches)
        if not changed:
            raise ValueError("The section planes do not divide the solid.")
        child_tags = set(imprinted) - set(matches.values())
        original_area = sum(original[tag][1] for tag in changed)
        child_area = sum(imprinted[tag][1] for tag in child_tags)
        if not math.isclose(original_area, child_area, rel_tol=5e-5):
            raise ValueError("The sectioned face area does not match the original.")
        plane_children_imprinted = _match_plane_children(changed, orig_planes, child_tags)
        gmsh.write(str(target))

    prev_sigs = None
    prev_planes = None
    prev_edges = None
    if previous_step is not None and Path(previous_step).is_file():
        with opened(previous_step):
            _, prev_boundary = boundary_faces()
            prev_sigs = signatures(prev_boundary)
            prev_planes = _face_plane_descriptors(prev_boundary)
            prev_edges = straight_edges()

    with opened(target):
        solid, boundary = boundary_faces()
        exported = signatures(boundary)
        reimported = correspondence(imprinted, exported)
        exported_volume = gmsh.model.occ.getMass(*solid)
        if len(imprinted) != len(exported) or len(set(reimported.values())) != len(reimported):
            raise ValueError("The exported STEP changed the face count or produced ambiguous matches.")
        missing = {old: tag for old, tag in matches.items() if tag not in reimported}
        unmatched = set(exported) - set(reimported.values())
        if (len(missing) != len(unmatched) or child_tags - reimported.keys()
                or any(original[tag][0] not in ("Cone", "Torus") for tag in missing)):
            raise ValueError(f"The exported STEP could not verify {len(unmatched)} section or boundary faces.")
        rims = {tag: _rim_signature(tag) for tag in unmatched}
        cones = {tag: _cone_samples(tag) for tag in unmatched if exported[tag][0] == "Cone"}
        exp_edges = straight_edges()
        if prev_sigs is not None:
            prev_matches = correspondence(prev_sigs, exported)
            remap_changed = sorted(set(prev_sigs) - set(prev_matches))
            remap_faces = {tag: [new] for tag, new in prev_matches.items()}
            unmatched_new = set(exported) - set(prev_matches.values())
            remap_children = _match_plane_children(set(remap_changed), prev_planes, unmatched_new)
            remap_edges = {str(k): v for k, v in correspondence(prev_edges, exp_edges).items()}
    if missing:
        recovered, volume = _check_uncut_export(
            source, volume, original, missing, {tag: exported[tag] for tag in unmatched}, rims, cones,
        )
        reimported.update({missing[old]: new for old, new in recovered.items()})
    if not math.isclose(exported_volume, volume, rel_tol=_VOLUME_RTOL):
        raise ValueError(f"The exported STEP changed the volume from {volume:.7g} to {exported_volume:.7g} mm³.")
    parent_split = sorted(set(exported) - {reimported[tag] for tag in matches.values()})
    if prev_sigs is None:
        remap_changed = sorted(changed)
        remap_faces = {tag: [reimported[new]] for tag, new in matches.items()}
        remap_children = {
            tag: sorted(reimported[child] for child in children if child in reimported)
            for tag, children in plane_children_imprinted.items()
        }
        remap_edges = {str(k): v for k, v in correspondence(orig_edges, exp_edges).items()}
    info = preview(target)
    if set(info["face_ids"]) != set(exported):
        raise ValueError("A section face has no preview triangles.")
    return info, {
        "operations": operations,
        "planes": all_planes,
        "changed_faces": remap_changed,
        "parent_changed_count": len(changed),
        "split_faces": parent_split,
        "faces": remap_faces,
        "face_children": remap_children,
        "edges": remap_edges,
    }


def build(source, target, face_ids, planes):
    """Backward-compatible single-operation entry point."""
    if not planes:
        raise ValueError("Add at least one section plane.")
    return build_stack(
        source,
        target,
        [{"id": "op-1", "faces": list(face_ids or []), "planes": list(planes)}],
    )


def main(argv):
    if len(argv) < 4:
        raise SystemExit("usage: face_workshop.py source.step target.step spec.json")
    source, target, spec = Path(argv[1]), Path(argv[2]), Path(argv[3])
    request = json.loads(spec.read_text(encoding="utf-8"))
    previous_step = request.get("previous_step")
    assembly_target = request.get("assembly_target")
    source_instances = request.get("source_instances")
    try:
        if request.get("operations") or request.get("body_edits"):
            info, mapping = build_stack(
                source,
                target,
                request.get("operations") or [],
                previous_step=previous_step,
                assembly_target=assembly_target,
                body_edits=request.get("body_edits"),
                source_instances=source_instances,
            )
        else:
            info, mapping = build(
                source, target, request.get("faces") or [], request.get("planes") or [],
            )
    except CorrespondenceError as exc:
        payload = json.dumps({
            "operation_id": exc.operation_id,
            "message": str(exc),
            "body_id": exc.body_id,
            "body_name": exc.body_name,
            "face_id": exc.face_id,
            "ambiguous_bodies": exc.ambiguous_bodies,
            "ambiguous_faces": exc.ambiguous_faces,
        })
        print(f"WORKSHOP_ERROR:{payload}", file=sys.stderr)
        raise SystemExit(1) from exc
    except OperationError as exc:
        payload = json.dumps({"operation_id": exc.operation_id, "message": str(exc)})
        print(f"WORKSHOP_ERROR:{payload}", file=sys.stderr)
        raise SystemExit(1) from exc
    except ValueError as exc:
        payload = json.dumps({"operation_id": None, "message": str(exc)})
        print(f"WORKSHOP_ERROR:{payload}", file=sys.stderr)
        raise SystemExit(1) from exc
    write_json(target.parent / "model.json", info)
    write_json(target.parent / "workshop.json", mapping)


if __name__ == "__main__":
    main(sys.argv)
