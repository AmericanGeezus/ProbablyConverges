"""Shared CAD feature fitting and geometric measurements on preview surfaces.

This module answers purely geometric questions about CAD faces—connected cylinder
fitting, 2D circle fitting, split-face circumferential coverage, coaxial flat seats,
and conical countersinks—without depending on loads, supports, hardware catalogs,
wall-backing rules, or solver adapters.
"""

from dataclasses import dataclass
from typing import Literal

import numpy as np
from scipy.optimize import least_squares
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from .frames import canonical_axis_sign, min_component_frame, normalize_axis


@dataclass(frozen=True)
class CircleFit2D:
    """Algebraic least-squares 2D circle fit in a local plane."""

    center_u: float
    center_v: float
    radius_mm: float
    max_residual_mm: float


@dataclass(frozen=True)
class CylinderFeature:
    """Fitted connected cylindrical CAD feature and quality metrics."""

    axis: np.ndarray
    ends: tuple[np.ndarray, np.ndarray]
    radius_mm: float
    p99_radial_error_mm: float
    max_radial_error_mm: float
    vertex_count: int

    @property
    def diameter_mm(self) -> float:
        return 2.0 * self.radius_mm

    @property
    def length_mm(self) -> float:
        return float(np.linalg.norm(self.ends[1] - self.ends[0]))

    def to_frame_dict(self) -> dict:
        """JSON-compatible cylinder frame dictionary ``{axis, ends, radius_mm}``."""
        return {
            "axis": self.axis.tolist(),
            "ends": [self.ends[0].tolist(), self.ends[1].tolist()],
            "radius_mm": float(self.radius_mm),
        }


@dataclass(frozen=True)
class CircumferentialCoverage:
    """Angular coverage around an axis, accounting for split STEP faces."""

    sample_count: int
    max_gap_rad: float
    is_complete: bool


@dataclass(frozen=True)
class SeatFeature:
    """Measured flat annular seat or conical countersink coaxial with a bore."""

    kind: Literal["Plane", "Cone"]
    inner_radius_mm: float
    outer_radius_mm: float
    axial_min_mm: float
    axial_max_mm: float
    slope: float
    intercept_mm: float
    included_angle_deg: float | None
    max_profile_error_mm: float
    rim_axial_mm: float
    seat_point_mm: np.ndarray
    coverage: CircumferentialCoverage

    @property
    def inner_diameter_mm(self) -> float:
        return 2.0 * self.inner_radius_mm

    @property
    def outer_diameter_mm(self) -> float:
        return 2.0 * self.outer_radius_mm


@dataclass(frozen=True)
class BoreSeatFeature:
    """Measured connected cylindrical bore paired with a coaxial flat or conical seat.

    Contains no wall-backing, body-role, or hardware-catalog assumptions.
    """

    cylinder: CylinderFeature
    seat: SeatFeature
    origin_mm: np.ndarray
    axis: np.ndarray
    x: np.ndarray
    y: np.ndarray
    bore_axial_mm: tuple[float, float]
    bore_coverage: CircumferentialCoverage


@dataclass(frozen=True)
class CoaxialCylinderCluster:
    """Coaxial split cylindrical faces grouped in a reference plane."""

    face_ids: list[int]
    center_u: float
    center_v: float
    radius_mm: float
    uv_points: np.ndarray
    coverage: CircumferentialCoverage


@dataclass(frozen=True)
class ProjectedSeatProfile:
    """Geometric profile of candidate seat vertices projected around a 2D center."""

    kind: Literal["Plane", "Cone"]
    inner_radius_mm: float
    outer_radius_mm: float
    z_min_mm: float
    z_max_mm: float
    z_mean_mm: float
    z_span_mm: float
    slope: float | None
    intercept_mm: float | None
    max_axial_error_mm: float | None
    included_angle_deg: float | None


def face_patch_points(
    model,
    face_ids,
    *,
    points=None,
    triangles=None,
    owners=None,
    empty_error="The selected surface has no preview triangles.",
):
    """Return unique 3D preview vertices belonging to ``face_ids``."""
    pts = np.asarray(model["points"], dtype=float) if points is None else np.asarray(points, dtype=float)
    tris = np.asarray(model["triangles"], dtype=int) if triangles is None else np.asarray(triangles, dtype=int)
    face_owners = np.asarray(model["face_ids"]) if owners is None else np.asarray(owners)
    selected = tris[np.isin(face_owners, face_ids)]
    if not len(selected):
        raise ValueError(empty_error)
    return pts[np.unique(selected)]


