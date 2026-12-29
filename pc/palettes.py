"""Directory-discovered scalar palettes shared by browser and server renderers."""

import copy
import hashlib
import json
import math
import re
import struct
import threading
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ROOTS = (ROOT / "palettes" / "available", ROOT / "data" / "palettes" / "available")
MAX_FILE_BYTES = 2_000_000
MAX_SAMPLES = 4096


def definition_revision(definition):
    """Hash IEEE doubles, avoiding language-specific JSON number formatting."""
    digest = hashlib.sha256(b"palette-v1\0" + definition["id"].encode("utf-8") + b"\0")
    for row in definition["linear_rgb"]:
        digest.update(struct.pack(">ddd", *row))
    return digest.hexdigest()


def validate_definition(raw):
    """Validate any palette file, including archived assets; return detached data."""
    if not isinstance(raw, dict):
        raise ValueError("A palette must be a JSON object.")
    allowed = {
        "schema_version",
        "id",
        "name",
        "order",
        "color_space",
        "linear_rgb",
        "description",
        "source",
        "editor",
    }
    if set(raw) - allowed:
        raise ValueError("Unknown palette fields: " + ", ".join(sorted(set(raw) - allowed)))
    if type(raw.get("schema_version")) is not int or raw["schema_version"] != 1:
        raise ValueError("Unsupported palette schema_version; expected 1.")
    if not isinstance(raw.get("id"), str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", raw["id"]):
        raise ValueError(
            "Palette id must use 1–64 lowercase letters, digits, underscores or hyphens."
        )
    if not isinstance(raw.get("name"), str) or not raw["name"].strip() or len(raw["name"]) > 120:
        raise ValueError("Palette name must contain 1–120 characters.")
    if type(raw.get("order", 0)) is not int or not -100000 <= raw.get("order", 0) <= 100000:
        raise ValueError("Palette order must be an integer between -100000 and 100000.")
    if raw.get("color_space") != "linear-srgb":
        raise ValueError("Palette color_space must be linear-srgb.")
    rows = raw.get("linear_rgb")
    if not isinstance(rows, list) or not 2 <= len(rows) <= MAX_SAMPLES:
        raise ValueError(f"Palette linear_rgb needs 2–{MAX_SAMPLES} samples.")
    for row in rows:
        if (
            not isinstance(row, list)
            or len(row) != 3
            or any(
                type(c) not in (int, float) or not math.isfinite(c) or not 0 <= c <= 1 for c in row
            )
        ):
            raise ValueError("Every linear_rgb sample needs three finite numbers between 0 and 1.")
    if "description" in raw and (
        not isinstance(raw["description"], str) or len(raw["description"]) > 2000
    ):
        raise ValueError("Palette description must be text of at most 2000 characters.")
    if "source" in raw and (
        not isinstance(raw["source"], dict)
        or any(not isinstance(v, str) or len(v) > 2000 for v in raw["source"].values())
    ):
        raise ValueError("Palette source must contain text metadata.")
    if "editor" in raw:
        editor = raw["editor"]
        if (
            not isinstance(editor, dict)
            or editor.get("version") != 1
            or editor.get("mode") not in ("preserve", "oklab-ramp")
            or not isinstance(editor.get("swatches"), list)
            or not 2 <= len(editor["swatches"]) <= MAX_SAMPLES
            or any(
                not isinstance(c, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", c)
                for c in editor["swatches"]
            )
        ):
            raise ValueError("Unsupported palette editing recipe.")
    result = copy.deepcopy(raw)
    result.setdefault("order", 0)
    result["linear_rgb"] = [[float(c) for c in row] for row in rows]
    result["revision"] = definition_revision(result)
    return result


def read_definition(path):
    path = Path(path)
    if path.stat().st_size > MAX_FILE_BYTES:
        raise ValueError(f"Palette file exceeds {MAX_FILE_BYTES} bytes.")
    return validate_definition(json.loads(path.read_text(encoding="utf-8")))


class PaletteRegistry:
    """An atomic current catalog; file changes become visible on the next refresh."""

    def __init__(self, roots=None):
        self.roots = tuple(Path(root) for root in (DEFAULT_ROOTS if roots is None else roots))
        self._catalog = None
        self._signature = None
        self._lock = threading.RLock()

    def clear(self):
        with self._lock:
            self._catalog = None
            self._signature = None

    def catalog(self, refresh=True):
        with self._lock:
            signature = []
            if refresh or self._catalog is None:
                for root in self.roots:
                    try:
                        signature.extend(
                            (str(path), path.stat().st_mtime_ns, path.stat().st_size)
                            for path in sorted(root.glob("*.json"))
                        )
                    except OSError as exc:
                        signature.append((str(root), str(exc)))
            if self._catalog is None or (refresh and signature != self._signature):
                definitions, errors, seen, duplicates = [], [], {}, set()
                for root in self.roots:
                    if not root.exists():
                        continue
                    try:
                        paths = sorted(root.glob("*.json"))
                    except OSError as exc:
                        errors.append({"file": str(root), "message": str(exc)})
                        continue
                    for path in paths:
                        try:
                            if path.is_symlink():
                                raise ValueError("Palette files must be regular files, not links.")
                            definition = read_definition(path)
                            identifier = definition["id"]
                            if identifier in seen:
                                duplicates.add(identifier)
                                errors.append(
                                    {
                                        "file": str(path),
                                        "message": f"Duplicate palette id {identifier}; also in {seen[identifier]}.",
                                    }
                                )
                            else:
                                seen[identifier] = str(path)
                                definitions.append(definition)
                        except (OSError, ValueError, TypeError) as exc:
                            errors.append({"file": str(path), "message": str(exc)})
                definitions = [d for d in definitions if d["id"] not in duplicates]
                definitions.sort(key=lambda d: (d["order"], d["name"].casefold(), d["id"]))
                content = json.dumps(
                    {"palettes": definitions, "errors": errors},
                    sort_keys=True,
                    separators=(",", ":"),
                    ensure_ascii=False,
                    allow_nan=False,
                ).encode("utf-8")
                self._catalog = {
                    "schema_version": 1,
                    "revision": hashlib.sha256(content).hexdigest(),
                    "palettes": definitions,
                    "errors": errors,
                }
                self._signature = signature
            return copy.deepcopy(self._catalog)

    def resolve(self, identifier, revision=None):
        if isinstance(identifier, dict):
            revision = identifier.get("revision", revision)
            identifier = identifier.get("id")
        for definition in self.catalog()["palettes"]:
            if definition["id"] == identifier:
                if revision is not None and definition["revision"] != revision:
                    raise ValueError(
                        "Palette definition changed. Refresh and select the current palette."
                    )
                return definition
        raise ValueError(f"Palette {identifier!r} is unavailable. Select an available palette.")


def sample_linear(definition, positions):
    """Uniform-table sampling in linear light; nonfinite scalar values map to zero."""
    values = np.asarray(positions, dtype=float)
    values = np.where(np.isfinite(values), values, 0.0)
    values = np.clip(values, 0.0, 1.0)
    table = np.asarray(definition["linear_rgb"], dtype=float)
    coordinate = values * (len(table) - 1)
    low = np.minimum(np.floor(coordinate).astype(int), len(table) - 2)
    fraction = np.expand_dims(coordinate - low, -1)
    return table[low] * (1 - fraction) + table[low + 1] * fraction


def linear_to_srgb(values):
    values = np.clip(np.asarray(values, dtype=float), 0.0, 1.0)
    # Match Three.js ColorManagement and its WebGL sRGB output shader exactly.
    return np.where(values <= 0.0031308, values * 12.92, 1.055 * values**0.41666 - 0.055)


registry = PaletteRegistry()
