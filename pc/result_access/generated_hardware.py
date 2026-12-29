"""Screw display geometry with a stationary shank and a moving head."""

from math import cos, pi, sin


FILE_NAME = "generated-hardware.json"


def hardware_surfaces(clamp):
    screws = clamp.get("screws")
    if screws:
        bodies = []
        for index, screw in enumerate(screws, 1):
            body = _screw_surface(screw)
            body.update(screw_index=index, name=f"{screw['hardware']['nominal']} Screw {index}")
            bodies.append(body)
        return bodies
    return [_screw_surface(clamp)]


def _screw_surface(clamp):
    hardware = clamp["hardware"]
    shaft = hardware["shank_diameter_mm"] / 2
    head = hardware["head_diameter_mm"] / 2
    top = hardware["head_top_mm"]
    neck = top - hardware["head_slope"] * (head-shaft)
    tip = min(hardware["bore_axial_mm"][0] - shaft, neck - shaft)
    cap = top + max(shaft/2, .5)
    origin, x, y, axis = (hardware[k] for k in ("origin_mm", "x", "y", "axis"))

    def point(a, b, z):
        return [o + a*u + b*v + z*n for o, u, v, n in zip(origin, x, y, axis)]

    count = 96
    angles = [2*pi*i/count for i in range(count)]
    points, triangles = [], []

    def append_surface(profile):
        start = len(points)
        points.extend(point(r*cos(angle), r*sin(angle), z) for r, z in profile for angle in angles)
        for ring in range(len(profile)-1):
            for index in range(count):
                a = start + ring*count + index
                b = start + ring*count + (index+1) % count
                triangles.extend(([a, b, b+count], [a, b+count, a+count]))
        end = len(points)-count
        points.extend((point(0, 0, profile[0][1]), point(0, 0, profile[-1][1])))
        for index in range(count):
            adjacent = (index+1) % count
            triangles.extend(([end+count, start+adjacent, start+index], [end+count+1, end+index, end+adjacent]))

    append_surface([(shaft, tip), (shaft, neck)])
    head_start = len(points)
    head_profile = [(head, top), (head, cap)]
    if neck < top:
        head_profile.insert(0, (shaft, neck))
    append_surface(head_profile)
    travel = clamp.get("head_travel_mm")
    return {
        "role": "screw", "name": f"{hardware['nominal']} Screw",
        "points": points, "triangles": triangles,
        "head_point_start": head_start,
        "head_translation_mm": [travel*a for a in axis] if travel is not None else None,
    }
