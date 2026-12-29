"""Instance ownership and planar mating candidates for an imported STEP."""

from collections import defaultdict
from itertools import combinations

import gmsh
import numpy as np


def orient_candidate_pairs(pairs, faces, face_areas=None):
    """Orient mating candidates without creating conflicting face roles or tie cycles.

    ``pairs`` contains ``(a, b, separation)`` tuples. Areas seed the historical
    direction for each body pair, while shared planar faces constrain that seed.
    The input records are never mutated.
    """
    pairs = [tuple(pair[:3]) for pair in pairs]
    side_areas = {}
    face_uses = defaultdict(list)
    body_pairs = {}
    for index, (a, b, _) in enumerate(pairs):
        bodies = tuple(sorted((faces[a]["instance_id"], faces[b]["instance_id"])))
        areas = side_areas.setdefault(bodies, dict.fromkeys(bodies, 0.0))
        for face in (a, b):
            face_uses[face].append(index)
            fallback = faces[face].get("area_mm2", 0.0)
            area = face_areas.get(face, fallback) if face_areas is not None else fallback
            body = faces[face]["instance_id"]
            areas[body] = max(areas[body], area)
        body_pairs.setdefault(bodies, []).append(index)

    shared_planar = {
        face
        for face, indices in face_uses.items()
        if len(indices) >= 2 and faces[face].get("type") == "Plane"
    }
    repeated_cylinders = {
        face
        for face, indices in face_uses.items()
        if len(indices) >= 2 and faces[face].get("type") == "Cylinder"
    }
    conflicts = {}

    def record_conflict(index, kind, message, face_ids=()):
        conflict = conflicts.setdefault(index, {"kind": kind, "face_ids": [], "message": message})
        if conflict["kind"] != kind:
            conflict["kind"] = "multiple_role_conflicts"
        conflict["face_ids"] = sorted(set(conflict["face_ids"]) | set(face_ids))
        if message not in conflict["message"]:
            conflict["message"] = f"{conflict['message']} {message}"

    forced = {}
    for index, (a, b, _) in enumerate(pairs):
        shared = [face for face in (a, b) if face in shared_planar]
        if len(shared) == 2:
            record_conflict(
                index,
                "shared_face_conflict",
                f"Shared planar faces {a} and {b} both occur in multiple candidate pairs. "
                "Each would need to be primary, leaving no eligible secondary; split/imprint "
                "one mating region or remove the conflicting candidate.",
                (a, b),
            )
        elif len(shared) == 1:
            primary = shared[0]
            secondary = b if primary == a else a
            forced[index] = (
                faces[primary]["instance_id"],
                faces[secondary]["instance_id"],
            )
        for face in (a, b):
            if face in repeated_cylinders:
                record_conflict(
                    index,
                    "cylindrical_face_reuse",
                    f"Cylindrical face {face} occurs in {len(face_uses[face])} candidate pairs. "
                    "A cylinder cannot be primary in multiple pairs or secondary in multiple "
                    "pairs; split/imprint the cylindrical surface or remove the extra candidates.",
                    (face,),
                )

    def reaches(graph, start, target):
        """Whether directed body edges already connect ``start`` to ``target``."""
        pending = [start]
        visited = set()
        while pending:
            body = pending.pop()
            if body == target:
                return True
            if body in visited:
                continue
            visited.add(body)
            pending.extend(graph[body] - visited)
        return False

    directions = {}
    graph = defaultdict(set)
    # Process constrained body pairs first so unconstrained joints yield to
    # shared-face constraints instead of creating avoidable tie cycles.
    ordered_body_pairs = sorted(
        body_pairs.items(),
        key=lambda item: (0 if any(index in forced for index in item[1]) else 1),
    )
    for bodies, indices in ordered_body_pairs:
        primary = max(bodies, key=side_areas[bodies].get)
        secondary = next(body for body in bodies if body != primary)
        preferred = primary, secondary
        constrained = {forced[index] for index in indices if index in forced}

        if len(constrained) > 1:
            for index in indices:
                directions[index] = forced.get(index, preferred)
            for index in indices:
                record_conflict(
                    index,
                    "opposing_body_directions",
                    f"Shared planar faces force opposing primary/secondary directions on body "
                    f"pair {bodies[0]} / {bodies[1]}: {sorted(constrained)}. Keep one joint "
                    "direction per body pair or split/imprint the conflicting mating faces.",
                    tuple(face for face, uses in face_uses.items() if any(i in indices for i in uses)),
                )
        else:
            direction = next(iter(constrained)) if constrained else preferred
            if not constrained:
                preferred_cycle = reaches(graph, preferred[1], preferred[0])
                reverse = preferred[1], preferred[0]
                if preferred_cycle and not reaches(graph, reverse[1], reverse[0]):
                    direction = reverse
                elif preferred_cycle:
                    for index in indices:
                        record_conflict(
                            index,
                            "tie_cycle",
                            f"Either primary/secondary direction on body pair {bodies[0]} / "
                            f"{bodies[1]} closes a directed tie cycle. Reverse a conflicting "
                            "connection or split/imprint a mating face to make the body graph "
                            "acyclic.",
                        )
            elif reaches(graph, direction[1], direction[0]):
                for index in indices:
                    record_conflict(
                        index,
                        "tie_cycle",
                        f"Forced primary/secondary direction {direction[0]} -> {direction[1]} "
                        f"closes a directed tie cycle ({direction[1]} -> ... -> {direction[0]}). "
                        "Reverse a conflicting connection or split/imprint a mating face to make "
                        "the body graph acyclic.",
                    )
            for index in indices:
                directions[index] = direction

        for direction in {directions[index] for index in indices}:
            graph[direction[0]].add(direction[1])

    candidates = []
    for index, (a, b, separation) in enumerate(pairs):
        primary, _ = directions[index]
        if faces[b]["instance_id"] == primary:
            a, b = b, a
        candidate = {
            "primaryFaceRef": {"instance_id": faces[a]["instance_id"], "face_id": a},
            "secondaryFaceRef": {"instance_id": faces[b]["instance_id"], "face_id": b},
            "separation_mm": separation,
        }
        if index in conflicts:
            candidate["role_conflict"] = conflicts[index]
        candidates.append(candidate)
    return candidates


