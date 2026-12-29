"""Reusable fastener hardware catalogues, compatibility, seating, and matching.

This module owns screw hardware knowledge independently of any particular
support or mechanical connection (such as a wall clamp or future bolted/insert
joint):

- Nominal screw dimension catalogues (metric and inch) and published sources.
- Nominal selection, custom overrides, bore clearance, and head-seat
  compatibility checks.
- First-contact head seating geometry for flat and conical seats, plus mismatch
  notices.
- Compatible-hole discovery against measured CAD features from
  ``pc.cad_features``, leaving body scoping, occupied-face exclusions, wall or
  joint validation, and UI ordering to the caller.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field

from .cad_features import (
    BoreSeatFeature,
    SeatFeature,
    cluster_coaxial_cylinders_2d,
    measure_bore_and_seat,
    measure_projected_seat_profile,
)

ScrewFamily = Literal["metric", "inch"]

BORE_CLEARANCE_TOL_MM = 0.001
HEAD_INNER_OVERLAP_MIN_MM = 0.05
FLAT_HEAD_OUTER_TOL_MM = 0.025


@dataclass(frozen=True)
class ScrewCatalogEntry:
    """Published nominal screw shank and bearing-head dimensions (all in mm)."""

    nominal: str
    family: ScrewFamily
    shank_mm: float
    countersunk_head_mm: float
    flat_head_mm: float

    def head_diameter_mm(self, *, conical: bool) -> float:
        return self.countersunk_head_mm if conical else self.flat_head_mm


# Nominal shank, countersunk head and flat bearing head diameters (mm).
METRIC: list[tuple[str, float, float, float]] = [
    (f"M{d}", d, 2 * d, flat)
    for d, flat in (
        (3, 5.5),
        (4, 7),
        (5, 8.5),
        (6, 10),
        (8, 13),
        (10, 16),
        (12, 18),
    )
]
INCH: list[tuple[str, float, float, float]] = [
    (name, d * 25.4, cone * 25.4, flat * 25.4)
    for name, d, cone, flat in (
        ("#4", 0.112, 0.255, 0.183),
        ("#6", 0.138, 0.307, 0.226),
        ("#8", 0.164, 0.359, 0.270),
        ("#10", 0.190, 0.411, 0.312),
        ("1/4 in", 0.250, 0.531, 0.375),
        ("5/16 in", 0.3125, 0.656, 0.469),
        ("3/8 in", 0.375, 0.781, 0.562),
    )
]

SCREW_CATALOGUES: dict[ScrewFamily, tuple[ScrewCatalogEntry, ...]] = {
    "metric": tuple(
        ScrewCatalogEntry(
            nominal=name,
            family="metric",
            shank_mm=shank,
            countersunk_head_mm=cone,
            flat_head_mm=flat,
        )
        for name, shank, cone, flat in METRIC
    ),
    "inch": tuple(
        ScrewCatalogEntry(
            nominal=name,
            family="inch",
            shank_mm=shank,
            countersunk_head_mm=cone,
            flat_head_mm=flat,
        )
        for name, shank, cone, flat in INCH
    ),
}

DEFAULT_COUNTERSINK_ANGLE_DEG: dict[ScrewFamily, int] = {
    "metric": 90,
    "inch": 82,
}

DIMENSION_SOURCES: dict[tuple[ScrewFamily, bool], str] = {
    ("metric", True): "https://fullerfasteners.com/tech/din-7991-specifications-hex-socket-countersunk-head-cap-screws/",
    ("metric", False): "https://www.unbrakousa.com/details/item?itemID=122243",
    ("inch", True): "https://hexfastener.com/pages/flat-head-screw-dimensions",
    ("inch", False): "https://www.unbrakousa.com/images/pdf/Socket_Head_Cap%20Screw_1960_Series_%20Inch_Spec_Sheet.pdf",
}

SCREW_DIMENSION_PROVENANCE: dict[tuple[ScrewFamily, bool], dict[str, str]] = {
    ("metric", True): {
        "standard": "DIN 7991",
        "kind": "borrowed",
        "source": DIMENSION_SOURCES[("metric", True)],
        "conditions": "Metric hex socket countersunk head cap screws (90° included angle), nominal maximum head and shank diameters.",
        "rationale": "Standard nominal metric countersunk screw dimensions for clearance and head-seating geometry.",
    },
    ("metric", False): {
        "standard": "Metric socket head cap screw",
        "kind": "borrowed",
        "source": DIMENSION_SOURCES[("metric", False)],
        "conditions": "Metric socket head cap screw nominal shank and flat bearing head diameters.",
        "rationale": "Standard nominal metric flat-seat screw dimensions for clearance and counterbore/boss seating.",
    },
    ("inch", True): {
        "standard": "ASME/inch flat countersunk head screw",
        "kind": "borrowed",
        "source": DIMENSION_SOURCES[("inch", True)],
        "conditions": "Inch flat countersunk head screws (82° included angle), nominal dimensions converted to mm (25.4 mm/in).",
        "rationale": "Standard nominal inch countersunk screw dimensions for clearance and head-seating geometry.",
    },
    ("inch", False): {
        "standard": "1960 Series inch socket head cap screw",
        "kind": "borrowed",
        "source": DIMENSION_SOURCES[("inch", False)],
        "conditions": "1960 Series inch socket head cap screw nominal shank and flat head diameters converted to mm (25.4 mm/in).",
        "rationale": "Standard nominal inch flat-seat screw dimensions for clearance and counterbore/boss seating.",
    },
}


class ScrewHardwareSpec(BaseModel):
    """Reusable hardware selection and override fields for one screw."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    family: ScrewFamily
    nominal_size: str | None = Field(None, max_length=16)
    shank_mm: float | None = Field(None, gt=0)
    head_mm: float | None = Field(None, gt=0)
    angle_deg: float | None = Field(None, gt=30, lt=170)
    seating_offset_mm: float | None = Field(None, ge=0)


