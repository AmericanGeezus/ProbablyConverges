"""CalculiX CLI adapter. N/mm/MPa, straight-sided C3D10 tetrahedra.

No stiffness matrix is assembled in Python. The DAT file is the source of
displacements, external nodal forces and unsmoothed integration-point stress.
"""

import hashlib
import os
import re
import shutil
import subprocess
import time
from pathlib import Path

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from .bolt_support import hole_weights, split_hole_surfaces, validate_bolt_support
from .fixed_support import fixed_support_receipt, fixed_surface_mask
from .elastic_support import surface_foundations, foundation_directions, foundation_reactions, write_foundations
from .storage import ROOT, write_json
from .quadrature import TET_EDGES, quadratic_face_subtriangles
from .solver_compatibility import solver_supports
from .units import GRAVITY_M_S2


def executable():
    explicit = os.environ.get("PC_CCX")
    if explicit:
        path = Path(explicit).expanduser()
        return path.resolve() if path.is_file() else None
    for name in ("ccx", "ccx_2.23", "ccx_2.22"):
        found = shutil.which(name)
        if found:
            return Path(found)
    local = ROOT / "tools" / "calculix"
    for pattern in ("**/ccx_static.exe", "**/ccx.exe", "**/ccx*.exe", "**/ccx"):
        candidates = sorted(local.glob(pattern))
        if candidates:
            return candidates[0].resolve()
    return None


def capability():
    path = executable()
    return {
        "id": "calculix-static",
        "name": "CalculiX · statics (elastic or plastic)",
        "available": path is not None,
        "executable": str(path) if path else None,
        "supports": solver_supports("calculix-static"),
        "note": "Executable located; first-run integration has not been validated."
        if path
        else "Install CalculiX in tools/calculix, or set PC_CCX to the ccx executable.",
    }


def parse_dat(path, plasticity=False, end_time=1.0):
    """Keep the final printed block of each requested field, with its load time."""
    blocks, times, current = {}, {}, None
    headers = {
        "displacements": ("u", 4),
        "forces": ("rf", 4),
        "stresses": ("s", 8),
        "strains": ("e", 8),
        "equivalent plastic strain": ("peeq", 3),
    }
    with path.open(errors="replace") as stream:
        for line in stream:
            stripped = line.strip().lower()
            header = next((v for k, v in headers.items() if stripped.startswith(k + " (")), None)
            if header and header[0] == "u" and "for set shaftnodes" in stripped:
                header = ("shaft_u", 4)
            elif header and "for set fastnodes" in stripped:
                header = ("fast_u" if header[0] == "u" else "fast_rf", 4)
            if header:
                if header[0] in ("u", "rf") and "for set nall" not in stripped:
                    # Auxiliary *NODE PRINT sets (PD_*, SHAFT*, FASTNODES, ...)
                    # must never clobber the NALL U/RF blocks used for nodal
                    # results and equilibrium. Historical decks print only NALL.
                    current = None
                    continue
                current, width = header
                match = re.search(r"time\s+([\d.eEdD+\-]+)", line)
                if match:
                    times[current] = float(match[1].replace("D", "E"))
                blocks[current] = []
            elif current and stripped:
                fields = line.split()
                if len(fields) != width or not fields[0].isdigit():
                    current = None
                    continue
                blocks[current].append([float(x.replace("D", "E")) for x in fields])
    required = {"u", "rf", "s", "e"} | ({"peeq"} if plasticity else set())
    missing = required - set(blocks)
    if missing:
        raise ValueError(
            "CalculiX did not write all required displacement, force, stress and strain fields. See solver.log."
        )
    # PEEQ headers may omit the load time; the block kept is the final printed
    # one, which the other fields confirm as the completed full-load increment.
    for key in set(times):
        if abs(times[key] - end_time) > 1e-6:
            raise ValueError(
                "CalculiX stopped before reaching the full requested load. Partial results were not accepted."
            )
    result = {k: np.asarray(v) for k, v in blocks.items()}
    if any(a.size == 0 or not np.isfinite(a).all() for a in result.values()):
        raise ValueError("CalculiX returned empty or non-finite output.")
    return result


def parse_nodal_step(path, step_count, target_step):
    """Parse the ``*NODE PRINT,NSET=NALL`` U/RF rows printed at one step boundary.

    ``parse_dat`` keeps only the last printed block of each field, so the
    screw-preload equilibrium check needs the earlier step's own displacement
    and reaction rows. Returns ``(u, rf)`` dicts keyed by 1-based CalculiX node
    id with 3-vector values (N for RF, mm for U).
    """
    u_rows, rf_rows = {}, {}
    current = None
    with path.open(errors="replace") as stream:
        for raw in stream:
            text = raw.strip()
            lower = text.lower()
            if lower.startswith(("displacements (", "forces (")):
                # Any other *NODE PRINT set (shaft, fastener, ...) ends the
                # current NALL block, exactly like parse_dat's header handling.
                match = re.search(r"time\s+([\d.eEdD+\-]+)", lower)
                step = None
                if "for set nall" in lower and match:
                    time = float(match[1].replace("d", "e"))
                    rounded = round(time)
                    if 1 <= rounded <= step_count and abs(time - rounded) <= 1e-6:
                        step = rounded
                current = (
                    ("u" if lower.startswith("displacements (") else "rf")
                    if "for set nall" in lower and step == target_step
                    else None
                )
                continue
            if current is None or not text:
                continue
            fields = text.split()
            if len(fields) != 4 or not fields[0].isdigit():
                current = None
                continue
            (u_rows if current == "u" else rf_rows)[int(fields[0])] = np.asarray(
                [float(v.replace("D", "E").replace("d", "e")) for v in fields[1:4]], dtype=float
            )
    return u_rows, rf_rows


def parse_contact_totals(path, records, step_count, working_step=None):
    """Parse CFN/CFS totals for contact pairs printed only in the working step.

    ``pc.calculix_contact.contact_results`` requires complete resultants at the
    end of *every* step. Shaft pairs are removed during any preload step and CCX
    2.23 rejects a ``*CONTACT PRINT`` card for a removed pair, so their
    statistics exist only at the working step. Reuse the shared parser on an
    in-memory view whose working-step shaft statistics are relabelled as step 1,
    then return the records keyed by the true working step number.
    """
    import io

    from .calculix_contact import contact_results

    if not records:
        return {}
    target = int(step_count if working_step is None else working_step)
    if target == 1:
        return contact_results(path, records, 1, include_moments=True)
    names = {(record["slave"], record["master"]) for record in records}
    header = re.compile(
        r"statistics for slave set (\S+), master set (\S+) and time\s+(\S+)"
    )
    lines = []
    with path.open(errors="replace") as stream:
        for raw in stream:
            match = header.search(raw)
            if match and (match[1], match[2]) in names:
                try:
                    time = float(match[3].replace("D", "E").replace("d", "e"))
                except ValueError:
                    time = None
                if time is not None and abs(time - target) <= 1e-6:
                    raw = raw[: match.start(3)] + "1.000000E+00" + raw[match.end(3) :]
                    if not raw.endswith("\n"):
                        raw += "\n"
            lines.append(raw)

    class DatView:
        def open(self, **kwargs):
            return io.StringIO("".join(lines))

    parsed = contact_results(DatView(), records, 1, include_moments=True)
    return {target: parsed[1]}


