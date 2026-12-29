"""Rigid wall support geometry, clearance measurement, and pre-solve validation.

A rigid wall support models a frictionless, stationary planar obstruction in
study coordinates:

- ``origin_mm``: reference point on the un-offset plane [mm] in study coordinates.
- ``normal``: direction pointing into the **permitted side** (normalized to a
  unit vector ``n``). The solid/blocked side lies in the ``-n`` direction.
- ``clearance_mm``: non-negative initial offset [mm] moving the contact plane
  away from the permitted side: ``wall_point_mm = origin_mm - clearance_mm * n``.

Any point ``x`` in study coordinates has signed clearance
``d(x) = (x - wall_point_mm) · n = (x - origin_mm) · n + clearance_mm``.
Points with ``d(x) >= 0`` lie on the permitted side; ``d(x) < 0`` represents
penetration into the blocked side of the wall.
"""

from __future__ import annotations

from math import isfinite

import numpy as np

from .contact_fit import INITIAL_PENETRATION_TOLERANCE_MM
from .frames import normalize_axis


def wall_plane_point(origin_mm, normal, clearance_mm=0.0):
    """Return ``(unit_normal, wall_point_mm)`` in study coordinates.

    ``unit_normal`` points into the permitted side; ``wall_point_mm`` lies on
    the active contact plane ``origin_mm - clearance_mm * unit_normal``.
    """
    origin = np.asarray(origin_mm, dtype=float)
    if origin.shape != (3,) or not np.isfinite(origin).all():
        raise ValueError("Rigid wall origin must be a finite 3D point.")
    unit_normal = normalize_axis(
        normal,
        min_norm=1e-12,
        error="Rigid wall normal must be a finite nonzero 3D vector.",
    )
    clearance = float(clearance_mm)
    if not isfinite(clearance) or clearance < 0:
        raise ValueError("Rigid wall initial clearance must be finite and non-negative.")
    wall_point = origin - clearance * unit_normal
    return unit_normal, wall_point


def measure_wall_clearance(info, wall):
    """Measure initial signed clearances of a rigid wall's participating faces.

    ``info`` must already be in study coordinates (e.g., via ``oriented_info``).
    Returns a dict with ``unit_normal``, ``wall_point_mm``, ``min_clearance_mm``,
    ``max_clearance_mm``, ``penetrating_mm``, and ``vertex_count``.
    """
    params = wall["parameters"] if isinstance(wall, dict) else wall.parameters.model_dump()
    faces = list(wall["faces"] if isinstance(wall, dict) else wall.faces)
    unit_normal, wall_point = wall_plane_point(
        params["origin_mm"], params["normal"], params.get("clearance_mm", 0.0)
    )
    if not faces:
        return {
            "unit_normal": unit_normal,
            "wall_point_mm": wall_point,
            "min_clearance_mm": None,
            "max_clearance_mm": None,
            "penetrating_mm": 0.0,
            "vertex_count": 0,
        }
    points = np.asarray(info["points"], dtype=float)
    triangles = np.asarray(info["triangles"], dtype=int)
    face_ids = np.asarray(info["face_ids"], dtype=int)
    mask = np.isin(face_ids, faces)
    if not np.any(mask):
        raise ValueError("Selected rigid wall contact faces have no preview facets.")
    vertex_indices = np.unique(triangles[mask])
    distances = (points[vertex_indices] - wall_point) @ unit_normal
    min_d = float(distances.min())
    max_d = float(distances.max())
    return {
        "unit_normal": unit_normal,
        "wall_point_mm": wall_point,
        "min_clearance_mm": min_d,
        "max_clearance_mm": max_d,
        "penetrating_mm": float(max(0.0, -min_d)),
        "vertex_count": int(len(vertex_indices)),
    }


def validate_rigid_walls(
    info,
    rigid_stops,
    *,
    connections=(),
    screw_mount=None,
    tolerance_mm: float = INITIAL_PENETRATION_TOLERANCE_MM,
):
    """Validate rigid stop definitions against model geometry in study coordinates."""
    if not rigid_stops:
        return []
    valid_faces = {face["id"] for face in info["faces"]}
    blocked_connection_faces = set()
    for entry in connections:
        if isinstance(entry, dict):
            behavior = entry.get("behavior")
            primary_id = entry["primaryFaceRef"]["face_id"]
            secondary_id = entry["secondaryFaceRef"]["face_id"]
        else:
            behavior = entry.behavior
            primary_id = entry.primaryFaceRef.face_id
            secondary_id = entry.secondaryFaceRef.face_id
        if behavior == "bonded":
            blocked_connection_faces.add(primary_id)
            blocked_connection_faces.add(secondary_id)
        elif behavior == "contact":
            blocked_connection_faces.add(secondary_id)
    mount_faces = set()
    if screw_mount is not None:
        if hasattr(screw_mount, "faces"):
            mount_faces.update(screw_mount.faces())
        elif isinstance(screw_mount, dict):
            mount_faces.update(screw_mount.get("backing_faces") or [])
            for screw in screw_mount.get("screws") or []:
                mount_faces.update(screw.get("bore_faces") or [])
                mount_faces.update(screw.get("seat_faces") or [])

    resolved = []
    for stop in rigid_stops:
        stop_dict = stop.model_dump() if hasattr(stop, "model_dump") else stop
        stop_id = stop_dict["id"]
        stop_label = stop_dict["parameters"].get("name") or stop_id
        faces = list(stop_dict.get("faces") or [])
        if not faces:
            raise ValueError(f"Select at least one participating contact face for rigid stop {stop_label}.")
        missing = sorted(set(faces) - valid_faces)
        if missing:
            raise ValueError(f"Rigid stop {stop_label} references unknown face(s): {missing}.")
        overlap_mount = sorted(set(faces) & mount_faces)
        if overlap_mount:
            raise ValueError(
                f"Rigid stop {stop_label} contact face(s) {overlap_mount} cannot overlap screw mount faces."
            )
        overlap = sorted(set(faces) & blocked_connection_faces)
        if overlap:
            raise ValueError(
                f"Rigid stop {stop_label} contact face(s) {overlap} cannot overlap bonded "
                "interfaces or assembly contact secondary faces."
            )
        measurement = measure_wall_clearance(info, stop_dict)
        if measurement["penetrating_mm"] > tolerance_mm:
            raise ValueError(
                f"Rigid stop {stop_label} cuts into its selected contact faces by "
                f"{measurement['penetrating_mm']:.3g} mm on the blocked side. "
                "Flip the blocked side, adjust position, or increase initial clearance."
            )
        resolved.append(
            {
                "id": stop_id,
                "name": stop_dict["parameters"].get("name"),
                "faces": faces,
                "origin_mm": list(stop_dict["parameters"]["origin_mm"]),
                "normal": measurement["unit_normal"].tolist(),
                "stop_point_mm": measurement["wall_point_mm"].tolist(),
                "clearance_mm": float(stop_dict["parameters"].get("clearance_mm", 0.0)),
                "min_initial_clearance_mm": measurement["min_clearance_mm"],
            }
        )
    return resolved
