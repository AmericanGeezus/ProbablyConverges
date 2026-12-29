"""Physical connection records and their CalculiX surface definitions."""

from collections import defaultdict
from typing import Annotated, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field
from .assembly_fasteners import AssemblyFastener
from .contact_fit import AsModeled, ContactFit
from .contact_friction import ContactFriction, CoulombFriction, Frictionless


class FaceRef(BaseModel):
    model_config = ConfigDict(extra="forbid")
    instance_id: int = Field(gt=0, strict=True)
    face_id: int = Field(gt=0, strict=True)


class BondedParameters(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    position_tolerance_mm: float = Field(default=0.05, gt=1e-10)


class ContactParameters(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fit: ContactFit = Field(default_factory=AsModeled)
    friction: ContactFriction = Field(default_factory=Frictionless)


class ConnectionPair(BaseModel):
    model_config = ConfigDict(extra="forbid")
    primaryFaceRef: FaceRef
    secondaryFaceRef: FaceRef


class BondedConnection(ConnectionPair):
    behavior: Literal["bonded"] = "bonded"
    parameters: BondedParameters = Field(default_factory=BondedParameters)


class ContactConnection(ConnectionPair):
    behavior: Literal["contact"]
    parameters: ContactParameters = Field(default_factory=ContactParameters)
    fasteners: list[AssemblyFastener] = Field(default_factory=list, max_length=200)


Connection = Annotated[BondedConnection | ContactConnection, Field(discriminator="behavior")]


def _pair_endpoint(pair, ref_key, role):
    """One ((instance_id, face_id)) endpoint from a pair record or model.

    Accepts Pydantic ``ConnectionPair`` objects and plain dicts, including the
    flat ``primary_instance`` / ``primary_face`` / ``secondary_instance`` /
    ``secondary_face`` candidate shape used by the contact-imprint pipeline.
    """
    ref = pair.get(ref_key) if isinstance(pair, dict) else getattr(pair, ref_key, None)
    if ref is None and isinstance(pair, dict):
        instance, face = pair.get(f"{role}_instance"), pair.get(f"{role}_face")
        if instance is not None and face is not None:
            return int(instance), int(face)
    if ref is None:
        raise ValueError(f"A connection pair is missing its {role} face reference.")
    if isinstance(ref, dict):
        if ref.get("instance_id") is None or ref.get("face_id") is None:
            raise ValueError(f"A connection pair is missing its {role} face reference.")
        return int(ref["instance_id"]), int(ref["face_id"])
    return int(ref.instance_id), int(ref.face_id)


def canonical_pair_key(pair):
    """One undirected pair identity for Python and JavaScript records.

    Both endpoints keep ``instance_id`` and ``face_id`` and the two integer
    2-tuples sort numerically, so face IDs reused across instances never
    collide and ``10`` sorts after ``2``. Example: primary ``(2, 10)`` and
    secondary ``(1, 5)`` -> ``"1:5<->2:10"``. Swapping the two faces of a
    pair returns the same key.
    """
    (a_instance, a_face), (b_instance, b_face) = (
        _pair_endpoint(pair, "primaryFaceRef", "primary"),
        _pair_endpoint(pair, "secondaryFaceRef", "secondary"),
    )
    left, right = sorted(((a_instance, a_face), (b_instance, b_face)))
    return f"{left[0]}:{left[1]}<->{right[0]}:{right[1]}"


def validate_connections(connections, face_instances):
    pairs = set()
    bonded_body_pairs = set()
    fastened_body_pairs = set()
    fastener_ids = set()
    fastener_faces = {}
    for connection in connections:
        a, b = connection.primaryFaceRef, connection.secondaryFaceRef
        if a.instance_id == b.instance_id:
            raise ValueError("A connection must join two different instances.")
        if any(face_instances.get(ref.face_id) != ref.instance_id for ref in (a, b)):
            raise ValueError("A connection face does not belong to its assembly instance.")
        pair = frozenset(((a.instance_id, a.face_id), (b.instance_id, b.face_id)))
        if pair in pairs:
            raise ValueError("This pair of faces already has a connection.")
        pairs.add(pair)
        body_pair = frozenset((a.instance_id, b.instance_id))
        if connection.behavior == "bonded":
            bonded_body_pairs.add(body_pair)
            continue
        fasteners = getattr(connection, "fasteners", None) or ()
        if not fasteners:
            continue
        fastened_body_pairs.add(body_pair)
        mating_faces = {a.face_id, b.face_id}
        for fastener in fasteners:
            if fastener.id in fastener_ids:
                raise ValueError(f"Duplicate fastener ID {fastener.id!r}.")
            fastener_ids.add(fastener.id)
            all_faces = fastener.all_faces()
            if any(face_id not in face_instances for face_id in all_faces):
                raise ValueError(f"Fastener {fastener.id} references an unknown face.")
            if mating_faces.intersection(all_faces):
                raise ValueError(
                    f"Fastener {fastener.id} bore and seat faces must be separate from mating contact faces."
                )
            rec_bodies = {face_instances[f] for f in fastener.receiver_bore_faces}
            thru_bodies = {face_instances[f] for f in (*fastener.clearance_bore_faces, *fastener.head_seat_faces)}
            if len(rec_bodies) != 1 or len(thru_bodies) != 1 or (rec_bodies | thru_bodies) != body_pair:
                raise ValueError(
                    f"Fastener {fastener.id} must join the two instances of its contact interface."
                )
            for face_id in all_faces:
                if face_id in fastener_faces:
                    raise ValueError(
                        f"Face {face_id} is assigned to both fastener {fastener_faces[face_id]} and {fastener.id}."
                    )
                fastener_faces[face_id] = fastener.id
    if bonded_body_pairs & fastened_body_pairs:
        raise ValueError(
            "Remove the parallel bonded connection between fastened bodies so the "
            "contact interface can bear and separate."
        )


def exterior_element_faces(elements, facets):
    wanted = {tuple(sorted(row[:3])) for row in facets}
    sides = ((0, 1, 2), (0, 3, 1), (1, 3, 2), (2, 3, 0))
    result = {}
    for number, element in enumerate(elements, 1):
        for side, corners in enumerate(sides, 1):
            key = tuple(sorted(element[i] for i in corners))
            if key in wanted:
                if key in result:
                    raise ValueError("A connection face is inside the volume mesh.")
                result[key] = number, side
    if wanted - result.keys():
        raise ValueError("A connection surface does not match the exterior volume facets.")
    return result


def write_element_surface(line, name, facets, element_faces):
    if not len(facets):
        raise ValueError("A connection face has no exterior mesh facets.")
    line(f"*SURFACE, NAME={name}, TYPE=ELEMENT")
    for row in facets:
        number, side = element_faces[tuple(sorted(row[:3]))]
        line(f"{number},S{side}")


def write_ties(line, elements, surface6, owners, connections, fixed_nodes):
    """Group compatible face pairs so shared slot-edge nodes have one tie."""
    groups = defaultdict(lambda: (set(), set()))
    for connection in connections:
        a, b = connection.primaryFaceRef, connection.secondaryFaceRef
        key = a.instance_id, b.instance_id, connection.parameters.position_tolerance_mm
        primary, secondary = groups[key]
        primary.add(a.face_id)
        secondary.add(b.face_id)

    primary_ids = {face for primary, _ in groups.values() for face in primary}
    primary_facets = surface6[np.isin(owners, list(primary_ids))]
    primary_nodes = set(np.unique(primary_facets))
    element_faces = exterior_element_faces(elements, primary_facets)
    dependent = set()
    held = set(fixed_nodes)
    for index, ((_, _, tolerance), (primary, secondary)) in enumerate(groups.items(), 1):
        primary_mask = np.isin(owners, list(primary))
        secondary_mask = np.isin(owners, list(secondary))
        if primary - set(owners[primary_mask]) or secondary - set(owners[secondary_mask]):
            raise ValueError("A connection face has no exterior mesh facets.")
        secondary_nodes = set(np.unique(surface6[secondary_mask]))
        if secondary_nodes & (held | dependent):
            raise ValueError("Bonded secondary nodes overlap a fixed support or another tie.")
        if secondary_nodes & primary_nodes:
            raise ValueError("A bonded node cannot be both primary and secondary in this assembly.")
        dependent.update(secondary_nodes)
        write_element_surface(line, f"TIE_PRIMARY_{index}", surface6[primary_mask], element_faces)
        line(f"*SURFACE, NAME=TIE_SECONDARY_{index}, TYPE=NODE")
        for node in sorted(secondary_nodes):
            line(str(node + 1))
        line(f"*TIE, NAME=CONNECTION_{index}, POSITION TOLERANCE={tolerance:.12g}, ADJUST=NO")
        line(f"TIE_SECONDARY_{index},TIE_PRIMARY_{index}")


def estimate_joint_resultants(points, cells, triangles, owners, connections, cell_stress):
    """Integrate mean-element stress on the secondary side of each bonded joint."""
    joints = defaultdict(set)
    for entry in connections:
        a, b = entry["primaryFaceRef"], entry["secondaryFaceRef"]
        joints[a["instance_id"], b["instance_id"]].add(b["face_id"])
    face_ids = set().union(*joints.values())
    interface = triangles[np.isin(owners, list(face_ids))]
    wanted = {tuple(sorted(triangle)) for triangle in interface}
    adjacent = {}
    nearby = np.flatnonzero(np.isin(cells, np.unique(interface)).sum(axis=1) >= 3)
    sides = ((1, 2, 3), (0, 2, 3), (0, 1, 3), (0, 1, 2))
    for index in nearby:
        cell = cells[index]
        for opposite, corners in enumerate(sides):
            face = tuple(sorted(cell[i] for i in corners))
            if face in wanted:
                adjacent[face] = index, cell[opposite]

    results = []
    for (primary, secondary), ids in joints.items():
        surface = triangles[np.isin(owners, list(ids))]
        matches = [adjacent[tuple(sorted(triangle))] for triangle in surface]
        elements, interior = np.asarray(matches).T
        a, b, c = points[surface].transpose(1, 0, 2)
        centers = (a + b + c) / 3
        area_vectors = np.cross(b - a, c - a) / 2
        inward = np.einsum("ij,ij->i", area_vectors, points[interior] - centers) > 0
        area_vectors[inward] *= -1
        local_forces = np.einsum("ijk,ik->ij", cell_stress[elements], area_vectors)
        center = np.average(centers, axis=0, weights=np.linalg.norm(area_vectors, axis=1))
        results.append({
            "primary_instance": primary,
            "secondary_instance": secondary,
            "reference_mm": center.tolist(),
            "force_on_secondary_n": local_forces.sum(axis=0).tolist(),
            "moment_on_secondary_nmm": np.cross(centers - center, local_forces).sum(axis=0).tolist(),
        })
    return results
