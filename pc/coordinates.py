"""World convention: XY horizontal, +Z up, front viewed from -Y."""

import numpy as np
from scipy.spatial.transform import Rotation


def face_placement_frame(points, face_center, outward_normal, facing_degrees=0):
    normal = np.asarray(outward_normal, dtype=float)
    normal /= np.linalg.norm(normal)
    target = np.array([0.0, 0.0, -1.0])
    scalar = np.dot(normal, target) + 1
    if scalar < 1e-8:
        vector = (
            [-normal[1], normal[0], 0]
            if abs(normal[0]) > abs(normal[2])
            else [0, -normal[2], normal[1]]
        )
        scalar = 0
    else:
        vector = np.cross(normal, target)
    # Match Three.js setFromUnitVectors, including its opposite-vector choice.
    alignment = Rotation.from_quat([*vector, scalar])
    rotation = (Rotation.from_euler("z", facing_degrees, degrees=True) * alignment).as_matrix()
    points = np.asarray(points) @ rotation.T
    face_point = np.asarray(face_center) @ rotation.T
    midpoint = (points.min(axis=0) + points.max(axis=0)) / 2
    offset = np.array([midpoint[0], midpoint[1], face_point[2]])
    return {"origin": (rotation.T @ offset).tolist(), "axes": rotation.T.tolist()}
