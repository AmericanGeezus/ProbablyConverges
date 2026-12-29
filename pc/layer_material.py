import numpy as np
from skfem import BilinearForm
from skfem.helpers import sym_grad

LAYER_MODEL_ID = "transversely-isotropic-v1"
LEGACY_LAYER_MODEL_ID = "petg-hf-transverse-v1"

PETG_HF_PROPERTIES = {
    "e_in_plane_mpa": 1810.0,
    "e_through_mpa": 1540.0,
    "nu_in_plane": 0.38,
    "nu_in_through": 0.35,
    "g_in_through_mpa": 570.0,
    "layer_tensile_mpa": 23.0,
    "layer_shear_mpa": 12.0,
    "yield_mpa": 25.0,
    "source": "Bambu PETG HF TDS v1.0, 100% infill, annealed 75 C for 8 h; tensile moduli XY and Z",
    "assumptions": "Transversely isotropic plane; Poisson ratios and through-layer shear modulus estimated. 23 MPa is the printed Z specimen tensile strength, used as a layer-opening proxy. Layer shear and yield-onset references are exploratory estimates; small-strain elastic response.",
}


def material_layer_model(material):
    """Return a material's shared layer preset, including legacy PETG HF runs."""
    if hasattr(material, "model_dump"):
        material = material.model_dump()
    else:
        material = dict(material or {})
    model = material.get("layer_model")
    if isinstance(model, dict) and model.get("properties"):
        return model
    if material.get("id") == "bambu-petg-hf":
        return {
            "model": LEGACY_LAYER_MODEL_ID,
            "properties": {
                key: PETG_HF_PROPERTIES[key]
                for key in (
                    "e_in_plane_mpa",
                    "e_through_mpa",
                    "nu_in_plane",
                    "nu_in_through",
                    "g_in_through_mpa",
                    "layer_tensile_mpa",
                    "layer_shear_mpa",
                    "yield_mpa",
                )
            },
            "source": PETG_HF_PROPERTIES["source"],
            "assumptions": PETG_HF_PROPERTIES["assumptions"],
        }
    return None


from .frames import min_component_frame


def layer_frame(normal):
    """Right-handed layer frame: in-plane unit vectors a1, a2 and unit normal n."""
    return min_component_frame(normal, x_rule="seed_cross_axis")


def layer_compliance(properties=None):
    """Transversely isotropic compliance in the layer frame, Voigt order 11 22 33 12 13 23."""
    # Directional presets store printed in-plane/through-layer moduli separately.
    # Poisson ratios and through-layer shear remainder use the supplied estimates.
    props = properties or PETG_HF_PROPERTIES
    e1, e3, nu12, nu13, g13 = (
        props[k]
        for k in (
            "e_in_plane_mpa",
            "e_through_mpa",
            "nu_in_plane",
            "nu_in_through",
            "g_in_through_mpa",
        )
    )
    g12 = e1 / (2 * (1 + nu12))
    return np.array(
        [
            [1 / e1, -nu12 / e1, -nu13 / e1, 0, 0, 0],
            [-nu12 / e1, 1 / e1, -nu13 / e1, 0, 0, 0],
            [-nu13 / e1, -nu13 / e1, 1 / e3, 0, 0, 0],
            [0, 0, 0, 1 / g12, 0, 0],
            [0, 0, 0, 0, 1 / g13, 0],
            [0, 0, 0, 0, 0, 1 / g13],
        ]
    )


def layer_local_constants(normal, properties=None):
    """CalculiX *ELASTIC,TYPE=ORTHO constants and *ORIENTATION axes for a layer normal.

    Returns (constants, a1, a2, n): constants maps CalculiX D names to values in
    the layer frame (local 1-2 = layer plane, local 3 = through-layer); a1, a2
    are the in-plane axes and n the unit layer normal in study coordinates.
    """
    a1, a2, n = layer_frame(normal)
    return ortho_constants(np.linalg.inv(layer_compliance(properties))), a1, a2, n


def ortho_constants(c):
    """CalculiX *ELASTIC,TYPE=ORTHO D constants from a 6x6 Voigt stiffness (11 22 33 12 13 23)."""
    return {
        "D1111": c[0, 0],
        "D1122": c[0, 1],
        "D2222": c[1, 1],
        "D1133": c[0, 2],
        "D2233": c[1, 2],
        "D3333": c[2, 2],
        "D1212": c[3, 3],
        "D1313": c[4, 4],
        "D2323": c[5, 5],
    }


def layer_stiffness(normal, properties=None):
    """Transversely isotropic layer stiffness in study coordinates, MPa."""
    a1, a2, n = layer_frame(normal)
    rotation = np.column_stack((a1, a2, n))
    c = np.linalg.inv(layer_compliance(properties))
    pairs = [(0, 0), (1, 1), (2, 2), (0, 1), (0, 2), (1, 2)]
    tensor = np.zeros((3, 3, 3, 3))
    for i, (a1, a2) in enumerate(pairs):
        for j, (b1, b2) in enumerate(pairs):
            for x, y in ((a1, a2), (a2, a1)):
                for z, w in ((b1, b2), (b2, b1)):
                    tensor[x, y, z, w] = c[i, j]
    return np.einsum("ia,jb,kc,ld,abcd->ijkl", rotation, rotation, rotation, rotation, tensor)


def layer_stress(tensor, strain):
    return np.einsum("ijkl,kl...->ij...", tensor, strain)


def layer_form(tensor):
    @BilinearForm
    def form(u, v, w):
        return np.einsum("ij...,ij...->...", layer_stress(tensor, sym_grad(u)), sym_grad(v))

    return form

