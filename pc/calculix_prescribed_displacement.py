"""CalculiX adapter for general prescribed displacements.

Physical record
---------------
``pc.prescribed_displacement`` owns the schema, unit conversion, kinematics
(area-weighted outward normals, radial vectors, circumferential tangents) and
the nodal equation/conflict algebra. This module only translates the resolved
record into CalculiX cards and interprets the resulting evidence.

Deck conventions (N, mm, MPa; C3D10 part mesh, 1-based CCX node ids)
---------------------------------------------------------------------
- ``linear`` / ``coupling="local"``:
  * axis-aligned directions use one direct ``*BOUNDARY`` on that single DOF, so
    transverse Poisson contraction stays exactly free;
  * general directions use one scalar dummy node per constrained node and
    ``*EQUATION`` with the pivot DOF as the FIRST (dependent) term:
    ``n_x u_1 + n_y u_2 + n_z u_3 - u_dummy = 0`` and
    ``*BOUNDARY dummy,1,1,rhs``. The dummy's DOF 1 is an independent SPC, so
    CCX reports the MPC Lagrange multiplier in ``RF[dummy,1]`` (verified on
    CCX 2.23). The force applied to the part is ``lambda * unit_dir``.
- ``linear`` / ``coupling="rigid"``: ``*RIGID BODY`` with REF/ROT nodes and a
  ``*TRANSFORM,TYPE=R`` whose local x is ``direction``; only local REF DOF 1
  is prescribed (``delta``). The remaining five DOFs are free apart from
  ``1e-6`` SPRING1 stabilization against singular rigid-body modes.
- ``face_normal`` / ``radial`` / ``angular`` local: scalar dummy-node
  ``*EQUATION`` per constrained node, with local area-weighted normals,
  radial vectors or small-angle circumferential tangents as the row direction.
- ``angular`` / ``coupling="rigid"``: ``*RIGID BODY`` with REF at
  ``axis_origin_mm`` and ROT at the origin; ``*TRANSFORM,TYPE=R`` aligns local
  z with ``axis_direction``. Only local ROT DOF 3 (rotation, radians) is
  prescribed, so Poisson and axial warping are unconstrained.

Reaction recovery
-----------------
For every dummy-node equation ``(node, item_id, unit_dir, rhs, pivot, dummy)``:
  ``lambda = RF[dummy,1]``; applied force on the part = ``lambda * unit_dir``;
  generalized effort = ``lambda`` (N), or ``r * lambda`` (N mm) for local
  angular travel where ``rhs = r * theta_rad``. Forces and
  ``cross(coords[node], force)`` moments enter the global equilibrium balance,
  and ``sum(lambda)`` stays exact for curved normals and radial expansion even
  when the net Cartesian force vector is ~0.
Direct ``*BOUNDARY`` items read ``RF[node,dof]`` from the NALL block; rigid
items recover forces on the coupled surface nodes with REF/ROT as fallback.
"""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field
from math import degrees, isfinite, radians

import numpy as np

from .frames import normalize_axis, y_projected_frame
from .prescribed_displacement import (
    LARGE_ANGLE_SMALL_DEFORM_WARNING_DEG,
    axis_aligned_dof,
    compute_circumferential_vectors,
    compute_outward_node_normals,
    compute_radial_vectors,
    enabled_prescribed_displacements,
    resolve_nodal_equations_and_conflicts,
)

PD_MONITOR_NODE_LIMIT = 2500
PD_RIGID_SPRING_STIFFNESS = 1e-6  # N/mm on REF, N*mm/rad on ROT
PD_FORMULATION = "prescribed displacement (dummy-node MPC or rigid body)"
_AXES = np.eye(3)


@dataclass
class DummyEquation:
    """One scalar dummy-node MPC: ``unit_dir · u_node - u_dummy = 0``."""

    node: int  # 0-based part node
    item_id: str
    unit_dir: np.ndarray
    rhs: float  # mm (or mm of circumferential arc travel)
    pivot: int  # 0-based dependent DOF (first *EQUATION term)
    dummy_id: int = 0  # 1-based CCX node, assigned by write_fixtures
    coeff: float = 1.0  # 1 for force-like effort; r [mm] for local angular torque


@dataclass
class DirectBoundary:
    """Axis-aligned direct ``*BOUNDARY`` on one DOF of one part node."""

    node: int
    item_id: str
    dof: int  # 0-based
    sign: float
    value: float  # global DOF value = sign * rhs
    unit_dir: np.ndarray


