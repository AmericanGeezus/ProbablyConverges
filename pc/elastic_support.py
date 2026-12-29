"""Area-weighted, bilateral surface foundations in N/mm/mm².

The supported surface stays engaged. Tangential springs are elastic restraint,
not friction. Quadratic faces use four linear subtriangles with positive lumped
area weights; each node receives a symmetric study-frame stiffness tensor.
"""

import numpy as np

from .quadrature import TRI6_SUBTRIANGLES, quadratic_face_subtriangle_areas


def surface_foundations(points, surface6, owners, supports, normals_by_face=None):
    records = []
    for support in supports:
        mask = np.isin(owners, support["faces"])
        patch = surface6[mask]
        if not len(patch):
            raise ValueError(f"Compliant support {support['id']} has no mesh facets.")
        nodes = np.unique(patch)
        matrices = np.zeros((len(nodes), 3, 3))
        parameters = support["parameters"]
        kn = parameters["normal_stiffness_n_mm3"]
        kt = parameters["tangential_stiffness_n_mm3"]
        total_area = 0.0
        nodal_normals = None
        if normals_by_face:
            nodal_normals = np.empty((len(patch), 6, 3))
            for face in support["faces"]:
                nodal_normals[owners[mask] == face] = normals_by_face[face]
        for (i, j, k), (triangles, cross, area) in zip(
            TRI6_SUBTRIANGLES,
            quadratic_face_subtriangle_areas(points, patch),
            strict=True,
        ):
            lengths = 2.0 * area
            if np.any(lengths <= 0):
                raise ValueError("A compliant support has degenerate surface facets.")
            normal = cross / lengths[:, None]
            total_area += area.sum()
            for corner, sub_node_idx in enumerate((i, j, k)):
                local = normal if nodal_normals is None else nodal_normals[:, sub_node_idx]
                tensor = (kt * np.eye(3) + (kn - kt) * local[:, :, None] * local[:, None, :]) * (area / 3)[:, None, None]
                np.add.at(matrices, np.searchsorted(nodes, triangles[:, corner]), tensor)
        records.append({"support": support, "nodes": nodes, "matrices": matrices, "area_mm2": float(total_area)})
    return records


def foundation_reactions(records, displacement):
    reactions = np.zeros_like(displacement)
    evidence = []
    for record in records:
        nodes = record["nodes"]
        force = -np.einsum("nij,nj->ni", record["matrices"], displacement[nodes])
        np.add.at(reactions, nodes, force)
        evidence.append({**record["support"], "area_mm2": record["area_mm2"],
                         "node_count": len(nodes), "reaction_force_n": force.sum(axis=0).tolist()})
    return reactions, evidence


def foundation_directions(records):
    """Yield the active principal directions of the assembled nodal tensors."""
    for record in records:
        values, vectors = np.linalg.eigh(record["matrices"])
        for index, node in enumerate(record["nodes"]):
            for axis in range(3):
                if values[index, axis] > max(values[index].max() * 1e-12, 0):
                    yield int(node), float(values[index, axis]), vectors[index, :, axis]


def write_foundations(line, records, first_element):
    from .frames import min_component_frame

    for index, (node, stiffness, direction) in enumerate(foundation_directions(records)):
        # SPRING1 uses a local direction without modifying the node's study axes
        # or any other element, load, output, or constraint attached to that node.
        tangent, _, _ = min_component_frame(direction, x_rule="project_seed")
        name = f"GRIP{index + 1}"
        line(f"*ORIENTATION,NAME={name}")
        line(",".join(f"{value:.12g}" for value in np.r_[direction, tangent]))
        line(f"*ELEMENT,TYPE=SPRING1,ELSET={name}")
        line(f"{first_element + index},{node + 1}")
        line(f"*SPRING,ELSET={name},ORIENTATION={name}")
        line("1")
        line(f"{stiffness:.12e}")
