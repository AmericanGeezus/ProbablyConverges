"""Deformable-to-deformable assembly fasteners (bolts and locating pins).

Owns the physical fastener specification, CAD feature grouping/pairing for
batch editing, geometric/hardware resolution (reusing ``pc.cad_features`` and
``pc.hardware`` without wall-clamp assumptions), physical-location
deduplication, and explicit load-path/assumption metadata.

Each fastener links two deformable bodies across a contact interface:
- ``threaded_hole``: bolt head bears on the through body's head seat and
  threads into the receiver bore (heat-set insert pocket or directly tapped
  hole use the same effective engagement; thread geometry, insert mechanics,
  and pullout are not modeled).
- ``pin_slot``: locating pin bears laterally between the clearance bore and
  receiver bore with free frictionless axial sliding and no threaded clamping.
"""

from __future__ import annotations

from typing import Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from .cad_features import (
    face_patch_points,
    measure_axis_coverage,
    measure_bore_and_seat,
    measure_connected_cylinder,
)
from .frames import min_component_frame
from .hardware import (
    BORE_CLEARANCE_TOL_MM,
    ScrewFamily,
    ScrewHardwareSpec,
    resolve_screw_for_feature,
    screw_catalogue,
    screw_dimension_source,
)

ReceiverRole = Literal["threaded_hole", "pin_slot"]

COAXIAL_DOT_MIN = 0.995
PARALLEL_AXIS_DOT_MIN = 0.995
DEFAULT_PRELOAD_BASIS = (
    "Assumed axial preload; thread friction, torque-tension scatter, "
    "insert mechanics, and pullout are not modeled."
)
THREADED_HOLE_ASSUMPTIONS = (
    "Same effective threaded engagement is used for heat-set insert pockets and "
    "directly tapped plastic; measured receiver bore diameter is reported "
    "independently of nominal thread size and does not certify insert fit. "
    "Thread geometry, insert retention mechanics, pullout, radial clearance play, "
    "and bolt-head slip are not modeled."
)
PIN_SLOT_ASSUMPTIONS = (
    "Pin locates and bears laterally without threaded clamping or axial preload. "
    "Axial motion along the pin axis is completely free (frictionless sliding) "
    "and twist/tilt rotations are uncoupled at the shear plane."
)
PIN_SLOT_UNRESOLVED = (
    "Unresolved pin behaviors not modeled: radial clearance deadband before pin "
    "contact, unilateral half-bore bearing distribution, axial shank friction, "
    "and single-axis transverse sliding in elongated non-circular pin slots "
    "(cylindrical pin receivers constrain both transverse directions equally)."
)


def _clean_face_ids(values: list[int], label: str) -> list[int]:
    cleaned = [int(v) for v in values]
    if any(v <= 0 for v in cleaned):
        raise ValueError(f"{label} face IDs must be positive integers.")
    if len(set(cleaned)) != len(cleaned):
        raise ValueError(f"List each {label} face at most once per fastener.")
    return cleaned