@dataclass(frozen=True)
class ResolvedScrewHardware:
    """Resolved screw dimensions, seating geometry, and mismatch notices."""

    nominal: str
    family: ScrewFamily
    dimension_source: str
    nominal_choices: list[str]
    custom_dimensions: bool
    origin_mm: np.ndarray
    axis: np.ndarray
    x: np.ndarray
    y: np.ndarray
    seat_point_mm: np.ndarray
    seat_normal: np.ndarray
    bore_diameter_mm: float
    shank_diameter_mm: float
    head_diameter_mm: float
    bore_axial_mm: tuple[float, float]
    clearance_mm: float
    head_angle_deg: float | int | None
    seat_angle_deg: float | None
    head_top_mm: float
    head_slope: float
    seat_rim_mm: float
    seat_diameters_mm: tuple[float, float]
    notices: list[str]

    @property
    def is_conical(self) -> bool:
        return self.seat_angle_deg is not None

    @property
    def is_exact_mating_cone(self) -> bool:
        """True when a conical head matches the CAD countersink angle, bore clearance, and outer diameter."""
        if self.seat_angle_deg is None or self.head_angle_deg is None:
            return False
        inner_r = self.seat_diameters_mm[0] / 2.0
        outer_r = self.seat_diameters_mm[1] / 2.0
        return (
            abs(self.seat_angle_deg - self.head_angle_deg) < 0.001
            and self.shank_diameter_mm / 2.0 <= inner_r + 0.001
            and abs(self.head_diameter_mm / 2.0 - outer_r) < 0.001
        )

    def to_dict(self) -> dict:
        """JSON-compatible hardware record matching the wire and snapshot schema."""
        return {
            "nominal": self.nominal,
            "family": self.family,
            "dimension_source": self.dimension_source,
            "nominal_choices": list(self.nominal_choices),
            "custom_dimensions": self.custom_dimensions,
            "origin_mm": self.origin_mm.tolist(),
            "axis": self.axis.tolist(),
            "x": self.x.tolist(),
            "y": self.y.tolist(),
            "seat_point": self.seat_point_mm.tolist(),
            "seat_normal": self.seat_normal.tolist(),
            "bore_diameter_mm": self.bore_diameter_mm,
            "shank_diameter_mm": self.shank_diameter_mm,
            "head_diameter_mm": self.head_diameter_mm,
            "bore_axial_mm": list(self.bore_axial_mm),
            "clearance_mm": self.clearance_mm,
            "head_angle_deg": self.head_angle_deg,
            "seat_angle_deg": self.seat_angle_deg,
            "head_top_mm": self.head_top_mm,
            "head_slope": self.head_slope,
            "seat_rim_mm": self.seat_rim_mm,
            "seat_diameters_mm": [self.seat_diameters_mm[0], self.seat_diameters_mm[1]],
            "notices": list(self.notices),
        }


