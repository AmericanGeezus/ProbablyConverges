"""Resolve the selected CAD surfaces into an idealized wall and screw.

Wall-specific responsibilities stay here: backing-plane alignment, body scoping,
backing footprint extraction, non-clamped body interference checks, occupied
face exclusions, wall-clamp friction trials, and deterministic screw ordering.

Reusable fastener hardware catalogues, nominal selection, clearance, head
seating, mismatch notices, and compatible-hole discovery live in ``pc.hardware``.
"""

import numpy as np
from pydantic import BaseModel, ConfigDict, Field

from .cad_features import (
    face_patch_points,
    measure_bore_and_seat,
    measure_connected_cylinder,
)
from .hardware import (
    DIMENSION_SOURCES,
    INCH,
    METRIC,
    ScrewHardwareSpec,
    find_matching_screw_features,
    resolve_screw_for_feature,
)


class MountScrew(ScrewHardwareSpec):
    bore_faces: list[int] = Field(default_factory=list, max_length=100)
    seat_faces: list[int] = Field(default_factory=list, max_length=100)
    force_n: float | None = Field(None, gt=0)


class ScrewMount(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    backing_faces: list[int] = Field(default_factory=list, max_length=100)
    friction: float | None = Field(None, ge=0)
    friction_basis: str = Field(default="Assumed", max_length=500)
    screws: list[MountScrew] = Field(min_length=1, max_length=100)

    def faces(self):
        return self.backing_faces + [
            face for screw in self.screws
            for face in screw.bore_faces + screw.seat_faces
        ]


# Module-local aliases for callers importing from pc.wall_clamp
ClampScrew = MountScrew
WallClamp = ScrewMount


def _simplify_closed_loop(points_2d, tol=0.05):
    """Douglas-Peucker simplification for a closed 2D polygon loop."""
    pts = np.asarray(points_2d, dtype=float)
    if len(pts) <= 4:
        return pts.tolist()

    def _dp(seq):
        if len(seq) <= 2:
            return seq
        start, end = seq[0], seq[-1]
        vec = end - start
        norm = float(np.hypot(vec[0], vec[1]))
        if norm <= 1e-12:
            dists = np.linalg.norm(seq - start, axis=1)
        else:
            rel = seq - start
            dists = np.abs(rel[:, 0] * vec[1] - rel[:, 1] * vec[0]) / norm
        idx = int(np.argmax(dists))
        if dists[idx] > tol:
            left = _dp(seq[: idx + 1])
            right = _dp(seq[idx:])
            return np.vstack((left[:-1], right))
        return np.vstack((seq[0:1], seq[-1:]))

    # Split at the two farthest vertices so a closed ring never degenerates.
    dists0 = np.linalg.norm(pts - pts[0], axis=1)
    far = int(np.argmax(dists0))
    if far == 0:
        return pts[:3].tolist()
    first = _dp(pts[: far + 1])
    second = _dp(np.vstack((pts[far:], pts[0:1])))
    merged = np.vstack((first[:-1], second[:-1]))
    return merged.tolist() if len(merged) >= 3 else pts.tolist()


def _backing_footprint(points, triangles, owners, wall_faces, origin, x, y, screw_geometries):
    """Extract the trimmed 2D planar backing triangles and closed boundary loops."""
    wall_tris = triangles[np.isin(owners, wall_faces)]
    if not len(wall_tris):
        raise ValueError("A selected clamp surface has no preview triangles.")
    basis = np.column_stack((x, y))
    unique_ids, inverse = np.unique(wall_tris, return_inverse=True)
    uv_unique = (points[unique_ids] - origin) @ basis
    # Deduplicate vertices that coincide in the wall plane across split faces.
    quantized = np.round(uv_unique, 5)
    _, first_idx, remap = np.unique(quantized, axis=0, return_index=True, return_inverse=True)
    uv = uv_unique[first_idx]
    local_tris = remap[inverse].reshape(-1, 3)

    tri_uv = uv[local_tris]
    cross = (
        (tri_uv[:, 1, 0] - tri_uv[:, 0, 0]) * (tri_uv[:, 2, 1] - tri_uv[:, 0, 1])
        - (tri_uv[:, 1, 1] - tri_uv[:, 0, 1]) * (tri_uv[:, 2, 0] - tri_uv[:, 0, 0])
    )
    valid = np.abs(cross) > 1e-12
    local_tris = local_tris[valid]
    cross = cross[valid]
    if not len(local_tris):
        raise ValueError("Selected wall contact faces have degenerate preview geometry.")
    flip = cross < 0
    local_tris[flip] = local_tris[flip][:, [0, 2, 1]]
    wall_tris_2d = uv[local_tris]
    area_mm2 = float(0.5 * np.abs(cross).sum())

    # Directed edges of CCW triangles: boundary edges have no reverse twin.
    directed = set()
    for a, b, c in local_tris.tolist():
        for u, v in ((a, b), (b, c), (c, a)):
            if (v, u) in directed:
                directed.remove((v, u))
            else:
                directed.add((u, v))

    outgoing = {}
    for u, v in directed:
        outgoing.setdefault(u, []).append(v)

    visited = set()
    loops_2d = []
    opening_count = 0
    screw_centers = [
        ((np.asarray(g["origin_mm"]) - origin) @ basis, float(g["bore_diameter_mm"]))
        for g in screw_geometries
    ]

    for start_edge in sorted(directed):
        if start_edge in visited:
            continue
        loop_nodes = [start_edge[0]]
        curr_edge = start_edge
        while curr_edge not in visited:
            visited.add(curr_edge)
            nxt = curr_edge[1]
            if nxt == start_edge[0]:
                break
            loop_nodes.append(nxt)
            candidates = [v for v in outgoing.get(nxt, ()) if (nxt, v) not in visited]
            if not candidates:
                break
            if len(candidates) == 1:
                chosen = candidates[0]
            else:
                # At a pinched vertex, choose the sharpest right-hand turn to stay on one boundary loop.
                prev_vec = uv[curr_edge[0]] - uv[nxt]
                prev_ang = float(np.arctan2(prev_vec[1], prev_vec[0]))
                chosen = min(
                    candidates,
                    key=lambda v: (float(np.arctan2(uv[v, 1] - uv[nxt, 1], uv[v, 0] - uv[nxt, 0])) - prev_ang) % (2 * np.pi),
                )
            curr_edge = (nxt, chosen)
        if len(loop_nodes) < 3:
            continue
        poly = uv[loop_nodes]
        signed_area = 0.5 * float(
            np.sum(poly[:, 0] * np.roll(poly[:, 1], -1) - np.roll(poly[:, 0], -1) * poly[:, 1])
        )
        if abs(signed_area) <= 1e-6:
            continue
        simplified = _simplify_closed_loop(poly)
        loops_2d.append([[round(float(p[0]), 3), round(float(p[1]), 3)] for p in simplified])
        if signed_area < 0:
            center = poly.mean(axis=0)
            span = float(np.max(poly.max(axis=0) - poly.min(axis=0)))
            is_screw_bore = any(
                float(np.linalg.norm(center - sc)) <= max(bd, 1.0) and span <= 1.6 * bd + 0.5
                for sc, bd in screw_centers
            )
            if not is_screw_bore:
                opening_count += 1

    uv_min = wall_tris_2d.reshape(-1, 2).min(axis=0)
    uv_max = wall_tris_2d.reshape(-1, 2).max(axis=0)
    footprint = {
        "area_mm2": round(area_mm2, 3),
        "outer_span_mm": [round(float(uv_max[0] - uv_min[0]), 3), round(float(uv_max[1] - uv_min[1]), 3)],
        "opening_count": int(opening_count),
        "loops_2d": loops_2d,
    }
    return wall_tris_2d, footprint


def _triangles_overlap_2d(tri_a, tri_b, tol=1e-3):
    """True when two 2D triangles strictly overlap by more than ``tol`` (SAT)."""
    for tri in (tri_a, tri_b):
        for i in range(3):
            edge = tri[(i + 1) % 3] - tri[i]
            length = float(np.hypot(edge[0], edge[1]))
            if length <= 1e-12:
                return False
            nx, ny = -edge[1] / length, edge[0] / length
            pa = tri_a[:, 0] * nx + tri_a[:, 1] * ny
            pb = tri_b[:, 0] * nx + tri_b[:, 1] * ny
            if min(float(pa.max()), float(pb.max())) - max(float(pa.min()), float(pb.min())) <= tol:
                return False
    return True


def _clip_triangles_behind_plane(tri_pts, z_vals, plane_z):
    """Clip 3D triangles to the half-space ``z <= plane_z``; return (C, 3, 3) array."""
    inside = z_vals <= plane_z
    count = inside.sum(axis=1)
    chunks = []
    full = count == 3
    if np.any(full):
        chunks.append(tri_pts[full])
    partial = np.flatnonzero((count == 1) | (count == 2))
    if len(partial):
        extra = []
        for idx in partial:
            pts = tri_pts[idx]
            zs = z_vals[idx]
            ins = inside[idx]
            in_i = np.flatnonzero(ins)
            out_i = np.flatnonzero(~ins)
            if len(in_i) == 1:
                a = pts[in_i[0]]
                za = zs[in_i[0]]
                b, c = pts[out_i[0]], pts[out_i[1]]
                zb, zc = zs[out_i[0]], zs[out_i[1]]
                ab = a + ((plane_z - za) / (zb - za)) * (b - a)
                ac = a + ((plane_z - za) / (zc - za)) * (c - a)
                extra.append([a, ab, ac])
            else:
                a, b = pts[in_i[0]], pts[in_i[1]]
                za, zb = zs[in_i[0]], zs[in_i[1]]
                c = pts[out_i[0]]
                zc = zs[out_i[0]]
                ac = a + ((plane_z - za) / (zc - za)) * (c - a)
                bc = b + ((plane_z - zb) / (zc - zb)) * (c - b)
                extra.append([a, b, bc])
                extra.append([a, bc, ac])
        chunks.append(np.asarray(extra, dtype=float))
    return np.concatenate(chunks, axis=0) if chunks else np.empty((0, 3, 3), dtype=float)


def _check_backing_interference(
    points, triangles, owners, faces_by_id, instance_names, clamped_id, origin, x, y, axis, wall_tris_2d,
    *, z_tol=0.025, overlap_tol=1e-3,
):
    """Reject non-clamped assembly bodies extending behind the wall into the modeled backing footprint."""
    if clamped_id is None or not len(wall_tris_2d):
        return
    basis = np.column_stack((x, y))
    w_min = wall_tris_2d.min(axis=1)
    w_max = wall_tris_2d.max(axis=1)
    box_min = w_min.min(axis=0)
    box_max = w_max.max(axis=0)
    span = np.maximum(box_max - box_min, 1e-6)

    # Spatial grid over the backing footprint eliminates empty opening cells in O(1).
    grid_n = 48
    cell_size = span / grid_n
    grid = {}
    w_lo = np.clip(np.floor((w_min - box_min) / cell_size).astype(int), 0, grid_n - 1)
    w_hi = np.clip(np.floor((w_max - box_min) / cell_size).astype(int), 0, grid_n - 1)
    for idx in range(len(wall_tris_2d)):
        for gx in range(int(w_lo[idx, 0]), int(w_hi[idx, 0]) + 1):
            for gy in range(int(w_lo[idx, 1]), int(w_hi[idx, 1]) + 1):
                grid.setdefault((gx, gy), []).append(idx)

    for other_id, other_name in instance_names.items():
        if other_id == clamped_id:
            continue
        other_faces = [fid for fid, face in faces_by_id.items() if face.get("instance_id") == other_id]
        if not other_faces:
            continue
        other_tris = triangles[np.isin(owners, other_faces)]
        if not len(other_tris):
            continue
        tri_pts = points[other_tris]
        z_vals = (tri_pts - origin) @ axis
        behind = z_vals.min(axis=1) < -z_tol
        if not np.any(behind):
            continue
        clipped_3d = _clip_triangles_behind_plane(tri_pts[behind], z_vals[behind], -z_tol)
        if not len(clipped_3d):
            continue
        clipped_2d = (clipped_3d - origin) @ basis
        c_min = clipped_2d.min(axis=1)
        c_max = clipped_2d.max(axis=1)
        in_box = np.all(np.minimum(c_max, box_max) - np.maximum(c_min, box_min) > overlap_tol, axis=1)
        if not np.any(in_box):
            continue
        clipped_2d = clipped_2d[in_box]
        c_min = c_min[in_box]
        c_max = c_max[in_box]
        c_lo = np.clip(np.floor((c_min - box_min) / cell_size).astype(int), 0, grid_n - 1)
        c_hi = np.clip(np.floor((c_max - box_min) / cell_size).astype(int), 0, grid_n - 1)

        for t_idx in range(len(clipped_2d)):
            tri_b = clipped_2d[t_idx]
            b_min, b_max = c_min[t_idx], c_max[t_idx]
            checked = set()
            for gx in range(int(c_lo[t_idx, 0]), int(c_hi[t_idx, 0]) + 1):
                for gy in range(int(c_lo[t_idx, 1]), int(c_hi[t_idx, 1]) + 1):
                    bucket = grid.get((gx, gy))
                    if not bucket:
                        continue
                    for w_idx in bucket:
                        if w_idx in checked:
                            continue
                        checked.add(w_idx)
                        if (
                            min(float(b_max[0]), float(w_max[w_idx, 0])) - max(float(b_min[0]), float(w_min[w_idx, 0])) <= overlap_tol
                            or min(float(b_max[1]), float(w_max[w_idx, 1])) - max(float(b_min[1]), float(w_min[w_idx, 1])) <= overlap_tol
                        ):
                            continue
                        if _triangles_overlap_2d(wall_tris_2d[w_idx], tri_b, tol=overlap_tol):
                            raise ValueError(
                                f"{other_name} extends behind the wall plane and interferes with the selected "
                                "backing footprint. Keep other bodies inside the wall opening or ahead of the backing plane."
                            )


def _resolve_clamped_body(model, spec, faces_by_id, *, check_screw_indices=None):
    assembly = model.get("assembly")
    if not assembly:
        return None, None, {}
    names = {item["id"]: item.get("name") or f"Body {item['id']}" for item in assembly.get("instances", [])}
    if not spec.backing_faces:
        raise ValueError("Select the backing surface, the complete screw hole, and the head seat.")
    if not set(spec.faces()) <= faces_by_id.keys():
        raise ValueError("Choose distinct backing surface, screw hole, and head seat faces on this part.")
    backing_bodies = {faces_by_id[fid].get("instance_id") for fid in spec.backing_faces}
    if len(backing_bodies) != 1 or None in backing_bodies:
        raise ValueError("All backing surface faces must belong to the same assembly body.")
    clamped_id = next(iter(backing_bodies))
    clamped_name = names.get(clamped_id, f"Body {clamped_id}")
    indices = range(len(spec.screws)) if check_screw_indices is None else check_screw_indices
    for idx in indices:
        screw = spec.screws[idx]
        for role_label, role_faces in (("screw hole", screw.bore_faces), ("head seat", screw.seat_faces)):
            if any(faces_by_id[fid].get("instance_id") != clamped_id for fid in role_faces):
                raise ValueError(
                    f"Screw {idx + 1} {role_label} faces must belong to {clamped_name}."
                )
    return clamped_id, clamped_name, names


def clamp_geometry(model, spec):
    faces = spec.faces()
    if len(set(faces)) != len(faces):
        raise ValueError("Each screw needs its own hole and head seat, separate from backing faces.")
    faces_by_id = {face["id"]: face for face in model["faces"]}
    clamped_id, clamped_name, instance_names = _resolve_clamped_body(model, spec, faces_by_id)
    points = np.asarray(model["points"])
    owners = np.asarray(model["face_ids"])
    triangles = np.asarray(model["triangles"])
    if clamped_id is not None:
        clamped_face_ids = [fid for fid, face in faces_by_id.items() if face.get("instance_id") == clamped_id]
        clamped_tris = triangles[np.isin(owners, clamped_face_ids)]
        clamped_points = points[np.unique(clamped_tris)] if len(clamped_tris) else np.empty((0, 3))
    else:
        clamped_points = points

    all_screws = [
        _screw_geometry(
            model, spec.backing_faces, screw,
            clamped_id=clamped_id, clamped_points=clamped_points,
            faces=faces_by_id, points=points, owners=owners, triangles=triangles,
        )
        for screw in spec.screws
    ]
    hardware = dict(all_screws[0])
    hardware["screws"] = all_screws

    origin = np.asarray(hardware["origin_mm"])
    x = np.asarray(hardware["x"])
    y = np.asarray(hardware["y"])
    axis = np.asarray(hardware["axis"])
    backing_tris_2d, footprint = _backing_footprint(
        points, triangles, owners, spec.backing_faces, origin, x, y, all_screws,
    )
    _check_backing_interference(
        points, triangles, owners, faces_by_id, instance_names, clamped_id,
        origin, x, y, axis, backing_tris_2d,
    )
    hardware["clamped_instance_id"] = clamped_id
    hardware["clamped_body_name"] = clamped_name
    hardware["backing_footprint"] = footprint
    return hardware


def preview_screw_geometry(model, spec, screw_index=0):
    """Resolve one screw in a ScrewMount for live setup preview (tolerating incomplete sibling screws)."""
    if not spec.screws or screw_index < 0 or screw_index >= len(spec.screws):
        raise ValueError("Select a valid screw to preview.")
    target_screw = spec.screws[screw_index]
    faces_by_id = {face["id"]: face for face in model["faces"]}
    clamped_id, clamped_name, instance_names = _resolve_clamped_body(
        model, spec, faces_by_id, check_screw_indices=(screw_index,),
    )
    points = np.asarray(model["points"])
    owners = np.asarray(model["face_ids"])
    triangles = np.asarray(model["triangles"])
    if clamped_id is not None:
        clamped_face_ids = [fid for fid, face in faces_by_id.items() if face.get("instance_id") == clamped_id]
        clamped_tris = triangles[np.isin(owners, clamped_face_ids)]
        clamped_points = points[np.unique(clamped_tris)] if len(clamped_tris) else np.empty((0, 3))
    else:
        clamped_points = points

    hardware = _screw_geometry(
        model, spec.backing_faces, target_screw,
        clamped_id=clamped_id, clamped_points=clamped_points,
        faces=faces_by_id, points=points, owners=owners, triangles=triangles,
    )
    resolved_for_footprint = [hardware]
    for idx, other in enumerate(spec.screws):
        if idx == screw_index or not (other.bore_faces and other.seat_faces):
            continue
        try:
            resolved_for_footprint.append(_screw_geometry(
                model, spec.backing_faces, other,
                clamped_id=clamped_id, clamped_points=clamped_points,
                faces=faces_by_id, points=points, owners=owners, triangles=triangles,
            ))
        except ValueError:
            pass
    origin = np.asarray(hardware["origin_mm"])
    x = np.asarray(hardware["x"])
    y = np.asarray(hardware["y"])
    axis = np.asarray(hardware["axis"])
    backing_tris_2d, footprint = _backing_footprint(
        points, triangles, owners, spec.backing_faces, origin, x, y, resolved_for_footprint,
    )
    _check_backing_interference(
        points, triangles, owners, faces_by_id, instance_names, clamped_id,
        origin, x, y, axis, backing_tris_2d,
    )
    hardware["clamped_instance_id"] = clamped_id
    hardware["clamped_body_name"] = clamped_name
    hardware["backing_footprint"] = footprint
    return hardware


def find_matching_screws(model, spec, reference_hardware=None, *, screw_index=0, exclude_faces=()):
    """Find unassigned holes on the mounted body matching the selected screw's bore and seat."""
    ref_screw = spec.screws[screw_index]
    hardware = reference_hardware if reference_hardware is not None else preview_screw_geometry(model, spec, screw_index)
    faces_by_id = {face["id"]: face for face in model["faces"]}
    clamped_id = hardware.get("clamped_instance_id")
    used = set(spec.faces()) | {int(f) for f in exclude_faces}
    points = np.asarray(model["points"], dtype=float)
    owners = np.asarray(model["face_ids"])
    triangles = np.asarray(model["triangles"])

    if clamped_id is not None:
        clamped_face_ids = [fid for fid, face in faces_by_id.items() if face.get("instance_id") == clamped_id]
        clamped_tris = triangles[np.isin(owners, clamped_face_ids)]
        clamped_points = points[np.unique(clamped_tris)] if len(clamped_tris) else np.empty((0, 3))
    else:
        clamped_face_ids = list(faces_by_id.keys())
        clamped_points = points

    def _certify_mount_candidate(bore_faces, seat_faces):
        candidate = MountScrew(
            family=ref_screw.family,
            bore_faces=bore_faces,
            seat_faces=seat_faces,
            force_n=ref_screw.force_n,
            nominal_size=ref_screw.nominal_size,
            shank_mm=ref_screw.shank_mm,
            head_mm=ref_screw.head_mm,
            angle_deg=ref_screw.angle_deg,
            seating_offset_mm=ref_screw.seating_offset_mm,
        )
        return _screw_geometry(
            model,
            spec.backing_faces,
            candidate,
            clamped_id=clamped_id,
            clamped_points=clamped_points,
            faces=faces_by_id,
            points=points,
            owners=owners,
            triangles=triangles,
        )

    candidates = find_matching_screw_features(
        model,
        hardware,
        ref_screw,
        candidate_face_ids=clamped_face_ids,
        exclude_faces=used,
        min_z=-0.05,
        min_flat_seat_z=0.025,
        validate_candidate=_certify_mount_candidate,
        faces=faces_by_id,
        points=points,
        owners=owners,
        triangles=triangles,
    )
    matches = [candidate.to_dict() for candidate in candidates]

    if len(matches) > 1:
        (umin, umax), (vmin, vmax) = hardware["wall_extents_mm"]
        cu, cv = 0.5 * (umin + umax), 0.5 * (vmin + vmax)
        ref_ang = float(np.arctan2(-cv, -cu))
        matches.sort(key=lambda m: (ref_ang - float(np.arctan2(m["v"] - cv, m["u"] - cu))) % (2.0 * np.pi))
    return matches


def _screw_geometry(
    model, wall_faces, spec, *, clamped_id=None, clamped_points=None,
    faces=None, points=None, owners=None, triangles=None,
):
    faces = faces if faces is not None else {face["id"]: face for face in model["faces"]}
    ids = wall_faces + spec.bore_faces + spec.seat_faces
    if not all((wall_faces, spec.bore_faces, spec.seat_faces)):
        raise ValueError("Select the wall face, the complete screw bore, and the head seat.")
    if len(set(ids)) != len(ids) or not set(ids) <= faces.keys():
        raise ValueError("Choose distinct wall, bore, and head seat faces on this part.")
    points = points if points is not None else np.asarray(model["points"])
    owners = owners if owners is not None else np.asarray(model["face_ids"])
    triangles = triangles if triangles is not None else np.asarray(model["triangles"])
    body_points = points if clamped_points is None else clamped_points

    empty_error = "A selected clamp surface has no preview triangles."
    if any(faces[i]["type"] != "Plane" for i in wall_faces):
        raise ValueError("Choose a flat face for the wall contact.")
    kinds = {faces[i]["type"] for i in spec.seat_faces}
    if kinds not in ({"Plane"}, {"Cone"}):
        raise ValueError("Choose one flat annular seat or one conical countersink.")
    cylinder = measure_connected_cylinder(
        model, spec.bore_faces, feature_label="mounting bore",
        faces=faces, points=points, triangles=triangles, owners=owners,
    )
    wall, seat, bore = (
        face_patch_points(model, group, points=points, triangles=triangles, owners=owners, empty_error=empty_error)
        for group in (wall_faces, spec.seat_faces, spec.bore_faces)
    )
    origin = cylinder.ends[0].copy()
    axis = cylinder.axis.copy()
    if (seat.mean(axis=0) - wall.mean(axis=0)) @ axis < 0:
        axis = -axis
    origin += ((wall.mean(axis=0) - origin) @ axis) * axis
    if np.max(np.abs((wall - origin) @ axis)) > 0.025:
        raise ValueError("Wall faces must share a plane square to the screw bore.")
    if len(body_points) and np.min((body_points - origin) @ axis) < -.025:
        raise ValueError(
            "The clamped body extends behind the selected wall plane. Select the outer backing face."
            if clamped_id is not None
            else "The part extends behind the selected wall plane. Select the outer backing face."
        )
    z = (seat - origin) @ axis
    if z.min() < -0.025 or z.max() <= 0.025:
        raise ValueError("The head seat must be on the part side of the wall.")

    feature = measure_bore_and_seat(
        model,
        spec.bore_faces,
        spec.seat_faces,
        cylinder=cylinder,
        origin=origin,
        axis=axis,
        seat_label="head seat",
        bore_label="screw bore",
        faces=faces,
        points=points,
        owners=owners,
        triangles=triangles,
        bore_points=bore,
        seat_points=seat,
        require_full_coverage=True,
        empty_error=empty_error,
    )
    resolved = resolve_screw_for_feature(feature, spec)
    result = resolved.to_dict()
    result["wall_extents_mm"] = [
        (float(v.min()), float(v.max()))
        for v in ((wall - origin) @ feature.x, (wall - origin) @ feature.y)
    ]
    return result
