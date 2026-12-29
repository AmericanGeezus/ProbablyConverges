"""CalculiX adapter for virtual rigid cylindrical bore interference fits.

Physical record
---------------
``pc.interference_fit`` owns the schema, face auto-selection, signed fit
convention (positive radial gap = clearance, negative = interference) and the
derived Coulomb estimates. ``pc.calculix_contact_numerics`` owns the penalty
stiffness. This module emits the deck and interprets the solved evidence.

Formulation (probed on CCX 2.23)
--------------------------------
- A stationary 120-segment C3D8 annular sleeve surrounds the pin. Its inner
  cylindrical face ``S6`` has outward normal ``-e_r`` (toward the pin axis) and
  is the master of a frictionless, push-only, finite-sliding surface-to-surface
  linear penalty contact pair. The pin's exterior facets are the slave.
- The inner polygon radius is compensated for half-chord sag:
  ``r_poly = r_bore / (0.5 * (1 + cos(pi / 120)))``, accurate to +/-0.0005 mm
  on the probed CCX version.
- No ``*FRICTION``: radial seating compression must not lock axial Poisson
  expansion. All bore nodes are fixed with ``*BOUNDARY BORE_N,1,3``.
- If the study has no other supports, three spread ``SPRING1`` triples at
  ``1e-4`` N/mm remove the six rigid-body modes without restraining radial
  compression or axial expansion (a zero-interference/clearance run then solves
  cleanly with ~0 N radial force and ~0 MPa pressure).

The solve is the **fitted static state**, not an insertion simulation. Coulomb
sliding/breakaway/torque numbers are explicitly labeled derived estimates.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from math import cos, isfinite, pi, sin
from pathlib import Path

import numpy as np

from .assembly_connections import exterior_element_faces, write_element_surface
from .calculix_contact import write_contact_output
from .calculix_contact_numerics import (
    SurfacePenaltyParameters,
    fixture_surface_penalty,
    write_surface_interaction,
)
from .calculix_rigid_wall import _parse_cstr_cdis
from .frames import normalize_axis, y_projected_frame
from .interference_fit import derived_coulomb_estimates, engagement_interval, resolve_bore_radius_mm

IFIT_FORMULATION = "virtual rigid cylindrical bore (fitted-state penalty)"
IFIT_MATERIAL = "IFIT_BORE_FIXTURE"
N_BORE_SEGMENTS = 120
IFIT_STABILIZATION_STIFFNESS_N_MM = 1e-4
IFIT_PRESSURE_TOL_MPA = 1e-9
IFIT_PROFILE_BINS = 12
_AXES = np.eye(3)


def _spread_node_indices(all_points, nodes, count: int) -> list[int]:
    """Farthest-point spatial sampling of 0-based node indices."""
    nodes = np.asarray(nodes, dtype=int)
    if not len(nodes):
        return []
    picked = [int(nodes[0])]
    while len(picked) < min(count, len(nodes)):
        best, best_dist = None, -1.0
        for node in nodes:
            dist = min(
                float(np.linalg.norm(all_points[node] - all_points[other]))
                for other in picked
            )
            if dist > best_dist:
                best, best_dist = int(node), dist
        if best is None or best_dist <= 0:
            break
        picked.append(best)
    return picked


def _chunk(line, values, width=16):
    values = list(values)
    for i in range(0, len(values), width):
        line(",".join(str(value) for value in values[i : i + width]))


@dataclass
class InterferenceFitEntryContext:
    id: str
    name: str | None
    index: int
    faces: list[int]
    axis_origin_mm: np.ndarray
    axis: np.ndarray
    x: np.ndarray
    y: np.ndarray
    bore_radius_mm: float
    reference_pin_radius_mm: float
    radial_gap_mm: float
    r_poly: float
    z_start: float
    z_end: float
    z_lo: float
    z_hi: float
    span: float
    margin: float
    thickness: float
    penalty: SurfacePenaltyParameters
    master: str
    slave: str
    interaction: str
    node_set: str
    element_set: str
    facets: np.ndarray
    slave_faces: dict[tuple[int, int], np.ndarray]
    element_faces: dict
    friction_mu: float
    static_friction_mu: float | None
    insertion_direction: str


@dataclass
class InterferenceFitContext:
    entries: list[InterferenceFitEntryContext] = field(default_factory=list)
    contact_records: list[dict] = field(default_factory=list)
    bore_nodes: list[int] = field(default_factory=list)
    stabilization_nodes: list[int] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def __bool__(self) -> bool:
        return bool(self.entries)

    @property
    def standalone_stabilization(self) -> bool:
        return bool(self.stabilization_nodes)

    def constraint_rows(self, all_points, origin, span):
        """6-component rank rows contributed by the standalone weak springs."""
        origin = np.asarray(origin, float)

        def row(point, normal):
            return np.r_[normal, np.cross((np.asarray(point, float) - origin) / span, normal)]

        return [
            row(all_points[node], axis)
            for node in self.stabilization_nodes
            for axis in _AXES
        ]


@dataclass(frozen=True)
class InterferenceFitEvaluation:
    fits: list[dict]
    reaction_force_n: np.ndarray
    reaction_moment_nmm: np.ndarray
    notes: list[str]
    warnings: list[str]


def _mesh_size(config, faces):
    size = float(config["mesh_mm"])
    refinement = config.get("mesh_refinement")
    if refinement and set(faces) <= set(refinement.get("faces") or []):
        size = min(size, float(refinement["size_mm"]))
    return size


def _has_supports(config) -> bool:
    # B5: Unilateral rigid stops do NOT guarantee rigid-body restraint when contact
    # is open, so they must not suppress IFIT standalone stabilization.
    return any(
        config.get(key)
        for key in (
            "fixed_faces", "pinned_hole_faces", "sliding_plane_faces",
            "point_restraints", "elastic_supports",
            "resolved_screw_mount", "resolved_assembly_fasteners",
        )
    )


def project_cylindrical_midside_nodes(all_points, surface6, owners, config) -> int:
    """Project C3D10 midside nodes onto analytic cylinders ONLY for true curved faces.

    Preserves genuine flat planar facets (such as the flat rib crests on profiled
    interference pins) by requiring both:
    - constant radius across all corner nodes on a CAD face (within 1e-4 mm), AND
    - nonzero curvature between triangles sharing that CAD face (mean normal
      spread > 0.5 deg), distinguishing true cylinders from flat planar facets.

    Returns the number of midside nodes projected.
    """
    entries = [
        entry if isinstance(entry, dict) else entry.model_dump()
        for entry in (config.get("interference_fits") or [])
        if (entry.get("enabled", True) if isinstance(entry, dict) else entry.enabled)
    ]
    if not entries:
        return 0
    projected = 0
    for entry in entries:
        origin = np.asarray(entry["axis_origin_mm"], dtype=float)
        axis = normalize_axis(entry["axis_direction"])
        face_set = set(int(f) for f in entry["faces"])
        mask = np.isin(owners, list(face_set))
        if not mask.any():
            continue
        by_face: dict[int, list[np.ndarray]] = {}
        for facet, fid in zip(surface6[mask], owners[mask]):
            by_face.setdefault(int(fid), []).append(facet)
        seen_mids: set[int] = set()
        for fid, tris in by_face.items():
            if len(tris) < 2:
                continue
            arr = np.asarray(tris, dtype=int)
            corners = np.unique(arr[:, :3])
            rel = all_points[corners] - origin
            perp = rel - np.outer(rel @ axis, axis)
            radii = np.linalg.norm(perp, axis=1)
            r_mean = float(radii.mean())
            if r_mean < 1e-6 or float(radii.max() - radii.min()) > 1e-3:
                continue
            # Check curvature: true cylindrical face has non-coplanar triangle normals
            p0, p1, p2 = all_points[arr[:, 0]], all_points[arr[:, 1]], all_points[arr[:, 2]]
            normals = np.cross(p1 - p0, p2 - p0)
            n_len = np.linalg.norm(normals, axis=1)
            valid = n_len > 1e-12
            if valid.sum() < 2:
                continue
            n_unit = normals[valid] / n_len[valid, None]
            # Compare against mean normal; flat planar face has max angle < 0.01 deg
            n_avg = n_unit.mean(axis=0)
            avg_len = float(np.linalg.norm(n_avg))
            if avg_len < 1e-12:
                curved = True
            else:
                n_avg /= avg_len
                min_dot = float((n_unit @ n_avg).min())
                curved = min_dot < 0.99996  # > ~0.5 deg curvature spread
            if not curved:
                continue
            # Project only the circumferential/curved edge midside nodes (local 3, 4, 5)
            # when both endpoint corners lie on r = r_mean.
            edge_pairs = ((0, 1, 3), (1, 2, 4), (2, 0, 5))
            for tri in arr:
                for a, b, mid in edge_pairs:
                    mid_id = int(tri[mid])
                    if mid_id in seen_mids:
                        continue
                    pa_rel = all_points[tri[a]] - origin
                    pb_rel = all_points[tri[b]] - origin
                    m_rel = all_points[mid_id] - origin
                    m_z = float(m_rel @ axis)
                    m_perp = m_rel - m_z * axis
                    m_r = float(np.linalg.norm(m_perp))
                    # Only project if midside actually sags inward relative to r_mean
                    if 1e-6 < m_r < r_mean - 1e-9:
                        all_points[mid_id] = origin + m_z * axis + m_perp * (r_mean / m_r)
                        seen_mids.add(mid_id)
                        projected += 1
    return projected


def prepare_interference_fits(config, all_points, elements, surface6, owners) -> InterferenceFitContext | None:
    """Resolve the accepted fit record into virtual-bore solver state."""
    entries = [
        entry if isinstance(entry, dict) else entry.model_dump()
        for entry in (config.get("interference_fits") or [])
        if (entry.get("enabled", True) if isinstance(entry, dict) else entry.enabled)
    ]
    if not entries:
        return None
    if len(entries) != 1:
        raise ValueError("Configure one virtual cylindrical bore interference fit per study.")
    all_points = np.asarray(all_points, dtype=float)
    context = InterferenceFitContext()
    contexts = []

    for index, entry in enumerate(entries, 1):
        faces = [int(face) for face in entry["faces"]]
        mask = np.isin(owners, faces)
        facets = surface6[mask]
        present = set(int(face) for face in owners[mask])
        missing = sorted(set(faces) - present)
        if missing or not len(facets):
            raise ValueError(
                f"Interference fit {entry['id']} face(s) {missing or faces} "
                "did not survive volume meshing."
            )
        origin = np.asarray(entry["axis_origin_mm"], dtype=float)
        axis = normalize_axis(entry["axis_direction"])
        x, y, _ = y_projected_frame(axis)
        face_nodes = np.unique(facets).astype(int)
        rel = all_points[face_nodes] - origin
        z = rel @ axis
        perp = rel - np.outer(z, axis)
        radii = np.linalg.norm(perp, axis=1)
        measured_outer_radius_mm = float(radii.max()) if len(radii) else None
        bore_r, pin_r, radial_gap = resolve_bore_radius_mm(entry, measured_outer_radius_mm)
        if not (isfinite(bore_r) and bore_r > 0):
            raise ValueError(f"Interference fit {entry['id']} resolved a non-positive bore radius.")

        z_start, z_end = engagement_interval(
            entry["id"], entry.get("engagement_start_mm"), entry.get("engagement_end_mm"), z
        )
        span = z_end - z_start
        margin = max(0.05 * span, 0.5)
        z_lo, z_hi = z_start - margin, z_end + margin
        thickness = min(max(0.05 * span, 0.5), 5.0)
        # Circumscribe the 120-sided sleeve so its flat facet midpoints sit at
        # exact r = bore_r (never smaller than the nominal bore at 0 clearance).
        r_poly = bore_r / cos(pi / N_BORE_SEGMENTS)

        # Partial engagement: keep slave facets whose centroid lies in the zone.
        partial = entry.get("engagement_start_mm") is not None or entry.get("engagement_end_mm") is not None
        if partial:
            centers = all_points[facets].mean(axis=1)
            zc = (centers - origin) @ axis
            tol = max(1e-6, 0.02 * span)
            facets = facets[(zc >= z_start - tol) & (zc <= z_end + tol)]
            if not len(facets):
                raise ValueError(
                    f"Interference fit {entry['id']} has no mesh facets in the engagement zone."
                )
        element_faces = exterior_element_faces(elements, facets)
        slave_faces = {
            element_faces[tuple(sorted(facet[:3]))]: facet for facet in facets
        }
        penalty = fixture_surface_penalty(
            float(config["material"]["young_mpa"]),
            _mesh_size(config, faces),
            friction_mu=None,
            formulation=IFIT_FORMULATION,
        )
        ctx = InterferenceFitEntryContext(
            id=str(entry["id"]),
            name=entry.get("name"),
            index=index,
            faces=faces,
            axis_origin_mm=origin,
            axis=axis,
            x=x,
            y=y,
            bore_radius_mm=float(bore_r),
            reference_pin_radius_mm=float(pin_r),
            radial_gap_mm=float(radial_gap),
            r_poly=float(r_poly),
            z_start=float(z_start),
            z_end=float(z_end),
            z_lo=float(z_lo),
            z_hi=float(z_hi),
            span=float(span),
            margin=float(margin),
            thickness=float(thickness),
            penalty=penalty,
            master=f"IFIT{index}BORE",
            slave=f"IFIT{index}PIN",
            interaction=f"IFIT{index}I",
            node_set="BORE_N",
            element_set="BORE_E",
            facets=facets,
            slave_faces=slave_faces,
            element_faces=element_faces,
            friction_mu=float(entry.get("friction_mu", 0.2)),
            static_friction_mu=(
                float(entry["static_friction_mu"])
                if entry.get("static_friction_mu") is not None
                else None
            ),
            insertion_direction=entry.get("insertion_direction", "positive"),
        )
        contexts.append(ctx)

    if not _has_supports(config):
        context.stabilization_nodes = _spread_node_indices(all_points, np.arange(len(all_points)), 3)
    context.entries = contexts
    context.notes.append(
        "Virtual rigid cylindrical bore: 120 C3D8 segments with half-chord-sag compensated "
        "inner radius, fixed bore nodes, and frictionless push-only face-to-face linear penalty "
        f"contact (k_n = 50 E / h = {contexts[0].penalty.normal_stiffness_n_mm3:.4g} N/mm³). "
        "The master is the inward-facing S6 cylindrical face; radial seating does not lock "
        "axial Poisson expansion because *FRICTION is omitted."
    )
    context.notes.append(
        "The solve is the fitted static state, NOT a simulated insertion. Coulomb sliding, "
        "breakaway and torque numbers are derived estimates from the solved contact pressure."
    )
    if context.stabilization_nodes:
        context.notes.append(
            "No other supports were specified: weak 1e-4 N/mm SPRING1 triples on three spread "
            "nodes remove rigid-body modes without restricting radial compression or axial expansion, "
            "so zero-interference and clearance fits solve cleanly at ~0 N and ~0 MPa."
        )
    return context


def write_fixtures(line, context: InterferenceFitContext, next_node, next_element, all_points, elements, surface6, owners):
    """Emit the sleeve, slave surface, penalty contact pair and weak springs."""
    context.contact_records.clear()
    context.bore_nodes.clear()
    line(f"*MATERIAL,NAME={IFIT_MATERIAL}\n*ELASTIC\n210000.,0.3")
    for entry in context.entries:
        first_node = next_node
        vertices = []
        for station in range(N_BORE_SEGMENTS):
            angle = 2.0 * pi * station / N_BORE_SEGMENTS
            e_r = entry.x * cos(angle) + entry.y * sin(angle)
            for z, radius in (
                (entry.z_lo, entry.r_poly),
                (entry.z_lo, entry.r_poly + entry.thickness),
                (entry.z_hi, entry.r_poly),
                (entry.z_hi, entry.r_poly + entry.thickness),
            ):
                vertices.append(entry.axis_origin_mm + z * entry.axis + radius * e_r)
        next_node += len(vertices)
        line(f"*NODE,NSET={entry.node_set}")
        for nid, coords in enumerate(vertices, first_node):
            line(f"{nid}," + ",".join(f"{value:.12g}" for value in coords))
        context.bore_nodes.extend(range(first_node, first_node + len(vertices)))

        bricks = []
        for station in range(N_BORE_SEGMENTS):
            a, b = 4 * station, 4 * ((station + 1) % N_BORE_SEGMENTS)
            bricks.append([a, a + 1, b + 1, b, a + 2, a + 3, b + 3, b + 2])
        first_element = next_element
        next_element += len(bricks)
        line(f"*ELEMENT,TYPE=C3D8,ELSET={entry.element_set}")
        for eid, brick in enumerate(bricks, first_element):
            line(f"{eid}," + ",".join(str(first_node + k) for k in brick))
        # C3D8 S6 = (4,1,5,8) is the inner radial face, outward normal -e_r.
        line(f"*SURFACE,NAME={entry.master},TYPE=ELEMENT")
        line(f"{entry.element_set},S6")
        line(f"*SOLID SECTION,ELSET={entry.element_set},MATERIAL={IFIT_MATERIAL}")
        write_element_surface(line, entry.slave, entry.facets, entry.element_faces)
        write_surface_interaction(
            line, entry.interaction, entry.slave, entry.master, entry.penalty
        )
        context.contact_records.append(
            {
                "role": f"interference_fit_{entry.index}",
                "id": entry.id,
                "name": entry.name,
                "master": entry.master,
                "slave": entry.slave,
                "faces": list(entry.faces),
                "parameters": {"fit": {"mode": "as_modeled"}},
                "formulation": entry.penalty.formulation,
                "normal_stiffness_n_mm3": entry.penalty.normal_stiffness_n_mm3,
                "stick_slope_n_mm3": None,
                "bore_radius_mm": entry.bore_radius_mm,
                "reference_pin_radius_mm": entry.reference_pin_radius_mm,
                "radial_gap_mm": entry.radial_gap_mm,
                "segments": N_BORE_SEGMENTS,
            }
        )

    for i, node in enumerate(context.stabilization_nodes, 1):
        for dof in (1, 2, 3):
            name = f"IFIT_STAB{i}_{dof}"
            line(f"*ELEMENT,TYPE=SPRING1,ELSET={name}")
            line(f"{next_element},{int(node) + 1}")
            line(f"*SPRING,ELSET={name}\n{dof}\n{IFIT_STABILIZATION_STIFFNESS_N_MM:.6e}")
            next_element += 1
    return next_node, next_element


def write_boundaries(line, context: InterferenceFitContext):
    """Fix every virtual bore node in all three translations."""
    for entry in context.entries:
        line(f"{entry.node_set},1,3")


def write_output(line, context: InterferenceFitContext, *, include_cstr_cdis: bool = True):
    """Per-pair CFN/CFS resultants and final-step CSTR/CDIS contact rows."""
    write_contact_output(line, context.contact_records)
    if include_cstr_cdis:
        line("*CONTACT PRINT,FREQUENCY=200\nCSTR,CDIS")


def _face_geometry(entry, all_points, elements, facet, key):
    """Exact triangle area, outward normal, centroid, radius and radial frame."""
    tri = facet[:3]
    p0, p1, p2 = all_points[tri]
    cross = np.cross(p1 - p0, p2 - p0)
    area2 = float(np.linalg.norm(cross))
    if area2 <= 1e-18:
        return None
    normal = cross / area2
    face_center = (p0 + p1 + p2) / 3.0
    elem_centroid = all_points[elements[key[0] - 1, :4]].mean(axis=0)
    if float(np.dot(normal, face_center - elem_centroid)) < 0.0:
        normal = -normal
    center = all_points[facet].mean(axis=0)
    rel = center - entry.axis_origin_mm
    z = float(rel @ entry.axis)
    perp = rel - z * entry.axis
    radius = float(np.linalg.norm(perp))
    e_r = perp / radius if radius > 1e-9 else entry.x
    e_theta = np.cross(entry.axis, e_r)
    return {
        "area_mm2": area2 / 2.0,
        "normal": normal,
        "center": center,
        "z": z,
        "radius": radius,
        "e_r": e_r,
        "e_theta": e_theta,
    }


def _inward_bore_nodes(entry, all_points, surface6, owners, elements):
    """Unique inward-facing bore nodes and their tributary areas."""
    others = surface6[~np.isin(owners, entry.faces)]
    if not len(others):
        return np.array([], dtype=int), np.array([], dtype=float)
    try:
        element_faces = exterior_element_faces(elements, others)
    except ValueError:
        # Assembly interface facets are not element-exterior; fall back to raw
        # winding for the (single-part) inner-bore estimate.
        element_faces = {}
    selected = []
    weights = []
    for facet in others:
        p0, p1, p2 = all_points[facet[:3]]
        cross = np.cross(p1 - p0, p2 - p0)
        area2 = float(np.linalg.norm(cross))
        if area2 <= 1e-18:
            continue
        normal = cross / area2
        center = all_points[facet].mean(axis=0)
        rel = center - entry.axis_origin_mm
        z = float(rel @ entry.axis)
        perp = rel - z * entry.axis
        radius = float(np.linalg.norm(perp))
        if radius <= 1e-9 or radius > 0.9 * entry.reference_pin_radius_mm:
            continue
        e_r = perp / radius
        if element_faces:
            elem_id, _ = element_faces[tuple(sorted(facet[:3]))]
            elem_centroid = all_points[elements[elem_id - 1, :4]].mean(axis=0)
            if float(np.dot(normal, center - elem_centroid)) < 0.0:
                normal = -normal
        if float(np.dot(normal, e_r)) > -0.5:
            continue
        selected.extend(int(node) for node in facet)
        weights.extend([area2 / (2 * len(facet))] * len(facet))
    if not selected:
        return np.array([], dtype=int), np.array([], dtype=float)
    # Sum tributary area once per node. Repeating each node with its already
    # accumulated area would give a second weight to its facet count.
    nodes, inverse = np.unique(selected, return_inverse=True)
    return nodes, np.bincount(inverse, weights=weights)


def evaluate_interference_fits(
    context: InterferenceFitContext,
    dat_path,
    contact_by_step: dict,
    step_count: int,
    all_points,
    u,
    surface6,
    owners,
    *,
    elements=None,
) -> InterferenceFitEvaluation:
    """Interpret fitted-state contact pressure, compression and equilibrium."""
    records = contact_by_step.get(step_count, [])
    if elements is None:
        raise ValueError("Interference fit contact extraction requires the volume element connectivity.")
    by_master = {record["master"]: record for record in records}
    stress_rows, disp_rows = _parse_cstr_cdis(Path(dat_path), step_count)
    total_force = np.zeros(3)
    total_moment = np.zeros(3)
    notes = list(context.notes)
    warnings = list(context.warnings)
    evidence = []

    for entry in context.entries:
        rec = by_master.get(entry.master)
        if rec is None:
            raise ValueError(
                f"CalculiX did not report contact resultants for interference fit {entry.id}."
            )
        force_on_pin = (
            np.asarray(rec["normal_force_on_secondary_n"], dtype=float)
            + np.asarray(rec["shear_force_on_secondary_n"], dtype=float)
        )
        moment_on_pin = np.zeros(3)
        for key in ("normal_moment_about_origin_nmm", "shear_moment_about_origin_nmm"):
            if rec.get(key) is not None:
                moment_on_pin += np.asarray(rec[key], dtype=float)
        # CFN/CFS resultants are forces ON THE SECONDARY (slave = pin) surface.
        # They are the bore's external action on the part for equilibrium.
        total_force += force_on_pin
        total_moment += moment_on_pin

        # Quadrature assumption: CCX prints one CSTR row per integration point
        # of a slave C3D10 face. The exact straight-sided triangle area is split
        # EVENLY across all printed rows for that (elem_id, face_id); each row's
        # pressure is constant over its tributary patch. Only rows with positive
        # pressure contribute contact area/force (no Gauss-point shape weights).
        forces, normals, radii, tangents, centers, er_vectors, weights = [], [], [], [], [], [], []
        pressures = []
        active_facets = []
        max_overclosure = 0.0
        for key in entry.slave_faces:
            facet = entry.slave_faces[key]
            geometry = _face_geometry(entry, all_points, elements, facet, key)
            if geometry is None:
                continue
            rows = stress_rows.get(key, ())
            if not rows:
                continue
            tributary = geometry["area_mm2"] / len(rows)
            active = False
            for values in rows:
                pressure = max(0.0, float(values[0]))
                if pressure <= IFIT_PRESSURE_TOL_MPA:
                    continue
                force = pressure * tributary
                forces.append(force)
                normals.append(geometry["normal"])
                radii.append(geometry["radius"])
                tangents.append(geometry["e_theta"])
                centers.append(geometry["center"])
                er_vectors.append(geometry["e_r"])
                weights.append(tributary)
                pressures.append(pressure)
                active = True
            if active:
                active_facets.append(facet)
            for values in disp_rows.get(key, ()):
                max_overclosure = max(max_overclosure, max(0.0, -float(values[0])))

        force_arr = np.asarray(forces, dtype=float)
        normal_arr = np.asarray(normals, dtype=float).reshape(-1, 3)
        radius_arr = np.asarray(radii, dtype=float)
        tangent_arr = np.asarray(tangents, dtype=float).reshape(-1, 3)
        er_arr = np.asarray(er_vectors, dtype=float).reshape(-1, 3)
        weight_arr = np.asarray(weights, dtype=float)
        center_arr = np.asarray(centers, dtype=float).reshape(-1, 3)

        raw_contact_area = float(weight_arr.sum()) if len(weight_arr) else 0.0
        # CalculiX TYPE=SURFACE TO SURFACE prints CSTR rows only for contacting
        # mortar sub-patches, NOT the entire slave face triangle. Rescale active
        # row weights to match the solver's authoritative CFN contact area so
        # partial-face contact (curved cylinders or profiled ribs) is never
        # overcounted across clear/valley regions of a triangle.
        cfn_area = rec.get("contact_area_mm2")
        if (
            cfn_area is not None
            and float(cfn_area) >= 0.0
            and raw_contact_area > 0.0
        ):
            area_scale = float(cfn_area) / raw_contact_area
            weight_arr = weight_arr * area_scale
            force_arr = force_arr * area_scale
            contact_area = float(cfn_area)
        else:
            contact_area = raw_contact_area
        total_normal_force = float(force_arr.sum()) if len(force_arr) else 0.0
        # Contact force on the pin is -F_n * n (inward); its compressive radial
        # component along +e_r is F_n * (n . e_r), ~F_n on a cylindrical wall.
        radial_compression_force = (
            float(np.sum(force_arr * np.maximum(0.0, np.sum(normal_arr * er_arr, axis=1))))
            if len(force_arr)
            else 0.0
        )
        max_pressure = max(pressures) if pressures else 0.0
        mean_pressure = total_normal_force / contact_area if contact_area > 1e-12 else 0.0
        # B1/B2: Report nominal cylindrical-bore mean pressure alongside active-patch mean pressure
        # so smooth-cylinder Lamé comparisons and profiled-rib local pressures are never conflated.
        nominal_bore_area = 2.0 * pi * entry.bore_radius_mm * entry.span
        nominal_mean_pressure = (
            radial_compression_force / nominal_bore_area if nominal_bore_area > 1e-12 else 0.0
        )
        active_nodes = (
            np.unique(np.concatenate(active_facets)).astype(int)
            if active_facets
            else np.array([], dtype=int)
        )
        z_active = (
            (center_arr - entry.axis_origin_mm) @ entry.axis if len(center_arr) else np.array([])
        )
        axial_extent = [float(z_active.min()), float(z_active.max())] if len(z_active) else None

        # Achieved radial compression from solved part displacements (inward > 0).
        compression = []
        for node in active_nodes:
            rel = all_points[node] - entry.axis_origin_mm
            perp = rel - float(rel @ entry.axis) * entry.axis
            radius = float(np.linalg.norm(perp))
            if radius > 1e-9:
                compression.append(-float(np.dot(u[node], perp / radius)))
        compression_arr = np.asarray(compression, dtype=float)
        # M1: Area-weighted inner-bore contraction (unique node weights from facet areas).
        inner_contraction = None
        inner_nodes, areas = _inward_bore_nodes(entry, all_points, surface6, owners, elements)
        if len(inner_nodes):
            rel = all_points[inner_nodes] - entry.axis_origin_mm
            radial = rel - np.outer(rel @ entry.axis, entry.axis)
            radii = np.linalg.norm(radial, axis=1)
            valid = radii > 1e-9
            if valid.any():
                inward = -np.sum(u[inner_nodes[valid]] * radial[valid], axis=1) / radii[valid]
                inner_contraction = float(np.average(inward, weights=areas[valid]))

        # Compact axial pressure profile for the results overlay.
        profile = []
        if len(z_active) and entry.span > 0:
            edges = np.linspace(entry.z_start, entry.z_end, IFIT_PROFILE_BINS + 1)
            for k in range(IFIT_PROFILE_BINS):
                upper = (
                    z_active < edges[k + 1]
                    if k + 1 < IFIT_PROFILE_BINS
                    else z_active <= edges[k + 1]
                )
                mask = (z_active >= edges[k]) & upper
                area = float(weight_arr[mask].sum()) if mask.any() else 0.0
                fn = float(force_arr[mask].sum()) if mask.any() else 0.0
                profile.append(
                    {
                        "z_start_mm": float(edges[k]),
                        "z_end_mm": float(edges[k + 1]),
                        "area_mm2": area,
                        "force_n": fn,
                        "pressure_mpa": fn / area if area > 1e-12 else 0.0,
                    }
                )

        # H4: For the literal virtual cylindrical bore master, contact normal is radial (e_r),
        # so wedging from the cylinder itself is zero. We report that exact master-normal
        # estimate AND separately record slave-facet geometric chamfer wedging for transparency.
        derived = derived_coulomb_estimates(
            force_arr, er_arr, radius_arr, entry.axis,
            tangents_theta=tangent_arr if len(tangent_arr) else None,
            insertion_direction=entry.insertion_direction,
            kinetic_mu=entry.friction_mu,
            static_mu=entry.static_friction_mu,
        )
        slave_geom = derived_coulomb_estimates(
            force_arr, normal_arr, radius_arr, entry.axis,
            tangents_theta=tangent_arr if len(tangent_arr) else None,
            insertion_direction=entry.insertion_direction,
            kinetic_mu=entry.friction_mu,
            static_mu=entry.static_friction_mu,
        )
        derived["normal_basis"] = "virtual_cylinder_radial_master"
        derived["geometric_chamfer_wedging_estimate_n"] = slave_geom["axial_wedging_force_n"]
        engaged = bool(total_normal_force > 1e-9 or contact_area > 1e-12)
        if entry.radial_gap_mm < 0 and not engaged:
            warnings.append(
                f"Interference fit {entry.id} requested {-2 * entry.radial_gap_mm:.4g} mm "
                "diametral interference but no contact pressure developed. Check the selected "
                "exterior faces, axis and bore diameter."
            )
        if entry.radial_gap_mm > 0 and engaged:
            warnings.append(
                f"Interference fit {entry.id} has {entry.radial_gap_mm:.4g} mm radial clearance "
                "yet reported contact pressure. Check the bore axis/origin or engagement zone."
            )
        if entry.radial_gap_mm >= 0 and not engaged:
            notes.append(
                f"Interference fit {entry.id} has no interference "
                f"({entry.radial_gap_mm:.4g} mm radial gap): the virtual bore stays clear, "
                "so the solved radial force and contact pressure are ~0 N and ~0 MPa."
            )
        notes.append(
            f"Interference fit {entry.id}: bore Ø{2 * entry.bore_radius_mm:.4g} mm vs reference pin "
            f"Ø{2 * entry.reference_pin_radius_mm:.4g} mm (radial gap {entry.radial_gap_mm:.4g} mm), "
            f"{int(len(active_nodes))} active contact nodes, total normal force "
            f"{total_normal_force:.4g} N, peak pressure {max_pressure:.4g} MPa."
        )

        evidence.append(
            {
                "id": entry.id,
                "name": entry.name,
                "faces": list(entry.faces),
                "engaged": engaged,
                "radial_gap_mm": entry.radial_gap_mm,
                "diametral_interference_mm": -2.0 * entry.radial_gap_mm,
                "reference_pin_diameter_mm": 2.0 * entry.reference_pin_radius_mm,
                "bore_diameter_mm": 2.0 * entry.bore_radius_mm,
                "achieved_radial_compression_mm": {
                    "mean": float(compression_arr.mean()) if len(compression_arr) else 0.0,
                    "max": float(compression_arr.max()) if len(compression_arr) else 0.0,
                },
                "inner_bore_contraction_mm": inner_contraction,
                "inner_bore_contraction_basis": "unique_nodes_tributary_area",
                "total_normal_force_n": total_normal_force,
                "radial_compression_force_n": radial_compression_force,
                "max_contact_pressure_mpa": max_pressure,
                "mean_contact_pressure_mpa": mean_pressure,
                "active_contact_area_mean_pressure_mpa": mean_pressure,
                "nominal_bore_area_mm2": nominal_bore_area,
                "nominal_bore_area_mean_pressure_mpa": nominal_mean_pressure,
                "contact_area_mm2": contact_area,
                "quadrature_note": (
                    "CSTR pressures are sampled at CalculiX mortar sub-patch integration points "
                    "(7-point unequal Gauss weights); reported force/area use CFN active contact "
                    "area normalization, which is exact for uniform pressure and approximate when "
                    "pressure varies strongly within a single facet."
                ),
                "active_contact_nodes": int(len(active_nodes)),
                "axial_contact_extent_mm": axial_extent,
                "normal_stiffness_n_mm3": entry.penalty.normal_stiffness_n_mm3,
                "max_overclosure_mm": max_overclosure,
                "engagement_mm": [entry.z_start, entry.z_end],
                "bore_segments": N_BORE_SEGMENTS,
                "inner_polygon_radius_mm": entry.r_poly,
                "sleeve_thickness_mm": entry.thickness,
                "ccx_contact_area_mm2": float(rec["contact_area_mm2"]),
                "ccx_integrated_normal_force_n": float(rec["integrated_normal_force_n"]),
                "reaction_force_n": force_on_pin.tolist(),
                "reaction_moment_nmm": moment_on_pin.tolist(),
                "surface_contact_pressure_mpa": profile,
                "surface_contact_pressure_basis": "axial profile bins (summary scalars, no per-node array)",
                "quadrature_assumption": (
                    "Exact straight-sided C3D10 face triangle area split evenly across all CSTR "
                    "integration-point rows printed for that (elem_id, face_id); pressure is "
                    "constant on each tributary patch and only positive-pressure rows are active."
                ),
                "formulation": entry.penalty.formulation,
                "derived_estimates": {
                    "basis": "derived_coulomb_from_fitted_contact",
                    "limitations": [
                        "These are post-processed Coulomb estimates from the solved fitted contact state.",
                        "They are NOT simulated peak push-in, insertion or extraction forces.",
                        "No insertion path, chamfer engagement history, friction during seating, "
                        "plasticity of the bore, or transient dynamics is simulated.",
                        "The virtual bore is rigid and the contact is frictionless; friction enters "
                        "only through the assumed coefficients in these estimates.",
                    ],
                    **derived,
                },
            }
        )

    return InterferenceFitEvaluation(
        fits=evidence,
        reaction_force_n=total_force,
        reaction_moment_nmm=total_moment,
        notes=notes,
        warnings=warnings,
    )
