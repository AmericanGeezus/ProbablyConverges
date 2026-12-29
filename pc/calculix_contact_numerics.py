"""Shared CalculiX contact penalty, stick-slope, and gap-bearing numerics.

Single authoritative owner for numerical contact parameters emitted to CalculiX
decks and reused during post-solve force reconstruction:

- Linear pressure-overclosure penalty stiffness: ``k_n = 50 * E / h`` [N/mm^3],
  with formulation-specific weighting:
  - deformable-to-deformable pairs (``pair_surface_penalty``) use the minimum
    Young's modulus and minimum mesh size across the contacting bodies;
  - rigid-fixture-to-deformable-body contact (``fixture_surface_penalty``) uses
    the deformable body's Young's modulus and mesh size;
  - unilateral GAPUNI shaft bearing (``gap_bearing_parameters``) scales the
    surface penalty density by each node's tributary area [mm^2] to form nodal
    spring stiffness ``K_gap = k_n * A_node`` [N/mm].
- Coulomb friction stick slope: ``k_t = k_n / 100`` [N/mm^3] when ``mu > 0``,
  else ``None`` (frictionless).
- Open-gap stabilization stiffness for ``*GAP`` (``GAPUNI``): ``1e-6`` N/mm.

Keeping deck emission and force reconstruction bound to the same parameter
objects guarantees that reported contact evidence and reconstructed bearing
forces always match the exact numerical stiffness solved by CalculiX.
"""

from __future__ import annotations

from dataclasses import dataclass
from math import isfinite

import numpy as np

PENALTY_STIFFNESS_MULTIPLIER = 50.0
STICK_SLOPE_DIVISOR = 100.0
GAP_OPEN_STIFFNESS_N_MM = 1e-6
SURFACE_PENALTY_FORMULATION = "small-sliding face-to-face penalty"


@dataclass(frozen=True)
class SurfacePenaltyParameters:
    """Resolved linear penalty contact parameters for a surface-to-surface pair."""

    normal_stiffness_n_mm3: float
    stick_slope_n_mm3: float | None
    friction_mu: float | None
    young_mpa: float | None = None
    mesh_size_mm: float | None = None
    formulation: str = SURFACE_PENALTY_FORMULATION


@dataclass(frozen=True)
class GapBearingParameters:
    """Resolved area-weighted unilateral GAPUNI stiffnesses for shaft bearing."""

    surface_stiffness_n_mm3: float
    nodal_stiffness_n_mm: np.ndarray
    open_stiffness_n_mm: float
    young_mpa: float
    mesh_size_mm: float


def surface_penalty_stiffness(young_mpa: float, mesh_size_mm: float) -> float:
    """Linear pressure-overclosure penalty density ``50 * E / h`` in N/mm^3."""
    young = float(young_mpa)
    size = float(mesh_size_mm)
    if not (isfinite(young) and young > 0):
        raise ValueError("Contact penalty stiffness requires a finite positive Young's modulus.")
    if not (isfinite(size) and size > 0):
        raise ValueError("Contact penalty stiffness requires a finite positive mesh size.")
    return PENALTY_STIFFNESS_MULTIPLIER * young / size


def coulomb_stick_slope(
    normal_stiffness_n_mm3: float,
    friction_mu: float | None,
) -> float | None:
    """Elastic stick slope ``k_n / 100`` in N/mm^3 when friction is active, else ``None``."""
    normal = float(normal_stiffness_n_mm3)
    if not (isfinite(normal) and normal > 0):
        raise ValueError("Stick slope requires a finite positive normal penalty stiffness.")
    if friction_mu is None:
        return None
    mu = float(friction_mu)
    if not (isfinite(mu) and mu >= 0):
        raise ValueError("Friction coefficient must be finite and non-negative.")
    if mu == 0:
        return None
    return normal / STICK_SLOPE_DIVISOR


def surface_penalty_from_stiffness(
    normal_stiffness_n_mm3: float,
    *,
    friction_mu: float | None = None,
    formulation: str = SURFACE_PENALTY_FORMULATION,
) -> SurfacePenaltyParameters:
    """Construct penalty parameters from an already-computed normal stiffness [N/mm^3]."""
    normal = float(normal_stiffness_n_mm3)
    if not (isfinite(normal) and normal > 0):
        raise ValueError("Contact penalty stiffness must be finite and positive.")
    stick = coulomb_stick_slope(normal, friction_mu)
    return SurfacePenaltyParameters(
        normal_stiffness_n_mm3=normal,
        stick_slope_n_mm3=stick,
        friction_mu=float(friction_mu) if stick is not None else None,
        young_mpa=None,
        mesh_size_mm=None,
        formulation=formulation,
    )


def pair_surface_penalty(
    young_moduli_mpa,
    mesh_sizes_mm,
    *,
    friction_mu: float | None = None,
    formulation: str = SURFACE_PENALTY_FORMULATION,
) -> SurfacePenaltyParameters:
    """Penalty parameters for a deformable-to-deformable contact pair.

    Uses the conservative minimum Young's modulus and minimum characteristic
    mesh size across the contacting bodies.
    """
    moduli = [float(value) for value in young_moduli_mpa]
    sizes = [float(value) for value in mesh_sizes_mm]
    if not moduli or not sizes:
        raise ValueError("Deformable contact pairs require moduli and mesh sizes for each body.")
    young = min(moduli)
    size = min(sizes)
    normal = surface_penalty_stiffness(young, size)
    stick = coulomb_stick_slope(normal, friction_mu)
    return SurfacePenaltyParameters(
        normal_stiffness_n_mm3=normal,
        stick_slope_n_mm3=stick,
        friction_mu=float(friction_mu) if stick is not None else None,
        young_mpa=young,
        mesh_size_mm=size,
        formulation=formulation,
    )


