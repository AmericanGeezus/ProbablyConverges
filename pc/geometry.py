"""Gmsh adapter. CAD face IDs survive meshing within an immutable STEP import."""

from contextlib import contextmanager
import hashlib
import math
import gmsh
import numpy as np
from scipy.spatial.transform import Rotation


GMSH_VERBOSITY = None  # Production default: preserve Gmsh's normal logging.


@contextmanager
def opened(path, threads=8, *, allow_assembly=False, interruptible=True):
    gmsh.initialize(interruptible=interruptible)
    try:
        if GMSH_VERBOSITY is not None:
            gmsh.option.setNumber("General.Verbosity", GMSH_VERBOSITY)
        gmsh.option.setNumber("General.NumThreads", threads)
        gmsh.option.setString("Geometry.OCCTargetUnit", "MM")
        gmsh.open(str(path))
        volumes = gmsh.model.getEntities(3)
        if not volumes or (len(volumes) != 1 and not allow_assembly):
            raise ValueError(
                f"This first version needs one connected solid; found {len(volumes)}. Export a single solid or fuse touching parts in CAD."
            )
        yield
    finally:
        gmsh.finalize()


def configure_mesh(size):
    gmsh.option.setNumber("Mesh.MeshSizeMin", size / 3)
    gmsh.option.setNumber("Mesh.MeshSizeMax", size)
    gmsh.option.setNumber("Mesh.MeshSizeFromCurvature", 20)
    gmsh.option.setNumber("Mesh.MinimumCirclePoints", 20)
    gmsh.option.setNumber("Mesh.ElementOrder", 1)
    gmsh.option.setNumber("Mesh.Algorithm3D", 10)  # HXT: parallel meshing of a single volume.
    gmsh.model.mesh.setSize(gmsh.model.getEntities(0), size)


def nodes():
    tags, xyz, _ = gmsh.model.mesh.getNodes()
    order = np.argsort(tags)
    return tags[order], np.asarray(xyz).reshape(-1, 3)[order]


def surface_data(tags, internal=(), support_frame=None):
    """Exterior triangles and their CAD face owners; `internal` faces are skipped."""
    triangles, owners, faces = [], [], []
    for _, tag in gmsh.model.getEntities(2):
        if tag in internal:
            continue
        _, ids = gmsh.model.mesh.getElementsByType(2, tag)
        tri = np.searchsorted(tags, ids).reshape(-1, 3)
        triangles.extend(tri.tolist())
        owners.extend([tag] * len(tri))
        faces.append(
            {
                "id": tag,
                "type": gmsh.model.getType(2, tag),
                "area_mm2": gmsh.model.occ.getMass(2, tag),
                "center": list(gmsh.model.occ.getCenterOfMass(2, tag)),
                "bounds": list(gmsh.model.getBoundingBox(2, tag)),
            }
        )
        if support_frame is not None and len(tri):
            from .support_geometry import restraint_basis

            points, center, span = support_frame
            faces[-1]["support_basis"] = restraint_basis(tag, points[np.unique(tri)], center, span)
    return triangles, owners, faces


ASSEMBLY_MESH_WORK_BUDGET = 12000.0


def _round_mesh_mm(value):
    """Round a positive mesh target cleanly without collapsing tiny values to zero."""
    val = float(value)
    if not np.isfinite(val) or val <= 0.0:
        return None
    if val >= 0.05:
        return round(val, 2)
    return float(f"{val:.3g}")