@dataclass
class RigidBodyContext:
    """One ``*RIGID BODY`` used to carry a prescribed rigid motion."""

    item_id: str
    nset: str
    transform_set: str
    nodes: np.ndarray  # 0-based dependent part nodes
    ref_point: np.ndarray
    frame_x: np.ndarray
    frame_y: np.ndarray
    prescribed_dof: int  # 1-based local DOF
    prescribed_value: float
    sense: np.ndarray  # direction (linear) or axis (angular)
    mode: str
    ref_node: int = 0  # 1-based CCX nodes, assigned by write_fixtures
    rot_node: int = 0

    @property
    def prescribed_node(self) -> int:
        return self.rot_node if self.mode == "angular" else self.ref_node


@dataclass
class PrescribedItemContext:
    id: str
    name: str | None
    index: int
    mode: str
    coupling: str
    unit: str
    amount: float
    faces: list[int]
    nodes: np.ndarray  # 0-based
    monitor_set: str
    sense: np.ndarray | None
    dummy_equations: list[DummyEquation] = field(default_factory=list)
    direct_boundaries: list[DirectBoundary] = field(default_factory=list)
    rigid: RigidBodyContext | None = None
    angular_local: bool = False

    def monitor_nodes(self) -> list[int]:
        """1-based node ids whose U/RF history is requested (compact set)."""
        ids = {eq.dummy_id for eq in self.dummy_equations if eq.dummy_id}
        ids.update(db.node + 1 for db in self.direct_boundaries)
        if self.rigid is not None and self.rigid.ref_node:
            ids.add(self.rigid.ref_node)
            ids.add(self.rigid.rot_node)
        if len(self.nodes) <= PD_MONITOR_NODE_LIMIT:
            ids.update(int(node) + 1 for node in self.nodes)
        return sorted(ids)


@dataclass
class PrescribedDisplacementContext:
    items: list[PrescribedItemContext] = field(default_factory=list)
    reaction_nodes: np.ndarray = field(default_factory=lambda: np.array([], dtype=int))
    notes: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def __bool__(self) -> bool:
        return bool(self.items)

    def constraint_rows(self, all_points, origin, span):
        """6-component rank rows for the rigid-body-mode guard in calculix.py.

        Each row is ``[normal, cross((point - origin)/span, normal)]`` exactly
        like the local ``constraint_row`` helper in ``pc.calculix``. Rigid
        bodies contribute their weak-spring directions at spread nodes so the
        guard accepts the stabilized (but physically unrestrained) modes.
        """
        origin = np.asarray(origin, float)

        def row(point, normal):
            return np.r_[normal, np.cross((np.asarray(point, float) - origin) / span, normal)]

        rows = []
        for item in self.items:
            for eq in item.dummy_equations:
                rows.append(row(all_points[eq.node], eq.unit_dir))
            for db in item.direct_boundaries:
                rows.append(row(all_points[db.node], db.unit_dir))
            rigid = item.rigid
            if rigid is None:
                continue
            rows.append(row(rigid.ref_point, rigid.sense))
            spread = _spread_node_indices(rigid.nodes, 3)
            for node in spread:
                for axis in _AXES:
                    rows.append(row(all_points[node], axis))
        return rows


@dataclass(frozen=True)
class PrescribedDisplacementEvaluation:
    items: list[dict]
    reaction_force_n: np.ndarray
    reaction_moment_nmm: np.ndarray
    notes: list[str]
    warnings: list[str]


def _spread_node_indices(nodes, count: int) -> list[int]:
    """Farthest-point sampling of ``nodes`` (0-based) for stable rank rows."""
    nodes = np.asarray(nodes, dtype=int)
    if not len(nodes):
        return []
    picked = [int(nodes[0])]
    while len(picked) < min(count, len(nodes)):
        best, best_dist = None, -1.0
        for node in nodes:
            dist = min(float(np.linalg.norm(node - other)) for other in picked)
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


def _entry_facets(item, surface6, owners):
    faces = [int(face) for face in item["faces"]]
    mask = np.isin(owners, faces)
    facets = surface6[mask]
    present = set(int(face) for face in owners[mask])
    missing = sorted(set(faces) - present)
    if missing or not len(facets):
        raise ValueError(
            f"Prescribed displacement {item['id']} contact/face(s) "
            f"{missing or faces} did not survive volume meshing."
        )
    return facets, np.unique(facets).astype(int)


def _rigid_conflicts(rigid_nodes, fixed, point, registry, item_id):
    label = f"Prescribed displacement {item_id}"
    shared = rigid_nodes & fixed
    if shared:
        raise ValueError(
            f"{label} uses *RIGID BODY on node(s) {sorted(shared)[:8]} that are already fixed. "
            "Two constraints on one node are invalid in CalculiX; separate the regions."
        )
    shared = rigid_nodes & set(point)
    if shared:
        raise ValueError(
            f"{label} uses *RIGID BODY on node(s) {sorted(shared)[:8]} that carry point restraints."
        )
    for other_id, other_nodes in registry.items():
        shared = rigid_nodes & other_nodes
        if shared:
            raise ValueError(
                f"Two *RIGID BODY definitions ({other_id} and {item_id}) share node(s) "
                f"{[node + 1 for node in sorted(shared)[:8]]}; a node may only belong to one "
                "rigid body in CalculiX. Split the prescribed displacement face selections."
            )
    registry[item_id] = rigid_nodes


