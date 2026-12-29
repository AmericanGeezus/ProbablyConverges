"""Emit per-instance CalculiX material sections for an assembly."""

from .calculix_material import write_hardening
from .layer_material import layer_frame, layer_local_constants
from .print_sections import write_print_sections


def write_sections(line, assignments, cell_instances, print_bins=None, print_wall_bins=None):
    for instance, assignment in assignments.items():
        instance = int(instance)
        section = f"BODY_{instance}"
        ids = (cell_instances == instance).nonzero()[0] + 1
        layer = assignment.get("layer_orientation")
        if layer and layer.get("print_configuration"):
            a1, a2, _ = layer_frame(layer["build_direction"])
            line(f"*ORIENTATION, NAME={section}, SYSTEM=RECTANGULAR")
            line(",".join(f"{value:.12g}" for value in (*a1, *a2)))
            wall_bins = (
                print_wall_bins[ids - 1]
                if print_wall_bins is not None
                and layer["print_configuration"]["settings"].get("near_wall_correction")
                else None
            )
            write_print_sections(
                line, section, ids, print_bins[ids - 1], layer, section, wall_bins,
            )
            continue
        line(f"*ELSET, ELSET={section}")
        for start in range(0, len(ids), 16):
            line(",".join(map(str, ids[start : start + 16])))
        line(f"*MATERIAL, NAME={section}")
        material = assignment["material"]
        if layer:
            constants, a1, a2, _ = layer_local_constants(layer["build_direction"], layer["properties"])
            line("*ELASTIC, TYPE=ORTHO")
            line(
                ",".join(
                    f"{constants[key]:.12g}"
                    for key in (
                        "D1111",
                        "D1122",
                        "D2222",
                        "D1133",
                        "D2233",
                        "D3333",
                        "D1212",
                        "D1313",
                    )
                )
            )
            line(f"{constants['D2323']:.12g},293")
        else:
            line("*ELASTIC")
            line(f"{material['young_mpa']:.12g},{material['poisson']:.12g}")
        if assignment["plasticity"]:
            write_hardening(line, material["plasticity_model"])
        if layer:
            line(f"*ORIENTATION, NAME={section}, SYSTEM=RECTANGULAR")
            line(",".join(f"{value:.12g}" for value in (*a1, *a2)))
        orientation = f",ORIENTATION={section}" if layer else ""
        line(f"*SOLID SECTION, ELSET={section}, MATERIAL={section}{orientation}")