@dataclass(frozen=True)
class ScrewMatchCandidate:
    """One compatible bore-and-seat candidate discovered against a reference screw."""

    bore_faces: list[int]
    seat_faces: list[int]
    u_mm: float
    v_mm: float
    bore_diameter_mm: float
    seat_diameters_mm: tuple[float, float]
    hardware: ResolvedScrewHardware | dict

    def to_dict(self) -> dict:
        return {
            "bore_faces": list(self.bore_faces),
            "seat_faces": list(self.seat_faces),
            "u": round(float(self.u_mm), 3),
            "v": round(float(self.v_mm), 3),
            "bore_diameter_mm": self.bore_diameter_mm,
            "seat_diameters_mm": [self.seat_diameters_mm[0], self.seat_diameters_mm[1]],
        }


def screw_catalogue(family: ScrewFamily) -> tuple[ScrewCatalogEntry, ...]:
    """Return the nominal screw catalogue for ``family``."""
    if family not in SCREW_CATALOGUES:
        raise ValueError(f"Unsupported screw hardware family: {family!r}")
    return SCREW_CATALOGUES[family]


def screw_dimension_source(family: ScrewFamily, *, conical: bool) -> str:
    """Return the published dimension source URL for ``(family, conical)``."""
    key = (family, bool(conical))
    if key not in DIMENSION_SOURCES:
        raise ValueError(f"Unsupported screw hardware family: {family!r}")
    return DIMENSION_SOURCES[key]


def compatible_nominal_screws(
    bore_diameter_mm: float,
    seat_inner_radius_mm: float,
    seat_outer_radius_mm: float,
    *,
    family: ScrewFamily,
    conical: bool,
) -> list[ScrewCatalogEntry]:
    """Return nominal screws from ``family`` that clear the bore and bear on the seat."""
    return [
        entry
        for entry in screw_catalogue(family)
        if entry.shank_mm <= bore_diameter_mm + BORE_CLEARANCE_TOL_MM
        and entry.head_diameter_mm(conical=conical) > 2.0 * seat_inner_radius_mm + HEAD_INNER_OVERLAP_MIN_MM
        and (conical or entry.head_diameter_mm(conical=conical) <= 2.0 * seat_outer_radius_mm + FLAT_HEAD_OUTER_TOL_MM)
    ]


def select_screw_dimensions(
    bore_diameter_mm: float,
    seat_inner_radius_mm: float,
    seat_outer_radius_mm: float,
    *,
    family: ScrewFamily,
    conical: bool,
    nominal_size: str | None = None,
    shank_mm: float | None = None,
    head_mm: float | None = None,
    angle_deg: float | None = None,
) -> tuple[str, float, float, float | int | None, list[str], bool]:
    """Resolve nominal or custom screw dimensions and validate bore/seat compatibility."""
    catalogue = screw_catalogue(family)
    candidates = compatible_nominal_screws(
        bore_diameter_mm,
        seat_inner_radius_mm,
        seat_outer_radius_mm,
        family=family,
        conical=conical,
    )
    if nominal_size:
        default = next((entry for entry in catalogue if entry.nominal == nominal_size), None)
        if default is None:
            raise ValueError("Choose a nominal size from this hardware family.")
    else:
        default = candidates[-1] if candidates else None

    if default is None and (shank_mm is None or head_mm is None):
        raise ValueError("No supported nominal screw fits this bore and seat. Enter the shank and head diameters.")

    if default is not None:
        name = default.nominal
        default_shank = default.shank_mm
        default_head = default.head_diameter_mm(conical=conical)
    else:
        name = "Custom"
        default_shank = shank_mm
        default_head = head_mm

    shank = shank_mm if shank_mm is not None else default_shank
    head = head_mm if head_mm is not None else default_head
    angle = (angle_deg or DEFAULT_COUNTERSINK_ANGLE_DEG[family]) if conical else None

    if (
        shank > bore_diameter_mm + BORE_CLEARANCE_TOL_MM
        or head <= 2.0 * seat_inner_radius_mm + HEAD_INNER_OVERLAP_MIN_MM
        or head <= shank
    ):
        raise ValueError("The shank must fit through the bore and the head must overlap the bearing seat.")
    if not conical and head > 2.0 * seat_outer_radius_mm + FLAT_HEAD_OUTER_TOL_MM:
        raise ValueError("The head is wider than this flat bearing seat. Choose a smaller head.")

    custom_dimensions = any(value is not None for value in (shank_mm, head_mm, angle_deg))
    return name, shank, head, angle, [entry.nominal for entry in candidates], custom_dimensions


