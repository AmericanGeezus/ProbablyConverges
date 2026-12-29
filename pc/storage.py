import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"

RECORD_ID_PATTERN = r"^[a-f0-9]{32}$"
_RECORD_ID_RE = re.compile(r"[a-f0-9]{32}")


def is_valid_record_id(identifier) -> bool:
    return isinstance(identifier, str) and bool(_RECORD_ID_RE.fullmatch(identifier))


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(value, indent=2, allow_nan=False), encoding="utf-8")
    os.replace(temp, path)


def status(folder, state, message, **extra):
    write_json(Path(folder) / "status.json", {"state": state, "message": message, **extra})


def metadata(path):
    """Organization metadata saved beside a record, never inside its snapshot."""
    file = Path(path) / "library.json"
    return read_json(file) if file.exists() else {}


def display_name(path, fallback):
    return metadata(path).get("name") or fallback


RUN_ATTEMPT = "attempt.json"
RESULT_SUMMARY_FILE = "result-summary.json"
SOLVER_PROGRESS_FILE = "solver-progress.json"
RUN_ATTEMPT_ARTIFACTS = (
    "model.step",
    "mesh.msh",
    "mesh-metrics.json",
    "mesh-inspection.json",
    "mesh-inspection.json.tmp",
    "mesh-inspection-shapes.json",
    "mesh-inspection-shapes.json.tmp",
    "fields.npz",
    "result.json",
    "generated-hardware.json",
    RESULT_SUMMARY_FILE,
    SOLVER_PROGRESS_FILE,
    "setup.png",
    "view.png",
    "presentation.json",
    "report.pdf",
    "study.inp",
    "study.dat",
    "study.sta",
    "solver.log",
    "solver-provenance.json",
)


def is_run_attempt(path):
    return (Path(path) / RUN_ATTEMPT).exists()


def begin_run_attempt(path):
    write_json(Path(path) / RUN_ATTEMPT, {"temporary": True})


def publish_run(path):
    (Path(path) / RUN_ATTEMPT).unlink(missing_ok=True)


def discard_run_attempt(path):
    """Remove solver/mesh artifacts while retaining the compact attempt status."""
    path = Path(path)
    for name in RUN_ATTEMPT_ARTIFACTS:
        try:
            (path / name).unlink()
        except FileNotFoundError:
            pass
