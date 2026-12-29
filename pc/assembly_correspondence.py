"""Assembly body identity, rigid placement correspondence, and ambiguity checks.

Recovers distinct-body identity from STEP product definitions (when present) or
name grouping, computes verified proper rigid transforms ``(R, t)`` between a
reference instance and every sibling instance of the same distinct body, and
flags ambiguous or mismatched bodies/faces before any geometry revision is
written.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from pathlib import Path

import gmsh
import numpy as np

from .assembly_occurrences import shared_product_definitions

_COPY_MARKED = re.compile(r"[\s_.-]*(?:\(\d+\)|<\d+>)$")
_COPY_SEPARATED = re.compile(r"[\s_.-]+\d+$")
_PART_CODE = re.compile(r"(?:^|[\s_.-])[A-Za-z]{1,3}\d+(?:\.\d+)?(?:[xX×]\d+(?:\.\d+)?)?$")
_TRAILING_DIGITS = re.compile(r"\d+$")


class CorrespondenceError(ValueError):
    """Raised when sibling body/face correspondence is mismatched or ambiguous."""

    def __init__(
        self,
        message: str,
        *,
        body_id: int | None = None,
        body_name: str | None = None,
        face_id: int | None = None,
        operation_id: str | None = None,
        ambiguous_bodies: list[dict] | None = None,
        ambiguous_faces: list[int] | None = None,
    ):
        super().__init__(message)
        self.body_id = body_id
        self.body_name = body_name
        self.face_id = face_id
        self.operation_id = operation_id
        self.ambiguous_bodies = list(ambiguous_bodies or [])
        self.ambiguous_faces = sorted({int(f) for f in (ambiguous_faces or ())})


def part_base_name(name: str | None) -> str:
    """Match ``web/workspace/assembly.js:partBaseName`` for fallback body grouping."""
    text = str(name or "").strip()
    if not text:
        return text
    marked = _COPY_MARKED.sub("", text).strip()
    if marked and marked != text:
        return marked
    if _PART_CODE.search(text):
        return text
    separated = _COPY_SEPARATED.sub("", text).strip()
    if separated and separated != text:
        return separated
    stripped = _TRAILING_DIGITS.sub("", text)
    return stripped or text


def part_group_key(instance: dict) -> int | str:
    """Authoritative distinct-body group key: STEP product definition or base name."""
    definition = instance.get("step_product_definition")
    if isinstance(definition, int) and not isinstance(definition, bool):
        return definition
    return part_base_name(instance.get("name"))


def _is_generic_occ_name(name: str | None) -> bool:
    text = str(name or "").strip()
    return not text or text == "Solid" or text.startswith("Open CASCADE STEP translator")


def read_assembly_identities(
    step_path: Path,
    volumes: list[tuple[int, int]],
    source_instances: list[dict] | None = None,
) -> dict[int, dict]:
    """Recover per-volume human name and ``step_product_definition`` for an open model."""
    raw_instances = []
    for dim, tag in volumes:
        raw_name = gmsh.model.getEntityName(dim, tag).rsplit("/", 1)[-1] or "Solid"
        raw_instances.append({"id": tag, "name": raw_name})
    shared = shared_product_definitions(Path(step_path), raw_instances)

    saved_by_id = {
        int(entry["id"]): entry
        for entry in (source_instances or [])
        if isinstance(entry, dict) and entry.get("id") is not None
    }
    identities: dict[int, dict] = {}
    for entry in raw_instances:
        tag = entry["id"]
        name = entry["name"]
        definition = shared.get(tag)
        saved = saved_by_id.get(tag)
        if saved is not None:
            if _is_generic_occ_name(name) and saved.get("name"):
                name = str(saved["name"])
            if definition is None:
                saved_def = saved.get("step_product_definition")
                if isinstance(saved_def, int) and not isinstance(saved_def, bool):
                    definition = saved_def
        identities[tag] = {
            "id": tag,
            "name": name,
            "step_product_definition": definition,
        }
    return identities


def resolve_instance_group(
    identities: dict[int, dict],
    reference_instance_id: int,
) -> list[int]:
    """Authoritatively resolve every volume ID belonging to the reference body's distinct group."""
    ref_id = int(reference_instance_id)
    if ref_id not in identities:
        raise CorrespondenceError(
            f"Reference body #{ref_id} does not exist in this STEP assembly.",
            body_id=ref_id,
        )
    ref_key = part_group_key(identities[ref_id])
    return sorted(
        iid for iid, entry in identities.items() if part_group_key(entry) == ref_key
    )


