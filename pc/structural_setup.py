"""Canonical structural inputs shared by drafts and run preparation."""

from math import isclose
from typing import Annotated, Literal

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .assembly_connections import Connection
from .assembly_fasteners import fastener_faces, has_preloaded_fasteners
from .interference_fit import InterferenceFit, validate_interference_fits_setup
from .prescribed_displacement import (
    PrescribedDisplacement,
    validate_prescribed_displacements_setup,
)
from .units import LOAD_UNITS
from .wall_clamp import ScrewMount

Vector = Annotated[list[float], Field(min_length=3, max_length=3)]
FaceID = Annotated[int, Field(strict=True, gt=0)]
Size = Annotated[float, Field(gt=0, le=10000)]

DEFAULT_STUDY_UP = (0, 0, 1)
LEGACY_STUDY_UP = (0, 1, 0)


def study_up_or_legacy(config):
    """Return the configured study_up vector, or the +Y fallback for historical records."""
    if config.get("study_up") is None:
        # Historical records saved before study_up was introduced assumed +Y as study up.
        return list(LEGACY_STUDY_UP)
    return config["study_up"]


class PhysicalRecord(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Support(PhysicalRecord):
    kind: Literal["fixed", "sliding_plane", "pinned_hole"]
    faces: list[FaceID] = Field(default_factory=list, max_length=10000)


class ElasticParameters(PhysicalRecord):
    normal_stiffness_n_mm3: float = Field(ge=0, le=1e9)
    tangential_stiffness_n_mm3: float = Field(ge=0, le=1e9)
    preset_id: Literal["human-grip-tender", "human-grip-hard"] | None = None

    @model_validator(mode="after")
    def resistance(self):
        if not (self.normal_stiffness_n_mm3 or self.tangential_stiffness_n_mm3):
            raise ValueError("Enter a positive normal or tangential support stiffness.")
        return self


class ElasticSupport(PhysicalRecord):
    kind: Literal["elastic"] = "elastic"
    id: str = Field(min_length=1, max_length=64)
    faces: list[FaceID] = Field(default_factory=list, max_length=10000)
    parameters: ElasticParameters


class RigidStopParameters(PhysicalRecord):
    origin_mm: Vector
    normal: Vector
    clearance_mm: float = Field(default=0.0, ge=0.0, le=10000.0)
    name: str | None = Field(default=None, max_length=80)

    @model_validator(mode="after")
    def validate_normal(self):
        if np.linalg.norm(self.normal) < 1e-12:
            raise ValueError("Rigid stop direction cannot be zero.")
        if self.name is not None:
            cleaned = self.name.strip()
            self.name = cleaned or None
        return self


class RigidStopSupport(PhysicalRecord):
    kind: Literal["rigid_stop"] = "rigid_stop"
    id: str = Field(min_length=1, max_length=64)
    faces: list[FaceID] = Field(default_factory=list, max_length=10000)
    parameters: RigidStopParameters


RigidWallParameters = RigidStopParameters
RigidWallSupport = RigidStopSupport
SupportEntry = Annotated[Support | ElasticSupport | RigidStopSupport, Field(discriminator="kind")]


class PointRestraint(PhysicalRecord):
    face_id: FaceID
    point: Vector
    axes: list[Literal["X", "Y", "Z"]] = Field(min_length=1, max_length=3)

    @model_validator(mode="after")
    def unique_axes(self):
        if len(set(self.axes)) != len(self.axes):
            raise ValueError("Choose each restraint axis at most once.")
        return self


class SurfaceLoad(PhysicalRecord):
    id: str = Field(min_length=1, max_length=64)
    kind: Literal["force", "mass", "pressure", "torque"] = "force"
    faces: list[FaceID] = Field(default_factory=list, max_length=10000)
    amount: float = Field(default=10, gt=0, le=1e9)
    unit: str = "force"
    entered_amount: float | None = Field(default=None, gt=0)
    multiplier: float = Field(default=1, gt=0, le=1000)
    direction: Vector = Field(default_factory=lambda: [0, 0, -1])
    direction_label: str = Field(default="Down", max_length=100)
    offset_load: dict | None = None

    @model_validator(mode="after")
    def validate_quantity(self):
        if self.unit not in LOAD_UNITS or LOAD_UNITS[self.unit][0] != self.kind:
            raise ValueError("Load display unit must match its quantity")
        if self.entered_amount is not None and not isclose(
            self.entered_amount * LOAD_UNITS[self.unit][1], self.amount, rel_tol=1e-10
        ):
            raise ValueError("The entered load does not match its solver amount")
        if np.linalg.norm(self.direction) < 1e-12:
            raise ValueError("Load direction cannot be zero")
        if self.kind == "torque" and self.offset_load is not None:
            raise ValueError("Apply torque directly to selected faces.")
        return self


class SelfWeight(PhysicalRecord):
    id: str = Field(min_length=1, max_length=64)
    kind: Literal["self_weight"] = "self_weight"


Load = Annotated[SurfaceLoad | SelfWeight, Field(discriminator="kind")]


class Step(PhysicalRecord):
    kind: Literal["fit_preload", "screw_preload", "fastener_preload", "working"]
    load_ids: list[str]


class FaceRefinement(PhysicalRecord):
    faces: list[FaceID] = Field(default_factory=list, max_length=10000)
    size_mm: Size
    distance_mm: Size


class Mesh(PhysicalRecord):
    target_mm: Size | None = None
    face_refinement: FaceRefinement | None = None
    instance_target_mm: dict[Annotated[int, Field(gt=0)], Size] = Field(default_factory=dict)


class Analysis(PhysicalRecord):
    large_deflection: bool = False
    plasticity: bool = False
    auto_step_growth: bool = True
    max_increment: float | None = Field(default=None, gt=0, le=1.0)


class DraftAssignment(PhysicalRecord):
    material: dict | None
    print_bed_face: FaceID | None = None
    plasticity: bool = False
    print_configuration: dict | None = None


class Setup(PhysicalRecord):
    solver: Literal["skfem-static", "calculix-static"] = "skfem-static"
    supports: list[SupportEntry] = Field(default_factory=lambda: [Support(kind="fixed")])
    screw_mount: ScrewMount | None = None
    point_restraints: list[PointRestraint] = Field(default_factory=list, max_length=100)
    loads: list[Load] = Field(default_factory=lambda: [SurfaceLoad(id="L1")])
    prescribed_displacements: list[PrescribedDisplacement] = Field(default_factory=list, max_length=64)
    interference_fits: list[InterferenceFit] = Field(default_factory=list, max_length=8)
    steps: list[Step] = Field(default_factory=lambda: [Step(kind="working", load_ids=["L1"])])
    connections: list[Connection] = Field(default_factory=list)
    mesh: Mesh = Field(default_factory=Mesh)
    analysis: Analysis = Field(default_factory=Analysis)
    dof_limit: int = Field(default=250000, strict=True, gt=0, le=2147483647)
    threads: int = Field(default=4, ge=1, le=64)
    study_up: Vector = Field(default_factory=lambda: list(DEFAULT_STUDY_UP))

    @model_validator(mode="after")
    def validate_structure(self):
        # A geometry revision can clear the last face-bound load. Keep the
        # working step consistent while the draft awaits new selections.
        # RunInput.complete enforces the load requirements for a solve.
        validate_prescribed_displacements_setup(self)
        validate_interference_fits_setup(self)
        load_ids = [load.id for load in self.loads]
        if len(load_ids) != len(set(load_ids)):
            raise ValueError("Load IDs must be unique")
        expected = expected_steps(self)
        if [step.kind for step in self.steps] != [step["kind"] for step in expected] or (
            any(step.load_ids for step in self.steps[:-1])
        ):
            raise ValueError(
                "Apply screw mount preload, fastener preload, or interference fit before the working loads."
            )
        if self.steps[-1].load_ids != expected[-1]["load_ids"]:
            raise ValueError("The working step must reference all loads in order")
        ordinary = [support for support in self.supports if support.kind not in ("elastic", "rigid_stop")]
        if len({support.kind for support in ordinary}) != len(ordinary):
            raise ValueError("Each support kind must use a single face selection")
        elastic = [support for support in self.supports if support.kind == "elastic"]
        if len({support.id for support in elastic}) != len(elastic):
            raise ValueError("Compliant support IDs must be unique.")
        rigid_stops = [support for support in self.supports if support.kind == "rigid_stop"]
        if len({support.id for support in rigid_stops}) != len(rigid_stops):
            raise ValueError("Rigid stop IDs must be unique.")
        support_occupied = {face for support in ordinary for face in support.faces}
        occupied = set(support_occupied)
        for load in self.loads:
            if not isinstance(load, SurfaceLoad):
                continue
            occupied.update(load.faces)
            offset_data = _setup_dict(load.offset_load) if load.offset_load is not None else {}
            bearing = offset_data.get("bearing") or {}
            occupied.update(int(f) for f in bearing.get("seat_faces") or ())
            tail_face = (bearing.get("tail") or {}).get("face")
            if isinstance(tail_face, int):
                occupied.add(tail_face)
        if self.screw_mount:
            mount_faces = self.screw_mount.faces()
            if len(set(mount_faces)) != len(mount_faces):
                raise ValueError("Each screw needs its own hole and head seat, separate from backing faces.")
            if occupied.intersection(mount_faces):
                raise ValueError("Screw mount faces must be separate from other supports and loads.")
            occupied.update(mount_faces)
            support_occupied.update(mount_faces)
        for support in elastic:
            if len(set(support.faces)) != len(support.faces) or occupied.intersection(support.faces):
                raise ValueError("Choose each compliant support face in only one support region.")
            occupied.update(support.faces)
            support_occupied.update(support.faces)
        for stop in rigid_stops:
            if len(set(stop.faces)) != len(stop.faces):
                raise ValueError("List each rigid stop contact face at most once per stop.")
            if support_occupied.intersection(stop.faces):
                raise ValueError("Rigid stop contact faces must be separate from other support faces.")
        if sum(load.kind == "self_weight" for load in self.loads) > 1:
            raise ValueError("Include self-weight once")
        if np.linalg.norm(self.study_up) < 1e-12:
            raise ValueError("Study up cannot be zero")
        return self


SUPPORT_KEYS = {
    "fixed": "fixed_faces",
    "sliding_plane": "sliding_plane_faces",
    "pinned_hole": "pinned_hole_faces",
}


def _setup_dict(setup_or_dict):
    return setup_or_dict.model_dump() if hasattr(setup_or_dict, "model_dump") else setup_or_dict


def expected_steps(setup_or_dict):
    """Return the canonical preload and working-step records for a setup."""
    setup = _setup_dict(setup_or_dict)
    has_screw_mount = bool(setup.get("screw_mount"))
    has_fasteners = has_preloaded_fasteners(setup.get("connections", []))
    interference = any(
        entry.get("behavior") == "contact"
        and (entry.get("parameters", {}).get("fit", {}).get("gap_mm") or 0) < 0
        for entry in setup.get("connections", [])
    )
    return [
        *([{"kind": "screw_preload", "load_ids": []}] if has_screw_mount else []),
        *([{"kind": "fastener_preload", "load_ids": []}] if (has_fasteners and not has_screw_mount) else []),
        *([{"kind": "fit_preload", "load_ids": []}] if interference else []),
        {"kind": "working", "load_ids": [load["id"] for load in setup["loads"]]},
    ]


def support_fields(supports):
    ordinary = {
        entry["kind"]: entry["faces"]
        for entry in supports
        if entry["kind"] in SUPPORT_KEYS
    }
    return {
        **{key: ordinary.get(kind, []) for kind, key in SUPPORT_KEYS.items()},
        "elastic_supports": [entry for entry in supports if entry["kind"] == "elastic"],
        "rigid_stops": [entry for entry in supports if entry["kind"] == "rigid_stop"],
    }


def loaded_faces(face_groups):
    return list(dict.fromkeys(face for faces in face_groups for face in faces))


def solver_inputs(setup):
    """Build the numerical adapter input from the frozen physical record.

    A surface load owns its magnitude, direction, faces and optional shaft.
    The face union is for mesh selection and support-conflict checks.
    """
    surface_loads = [load for load in setup["loads"] if load["kind"] != "self_weight"]
    return {
        **{key: setup[key] for key in (
            "solver", "material", "assembly_assignments", "connections", "steps",
            "point_restraints", "screw_mount", "resolved_screw_mount",
            "resolved_assembly_fasteners", "part_orientation",
            "layer_orientation", "study_up", "threads", "dof_limit",
            "prescribed_displacements", "interference_fits",
        ) if key in setup},
        **support_fields(setup["supports"]),
        "all_load_faces": loaded_faces(load["faces"] for load in surface_loads),
        "surface_loads": surface_loads,
        "self_weight": len(surface_loads) != len(setup["loads"]),
        "mesh_mm": setup["mesh"]["target_mm"],
        "mesh_refinement": setup["mesh"]["face_refinement"],
        "instance_target_mm": setup["mesh"].get("instance_target_mm", {}),
        **{key: setup["analysis"][key] for key in Analysis.model_fields if key in setup["analysis"]},
    }


def prepared_fields(setup):
    """Include the primary-load aliases used in workspace receipts and reports."""
    settings = solver_inputs(setup)
    primary = settings["surface_loads"][0] if settings["surface_loads"] else None
    if primary is None:
        return {
            **settings,
            "load_faces": [],
            "load_kind": "force",
            "load_unit": "force",
            "amount": 0.0,
            "multiplier": 1.0,
            "direction": [0.0, 0.0, -1.0],
            "direction_label": None,
            "offset_load": None,
        }
    return {
        **settings,
        "load_faces": list(primary["faces"]),
        "load_kind": primary["kind"],
        "load_unit": primary["unit"],
        "amount": primary["amount"],
        "multiplier": primary["multiplier"],
        "direction": primary["direction"],
        "direction_label": primary["direction_label"],
        "offset_load": primary["offset_load"],
    }


def priority_face_ids(config):
    """CAD faces whose boundaries must survive volume meshing, in stable order."""
    config = _setup_dict(config)
    resolved = solver_inputs(config) if "loads" in config else config
    mount = config.get("screw_mount") or {}
    offset = resolved.get("offset_load") or {}
    bearing = offset.get("bearing") or {}
    tail_face = (bearing.get("tail") or {}).get("face")
    faces = [
        *resolved.get("fixed_faces", []),
        *resolved.get("pinned_hole_faces", []),
        *resolved.get("sliding_plane_faces", []),
        *(face for support in resolved.get("elastic_supports", []) for face in support["faces"]),
        *(face for stop in resolved.get("rigid_stops", []) for face in stop["faces"]),
        *mount.get("backing_faces", []),
        *(face for screw in mount.get("screws", [])
          for key in ("bore_faces", "seat_faces") for face in screw.get(key, [])),
        *resolved.get("all_load_faces", resolved.get("load_faces", [])),
        *(
            face
            for item in resolved.get("prescribed_displacements", [])
            if item.get("enabled", True)
            for face in item.get("faces", [])
        ),
        *(
            face
            for item in resolved.get("interference_fits", [])
            if item.get("enabled", True)
            for face in item.get("faces", [])
        ),
        *(int(f) for f in bearing.get("seat_faces") or ()),
        *([int(tail_face)] if isinstance(tail_face, int) else []),
        *(
            entry[key]["face_id"]
            for entry in config.get("connections", [])
            for key in ("primaryFaceRef", "secondaryFaceRef")
        ),
        *fastener_faces(config.get("connections", [])),
    ]
    return list(dict.fromkeys(faces))


def analysis_modes(setup):
    """Resolve physical nonlinearities from the submitted setup."""
    modes = []
    has_rigid_stop = any(
        entry.get("kind") == "rigid_stop" for entry in (setup.get("supports") or [])
    ) or bool(setup.get("rigid_stops"))
    has_ifit = any(
        entry.get("enabled", True) for entry in (setup.get("interference_fits") or [])
    )
    if (
        setup.get("screw_mount")
        or has_rigid_stop
        or has_ifit
        or any(entry["behavior"] == "contact" for entry in setup["connections"])
        or any((load.get("offset_load") or {}).get("bearing") for load in setup["loads"])
    ):
        modes.append("contact")
    if setup["analysis"]["large_deflection"]:
        modes.append("large_deformation")
    if setup["analysis"]["plasticity"] or any(
        entry.get("plasticity") for entry in (setup.get("assembly_assignments") or {}).values()
    ):
        modes.append("plasticity")
    return modes