def prepare_prescribed_displacements(
    config, all_points, elements, surface6, owners, fixed_nodes, point_constraints,
    *, pinned_hole_nodes=None, sliding_nodes=None,
) -> PrescribedDisplacementContext | None:
    """Resolve the enabled prescribed displacements into solver state.

    ``resolve_nodal_equations_and_conflicts`` runs HERE, before any deck card is
    written, so contradictory or redundant nodal constraints raise before CCX
    is invoked.
    """
    items = enabled_prescribed_displacements(config.get("prescribed_displacements"))
    if not items:
        return None
    all_points = np.asarray(all_points, dtype=float)
    fixed = {int(node) for node in np.asarray(fixed_nodes, dtype=int).ravel()}
    point = {
        int(node): {int(dof) for dof in dofs}
        for node, dofs in (point_constraints or {}).items()
    }
    large_deflection = bool(config.get("large_deflection", False))
    # Nodes of other MPC/rigid-body features in the same deck.
    if pinned_hole_nodes is None:
        pinned_hole_nodes = set(np.unique(surface6[np.isin(owners, config.get("pinned_hole_faces") or [])]).tolist()) if len(surface6) else set()
    else:
        pinned_hole_nodes = {int(n) for n in pinned_hole_nodes}
    if sliding_nodes is None:
        sliding_nodes = set(np.unique(surface6[np.isin(owners, config.get("sliding_plane_faces") or [])]).tolist()) if len(surface6) else set()
    else:
        sliding_nodes = {int(n) for n in sliding_nodes}

    node_equations: dict[int, list[tuple[str, np.ndarray, float]]] = defaultdict(list)
    metadata: dict[tuple[int, str], dict] = {}
    by_id: dict[str, PrescribedItemContext] = {}
    contexts: list[PrescribedItemContext] = []
    other_rigid: dict[str, set[int]] = {}
    notes, warnings = [], []

    for index, item in enumerate(items, 1):
        item_id = str(item["id"])
        mode = item["mode"]
        coupling = item.get("coupling") or ("rigid" if mode == "angular" else "local")
        amount = float(item["amount"])
        if not isfinite(amount):
            raise ValueError(f"Prescribed displacement {item_id} amount must be finite.")
        if mode == "angular" and abs(amount) > LARGE_ANGLE_SMALL_DEFORM_WARNING_DEG and not large_deflection:
            warnings.append(
                f"Angular prescribed displacement {item_id} requests {amount:g} deg with "
                "small deformation enabled. Enable large deflection for accurate finite-rotation geometry."
            )
        if mode in ("face_normal", "radial") and large_deflection:
            raise ValueError(
                f"Prescribed displacement {item_id} ({mode}) uses reference-configuration directions "
                "which do not rotate under large deflection. Turn off large deflection."
            )
        if mode == "angular" and coupling == "local" and large_deflection:
            raise ValueError(
                f"Angular prescribed displacement {item_id} uses local small-angle coupling, "
                "which is incompatible with large deflection. Switch coupling to 'rigid'."
            )
        facets, nodes = _entry_facets(item, surface6, owners)
        # B4: Reject ALL PD node overlap (local OR rigid) with pinned-hole or sliding-plane
        # MPC nodes so CCX never silently skips a pinned *RIGID BODY or duplicates a dependent DOF.
        pd_node_set = set(int(node) for node in nodes)
        mpc_overlap = pd_node_set & (pinned_hole_nodes | sliding_nodes)
        if mpc_overlap:
            raise ValueError(
                f"Prescribed displacement {item_id} overlaps pinned-hole or sliding-plane "
                "restraints on shared node(s); choose separate face regions."
            )
        unit = "N·mm" if mode == "angular" else "N"
        ctx = PrescribedItemContext(
            id=item_id,
            name=item.get("name"),
            index=index,
            mode=mode,
            coupling=coupling,
            unit=unit,
            amount=amount,
            faces=[int(face) for face in item["faces"]],
            nodes=nodes,
            monitor_set=f"PD_MON{index}",
            sense=None,
        )
        by_id[item_id] = ctx
        contexts.append(ctx)

        if mode in ("linear", "angular") and coupling == "rigid":
            rigid_nodes = set(int(node) for node in nodes)
            overlap = rigid_nodes & (pinned_hole_nodes | sliding_nodes)
            if overlap:
                raise ValueError(
                    f"Prescribed displacement {item_id} rigid-body nodes overlap pinned-hole or "
                    "sliding-plane restraints; choose separate face regions."
                )
            _rigid_conflicts(rigid_nodes, fixed, point, other_rigid, item_id)
            if mode == "linear":
                direction = normalize_axis(item["direction"])
                _, py, _ = y_projected_frame(direction)
                # local x = direction, local y = py, local z = direction x py
                frame_x, frame_y = direction, py
                ref_point = all_points[nodes].mean(axis=0)
                sense = direction
                prescribed_dof, prescribed_value = 1, amount
            else:
                axis = normalize_axis(item["axis_direction"])
                frame_x, frame_y, _ = y_projected_frame(axis)
                ref_point = np.asarray(item["axis_origin_mm"], dtype=float)
                sense = axis
                prescribed_dof, prescribed_value = 3, radians(amount)
            ctx.sense = sense
            ctx.rigid = RigidBodyContext(
                item_id=item_id,
                nset=f"PD{index}BODY",
                transform_set=f"PD{index}RIG",
                nodes=nodes,
                ref_point=ref_point,
                frame_x=frame_x,
                frame_y=frame_y,
                prescribed_dof=prescribed_dof,
                prescribed_value=prescribed_value,
                sense=sense,
                mode=mode,
            )
            continue

        # Local coupling: one scalar equation (or direct boundary) per node.
        if mode == "linear":
            direction = normalize_axis(item["direction"])
            aligned = axis_aligned_dof(direction)
            if aligned is not None:
                dof, sign = aligned
                unit_dir = _AXES[dof] * sign
                per_node = {
                    int(node): (unit_dir, amount, 1.0, "direct", dof, sign)
                    for node in nodes
                }
            else:
                per_node = {
                    int(node): (direction, amount, 1.0, "dummy", 0, 1.0)
                    for node in nodes
                }
            ctx.sense = direction
        elif mode == "face_normal":
            normals = compute_outward_node_normals(
                all_points, elements, surface6, owners, item["faces"]
            )
            per_node = {
                int(node): (normal, amount, 1.0, "dummy", 0, 1.0)
                for node, normal in normals.items()
            }
        elif mode == "radial":
            vectors = compute_radial_vectors(
                all_points, nodes, item["axis_origin_mm"], item["axis_direction"],
                item_id=item_id,
            )
            per_node = {
                int(node): (vector, amount, 1.0, "dummy", 0, 1.0)
                for node, vector in vectors.items()
            }
            ctx.sense = normalize_axis(item["axis_direction"])
        elif mode == "angular":
            tangents, radii = compute_circumferential_vectors(
                all_points, nodes, item["axis_origin_mm"], item["axis_direction"],
                item_id=item_id,
            )
            per_node = {
                int(node): (
                    tangents[node],
                    float(radii[node]) * radians(amount),
                    float(radii[node]),  # torque coefficient [mm]
                    "dummy",
                    0,
                    1.0,
                )
                for node in tangents
            }
            ctx.sense = normalize_axis(item["axis_direction"])
            ctx.angular_local = True
        else:
            raise ValueError(f"Unsupported prescribed displacement mode: {mode!r}")

        if not per_node:
            raise ValueError(
                f"Prescribed displacement {item_id} has no usable mesh nodes on its faces."
            )
        for node, (unit_dir, rhs, coeff, kind, dof, sign) in per_node.items():
            unit_dir = np.asarray(unit_dir, dtype=float)
            unit_dir = unit_dir / max(float(np.linalg.norm(unit_dir)), 1e-18)
            node_equations[node].append((item_id, unit_dir, float(rhs)))
            metadata[(node, item_id)] = {
                "unit_dir": unit_dir,
                "coeff": float(coeff),
                "kind": kind,
                "dof": int(dof),
                "sign": float(sign),
            }

    ordered, resolve_warnings = resolve_nodal_equations_and_conflicts(
        fixed, point, dict(node_equations)
    )
    warnings.extend(resolve_warnings)
    equation_nodes = {entry[0] for entry in ordered}
    for item_id, rigid_nodes in other_rigid.items():
        shared = rigid_nodes & equation_nodes
        if shared:
            raise ValueError(
                f"Prescribed displacement {item_id} rigid-body node(s) "
                f"{[node + 1 for node in sorted(shared)[:8]]} also carry scalar *EQUATION or "
                "*BOUNDARY constraints; a rigid-body dependent node cannot be an MPC dependent node."
            )

    reaction_nodes = set()
    for node, item_id, unit_dir, rhs, pivot in ordered:
        meta = metadata[(node, item_id)]
        ctx = by_id[item_id]
        unit_dir = np.asarray(unit_dir, dtype=float)
        if meta["kind"] == "direct":
            if pivot != meta["dof"]:
                raise ValueError(
                    f"Prescribed displacement {item_id} axis-aligned boundary on node {node + 1} "
                    f"conflicts with another equation using DOF {pivot + 1}. Choose separate regions."
                )
            ctx.direct_boundaries.append(
                DirectBoundary(
                    node=node,
                    item_id=item_id,
                    dof=pivot,
                    sign=meta["sign"],
                    value=meta["sign"] * float(rhs),
                    unit_dir=unit_dir,
                )
            )
            reaction_nodes.add(node)
        else:
            ctx.dummy_equations.append(
                DummyEquation(
                    node=node,
                    item_id=item_id,
                    unit_dir=unit_dir,
                    rhs=float(rhs),
                    pivot=int(pivot),
                    coeff=meta["coeff"],
                )
            )

    notes.append(
        "Prescribed displacements use either a single-DOF *BOUNDARY (axis-aligned local linear), "
        "scalar dummy-node *EQUATION MPCs (general local directions, face normals, radial and "
        "small-angle circumferential travel), or *RIGID BODY REF/ROT nodes (rigid coupling). "
        "Only the requested sense is restrained for local coupling; transverse Poisson contraction remains free."
        " Rigid face coupling suppresses relative deformation (including warping) within the selected face while"
        " leaving the five unprescribed global rigid-body DOFs free."
    )
    notes.append(PD_FORMULATION + ": CCX reports the MPC Lagrange multiplier on the dummy node's RF, which gives the exact applied force and generalized effort (including curved normals and radial expansion).")
    if any(item.rigid is not None for item in contexts):
        notes.append(
            "Rigid prescribed displacements leave the other five rigid-body DOFs free apart from "
            f"{PD_RIGID_SPRING_STIFFNESS:g} SPRING1 stabilization, so they do not add unintended restraint."
        )
    if any(item.mode == "angular" and item.coupling == "rigid" for item in contexts):
        notes.append(
            "Angular rigid coupling prescribes only the local ROT DOF 3 (rotation about the axis in radians) "
            "with a right-handed *TRANSFORM,TYPE=R frame; local REF translations and ROT DOFs 1,2 stay free."
        )
    if any(item.angular_local for item in contexts):
        notes.append(
            "Local angular coupling is a small-angle circumferential arc approximation "
            "(rhs = r * theta_rad); large deflection with this coupling is rejected."
        )
    return PrescribedDisplacementContext(
        items=contexts,
        reaction_nodes=np.asarray(sorted(reaction_nodes), dtype=int),
        notes=notes,
        warnings=warnings,
    )