def suggest_assembly_mesh_sizes(body_metrics, work_budget=ASSEMBLY_MESH_WORK_BUDGET):
    """Return (global_mm, basis, per_body_mm) for an assembly first-pass mesh.

    Each solid uses h_i = min(L_i / 16, (2/3) * (2 * V_i / A_i)), where L_i is
    the solid's longest bounding-box extent, V_i is volume, and A_i is surface
    area. 2*V/A is a characteristic thickness proxy (sensitive to perforations),
    not a measured minimum thickness. All copies contribute to the cubic work
    sum W = sum(V_i / h_i^3); when W exceeds work_budget (an empirical tuning
    knob for first-pass runtime, not a predicted tet count or accuracy claim),
    all targets scale uniformly by (W / work_budget)^(1/3).

    The global fallback uses (sum(V_i) / min(W, work_budget))^(1/3) so its
    cubic work matches the scaled per-body suggestion.
    """
    budget = float(work_budget) if np.isfinite(work_budget) and work_budget > 0 else ASSEMBLY_MESH_WORK_BUDGET
    raw = []
    for entry in body_metrics:
        body_id = entry.get("id")
        longest = float(entry.get("longest_mm", 0.0) or 0.0)
        volume = float(entry.get("volume_mm3", 0.0) or 0.0)
        area = float(entry.get("surface_area_mm2", 0.0) or 0.0)
        if not np.isfinite(longest) or longest <= 0.0:
            continue
        h_raw = longest / 16.0
        if np.isfinite(volume) and volume > 0.0 and np.isfinite(area) and area > 0.0:
            thickness_proxy = (2.0 / 3.0) * ((2.0 * volume) / area)
            if np.isfinite(thickness_proxy) and thickness_proxy > 0.0:
                h_raw = min(h_raw, thickness_proxy)
        h_raw = max(h_raw, 1e-6)
        raw.append((body_id, h_raw, volume if np.isfinite(volume) and volume > 0.0 else 0.0))

    if not raw:
        return None, None, {}

    work = sum(volume / (h_raw ** 3) for _, h_raw, volume in raw if volume > 0.0)
    total_volume = sum(volume for _, _, volume in raw if volume > 0.0)
    scale = (work / budget) ** (1.0 / 3.0) if work > budget else 1.0

    per_body = {}
    for body_id, h_raw, _ in raw:
        rounded = _round_mesh_mm(h_raw * scale)
        if body_id is not None and rounded is not None:
            per_body[body_id] = rounded

    if total_volume > 0.0 and work > 0.0:
        global_raw = (total_volume / min(work, budget)) ** (1.0 / 3.0)
        global_mm = _round_mesh_mm(global_raw)
    else:
        global_mm = _round_mesh_mm(min(h_raw for _, h_raw, _ in raw) * scale)

    basis = (
        "assembly characteristic-thickness estimate (scaled to first-pass budget)"
        if scale > 1.0 + 1e-6
        else "assembly characteristic-thickness estimate"
    )
    return global_mm, basis, per_body


def suggest_mesh_size(longest_mm, volume_mm3, surface_area_mm2):
    """Return (suggested_mm, basis) for a moderate first-run global mesh."""
    longest = max(float(longest_mm), 1e-6)
    span_target = longest / 16.0
    floor = longest / 45.0
    if volume_mm3 > 0 and surface_area_mm2 > 0:
        thickness_est = (2.0 * float(volume_mm3)) / float(surface_area_mm2)
        if thickness_est < span_target * 0.9:
            if thickness_est < floor:
                return round(floor, 2), "thin-wall estimate (floored for first-run speed)"
            return round(thickness_est, 2), "thin-wall estimate"
    return round(span_target, 2), "part span estimate (longest side ÷ 16)"