def compute_head_seating(
    seat: SeatFeature,
    shank_diameter_mm: float,
    head_diameter_mm: float,
    head_angle_deg: float | int | None,
    *,
    seating_offset_mm: float | None = None,
) -> tuple[float, float, list[str]]:
    """Compute first non-interfering head seating height, slope, and mismatch notices."""
    inner, outer = seat.inner_radius_mm, seat.outer_radius_mm
    head_slope = float(1.0 / np.tan(np.radians(head_angle_deg / 2.0))) if head_angle_deg else 0.0
    # Seat at the first non-interfering contact of the two actual profiles.
    r0 = max(inner, shank_diameter_mm / 2.0)
    r1 = min(outer, head_diameter_mm / 2.0)
    edge = r1 if seat.slope > head_slope else r0
    top = float(seat.intercept_mm + seat.slope * edge + head_slope * (head_diameter_mm / 2.0 - edge))
    top += seating_offset_mm or 0.0

    notices: list[str] = []
    if head_angle_deg and seat.included_angle_deg is not None and abs(head_angle_deg - seat.included_angle_deg) > 0.25:
        notices.append(
            f"CAD seat is {seat.included_angle_deg:.1f}°. The generated head is {head_angle_deg:g}°. Check where the head bears."
        )
    if head_angle_deg and abs(head_diameter_mm - 2.0 * outer) > 0.25:
        notices.append(f"Head diameter is {head_diameter_mm:.2f} mm; the CAD seat opens to {2.0 * outer:.2f} mm.")
    if head_angle_deg and abs(top - seat.rim_axial_mm) > 0.05:
        height = top - seat.rim_axial_mm
        notices.append(
            f"The head starts {abs(height):.2f} mm {'proud of' if height > 0 else 'below'} the seat rim."
        )
    return top, head_slope, notices


def _extract_spec_fields(
    spec: ScrewHardwareSpec | None,
    *,
    family: ScrewFamily | None,
    nominal_size: str | None,
    shank_mm: float | None,
    head_mm: float | None,
    angle_deg: float | None,
    seating_offset_mm: float | None,
) -> tuple[ScrewFamily, str | None, float | None, float | None, float | None, float | None]:
    if spec is not None:
        return (
            family if family is not None else spec.family,
            nominal_size if nominal_size is not None else spec.nominal_size,
            shank_mm if shank_mm is not None else spec.shank_mm,
            head_mm if head_mm is not None else spec.head_mm,
            angle_deg if angle_deg is not None else spec.angle_deg,
            seating_offset_mm if seating_offset_mm is not None else spec.seating_offset_mm,
        )
    if family is None:
        raise ValueError("Specify a screw hardware family ('metric' or 'inch').")
    return family, nominal_size, shank_mm, head_mm, angle_deg, seating_offset_mm


