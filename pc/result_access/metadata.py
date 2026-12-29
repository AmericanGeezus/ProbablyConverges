"""Small, durable metadata for opening a saved result."""

from collections import Counter

from ..storage import RESULT_SUMMARY_FILE, read_json, write_json
from .fields import summary_view


def assembly_instance_metadata(model_folder):
    """Part identity and names for Results, without sending CAD mesh arrays."""
    from ..assembly_occurrences import shared_product_definitions

    try:
        model = read_json(model_folder / "model.json")
    except FileNotFoundError:
        return []
    instances = (model.get("assembly") or {}).get("instances", [])
    definitions = shared_product_definitions(model_folder / "model.step", instances)
    return [{"id": item["id"], "name": item.get("name"),
             "step_product_definition": definitions.get(item["id"], item.get("step_product_definition"))}
            for item in instances]


def assembly_faces_by_instance(model_folder):
    try:
        faces = read_json(model_folder / "model.json")["faces"]
    except FileNotFoundError:
        return {}
    by_instance = {}
    for face in faces:
        if "instance_id" in face:
            by_instance.setdefault(face["instance_id"], []).append(face["id"])
    return by_instance


def result_summary_payload(result, *, model_folder=None):
    payload = summary_view(result)
    if payload["summary"].get("assembly"):
        faces = assembly_faces_by_instance(model_folder)
        counts = Counter(result["face_ids"])
        payload["assembly_face_ids"] = faces
        payload["exterior"]["body_triangle_counts"] = {
            body: sum(counts[face] for face in owned) for body, owned in faces.items()
        }
    return payload


def write_result_summary(folder, result, *, model_folder=None):
    write_json(folder / RESULT_SUMMARY_FILE, result_summary_payload(result, model_folder=model_folder))


def read_result_summary(folder):
    try:
        return read_json(folder / RESULT_SUMMARY_FILE)
    except FileNotFoundError:
        return None
