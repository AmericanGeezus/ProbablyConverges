"""Bounded top-N result peaks per body, computed from archived solver samples."""

from pathlib import Path

import numpy as np

from ..postprocess import layer_indicators, strain_norm, tensor_from_voigt, von_mises
from ..regional_volume import integration_point_positions
from .fields import FIELD_CATALOG
from .metadata import assembly_instance_metadata

# One label/unit/basis table, derived from the authoritative field catalog so
# peak labels can never drift from the summary and exterior projections.
PEAK_FIELDS = {
    name: {
        "label": entry["label"],
        "unit": entry["unit"],
        "basis": entry["peak_basis"],
        "coordinate_frame": entry["coordinate_frame"],
        "glossary_term": entry["glossary_term"],
    }
    for name, entry in FIELD_CATALOG.items()
}
MAX_PEAK_FIELDS = len(PEAK_FIELDS)
MAX_POINTS_PER_BODY = 20
_LAYER_FIELDS = {
    name for name, entry in FIELD_CATALOG.items() if entry["not_evaluated_possible"]
}


def _top_indices(values, indices, n):
    if not len(indices):
        return indices
    subset = values[indices]
    if len(indices) <= n:
        order = np.argsort(-subset, kind="stable")
    else:
        candidates = np.argpartition(subset, -n)[-n:]
        order = candidates[np.argsort(-subset[candidates], kind="stable")]
    return indices[order]


def _finite_range(values):
    finite = values[np.isfinite(values)]
    if not len(finite):
        return None
    return [float(finite.min()), float(finite.max())]


def _body_metadata(summary, config, model_folder):
    assembly = summary.get("assembly") or {}
    instances = assembly.get("instances") or []
    try:
        identity = {
            item["id"]: item for item in assembly_instance_metadata(Path(model_folder))
        }
    except (OSError, ValueError):
        identity = {}
    if instances:
        return [
            {
                "body": int(item["instance_id"]),
                "name": identity.get(item["instance_id"], {}).get("name"),
                "step_product_definition": identity.get(item["instance_id"], {}).get(
                    "step_product_definition"
                ),
                "material": item.get("material"),
                "layer": (config.get("assembly_assignments", {}).get(str(item["instance_id"])) or {}).get("layer_orientation"),
                "printed": bool((config.get("assembly_assignments", {}).get(str(item["instance_id"])) or {}).get("print_configuration")),
            }
            for item in instances
        ]
    material = config.get("material") or {}
    return [{
        "body": 0,
        "name": material.get("name"),
        "material": material.get("name"),
        "layer": config.get("layer_orientation"),
        "printed": bool((config.get("layer_orientation") or {}).get("print_configuration")),
    }]


