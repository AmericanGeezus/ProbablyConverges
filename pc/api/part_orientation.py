"""Physical part orientation: one rigid map from original CAD to study frame.

A ``part_orientation`` record (DraftPhysical / RunInput / run ``input.json``)
describes how the imported geometry is placed into the study frame before
meshing and solving::

    study_point = rotation @ (source_point - source_center_mm) + offset

- ``source_center_mm`` is the center of the CURRENT model bounding box in the
  original CAD coordinates of the run's geometry revision. Submissions are
  rejected when it no longer matches that center within tolerance, so a stale
  orientation record cannot silently apply to different geometry.
- ``rotation`` is the absolute physical truth: an orthonormal, right-handed
  3x3 matrix. The client composes it; the backend validates it and uses it
  as-is. It never invents, repairs, or re-derives the rotation.
- ``center_at_origin`` selects the placement. When enabled, ``study_offset_mm``
  moves the rotated preview bounds center to the origin. When disabled, the
  original bounds center remains the pivot and keeps its original coordinates.
  Records without a placement option use the original zero offset.
- ``primary`` / ``secondary`` are reference-vector provenance records (see
  ``OrientationReference``) naming original-CAD directions the user aligned to
  signed cardinal target axes. Both are optional for centering with the
  imported rotation. Otherwise ``secondary`` may be null, accepting the
  closest rotation about the primary axis; there is no manual roll or angle
  field. ``turn_over_180`` records a half turn in the aligned plane (about the
  primary target normal) that the client applied while composing ``rotation``:
  it is NOT a flip of the requested signed target normal and has no separate
  backend effect.

A null (absent) ``part_orientation`` preserves the untransformed behavior
exactly: coordinates stay in the original CAD frame.

Transform ownership — every coordinate moves exactly once:

- ``pc.server`` submission validation and the offset-bore fit path transform a
  COPY of the model preview info through :func:`oriented_info`, so face,
  print-layer, bore/shoulder, and span validation runs in the study frame.
  That copy is validation/fit input only; it is never meshed or persisted.
- ``pc.geometry.volume_mesh`` maps the opened STEP model once, BEFORE meshing,
  so the single mesh handed to both solver adapters (scikit-fem and
  CalculiX/contact) is study-frame geometry. Face ids, triangle winding, and
  the archived ``model.step`` source stay unchanged: the map is rigid with
  determinant +1 and is applied in memory only.

Run inputs (load directions, supports, layer normals, bore/shoulder values)
are therefore interpreted and recorded in the study frame whenever a
``part_orientation`` is present.
"""

import math

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator

# Float32-safe tolerances: clients may round unit vectors and rotation
# matrices through graphics math, but a record beyond these bounds is not a
# rotation and is rejected rather than repaired.
UNIT_TOL = 1e-4
ORTHO_TOL = 1e-4
DIRECTION_TOL = 1e-4
POINT_SEPARATION_MM = 1e-6
REFERENCE_KINDS = ("face", "model_axis", "edge", "cylinder", "two_points")
_METHOD_FIELDS = {
    "face": "face_id",
    "cylinder": "face_id",
    "edge": "edge_id",
    "model_axis": "model_axis",
    "two_points": "points",
}


def _require_unit(vector, label):
    norm = float(np.linalg.norm(np.asarray(vector, dtype=float)))
    if not math.isfinite(norm) or abs(norm - 1.0) > UNIT_TOL:
        raise ValueError(f"{label} must be a unit direction")


def _require_cardinal(vector, label):
    magnitudes = sorted(abs(float(value)) for value in vector)
    if magnitudes != [0.0, 0.0, 1.0]:
        raise ValueError(f"{label} must be a signed cardinal axis such as [0, 0, 1]")