def describe_assembly(volumes, proximity_mm=0.1):
    instances, faces, planes = [], {}, {}
    edge_lengths = {}
    for volume in volumes:
        tag = volume[1]
        instance = {
            "id": tag,
            "name": gmsh.model.getEntityName(*volume).rsplit("/", 1)[-1] or "Solid",
            "bounds": list(gmsh.model.getBoundingBox(*volume)),
        }
        instances.append(instance)
        for _, signed in gmsh.model.getBoundary([volume], oriented=True):
            face = abs(signed)
            if face in faces:
                raise ValueError("Export separate solid bodies with distinct mating faces.")
            lengths = []
            for dim, edge in gmsh.model.getBoundary([(2, face)], combined=False, oriented=False):
                if edge not in edge_lengths:
                    edge_lengths[edge] = gmsh.model.occ.getMass(dim, edge)
                lengths.append(edge_lengths[edge])
            surface_type = gmsh.model.getType(2, face)
            faces[face] = {
                "instance_id": tag,
                "type": surface_type,
                "edge_lengths_mm": sorted(lengths),
            }
            if surface_type == "Cylinder":
                lo, hi = gmsh.model.getParametrizationBounds(2, face)
                uv = (lo + hi) / 2
                faces[face]["cylinder_sample"] = {
                    "position": gmsh.model.getValue(2, face, uv).tolist(),
                    "normal": gmsh.model.getNormal(face, uv).tolist(),
                }
                continue
            if surface_type != "Plane":
                continue
            lo, hi = gmsh.model.getParametrizationBounds(2, face)
            # Gmsh evaluates the oriented OCC face normal. The signed boundary
            # tag also tracks CAD orientation, so multiplying by it flips some
            # already-outward STEP faces back inward.
            normal = np.asarray(gmsh.model.getNormal(face, (lo + hi) / 2))
            faces[face]["outward_normal"] = normal.tolist()
            sample_uv = [lo + (hi - lo) * [u, v] for u in (0.2, 0.5, 0.8) for v in (0.2, 0.5, 0.8)]
            samples = [
                point
                for uv in sample_uv
                if gmsh.model.isInside(2, face, uv, parametric=True)
                for point in [np.asarray(gmsh.model.getValue(2, face, uv))]
            ]
            planes[face] = (
                normal,
                np.asarray(gmsh.model.occ.getCenterOfMass(2, face)),
                np.asarray(gmsh.model.getBoundingBox(2, face)),
                samples,
            )
    if set(faces) != {face for _, face in gmsh.model.getEntities(2)}:
        raise ValueError("Assembly STEP contains surfaces outside its solid bodies.")
    pairs = []
    face_areas = {}
    for a, b in combinations(planes, 2):
        if faces[a]["instance_id"] == faces[b]["instance_id"]:
            continue
        na, ca, ba, sa = planes[a]
        nb, cb, bb, sb = planes[b]
        if np.any(ba[:3] - bb[3:] > proximity_mm) or np.any(bb[:3] - ba[3:] > proximity_mm):
            continue
        if na @ nb > -0.999999:
            continue
        separation = float(abs((cb - ca) @ na))
        if separation > proximity_mm:
            continue
        if not (
            any(gmsh.model.isInside(2, b, point - ((point - cb) @ nb) * nb) for point in sa)
            or any(gmsh.model.isInside(2, a, point - ((point - ca) @ na) * na) for point in sb)
        ):
            continue
        for face in (a, b):
            if face not in face_areas:
                face_areas[face] = gmsh.model.occ.getMass(2, face)
        pairs.append((a, b, separation))
    candidates = orient_candidate_pairs(pairs, faces, face_areas)
    return instances, faces, candidates
