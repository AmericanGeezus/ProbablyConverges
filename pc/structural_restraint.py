"""Screen rigid motions and bonded connectivity for assemblies before and during solve."""

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from .point_restraints import AXIS_INDEX, restraint_point


def _connection_behavior_and_bodies(entry):
    if isinstance(entry, dict):
        behavior = entry.get("behavior")
        a = entry["primaryFaceRef"]["instance_id"]
        b = entry["secondaryFaceRef"]["instance_id"]
    else:
        behavior = entry.behavior
        a = entry.primaryFaceRef.instance_id
        b = entry.secondaryFaceRef.instance_id
    return behavior, a, b


def bonded_graph(body_ids, connections):
    """Build the undirected adjacency graph of bonded joints over ``body_ids``."""
    graph = {body: set() for body in body_ids}
    for entry in connections:
        behavior, a, b = _connection_behavior_and_bodies(entry)
        if behavior == "bonded" and a in graph and b in graph:
            graph[a].add(b)
            graph[b].add(a)
    return graph


def bonded_components(body_ids, connections):
    """Partition ``body_ids`` into connected components linked by bonded joints."""
    graph = bonded_graph(body_ids, connections)
    visited = set()
    groups = []
    for body in graph:
        if body in visited:
            continue
        component = {body}
        stack = [body]
        while stack:
            neighbours = graph[stack.pop()] - component
            component.update(neighbours)
            stack.extend(neighbours)
        visited.update(component)
        groups.append(frozenset(component))
    return groups


def bonded_reachable_bodies(body_ids, seed_bodies, connections):
    """Return the subset of ``body_ids`` reachable from ``seed_bodies`` via bonded joints."""
    graph = bonded_graph(body_ids, connections)
    reached = {body for body in seed_bodies if body in graph}
    stack = list(reached)
    while stack:
        nxt = graph[stack.pop()] - reached
        reached.update(nxt)
        stack.extend(nxt)
    return reached


def unreached_bonded_bodies(body_ids, seed_bodies, connections):
    """Return sorted ``body_ids`` not connected to ``seed_bodies`` through bonded joints."""
    reached = bonded_reachable_bodies(body_ids, seed_bodies, connections)
    return sorted(set(body_ids) - reached)


def _has_threaded_fastener(entry):
    fasteners = (
        entry.get("fasteners")
        if isinstance(entry, dict)
        else getattr(entry, "fasteners", None)
    ) or ()
    for fastener in fasteners:
        role = (
            fastener.get("receiver_role", "threaded_hole")
            if isinstance(fastener, dict)
            else getattr(fastener, "receiver_role", "threaded_hole")
        )
        if role == "threaded_hole":
            return True
    return False


def mechanically_linked_graph(body_ids, connections):
    """Build the undirected adjacency graph of bonded or threaded-fastener joints."""
    graph = {body: set() for body in body_ids}
    for entry in connections:
        behavior, a, b = _connection_behavior_and_bodies(entry)
        if a not in graph or b not in graph:
            continue
        if behavior == "bonded" or (behavior == "contact" and _has_threaded_fastener(entry)):
            graph[a].add(b)
            graph[b].add(a)
    return graph


def mechanically_linked_components(body_ids, connections):
    """Partition ``body_ids`` into connected components linked by bonds or threaded fasteners."""
    graph = mechanically_linked_graph(body_ids, connections)
    visited = set()
    groups = []
    for body in graph:
        if body in visited:
            continue
        component = {body}
        stack = [body]
        while stack:
            neighbours = graph[stack.pop()] - component
            component.update(neighbours)
            stack.extend(neighbours)
        visited.update(component)
        groups.append(frozenset(component))
    return groups


def unreached_linked_bodies(body_ids, seed_bodies, connections):
    """Return sorted ``body_ids`` not connected to ``seed_bodies`` through bonds or threaded fasteners."""
    graph = mechanically_linked_graph(body_ids, connections)
    reached = {body for body in seed_bodies if body in graph}
    stack = list(reached)
    while stack:
        nxt = graph[stack.pop()] - reached
        reached.update(nxt)
        stack.extend(nxt)
    return sorted(set(body_ids) - reached)


