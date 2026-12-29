"""Imprint smaller mating contact patches onto larger planar CAD faces in STEP assemblies."""

import json
import math
import sys
from collections import defaultdict
from pathlib import Path

import gmsh
import numpy as np

from .face_reference_migration import IMPRINT_POLICIES, migrate_face_references, pair_key as _pair_key
from .face_subdivision import correspondence, signatures, straight_edges
from .geometry import opened, preview
from .storage import write_json

AREA_RATIO_THRESHOLD = 1.15


def _assembly_boundaries():
    volumes = sorted(gmsh.model.getEntities(3))
    if not volumes:
        raise ValueError("The STEP file contains no solid bodies.")
    face_to_vol = {}
    vol_faces = {}
    for vol in volumes:
        boundary = sorted(gmsh.model.getBoundary([vol], oriented=False))
        vol_faces[vol[1]] = [tag for dim, tag in boundary if dim == 2]
        for dim, tag in boundary:
            if dim == 2:
                face_to_vol[tag] = vol[1]
    all_faces = [(2, tag) for tag in sorted(face_to_vol)]
    return volumes, vol_faces, face_to_vol, all_faces


def _planar_normal(face_tag):
    lo, hi = gmsh.model.getParametrizationBounds(2, face_tag)
    mid = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5]
    normal = np.asarray(gmsh.model.getNormal(face_tag, mid), dtype=float)
    length = float(np.linalg.norm(normal))
    if length <= 1e-12:
        raise ValueError(f"Face {face_tag} has a degenerate normal.")
    return normal / length


