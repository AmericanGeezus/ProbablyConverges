"""Hardening cards and validated equivalent plastic strain output."""

import numpy as np


def write_hardening(line, model):
    line("*PLASTIC,HARDENING=ISOTROPIC")
    for stress, strain in model["points"]:
        line(f"{stress:.12g},{strain:.12g},293")


def plastic_strain(rows, plastic_cells, stress_ids):
    """Align plastic strain by element and integration point across materials."""
    ids = rows[:, :2].astype(int)
    if (
        not np.array_equal(ids, rows[:, :2])
        or np.any((ids[:, 0] < 1) | (ids[:, 0] > len(plastic_cells)))
        or np.any((ids[:, 1] < 1) | (ids[:, 1] > 4))
    ):
        raise ValueError("CalculiX returned invalid plastic strain integration-point IDs.")
    indices = (ids[:, 0] - 1) * 4 + ids[:, 1] - 1
    seen = np.zeros(len(stress_ids), dtype=bool)
    seen[indices] = True
    if np.count_nonzero(seen) != len(indices) or not seen.reshape(-1, 4)[plastic_cells].all():
        raise ValueError("CalculiX did not report each plastic integration point exactly once.")
    if np.any(rows[:, 2] < 0) or np.any(rows[~plastic_cells[ids[:, 0] - 1], 2] != 0):
        raise ValueError(
            "CalculiX returned invalid equivalent plastic strain for the assigned sections."
        )
    values = np.zeros(len(stress_ids))
    values[indices] = rows[:, 2]
    return np.column_stack((stress_ids, values))