def body_peak_view(folder, summary, config, model_folder, requested_fields, n, selected_bodies):
    """Return bounded peaks keyed by body and field without sending result arrays."""
    folder = Path(folder)
    fields = list(requested_fields or PEAK_FIELDS)
    if not fields:
        fields = list(PEAK_FIELDS)
    if len(fields) > MAX_PEAK_FIELDS or len(set(fields)) != len(fields):
        raise ValueError("Choose distinct supported result fields.")
    unknown = [field for field in fields if field not in PEAK_FIELDS]
    if unknown:
        raise ValueError(f"Unsupported result field {unknown[0]!r}.")
    if not 1 <= n <= MAX_POINTS_PER_BODY:
        raise ValueError(f"n must be between 1 and {MAX_POINTS_PER_BODY}")

    bodies = _body_metadata(summary, config, model_folder)
    known_bodies = {item["body"] for item in bodies}
    selected = set(selected_bodies or [])
    if selected and not selected <= known_bodies:
        raise ValueError("Choose bodies from the saved result.")
    if selected:
        bodies = [item for item in bodies if item["body"] in selected]

    path = folder / "fields.npz"
    if not path.is_file():
        raise ValueError("Raw solver samples are unavailable for this run.")
    with np.load(path, allow_pickle=False) as archive:
        points = np.asarray(archive["points"], dtype=float)
        cells = np.asarray(archive["cells"], dtype=int)
        if "cell_instances" not in archive:
            raise ValueError("The saved body ownership is unavailable for this run.")
        cell_instances = np.asarray(archive["cell_instances"], dtype=int)
        u = np.asarray(archive["u"], dtype=float)
        nodal_displacement = np.asarray(archive["nodal_displacement"], dtype=float) if "nodal_displacement" in archive else None
        nodal_points = np.asarray(archive["nodal_points"], dtype=float) if "nodal_points" in archive else None
        dof_locations = np.asarray(archive["dof_locations"], dtype=float) if "dof_locations" in archive else None
        sample_mode = "stress_samples" in archive and "strain_samples" in archive
        stress = np.asarray(archive["stress_samples"], dtype=float) if sample_mode else None
        strain = np.asarray(archive["strain_samples"], dtype=float) if sample_mode else None
        cell_vm = np.asarray(archive["cell_von_mises"], dtype=float) if "cell_von_mises" in archive else None
        cell_strain = np.asarray(archive["cell_strain"], dtype=float) if "cell_strain" in archive else None
        directional_cells = {
            name: np.asarray(archive["cell_" + name], dtype=float)
            for name in _LAYER_FIELDS
            if "cell_" + name in archive
        }
        peeq = np.asarray(archive["peeq_samples"], dtype=float) if "peeq_samples" in archive else None
        shell = np.asarray(archive["element_shell_fraction"], dtype=float) if "element_shell_fraction" in archive else None
    if points.ndim != 2 or points.shape[1] != 3 or cells.ndim != 2 or cells.shape[1] not in (4, 10):
        raise ValueError("The saved solver mesh is malformed.")
    if cell_instances.shape != (len(cells),):
        raise ValueError("The saved body ownership does not match the solver mesh.")
    if nodal_displacement is None and u.ndim == 2:
        nodal_displacement = u
        nodal_points = points
    elif nodal_displacement is None and u.ndim == 1 and dof_locations is not None:
        node_count = u.size // 3
        locations = np.asarray(dof_locations)
        if (
            u.size % 3 == 0
            and locations.shape == (3, 3 * node_count)
            and np.allclose(locations[:, 0::3], locations[:, 1::3])
            and np.allclose(locations[:, 0::3], locations[:, 2::3])
        ):
            nodal_displacement = u.reshape(node_count, 3)
            nodal_points = locations[:, 0::3].T
    if nodal_displacement is None or nodal_points is None:
        raise ValueError("The saved nodal displacements are unavailable for this run.")
    if nodal_displacement.shape != (len(nodal_points), 3) or nodal_points.shape[1] != 3:
        raise ValueError("The saved nodal displacements are malformed.")
    if u.shape != (len(points), 3) and not (u.ndim == 1 and nodal_displacement is not None):
        raise ValueError("The saved displacement samples are malformed.")
    if sample_mode and (stress.shape != (len(cells) * 4, 8) or strain.shape != stress.shape):
        raise ValueError("The saved solver samples are malformed.")
    if not sample_mode and (cell_vm is None or cell_strain is None or cell_vm.shape != (len(cells),) or cell_strain.shape != (len(cells),)):
        raise ValueError("The saved solver values are unavailable for this run.")
    if peeq is not None and (peeq.shape != (len(cells) * 4, 3) or not np.isfinite(peeq).all()):
        raise ValueError("The saved permanent-strain samples are malformed.")
    if shell is not None and shell.shape != (len(cells),):
        raise ValueError("The saved print-shell fractions are malformed.")
    finite_arrays = [points, cells, u, nodal_points, nodal_displacement, cell_vm, cell_strain, *directional_cells.values()]
    if sample_mode:
        finite_arrays.extend([stress, strain])
    if not all(np.isfinite(value).all() for value in finite_arrays if value is not None):
        raise ValueError("The saved solver samples contain non-finite values.")

    assembly = bool(summary.get("assembly"))
    owners = cell_instances
    present_bodies = set(np.unique(owners).tolist())
    missing_bodies = known_bodies - present_bodies
    if missing_bodies:
        raise ValueError("The saved body ownership does not cover every reported body.")
    body_cells = {item["body"]: np.flatnonzero(owners == item["body"]) for item in bodies}
    body_nodes = (
        {item["body"]: np.arange(len(nodal_points)) for item in bodies}
        if not sample_mode and not assembly
        else {body: np.unique(cells[indices]) for body, indices in body_cells.items()}
    )
    element_centers = points[cells[:, :4]].mean(axis=1)
    displacement_values = np.linalg.norm(nodal_displacement, axis=1)

    if sample_mode:
        sample_ids = stress[:, :2].astype(int)
        sample_elements = sample_ids[:, 0] - 1
        if np.any(sample_elements < 0) or np.any(sample_elements >= len(cells)):
            raise ValueError("The saved stress samples reference invalid elements.")
        sample_bodies = owners[sample_elements]
        stress_tensors = tensor_from_voigt(stress[:, 2:])
        vm = von_mises(stress_tensors)
        strain_values = strain_norm(tensor_from_voigt(strain[:, 2:]))
        layer_values = {name: np.full(len(stress), np.nan) for name in _LAYER_FIELDS}
        for item in bodies:
            layer = item["layer"]
            if not layer or not layer.get("build_direction") or not layer.get("properties"):
                continue
            mask = sample_bodies == item["body"]
            if item["printed"]:
                if shell is None:
                    continue
                mask &= np.repeat(shell > 0, 4)
            if not mask.any():
                continue
            indicators = layer_indicators(
                stress_tensors[mask],
                layer["build_direction"],
                layer["properties"],
                vm[mask],
            )
            for name, values in indicators.items():
                layer_values[name][mask] = values
        sources = {
            "displacement": (displacement_values, None, "node"),
            "von_mises": (vm, sample_ids, "integration point"),
            "strain": (strain_values, sample_ids, "integration point"),
            "plastic_strain": ((peeq[:, 2] * 100 if peeq is not None else None), (peeq[:, :2].astype(int) if peeq is not None else None), "integration point"),
            **{name: (values, sample_ids, "integration point") for name, values in layer_values.items()},
        }
    else:
        sources = {
            "displacement": (displacement_values, None, "node"),
            "von_mises": (cell_vm, None, "element mean"),
            "strain": (cell_strain, None, "element mean"),
            "plastic_strain": (None, None, "element mean"),
            **{name: (directional_cells.get(name), None, "element mean") for name in _LAYER_FIELDS},
        }
    metadata = []
    for name in fields:
        values, _, basis = sources[name]
        available = values is not None and bool(np.isfinite(values).any())
        entry = {
            "name": name,
            **PEAK_FIELDS[name],
            "basis": basis,
            "available": available,
            "range": _finite_range(values) if available else None,
        }
        if not available:
            entry["reason"] = "This run has no saved values for this field."
        metadata.append(entry)

    coordinate_cache = {}

    def coordinates(rows):
        key = tuple(tuple(int(value) for value in row) for row in rows)
        if key not in coordinate_cache:
            coordinate_cache[key] = integration_point_positions(points, cells, rows)
        return coordinate_cache[key]

    body_records = []
    all_selected_points = []
    for item in bodies:
        body = item["body"]
        peaks = {}
        for field in metadata:
            name = field["name"]
            if not field["available"]:
                continue
            values, ids, basis = sources[name]
            if basis == "node":
                indices = body_nodes[body]
                indices = indices[np.isfinite(values[indices])]
            elif basis == "element mean":
                indices = body_cells[body]
                indices = indices[np.isfinite(values[indices])]
            else:
                indices = np.flatnonzero((sample_bodies == body) & np.isfinite(values))
            chosen = _top_indices(values, indices, n)
            records = []
            if basis == "node":
                positions = nodal_points[chosen] if len(chosen) else []
            elif basis == "element mean":
                positions = element_centers[chosen] if len(chosen) else []
            else:
                positions = coordinates(ids[chosen]) if len(chosen) else []
            for rank, (index, position) in enumerate(zip(chosen, positions, strict=True), 1):
                record = {
                    "value": float(values[index]),
                    "at_mm": [float(value) for value in position],
                    "basis": basis,
                }
                if basis == "node":
                    record["node"] = int(index) + 1
                elif basis == "element mean":
                    record["element"] = int(index) + 1
                else:
                    record["element"] = int(ids[index, 0])
                    record["sample"] = int(ids[index, 1])
                records.append(record)
                all_selected_points.append(record["at_mm"])
            peaks[name] = records
        body_records.append({
            "body": body,
            "name": item["name"],
            "step_product_definition": item.get("step_product_definition"),
            "material": item["material"],
            "peaks": peaks,
        })

    notes = []
    if any(name in _LAYER_FIELDS for name in fields):
        notes.append(
            "Layer and yield peaks are recomputed from saved integration-point stress."
            if sample_mode
            else "Layer and yield peaks use saved element-mean values."
        )
    if "plastic_strain" in fields:
        notes.append("Permanent strain is shown in percent.")
    bounds = None
    if all_selected_points:
        array = np.asarray(all_selected_points)
        bounds = [*array.min(axis=0).tolist(), *array.max(axis=0).tolist()]
    return {
        "coordinate_frame": "study",
        "n": n,
        "fields": metadata,
        "bodies": body_records,
        "bounds": bounds,
        "notes": notes,
    }
