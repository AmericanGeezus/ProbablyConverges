"""Convergence readings from the current CalculiX load increment/attempt."""

import math
import os
from pathlib import Path
import re
from collections import deque
from functools import lru_cache
from threading import Lock

from .calculix_steps import accepted_increments
from .storage import SOLVER_PROGRESS_FILE, read_json, write_json

NUMBER = r"([-+0-9.eEdD]+)"

STEP_MARKER = re.compile(r"^[ \t]*STEP[ \t]+(\d+)[ \t\r]*$", re.M)
LOAD_EVENTS = re.compile(
    r"^[ \t]*(?:"
    r"STEP[ \t]+(?P<step>\d+)|"
    r"increment[ \t]+(?P<increment>\d+)[ \t]+attempt[ \t]+(?P<attempt>\d+)|"
    r"iteration[ \t]+(?P<iteration>\d+)|"
    r"sum of previous increments[ \t]*=[ \t]*(?P<start>[-+0-9.eEdD]+)|"
    r"actual step time[ \t]*=[ \t]*(?P<end>[-+0-9.eEdD]+)|"
    r"Total Time:[ \t]*(?P<time>[-+0-9.eEdD]+)|"
    r"(?P<accepted>convergence(?:;[^\r\n]*)?)"
    r")[ \t\r]*$",
    re.M,
)
CHECKPOINT_WINDOW = 4
ATTEMPT_HISTORY_LIMIT = 512
LOG_TAIL_BYTES = 1048576
STATUS_TABLE_BYTES = 131072