def _body_label(identities: dict[int, dict], iid: int) -> str:
    name = (identities.get(iid) or {}).get("name") or "Solid"
    return f"Body #{iid} ({name})"


def extract_body_descriptors(volumes: list[tuple[int, int]]) -> dict[int, dict]:
    """Extract OCC geometric descriptors per solid volume for rigid matching."""
    occ = gmsh.model.occ
    edge_lengths: dict[int, float] = {}
    descriptors: dict[int, dict] = {}
    for dim, vol_tag in volumes:
        boundary = sorted(
            {abs(signed) for _, signed in gmsh.model.getBoundary([(dim, vol_tag)], oriented=True)}
        )
        faces = []
        for ftag in boundary:
            ftype = gmsh.model.getType(2, ftag)
            area = float(occ.getMass(2, ftag))
            center = np.asarray(occ.getCenterOfMass(2, ftag), dtype=float)
            lengths = []
            for edim, etag in gmsh.model.getBoundary([(2, ftag)], combined=False, oriented=False):
                if etag not in edge_lengths:
                    edge_lengths[etag] = float(occ.getMass(edim, etag))
                lengths.append(edge_lengths[etag])
            normal = None
            if ftype == "Plane":
                try:
                    lo, hi = gmsh.model.getParametrizationBounds(2, ftag)
                    raw_n = np.asarray(gmsh.model.getNormal(ftag, (lo + hi) / 2.0), dtype=float)
                    nlen = float(np.linalg.norm(raw_n))
                    if nlen > 1e-12:
                        normal = raw_n / nlen
                except Exception:
                    normal = None
            faces.append({
                "id": ftag,
                "type": ftype,
                "area": area,
                "center": center,
                "normal": normal,
                "edge_lengths": tuple(sorted(lengths)),
            })
        bbox = occ.getBoundingBox(dim, vol_tag)
        diag = max(
            1.0,
            math.sqrt(sum((bbox[i + 3] - bbox[i]) ** 2 for i in range(3))),
        )
        descriptors[vol_tag] = {
            "id": vol_tag,
            "volume": float(occ.getMass(dim, vol_tag)),
            "center": np.asarray(occ.getCenterOfMass(dim, vol_tag), dtype=float),
            "bounds": list(bbox),
            "diag": diag,
            "faces": faces,
        }
    return descriptors


def _is_spline(ftype: str) -> bool:
    return "spline" in ftype.lower()


def _same_face_shape(a: dict, b: dict) -> bool:
    if a["type"] != b["type"]:
        return False
    spline = _is_spline(a["type"])
    area_tol = max(abs(a["area"]) * (5e-4 if spline else 1e-4), 1e-4)
    if abs(a["area"] - b["area"]) > area_tol:
        return False
    ea, eb = a["edge_lengths"], b["edge_lengths"]
    if len(ea) != len(eb):
        return False
    edge_tol = 5e-3 if spline else 1e-3
    return all(abs(x - y) <= max(edge_tol, abs(x) * 2e-4) for x, y in zip(ea, eb))


def _kabsch_proper(
    src_pts: np.ndarray,
    tgt_pts: np.ndarray,
    src_vecs: np.ndarray | None = None,
    tgt_vecs: np.ndarray | None = None,
    vec_weight: float = 1.0,
) -> tuple[np.ndarray, np.ndarray] | None:
    """Solve for proper rigid ``(R, t)`` minimizing ``||R src + t - tgt||``."""
    if len(src_pts) == 0:
        return None
    mu_s = src_pts.mean(axis=0)
    mu_t = tgt_pts.mean(axis=0)
    ps = src_pts - mu_s
    pt = tgt_pts - mu_t
    H = ps.T @ pt
    if src_vecs is not None and tgt_vecs is not None and len(src_vecs) > 0:
        H = H + (vec_weight ** 2) * (src_vecs.T @ tgt_vecs)
    U, _, Vt = np.linalg.svd(H)
    R = Vt.T @ U.T
    if np.linalg.det(R) < 0:
        Vt[-1, :] *= -1.0
        R = Vt.T @ U.T
    if abs(float(np.linalg.det(R)) - 1.0) > 1e-4:
        return None
    t = mu_t - R @ mu_s
    return R, t