def fit_circle_2d(uv, *, min_radius=1e-4):
    """Algebraic least-squares 2D circle fit (Kasa formulation).

    Returns ``CircleFit2D`` or ``None`` when fewer than 4 points are supplied,
    the design matrix is rank-deficient, or the fitted radius does not exceed
    ``min_radius``.
    """
    pts = np.asarray(uv, dtype=float)
    if pts.ndim != 2 or pts.shape[1] != 2 or len(pts) < 4:
        return None
    u, v = pts[:, 0], pts[:, 1]
    design = np.column_stack((2.0 * u, 2.0 * v, np.ones(len(pts))))
    rhs = u * u + v * v
    sol, _, rank, _ = np.linalg.lstsq(design, rhs, rcond=None)
    if rank < 3:
        return None
    uc, vc, c = float(sol[0]), float(sol[1]), float(sol[2])
    r_sq = uc * uc + vc * vc + c
    if not np.isfinite(r_sq) or not (r_sq > min_radius * min_radius):
        return None
    radius = float(np.sqrt(r_sq))
    residual = float(np.max(np.abs(np.hypot(u - uc, v - vc) - radius)))
    return CircleFit2D(center_u=uc, center_v=vc, radius_mm=radius, max_residual_mm=residual)


def measure_circumferential_coverage(points_2d, center=(0.0, 0.0), *, min_samples=5, max_gap_rad=np.pi / 2.0):
    """Measure angular coverage of 2D projected points around ``center``."""
    pts = np.asarray(points_2d, dtype=float)
    if pts.ndim != 2 or pts.shape[1] != 2 or len(pts) == 0:
        return CircumferentialCoverage(sample_count=0, max_gap_rad=float(2.0 * np.pi), is_complete=False)
    angles = np.unique(np.arctan2(pts[:, 1] - float(center[1]), pts[:, 0] - float(center[0])))
    if len(angles) < 2:
        return CircumferentialCoverage(
            sample_count=int(len(angles)),
            max_gap_rad=float(2.0 * np.pi),
            is_complete=False,
        )
    max_gap = float(np.diff(np.r_[angles, angles[0] + 2.0 * np.pi]).max())
    return CircumferentialCoverage(
        sample_count=int(len(angles)),
        max_gap_rad=max_gap,
        is_complete=(len(angles) >= min_samples and max_gap <= max_gap_rad),
    )


def measure_axis_coverage(points_3d, origin, x, y, *, min_samples=5, max_gap_rad=np.pi / 2.0):
    """Measure angular coverage of 3D points around an axis with transverse basis ``(x, y)``."""
    rel = np.asarray(points_3d, dtype=float) - np.asarray(origin, dtype=float)
    uv = np.column_stack((rel @ np.asarray(x, dtype=float), rel @ np.asarray(y, dtype=float)))
    return measure_circumferential_coverage(uv, min_samples=min_samples, max_gap_rad=max_gap_rad)


def _cylinder_error_labels(feature_label):
    """Preserve natural, domain-specific phrasing in cylinder-fit ValueErrors."""
    if feature_label == "mounting bore":
        return (
            "one mounting bore",
            "bore",
            "one clear cylindrical bore axis",
            "the cylindrical bore surface",
            "the mounting bore",
            "the same bore",
        )
    if feature_label == "bore":
        return (
            "one bore",
            "bore",
            "one clear cylindrical bore axis",
            "the cylindrical bore surface",
            "the bore",
            "the same bore",
        )
    return (
        f"one {feature_label}",
        feature_label,
        "one clear cylindrical axis",
        "the cylindrical surface",
        f"the {feature_label}",
        f"the same {feature_label}",
    )


