"""Imprint a grid on one planar CAD face and verify the exported STEP."""

import math
import sys
from bisect import bisect_left, bisect_right
from collections import defaultdict
from pathlib import Path

import gmsh
import numpy as np

from .geometry import opened, preview
from .storage import write_json


def boundary_faces():
    volumes = gmsh.model.getEntities(3)
    if len(volumes) != 1:
        raise ValueError("Subdivision must leave one solid.")
    boundary = set(gmsh.model.getBoundary(volumes, oriented=False))
    if boundary != set(gmsh.model.getEntities(2)):
        raise ValueError("The model contains surfaces outside the solid boundary.")
    return volumes[0], sorted(boundary)


def signatures(entities):
    occ = gmsh.model.occ
    return {
        tag: (gmsh.model.getType(dim, tag), occ.getMass(dim, tag), occ.getCenterOfMass(dim, tag))
        for dim, tag in entities
    }


def correspondence(source, target, *, relative_tolerance=None, center_tolerance=None):
    """Map uniquely matching CAD entities in the same coordinate frame."""
    groups = defaultdict(list)
    for tag, (kind, measure, _) in target.items():
        groups[kind].append((measure, tag))
    for group in groups.values():
        group.sort()
    matches = {}
    for tag, (kind, measure, center) in source.items():
        group = groups[kind]
        # OCC's mass integration over trimmed splines can change slightly
        # after STEP serializes their trimming curves.
        spline = "spline" in kind.lower()
        relative = relative_tolerance if relative_tolerance is not None else (5e-5 if spline else 1e-7)
        distance = center_tolerance if center_tolerance is not None else (1e-4 if spline else 1e-5)
        tolerance = max(abs(measure) * relative, 1e-7)
        lo = bisect_left(group, measure - tolerance, key=lambda candidate: candidate[0])
        hi = bisect_right(group, measure + tolerance, key=lambda candidate: candidate[0])
        candidates = [
            other
            for _, other in group[lo:hi]
            if math.dist(center, target[other][2]) <= distance
        ]
        if len(candidates) == 1:
            matches[tag] = candidates[0]
    return matches


def straight_edges():
    return signatures(
        edge for edge in gmsh.model.getEntities(1) if gmsh.model.getType(*edge) == "Line"
    )


def clipped_grid(face, rows, columns):
    occ = gmsh.model.occ
    lo, hi = gmsh.model.getParametrizationBounds(2, face)
    u = np.linspace(lo[0], hi[0], columns + 1)
    v = np.linspace(lo[1], hi[1], rows + 1)
    cells = {}
    for row in range(rows):
        for col in range(columns):
            corners = [(col, row), (col + 1, row), (col + 1, row + 1), (col, row + 1)]
            vertices = [
                occ.addPoint(*gmsh.model.getValue(2, face, [u[i], v[j]])) for i, j in corners
            ]
            edges = [occ.addLine(a, b) for a, b in zip(vertices, vertices[1:] + vertices[:1])]
            sheet = occ.addPlaneSurface([occ.addCurveLoop(edges)])
            clipped, _ = occ.intersect(occ.copy([(2, face)]), [(2, sheet)])
            patches = [item for item in clipped if item[0] == 2]
            if patches:
                cells[f"{row + 1},{col + 1}"] = patches
    return cells


def build(source, target, face, rows, columns):
    with opened(source):
        occ = gmsh.model.occ
        solid, boundary = boundary_faces()
        if (2, face) not in boundary or gmsh.model.getType(2, face) != "Plane":
            raise ValueError("Choose a flat CAD face to subdivide.")
        original = signatures(boundary)
        original_edges = straight_edges()
        volume = occ.getMass(*solid)
        cells = clipped_grid(face, rows, columns)
        if len(cells) < 2:
            raise ValueError("This grid does not divide the face into multiple cells.")
        tools = [patch for patches in cells.values() for patch in patches]
        _, history = occ.fragment([solid], tools)
        occ.synchronize()
        _, boundary = boundary_faces()
        imprinted = signatures(boundary)
        descendants = {patch: mapped for patch, mapped in zip(tools, history[1:], strict=True)}
        cells = {
            key: sorted({tag for patch in patches for dim, tag in descendants[patch] if dim == 2})
            for key, patches in cells.items()
        }
        children = [tag for tags in cells.values() for tag in tags]
        if (
            not all(cells.values())
            or len(set(children)) != len(children)
            or not set(children) <= imprinted.keys()
            or not math.isclose(
                sum(imprinted[tag][1] for tag in children), original[face][1], rel_tol=1e-7
            )
        ):
            raise ValueError("The grid could not be imprinted on the complete face.")
        other_faces = correspondence(
            {tag: value for tag, value in original.items() if tag != face},
            {tag: value for tag, value in imprinted.items() if tag not in children},
        )
        if (
            len(other_faces) != len(original) - 1
            or set(other_faces.values()) | set(children) != imprinted.keys()
        ):
            raise ValueError("Subdivision changed another face or its correspondence is ambiguous.")
        gmsh.write(str(target))

    with opened(target):
        solid, boundary = boundary_faces()
        exported = signatures(boundary)
        reimported = correspondence(imprinted, exported)
        if (
            len(reimported) != len(imprinted)
            or set(reimported.values()) != exported.keys()
            or not math.isclose(gmsh.model.occ.getMass(*solid), volume, rel_tol=1e-7)
        ):
            raise ValueError(
                "The exported STEP did not preserve the solid and all partition faces."
            )
        edges = correspondence(original_edges, straight_edges())
    cells = {key: sorted(reimported[tag] for tag in tags) for key, tags in cells.items()}
    face_map = {tag: [reimported[new]] for tag, new in other_faces.items()}
    face_map[face] = sorted(tag for tags in cells.values() for tag in tags)

    info = preview(target)
    if set(info["face_ids"]) != exported.keys():
        raise ValueError("A partition face has no preview triangles.")
    return info, {
        "face": face,
        "rows": rows,
        "columns": columns,
        "cells": cells,
        "faces": face_map,
        "edges": edges,
    }


if __name__ == "__main__":
    source, target, face, rows, columns = sys.argv[1:]
    target = Path(target)
    try:
        model, mapping = build(Path(source), target, int(face), int(rows), int(columns))
        write_json(target.with_name("model.json"), model)
        write_json(target.with_name("subdivision.json"), mapping)
    except (ValueError, RuntimeError) as exc:
        sys.exit(str(exc))