def _verify_ordered_transform(
    ref_desc: dict,
    tgt_desc: dict,
) -> tuple[np.ndarray, np.ndarray, dict[int, int]] | None:
    """Fit and verify a proper rigid transform assuming identical OCC face order."""
    ref_faces = ref_desc["faces"]
    tgt_faces = tgt_desc["faces"]
    if len(ref_faces) != len(tgt_faces) or not ref_faces:
        return None
    for a, b in zip(ref_faces, tgt_faces):
        if not _same_face_shape(a, b):
            return None
    src_pts = np.array([f["center"] for f in ref_faces], dtype=float)
    tgt_pts = np.array([f["center"] for f in tgt_faces], dtype=float)
    src_norms = [f["normal"] for f, g in zip(ref_faces, tgt_faces) if f["normal"] is not None and g["normal"] is not None]
    tgt_norms = [g["normal"] for f, g in zip(ref_faces, tgt_faces) if f["normal"] is not None and g["normal"] is not None]
    vec_scale = max(ref_desc["diag"] * 0.25, 1.0)
    sol = _kabsch_proper(
        src_pts,
        tgt_pts,
        np.array(src_norms, dtype=float) if src_norms else None,
        np.array(tgt_norms, dtype=float) if tgt_norms else None,
        vec_weight=vec_scale,
    )
    if sol is None:
        return None
    R, t = sol
    # Verify every face center & normal maps accurately, plus solid COM.
    pos_tol = max(ref_desc["diag"] * 1e-4, 1e-2)
    if float(np.linalg.norm((R @ ref_desc["center"] + t) - tgt_desc["center"])) > pos_tol:
        return None
    face_map: dict[int, int] = {}
    for a, b in zip(ref_faces, tgt_faces):
        tol = 5e-2 if _is_spline(a["type"]) else pos_tol
        if float(np.linalg.norm((R @ a["center"] + t) - b["center"])) > tol:
            return None
        if a["normal"] is not None and b["normal"] is not None:
            if float(np.dot(R @ a["normal"], b["normal"])) < 1.0 - 1e-3:
                return None
        face_map[a["id"]] = b["id"]
    return R, t, face_map


def _orthonormal_frame(v1: np.ndarray, v2: np.ndarray) -> np.ndarray | None:
    l1 = float(np.linalg.norm(v1))
    if l1 <= 1e-6:
        return None
    e1 = v1 / l1
    cross12 = np.cross(e1, v2)
    l3 = float(np.linalg.norm(cross12))
    if l3 <= 1e-6:
        return None
    e3 = cross12 / l3
    e2 = np.cross(e3, e1)
    return np.column_stack([e1, e2, e3])


def _match_bijection(
    ref_faces: list[dict],
    tgt_faces: list[dict],
    R: np.ndarray,
    t: np.ndarray,
    diag: float,
) -> dict[int, int] | None:
    """Verify that ``(R, t)`` maps every face of ``ref_faces`` bijectively onto ``tgt_faces``."""
    pos_tol = max(diag * 2e-4, 2e-2)
    used: set[int] = set()
    face_map: dict[int, int] = {}
    for a in ref_faces:
        mapped_c = R @ a["center"] + t
        mapped_n = (R @ a["normal"]) if a["normal"] is not None else None
        tol = 5e-2 if _is_spline(a["type"]) else pos_tol
        best_idx = None
        best_dist = float("inf")
        for idx, b in enumerate(tgt_faces):
            if idx in used or not _same_face_shape(a, b):
                continue
            dist = float(np.linalg.norm(mapped_c - b["center"]))
            if dist > tol:
                continue
            if mapped_n is not None and b["normal"] is not None:
                if float(np.dot(mapped_n, b["normal"])) < 1.0 - 1e-3:
                    continue
            if dist < best_dist:
                best_dist = dist
                best_idx = idx
        if best_idx is None:
            return None
        used.add(best_idx)
        face_map[a["id"]] = tgt_faces[best_idx]["id"]
    return face_map


