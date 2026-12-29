import os
import datetime
import hashlib
import json
import re
import subprocess
import sys
import time
import uuid
import threading
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal
import numpy as np
from fastapi import FastAPI, HTTPException, Request, BackgroundTasks
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware
from pydantic import BaseModel, Field, ConfigDict, model_validator
from . import __version__
from .storage import (
    ROOT,
    DATA,
    RECORD_ID_PATTERN,
    begin_run_attempt,
    discard_run_attempt,
    display_name,
    is_run_attempt,
    is_valid_record_id,
    read_json,
    write_json,
    status,
)
from .report import render_report
from .units import units_payload
from .mesh_inspection import (
    INSPECTION_FILE,
    LEGACY_INSPECTION_FILE,
    inspect_saved_mesh,
    mesh_inspection_available,
)
from .calculix import capability as calculix_capability
from .palettes import registry as palette_registry
from .api.part_orientation import PartOrientation, oriented_info
from .assembly_connections import validate_connections
from .assembly_fasteners import DEFAULT_PRELOAD_BASIS
from .provenance import Provenance
from .print_configuration import PrintConfiguration, configuration_record
from .solver_compatibility import (
    compatibility_payload,
    solver_supports,
    validate_solver_compatibility,
)
from .prescribed_displacement import enabled_prescribed_displacements
from .structural_setup import SelfWeight, Setup, SurfaceLoad, analysis_modes, loaded_faces, support_fields
from .wall_clamp import ScrewMount, find_matching_screws, preview_screw_geometry

app = FastAPI(title="ProbablyConverges", version=__version__)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "[::1]"])
processes = {}
lifecycle_lock = threading.RLock()
worker_exit_lock = threading.Lock()
shutting_down = False


@app.get("/api/palettes")
def palette_catalog(request: Request):
    catalog = palette_registry.catalog(refresh=True)
    etag = '"' + catalog["revision"] + '"'
    headers = {"ETag": etag, "Cache-Control": "no-cache"}
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(
        json.dumps(catalog, allow_nan=False), media_type="application/json", headers=headers
    )


@app.middleware("http")
async def local_writes(request: Request, call_next):
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin")
        expected = f"{request.url.scheme}://{request.headers.get('host')}"
        if origin and origin != expected:
            return HTMLResponse("Cross-origin writes are disabled", status_code=403)
    return await call_next(request)