def preview(path):
    with opened(path, allow_assembly=True):
        volumes = gmsh.model.getEntities(3)
        assembly = len(volumes) > 1
        if assembly:
            from .assembly_geometry import describe_assembly

            instances, assembly_faces, candidates = describe_assembly(volumes)
        bounds = np.array(gmsh.model.getBoundingBox(-1, -1))
        longest = float(max(bounds[3:] - bounds[:3]))
        size = longest / 16
        configure_mesh(size)
        gmsh.option.setNumber("Mesh.MeshSizeMin", size / 1000)
        gmsh.option.setNumber("Mesh.MeshSizeFromCurvature", 64)
        gmsh.option.setNumber("Mesh.MinimumCirclePoints", 64)
        gmsh.model.mesh.generate(2)
        tags, points = nodes()
        center = (bounds[:3] + bounds[3:]) / 2
        span = max(np.linalg.norm(bounds[3:] - bounds[:3]), 1e-12)
        triangles, face_ids, faces = surface_data(tags, support_frame=(points, center, span))
        if assembly:
            for face in faces:
                face.update(assembly_faces[face["id"]])
        volume_mm3 = sum(gmsh.model.occ.getMass(*volume) for volume in volumes)
        surface_area_mm2 = sum(float(face.get("area_mm2", 0.0) or 0.0) for face in faces)
        if assembly:
            area_by_instance = {}
            for face in faces:
                inst_id = face.get("instance_id")
                if inst_id is not None:
                    area_by_instance[inst_id] = area_by_instance.get(inst_id, 0.0) + float(face.get("area_mm2", 0.0) or 0.0)
            volume_by_instance = {tag: float(gmsh.model.occ.getMass(*volume)) for volume in volumes for tag in [volume[1]]}
            body_metrics = []
            for instance in instances:
                b = instance["bounds"]
                body_metrics.append({
                    "id": instance["id"],
                    "longest_mm": float(max(b[3] - b[0], b[4] - b[1], b[5] - b[2])),
                    "volume_mm3": volume_by_instance.get(instance["id"], 0.0),
                    "surface_area_mm2": area_by_instance.get(instance["id"], 0.0),
                })
            suggested_mesh_mm, suggested_mesh_basis, suggested_by_body = suggest_assembly_mesh_sizes(body_metrics)
            if suggested_mesh_mm is None:
                suggested_mesh_mm, suggested_mesh_basis = suggest_mesh_size(longest, volume_mm3, surface_area_mm2)
            for instance in instances:
                if instance["id"] in suggested_by_body:
                    instance["suggested_mesh_mm"] = suggested_by_body[instance["id"]]
        else:
            suggested_mesh_mm, suggested_mesh_basis = suggest_mesh_size(longest, volume_mm3, surface_area_mm2)
        from .print_cavity import describe_cavities

        cavities = describe_cavities(volumes)
        cavity_faces = {face for body in cavities.values() for entry in body["cavities"] for face in entry["faces"]}
        for face in faces:
            if face["id"] in cavity_faces:
                face["cavity"] = True
        return {
            "points": points.tolist(),
            "triangles": triangles,
            "face_ids": face_ids,
            "faces": faces,
            "bounds": bounds.tolist(),
            "units": "mm",
            "volume_mm3": volume_mm3,
            "cavities": cavities,
            "suggested_mesh_mm": suggested_mesh_mm,
            "suggested_mesh_basis": suggested_mesh_basis,
            "preview_version": 2,
            "support_frame": {"center": center.tolist(), "span": float(span)},
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            **({"assembly": {"instances": instances, "candidates": candidates}} if assembly else {}),
        }


CURVATURE_SEGMENTS = 20
CURVATURE_BACKGROUND_FLOOR_DIVISOR = 4.0
CURVATURE_PRIORITY_FLOOR_DIVISOR = 6.0
CURVATURE_REFINED_FLOOR_DIVISOR = 3.0
MIN_CIRCLE_POINTS = 8


def _surface_max_curvature(tag):
    """Return the maximum absolute principal curvature (1/mm) sampled on an OCC surface."""
    surface_type = gmsh.model.getType(2, tag)
    if surface_type == "Plane":
        return 0.0
    lo, hi = gmsh.model.getParametrizationBounds(2, tag)
    grid = (0.5,) if surface_type in ("Cylinder", "Sphere") else (0.15, 0.5, 0.85)
    max_k = 0.0
    for a in grid:
        u = lo[0] + a * (hi[0] - lo[0])
        for b in grid:
            v = lo[1] + b * (hi[1] - lo[1])
            try:
                cmax, cmin, _, _ = gmsh.model.getPrincipalCurvatures(tag, [u, v])
                k = max(abs(float(cmax[0])), abs(float(cmin[0])))
                if math.isfinite(k) and k > max_k:
                    max_k = k
            except Exception:
                continue
    return max_k


def _curve_max_curvature(tag):
    """Return the maximum absolute curvature (1/mm) sampled on an OCC curve."""
    curve_type = gmsh.model.getType(1, tag)
    if curve_type == "Line":
        return 0.0
    lo, hi = gmsh.model.getParametrizationBounds(1, tag)
    grid = (0.5,) if curve_type == "Circle" else (0.15, 0.5, 0.85)
    max_k = 0.0
    for a in grid:
        u = lo[0] + a * (hi[0] - lo[0])
        try:
            values = gmsh.model.getCurvature(1, tag, [u])
            k = abs(float(values[0]))
            if math.isfinite(k) and k > max_k:
                max_k = k
        except Exception:
            continue
    return max_k


def _quantize_size(value):
    """Group nearly identical curvature targets into ~5% bins to keep native fields compact."""
    return round(1.05 ** round(math.log(max(value, 1e-6), 1.05)), 4)