def _enumerate_geometric_transforms(
    ref_desc: dict,
    tgt_desc: dict,
    *,
    allow_reflection: bool = False,
) -> list[tuple[np.ndarray, np.ndarray, dict[int, int]]]:
    """Enumerate all distinct rigid transforms mapping ``ref_desc`` onto ``tgt_desc``."""
    ref_faces = ref_desc["faces"]
    tgt_faces = tgt_desc["faces"]
    if len(ref_faces) != len(tgt_faces) or not ref_faces:
        return []

    # Candidate pools for every ref face
    pools = [
        [j for j, g in enumerate(tgt_faces) if _same_face_shape(f, g)]
        for f in ref_faces
    ]
    if any(not pool for pool in pools):
        return []

    diag = ref_desc["diag"]
    dist_tol = max(diag * 2e-4, 2e-2)

    # Anchor 0: pick the face with the smallest candidate pool (most distinctive).
    anchor0 = min(range(len(ref_faces)), key=lambda i: (len(pools[i]), -ref_faces[i]["area"]))
    c0 = ref_faces[anchor0]["center"]

    # Anchor 1: farthest face center from anchor0 (or fall back to planar normal).
    dists0 = [float(np.linalg.norm(f["center"] - c0)) for f in ref_faces]
    anchor1 = max(range(len(ref_faces)), key=lambda i: (dists0[i], -len(pools[i])))

    # Try 3-center anchor frame first; fall back to 2-center + planar normal if coplanar/collinear.
    use_normal_for_v2 = False
    anchor2 = None
    if dists0[anchor1] > 1e-5:
        v1_ref = ref_faces[anchor1]["center"] - c0
        best_cross = 0.0
        for i, f in enumerate(ref_faces):
            area_sin = float(np.linalg.norm(np.cross(v1_ref, f["center"] - c0)))
            if area_sin > best_cross:
                best_cross = area_sin
                anchor2 = i
        if best_cross <= 1e-4 * float(np.linalg.norm(v1_ref)):
            anchor2 = None

    if anchor2 is None:
        # Look for a planar normal on anchor0 or anchor1 that is non-collinear with v1_ref.
        if dists0[anchor1] > 1e-5:
            v1_ref = ref_faces[anchor1]["center"] - c0
            for cand_idx in (anchor0, anchor1):
                n = ref_faces[cand_idx]["normal"]
                if n is not None and float(np.linalg.norm(np.cross(v1_ref, n))) > 1e-3 * float(np.linalg.norm(v1_ref)):
                    use_normal_for_v2 = True
                    normal_anchor = cand_idx
                    break

    if anchor2 is None and not use_normal_for_v2:
        # Try two non-parallel planar normals (e.g., faces sharing centers).
        planar = [i for i, f in enumerate(ref_faces) if f["normal"] is not None]
        if len(planar) >= 2:
            anchor0 = min(planar, key=lambda i: len(pools[i]))
            n0 = ref_faces[anchor0]["normal"]
            best_sin = 0.0
            n_second = None
            for i in planar:
                s = float(np.linalg.norm(np.cross(n0, ref_faces[i]["normal"])))
                if s > best_sin:
                    best_sin = s
                    n_second = i
            if n_second is not None and best_sin > 1e-3:
                F_ref = _orthonormal_frame(n0, ref_faces[n_second]["normal"])
                if F_ref is None:
                    return []
                found = []
                for j0 in pools[anchor0]:
                    gn0 = tgt_faces[j0]["normal"]
                    if gn0 is None:
                        continue
                    for j1 in pools[n_second]:
                        if j1 == j0:
                            continue
                        gn1 = tgt_faces[j1]["normal"]
                        if gn1 is None:
                            continue
                        F_tgt = _orthonormal_frame(gn0, gn1)
                        if F_tgt is None:
                            continue
                        variants = [F_tgt]
                        if allow_reflection:
                            variants.append(np.column_stack([F_tgt[:, 0], F_tgt[:, 1], -F_tgt[:, 2]]))
                        for Ft in variants:
                            R = Ft @ F_ref.T
                            t = tgt_desc["center"] - R @ ref_desc["center"]
                            fmap = _match_bijection(ref_faces, tgt_faces, R, t, diag)
                            if fmap is not None:
                                _append_unique_transform(found, R, t, fmap, ref_desc, tgt_desc, allow_reflection)
                return found
        return []

    found: list[tuple[np.ndarray, np.ndarray, dict[int, int]]] = []
    if not use_normal_for_v2:
        v1_ref = ref_faces[anchor1]["center"] - c0
        v2_ref = ref_faces[anchor2]["center"] - c0
        F_ref = _orthonormal_frame(v1_ref, v2_ref)
        if F_ref is None:
            return []
        d01 = float(np.linalg.norm(v1_ref))
        d02 = float(np.linalg.norm(v2_ref))
        d12 = float(np.linalg.norm(ref_faces[anchor2]["center"] - ref_faces[anchor1]["center"]))
        for j0 in pools[anchor0]:
            gc0 = tgt_faces[j0]["center"]
            for j1 in pools[anchor1]:
                if j1 == j0:
                    continue
                v1_tgt = tgt_faces[j1]["center"] - gc0
                if abs(float(np.linalg.norm(v1_tgt)) - d01) > dist_tol:
                    continue
                for j2 in pools[anchor2]:
                    if j2 == j0 or j2 == j1:
                        continue
                    v2_tgt = tgt_faces[j2]["center"] - gc0
                    if abs(float(np.linalg.norm(v2_tgt)) - d02) > dist_tol:
                        continue
                    if abs(float(np.linalg.norm(tgt_faces[j2]["center"] - tgt_faces[j1]["center"])) - d12) > dist_tol:
                        continue
                    F_tgt = _orthonormal_frame(v1_tgt, v2_tgt)
                    if F_tgt is None:
                        continue
                    variants = [F_tgt]
                    if allow_reflection:
                        variants.append(np.column_stack([F_tgt[:, 0], F_tgt[:, 1], -F_tgt[:, 2]]))
                    for Ft in variants:
                        R = Ft @ F_ref.T
                        t = gc0 - R @ c0
                        fmap = _match_bijection(ref_faces, tgt_faces, R, t, diag)
                        if fmap is not None:
                            _append_unique_transform(found, R, t, fmap, ref_desc, tgt_desc, allow_reflection)
    else:
        v1_ref = ref_faces[anchor1]["center"] - c0
        v2_ref = ref_faces[normal_anchor]["normal"]
        F_ref = _orthonormal_frame(v1_ref, v2_ref)
        if F_ref is None:
            return []
        d01 = float(np.linalg.norm(v1_ref))
        for j0 in pools[anchor0]:
            gc0 = tgt_faces[j0]["center"]
            for j1 in pools[anchor1]:
                if j1 == j0:
                    continue
                v1_tgt = tgt_faces[j1]["center"] - gc0
                if abs(float(np.linalg.norm(v1_tgt)) - d01) > dist_tol:
                    continue
                gn = tgt_faces[j0 if normal_anchor == anchor0 else j1]["normal"]
                if gn is None:
                    continue
                F_tgt = _orthonormal_frame(v1_tgt, gn)
                if F_tgt is None:
                    continue
                variants = [F_tgt]
                if allow_reflection:
                    variants.append(np.column_stack([F_tgt[:, 0], F_tgt[:, 1], -F_tgt[:, 2]]))
                for Ft in variants:
                    R = Ft @ F_ref.T
                    t = gc0 - R @ c0
                    fmap = _match_bijection(ref_faces, tgt_faces, R, t, diag)
                    if fmap is not None:
                        _append_unique_transform(found, R, t, fmap, ref_desc, tgt_desc, allow_reflection)
    return found


