"""CalculiX adapter for deformable-to-deformable assembly fasteners.

Models each bolt or locating pin between two deformable bodies across a contact
interface using strictly internal, self-equilibrating kinematics:

- Each end (head seat or clearance bore on the through body; receiver bore on
  the receiving body) is coupled via ``*RIGID BODY`` whose reference point sits
  at the fastener's mating-plane intersection ``interface_point_mm``. Because
  both reference nodes occupy the exact same 3D point, every internal fastener
  force and moment cancels identically between the two bodies (zero external
  grounding, exact global force and moment equilibrium).
- Relative displacements along the fastener's local frame ``(x, y, axis)`` are
  extracted onto 1-DOF scalar nodes via ``*EQUATION`` and resisted by linear
  ``SPRING1`` elements with nominal steel shank stiffnesses:
  - ``threaded_hole``: axial stiffness ``E*A/L``, Timoshenko lateral stiffness
    ``1 / (L^3/(12*E*I) + L/(kappa*G*A))``, bending stiffness ``E*I/L``, small
    twist stabilization ``1e-3 * E*I/L``, and an axial pretension DOF
    ``u_ax = axis·(u_thru - u_rec) + u_pre``. Step 1 applies ``*CLOAD``
    ``+preload_n`` on ``u_pre`` (exact requested clamping); Step 2 locks
    ``u_pre`` with ``*BOUNDARY, FIXED``.
  - ``pin_slot``: lateral stiffness in ``(x, y)`` only. Axial translation along
    ``axis`` and all three rotations are completely free (frictionless axial
    sliding, zero clamping).
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .assembly_fasteners import PIN_SLOT_ASSUMPTIONS, PIN_SLOT_UNRESOLVED, THREADED_HOLE_ASSUMPTIONS

E_FASTENER_MPA = 210_000.0
NU_FASTENER = 0.3
G_FASTENER_MPA = E_FASTENER_MPA / (2.0 * (1.0 + NU_FASTENER))
SHEAR_KAPPA = 0.9


@dataclass(frozen=True)
class FastenerNodes:
    """Generated CalculiX node IDs and stiffnesses for one assembly fastener."""

    index: int
    definition: dict
    through_nodes: np.ndarray
    receiver_nodes: np.ndarray
    k_axial: float | None
    k_lateral: float
    k_bend: float | None
    k_twist: float | None
    through_ref: int = 0
    through_rot: int = 0
    receiver_ref: int = 0
    receiver_rot: int = 0
    node_vx: int = 0
    node_vy: int = 0
    node_pre: int | None = None
    node_ax: int | None = None
    node_rx: int | None = None
    node_ry: int | None = None
    node_rz: int | None = None


@dataclass
class FastenerSolverContext:
    """Prepared multi-body fastener state shared across deck generation and evaluation."""

    fasteners: list[FastenerNodes] = field(default_factory=list)
    has_preload: bool = False
    has_threaded: bool = False
    has_pin_slot: bool = False


def fastener_stiffnesses(
    shank_diameter_mm: float,
    effective_length_mm: float,
    receiver_role: str,
) -> tuple[float | None, float, float | None, float | None]:
    """Compute nominal steel shank stiffnesses (axial, lateral, bending, twist)."""
    d = float(shank_diameter_mm)
    length = max(float(effective_length_mm), d)
    area = 0.25 * math.pi * d * d
    inertia = (math.pi * d**4) / 64.0
    k_lateral = 1.0 / (
        (length**3) / (12.0 * E_FASTENER_MPA * inertia)
        + length / (SHEAR_KAPPA * G_FASTENER_MPA * area)
    )
    if receiver_role == "pin_slot":
        return None, float(k_lateral), None, None
    k_axial = E_FASTENER_MPA * area / length
    k_bend = E_FASTENER_MPA * inertia / length
    k_twist = 1e-3 * k_bend
    return float(k_axial), float(k_lateral), float(k_bend), float(k_twist)


def _select_attachment_nodes(
    face_ids: list[int],
    surface6: np.ndarray,
    owners: np.ndarray,
    forbidden_nodes: set[int],
    prefer_exclude_nodes: set[int],
    label: str,
) -> np.ndarray:
    """Gather exterior mesh nodes on ``face_ids``, keeping contact slave rims clear."""
    mask = np.isin(owners, face_ids)
    facets = surface6[mask]
    missing = set(face_ids) - set(owners[mask].tolist())
    if missing:
        raise ValueError(f"Fastener {label} face(s) {sorted(missing)} did not survive meshing.")
    raw = {int(n) for n in np.unique(facets).tolist()}
    allowed = raw - forbidden_nodes
    interior = allowed - prefer_exclude_nodes
    chosen = interior if len(interior) >= 3 else allowed
    if len(chosen) < 3:
        raise ValueError(
            f"Fastener {label} has too few independent mesh nodes ({len(chosen)}); "
            "refine the mesh near the bore and head seat."
        )
    return np.array(sorted(chosen), dtype=int)


def prepare_fasteners(
    config: dict,
    *,
    surface6: np.ndarray,
    owners: np.ndarray,
    contacts=(),
    bonds=(),
    fixed_nodes=(),
    pinned_hole_nodes=(),
    screw_mount_context=None,
) -> FastenerSolverContext | None:
    """Resolve mesh attachment nodes and stiffnesses for all assembly fasteners."""
    resolved = config.get("resolved_assembly_fasteners") or []
    if not resolved:
        return None

    # Never place a *RIGID BODY dependent node on a contact slave surface,
    # fixed support, pinned hole, bonded tie secondary, or screw mount surface.
    contact_slave_faces = {
        int(entry["secondaryFaceRef"]["face_id"]) for entry in contacts
    }
    contact_master_faces = {
        int(entry["primaryFaceRef"]["face_id"]) for entry in contacts
    }
    bonded_secondary_faces = {
        int(entry["secondaryFaceRef"]["face_id"]) for entry in bonds
    }
    mount_faces: set[int] = set()
    if screw_mount_context is not None:
        mount_faces.update(int(f) for f in (screw_mount_context.spec.get("backing_faces") or ()))
        for screw in screw_mount_context.screws:
            for key in ("bore_faces", "seat_faces"):
                mount_faces.update(int(f) for f in (screw.get(key) or ()))

    forbidden: set[int] = {int(n) for n in fixed_nodes} | {int(n) for n in pinned_hole_nodes}
    for face_group in (contact_slave_faces, bonded_secondary_faces, mount_faces):
        if face_group:
            facets = surface6[np.isin(owners, list(face_group))]
            if len(facets):
                forbidden.update(int(n) for n in np.unique(facets).tolist())

    prefer_exclude: set[int] = set()
    if contact_master_faces:
        facets = surface6[np.isin(owners, list(contact_master_faces))]
        if len(facets):
            prefer_exclude.update(int(n) for n in np.unique(facets).tolist())

    items: list[FastenerNodes] = []
    has_preload = False
    has_threaded = False
    has_pin_slot = False

    for index, definition in enumerate(resolved, start=1):
        role = definition["receiver_role"]
        through_faces = (
            definition["head_seat_faces"]
            if role == "threaded_hole"
            else definition["clearance_bore_faces"]
        )
        receiver_faces = definition["receiver_bore_faces"]
        fid = definition["id"]
        through_nodes = _select_attachment_nodes(
            through_faces,
            surface6,
            owners,
            forbidden,
            prefer_exclude,
            f"{fid} {'head seat' if role == 'threaded_hole' else 'clearance bore'}",
        )
        forbidden.update(int(n) for n in through_nodes.tolist())
        receiver_nodes = _select_attachment_nodes(
            receiver_faces,
            surface6,
            owners,
            forbidden,
            prefer_exclude,
            f"{fid} receiver bore",
        )
        forbidden.update(int(n) for n in receiver_nodes.tolist())

        k_axial, k_lateral, k_bend, k_twist = fastener_stiffnesses(
            definition["shank_diameter_mm"],
            definition["effective_length_mm"],
            role,
        )
        if role == "threaded_hole":
            has_threaded = True
            if (definition.get("preload_n") or 0.0) > 0.0:
                has_preload = True
        else:
            has_pin_slot = True
        items.append(
            FastenerNodes(
                index=index,
                definition=definition,
                through_nodes=through_nodes,
                receiver_nodes=receiver_nodes,
                k_axial=k_axial,
                k_lateral=k_lateral,
                k_bend=k_bend,
                k_twist=k_twist,
            )
        )

    if has_preload:
        step_kinds = [step.get("kind") for step in (config.get("steps") or ())]
        if not any(kind in ("fastener_preload", "screw_preload") for kind in step_kinds[:-1]):
            raise ValueError(
                "Preloaded assembly fasteners require a preload step before the working step."
            )

    return FastenerSolverContext(
        fasteners=items,
        has_preload=has_preload,
        has_threaded=has_threaded,
        has_pin_slot=has_pin_slot,
    )


def _write_equation(line, terms: list[tuple[int, int, float]]):
    """Emit one CalculiX ``*EQUATION`` card, skipping negligible coefficients."""
    kept = [(node, dof, coeff) for node, dof, coeff in terms if abs(coeff) > 1e-12]
    if len(kept) < 2:
        raise ValueError("Fastener constraint equation has fewer than two active terms.")
    line("*EQUATION")
    line(str(len(kept)))
    line(",".join(f"{node},{dof},{coeff:.12g}" for node, dof, coeff in kept))


def _write_relative_vector_equation(
    line,
    dummy_node: int,
    node_a: int,
    node_b: int,
    direction: np.ndarray,
    extra_terms: list[tuple[int, int, float]] = (),
):
    """Emit ``u_dummy,1 - direction · (u_a - u_b) + extra = 0`` (dummy node first)."""
    terms: list[tuple[int, int, float]] = [(dummy_node, 1, 1.0)]
    for dof, comp in enumerate(direction, start=1):
        if abs(comp) > 1e-12:
            terms.append((node_a, dof, -float(comp)))
    for dof, comp in enumerate(direction, start=1):
        if abs(comp) > 1e-12:
            terms.append((node_b, dof, float(comp)))
    terms.extend(extra_terms)
    _write_equation(line, terms)


def write_fixtures(
    line,
    context: FastenerSolverContext,
    next_node: int,
    next_element: int,
) -> tuple[int, int]:
    """Emit fastener reference nodes, rigid-body attachments, springs, and equations."""
    updated: list[FastenerNodes] = []
    for item in context.fasteners:
        defn = item.definition
        prefix = f"FAST{item.index}"
        p_int = np.asarray(defn["interface_point_mm"], dtype=float)
        x_vec = np.asarray(defn["x"], dtype=float)
        y_vec = np.asarray(defn["y"], dtype=float)
        axis = np.asarray(defn["axis"], dtype=float)
        role = defn["receiver_role"]

        through_ref = next_node
        through_rot = next_node + 1
        receiver_ref = next_node + 2
        receiver_rot = next_node + 3
        node_vx = next_node + 4
        node_vy = next_node + 5
        next_node += 6

        node_pre = node_ax = node_rx = node_ry = node_rz = None
        if role == "threaded_hole":
            node_pre = next_node
            node_ax = next_node + 1
            node_rx = next_node + 2
            node_ry = next_node + 3
            node_rz = next_node + 4
            next_node += 5

        coord_str = ",".join(f"{val:.12g}" for val in p_int)
        line("*NODE,NSET=FASTNODES")
        line(f"{through_ref},{coord_str}")
        line(f"{through_rot},0,0,0")
        line(f"{receiver_ref},{coord_str}")
        line(f"{receiver_rot},0,0,0")
        line(f"{node_vx},{coord_str}")
        line(f"{node_vy},{coord_str}")
        if role == "threaded_hole":
            line(f"{node_pre},{coord_str}")
            line(f"{node_ax},{coord_str}")
            line(f"{node_rx},{coord_str}")
            line(f"{node_ry},{coord_str}")
            line(f"{node_rz},{coord_str}")

        # Couple through-body and receiver-body surfaces to their co-located reference points.
        for suffix, nodes, ref_node, rot_node in (
            ("THRU", item.through_nodes, through_ref, through_rot),
            ("REC", item.receiver_nodes, receiver_ref, receiver_rot),
        ):
            nset = f"{prefix}_{suffix}"
            line(f"*NSET,NSET={nset}")
            for i in range(0, len(nodes), 16):
                line(",".join(str(int(n) + 1) for n in nodes[i : i + 16]))
            line(f"*RIGID BODY,NSET={nset},REF NODE={ref_node},ROT NODE={rot_node}")

        # Transverse shear/bearing springs along x and y.
        for tag, dummy, vec, stiffness in (
            ("VX", node_vx, x_vec, item.k_lateral),
            ("VY", node_vy, y_vec, item.k_lateral),
        ):
            elset = f"{prefix}_{tag}"
            line(f"*ELEMENT,TYPE=SPRING1,ELSET={elset}")
            line(f"{next_element},{dummy}")
            next_element += 1
            line(f"*SPRING,ELSET={elset}\n1\n{stiffness:.12g}")
            _write_relative_vector_equation(line, dummy, through_ref, receiver_ref, vec)

        if role == "threaded_hole":
            # Axial pretension + elastic shank stiffness along bolt axis:
            # u_ax - axis·(u_thru - u_rec) - u_pre = 0
            elset_ax = f"{prefix}_AX"
            line(f"*ELEMENT,TYPE=SPRING1,ELSET={elset_ax}")
            line(f"{next_element},{node_ax}")
            next_element += 1
            line(f"*SPRING,ELSET={elset_ax}\n1\n{item.k_axial:.12g}")
            _write_relative_vector_equation(
                line,
                node_ax,
                through_ref,
                receiver_ref,
                axis,
                extra_terms=[(node_pre, 1, -1.0)],
            )
            # Bending + tiny twist stabilization across the bolt shank.
            for tag, dummy, vec, stiffness in (
                ("RX", node_rx, x_vec, item.k_bend),
                ("RY", node_ry, y_vec, item.k_bend),
                ("RZ", node_rz, axis, item.k_twist),
            ):
                elset = f"{prefix}_{tag}"
                line(f"*ELEMENT,TYPE=SPRING1,ELSET={elset}")
                line(f"{next_element},{dummy}")
                next_element += 1
                line(f"*SPRING,ELSET={elset}\n1\n{stiffness:.12g}")
                _write_relative_vector_equation(line, dummy, through_rot, receiver_rot, vec)

        updated.append(
            FastenerNodes(
                index=item.index,
                definition=item.definition,
                through_nodes=item.through_nodes,
                receiver_nodes=item.receiver_nodes,
                k_axial=item.k_axial,
                k_lateral=item.k_lateral,
                k_bend=item.k_bend,
                k_twist=item.k_twist,
                through_ref=through_ref,
                through_rot=through_rot,
                receiver_ref=receiver_ref,
                receiver_rot=receiver_rot,
                node_vx=node_vx,
                node_vy=node_vy,
                node_pre=node_pre,
                node_ax=node_ax,
                node_rx=node_rx,
                node_ry=node_ry,
                node_rz=node_rz,
            )
        )

    context.fasteners = updated
    return next_node, next_element


def write_boundaries(line, context: FastenerSolverContext):
    """Fix unused DOFs on fastener scalar nodes and lock 0-preload threaded bolts."""
    for item in context.fasteners:
        line(f"{item.node_vx},2,3")
        line(f"{item.node_vy},2,3")
        if item.definition["receiver_role"] == "threaded_hole":
            line(f"{item.node_pre},2,3")
            line(f"{item.node_ax},2,3")
            line(f"{item.node_rx},2,3")
            line(f"{item.node_ry},2,3")
            line(f"{item.node_rz},2,3")
            if (item.definition.get("preload_n") or 0.0) <= 0.0:
                line(f"{item.node_pre},1,1")


def write_preload_loads(line, context: FastenerSolverContext, *, include_header: bool = True):
    """Emit Step-1 axial pretension loads for preloaded threaded fasteners."""
    preloaded = [
        item
        for item in context.fasteners
        if item.definition["receiver_role"] == "threaded_hole"
        and (item.definition.get("preload_n") or 0.0) > 0.0
    ]
    if not preloaded:
        return
    if include_header:
        line("*CLOAD,OP=NEW")
    for item in preloaded:
        preload = float(item.definition["preload_n"])
        line(f"{item.node_pre},1,{preload:.12g}")


def write_working_lock(line, context: FastenerSolverContext, *, include_header: bool = True):
    """Lock pretension tightening nodes at their Step-1 travel during working load."""
    preloaded = [
        item
        for item in context.fasteners
        if item.definition["receiver_role"] == "threaded_hole"
        and (item.definition.get("preload_n") or 0.0) > 0.0
    ]
    if not preloaded:
        return
    if include_header:
        line("*BOUNDARY,FIXED")
    for item in preloaded:
        line(f"{item.node_pre},1,1")


def write_output(line, context: FastenerSolverContext):
    """Request CalculiX displacement and reaction rows for ``FASTNODES``."""
    if context.fasteners:
        line("*NODE PRINT,NSET=FASTNODES,GLOBAL=YES,FREQUENCY=200\nU,RF")


def _parse_fastnode_history(dat_path: Path, step_count: int) -> tuple[dict[int, dict[int, np.ndarray]], dict[int, dict[int, np.ndarray]]]:
    """Parse ``FASTNODES`` displacements and forces keyed by integer step number."""
    u_by_step: dict[int, dict[int, np.ndarray]] = {}
    rf_by_step: dict[int, dict[int, np.ndarray]] = {}
    current_target = None
    current_step = None
    time_re = re.compile(r"time\s+([\d.eEdD+\-]+)")

    with dat_path.open(errors="replace") as stream:
        for raw_line in stream:
            stripped = raw_line.strip()
            lower = stripped.lower()
            if "for set fastnodes" in lower and (
                lower.startswith("displacements (") or lower.startswith("forces (")
            ):
                match = time_re.search(lower)
                step = None
                if match:
                    t = float(match.group(1).replace("d", "e"))
                    rounded = round(t)
                    if 1 <= rounded <= step_count and abs(t - rounded) <= 1e-6:
                        step = rounded
                if step is None:
                    current_target = None
                    current_step = None
                else:
                    current_step = step
                    current_target = (
                        u_by_step.setdefault(step, {})
                        if lower.startswith("displacements (")
                        else rf_by_step.setdefault(step, {})
                    )
                continue
            if current_target is None or not stripped:
                continue
            fields = stripped.split()
            if len(fields) != 4 or not fields[0].isdigit():
                current_target = None
                current_step = None
                continue
            node_id = int(fields[0])
            current_target[node_id] = np.array(
                [float(v.replace("D", "E").replace("d", "e")) for v in fields[1:4]],
                dtype=float,
            )
    return u_by_step, rf_by_step


def evaluate_fasteners(
    context: FastenerSolverContext,
    dat_path: Path,
    steps: list[dict],
) -> tuple[list[dict], list[str], list[str]]:
    """Extract per-fastener preload/working forces, slip, retention, and solver notes."""
    step_count = len(steps)
    u_by_step, rf_by_step = _parse_fastnode_history(dat_path, step_count)
    working_u = u_by_step.get(step_count)
    working_rf = rf_by_step.get(step_count)
    if not working_u or not working_rf:
        raise ValueError("CalculiX did not report assembly fastener displacement and force results.")

    preload_step_index = next(
        (
            idx
            for idx, step in enumerate(steps, start=1)
            if step.get("kind") in ("fastener_preload", "screw_preload")
        ),
        None,
    )
    preload_u = u_by_step.get(preload_step_index) if preload_step_index is not None else None
    results: list[dict] = []
    warnings: list[str] = []

    for item in context.fasteners:
        defn = item.definition
        role = defn["receiver_role"]
        x_vec = np.asarray(defn["x"], dtype=float)
        y_vec = np.asarray(defn["y"], dtype=float)
        axis = np.asarray(defn["axis"], dtype=float)

        def _extract_step(step_u: dict[int, np.ndarray]):
            u_thru = step_u[item.through_ref]
            u_rec = step_u[item.receiver_ref]
            rel_disp = u_thru - u_rec
            axial_slip = float(rel_disp @ axis)
            vx_disp = float(step_u[item.node_vx][0])
            vy_disp = float(step_u[item.node_vy][0])
            shear_x = item.k_lateral * vx_disp
            shear_y = item.k_lateral * vy_disp
            shear_vec = shear_x * x_vec + shear_y * y_vec
            shear_mag = float(math.hypot(shear_x, shear_y))
            if role == "threaded_hole":
                axial_force = float(item.k_axial * step_u[item.node_ax][0])
                tightening = float(step_u[item.node_pre][0])
            else:
                axial_force = 0.0
                tightening = 0.0
            resultant = float(math.hypot(axial_force, shear_mag))
            return {
                "axial_force_n": axial_force,
                "shear_vector_n": shear_vec.tolist(),
                "shear_force_n": shear_mag,
                "resultant_force_n": resultant,
                "axial_slip_mm": axial_slip,
                "transverse_deflection_mm": float(math.hypot(vx_disp, vy_disp)),
                "tightening_mm": tightening,
            }

        working = _extract_step(working_u)
        preload_step = _extract_step(preload_u) if preload_u is not None else None

        requested_preload = float(defn.get("preload_n") or 0.0)
        if (
            role == "threaded_hole"
            and requested_preload > 0.0
            and preload_step is not None
            and abs(preload_step["axial_force_n"] - requested_preload) > 1e-2 * requested_preload
        ):
            raise ValueError(
                f"Fastener {defn['id']} did not reach its requested preload "
                f"({preload_step['axial_force_n']:.2f} N vs {requested_preload:.2f} N)."
            )

        retention = (
            working["axial_force_n"] / requested_preload
            if role == "threaded_hole" and requested_preload > 0.0
            else None
        )
        if role == "threaded_hole" and working["axial_force_n"] < -1e-3:
            warnings.append(
                f"Fastener {defn['id']} went into axial compression ({working['axial_force_n']:.2f} N); "
                "check interface preload and load direction."
            )

        results.append(
            {
                "id": defn["id"],
                "label": defn.get("label") or defn["id"],
                "pair_key": defn["pair_key"],
                "receiver_role": role,
                "family": defn["family"],
                "nominal": defn["nominal"],
                "through_instance_id": defn["through_instance_id"],
                "receiver_instance_id": defn["receiver_instance_id"],
                "receiver_bore_faces": list(defn["receiver_bore_faces"]),
                "clearance_bore_faces": list(defn["clearance_bore_faces"]),
                "head_seat_faces": list(defn["head_seat_faces"]),
                "receiver_bore_diameter_mm": defn["receiver_bore_diameter_mm"],
                "receiver_engagement_mm": defn["receiver_engagement_mm"],
                "clearance_bore_diameter_mm": defn["clearance_bore_diameter_mm"],
                "shank_diameter_mm": defn["shank_diameter_mm"],
                "head_diameter_mm": defn["head_diameter_mm"],
                "effective_length_mm": defn["effective_length_mm"],
                "interface_point_mm": defn["interface_point_mm"],
                "axis": defn["axis"],
                "requested_preload_n": requested_preload,
                "preload_basis": defn.get("preload_basis"),
                "preload_axial_force_n": preload_step["axial_force_n"] if preload_step else None,
                "preload_shear_force_n": preload_step["shear_force_n"] if preload_step else None,
                "preload_tightening_mm": preload_step["tightening_mm"] if preload_step else None,
                "working_axial_force_n": working["axial_force_n"],
                "working_shear_force_n": working["shear_force_n"],
                "working_shear_vector_n": working["shear_vector_n"],
                "working_resultant_force_n": working["resultant_force_n"],
                "working_axial_slip_mm": working["axial_slip_mm"],
                "working_transverse_deflection_mm": working["transverse_deflection_mm"],
                "preload_retention_fraction": retention,
                "stiffness_n_mm": {
                    "axial": item.k_axial,
                    "lateral": item.k_lateral,
                },
                "assumptions": list(defn.get("assumptions") or []),
                "notices": list(defn.get("notices") or []),
            }
        )

    notes: list[str] = []
    if context.has_threaded:
        notes.append(
            "Threaded assembly fasteners couple the selected head seat and receiver bore between "
            "deformable bodies using self-equilibrating nominal steel shank stiffness (E = 210 GPa, "
            "nu = 0.3) without grounding the joint. " + THREADED_HOLE_ASSUMPTIONS
        )
    if context.has_pin_slot:
        notes.append(PIN_SLOT_ASSUMPTIONS + " " + PIN_SLOT_UNRESOLVED)
    return results, notes, warnings