class OrientationReference(BaseModel):
    """One original-CAD reference direction and its requested study alignment.

    For a secondary reference, its component in the established primary plane
    is the alignment evidence; the whole original direction need not map to
    the secondary target if it also has a primary-normal component.

    ``direction`` is a unit vector in the ORIGINAL CAD coordinates of the
    geometry revision. ``target_axis`` is the signed cardinal study axis the
    user asked that direction to face. Method-specific fields name the actual
    CAD evidence the direction came from; exactly the field belonging to
    ``kind`` is required and any other is rejected, so a reference can never
    carry a meaningless or invented source.
    """

    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    kind: str
    direction: list[float] = Field(min_length=3, max_length=3)
    target_axis: list[float] = Field(min_length=3, max_length=3)
    face_id: int | None = Field(default=None, strict=True, ge=0)
    edge_id: int | None = Field(default=None, strict=True, ge=0)
    model_axis: list[float] | None = Field(default=None, min_length=3, max_length=3)
    points: list[list[float]] | None = None

    @model_validator(mode="after")
    def coherent(self):
        if self.kind not in REFERENCE_KINDS:
            raise ValueError(f"kind must be one of {', '.join(REFERENCE_KINDS)}")
        _require_unit(self.direction, "direction")
        _require_cardinal(self.target_axis, "target_axis")
        required = _METHOD_FIELDS[self.kind]
        supplied = {
            "face_id": self.face_id,
            "edge_id": self.edge_id,
            "model_axis": self.model_axis,
            "points": self.points,
        }
        if supplied[required] is None:
            raise ValueError(f"A {self.kind} reference needs {required}")
        for name, value in supplied.items():
            if name != required and value is not None:
                raise ValueError(f"{name} does not belong to a {self.kind} reference")
        if self.kind == "model_axis":
            _require_cardinal(self.model_axis, "model_axis")
            if (
                np.linalg.norm(
                    np.asarray(self.direction, dtype=float)
                    - np.asarray(self.model_axis, dtype=float)
                )
                > DIRECTION_TOL
            ):
                raise ValueError(
                    "direction must equal the signed model_axis of a model_axis reference"
                )
        if self.kind == "two_points":
            points = self.points
            if len(points) != 2 or any(len(point) != 3 for point in points):
                raise ValueError("points must be exactly two 3D points")
            start, end = (np.asarray(point, dtype=float) for point in points)
            step = end - start
            separation = float(np.linalg.norm(step))
            if separation < POINT_SEPARATION_MM:
                raise ValueError("two_points needs two noncoincident points")
            if (
                np.linalg.norm(np.asarray(self.direction, dtype=float) - step / separation)
                > DIRECTION_TOL
            ):
                raise ValueError("direction must follow the normalized p1 - p0 of two_points")
        return self


class PartOrientation(BaseModel):
    """Rigid placement of the original CAD geometry into the study frame."""

    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")

    source_center_mm: list[float] = Field(min_length=3, max_length=3)
    rotation: list[list[float]] = Field(min_length=3, max_length=3)
    primary: OrientationReference | None = None
    secondary: OrientationReference | None = None
    turn_over_180: bool = False
    center_at_origin: bool | None = Field(default=None, strict=True)
    study_offset_mm: list[float] | None = Field(default=None, min_length=3, max_length=3)

    @model_validator(mode="after")
    def coherent(self):
        if (self.center_at_origin is True) != (self.study_offset_mm is not None):
            raise ValueError("study_offset_mm must be supplied exactly when center_at_origin is true")
        if any(len(row) != 3 for row in self.rotation):
            raise ValueError("rotation must be 3 rows of 3 numbers")
        rotation = np.asarray(self.rotation, dtype=float)
        if np.max(np.abs(rotation @ rotation.T - np.eye(3))) > ORTHO_TOL:
            raise ValueError("rotation must be orthonormal")
        if abs(float(np.linalg.det(rotation)) - 1.0) > ORTHO_TOL:
            raise ValueError("rotation must be right-handed with determinant +1")
        if self.primary is None:
            if (
                self.center_at_origin is not True or self.secondary is not None
                or self.turn_over_180 or np.max(np.abs(rotation - np.eye(3))) > 1e-9
            ):
                raise ValueError("Placement without a primary reference must center the imported orientation.")
            return self
        # R is the physical truth, but the claimed reference evidence must
        # agree with it. Do not accept a receipt that says a face points to +Y
        # while the actual rigid transform sends it elsewhere.
        primary_target = np.asarray(self.primary.target_axis, dtype=float)
        mapped = rotation @ np.asarray(self.primary.direction, dtype=float)
        if np.linalg.norm(mapped - primary_target) > DIRECTION_TOL:
            raise ValueError("rotation does not map primary.direction to primary.target_axis")
        if self.secondary is not None:
            secondary_target = np.asarray(self.secondary.target_axis, dtype=float)
            if abs(float(np.dot(primary_target, secondary_target))) > 0.5:
                raise ValueError("primary and secondary target axes must not be parallel")
            mapped = rotation @ np.asarray(self.secondary.direction, dtype=float)
            component = mapped - float(np.dot(mapped, primary_target)) * primary_target
            length = float(np.linalg.norm(component))
            if length < 1e-8:
                raise ValueError("secondary direction has no component in the aligned plane")
            if (
                np.linalg.norm(component / length - secondary_target)
                > DIRECTION_TOL
            ):
                raise ValueError(
                    "rotation does not align the secondary in-plane direction with its target_axis"
                )
        return self


