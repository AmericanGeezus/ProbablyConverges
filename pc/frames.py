"""Shared coordinate-frame conventions for geometry, loads, supports and solvers.

ProbablyConverges uses several distinct local frame conventions because different
subsystems have different invariants (viewer-solver parity, rotational invariance,
or saved-record stability). Keeping each convention explicit here avoids hidden
drift while preserving distinct conventions where they serve different purposes:

- ``canonical_axis_sign``: Deterministic sign for an unoriented axis (prefers +Z,
  breaking XY-plane ties by making the largest-magnitude component positive).
  Used by connected cylinder fitting and OCC revolution-axis extraction.
- ``y_projected_frame`` and ``bearing_quarter_planes``: Right-handed ``(x, y, axis)``
  frame projecting global +Y perpendicular to ``axis``, falling back to +X when
  ``||proj|| < 1e-6`` (axis nearly parallel to +/-Y), then rotating ``x`` around
  ``+axis`` by ``rotation_deg``. Mirrors ``web/frames.js`` (``yProjectedFrame``
  and ``BEARING_QUADRANTS``) so browser previews and the solver agree on offset
  arm points and bearing quadrant labels.
- ``min_component_frame`` and ``min_component_tangents``: Singularity-free
  right-handed ``(x, y, axis)`` frame seeded from the cardinal axis with smallest
  ``|axis_i|``. Three explicit in-plane rotation rules preserve existing consumer
  coordinates and solver deck orientations:
  * ``"axis_cross_seed"``: ``x = unit(axis x seed), y = axis x x``
    (cylinder fitting, contact patch projection, regional volume, restraint bases).
  * ``"seed_cross_axis"``: ``x = unit(seed x axis), y = axis x x``
    (wall-clamp local frame, directional layer material frame).
  * ``"project_seed"``: ``x = unit(seed - (seed . axis) * axis), y = axis x x``
    (CalculiX ``*ORIENTATION`` local axes, shaft-bearing moment basis).
- ``plane_xy_frame``: Right-handed ``(u, v, n)`` frame projecting +X when
  ``|n_x| < 0.9`` and +Y otherwise (face-workshop cutting sheets).

Rigid body placement for bed-face orientation (``face_placement_frame`` in
``pc/coordinates.py``) and two-vector body alignment (``assembly_correspondence``)
serve separate 3D rigid-transform roles and remain in their respective modules.
"""

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class BearingQuadrantSpec:
    """Shared solver/viewer definition for one shaft-bearing bore quadrant.

    Solver half-planes retain points satisfying ``normal @ point <= normal @ origin``.
    Viewer quadrant labels 1..4 sit in the retained ``(sign_x, sign_y)`` sectors.
    """

    index: int
    label: str
    half_plane_signs: tuple[int, int]
    retained_signs: tuple[int, int]
    arc_start_rad: float


BEARING_QUADRANT_SPECS: tuple[BearingQuadrantSpec, ...] = (
    BearingQuadrantSpec(0, "1", (1, 1), (-1, -1), float(np.pi)),
    BearingQuadrantSpec(1, "2", (1, -1), (-1, 1), float(np.pi / 2.0)),
    BearingQuadrantSpec(2, "3", (-1, -1), (1, 1), 0.0),
    BearingQuadrantSpec(3, "4", (-1, 1), (1, -1), float(3.0 * np.pi / 2.0)),
)


def normalize_axis(axis, *, min_norm=1e-12, error="Axis must be a finite nonzero 3D vector."):
    """Return a finite unit 3D vector or raise ValueError."""
    vec = np.asarray(axis, dtype=float)
    if vec.shape != (3,) or not np.isfinite(vec).all():
        raise ValueError(error)
    length = float(np.linalg.norm(vec))
    if not np.isfinite(length) or length <= min_norm:
        raise ValueError(error)
    return vec / length


def canonical_axis_sign(axis, *, z_tol=1e-9):
    """Return a unit axis with deterministic sign (+Z preferred, then dominant component)."""
    unit = normalize_axis(axis)
    if unit[2] < -z_tol or (abs(unit[2]) <= z_tol and unit[int(np.argmax(np.abs(unit)))] < 0):
        unit = -unit
    return unit


