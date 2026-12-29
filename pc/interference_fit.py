"""Canonical schema, face auto-selection, and derived Coulomb estimates for virtual cylindrical bore interference fits.

Reuses the shared signed fit convention in ``web/contracts/contact-fit.json``
via ``pc.contact_fit`` (positive = clearance, negative = interference;
``diametral`` divides by 2 to obtain radial interference in mm) and friction
semantics from ``pc.contact_friction``.

Important engineering boundary:
- The CalculiX solve models a **fitted static state** inside a virtual rigid
  cylindrical bore with unilateral push-only surface-to-surface linear penalty
  contact (frictionless during radial seating so compression does not lock).
- Directly solved quantities: radial clamping force, total normal contact force,
  contact pressure distribution, contact area, active contact extent, pin
  compression, inner-bore contraction (for hollow pins), stress, strain, and
  plastic strain (when plasticity is enabled).
- Derived estimates (explicitly labeled as such, NOT simulated peak push-in):
  steady-state axial sliding resistance (kinetic mu), axial breakaway resistance
  (static mu), insertion/extraction estimates including geometric wedging from
  chamfered/tapered normals, and rotational breakaway torque about the bore axis.
"""

from __future__ import annotations

from math import isclose, isfinite, sqrt
from typing import Annotated, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .contact_fit import FIT_UNITS, FitUnit, SpecifiedFit, fit_gap_mm
from .frames import normalize_axis

Vector = Annotated[list[float], Field(min_length=3, max_length=3)]
FaceID = Annotated[int, Field(strict=True, gt=0)]

DEFAULT_ENGAGEMENT_NORMAL_DOT = 0.05  # exclude flat end caps (normal parallel to axis)