def _append_unique_transform(
    found: list[tuple[np.ndarray, np.ndarray, dict[int, int]]],
    R: np.ndarray,
    t: np.ndarray,
    fmap: dict[int, int],
    ref_desc: dict,
    tgt_desc: dict,
    allow_reflection: bool,
) -> None:
    det = float(np.linalg.det(R))
    if not allow_reflection and det < 0.999:
        return
    if allow_reflection and abs(abs(det) - 1.0) > 1e-3:
        return
    # Refine via Kabsch over all matched faces when proper rotation.
    if det > 0:
        tgt_by_id = {f["id"]: f for f in tgt_desc["faces"]}
        src_pts = np.array([f["center"] for f in ref_desc["faces"]], dtype=float)
        tgt_pts = np.array([tgt_by_id[fmap[f["id"]]]["center"] for f in ref_desc["faces"]], dtype=float)
        src_norms = []
        tgt_norms = []
        for f in ref_desc["faces"]:
            g = tgt_by_id[fmap[f["id"]]]
            if f["normal"] is not None and g["normal"] is not None:
                src_norms.append(f["normal"])
                tgt_norms.append(g["normal"])
        refined = _kabsch_proper(
            src_pts,
            tgt_pts,
            np.array(src_norms, dtype=float) if src_norms else None,
            np.array(tgt_norms, dtype=float) if tgt_norms else None,
            vec_weight=max(ref_desc["diag"] * 0.25, 1.0),
        )
        if refined is not None:
            R, t = refined
    for existing_R, existing_t, _ in found:
        if (
            float(np.max(np.abs(existing_R - R))) <= 1e-3
            and float(np.linalg.norm(existing_t - t)) <= 1e-2
        ):
            return
    found.append((R, t, fmap))