def y_projected_frame(axis, rotation_deg=0.0, *, fallback_tol=1e-6):
    """Right-handed ``(x, y, axis_unit)`` frame using +Y projection with +X fallback.

    Projects global +Y onto the plane perpendicular to ``axis``. When ``axis`` is
    nearly parallel to +/-Y (``||proj|| < fallback_tol``), falls back to projecting
    global +X. Rotates ``x`` around ``+axis`` by ``rotation_deg`` degrees (right-hand
    rule) and sets ``y = axis_unit x x``.

    This convention must stay identical to ``web/frames.js :: yProjectedFrame``.
    """
    z_axis = normalize_axis(axis)
    x = np.array([0.0, 1.0, 0.0]) - z_axis * z_axis[1]
    if np.linalg.norm(x) < fallback_tol:
        x = np.array([1.0, 0.0, 0.0]) - z_axis * z_axis[0]
    x /= np.linalg.norm(x)
    if rotation_deg:
        angle = np.deg2rad(rotation_deg)
        x = x * np.cos(angle) + np.cross(z_axis, x) * np.sin(angle)
    y = np.cross(z_axis, x)
    return x, y, z_axis


def bearing_quarter_planes(origin, axis, rotation_deg=0.0):
    """Four bore-quadrant half-plane pairs matching ``BEARING_QUADRANT_SPECS``.

    Each quadrant is ``[(n1, d1), (n2, d2)]`` retaining ``n @ p <= d``.
    """
    origin_arr = np.asarray(origin, dtype=float)
    x, y, _ = y_projected_frame(axis, rotation_deg)
    return [
        [
            (spec.half_plane_signs[0] * x, float((spec.half_plane_signs[0] * x) @ origin_arr)),
            (spec.half_plane_signs[1] * y, float((spec.half_plane_signs[1] * y) @ origin_arr)),
        ]
        for spec in BEARING_QUADRANT_SPECS
    ]


def min_component_frame(axis, *, x_rule="axis_cross_seed"):
    """Right-handed ``(x, y, axis_unit)`` frame seeded from the smallest ``|axis_i|``.

    Because ``min(|axis_i|) <= 1/sqrt(3)``, the seed is never nearly parallel to
    ``axis_unit`` (cross-product norm >= sqrt(2/3) ~= 0.8165).

    Supported ``x_rule`` values (all produce right-handed ``x x y = axis_unit``):
    - ``"axis_cross_seed"``: ``x = unit(axis_unit x seed), y = axis_unit x x``
    - ``"seed_cross_axis"``: ``x = unit(seed x axis_unit), y = axis_unit x x``
    - ``"project_seed"``: ``x = unit(seed - (seed . axis_unit) * axis_unit), y = axis_unit x x``
    """
    z_axis = normalize_axis(axis)
    seed = np.eye(3)[int(np.argmin(np.abs(z_axis)))]
    if x_rule == "axis_cross_seed":
        x = np.cross(z_axis, seed)
    elif x_rule == "seed_cross_axis":
        x = np.cross(seed, z_axis)
    elif x_rule == "project_seed":
        x = seed - z_axis * float(seed @ z_axis)
    else:
        raise ValueError(f"Unknown min_component_frame x_rule: {x_rule!r}")
    x /= np.linalg.norm(x)
    y = np.cross(z_axis, x)
    return x, y, z_axis


def min_component_tangents(normals):
    """Vectorized ``(N, 3)`` right-handed tangent pairs ``(t1, t2)`` using ``axis_cross_seed``."""
    arr = np.asarray(normals, dtype=float)
    seed = np.eye(3)[np.argmin(np.abs(arr), axis=1)]
    t1 = np.cross(arr, seed)
    t1 /= np.linalg.norm(t1, axis=1)[:, None]
    t2 = np.cross(arr, t1)
    return t1, t2


def plane_xy_frame(normal, *, x_threshold=0.9, error="A section plane needs a nonzero normal."):
    """Right-handed ``(u, v, n)`` frame projecting +X when ``|n_x| < x_threshold``, else +Y."""
    n = normalize_axis(normal, min_norm=0.0, error=error)
    seed = np.array([1.0, 0.0, 0.0] if abs(n[0]) < x_threshold else [0.0, 1.0, 0.0])
    u = seed - float(seed @ n) * n
    u /= np.linalg.norm(u)
    v = np.cross(n, u)
    return u, v, n
