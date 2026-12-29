"""Dependency checks and filesystem staging for workspace artifact deletion."""

import logging
import shutil
import tempfile
from pathlib import Path

from fastapi import HTTPException

from .storage import is_valid_record_id, read_json, write_json

logger = logging.getLogger(__name__)


def execution_references(data, removing_runs, removing_models, models, workspace_run_models):
    """Read saved reference records without opening meshes or result files."""
    runs = set()
    if not (removing_runs or removing_models):
        return runs, models
    for path in (data / "studies").glob("*/study.json"):
        study = read_json(path)
        for variant in study.get("variants", []):
            models.add(variant.get("model_id"))
            runs.add(variant.get("source_run_id"))
        runs.update(job.get("run_id") for job in study.get("jobs", []))
    for path in (data / "analyses").glob("*/analysis.json"):
        runs.add(read_json(path).get("run_id"))
    if not removing_models:
        return runs, models
    for path in (data / "analysis_comparisons").glob("*/comparison.json"):
        models.add(read_json(path).get("model_id"))
    models.update(workspace_run_models[run_id] for run_id in runs if run_id in workspace_run_models)
    for path in (data / "runs").glob("*/input.json"):
        if path.parent.name not in removing_runs or path.parent.name in runs:
            models.add(read_json(path).get("model_id"))

    # An oriented model can retain a source model even without a study/run
    # referring to that source directly.
    source_by_model = {
        path.parent.name: read_json(path).get("source_model_id")
        for path in (data / "models").glob("*/orientation.json")
    }
    for model_id, source in source_by_model.items():
        if model_id not in removing_models or model_id in models:
            while source and source not in models:
                models.add(source)
                source = source_by_model.get(source)
    return runs, models


def execution_path(data, kind, identifier):
    if not is_valid_record_id(identifier):
        raise HTTPException(409, "The artifact has an invalid execution identifier.")
    return data / kind / identifier


def validate_paths(data, paths):
    for path in paths:
        if path.resolve() != path or not path.is_relative_to(data) or data == path:
            raise HTTPException(409, "An artifact points outside its storage location.")


def rollback_workspace_change(data, staging, entries):
    paths = [data / entry["path"] for entry in entries]
    validate_paths(data, paths)
    for index in reversed(range(len(entries))):
        entry, path = entries[index], paths[index]
        backup = staging / f"backup-{index}"
        if backup.exists():
            backup.replace(path)
        elif not entry["existed"]:
            path.unlink(missing_ok=True)


def recover_workspace_changes(data):
    """Finish cleanup or roll back changes interrupted before publication."""
    for staging in data.glob(".workspace-change-*"):
        if staging.is_symlink() or not staging.is_dir():
            continue
        manifest = staging / "manifest.json"
        if manifest.is_file() and not (staging / "committed").is_file():
            rollback_workspace_change(data, staging, read_json(manifest))
            (staging / "committed").touch()
        purge_deletion(staging)
    for trash in data.glob(".workspace-trash-*"):
        if trash.is_dir() and not trash.is_symlink():
            purge_deletion(trash)


def stage_workspace_change(data, paths, updates):
    """Publish a set of record updates and deletions under the workspace lock."""
    targets = list(dict.fromkeys([*paths, *updates]))
    validate_paths(data, targets)
    trash = Path(tempfile.mkdtemp(prefix=".workspace-change-", dir=data))
    entries = [{"path": path.relative_to(data).as_posix(), "existed": path.exists()} for path in targets]
    prepared = {}
    journaled = False
    try:
        for index, (path, record) in enumerate(updates.items()):
            prepared[path] = trash / f"update-{index}.json"
            write_json(prepared[path], record)
            path.parent.mkdir(parents=True, exist_ok=True)
        write_json(trash / "manifest.json", entries)
        journaled = True
        for index, source in enumerate(targets):
            if entries[index]["existed"]:
                source.rename(trash / f"backup-{index}")
        for path, preparation in prepared.items():
            preparation.rename(path)
        (trash / "committed").touch()
    except (OSError, ValueError, TypeError):
        if journaled:
            rollback_workspace_change(data, trash, entries)
            (trash / "committed").touch()
        purge_deletion(trash)
        raise
    return trash


def purge_deletion(trash):
    try:
        if trash.name.startswith(".workspace-change-"):
            # Keep the completion marker and manifest together until cleanup
            # has left the namespace used for transaction recovery.
            retired = trash.with_name(trash.name.replace(".workspace-change-", ".workspace-trash-", 1))
            trash.rename(retired)
            trash = retired
        shutil.rmtree(trash)
    except OSError:
        logger.exception("Workspace deletion cleanup failed for %s", trash)
        return False
    return True