def _canonical_plane_key(origin: np.ndarray, normal: np.ndarray) -> tuple[float, float, float, float]:
    n = normal / max(float(np.linalg.norm(normal)), 1e-12)
    # Canonicalize sign so (n, d) and (-n, -d) compare equal.
    for comp in n:
        if abs(comp) > 1e-5:
            if comp < 0:
                n = -n
            break
    d = float(np.dot(origin, n))
    return (round(float(n[0]), 4), round(float(n[1]), 4), round(float(n[2]), 4), round(d, 3))


def _planes_equivalent(planes_a: list[dict], planes_b: list[dict]) -> bool:
    if len(planes_a) != len(planes_b):
        return False
    remaining = list(planes_b)
    for pa in planes_a:
        na = np.asarray(pa["normal"], dtype=float)
        na = na / max(float(np.linalg.norm(na)), 1e-12)
        oa = np.asarray(pa["origin"], dtype=float)
        matched_idx = None
        for idx, pb in enumerate(remaining):
            nb = np.asarray(pb["normal"], dtype=float)
            nb = nb / max(float(np.linalg.norm(nb)), 1e-12)
            dot_n = float(np.dot(na, nb))
            if abs(dot_n) < 1.0 - 1e-4:
                continue
            ob = np.asarray(pb["origin"], dtype=float)
            dist = abs(float(np.dot(ob - oa, na)))
            if dist <= 1e-2:
                matched_idx = idx
                break
        if matched_idx is None:
            return False
        remaining.pop(matched_idx)
    return True