def write_fixtures(line, context: PrescribedDisplacementContext, next_node: int, next_element: int, all_points, elements, surface6, owners):
    """Emit PD dummy/REF/ROT nodes, equations, rigid bodies and monitor sets."""
    for item in context.items:
        for eq in item.dummy_equations:
            eq.dummy_id = next_node
            next_node += 1
        if item.rigid is not None:
            item.rigid.ref_node = next_node
            item.rigid.rot_node = next_node + 1
            next_node += 2

    dummy_rows = [eq for item in context.items for eq in item.dummy_equations]
    if dummy_rows:
        line("*NODE,NSET=PD_DUMMY")
        for eq in dummy_rows:
            coords = all_points[eq.node]
            line(f"{eq.dummy_id}," + ",".join(f"{value:.12g}" for value in coords))

    for item in context.items:
        rigid = item.rigid
        if rigid is None:
            continue
        line(f"*NODE,NSET=PD{item.index}REF")
        line(str(rigid.ref_node) + "," + ",".join(f"{value:.12g}" for value in rigid.ref_point))
        line(f"*NODE,NSET=PD{item.index}ROT")
        line(f"{rigid.rot_node},0,0,0")
        line(f"*NSET,NSET={rigid.transform_set}")
        line(f"{rigid.ref_node},{rigid.rot_node}")
        line(f"*TRANSFORM,NSET={rigid.transform_set},TYPE=R")
        line(",".join(f"{value:.12g}" for value in np.r_[rigid.frame_x, rigid.frame_y]))
        line(f"*NSET,NSET={rigid.nset}")
        _chunk(line, (int(node) + 1 for node in rigid.nodes))
        line(
            f"*RIGID BODY,NSET={rigid.nset},REF NODE={rigid.ref_node},"
            f"ROT NODE={rigid.rot_node}"
        )

    # First term is the dependent DOF eliminated by CCX; the dummy node closes
    # the equation and carries the inhomogeneous RHS through *BOUNDARY.
    for eq in dummy_rows:
        terms = [(eq.node + 1, eq.pivot + 1, float(eq.unit_dir[eq.pivot]))]
        for dof in range(3):
            if dof != eq.pivot and abs(float(eq.unit_dir[dof])) > 1e-12:
                terms.append((eq.node + 1, dof + 1, float(eq.unit_dir[dof])))
        terms.append((eq.dummy_id, 1, -1.0))
        line("*EQUATION")
        line(str(len(terms)))
        line(",".join(f"{node},{dof},{coeff:.12g}" for node, dof, coeff in terms))

    for item in context.items:
        rigid = item.rigid
        if rigid is None:
            continue
        for node, prefix in ((rigid.ref_node, f"PD{item.index}REF"), (rigid.rot_node, f"PD{item.index}ROT")):
            for dof in (1, 2, 3):
                if node == rigid.prescribed_node and dof == rigid.prescribed_dof:
                    continue
                name = f"{prefix}_S{dof}"
                line(f"*ELEMENT,TYPE=SPRING1,ELSET={name}")
                line(f"{next_element},{node}")
                line(f"*SPRING,ELSET={name}\n{dof}\n{PD_RIGID_SPRING_STIFFNESS:.6e}")
                next_element += 1

    for item in context.items:
        nodes = item.monitor_nodes()
        if not nodes:
            continue
        line(f"*NSET,NSET={item.monitor_set}")
        _chunk(line, nodes)
    return next_node, next_element