def resolve_screw_for_feature(
    feature: BoreSeatFeature,
    spec: ScrewHardwareSpec | None = None,
    *,
    family: ScrewFamily | None = None,
    nominal_size: str | None = None,
    shank_mm: float | None = None,
    head_mm: float | None = None,
    angle_deg: float | None = None,
    seating_offset_mm: float | None = None,
) -> ResolvedScrewHardware:
    """Resolve compatible screw hardware and seating against a measured ``BoreSeatFeature``.

    Requires no wall face, backing plane, or support-specific assumptions.
    """
    fam, nom, shank_in, head_in, angle_in, offset_in = _extract_spec_fields(
        spec,
        family=family,
        nominal_size=nominal_size,
        shank_mm=shank_mm,
        head_mm=head_mm,
        angle_deg=angle_deg,
        seating_offset_mm=seating_offset_mm,
    )
    seat = feature.seat
    conical = seat.kind == "Cone"
    bore_diameter = feature.cylinder.diameter_mm
    name, shank, head, angle, nominal_choices, custom_dimensions = select_screw_dimensions(
        bore_diameter,
        seat.inner_radius_mm,
        seat.outer_radius_mm,
        family=fam,
        conical=conical,
        nominal_size=nom,
        shank_mm=shank_in,
        head_mm=head_in,
        angle_deg=angle_in,
    )
    top, head_slope, notices = compute_head_seating(
        seat,
        shank,
        head,
        angle,
        seating_offset_mm=offset_in,
    )
    return ResolvedScrewHardware(
        nominal=name,
        family=fam,
        dimension_source=screw_dimension_source(fam, conical=conical),
        nominal_choices=nominal_choices,
        custom_dimensions=custom_dimensions,
        origin_mm=feature.origin_mm.copy(),
        axis=feature.axis.copy(),
        x=feature.x.copy(),
        y=feature.y.copy(),
        seat_point_mm=seat.seat_point_mm.copy(),
        seat_normal=feature.axis.copy(),
        bore_diameter_mm=bore_diameter,
        shank_diameter_mm=shank,
        head_diameter_mm=head,
        bore_axial_mm=feature.bore_axial_mm,
        clearance_mm=max(0.0, bore_diameter - shank),
        head_angle_deg=angle,
        seat_angle_deg=seat.included_angle_deg,
        head_top_mm=top,
        head_slope=head_slope,
        seat_rim_mm=seat.rim_axial_mm,
        seat_diameters_mm=(seat.inner_diameter_mm, seat.outer_diameter_mm),
        notices=notices,
    )


def resolve_screw_hardware(
    model,
    bore_faces,
    seat_faces,
    spec: ScrewHardwareSpec | None = None,
    *,
    family: ScrewFamily | None = None,
    nominal_size: str | None = None,
    shank_mm: float | None = None,
    head_mm: float | None = None,
    angle_deg: float | None = None,
    seating_offset_mm: float | None = None,
    cylinder=None,
    origin=None,
    axis=None,
    feature_label: str = "mounting bore",
    seat_label: str = "head seat",
    bore_label: str = "screw bore",
    faces=None,
    points=None,
    owners=None,
    triangles=None,
    bore_points=None,
    seat_points=None,
    require_full_coverage: bool = True,
    empty_error: str = "A selected surface has no preview triangles.",
) -> ResolvedScrewHardware:
    """Measure a bore-and-seat CAD feature and resolve compatible screw hardware without wall inputs."""
    feature = measure_bore_and_seat(
        model,
        bore_faces,
        seat_faces,
        cylinder=cylinder,
        origin=origin,
        axis=axis,
        feature_label=feature_label,
        seat_label=seat_label,
        bore_label=bore_label,
        faces=faces,
        points=points,
        owners=owners,
        triangles=triangles,
        bore_points=bore_points,
        seat_points=seat_points,
        require_full_coverage=require_full_coverage,
        empty_error=empty_error,
    )
    return resolve_screw_for_feature(
        feature,
        spec,
        family=family,
        nominal_size=nominal_size,
        shank_mm=shank_mm,
        head_mm=head_mm,
        angle_deg=angle_deg,
        seating_offset_mm=seating_offset_mm,
    )


def bore_diameter_tolerance_mm(bore_diameter_mm: float) -> float:
    """Matching tolerance for comparable screw bore diameters."""
    return max(0.08, 0.03 * float(bore_diameter_mm))


def _hardware_field(hw: ResolvedScrewHardware | dict, key: str):
    if isinstance(hw, dict):
        return hw[key]
    return getattr(hw, key)