def configure_volume_mesh(size, instance_sizes=None, refinement=None, priority_faces=None, volume_parents=None):
    """Configure an OCC-computed, region- and role-aware native Gmsh size field.

    Replaces Gmsh's global ``MeshSizeFromCurvature`` + global ``MeshSizeMin``
    coupling so local face refinement never silently triggers curvature
    refinement on untouched bodies or distant bolt holes.
    """
    targets = {int(key): float(value) for key, value in (instance_sizes or {}).items()}
    refined_faces = set(refinement["faces"]) if refinement else set()
    active_faces = set(priority_faces or ())
    ref_size = float(refinement["size_mm"]) if refinement else None
    ref_dist = float(refinement["distance_mm"]) if refinement else None

    gmsh.option.setNumber("Mesh.ElementOrder", 1)
    gmsh.option.setNumber("Mesh.Algorithm3D", 10)  # HXT: parallel meshing of a single volume.
    gmsh.option.setNumber("Mesh.MeshSizeFromCurvature", 0)
    gmsh.option.setNumber("Mesh.MinimumCirclePoints", MIN_CIRCLE_POINTS)
    gmsh.option.setNumber("Mesh.MeshSizeExtendFromBoundary", 0)
    gmsh.option.setNumber("Mesh.MeshSizeFromPoints", 0)

    field = gmsh.model.mesh.field
    base_fields = []
    surface_target = {}
    curve_target = {}
    point_target = {}
    all_sizes = [float(size), *targets.values()]
    min_allowed = [
        min(all_sizes) / CURVATURE_PRIORITY_FLOOR_DIVISOR,
    ]
    if ref_size is not None:
        min_allowed.append(ref_size / CURVATURE_REFINED_FLOOR_DIVISOR)

    def _curvature_size(k, body_target, *, is_refined, is_priority):
        if k <= 1e-12:
            return None
        if is_refined and ref_size is not None:
            cap = min(body_target, ref_size)
            floor = cap / CURVATURE_REFINED_FLOOR_DIVISOR
        elif is_priority:
            cap = body_target
            floor = body_target / CURVATURE_PRIORITY_FLOOR_DIVISOR
        else:
            cap = body_target
            floor = body_target / CURVATURE_BACKGROUND_FLOOR_DIVISOR
        h = min(cap, max(floor, (2.0 * math.pi) / (CURVATURE_SEGMENTS * k)))
        return h if h < cap * 0.99 else None

    def _record(mapping, tag, value):
        previous = mapping.get(tag)
        if previous is None or value < previous:
            mapping[tag] = value

    # Filled cavity cores share their parent body's sizing; their faces are the body's.
    volume_parents = volume_parents or {}
    pieces = {}
    for core, parent in volume_parents.items():
        pieces.setdefault(parent, []).append(core)
    bodies = [entity for entity in gmsh.model.getEntities(3) if entity[1] not in volume_parents]
    for _, body in bodies:
        body_target = targets.get(body, float(size))
        surfaces = gmsh.model.getBoundary([(3, body)], oriented=False)
        curves = gmsh.model.getBoundary(surfaces, combined=False, oriented=False)
        vertices = gmsh.model.getBoundary(curves, combined=False, oriented=False)

        if targets:
            selected = [tag for _, tag in surfaces if tag in refined_faces]
            if selected:
                distance = field.add("Distance")
                field.setNumbers(distance, "SurfacesList", selected)
                field.setNumber(distance, "Sampling", 100)
                base = field.add("Threshold")
                field.setNumber(base, "InField", distance)
                field.setNumber(base, "SizeMin", ref_size)
                field.setNumber(base, "SizeMax", body_target)
                field.setNumber(base, "DistMin", 0)
                field.setNumber(base, "DistMax", ref_dist)
            else:
                base = field.add("MathEval")
                field.setString(base, "F", str(body_target))
            restricted = field.add("Restrict")
            field.setNumber(restricted, "InField", base)
            for name, entities in (
                ("VolumesList", [(3, body)] + [(3, core) for core in pieces.get(body, [])]),
                ("SurfacesList", surfaces),
                ("CurvesList", curves),
                ("PointsList", vertices),
            ):
                field.setNumbers(restricted, name, sorted({tag for _, tag in entities}))
            base_fields.append(restricted)

        curve_roles = {}
        for _, surf in surfaces:
            is_refined = surf in refined_faces
            is_priority = surf in active_faces
            surf_curves = gmsh.model.getBoundary([(2, surf)], combined=False, oriented=False)
            for _, curve in surf_curves:
                prev_ref, prev_pri = curve_roles.get(curve, (False, False))
                curve_roles[curve] = (prev_ref or is_refined, prev_pri or is_priority)
            k = _surface_max_curvature(surf)
            h = _curvature_size(k, body_target, is_refined=is_refined, is_priority=is_priority)
            if h is not None:
                _record(surface_target, surf, h)
                for _, curve in surf_curves:
                    _record(curve_target, curve, h)
                    for _, pt in gmsh.model.getBoundary([(1, curve)], combined=False, oriented=False):
                        _record(point_target, pt, h)

        for curve, (is_refined, is_priority) in curve_roles.items():
            k = _curve_max_curvature(curve)
            h = _curvature_size(k, body_target, is_refined=is_refined, is_priority=is_priority)
            if h is not None:
                _record(curve_target, curve, h)
                for _, pt in gmsh.model.getBoundary([(1, curve)], combined=False, oriented=False):
                    _record(point_target, pt, h)

    if not targets:
        if refinement:
            distance = field.add("Distance")
            field.setNumbers(distance, "SurfacesList", refinement["faces"])
            field.setNumber(distance, "Sampling", 100)
            threshold = field.add("Threshold")
            field.setNumber(threshold, "InField", distance)
            field.setNumber(threshold, "SizeMin", ref_size)
            field.setNumber(threshold, "SizeMax", float(size))
            field.setNumber(threshold, "DistMin", 0)
            field.setNumber(threshold, "DistMax", ref_dist)
            base_fields.append(threshold)
        else:
            uniform = field.add("MathEval")
            field.setString(uniform, "F", str(float(size)))
            base_fields.append(uniform)

    curv_bins = {}
    for surf, h in surface_target.items():
        curv_bins.setdefault(_quantize_size(h), ([], [], []))[0].append(surf)
    for curve, h in curve_target.items():
        curv_bins.setdefault(_quantize_size(h), ([], [], []))[1].append(curve)
    for pt, h in point_target.items():
        curv_bins.setdefault(_quantize_size(h), ([], [], []))[2].append(pt)

    all_fields = list(base_fields)
    for h_val, (s_list, c_list, p_list) in sorted(curv_bins.items()):
        min_allowed.append(h_val)
        const = field.add("MathEval")
        field.setString(const, "F", str(h_val))
        restr = field.add("Restrict")
        field.setNumber(restr, "InField", const)
        if s_list:
            field.setNumbers(restr, "SurfacesList", sorted(set(s_list)))
        if c_list:
            field.setNumbers(restr, "CurvesList", sorted(set(c_list)))
        if p_list:
            field.setNumbers(restr, "PointsList", sorted(set(p_list)))
        all_fields.append(restr)

    if len(all_fields) == 1:
        field.setAsBackgroundMesh(all_fields[0])
    else:
        combined = field.add("Min")
        field.setNumbers(combined, "FieldsList", all_fields)
        field.setAsBackgroundMesh(combined)

    max_size = max(all_sizes)
    gmsh.option.setNumber("Mesh.MeshSizeMin", min(min_allowed) * 0.9)
    gmsh.option.setNumber("Mesh.MeshSizeMax", max_size)
    gmsh.model.mesh.setSize(gmsh.model.getEntities(0), max_size)