def fixture_surface_penalty(
    young_mpa: float,
    mesh_size_mm: float,
    *,
    friction_mu: float | None = None,
    formulation: str = SURFACE_PENALTY_FORMULATION,
) -> SurfacePenaltyParameters:
    """Penalty parameters for a rigid fixture contacting one deformable body."""
    young = float(young_mpa)
    size = float(mesh_size_mm)
    normal = surface_penalty_stiffness(young, size)
    stick = coulomb_stick_slope(normal, friction_mu)
    return SurfacePenaltyParameters(
        normal_stiffness_n_mm3=normal,
        stick_slope_n_mm3=stick,
        friction_mu=float(friction_mu) if stick is not None else None,
        young_mpa=young,
        mesh_size_mm=size,
        formulation=formulation,
    )


def write_surface_interaction(
    line,
    interaction_name: str,
    slave: str,
    master: str,
    penalty: SurfacePenaltyParameters,
    *,
    clearance_mm: float | None = None,
):
    """Emit CalculiX surface-to-surface linear penalty interaction cards."""
    line(f"*SURFACE INTERACTION,NAME={interaction_name}")
    line(f"*SURFACE BEHAVIOR,PRESSURE-OVERCLOSURE=LINEAR\n{penalty.normal_stiffness_n_mm3:.12g}")
    if penalty.stick_slope_n_mm3 is not None:
        line(f"*FRICTION\n{penalty.friction_mu:.12g},{penalty.stick_slope_n_mm3:.12g}")
    line(f"*CONTACT PAIR,INTERACTION={interaction_name},TYPE=SURFACE TO SURFACE")
    line(f"{slave},{master}")
    if clearance_mm is not None:
        line(f"*CLEARANCE,MASTER={master},SLAVE={slave},VALUE={clearance_mm:.12g}")


def gap_bearing_parameters(
    young_mpa: float,
    mesh_size_mm: float,
    tributary_areas_mm2,
    *,
    open_stiffness_n_mm: float = GAP_OPEN_STIFFNESS_N_MM,
) -> GapBearingParameters:
    """Area-weighted GAPUNI spring stiffnesses ``(50 * E / h) * A_node`` [N/mm]."""
    areas = np.asarray(tributary_areas_mm2, dtype=float)
    if areas.ndim != 1 or not np.all(np.isfinite(areas)) or np.any(areas < 0):
        raise ValueError("Bearing tributary areas must be a 1-D finite non-negative array.")
    open_k = float(open_stiffness_n_mm)
    if not (isfinite(open_k) and open_k > 0):
        raise ValueError("Open-gap stabilization stiffness must be finite and positive.")
    surface_stiffness = surface_penalty_stiffness(young_mpa, mesh_size_mm)
    nodal_stiffness = surface_stiffness * areas
    return GapBearingParameters(
        surface_stiffness_n_mm3=surface_stiffness,
        nodal_stiffness_n_mm=nodal_stiffness,
        open_stiffness_n_mm=open_k,
        young_mpa=float(young_mpa),
        mesh_size_mm=float(mesh_size_mm),
    )


def write_gap_bearing_elements(
    line,
    first_element: int,
    shaft_first_node: int,
    nodes,
    normals,
    gaps,
    bearing_params: GapBearingParameters,
    *,
    prefix: str = "BEARING",
) -> int:
    """Emit CalculiX ``GAPUNI`` elements and ``*GAP`` cards from ``bearing_params``."""
    count = len(bearing_params.nodal_stiffness_n_mm)
    if not (len(nodes) == len(normals) == len(gaps) == count):
        raise ValueError("Bearing nodes, normals, gaps, and stiffnesses must have matching length.")
    open_token = (
        "1.e-6"
        if bearing_params.open_stiffness_n_mm == 1e-6
        else f"{bearing_params.open_stiffness_n_mm:.12g}"
    )
    for i, (node, normal, stiffness, gap) in enumerate(
        zip(nodes, normals, bearing_params.nodal_stiffness_n_mm, gaps, strict=True)
    ):
        name = f"{prefix}{i + 1}"
        line(f"*ELEMENT,TYPE=GAPUNI,ELSET={name}")
        line(f"{first_element + i},{shaft_first_node + i},{int(node) + 1}")
        line(f"*GAP,ELSET={name}")
        line(
            f"{gap:.12g},"
            + ",".join(f"{x:.12g}" for x in normal)
            + f",,{stiffness:.12g},{open_token}"
        )
    return first_element + count


def reconstruct_gap_bearing_forces(
    part_u,
    shaft_u,
    normals,
    gaps,
    bearing_params: GapBearingParameters,
):
    """Reconstruct nodal GAPUNI forces and fixed-direction gap couple from solved motion.

    Uses ``bearing_params.nodal_stiffness_n_mm`` directly so the post-solve
    force law is guaranteed identical to the stiffness emitted to ``*GAP``.
    """
    part_u = np.asarray(part_u, dtype=float)
    shaft_u = np.asarray(shaft_u, dtype=float)
    normals = np.asarray(normals, dtype=float)
    gaps = np.asarray(gaps, dtype=float)
    if len(part_u) != len(bearing_params.nodal_stiffness_n_mm):
        raise ValueError("Displacement rows do not match bearing gap stiffness count.")
    slip = part_u - shaft_u
    overlap = np.maximum(-gaps - np.einsum("ij,ij->i", slip, normals), 0)
    contact_force = (bearing_params.nodal_stiffness_n_mm * overlap)[:, None] * normals
    gap_moment = np.cross(slip, contact_force).sum(axis=0)
    return slip, overlap, contact_force, gap_moment