def screw_hardware_matches_reference(
    candidate: ResolvedScrewHardware | dict,
    reference: ResolvedScrewHardware | dict,
    *,
    bore_tol_mm: float | None = None,
    seat_outer_tol_mm: float = 0.2,
    seat_angle_tol_deg: float = 1.0,
) -> bool:
    """Return True when a resolved candidate matches the reference bore and seat geometry."""
    ref_bore = float(_hardware_field(reference, "bore_diameter_mm"))
    cand_bore = float(_hardware_field(candidate, "bore_diameter_mm"))
    tol = bore_diameter_tolerance_mm(ref_bore) if bore_tol_mm is None else float(bore_tol_mm)
    if abs(cand_bore - ref_bore) > tol:
        return False
    ref_outer = float(_hardware_field(reference, "seat_diameters_mm")[1])
    cand_outer = float(_hardware_field(candidate, "seat_diameters_mm")[1])
    if abs(cand_outer - ref_outer) > seat_outer_tol_mm:
        return False
    ref_angle = _hardware_field(reference, "seat_angle_deg")
    if ref_angle is not None:
        cand_angle = _hardware_field(candidate, "seat_angle_deg")
        if cand_angle is None or abs(float(cand_angle) - float(ref_angle)) > seat_angle_tol_deg:
            return False
    return True