def configure_refinement(size, refinement):
    configure_volume_mesh(size, refinement=refinement)


def configure_body_sizes(size, instance_sizes, refinement):
    configure_volume_mesh(size, instance_sizes=instance_sizes, refinement=refinement)


def _rotation_vector(matrix):
    """Convert a proper rotation matrix to an OCC axis-angle vector."""
    vector = Rotation.from_matrix(np.asarray(matrix, dtype=float)).as_rotvec()
    angle = float(np.linalg.norm(vector))
    if angle < 1e-14:
        return None
    return angle, (vector / angle).tolist()


def orient_model(part_orientation):
    """Place the whole open OCC model in the study frame before meshing.

    The immutable STEP on disk is never changed. A rigid OCC operation retains
    face tags, so solver selections still name their original CAD faces.
    """
    if part_orientation is None:
        return
    from .api.part_orientation import rotation_matrix, source_center, study_offset

    entities = gmsh.model.getEntities()
    identities = [gmsh.model.getEntities(dim) for dim in (2, 3)]
    center = source_center(part_orientation)
    gmsh.model.occ.translate(entities, *(-center).tolist())
    rotation = _rotation_vector(rotation_matrix(part_orientation))
    if rotation is not None:
        angle, axis = rotation
        gmsh.model.occ.rotate(entities, 0, 0, 0, *axis, angle)
    offset = study_offset(part_orientation)
    if np.any(offset):
        gmsh.model.occ.translate(entities, *offset.tolist())
    gmsh.model.occ.synchronize()
    if [gmsh.model.getEntities(dim) for dim in (2, 3)] != identities:
        raise ValueError("Part orientation changed CAD face or solid identities; meshing was stopped.")


