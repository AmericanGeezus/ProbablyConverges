"""Canonical schema, unit conversion, kinematics, and conflict checks for prescribed displacements.

Supported modes:
- ``linear``: signed translation along a specified unit direction.
- ``face_normal``: signed translation along each node's local outward surface normal
  (positive = outward away from the solid; negative = inward).
- ``radial``: signed expansion or contraction relative to an axis
  (positive = outward away from the axis; negative = inward toward the axis).
- ``angular``: signed rotation in degrees about an axis (right-hand rule).

Units follow ``web/contracts/contact-fit.json`` for length (``mm`` = 1, ``in`` = 25.4)
and degrees (``deg``) for angular motion.
"""

from __future__ import annotations

from math import isclose, isfinite, radians
from typing import Annotated, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .contact_fit import FIT_UNITS
from .frames import normalize_axis

PrescribedMode = Literal["linear", "face_normal", "radial", "angular"]
PrescribedUnit = Literal["mm", "in", "deg"]
PrescribedCoupling = Literal["local", "rigid"]

LENGTH_UNITS = tuple(FIT_UNITS.keys())  # ("mm", "in")
ANGULAR_UNITS = ("deg",)

Vector = Annotated[list[float], Field(min_length=3, max_length=3)]
FaceID = Annotated[int, Field(strict=True, gt=0)]

LARGE_ANGLE_SMALL_DEFORM_WARNING_DEG = 5.0
AXIS_ALIGNMENT_TOL = 1e-9
ON_AXIS_TOL_MM = 1e-6


def canonical_prescribed_amount(mode: PrescribedMode, entered_amount: float, unit: PrescribedUnit) -> float:
    """Convert entered displacement into canonical ``mm`` (translation) or ``deg`` (rotation)."""
    value = float(entered_amount)
    if not isfinite(value):
        raise ValueError("Prescribed displacement amount must be finite.")
    if mode == "angular":
        if unit != "deg":
            raise ValueError("Angular prescribed displacements must use degrees ('deg').")
        return value
    if unit not in FIT_UNITS:
        raise ValueError(f"Unsupported length unit for prescribed displacement: {unit!r}")
    return value * float(FIT_UNITS[unit]["mm_per_unit"])