def build(source, target, pairs):
    """Imprint smaller mating faces onto larger planar partner faces and verify STEP round-trip."""
    source = Path(source)
    target = Path(target)
    if not pairs:
        raise ValueError("Configure at least one contact pair before imprinting.")

    with opened(source, allow_assembly=True):
        occ = gmsh.model.occ
        volumes, vol_faces, face_to_vol, all_faces = _assembly_boundaries()
        orig_vols = signatures(volumes)
        orig_faces = signatures(all_faces)
        orig_edges = straight_edges()

        # Collect clipped overlap patches per host solid volume.
        tools_by_vol = defaultdict(list)  # vol_tag -> [(pair_idx, host_role, host_face, [patch_dimtags])]
        imprinted_host_faces = set()
        for idx, pair in enumerate(pairs):
            pf = int(pair["primary_face"])
            sf = int(pair["secondary_face"])
            if pf not in face_to_vol or sf not in face_to_vol:
                continue
            if gmsh.model.getType(2, pf) != "Plane" or gmsh.model.getType(2, sf) != "Plane":
                continue
            area_p = orig_faces[pf][1]
            area_s = orig_faces[sf][1]
            if area_p > area_s * AREA_RATIO_THRESHOLD:
                host_role, host_face, tool_face = "primary", pf, sf
                host_area = area_p
            elif area_s > area_p * AREA_RATIO_THRESHOLD:
                host_role, host_face, tool_face = "secondary", sf, pf
                host_area = area_s
            else:
                continue

            host_vol = face_to_vol[host_face]
            host_normal = _planar_normal(host_face)
            host_center = np.asarray(orig_faces[host_face][2], dtype=float)
            tool_center = np.asarray(orig_faces[tool_face][2], dtype=float)
            signed_gap = float(np.dot(host_center - tool_center, host_normal))
            copied_tool = occ.copy([(2, tool_face)])
            if abs(signed_gap) > 1e-7:
                delta = host_normal * signed_gap
                occ.translate(copied_tool, float(delta[0]), float(delta[1]), float(delta[2]))
            clipped, _ = occ.intersect(occ.copy([(2, host_face)]), copied_tool)
            patches = [item for item in clipped if item[0] == 2]
            if not patches:
                continue
            patch_area = sum(occ.getMass(2, tag) for _, tag in patches)
            if patch_area <= 1e-6 or patch_area >= host_area * 0.995:
                occ.remove(patches, recursive=True)
                continue
            tools_by_vol[host_vol].append((idx, host_role, host_face, patches))
            imprinted_host_faces.add(host_face)

        if not tools_by_vol:
            raise ValueError(
                "No planar contact pairs have a mating face larger than its contact patch to imprint."
            )

        # Fragment each affected solid once with all patches imprinted onto it.
        pair_descendants = {}  # pair_idx -> (host_role, host_face, [new_face_tags])
        host_face_children = defaultdict(set)
        unchanged_vol_map = {}

        for vol in volumes:
            vol_tag = vol[1]
            entries = tools_by_vol.get(vol_tag)
            if not entries:
                unchanged_vol_map[vol_tag] = vol_tag
                continue
            flat_tools = [patch for _, _, _, patches in entries for patch in patches]
            _, history = occ.fragment([vol], flat_tools)
            solid_children = [tag for dim, tag in history[0] if dim == 3]
            if len(solid_children) != 1:
                raise ValueError(f"Imprinting split solid {vol_tag} into multiple solids.")
            unchanged_vol_map[vol_tag] = solid_children[0]
            tool_history = dict(zip(flat_tools, history[1:], strict=True))
            for pair_idx, host_role, host_face, patches in entries:
                child_tags = sorted(
                    {tag for patch in patches for dim, tag in tool_history[patch] if dim == 2}
                )
                if not child_tags:
                    raise ValueError(f"Could not imprint contact patch onto face {host_face}.")
                pair_descendants[pair_idx] = (host_role, host_face, child_tags)
                host_face_children[host_face].update(child_tags)

        occ.synchronize()
        new_volumes, new_vol_faces, _, new_all_faces = _assembly_boundaries()
        if len(new_volumes) != len(volumes):
            raise ValueError("Contact imprinting changed the number of solid bodies.")
        imprinted_vols = signatures(new_volumes)
        imprinted_faces = signatures(new_all_faces)

        for old_vol, new_vol in unchanged_vol_map.items():
            if not math.isclose(imprinted_vols[new_vol][1], orig_vols[old_vol][1], rel_tol=1e-5):
                raise ValueError(f"Contact imprinting altered the volume of solid {old_vol}.")

        # Build complete old_face -> [imprinted_face_tags] mapping per volume.
        pre_export_face_map = {}
        for old_vol, new_vol in unchanged_vol_map.items():
            old_list = vol_faces[old_vol]
            new_list = new_vol_faces[new_vol]
            touched = [f for f in old_list if f in imprinted_host_faces]
            if not touched:
                matched = correspondence(
                    {f: orig_faces[f] for f in old_list},
                    {f: imprinted_faces[f] for f in new_list},
                )
                if len(matched) != len(old_list):
                    raise ValueError(f"Face correspondence became ambiguous on solid {old_vol}.")
                for old_f, new_f in matched.items():
                    pre_export_face_map[old_f] = [new_f]
                continue

            untouched_old = [f for f in old_list if f not in imprinted_host_faces]
            known_imprinted = set().union(*(host_face_children[f] for f in touched))
            untouched_new = [f for f in new_list if f not in known_imprinted]
            matched_untouched = correspondence(
                {f: orig_faces[f] for f in untouched_old},
                {f: imprinted_faces[f] for f in untouched_new},
            )
            if len(matched_untouched) != len(untouched_old):
                raise ValueError(f"Imprinting altered an unrelated face on solid {old_vol}.")
            for old_f, new_f in matched_untouched.items():
                pre_export_face_map[old_f] = [new_f]

            # Remaining new faces on this volume are the remainder sub-faces of `touched` host faces.
            remainder_new = [
                f for f in new_list if f not in known_imprinted and f not in set(matched_untouched.values())
            ]
            for host_f in touched:
                host_norm = _planar_normal(host_f) if host_f in imprinted_faces else None
                children = set(host_face_children[host_f])
                if len(touched) == 1:
                    children.update(remainder_new)
                else:
                    # Assign coplanar remainder faces to their matching host face.
                    host_c = np.asarray(orig_faces[host_f][2], dtype=float)
                    # Recover host plane normal from one of its imprinted patch children.
                    sample_child = next(iter(children))
                    n = _planar_normal(sample_child)
                    for rem in list(remainder_new):
                        if gmsh.model.getType(2, rem) != "Plane":
                            continue
                        rn = _planar_normal(rem)
                        if abs(float(np.dot(n, rn))) < 0.999:
                            continue
                        rc = np.asarray(imprinted_faces[rem][2], dtype=float)
                        if abs(float(np.dot(rc - host_c, n))) <= 1e-4:
                            children.add(rem)
                            remainder_new.remove(rem)
                if not math.isclose(
                    sum(imprinted_faces[c][1] for c in children),
                    orig_faces[host_f][1],
                    rel_tol=1e-4,
                ):
                    raise ValueError(f"Imprinted sub-faces did not preserve area of face {host_f}.")
                pre_export_face_map[host_f] = sorted(children)

        gmsh.write(str(target))

    # Re-import exported STEP and verify full round-trip correspondence per volume
    # (mating faces on different solids share area and center, so matching must be per solid).
    with opened(target, allow_assembly=True):
        exp_volumes, exp_vol_faces, _, exp_all_faces = _assembly_boundaries()
        exported_vols = signatures(exp_volumes)
        exported_faces = signatures(exp_all_faces)
        reimported_vols = correspondence(imprinted_vols, exported_vols)
        if len(reimported_vols) != len(imprinted_vols):
            raise ValueError("The exported STEP did not preserve all solid bodies.")
        reimported_faces = {}
        for imp_vol, exp_vol in reimported_vols.items():
            matched = correspondence(
                {f: imprinted_faces[f] for f in new_vol_faces[imp_vol]},
                {f: exported_faces[f] for f in exp_vol_faces[exp_vol]},
            )
            if len(matched) != len(new_vol_faces[imp_vol]):
                raise ValueError(f"The exported STEP did not preserve all faces on solid {exp_vol}.")
            reimported_faces.update(matched)
        edges = correspondence(orig_edges, straight_edges())

    instance_map = {
        str(old_vol): reimported_vols[new_vol] for old_vol, new_vol in unchanged_vol_map.items()
    }
    face_map = {
        str(old_f): sorted(reimported_faces[nf] for nf in new_fs)
        for old_f, new_fs in pre_export_face_map.items()
    }
    pair_faces = {
        str(pair_idx): {
            "role": host_role,
            "old_face": host_face,
            "faces": sorted(reimported_faces[nf] for nf in child_tags),
        }
        for pair_idx, (host_role, host_face, child_tags) in pair_descendants.items()
    }

    info = preview(target)
    if set(info["face_ids"]) != exported_faces.keys():
        raise ValueError("An imprinted face has no preview triangles.")
    return info, {
        "kind": "contact_imprint",
        "imprinted_count": len(pair_faces),
        "imprinted_host_faces": sorted(imprinted_host_faces),
        "instances": instance_map,
        "faces": face_map,
        "pair_faces": pair_faces,
        "edges": {str(k): v for k, v in edges.items()},
    }


def remap_imprinted_setup(physical, mapping, source_model_id, target_model_id):
    """Carry an assembly draft's physical settings onto an imprinted STEP revision."""
    migrated, _ = migrate_face_references(
        physical,
        face_map=mapping["faces"],
        instance_map=mapping.get("instances"),
        edge_map=mapping.get("edges"),
        pair_faces=mapping.get("pair_faces"),
        source_model_id=source_model_id,
        target_model_id=target_model_id,
        policies=IMPRINT_POLICIES,
        strict_single=False,
        clear_dismissed_pairs=True,
    )
    return migrated


if __name__ == "__main__":
    source_path, target_path, pairs_path = sys.argv[1:]
    target_path = Path(target_path)
    try:
        pairs_data = json.loads(Path(pairs_path).read_text(encoding="utf-8"))
        model, mapping = build(Path(source_path), target_path, pairs_data)
        write_json(target_path.with_name("model.json"), model)
        write_json(target_path.with_name("imprint.json"), mapping)
    except (ValueError, RuntimeError) as exc:
        sys.exit(str(exc))