def find_matching_screw_features(
    model,
    reference_hardware: ResolvedScrewHardware | dict,
    spec: ScrewHardwareSpec | None = None,
    *,
    candidate_face_ids=None,
    exclude_faces=(),
    min_z: float | None = None,
    min_flat_seat_z: float | None = None,
    center_tol_mm: float = 0.15,
    validate_candidate: Callable[[list[int], list[int]], ResolvedScrewHardware | dict] | None = None,
    faces=None,
    points=None,
    owners=None,
    triangles=None,
) -> list[ScrewMatchCandidate]:
    """Discover unassigned coaxial bore-and-seat pairs matching a reference screw.

    Body scoping (``candidate_face_ids``), occupied-face exclusions
    (``exclude_faces``), plane side constraints (``min_z``, ``min_flat_seat_z``),
    and support-specific candidate validation (``validate_candidate``) are
    supplied by the caller. When ``validate_candidate`` is omitted, candidates
    are certified directly via ``resolve_screw_hardware`` with no wall inputs.
    """
    faces_by_id = faces if faces is not None else {face["id"]: face for face in model["faces"]}
    origin = np.asarray(_hardware_field(reference_hardware, "origin_mm"), dtype=float)
    x = np.asarray(_hardware_field(reference_hardware, "x"), dtype=float)
    y = np.asarray(_hardware_field(reference_hardware, "y"), dtype=float)
    axis = np.asarray(_hardware_field(reference_hardware, "axis"), dtype=float)
    basis = np.column_stack((x, y))

    ref_bore_d = float(_hardware_field(reference_hardware, "bore_diameter_mm"))
    ref_seat_angle = _hardware_field(reference_hardware, "seat_angle_deg")
    ref_conical = ref_seat_angle is not None
    ref_seat_diams = _hardware_field(reference_hardware, "seat_diameters_mm")
    ref_inner_r = float(ref_seat_diams[0]) / 2.0
    ref_outer_r = float(ref_seat_diams[1]) / 2.0
    seat_type = "Cone" if ref_conical else "Plane"

    scope_ids = list(faces_by_id.keys()) if candidate_face_ids is None else list(candidate_face_ids)
    excluded = {int(f) for f in exclude_faces}

    candidate_cyls = [
        fid for fid in scope_ids
        if fid not in excluded and fid in faces_by_id and faces_by_id[fid]["type"] == "Cylinder"
    ]
    candidate_seats = [
        fid for fid in scope_ids
        if fid not in excluded and fid in faces_by_id and faces_by_id[fid]["type"] == seat_type
    ]
    if not candidate_cyls or not candidate_seats:
        return []

    pts = np.asarray(model["points"], dtype=float) if points is None else np.asarray(points, dtype=float)
    face_owners = np.asarray(model["face_ids"]) if owners is None else np.asarray(owners)
    tris = np.asarray(model["triangles"]) if triangles is None else np.asarray(triangles)

    wanted = set(candidate_cyls) | set(candidate_seats)
    face_verts: dict[int, set[int]] = {}
    in_wanted = np.isin(face_owners, list(wanted))
    for fid, tri in zip(face_owners[in_wanted], tris[in_wanted]):
        bucket = face_verts.get(int(fid))
        if bucket is None:
            face_verts[int(fid)] = set(tri.tolist())
        else:
            bucket.update(tri.tolist())

    bore_tol = bore_diameter_tolerance_mm(ref_bore_d)
    clusters = cluster_coaxial_cylinders_2d(
        model,
        candidate_cyls,
        origin,
        x,
        y,
        axis,
        min_z=min_z,
        center_tol_mm=center_tol_mm,
        target_diameter_mm=ref_bore_d,
        diameter_tol_mm=bore_tol,
        require_full_coverage=True,
        points=pts,
        face_verts=face_verts,
    )

    seat_data = {}
    for sid in candidate_seats:
        verts = face_verts.get(sid)
        if not verts:
            continue
        seat_pts = pts[sorted(verts)]
        z = (seat_pts - origin) @ axis
        if min_z is not None and float(z.min()) < min_z:
            continue
        seat_data[sid] = ((seat_pts - origin) @ basis, z)

    if validate_candidate is None:
        ref_spec = spec or ScrewHardwareSpec(family=_hardware_field(reference_hardware, "family"))

        def _default_validate(bore_ids: list[int], seat_ids: list[int]) -> ResolvedScrewHardware:
            return resolve_screw_hardware(
                model,
                bore_ids,
                seat_ids,
                ref_spec,
                axis=axis,
                faces=faces_by_id,
                points=pts,
                owners=face_owners,
                triangles=tris,
            )

        certify = _default_validate
    else:
        certify = validate_candidate

    claimed_seats: set[int] = set()
    matches: list[ScrewMatchCandidate] = []
    for cluster in clusters:
        uc, vc = cluster.center_u, cluster.center_v
        bore_z_mid: float | None = None
        if not ref_conical and min_flat_seat_z is None:
            cluster_verts = sorted({v for fid in cluster.face_ids for v in face_verts.get(fid, ())})
            if cluster_verts:
                bore_z = (pts[cluster_verts] - origin) @ axis
                bore_z_mid = 0.5 * (float(bore_z.min()) + float(bore_z.max()))

        matched_seats: list[int] = []
        for sid, (suv, sz) in seat_data.items():
            if sid in claimed_seats:
                continue
            profile = measure_projected_seat_profile(suv, sz, (uc, vc), seat_type)
            if (
                profile.inner_radius_mm < ref_inner_r - 0.15
                or profile.outer_radius_mm > ref_outer_r + (0.15 if ref_conical else 0.25)
            ):
                continue
            if ref_conical:
                if profile.outer_radius_mm - profile.inner_radius_mm < 0.05:
                    continue
                if profile.slope is None or profile.slope <= 0 or profile.max_axial_error_mm > 0.05:
                    continue
                if abs(profile.included_angle_deg - ref_seat_angle) > 2.0:
                    continue
            else:
                if profile.z_span_mm > 0.03:
                    continue
                if min_flat_seat_z is not None:
                    if profile.z_mean_mm <= min_flat_seat_z:
                        continue
                elif bore_z_mid is not None and profile.z_mean_mm <= bore_z_mid:
                    continue
            matched_seats.append(sid)
        if not matched_seats:
            continue

        bore_ids = list(cluster.face_ids)
        seat_ids = sorted(matched_seats)
        try:
            cand_hw = certify(bore_ids, seat_ids)
        except ValueError:
            continue
        if not screw_hardware_matches_reference(cand_hw, reference_hardware, bore_tol_mm=bore_tol):
            continue

        claimed_seats.update(seat_ids)
        cand_origin = np.asarray(_hardware_field(cand_hw, "origin_mm"), dtype=float)
        cand_uv = (cand_origin - origin) @ basis
        cand_seat_diams = _hardware_field(cand_hw, "seat_diameters_mm")
        matches.append(
            ScrewMatchCandidate(
                bore_faces=bore_ids,
                seat_faces=seat_ids,
                u_mm=float(cand_uv[0]),
                v_mm=float(cand_uv[1]),
                bore_diameter_mm=float(_hardware_field(cand_hw, "bore_diameter_mm")),
                seat_diameters_mm=(float(cand_seat_diams[0]), float(cand_seat_diams[1])),
                hardware=cand_hw,
            )
        )
    return matches
