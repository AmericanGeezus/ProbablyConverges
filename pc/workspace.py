"""Workspace records for the unified client: studies, geometry revisions,
versioned setup drafts, immutable run submissions, and bounded result access.

Storage (clean schema version 1) lives under the injected ``data_dir`` in a
dedicated namespace so it cannot collide with the legacy ``data/studies``
records still served by ``pc.studies``:

    {data_dir}/workspace/studies/{id}.json      study record
    {data_dir}/workspace/geometries/{id}.json   immutable geometry revision
    {data_dir}/workspace/drafts/{id}.json       versioned setup draft
    {data_dir}/workspace/runs/{id}.json         immutable run link + frozen physical
    {data_dir}/workspace/names/{kind}/{id}.json display names for immutable records
    {data_dir}/workspace/run-pairs/{a}.{b}.json compare probe pairings for a run pair
                                                (a, b sorted; never inside run records)

Execution artifacts stay in the existing ``{data_dir}/models`` and
``{data_dir}/runs`` stores; workspace records reference them instead of
duplicating results. Every record carries ``schema_version`` and is written
with the existing atomic ``pc.storage.write_json``. Geometry revisions and
run snapshots have immutable engineering inputs. Study ownership can change
without changing those inputs. Drafts are editable behind an optimistic
``version`` counter (409 on stale saves).
Ids are stable UUID hex strings and timestamps are UTC ISO 8601. This module
never imports ``pc.server`` (circular dependency); its dependencies are
injected at install time:

- ``data_dir``: ``pathlib.Path`` — the application data root
  (``pc.storage.DATA``). Workspace records live under ``data_dir/workspace``;
  disk-backed run/model status and saved results are discovered under
  ``data_dir/runs`` and ``data_dir/models``.
- ``create_model(name, contents) -> {"id": str, "reused": bool}`` —
  ``pc.server.create_model``. Validates STEP bytes (raises ``HTTPException``
  400/413), deduplicates by source hash, stores ``{data_dir}/models/{id}``,
  and launches the import worker. ``reused`` reports an existing import of
  the same source.
- ``run_input_type`` — the ``pc.server.RunInput`` pydantic model class.
  Submission builds one from the frozen draft physical plus the geometry's
  ``model_id`` using ``model_validate``; its validators are the full physical
  contract (solver/load combinations, units, support requirements).
- ``create_run(config, review_restraints=...)`` — ``pc.server._create_run``. Revalidates
  selected CAD faces against the imported model, archives ``model.step`` with
  the run, persists ``{data_dir}/runs/{id}/input.json``, and launches the run
  worker. Raises ``HTTPException`` (400/409/422) on invalid or busy state.
- ``run_status(identifier) -> dict`` — ``pc.server.run_status``: the actual
  disk-backed run status including solver progress. Workspace never invents
  progress.
- ``get_status(kind, identifier) -> {"state", "message", ...}`` —
  ``pc.server.get_status``: disk-backed ``{data_dir}/{kind}/{id}/status.json``
  with dead-process reconciliation; ``kind`` is ``"models"`` or ``"runs"``.
  Raises ``HTTPException`` 404 when artifacts are gone.
- ``lifecycle_lock`` — the server's ``threading.RLock``. Submission reads the
  draft, freezes and validates its physical snapshot, checks for an active
  calculation, calls ``create_run``, and persists the immutable run link
  record in one critical section, so draft edits cannot alter the snapshot
  and concurrent submissions cannot double-start.

One active structural calculation is enforced from disk statuses as well as
process state: a worker that survived a server restart keeps its
``queued``/``running`` status on disk and blocks a second submission until it
finishes or is stopped. Overview and status endpoints likewise discover state
from disk, so a reopened server reports honest launcher state.

Result access stays bounded and task-specific (``pc.result_access``): the
summary endpoint returns the saved summary and available exterior fields with
units. The exterior endpoint returns a bounded surface and one requested field.
Subsequent field requests can reuse the same geometry.
"""

import copy
import datetime
import hashlib
import json
import math
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from contextlib import nullcontext
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import File, Form, Header, HTTPException, Query, UploadFile
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from .result_access import exterior_view
from .result_access.body_peaks import MAX_PEAK_FIELDS, MAX_POINTS_PER_BODY, body_peak_view
from .result_access.exterior import (
    DEFAULT_TRIANGLE_BUDGET,
    MAX_TRIANGLES as MAX_EXTERIOR_TRIANGLES,
    ExteriorBudgetExceeded,
    applied_supports_view,
    check_exterior_budget,
)
from .result_access.fields import EXTERIOR_FIELD_NAMES
from .result_access.metadata import assembly_faces_by_instance, assembly_instance_metadata, read_result_summary, result_summary_payload
from .result_access.section import section_planes
from .result_access.subsections import body_peaks, body_scope, hotspot_triangle_counts, sphere_filter
from .api.part_orientation import PartOrientation
from .mesh_inspection import mesh_inspection_available
from .assembly_connections import BondedParameters, ContactParameters
from .structural_setup import DraftAssignment, Setup, expected_steps, prepared_fields
from .storage import RECORD_ID_PATTERN, RESULT_SUMMARY_FILE, is_valid_record_id, read_json, status, write_json
from .contact_imprint import remap_imprinted_setup
from .face_reference_migration import (
    IMPRINT_POLICIES,
    WORKSHOP_POLICIES,
    migrate_face_references,
)
from .subdivision_setup import patch_preview, remap_setup, restore_setup
from .workspace_deletion import (
    execution_path,
    execution_references,
    purge_deletion,
    recover_workspace_changes,
    stage_workspace_change,
)

SCHEMA_VERSION = 1
SUPPORTED_RESULT_FIELDS = EXTERIOR_FIELD_NAMES
MAX_STEP_BYTES = 50 * 1024 * 1024
ArtifactKind = Literal["studies", "geometries", "drafts", "runs"]
MovableKind = Literal["geometries", "drafts", "runs"]
MOVABLE_KINDS = ("geometries", "drafts", "runs")
NAME_LIMITS = {"studies": 120, "geometries": 200, "drafts": 160, "runs": 120}
# Published run and geometry records are write-once, including their original names.
DISPLAY_NAME_SIDECARS = {"geometries", "runs"}


def uid():
    return uuid.uuid4().hex


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def backfill_draft_lineage(drafts_dir: Path):
    """Older drafts did not record their source. Preserve their edit version and timestamps."""
    for path in drafts_dir.glob("*.json"):
        draft = read_json(path)
        if "copied_from_run_id" not in draft:
            write_json(path, {**draft, "copied_from_run_id": None})


def _clean_name(value, field):
    value = value.strip()
    if not value:
        raise ValueError(f"{field} cannot be blank")
    return value


def _trim_optional_name(value):
    """Trim an optional record name; blank names normalize to null (no name)."""
    if isinstance(value, str):
        value = value.strip()
        return value or None
    return value


def _clean_label_field_ids(values):
    """Trimmed, nonblank, unique label field ids for a probe or pair record.

    ``None`` and ``[]`` stay distinct: ``None`` keeps the legacy/default label
    selection while ``[]`` records an explicit choice of no label fields.
    """
    if values is None:
        return None
    cleaned = [_clean_name(value, "Label field id") for value in values]
    if len(set(cleaned)) != len(cleaned):
        raise ValueError("Label field ids must be unique")
    return cleaned


def _brief_validation(exc):
    parts = []
    for error in exc.errors()[:5]:
        location = ".".join(str(item) for item in error.get("loc", ()) if item != "body")
        parts.append(f"{location}: {error['msg']}" if location else str(error["msg"]))
    return "; ".join(parts)


def clear_changed_face_references(
    physical,
    changed,
    face_map=None,
    face_children=None,
    *,
    edge_map=None,
    instance_map=None,
    source_model_id=None,
    target_model_id=None,
):
    """Drop every setup reference to a face whose identity changed in a workshop revision.

    When `face_map` (unchanged old -> [new]) and/or `face_children` (split planar old -> [new])
    are provided, surviving face IDs are remapped cleanly to the re-exported STEP so unrelated
    selections and rigid part orientations carry through without corrupting IDs or failing
    PartOrientation validation.
    """
    changed_set = {int(face) for face in changed}
    if not changed_set and not face_map:
        return copy.deepcopy(physical), []
    migrated, impact = migrate_face_references(
        physical,
        face_map=face_map,
        changed_faces=changed_set,
        face_children=face_children,
        edge_map=edge_map,
        instance_map=instance_map,
        source_model_id=source_model_id,
        target_model_id=target_model_id,
        policies=WORKSHOP_POLICIES,
    )
    report = [
        {"label": entry["label"], "faces": entry["faces"]}
        for entry in impact["dropped"]
    ]
    return migrated, report


class DraftPhysical(Setup):
    """A structural setup that may await geometry and material selections."""

    material: dict | None = None
    assembly_assignments: dict[str, DraftAssignment] = Field(default_factory=dict)
    layer_orientation: dict | None = None
    part_orientation: PartOrientation | None = None

    @field_validator("assembly_assignments", mode="before")
    @classmethod
    def string_instance_keys(cls, assignments):
        """JSON object keys are strings; normalize any in-process integer IDs."""
        if not isinstance(assignments, dict):
            return assignments
        return {str(instance): assignment for instance, assignment in assignments.items()}


class NewStudy(BaseModel):
    name: str = Field(min_length=1, max_length=120)

    @model_validator(mode="after")
    def clean(self):
        self.name = _clean_name(self.name, "Study name")
        return self


class StudyBaseline(BaseModel):
    model_config = ConfigDict(extra="forbid")

    run_id: str | None = Field(default=None, pattern=RECORD_ID_PATTERN)


class StudyAnnotationAnchor(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["bore", "face", "edge", "point"] = "face"
    face_id: int | None = Field(default=None, ge=0)
    point: list[float] = Field(min_length=3, max_length=3)
    normal: list[float] | None = Field(default=None, min_length=3, max_length=3)

    @field_validator("point", "normal")
    @classmethod
    def check_finite_vec3(cls, value: list[float] | None) -> list[float] | None:
        if value is None:
            return None
        if not all(math.isfinite(c) for c in value):
            raise ValueError("Annotation coordinates must be finite numbers.")
        return value


class StudyAnnotationRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=240)
    color: str = Field(default="#f59e0b", max_length=32)
    symbol: Literal["dot"] = "dot"
    show_description: bool = True
    visible: bool = True
    anchors: dict[str, StudyAnnotationAnchor] = Field(default_factory=dict)


class StudyAnnotationsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    annotations: list[StudyAnnotationRecord] = Field(default_factory=list, max_length=64)


class ExportTemplateRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=120)
    mode: Literal["results", "compare"] = "results"
    settings: dict = Field(default_factory=dict)
    updated: str | None = None


class StudyExportTemplatesUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    export_templates: list[ExportTemplateRecord] = Field(default_factory=list, max_length=64)
    active_export_template_id: str | None = Field(default=None, max_length=80)


class MaterialLook(BaseModel):
    model_config = ConfigDict(extra="forbid")

    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    finish: Literal["matte-plastic", "glossy-plastic", "satin-metal", "polished-aluminum"] | None = None


class MaterialAppearance(BaseModel):
    model_config = ConfigDict(extra="forbid")

    part: MaterialLook | None = None
    instances: dict[Annotated[int, Field(gt=0)], MaterialLook] = Field(default_factory=dict)


class BondedGroupSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    behavior: Literal["bonded"]
    parameters: BondedParameters


class ContactGroupSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    behavior: Literal["contact"]
    parameters: ContactParameters


class ConnectionGroupRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=160)
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    custom: bool = False
    pair_keys: list[str] = Field(default_factory=list)
    settings: Annotated[BondedGroupSettings | ContactGroupSettings, Field(discriminator="behavior")] | None = None


class ConnectionOrganization(BaseModel):
    model_config = ConfigDict(extra="forbid")

    groups: list[ConnectionGroupRecord] = Field(default_factory=list)
    dismissed_pairs: list[str] = Field(default_factory=list)


class DraftUpdate(BaseModel):
    version: int = Field(ge=1)
    name: str | None = Field(default=None, min_length=1, max_length=160)
    physical: DraftPhysical
    material_appearance: MaterialAppearance | None = None
    connection_organization: ConnectionOrganization | None = None

    @model_validator(mode="after")
    def clean(self):
        if self.name is not None:
            self.name = _clean_name(self.name, "Draft name")
        return self


class SubmitRequest(BaseModel):
    version: int = Field(ge=1)
    run_name: str | None = Field(default=None, max_length=120)
    review_restraints: bool = False


class NewSetupRequest(BaseModel):
    geometry_id: str


class ChangeGeometry(NewSetupRequest):
    version: int = Field(ge=1)