def measure_connected_cylinder(
    model,
    face_ids,
    *,
    feature_label="cylinder",
    faces=None,
    points=None,
    triangles=None,
    owners=None,
):
    """Fit a connected cylindrical surface from CAD preview faces with quality checks.

    Verifies face type, non-empty preview mesh, single connected surface component,
    well-conditioned normal covariance, algebraic circle initialization, nonlinear
    Levenberg-Marquardt radial refinement, and 99th-percentile radial fit error.
    """
    one_noun, short_noun, axis_phrase, surface_phrase, the_noun, same_noun = _cylinder_error_labels(feature_label)
    faces_by_id = faces if faces is not None else {f["id"]: f for f in model["faces"]}
    if not face_ids or any(f not in faces_by_id or faces_by_id[f]["type"] != "Cylinder" for f in face_ids):
        raise ValueError(f"Select the cylindrical faces of {one_noun}.")
    pts = np.asarray(model["points"], dtype=float) if points is None else np.asarray(points, dtype=float)
    tris = np.asarray(model["triangles"], dtype=int) if triangles is None else np.asarray(triangles, dtype=int)
    face_owners = np.asarray(model["face_ids"]) if owners is None else np.asarray(owners)
    selected = tris[np.isin(face_owners, face_ids)]
    if not len(selected):
        raise ValueError(f"The selected {short_noun} has no preview surface.")
    nodes = np.unique(selected)
    ids = np.searchsorted(nodes, selected)
    edges = np.vstack((ids[:, [0, 1]], ids[:, [1, 2]], ids[:, [2, 0]]))
    graph = coo_matrix((np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(len(nodes), len(nodes)))
    if connected_components(graph, directed=False, return_labels=False) != 1:
        raise ValueError(f"Select connected faces of {one_noun}.")

    tri = pts[selected]
    normals = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    lengths = np.linalg.norm(normals, axis=1)
    good = lengths > 1e-12
    normals = normals[good] / lengths[good, None]
    matrix = (normals * lengths[good, None]).T @ normals
    values, vectors = np.linalg.eigh(matrix)
    if values[1] <= 1e-9 * values[-1] or values[0] > 0.02 * values[1]:
        raise ValueError(f"The selected faces do not define {axis_phrase}.")

    axis = canonical_axis_sign(vectors[:, 0])
    x, y, axis = min_component_frame(axis, x_rule="axis_cross_seed")
    p = pts[nodes]
    circle = fit_circle_2d(np.column_stack((p @ x, p @ y)), min_radius=1e-9)
    if len(p) < 5 or circle is None:
        raise ValueError(f"Select more of {surface_phrase}.")
    cx, cy, radius = circle.center_u, circle.center_v, circle.radius_mm

    # Facet normals can bias the axis on an incomplete cylinder. Refine the
    # initial estimate against the actual surface vertices instead.
    def radial_error(params):
        direction = axis + params[0] * x + params[1] * y
        direction /= np.linalg.norm(direction)
        relative = p - (params[2] * x + params[3] * y)
        radial = relative - np.outer(relative @ direction, direction)
        return np.linalg.norm(radial, axis=1) - params[4]

    fit = least_squares(radial_error, [0, 0, cx, cy, radius], method="lm", max_nfev=150)
    if not fit.success or not np.isfinite(fit.x).all():
        raise ValueError(f"Could not fit {the_noun}. Select more of its cylindrical surface.")
    errors = np.abs(fit.fun)
    axis = axis + fit.x[0] * x + fit.x[1] * y
    axis /= np.linalg.norm(axis)
    cx, cy, radius = float(fit.x[2]), float(fit.x[3]), float(fit.x[4])
    p99_error = float(np.quantile(errors, 0.99))
    if radius <= 1e-9 or p99_error > max(0.02 * radius, 1e-4):
        raise ValueError(f"Select cylindrical faces from {same_noun}.")
    center = cx * x + cy * y
    center -= axis * (center @ axis)
    axial = p @ axis
    end0 = center + axis * float(axial.min())
    end1 = center + axis * float(axial.max())
    return CylinderFeature(
        axis=axis,
        ends=(end0, end1),
        radius_mm=radius,
        p99_radial_error_mm=p99_error,
        max_radial_error_mm=float(errors.max()),
        vertex_count=int(len(p)),
    )


def fit_connected_cylinder(model, face_ids, *, feature_label="cylinder"):
    """Fit a connected cylinder and return ``{"axis", "ends", "radius_mm"}``."""
    return measure_connected_cylinder(model, face_ids, feature_label=feature_label).to_frame_dict()


def measure_coaxial_seat(
    seat_points,
    origin,
    axis,
    seat_kind,
    *,
    bore_radius_mm=None,
    x=None,
    y=None,
    seat_label="seat",
    bore_label="bore",
    flatness_tol_mm=0.025,
    cone_residual_tol_mm=0.03,
    min_radial_span_mm=0.05,
    require_full_coverage=True,
):
    """Measure a flat annular seat or conical countersink coaxial with ``(origin, axis)``."""
    if seat_kind not in ("Plane", "Cone"):
        raise ValueError("Choose one flat annular seat or one conical countersink.")
    pts = np.asarray(seat_points, dtype=float)
    origin_arr = np.asarray(origin, dtype=float)
    axis_unit = normalize_axis(axis)
    if x is None or y is None:
        x_vec, y_vec, axis_unit = min_component_frame(axis_unit, x_rule="seed_cross_axis")
    else:
        x_vec, y_vec = np.asarray(x, dtype=float), np.asarray(y, dtype=float)

    rel = pts - origin_arr
    z = rel @ axis_unit
    radial = np.linalg.norm(rel - z[:, None] * axis_unit, axis=1)
    inner, outer = float(radial.min()), float(radial.max())
    if bore_radius_mm is not None:
        if inner < min(0.99 * bore_radius_mm, bore_radius_mm - 0.025) or outer <= inner + min_radial_span_mm:
            raise ValueError(f"The {seat_label} must surround the selected bore.")
    elif outer <= inner + min_radial_span_mm:
        raise ValueError(f"The {seat_label} has no radial bearing width.")

    if seat_kind == "Cone":
        slope, intercept = np.polyfit(radial, z, 1)
        slope, intercept = float(slope), float(intercept)
        max_error = float(np.max(np.abs(z - (slope * radial + intercept))))
        if slope <= 0 or max_error > cone_residual_tol_mm:
            raise ValueError("Select the faces of one countersink coaxial with the bore.")
        included_angle_deg = float(np.degrees(2.0 * np.arctan(1.0 / slope)))
        seat_point = origin_arr + float(z.max()) * axis_unit
    else:
        max_error = float(np.ptp(z))
        if max_error > flatness_tol_mm:
            raise ValueError(f"The flat {seat_label} must be square to the {bore_label}.")
        slope, intercept, included_angle_deg = 0.0, float(np.mean(z)), None
        seat_point = origin_arr + intercept * axis_unit

    coverage = measure_axis_coverage(pts, origin_arr, x_vec, y_vec)
    if require_full_coverage and not coverage.is_complete:
        raise ValueError(f"Select all the split faces around the {seat_label}.")

    return SeatFeature(
        kind=seat_kind,
        inner_radius_mm=inner,
        outer_radius_mm=outer,
        axial_min_mm=float(z.min()),
        axial_max_mm=float(z.max()),
        slope=slope,
        intercept_mm=intercept,
        included_angle_deg=included_angle_deg,
        max_profile_error_mm=max_error,
        rim_axial_mm=float(z.max()),
        seat_point_mm=seat_point,
        coverage=coverage,
    )


def measure_bore_and_seat(
    model,
    bore_faces,
    seat_faces,
    *,
    cylinder=None,
    origin=None,
    axis=None,
    feature_label="bore",
    seat_label="seat",
    bore_label="bore",
    faces=None,
    points=None,
    owners=None,
    triangles=None,
    bore_points=None,
    seat_points=None,
    require_full_coverage=True,
    empty_error="A selected surface has no preview triangles.",
):
    """Measure a connected cylindrical bore and coaxial flat or conical seat.

    Operates purely on CAD preview geometry without requiring a wall face,
    assembly body role, or hardware specification. When ``origin`` and ``axis``
    are omitted, ``axis`` points from the bore toward the seat and ``origin`` is
    anchored at the bore end furthest from the seat.
    """
    faces_by_id = faces if faces is not None else {face["id"]: face for face in model["faces"]}
    if not bore_faces or not seat_faces:
        raise ValueError("Select both the cylindrical bore and its coaxial seat.")
    combined = list(bore_faces) + list(seat_faces)
    if len(set(combined)) != len(combined) or not set(combined) <= faces_by_id.keys():
        raise ValueError("Choose distinct bore and seat faces on this model.")
    kinds = {faces_by_id[i]["type"] for i in seat_faces}
    if kinds not in ({"Plane"}, {"Cone"}):
        raise ValueError("Choose one flat annular seat or one conical countersink.")
    seat_kind = next(iter(kinds))

    pts = np.asarray(model["points"], dtype=float) if points is None else np.asarray(points, dtype=float)
    face_owners = np.asarray(model["face_ids"]) if owners is None else np.asarray(owners)
    tris = np.asarray(model["triangles"], dtype=int) if triangles is None else np.asarray(triangles, dtype=int)

    if cylinder is None:
        cylinder = measure_connected_cylinder(
            model,
            bore_faces,
            feature_label=feature_label,
            faces=faces_by_id,
            points=pts,
            triangles=tris,
            owners=face_owners,
        )
    bore_pts = (
        face_patch_points(model, bore_faces, points=pts, triangles=tris, owners=face_owners, empty_error=empty_error)
        if bore_points is None
        else np.asarray(bore_points, dtype=float)
    )
    seat_pts = (
        face_patch_points(model, seat_faces, points=pts, triangles=tris, owners=face_owners, empty_error=empty_error)
        if seat_points is None
        else np.asarray(seat_points, dtype=float)
    )

    if axis is None:
        axis_vec = cylinder.axis.copy()
        if float((seat_pts.mean(axis=0) - bore_pts.mean(axis=0)) @ axis_vec) < 0:
            axis_vec = -axis_vec
    else:
        axis_vec = normalize_axis(axis)

    if origin is None:
        # Anchor at the bore end opposite the seat along the oriented axis.
        end_proj = [float(end @ axis_vec) for end in cylinder.ends]
        origin_vec = cylinder.ends[0] if end_proj[0] <= end_proj[1] else cylinder.ends[1]
    else:
        origin_vec = np.asarray(origin, dtype=float)

    x_vec, y_vec, axis_vec = min_component_frame(axis_vec, x_rule="seed_cross_axis")
    seat = measure_coaxial_seat(
        seat_pts,
        origin_vec,
        axis_vec,
        seat_kind,
        bore_radius_mm=cylinder.radius_mm,
        x=x_vec,
        y=y_vec,
        seat_label=seat_label,
        bore_label=bore_label,
        require_full_coverage=False,
    )
    bore_coverage = measure_axis_coverage(bore_pts, origin_vec, x_vec, y_vec)
    if require_full_coverage and (not bore_coverage.is_complete or not seat.coverage.is_complete):
        raise ValueError(f"Select all the split faces around the bore and {seat_label}.")

    bore_z = (bore_pts - origin_vec) @ axis_vec
    return BoreSeatFeature(
        cylinder=cylinder,
        seat=seat,
        origin_mm=origin_vec,
        axis=axis_vec,
        x=x_vec,
        y=y_vec,
        bore_axial_mm=(float(bore_z.min()), float(bore_z.max())),
        bore_coverage=bore_coverage,
    )


def cluster_coaxial_cylinders_2d(
    model,
    candidate_face_ids,
    origin,
    x,
    y,
    axis,
    *,
    min_z=None,
    center_tol_mm=0.15,
    target_diameter_mm=None,
    diameter_tol_mm=None,
    require_full_coverage=True,
    points=None,
    owners=None,
    triangles=None,
    face_verts=None,
):
    """Fit 2D circles in ``(origin, x, y)`` and cluster coaxial split cylindrical faces."""
    pts = np.asarray(model["points"], dtype=float) if points is None else np.asarray(points, dtype=float)
    origin_arr = np.asarray(origin, dtype=float)
    axis_arr = np.asarray(axis, dtype=float)
    basis = np.column_stack((np.asarray(x, dtype=float), np.asarray(y, dtype=float)))

    if face_verts is None:
        face_owners = np.asarray(model["face_ids"]) if owners is None else np.asarray(owners)
        tris = np.asarray(model["triangles"], dtype=int) if triangles is None else np.asarray(triangles, dtype=int)
        face_verts = {}
        in_wanted = np.isin(face_owners, list(candidate_face_ids))
        for fid, tri in zip(face_owners[in_wanted], tris[in_wanted]):
            bucket = face_verts.get(int(fid))
            if bucket is None:
                face_verts[int(fid)] = set(tri.tolist())
            else:
                bucket.update(tri.tolist())

    cyl_fits = []
    for fid in candidate_face_ids:
        verts = face_verts.get(fid)
        if not verts:
            continue
        face_pts = pts[sorted(verts)]
        if min_z is not None and float(((face_pts - origin_arr) @ axis_arr).min()) < min_z:
            continue
        uv = (face_pts - origin_arr) @ basis
        fit = fit_circle_2d(uv)
        if fit is None:
            continue
        if fit.max_residual_mm > max(0.03, 0.02 * fit.radius_mm):
            continue
        if target_diameter_mm is not None and diameter_tol_mm is not None:
            if abs(2.0 * fit.radius_mm - target_diameter_mm) > diameter_tol_mm:
                continue
        cyl_fits.append((fid, fit, uv))

    clusters = []
    for fid, fit, uv in cyl_fits:
        placed = False
        for cluster in clusters:
            if np.hypot(fit.center_u - cluster["uc"], fit.center_v - cluster["vc"]) <= center_tol_mm:
                cluster["fids"].append(fid)
                cluster["uvs"].append(uv)
                placed = True
                break
        if not placed:
            clusters.append({
                "uc": fit.center_u,
                "vc": fit.center_v,
                "radius": fit.radius_mm,
                "fids": [fid],
                "uvs": [uv],
            })

    result = []
    for cluster in clusters:
        bore_uv = np.vstack(cluster["uvs"])
        coverage = measure_circumferential_coverage(bore_uv, center=(cluster["uc"], cluster["vc"]))
        if require_full_coverage and not coverage.is_complete:
            continue
        result.append(
            CoaxialCylinderCluster(
                face_ids=sorted(cluster["fids"]),
                center_u=cluster["uc"],
                center_v=cluster["vc"],
                radius_mm=cluster["radius"],
                uv_points=bore_uv,
                coverage=coverage,
            )
        )
    return result


def measure_projected_seat_profile(uv, z, center_uv, seat_kind):
    """Measure radial bounds and flat/conical axial profile of projected seat vertices."""
    if seat_kind not in ("Plane", "Cone"):
        raise ValueError(f"Unsupported seat_kind: {seat_kind!r}")
    uv_arr = np.asarray(uv, dtype=float)
    z_arr = np.asarray(z, dtype=float)
    rad = np.hypot(uv_arr[:, 0] - float(center_uv[0]), uv_arr[:, 1] - float(center_uv[1]))
    inner, outer = float(rad.min()), float(rad.max())
    z_min, z_max, z_mean = float(z_arr.min()), float(z_arr.max()), float(z_arr.mean())
    z_span = float(np.ptp(z_arr))
    if seat_kind == "Cone":
        if outer - inner < 1e-12:
            return ProjectedSeatProfile(
                kind="Cone",
                inner_radius_mm=inner,
                outer_radius_mm=outer,
                z_min_mm=z_min,
                z_max_mm=z_max,
                z_mean_mm=z_mean,
                z_span_mm=z_span,
                slope=None,
                intercept_mm=None,
                max_axial_error_mm=None,
                included_angle_deg=None,
            )
        slope, intercept = np.polyfit(rad, z_arr, 1)
        slope, intercept = float(slope), float(intercept)
        max_error = float(np.max(np.abs(z_arr - (slope * rad + intercept))))
        angle = float(np.degrees(2.0 * np.arctan(1.0 / slope))) if slope > 0 else None
        return ProjectedSeatProfile(
            kind="Cone",
            inner_radius_mm=inner,
            outer_radius_mm=outer,
            z_min_mm=z_min,
            z_max_mm=z_max,
            z_mean_mm=z_mean,
            z_span_mm=z_span,
            slope=slope,
            intercept_mm=intercept,
            max_axial_error_mm=max_error,
            included_angle_deg=angle,
        )
    return ProjectedSeatProfile(
        kind="Plane",
        inner_radius_mm=inner,
        outer_radius_mm=outer,
        z_min_mm=z_min,
        z_max_mm=z_max,
        z_mean_mm=z_mean,
        z_span_mm=z_span,
        slope=0.0,
        intercept_mm=z_mean,
        max_axial_error_mm=z_span,
        included_angle_deg=None,
    )
