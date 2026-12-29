"""Resolve full fixed supports on the solver's quadratic surface mesh."""

import numpy as np


def fixed_surface_mask(owners, selected):
    mask = np.isin(owners, selected)
    missing = set(selected) - set(np.unique(owners[mask]))
    if missing:
        ids = ", ".join(str(face) for face in sorted(missing))
        raise ValueError(f"Fixed support faces have no mesh facets: {ids}.")
    return mask


def fixed_support_receipt(owners, mask, nodes):
    return {
        "face_ids": np.unique(owners[mask]).tolist(),
        "node_count": len(nodes),
    }