def _operations_invariant_under_transforms(
    operations: list[dict],
    transforms: list[tuple[np.ndarray, np.ndarray, dict[int, int]]],
) -> tuple[bool, str | None, int | None]:
    """Check whether all candidate transforms produce identical geometric cuts.

    Returns ``(is_invariant, first_ambiguous_op_id, first_ambiguous_face_id)``.
    """
    if not operations or len(transforms) <= 1:
        return True, None, None
    R0, t0, fmap0 = transforms[0]
    for op in operations:
        op_id = op.get("id")
        ref_planes = [
            {
                "origin": (R0 @ np.asarray(p["origin"], dtype=float) + t0).tolist(),
                "normal": (R0 @ np.asarray(p["normal"], dtype=float)).tolist(),
            }
            for p in (op.get("planes") or [])
        ]
        targets = op.get("targets") or []
        explicit_faces = [int(f) for f in (op.get("faces") or [])]

        ref_target_faces = sorted(
            fmap0[int(entry["source_face_id"])]
            for entry in targets
            if entry.get("source_face_id") is not None and int(entry["source_face_id"]) in fmap0
        )
        ref_explicit = sorted(fmap0[f] for f in explicit_faces if f in fmap0)
        ref_target_pts = [R0 @ np.asarray(entry["point"], dtype=float) + t0 for entry in targets if entry.get("point") is not None]

        for Rk, tk, fmapk in transforms[1:]:
            cand_planes = [
                {
                    "origin": (Rk @ np.asarray(p["origin"], dtype=float) + tk).tolist(),
                    "normal": (Rk @ np.asarray(p["normal"], dtype=float)).tolist(),
                }
                for p in (op.get("planes") or [])
            ]
            # Check face targets first so we can report the exact face ID.
            cand_target_faces = sorted(
                fmapk[int(entry["source_face_id"])]
                for entry in targets
                if entry.get("source_face_id") is not None and int(entry["source_face_id"]) in fmapk
            )
            if cand_target_faces != ref_target_faces:
                first_face = next(
                    (int(entry["source_face_id"]) for entry in targets if entry.get("source_face_id") is not None),
                    None,
                )
                return False, op_id, first_face
            cand_explicit = sorted(fmapk[f] for f in explicit_faces if f in fmapk)
            if cand_explicit != ref_explicit:
                return False, op_id, explicit_faces[0] if explicit_faces else None
            if ref_target_pts:
                cand_pts = [Rk @ np.asarray(entry["point"], dtype=float) + tk for entry in targets if entry.get("point") is not None]
                rem = list(cand_pts)
                pts_match = True
                for pt in ref_target_pts:
                    hit = next((i for i, q in enumerate(rem) if float(np.linalg.norm(pt - q)) <= 5e-2), None)
                    if hit is None:
                        pts_match = False
                        break
                    rem.pop(hit)
                if not pts_match:
                    first_face = next(
                        (int(entry["source_face_id"]) for entry in targets if entry.get("source_face_id") is not None),
                        None,
                    )
                    return False, op_id, first_face
            if not _planes_equivalent(ref_planes, cand_planes):
                first_face = next(
                    (int(entry["source_face_id"]) for entry in targets if entry.get("source_face_id") is not None),
                    explicit_faces[0] if explicit_faces else None,
                )
                return False, op_id, first_face
    return True, None, None