def volume_mesh(
    path,
    size,
    output,
    threads=8,
    refinement=None,
    part_orientation=None,
    progress=lambda message: None,
    assembly=False,
    instance_sizes=None,
    priority_faces=None,
    cavity_fill=None,
    cavity_report=None,
    inspect_mesh=None,
    elastic_faces=None,
    elastic_normals=None,
):
    """Tetrahedral solver mesh.

    `cavity_fill` names bodies whose enclosed cavities become infill cores (True for a
    single body); `cavity_report` receives {body: {"cores", "core_volume_mm3"}}.
    """
    with opened(path, threads, allow_assembly=assembly):
        orient_model(part_orientation)
        core_parents, cavity_faces = {}, set()
        if cavity_fill:
            from .print_cavity import fill_cavities

            bodies = [tag for _, tag in gmsh.model.getEntities(3)]
            chosen = bodies if cavity_fill is True else [tag for tag in bodies if tag in set(cavity_fill)]
            core_parents, cavity_faces = fill_cavities(chosen)
            used = cavity_faces & set(priority_faces or ())
            if used:
                raise ValueError(
                    f"Faces {sorted(used)} line a cavity that is filled with infill. Choose exterior faces, or mark the cavity as empty."
                )
            if cavity_report is not None:
                for core, parent in core_parents.items():
                    entry = cavity_report.setdefault(str(parent), {"cores": 0, "core_volume_mm3": 0.0})
                    entry["cores"] += 1
                    entry["core_volume_mm3"] += float(gmsh.model.occ.getMass(3, core))
        configure_volume_mesh(
            size,
            instance_sizes=instance_sizes,
            refinement=refinement,
            priority_faces=priority_faces,
            volume_parents=core_parents,
        )
        gmsh.model.mesh.generate(3)
        progress("Improving mesh element shapes · Netgen")
        gmsh.model.mesh.optimize("Netgen")
        progress("Checking mesh quality and preparing solver mesh")
        tags, points = nodes()
        elem_tags, ids = gmsh.model.mesh.getElementsByType(4)
        if assembly:
            instance_by_element = {}
            for dim, volume in gmsh.model.getEntities(3):
                instance = core_parents.get(volume, volume)
                tags_on_body, _ = gmsh.model.mesh.getElementsByType(4, volume)
                if not len(tags_on_body):
                    raise ValueError(f"Assembly instance {instance} has no volume elements.")
                instance_by_element.update((element, instance) for element in tags_on_body)
            cell_instances = np.array([instance_by_element[element] for element in elem_tags])
        cells = np.searchsorted(tags, ids).reshape(-1, 4)
        triangles, owners, _ = surface_data(tags, cavity_faces)
        if elastic_faces:
            from .support_geometry import mesh_support_normals

            elastic_normals.update(mesh_support_normals(points, np.asarray(triangles), np.asarray(owners), elastic_faces))
        quality = np.array(gmsh.model.mesh.getElementQualities(elem_tags, "minSICN"))
        if not len(cells) or not np.isfinite(quality).all() or quality.min() <= 0:
            raise ValueError(
                "Mesher produced empty or inverted elements. Try a different mesh size."
            )
        gmsh.write(str(output / "mesh.msh"))
        # Surface-only nodes are not allowed to create unconstrained zero rows.
        used = np.unique(cells)
        remap = np.full(len(points), -1, dtype=int)
        remap[used] = np.arange(len(used))
        tri = remap[np.array(triangles)]
        if np.any(tri < 0):
            raise ValueError("Surface and volume meshes do not agree.")
        mesh = points[used], remap[cells], tri, np.array(owners), float(quality.min())
        if inspect_mesh is not None:
            inspect_mesh(*mesh[:4], quality)
        return (*mesh, cell_instances) if assembly else mesh
