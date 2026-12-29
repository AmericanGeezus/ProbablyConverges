"""Rigid model transformation; the source CAD stays in its original coordinates."""

import numpy as np
import gmsh
from scipy.spatial.transform import Rotation
from .geometry import opened


def transform_step(source, destination, frame):
    axes = np.array(frame["axes"])
    origin = np.array(frame["origin"])
    with opened(source):
        entities = gmsh.model.getEntities(3)
        gmsh.model.occ.translate(entities, *(-origin))
        vector = Rotation.from_matrix(axes.T).as_rotvec()
        angle = np.linalg.norm(vector)
        if angle > 1e-12:
            gmsh.model.occ.rotate(entities, 0, 0, 0, *(vector / angle), angle)
        gmsh.model.occ.synchronize()
        gmsh.write(str(destination))