def write_boundaries(line, context: PrescribedDisplacementContext):
    """Emit persistent PD boundaries (re-emitted after ``*BOUNDARY,OP=NEW``)."""
    for item in context.items:
        for eq in item.dummy_equations:
            line(f"{eq.dummy_id},1,1,{eq.rhs:.12g}")
        for db in item.direct_boundaries:
            line(f"{db.node + 1},{db.dof + 1},{db.dof + 1},{db.value:.12g}")
        rigid = item.rigid
        if rigid is not None:
            line(
                f"{rigid.prescribed_node},{rigid.prescribed_dof},{rigid.prescribed_dof},"
                f"{rigid.prescribed_value:.12g}"
            )


def write_output(line, context: PrescribedDisplacementContext):
    """Per-item U/RF history at every accepted increment for reaction curves."""
    for item in context.items:
        if item.monitor_nodes():
            line(f"*NODE PRINT,NSET={item.monitor_set},GLOBAL=YES,FREQUENCY=1\nU,RF")


def _parse_pd_history(dat_path, set_names):
    """Parse ``*NODE PRINT`` U/RF blocks keyed by ``(lower set name, time)``."""
    wanted = {name.lower(): name for name in set_names}
    history: dict[str, dict[float, dict[str, dict[int, np.ndarray]]]] = {
        name: {} for name in wanted
    }
    current = None
    with dat_path.open(errors="replace") as stream:
        for raw in stream:
            text = raw.strip()
            lower = text.lower()
            if lower.startswith(("displacements (", "forces (")) or (
                " for set " in lower and " and time " in lower
            ):
                set_match = re.search(r"for set (\S+) and time", lower)
                time_match = re.search(r"time\s+([\d.eEdD+\-]+)", lower)
                if (
                    lower.startswith(("displacements (", "forces ("))
                    and set_match and time_match and set_match[1] in wanted
                ):
                    time = float(time_match[1].replace("d", "e"))
                    kind = "u" if lower.startswith("displacements (") else "rf"
                    current = history[set_match[1]].setdefault(time, {"u": {}, "rf": {}})[kind]
                else:
                    current = None
                continue
            if current is None or not text:
                continue
            fields = text.split()
            # *NODE PRINT rows are the node id plus three values; local-
            # coordinate printout appends a trailing 'L' token. Any other
            # width (e.g. *EL PRINT stress rows) ends the block.
            if len(fields) not in (4, 5) or not fields[0].isdigit():
                current = None
                continue
            if len(fields) == 5 and fields[4].lower() != "l":
                current = None
                continue
            try:
                values = np.array([float(v.replace("D", "E").replace("d", "e")) for v in fields[1:4]])
            except ValueError:
                current = None
                continue
            current[int(fields[0])] = values
    return history


