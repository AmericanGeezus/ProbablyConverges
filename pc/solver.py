"""Static isotropic elasticity adapter: quadratic displacement tetrahedra.

Internal units are N, mm, MPa. Geometry is piecewise linear; displacement is P2.
"""

import time
import warnings
import numpy as np
import scipy
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.sparse.linalg import spsolve, MatrixRankWarning
import skfem
from skfem import MeshTet, Basis, ElementTetP2, ElementVector, LinearForm, asm
from skfem.models.elasticity import linear_elasticity, lame_parameters
from skfem.helpers import sym_grad

from .fixed_support import fixed_support_receipt, fixed_surface_mask
from .structural_loads import apply_direct_loads, surface_traction
from .structural_setup import study_up_or_legacy
from .model_checks import record_model_check, self_weight_check
from .print_sections import material_density
from .quadrature import TRI6_SUBTRIANGLES
from .units import GRAVITY_M_S2


def solve_static(points, cells, triangles, owners, config, progress, on_ready=None, report_mesh=None):
    from .bolt_support import validate_bolt_support

    validate_bolt_support({**config, "solver": "skfem-static"})
    start = time.monotonic()
    mesh = MeshTet(points.T, cells.T)
    # Each component must be supported; the MVP intentionally accepts one solid.
    edges = mesh.edges
    graph = coo_matrix(
        (np.ones(edges.shape[1]), (edges[0], edges[1])), shape=(len(points), len(points))
    )
    if connected_components(graph, directed=False, return_labels=False) != 1:
        raise ValueError("Mesh has disconnected regions. Fuse the geometry before analysis.")
    lookup = {tuple(sorted(f)): i for i, f in enumerate(mesh.facets.T)}

    def facets(chosen):
        if not len(chosen):
            raise ValueError(
                "A selected CAD face has no mesh facets. Re-import and select it again."
            )
        return np.array([lookup[tuple(sorted(f))] for f in chosen], dtype=int)

    fixed_mask = fixed_surface_mask(owners, config["fixed_faces"])
    fixed_triangles = triangles[fixed_mask]
    fixed_facets = facets(fixed_triangles)
    if not np.isin(fixed_facets, mesh.boundary_facets()).all():
        raise ValueError("A fixed support facet is not on the exterior of the solver mesh.")
    loaded_mask = np.isin(owners, config["all_load_faces"])
    loaded_triangles = triangles[loaded_mask]
    if not len(loaded_triangles):
        raise ValueError("The selected load faces have no mesh facets.")
    elem = ElementVector(ElementTetP2())
    basis = Basis(mesh, elem, intorder=4)
    components = basis.split_indices()
    fixed = basis.get_dofs(facets=fixed_facets).all()
    edge_lookup = {tuple(sorted(e)): i + len(points) for i, e in enumerate(mesh.edges.T)}

    def midpoints(a, b, c):
        return [edge_lookup[tuple(sorted(e))] for e in ((a, b), (b, c), (c, a))]

    fixed_nodes = np.unique([[a, b, c, *midpoints(a, b, c)] for a, b, c in fixed_triangles])
    if not np.array_equal(fixed, np.sort(np.concatenate([axis[fixed_nodes] for axis in components]))):
        raise ValueError("Solver fixed degrees of freedom do not match the selected support facets.")
    if report_mesh is not None:
        report_mesh(basis.N // 3, basis.N)
    dof_limit = config.get("dof_limit", 250000)
    if basis.N > dof_limit:
        raise ValueError(
            f"This mesh needs {basis.N:,} movement values (degrees of freedom), above the configured limit of {dof_limit:,}. Try a larger mesh size or adjust the advanced limit."
        )
    material = config["material"]
    lam, mu = lame_parameters(material["young_mpa"], material["poisson"])
    progress(f"Assembling {len(cells):,} tetrahedra Â· {basis.N:,} degrees of freedom")
    layer = config.get("layer_orientation")
    tensor = None
    if layer:
        from .layer_material import layer_stiffness, layer_form

        tensor = layer_stiffness(layer["build_direction"], layer.get("properties"))
        K = asm(layer_form(tensor), basis).tocsr()
    else:
        K = asm(linear_elasticity(lam, mu), basis).tocsr()
    loads = config["surface_loads"]
    offset = loads[0].get("offset_load")
    all_points = basis.doflocs[:, components[0]].T
    expected_points = np.vstack((points, points[mesh.edges.T].mean(axis=1)))
    if not np.allclose(all_points, expected_points, rtol=1e-12, atol=1e-12):
        raise ValueError("Solver node ordering does not match the selected surface facets.")
    surface6 = np.array([[a, b, c, *midpoints(a, b, c)] for a, b, c in loaded_triangles])
    nodal_force = np.zeros_like(all_points)
    torque = any(entry["kind"] == "torque" for entry in loads)
    if offset:
        from .offset_load import offset_surface_forces

        areas, total, center = surface_traction(all_points, surface6, loads[0])
        nodes, values, offset_end = offset_surface_forces(all_points, surface6, offset, total)
        nodal_force[nodes] += values
        load_evidence = [{"id": loads[0]["id"], "resultant_n": total.tolist(),
                          "area_mm2": float(areas.sum()), "centroid_mm": center.tolist()}]
        torque_force_scale = 0.0
    else:
        total, load_evidence, torque_force_scale = apply_direct_loads(
            all_points, surface6, owners[loaded_mask], loads, nodal_force
        )
    area = load_evidence[0]["area_mm2"]
    force = np.zeros(basis.N)
    for axis, indices in enumerate(components):
        force[indices] = nodal_force[:, axis]
    gravity_force = np.zeros(3)
    if config.get("self_weight"):
        up = np.asarray(study_up_or_legacy(config), dtype=float)
        # kg/m3 -> kg/mm3; ordinary g expressed as N/kg. Density comes from the
        # single shared owner (pc.print_sections.material_density) and stays a
        # scalar, so the gravity linear form allocates no per-element array for
        # the uniform single-material path.
        density = material_density(config)
        if not np.isfinite(density) or density < 0:
            raise ValueError("Self-weight requires a finite non-negative material density.")
        body = -up / np.linalg.norm(up) * density * 1e-9 * GRAVITY_M_S2

        @LinearForm
        def gravity(v, w):
            return sum(body[i] * v[i] for i in range(3))

        force += asm(gravity, basis)
        gravity_force = body * basis.dx.sum()
    free = np.setdiff1d(np.arange(basis.N), fixed)
    if len(fixed) < 9 or not len(free):
        raise ValueError("Select a finite mounting face and leave some of the part free to deform.")
    supported_load = np.linalg.norm(force[fixed]) / max(np.linalg.norm(force), 1e-30)
    if supported_load > 0.99:
        raise ValueError(
            "Almost all load is applied directly to fixed nodes. Choose a region that can deform."
        )
    if on_ready is not None:
        on_ready()
    progress("Solving the static displacement field")
    u = np.zeros(basis.N)
    with warnings.catch_warnings():
        warnings.simplefilter("error", MatrixRankWarning)
        u[free] = spsolve(K[free][:, free].tocsc(), force[free])
    if not np.isfinite(u).all():
        raise ValueError("The solution is not finite. Check supports and geometry connectivity.")
    residual = K @ u - force
    residual_ratio = float(np.linalg.norm(residual[free]) / max(np.linalg.norm(force[free]), 1e-30))
    reactions = np.zeros(basis.N)
    reactions[fixed] = residual[fixed]
    reaction = np.array([reactions[c].sum() for c in components])
    applied = np.array([force[c].sum() for c in components])
    force_scale = sum(np.linalg.norm(entry["resultant_n"]) for entry in load_evidence)
    force_scale += np.linalg.norm(gravity_force)
    balance = float(
        np.linalg.norm(reaction + applied)
        / max(force_scale + torque_force_scale, 1e-30)
    )
    # All P2 nodes, including edge midpoints, contribute to reaction moments.
    reaction_moment = np.zeros(3)
    applied_moment = np.zeros(3)
    for axis, indices in enumerate(components):
        vectors = np.zeros((len(indices), 3))
        vectors[:, axis] = reactions[indices]
        reaction_moment += np.cross(basis.doflocs[:, indices].T, vectors).sum(axis=0)
        vectors[:, axis] = force[indices]
        applied_moment += np.cross(basis.doflocs[:, indices].T, vectors).sum(axis=0)
    moment_error = float(np.linalg.norm(reaction_moment + applied_moment))
    if torque:
        span = np.linalg.norm(np.ptp(points, axis=0))
        applied_torque = sum(np.linalg.norm(entry["moment_nmm"]) for entry in load_evidence if "moment_nmm" in entry)
        moment_scale = max(applied_torque, force_scale * span)
        if moment_error > 1e-5 * moment_scale:
            raise ValueError(f"Numerical moment balance failed ({moment_error:.2g} N mm). Try changing mesh size/supports.")
    if residual_ratio > 1e-5 or balance > 1e-5:
        raise ValueError(
            f"Numerical balance failed (residual {residual_ratio:.2g}, force balance {balance:.2g}). Try changing mesh size/supports."
        )
    progress("Preparing displacement, stress, strain, and reaction results")
    from .postprocess import layer_indicators, strain_norm, von_mises

    strain = sym_grad(basis.interpolate(u))
    if tensor is not None:
        from .layer_material import layer_stress

        stress = layer_stress(tensor, strain)
    else:
        stress = 2 * mu * strain
        trace = np.einsum("ii...->...", strain)
        for i in range(3):
            stress[i, i] += lam * trace
    # Shared scalar post-processing works on (sample..., 3, 3) tensors.
    stress_t = stress.transpose(2, 3, 0, 1)
    vm = von_mises(stress_t)
    directional = {}
    if layer:
        from .layer_material import PETG_HF_PROPERTIES

        properties = {**PETG_HF_PROPERTIES, **layer.get("properties", {})}
        directional = layer_indicators(stress_t, layer["build_direction"], properties, vm)
    volumes = basis.dx.sum(axis=1)
    cell_vm = (vm * basis.dx).sum(axis=1) / volumes
    strain_norm_samples = strain_norm(strain.transpose(2, 3, 0, 1))
    cell_strain = (strain_norm_samples * basis.dx).sum(axis=1) / volumes
    # Visualization averages element mean scalar fields to vertices, weighted by volume.
    weights = np.zeros(len(points))
    vertex_vm, vertex_strain = np.zeros(len(points)), np.zeros(len(points))
    for corner in range(4):
        np.add.at(weights, mesh.t[corner], volumes)
        np.add.at(vertex_vm, mesh.t[corner], cell_vm * volumes)
        np.add.at(vertex_strain, mesh.t[corner], cell_strain * volumes)
    vertex_vm /= weights
    vertex_strain /= weights
    directional_cells = {}
    directional_display = {}
    directional_peaks = {}
    coordinates = basis.global_coordinates()
    for name, values in directional.items():
        cell_values = (values * basis.dx).sum(axis=1) / volumes
        vertex_values = np.zeros(len(points))
        for corner in range(4):
            np.add.at(vertex_values, mesh.t[corner], cell_values * volumes)
        vertex_values /= weights
        directional_cells["cell_" + name] = cell_values
        directional_display[name] = np.concatenate(
            [vertex_values, vertex_values[mesh.edges].mean(axis=0)]
        ).tolist()
        element, quad = np.unravel_index(values.argmax(), values.shape)
        directional_peaks[name] = {
            "value": float(values[element, quad]),
            "at_mm": coordinates[:, element, quad].tolist(),
        }
    all_u = np.stack([u[c] for c in components], axis=1)
    all_mag = np.linalg.norm(all_u, axis=1)
    max_idx = int(all_mag.argmax())
    peak_element, peak_quad = np.unravel_index(vm.argmax(), vm.shape)
    peak_location = basis.global_coordinates()[:, peak_element, peak_quad].tolist()
    max_vm = float(vm.max())
    strength = material.get("strength_mpa")
    margin = strength / max_vm if strength and max_vm > 0 else None
    result_warnings = []
    notes = [
        (
            "Solid layer-aware approximation, linear elastic, small-deformation; no infill, layer separation, creep, contact, or impact. Directional constants and references are saved with the run."
            if layer
            else "Solid isotropic, linear elastic, small-deformation model; no infill, layer failure, creep, contact, or impact."
        ),
        "Fixed faces are perfectly restrained; the offset load is distributed across selected bore faces."
        if offset
        else "Fixed faces are perfectly restrained; applied torque is distributed as a pure moment over the selected load region, with zero net force from the torque."
        if torque
        else "Fixed faces are perfectly restrained; each direct load is distributed uniformly over its selected mesh faces.",
        "Stress colors are volume-weighted nodal averages of element means. Reported peak is unsmoothed at integration points.",
        "Self-weight included at ordinary gravity, opposite study up; the multiplier applies only to the entered surface load."
        if config.get("self_weight")
        else "Self-weight of the part is omitted.",
        "Single mesh result; mesh sensitivity has not been assessed.",
        material["notes"],
    ]
    if layer:
        notes.append(
            f"Print-bed face {layer['face']}; build direction in study coordinates {layer['build_direction']}. Layer demand compares tensile opening and shear separately; yield demand uses a von Mises reference. These are onset indicators, not a simulation of layer separation or permanent deformation."
        )
    if offset:
        notes.append("Offset assembly is represented by an area-weighted equivalent force and moment on the selected mounting bore; its arms are geometric guides, with their weight represented at the endpoint.")
    if margin is not None:
        notes.append(
            "Yield-reference / peak von Mises is an isotropic model comparison, not a printed-part safety guarantee."
        )
    if margin is not None and margin < 1:
        message = "Stress exceeds the selected stress reference; the linear model does not predict post-yield behavior."
        notes.append(message)
        result_warnings.append(message)
    if supported_load > 0.01:
        notes.append(
            "Loaded and fixed regions share boundary nodes; load at those nodes contributes directly to support reactions."
        )
    if (
        float(all_mag.max()) > 0.02 * np.linalg.norm(np.ptp(points, axis=0))
        or float(strain_norm_samples.max()) > 0.02
    ):
        message = "Movement or local strain is large enough to question the small-deformation linear assumption."
        notes.append(message)
        result_warnings.append(message)
    summary = {
        "solver": "scikit-fem P2 elasticity / SciPy sparse direct",
        "versions": {
            "scikit-fem": skfem.__version__,
            "scipy": scipy.__version__,
            "numpy": np.__version__,
        },
        "elements": int(len(cells)),
        "dofs": int(basis.N),
        "volume_mm3": float(volumes.sum()),
        "max_displacement_mm": float(all_mag.max()),
        "max_displacement_at_mm": basis.doflocs[:, components[0][max_idx]].tolist(),
        "max_von_mises_mpa": max_vm,
        "max_stress_at_mm": peak_location,
        "max_strain_norm": float(strain_norm_samples.max()),
        "layer_indicators": directional_peaks if layer else None,
        "reference_margin": margin,
        "loaded_area_mm2": area,
        "applied_force_n": applied.tolist(),
        "surface_force_n": total.tolist(),
        "loads": load_evidence,
        "offset_endpoint_mm": offset_end.tolist() if offset else None,
        "offset_moment_nmm": np.cross(offset_end - np.asarray(offset["origin"]), total).tolist() if offset else None,
        "self_weight_force_n": gravity_force.tolist(),
        "reaction_force_n": reaction.tolist(),
        "applied_fixed_supports": fixed_support_receipt(owners, fixed_mask, fixed_nodes),
        "force_balance_relative": balance,
        "applied_moment_nmm": applied_moment.tolist(),
        "reaction_moment_nmm": reaction_moment.tolist(),
        "moment_balance_error_nmm": moment_error,
        "free_residual_relative": residual_ratio,
        "strain_energy_nmm": float(0.5 * u @ (K @ u)),
        "elapsed_seconds": round(time.monotonic() - start, 2),
        "notes": notes,
        "warnings": result_warnings,
    }
    record_model_check(summary, self_weight_check(config, volumes, load_evidence))
    # Include edge-midpoint displacements in the view so quadratic bending is visible.
    refined_triangles = []
    for a, b, c in triangles:
        face = (a, b, c, *midpoints(a, b, c))
        refined_triangles.extend([face[i], face[j], face[k]] for i, j, k in TRI6_SUBTRIANGLES)
    display_vm = np.concatenate([vertex_vm, vertex_vm[mesh.edges].mean(axis=0)])
    display_strain = np.concatenate([vertex_strain, vertex_strain[mesh.edges].mean(axis=0)])
    return {
        "points": all_points.tolist(),
        "triangles": np.asarray(refined_triangles).tolist(),
        "face_ids": np.repeat(owners, 4).tolist(),
        "displacement": all_u.tolist(),
        "von_mises": display_vm.tolist(),
        "strain": display_strain.tolist(),
        "summary": summary,
        **directional_display,
    }, {
        "u": u,
        "points": points,
        "nodal_displacement": all_u,
        "nodal_points": all_points,
        "cells": mesh.t.T,
        "cell_von_mises": cell_vm,
        "cell_strain": cell_strain,
        "dof_locations": basis.doflocs,
        **directional_cells,
        **(
            {
                "integration_point_stress_mpa": stress_t,
                "integration_point_coordinates_mm": coordinates.transpose(1, 2, 0),
                "integration_point_weights_mm3": basis.dx,
            }
            if layer
            else {}
        ),
        **(
            {
                "cell_stress_tensor": (stress * basis.dx[None, None, :, :])
                .sum(axis=-1)
                .transpose(2, 0, 1)
                / volumes[:, None, None]
            }
            if layer
            else {}
        ),
    }