class InterferenceFit(BaseModel):
    """Virtual cylindrical bore interference-fit definition for a single part (e.g., pin, dowel, bushing)."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    id: str = Field(min_length=1, max_length=64)
    name: str | None = Field(default=None, max_length=120)
    enabled: bool = True
    faces: list[FaceID] = Field(min_length=1, max_length=10000)

    # Pin / bore axis in study coordinates (mm)
    axis_origin_mm: Vector
    axis_direction: Vector

    # Mating bore definition: specify EITHER fit (reusing SpecifiedFit) OR bore_diameter_mm
    fit: SpecifiedFit | None = None
    bore_diameter_mm: float | None = Field(default=None, gt=0)
    pin_outer_diameter_mm: float | None = Field(default=None, gt=0)
    bore_unit: FitUnit = "mm"

    # Engagement zone along axis relative to axis_origin_mm (mm).
    # If None, full axial span of the selected faces is engaged.
    engagement_start_mm: float | None = None
    engagement_end_mm: float | None = None
    insertion_direction: Literal["positive", "negative"] = "positive"

    # Coulomb friction assumptions for derived sliding / extraction / torque estimates
    friction_mu: float = Field(default=0.2, ge=0, le=2.0)
    static_friction_mu: float | None = Field(default=None, ge=0, le=2.0)
    friction_preset_id: str | None = None
    friction_label: str | None = None

    # Mating bore assumption (initial scope: rigid cylindrical bore)
    bore_model: Literal["rigid"] = "rigid"

    @model_validator(mode="after")
    def validate_fit(self):
        if len(set(self.faces)) != len(self.faces):
            raise ValueError(f"Interference fit {self.id} lists a face more than once.")
        axis = normalize_axis(
            self.axis_direction,
            min_norm=1e-12,
            error=f"Interference fit {self.id} axis direction cannot be zero.",
        )
        self.axis_direction = axis.tolist()
        if self.fit is not None and self.bore_diameter_mm is not None:
            raise ValueError(
                f"Interference fit {self.id} accepts either a specified fit OR a mating bore diameter, not both."
            )
        if self.fit is None and self.bore_diameter_mm is None:
            raise ValueError(
                f"Interference fit {self.id} requires either a specified fit or a mating bore diameter."
            )
        if self.fit is not None and self.fit.convention not in ("radial", "diametral"):
            raise ValueError(
                f"Interference fit {self.id} must use 'radial' or 'diametral' fit convention."
            )
        if self.fit is not None and self.bore_diameter_mm is None and self.pin_outer_diameter_mm is None:
            raise ValueError(
                f"Interference fit {self.id} requires pin_outer_diameter_mm when bore_diameter_mm is not supplied."
            )
        if (
            self.engagement_start_mm is not None
            and self.engagement_end_mm is not None
            and self.engagement_end_mm <= self.engagement_start_mm
        ):
            raise ValueError(
                f"Interference fit {self.id} engagement_end_mm must exceed engagement_start_mm."
            )
        return self


def resolve_bore_radius_mm(entry: InterferenceFit | dict, measured_outer_radius_mm: float | None = None) -> tuple[float, float, float]:
    """Return ``(bore_radius_mm, reference_pin_radius_mm, radial_gap_mm)``.

    Signed convention matches ``pc.contact_fit``:
    - ``radial_gap_mm < 0``: interference (pin outer radius > bore radius)
    - ``radial_gap_mm > 0``: clearance (pin outer radius < bore radius)
    - ``radial_gap_mm == 0``: nominal line-to-line fit
    """
    data = entry.model_dump() if hasattr(entry, "model_dump") else dict(entry)
    pin_d = data.get("pin_outer_diameter_mm")
    pin_r = float(pin_d) / 2.0 if pin_d is not None else (float(measured_outer_radius_mm) if measured_outer_radius_mm else None)
    bore_d = data.get("bore_diameter_mm")
    fit = data.get("fit")

    if fit is not None:
        gap_mm = float(fit["gap_mm"])
        if pin_r is None:
            raise ValueError("Cannot resolve virtual bore radius without pin outer diameter.")
        bore_r = pin_r + gap_mm
        if bore_r <= 0:
            raise ValueError(
                f"Specified interference ({gap_mm:.4g} mm radial) yields a non-positive bore radius ({bore_r:.4g} mm)."
            )
        return bore_r, pin_r, gap_mm

    if bore_d is None:
        raise ValueError("Interference fit requires either fit or bore_diameter_mm.")
    bore_r = float(bore_d) / 2.0
    if pin_r is None:
        pin_r = bore_r
    radial_gap_mm = bore_r - pin_r
    return bore_r, pin_r, radial_gap_mm


def engagement_interval(identifier, start, end, axial_coordinates):
    """Resolve automatic limits on the selected surface in the fit's study frame."""
    lower, upper = float(np.min(axial_coordinates)), float(np.max(axial_coordinates))
    start = lower if start is None else float(start)
    end = upper if end is None else float(end)
    if not lower < upper or not start < end:
        raise ValueError(f"Interference fit {identifier} needs an end beyond its start.")
    # Allow for rounding of displayed CAD dimensions and tessellation noise.
    tol = max(1e-3, (upper - lower) * 1e-6)
    if start < lower - tol or end > upper + tol or start >= upper or end <= lower:
        raise ValueError(
            f"Interference fit {identifier} extends outside the selected pin "
            f"({lower:.5g} to {upper:.5g} mm along the axis). "
            "Re-detect the pin or adjust the engagement limits."
        )
    return max(lower, start), min(upper, end)