# -- rigid transform helpers (record dicts in, plain values out) ------------


def rotation_matrix(part_orientation):
    return np.asarray(part_orientation["rotation"], dtype=float)


def source_center(part_orientation):
    return np.asarray(part_orientation["source_center_mm"], dtype=float)


def study_offset(part_orientation):
    if part_orientation.get("center_at_origin") is False:
        return source_center(part_orientation)
    offset = part_orientation.get("study_offset_mm")
    return np.zeros(3) if offset is None else np.asarray(offset, dtype=float)


def transform_points(points, part_orientation):
    """Map original-CAD points to study coordinates."""
    values = np.asarray(points, dtype=float)
    flat = values.reshape(-1, 3)
    moved = (flat - source_center(part_orientation)) @ rotation_matrix(part_orientation).T
    moved += study_offset(part_orientation)
    return moved.reshape(values.shape)


def transform_directions(directions, part_orientation):
    """Map original-CAD direction vectors to study coordinates (rotation only)."""
    values = np.asarray(directions, dtype=float)
    flat = values.reshape(-1, 3)
    return (flat @ rotation_matrix(part_orientation).T).reshape(values.shape)


def _transformed_bounds(bounds, part_orientation):
    low = np.asarray(bounds[:3], dtype=float)
    high = np.asarray(bounds[3:], dtype=float)
    corners = np.array(
        [[x, y, z] for x in (low[0], high[0]) for y in (low[1], high[1]) for z in (low[2], high[2])]
    )
    moved = transform_points(corners, part_orientation)
    return [*moved.min(axis=0).tolist(), *moved.max(axis=0).tolist()]


def transform_info(info, part_orientation):
    """Return a study-frame copy of a model preview info record.

    Tessellation points, the bounding box, and per-face centers/bounds move by
    the rigid map. Triangle indices, face ids/ownership, area, units, and
    provenance fields (name, sha256, ...) are shared unchanged. The copy feeds
    validation and fit paths only; the solver mesh receives the same rigid map
    once in ``pc.geometry.volume_mesh`` before meshing.
    """
    rotation = rotation_matrix(part_orientation)
    points = transform_points(info["points"], part_orientation)
    bounds = (
        [*points.min(axis=0).tolist(), *points.max(axis=0).tolist()]
        if part_orientation.get("center_at_origin") is not None
        else _transformed_bounds(info["bounds"], part_orientation)
    )
    faces = []
    for face in info["faces"]:
        entry = {**face}
        entry["center"] = transform_points([face["center"]], part_orientation)[0].tolist()
        entry["bounds"] = _transformed_bounds(face["bounds"], part_orientation)
        if "outward_normal" in face:
            entry["outward_normal"] = (rotation @ face["outward_normal"]).tolist()
        if "support_basis" in face:
            entry["support_basis"] = {
                key: [[*(rotation @ row[:3]).tolist(), *(rotation @ row[3:]).tolist()] for row in rows]
                for key, rows in face["support_basis"].items()
            }
        faces.append(entry)
    return {
        **info,
        "points": points.tolist(),
        "bounds": bounds,
        "faces": faces,
        **({"support_frame": {**info["support_frame"],
                              "center": transform_points(info["support_frame"]["center"], part_orientation).tolist()}}
           if "support_frame" in info else {}),
    }


