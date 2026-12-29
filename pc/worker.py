"""A separate process owns each import/solve; closing the viewer does not stop it."""

import json
import os
import sys
import time
import traceback

import numpy as np
from threadpoolctl import threadpool_limits

from .calculix import solve_calculix
from .fem_progress import final_solver_progress
from .geometry import preview, volume_mesh
from .mesh_inspection import INSPECTION_FILE, inspection_payload
from .result_access.metadata import write_result_summary
from .solver import solve_static
from .structural_setup import priority_face_ids, solver_inputs
from .storage import (
    DATA,
    SOLVER_PROGRESS_FILE,
    discard_run_attempt,
    is_run_attempt,
    publish_run,
    read_json,
    status,
    write_json,
)

# Self-describing manifest for the saved `fields.npz` arrays: name -> a short
# (unit, location, meaning) note. Locations are one of "node", "element",
# "integration point", or "dof". Only arrays actually present are described;
# the compact triple form keeps every realistic manifest under 1 KB (the
# maximal plastic+printed+layered combination reaches ~1.1 KB uncompressed,
# and its compressed npz member adds only a few hundred bytes).
RAW_ARRAY_NOTES = {
    "points": ("mm", "node", "node coordinates"),
    "cells": (None, "element", "element node indices into points"),
    "cell_instances": (None, "element", "owning instance per element"),
    "u": ("mm", "node", "nodal displacement"),
    "nodal_displacement": ("mm", "node", "nodal displacement"),
    "nodal_points": ("mm", "node", "display node coordinates"),
    "dof_locations": ("mm", "dof", "DOF coordinates, 3 per node"),
    "nodal_force": ("N", "node", "consistent nodal forces"),
    "stress_samples": ("MPa", "integration point", "element, point, sxx syy szz sxy sxz syz"),
    "strain_samples": ("mm/mm", "integration point", "element, point, exx eyy ezz exy exz eyz"),
    "peeq_samples": ("mm/mm", "integration point", "element, point, equivalent plastic strain"),
    "cell_von_mises": ("MPa", "element", "element-mean von Mises stress"),
    "cell_strain": ("mm/mm", "element", "element-mean strain norm"),
    "cell_stress_tensor": ("MPa", "element", "element-mean stress tensors (3x3)"),
    "cell_layer_opening": ("MPa", "element", "element-mean layer opening indicator"),
    "cell_layer_shear": ("MPa", "element", "element-mean layer shear indicator"),
    "cell_layer_demand": ("%", "element", "element-mean layer demand indicator"),
    "cell_yield_demand": ("%", "element", "element-mean yield onset indicator"),
    "element_shell_fraction": (None, "element", "shell volume fraction (-1 solid)"),
    "element_wall_correction_level": (None, "element", "wall correction level"),
    "integration_point_stress_mpa": ("MPa", "integration point", "3x3 stress tensors"),
    "integration_point_coordinates_mm": ("mm", "integration point", "element+point coordinates"),
    "integration_point_weights_mm3": ("mm3", "integration point", "element+point quadrature weights"),
}
_RAW_UNDESCRIBED = (None, None, "not described by this schema version")


def raw_metadata_json(solver, raw):
    """Compact 0-D JSON manifest describing the saved `fields.npz` arrays.

    Each present array maps to a terse ``[unit, location, meaning]`` triple so
    a future reader can interpret every saved array without this source tree,
    while the whole manifest stays well under 1 KB.
    """
    arrays = {}
    for name in raw:
        if name == "u" and solver != "calculix-static":
            # The built-in solver saves the raveled P2 DOF vector, not (n, 3)
            # nodal rows; CalculiX saves one displacement vector per node.
            arrays[name] = ["mm", "dof", "raveled P2 displacement DOF vector; see dof_locations"]
        else:
            unit, location, meaning = RAW_ARRAY_NOTES.get(name, _RAW_UNDESCRIBED)
            arrays[name] = [unit, location, meaning]
    manifest = {
        "schema_version": 1,
        "solver": solver,
        "coordinate_frame": "study",
        "length_unit": "mm",
        "note": "arrays: name -> [unit, location, meaning]",
        "arrays": arrays,
    }
    return np.array(json.dumps(manifest, separators=(",", ":")))