def select_exterior_cylindrical_faces(
    info: dict,
    axis_origin_mm=None,
    axis_direction=None,
    *,
    axial_start_mm: float | None = None,
    axial_end_mm: float | None = None,
    min_radius_mm: float | None = None,
) -> dict:
    """Auto-detect exterior faces facing radially outward from a cylindrical axis.

    Also detects the pin's bounding outer diameter, axial span, and any coaxial
    inward-facing cylindrical through-bore (e.g. Ø3.40 mm on a hollow pin) so
    users never have to manually click 1,200+ profiled faces.
    """
    points = np.asarray(info["points"], dtype=float)
    triangles = np.asarray(info["triangles"], dtype=int)
    face_ids = np.asarray(info["face_ids"], dtype=int)
    lo, hi = points.min(axis=0), points.max(axis=0)
    span = hi - lo

    if axis_origin_mm is None:
        origin = 0.5 * (lo + hi)
    else:
        origin = np.asarray(axis_origin_mm, dtype=float)

    if axis_direction is None:
        # Longest bounding-box axis is the natural default for pins/dowels/shafts
        axis = np.zeros(3)
        axis[int(np.argmax(span))] = 1.0
    else:
        axis = normalize_axis(axis_direction, min_norm=1e-12, error="Axis direction cannot be zero.")

    # Shift origin to minimum axial coordinate so axial_start/end feel natural (0 .. length)
    rel_pts = points - origin
    z_pts = rel_pts @ axis
    if axis_origin_mm is None:
        z_min = float(z_pts.min())
        origin = origin + z_min * axis
        rel_pts = points - origin
        z_pts = rel_pts @ axis

    z_min, z_max = float(z_pts.min()), float(z_pts.max())
    r_pts = np.linalg.norm(rel_pts - np.outer(z_pts, axis), axis=1)
    max_outer_r = float(r_pts.max())

    # Accumulate area-weighted radial normal dot, radius, and axial range per CAD face
    p0 = points[triangles[:, 0]]
    p1 = points[triangles[:, 1]]
    p2 = points[triangles[:, 2]]
    tri_normals = np.cross(p1 - p0, p2 - p0)
    tri_area2 = np.linalg.norm(tri_normals, axis=1)
    tri_centers = (p0 + p1 + p2) / 3.0
    tri_rel = tri_centers - origin
    tri_z = tri_rel @ axis
    tri_perp = tri_rel - np.outer(tri_z, axis)
    tri_r = np.linalg.norm(tri_perp, axis=1)
    safe_r = np.where(tri_r > 1e-9, tri_r, 1.0)
    tri_er = tri_perp / safe_r[:, None]
    safe_a = np.where(tri_area2 > 1e-18, tri_area2, 1.0)
    tri_n_unit = tri_normals / safe_a[:, None]
    # Note: CAD STL normals point outward from the solid
    tri_rad_dot = np.sum(tri_n_unit * tri_er, axis=1)
    tri_ax_dot = np.abs(tri_n_unit @ axis)

    selected_faces = []
    inner_bore_radii = []
    inner_bore_faces = []
    excluded_end_faces = []

    unique_fids = np.unique(face_ids)
    # Use vertex-level max radius per face for exact crest detection
    for fid in unique_fids:
        mask = face_ids == fid
        weights = tri_area2[mask]
        w_sum = float(weights.sum())
        if w_sum <= 1e-18:
            continue
        mean_rad_dot = float(np.sum(tri_rad_dot[mask] * weights) / w_sum)
        mean_ax_dot = float(np.sum(tri_ax_dot[mask] * weights) / w_sum)
        mean_r = float(np.sum(tri_r[mask] * weights) / w_sum)
        face_tris = triangles[mask]
        face_verts = np.unique(face_tris)
        face_r_max = float(r_pts[face_verts].max())
        face_z_min = float(z_pts[face_verts].min())
        face_z_max = float(z_pts[face_verts].max())

        # Flat end caps (almost perpendicular to axis)
        if mean_ax_dot > 0.98:
            excluded_end_faces.append(int(fid))
            continue

        # Inward-facing coaxial bore wall (use vertex radius to avoid chord-centroid sag)
        if mean_rad_dot < -0.5:
            inner_bore_faces.append(int(fid))
            inner_bore_radii.append((float(r_pts[face_verts].mean()), w_sum))
            continue

        # Engagement axial window check
        if axial_start_mm is not None and face_z_max < axial_start_mm - 1e-6:
            continue
        if axial_end_mm is not None and face_z_min > axial_end_mm + 1e-6:
            continue
        if min_radius_mm is not None and face_r_max < min_radius_mm - 1e-6:
            continue

        # Keep outward-facing exterior faces (including angled flanks and chamfers)
        if mean_rad_dot >= -0.05:
            selected_faces.append(int(fid))

    detected_bore_r = None
    if inner_bore_radii:
        total_w = sum(w for _, w in inner_bore_radii)
        detected_bore_r = sum(r * w for r, w in inner_bore_radii) / total_w

    return {
        "axis_origin_mm": origin.tolist(),
        "axis_direction": axis.tolist(),
        "length_mm": z_max - z_min,
        "axial_min_mm": z_min,
        "axial_max_mm": z_max,
        "max_outer_radius_mm": max_outer_r,
        "max_outer_diameter_mm": 2.0 * max_outer_r,
        "detected_inner_bore_radius_mm": detected_bore_r,
        "detected_inner_bore_diameter_mm": (2.0 * detected_bore_r) if detected_bore_r is not None else None,
        "inner_bore_faces": inner_bore_faces,
        "excluded_end_faces": excluded_end_faces,
        "faces": selected_faces,
        "face_count": len(selected_faces),
    }