class SweepConfigRecord(BaseModel):
    axis: Literal[0, 1, 2] = 2
    measure_axis: Literal[0, 1, 2] | None = None
    measure_sign: Literal[-1, 0, 1] = 0
    color_scale: str | None = Field(default=None, max_length=64)
    color_scale_invert: bool = False
    show_datum_dot: bool = True
    show_max_label: bool = True
    show_avg_label: bool = True
    label_align: Literal["top", "center", "bottom"] = "center"
    mode: Literal["count", "step"] = "count"
    count: int = Field(default=10, ge=2, le=80)
    step_mm: float = Field(default=1.0, gt=0, le=10000)
    sign_mode: Literal["reference", "unsigned"] = "reference"


class ResultProbeFieldRecord(BaseModel):
    """One saved point-probe measurement for a named result field."""

    field_id: str = Field(min_length=1, max_length=80)
    value: float | None = None

    @model_validator(mode="after")
    def clean(self):
        self.field_id = _clean_name(self.field_id, "Field id")
        if self.value is not None and not math.isfinite(self.value):
            raise ValueError("Probe field values must be finite numbers")
        return self


# Optional label-field selection: at most 16 field ids of at most 80 characters
# each, matching ResultProbeFieldRecord.field_id bounds. None is kept distinct
# from [] at the record level (see _clean_label_field_ids).
LabelFieldIds = Annotated[list[Annotated[str, Field(max_length=80)]], Field(max_length=16)] | None


class ResultProbeRecord(BaseModel):
    kind: Literal["point", "sweep"] = "point"
    linked: bool = True
    undeformed: tuple[float, float, float]
    end_undeformed: tuple[float, float, float] | None = None
    end_displacement: tuple[float, float, float] | None = None
    end_face_id: int | None = None
    datum_face_id: int | None = None
    sweep_ref_vector: tuple[float, float, float] | None = None
    sweep_config: SweepConfigRecord | None = None
    color: str | None = Field(default=None, max_length=32)
    # Point-probe refinement. Both fields are optional so probe records saved
    # before they existed keep validating and reading unchanged.
    probe_id: str | None = Field(default=None, max_length=64)
    fields: list[ResultProbeFieldRecord] = Field(default_factory=list, max_length=16)
    # Optional naming and label selection, also defaulted so older probe
    # records keep validating. A blank name stores null (trimmed, max 80).
    # label_field_ids=null keeps the legacy/default label selection while []
    # records an explicit choice of no label fields.
    name: str | None = Field(default=None, max_length=80)
    label_field_ids: LabelFieldIds = None

    @field_validator("name", mode="before")
    @classmethod
    def normalize_name(cls, value):
        return _trim_optional_name(value)

    @model_validator(mode="after")
    def clean_probe(self):
        if self.probe_id is not None:
            self.probe_id = _clean_name(self.probe_id, "Probe id")
        field_ids = [item.field_id for item in self.fields]
        if len(set(field_ids)) != len(field_ids):
            raise ValueError("Probe field ids must be unique within a probe")
        self.label_field_ids = _clean_label_field_ids(self.label_field_ids)
        return self


class ResultProbesUpdate(BaseModel):
    probes: list[ResultProbeRecord] = Field(default_factory=list, max_length=32)

    @model_validator(mode="after")
    def unique_probe_ids(self):
        ids = [item.probe_id for item in self.probes if item.probe_id is not None]
        if len(set(ids)) != len(ids):
            raise ValueError("Point probe ids must be unique within a run")
        return self


class CompareProbePairRecord(BaseModel):
    """One manual baseline/variant probe pairing for a compare view.

    Pairings live in their own run-pair sidecar and are never embedded in the
    individual run probe records they reference, including this record's
    optional name and label selection.
    """

    id: str = Field(min_length=1, max_length=64)
    baseline_run_id: str = Field(min_length=1, max_length=64)
    variant_run_id: str = Field(min_length=1, max_length=64)
    baseline_probe_id: str = Field(min_length=1, max_length=64)
    variant_probe_id: str = Field(min_length=1, max_length=64)
    field_ids: list[str] = Field(default_factory=list, max_length=16)
    color: str | None = Field(default=None, max_length=32)
    # Optional naming and label selection with the probe-record semantics:
    # blank name stores null (trimmed, max 80), label_field_ids=null keeps the
    # legacy/default label selection while [] records an explicit no-label
    # choice. Both default so older pair records keep validating.
    name: str | None = Field(default=None, max_length=80)
    label_field_ids: LabelFieldIds = None

    @field_validator("name", mode="before")
    @classmethod
    def normalize_name(cls, value):
        return _trim_optional_name(value)

    @model_validator(mode="after")
    def clean(self):
        self.id = _clean_name(self.id, "Pair id")
        self.baseline_probe_id = _clean_name(self.baseline_probe_id, "Baseline probe id")
        self.variant_probe_id = _clean_name(self.variant_probe_id, "Variant probe id")
        field_ids = [_clean_name(value, "Field id") for value in self.field_ids]
        if len(set(field_ids)) != len(field_ids):
            raise ValueError("Pair field ids must be unique")
        self.field_ids = field_ids
        self.label_field_ids = _clean_label_field_ids(self.label_field_ids)
        return self


class CompareProbePairsUpdate(BaseModel):
    pairs: list[CompareProbePairRecord] = Field(default_factory=list, max_length=32)

    @model_validator(mode="after")
    def check_participation(self):
        pair_ids = [pair.id for pair in self.pairs]
        if len(set(pair_ids)) != len(pair_ids):
            raise ValueError("Pair ids must be unique")
        # Each probe of a run joins at most one pair, independent of which side
        # of the run pair the record happens to name as baseline.
        joined = set()
        for pair in self.pairs:
            for run_id, probe_id in (
                (pair.baseline_run_id, pair.baseline_probe_id),
                (pair.variant_run_id, pair.variant_probe_id),
            ):
                key = (run_id, probe_id)
                if key in joined:
                    raise ValueError("Each probe can join at most one pair")
                joined.add(key)
        return self


class ArtifactName(BaseModel):
    name: str = Field(min_length=1, max_length=200)

    @model_validator(mode="after")
    def clean(self):
        self.name = _clean_name(self.name, "Name")
        return self


class Destination(BaseModel):
    study_id: str | None = None
    new_study_name: str | None = Field(default=None, min_length=1, max_length=120)

    @model_validator(mode="after")
    def clean_destination(self):
        if self.study_id is not None and self.new_study_name is not None:
            raise ValueError("Choose an existing study or enter a new study name.")
        if self.new_study_name is not None:
            self.new_study_name = _clean_name(self.new_study_name, "Study name")
        return self


class CopyRequest(Destination):
    name: str | None = Field(default=None, min_length=1, max_length=160)
    include_self_weight: bool = False
    geometry_id: str | None = None

    @model_validator(mode="after")
    def clean_name(self):
        if self.name is not None:
            self.name = _clean_name(self.name, "Draft name")
        return self


class ArtifactSelection(BaseModel):
    kind: MovableKind
    id: str
    study_id: str | None = None
    owner_study_id: str | None = None


class DeleteArtifacts(BaseModel):
    artifacts: list[ArtifactSelection] = Field(min_length=1)
    preview: bool = False


class TransferArtifacts(Destination, DeleteArtifacts):
    pass


class SubdivisionRequest(BaseModel):
    version: int = Field(ge=1)
    face: int = Field(ge=1)
    rows: int = Field(ge=1, le=10)
    columns: int = Field(ge=1, le=10)

    @model_validator(mode="after")
    def check_grid(self):
        if self.rows * self.columns == 1:
            raise ValueError("Choose at least two rows or columns.")
        return self


class ApplySubdivision(SubdivisionRequest):
    fixed_cells: list[str] = Field(default_factory=list, max_length=100)
    clear_print_bed: bool = False


class UseSubdivision(BaseModel):
    version: int = Field(ge=1)
    geometry_id: str
    discard_partial_fixed: bool = False


class ImprintConnections(BaseModel):
    version: int = Field(ge=1)


class SectionPlane(BaseModel):
    origin: list[float] = Field(min_length=3, max_length=3)
    normal: list[float] = Field(min_length=3, max_length=3)

    @model_validator(mode="after")
    def check_plane(self):
        if not any(abs(value) > 1e-12 for value in self.normal):
            raise ValueError("A section plane needs a nonzero normal.")
        if not all(math.isfinite(value) for value in [*self.origin, *self.normal]):
            raise ValueError("A section plane needs finite coordinates.")
        return self


class WorkshopTarget(BaseModel):
    point: list[float] = Field(min_length=3, max_length=3)
    source_face_id: int | None = None

    @model_validator(mode="after")
    def check_point(self):
        if not all(math.isfinite(value) for value in self.point):
            raise ValueError("A target face point needs finite coordinates.")
        return self