# -- model-dependent validation ---------------------------------------------


def check_source_center(part_orientation, info):
    """Reject an orientation record pinned to different geometry."""
    bounds = np.asarray(info["bounds"], dtype=float)
    center = (bounds[:3] + bounds[3:]) / 2
    span = float(np.max(bounds[3:] - bounds[:3]))
    tolerance = max(1e-3, 1e-4 * span)
    requested = np.asarray(part_orientation["source_center_mm"], dtype=float)
    if not np.isfinite(requested).all() or np.max(np.abs(requested - center)) > tolerance:
        raise ValueError(
            "part_orientation.source_center_mm does not match the current model "
            "bounding-box center. Choose the orientation on this geometry revision."
        )


def _face_normal(info, face_id):
    indices = [index for index, owner in enumerate(info["face_ids"]) if owner == face_id]
    if not indices:
        raise ValueError(f"Reference face {face_id} has no preview surface")
    triangle = np.asarray(info["points"], dtype=float)[
        np.asarray(info["triangles"], dtype=int)[indices[0]]
    ]
    normal = np.cross(triangle[1] - triangle[0], triangle[2] - triangle[0])
    length = float(np.linalg.norm(normal))
    if length < 1e-12:
        raise ValueError(f"Reference face {face_id} has no usable surface normal")
    return normal / length


def check_references(part_orientation, info):
    """Validate face-kind references against the actual model faces.

    Face references are checked against the preview tessellation (existence,
    flat type, normal agreement). Edge, cylinder, model-axis and two-point
    references are validated structurally at record level; their CAD evidence
    is not present in the preview cache, so nothing more is invented here.
    """
    faces = {face["id"]: face for face in info["faces"]}
    for label, reference in (
        ("primary", part_orientation.get("primary")),
        ("secondary", part_orientation.get("secondary")),
    ):
        if reference is None:
            continue
        if reference["kind"] == "face":
            face = faces.get(reference["face_id"])
            if face is None:
                raise ValueError(
                    f"{label} reference face {reference['face_id']} does not belong to this model"
                )
            if face["type"] != "Plane":
                raise ValueError(f"{label} face reference needs a flat face")
            normal = _face_normal(info, reference["face_id"])
            if (
                abs(float(np.dot(normal, np.asarray(reference["direction"], dtype=float))))
                < 0.999
            ):
                raise ValueError(
                    f"{label} reference direction does not match the selected flat face"
                )
        elif reference["kind"] == "cylinder":
            face = faces.get(reference["face_id"])
            if face is None:
                raise ValueError(
                    f"{label} reference face {reference['face_id']} does not belong to this model"
                )
            if face["type"] not in ("Cylinder", "Cone"):
                raise ValueError(
                    f"{label} cylinder reference needs a cylindrical or conical face"
                )


def oriented_info(info, part_orientation):
    """Validate the record against the current model, then map its preview info.

    Raises ValueError with an explicit message on a stale source center or a
    reference that does not belong to the model. On success returns the
    study-frame info copy described in :func:`transform_info`.
    """
    check_source_center(part_orientation, info)
    check_references(part_orientation, info)
    transformed = transform_info(info, part_orientation)
    if part_orientation.get("primary") is None:
        lower, upper = np.asarray(transformed["bounds"]).reshape(2, 3)
        tolerance = max(1e-6, 1e-8 * np.max(upper - lower))
        if np.max(np.abs((lower + upper) / 2)) > tolerance:
            raise ValueError("Centering without rotation must place the model bounds at the study origin.")
    return transformed
