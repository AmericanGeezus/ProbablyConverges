"""Emit the two supported static step arrangements and check accepted increments."""

from inspect import signature
from math import isfinite


def _write_step_output(write_output, kind):
    """Call the output writer with the step kind when it accepts one.

    A zero-argument ``write_output`` (older caller) stays supported so step
    emission does not depend on the adapter's closure signature.
    """
    try:
        takes_kind = bool(signature(write_output).parameters)
    except (TypeError, ValueError):
        takes_kind = False
    write_output(kind) if takes_kind else write_output()


def write_static_steps(
    line,
    steps,
    *,
    nonlinear,
    incremental,
    write_loads,
    write_output,
    write_screw_preload=None,
    write_fastener_preload=None,
    auto_step_growth=True,
    max_increment=None,
    elastic_assembly=False,
):
    if auto_step_growth:
        max_inc = 1.0
        init_inc = 0.1
    else:
        max_inc = float(max_increment) if max_increment is not None else 0.1
        init_inc = min(0.1, max_inc)
    max_token = "1." if abs(max_inc - 1.0) < 1e-12 else f"{max_inc:g}"
    for step in steps:
        if nonlinear:
            line("*STEP,NLGEOM,INC=200")
        elif incremental:
            line("*STEP,INC=200")
        else:
            line("*STEP")
        # Rebuilding surface contact at each increment can dominate tightening.
        # Only change the first target. CalculiX still controls retries and growth.
        start = init_inc
        if (auto_step_growth and elastic_assembly and not nonlinear
                and step["kind"] == "screw_preload"
                and not any(s["kind"] == "fit_preload" for s in steps)):
            start = 0.2
        line(f"*STATIC\n{start:g},1.,1.e-6,{max_token}" if incremental else "*STATIC\n1.,1.")
        if step["kind"] == "screw_preload":
            write_screw_preload()
        elif step["kind"] == "fastener_preload" and write_fastener_preload is not None:
            write_fastener_preload()
        elif step["kind"] == "working":
            write_loads()
        _write_step_output(write_output, step["kind"])
        line("*END STEP")


def accepted_increments(text):
    for raw in text.splitlines():
        columns = raw.split()
        # Attempts suffixed with U did not converge.
        if len(columns) != 7 or not all(c.isdecimal() for c in columns[:4]):
            continue
        step, increment, attempt, iterations = map(int, columns[:4])
        try:
            total, end, size = (float(c.replace("D", "E").replace("d", "e")) for c in columns[4:])
        except ValueError:
            continue
        if all(map(isfinite, (total, end, size))) and 0 < size <= end + 1e-7 and end <= 1.000001:
            yield step, increment, attempt, iterations, total, end, size


def completed_steps(status_text, definitions):
    ends = {}
    for step, _, _, _, total, end, _ in accepted_increments(status_text):
        if abs(end - 1) <= 1e-6 and abs(total - step) <= 1e-6:
            ends[step] = total
    if set(ends) != set(range(1, len(definitions) + 1)):
        reached = ", ".join(str(step) for step in sorted(ends)) or "none"
        raise ValueError(
            f"CalculiX accepted full load for steps {reached}; expected {len(definitions)} completed steps."
        )
    return [
        {"kind": step["kind"], "end_time": ends[index]} for index, step in enumerate(definitions, 1)
    ]
