"""Versioned, lossless run input snapshots and editable draft recovery.

The writer is deliberately strict: every value persisted in ``input.json`` has
a declared place in the contract. Readers may ignore later metadata, while
copying a run projects only fields that are genuinely editable in a draft.
"""

import copy
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from .api.part_orientation import PartOrientation
from .assembly_connections import Connection
from .interference_fit import InterferenceFit
from .prescribed_displacement import PrescribedDisplacement
from .print_configuration import print_settings_of
from .server import LayerProperties, Material, Presentation
from .storage import RECORD_ID_PATTERN
from .structural_setup import (
    DEFAULT_STUDY_UP,
    Analysis,
    Load,
    Mesh,
    PointRestraint,
    Step,
    Support,
    SupportEntry,
    SurfaceLoad,
    Vector,
)
from .wall_clamp import ScrewMount

RUN_SNAPSHOT_SCHEMA_VERSION = 1


class ResolvedLayerOrientation(BaseModel):
    """Canonical directional constants and print evidence frozen for a run."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    face: int
    build_direction: Vector
    bed_point: Vector
    model: str | None = None
    properties: dict
    print_configuration: dict | None = None
    source: str | None = None
    assumptions: str | None = None


class ResolvedAssemblyAssignment(BaseModel):
    """An editable assignment plus its resolved per-body layer evidence."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    material: dict
    print_bed_face: int | None = None
    plasticity: bool = False
    print_configuration: dict | None = None
    layer_orientation: ResolvedLayerOrientation | None = None


class RunSnapshot(BaseModel):
    """Complete schema for ``data/runs/<id>/input.json`` schema version 1."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    schema_version: int = RUN_SNAPSHOT_SCHEMA_VERSION
    coordinate_frame: Literal["study"] = "study"
    length_unit: Literal["mm"] = "mm"

    model_id: str
    run_name: str | None = Field(default=None, max_length=120)
    study_id: str | None = Field(default=None, pattern=RECORD_ID_PATTERN)
    variant_id: str | None = Field(default=None, pattern=RECORD_ID_PATTERN)
    study_signature: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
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
    material: Material | None = None
    assembly_assignments: dict[str, ResolvedAssemblyAssignment] = Field(default_factory=dict)
    part_orientation: PartOrientation | None = None
    layer_orientation: ResolvedLayerOrientation | None = None
    presentation: Presentation = Field(default_factory=Presentation)

    resolved_screw_mount: dict | None = None
    resolved_assembly_fasteners: list[dict] | None = None
    analysis_modes: list[str]
    restraint_warnings: list[str]
    model_name: str
    model_sha256: str
    created: str


class _ReadResolvedLayerOrientation(ResolvedLayerOrientation):
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)


class _ReadResolvedAssemblyAssignment(ResolvedAssemblyAssignment):
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    layer_orientation: _ReadResolvedLayerOrientation | None = None


class _ReadRunSnapshot(RunSnapshot):
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    assembly_assignments: dict[str, _ReadResolvedAssemblyAssignment] = Field(default_factory=dict)
    layer_orientation: _ReadResolvedLayerOrientation | None = None


def build_run_snapshot(payload: dict) -> dict:
    """Validate and serialize a complete immutable run snapshot."""
    return RunSnapshot.model_validate(payload).model_dump(mode="json")


def read_run_snapshot(payload: dict) -> dict:
    """Read known snapshot fields while tolerating additional saved metadata."""
    return _ReadRunSnapshot.model_validate(payload).model_dump(mode="json")


EDITABLE_PHYSICAL_FIELDS = (
    "solver",
    "supports",
    "screw_mount",
    "point_restraints",
    "loads",
    "prescribed_displacements",
    "interference_fits",
    "steps",
    "connections",
    "mesh",
    "analysis",
    "dof_limit",
    "threads",
    "study_up",
    "material",
    "assembly_assignments",
    "layer_orientation",
    "part_orientation",
)

_SURFACE_LOAD_FIELDS = (
    "id",
    "kind",
    "faces",
    "amount",
    "unit",
    "entered_amount",
    "multiplier",
    "direction",
    "direction_label",
    "offset_load",
)


def _editable_layer_orientation(layer):
    if not isinstance(layer, dict):
        return copy.deepcopy(layer)
    editable = {
        key: copy.deepcopy(layer[key])
        for key in ("face", "build_direction", "model", "properties")
        if key in layer
    }
    properties = editable.get("properties")
    if isinstance(properties, dict):
        # Directional constants remain editable; run-time provenance is rebuilt
        # from the material preset and any user adjustments.
        editable["properties"] = {
            key: copy.deepcopy(value)
            for key, value in properties.items()
            if key in LayerProperties.model_fields
        }
    editable["print_configuration"] = copy.deepcopy(
        print_settings_of(layer.get("print_configuration"))
    )
    return editable


def _editable_assignment(assignment):
    if not isinstance(assignment, dict):
        return copy.deepcopy(assignment)
    editable = {
        key: copy.deepcopy(assignment[key])
        for key in ("material", "print_bed_face", "plasticity")
        if key in assignment
    }
    layer = assignment.get("layer_orientation") or {}
    record = assignment.get("print_configuration")
    if record is None:
        record = layer.get("print_configuration")
    editable["print_configuration"] = copy.deepcopy(print_settings_of(record))
    return editable


def editable_physical_from_snapshot(physical_or_snapshot: dict) -> dict:
    """Recover a strict ``DraftPhysical`` from a draft or enriched run input.

    Unknown record metadata and derived run-only values are excluded. Surface
    loads retain their own ids, selections, entered quantities and directions.
    """
    source = copy.deepcopy(physical_or_snapshot)
    editable = {key: source[key] for key in EDITABLE_PHYSICAL_FIELDS if key in source}
    if "layer_orientation" in editable:
        editable["layer_orientation"] = _editable_layer_orientation(
            editable["layer_orientation"]
        )
    assignments = editable.get("assembly_assignments")
    if isinstance(assignments, dict):
        editable["assembly_assignments"] = {
            str(instance): _editable_assignment(assignment)
            for instance, assignment in assignments.items()
        }
    loads = editable.get("loads")
    if isinstance(loads, list):
        editable["loads"] = [
            {
                key: copy.deepcopy(load[key])
                for key in (("id", "kind") if load.get("kind") == "self_weight" else _SURFACE_LOAD_FIELDS)
                if key in load
            }
            if isinstance(load, dict)
            else copy.deepcopy(load)
            for load in loads
        ]

    # Local import avoids a server/workspace module cycle. DraftPhysical is
    # still strict about every editable physical value after this projection.
    from .workspace import DraftPhysical

    return DraftPhysical.model_validate(editable).model_dump(mode="json")