@app.middleware("http")
async def revalidate_client_assets(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if request.method in ("GET", "HEAD") and not path.startswith(("/api/", "/vendor/")):
        if path == "/" or Path(path).suffix.lower() in (".js", ".css", ".html", ".json"):
            # Keep conditional ETag/Last-Modified caching, but don't let native
            # JS/JSON module imports reuse a heuristically fresh, obsolete contract.
            response.headers["Cache-Control"] = "no-cache"
    return response


def folder(kind, identifier):
    if not is_valid_record_id(identifier):
        raise HTTPException(404, "Unknown identifier")
    path = DATA / kind / identifier
    if not path.is_dir():
        raise HTTPException(404, "Not found")
    return path


QUEUED_MARKER = ".queued"


def queued_runs():
    """Disk-backed queued workspace runs waiting for the single solver slot."""
    waiting = []
    runs_dir = DATA / "runs"
    if not runs_dir.is_dir():
        return waiting
    for entry in runs_dir.iterdir():
        marker = entry / QUEUED_MARKER
        if not marker.is_file() or not (entry / "status.json").is_file():
            continue
        proc = processes.get(("runs", entry.name))
        if proc and proc.poll() is None:
            continue
        try:
            state = read_json(entry / "status.json")
            meta = read_json(marker)
        except (OSError, ValueError):
            continue
        if state.get("state") == "queued":
            waiting.append((meta.get("created") or "", entry.name))
    return sorted(waiting)


def has_external_active_run():
    """True if an unqueued run on disk is still running/queued (e.g. survived a restart)."""
    runs_dir = DATA / "runs"
    if not runs_dir.is_dir():
        return False
    for entry in runs_dir.iterdir():
        if (entry / QUEUED_MARKER).is_file() or not (entry / "status.json").is_file():
            continue
        proc = processes.get(("runs", entry.name))
        if proc and proc.poll() is None:
            return True
        try:
            state = get_status("runs", entry.name)
        except HTTPException:
            continue
        if state.get("state") in ("queued", "running"):
            return True
    return False


def launch_queued_run(identifier):
    """Promote one disk-queued workspace run to a live worker under lifecycle_lock."""
    with lifecycle_lock:
        if shutting_down:
            return False
        path = DATA / "runs" / identifier
        marker = path / QUEUED_MARKER
        if not marker.is_file() or not (path / "status.json").is_file():
            return False
        if read_json(path / "status.json").get("state") != "queued":
            marker.unlink(missing_ok=True)
            return False
        marker.unlink(missing_ok=True)
        launch_run_worker(identifier)
        return True


def launch_run_worker(identifier):
    write_json(DATA / "runs" / identifier / "worker-start.json", {"started_unix": time.time()})
    launch("runs", identifier)


def dispatch_queued_runs():
    """Promote one disk-queued run when no calculation owns the solver slot."""
    with lifecycle_lock:
        if shutting_down or has_external_active_run():
            return
        if any(proc.poll() is None for (kind, _), proc in processes.items() if kind == "runs"):
            return
        waiting = queued_runs()
        if waiting:
            launch_queued_run(waiting[0][1])


@app.on_event("startup")
def start_run_queue():
    def loop():
        while not shutting_down:
            try:
                dispatch_queued_runs()
            except Exception:
                import logging

                logging.exception("Run queue dispatch failed")
            time.sleep(1)

    threading.Thread(target=loop, name="run-queue", daemon=True).start()


def launch(kind, identifier):
    with lifecycle_lock:
        if shutting_down:
            raise HTTPException(
                409, "The application is shutting down. Restart it to begin a new study."
            )
        path = DATA / kind / identifier
        status(path, "queued", "Waiting for worker")
        with (path / "worker.log").open("wb") as log:
            process = subprocess.Popen(
                [sys.executable, "-m", "pc.worker", kind, identifier],
                cwd=ROOT,
                stdout=log,
                stderr=subprocess.STDOUT,
                start_new_session=os.name != "nt",
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        processes[(kind, identifier)] = process


def get_status(kind, identifier):
    path = folder(kind, identifier)
    state = read_json(path / "status.json")
    proc = processes.get((kind, identifier))
    if proc and proc.poll() is not None and state["state"] in ("running", "queued"):
        with worker_exit_lock:
            state = read_json(path / "status.json")
            if state["state"] in ("running", "queued"):
                status(path, "failed", "Worker stopped unexpectedly. See the run log.")
                state = read_json(path / "status.json")
    return state


@app.get("/api/lifecycle")
def lifecycle():
    with lifecycle_lock:
        active = [
            {"kind": kind, "id": identifier}
            for (kind, identifier), proc in processes.items()
            if proc.poll() is None
        ]
        seen_runs = {item["id"] for item in active if item["kind"] == "runs"}
        for _, run_id in queued_runs():
            if run_id not in seen_runs:
                active.append({"kind": "runs", "id": run_id, "state": "queued"})
        if getattr(app.state, "study_jobs_active", lambda: False)():
            active.append({"kind": "studies", "id": "queue"})
        return {
            "application": "ProbablyConverges",
            "pid": os.getpid(),
            "state": "stopping" if shutting_down else "running",
            "active_jobs": active,
            "shutdown_supported": callable(getattr(app.state, "request_shutdown", None)),
        }


@app.post("/api/shutdown")
def shutdown(background: BackgroundTasks):
    global shutting_down
    with lifecycle_lock:
        stop = getattr(app.state, "request_shutdown", None)
        if not callable(stop):
            raise HTTPException(
                409,
                "Managed shutdown is unavailable. Stop the server from its launcher or terminal.",
            )
        if (
            any(proc.poll() is None for proc in processes.values())
            or bool(queued_runs())
            or getattr(app.state, "study_jobs_active", lambda: False)()
        ):
            raise HTTPException(
                409,
                "A calculation or model import is still running. Wait for it to finish, or use Stop run first.",
            )
        shutting_down = True
        app.state.study_stopping = True
        # Uvicorn finishes this response, drains requests, and closes normally.
        background.add_task(stop)
        return {"state": "stopping", "active_jobs": 0}


@app.get("/api/materials")
def materials():
    return read_json(ROOT / "pc" / "materials.json")


@app.get("/api/capabilities")
def capabilities():
    calculix = calculix_capability()
    return {
        "solvers": [
            {
                "id": "skfem-static",
                "name": "scikit-fem · quadratic linear statics",
                "available": True,
                "supports": solver_supports("skfem-static"),
                "note": "Small-deformation elastic model; adjustable movement-value limit, default 250,000.",
            },
            calculix,
        ],
        "compatibility": compatibility_payload(),
        "units": units_payload(),
        "meshers": [{"id": "gmsh", "name": "Gmsh"}],
        "version": __version__,
    }


def models():
    entries = []
    for p in sorted(
        (DATA / "models").glob("*/metadata.json"), key=lambda x: x.stat().st_mtime, reverse=True
    ):
        if not (p.parent / "extraction.json").exists():
            info = read_json(p)
            info["parent_id"] = info.get("source_model_id")
            if not info["parent_id"]:
                info["source_sha256"] = model_source_hash(p.parent)
            entries.append(
                {
                    **info,
                    "name": display_name(p.parent, info["name"]),
                    "id": p.parent.name,
                    **get_status("models", p.parent.name),
                }
            )
    return entries


@lru_cache(maxsize=512)
def _source_hash(path, size, modified_ns):
    with open(path, "rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def model_source_hash(path):
    source = path / "model.step"
    try:
        stat = source.stat()
        return _source_hash(str(source), stat.st_size, stat.st_mtime_ns)
    except FileNotFoundError:
        return None


def create_model(name, contents):
    if len(contents) > 50 * 1024 * 1024:
        raise HTTPException(413, "Maximum STEP size is 50 MB in this version")
    if b"ISO-10303-21" not in contents[:1024]:
        raise HTTPException(400, "Please choose a STEP (.step/.stp) file")
    digest = hashlib.sha256(contents).hexdigest()
    with lifecycle_lock:
        for entry in sorted(models(), key=lambda item: item["state"] != "complete"):
            if (
                not entry.get("parent_id")
                and entry.get("source_sha256") == digest
                and entry["state"] in ("complete", "queued", "running")
            ):
                return {"id": entry["id"], "reused": True}
        identifier = uuid.uuid4().hex
        path = DATA / "models" / identifier
        path.mkdir(parents=True)
        (path / "model.step").write_bytes(contents)
        write_json(
            path / "metadata.json",
            {
                "name": name[:200],
                "created": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            },
        )
        launch("models", identifier)
        return {"id": identifier, "reused": False}


@app.post("/api/example")
def example():
    path = ROOT / "test models" / "FEM-AngleBracket.step"
    if not path.exists():
        raise HTTPException(404, "Example STEP is not installed")
    return create_model(path.name, path.read_bytes())


@app.get("/api/models/{identifier}")
def model(identifier: str):
    path = folder("models", identifier) / "model.json"
    if not path.exists():
        raise HTTPException(409, "Model is not ready")
    info = read_json(path)
    from .support_geometry import with_support_geometry

    info = with_support_geometry(info, path)
    info["name"] = display_name(path.parent, info["name"])
    if info.get("assembly"):
        from .assembly_occurrences import shared_product_definitions

        instances = info["assembly"]["instances"]
        shared = shared_product_definitions(path.with_name("model.step"), instances)
        for instance in instances:
            if instance["id"] in shared:
                instance["step_product_definition"] = shared[instance["id"]]
    return info


@app.get("/api/models/{identifier}/orientation-elements")
def model_orientation_elements(identifier: str):
    """Original-CAD reference elements for composing a part orientation.

    Planar faces carry id, type and OCC center; cylindrical and conical faces
    carry their exact axis (null when it cannot be verified from analytic
    geometry); straight edges carry exact CAD endpoints and direction. Curved
    edges and other surface types are omitted rather than approximated.
    Coordinates stay in the model's own original CAD frame.
    """
    from .api.orientation_elements import read_orientation_elements

    source = folder("models", identifier) / "model.step"
    if not source.exists():
        raise HTTPException(409, "Model is not ready")
    try:
        elements = read_orientation_elements(source)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return {
        "model_id": identifier,
        "coordinate_frame": "original-cad",
        "units": "mm",
        "basis": "exact STEP/OCC geometry queries through Gmsh",
        **elements,
    }


class BoreSelection(BaseModel):
    faces: list[int] = Field(min_length=1, max_length=100)
    part_orientation: PartOrientation | None = None


@app.post("/api/models/{identifier}/offset-bore")
def offset_bore(identifier: str, request: BoreSelection):
    from .cad_features import fit_connected_cylinder

    info = read_json(folder("models", identifier) / "model.json")
    try:
        if request.part_orientation is not None:
            # Study-frame ends/axis for the requested placement; the fitted
            # bore radius is rigid-invariant. Without the record the original
            # CAD frame is returned unchanged.
            info = oriented_info(info, request.part_orientation.model_dump())
        return fit_connected_cylinder(info, request.faces, feature_label="mounting bore")
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


class CylindricalFaceSelectionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    axis_origin_mm: list[float] | None = Field(default=None, min_length=3, max_length=3)
    axis_direction: list[float] | None = Field(default=None, min_length=3, max_length=3)
    axial_start_mm: float | None = None
    axial_end_mm: float | None = None
    min_radius_mm: float | None = Field(default=None, ge=0)


@app.post("/api/models/{identifier}/select-cylindrical-faces")
def select_cylindrical_faces(identifier: str, request: CylindricalFaceSelectionRequest):
    """Auto-detect a part's exterior cylindrical faces for an interference fit.

    Returns the detected axis, bounding outer diameter, axial span, any coaxial
    inward-facing inner bore (diameter and faces), excluded flat end faces, the
    selected exterior face IDs, and the selection count.
    """
    from .interference_fit import select_exterior_cylindrical_faces

    info = read_json(folder("models", identifier) / "model.json")
    try:
        return select_exterior_cylindrical_faces(
            info,
            request.axis_origin_mm,
            request.axis_direction,
            axial_start_mm=request.axial_start_mm,
            axial_end_mm=request.axial_end_mm,
            min_radius_mm=request.min_radius_mm,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


class PlasticityModel(BaseModel):
    """Isotropic von Mises hardening curve: [yield MPa, equivalent plastic strain] pairs."""

    model_config = ConfigDict(allow_inf_nan=False)
    type: str = "isotropic-hardening-v1"
    points: list[list[float]] = Field(min_length=2, max_length=50)
    source: str | None = None
    assumptions: str | None = None
    provenance: Provenance | None = None

    @model_validator(mode="after")
    def valid_curve(self):
        if self.type != "isotropic-hardening-v1":
            raise ValueError("Unsupported plasticity model type")
        points = [list(p) for p in self.points]
        if any(len(p) != 2 for p in points):
            raise ValueError("Plasticity points are [yield MPa, equivalent plastic strain] pairs")
        if points[0][1] != 0:
            raise ValueError(
                "The first plasticity point defines yield onset at zero plastic strain"
            )
        for (y0, e0), (y1, e1) in zip(points, points[1:]):
            if y0 <= 0 or y1 <= 0 or e1 <= e0 or y1 < y0:
                raise ValueError(
                    "Plasticity curves need positive, nondecreasing yield stresses at increasing plastic strains"
                )
        return self


class Material(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    id: str
    name: str = Field(max_length=200)
    young_mpa: float = Field(gt=0, le=1000000)
    poisson: float = Field(gt=-0.99, lt=0.49)
    density_kg_m3: float = Field(gt=0, le=30000)
    density_provenance: Provenance | None = None
    strength_mpa: float | None = Field(default=None, gt=0)
    strength_type: str | None = None
    layer_model: dict | None = None
    plasticity_model: PlasticityModel | None = None
    notes: str = Field(max_length=2000)
    source: str | None = None
    family: str | None = None
    preset_status: Literal["trial", "test", "og"] | None = None
    is_default: bool = False
    solver_basis: dict = Field(default_factory=dict)
    reference_data: dict = Field(default_factory=dict)
    parameter_choices: dict = Field(default_factory=dict)

    @model_validator(mode="after")
    def valid_reference(self):
        if self.strength_mpa and self.strength_type not in {
            "tensile yield",
            "comparison threshold",
            "assumed yield",
        }:
            raise ValueError(
                "Choose a measured yield, comparison threshold, or assumed yield reference."
            )
        if self.source and not (
            self.source.startswith(("https://", "http://"))
            or re.fullmatch(r"/material-sources/[A-Za-z0-9_.-]+\.pdf", self.source)
        ):
            raise ValueError("Material source must be an HTTP(S) URL or a bundled material PDF")
        return self


class PaletteReference(BaseModel):
    id: str
    revision: str

    @model_validator(mode="after")
    def available(self):
        palette_registry.resolve(self.id, self.revision)
        return self


def default_palette():
    catalog = palette_registry.catalog()
    definitions = catalog["palettes"]
    if not definitions:
        raise ValueError("No available palettes. Add a valid palette definition.")
    definition = next((p for p in definitions if p["id"] == "classic"), definitions[0])
    return PaletteReference(id=definition["id"], revision=definition["revision"])


class Presentation(BaseModel):
    palette: PaletteReference = Field(default_factory=default_palette)
    arrow_color: str = Field(default="#ed9849", pattern=r"^#[0-9a-fA-F]{6}$")
    support_color: str = Field(default="#46b6a6", pattern=r"^#[0-9a-fA-F]{6}$")
    arrow_opacity: float = Field(default=1, ge=0, le=1)
    support_opacity: float = Field(default=1, ge=0, le=1)
    movement_color: str = Field(default="#fff1ac", pattern=r"^#[0-9a-fA-F]{6}$")
    movement_opacity: float = Field(default=1, ge=0, le=1)
    stress_color: str = Field(default="#ff95ad", pattern=r"^#[0-9a-fA-F]{6}$")
    stress_opacity: float = Field(default=1, ge=0, le=1)
    weight_color: str = Field(default="#bd9df1", pattern=r"^#[0-9a-fA-F]{6}$")
    weight_opacity: float = Field(default=1, ge=0, le=1)
    size: float = Field(default=1, ge=0.5, le=2)
    loads: bool = True
    supports: bool = True
    peaks: bool = True
    movement_label: bool = True
    stress_label: bool = True
    weight_label: bool = True
    exaggeration: float = Field(default=1, ge=0, le=3)


class LayerProperties(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="ignore")
    e_in_plane_mpa: float = Field(default=1810, gt=0, le=1000000)
    e_through_mpa: float = Field(default=1540, gt=0, le=1000000)
    nu_in_plane: float = Field(default=0.38, gt=-0.99, lt=0.99)
    nu_in_through: float = Field(default=0.35, gt=-0.99, lt=0.99)
    g_in_through_mpa: float = Field(default=570, gt=0, le=1000000)
    layer_tensile_mpa: float = Field(default=23, gt=0, le=1000000)
    layer_shear_mpa: float = Field(default=12, gt=0, le=1000000)
    yield_mpa: float = Field(default=25, gt=0, le=1000000)

    @model_validator(mode="after")
    def stable_stiffness(self):
        e1, e3, nu, nu13 = (
            self.e_in_plane_mpa,
            self.e_through_mpa,
            self.nu_in_plane,
            self.nu_in_through,
        )
        compliance = np.array(
            [
                [1 / e1, -nu / e1, -nu13 / e1],
                [-nu / e1, 1 / e1, -nu13 / e1],
                [-nu13 / e1, -nu13 / e1, 1 / e3],
            ]
        )
        if np.linalg.eigvalsh(compliance).min() <= 1e-12:
            raise ValueError(
                "Directional stiffness values are not physically stable; adjust moduli or Poisson ratios"
            )
        return self


class LayerOrientation(BaseModel):
    face: int
    build_direction: list[float] = Field(min_length=3, max_length=3)
    model: str = "transversely-isotropic-v1"
    properties: LayerProperties = Field(default_factory=LayerProperties)
    print_configuration: PrintConfiguration | None = None

    @model_validator(mode="after")
    def valid_layer(self):
        if (
            self.model not in {"transversely-isotropic-v1", "petg-hf-transverse-v1"}
            or not np.isfinite(self.build_direction).all()
            or np.linalg.norm(self.build_direction) < 1e-12
        ):
            raise ValueError("Invalid print orientation or directional material model")
        return self


class BearingPlane(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    normal: list[float] = Field(min_length=3, max_length=3)
    offset: float

    @model_validator(mode="after")
    def nonzero_normal(self):
        if np.linalg.norm(self.normal) < 1e-12:
            raise ValueError("A contact boundary plane needs a direction.")
        return self


class ShaftTail(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    face: int
    length_mm: float = Field(gt=0, le=100000)
    capture_mm: float = Field(gt=0, le=10000)


class ShaftBearing(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    seat_faces: list[int] = Field(min_length=1, max_length=100)
    seat_planes: list[BearingPlane] = Field(default_factory=list, max_length=12)
    bore_quarters: list[int] = Field(default_factory=lambda: [0, 1, 2, 3], min_length=1, max_length=4)
    bore_rotation_deg: float = Field(default=0, ge=-3600, le=3600)
    bore_radius_mm: float = Field(gt=0, le=100000)
    seat_half_width_mm: float = Field(gt=0, le=100000)
    seat_half_height_mm: float = Field(gt=0, le=100000)
    seat_point: list[float] = Field(min_length=3, max_length=3)
    seat_normal: list[float] = Field(min_length=3, max_length=3)
    tail: ShaftTail | None = None

    @model_validator(mode="after")
    def valid_quarters(self):
        if len(set(self.bore_quarters)) != len(self.bore_quarters) or any(
            q not in (0, 1, 2, 3) for q in self.bore_quarters
        ):
            raise ValueError("Choose valid, distinct bore quarters.")
        if np.linalg.norm(self.seat_normal) < 1e-12:
            raise ValueError("The shoulder face needs a normal direction.")
        return self


class OffsetLoad(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)
    origin: list[float] = Field(min_length=3, max_length=3)
    other_end: list[float] = Field(min_length=3, max_length=3)
    axis: list[float] = Field(min_length=3, max_length=3)
    lengths_mm: list[float] = Field(min_length=1, max_length=3)
    angles_deg: list[float] = Field(default_factory=list, max_length=2)
    bend_sides: list[int] = Field(default_factory=lambda: [1, 1], min_length=2, max_length=2)
    rotation_deg: float = Field(default=0, ge=-3600, le=3600)
    bearing: ShaftBearing | None = None

    @model_validator(mode="after")
    def valid_assembly(self):
        if np.linalg.norm(self.axis) < 1e-9:
            raise ValueError("The offset assembly needs a valid bore direction.")
        if any(length <= 0 or length > 100000 for length in self.lengths_mm):
            raise ValueError("Arm lengths must be between zero and 100000 mm.")
        if len(self.angles_deg) != len(self.lengths_mm) - 1 or any(
            angle < 0 or angle > 180 for angle in self.angles_deg
        ):
            raise ValueError("Enter an angle for each arm joint.")
        if any(side not in (-1, 1) for side in self.bend_sides):
            raise ValueError("Invalid arm bend direction.")
        return self


class AssemblyMaterialAssignment(BaseModel):
    model_config = ConfigDict(extra="forbid")
    material: Material
    print_bed_face: int | None = Field(default=None, gt=0)
    plasticity: bool = False
    print_configuration: PrintConfiguration | None = None

    @model_validator(mode="after")
    def valid_print_configuration(self):
        if self.print_configuration and self.print_bed_face is None:
            raise ValueError("Print settings need a print-bed face on the same body.")
        if self.print_configuration and self.plasticity:
            raise ValueError("Print settings with walls and infill are elastic only; turn off yielding for this body.")
        return self

    @model_validator(mode="after")
    def valid_constitutive_model(self):
        if not self.plasticity:
            return self
        curve = self.material.plasticity_model
        if not curve or not curve.provenance:
            raise ValueError("An elastoplastic body needs an explicit hardening curve and provenance.")
        if self.print_bed_face is not None and len(curve.points) != 2:
            raise ValueError("A layer-aware body needs a two-point hardening curve.")
        return self


class SubmittedSurfaceLoad(SurfaceLoad):
    # Drafts may contain an unfinished shaft selection. A submitted load must
    # describe a complete offset assembly before it can enter geometry review.
    offset_load: OffsetLoad | None = None


class RunInput(Setup):
    loads: list[Annotated[SubmittedSurfaceLoad | SelfWeight, Field(discriminator="kind")]] = Field(
        default_factory=lambda: [SubmittedSurfaceLoad(id="L1")],
    )
    model_id: str
    run_name: str | None = Field(default=None, max_length=120)
    study_id: str | None = Field(default=None, pattern=RECORD_ID_PATTERN)
    variant_id: str | None = Field(default=None, pattern=RECORD_ID_PATTERN)
    study_signature: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    material: Material | None = None
    assembly_assignments: dict[str, AssemblyMaterialAssignment] = Field(default_factory=dict)
    part_orientation: PartOrientation | None = None
    layer_orientation: LayerOrientation | None = None
    presentation: Presentation = Field(default_factory=Presentation)

    @model_validator(mode="after")
    def complete(self):
        surfaces = [entry for entry in self.loads if entry.kind != "self_weight"]
        # Empty loads are allowed only when an enabled prescribed displacement
        # or interference fit drives the study; every surface load still needs
        # its own face selection.
        has_motion_setup = bool(enabled_prescribed_displacements(self.prescribed_displacements)) or any(
            item.enabled for item in self.interference_fits
        )
        if any(not entry.faces for entry in surfaces):
            raise ValueError("Choose faces for every surface load.")
        if not surfaces and not has_motion_setup:
            raise ValueError("Add a load, prescribed displacement, or interference fit before solving.")
        if self.loads and self.loads[0].kind == "self_weight" and not has_motion_setup:
            raise ValueError("Start with a surface load and add gravity separately")
        if len(surfaces) > 1 and any(entry.offset_load for entry in surfaces):
            raise ValueError("Multiple surface loads require direct loading.")
        if self.mesh.instance_target_mm and not self.assembly_assignments:
            raise ValueError("Per-body mesh targets require an assembly.")
        if self.mesh.face_refinement and not self.mesh.face_refinement.faces:
            raise ValueError("Select at least one mesh refinement face.")
        if self.mesh.target_mm is None:
            raise ValueError("Enter a positive global mesh size.")
        refinement = self.mesh.face_refinement
        if refinement and not self.assembly_assignments and refinement.size_mm >= self.mesh.target_mm:
            raise ValueError("Local mesh size must be smaller than the overall mesh size")

        from .bolt_support import validate_bolt_support
        supports = support_fields([entry.model_dump() for entry in self.supports])
        all_faces = loaded_faces(load.faces for load in surfaces)
        validate_bolt_support({
            **supports, "all_load_faces": all_faces, "point_restraints": self.point_restraints,
            "solver": self.solver, "large_deflection": self.analysis.large_deflection,
        })
        if any(len(supports[key]) > 100 for key in ("sliding_plane_faces", "pinned_hole_faces", "elastic_supports", "rigid_stops")):
            raise ValueError("Sliding planes, pinned holes, compliant supports, and rigid stops each have a limit of 100.")
        if any(not support["faces"] for support in supports["elastic_supports"]):
            raise ValueError("Choose faces for each compliant support.")
        if any(not stop["faces"] for stop in supports["rigid_stops"]):
            raise ValueError("Choose participating contact faces for each rigid stop.")
        if set(supports["fixed_faces"]).intersection(all_faces):
            raise ValueError("A face cannot be both fixed and loaded")

        offset = surfaces[0].offset_load if surfaces else None
        if self.assembly_assignments:
            if not self.connections:
                raise ValueError("Confirm at least one connection for the assembly.")
        elif self.material is None:
            raise ValueError("Choose a material for the solid.")
        if offset:
            if not offset.bearing:
                raise ValueError("Select a shaft shoulder and bearing regions for the offset load.")
            if surfaces[0].kind not in ("force", "mass"):
                raise ValueError("Offset loads require an object weight or force.")
        # Rigid stops alone are one-way barriers and do not hold a floating part.
        # Enabled prescribed displacements/interference fits hold their faces;
        # exact DOF and conflict checking belongs to prepare_run_submission and
        # the solver, not this record-level check.
        holding_support = (
            bool(supports["fixed_faces"])
            or bool(supports["sliding_plane_faces"])
            or bool(supports["pinned_hole_faces"])
            or bool(supports["elastic_supports"])
            or bool(self.point_restraints)
            or bool(self.screw_mount)
            or has_motion_setup
        )
        # Solver/feature compatibility is owned by pc/solver_compatibility.py;
        # the completeness checks around this call stay here.
        validate_solver_compatibility(self)
        if self.screw_mount:
            mount = self.screw_mount
            if mount.friction is None or any(screw.force_n is None for screw in mount.screws):
                raise ValueError("Enter clamp force for each screw and surface friction.")
            if set(mount.faces()).intersection(all_faces):
                raise ValueError("Apply working loads away from the screw mount backing, hole, and head seat.")
        if not holding_support:
            if supports["rigid_stops"]:
                raise ValueError("Rigid stops are one-way barriers and cannot hold a free part on their own. Add a support.")
            raise ValueError("Select at least one support.")
        if self.layer_orientation:
            from .layer_material import material_layer_model
            if material_layer_model(self.material) is None:
                raise ValueError("Layer-aware analysis requires a material with a directional layer model")
        if self.analysis.plasticity:
            if not self.material.plasticity_model:
                raise ValueError("Plasticity requires a material with a hardening curve; choose a preset that carries one or add one in material details")
            if self.layer_orientation and len(self.material.plasticity_model.points) != 2:
                raise ValueError("Layer-aware plasticity supports a single linear hardening slope (two curve points)")
        return self


class ScrewMountPreview(BaseModel):
    screw_mount: ScrewMount
    screw_index: int = Field(default=0, ge=0)
    part_orientation: PartOrientation | None = None
    exclude_faces: list[int] = Field(default_factory=list, max_length=10000)


class AssemblyFastenerBatchPreview(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    primaryFaceRef: dict
    secondaryFaceRef: dict
    receiver_instance_id: int = Field(gt=0)
    receiver_bore_faces: list[int] = Field(default_factory=list, max_length=1000)
    clearance_bore_faces: list[int] = Field(default_factory=list, max_length=1000)
    head_seat_faces: list[int] = Field(default_factory=list, max_length=1000)
    receiver_role: Literal["threaded_hole", "pin_slot"] = "threaded_hole"
    family: Literal["metric", "inch"] = "metric"
    nominal_size: str | None = Field(default=None, max_length=16)
    shank_mm: float | None = Field(default=None, gt=0)
    head_mm: float | None = Field(default=None, gt=0)
    angle_deg: float | None = Field(default=None, gt=30, lt=170)
    seating_offset_mm: float | None = Field(default=None, ge=0)
    preload_n: float | None = Field(default=None, ge=0, le=1e7)
    preload_basis: str = Field(default=DEFAULT_PRELOAD_BASIS, max_length=500)
    existing_connections: list[dict] = Field(default_factory=list)
    part_orientation: PartOrientation | None = None
    id_prefix: str = Field(default="F", min_length=1, max_length=16)


@app.post("/api/models/{identifier}/assembly-fasteners/preview")
def preview_assembly_fasteners(identifier: str, request: AssemblyFastenerBatchPreview):
    path = folder("models", identifier) / "model.json"
    if not path.exists():
        raise HTTPException(409, "Import is not complete")
    info = read_json(path)
    from .assembly_fasteners import preview_fastener_batch

    try:
        if request.part_orientation:
            info = oriented_info(info, request.part_orientation.model_dump())
        return preview_fastener_batch(
            info,
            primary_face_ref=request.primaryFaceRef,
            secondary_face_ref=request.secondaryFaceRef,
            receiver_instance_id=request.receiver_instance_id,
            receiver_bore_faces=request.receiver_bore_faces,
            clearance_bore_faces=request.clearance_bore_faces,
            head_seat_faces=request.head_seat_faces,
            receiver_role=request.receiver_role,
            family=request.family,
            nominal_size=request.nominal_size,
            shank_mm=request.shank_mm,
            head_mm=request.head_mm,
            angle_deg=request.angle_deg,
            seating_offset_mm=request.seating_offset_mm,
            preload_n=request.preload_n,
            preload_basis=request.preload_basis,
            existing_connections=request.existing_connections,
            id_prefix=request.id_prefix,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/models/{identifier}/screw-mount")
def preview_screw_mount(identifier: str, request: ScrewMountPreview):
    path = folder("models", identifier) / "model.json"
    if not path.exists():
        raise HTTPException(409, "Import is not complete")
    info = read_json(path)
    try:
        if request.part_orientation:
            info = oriented_info(info, request.part_orientation.model_dump())
        hardware = preview_screw_geometry(info, request.screw_mount, screw_index=request.screw_index)
        hardware["matching_screws"] = find_matching_screws(
            info,
            request.screw_mount,
            hardware,
            screw_index=request.screw_index,
            exclude_faces=request.exclude_faces,
        )
        return hardware
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


def persist_run_submission(prepared, *, defer_launch=False):
    """Durably write a prepared submission and launch or queue its worker.

    ``prepared`` is the frozen snapshot from
    ``pc.run_preparation.prepare_run_submission``; no model-dependent
    validation happens here. Shutdown is checked before creating the run
    directory so a rejection never leaves a stray attempt on disk, and a
    failed write/launch removes the partial attempt directory.
    """
    if shutting_down:
        raise HTTPException(
            409, "The application is shutting down. Restart it to begin a new study."
        )
    identifier = uuid.uuid4().hex
    path = DATA / "runs" / identifier
    try:
        # Meshing and solver preflight are a temporary attempt. The run becomes a
        # Library item only when the worker reports that the solve is starting.
        begin_run_attempt(path)
        write_json(path / "input.json", prepared.snapshot)
        if prepared.run_name and prepared.run_name.strip():
            write_json(path / "library.json", {"name": prepared.run_name.strip()})
        # Archive the geometry with the run; no mutable external file dependencies.
        (path / "model.step").write_bytes((prepared.model_path / "model.step").read_bytes())
        if defer_launch:
            status(path, "queued", "Queued · waiting for active calculation")
            write_json(path / QUEUED_MARKER, {"created": prepared.snapshot.get("created")})
        else:
            launch_run_worker(identifier)
    except BaseException:
        import shutil

        shutil.rmtree(path, ignore_errors=True)
        raise
    return {"id": identifier, "restraint_warnings": prepared.restraint_warnings}


def _create_run(setup: RunInput, *, review_restraints=False, defer_launch=False):
    """Submit a run: availability guards, preparation, persistence, launch.

    Record-only validation already ran in ``RunInput`` (including solver
    compatibility via ``pc/solver_compatibility.py``). Model-dependent
    validation/resolution and frozen-snapshot construction happen in
    ``prepare_run_submission`` with zero writes; durable persistence and
    launch/queueing happen only in ``persist_run_submission``.
    """
    if setup.solver == "calculix-static" and not calculix_capability()["available"]:
        raise HTTPException(400, calculix_capability()["note"])
    if not defer_launch and any(p.poll() is None for (kind, _), p in processes.items() if kind == "runs"):
        raise HTTPException(409, "A solve is already running. Wait for it or cancel it first.")
    if shutting_down and not review_restraints:
        # Before preparation and any durable write: a shutdown rejection
        # (deferred queueing included) never leaves a stray attempt directory.
        raise HTTPException(
            409, "The application is shutting down. Restart it to begin a new study."
        )
    model_path = folder("models", setup.model_id)
    if not (model_path / "model.json").exists():
        raise HTTPException(409, "Import is not complete")
    from .run_preparation import RunPreparationError, prepare_run_submission

    try:
        prepared = prepare_run_submission(setup, model_path)
    except RunPreparationError as exc:
        raise HTTPException(exc.status_code, str(exc)) from exc
    blocking_restraint_warnings = [
        warning for warning in prepared.restraint_warnings
        if not warning.startswith("Note:")
    ]
    if review_restraints and blocking_restraint_warnings:
        # Restraint review/approval boundary: nothing has been written.
        # Pure informational "Note:" entries (such as self-restrained virtual
        # bore interference fits) stay on the run snapshot without blocking.
        return {"restraint_warnings": prepared.restraint_warnings}
    return persist_run_submission(prepared, defer_launch=defer_launch)


def run_status(identifier: str):
    state = get_status("runs", identifier)
    run_folder = folder("runs", identifier)
    state["mesh_inspection_available"] = mesh_inspection_available(run_folder, state["state"])
    mesh_metrics = run_folder / "mesh-metrics.json"
    if mesh_metrics.exists():
        try:
            state["mesh_metrics"] = read_json(mesh_metrics)
        except (OSError, ValueError):
            pass
    active = state["state"] in ("queued", "running")
    now = time.time()
    config = {}
    try:
        config = read_json(run_folder / "input.json")
        state["solver"] = config.get("solver")
    except (OSError, ValueError):
        pass
    try:
        if (run_folder / QUEUED_MARKER).is_file():
            state["run_elapsed_seconds"] = 0
        else:
            try:
                started = read_json(run_folder / "worker-start.json")["started_unix"]
            except FileNotFoundError:
                # Workers from earlier releases opened their own log at dispatch.
                # A nonempty log's modification time may be much later.
                log = (run_folder / "worker.log").stat()
                started = getattr(log, "st_birthtime", log.st_mtime if log.st_size == 0 else None)
            end = now if active else (run_folder / "status.json").stat().st_mtime
            if started is not None:
                state["run_elapsed_seconds"] = max(0, end - started)
    except (OSError, ValueError, KeyError, TypeError):
        pass
    path = run_folder / "solver.log"
    if not active:
        from .fem_progress import read_or_build_solver_progress
        try:
            saved_progress = read_or_build_solver_progress(run_folder, config)
        except (OSError, ValueError, OverflowError):
            saved_progress = None
        if saved_progress is not None:
            state["solver_progress"] = saved_progress
            return state
    if path.is_file():
        try:
            from .fem_progress import live_solver_progress

            progress = live_solver_progress(
                run_folder, config, state_name=state["state"], active=active, now=now,
            )
            if progress is not None:
                state["solver_progress"] = progress
        except (OSError, ValueError, OverflowError):
            pass
    return state


@app.get("/api/runs/{identifier}/mesh-inspection")
def run_mesh_inspection(identifier: str):
    state = get_status("runs", identifier)
    run_folder = folder("runs", identifier)
    artifact = run_folder / INSPECTION_FILE
    if artifact.is_file():
        return FileResponse(artifact, media_type="application/json")
    mesh = run_folder / "mesh.msh"
    legacy = run_folder / LEGACY_INSPECTION_FILE
    if mesh.is_file() and (state["state"] == "complete" or legacy.is_file()):
        try:
            return inspect_saved_mesh(mesh)
        except (OSError, ValueError, RuntimeError) as exc:
            if not legacy.is_file():
                raise HTTPException(422, "The saved mesh could not be inspected.") from exc
    if legacy.is_file():
        return FileResponse(legacy, media_type="application/json")
    raise HTTPException(404, "Mesh inspection is not available for this run.")


@app.post("/api/runs/{identifier}/cancel")
def cancel(identifier: str):
    with lifecycle_lock:
        path = folder("runs", identifier)
        with worker_exit_lock:
            active = ("queued", "running")
            current = read_json(path / "status.json")
            if current["state"] not in active:
                return current
            process = processes.get(("runs", identifier))
            if process is None:
                marker = path / QUEUED_MARKER
                if marker.is_file() and current["state"] == "queued":
                    marker.unlink(missing_ok=True)
                    status(path, "cancelled", "Stopped by user")
                    if is_run_attempt(path):
                        discard_run_attempt(path)
                    return get_status("runs", identifier)
                raise HTTPException(409, "This server no longer owns the run worker.")
            if process.poll() is None:
                try:
                    if os.name == "nt":
                        # Terminate the solver as well as its Python worker.
                        subprocess.run(
                            ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                            capture_output=True, timeout=10,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                        )
                    else:
                        import signal

                        try:
                            os.killpg(process.pid, signal.SIGTERM)
                        except ProcessLookupError:
                            pass  # The worker exited before the signal was sent.
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired as exc:
                    raise HTTPException(409, "The worker did not stop within the time limit.") from exc
                if read_json(path / "status.json")["state"] in active:
                    status(path, "cancelled", "Stopped by user")
                    if is_run_attempt(path):
                        discard_run_attempt(path)
        return get_status("runs", identifier)


@app.get("/api/runs/{identifier}/report")
def report(identifier: str):
    path = folder("runs", identifier)
    if not (path / "result.json").exists():
        raise HTTPException(409, "Result is not ready")
    if read_json(path / "input.json").get("assembly_assignments"):
        raise HTTPException(400, "Assembly evidence is available in the workspace Results view.")
    pdf = render_report(path)
    temporary = path / f"report-{uuid.uuid4().hex}.tmp"
    temporary.write_bytes(pdf)
    temporary.replace(path / "report.pdf")
    return Response(
        pdf,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="ProbablyConverges-{identifier[:8]}.pdf"',
            "Cache-Control": "no-store",
        },
    )


app.state.queued_runs = queued_runs
app.state.launch_queued_run = launch_queued_run
app.state.has_external_active_run = has_external_active_run

from .workspace import install as install_workspace

install_workspace(
    app,
    data_dir=DATA,
    create_model=create_model,
    run_input_type=RunInput,
    create_run=_create_run,
    run_status=run_status,
    get_status=get_status,
    lifecycle_lock=lifecycle_lock,
    processes=processes,
)


app.mount("/vendor/three", StaticFiles(directory=ROOT / "node_modules" / "three"), name="three")


@app.get("/")
def home():
    return FileResponse(ROOT / "web" / "index.html", media_type="text/html")


@app.get("/home.html")
@app.get("/library.html")
@app.get("/studies.html")
def redirect_legacy_workspace_pages():
    return RedirectResponse(url="/", status_code=302)


@app.get("/fem-setup-definitions.html")
@app.get("/fem-analysis-definitions.html")
@app.get("/study-definitions.html")
def redirect_legacy_definition_pages():
    return RedirectResponse(url="/glossary.html", status_code=302)


app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="web")