def compute_instance_placements(
    ref_id: int,
    instance_ids: list[int],
    descriptors: dict[int, dict],
    identities: dict[int, dict],
    operations: list[dict] | None = None,
) -> dict[int, dict]:
    """Compute verified proper rigid placements from ``ref_id`` to every body in ``instance_ids``."""
    ref_desc = descriptors[ref_id]
    ref_ident = identities[ref_id]
    ref_def = ref_ident.get("step_product_definition")
    ref_label = _body_label(identities, ref_id)
    ref_type_counts = Counter(f["type"] for f in ref_desc["faces"])

    placements: dict[int, dict] = {
        ref_id: {
            "R": np.eye(3, dtype=float),
            "t": np.zeros(3, dtype=float),
            "face_map": {f["id"]: f["id"] for f in ref_desc["faces"]},
            "basis": "reference",
        }
    }

    for iid in instance_ids:
        if iid == ref_id:
            continue
        tgt_desc = descriptors[iid]
        tgt_ident = identities[iid]
        tgt_label = _body_label(identities, iid)

        if not math.isclose(ref_desc["volume"], tgt_desc["volume"], rel_tol=1e-4, abs_tol=1e-3):
            raise CorrespondenceError(
                f"{tgt_label} has a different solid volume than {ref_label} and cannot receive replicated cuts.",
                body_id=iid,
                body_name=tgt_ident.get("name"),
                ambiguous_bodies=[{"id": iid, "name": tgt_ident.get("name"), "reason": "volume_mismatch"}],
            )
        if len(ref_desc["faces"]) != len(tgt_desc["faces"]) or Counter(f["type"] for f in tgt_desc["faces"]) != ref_type_counts:
            raise CorrespondenceError(
                f"{tgt_label} has different face topology than {ref_label} and cannot receive replicated cuts.",
                body_id=iid,
                body_name=tgt_ident.get("name"),
                ambiguous_bodies=[{"id": iid, "name": tgt_ident.get("name"), "reason": "topology_mismatch"}],
            )

        # Path 1: authoritative STEP product definition + verified ordered face correspondence.
        if (
            isinstance(ref_def, int)
            and not isinstance(ref_def, bool)
            and tgt_ident.get("step_product_definition") == ref_def
        ):
            ordered = _verify_ordered_transform(ref_desc, tgt_desc)
            if ordered is not None:
                R, t, face_map = ordered
                placements[iid] = {
                    "R": R,
                    "t": t,
                    "face_map": face_map,
                    "basis": "step_product_definition",
                }
                continue

        # Path 2: geometric rigid-correspondence search (detects reflections & symmetry ambiguity).
        proper = _enumerate_geometric_transforms(ref_desc, tgt_desc, allow_reflection=False)
        if not proper:
            reflected = _enumerate_geometric_transforms(ref_desc, tgt_desc, allow_reflection=True)
            if reflected:
                raise CorrespondenceError(
                    f"{tgt_label} is a mirrored (reflected) version of {ref_label}, not a rotated copy. "
                    "Edit mirrored bodies separately.",
                    body_id=iid,
                    body_name=tgt_ident.get("name"),
                    ambiguous_bodies=[{"id": iid, "name": tgt_ident.get("name"), "reason": "mirrored"}],
                )
            raise CorrespondenceError(
                f"Could not verify rigid placement correspondence between {ref_label} and {tgt_label}.",
                body_id=iid,
                body_name=tgt_ident.get("name"),
                ambiguous_bodies=[{"id": iid, "name": tgt_ident.get("name"), "reason": "unmatched"}],
            )

        if len(proper) == 1:
            R, t, face_map = proper[0]
            placements[iid] = {
                "R": R,
                "t": t,
                "face_map": face_map,
                "basis": "geometry_unique",
            }
            continue

        invariant, bad_op_id, bad_face_id = _operations_invariant_under_transforms(operations or [], proper)
        if invariant:
            R, t, face_map = proper[0]
            placements[iid] = {
                "R": R,
                "t": t,
                "face_map": face_map,
                "basis": "geometry_symmetric_invariant",
            }
            continue

        face_note = f" on Face #{bad_face_id}" if bad_face_id is not None else ""
        raise CorrespondenceError(
            f"Placement correspondence for {tgt_label} is ambiguous ({len(proper)} symmetric orientations "
            f"match {ref_label}). The cut{face_note} would land in different places under those orientations, "
            "and this STEP does not record a shared product definition to disambiguate them.",
            body_id=iid,
            body_name=tgt_ident.get("name"),
            face_id=bad_face_id,
            operation_id=bad_op_id,
            ambiguous_bodies=[{
                "id": iid,
                "name": tgt_ident.get("name"),
                "reason": "ambiguous_symmetry",
                "orientations": len(proper),
            }],
            ambiguous_faces=[bad_face_id] if bad_face_id is not None else [],
        )

    return placements


def transform_operation(
    op: dict,
    R: np.ndarray,
    t: np.ndarray,
    face_map: dict[int, int] | None = None,
) -> dict:
    """Transform one workshop operation rigidly from the reference body to a sibling body."""
    out = dict(op)
    planes = []
    for plane in op.get("planes") or []:
        origin = R @ np.asarray(plane["origin"], dtype=float) + t
        normal = R @ np.asarray(plane["normal"], dtype=float)
        nlen = float(np.linalg.norm(normal))
        if nlen > 0:
            normal = normal / nlen
        planes.append({"origin": origin.tolist(), "normal": normal.tolist()})
    out["planes"] = planes

    targets = []
    for entry in op.get("targets") or []:
        transformed = dict(entry)
        if entry.get("point") is not None:
            transformed["point"] = (R @ np.asarray(entry["point"], dtype=float) + t).tolist()
        src_face = entry.get("source_face_id")
        if src_face is not None and face_map is not None:
            mapped_face = face_map.get(int(src_face))
            if mapped_face is not None:
                transformed["source_face_id"] = mapped_face
        targets.append(transformed)
    out["targets"] = targets

    if op.get("faces"):
        mapped_faces = []
        for fid in op["faces"]:
            if face_map is None:
                mapped_faces.append(int(fid))
            elif int(fid) in face_map:
                mapped_faces.append(face_map[int(fid)])
            else:
                raise CorrespondenceError(
                    f"Could not map target Face #{fid} onto sibling body.",
                    face_id=int(fid),
                    operation_id=op.get("id"),
                    ambiguous_faces=[int(fid)],
                )
        out["faces"] = mapped_faces

    return out