def _history_at(hist_item, target_time):
    """Return ``{"u": ..., "rf": ...}`` at the exact target step end (no stale fallback)."""
    if not hist_item:
        raise ValueError(
            f"CalculiX did not print prescribed-displacement history at step time {target_time:g}."
        )
    times = sorted(hist_item)
    exact = [time for time in times if abs(time - target_time) <= 1e-5]
    if not exact:
        raise ValueError(
            f"CalculiX prescribed-displacement history stopped at time {times[-1]:g}, "
            f"missing final step time {target_time:g}."
        )
    return hist_item[exact[-1]]


def _zeros():
    return np.zeros(3)


def _item_effort(item, rf_rows, coordinates=None, displacements=None):
    """Generalized effort from one printed RF block (N or N mm)."""
    effort = 0.0
    for eq in item.dummy_equations:
        effort += eq.coeff * float(rf_rows.get(eq.dummy_id, _zeros())[0])
    for db in item.direct_boundaries:
        effort += db.sign * float(rf_rows.get(db.node + 1, _zeros())[db.dof])
    rigid = item.rigid
    if rigid is not None:
        # In CalculiX 2.23, ROT/REF nodes of a *RIGID BODY can print 0 RF on
        # *NODE PRINT; the true reactions sit directly on the coupled surface nodes.
        body_force = _zeros()
        body_moment = _zeros()
        ref = rigid.ref_point
        if displacements is not None:
            ref = ref + displacements[rigid.ref_node]
        for node_idx in item.nodes:
            rf = rf_rows.get(node_idx + 1)
            if rf is None:
                continue
            body_force += rf
            if coordinates is not None:
                point = coordinates[node_idx]
                if displacements is not None:
                    point = point + displacements[node_idx + 1]
                body_moment += np.cross(point - ref, rf)
        if item.mode == "angular":
            effort += float(np.dot(body_moment, rigid.sense))
            if abs(effort) <= 1e-12:
                effort += float(np.dot(rf_rows.get(rigid.rot_node, _zeros()), rigid.sense))
        else:
            effort += float(np.dot(body_force, rigid.sense))
            if abs(effort) <= 1e-12:
                effort += float(np.dot(rf_rows.get(rigid.ref_node, _zeros()), rigid.sense))
    return effort