class AssemblyFastener(ScrewHardwareSpec):
    """One deformable-to-deformable fastener across an assembly contact interface."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    id: str = Field(min_length=1, max_length=64)
    label: str | None = Field(default=None, max_length=80)
    receiver_role: ReceiverRole = "threaded_hole"
    family: ScrewFamily = "metric"
    receiver_bore_faces: list[int] = Field(min_length=1, max_length=100)
    clearance_bore_faces: list[int] = Field(min_length=1, max_length=100)
    head_seat_faces: list[int] = Field(default_factory=list, max_length=100)
    preload_n: float | None = Field(default=None, ge=0, le=1e7)
    preload_basis: str = Field(default=DEFAULT_PRELOAD_BASIS, max_length=500)

    @model_validator(mode="after")
    def validate_fastener_fields(self):
        self.receiver_bore_faces = _clean_face_ids(self.receiver_bore_faces, "receiver bore")
        self.clearance_bore_faces = _clean_face_ids(self.clearance_bore_faces, "clearance bore")
        self.head_seat_faces = _clean_face_ids(self.head_seat_faces, "head seat")
        all_faces = self.receiver_bore_faces + self.clearance_bore_faces + self.head_seat_faces
        if len(set(all_faces)) != len(all_faces):
            raise ValueError(
                "Receiver bore, clearance bore, and head seat must use distinct faces."
            )
        if self.label is not None:
            cleaned = self.label.strip()
            self.label = cleaned or None
        self.preload_basis = (self.preload_basis or "").strip() or DEFAULT_PRELOAD_BASIS
        if self.receiver_role == "threaded_hole":
            if not self.head_seat_faces:
                raise ValueError(
                    "A threaded fastener requires at least one head seat face on the through body."
                )
        else:
            if self.preload_n is not None and self.preload_n > 0:
                raise ValueError(
                    "Pin slots locate and bear without threaded clamping; "
                    "remove axial preload or choose Threaded hole."
                )
            self.preload_n = 0.0
        return self

    def all_faces(self) -> list[int]:
        return list(self.receiver_bore_faces) + list(self.clearance_bore_faces) + list(self.head_seat_faces)


def fastener_faces(connections) -> list[int]:
    """Return all CAD face IDs referenced by fasteners across ``connections``."""
    faces: list[int] = []
    for entry in connections or ():
        fasteners = (
            entry.get("fasteners")
            if isinstance(entry, dict)
            else getattr(entry, "fasteners", None)
        ) or ()
        for fastener in fasteners:
            if isinstance(fastener, dict):
                for key in ("receiver_bore_faces", "clearance_bore_faces", "head_seat_faces"):
                    faces.extend(fastener.get(key) or ())
            else:
                faces.extend(fastener.all_faces())
    return list(dict.fromkeys(int(f) for f in faces))


def has_preloaded_fasteners(connections) -> bool:
    """True when any contact connection contains a threaded fastener with positive preload."""
    for entry in connections or ():
        behavior = entry.get("behavior") if isinstance(entry, dict) else getattr(entry, "behavior", None)
        if behavior != "contact":
            continue
        fasteners = (
            entry.get("fasteners")
            if isinstance(entry, dict)
            else getattr(entry, "fasteners", None)
        ) or ()
        for fastener in fasteners:
            role = (
                fastener.get("receiver_role", "threaded_hole")
                if isinstance(fastener, dict)
                else fastener.receiver_role
            )
            preload = (
                fastener.get("preload_n")
                if isinstance(fastener, dict)
                else fastener.preload_n
            )
            if role == "threaded_hole" and (preload or 0) > 0:
                return True
    return False


def _endpoint_dict(pair, key: str) -> dict:
    ref = pair[key] if isinstance(pair, dict) else getattr(pair, key)
    if isinstance(ref, dict):
        return {"instance_id": int(ref["instance_id"]), "face_id": int(ref["face_id"])}
    return {"instance_id": int(ref.instance_id), "face_id": int(ref.face_id)}


def _canonical_pair_key_from_refs(primary_ref: dict, secondary_ref: dict) -> str:
    a = (int(primary_ref["instance_id"]), int(primary_ref["face_id"]))
    b = (int(secondary_ref["instance_id"]), int(secondary_ref["face_id"]))
    left, right = sorted((a, b))
    return f"{left[0]}:{left[1]}<->{right[0]}:{right[1]}"


def _plane_axis_intersection(plane_point, plane_normal, line_point, line_axis) -> np.ndarray:
    """Intersect a 3D line with a mating plane, falling back to midpoint projection."""
    p0 = np.asarray(plane_point, dtype=float)
    n = np.asarray(plane_normal, dtype=float)
    n_len = float(np.linalg.norm(n))
    l0 = np.asarray(line_point, dtype=float)
    d = np.asarray(line_axis, dtype=float)
    if n_len > 1e-12:
        n = n / n_len
        denom = float(n @ d)
        if abs(denom) > 1e-6:
            t = float((p0 - l0) @ n) / denom
            return l0 + t * d
    return l0.copy()


def _radial_axis_offset_mm(point_a, point_b, axis) -> float:
    rel = np.asarray(point_b, dtype=float) - np.asarray(point_a, dtype=float)
    axial = float(rel @ axis) * axis
    return float(np.linalg.norm(rel - axial))


def _resolve_pin_dimensions(
    clearance_diameter_mm: float,
    spec: AssemblyFastener,
) -> tuple[str, float, list[str], bool]:
    """Resolve pin shank diameter against the clearance bore without head-seat checks."""
    catalogue = screw_catalogue(spec.family)
    compatible = [
        entry
        for entry in catalogue
        if entry.shank_mm <= clearance_diameter_mm + BORE_CLEARANCE_TOL_MM
    ]
    if spec.nominal_size:
        default = next((entry for entry in catalogue if entry.nominal == spec.nominal_size), None)
        if default is None:
            raise ValueError("Choose a nominal size from this hardware family.")
    else:
        default = compatible[-1] if compatible else None

    if default is None and spec.shank_mm is None:
        raise ValueError(
            "No supported nominal pin diameter fits this clearance bore. Enter a custom shank diameter."
        )
    name = default.nominal if default is not None else "Custom"
    shank = float(spec.shank_mm) if spec.shank_mm is not None else float(default.shank_mm)
    if shank > clearance_diameter_mm + BORE_CLEARANCE_TOL_MM:
        raise ValueError(
            f"Pin shank ({shank:.2f} mm) does not fit through the {clearance_diameter_mm:.2f} mm clearance bore."
        )
    return name, shank, [entry.nominal for entry in compatible], spec.shank_mm is not None


def resolve_single_fastener(
    model,
    fastener: AssemblyFastener | dict,
    *,
    primary_ref: dict,
    secondary_ref: dict,
    faces=None,
    points=None,
    owners=None,
    triangles=None,
    require_explicit_preload: bool = False,
) -> dict:
    """Measure CAD features and resolve hardware for one deformable-to-deformable fastener."""
    spec = (
        fastener
        if isinstance(fastener, AssemblyFastener)
        else AssemblyFastener.model_validate(fastener)
    )
    faces_by_id = faces if faces is not None else {face["id"]: face for face in model["faces"]}
    pts = np.asarray(model["points"], dtype=float) if points is None else np.asarray(points, dtype=float)
    face_owners = np.asarray(model["face_ids"]) if owners is None else np.asarray(owners)
    tris = np.asarray(model["triangles"], dtype=int) if triangles is None else np.asarray(triangles, dtype=int)

    all_selected = spec.all_faces()
    missing = [fid for fid in all_selected if fid not in faces_by_id]
    if missing:
        raise ValueError(f"Fastener {spec.id} references unknown CAD face(s): {missing}.")

    contact_faces = {int(primary_ref["face_id"]), int(secondary_ref["face_id"])}
    overlap = sorted(contact_faces & set(all_selected))
    if overlap:
        raise ValueError(
            f"Fastener {spec.id} cannot reuse mating contact face(s) {overlap} as a bore or head seat."
        )

    rec_bodies = {faces_by_id[fid].get("instance_id") for fid in spec.receiver_bore_faces}
    if len(rec_bodies) != 1 or None in rec_bodies:
        raise ValueError(f"Fastener {spec.id} receiver bore faces must belong to one assembly body.")
    clr_bodies = {
        faces_by_id[fid].get("instance_id")
        for fid in (*spec.clearance_bore_faces, *spec.head_seat_faces)
    }
    if len(clr_bodies) != 1 or None in clr_bodies:
        raise ValueError(
            f"Fastener {spec.id} clearance bore and head seat faces must belong to one assembly body."
        )
    receiver_instance_id = int(next(iter(rec_bodies)))
    through_instance_id = int(next(iter(clr_bodies)))
    expected_bodies = {int(primary_ref["instance_id"]), int(secondary_ref["instance_id"])}
    if {receiver_instance_id, through_instance_id} != expected_bodies:
        raise ValueError(
            f"Fastener {spec.id} must join the two bodies of its contact interface "
            f"({sorted(expected_bodies)}), not bodies {sorted({receiver_instance_id, through_instance_id})}."
        )

    # Measure receiver bore independently of nominal fastener size (e.g., 4.2 mm heat-set pocket for M3).
    rec_cyl = measure_connected_cylinder(
        model,
        spec.receiver_bore_faces,
        feature_label="receiver bore",
        faces=faces_by_id,
        points=pts,
        triangles=tris,
        owners=face_owners,
    )
    rec_pts = face_patch_points(
        model,
        spec.receiver_bore_faces,
        points=pts,
        triangles=tris,
        owners=face_owners,
        empty_error="The selected receiver bore has no preview surface.",
    )
    rec_mid = 0.5 * (rec_cyl.ends[0] + rec_cyl.ends[1])
    rec_x, rec_y, rec_axis = min_component_frame(rec_cyl.axis, x_rule="seed_cross_axis")
    rec_cov = measure_axis_coverage(rec_pts, rec_mid, rec_x, rec_y)
    if not rec_cov.is_complete:
        raise ValueError(
            f"Fastener {spec.id} receiver bore {spec.receiver_bore_faces} is incomplete; "
            "select all split cylindrical faces around the receiving hole."
        )

    notices: list[str] = []
    if spec.receiver_role == "threaded_hole":
        if require_explicit_preload and spec.preload_n is None:
            raise ValueError(
                f"Specify an explicit axial preload (0 N or greater) for threaded fastener {spec.id}."
            )
        feature = measure_bore_and_seat(
            model,
            spec.clearance_bore_faces,
            spec.head_seat_faces,
            feature_label="clearance bore",
            seat_label="head seat",
            bore_label="clearance bore",
            faces=faces_by_id,
            points=pts,
            triangles=tris,
            owners=face_owners,
        )
        hardware = resolve_screw_for_feature(feature, spec)
        axis = feature.axis.copy()
        clr_mid = 0.5 * (feature.cylinder.ends[0] + feature.cylinder.ends[1])
        if abs(float(axis @ rec_cyl.axis)) < COAXIAL_DOT_MIN:
            raise ValueError(
                f"Fastener {spec.id} receiver bore and clearance bore are not coaxial."
            )
        if float((clr_mid - rec_mid) @ axis) <= 0.0:
            raise ValueError(
                f"Fastener {spec.id} head seat must lie on the far side of the through body "
                "away from the receiving hole."
            )
        radial_offset = _radial_axis_offset_mm(feature.origin_mm, rec_mid, axis)
        offset_tol = max(0.5, 0.5 * abs(rec_cyl.diameter_mm - feature.cylinder.diameter_mm) + 0.25)
        if radial_offset > offset_tol:
            raise ValueError(
                f"Fastener {spec.id} receiver bore and clearance bore axes are offset by "
                f"{radial_offset:.2f} mm (exceeds {offset_tol:.2f} mm alignment tolerance)."
            )
        x_vec, y_vec = feature.x.copy(), feature.y.copy()
        clearance_diameter = float(feature.cylinder.diameter_mm)
        clearance_length = float(feature.cylinder.length_mm)
        shank_diameter = float(hardware.shank_diameter_mm)
        head_diameter = float(hardware.head_diameter_mm)
        seat_diameters = [float(hardware.seat_diameters_mm[0]), float(hardware.seat_diameters_mm[1])]
        seat_point = hardware.seat_point_mm.copy()
        seat_kind = feature.seat.kind
        seat_angle_deg = hardware.seat_angle_deg
        head_angle_deg = hardware.head_angle_deg
        nominal = hardware.nominal
        nominal_choices = list(hardware.nominal_choices)
        custom_dimensions = hardware.custom_dimensions
        dimension_source = hardware.dimension_source
        notices.extend(hardware.notices)
        effective_length = max(float((seat_point - rec_mid) @ axis), shank_diameter)
        preload_n = float(spec.preload_n) if spec.preload_n is not None else None
        assumptions = [THREADED_HOLE_ASSUMPTIONS]
        if preload_n == 0.0:
            assumptions.append(
                "Zero axial preload (snug unpreloaded bolt): bolt resists axial separation "
                "and transverse shear without initial clamping compression."
            )
    else:
        clr_cyl = measure_connected_cylinder(
            model,
            spec.clearance_bore_faces,
            feature_label="clearance bore",
            faces=faces_by_id,
            points=pts,
            triangles=tris,
            owners=face_owners,
        )
        clr_pts = face_patch_points(
            model,
            spec.clearance_bore_faces,
            points=pts,
            triangles=tris,
            owners=face_owners,
            empty_error="The selected clearance bore has no preview surface.",
        )
        clr_mid = 0.5 * (clr_cyl.ends[0] + clr_cyl.ends[1])
        axis = clr_cyl.axis.copy()
        if float((clr_mid - rec_mid) @ axis) < 0.0:
            axis = -axis
        if abs(float(axis @ rec_cyl.axis)) < COAXIAL_DOT_MIN:
            raise ValueError(
                f"Fastener {spec.id} receiver bore and clearance bore are not coaxial."
            )
        x_vec, y_vec, axis = min_component_frame(axis, x_rule="seed_cross_axis")
        clr_cov = measure_axis_coverage(clr_pts, clr_mid, x_vec, y_vec)
        if not clr_cov.is_complete:
            raise ValueError(
                f"Fastener {spec.id} clearance bore {spec.clearance_bore_faces} is incomplete; "
                "select all split cylindrical faces around the through hole."
            )
        radial_offset = _radial_axis_offset_mm(clr_mid, rec_mid, axis)
        offset_tol = max(0.5, 0.5 * abs(rec_cyl.diameter_mm - clr_cyl.diameter_mm) + 0.25)
        if radial_offset > offset_tol:
            raise ValueError(
                f"Fastener {spec.id} receiver bore and clearance bore axes are offset by "
                f"{radial_offset:.2f} mm (exceeds {offset_tol:.2f} mm alignment tolerance)."
            )
        nominal, shank_diameter, nominal_choices, custom_dimensions = _resolve_pin_dimensions(
            clr_cyl.diameter_mm, spec
        )
        clearance_diameter = float(clr_cyl.diameter_mm)
        clearance_length = float(clr_cyl.length_mm)
        head_diameter = None
        seat_diameters = None
        seat_point = None
        seat_kind = None
        seat_angle_deg = None
        head_angle_deg = None
        dimension_source = screw_dimension_source(spec.family, conical=False)
        effective_length = max(float((clr_mid - rec_mid) @ axis), shank_diameter)
        preload_n = 0.0
        assumptions = [PIN_SLOT_ASSUMPTIONS, PIN_SLOT_UNRESOLVED]

    primary_face = faces_by_id.get(int(primary_ref["face_id"]), {})
    plane_point = primary_face.get("center") or (0.5 * (rec_mid + clr_mid))
    plane_normal = primary_face.get("outward_normal") or axis
    interface_point = _plane_axis_intersection(plane_point, plane_normal, clr_mid, axis)

    # Note measured receiver vs nominal difference informatively (never as an error or fit certification).
    if rec_cyl.diameter_mm > shank_diameter + 0.3:
        notices.append(
            f"Measured receiver bore is Ø{rec_cyl.diameter_mm:.2f} mm for nominal {nominal} "
            f"(Ø{shank_diameter:.2f} mm shank)—consistent with an insert pocket or oversized hole; "
            "insert fit and pullout are not certified from bore diameter."
        )

    return {
        "id": spec.id,
        "label": spec.label or spec.id,
        "pair_key": _canonical_pair_key_from_refs(primary_ref, secondary_ref),
        "primaryFaceRef": dict(primary_ref),
        "secondaryFaceRef": dict(secondary_ref),
        "receiver_role": spec.receiver_role,
        "family": spec.family,
        "nominal": nominal,
        "nominal_choices": nominal_choices,
        "custom_dimensions": custom_dimensions,
        "dimension_source": dimension_source,
        "through_instance_id": through_instance_id,
        "receiver_instance_id": receiver_instance_id,
        "receiver_bore_faces": list(spec.receiver_bore_faces),
        "clearance_bore_faces": list(spec.clearance_bore_faces),
        "head_seat_faces": list(spec.head_seat_faces),
        "receiver_bore_diameter_mm": float(rec_cyl.diameter_mm),
        "receiver_engagement_mm": float(rec_cyl.length_mm),
        "clearance_bore_diameter_mm": clearance_diameter,
        "clearance_bore_length_mm": clearance_length,
        "shank_diameter_mm": shank_diameter,
        "head_diameter_mm": head_diameter,
        "seat_kind": seat_kind,
        "seat_diameters_mm": seat_diameters,
        "seat_angle_deg": seat_angle_deg,
        "head_angle_deg": head_angle_deg,
        "radial_axis_offset_mm": float(radial_offset),
        "effective_length_mm": float(effective_length),
        "interface_point_mm": interface_point.tolist(),
        "receiver_midpoint_mm": rec_mid.tolist(),
        "clearance_midpoint_mm": clr_mid.tolist(),
        "seat_point_mm": seat_point.tolist() if seat_point is not None else None,
        "axis": axis.tolist(),
        "x": x_vec.tolist(),
        "y": y_vec.tolist(),
        "preload_n": preload_n,
        "preload_basis": spec.preload_basis,
        "notices": notices,
        "assumptions": assumptions,
    }


def resolve_assembly_fasteners(
    model,
    connections,
    *,
    require_explicit_preload: bool = False,
) -> list[dict]:
    """Validate and resolve every fastener across all assembly connections.

    Rejects parallel bonded connections on fastened body pairs, duplicate face
    assignments, and duplicate physical mounting locations.
    """
    faces_by_id = {face["id"]: face for face in model["faces"]}
    pts = np.asarray(model["points"], dtype=float)
    face_owners = np.asarray(model["face_ids"])
    tris = np.asarray(model["triangles"], dtype=int)

    bonded_body_pairs = set()
    for entry in connections or ():
        behavior = entry["behavior"] if isinstance(entry, dict) else entry.behavior
        if behavior == "bonded":
            a = _endpoint_dict(entry, "primaryFaceRef")
            b = _endpoint_dict(entry, "secondaryFaceRef")
            bonded_body_pairs.add(frozenset((a["instance_id"], b["instance_id"])))

    resolved: list[dict] = []
    seen_ids: set[str] = set()
    used_faces: dict[int, str] = {}
    placed_locations: list[tuple[frozenset[int], np.ndarray, float, str]] = []

    for entry in connections or ():
        behavior = entry["behavior"] if isinstance(entry, dict) else entry.behavior
        fasteners = (
            entry.get("fasteners")
            if isinstance(entry, dict)
            else getattr(entry, "fasteners", None)
        ) or ()
        if not fasteners:
            continue
        if behavior != "contact":
            raise ValueError("Assembly fasteners require a push-only contact interface, not bonded.")
        primary_ref = _endpoint_dict(entry, "primaryFaceRef")
        secondary_ref = _endpoint_dict(entry, "secondaryFaceRef")
        body_pair = frozenset((primary_ref["instance_id"], secondary_ref["instance_id"]))
        if body_pair in bonded_body_pairs:
            raise ValueError(
                "Remove the parallel bonded connection between these bodies so the "
                "fastened contact interface can bear and separate."
            )
        for fastener in fasteners:
            item = resolve_single_fastener(
                model,
                fastener,
                primary_ref=primary_ref,
                secondary_ref=secondary_ref,
                faces=faces_by_id,
                points=pts,
                owners=face_owners,
                triangles=tris,
                require_explicit_preload=require_explicit_preload,
            )
            fid = item["id"]
            if fid in seen_ids:
                raise ValueError(f"Duplicate fastener ID {fid!r} in assembly setup.")
            seen_ids.add(fid)
            for face_id in (
                *item["receiver_bore_faces"],
                *item["clearance_bore_faces"],
                *item["head_seat_faces"],
            ):
                if face_id in used_faces:
                    raise ValueError(
                        f"Face {face_id} is assigned to both fastener {used_faces[face_id]} and {fid}."
                    )
                used_faces[face_id] = fid
            loc = np.asarray(item["interface_point_mm"], dtype=float)
            diam = float(item["clearance_bore_diameter_mm"])
            for prev_pair, prev_loc, prev_diam, prev_id in placed_locations:
                if prev_pair != body_pair:
                    continue
                dist = float(np.linalg.norm(loc - prev_loc))
                min_sep = max(0.5, 0.5 * min(diam, prev_diam))
                if dist <= min_sep:
                    raise ValueError(
                        f"Duplicate fastener assignment at the same physical mounting location: "
                        f"{fid} overlaps {prev_id} ({dist:.2f} mm apart)."
                    )
            placed_locations.append((body_pair, loc, diam, fid))
            resolved.append(item)
    return resolved


def _connected_face_groups(
    face_ids: list[int],
    *,
    triangles: np.ndarray,
    owners: np.ndarray,
) -> list[list[int]]:
    """Partition ``face_ids`` into mesh-connected groups (e.g. split bore halves)."""
    ordered = list(dict.fromkeys(int(f) for f in face_ids))
    if not ordered:
        return []
    face_verts: dict[int, set[int]] = {fid: set() for fid in ordered}
    mask = np.isin(owners, ordered)
    for owner, tri in zip(owners[mask], triangles[mask]):
        face_verts[int(owner)].update(int(v) for v in tri)

    n = len(ordered)
    rows, cols = [], []
    for i in range(n):
        vi = face_verts[ordered[i]]
        for j in range(i + 1, n):
            if vi & face_verts[ordered[j]]:
                rows.extend((i, j))
                cols.extend((j, i))
    graph = coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(n, n))
    count, labels = connected_components(graph, directed=False)
    groups: list[list[int]] = [[] for _ in range(count)]
    for idx, label in enumerate(labels):
        groups[int(label)].append(ordered[idx])
    for group in groups:
        group.sort()
    groups.sort(key=lambda g: g[0])
    return groups


def _group_cylindrical_holes(
    model,
    raw_face_ids: list[int],
    expected_instance_id: int,
    *,
    role_label: str,
    faces_by_id: dict,
    pts: np.ndarray,
    tris: np.ndarray,
    owners: np.ndarray,
) -> tuple[list[dict], list[str]]:
    """Group multi-selected cylindrical faces into discrete holes (counting split halves as one)."""
    issues: list[str] = []
    valid_ids: list[int] = []
    for fid in dict.fromkeys(int(f) for f in raw_face_ids):
        face = faces_by_id.get(fid)
        if not face:
            issues.append(f"{role_label} face {fid} does not exist on this model.")
            continue
        if face.get("instance_id") != expected_instance_id:
            issues.append(
                f"{role_label} face {fid} belongs to body {face.get('instance_id')}, "
                f"expected body {expected_instance_id}."
            )
            continue
        if face.get("type") != "Cylinder":
            issues.append(f"{role_label} face {fid} is {face.get('type')}, expected a cylindrical bore.")
            continue
        valid_ids.append(fid)

    holes: list[dict] = []
    for group in _connected_face_groups(valid_ids, triangles=tris, owners=owners):
        try:
            cyl = measure_connected_cylinder(
                model,
                group,
                feature_label=role_label.lower(),
                faces=faces_by_id,
                points=pts,
                triangles=tris,
                owners=owners,
            )
            patch_pts = face_patch_points(
                model, group, points=pts, triangles=tris, owners=owners
            )
            mid = 0.5 * (cyl.ends[0] + cyl.ends[1])
            x_vec, y_vec, axis = min_component_frame(cyl.axis, x_rule="seed_cross_axis")
            cov = measure_axis_coverage(patch_pts, mid, x_vec, y_vec)
            issue = (
                None
                if cov.is_complete
                else f"Incomplete split bore ({'+'.join(f'F{f}' for f in group)}) — select the remaining half-face(s)."
            )
            holes.append(
                {
                    "face_ids": group,
                    "diameter_mm": round(float(cyl.diameter_mm), 3),
                    "length_mm": round(float(cyl.length_mm), 3),
                    "midpoint_mm": mid.tolist(),
                    "axis": axis.tolist(),
                    "complete": bool(cov.is_complete),
                    "issue": issue,
                }
            )
        except ValueError as exc:
            holes.append(
                {
                    "face_ids": group,
                    "diameter_mm": None,
                    "length_mm": None,
                    "midpoint_mm": None,
                    "axis": None,
                    "complete": False,
                    "issue": str(exc),
                }
            )
    return holes, issues


def _group_head_seats(
    model,
    raw_face_ids: list[int],
    expected_instance_id: int,
    *,
    faces_by_id: dict,
    pts: np.ndarray,
    tris: np.ndarray,
    owners: np.ndarray,
) -> tuple[list[dict], list[str]]:
    """Group multi-selected head seat faces into discrete annular/conical seats."""
    issues: list[str] = []
    valid_ids: list[int] = []
    for fid in dict.fromkeys(int(f) for f in raw_face_ids):
        face = faces_by_id.get(fid)
        if not face:
            issues.append(f"Head seat face {fid} does not exist on this model.")
            continue
        if face.get("instance_id") != expected_instance_id:
            issues.append(
                f"Head seat face {fid} belongs to body {face.get('instance_id')}, "
                f"expected body {expected_instance_id}."
            )
            continue
        if face.get("type") not in ("Plane", "Cone"):
            issues.append(f"Head seat face {fid} is {face.get('type')}, expected a flat seat or countersink.")
            continue
        valid_ids.append(fid)

    seats: list[dict] = []
    for group in _connected_face_groups(valid_ids, triangles=tris, owners=owners):
        kinds = {faces_by_id[fid]["type"] for fid in group}
        patch_pts = face_patch_points(model, group, points=pts, triangles=tris, owners=owners)
        center = patch_pts.mean(axis=0)
        seats.append(
            {
                "face_ids": group,
                "kind": next(iter(kinds)) if len(kinds) == 1 else "Mixed",
                "center_mm": center.tolist(),
                "issue": None if len(kinds) == 1 else "Seat mixes flat and conical faces.",
            }
        )
    return seats, issues


def preview_fastener_batch(
    model,
    *,
    primary_face_ref: dict,
    secondary_face_ref: dict,
    receiver_instance_id: int,
    receiver_bore_faces: list[int],
    clearance_bore_faces: list[int],
    head_seat_faces: list[int],
    receiver_role: ReceiverRole = "threaded_hole",
    family: ScrewFamily = "metric",
    nominal_size: str | None = None,
    shank_mm: float | None = None,
    head_mm: float | None = None,
    angle_deg: float | None = None,
    seating_offset_mm: float | None = None,
    preload_n: float | None = None,
    preload_basis: str = DEFAULT_PRELOAD_BASIS,
    existing_connections: list[dict] = (),
    id_prefix: str = "F",
) -> dict:
    """Group split bore/seat faces, pair coaxial features, and resolve one batch edit.

    Reuses ``pc.cad_features`` and ``pc.hardware`` without pattern search or
    mirror detection—only the user's selected features are grouped and paired.
    """
    faces_by_id = {face["id"]: face for face in model["faces"]}
    pts = np.asarray(model["points"], dtype=float)
    face_owners = np.asarray(model["face_ids"])
    tris = np.asarray(model["triangles"], dtype=int)

    p_inst = int(primary_face_ref["instance_id"])
    s_inst = int(secondary_face_ref["instance_id"])
    if receiver_instance_id not in (p_inst, s_inst):
        raise ValueError("Receiver body must be one of the two bodies in this interface.")
    through_instance_id = s_inst if receiver_instance_id == p_inst else p_inst
    current_pair_key = _canonical_pair_key_from_refs(primary_face_ref, secondary_face_ref)

    rec_holes, rec_issues = _group_cylindrical_holes(
        model,
        receiver_bore_faces,
        receiver_instance_id,
        role_label="Receiver bore",
        faces_by_id=faces_by_id,
        pts=pts,
        tris=tris,
        owners=face_owners,
    )
    clr_holes, clr_issues = _group_cylindrical_holes(
        model,
        clearance_bore_faces,
        through_instance_id,
        role_label="Clearance bore",
        faces_by_id=faces_by_id,
        pts=pts,
        tris=tris,
        owners=face_owners,
    )
    seats, seat_issues = (
        _group_head_seats(
            model,
            head_seat_faces,
            through_instance_id,
            faces_by_id=faces_by_id,
            pts=pts,
            tris=tris,
            owners=face_owners,
        )
        if receiver_role == "threaded_hole"
        else ([], [])
    )

    issues = [*rec_issues, *clr_issues, *seat_issues]
    for hole in rec_holes:
        if hole["issue"]:
            issues.append(f"Receiver: {hole['issue']}")
    for hole in clr_holes:
        if hole["issue"]:
            issues.append(f"Clearance: {hole['issue']}")
    for seat in seats:
        if seat["issue"]:
            issues.append(f"Head seat: {seat['issue']}")

    # Collect faces and mounting locations already occupied by OTHER interfaces.
    other_faces: dict[int, str] = {}
    other_locations: list[tuple[frozenset[int], np.ndarray, float, str]] = []
    for conn in existing_connections or ():
        if conn.get("behavior") != "contact" or not conn.get("fasteners"):
            continue
        conn_key = _canonical_pair_key_from_refs(conn["primaryFaceRef"], conn["secondaryFaceRef"])
        if conn_key == current_pair_key:
            continue
        for item in conn.get("fasteners") or ():
            fid = item.get("id", "existing")
            for key in ("receiver_bore_faces", "clearance_bore_faces", "head_seat_faces"):
                for face_id in item.get(key) or ():
                    other_faces[int(face_id)] = fid
            try:
                resolved_other = resolve_single_fastener(
                    model,
                    item,
                    primary_ref=conn["primaryFaceRef"],
                    secondary_ref=conn["secondaryFaceRef"],
                    faces=faces_by_id,
                    points=pts,
                    owners=face_owners,
                    triangles=tris,
                )
                other_locations.append(
                    (
                        frozenset((resolved_other["through_instance_id"], resolved_other["receiver_instance_id"])),
                        np.asarray(resolved_other["interface_point_mm"], dtype=float),
                        float(resolved_other["clearance_bore_diameter_mm"]),
                        fid,
                    )
                )
            except ValueError:
                pass

    # Pair complete receiver bores with coaxial complete clearance bores (and head seats).
    used_clr: set[int] = set()
    used_seats: set[int] = set()
    paired: list[dict] = []
    unpaired_rec: list[dict] = []

    for rec_idx, rec in enumerate(rec_holes):
        if not rec["complete"] or rec["midpoint_mm"] is None or rec["axis"] is None:
            unpaired_rec.append(rec)
            continue
        rec_mid = np.asarray(rec["midpoint_mm"], dtype=float)
        rec_axis = np.asarray(rec["axis"], dtype=float)

        best_clr_idx = None
        best_clr_offset = float("inf")
        for clr_idx, clr in enumerate(clr_holes):
            if clr_idx in used_clr or not clr["complete"] or clr["midpoint_mm"] is None:
                continue
            clr_axis = np.asarray(clr["axis"], dtype=float)
            if abs(float(rec_axis @ clr_axis)) < COAXIAL_DOT_MIN:
                continue
            clr_mid = np.asarray(clr["midpoint_mm"], dtype=float)
            offset = _radial_axis_offset_mm(rec_mid, clr_mid, rec_axis)
            tol = max(0.5, 0.5 * abs(rec["diameter_mm"] - clr["diameter_mm"]) + 0.25)
            if offset <= tol and offset < best_clr_offset:
                best_clr_offset = offset
                best_clr_idx = clr_idx

        if best_clr_idx is None:
            unpaired_rec.append(rec)
            continue
        clr = clr_holes[best_clr_idx]
        used_clr.add(best_clr_idx)

        matched_seat = None
        if receiver_role == "threaded_hole":
            clr_mid = np.asarray(clr["midpoint_mm"], dtype=float)
            clr_axis = np.asarray(clr["axis"], dtype=float)
            if float((clr_mid - rec_mid) @ clr_axis) < 0:
                clr_axis = -clr_axis
            best_seat_idx = None
            best_seat_offset = float("inf")
            for seat_idx, seat in enumerate(seats):
                if seat_idx in used_seats or seat["issue"]:
                    continue
                seat_center = np.asarray(seat["center_mm"], dtype=float)
                if float((seat_center - rec_mid) @ clr_axis) <= 0:
                    continue
                offset = _radial_axis_offset_mm(clr_mid, seat_center, clr_axis)
                if offset <= max(0.75, 0.5 * clr["diameter_mm"]) and offset < best_seat_offset:
                    best_seat_offset = offset
                    best_seat_idx = seat_idx
            if best_seat_idx is not None:
                matched_seat = seats[best_seat_idx]
                used_seats.add(best_seat_idx)

        index = len(paired) + 1
        fastener_id = f"{id_prefix}{index}"
        seat_face_ids = matched_seat["face_ids"] if matched_seat else []

        item_issue = None
        resolved_item = None
        if receiver_role == "threaded_hole" and not seat_face_ids:
            item_issue = (
                f"No coaxial head seat selected for clearance bore "
                f"{'+'.join(f'F{f}' for f in clr['face_ids'])}."
            )
        else:
            conflict_faces = [
                f"{fid} (in {other_faces[fid]})"
                for fid in (*rec["face_ids"], *clr["face_ids"], *seat_face_ids)
                if fid in other_faces
            ]
            if conflict_faces:
                item_issue = f"Face already assigned to another fastener: {', '.join(conflict_faces)}."
            else:
                try:
                    spec = AssemblyFastener(
                        id=fastener_id,
                        label=f"{'Bolt' if receiver_role == 'threaded_hole' else 'Pin'} {index}",
                        receiver_role=receiver_role,
                        family=family,
                        nominal_size=nominal_size,
                        shank_mm=shank_mm,
                        head_mm=head_mm,
                        angle_deg=angle_deg,
                        seating_offset_mm=seating_offset_mm,
                        receiver_bore_faces=rec["face_ids"],
                        clearance_bore_faces=clr["face_ids"],
                        head_seat_faces=seat_face_ids,
                        preload_n=0.0 if receiver_role == "pin_slot" else preload_n,
                        preload_basis=preload_basis,
                    )
                    resolved_item = resolve_single_fastener(
                        model,
                        spec,
                        primary_ref=primary_face_ref,
                        secondary_ref=secondary_face_ref,
                        faces=faces_by_id,
                        points=pts,
                        owners=face_owners,
                        triangles=tris,
                        require_explicit_preload=False,
                    )
                    body_pair = frozenset((through_instance_id, receiver_instance_id))
                    loc = np.asarray(resolved_item["interface_point_mm"], dtype=float)
                    for prev_pair, prev_loc, prev_diam, prev_id in other_locations:
                        if prev_pair == body_pair:
                            dist = float(np.linalg.norm(loc - prev_loc))
                            if dist <= max(0.5, 0.5 * min(resolved_item["clearance_bore_diameter_mm"], prev_diam)):
                                item_issue = (
                                    f"Duplicate mounting location overlaps existing fastener {prev_id} ({dist:.2f} mm apart)."
                                )
                                break
                except ValueError as exc:
                    item_issue = str(exc)

        paired.append(
            {
                "index": index,
                "id": fastener_id,
                "label": f"{'Bolt' if receiver_role == 'threaded_hole' else 'Pin'} {index}",
                "receiver_role": receiver_role,
                "receiver_bore_faces": rec["face_ids"],
                "clearance_bore_faces": clr["face_ids"],
                "head_seat_faces": seat_face_ids,
                "receiver_bore_diameter_mm": rec["diameter_mm"],
                "clearance_bore_diameter_mm": clr["diameter_mm"],
                "resolved": resolved_item,
                "issue": item_issue,
            }
        )

    unpaired_clr = [clr for idx, clr in enumerate(clr_holes) if idx not in used_clr]
    unpaired_seats = [seat for idx, seat in enumerate(seats) if idx not in used_seats]

    if unpaired_rec:
        issues.append(
            f"{len(unpaired_rec)} receiver hole(s) have no matching coaxial clearance bore."
        )
    if unpaired_clr:
        issues.append(
            f"{len(unpaired_clr)} clearance bore(s) have no matching coaxial receiver hole."
        )
    if unpaired_seats:
        issues.append(
            f"{len(unpaired_seats)} head seat(s) have no matching coaxial bore pair."
        )

    assumptions = (
        [THREADED_HOLE_ASSUMPTIONS]
        if receiver_role == "threaded_hole"
        else [PIN_SLOT_ASSUMPTIONS, PIN_SLOT_UNRESOLVED]
    )
    ready = bool(paired) and not issues and all(not item["issue"] for item in paired)
    return {
        "pair_key": current_pair_key,
        "receiver_instance_id": receiver_instance_id,
        "through_instance_id": through_instance_id,
        "receiver_role": receiver_role,
        "receiver_holes": rec_holes,
        "clearance_holes": clr_holes,
        "head_seats": seats,
        "paired": paired,
        "unpaired": {
            "receiver_holes": unpaired_rec,
            "clearance_holes": unpaired_clr,
            "head_seats": unpaired_seats,
        },
        "issues": issues,
        "ready": ready,
        "assumptions": assumptions,
    }