class PrescribedDisplacement(BaseModel):
    """One general-purpose prescribed displacement setup item."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    id: str = Field(min_length=1, max_length=64)
    name: str | None = Field(default=None, max_length=120)
    mode: PrescribedMode
    enabled: bool = True
    faces: list[FaceID] = Field(min_length=1, max_length=10000)
    entered_amount: float
    unit: PrescribedUnit
    amount: float
    direction: Vector | None = None
    axis_origin_mm: Vector | None = None
    axis_direction: Vector | None = None
    coupling: PrescribedCoupling | None = None

    @model_validator(mode="after")
    def validate_definition(self):
        if len(set(self.faces)) != len(self.faces):
            raise ValueError(f"Prescribed displacement {self.id} lists a face more than once.")
        expected = canonical_prescribed_amount(self.mode, self.entered_amount, self.unit)
        if not isclose(expected, self.amount, rel_tol=1e-9, abs_tol=1e-12):
            raise ValueError(
                f"Prescribed displacement {self.id} amount ({self.amount}) does not match "
                f"entered_amount ({self.entered_amount} {self.unit})."
            )
        if self.mode == "linear":
            if self.direction is None:
                raise ValueError(f"Linear prescribed displacement {self.id} requires a direction.")
            unit_dir = normalize_axis(
                self.direction,
                min_norm=1e-12,
                error=f"Linear prescribed displacement {self.id} direction cannot be zero.",
            )
            self.direction = unit_dir.tolist()
            if self.coupling is None:
                self.coupling = "local"
        elif self.mode == "face_normal":
            if self.coupling is None:
                self.coupling = "local"
            if self.coupling == "rigid":
                raise ValueError(
                    f"Face-normal prescribed displacement {self.id} applies local surface travel "
                    "and does not support rigid coupling."
                )
        elif self.mode == "radial":
            if self.axis_origin_mm is None or self.axis_direction is None:
                raise ValueError(
                    f"Radial prescribed displacement {self.id} requires axis_origin_mm and axis_direction."
                )
            unit_axis = normalize_axis(
                self.axis_direction,
                min_norm=1e-12,
                error=f"Radial prescribed displacement {self.id} axis direction cannot be zero.",
            )
            self.axis_direction = unit_axis.tolist()
            if self.coupling is None:
                self.coupling = "local"
            if self.coupling == "rigid":
                raise ValueError(
                    f"Radial prescribed displacement {self.id} applies local radial expansion/contraction "
                    "and does not support rigid coupling."
                )
        elif self.mode == "angular":
            if self.axis_origin_mm is None or self.axis_direction is None:
                raise ValueError(
                    f"Angular prescribed displacement {self.id} requires axis_origin_mm and axis_direction."
                )
            unit_axis = normalize_axis(
                self.axis_direction,
                min_norm=1e-12,
                error=f"Angular prescribed displacement {self.id} axis direction cannot be zero.",
            )
            self.axis_direction = unit_axis.tolist()
            if self.coupling is None:
                self.coupling = "rigid"
        return self


def enabled_prescribed_displacements(items) -> list[dict]:
    """Return enabled prescribed displacement items as plain dicts."""
    out = []
    for item in items or ():
        data = item.model_dump() if hasattr(item, "model_dump") else dict(item)
        if data.get("enabled", True):
            out.append(data)
    return out


def compute_outward_node_normals(
    all_points: np.ndarray,
    elements: np.ndarray,
    surface6: np.ndarray,
    owners: np.ndarray,
    face_ids,
) -> dict[int, np.ndarray]:
    """Area-weighted outward unit normal at every node on ``face_ids`` from C3D10 facets.

    Orientation is verified against the owning tetrahedral element centroid so
    normals always point outward from the solid even if triangle winding varies.
    """
    mask = np.isin(owners, list(face_ids))
    facets = surface6[mask]
    if not len(facets):
        return {}
    # Map corner-sorted triples to owning tet index & centroid for outward orientation
    corner_to_tet: dict[tuple[int, int, int], int] = {}
    tet_faces = ((0, 1, 2), (0, 1, 3), (0, 2, 3), (1, 2, 3))
    for elem_idx, elem in enumerate(elements):
        for a, b, c in tet_faces:
            key = tuple(sorted((int(elem[a]), int(elem[b]), int(elem[c]))))
            corner_to_tet[key] = elem_idx

    accum: dict[int, np.ndarray] = {}
    for tri in facets:
        c0, c1, c2 = int(tri[0]), int(tri[1]), int(tri[2])
        p0, p1, p2 = all_points[c0], all_points[c1], all_points[c2]
        n = np.cross(p1 - p0, p2 - p0)
        area2 = float(np.linalg.norm(n))
        if area2 <= 1e-18:
            continue
        key = tuple(sorted((c0, c1, c2)))
        elem_idx = corner_to_tet.get(key)
        if elem_idx is not None:
            centroid = all_points[elements[elem_idx, :4]].mean(axis=0)
            face_center = (p0 + p1 + p2) / 3.0
            if float(np.dot(n, face_center - centroid)) < 0.0:
                n = -n
        # Distribute area-weighted normal to all 6 nodes (corners + midsides) of the quadratic tri
        for nid in tri:
            idx = int(nid)
            prev = accum.get(idx)
            if prev is None:
                accum[idx] = n.copy()
            else:
                prev += n

    normals: dict[int, np.ndarray] = {}
    for nid, vec in accum.items():
        mag = float(np.linalg.norm(vec))
        if mag > 1e-12:
            normals[nid] = vec / mag
    return normals


def compute_radial_vectors(
    all_points: np.ndarray,
    node_indices,
    axis_origin_mm,
    axis_direction,
    *,
    item_id: str = "",
) -> dict[int, np.ndarray]:
    """Unit outward radial vector ``e_r`` from ``(axis_origin_mm, axis_direction)`` at each node."""
    origin = np.asarray(axis_origin_mm, dtype=float)
    axis = normalize_axis(axis_direction, min_norm=1e-12, error="Axis direction cannot be zero.")
    vectors: dict[int, np.ndarray] = {}
    on_axis = []
    for nid in node_indices:
        idx = int(nid)
        rel = all_points[idx] - origin
        perp = rel - float(np.dot(rel, axis)) * axis
        r = float(np.linalg.norm(perp))
        if r < ON_AXIS_TOL_MM:
            on_axis.append(idx + 1)
            continue
        vectors[idx] = perp / r
    if on_axis:
        label = f" {item_id}" if item_id else ""
        raise ValueError(
            f"Radial prescribed displacement{label} includes {len(on_axis)} node(s) lying on "
            "the reference axis where radial direction is undefined."
        )
    return vectors


def compute_circumferential_vectors(
    all_points: np.ndarray,
    node_indices,
    axis_origin_mm,
    axis_direction,
    *,
    item_id: str = "",
) -> tuple[dict[int, np.ndarray], dict[int, float]]:
    """Unit tangent ``e_theta = axis x e_r`` and radius ``r`` at each node."""
    origin = np.asarray(axis_origin_mm, dtype=float)
    axis = normalize_axis(axis_direction, min_norm=1e-12, error="Axis direction cannot be zero.")
    tangents: dict[int, np.ndarray] = {}
    radii: dict[int, float] = {}
    on_axis = []
    for nid in node_indices:
        idx = int(nid)
        rel = all_points[idx] - origin
        perp = rel - float(np.dot(rel, axis)) * axis
        r = float(np.linalg.norm(perp))
        if r < ON_AXIS_TOL_MM:
            on_axis.append(idx + 1)
            continue
        er = perp / r
        tangents[idx] = np.cross(axis, er)
        radii[idx] = r
    if on_axis:
        label = f" {item_id}" if item_id else ""
        raise ValueError(
            f"Local angular prescribed displacement{label} includes {len(on_axis)} node(s) "
            "lying on the rotation axis where circumferential travel is zero/undefined."
        )
    return tangents, radii


def axis_aligned_dof(direction: np.ndarray) -> tuple[int, float] | None:
    """Return ``(dof_0based, sign)`` if ``direction`` aligns with ±X/±Y/±Z, else ``None``."""
    d = np.asarray(direction, dtype=float)
    for k in range(3):
        if abs(abs(d[k]) - 1.0) <= AXIS_ALIGNMENT_TOL:
            return k, (1.0 if d[k] >= 0 else -1.0)
    return None


def angular_displacement_mm(radius_mm: float, angle_deg: float) -> float:
    """Small-angle circumferential arc travel ``r * theta_rad``."""
    return float(radius_mm) * radians(float(angle_deg))


def resolve_nodal_equations_and_conflicts(
    fixed_nodes: set[int],
    point_constraints: dict[int, set[int]],
    node_equations: dict[int, list[tuple[str, np.ndarray, float]]],
) -> tuple[list[tuple[int, str, np.ndarray, float, int]], list[str]]:
    """Assign independent pivot DOFs per node and reject contradictory or redundant constraints.

    Parameters
    ----------
    fixed_nodes:
        0-based node indices fixed in all 3 DOFs.
    point_constraints:
        Mapping ``node_0based -> set of fixed DOF indices (0..2)``.
    node_equations:
        Mapping ``node_0based -> [(item_id, unit_direction, rhs_mm), ...]``.

    Returns
    -------
    ``(ordered_equations, warnings)`` where each entry in ``ordered_equations`` is
    ``(node_0based, item_id, unit_direction, rhs_mm, pivot_dof_0based)``.
    """
    ordered = []
    warnings = []
    for node in sorted(node_equations):
        entries = node_equations[node]
        # Basis of already constrained directions (starting with fixed/point DOFs)
        basis: list[tuple[str, np.ndarray, float]] = []
        if node in fixed_nodes:
            for item_id, d, rhs in entries:
                if abs(rhs) > 1e-9:
                    raise ValueError(
                        f"Prescribed displacement {item_id} conflicts with a fixed support "
                        f"at shared node {node + 1} (requested {rhs:.4g} mm vs fixed 0 mm)."
                    )
            for k in range(3):
                e = np.zeros(3)
                e[k] = 1.0
                basis.append(("fixed_support", e, 0.0))
        elif node in point_constraints:
            for k in sorted(point_constraints[node]):
                e = np.zeros(3)
                e[k] = 1.0
                basis.append((f"point_restraint_{'XYZ'[k]}", e, 0.0))

        used_pivots: set[int] = set()
        if node in fixed_nodes:
            used_pivots = {0, 1, 2}
        elif node in point_constraints:
            used_pivots = set(point_constraints[node])

        # Maintain reduced basis to test linear dependence & RHS consistency
        reduced_rows: list[tuple[str, np.ndarray, float]] = list(basis)
        for item_id, d_raw, rhs in entries:
            d = np.asarray(d_raw, dtype=float)
            d = d / max(float(np.linalg.norm(d)), 1e-18)
            # Reduce against existing basis
            rem_d = d.copy()
            rem_rhs = float(rhs)
            for src_id, b_vec, b_rhs in reduced_rows:
                proj = float(np.dot(rem_d, b_vec))
                rem_d = rem_d - proj * b_vec
                rem_rhs = rem_rhs - proj * b_rhs
            rem_norm = float(np.linalg.norm(rem_d))
            if rem_norm < 1e-6:
                if abs(rem_rhs) > 1e-6:
                    raise ValueError(
                        f"Conflicting prescribed displacement constraints at node {node + 1}: "
                        f"{item_id} is incompatible with existing constraints "
                        f"(residual {rem_rhs:.4g} mm)."
                    )
                # Redundant but compatible — skip emitting a duplicate equation
                continue
            # Pick a free pivot DOF with largest magnitude in original d (or rem_d)
            candidates = [k for k in range(3) if k not in used_pivots]
            if not candidates:
                raise ValueError(
                    f"Overconstrained node {node + 1}: cannot add prescribed displacement {item_id}."
                )
            pivot = max(candidates, key=lambda k: abs(rem_d[k]))
            if abs(d[pivot]) < 1e-6:
                pivot = max(candidates, key=lambda k: abs(d[k]))
            used_pivots.add(pivot)
            reduced_rows.append((item_id, rem_d / rem_norm, rem_rhs / rem_norm))
            ordered.append((node, item_id, d, float(rhs), pivot))
    return ordered, warnings


def validate_prescribed_displacements_setup(setup_or_dict) -> list[str]:
    """Validate structural/compatibility constraints on prescribed displacements."""
    data = setup_or_dict.model_dump() if hasattr(setup_or_dict, "model_dump") else setup_or_dict
    items = data.get("prescribed_displacements") or []
    ids = [item["id"] if isinstance(item, dict) else item.id for item in items]
    if len(ids) != len(set(ids)):
        raise ValueError("Prescribed displacement IDs must be unique.")

    warnings = []
    supports = data.get("supports") or []
    fixed_faces = set()
    for sup in supports:
        s = sup if isinstance(sup, dict) else sup.model_dump()
        if s.get("kind") == "fixed":
            fixed_faces.update(s.get("faces") or ())

    analysis = data.get("analysis") or {}
    if hasattr(analysis, "model_dump"):
        analysis = analysis.model_dump()
    large_def = bool(analysis.get("large_deflection", data.get("large_deflection", False)))

    for raw in items:
        item = raw if isinstance(raw, dict) else raw.model_dump()
        if not item.get("enabled", True):
            continue
        overlap = fixed_faces.intersection(item.get("faces") or ())
        if overlap:
            raise ValueError(
                f"Prescribed displacement {item['id']} overlaps fixed support face(s) "
                f"{sorted(overlap)[:10]}. Remove the overlap so each face has one motion rule."
            )
        if item.get("mode") == "angular":
            coupling = item.get("coupling") or "rigid"
            angle = abs(float(item.get("amount", 0.0)))
            if coupling == "local" and large_def:
                raise ValueError(
                    f"Angular prescribed displacement {item['id']} uses local small-angle coupling, "
                    "which is incompatible with large deflection. Switch coupling to 'rigid' or turn off large deflection."
                )
            if angle > LARGE_ANGLE_SMALL_DEFORM_WARNING_DEG and not large_def:
                warnings.append(
                    f"Angular prescribed displacement {item['id']} requests {item['amount']:g} deg "
                    "with small deformation enabled. Enable large deflection for accurate finite-rotation geometry."
                )
    return warnings