def derived_coulomb_estimates(
    normal_forces_n: np.ndarray,
    normals: np.ndarray,
    radii_mm: np.ndarray,
    axis_direction: np.ndarray,
    *,
    tangents_theta: np.ndarray | None = None,
    insertion_direction: Literal["positive", "negative"] = "positive",
    kinetic_mu: float = 0.2,
    static_mu: float | None = None,
) -> dict:
    """Compute derived Coulomb sliding, extraction, and breakaway torque estimates.

    For each active contact sample ``j`` with positive normal force magnitude
    ``F_n[j] >= 0``, outward unit normal ``n[j]`` on the pin, and local radius
    ``r[j]`` from the bore axis:
    - Axial wedging force opposing insertion: ``F_w = sum F_n * (n . u_ins)``
    - Tangential projection for axial slip: ``sin_ax = sqrt(max(0, 1 - (n . u_ins)^2))``
    - Kinetic sliding resistance: ``F_slide_k = sum mu_k * F_n * sin_ax``
    - Static breakaway resistance: ``F_slide_s = sum mu_s * F_n * sin_ax``
    - Rotational slip tangent: ``e_theta = (axis x r_vec) / r``;
      ``sin_th = sqrt(max(0, 1 - (n . e_theta)^2))``
    """
    fn = np.asarray(normal_forces_n, dtype=float)
    n = np.asarray(normals, dtype=float)
    r = np.asarray(radii_mm, dtype=float)
    axis = normalize_axis(axis_direction, min_norm=1e-12, error="Axis direction cannot be zero.")
    u_ins = axis if insertion_direction == "positive" else -axis

    mu_k = float(kinetic_mu)
    mu_s = float(static_mu) if static_mu is not None else mu_k

    if len(fn) == 0:
        return {
            "kinetic_mu": mu_k,
            "static_mu": mu_s,
            "axial_wedging_force_n": 0.0,
            "kinetic_sliding_resistance_n": 0.0,
            "static_breakaway_resistance_n": 0.0,
            "estimated_insertion_sliding_force_n": 0.0,
            "estimated_insertion_breakaway_force_n": 0.0,
            "estimated_extraction_sliding_force_n": 0.0,
            "estimated_extraction_breakaway_force_n": 0.0,
            "estimated_breakaway_torque_nmm": 0.0,
            "estimated_sliding_torque_nmm": 0.0,
        }

    cos_ax = n @ u_ins
    sin_ax = np.sqrt(np.maximum(0.0, 1.0 - cos_ax * cos_ax))
    wedging = float(np.sum(fn * cos_ax))
    slide_k = float(np.sum(mu_k * fn * sin_ax))
    slide_s = float(np.sum(mu_s * fn * sin_ax))

    if tangents_theta is not None:
        e_th = np.asarray(tangents_theta, dtype=float)
        cos_th = np.sum(n * e_th, axis=1)
        sin_th = np.sqrt(np.maximum(0.0, 1.0 - cos_th * cos_th))
    else:
        sin_th = np.ones_like(fn)

    ext_s = float(np.sum(mu_s * fn * sin_ax)) - wedging
    ext_k = float(np.sum(mu_k * fn * sin_ax)) - wedging
    return {
        "kinetic_mu": mu_k,
        "static_mu": mu_s,
        "axial_wedging_force_n": wedging,
        "kinetic_sliding_resistance_n": slide_k,
        "static_breakaway_resistance_n": slide_s,
        "estimated_insertion_sliding_force_n": slide_k + wedging,
        "estimated_insertion_breakaway_force_n": slide_s + wedging,
        "estimated_extraction_sliding_force_n": max(0.0, ext_k),
        "estimated_extraction_breakaway_force_n": max(0.0, ext_s),
        "self_ejecting": bool(ext_s < 0.0),
        "estimated_breakaway_torque_nmm": float(np.sum(mu_s * fn * r * sin_th)),
        "estimated_sliding_torque_nmm": float(np.sum(mu_k * fn * r * sin_th)),
    }


def validate_interference_fits_setup(setup_or_dict) -> list[str]:
    """Validate structural constraints on interference-fit definitions."""
    data = setup_or_dict.model_dump() if hasattr(setup_or_dict, "model_dump") else setup_or_dict
    items = data.get("interference_fits") or []
    ids = [item["id"] if isinstance(item, dict) else item.id for item in items]
    if len(ids) != len(set(ids)):
        raise ValueError("Interference fit IDs must be unique.")
    if len(items) > 1:
        raise ValueError("Configure one virtual cylindrical bore interference fit per study.")
    return []
