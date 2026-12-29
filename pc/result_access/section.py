"""Clip saved exterior triangles against up to three study-plane half spaces."""

import math


def section_planes(specs):
    planes = []
    for spec in specs:
        axis, side, value = spec.split(":")
        coordinate = float(value)
        if axis not in ("X", "Y", "Z") or side not in ("lower", "upper") or not math.isfinite(coordinate):
            raise ValueError("Choose a finite section plane and which side to keep.")
        planes.append(("XYZ".index(axis), side == "upper", coordinate))
    if not planes or len({plane[0] for plane in planes}) != len(planes):
        raise ValueError("Choose one to three distinct study planes.")
    return planes


class SectionClip:
    def __init__(self, points, planes):
        self.points = points
        self.planes = planes
        self.generated = []
        self.intersections = {}

    def point(self, node):
        return self.points[node] if node >= 0 else self.generated[-node - 1][0]

    def sample(self, values, node):
        if node >= 0:
            return values[node]
        _, first, second, t = self.generated[-node - 1]
        a, b = self.sample(values, first), self.sample(values, second)
        if isinstance(a, list):
            return [x + (y - x) * t for x, y in zip(a, b, strict=True)]
        return a + (b - a) * t

    def intersection(self, plane, first, second):
        first, second = sorted((first, second))
        axis, _, coordinate = plane
        a, b = self.point(first), self.point(second)
        if a[axis] == coordinate:
            return first
        if b[axis] == coordinate:
            return second
        key = (axis, first, second)
        if key not in self.intersections:
            t = (coordinate - a[axis]) / (b[axis] - a[axis])
            point = [x + (y - x) * t for x, y in zip(a, b, strict=True)]
            point[axis] = coordinate
            self.generated.append((point, first, second, t))
            self.intersections[key] = -len(self.generated)
        return self.intersections[key]

    def triangles(self, triangle):
        polygon = triangle
        for plane in self.planes:
            axis, upper, coordinate = plane
            inside = [self.point(node)[axis] >= coordinate if upper else self.point(node)[axis] <= coordinate
                      for node in polygon]
            if not any(inside):
                return
            if all(inside):
                continue
            clipped = []
            previous = polygon[-1]
            previous_inside = inside[-1]
            for current, current_inside in zip(polygon, inside, strict=True):
                if previous_inside != current_inside:
                    node = self.intersection(plane, previous, current)
                    if not clipped or node != clipped[-1]:
                        clipped.append(node)
                if current_inside and (not clipped or current != clipped[-1]):
                    clipped.append(current)
                previous, previous_inside = current, current_inside
            if len(clipped) > 1 and clipped[0] == clipped[-1]:
                clipped.pop()
            if len(clipped) < 3:
                return
            polygon = clipped
        for index in range(1, len(polygon) - 1):
            yield polygon[0], polygon[index], polygon[index + 1]
