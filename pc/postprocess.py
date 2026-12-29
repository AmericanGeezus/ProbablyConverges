"""Solver-agnostic field post-processing.

Every solver returns stress (and strain) tensors at integration points. The
scalars derived from them — von Mises, strain norm, layer opening/shear/demand —
must not depend on which solver produced the tensors. Adapters convert their
native output to tensors in study coordinates, then share these routines.
"""

import numpy as np

# CalculiX DAT tensor column order: xx, yy, zz, xy, xz, yz.
CCX_VOIGT = ((0, 0), (1, 1), (2, 2), (0, 1), (0, 2), (1, 2))


def tensor_from_voigt(values):
    """(..., 6) symmetric tensor components in CCX order -> (..., 3, 3) tensors."""
    values = np.asarray(values, dtype=float)
    if values.shape[-1] != 6:
        raise ValueError("Expected six tensor components per sample.")
    out = np.zeros(values.shape[:-1] + (3, 3))
    for col, (a, b) in enumerate(CCX_VOIGT):
        out[..., a, b] = values[..., col]
        out[..., b, a] = values[..., col]
    return out


def von_mises(stress):
    """Von Mises equivalent stress from (..., 3, 3) Cauchy stress tensors."""
    stress = np.asarray(stress, dtype=float)
    s = stress
    return np.sqrt(
        np.maximum(
            0,
            0.5
            * (
                (s[..., 0, 0] - s[..., 1, 1]) ** 2
                + (s[..., 1, 1] - s[..., 2, 2]) ** 2
                + (s[..., 2, 2] - s[..., 0, 0]) ** 2
            )
            + 3 * (s[..., 0, 1] ** 2 + s[..., 0, 2] ** 2 + s[..., 1, 2] ** 2),
        )
    )


def strain_norm(strain):
    """Scalar norm of the small-strain tensor, from (..., 3, 3) tensors."""
    strain = np.asarray(strain, dtype=float)
    return np.sqrt(np.einsum("...ij,...ij->...", strain, strain))


def layer_indicators(stress, normal, properties, vm):
    """Opening and sliding tractions plus demand percentages at each sample.

    stress is (..., 3, 3) in study coordinates; normal is the unit layer
    normal; vm is the von Mises stress at the same samples. Works identically
    for elastic and plastic runs: these are tractions across the assumed layer
    plane, not a failure or separation simulation.
    """
    n = np.asarray(normal, dtype=float)
    n /= np.linalg.norm(n)
    traction = np.einsum("...ij,j->...i", stress, n)
    normal_stress = np.einsum("...i,i->...", traction, n)
    opening = np.maximum(normal_stress, 0.0)
    tangent = traction - np.einsum("...,i->...i", normal_stress, n)
    shear = np.sqrt(np.maximum(0.0, np.einsum("...i,...i->...", tangent, tangent)))
    demand = 100 * np.maximum(
        opening / properties["layer_tensile_mpa"], shear / properties["layer_shear_mpa"]
    )
    yielding = 100 * vm / properties["yield_mpa"]
    return {
        "layer_opening": opening,
        "layer_shear": shear,
        "layer_demand": demand,
        "yield_demand": yielding,
    }