class WorkshopOperation(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    kind: Literal["plane", "bands", "grid"] = "plane"
    label: str = Field(default="", max_length=120)
    planes: list[SectionPlane] = Field(min_length=1, max_length=40)
    targets: list[WorkshopTarget] = Field(default_factory=list, max_length=200)
    faces: list[int] = Field(default_factory=list, max_length=200)
    recipe: dict[str, Any] | None = None


class WorkshopAssemblyTarget(BaseModel):
    reference_instance_id: int = Field(ge=1)


class WorkshopBodyEdit(BaseModel):
    assembly_target: WorkshopAssemblyTarget
    operations: list[WorkshopOperation] = Field(min_length=1, max_length=25)


class FaceWorkshopRequest(BaseModel):
    version: int = Field(ge=1)
    faces: list[int] = Field(default_factory=list, max_length=200)
    planes: list[SectionPlane] = Field(default_factory=list, max_length=40)
    operations: list[WorkshopOperation] | None = Field(default=None, max_length=25)
    assembly_target: WorkshopAssemblyTarget | None = None
    body_edits: list[WorkshopBodyEdit] | None = Field(default=None, min_length=1)
    part_orientation: PartOrientation | None = None
    source_model_id: str | None = None

    @model_validator(mode="after")
    def check_has_cuts(self):
        if self.body_edits is not None:
            if self.operations is not None or self.assembly_target or self.faces or self.planes:
                raise ValueError("Specify each cut stack with its own body.")
        elif self.operations is not None:
            if not self.operations:
                raise ValueError("Add at least one cut operation.")
        elif not self.planes:
            raise ValueError("Add at least one section plane.")
        return self


class ApplyFaceWorkshop(FaceWorkshopRequest):
    discard_references: bool = False


def install(
    app,
    *,
    data_dir,
    create_model,
    run_input_type,
    create_run,
    run_status,
    get_status,
    lifecycle_lock,
    processes=None,
):
    """Register the workspace API. See the module docstring for what each
    injected callable expects."""
    data_dir = Path(data_dir).resolve()
    root = data_dir / "workspace"
    recover_workspace_changes(data_dir)
    backfill_draft_lineage(root / "drafts")
    lock = threading.RLock()
    summary_backfill_lock = threading.Lock()

    # -- record store -------------------------------------------------------

    def record_path(kind, identifier):
        if not is_valid_record_id(identifier):
            raise HTTPException(404, "Unknown identifier")
        path = root / kind / f"{identifier}.json"
        if not path.exists():
            raise HTTPException(404, "Not found")
        return path

    def load(kind, identifier):
        record = read_json(record_path(kind, identifier))
        if kind in DISPLAY_NAME_SIDECARS:
            try:
                name = read_json(name_path(kind, identifier))
            except FileNotFoundError:
                pass
            else:
                record["name"] = name["name"]
        return record

    def name_path(kind, identifier):
        return root / "names" / kind / f"{identifier}.json"

    def probes_path(run_id):
        return root / "probes" / "runs" / f"{run_id}.json"

    def write_probe_sidecar(path, payload):
        # Windows cannot replace a destination while a concurrent receipt read
        # holds it open. Retry the same atomic write briefly; never fall back
        # to a partial in-place write.
        for attempt in range(5):
            try:
                write_json(path, payload)
                return
            except PermissionError:
                if attempt == 4:
                    raise
                time.sleep(0.01 * (attempt + 1))

    def load_run_probes(run_id):
        try:
            payload = read_json(probes_path(run_id))
        except (FileNotFoundError, ValueError, OSError):
            return []
        probes = payload.get("probes") if isinstance(payload, dict) else None
        return probes if isinstance(probes, list) else []

    def run_pair_path(baseline_run_id, variant_run_id):
        """Canonical unordered run-pair sidecar: sorted run ids in the name."""
        first, second = sorted((baseline_run_id, variant_run_id))
        return root / "run-pairs" / f"{first}.{second}.json"

    def load_run_pairs(baseline_run_id, variant_run_id):
        try:
            payload = read_json(run_pair_path(baseline_run_id, variant_run_id))
        except (FileNotFoundError, ValueError, OSError):
            return []
        pairs = payload.get("pairs") if isinstance(payload, dict) else None
        return pairs if isinstance(pairs, list) else []

    def run_pair_sidecars(run_ids):
        """Saved pair sidecars mentioning any of the given runs."""
        removed = set(run_ids)
        if not removed:
            return []
        folder = root / "run-pairs"
        if not folder.is_dir():
            return []
        stale = []
        for path in sorted(folder.glob("*.json")):
            if removed & set(path.stem.split(".")):
                stale.append(path)
                continue
            try:
                payload = read_json(path)
            except (FileNotFoundError, ValueError, OSError):
                continue
            if isinstance(payload, dict) and removed & {
                payload.get("baseline_run_id"),
                payload.get("variant_run_id"),
            }:
                stale.append(path)
        return stale

    def write_new(kind, identifier, record):
        path = root / kind / f"{identifier}.json"
        if path.exists():
            raise HTTPException(409, "This record already exists and cannot be changed.")
        write_json(path, record)

    def all_records(kind):
        folder = root / kind
        if not folder.is_dir():
            return []
        records = [
            read_json(path)
            for path in sorted(folder.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        ]
        if kind in DISPLAY_NAME_SIDECARS:
            names = {p.stem: read_json(p)["name"] for p in (root / "names" / kind).glob("*.json")}
            for record in records:
                record["name"] = names.get(record["id"], record["name"])
        return records

    # -- disk-backed status ------------------------------------------------

    def disk_status(kind, identifier):
        try:
            return get_status(kind, identifier)
        except HTTPException:
            return {"state": "missing", "message": "Execution artifacts are no longer on disk"}

    def active_runs():
        """Disk-backed active run statuses, keyed by run id."""
        active = {}
        runs_dir = data_dir / "runs"
        if runs_dir.is_dir():
            for entry in runs_dir.iterdir():
                if not (entry / "status.json").exists():
                    continue
                state = disk_status("runs", entry.name)
                if state["state"] in ("queued", "running"):
                    active[entry.name] = state
        return active

    # -- record views (compact; never configs or result arrays) -------------

    def draft_view(record, model_id):
        return {
            "schema_version": record["schema_version"],
            "id": record["id"],
            "study_id": record["study_id"],
            "original_study_id": record.get("original_study_id", record["study_id"]),
            "copied_from_run_id": record.get("copied_from_run_id"),
            "geometry_id": record["geometry_id"],
            "model_id": model_id,
            "name": record["name"],
            "version": record["version"],
            "physical": record["physical"],
            "material_appearance": record.get("material_appearance", {}),
            "connection_organization": record.get("connection_organization", {"groups": [], "dismissed_pairs": []}),
            "probes": load_run_probes(record["id"]),
            "created": record["created"],
            "updated": record["updated"],
        }

    def run_view(record):
        physical = record["physical"]
        settings = prepared_fields(physical)
        material = physical.get("material") or {}
        layer = physical.get("layer_orientation")
        return {
            "schema_version": record["schema_version"],
            "id": record["id"],
            "study_id": record["study_id"],
            "original_study_id": record.get("original_study_id", record["study_id"]),
            "draft_id": record["draft_id"],
            "submitted_via": record.get("submitted_via"),
            "geometry_id": record["geometry_id"],
            "model_id": record["model_id"],
            "name": record["name"],
            "draft_version": record["draft_version"],
            "created": record["created"],
            "physical": copy.deepcopy(physical),
            "material_appearance": record.get("material_appearance", {}),
            "connection_organization": record.get("connection_organization", {"groups": [], "dismissed_pairs": []}),
            "probes": load_run_probes(record["id"]),
            "snapshot": {
                "material": {"id": material.get("id"), "name": material.get("name")},
                "solver": physical.get("solver"),
                "mesh_mm": settings["mesh_mm"],
                "dof_limit": physical.get("dof_limit"),
                "loads": copy.deepcopy(physical["loads"]),
                "steps": copy.deepcopy(physical["steps"]),
                "prescribed_displacements": copy.deepcopy(physical.get("prescribed_displacements", [])),
                "interference_fits": copy.deepcopy(physical.get("interference_fits", [])),
                "load": {
                    "kind": settings["load_kind"],
                    "unit": settings["load_unit"],
                    "amount": settings["amount"],
                    "multiplier": settings["multiplier"],
                    "direction": settings["direction"],
                },
                "self_weight": settings["self_weight"],
                "threads": physical.get("threads"),
                "study_up": physical.get("study_up"),
                "fixed_faces": settings["fixed_faces"],
                "pinned_hole_faces": settings["pinned_hole_faces"],
                "sliding_plane_faces": settings["sliding_plane_faces"],
                "screw_mount": copy.deepcopy(physical.get("screw_mount")),
                "elastic_supports": copy.deepcopy(settings["elastic_supports"]),
                "rigid_stops": copy.deepcopy(settings["rigid_stops"]),
                "point_restraints": copy.deepcopy(physical.get("point_restraints", [])),
                "load_faces": settings["load_faces"],
                "all_load_faces": settings["all_load_faces"],
                "layer_orientation": (
                    {
                        "face": layer.get("face"),
                        "build_direction": layer.get("build_direction"),
                        "model": layer.get("model"),
                    }
                    if isinstance(layer, dict)
                    else None
                ),
                "part_orientation": physical.get("part_orientation"),
            },
        }

    def membership(item, study_id):
        owner = item["study_id"]
        return {
            "study_id": owner,
            "original_study_id": item.get("original_study_id", owner),
            "is_reference": owner != study_id,
        }

    def resolve_study_baseline(study, runs_map, run_states):
        completed = [
            item for item in runs_map.values()
            if run_states.get(item["id"], {}).get("state") == "complete"
        ]
        completed_ids = {item["id"] for item in completed}
        explicit_id = study.get("baseline_run_id")
        if explicit_id and explicit_id in completed_ids:
            return explicit_id, True
        if completed:
            first = min(completed, key=lambda item: (item["created"], item["id"]))
            return first["id"], False
        return None, False

    def study_summary(study, records, model_states, run_states):
        sid = study["id"]
        baseline_run_id, baseline_run_explicit = resolve_study_baseline(study, records["runs"], run_states)
        return {
            "id": sid,
            "name": study["name"],
            "created": study["created"],
            "updated": study["updated"],
            "baseline_run_id": baseline_run_id,
            "baseline_run_explicit": baseline_run_explicit,
            "annotations": list(study.get("annotations") or []),
            "export_templates": list(study.get("export_templates") or []),
            "active_export_template_id": study.get("active_export_template_id"),
            "geometries": [
                {
                    "id": item["id"],
                    **membership(item, sid),
                    "name": item["name"],
                    "model_id": item["model_id"],
                    "created_by_draft_id": item.get("created_by_draft_id"),
                    "subdivision_source_model_id": item.get("subdivision_source_model_id"),
                    "subdivision_face": item.get("subdivision_face"),
                    "workshop_source_model_id": item.get("workshop_source_model_id"),
                    "imprint_source_model_id": item.get("imprint_source_model_id"),
                    "face_workshop": item.get("face_workshop"),
                    "created": item["created"],
                    "import_state": model_states[item["model_id"]],
                }
                for item in sorted(records["geometries"].values(), key=lambda g: g["created"], reverse=True)
            ],
            "drafts": [
                {
                    "id": item["id"],
                    **membership(item, sid),
                    "name": item["name"],
                    "geometry_id": item["geometry_id"],
                    "version": item["version"],
                    "updated": item["updated"],
                }
                for item in sorted(records["drafts"].values(), key=lambda d: d["updated"], reverse=True)
            ],
            "runs": [
                {
                    "id": item["id"],
                    **membership(item, sid),
                    "explicit_reference": item["id"] in study.get("run_references", []),
                    "name": item["name"],
                    "geometry_id": item["geometry_id"],
                    "draft_id": item["draft_id"],
                    "created": item["created"],
                    **run_states[item["id"]],
                }
                for item in sorted(records["runs"].values(), key=lambda r: r["created"], reverse=True)
            ],
        }

    def artifact_records():
        return {
            kind: {item["id"]: item for item in all_records(kind)}
            for kind in MOVABLE_KINDS
        }

    def study_memberships(studies, records):
        memberships = {study["id"]: {kind: {} for kind in MOVABLE_KINDS} for study in studies}
        geometry_by_model = {item["model_id"]: item for item in records["geometries"].values()}
        for kind, items in records.items():
            for item in items.values():
                sid = item["study_id"]
                if sid in memberships:
                    memberships[sid][kind][item["id"]] = item
        for study in studies:
            contents = memberships[study["id"]]
            for run_id in study.get("run_references", []):
                if run_id in records["runs"]:
                    contents["runs"][run_id] = records["runs"][run_id]
            for run in contents["runs"].values():
                if run["draft_id"] in records["drafts"]:
                    contents["drafts"][run["draft_id"]] = records["drafts"][run["draft_id"]]
            for item in [*contents["runs"].values(), *contents["drafts"].values()]:
                geometry_id = item["geometry_id"]
                if geometry_id in records["geometries"]:
                    contents["geometries"][geometry_id] = records["geometries"][geometry_id]
            for item in subdivision_sources(tuple(contents["geometries"].values()), geometry_by_model):
                contents["geometries"][item["id"]] = item
        return memberships

    def subdivision_sources(geometries, geometry_by_model):
        seen = {item["model_id"] for item in geometries}
        for item in geometries:
            source = item.get("subdivision_source_model_id")
            while source and source not in seen:
                seen.add(source)
                parent = geometry_by_model.get(source)
                if parent is None:
                    break
                yield parent
                source = parent.get("subdivision_source_model_id")

    def run_summary_status(run_id):
        status = disk_status("runs", run_id)
        state = status["state"]
        if state == "failed":
            return {"state": state, "failure_reason": status.get("message")}
        if state == "complete":
            try:
                metadata = read_result_summary(data_dir / "runs" / run_id)
                if metadata is not None:
                    exterior = metadata["exterior"]
                    return {"state": state, "result_artifact": {
                        "total_triangle_count": exterior["total_triangle_count"],
                        "point_count": exterior["point_count"],
                        "field_count": len(exterior["fields"]),
                    }}
            except (OSError, ValueError, KeyError, TypeError):
                pass  # A missing summary must not prevent browsing other artifacts.
        return {"state": state}

    def active_job_summaries(run_records, queued_study_jobs):
        by_id = {record["id"]: record for record in run_records}
        jobs = []
        for run_id, state in active_runs().items():
            record = by_id.get(run_id)
            if record is not None:
                jobs.append(
                    {
                        "id": run_id,
                        "study_id": record["study_id"],
                        "draft_id": record["draft_id"],
                        "name": record["name"],
                        "state": state["state"],
                        "message": state.get("message", ""),
                        "created": record["created"],
                    }
                )
            else:
                # An active execution run without a workspace link (for
                # example submitted before this record existed) is still a
                # real job; showing it keeps reopened launcher state honest.
                try:
                    info = read_json(data_dir / "runs" / run_id / "input.json")
                    name = info.get("run_name") or info.get("model_name")
                    created = info.get("created")
                except (OSError, ValueError):
                    name, created = None, None
                jobs.append(
                    {
                        "id": run_id,
                        "study_id": None,
                        "draft_id": None,
                        "name": name,
                        "state": state["state"],
                        "message": state.get("message", ""),
                        "created": created,
                    }
                )
        jobs.extend(queued_study_jobs)
        return sorted(jobs, key=lambda job: job["created"] or "")

    def new_draft_record(
        study_id, geometry_id, name, physical, material_appearance=None, connection_organization=None,
        *, copied_from_run_id=None,
    ):
        stamp = now()
        return {
            "schema_version": SCHEMA_VERSION,
            "id": uid(),
            "study_id": study_id,
            "original_study_id": study_id,
            "copied_from_run_id": copied_from_run_id,
            "geometry_id": geometry_id,
            "name": name,
            "version": 1,
            "physical": physical,
            "material_appearance": material_appearance or {},
            "connection_organization": connection_organization or {"groups": [], "dismissed_pairs": []},
            "created": stamp,
            "updated": stamp,
        }

    # -- routes ------------------------------------------------------------

    def new_study_record(name):
        stamp = now()
        return {
            "schema_version": SCHEMA_VERSION,
            "id": uid(),
            "name": name,
            "created": stamp,
            "updated": stamp,
        }

    def destination(body, default_study=None):
        if body.new_study_name is not None:
            return new_study_record(body.new_study_name), True
        study_id = body.study_id if body.study_id is not None else default_study
        if study_id is None:
            raise HTTPException(422, "Choose a destination study.")
        return load("studies", study_id), False

    def publish_changes(updates, paths=()):
        try:
            return stage_workspace_change(data_dir, paths, updates)
        except OSError as exc:
            raise HTTPException(409, "Could not save the artifact changes. A file may be in use.") from exc

    def change_owner(kind, item, study_id):
        path = record_path(kind, item["id"])
        # Keep the saved content of immutable name records; the display name
        # read by load() may have come from a separate sidecar.
        original = read_json(path)
        return path, {
            **original,
            "original_study_id": original.get("original_study_id", original["study_id"]),
            "study_id": study_id,
        }

    def check_selection_owner(item, record):
        if item.owner_study_id is not None and item.owner_study_id != record["study_id"]:
            raise HTTPException(409, "This artifact now belongs to a different study.")

    def require_owned_selection(item, record):
        check_selection_owner(item, record)
        if item.study_id is not None:
            raise HTTPException(409, "Select the artifact in its owning study.")

    @app.post("/api/workspace/artifacts/move")
    def move_artifacts(body: TransferArtifacts):
        with lock:
            study, is_new = destination(body)
            sid = study["id"]
            records = artifact_records()
            selection = {kind: set() for kind in MOVABLE_KINDS}
            for item in body.artifacts:
                if item.id not in records[item.kind]:
                    raise HTTPException(404, "An artifact was not found.")
                require_owned_selection(item, records[item.kind][item.id])
                selection[item.kind].add(item.id)
            run_ids = selection["runs"]
            for run_id in run_ids:
                draft_id = records["runs"][run_id]["draft_id"]
                if draft_id in records["drafts"]:
                    selection["drafts"].add(draft_id)

            moved = {kind: [] for kind in MOVABLE_KINDS}
            updates = {}
            moved_run_sources = set()
            for kind, ids in selection.items():
                for item_id in sorted(ids):
                    item = records[kind][item_id]
                    if item["study_id"] == sid:
                        continue
                    if kind == "runs":
                        moved_run_sources.add((item["study_id"], item_id))
                    moved[kind].append(item_id)
                    path, record = change_owner(kind, item, sid)
                    updates[path] = record
                    records[kind][item_id] = {**item, "study_id": sid}
            for source_sid, moved_run_id in moved_run_sources:
                source_path = record_path("studies", source_sid)
                if source_path.is_file():
                    source_study = updates.get(source_path) or read_json(source_path)
                    if source_study.get("baseline_run_id") == moved_run_id:
                        updates[source_path] = {**source_study, "baseline_run_id": None, "updated": now()}

            shared = {kind: [] for kind in MOVABLE_KINDS}
            dependent_geometries = {
                records[kind][item_id]["geometry_id"]
                for kind in ("runs", "drafts")
                for item_id in selection[kind]
            }
            geometries = records["geometries"]
            geometry_by_model = {item["model_id"]: item for item in geometries.values()}
            dependent_geometries.update(
                item["id"] for item in subdivision_sources(
                    [geometries[item_id] for item_id in dependent_geometries | selection["geometries"]
                     if item_id in geometries],
                    geometry_by_model,
                )
            )
            shared["geometries"] = sorted(
                item_id for item_id in dependent_geometries
                if item_id in geometries and geometries[item_id]["study_id"] != sid
            )
            study_path = root / "studies" / f"{sid}.json"
            if updates or is_new:
                study["updated"] = now()
                if "run_references" in study:
                    study["run_references"] = [
                        run_id for run_id in study["run_references"] if run_id not in run_ids
                    ]
                updates[study_path] = study
            if not body.preview and updates:
                purge_deletion(publish_changes(updates))
            return {"study_id": None if body.preview and is_new else sid, "moved": moved, "shared": shared}

    def add_references(body, selections):
        with lock:
            runs = {}
            for item in selections:
                run = runs.get(item.id)
                if run is None:
                    run = runs[item.id] = load("runs", item.id)
                require_owned_selection(item, run)
            study, is_new = destination(body)
            sid = study["id"]
            existing = set(study.get("run_references", []))
            added = {
                run["id"] for run in runs.values()
                if run["study_id"] != sid and run["id"] not in existing
            }
            preview = getattr(body, "preview", False)
            if not preview and (added or is_new):
                study["run_references"] = sorted(existing | added)
                study["updated"] = now()
                write_json(root / "studies" / f"{sid}.json", study)
            return {"study_id": None if preview and is_new else sid, "run_ids": sorted(added)}

    @app.post("/api/workspace/artifacts/reference")
    def reference_artifacts(body: TransferArtifacts):
        if any(item.kind != "runs" for item in body.artifacts):
            raise HTTPException(422, "Select runs to add as references.")
        return add_references(body, body.artifacts)

    @app.post("/api/workspace/runs/{run_id}/reference")
    def reference_run(run_id: str, body: Destination):
        selection = ArtifactSelection(kind="runs", id=run_id)
        return {**add_references(body, [selection]), "run_id": run_id}

    def delete_artifacts(selections, *, study_id=None, preview=False):
        # Legacy studies and analyses can also reference the same execution
        # directories. Serialize with their writes and worker launches.
        with lifecycle_lock, getattr(app.state, "study_lock", nullcontext()), lock:
            studies = {item["id"]: item for item in all_records("studies")}
            records = artifact_records()
            removed = {category: set() for category in records}
            updates = {}
            removed_references = []
            references = {
                sid: set(item.get("run_references", [])) for sid, item in studies.items()
            }
            if study_id is not None:
                load("studies", study_id)
                for category, items in records.items():
                    removed[category].update(
                        item["id"] for item in items.values() if item["study_id"] == study_id
                    )
                removed_references.extend(
                    {"study_id": study_id, "run_id": run_id}
                    for run_id in sorted(references.pop(study_id, set()))
                )
            for item in selections:
                if item.id not in records[item.kind]:
                    raise HTTPException(404, "An artifact was not found.")
                check_selection_owner(item, records[item.kind][item.id])
                if item.study_id is None:
                    removed[item.kind].add(item.id)
                    continue
                if item.kind != "runs" or item.id not in references.get(item.study_id, set()):
                    raise HTTPException(409, "This study does not have that run reference.")
                references[item.study_id].remove(item.id)
                removed_references.append({"study_id": item.study_id, "run_id": item.id})

            for sid, linked_runs in references.items():
                if linked_runs & removed["runs"]:
                    raise HTTPException(409, f'Remove the run reference from "{studies[sid]["name"]}" before deleting the run.')
                study_record = studies[sid]
                refs_changed = linked_runs != set(study_record.get("run_references", []))
                baseline_id = study_record.get("baseline_run_id")
                baseline_removed = bool(
                    baseline_id
                    and (
                        baseline_id in removed["runs"]
                        or (
                            baseline_id in records["runs"]
                            and records["runs"][baseline_id]["study_id"] != sid
                            and baseline_id not in linked_runs
                        )
                    )
                )
                if refs_changed or baseline_removed:
                    path = record_path("studies", sid)
                    updated_study = {**study_record, "updated": now()}
                    if refs_changed:
                        updated_study["run_references"] = sorted(linked_runs)
                    if baseline_removed:
                        updated_study["baseline_run_id"] = None
                    updates[path] = updated_study

            surviving_runs = [run for run in records["runs"].values() if run["id"] not in removed["runs"]]
            used_drafts = {run["draft_id"] for run in surviving_runs}
            shared_drafts = removed["drafts"] & used_drafts
            if study_id is None and shared_drafts:
                raise HTTPException(409, "A saved run uses this draft. Delete its runs first.")
            removed["drafts"].difference_update(used_drafts)
            for draft_id in shared_drafts:
                owner = next(run["study_id"] for run in surviving_runs if run["draft_id"] == draft_id)
                path, record = change_owner("drafts", records["drafts"][draft_id], owner)
                updates[path] = record
                records["drafts"][draft_id] = record
            surviving_drafts = [
                draft for draft in records["drafts"].values() if draft["id"] not in removed["drafts"]
            ]
            geometry_users = {item["geometry_id"]: item["study_id"] for item in surviving_runs + surviving_drafts}
            shared_geometries = removed["geometries"] & geometry_users.keys()
            if study_id is None and shared_geometries:
                raise HTTPException(
                    409, "A draft or run uses this geometry revision. Delete those items first."
                )
            removed["geometries"].difference_update(shared_geometries)
            for geometry_id in shared_geometries:
                path, record = change_owner("geometries", records["geometries"][geometry_id], geometry_users[geometry_id])
                updates[path] = record

            model_candidates = {
                item["model_id"] for item in records["geometries"].values()
                if item["id"] in removed["geometries"]
            }
            used_models = {run["model_id"] for run in surviving_runs}
            used_models.update(
                item["model_id"] for item in records["geometries"].values()
                if item["id"] not in removed["geometries"]
            )
            used_models.update(
                item["subdivision_source_model_id"] for item in records["geometries"].values()
                if item["id"] not in removed["geometries"] and item.get("subdivision_source_model_id")
            )
            shared_runs, used_models = execution_references(
                data_dir, removed["runs"], model_candidates, used_models,
                {run["id"]: run["model_id"] for run in records["runs"].values()},
            )
            execution = [
                ("runs", run_id) for run_id in sorted(removed["runs"] - shared_runs)
            ] + [
                ("models", model_id) for model_id in sorted(model_candidates - used_models)
            ]
            # Keep active runs visible in their owning study even when an
            # external reference would protect their execution files.
            active_checks = [
                ("runs", run_id) for run_id in sorted(removed["runs"])
            ] + [target for target in execution if target[0] == "models"]
            for category, artifact_id in active_checks:
                path = execution_path(data_dir, category, artifact_id)
                process = (processes or {}).get((category, artifact_id))
                active = (path / "status.json").is_file() and disk_status(
                    category, artifact_id
                )["state"] in ("queued", "running")
                if active or (process and process.poll() is None):
                    raise HTTPException(
                        409, "Wait for the calculation or geometry import to finish before deleting it."
                    )

            paths = [
                record_path(category, item_id)
                for category in ("runs", "drafts", "geometries")
                for item_id in sorted(removed[category])
            ]
            paths.extend(
                name_path(category, item_id)
                for category in DISPLAY_NAME_SIDECARS
                for item_id in sorted(removed[category])
            )
            paths.extend(probes_path(run_id) for run_id in sorted(removed["runs"]))
            paths.extend(run_pair_sidecars(removed["runs"]))
            paths.extend(execution_path(data_dir, category, item_id) for category, item_id in execution)
            if study_id is not None:
                paths.append(record_path("studies", study_id))
                removed["studies"] = {study_id}
            trash = publish_changes(updates, paths) if not preview else None
        return {
            "deleted": {category: sorted(ids) for category, ids in removed.items()},
            "execution_deleted": {
                kind: [item_id for category, item_id in execution if category == kind]
                for kind in ("runs", "models")
            },
            "removed_references": removed_references,
            "cleanup_pending": trash is not None and not purge_deletion(trash),
        }

    @app.post("/api/workspace/artifacts/delete")
    def delete_selection(body: DeleteArtifacts):
        unique = {
            (item.kind, item.id, item.study_id, item.owner_study_id): item for item in body.artifacts
        }
        return delete_artifacts(unique.values(), preview=body.preview)

    @app.delete("/api/workspace/studies/{study_id}/references/{run_id}")
    def remove_reference(study_id: str, run_id: str):
        return delete_artifacts(
            [ArtifactSelection(kind="runs", id=run_id, study_id=study_id)],
        )

    @app.delete("/api/workspace/studies/{study_id}")
    def delete_study(study_id: str):
        return delete_artifacts([], study_id=study_id)

    @app.delete("/api/workspace/geometries/{geometry_id}")
    def delete_geometry(geometry_id: str):
        return delete_artifacts([ArtifactSelection(kind="geometries", id=geometry_id)])

    @app.delete("/api/workspace/drafts/{draft_id}")
    def delete_draft(draft_id: str):
        return delete_artifacts([ArtifactSelection(kind="drafts", id=draft_id)])

    @app.delete("/api/workspace/runs/{run_id}")
    def delete_run(run_id: str):
        return delete_artifacts([ArtifactSelection(kind="runs", id=run_id)])

    @app.get("/api/workspace")
    def workspace_overview():
        queued = getattr(app.state, "queued_study_jobs", list)()
        with lock:
            studies = all_records("studies")
            records = artifact_records()
            memberships = study_memberships(studies, records)
            model_states = {
                model_id: disk_status("models", model_id)["state"]
                for model_id in {item["model_id"] for item in records["geometries"].values()}
            }
            run_states = {run_id: run_summary_status(run_id) for run_id in records["runs"]}
            summaries = [
                study_summary(study, memberships[study["id"]], model_states, run_states)
                for study in sorted(studies, key=lambda s: s["updated"], reverse=True)
            ]
            jobs = active_job_summaries(records["runs"].values(), queued)
        return {
            "schema_version": SCHEMA_VERSION,
            "artifact_organization": True,
            "studies": summaries,
            "active_jobs": jobs,
        }

    @app.patch("/api/workspace/{kind}/{identifier}/name")
    def rename_artifact(kind: ArtifactKind, identifier: str, body: ArtifactName):
        if len(body.name) > NAME_LIMITS[kind]:
            raise HTTPException(422, f"Use a name of at most {NAME_LIMITS[kind]} characters.")
        with lock:
            record = load(kind, identifier)
            if record["name"] != body.name:
                if kind in DISPLAY_NAME_SIDECARS:
                    write_json(name_path(kind, identifier), {"name": body.name})
                else:
                    write_json(record_path(kind, identifier), {**record, "name": body.name})
        return {"id": identifier, "name": body.name}

    @app.post("/api/workspace/studies")
    def create_study(body: NewStudy):
        record = new_study_record(body.name)
        with lock:
            write_new("studies", record["id"], record)
        return study_summary(record, {kind: {} for kind in MOVABLE_KINDS}, {}, {})

    @app.patch("/api/workspace/studies/{study_id}/baseline")
    def set_study_baseline(study_id: str, body: StudyBaseline):
        with lock:
            study = load("studies", study_id)
            records = artifact_records()
            memberships = study_memberships([study], records)[study_id]
            study_runs = memberships["runs"]
            run_states = {run_id: run_summary_status(run_id) for run_id in study_runs}
            if body.run_id is not None:
                if body.run_id not in study_runs:
                    raise HTTPException(409, "Choose a run that belongs to this study.")
                if run_states.get(body.run_id, {}).get("state") != "complete":
                    raise HTTPException(409, "Only completed runs can be set as the study baseline.")
            updated_study = {**study, "baseline_run_id": body.run_id, "updated": now()}
            write_json(record_path("studies", study_id), updated_study)
            baseline_run_id, baseline_run_explicit = resolve_study_baseline(updated_study, study_runs, run_states)
        return {
            "id": study_id,
            "baseline_run_id": baseline_run_id,
            "baseline_run_explicit": baseline_run_explicit,
        }

    @app.put("/api/workspace/studies/{study_id}/annotations")
    def save_study_annotations(study_id: str, body: StudyAnnotationsUpdate):
        records = [item.model_dump() for item in body.annotations]
        with lock:
            study = load("studies", study_id)
            updated_study = {**study, "annotations": records, "updated": now()}
            write_json(record_path("studies", study_id), updated_study)
        return {"id": study_id, "annotations": records}

    @app.put("/api/workspace/studies/{study_id}/export-templates")
    def save_study_export_templates(study_id: str, body: StudyExportTemplatesUpdate):
        records = [item.model_dump() for item in body.export_templates]
        active_id = body.active_export_template_id
        with lock:
            study = load("studies", study_id)
            updated_study = {
                **study,
                "export_templates": records,
                "active_export_template_id": active_id,
                "updated": now(),
            }
            write_json(record_path("studies", study_id), updated_study)
        return {
            "id": study_id,
            "export_templates": records,
            "active_export_template_id": active_id,
        }

    def ready_study_geometry(study_id, geometry_id):
        study = load("studies", study_id)
        members = study_memberships([study], artifact_records())[study_id]
        geometry = members["geometries"].get(geometry_id)
        if geometry is None:
            raise HTTPException(404, "That geometry is not available in this study.")
        if disk_status("models", geometry["model_id"])["state"] != "complete":
            raise HTTPException(409, "Wait for the geometry import to finish before using it.")
        return members, geometry

    @app.post("/api/workspace/studies/{study_id}/drafts")
    def start_setup(study_id: str, body: NewSetupRequest):
        with lock:
            members, geometry = ready_study_geometry(study_id, body.geometry_id)
            names = {item["name"] for item in members["drafts"].values()}
            number = 1
            while f"Setup {number}" in names:
                number += 1
            draft = new_draft_record(study_id, geometry["id"], f"Setup {number}", DraftPhysical().model_dump())
            write_new("drafts", draft["id"], draft)
            return draft_view(draft, geometry["model_id"])

    @app.post("/api/workspace/studies/{study_id}/geometries/import-only")
    def import_geometry_only(study_id: str, file: UploadFile = File(...)):
        return store_import(study_id, file, None, create_draft=False)

    @app.post("/api/workspace/studies/{study_id}/geometries")
    def add_geometry(
        study_id: str,
        file: UploadFile = File(...),
        name: str | None = Form(default=None, max_length=120),
    ):
        return store_import(study_id, file, name, create_draft=True)

    def store_import(study_id, file, name, *, create_draft):
        geometry_name = ((name or "").strip() or Path(file.filename or "model.step").name)[:200]
        contents = file.file.read(MAX_STEP_BYTES + 1)
        with lifecycle_lock, lock:
            load("studies", study_id)
            imported = create_model(geometry_name, contents)
            geometry = {
                "schema_version": SCHEMA_VERSION,
                "id": uid(),
                "study_id": study_id,
                "original_study_id": study_id,
                "model_id": imported["id"],
                "name": geometry_name,
                "created": now(),
                "reused": bool(imported.get("reused")),
            }
            if not create_draft:
                write_new("geometries", geometry["id"], geometry)
                return {"geometry": geometry, "model_id": imported["id"], "reused": geometry["reused"]}
            draft = new_draft_record(
                study_id, geometry["id"], "Setup 1", DraftPhysical().model_dump()
            )
            write_new("geometries", geometry["id"], geometry)
            write_new("drafts", draft["id"], draft)
        return {
            "geometry": geometry,
            "draft": draft_view(draft, geometry["model_id"]),
            "model_id": geometry["model_id"],
            "reused": geometry["reused"],
        }

    @app.get("/api/workspace/geometries/{geometry_id}/status")
    def geometry_status(geometry_id: str):
        with lock:
            geometry = load("geometries", geometry_id)
        return {
            "schema_version": geometry["schema_version"],
            "id": geometry["id"],
            "study_id": geometry["study_id"],
            "model_id": geometry["model_id"],
            "name": geometry["name"],
            "created": geometry["created"],
            "reused": geometry["reused"],
            "import": disk_status("models", geometry["model_id"]),
        }

    @app.get("/api/workspace/drafts/{draft_id}")
    def get_draft(draft_id: str):
        with lock:
            draft = load("drafts", draft_id)
            geometry = load("geometries", draft["geometry_id"])
        return draft_view(draft, geometry["model_id"])

    @app.put("/api/workspace/drafts/{draft_id}")
    def update_draft(draft_id: str, body: DraftUpdate):
        with lock:
            draft = load("drafts", draft_id)
            if draft["version"] != body.version:
                raise HTTPException(
                    409, "This draft changed elsewhere. Reload it before saving."
                )
            geometry = load("geometries", draft["geometry_id"])
            draft = {
                **draft,
                "name": draft["name"] if body.name is None else body.name,
                "physical": body.physical.model_dump(),
                "version": draft["version"] + 1,
                "updated": now(),
            }
            if body.material_appearance is not None:
                draft["material_appearance"] = body.material_appearance.model_dump(mode="json", exclude_none=True)
            if body.connection_organization is not None:
                draft["connection_organization"] = body.connection_organization.model_dump(mode="json")
            write_json(record_path("drafts", draft_id), draft)
        return draft_view(draft, geometry["model_id"])

    def subdivision_draft(draft_id, version):
        draft = load("drafts", draft_id)
        if draft["version"] != version:
            raise HTTPException(409, "This draft changed elsewhere. Reload it before switching geometry.")
        return draft, load("geometries", draft["geometry_id"])

    def build_subdivision(draft_id, body, staging):
        parent = staging / "source.step"
        with lifecycle_lock, lock:
            _, geometry = subdivision_draft(draft_id, body.version)
            source = execution_path(data_dir, "models", geometry["model_id"])
            if disk_status("models", geometry["model_id"])["state"] != "complete":
                raise HTTPException(409, "Wait until the original STEP is ready.")
            shutil.copyfile(source / "model.step", parent)
        with parent.open("rb") as stream:
            source_hash = hashlib.file_digest(stream, "sha256").hexdigest()
        candidate = staging / "candidate"
        candidate.mkdir()
        try:
            process = subprocess.run(
                [sys.executable, "-m", "pc.face_subdivision", str(parent),
                 str(candidate / "model.step"), str(body.face), str(body.rows), str(body.columns)],
                capture_output=True, text=True, encoding="utf-8", errors="replace",
                timeout=120, check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(503, "The CAD subdivision worker could not finish.") from exc
        if process.returncode:
            detail = process.stderr.strip().splitlines()
            raise HTTPException(422, detail[-1] if detail else "The CAD face could not be subdivided.")
        return candidate, source_hash

    def subdivided_physical(
        draft, mapping, source_model_id, target_model_id, cells=(), *, clear_print_bed=False
    ):
        try:
            physical = draft["physical"]
            layer = physical.get("layer_orientation")
            if clear_print_bed and layer and layer["face"] == mapping["face"]:
                physical = {**physical, "layer_orientation": None}
            physical = remap_setup(physical, mapping, source_model_id, target_model_id, cells)
            return DraftPhysical.model_validate(physical).model_dump()
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    def switch_geometry(draft, geometry, physical, *, connection_organization=None, material_appearance=None):
        updated = {
            **draft,
            "geometry_id": geometry["id"],
            "physical": physical,
            **(
                {"connection_organization": connection_organization}
                if connection_organization is not None
                else {}
            ),
            **(
                {"material_appearance": material_appearance}
                if material_appearance is not None
                else {}
            ),
            "version": draft["version"] + 1,
            "updated": now(),
        }
        path = record_path("drafts", draft["id"])
        write_json(path, updated)
        return draft_view(updated, geometry["model_id"])

    def _carry_over_for_new_geometry(physical_dict, appearance_dict):
        # External STEP imports have no verified face or occurrence correspondence.
        # Face-based selections are cleared; prescribed displacements and
        # interference fits are dropped because their schema requires faces and
        # stale IDs must never survive a geometry switch silently.
        try:
            old = DraftPhysical.model_validate(physical_dict).model_dump()
            loads = [
                load if load["kind"] == "self_weight" else {**load, "faces": [], "offset_load": None}
                for load in old["loads"]
            ]
            physical = DraftPhysical(
                **{key: old[key] for key in (
                    "solver", "material", "analysis", "threads", "dof_limit", "study_up",
                )},
                mesh={"target_mm": old["mesh"]["target_mm"]},
                loads=loads,
                steps=expected_steps({"loads": loads}),
            ).model_dump()
        except ValidationError as exc:
            raise HTTPException(
                422,
                "This setup cannot carry over to a different STEP: " + _brief_validation(exc),
            ) from exc
        appearance = appearance_dict or {}
        material_appearance = {"part": appearance["part"]} if appearance.get("part") else {}
        return physical, material_appearance, {"groups": [], "dismissed_pairs": []}

    @app.post("/api/workspace/drafts/{draft_id}/geometry")
    def change_draft_geometry(draft_id: str, body: ChangeGeometry):
        with lifecycle_lock, lock:
            draft, current = subdivision_draft(draft_id, body.version)
            _, geometry = ready_study_geometry(draft["study_id"], body.geometry_id)
            if current["id"] == geometry["id"]:
                return draft_view(draft, current["model_id"])
            physical, material_appearance, connection_organization = _carry_over_for_new_geometry(
                draft["physical"], draft.get("material_appearance")
            )
            return switch_geometry(
                draft, geometry, physical,
                connection_organization=connection_organization,
                material_appearance=material_appearance,
            )

    def _publish_geometry_revision(
        candidate, geometry, draft, physical, *, connection_organization=None, material_appearance=None
    ):
        """Move a staged model revision into place and publish it atomically.

        The candidate directory becomes the execution artifact before its
        write-once geometry record and the draft's geometry switch. If either
        later write fails, both the record and the directory are rolled back so
        the workspace never references a partially published revision.
        """
        destination = execution_path(data_dir, "models", geometry["model_id"])
        candidate.rename(destination)
        written = False
        try:
            write_new("geometries", geometry["id"], {**geometry, "created_by_draft_id": draft["id"]})
            written = True
            return switch_geometry(
                draft,
                geometry,
                physical,
                connection_organization=connection_organization,
                material_appearance=material_appearance,
            )
        except Exception:
            if written:
                record_path("geometries", geometry["id"]).unlink()
            destination.rename(candidate)
            raise

    def revision_source_matches(geometry, source_hash):
        source = execution_path(data_dir, "models", geometry["model_id"])
        if disk_status("models", geometry["model_id"])["state"] != "complete":
            return False
        with (source / "model.step").open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest() == source_hash

    @app.post("/api/workspace/drafts/{draft_id}/subdivision/preview")
    def preview_subdivision(draft_id: str, body: SubdivisionRequest):
        with tempfile.TemporaryDirectory(prefix=".subdivision-", dir=data_dir) as temp:
            candidate, _ = build_subdivision(draft_id, body, Path(temp))
            model = read_json(candidate / "model.json")
            mapping = read_json(candidate / "subdivision.json")
            return {
                "model": patch_preview(model, mapping["cells"]),
                "cells": mapping["cells"],
            }

    @app.post("/api/workspace/drafts/{draft_id}/subdivision")
    def apply_subdivision(draft_id: str, body: ApplySubdivision):
        with tempfile.TemporaryDirectory(prefix=".subdivision-", dir=data_dir) as temp:
            candidate, source_hash = build_subdivision(draft_id, body, Path(temp))
            model = read_json(candidate / "model.json")
            mapping = read_json(candidate / "subdivision.json")
            with lifecycle_lock, lock:
                draft, prior = subdivision_draft(draft_id, body.version)
                if not revision_source_matches(prior, source_hash):
                    raise HTTPException(409, "The original STEP changed. Reload it before subdividing.")
                created = now()
                model_id, geometry_id = uid(), uid()
                physical = subdivided_physical(
                    draft,
                    mapping,
                    prior["model_id"],
                    model_id,
                    body.fixed_cells,
                    clear_print_bed=body.clear_print_bed,
                )
                name = f"{Path(prior['name']).stem[:150]} - face {body.face} {body.rows}x{body.columns}.step"
                metadata = {"name": name, "created": created}
                geometry = {
                    "schema_version": SCHEMA_VERSION,
                    "id": geometry_id,
                    "study_id": draft["study_id"],
                    "original_study_id": draft["study_id"],
                    "model_id": model_id,
                    "name": name,
                    "created": created,
                    "reused": False,
                    "subdivision_source_model_id": prior["model_id"],
                    "subdivision_face": body.face,
                }
                mapping["source_sha256"] = source_hash
                write_json(candidate / "subdivision.json", mapping)
                write_json(candidate / "metadata.json", metadata)
                write_json(candidate / "model.json", {**model, **metadata})
                status(candidate, "complete", "Ready")
                updated = _publish_geometry_revision(candidate, geometry, draft, physical)
                return {"draft": updated, "geometry": geometry}

    @app.post("/api/workspace/drafts/{draft_id}/subdivision/use")
    def use_subdivision(draft_id: str, body: UseSubdivision):
        with lifecycle_lock, lock:
            draft, prior = subdivision_draft(draft_id, body.version)
            target = load("geometries", body.geometry_id)
            if prior.get("subdivision_source_model_id") == target["model_id"]:
                path = execution_path(data_dir, "models", prior["model_id"])
                mapping = read_json(path / "subdivision.json")
                if not revision_source_matches(target, mapping["source_sha256"]):
                    raise HTTPException(409, "The parent STEP changed since this subdivision was made.")
                try:
                    restored = restore_setup(
                        draft["physical"], mapping, prior["model_id"],
                        target["model_id"], body.discard_partial_fixed,
                    )
                    physical = DraftPhysical.model_validate(restored).model_dump()
                except ValueError as exc:
                    raise HTTPException(422, str(exc)) from exc
                return {"draft": switch_geometry(draft, target, physical), "geometry": target}
            if target.get("subdivision_source_model_id") != prior["model_id"]:
                raise HTTPException(409, "This subdivision was made from a different geometry.")
            path = execution_path(data_dir, "models", target["model_id"])
            mapping = read_json(path / "subdivision.json")
            if not revision_source_matches(prior, mapping["source_sha256"]):
                raise HTTPException(409, "The original STEP changed since this subdivision was made.")
            physical = subdivided_physical(draft, mapping, prior["model_id"], target["model_id"])
            geometry = target if target["study_id"] == draft["study_id"] else next((
                item for item in all_records("geometries")
                if item["study_id"] == draft["study_id"] and item["model_id"] == target["model_id"]
                and item.get("subdivision_source_model_id") == prior["model_id"]
            ), None)
            written = geometry is None
            if written:
                geometry = {
                    **target, "id": uid(), "study_id": draft["study_id"],
                    "original_study_id": draft["study_id"],
                    "created": now(), "reused": True,
                }
                write_new("geometries", geometry["id"], geometry)
            try:
                updated = switch_geometry(draft, geometry, physical)
            except Exception:
                if written:
                    record_path("geometries", geometry["id"]).unlink()
                raise
            return {"draft": updated, "geometry": geometry}

    @app.post("/api/workspace/drafts/{draft_id}/imprint-connections")
    def imprint_connections(draft_id: str, body: ImprintConnections):
        with tempfile.TemporaryDirectory(prefix=".imprint-", dir=data_dir) as temp:
            staging = Path(temp)
            parent = staging / "source.step"
            pairs_path = staging / "pairs.json"
            with lifecycle_lock, lock:
                draft, prior = subdivision_draft(draft_id, body.version)
                connections = draft["physical"].get("connections") or []
                if not connections:
                    raise HTTPException(422, "Configure at least one connection pair before imprinting.")
                source = execution_path(data_dir, "models", prior["model_id"])
                if disk_status("models", prior["model_id"])["state"] != "complete":
                    raise HTTPException(409, "Wait until the original STEP is ready.")
                shutil.copyfile(source / "model.step", parent)
                pairs_payload = [
                    {
                        "primary_instance": conn["primaryFaceRef"]["instance_id"],
                        "primary_face": conn["primaryFaceRef"]["face_id"],
                        "secondary_instance": conn["secondaryFaceRef"]["instance_id"],
                        "secondary_face": conn["secondaryFaceRef"]["face_id"],
                    }
                    for conn in connections
                ]
                write_json(pairs_path, pairs_payload)
            with parent.open("rb") as stream:
                source_hash = hashlib.file_digest(stream, "sha256").hexdigest()
            candidate = staging / "candidate"
            candidate.mkdir()
            try:
                process = subprocess.run(
                    [
                        sys.executable, "-m", "pc.contact_imprint",
                        str(parent), str(candidate / "model.step"), str(pairs_path),
                    ],
                    capture_output=True, text=True, encoding="utf-8", errors="replace",
                    timeout=180, check=False,
                )
            except (OSError, subprocess.TimeoutExpired) as exc:
                raise HTTPException(503, "The CAD imprint worker could not finish.") from exc
            if process.returncode:
                detail = process.stderr.strip().splitlines()
                raise HTTPException(422, detail[-1] if detail else "Contact patches could not be imprinted.")
            model = read_json(candidate / "model.json")
            mapping = read_json(candidate / "imprint.json")
            with lifecycle_lock, lock:
                draft, prior = subdivision_draft(draft_id, body.version)
                if not revision_source_matches(prior, source_hash):
                    raise HTTPException(409, "The original STEP changed. Reload it before imprinting.")
                created = now()
                model_id, geometry_id = uid(), uid()
                try:
                    remapped, impact = migrate_face_references(
                        draft["physical"],
                        face_map=mapping["faces"],
                        instance_map=mapping.get("instances"),
                        edge_map=mapping.get("edges"),
                        pair_faces=mapping.get("pair_faces"),
                        source_model_id=prior["model_id"],
                        target_model_id=model_id,
                        policies=IMPRINT_POLICIES,
                        strict_single=False,
                        clear_dismissed_pairs=True,
                        connection_organization=draft.get("connection_organization"),
                    )
                    physical = DraftPhysical.model_validate(remapped).model_dump()
                except ValueError as exc:
                    raise HTTPException(422, str(exc)) from exc
                name = f"{Path(prior['name']).stem[:150]} - imprinted contacts.step"
                metadata = {"name": name, "created": created}
                geometry = {
                    "schema_version": SCHEMA_VERSION,
                    "id": geometry_id,
                    "study_id": draft["study_id"],
                    "original_study_id": draft["study_id"],
                    "model_id": model_id,
                    "name": name,
                    "created": created,
                    "reused": False,
                    "imprint_source_model_id": prior["model_id"],
                }
                mapping["source_sha256"] = source_hash
                write_json(candidate / "imprint.json", mapping)
                write_json(candidate / "metadata.json", metadata)
                write_json(candidate / "model.json", {**model, **metadata})
                status(candidate, "complete", "Ready")
                updated = _publish_geometry_revision(
                    candidate,
                    geometry,
                    draft,
                    physical,
                    connection_organization=impact.get("connection_organization"),
                )
                return {
                    "draft": updated,
                    "geometry": geometry,
                    "imprinted_count": mapping["imprinted_count"],
                }

    def workshop_source_model(geometry, requested_source_id):
        if requested_source_id is None:
            return geometry["model_id"], False
        expected = geometry.get("workshop_source_model_id")
        if not expected or requested_source_id != expected:
            raise HTTPException(
                409,
                "This revision's parent STEP changed or is no longer linked. Reopen the face workshop.",
            )
        return expected, True

    def _remap_material_appearance(appearance, instance_map):
        if not isinstance(appearance, dict) or not instance_map:
            return None
        instances = appearance.get("instances")
        if not isinstance(instances, dict):
            return None
        remapped = copy.deepcopy(appearance)
        updated_instances = {}
        for inst_id, look in instances.items():
            key = str(inst_id)
            mapped = instance_map.get(key)
            if mapped is None and key.isdigit():
                mapped = instance_map.get(int(key))
            if mapped is not None:
                updated_instances[str(mapped)] = look
        remapped["instances"] = updated_instances
        return remapped

    def read_geometry_face_workshop(geometry):
        source_model_id = geometry.get("workshop_source_model_id")
        if not source_model_id:
            return {"reeditable": False, "source_model_id": None, "operations": []}
        if disk_status("models", source_model_id)["state"] != "complete":
            return {"reeditable": False, "source_model_id": None, "operations": []}
        workshop_path = execution_path(data_dir, "models", geometry["model_id"]) / "workshop.json"
        if not workshop_path.is_file():
            return {"reeditable": False, "source_model_id": None, "operations": []}
        mapping = read_json(workshop_path)
        operations = mapping.get("operations") or []
        if not operations and not mapping.get("body_edits"):
            return {"reeditable": False, "source_model_id": None, "operations": []}
        source_meta_path = execution_path(data_dir, "models", source_model_id) / "metadata.json"
        source_name = (
            read_json(source_meta_path).get("name")
            if source_meta_path.is_file()
            else None
        )
        return {
            "reeditable": True,
            "source_model_id": source_model_id,
            "source_name": source_name,
            "operations": operations,
            "body_edits": mapping.get("body_edits", []),
            **(
                {"assembly_target": mapping["assembly_target"]}
                if mapping.get("assembly_target")
                else {}
            ),
            **(
                {"affected_bodies": mapping["affected_bodies"]}
                if mapping.get("affected_bodies")
                else {}
            ),
        }

    @app.get("/api/workspace/drafts/{draft_id}/face-workshop")
    def get_face_workshop(draft_id: str):
        with lifecycle_lock, lock:
            draft = load("drafts", draft_id)
            geometry = load("geometries", draft["geometry_id"])
            return read_geometry_face_workshop(geometry)

    @app.get("/api/workspace/runs/{run_id}/face-workshop")
    def get_run_face_workshop(run_id: str):
        with lifecycle_lock, lock:
            run = load("runs", run_id)
            geometry = load("geometries", run["geometry_id"])
            return read_geometry_face_workshop(geometry)

    def build_face_workshop(draft_id, body, staging):
        parent = staging / "source.step"
        previous = staging / "previous.step"
        source_instances = None
        with lifecycle_lock, lock:
            _, geometry = subdivision_draft(draft_id, body.version)
            source_model_id, is_reedit = workshop_source_model(geometry, body.source_model_id)
            source = execution_path(data_dir, "models", source_model_id)
            if disk_status("models", source_model_id)["state"] != "complete":
                raise HTTPException(409, "Wait until the original STEP is ready.")
            shutil.copyfile(source / "model.step", parent)
            source_model_json = source / "model.json"
            if source_model_json.is_file():
                source_info = read_json(source_model_json)
                source_instances = (source_info.get("assembly") or {}).get("instances")
            previous_path = None
            if is_reedit:
                current_model_dir = execution_path(data_dir, "models", geometry["model_id"])
                if disk_status("models", geometry["model_id"])["state"] != "complete":
                    raise HTTPException(409, "Wait until the current STEP revision is ready.")
                shutil.copyfile(current_model_dir / "model.step", previous)
                previous_path = str(previous)
        with parent.open("rb") as stream:
            source_hash = hashlib.file_digest(stream, "sha256").hexdigest()
        candidate = staging / "candidate"
        candidate.mkdir()
        spec = staging / "planes.json"
        spec_payload = {
            **({"body_edits": [edit.model_dump() for edit in body.body_edits]} if body.body_edits else {}),
            **({"previous_step": previous_path} if previous_path else {}),
            **({"source_instances": source_instances} if source_instances else {}),
            **({"assembly_target": body.assembly_target.model_dump()} if body.assembly_target is not None else {}),
        }
        if body.operations is not None:
            spec_payload["operations"] = [op.model_dump() for op in body.operations]
        elif body.body_edits is None:
            spec_payload["faces"] = body.faces
            spec_payload["planes"] = [plane.model_dump() for plane in body.planes]
        write_json(spec, spec_payload)
        try:
            process = subprocess.run(
                [sys.executable, "-m", "pc.face_workshop", str(parent),
                 str(candidate / "model.step"), str(spec)],
                capture_output=True, text=True, encoding="utf-8", errors="replace",
                timeout=180, check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise HTTPException(503, "The CAD face workshop could not finish.") from exc
        if process.returncode:
            lines = process.stderr.strip().splitlines()
            for line in reversed(lines):
                if line.startswith("WORKSHOP_ERROR:"):
                    try:
                        parsed = json.loads(line[len("WORKSHOP_ERROR:"):])
                        detail = {
                            "message": parsed.get("message") or "The selected faces could not be sectioned.",
                            "operation_id": parsed.get("operation_id"),
                        }
                        for extra_key in ("body_id", "body_name", "face_id", "ambiguous_bodies", "ambiguous_faces"):
                            if parsed.get(extra_key) is not None:
                                detail[extra_key] = parsed[extra_key]
                        raise HTTPException(422, detail=detail)
                    except json.JSONDecodeError:
                        break
            raise HTTPException(422, lines[-1] if lines else "The selected faces could not be sectioned.")
        return candidate, source_hash, read_json(candidate / "model.json"), read_json(candidate / "workshop.json")

    def workshop_physical_source(draft, body):
        physical = copy.deepcopy(draft["physical"])
        if body.part_orientation is not None:
            physical["part_orientation"] = body.part_orientation.model_dump()
        return physical

    @app.post("/api/workspace/drafts/{draft_id}/face-workshop/preview")
    def preview_face_workshop(draft_id: str, body: FaceWorkshopRequest):
        with tempfile.TemporaryDirectory(prefix=".workshop-", dir=data_dir) as temp:
            _, _, model, mapping = build_face_workshop(draft_id, body, Path(temp))
            draft = load("drafts", draft_id)
            cleared, impact = clear_changed_face_references(
                workshop_physical_source(draft, body),
                mapping["changed_faces"],
                face_map=mapping.get("faces"),
                face_children=mapping.get("face_children"),
                instance_map=mapping.get("instances"),
                edge_map=mapping.get("edges"),
            )
            try:
                DraftPhysical.model_validate(cleared)
                blocking = None
            except ValueError as exc:
                blocking = _brief_validation(exc)
            return {
                "model": model,
                "changed_faces": mapping["changed_faces"],
                "split_faces": mapping["split_faces"],
                "impact": impact,
                "blocking": blocking,
                **(
                    {"affected_bodies": mapping["affected_bodies"]}
                    if mapping.get("affected_bodies")
                    else {}
                ),
            }

    @app.post("/api/workspace/drafts/{draft_id}/face-workshop")
    def apply_face_workshop(draft_id: str, body: ApplyFaceWorkshop):
        with tempfile.TemporaryDirectory(prefix=".workshop-", dir=data_dir) as temp:
            candidate, source_hash, model, mapping = build_face_workshop(draft_id, body, Path(temp))
            with lifecycle_lock, lock:
                draft, prior = subdivision_draft(draft_id, body.version)
                source_model_id, is_reedit = workshop_source_model(prior, body.source_model_id)
                if not revision_source_matches({"model_id": source_model_id}, source_hash):
                    raise HTTPException(409, "The original STEP changed. Reload it before editing faces.")
                created = now()
                model_id, geometry_id = uid(), uid()
                physical, migration = migrate_face_references(
                    workshop_physical_source(draft, body),
                    face_map=mapping.get("faces"),
                    changed_faces=mapping["changed_faces"],
                    face_children=mapping.get("face_children"),
                    instance_map=mapping.get("instances"),
                    edge_map=mapping.get("edges"),
                    source_model_id=prior["model_id"],
                    target_model_id=model_id,
                    policies=WORKSHOP_POLICIES,
                    connection_organization=draft.get("connection_organization"),
                )
                impact = [
                    {"label": entry["label"], "faces": entry["faces"]}
                    for entry in migration["dropped"]
                ]
                if impact and not body.discard_references:
                    raise HTTPException(409, detail={
                        "message": "Review the setup selections this revision would clear.",
                        "impact": impact,
                    })
                try:
                    physical = DraftPhysical.model_validate(physical).model_dump()
                except ValueError as exc:
                    raise HTTPException(
                        422,
                        "This revision would clear required setup items. Remove or reassign them "
                        f"before applying it: {_brief_validation(exc)}",
                    ) from exc
                base_stem = Path(prior["name"]).stem
                if is_reedit:
                    parent_meta = execution_path(data_dir, "models", source_model_id) / "metadata.json"
                    if parent_meta.is_file():
                        base_stem = Path(read_json(parent_meta).get("name") or base_stem).stem
                while base_stem.endswith(" - face workshop"):
                    base_stem = base_stem[: -len(" - face workshop")]
                name = f"{base_stem[:150]} - face workshop.step"
                metadata = {"name": name, "created": created}
                ops = [op for edit in body.body_edits for op in edit.operations] if body.body_edits else body.operations or []
                total_planes = sum(len(op.planes) for op in ops) if ops else len(body.planes)
                scoped_count = sum(len(op.targets) or len(op.faces) for op in ops) if ops else len(body.faces)
                affected_bodies = mapping.get("affected_bodies") or []
                face_workshop_summary = {
                    "operation_count": len(ops) if ops else 1,
                    "plane_count": total_planes,
                    "changed_face_count": mapping.get("parent_changed_count", len(mapping["changed_faces"])),
                    "split_face_count": len(mapping["split_faces"]),
                    "scoped_face_count": scoped_count,
                }
                if affected_bodies:
                    face_workshop_summary["affected_bodies"] = [
                        {
                            "name": entry["name"],
                            "instance_count": entry["instance_count"],
                        }
                        for entry in affected_bodies
                    ]
                    face_workshop_summary["affected_instance_count"] = sum(
                        entry["instance_count"] for entry in affected_bodies
                    )
                geometry = {
                    "schema_version": SCHEMA_VERSION,
                    "id": geometry_id,
                    "study_id": draft["study_id"],
                    "original_study_id": draft["study_id"],
                    "model_id": model_id,
                    "name": name,
                    "created": created,
                    "reused": False,
                    "workshop_source_model_id": source_model_id,
                    "face_workshop": face_workshop_summary,
                }
                mapping["source_model_id"] = source_model_id
                mapping["source_sha256"] = source_hash
                write_json(candidate / "workshop.json", mapping)
                write_json(candidate / "metadata.json", metadata)
                write_json(candidate / "model.json", {**model, **metadata})
                status(candidate, "complete", "Ready")
                updated = _publish_geometry_revision(
                    candidate,
                    geometry,
                    draft,
                    physical,
                    connection_organization=migration.get("connection_organization"),
                    material_appearance=_remap_material_appearance(
                        draft.get("material_appearance"), mapping.get("instances"),
                    ),
                )
                return {"draft": updated, "geometry": geometry, "impact": impact}

    @app.post("/api/workspace/drafts/{draft_id}/submit")
    def submit_draft(draft_id: str, body: SubmitRequest,
                     submitted_via: str | None = Header(None, alias="X-ProbablyConverges-Client")):
        # One critical section: the snapshot is read, frozen, validated,
        # checked against active work, submitted, and linked atomically with
        # respect to draft edits and competing submissions.
        with lifecycle_lock, lock:
            draft = load("drafts", draft_id)
            if draft["version"] != body.version:
                raise HTTPException(
                    409, "This draft changed elsewhere. Reload it before submitting."
                )
            geometry = load("geometries", draft["geometry_id"])
            model_id = geometry["model_id"]
            physical = copy.deepcopy(draft["physical"])
            run_name = ((body.run_name or "").strip() or draft["name"])[:120]
            busy = sorted(active_runs())
            defer = bool(busy) or bool(getattr(app.state, "study_jobs_active", lambda: False)())
            try:
                config = run_input_type.model_validate(
                    {"model_id": model_id, "run_name": run_name, **physical}
                )
            except ValidationError as exc:
                raise HTTPException(
                    422,
                    "The draft setup is not complete or valid enough to run: "
                    + _brief_validation(exc),
                ) from exc
            created = create_run(
                config,
                review_restraints=body.review_restraints,
                **({"defer_launch": True} if defer else {}),
            )
            if "id" not in created:
                return created
            record = {
                "schema_version": SCHEMA_VERSION,
                "id": created["id"],
                "study_id": draft["study_id"],
                "original_study_id": draft["study_id"],
                "draft_id": draft["id"],
                "geometry_id": draft["geometry_id"],
                "model_id": model_id,
                "name": run_name,
                "draft_version": draft["version"],
                "physical": physical,
                "material_appearance": draft.get("material_appearance", {}),
                "connection_organization": draft.get("connection_organization", {"groups": [], "dismissed_pairs": []}),
                "created": now(),
            }
            if submitted_via:
                record["submitted_via"] = submitted_via
            try:
                write_new("runs", record["id"], record)
            except Exception:
                # The run snapshot is already durable; if its workspace link
                # cannot be written, a deferred (not yet launched) attempt
                # must not strand an orphaned queued run. An immediately
                # launched worker owns its directory and is left alone.
                if defer:
                    shutil.rmtree(data_dir / "runs" / created["id"], ignore_errors=True)
                raise
            return {**run_view(record), "queued": defer}

    @app.get("/api/workspace/runs/{run_id}")
    def get_run(run_id: str):
        with lock:
            record = load("runs", run_id)
        # The worker input is the same immutable physical snapshot enriched by
        # the existing adapter validation (canonical directional constants,
        # provenance, and derived values such as layer_orientation.bed_point).
        # Fall back to the write-once draft snapshot only if it is unavailable.
        try:
            canonical = read_json(data_dir / "runs" / run_id / "input.json")
            record = {**record, "physical": canonical}
        except (OSError, ValueError):
            pass
        state = disk_status("runs", run_id)["state"]
        return {
            **run_view(record),
            "state": state,
            "mesh_inspection_available": state == "complete"
            and mesh_inspection_available(data_dir / "runs" / run_id, state),
        }

    @app.put("/api/workspace/runs/{run_id}/probes")
    def save_run_probes(run_id: str, body: ResultProbesUpdate):
        with lock:
            record_path("runs", run_id)
            path = probes_path(run_id)
            serialized = [item.model_dump(mode="json") for item in body.probes]
            if serialized:
                write_probe_sidecar(path, {"probes": serialized})
            elif path.exists():
                path.unlink()
        return {"probes": serialized}

    def check_run_pair(baseline_run_id, variant_run_id):
        if baseline_run_id == variant_run_id:
            raise HTTPException(422, "Compare two different runs.")
        load("runs", baseline_run_id)
        load("runs", variant_run_id)

    @app.get("/api/workspace/run-pairs/{baseline_run_id}/{variant_run_id}/probes")
    def compare_probe_pairs(baseline_run_id: str, variant_run_id: str):
        with lock:
            check_run_pair(baseline_run_id, variant_run_id)
            pairs = load_run_pairs(baseline_run_id, variant_run_id)
        return {"pairs": pairs}

    @app.put("/api/workspace/run-pairs/{baseline_run_id}/{variant_run_id}/probes")
    def save_compare_probe_pairs(
        baseline_run_id: str, variant_run_id: str, body: CompareProbePairsUpdate
    ):
        with lock:
            check_run_pair(baseline_run_id, variant_run_id)
            expected = {baseline_run_id, variant_run_id}
            for pair in body.pairs:
                if {pair.baseline_run_id, pair.variant_run_id} != expected:
                    raise HTTPException(
                        422, "Each pair must reference the two compared runs."
                    )
            serialized = [item.model_dump(mode="json") for item in body.pairs]
            path = run_pair_path(baseline_run_id, variant_run_id)
            if serialized:
                first, second = sorted(expected)
                write_probe_sidecar(
                    path,
                    {"baseline_run_id": first, "variant_run_id": second, "pairs": serialized},
                )
            elif path.exists():
                path.unlink()
        return {"pairs": serialized}

    @app.get("/api/workspace/runs/{run_id}/status")
    def get_run_status(run_id: str):
        with lock:
            record = load("runs", run_id)
        return {
            "id": record["id"],
            "study_id": record["study_id"],
            "original_study_id": record.get("original_study_id", record["study_id"]),
            "draft_id": record["draft_id"],
            "geometry_id": record["geometry_id"],
            **run_status(run_id),
        }

    @app.post("/api/workspace/runs/{run_id}/copy")
    def copy_run(run_id: str, body: CopyRequest | None = None):
        # A copy has independent physical settings and shares the geometry
        # revision referenced by the frozen submission.
        with lock:
            record = load("runs", run_id)
            geometry = load("geometries", record["geometry_id"])
            body = body or CopyRequest()
            study, is_new = destination(body, record["study_id"])
            source = record.get("physical")
            if source is None:
                try:
                    source = read_json(data_dir / "runs" / run_id / "input.json")
                except (OSError, ValueError) as exc:
                    raise HTTPException(409, "The run's submitted setup is unavailable.") from exc
            from .run_snapshot import editable_physical_from_snapshot

            try:
                physical = editable_physical_from_snapshot(source)
            except ValidationError as exc:
                raise HTTPException(
                    422,
                    "The run's setup cannot be copied into an editable draft: "
                    + _brief_validation(exc),
                ) from exc
            if body.include_self_weight and not any(load["kind"] == "self_weight" for load in physical["loads"]):
                ids = {load["id"] for load in physical["loads"]}
                gravity_id = "G"
                suffix = 2
                while gravity_id in ids:
                    gravity_id = f"G{suffix}"
                    suffix += 1
                physical["loads"].append({"id": gravity_id, "kind": "self_weight"})
                physical["steps"][-1]["load_ids"].append(gravity_id)
            target_geometry_id = record["geometry_id"]
            material_appearance = copy.deepcopy(record.get("material_appearance", {}))
            connection_organization = copy.deepcopy(
                record.get("connection_organization", {"groups": [], "dismissed_pairs": []})
            )
            if body.geometry_id and body.geometry_id != record["geometry_id"]:
                if is_new:
                    raise HTTPException(409, "Import the geometry into the new study before copying onto it.")
                _, geometry = ready_study_geometry(study["id"], body.geometry_id)
                target_geometry_id = geometry["id"]
                physical, material_appearance, connection_organization = _carry_over_for_new_geometry(
                    physical, material_appearance
                )
            draft = new_draft_record(
                study["id"],
                target_geometry_id,
                body.name or f'{record["name"]} copy'[:160],
                physical,
                material_appearance,
                connection_organization,
                copied_from_run_id=run_id,
            )
            if is_new:
                purge_deletion(publish_changes({
                    root / "studies" / f'{study["id"]}.json': study,
                    root / "drafts" / f'{draft["id"]}.json': draft,
                }))
            else:
                write_new("drafts", draft["id"], draft)
        return draft_view(draft, geometry["model_id"])

    def result_folder(run_id):
        with lock:
            load("runs", run_id)
        return execution_path(data_dir, "runs", run_id)

    def saved_result(folder):
        try:
            return read_json(folder / "result.json")
        except FileNotFoundError as exc:
            raise HTTPException(409, "Result is not ready") from exc
        except (OSError, ValueError) as exc:
            raise HTTPException(500, "The saved result could not be read") from exc

    def assembly_face_ids(run_id):
        with lock:
            run = load("runs", run_id)
            return assembly_faces_by_instance(execution_path(data_dir, "models", run["model_id"]))

    def saved_summary(folder):
        try:
            return read_result_summary(folder)
        except (OSError, ValueError) as exc:
            raise HTTPException(500, "The saved result summary could not be read") from exc

    @app.get("/api/workspace/runs/{run_id}/result/generated-hardware")
    def generated_hardware(run_id: str):
        from .result_access.generated_hardware import FILE_NAME, hardware_surfaces

        folder = result_folder(run_id)
        summary = saved_summary(folder)
        mount = (summary or {}).get("summary", {}).get("screw_mount")
        if not mount:
            raise HTTPException(404, "This run has no generated hardware.")
        try:
            artifact = folder / FILE_NAME
            bodies = read_json(artifact) if artifact.is_file() else []
            if not bodies or any(body["role"] != "screw" or "head_point_start" not in body for body in bodies):
                bodies = hardware_surfaces(mount)
        except (OSError, ValueError) as exc:
            raise HTTPException(409, "The generated hardware geometry could not be read.") from exc
        return {"bodies": bodies}

    def backfill_result_summary(run_id, folder):
        # Older immutable runs pay the full read once, on demand. Keep it
        # outside the workspace lock and serialize only missing-summary reads.
        with summary_backfill_lock:
            payload = saved_summary(folder)
            if payload is not None:
                return payload
            if disk_status("runs", run_id)["state"] != "complete":
                raise HTTPException(409, "Result is not ready")
            with lock:
                run = load("runs", run_id)
            model_folder = execution_path(data_dir, "models", run["model_id"])
            payload = result_summary_payload(saved_result(folder), model_folder=model_folder)
            with lock:
                load("runs", run_id)
                write_json(folder / RESULT_SUMMARY_FILE, payload)
            return payload

    def preflight_exterior(folder, scope, unlimited, max_triangles, *, field=None):
        if scope != "full" or unlimited:
            return
        metadata = saved_summary(folder)
        if metadata is None:
            return  # The full result reader handles runs with no summary yet.
        if field is not None:
            if all(item["name"] != field for item in metadata["exterior"]["fields"]):
                raise HTTPException(409, f"The saved result does not contain the {field} field")
        elif not (metadata["summary"].get("applied_fixed_supports") or {}).get("face_ids"):
            raise HTTPException(409, "This run has no recorded applied fixed supports.")
        check_exterior_budget(metadata["exterior"]["total_triangle_count"], max_triangles)

    def exterior_scope(run_id, result, scope, planes, hotspots, radius, selected_bodies):
        summary = result.get("summary", {})
        try:
            if scope == "section":
                return {"planes": section_planes(planes)}
            if scope in ("printed", "hotspot", "radius", "bodies"):
                faces = assembly_face_ids(run_id) if summary.get("assembly") else {}
                if summary.get("assembly") and not faces:
                    raise ValueError("The saved assembly face map is unavailable.")
                if scope == "radius":
                    return {"region_filter": sphere_filter(hotspots, radius, faces)}
                if scope == "bodies":
                    bodies = set(selected_bodies)
                    if not bodies or not bodies <= faces.keys():
                        raise ValueError("Choose bodies from the saved assembly.")
                else:
                    bodies = body_scope(summary, scope)
                return {"face_filter": {face for body in bodies for face in faces.get(body, ())}}
            if scope != "full":
                raise ValueError("Unrecognized exterior subsection.")
            return {}
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.get("/api/workspace/runs/{run_id}/result/hotspots")
    def result_hotspots(run_id: str, radius: float | None = Query(default=None, gt=0)):
        result = saved_result(result_folder(run_id))
        faces = assembly_face_ids(run_id) if result.get("summary", {}).get("assembly") else {}
        if result.get("summary", {}).get("assembly") and not faces:
            raise HTTPException(409, "The saved assembly face map is unavailable.")
        peaks = body_peaks(result, faces)
        if radius is None:
            return {"peaks": peaks}
        try:
            counts = hotspot_triangle_counts(result, peaks, radius, faces)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return {"radius": radius, "peaks": [{**peak, "triangles": counts[peak["body"]]} for peak in peaks]}

    @app.get("/api/workspace/runs/{run_id}/result/body-peaks")
    def result_body_peaks(
        run_id: str,
        field: list[str] = Query(default=[], max_length=MAX_PEAK_FIELDS),
        n: int = Query(default=5, ge=1, le=MAX_POINTS_PER_BODY),
        body: list[int] = Query(default=[], max_length=1000),
    ):
        folder = result_folder(run_id)
        if disk_status("runs", run_id)["state"] != "complete":
            raise HTTPException(409, "Result is not ready")
        try:
            summary = backfill_result_summary(run_id, folder)["summary"]
            config = read_json(folder / "input.json")
            with lock:
                run = load("runs", run_id)
            model_folder = execution_path(data_dir, "models", run["model_id"])
            payload = body_peak_view(folder, summary, config, model_folder, field, n, body)
            return {"schema_version": SCHEMA_VERSION, "id": run_id, **payload}
        except FileNotFoundError as exc:
            raise HTTPException(409, "Raw solver samples are unavailable for this run.") from exc
        except (OSError, ValueError) as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.get("/api/workspace/runs/{run_id}/result/summary")
    def result_summary(run_id: str):
        folder = result_folder(run_id)
        try:
            payload = saved_summary(folder)
            if payload is None:
                payload = backfill_result_summary(run_id, folder)
            if isinstance(payload.get("summary"), dict) and "solver_progress" not in payload["summary"]:
                from .fem_progress import read_or_build_solver_progress
                try:
                    saved_progress = read_or_build_solver_progress(folder)
                except (OSError, ValueError, OverflowError):
                    saved_progress = None
                if saved_progress is not None:
                    payload = {**payload, "summary": {**payload["summary"], "solver_progress": saved_progress}}
            if payload["summary"].get("assembly"):
                with lock:
                    run = load("runs", run_id)
                payload["assembly_instances"] = assembly_instance_metadata(
                    execution_path(data_dir, "models", run["model_id"])
                )
            payload["exterior"].update(
                default_triangle_budget=DEFAULT_TRIANGLE_BUDGET,
                max_triangle_budget=MAX_EXTERIOR_TRIANGLES,
            )
            return {"schema_version": SCHEMA_VERSION, "id": run_id, **payload}
        except (OSError, ValueError) as exc:
            raise HTTPException(500, str(exc)) from exc

    @app.get("/api/workspace/runs/{run_id}/result/exterior")
    def result_exterior(
        run_id: str,
        field: str = "displacement",
        max_triangles: int = DEFAULT_TRIANGLE_BUDGET,
        include_geometry: bool = True,
        unlimited: bool = False,
        scope: str = "full",
        plane: list[str] = Query(default=[], max_length=3),
        hotspot: list[str] = Query(default=[]),
        radius: float = 0,
        body: list[int] = Query(default=[]),
    ):
        if field not in SUPPORTED_RESULT_FIELDS:
            raise HTTPException(
                400,
                f"Unsupported result field {field!r}; "
                f"choose one of {', '.join(SUPPORTED_RESULT_FIELDS)}.",
            )
        if isinstance(max_triangles, bool) or not isinstance(max_triangles, int):
            raise HTTPException(400, "max_triangles must be an integer")
        if not 1 <= max_triangles <= MAX_EXTERIOR_TRIANGLES:
            raise HTTPException(400, f"max_triangles must be between 1 and {MAX_EXTERIOR_TRIANGLES}")
        folder = result_folder(run_id)
        try:
            preflight_exterior(folder, scope, unlimited, max_triangles, field=field)
            result = saved_result(folder)
            if field not in result:
                raise HTTPException(409, f"The saved result does not contain the {field} field")
            options = exterior_scope(run_id, result, scope, plane, hotspot, radius, body)
            return {
                "schema_version": SCHEMA_VERSION,
                "id": run_id,
                **exterior_view(result, field, None if unlimited else max_triangles,
                                include_geometry=include_geometry, **options),
            }
        except ExteriorBudgetExceeded as exc:
            raise HTTPException(413, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(500, str(exc)) from exc

    @app.get("/api/workspace/runs/{run_id}/result/applied-supports")
    def result_applied_supports(
        run_id: str,
        max_triangles: int = Query(DEFAULT_TRIANGLE_BUDGET, ge=1, le=MAX_EXTERIOR_TRIANGLES),
        unlimited: bool = False,
        scope: str = "full",
        plane: list[str] = Query(default=[], max_length=3),
        hotspot: list[str] = Query(default=[]),
        radius: float = 0,
        body: list[int] = Query(default=[]),
    ):
        folder = result_folder(run_id)
        try:
            preflight_exterior(folder, scope, unlimited, max_triangles)
            result = saved_result(folder)
            options = exterior_scope(run_id, result, scope, plane, hotspot, radius, body)
            return applied_supports_view(result, None if unlimited else max_triangles, **options)
        except ExteriorBudgetExceeded as exc:
            raise HTTPException(413, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