def solve_calculix(points, cells, triangles, owners, config, progress, folder, on_ready=None, report_mesh=None, cell_instances=None):
    validate_bolt_support({**config, "solver": "calculix-static"})
    started = time.monotonic()
    ccx = executable()
    if not ccx:
        raise ValueError(capability()["note"])
    # Explicit local ordering avoids relying on another library's edge ordering.
    cells = cells.copy()
    vectors = points[cells[:, 1:]] - points[cells[:, :1]]
    determinants = np.linalg.det(vectors)
    negative = determinants < 0
    cells[negative, 1], cells[negative, 2] = cells[negative, 2].copy(), cells[negative, 1].copy()
    volumes = np.abs(determinants) / 6
    if np.any(volumes <= 0):
        raise ValueError("Degenerate tetrahedron in CalculiX mesh.")
    pairs = TET_EDGES
    edges = np.unique(np.sort(np.concatenate([cells[:, [a, b]] for a, b in pairs]), axis=1), axis=0)
    graph = coo_matrix(
        (np.ones(len(edges)), (edges[:, 0], edges[:, 1])), shape=(len(points), len(points))
    )
    assembly = cell_instances is not None
    if not assembly and connected_components(graph, directed=False, return_labels=False) != 1:
        raise ValueError("Mesh has disconnected regions. Fuse the geometry before analysis.")
    edge_ids = {tuple(e): i + len(points) for i, e in enumerate(edges)}
    all_points = np.concatenate([points, points[edges].mean(axis=1)])
    if report_mesh is not None:
        report_mesh(len(all_points), 3 * len(all_points))
    elements = np.column_stack(
        [cells]
        + [np.array([edge_ids[tuple(sorted((c[a], c[b])))] for c in cells]) for a, b in pairs]
    )
    surface6 = np.array(
        [
            [
                a,
                b,
                c,
                edge_ids[tuple(sorted((a, b)))],
                edge_ids[tuple(sorted((b, c)))],
                edge_ids[tuple(sorted((c, a)))],
            ]
            for a, b, c in triangles
        ]
    )
    if config.get("interference_fits"):
        from . import calculix_interference_fit as _ifit_geom

        _ifit_geom.project_cylindrical_midside_nodes(all_points, surface6, owners, config)
    fixed_mask = fixed_surface_mask(owners, config["fixed_faces"])
    fixed_nodes = np.unique(surface6[fixed_mask])
    foundations = surface_foundations(all_points, surface6, owners, config.get("elastic_supports", []), config.get("elastic_normals"))
    loaded = surface6[np.isin(owners, config["all_load_faces"])]
    pinned_hole_groups = []
    if config.get("pinned_hole_faces"):
        for patch in split_hole_surfaces(surface6[np.isin(owners, config["pinned_hole_faces"])]):
            pinned_hole_groups.append(hole_weights(all_points, patch))
    pinned_hole_nodes = (
        np.unique(np.concatenate([nodes for nodes, _ in pinned_hole_groups]))
        if pinned_hole_groups
        else np.array([], dtype=int)
    )
    # Genuine nodal DOF conflict: a *RIGID BODY pinned-hole node cannot also
    # carry a fully fixed boundary condition.
    if len(pinned_hole_nodes) and np.intersect1d(pinned_hole_nodes, fixed_nodes).size:
        raise ValueError(
            "The pinned-hole and fixed/keying regions share mesh nodes. Select separate regions."
        )
    # A sliding-plane support uses the planar CAD-face normal. Only genuinely
    # conflicting nodal DOFs are excluded: fixed patches (all translations) and
    # pinned-hole *RIGID BODY nodes. Surface-to-surface penalty contact on a
    # screw mount or rigid stop may share a CAD edge with an adjacent sliding
    # plane, so those contact nodes are NOT excluded and adjacent faces that
    # merely share edge nodes are never blanket-rejected here.
    from .point_restraints import resolve_point_restraints

    point_constraints = resolve_point_restraints(
        all_points, surface6, owners, config.get("point_restraints", []),
        config.get("part_orientation"),
    )
    sliding_equations = {}
    excluded = set(np.union1d(fixed_nodes, pinned_hole_nodes).tolist())
    if excluded.intersection(point_constraints):
        raise ValueError("Move point restraints away from fixed or pinned-hole support nodes.")
    for face in config.get("sliding_plane_faces", []):
        patch = surface6[owners == face]
        if not len(patch):
            raise ValueError("A sliding-plane support face has no mesh facets.")
        tri = all_points[patch[0, :3]]
        normal = np.cross(tri[1] - tri[0], tri[2] - tri[0])
        norm = np.linalg.norm(normal)
        if norm < 1e-12:
            raise ValueError("A sliding-plane support face has a degenerate mesh.")
        normal /= norm
        for node in np.unique(patch):
            if int(node) not in excluded:
                sliding_equations.setdefault(int(node), []).append(normal.copy())
    sliding_constraints = []
    axes = np.eye(3)
    for node, normals in sliding_equations.items():
        # Eliminate directly restrained DOFs before choosing dependent roller DOFs.
        basis = [(axis, axes[axis]) for axis in point_constraints.get(node, [])]
        for normal in normals:
            vector = normal.copy()
            for pivot, row in basis:
                vector -= vector[pivot] * row
            pivot = int(np.argmax(np.abs(vector)))
            if abs(vector[pivot]) < 1e-8:
                continue
            vector /= vector[pivot]
            basis.append((pivot, vector))
            sliding_constraints.append((node, pivot, vector))
    if assembly and (sliding_constraints or pinned_hole_groups or point_constraints):
        # *TIE makes only the secondary (dependent) nodes MPC-dependent:
        # primary-face nodes and adjacent faces sharing edge nodes stay free.
        # Reject only genuine conflicts on those dependent nodes.
        bonded_secondary_faces = [
            entry["secondaryFaceRef"]["face_id"] for entry in config["connections"]
            if entry["behavior"] == "bonded"
        ]
        tied = np.unique(surface6[np.isin(owners, bonded_secondary_faces)])
        constrained = np.union1d(pinned_hole_nodes, list(sliding_equations))
        if np.intersect1d(tied, constrained).size:
            raise ValueError(
                "Sliding-plane and pinned-hole nodes must be separate from bonded secondary interfaces. "
                "Move the support region away from the bonded face edges."
            )
        if np.intersect1d(tied, list(point_constraints)).size:
            raise ValueError("Move point restraints away from bonded interface nodes.")
    if config.get("sliding_plane_faces") and not sliding_equations:
        raise ValueError(
            "Sliding-plane support has no independent mesh nodes; refine the mesh or select another face."
        )
    reaction_nodes = np.union1d(
        np.union1d(fixed_nodes, pinned_hole_nodes),
        np.array(list(sliding_equations.keys() | point_constraints.keys()), dtype=int),
    )
    from . import calculix_interference_fit, calculix_prescribed_displacement

    pd_context = calculix_prescribed_displacement.prepare_prescribed_displacements(
        config, all_points, elements, surface6, owners, fixed_nodes, point_constraints,
        pinned_hole_nodes=pinned_hole_nodes,
        sliding_nodes=list(sliding_equations.keys()),
    )
    ifit_context = calculix_interference_fit.prepare_interference_fits(
        config, all_points, elements, surface6, owners
    )
    if ifit_context is not None:
        # B5: Reject slave-face overlap between virtual bore IFIT and other contact
        # pairs that share the global CSTR/CDIS output block.
        ifit_faces = {f for e in ifit_context.entries for f in e.faces}
        for stop in config.get("rigid_stops") or []:
            overlap = ifit_faces & set(stop.get("faces") or ())
            if overlap:
                raise ValueError(
                    f"Interference fit overlaps rigid stop {stop.get('id', '')} on face(s) "
                    f"{sorted(overlap)[:10]}. Select disjoint contact regions."
                )
        mount = config.get("resolved_screw_mount") or config.get("screw_mount")
        if mount:
            mount_faces = set(mount.get("backing_faces") or ())
            for screw in mount.get("screws") or ():
                mount_faces.update(screw.get("bore_faces") or ())
                mount_faces.update(screw.get("seat_faces") or ())
            overlap = ifit_faces & mount_faces
            if overlap:
                raise ValueError(
                    f"Interference fit overlaps screw mount face(s) {sorted(overlap)[:10]}. "
                    "Select disjoint contact regions."
                )
    if pd_context is not None and len(pd_context.reaction_nodes):
        # Direct PD boundaries print their RF in the NALL block, so they join
        # the support reaction set rather than being added a second time.
        reaction_nodes = np.union1d(reaction_nodes, pd_context.reaction_nodes)

    if (not len(loaded) and pd_context is None and ifit_context is None) or len(fixed_nodes) == len(all_points):
        raise ValueError("Select a mounting face and a separate loaded region that can deform.")
    # Rigid-body modes must be restrained before accepting a static solve.
    span = max(np.linalg.norm(np.ptp(all_points, axis=0)), 1e-12)
    origin = all_points.mean(axis=0)
    rows = []

    def constraint_row(point, normal):
        return np.r_[normal, np.cross((point - origin) / span, normal)]

    for node in fixed_nodes:
        rows.extend(constraint_row(all_points[node], axis) for axis in np.eye(3))
    for nodes, weights in pinned_hole_groups:
        center = np.average(all_points[nodes], axis=0, weights=weights)
        rows.extend(constraint_row(center, axis) for axis in np.eye(3))
    for node, _, normal in sliding_constraints:
        rows.append(constraint_row(all_points[node], normal))
    for node, directions in point_constraints.items():
        rows.extend(constraint_row(all_points[node], axes[axis]) for axis in directions)
    for node, _, direction in foundation_directions(foundations):
        rows.append(constraint_row(all_points[node], direction))
    # Prescribed-displacement MPCs/boundaries and the interference-fit bore's
    # standalone stabilization springs also contribute restraint rank. The
    # original rank guard below still rejects truly unconstrained modes.
    if pd_context is not None:
        rows.extend(pd_context.constraint_rows(all_points, origin, span))
    if ifit_context is not None:
        rows.extend(ifit_context.constraint_rows(all_points, origin, span))
    contacts = [entry for entry in config["connections"] if entry["behavior"] == "contact"]
    bonds = [entry for entry in config["connections"] if entry["behavior"] == "bonded"]
    screw_mount_context = None
    if config.get("resolved_screw_mount"):
        from . import calculix_wall_clamp

        screw_mount_context = calculix_wall_clamp.prepare_clamp(
            config,
            assembly=assembly,
            cell_instances=cell_instances,
            contacts=contacts,
        )
    elif not rows or np.linalg.matrix_rank(np.asarray(rows), tol=1e-8) < 6:
        raise ValueError(
            "Supports leave the part free to move or rotate. Add or adjust the restraints."
        )
    rigid_stop_context = None
    if config.get("rigid_stops"):
        from . import calculix_rigid_wall

        rigid_stop_context = calculix_rigid_wall.prepare_rigid_stops(
            config,
            assembly=assembly,
            elements=elements,
            cell_instances=cell_instances,
            surface6=surface6,
            owners=owners,
        )
    fastener_context = None
    if config.get("resolved_assembly_fasteners"):
        from . import calculix_fasteners

        fastener_context = calculix_fasteners.prepare_fasteners(
            config,
            surface6=surface6,
            owners=owners,
            contacts=contacts,
            bonds=bonds,
            fixed_nodes=fixed_nodes,
            pinned_hole_nodes=pinned_hole_nodes,
            screw_mount_context=screw_mount_context,
        )
    from .structural_loads import apply_direct_loads, surface_traction

    loads = config["surface_loads"]
    offset = loads[0].get("offset_load") if loads else None
    has_torque = any(entry["kind"] == "torque" for entry in loads)
    torque_force_scale = 0.0
    surface_force = np.zeros(3)
    load_evidence = []
    force = np.zeros_like(all_points)
    bearing = (offset or {}).get("bearing")
    shaft_context = None
    if offset:
        from .offset_load import assembly_points, offset_surface_forces

        primary = loads[0]
        areas, surface_force, load_center = surface_traction(all_points, loaded, primary)
        load_evidence.append({
            "id": primary["id"], "resultant_n": surface_force.tolist(),
            "centroid_mm": load_center.tolist(), "area_mm2": float(areas.sum()),
        })
        if bearing:
            from . import calculix_shaft

            offset_end = assembly_points(offset)[-1]
            shaft_context = calculix_shaft.prepare_shaft(
                config, offset, all_points, surface6, owners, loaded, surface_force
            )
        else:
            load_nodes, nodal_loads, offset_end = offset_surface_forces(
                all_points, loaded, offset, surface_force
            )
            force[load_nodes] += nodal_loads
    else:
        surface_force, load_evidence, torque_force_scale = apply_direct_loads(
            all_points, surface6, owners, loads, force
        )
    area = load_evidence[0]["area_mm2"] if load_evidence else 0.0
    load_center = load_evidence[0]["centroid_mm"] if load_evidence else all_points.mean(axis=0).tolist()
    supported_fraction = np.linalg.norm(force[fixed_nodes]) / max(np.linalg.norm(force), 1e-30)
    if not bearing and supported_fraction > 0.99 and not config["self_weight"]:
        raise ValueError(
            "Almost all load acts directly at fixed nodes. Select a loaded region that can deform."
        )
    material = config["material"] or {}
    layer = config.get("layer_orientation")
    from .print_sections import (
        LEVELS,
        element_bins,
        element_densities,
        print_summary,
        recover_printed_stress,
        write_print_sections,
    )

    print_bins, print_wall_bins, print_wall_stats = element_bins(
        points, cells, config, cell_instances, progress, return_wall=True
    )
    printed_layer = layer if layer and layer.get("print_configuration") else None
    plastic_model = material.get("plasticity_model") if config.get("plasticity") else None
    if config.get("plasticity") and not plastic_model:
        raise ValueError("Plasticity was requested but the material has no saved hardening curve.")
    gravity_force = np.zeros(3)
    if config.get("self_weight"):
        up = np.asarray(config["study_up"], float)
        # kg/m3 -> kg/mm3; ordinary g expressed as N/kg. Density comes from the
        # single shared owner (pc.print_sections.element_densities) so the
        # applied gravity and the reported self-weight cannot diverge.
        density = element_densities(config, len(elements), cell_instances=cell_instances, print_bins=print_bins)
        if not np.all(np.isfinite(density)) or np.any(density < 0):
            raise ValueError("Self-weight requires finite non-negative material densities for every element.")
        element_weight = (density * volumes)[:, None] * (-up / np.linalg.norm(up) * 1e-9 * GRAVITY_M_S2)
        gravity_force = element_weight.sum(axis=0)
        for k in range(10):
            np.add.at(force, elements[:, k], element_weight * (-0.05 if k < 4 else 0.2))
    from .assembly_connections import BondedConnection, write_ties
    from .calculix_material import plastic_strain, write_hardening

    plastic_instances = [
        int(body) for body, assignment in config.get("assembly_assignments", {}).items()
        if assignment["plasticity"]
    ]
    plastic = plastic_model is not None or bool(plastic_instances)
    from .calculix_contact import (
        contact_results,
        contact_tension_warnings,
        write_contact_output,
        write_contact_pairs,
    )
    screw_mount_contact_records = []
    assembly_contact_records = []
    shaft_contact_records = []
    rigid_stop_contact_records = []
    ifit_contact_records = []
    nonlinear = config.get("large_deflection", False) or bool(shaft_context)
    incremental = (
        nonlinear
        or bool(contacts)
        or plastic
        or bool(screw_mount_context)
        or bool(rigid_stop_context)
        or bool(fastener_context)
        or bool(pd_context)
        or bool(ifit_context)
    )
    if on_ready is not None:
        on_ready()
    progress(
        f"Writing CalculiX model · {len(elements):,} C3D10 elements · {3 * len(all_points):,} movement values"
    )
    with (folder / "study.inp").open("w", encoding="ascii") as f:

        def line(value):
            f.write(value + "\n")

        line("*HEADING\nProbablyConverges: N, mm, MPa; structural statics\n*NODE,NSET=NALL")
        for i, p in enumerate(all_points, 1):
            line(f"{i}," + ",".join(f"{x:.12g}" for x in p))
        reference_points = []
        pinned_hole_ref_nodes = []
        next_node = len(all_points) + 1
        for index, (nodes, weights) in enumerate(pinned_hole_groups):
            reference = next_node
            rotation = next_node + 1
            next_node += 2
            reference_point = np.average(all_points[nodes], axis=0, weights=weights)
            reference_points.append(reference_point)
            pinned_hole_ref_nodes.append((reference, rotation))
            suffix = "" if index == 0 else f"_{index + 1}"
            line(f"*NODE,NSET=BOLT_REFERENCE{suffix}")
            line(str(reference) + "," + ",".join(f"{x:.12g}" for x in reference_point))
            line(f"*NODE,NSET=BOLT_ROTATION{suffix}")
            line(f"{rotation},0,0,0")
        line("*ELEMENT,TYPE=C3D10,ELSET=EALL")
        for i, e in enumerate(elements, 1):
            line(f"{i}," + ",".join(str(int(x) + 1) for x in e))
        # Reserve non-overlapping element-ID ranges across optional features:
        # SPRING1 foundations, screw-mount, shaft and rigid-stop fixtures.
        next_element = len(elements) + 1
        foundation_count = sum(1 for _ in foundation_directions(foundations))
        write_foundations(line, foundations, next_element)
        next_element += foundation_count
        if screw_mount_context:
            next_node, next_element = calculix_wall_clamp.write_fixtures(
                line,
                screw_mount_context,
                next_node,
                next_element,
                all_points,
                elements,
                surface6,
                owners,
            )
            screw_mount_contact_records = screw_mount_context.contact_records
        if shaft_context:
            from . import calculix_shaft

            next_node, next_element = calculix_shaft.write_fixtures(
                line,
                shaft_context,
                next_node,
                next_element,
                all_points,
                elements,
                surface6,
                owners,
            )
            shaft_contact_records = shaft_context.contact_records
        if rigid_stop_context:
            next_node, next_element = calculix_rigid_wall.write_fixtures(
                line,
                rigid_stop_context,
                next_node,
                next_element,
                all_points,
                elements,
                surface6,
                owners,
                cell_instances=cell_instances,
            )
            rigid_stop_contact_records = rigid_stop_context.contact_records
        if fastener_context:
            next_node, next_element = calculix_fasteners.write_fixtures(
                line,
                fastener_context,
                next_node,
                next_element,
            )
        if pd_context:
            next_node, next_element = calculix_prescribed_displacement.write_fixtures(
                line, pd_context, next_node, next_element,
                all_points, elements, surface6, owners,
            )
        if ifit_context:
            next_node, next_element = calculix_interference_fit.write_fixtures(
                line, ifit_context, next_node, next_element,
                all_points, elements, surface6, owners,
            )
            ifit_contact_records = ifit_context.contact_records
        for index, ((nodes, _), (reference, rotation)) in enumerate(zip(pinned_hole_groups, pinned_hole_ref_nodes)):
            suffix = "" if index == 0 else f"_{index + 1}"
            nset = f"BOLT_HOLE{suffix}"
            line(f"*NSET,NSET={nset}")
            for i in range(0, len(nodes), 16):
                line(",".join(str(int(node) + 1) for node in nodes[i : i + 16]))
            line(f"*RIGID BODY,NSET={nset},REF NODE={reference},ROT NODE={rotation}")
        if len(fixed_nodes):
            line("*NSET,NSET=FIXED")
            for i in range(0, len(fixed_nodes), 16):
                line(",".join(str(int(x) + 1) for x in fixed_nodes[i : i + 16]))
        for node, pivot, normal in sliding_constraints:
            components = [pivot] + [j for j in range(3) if j != pivot and abs(normal[j]) > 1e-12]
            line("*EQUATION")
            line(str(len(components)))
            line(",".join(f"{node + 1},{j + 1},{normal[j]:.12g}" for j in components))
        if assembly:
            from .assembly_sections import write_sections

            write_sections(line, config["assembly_assignments"], cell_instances, print_bins, print_wall_bins)
            if bonds:
                write_ties(line, elements, surface6, owners,
                           [BondedConnection.model_validate(entry) for entry in bonds], fixed_nodes)
            if contacts:
                assembly_contact_records = write_contact_pairs(line, all_points, elements, surface6, owners, config, contacts)
        elif printed_layer:
            from .layer_material import layer_frame

            a1, a2, layer_normal = layer_frame(layer["build_direction"])
        elif layer:
            from .layer_material import layer_local_constants

            constants, a1, a2, layer_normal = layer_local_constants(
                layer["build_direction"], layer.get("properties")
            )
            line("*MATERIAL,NAME=PART\n*ELASTIC,TYPE=ORTHO")
            line(
                ",".join(
                    f"{constants[k]:.12g}"
                    for k in (
                        "D1111",
                        "D1122",
                        "D2222",
                        "D1133",
                        "D2233",
                        "D3333",
                        "D1212",
                        "D1313",
                    )
                )
            )
            line(f"{constants['D2323']:.12g},293")
        else:
            line(
                f"*MATERIAL,NAME=PART\n*ELASTIC\n{material['young_mpa']:.12g},{material['poisson']:.12g}"
            )
        if plastic_model:
            write_hardening(line, plastic_model)
        if layer:
            # Rectangular orientation: point a on the local X' axis, point b in
            # the X'-Y' plane. Local X',Y' are in-plane; local Z' is the layer
            # normal. Under NLGEOM the frame rotates with the material.
            line("*ORIENTATION,NAME=LAYER,SYSTEM=RECTANGULAR")
            line(",".join(f"{x:.12g}" for x in a1) + "," + ",".join(f"{x:.12g}" for x in a2))
        if printed_layer:
            write_print_sections(
                line, "PART", np.arange(1, len(elements) + 1), print_bins, layer, "LAYER",
                print_wall_bins,
            )
        elif not assembly:
            line("*SOLID SECTION,ELSET=EALL,MATERIAL=PART" + (",ORIENTATION=LAYER" if layer else ""))
        from .calculix_steps import write_static_steps

        has_preload = any(step["kind"] != "working" for step in config["steps"])

        def write_persistent_boundaries(shaft_locked, *, op_new=False):
            """All model-section BCs, re-emitted after ``*BOUNDARY,OP=NEW``.

            During a preload step the shaft is fully locked so it cannot
            interfere with seating. The working step wipes the BC set with
            ``OP=NEW`` and re-emits these persistent restraints with the shaft
            unlocked before ``*BOUNDARY,FIXED`` freezes the seated screw heads.
            """
            if (
                len(fixed_nodes) or pinned_hole_groups or shaft_context
                or point_constraints or screw_mount_context or rigid_stop_context
                or fastener_context or pd_context or ifit_context
            ):
                line("*BOUNDARY,OP=NEW" if op_new else "*BOUNDARY")
            if screw_mount_context:
                calculix_wall_clamp.write_boundaries(line, screw_mount_context)
            if rigid_stop_context:
                calculix_rigid_wall.write_boundaries(line, rigid_stop_context)
            if fastener_context:
                calculix_fasteners.write_boundaries(line, fastener_context)
            if pd_context:
                calculix_prescribed_displacement.write_boundaries(line, pd_context)
            if ifit_context:
                calculix_interference_fit.write_boundaries(line, ifit_context)
            if len(fixed_nodes):
                line("FIXED,1,3")
            for index in range(len(pinned_hole_groups)):
                suffix = "" if index == 0 else f"_{index + 1}"
                line(f"BOLT_REFERENCE{suffix},1,3")
            if shaft_context:
                from . import calculix_shaft

                calculix_shaft.write_boundaries(line, shaft_context, locked=shaft_locked)
            for node, directions in point_constraints.items():
                for axis in directions:
                    line(f"{node + 1},{axis + 1},{axis + 1}")

        write_persistent_boundaries(shaft_locked=has_preload)

        shaft_removed = [False]

        def remove_shaft_pairs():
            # Only the first preload step deactivates the shaft contact pairs.
            if shaft_context and not shaft_removed[0]:
                from . import calculix_shaft

                calculix_shaft.write_step_remove(line, shaft_context)
                shaft_removed[0] = True

        def write_screw_preload():
            remove_shaft_pairs()
            calculix_wall_clamp.write_preload_loads(line, screw_mount_context)
            if fastener_context and fastener_context.has_preload:
                calculix_fasteners.write_preload_loads(line, fastener_context, include_header=False)

        def write_fastener_preload():
            remove_shaft_pairs()
            calculix_fasteners.write_preload_loads(line, fastener_context, include_header=True)

        def write_loads():
            if shaft_context and shaft_removed[0]:
                from . import calculix_shaft

                calculix_shaft.write_step_add(line, shaft_context)
                # OP=NEW was probed on CCX 2.23: it unlocks the shaft while
                # preserving the exact step-1 seated head displacement.
                write_persistent_boundaries(shaft_locked=False, op_new=True)
            if screw_mount_context:
                calculix_wall_clamp.write_working_head_lock(line, screw_mount_context)
            if fastener_context and fastener_context.has_preload:
                calculix_fasteners.write_working_lock(
                    line, fastener_context, include_header=not bool(screw_mount_context)
                )
            line("*CLOAD,OP=NEW")
            for node, axis in np.argwhere(force != 0):
                line(f"{node + 1},{axis + 1},{force[node, axis]:.12g}")
            if shaft_context:
                from . import calculix_shaft

                calculix_shaft.write_loads(line, shaft_context, surface_force)

        def write_output(step_kind):
            if fastener_context:
                calculix_fasteners.write_output(line, fastener_context)
            write_contact_output(line, screw_mount_contact_records)
            write_contact_output(line, assembly_contact_records)
            if screw_mount_context:
                calculix_wall_clamp.write_clamp_output(line)
            if rigid_stop_context:
                calculix_rigid_wall.write_output(
                    line, rigid_stop_context, include_cstr_cdis=not bool(screw_mount_context)
                )
            if shaft_context and step_kind == "working":
                # CCX 2.23 rejects *CONTACT PRINT for a pair removed by
                # *MODEL CHANGE, so shaft CF cards exist only after ADD.
                write_contact_output(line, shaft_contact_records)
                if not (screw_mount_context or rigid_stop_context):
                    line("*CONTACT PRINT,FREQUENCY=200\nCSTR,CDIS")
            if pd_context:
                calculix_prescribed_displacement.write_output(line, pd_context)
            if ifit_context:
                calculix_interference_fit.write_output(
                    line, ifit_context,
                    include_cstr_cdis=not (screw_mount_context or rigid_stop_context or shaft_context),
                )
            line(
                "*NODE PRINT,NSET=NALL,GLOBAL=YES,FREQUENCY=200\nU,RF"
                "\n*EL PRINT,ELSET=EALL,GLOBAL=YES,FREQUENCY=200\nS,E"
                + (",PEEQ" if plastic else "")
            )

        write_static_steps(
            line, config["steps"], nonlinear=nonlinear, incremental=incremental,
            write_loads=write_loads, write_output=write_output,
            write_screw_preload=write_screw_preload if screw_mount_context else None,
            write_fastener_preload=write_fastener_preload if (fastener_context and fastener_context.has_preload) else None,
            auto_step_growth=config.get("auto_step_growth", True),
            max_increment=config.get("max_increment"),
            elastic_assembly=assembly and not plastic,
        )
    threads = config.get("threads", 16)
    env = {
        **os.environ,
        "OMP_NUM_THREADS": str(threads),
        "CCX_NPROC_STIFFNESS": str(threads),
        "NUMBER_OF_CPUS": str(threads),
        "MKL_NUM_THREADS": str(threads),
        "GFORTRAN_UNBUFFERED_PRECONNECTED": "1",
    }
    provenance = {
        "assembly_contact": assembly_contact_records,
        **(
            {
                "assembly_fasteners": [
                    {
                        "id": item.definition["id"],
                        "pair_key": item.definition["pair_key"],
                        "receiver_role": item.definition["receiver_role"],
                        "nominal": item.definition["nominal"],
                        "through_node_count": int(len(item.through_nodes)),
                        "receiver_node_count": int(len(item.receiver_nodes)),
                        "k_axial_n_mm": item.k_axial,
                        "k_lateral_n_mm": item.k_lateral,
                        "preload_n": item.definition.get("preload_n"),
                    }
                    for item in fastener_context.fasteners
                ]
            }
            if fastener_context
            else {}
        ),
        **({"screw_mount_contact": screw_mount_contact_records} if screw_mount_contact_records else {}),
        **({"shaft_bearing_contact": shaft_contact_records} if shaft_contact_records else {}),
        **({"rigid_stop_contact": rigid_stop_contact_records} if rigid_stop_contact_records else {}),
        **({"interference_fit_contact": ifit_contact_records} if ifit_contact_records else {}),
        **({"prescribed_displacements": [
            {
                "id": item.id,
                "mode": item.mode,
                "coupling": item.coupling,
                "amount": item.amount,
                "unit": item.unit,
                "node_count": int(len(item.nodes)),
                "equations": int(len(item.dummy_equations)),
                "direct_boundaries": int(len(item.direct_boundaries)),
                "rigid_body": item.rigid is not None,
            }
            for item in pd_context.items
        ]} if pd_context else {}),
        "executable": str(ccx),
        "sha256": hashlib.sha256(ccx.read_bytes()).hexdigest(),
        "threads_requested": threads,
        "started_unix": time.time(),
        "pinned_hole_surface_nodes": int(len(pinned_hole_nodes)),
        **({"pinned_hole_formulation": "pinned-rigid-body"} if pinned_hole_groups else {}),
        "command": [str(ccx), "-i", "study"],
    }
    write_json(folder / "solver-provenance.json", provenance)
    progress("CalculiX is calculating the static deformation; progress is recorded in solver.log")
    with (folder / "solver.log").open("w") as log:
        process = subprocess.Popen(
            [str(ccx), "-i", "study"],
            cwd=folder,
            env=env,
            stdout=log,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        returncode = process.wait()
    log = (folder / "solver.log").read_text(errors="replace")
    if assembly and any(
        path.is_file() and path.stat().st_size
        for path in folder.glob("*WarnNode*MasterIntersect*.nam")
    ):
        raise ValueError("CalculiX missed nodes on a bonded connection. Review its faces and tolerance.")
    if returncode or "*ERROR" in log.upper() or "JOB FINISHED" not in log.upper():
        if contacts:
            diagnostics = [line.strip() for line in log.splitlines() if "*ERROR" in line.upper()]
            raise ValueError(
                f"CalculiX assembly contact failed (exit {returncode}). "
                + (" ".join(diagnostics[-3:]) or "See solver.log for the final increment and attempt.")
            )
        if screw_mount_context and shaft_context and "too many cutbacks" in log.lower():
            # With both features, a step-1 seating failure belongs to the screw
            # mount; only a seated step 1 can reach the working-step shaft.
            from .calculix_steps import accepted_increments

            status = folder / "study.sta"
            seated = status.exists() and any(
                row[0] == 1 and abs(row[5] - 1) < 1e-6
                for row in accepted_increments(status.read_text(errors="replace"))
            )
            if not seated:
                raise calculix_wall_clamp.diagnose_cutback_failure(status)
        if shaft_context and "too many cutbacks" in log.lower():
            raise ValueError(
                "CalculiX could not settle the shaft contact after reducing the load increment. "
                "Check the selected bore and shoulder contact regions, or try a different mesh. "
                "See solver.log for the iteration history."
            )
        if "error allocating memory" in log.lower():
            raise ValueError(
                "CalculiX failed to allocate matrix memory. Very fine meshes can exceed available RAM; reducing load does not reduce matrix storage. Inspect solver.log and coarsen the mesh or narrow local refinement."
            )
        if returncode & 0xFFFFFFFF == 0xC0000005:
            raise ValueError(
                "The native CalculiX solver crashed with a Windows access violation (0xC0000005). This is not a nonlinear convergence failure. Inspect solver.log; the mesh or constraint system may have exceeded memory limits."
            )
        if "negative eigenvalue" in log.lower() and "cauchy-green" in log.lower():
            raise ValueError(
                "Element distortion became physically impossible (an element turned inside out during large deformation; "
                "negative Cauchy-Green eigenvalue). This usually happens when a trial step pushes soft or yielding "
                "material too far in one jump. Try a smaller load, a smaller maximum load increment, or a smoother mesh "
                "near the hotspot. See solver.log for details."
            )
        if screw_mount_context and "too many cutbacks" in log.lower():
            raise calculix_wall_clamp.diagnose_cutback_failure(folder / "study.sta")
        if rigid_stop_context and "too many cutbacks" in log.lower():
            raise ValueError(
                "CalculiX could not converge rigid stop contact after reducing the load increment. "
                "Check the stop position, clearance, free side, participating contact faces, "
                "or try a finer mesh near the contact region. See solver.log for details."
            )
        raise ValueError(
            f"CalculiX did not finish successfully (exit {returncode}). See solver.log; check runtime libraries and model setup."
        )
    progress("Preparing CalculiX results")
    from .calculix_steps import completed_steps

    steps = config["steps"]
    step_results = (completed_steps((folder / "study.sta").read_text(), steps)
                    if incremental else [{"kind": "working", "end_time": 1.0}])
    data = parse_dat(folder / "study.dat", plasticity=plastic, end_time=len(steps))
    screw_mount_contact_by_step = (
        contact_results(
            folder / "study.dat", screw_mount_contact_records, len(steps), include_moments=True
        )
        if screw_mount_contact_records
        else {}
    )
    assembly_contact_by_step = (
        contact_results(
            folder / "study.dat", assembly_contact_records, len(steps), include_moments=False
        )
        if assembly_contact_records
        else {}
    )
    rigid_stop_contact_by_step = (
        contact_results(
            folder / "study.dat", rigid_stop_contact_records, len(steps), include_moments=True
        )
        if rigid_stop_contact_records
        else {}
    )
    ifit_contact_by_step = (
        contact_results(
            folder / "study.dat", ifit_contact_records, len(steps), include_moments=True
        )
        if ifit_contact_records
        else {}
    )
    # Shaft *CONTACT PRINT cards exist only in the working step (step_count),
    # so their CF totals are parsed separately from the every-step contact sets.
    shaft_contact_by_step = (
        parse_contact_totals(folder / "study.dat", shaft_contact_records, len(steps))
        if shaft_contact_records
        else {}
    )
    # Step-1 (screw_preload) external reactions. A positive initial gap does not
    # guarantee a rigid stop stays clear during tightening, and nodal supports
    # can react as soon as the screw preload is applied. parse_dat keeps only the
    # last RF block, so read the preload step's own NALL U/RF rows here.
    preload_step = next(
        (index for index, step in enumerate(steps, 1) if step["kind"] == "screw_preload"), None
    )
    preload_nodal_reactions = np.zeros_like(all_points)
    preload_coordinates = all_points
    preload_stop_force_n = np.zeros(3)
    preload_stop_moment_nmm = np.zeros(3)
    if screw_mount_context is not None and preload_step is not None:
        step_u_rows, step_rf_rows = parse_nodal_step(
            folder / "study.dat", len(steps), preload_step
        )
        step_u = np.zeros_like(all_points)
        for node, vector in step_u_rows.items():
            if 1 <= node <= len(all_points):
                step_u[node - 1] = vector
        for node, vector in step_rf_rows.items():
            if 1 <= node <= len(all_points):
                preload_nodal_reactions[node - 1] = vector
        # RF includes applied nodal loads. The preload step applies its CLOAD
        # only to screw-head reference nodes outside the mesh node range, so
        # every in-range RF row is an external reaction from a nodal support.
        spring_step, _ = foundation_reactions(foundations, step_u)
        preload_nodal_reactions += spring_step
        preload_coordinates = all_points + step_u if nonlinear else all_points
        for record in rigid_stop_contact_by_step.get(preload_step, []):
            preload_stop_force_n += (
                np.asarray(record["normal_force_on_secondary_n"], dtype=float)
                + np.asarray(record["shear_force_on_secondary_n"], dtype=float)
            )
            for key in ("normal_moment_about_origin_nmm", "shear_moment_about_origin_nmm"):
                if record.get(key) is not None:
                    preload_stop_moment_nmm += np.asarray(record[key], dtype=float)
    fastener_results = []
    fastener_notes = []
    fastener_warnings = []
    if fastener_context:
        fastener_results, fastener_notes, fastener_warnings = calculix_fasteners.evaluate_fasteners(
            fastener_context, folder / "study.dat", steps
        )


    def nodal(key):
        a = data[key]
        ids = a[:, 0].astype(int) - 1
        keep = ids < len(all_points)
        if not np.array_equal(np.sort(ids[keep]), np.arange(len(all_points))):
            raise ValueError(f"CalculiX {key} output does not match the generated nodes.")
        out = np.zeros_like(all_points)
        out[ids[keep]] = a[keep, 1:4]
        return out

    u, external = nodal("u"), nodal("rf")
    shaft_eval = None
    if shaft_context:
        from . import calculix_shaft

        shaft_eval = calculix_shaft.evaluate_shaft(
            shaft_context,
            folder / "study.dat",
            shaft_contact_by_step,
            len(steps),
            all_points,
            u,
            surface6,
            owners,
        )
    # RF includes applied nodal loads. Subtract them at supports to recover reactions.
    reactions = np.zeros_like(force)
    reactions[reaction_nodes] = external[reaction_nodes] - force[reaction_nodes]
    spring_reactions, elastic_evidence = foundation_reactions(foundations, u)
    reactions += spring_reactions
    applied = force.sum(axis=0) + (surface_force if shaft_context else 0)
    reaction = reactions.sum(axis=0)
    force_scale = max(
        sum(np.linalg.norm(load["resultant_n"]) for load in load_evidence)
        + torque_force_scale + np.linalg.norm(gravity_force),
        1e-30,
    )
    balance = float(np.linalg.norm(applied + reaction) / force_scale)
    coordinates = all_points + u if nonlinear else all_points
    applied_moment = np.cross(coordinates, force).sum(axis=0)
    screw_mount_eval = None
    screw_mount_evidence = None
    rigid_stop_eval = None
    if screw_mount_context:
        screw_mount_eval = calculix_wall_clamp.evaluate_clamp(
            screw_mount_context,
            folder / "study.dat",
            screw_mount_contact_by_step,
            len(steps),
            points,
            all_points,
            coordinates,
            surface6,
            owners,
            force,
            u,
            data["u"],
            preload_step=preload_step if preload_step is not None else 1,
            preload_coordinates=preload_coordinates,
            preload_nodal_reactions=preload_nodal_reactions,
            preload_stop_force_n=preload_stop_force_n,
            preload_stop_moment_nmm=preload_stop_moment_nmm,
        )
        screw_mount_evidence = screw_mount_eval.evidence
        reaction = reaction + screw_mount_eval.reaction_force_n
        force_scale = max(force_scale, screw_mount_eval.total_screw_force_n)
    if rigid_stop_context:
        rigid_stop_eval = calculix_rigid_wall.evaluate_rigid_stops(
            rigid_stop_context,
            folder / "study.dat",
            rigid_stop_contact_by_step,
            len(steps),
            all_points,
            u,
            force_scale=force_scale,
            assembly=assembly,
            elements=elements,
            cell_instances=cell_instances,
        )
        reaction = reaction + rigid_stop_eval.reaction_force_n
    # Prescribed-displacement multipliers and virtual-bore contact resultants
    # are external actions on the part and join the same equilibrium balance.
    pd_eval = None
    ifit_eval = None
    if pd_context:
        pd_eval = calculix_prescribed_displacement.evaluate_prescribed_displacements(
            pd_context, folder / "study.dat", all_points, u, data, coordinates,
            step_count=len(steps),
            nonlinear=nonlinear,
            already_counted_nodes=reaction_nodes,
            applied_force=force,
        )
        reaction = reaction + pd_eval.reaction_force_n
        # Generalized effort is a force (N) or torque (N mm); convert torques
        # to an equivalent force before mixing into the force-balance scale.
        pd_scale = max(
            (
                abs(item["applied_effort"]) / span if item["unit"] == "N·mm"
                else abs(item["applied_effort"])
            )
            for item in pd_eval.items
        ) if pd_eval.items else 0.0
        force_scale = max(force_scale, pd_scale)
    if ifit_context:
        ifit_eval = calculix_interference_fit.evaluate_interference_fits(
            ifit_context, folder / "study.dat", ifit_contact_by_step, len(steps),
            all_points, u, surface6, owners, elements=elements,
        )
        reaction = reaction + ifit_eval.reaction_force_n
        force_scale = max(
            force_scale,
            max((fit["total_normal_force_n"] for fit in ifit_eval.fits), default=0.0),
        )
    # One global working-step force balance over ALL external reaction sources:
    # nodal RF/springs, screw-mount contact, rigid-stop contact, prescribed
    # displacements, and virtual bore contact.
    balance = float(np.linalg.norm(applied + reaction) / force_scale)
    if shaft_context:
        # The shaft reference is in NALL, so data["u"] holds its deformed
        # displacement. The offset load acts at that deformed position.
        ref_rows = data["u"][data["u"][:, 0].astype(int) == shaft_context.reference_node]
        if len(ref_rows) != 1:
            raise ValueError("CalculiX did not report the shaft reference displacement.")
        reference = shaft_context.origin + ref_rows[0, 1:4]
        applied_moment += np.cross(reference, surface_force) + shaft_context.moment
    pure_torque = has_torque and not config.get("self_weight") and all(
        np.linalg.norm(load["resultant_n"]) == 0 for load in load_evidence
    )
    if pure_torque:
        requested_moment = sum(
            (np.asarray(load.get("moment_nmm", [0, 0, 0]), dtype=float) for load in load_evidence),
            np.zeros(3),
        )
        requested_error = float(np.linalg.norm(applied_moment - requested_moment))
        if requested_error > 1e-6 * max(np.linalg.norm(requested_moment), 1.0):
            raise ValueError(
                f"CalculiX applied torque does not match the requested moment "
                f"({requested_error:.3g} N mm residual)."
            )
    # The working-step moment balance uses the same complete reaction set.
    nodal_reaction_moment = np.cross(coordinates, reactions).sum(axis=0)
    reaction_moment = nodal_reaction_moment
    if screw_mount_eval is not None:
        reaction_moment = reaction_moment + screw_mount_eval.reaction_moment_nmm
    if rigid_stop_eval is not None:
        reaction_moment = reaction_moment + rigid_stop_eval.reaction_moment_nmm
    if pd_eval is not None:
        reaction_moment = reaction_moment + pd_eval.reaction_moment_nmm
    if ifit_eval is not None:
        reaction_moment = reaction_moment + ifit_eval.reaction_moment_nmm
    moment_error = float(np.linalg.norm(applied_moment + reaction_moment))
    if screw_mount_evidence is not None and isinstance(screw_mount_evidence.get("working"), dict):
        screw_mount_evidence["working"]["force_error_n"] = float(np.linalg.norm(applied + reaction))
        screw_mount_evidence["working"]["moment_error_nmm"] = moment_error
    moment_origin = all_points.mean(axis=0)
    # Fit introduces self-equilibrating forces that can be much larger than
    # the working load. Scale moment balance by the support force distribution
    # as well as the working load, and retain the absolute residual.
    moment_force = max(force_scale, np.linalg.norm(reactions, axis=1).sum()) if len(steps) > 1 else force_scale
    moment_scale = max(
        moment_force * max(np.linalg.norm(np.ptp(points, axis=0)), 1e-9),
        np.linalg.norm(applied_moment - np.cross(moment_origin, applied)),
        np.linalg.norm(reaction_moment - np.cross(moment_origin, reaction)),
    )
    moment_balance_relative = moment_error / moment_scale
    moment_tolerance = 1e-5 if pure_torque else (5e-3 if shaft_context else 1e-3)
    if (rigid_stop_eval is not None or ifit_eval is not None) and not nonlinear:
        # In small-deformation steps, linear elasticity balances moments at
        # undeformed coordinates while CalculiX integrates CFN moments at
        # deformed slave locations (x + u), differing by O(||u|| * ||F_stop||).
        small_def_offset = sum(
            float(np.linalg.norm(w["reaction_force_n"])) * (float(w["max_tangential_slip_mm"]) + float(w["max_penetration_mm"]))
            for w in rigid_stop_eval.stops
            if w["engaged"]
        ) if rigid_stop_eval is not None else 0.0
        if ifit_eval is not None:
            # Native CFN moments are integrated at deformed slave locations
            # while the small-deformation force balance uses undeformed ones.
            small_def_offset += sum(
                fit["total_normal_force_n"] * max(
                    fit["max_overclosure_mm"],
                    fit["achieved_radial_compression_mm"]["max"],
                )
                for fit in ifit_eval.fits
            )
        moment_tolerance = max(moment_tolerance, min(2e-2, 1.5 * small_def_offset / moment_scale))
    if screw_mount_eval is not None and pure_torque:
        # Native contact moments are integrated separately from the force/deck
        # resultants. Use a bounded absolute allowance for that quadrature.
        moment_tolerance = max(moment_tolerance, .005*np.linalg.norm(requested_moment)/moment_scale)
    if (
        balance > 1e-3
        or moment_balance_relative > moment_tolerance
    ):
        raise ValueError(
            f"CalculiX result failed force or moment balance (force {balance:.3g}, "
            f"moment {moment_error:.3g} N mm; moment residual "
            f"{(applied_moment + reaction_moment).tolist()}). Inspect solver.log and study.dat."
        )
    for key in ("s", "e"):
        ids = data[key][:, :2].astype(int)
        expected = np.array([(e, q) for e in range(1, len(elements) + 1) for q in range(1, 5)])
        order = np.lexsort((ids[:, 1], ids[:, 0]))
        if not np.array_equal(ids[order], expected):
            raise ValueError(
                "Expected four integration points per C3D10 element in CalculiX output."
            )
        data[key] = data[key][order]
    if print_bins is not None:
        # Shell-bearing elements report perimeter/skin stress; core-only keep smeared stress.
        data["s"] = recover_printed_stress(data["s"], data["e"], print_bins, config, cell_instances)
    layer_not_evaluated = None
    peeq_samples = None
    if plastic:
        plastic_cells = np.isin(cell_instances, plastic_instances) if assembly else np.ones(len(elements), dtype=bool)
        peeq_samples = plastic_strain(data["peeq"], plastic_cells, data["s"][:, :2])

    from .postprocess import layer_indicators, strain_norm, tensor_from_voigt, von_mises
    from .regional_volume import integration_point_positions

    # DAT tensor order: xx, yy, zz, xy, xz, yz; E contains tensor shear strains.
    stress_tensors = tensor_from_voigt(data["s"][:, 2:]).reshape(-1, 4, 3, 3)
    vm = von_mises(stress_tensors.reshape(-1, 3, 3))
    norm = strain_norm(tensor_from_voigt(data["e"][:, 2:]))
    cell_vm, cell_strain = vm.reshape(-1, 4).mean(axis=1), norm.reshape(-1, 4).mean(axis=1)
    weights = np.zeros(len(all_points))
    display_vm, display_strain = np.zeros(len(all_points)), np.zeros(len(all_points))
    for k in range(10):
        np.add.at(weights, elements[:, k], volumes)
        np.add.at(display_vm, elements[:, k], volumes * cell_vm)
        np.add.at(display_strain, elements[:, k], volumes * cell_strain)
    display_vm /= weights
    display_strain /= weights
    # Shared post-processing: layer indicators and plastic strain come from the
    # same integration-point tensors, exactly as in the built-in solver.
    directional_display, directional_peaks = {}, {}
    assembly_results = None
    if assembly:
        from .assembly_connections import estimate_joint_resultants

        layer_nodal = {}
        layer_weights = np.zeros(len(all_points))
        exterior_nodes = np.unique(surface6)
        assembly_results = {
            "instances": [],
            "connections": config["connections"],
            "load_center_mm": load_center,
            "load_direction_displacement_mm": None if has_torque else float(np.sum(force * u) / force_scale),
            "contact_pairs": assembly_contact_by_step.get(len(steps), []),
            "preload_contact_pairs": assembly_contact_by_step.get(1, []) if len(steps) > 1 else [],
            **({"fasteners": fastener_results} if fastener_results else {}),
            "joint_traction_estimates": estimate_joint_resultants(
                points, cells, triangles, owners, bonds, stress_tensors.mean(axis=1),
            ),
        }
        for instance, assignment in config["assembly_assignments"].items():
            cell_mask = cell_instances == int(instance)
            samples = stress_tensors[cell_mask].reshape(-1, 3, 3)
            local_vm = vm.reshape(-1, 4)[cell_mask].ravel()
            local_element, quadrature = divmod(int(local_vm.argmax()), 4)
            peak_sample = 4 * np.flatnonzero(cell_mask)[local_element] + quadrature
            # One saved percent field (matching the top-level summary) plus the
            # raw fraction, so clients never repeat ad-hoc *100 math.
            body_max_peeq = (
                float(peeq_samples[:, 2].reshape(-1, 4)[cell_mask].max())
                if assignment["plasticity"]
                else None
            )
            instance_id = int(instance)
            nodal_body_reaction = reactions[np.unique(elements[cell_mask])].sum(axis=0)
            screw_mount_body_reaction = (
                screw_mount_eval.body_reactions_n.get(instance_id) if screw_mount_eval is not None else None
            )
            rigid_stop_body_reaction = (
                rigid_stop_eval.body_reactions_n.get(instance_id)
                if rigid_stop_eval is not None
                else None
            )
            body_reaction_vec = nodal_body_reaction.copy()
            if screw_mount_body_reaction is not None:
                body_reaction_vec = (
                    screw_mount_body_reaction + body_reaction_vec
                    if np.any(body_reaction_vec)
                    else screw_mount_body_reaction.copy()
                )
            if rigid_stop_body_reaction is not None:
                body_reaction_vec = body_reaction_vec + rigid_stop_body_reaction
            body_reaction = body_reaction_vec.tolist()
            entry = {
                "instance_id": int(instance),
                "reaction_force_n": body_reaction,
                "material": assignment["material"]["name"],
                "constitutive_model": "elastoplastic" if assignment["plasticity"] else "elastic",
                **({
                    "plasticity_model": assignment["material"]["plasticity_model"],
                    "max_equivalent_plastic_strain": body_max_peeq,
                    "max_equivalent_plastic_strain_percent": 100.0 * body_max_peeq,
                } if assignment["plasticity"] else {}),
                "peak_von_mises_mpa": float(local_vm[4 * local_element + quadrature]),
                "peak_von_mises_at_mm": integration_point_positions(
                    all_points, elements, data["s"][peak_sample : peak_sample + 1, :2]
                )[0].tolist(),
            }
            local_layer = assignment.get("layer_orientation")
            if local_layer:
                fields = layer_indicators(samples, local_layer["build_direction"], local_layer["properties"], local_vm)
                body_elements = elements[cell_mask]
                body_surface = np.intersect1d(exterior_nodes, body_elements)
                # Homogenized core-only elements are not compared with solid references.
                printed = print_bins is not None and local_layer.get("print_configuration")
                shell = print_bins[cell_mask] > 0 if printed else np.ones(len(body_elements), dtype=bool)
                for node in body_elements.T:
                    np.add.at(layer_weights, node, volumes[cell_mask] * shell)
                surface_weights = layer_weights[body_surface]
                ranges = {}
                for name, values in fields.items():
                    nodal = layer_nodal.setdefault(name, np.zeros(len(all_points)))
                    weighted = volumes[cell_mask] * values.reshape(-1, 4).mean(axis=1) * shell
                    for node in body_elements.T:
                        np.add.at(nodal, node, weighted)
                    displayed = nodal[body_surface][surface_weights > 0] / surface_weights[surface_weights > 0]
                    ranges[name] = [float(displayed.min()), float(displayed.max())] if len(displayed) else None
                entry.update(
                    print_bed_face=local_layer["face"],
                    layer_normal=local_layer["build_direction"],
                    layer_peaks={
                        name: float(values.reshape(-1, 4)[shell].max()) if shell.any() else None
                        for name, values in fields.items()
                    },
                    layer_ranges=ranges,
                )
                if printed:
                    entry["print_configuration"] = print_summary(
                        local_layer["print_configuration"], print_bins[cell_mask], volumes[cell_mask],
                        (config.get("filled_cavities") or {}).get(str(instance)),
                        print_wall_stats.get(int(instance)),
                    )
            assembly_results["instances"].append(entry)
        safe = np.where(layer_weights > 0, layer_weights, 1.0)
        # Nodes touching only infill (or unlayered bodies) have no layer/yield indicator.
        layer_not_evaluated = np.flatnonzero(layer_weights == 0)
        directional_display.update({name: (values / safe).tolist() for name, values in layer_nodal.items()})
    if layer:
        from .layer_material import PETG_HF_PROPERTIES

        properties = {**PETG_HF_PROPERTIES, **layer.get("properties", {})}
        indicators = layer_indicators(
            stress_tensors.reshape(-1, 3, 3), layer["build_direction"], properties, vm
        )
        # Homogenized core-only elements are not compared with solid references.
        shell = print_bins > 0 if printed_layer else np.ones(len(elements), dtype=bool)
        layer_weights = np.zeros(len(all_points))
        for k in range(10):
            np.add.at(layer_weights, elements[:, k], volumes * shell)
        safe = np.where(layer_weights > 0, layer_weights, 1.0)
        # Nodes touching only infill (or unlayered bodies) have no layer/yield indicator.
        layer_not_evaluated = np.flatnonzero(layer_weights == 0)
        for name, samples in indicators.items():
            cell_values = samples.reshape(-1, 4).mean(axis=1)
            nodal = np.zeros(len(all_points))
            for k in range(10):
                np.add.at(nodal, elements[:, k], volumes * cell_values * shell)
            directional_display[name] = (nodal / safe).tolist()
            peak = int(np.where(np.repeat(shell, 4), samples, -np.inf).argmax())
            directional_peaks[name] = {
                "value": float(samples[peak]),
                "at_mm": integration_point_positions(
                    all_points, elements, data["s"][peak : peak + 1, :2]
                )[0].tolist(),
                "at_basis": "exact peak integration point",
            }
    if plastic:
        peeq = peeq_samples[:, 2]
        cell_peeq = peeq.reshape(-1, 4).mean(axis=1)
        display_peeq = np.zeros(len(all_points))
        for k in range(10):
            np.add.at(display_peeq, elements[:, k], volumes * cell_peeq)
        display_peeq = (display_peeq / weights) * 100  # display as percent
    refined = quadratic_face_subtriangles(surface6).tolist()
    magnitudes = np.linalg.norm(u, axis=1)
    max_vm = float(vm.max())
    max_peeq = float(peeq.max()) if plastic else None
    margin = (
        material["strength_mpa"] / max_vm
        if not assembly and material.get("strength_mpa") and max_vm > 0 else None
    )
    peak_sample = int(vm.argmax())
    peak_location = integration_point_positions(
        all_points, elements, data["s"][peak_sample : peak_sample + 1, :2]
    )[0]
    warnings = []
    if assembly_contact_by_step:
        warnings.extend(contact_tension_warnings(assembly_contact_by_step, force_scale))
    if rigid_stop_eval is not None:
        warnings.extend(rigid_stop_eval.warnings)
    if fastener_warnings:
        warnings.extend(fastener_warnings)
    if pd_eval is not None:
        warnings.extend(pd_eval.warnings)
    if ifit_eval is not None:
        warnings.extend(ifit_eval.warnings)
    notes = [
        (
            "Layer-aware perimeters, skins and homogenized infill: each element blends the printed layer card and the infill stiffness by its shell volume fraction; no toolpaths, layer separation, creep or impact."
            if printed_layer
            else "Solid layer-aware (transversely isotropic) elastic constants in the saved print-bed frame; no infill, layer separation, creep or impact."
            if layer
            else "Assembly with saved per-instance materials and modeled connections."
            if assembly
            else "Solid isotropic elastic material; no infill, layer failure, creep or impact."
        ),
        "Large-deflection static equilibrium enabled; the bending animation is still illustrative, not physical time."
        if nonlinear
        else "Small-deformation static equilibrium."
        if incremental
        else "Small-deformation linear static calculation.",
        (
            "Von Mises plasticity with the material's saved isotropic hardening curve"
            + (
                " (linear hardening only, as required for orthotropic elasticity); layer indicators still use the comparison references, not the plastic model."
                if layer
                else "; yielding is isotropic and unchanged by print orientation."
            )
            + " Reported permanent strain is the equivalent plastic strain at the final load."
        )
        if plastic_model
        else "Mixed elastic/elastoplastic assembly: assigned plastic bodies use their saved isotropic von Mises hardening curves; other bodies remain linear elastic. Reported permanent strain is the equivalent plastic strain at the final load."
        if plastic
        else "Elastic material model; yielding and permanent deformation are not simulated.",
        "Rigid shaft and shoulder transfer the offset load through frictionless, push-only surface-to-surface bearing contact."
        if shaft_context
        else "Fixed faces are perfectly restrained. The offset load is distributed across selected bore faces."
        if offset
        else "Fixed faces are perfectly restrained. Applied torque is distributed as a pure moment over each selected load region, with zero net force from the torque."
        if has_torque
        else "Fixed faces are perfectly restrained. Surface load is uniform directional traction, integrated into consistent quadratic nodal forces.",
        "Loads keep their original direction as the part bends; they do not follow the rotated surface.",
        "Self-weight is included at ordinary gravity, opposite study up; the load multiplier applies only to the entered surface load."
        if config.get("self_weight")
        else "The part's own weight is omitted.",
        "Stress peak uses raw integration-point values. Its location marker is the exact peak integration point, not a surface point.",
        "Stress colors average element-mean values to nodes, weighted by original element volume.",
        "Completed load step and reaction balance checked. A free-DOF equation residual is not extracted by this adapter.",
        "Single mesh result; mesh sensitivity has not been assessed.",
        material.get("notes", "See the saved per-instance assignment records."),
    ]
    if len(pinned_hole_nodes):
        notes.append(
            "Each connected bore is held by a pinned rigid-body coupling at its area-weighted centroid: all three centroid translations are fixed while the bore rotates freely as a rigid circle. This is an idealized pinned fastener without local bore ovalization, contact, friction, clearance, or preload."
        )
    if fastener_notes:
        notes.extend(fastener_notes)
    if foundations:
        notes.append("Compliant supports use area-weighted linear surface springs in study coordinates. The grip stays engaged in both normal directions; tangential stiffness is elastic restraint, not a friction or slip limit.")
    if shaft_eval is not None and shaft_eval.tail_bearing is not None:
        tail = bearing["tail"]
        tail_evidence = shaft_eval.tail_bearing
        tail_force = np.asarray(tail_evidence["reaction_n"], float)
        notes.append(
            f"Selected tail face {tail['face']}; insertion length {tail['length_mm']:.4g} mm; "
            f"search distance {tail['capture_mm']:.4g} mm. "
            f"Sampled initial overlap up to {tail_evidence['initial_overlap_mm']:.4g} mm was treated as touching without press-fit preload. "
            f"Tail reaction resultant {np.linalg.norm(tail_force):.4g} N across "
            f"{tail_evidence['active_nodes']} active nodes."
        )
        if tail_evidence["candidate_nodes"] == 0:
            message = "No tail-bearing nodes were found within the selected length and search distance; the tail carried no load."
            notes.append(message)
            warnings.append(message)
        else:
            # Native CDIS tangential movement (zero for frictionless contact)
            # and the part's radial motion bound the tail-side slip.
            radial = np.asarray(tail_evidence["active_displacements_mm"], float)
            if radial.size:
                radial = np.atleast_2d(radial)
                radial -= np.outer(radial @ shaft_context.axis, shaft_context.axis)
            movement = max(
                shaft_eval.shaft_bearing.get("tail", {}).get("max_tangential_movement_mm", 0.0),
                float(np.max(np.linalg.norm(radial, axis=1))) if radial.size else 0.0,
            )
            if movement >= tail["capture_mm"]:
                message = "Tail motion reached the contact search distance; increase it and rerun to check for missed contact."
                notes.append(message)
                warnings.append(message)
    if config.get("sliding_plane_faces"):
        notes.append(
            "Sliding-plane faces prevent displacement in both normal directions while allowing tangential slip. Nodes shared with pinned-hole or fully fixed supports are excluded from the sliding-plane equations; nodes shared with screw-mount or rigid-stop penalty contact edges keep their equations. This is a bilateral sliding-plane approximation, not separation contact."
        )
    if offset and not shaft_context:
        notes.append("Offset assembly is represented by an area-weighted equivalent force and moment on the selected mounting bore; its arms are geometric guides, with their weight represented at the endpoint.")
    if shaft_eval is not None:
        bearing_evidence = shaft_eval.shaft_bearing
        notes.append(
            "Frictionless, ideal-fit rigid shaft with push-only face-to-face penalty contact "
            f"(k_n = {bearing_evidence['bore']['normal_stiffness_n_mm3']:.4g} N/mm³); "
            f"{shaft_eval.active_nodes} active slave nodes, peak contact pressure "
            f"{bearing_evidence['peak_pressure_mpa']:.4g} MPa and maximum penalty overclosure "
            f"{bearing_evidence['max_overclosure_mm']:.4g} mm. Shaft contact is internal to the "
            "model, so it is not part of the external reaction balance. "
            f"The moment balance residual is {100 * moment_balance_relative:.3g}% "
            "(accepted up to 0.5%). Clearance and friction are omitted."
        )
    if screw_mount_context:
        notes.append("The entered screw force seats each head against the backing plane and its seat. Working load holds the heads at their seated position with a rigid anchor and solves the contact reactions there. Step-1 equilibrium includes any nodal support and rigid-stop reactions.")
    if rigid_stop_eval is not None:
        notes.append(
            "Rigid stops use frictionless, stationary planar finite-sliding face-to-face linear penalty contact (k_n = 50 E / h): selected faces move freely on the permitted side, resist penetration into the stop, slide tangentially without friction, and separate freely."
        )
    if pd_eval is not None:
        notes.extend(pd_eval.notes)
        notes.append(
            "Prescribed-displacement reaction recovery uses the CCX Lagrange multiplier printed in "
            "RF[dummy,1], direct nodal reactions, or coupled surface reactions for rigid motion "
            "(REF/ROT fallback). These constraint forces and their moments are included "
            "in the global force and moment balance."
        )
    if ifit_eval is not None:
        notes.extend(ifit_eval.notes)
        notes.append(
            "Interference fits solve a fitted static state inside a virtual RIGID cylindrical bore: "
            "no insertion path, friction during seating, bore compliance, or transient push-in force "
            "is simulated. Angular prescribed displacements with rigid coupling under NLGEOM use "
            "finite rigid-body rotation; check CCX 2.23 ROT-node behavior for large angles."
        )
    if len(pinned_hole_nodes):
        notes.append(
            f"Pinned rigid-body bore couplings constrain {len(pinned_hole_nodes)} surface nodes across {len(pinned_hole_groups)} hole(s) using sparse star topology (linear matrix fill-in under mesh refinement)."
        )
    if margin is not None and margin < 1:
        message = (
            "Stress exceeds the selected stress reference. The plasticity model covers the material's hardening curve, not printed-part failure."
            if plastic_model
            else "Stress exceeds the selected stress reference. This elastic material model cannot predict permanent deformation or failure."
        )
        notes.append(message)
        warnings.append(message)
    if not nonlinear and (
        magnitudes.max() > 0.02 * np.linalg.norm(np.ptp(points, axis=0)) or norm.max() > 0.02
    ):
        message = (
            "Movement or local strain is large enough to question the small-deformation assumption."
            if incremental
            else "Movement or local strain is large enough to question the small-deformation linear assumption."
        )
        notes.append(message)
        warnings.append(message)
    if nonlinear and norm.max() > 0.02 and not plastic:
        message = "Large elastic strains: the selected constant elastic properties may not represent this plastic accurately."
        notes.append(message)
        warnings.append(message)
    if layer:
        notes.append(
            f"Print-bed face {layer['face']}; build direction in study coordinates {layer['build_direction']}. Layer demand compares tensile opening and shear separately; yield demand uses a von Mises reference. These are onset indicators, not a simulation of layer separation."
        )
    if print_bins is not None:
        from .print_sections import print_notes

        if assembly:
            for entry in assembly_results["instances"]:
                if entry.get("print_configuration"):
                    notes.extend(print_notes(f"Body {entry['instance_id']}", entry["print_configuration"]))
        elif printed_layer:
            notes.extend(print_notes("Part", print_summary(
                layer["print_configuration"], print_bins, volumes,
                next(iter((config.get("filled_cavities") or {}).values()), None),
                print_wall_stats.get(None),
            )))
        notes.append(
            "Stress in elements containing perimeters or skins is the recovered perimeter/skin stress "
            "(printed layer stiffness times element strain). Elements wholly in the infill show "
            "homogenized infill stress and are excluded from layer and yield indicators."
        )
    if supported_fraction > 0.01:
        notes.append(
            "Load and support regions share nodes; loads there contribute directly to reactions."
        )
    version = re.search(r"CalculiX Version\s+([^\s,]+)", log)
    summary = {
        "solver": "CalculiX C3D10 / "
        + (
            "large-deflection"
            if nonlinear
            else "incremental small-deformation"
            if incremental
            else "linear"
        )
        + (" contact" if contacts or screw_mount_context or shaft_context or rigid_stop_context or ifit_context else "")
        + (" elastoplastic" if plastic else " elastic")
        + (" layer-aware statics" if layer else " statics"),
        "step_results": step_results,
        "versions": {
            "CalculiX": version[1] if version else "See solver.log",
            "executable_sha256": provenance["sha256"],
        },
        "elements": len(elements),
        "dofs": 3 * len(all_points),
        "volume_mm3": float(volumes.sum()),
        "max_displacement_mm": float(magnitudes.max()),
        "max_displacement_at_mm": all_points[int(magnitudes.argmax())].tolist(),
        "max_von_mises_mpa": max_vm,
        "max_stress_at_mm": peak_location.tolist(),
        "stress_location_basis": "exact peak integration-point location",
        "max_strain_norm": float(norm.max()),
        "max_equivalent_plastic_strain": max_peeq,
        "max_equivalent_plastic_strain_percent": 100 * max_peeq if max_peeq is not None else None,
        "layer_indicators": directional_peaks if layer else None,
        "print_configuration": print_summary(
            layer["print_configuration"], print_bins, volumes,
            next(iter((config.get("filled_cavities") or {}).values()), None),
            print_wall_stats.get(None),
        )
        if printed_layer else None,
        "plasticity_model": plastic_model if plastic_model else None,
        "reference_margin": margin,
        "loaded_area_mm2": area,
        "loads": load_evidence,
        "pinned_hole_faces": config.get("pinned_hole_faces", []),
        "pinned_hole_reference_mm": reference_points[0].tolist() if reference_points else None,
        "pinned_hole_references_mm": [point.tolist() for point in reference_points],
        "sliding_plane_faces": config.get("sliding_plane_faces", []),
        "elastic_supports": elastic_evidence,
        "rigid_stops": rigid_stop_eval.stops if rigid_stop_eval is not None else [],
        **({"prescribed_displacements": pd_eval.items} if pd_eval is not None else {}),
        **({"interference_fits": ifit_eval.fits} if ifit_eval is not None else {}),
        "applied_force_n": applied.tolist(),
        "surface_force_n": surface_force.tolist(),
        "offset_endpoint_mm": offset_end.tolist() if offset else None,
        "offset_moment_nmm": np.cross(offset_end - np.asarray(offset["origin"]), surface_force).tolist() if offset else None,
        "self_weight_force_n": gravity_force.tolist(),
        "reaction_force_n": reaction.tolist(),
        **({"screw_mount": screw_mount_evidence} if screw_mount_evidence is not None else {}),
        "applied_fixed_supports": fixed_support_receipt(owners, fixed_mask, fixed_nodes),
        **({"applied_point_restraints": [
            {"node": node + 1, "point_mm": all_points[node].tolist(),
             "axes": ["XYZ"[axis] for axis in directions]}
            for node, directions in point_constraints.items()
        ]} if point_constraints else {}),
        **({"assembly": assembly_results} if assembly else {}),
        "force_balance_relative": balance,
        "free_residual_relative": None,
        "applied_moment_nmm": applied_moment.tolist(),
        "reaction_moment_nmm": reaction_moment.tolist(),
        "moment_balance_error_nmm": moment_error,
        "moment_balance_relative": float(moment_balance_relative),
        # No fixed-direction GAPUNI couple exists in face-to-face contact.
        "bearing_gap_moment_nmm": None,
        "bearing_active_nodes": shaft_eval.active_nodes if shaft_eval is not None else None,
        "shaft_bearing": shaft_eval.shaft_bearing if shaft_eval is not None else None,
        "tail_bearing": shaft_eval.tail_bearing if shaft_eval is not None else None,
        "strain_energy_nmm": None,
        "elapsed_seconds": round(time.monotonic() - started, 2),
        "notes": notes,
        "warnings": warnings,
    }
    from .model_checks import record_model_check, self_weight_check

    record_model_check(summary, self_weight_check(
        config, volumes, load_evidence, cell_instances=cell_instances,
        print_bins=print_bins,
    ))
    layer_raw = {}
    if layer:
        layer_raw = {
            # Same trio the built-in solver saves for layer runs, so study
            # reference recalculation works identically for both solvers.
            "integration_point_stress_mpa": stress_tensors,
            "integration_point_coordinates_mm": integration_point_positions(
                all_points, elements, data["s"][:, :2]
            ).reshape(-1, 4, 3),
            "integration_point_weights_mm3": np.repeat(volumes[:, None] / 4, 4, axis=1),
        }
    return {
        "points": all_points.tolist(),
        "triangles": np.asarray(refined).tolist(),
        "face_ids": np.repeat(owners, 4).tolist(),
        "displacement": u.tolist(),
        "von_mises": display_vm.tolist(),
        "strain": display_strain.tolist(),
        "summary": summary,
        **directional_display,
        **({"layer_not_evaluated": layer_not_evaluated.tolist()}
           if layer_not_evaluated is not None and len(layer_not_evaluated) else {}),
        **({"plastic_strain": display_peeq.tolist()} if plastic else {}),
    }, {
        "u": u,
        "points": all_points,
        "cells": elements,
        "stress_samples": data["s"],
        **({"element_shell_fraction": np.where(print_bins >= 0, print_bins / LEVELS, -1.0)}
           if print_bins is not None else {}),
        **({"element_wall_correction_level": print_wall_bins}
           if print_wall_bins is not None else {}),
        "strain_samples": data["e"],
        "nodal_force": force,
        **({"peeq_samples": peeq_samples} if plastic else {}),
        **layer_raw,
    }