def _item_displacement(item, u_rows, fallback_time, end_time):
    """Mean achieved displacement (mm or deg) from one printed U block."""
    values = []
    for eq in item.dummy_equations:
        value = float(u_rows.get(eq.dummy_id, _zeros())[0])
        values.append(degrees(value / eq.coeff) if item.angular_local else value)
    for db in item.direct_boundaries:
        values.append(float(u_rows.get(db.node + 1, _zeros())[db.dof]) * db.sign)
    rigid = item.rigid
    if rigid is not None:
        node = rigid.prescribed_node
        value = float(np.dot(u_rows.get(node, _zeros()), rigid.sense))
        values.append(degrees(value) if item.mode == "angular" else value)
    if values:
        return float(np.mean(values))
    # No monitor rows: CCX ramps SPCs linearly with step time.
    return float(item.amount) * float(fallback_time) / max(float(end_time), 1e-12)


def evaluate_prescribed_displacements(
    context: PrescribedDisplacementContext,
    dat_path,
    all_points,
    u,
    data,
    coordinates,
    *,
    step_count: int = 1,
    nonlinear: bool = False,
    already_counted_nodes=(),
    applied_force=None,
) -> PrescribedDisplacementEvaluation:
    """Interpret PD reaction multipliers, achieved travel and equilibrium."""
    history = _parse_pd_history(dat_path, {item.monitor_set for item in context.items})
    final_time = float(step_count)
    nall_rf = {int(row[0]): np.asarray(row[1:4], dtype=float) for row in data["rf"]}
    counted = {int(n) for n in already_counted_nodes}
    external_force = np.zeros(3)
    external_moment = np.zeros(3)
    evidence = []
    notes = list(context.notes)
    warnings = list(context.warnings)

    for item in context.items:
        hist_item = history.get(item.monitor_set.lower(), {})
        final = _history_at(hist_item, final_time)
        rf_final, u_final = final["rf"], final["u"]
        item_force = np.zeros(3)
        item_moment = np.zeros(3)
        effort = 0.0
        achieved = []

        for eq in item.dummy_equations:
            if eq.dummy_id not in rf_final:
                raise ValueError(
                    f"CalculiX did not report reaction force for prescribed displacement {item.id} "
                    f"(missing dummy node {eq.dummy_id} at final step time {final_time:g})."
                )
            lam = float(rf_final[eq.dummy_id][0])
            force = lam * eq.unit_dir
            moment = np.cross(coordinates[eq.node], force)
            item_force += force
            item_moment += moment
            if eq.node not in counted:
                external_force += force
                external_moment += moment
            effort += eq.coeff * lam
            travel = float(np.dot(u[eq.node], eq.unit_dir))
            achieved.append(degrees(travel / eq.coeff) if item.angular_local else travel)

        for db in item.direct_boundaries:
            value = float(nall_rf.get(db.node + 1, _zeros())[db.dof])
            # B3: value is global RF component on db.dof; global vector is value * e_dof
            # (equivalently (db.sign * value) * db.unit_dir).
            force = (db.sign * value) * db.unit_dir
            item_force += force
            item_moment += np.cross(coordinates[db.node], force)
            # These RF rows are part of the NALL reaction array in pc.calculix,
            # so they must NOT be added to the external equilibrium totals again.
            effort += db.sign * value
            achieved.append(float(u[db.node, db.dof]) * db.sign)

        rigid = item.rigid
        if rigid is not None:
            # H3: In CalculiX 2.23, *RIGID BODY reactions are reported on the coupled
            # surface nodes rather than the ROT/REF nodes in *NODE PRINT RF.
            # Subtract any applied nodal load acting on those shared nodes and use
            # the deformed REF node position for the angular moment arm.
            ref_pos = rigid.ref_point + u_final.get(rigid.ref_node, _zeros())
            body_force = _zeros()
            body_moment_origin = _zeros()
            body_moment_ref = _zeros()
            found_body_rf = False
            for node_idx in item.nodes:
                rf = rf_final.get(node_idx + 1)
                if rf is None:
                    rf = nall_rf.get(node_idx + 1)
                if rf is None:
                    continue
                if applied_force is not None:
                    rf = rf - np.asarray(applied_force[node_idx], dtype=float)
                found_body_rf = True
                body_force += rf
                body_moment_origin += np.cross(coordinates[node_idx], rf)
                body_moment_ref += np.cross(coordinates[node_idx] - ref_pos, rf)
            if found_body_rf and (np.linalg.norm(body_force) > 1e-12 or np.linalg.norm(body_moment_ref) > 1e-12):
                item_force += body_force
                item_moment += body_moment_origin
                external_force += body_force
                external_moment += body_moment_origin
                effort = float(np.dot(body_moment_ref if item.mode == "angular" else body_force, rigid.sense))
            else:
                rf_ref = rf_final.get(rigid.ref_node, _zeros())
                rf_rot = rf_final.get(rigid.rot_node, _zeros())
                effort = float(np.dot(rf_rot if item.mode == "angular" else rf_ref, rigid.sense))
                item_force += rf_ref
                item_moment += np.cross(rigid.ref_point, rf_ref) + rf_rot
                external_force += rf_ref
                external_moment += np.cross(rigid.ref_point, rf_ref) + rf_rot
            if item.mode == "angular":
                rotation = float(np.dot(u_final.get(rigid.rot_node, _zeros()), rigid.sense))
                achieved.append(degrees(rotation) if rigid.rot_node in u_final else degrees(rigid.prescribed_value))
            else:
                translation = float(np.dot(u_final.get(rigid.ref_node, _zeros()), rigid.sense))
                achieved.append(translation if rigid.ref_node in u_final else rigid.prescribed_value)

        suffix = "deg" if item.mode == "angular" else "mm"
        achieved_stats = {
            f"achieved_displacement_min_{suffix}": float(np.min(achieved)) if achieved else 0.0,
            f"achieved_displacement_mean_{suffix}": float(np.mean(achieved)) if achieved else 0.0,
            f"achieved_displacement_max_{suffix}": float(np.max(achieved)) if achieved else 0.0,
        }
        # Only show a rigid history when every coupled force can be recovered.
        # NALL and corrections for overlapping applied loads exist at the endpoint only.
        curve = []
        endpoint_only = rigid is not None and (
            len(item.nodes) > PD_MONITOR_NODE_LIMIT
            or (applied_force is not None and np.any(np.asarray(applied_force)[item.nodes]))
        )
        for time, block in sorted(hist_item.items()):
            if block is final or endpoint_only or not block["rf"]:
                continue
            moving_arm = nonlinear and rigid is not None and item.mode == "angular"
            if rigid is not None and (
                any(n + 1 not in block["rf"] for n in item.nodes)
                or (moving_arm and (rigid.ref_node not in block["u"]
                    or any(n + 1 not in block["u"] for n in item.nodes)))
            ):
                curve = []
                break
            curve.append({
                "step_time": float(time),
                "displacement": _item_displacement(item, block["u"], time, final_time),
                "effort": _item_effort(item, block["rf"], all_points, block["u"] if moving_arm else None),
            })
        curve.append({
            "step_time": final_time,
            "displacement": achieved_stats[f"achieved_displacement_mean_{suffix}"],
            "effort": effort,
        })
        evidence.append(
            {
                "id": item.id,
                "name": item.name,
                "faces": list(item.faces),
                "mode": item.mode,
                "coupling": item.coupling,
                "unit": item.unit,
                "amount": item.amount,
                "node_count": int(len(item.nodes)),
                "equation_count": int(len(item.dummy_equations) + len(item.direct_boundaries)),
                "applied_effort": effort,
                "opposing_reaction": -effort,
                "reaction_force_n": item_force.tolist(),
                "reaction_moment_nmm": item_moment.tolist(),
                **achieved_stats,
                "formulation": PD_FORMULATION,
                "curve": curve,
                "curve_basis": "recovered_effort_v2",
            }
        )

    return PrescribedDisplacementEvaluation(
        items=evidence,
        reaction_force_n=external_force,
        reaction_moment_nmm=external_moment,
        notes=notes,
        warnings=warnings,
    )