def check_assembly_restraints(
    info,
    supports,
    connections,
    point_restraints=(),
    orientation=None,
    screw_mount=None,
    prescribed_displacements=(),
    interference_fits=(),
):
    assembly = info.get("assembly")
    names = (
        {body["id"]: f"{body['name']} ({body['id']})" for body in assembly["instances"]}
        if assembly
        else {None: "Solid"}
    )
    groups_by_bond = mechanically_linked_components(names.keys(), connections)
    contact_bodies = set()
    neighbours = {body: set() for body in names}
    for entry in connections:
        behavior, a, b = _connection_behavior_and_bodies(entry)
        if a not in neighbours or b not in neighbours:
            continue
        neighbours[a].add(b)
        neighbours[b].add(a)
        if behavior == "contact":
            contact_bodies.update((a, b))

    effective_supports = [entry for entry in supports if entry.get("kind") != "rigid_stop"]
    if screw_mount is not None:
        backing_faces = (
            list(screw_mount.backing_faces)
            if hasattr(screw_mount, "backing_faces")
            else list(screw_mount.get("backing_faces") or [])
        )
        if backing_faces:
            effective_supports.append({"kind": "screw_mount", "faces": backing_faces})

    face_map = {face: entry for entry in effective_supports for face in entry["faces"]}
    pd_face_ids = {
        int(face)
        for entry in (prescribed_displacements or ())
        if (entry.get("enabled", True) if isinstance(entry, dict) else getattr(entry, "enabled", True))
        for face in (entry.get("faces") or () if isinstance(entry, dict) else getattr(entry, "faces", ()))
    }
    ifit_face_ids = {
        int(face)
        for entry in (interference_fits or ())
        if (entry.get("enabled", True) if isinstance(entry, dict) else getattr(entry, "enabled", True))
        for face in (entry.get("faces") or () if isinstance(entry, dict) else getattr(entry, "faces", ()))
    }
    motion_face_ids = pd_face_ids | ifit_face_ids
    point_faces = {point["face_id"] for point in point_restraints}
    faces = {
        face["id"]: face
        for face in info["faces"]
        if face["id"] in face_map or face["id"] in point_faces or face["id"] in motion_face_ids
    }
    pd_bodies = {
        face.get("instance_id")
        for fid, face in faces.items()
        if fid in pd_face_ids
    } & names.keys()
    ifit_bodies = {
        face.get("instance_id")
        for fid, face in faces.items()
        if fid in ifit_face_ids
    } & names.keys()
    motion_bodies = pd_bodies | ifit_bodies
    reachable = {face.get("instance_id") for face in faces.values()} & names.keys()
    pending = list(reachable)
    while pending:
        adjacent = neighbours[pending.pop()] - reachable
        reachable.update(adjacent)
        pending.extend(adjacent)
    groups = {key: [] for key in face_map}
    points = np.asarray(info["points"])
    for face, triangle in zip(info["face_ids"], info["triangles"], strict=True):
        if face in groups:
            groups[face].append(triangle)
    lo, hi = np.asarray(info["bounds"]).reshape(2, 3)
    center, span = (lo + hi) / 2, max(np.linalg.norm(hi - lo), 1e-12)
    if info.get("support_frame"):
        center = np.asarray(info["support_frame"]["center"])
        span = info["support_frame"]["span"]
    warnings = {}
    motion_notes = []
    issues = []
    motions = [
        "translation X",
        "translation Y",
        "translation Z",
        "rotation about X",
        "rotation about Y",
        "rotation about Z",
    ]
    for bodies in groups_by_bond:
        rows = []
        for face_id, face in faces.items():
            if face.get("instance_id") not in bodies:
                continue
            support = face_map.get(face_id)
            kind = support["kind"] if support else None
            if kind in ("fixed", "screw_mount"):
                rows = list(np.eye(6))
                break
            if kind in ("sliding_plane", "elastic") and groups[face_id]:
                if face.get("support_basis"):
                    parameters = support.get("parameters", {})
                    if kind == "sliding_plane" or parameters["normal_stiffness_n_mm3"] > 0:
                        rows.extend(face["support_basis"]["normal"])
                    if kind == "elastic" and parameters["tangential_stiffness_n_mm3"] > 0:
                        rows.extend(face["support_basis"]["tangent"])
                    continue
                patch = points[np.asarray(groups[face_id])]
                normals = np.cross(patch[:, 1] - patch[:, 0], patch[:, 2] - patch[:, 0])
                lengths = np.linalg.norm(normals, axis=1)
                valid = lengths > 0
                patch, normals = patch[valid], normals[valid] / lengths[valid, None]
                parameters = support.get("parameters", {})
                want_tangents = kind == "elastic" and parameters["tangential_stiffness_n_mm3"] > 0
                if want_tangents:
                    from .frames import min_component_tangents

                    t1_all, t2_all = min_component_tangents(normals)
                for idx, (three, normal) in enumerate(zip(patch, normals)):
                    directions = []
                    if kind == "sliding_plane" or parameters["normal_stiffness_n_mm3"] > 0:
                        directions.append(normal)
                    if want_tangents:
                        directions.extend((t1_all[idx], t2_all[idx]))
                    rows.extend(np.r_[d, np.cross((p - center) / span, d)] for p in three for d in directions)
        # Match the solver: one fixed-translation reference per CONNECTED selected
        # bore patch, including split CAD faces. The bore axis is not a hinge.
        selected = [triangle for face_id, face in faces.items()
                    if face.get("instance_id") in bodies and face_map.get(face_id, {}).get("kind") == "pinned_hole"
                    for triangle in groups[face_id]]
        if selected:
            triangles = np.asarray(selected)
            nodes = np.unique(triangles)
            indices = np.searchsorted(nodes, triangles)
            edges = np.concatenate((indices[:, [0, 1]], indices[:, [1, 2]], indices[:, [2, 0]]))
            graph = coo_matrix((np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(len(nodes), len(nodes)))
            _, labels = connected_components(graph, directed=False)
            xyz = points[triangles]
            areas = np.linalg.norm(np.cross(xyz[:, 1] - xyz[:, 0], xyz[:, 2] - xyz[:, 0]), axis=1) / 2
            for group in np.unique(labels):
                mask = labels[indices[:, 0]] == group
                if areas[mask].sum() > 0:
                    point = (np.average(xyz[mask].mean(axis=1), axis=0, weights=areas[mask]) - center) / span
                    rows.extend(np.r_[n, np.cross(point, n)] for n in np.eye(3))
        for restraint in point_restraints:
            if faces[restraint["face_id"]].get("instance_id") in bodies:
                point = (restraint_point(restraint, orientation) - center) / span
                for axis in restraint["axes"]:
                    n = np.eye(3)[AXIS_INDEX[axis]]
                    rows.append(np.r_[n, np.cross(point, n)])
        # Only V needs all six columns. Avoid an N×N U allocation for detailed
        # surface previews; the full form is needed only for fewer than six rows.
        _, singular, vectors = np.linalg.svd(np.asarray(rows).reshape(-1, 6), full_matrices=len(rows) < 6)
        free = vectors[np.count_nonzero(singular > 1e-8) :]
        if free.size:
            likely = ", ".join(
                name for name, value in zip(motions, np.linalg.norm(free, axis=0)) if value > 0.1
            )
            if bodies & motion_bodies:
                affected = ", ".join(names[body] for body in sorted(bodies))
                has_pd = bool(bodies & pd_bodies)
                has_if = bool(bodies & ifit_bodies)
                if has_pd and has_if:
                    motion_notes.append(
                        f"Note: {affected} uses prescribed displacement and virtual bore interference-fit "
                        f"restraints ({likely}); exact node-level constraints and standalone bore stabilization "
                        "are checked before solving."
                    )
                elif has_if:
                    motion_notes.append(
                        f"Note: {affected} uses a virtual bore interference-fit sleeve ({likely}); "
                        "standalone 1e-4 N/mm stabilization springs are applied when no nodal supports are present."
                    )
                else:
                    motion_notes.append(
                        f"Note: {affected} uses prescribed displacement restraints ({likely}); "
                        "exact node-level constraints are checked before solving."
                    )
            elif bodies & contact_bodies and bodies & reachable:
                warnings.setdefault(likely, []).extend(names[body] for body in sorted(bodies))
            else:
                affected = ", ".join(names[body] for body in sorted(bodies))
                issues.append(f"{affected} may have unrestrained rigid-body motion ({likely}).")
    return sorted(issues), [
        *(
            f"{', '.join(sorted(bodies))} may have unrestrained rigid-body motion ({likely}) "
            "while contact is open."
            for likely, bodies in sorted(warnings.items())
        ),
        *motion_notes,
    ]