def _parse_float(token):
    try:
        value = float(token.replace("D", "E").replace("d", "e"))
    except (AttributeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def _read_log_tail(log_path, max_bytes=LOG_TAIL_BYTES):
    with log_path.open("rb") as log:
        log.seek(0, os.SEEK_END)
        size = log.tell()
        log.seek(max(0, size - max_bytes))
        return log.read().decode("utf-8", errors="replace")


def _read_status_table(sta_path, max_bytes=STATUS_TABLE_BYTES):
    if not sta_path.is_file():
        return ""
    try:
        with sta_path.open("rb") as table:
            return table.read(max_bytes).decode("ascii", errors="replace")
    except OSError:
        return ""


def parse_solver_tail(text):
    """Extract the latest increment/iteration/convergence facts from a bounded solver log tail."""

    def last(pattern, block=text):
        matches = list(re.finditer(pattern, block, re.MULTILINE | re.IGNORECASE))
        return matches[-1] if matches else None

    increment = last(r"^\s*increment\s+(\d+)\s+attempt\s+(\d+)")
    current = text[increment.start() :] if increment else text
    iteration = last(r"^\s*iteration\s+(\d+)\s*$", current)
    load = last(r"^\s*actual step time\s*=\s*" + NUMBER, current)
    convergence = last(
        r"^\s*(convergence(?:;[^\r\n]*)?|no convergence[^\r\n]*)[ \t]*\r?$", current
    )
    return {
        "phase": solver_phase(text),
        "trends": convergence_series(text),
        "increment": int(increment[1]) if increment else None,
        "attempt": int(increment[2]) if increment else None,
        "iteration": int(iteration[1]) if iteration else None,
        "step_fraction": _parse_float(load[1]) if load else None,
        "convergence": convergence[1].strip() if convergence else None,
    }


def attempt_key(item):
    return item["step"], item["increment"], item["attempt"]


def attempt_record(item):
    adjustments = item.get("adjustments", [])
    seconds = [row["seconds"] for row in adjustments if row.get("seconds") is not None]
    return {
        "step": item["step"],
        "increment": item["increment"],
        "attempt": item["attempt"],
        "start": item.get("start"),
        "end": item.get("end"),
        "accepted": item.get("accepted", False),
        "iterations": len(adjustments),
        "completed_iterations": sum(bool(row.get("complete")) for row in adjustments),
        "seconds": sum(seconds) if seconds else None,
        "iteration_times": [row.get("seconds") for row in adjustments],
    }


def recent_attempt_records(attempts):
    records = []
    targets = {}
    for raw in list(attempts)[-ATTEMPT_HISTORY_LIMIT:]:
        record = attempt_record(raw)
        key = record["step"], record["increment"]
        target = targets.get(key)
        record["cutback"] = bool(
            record["attempt"] > 1 and target is not None and
            record["end"] is not None and record["end"] < target - 1e-9
        )
        if record["end"] is not None:
            targets[key] = max(target or 0, record["end"])
        records.append(record)
    return records


class _LoadLog:
    """Parse the progress lines shared by the visible log tail and the timing history."""

    def __init__(self, step, step_count):
        self.step = step
        self.step_count = step_count
        self.current = None
        self.iteration = None
        self.last_time = None

    def scan(self, text):
        for match in LOAD_EVENTS.finditer(text):
            event = match.lastgroup
            if event == "step":
                self.step = int(match["step"])
                self.current = self.iteration = None
            elif event == "attempt":
                self.current = {
                    "step": self.step,
                    "increment": int(match["increment"]),
                    "attempt": int(match["attempt"]),
                    "start": None,
                    "end": None,
                    "iteration": None,
                    "accepted": False,
                    "adjustments": [],
                }
                self.iteration = None
                yield self.current
            elif event == "time":
                value = float(match[event].replace("D", "E").replace("d", "e"))
                if math.isfinite(value) and value >= 0:
                    if self.iteration is not None:
                        baseline = self.last_time
                        self.iteration["seconds"] = (
                            value - baseline if baseline is not None and value > baseline else None
                        )
                        self.iteration["complete"] = True
                        self.current["last_timed_iteration"] = self.iteration["iteration"]
                        self.current["last_iteration_at"] = value
                        self.iteration = None
                    self.last_time = value
            elif self.current is not None:
                if event == "iteration":
                    iteration = int(match[event])
                    self.iteration = {
                        "iteration": iteration, "seconds": None, "complete": False,
                    }
                    self.current["iteration"] = iteration
                    self.current["adjustments"].append(self.iteration)
                elif event == "accepted":
                    self.current["accepted"] = True
                    self.current["accepted_at"] = self.last_time
                else:
                    value = float(match[event].replace("D", "E").replace("d", "e"))
                    if math.isfinite(value):
                        self.current[event] = (self.step - 1 + value) / self.step_count


def load_attempts(text, active_step=1, step_count=1):
    """Keep durations without a timing baseline unknown in a truncated log tail."""
    marker = STEP_MARKER.search(text)
    step = max(1, int(marker[1]) - 1) if marker else active_step
    return list(_LoadLog(step, step_count).scan(text))


class _TimingHistory:
    """Read appended log bytes once and retain only recent acceptance times."""

    def __init__(self, step_count):
        self.lock = Lock()
        self.identity = None
        self.offset = 0
        self.boundary = b""
        self.parser = _LoadLog(1, step_count)
        self.accepted = deque(maxlen=CHECKPOINT_WINDOW + 1)
        self.recent = deque(maxlen=ATTEMPT_HISTORY_LIMIT)

    def read(self, path):
        with self.lock, path.open("rb") as stream:
            stat = os.fstat(stream.fileno())
            identity = stat.st_dev, stat.st_ino
            stream.seek(self.offset - len(self.boundary))
            if identity != self.identity or stream.read(len(self.boundary)) != self.boundary:
                self.parser = _LoadLog(1, self.parser.step_count)
                self.accepted.clear()
                self.recent.clear()
                self.identity, self.offset, self.boundary = identity, 0, b""

            while self.offset < stat.st_size:
                stream.seek(self.offset)
                chunk = stream.read(min(stat.st_size - self.offset, 262144))
                end = chunk.rfind(b"\n") + 1
                if not end:
                    break  # Wait for the writer to finish the line.
                previous = self.parser.current
                started = list(self.parser.scan(chunk[:end].decode("utf-8", errors="replace")))
                for attempt in [previous, *started]:
                    if attempt is None:
                        continue
                    if not any(item is attempt for item in self.recent):
                        self.recent.append(attempt)
                    if attempt.get("accepted_at") is not None:
                        key = attempt_key(attempt)
                        if not self.accepted or attempt_key(self.accepted[-1]) != key:
                            self.accepted.append({
                                field: attempt[field]
                                for field in ("step", "increment", "attempt", "accepted", "accepted_at")
                            })
                self.offset += end
                self.boundary = chunk[max(0, end - 128):end]

            history = list(self.accepted)
            current = self.parser.current
            if current and not current["accepted"]:
                history.append(dict(current))
            recent = recent_attempt_records(self.recent)
            return history, recent


@lru_cache(maxsize=4)
def _timing_history(path, step_count):
    return _TimingHistory(step_count)


def read_timing_state(path, step_count):
    return _timing_history(path, step_count).read(path)


def read_timing_history(path, step_count):
    return read_timing_state(path, step_count)[0]


def read_recent_attempts(path, step_count):
    return read_timing_state(path, step_count)[1]


def load_segments(attempts, increments, step_count, timing_attempts=()):
    """Combine recent timings with accepted increments from CalculiX's status table."""
    intervals = {
        (item["step"], item["increment"], item["attempt"]): item
        for item in attempts
        if item.get("start") is not None
        and item.get("end") is not None
        and 0 <= item["start"] < item["end"] <= 1.000001
    }
    for item in timing_attempts:
        if item.get("start") is None or item.get("end") is None:
            continue
        if not 0 <= item["start"] < item["end"] <= 1.000001:
            continue
        key = attempt_key(item)
        previous = intervals.get(key)
        timings = item.get("iteration_times")
        if isinstance(timings, list):
            item = {
                **item,
                "adjustments": [
                    {
                        "iteration": index + 1,
                        "seconds": seconds,
                        "complete": index < item.get("completed_iterations", len(timings)),
                    }
                    for index, seconds in enumerate(timings)
                ],
            }
        if previous is None or len(item.get("adjustments", [])) > len(previous.get("adjustments", [])):
            intervals[key] = item
    accepted = {key: item for key, item in intervals.items() if item["accepted"]}
    for step, increment, attempt, iterations, _, end, size in increments:
        if not 1 <= step <= step_count:
            continue
        start = (step - 1 + max(0, end - size)) / step_count
        end = (step - 1 + end) / step_count
        key = (step, increment, attempt)
        item = intervals.get(key, {})
        by_iteration = {row["iteration"]: row for row in item.get("adjustments", [])}
        accepted[key] = {
            "step": step,
            "increment": increment,
            "attempt": attempt,
            "start": item.get("start", start),
            "end": item.get("end", end),
            "accepted": True,
            "adjustments": [
                {**by_iteration.get(i, {"iteration": i, "seconds": None}), "complete": True}
                for i in range(1, iterations + 1)
            ],
        }
    segments = sorted(accepted.values(), key=lambda item: (item["step"], item["increment"]))
    if attempts:
        last = attempts[-1]
        key = (last["step"], last["increment"], last["attempt"])
        if key in intervals and key not in accepted:
            segments.append(last)
    return segments


def completion_projection(attempts, segments, step_count, accepted, elapsed):
    """Estimate final-step completion from timed, accepted load increments."""
    if elapsed is None or accepted is None or not 0 < accepted < 1:
        return {}

    by_key = {attempt_key(item): item for item in attempts}
    accepted_segments = [item for item in segments if item["accepted"]]
    if attempts:
        current = attempts[-1]
        if not current["accepted"] and current["attempt"] > 1 and not any(
            attempt_key(segment) == attempt_key(current) for segment in accepted_segments
        ):
            return {}  # A retry can change the increment size and invalidate the pace.

    checkpoints = []
    step_start = (step_count - 1) / step_count
    step_started_at = 0.0 if step_count == 1 else None
    for segment in accepted_segments:
        attempt = by_key.get(attempt_key(segment), {})
        at = attempt.get("accepted_at")
        adjustments = segment["adjustments"]
        if (
            at is None
            and adjustments
            and attempt.get("last_timed_iteration") == adjustments[-1]["iteration"]
        ):
            # The status table can publish acceptance before the log flushes.
            at = attempt.get("last_iteration_at")
        if at is None:
            continue
        if segment["step"] == step_count:
            checkpoints.append((segment["end"], at))
        elif math.isclose(segment["end"], step_start, abs_tol=1e-8):
            step_started_at = at

    if not checkpoints:
        return {}
    end, at = checkpoints[-1]
    if not math.isclose(end, accepted, abs_tol=1e-8):
        return {}  # Wait for timing on the newest accepted increment.

    if len(checkpoints) == 1:
        segment = accepted_segments[-1]
        if segment["increment"] != 1 or step_started_at is None or at <= step_started_at:
            return {}
        # First increment runtime includes its measured iteration and setup costs.
        rate = (at - step_started_at) / (end - step_start)
        rates = [rate]
        basis = "first_increment"
    else:
        recent = checkpoints[-CHECKPOINT_WINDOW:]
        rates = [
            (t2 - t1) / (p2 - p1)
            for (p1, t1), (p2, t2) in zip(recent, recent[1:])
            if p2 > p1 and t2 > t1
        ]
        if len(rates) != len(recent) - 1:
            return {}
        # Weight by accepted load span so cutbacks do not count like full increments.
        rate = (at - recent[0][1]) / (end - recent[0][0])
        basis = "recent_increments"

    finish = at + (1 - end) * rate
    if not math.isfinite(finish) or finish <= elapsed:
        return {}
    return {
        "eta_basis": basis,
        "estimated_solver_seconds": finish,
        "eta_seconds": [
            max(0, at + (1 - end) * value - elapsed)
            for value in (min(rates), max(rates))
        ],
    }


def timing_progress(text, status_text="", step_count=1, *, timing_history=(), attempt_history=()):
    """Use cumulative runtime, not load-step time or HTTP polling timestamps.

    Each static step has unit duration. Only accepted increments advance
    progress; failed attempts still contribute to the measured runtime.
    """

    def numbers(pattern, block):
        values = [
            float(m.replace("D", "E").replace("d", "e"))
            for m in re.findall(pattern + NUMBER, block, re.M)
        ]
        return [v for v in values if math.isfinite(v) and v >= 0]

    times = numbers(r"^Total Time:\s*", text)
    total = numbers(r"^Total CalculiX Time:\s*", text)
    deltas = [b - a for a, b in zip(times, times[1:]) if b > a]
    increments = list(accepted_increments(status_text))
    markers = STEP_MARKER.findall(text)
    active_step = max(
        int(markers[-1]) if markers else 1,
        increments[-1][0] if increments else 1,
        timing_history[-1]["step"] if timing_history else 1,
    )
    attempts = load_attempts(text, active_step=active_step, step_count=step_count)
    if timing_history:
        live = timing_history[-1]
        if (
            live
            and "adjustments" in live
            and not any(attempt_key(item) == attempt_key(live) for item in attempts)
        ):
            attempts.append(live)
    segments = load_segments(attempts, increments, step_count, attempt_history)
    iteration_times = [
        row["seconds"]
        for attempt in attempts
        for row in attempt.get("adjustments", ())
        if row["seconds"] is not None
    ]
    known_ends = [row["end"] for row in segments if row["accepted"]]
    if attempts and attempts[-1].get("start") is not None:
        known_ends.append(attempts[-1]["start"])
    accepted = max(known_ends, default=None)
    result = {
        "accepted_fraction": accepted,
        "step_index": active_step,
        "step_count": step_count,
        "step_kinds": [],
        "load_segments": segments,
        "attempt_history": list(attempt_history) if attempt_history else recent_attempt_records(attempts),
        "solver_seconds": times[-1] if times else None,
        "solver_total_seconds": total[-1] if total else None,
        "average_iteration_seconds": sum(iteration_times) / len(iteration_times)
        if iteration_times
        else None,
        "timed_iteration_count": len(iteration_times),
        "recent_adjustment_seconds": sum(deltas[-5:]) / len(deltas[-5:]) if deltas else None,
        "eta_seconds": None,
    }
    if active_step == step_count and not total:
        result.update(completion_projection(
            timing_history or attempts, segments, step_count, accepted, result["solver_seconds"]
        ))
    return result


def convergence_series(text):
    starts = list(re.finditer(r"^\s*increment\s+\d+\s+attempt\s+\d+", text, re.M))
    if not starts:
        return []
    text = text[starts[-1].start() :]
    readings = {"Force imbalance": [], "Displacement correction": []}
    blocks = re.split(r"^\s*iteration\s+(\d+)\s*$", text, flags=re.M)
    for i in range(1, len(blocks), 2):
        iteration, block = int(blocks[i]), blocks[i + 1]

        def value(label):
            match = re.search(label + r"\s*=\s*" + NUMBER, block)
            if not match:
                return None
            number = float(match[1].replace("D", "E").replace("d", "e"))
            return abs(number) if math.isfinite(number) else None

        for name, numerator, denominator in [
            ("Force imbalance", "largest residual force", "average force"),
            ("Displacement correction", "largest correction to disp", "largest increment of disp"),
        ]:
            n, d = value(numerator), value(denominator)
            if n is not None and d is not None and d > 0:
                readings[name].append([iteration, 100 * n / d])
    return [{"name": name, "points": points} for name, points in readings.items() if points]


def solver_phase(text):
    """Reported activity only: no invented completion percentage."""
    phases = [
        (r"Static analysis was selected", "Starting static analysis"),
        (r"Decascading the MPC", "Preparing coupling constraints"),
        (r"Determining the structure of the matrix", "Building matrix structure"),
        (r"PaStiX :", "Preparing sparse solver"),
        (r"Symbolic factorization subtask", "Ordering and symbolic factorization"),
        (r"Factorization task:", "Factoring stiffness matrix"),
        (r"Refinement task:", "Solving and refining equations"),
        (r"^\s*increment\s+\d+\s+attempt\s+\d+", "Solving a load increment"),
        (r"^\s*iteration\s+\d+\s*$", "Solving an equilibrium iteration"),
        (r"Using up to \d+ cpu\(s\) for the stress calculation", "Calculating stresses"),
        (r"Job finished", "Solver finished"),
        (r"error allocating memory", "Matrix memory allocation failed"),
    ]
    found = [
        (match.start(), label)
        for pattern, label in phases
        for match in re.finditer(pattern, text, re.IGNORECASE | re.MULTILINE)
    ]
    return max(found)[1] if found else "Waiting for solver output"


def _latest_attempt_facts(tail, step_count, timing_history=(), attempt_history=()):
    """Resolve current increment/attempt/iteration/step_fraction uniformly from full history + tail."""
    latest = attempt_history[-1] if attempt_history else None
    live = timing_history[-1] if timing_history else None
    if latest is None and live is not None:
        latest = live
    if latest is None:
        return {
            "increment": tail["increment"],
            "attempt": tail["attempt"],
            "iteration": tail["iteration"],
            "step_fraction": tail["step_fraction"],
        }

    step = latest.get("step")
    increment = latest.get("increment")
    attempt = latest.get("attempt")

    # Prefer explicit iteration number from the active parser record, then matching
    # tail text, then the recorded iteration count on the latest attempt record.
    iteration = None
    if live is not None and attempt_key(live) == attempt_key(latest):
        live_iter = live.get("iteration")
        if isinstance(live_iter, int):
            iteration = live_iter
    if iteration is None and tail["iteration"] is not None:
        if tail["increment"] is None or (
            tail["increment"] == increment and tail["attempt"] == attempt
        ):
            iteration = tail["iteration"]
    if iteration is None:
        recorded = latest.get("iterations")
        if isinstance(recorded, int) and recorded > 0:
            iteration = recorded

    end = latest.get("end")
    if end is None and live is not None and attempt_key(live) == attempt_key(latest):
        end = live.get("end")
    step_fraction = None
    if (
        isinstance(end, (int, float))
        and math.isfinite(end)
        and isinstance(step, int)
        and step >= 1
    ):
        computed = end * step_count - (step - 1)
        if math.isfinite(computed):
            step_fraction = computed
    if step_fraction is None:
        step_fraction = tail["step_fraction"]

    return {
        "increment": increment if isinstance(increment, int) else tail["increment"],
        "attempt": attempt if isinstance(attempt, int) else tail["attempt"],
        "iteration": iteration,
        "step_fraction": step_fraction,
    }


def _build_solver_progress(
    text, status_text, definitions, *, timing_history=(), attempt_history=()
):
    """Build the shared solver-progress payload and optional projected finish time."""
    definitions = definitions or []
    step_count = len(definitions) or 1
    tail = parse_solver_tail(text)
    timing = timing_progress(
        text,
        status_text,
        step_count,
        timing_history=timing_history,
        attempt_history=attempt_history,
    )
    projected_solver_time = timing.pop("estimated_solver_seconds", None)
    index = timing["step_index"]
    kind = definitions[index - 1]["kind"] if 1 <= index <= len(definitions) else None
    facts = _latest_attempt_facts(
        tail, step_count, timing_history=timing_history, attempt_history=attempt_history
    )
    progress = {
        "phase": tail["phase"],
        "solver_elapsed_seconds": None,
        **timing,
        "estimated_finish_unix": None,
        "step_kind": kind,
        "step_kinds": [step.get("kind") for step in definitions],
        "trends": tail["trends"],
        "increment": facts["increment"],
        "attempt": facts["attempt"],
        "iteration": facts["iteration"],
        "step_fraction": facts["step_fraction"],
        "convergence": tail["convergence"],
        "log_age_seconds": None,
    }
    return progress, projected_solver_time


def live_solver_progress(run_folder, config=None, *, state_name="running", active=True, now=None):
    """Build live solver_progress for an active (or unfinalized) CalculiX run."""
    folder = Path(run_folder)
    log_path = folder / "solver.log"
    if not log_path.is_file():
        return None
    if config is None:
        try:
            config = read_json(folder / "input.json")
        except (OSError, ValueError):
            config = {}
    if now is None:
        import time

        now = time.time()

    text = _read_log_tail(log_path)
    definitions = config.get("steps") or []
    step_count = len(definitions) or 1
    tail_has_increment = bool(
        re.search(r"^\s*increment\s+\d+\s+attempt\s+\d+", text, re.MULTILINE | re.IGNORECASE)
    )
    incremental = tail_has_increment or bool(config.get("analysis_modes"))
    status_text = _read_status_table(folder / "study.sta") if incremental else ""

    provenance_path = folder / "solver-provenance.json"
    try:
        provenance = read_json(provenance_path)
    except (OSError, ValueError):
        provenance = {}
    log_stat = log_path.stat()
    solver_start = provenance.get("started_unix") or getattr(log_stat, "st_birthtime", None)

    history, recent_attempts = (
        read_timing_state(log_path, step_count) if active and incremental else ((), ())
    )
    progress, projected_solver_time = _build_solver_progress(
        text,
        status_text,
        definitions,
        timing_history=history,
        attempt_history=recent_attempts,
    )
    estimated_finish = None
    measured = progress.get("solver_seconds")
    if (
        state_name == "running"
        and projected_solver_time is not None
        and isinstance(measured, (int, float))
        and math.isfinite(measured)
    ):
        # Older runs may only have the log timestamp to anchor solver time.
        anchor = (
            solver_start
            if isinstance(solver_start, (int, float)) and 0 < solver_start <= now
            else min(now, log_stat.st_mtime) - measured
        )
        finish = anchor + projected_solver_time
        if finish > now:
            estimated_finish = finish
            elapsed_since_report = max(0, now - (anchor + measured))
            progress["eta_seconds"] = [
                max(0, seconds - elapsed_since_report)
                for seconds in (progress.get("eta_seconds") or ())
            ]
    if estimated_finish is None:
        progress["eta_seconds"] = None
        progress.pop("eta_basis", None)
    progress["estimated_finish_unix"] = estimated_finish
    progress["solver_elapsed_seconds"] = (
        max(0, now - solver_start)
        if active and isinstance(solver_start, (int, float))
        else None
    )
    progress["log_age_seconds"] = max(0, round(now - log_stat.st_mtime)) if active else None
    return progress


def final_solver_progress(run_folder, config=None):
    """Build the final durable solver_progress snapshot for a completed CalculiX run."""
    folder = Path(run_folder)
    log_path = folder / "solver.log"
    if not log_path.is_file():
        return None
    if config is None:
        try:
            config = read_json(folder / "input.json")
        except (OSError, ValueError):
            config = {}
    text = _read_log_tail(log_path)
    status_text = _read_status_table(folder / "study.sta")
    definitions = config.get("steps") or []
    step_count = len(definitions) or 1
    history, recent_attempts = _TimingHistory(step_count).read(log_path)
    progress, _ = _build_solver_progress(
        text,
        status_text,
        definitions,
        timing_history=history,
        attempt_history=recent_attempts,
    )
    if progress.get("accepted_fraction") is None:
        return None
    progress["eta_seconds"] = None
    progress.pop("eta_basis", None)
    progress["estimated_finish_unix"] = None
    progress["solver_elapsed_seconds"] = None
    progress["log_age_seconds"] = None
    return progress


def read_or_build_solver_progress(run_folder, config=None):
    """Load saved solver-progress.json, or build and cache it once from solver.log + study.sta."""
    folder = Path(run_folder)
    artifact = folder / SOLVER_PROGRESS_FILE
    if artifact.is_file():
        try:
            return read_json(artifact)
        except (OSError, ValueError):
            pass
    snapshot = final_solver_progress(folder, config)
    if snapshot is not None:
        try:
            write_json(artifact, snapshot)
        except OSError:
            pass
    return snapshot