def main():
    kind, identifier = sys.argv[1:3]
    folder = DATA / kind / identifier
    root_folder = folder
    staged = kind == "models" and (folder / "pending").is_dir()
    started = time.monotonic()
    try:
        if kind == "models":
            status(folder, "running", "Importing STEP and preparing selectable faces")
            if staged:
                folder = root_folder / "pending"
            if (folder / "orientation.json").exists():
                from .coordinates import face_placement_frame
                from .orientation import transform_step

                settings = read_json(folder / "orientation.json")
                source_info = read_json(folder / "orientation_source.json")
                face = next(f for f in source_info["faces"] if f["id"] == settings["face"])
                frame = face_placement_frame(
                    source_info["points"],
                    face["center"],
                    settings["normal"],
                    settings.get("facing_degrees", 0),
                )
                transform_step(folder / "source.step", folder / "model.step", frame)
                settings["coordinate_transform"] = frame
                write_json(folder / "orientation.json", settings)
            info = preview(folder / "model.step")
            info.update(read_json(folder / "metadata.json"))
            if (folder / "orientation.json").exists():
                info["structural_orientation"] = read_json(folder / "orientation.json")
            write_json(folder / "model.json", info)
            if staged:
                for name in (
                    "source.step",
                    "model.step",
                    "metadata.json",
                    "orientation.json",
                    "model.json",
                ):
                    if (folder / name).exists():
                        os.replace(folder / name, root_folder / name)
                if (folder / "orientation_source.json").exists():
                    (folder / "orientation_source.json").unlink()
                folder.rmdir()
                folder = root_folder
        elif kind == "runs":
            config = read_json(folder / "input.json")
            prepared = solver_inputs(config)
            threads = config["threads"]
            status(folder, "running", f"Generating volume mesh · HXT · {threads} threads requested")
            priority_faces = priority_face_ids(prepared)
            from .print_sections import cavity_fill_targets

            cavity_report = {}
            quality_metrics = {}
            elastic_normals = {}

            def save_mesh_inspection(points, cells, triangles, owners, quality):
                payload = inspection_payload(points, cells, triangles, owners, quality)
                write_json(folder / INSPECTION_FILE, payload)
                quality_metrics.update(payload["metrics"])

            mesh = volume_mesh(
                folder / "model.step",
                prepared["mesh_mm"],
                folder,
                threads=threads,
                refinement=prepared["mesh_refinement"],
                instance_sizes=prepared["instance_target_mm"],
                part_orientation=config.get("part_orientation"),
                progress=lambda msg: status(folder, "running", msg),
                assembly=bool(config.get("assembly_assignments")),
                priority_faces=priority_faces,
                cavity_fill=cavity_fill_targets(config),
                cavity_report=cavity_report,
                inspect_mesh=save_mesh_inspection,
                elastic_faces={face for support in prepared.get("elastic_supports", []) for face in support["faces"]},
                elastic_normals=elastic_normals,
            )
            # Mesh evidence for the solver summary; input.json stays the immutable snapshot.
            prepared["filled_cavities"] = cavity_report
            prepared["elastic_normals"] = elastic_normals
            points, cells, triangles, owners, quality, *body_data = mesh
            mesh_metrics = {
                **quality_metrics,
                "corner_nodes": len(points),
                "elements": len(cells),
                "surface_triangles": len(triangles),
                "min_quality": quality,
            }
            write_json(folder / "mesh-metrics.json", mesh_metrics)
            progress = lambda msg: status(folder, "running", msg)

            def report_mesh(solver_nodes, movement_values):
                mesh_metrics.update(
                    solver_nodes=int(solver_nodes), movement_values=int(movement_values)
                )
                write_json(folder / "mesh-metrics.json", mesh_metrics)

            def solve_started():
                publish_run(folder)

            if config.get("solver") == "calculix-static":
                result, raw = solve_calculix(
                    points,
                    cells,
                    triangles,
                    owners,
                    prepared,
                    progress,
                    folder,
                    on_ready=solve_started,
                    report_mesh=report_mesh,
                    cell_instances=body_data[0] if body_data else None,
                )
            else:
                with threadpool_limits(limits=config.get("threads", 8)):
                    result, raw = solve_static(
                        points, cells, triangles, owners, prepared, progress, on_ready=solve_started,
                        report_mesh=report_mesh,
                    )
            raw["cell_instances"] = (
                np.asarray(body_data[0], dtype=np.int32)
                if body_data
                else np.zeros(len(cells), dtype=np.int32)
            )
            result["summary"]["analysis_modes"] = config["analysis_modes"]
            restraint_warnings = config.pop("restraint_warnings", None) or []
            if restraint_warnings:
                result["summary"].setdefault("warnings", []).extend(restraint_warnings)
            result["summary"]["min_mesh_quality"] = quality
            result["summary"]["total_seconds"] = round(time.monotonic() - started, 2)
            if config.get("solver") == "calculix-static":
                try:
                    progress_snapshot = final_solver_progress(folder, config)
                except (OSError, ValueError, OverflowError):
                    progress_snapshot = None
                if progress_snapshot is not None:
                    write_json(folder / SOLVER_PROGRESS_FILE, progress_snapshot)
                    result["summary"]["solver_progress"] = progress_snapshot
            result["config"] = config
            if mount_result := result["summary"].get("screw_mount"):
                from .result_access.generated_hardware import FILE_NAME, hardware_surfaces

                write_json(folder / FILE_NAME, hardware_surfaces(mount_result))
            result["id"] = identifier
            # Durable persisted contract: every result declares its own schema
            # version, coordinate frame, and length unit.
            result["schema_version"] = 1
            result["coordinate_frame"] = "study"
            result["length_unit"] = "mm"
            progress("Saving result fields and evidence")
            raw["metadata_json"] = raw_metadata_json(config.get("solver") or "builtin", raw)
            np.savez_compressed(folder / "fields.npz", **raw)
            write_json(folder / "result.json", result)
            write_result_summary(folder, result, model_folder=DATA / "models" / config["model_id"])
        else:
            raise ValueError(f"Unknown worker type: {kind}")
        status(
            folder,
            "complete",
            "Ready" if kind == "models" else "Solution ready · numerical checks passed",
        )
    except Exception as exc:
        traceback.print_exc()
        if staged and (root_folder / "model.json").exists():
            status(
                root_folder,
                "complete",
                "Rebuild failed; previous model retained: " + str(exc),
                build_error=str(exc),
            )
        elif kind == "runs" and is_run_attempt(root_folder):
            status(root_folder, "failed", str(exc))
            discard_run_attempt(root_folder)
        else:
            status(root_folder, "failed", str(exc))
        sys.exit(1)


if __name__ == "__main__":
    main()
