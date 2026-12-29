# ProbablyConverges

**A local structural CAE workbench for makers and engineers—clear 3D evidence, honest assumptions, and a little less guesswork.**

ProbablyConverges is a single-seat, local-first structural simulation application with a browser-native Three.js workspace and disk-backed Python workers. Import STEP parts or multi-body assemblies, define print orientations, materials, contacts, supports, and loads in one viewport, solve locally with **scikit-fem** or **CalculiX**, and inspect 3D evidence—with no cloud account, no external CDNs, and no silent black-box defaults.

> **Product ethos:** *Start with a useful, reasoned approximation; be honest about its basis; make it easy to learn from the result.*

---

## Why ProbablyConverges?

Most structural FEA tools sit at one of two extremes: heavyweight enterprise suites built around full-time analysts, or oversimplified "one-click" tools that hide material assumptions, contact behavior, and numerical checks behind a red/green safety badge.

ProbablyConverges is built for prototyping and design iteration—especially for **3D-printed parts and mixed-material assemblies**—where you want to test geometry, print-bed orientation, mounting assumptions, and load cases quickly while keeping every physical input, source reference, and solver check transparent.

---

## Quick start

### Requirements
- **Python 3.12+**
- **Node.js 22+ / npm** (installs Three.js locally; no bundler or build step required)
- **Optional:** **CalculiX** (`ccx`) for assemblies, contact, press-fits, large deformation, plasticity, compliant grip supports, and offset shaft loading. The built-in **scikit-fem** solver works out of the box for single-part linear-static studies.

### Windows (one-command launcher)

```powershell
git clone https://github.com/AmericanGeezus/ProbablyConverges.git
cd ProbablyConverges
.\Start-ProbablyConverges.ps1
```

The launcher creates `.venv`, installs pinned Python and Three.js dependencies on first run, starts the local server, and opens **http://127.0.0.1:8766**. Useful launcher flags: `-Port 8767`, `-NoBrowser`, `-NoPause`.

Closing the browser leaves the server and any queued calculations running. Re-running the launcher reconnects to the live server without interrupting jobs. To stop it explicitly:

```powershell
.\Stop-ProbablyConverges.ps1
```

To install a local Windows **CalculiX 2.23** binary into the ignored `tools/calculix/` directory:

```powershell
.\Install-CalculiX.ps1
```

### Linux

With Python 3.12+, Node.js 22+ and npm installed, run these commands from the checkout.

```bash
# Debian/Ubuntu prerequisites for virtual environments and Gmsh
sudo apt install python3-venv libglu1-mesa
bash Start-ProbablyConverges.sh
```

The launcher installs dependencies locally on first use. Add `--with-calculix` to install
the distribution's optional `calculix-ccx` package via apt if needed. Only apt needs
elevated privileges. The solver version depends on the distribution. On other systems,
install `ccx` on PATH or set `PC_CCX` to an executable before starting.

Use `--install-only` to prepare dependencies with the server stopped, `--no-browser`
for a headless session, or `--port 8767` to change the loopback port. Stop the
foreground server with Ctrl+C or **Shut down** in the app.

### Manual / macOS & Linux setup

```bash
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
npm ci
python -m pc.serve --port 8766 --open-browser
```

To use an existing CalculiX executable, set `PC_CCX=/path/to/ccx` before launching (or place it under `tools/calculix/`).

### Try guided setup

Import a STEP file from [test models](test%20models/) and follow **Guided setup**.
Start with the [L-bracket](test%20models/FEM-AngleBracket.step) to see how a load on one leg
affects the other. Then try the [lamp wall mount](test%20models/FEM-LampWallMount.step)
or the [bag handle](test%20models/FEM-BagHandle.step) to explore different mounting and loading choices.

---

## How it works

1. **Import a STEP part or assembly** from the lightweight launch chooser (which lists recent studies, runs, and active jobs without eagerly loading result meshes).
2. **Build an editable setup draft** directly in the 3D viewport: align the physical part to study coordinates (`+Z` up), subdivide flat faces when you only want to fix a partial footprint, assign materials and print-bed faces, pick supports and loads, configure assembly bonds or contact, and tune global or local meshing.
3. **Freeze and queue an immutable run.** Clicking **Calculate** saves the versioned draft and freezes an independent physical snapshot. You can keep editing drafts or queue additional runs while the local worker solves one calculation at a time.
4. **Watch real solver progress.** Monitor meshing, incremental loading, equilibrium iterations, convergence status, and measured timing from live worker logs—and inspect the saved solve summary afterward in the Run receipt.
5. **Inspect 3D results and diagnostics.** Explore exterior fields, cross-section planes, hotspot regions, reaction/load resultant arrows, and dedicated diagnostic modals (**Mesh quality**, **Peak points**, **Connection evidence**).
6. **Compare runs side by side.** Open **Compare** inside a study to inspect Baseline vs. Variant with linked cameras, shared field scales, peak deltas, and a setup/mesh difference ledger.

---

## Shipped capabilities

### Geometry, orientation & meshing
- **Single-solid and multi-solid STEP import** via OpenCASCADE / Gmsh with persistent CAD-face ownership.
- **Reference-guided physical alignment** to study axes (`+Z` up, gravity `−Z`) from planar faces, straight edges, cylindrical/conical axes, or two-point vectors—transforming OCC geometry once before meshing without altering the source STEP file.
- **Face subdivision (Face Workshop):** Split flat CAD faces with an interactive row-and-column grid to localize supports or loads, saving immutable STEP revisions you can switch between or roll back.
- **Mesh control & inspection:** Global target size, per-body/part-group mesh overrides, local CAD-face refinement with transition distance, a dedicated **Mesh quality** inspector (worst 5 / 20 / all flagged tetrahedra with quality bands), and an interactive **Mesh Gallery** at `/mesh-gallery/`.

### 3D-printed & layer-aware modeling
- **Print-bed orientation:** Pick and verify each part's print-bed face in 3D, separate from camera or installed load orientation.
- **Directional elasticity & print configuration:** Record walls, top/bottom skins, infill, and near-wall softening as homogenized properties (with optional hollowed CAD export support), plus directional **layer opening (MPa)**, **layer shear (MPa)**, **layer demand (%)**, and **yield onset (%)** indicators.
- **Transparent material provenance:** Built-in starter materials carry per-value source/assumption notes; edit elastic properties, density, and elastoplastic hardening curves per part group or individual body.

### Assemblies, contacts & mounting
- **Bonded and contact assemblies (CalculiX):** Automatic geometric candidate detection with explicit confirmation, planar and coaxial cylindrical **push-only penalty contact**, friction presets with provenance, and **specified clearance/interference fits** (settling negative gaps in an unloaded preload step before applying working loads).
- **Compliant grip supports (CalculiX):** Distributed surface-spring regions (**Human Grip (Tender)** / **Human Grip (Hard)** or custom normal/tangential stiffness) paired with a live geometry-based rigid-body restraint check.
- **Engineering supports:** Fixed faces, coupled screw/pin bores, bidirectional roller-plane supports, point restraints, and **frictionless stationary rigid wall supports** (CalculiX, single parts and assemblies) with configurable position, orientation, initial clearance, permitted side, finite-sliding contact under small or large deformation, and per-wall contact/reaction evidence (see [`docs/RIGID-WALL-SUPPORT.md`](docs/RIGID-WALL-SUPPORT.md)).
  **Screw wall clamp** (CalculiX, single solid) uses one backing wall with shared friction.
  Select a bore and flat or countersunk seat for each screw and enter its preload.
  The heads seat together under their individual forces. The working step holds each head
  at its seated position and calculates wall separation, friction, and per-screw reactions.
- **Flexible loading:** Combine multiple independent loads—total force, object mass, directional traction/pressure, pure applied torque, and optional self-weight—with canonical SI storage (`N`, `kg`, `MPa`, `N·mm`) and retained display units (`lbf`, `lb`, `N·m`, etc.), plus **articulated offset shaft/bore loading** through CalculiX.

### Solvers, results & comparison
- **Dual solver architecture:** Built-in **scikit-fem** quadratic linear-static solver by default; optional local **CalculiX** adapter for assemblies, contact, large deformation, elastoplasticity, compliant supports, and **automatic load-step growth** (enabled by default for incremental runs, with a **Mesh & solver** control to re-assert a max increment cap).
- **Bounded 3D inspection:** Exterior triangle budgeting (`400,000` default, adjustable up to `1,000,000` or **Unlimited**), body/neighbor filtering, 1–3 plane clipping sections, and radial hotspot subsections.
- **Side-by-side run comparison:** Linked Baseline/Variant viewports, shared color scale, metric delta matrix, and a **Setup differences** drawer flagging input, load-stepping, and solved-mesh changes. Place general-purpose point probes with independent field selections, then manually pair corresponding locations for a compact Baseline/Variant/Δ readout. Name probes and pairs inline, or show optional anchored value labels using the pinned readings. Pairings persist per run pair; individual probes remain available in Results, where face-sweep combs are also supported.
- **Stage craft & built-in glossary:** Customizable appearance templates, color palettes ([`docs/PALETTES.md`](docs/PALETTES.md)), study-axis navigation dock, draggable/compact result legend, fullscreen turntable mode, and an in-app engineering glossary ([`web/glossary-data.js`](web/glossary-data.js)).

---

## Engineering boundaries

ProbablyConverges aims to give you clear, inspectable evidence—not a false sense of certainty:

- **Approximation, not certification:** Layer-aware materials and print configurations use directional elastic / homogenized approximations—not toolpath-level slicing simulation, progressive delamination, fatigue, or impact analysis.
- **Evidence, not verdicts:** Results report displacement, stress, strain, contact forces, equilibrium balance, and material reference comparisons without declaring a part "safe" or "unsafe" from a single peak stress.
- **Immutable provenance:** Editing a draft, changing display exaggeration, or tweaking stage appearance never mutates a submitted or completed run. Incompatible or unavailable solver adapters are shown with inline reasons rather than silently swapped.
- **Unvalidated experimental options are labeled clearly:** For example, optional shaft tail-bearing settings are exposed for exploration but have not been physically validated.

---

## Records and result access

Application data is stored locally under `data/` (ignored by Git) so server records—not browser storage—remain authoritative:

| Path | Contents |
| --- | --- |
| `data/workspace/studies/` | Study metadata, artifact grouping, and cross-study run references |
| `data/workspace/geometries/` | Immutable imported and subdivided STEP revision records |
| `data/workspace/drafts/` | Editable physical setup drafts with optimistic version conflict checking |
| `data/workspace/runs/` | Immutable run links and frozen physical input snapshots |
| `data/models/`, `data/runs/` | Geometry files, worker logs, `solver-progress.json`, `result-summary.json`, and saved results |

Launch views and pickers read lightweight metadata summaries (`result-summary.json`) rather than loading full result field arrays. Exterior requests respect the configured triangle budget before transferring geometry to the browser, and appearance preferences remain cleanly separate from physical state.

---

## Planned work

The workspace ships workflows as they become ready. Planned areas for future iterations include:

- physical validation of tail-bearing cases and broader coverage of coupled mounting, large deflection, and plasticity;
- internal-volume inspection and saved regional investigations;
- viewport pins/captures, stacked-image export, and light-theme support;
- formatted PDF reports;
- mobile workflows, multi-user accounts, collaboration, and cloud execution.

---

## Project layout

```text
pc/
├── server.py               FastAPI service and solver execution adapters
├── serve.py                Local foreground server with browser launch & graceful shutdown
├── workspace.py            Study, draft, and run records with optimistic versioning
├── worker.py               Disk-backed meshing and solve worker queue
├── solver.py               Built-in scikit-fem quadratic linear-static solver
├── calculix.py             CalculiX deck generation, contact, plasticity, and step control
└── result_access/          Bounded result summaries, exterior budgets, and section slicing
web/
├── index.html              Unified viewport-first workspace shell
├── workspace/              Explicit state, API client, Setup/Results/Compare orchestration
├── viewer/                 Shared Three.js viewer and geometry payload helpers
├── mesh-gallery/           Interactive mesh-quality lesson gallery
└── glossary-data.js        Shared engineering & diagnostic glossary
docs/                       Layer-aware FEM notes, rigid wall support, palettes, and material docs
test models/                Three STEP examples for guided setup
data/                       Local application records (ignored by Git)
```

### Further reading
- [`docs/LAYER-AWARE-FEM.md`](docs/LAYER-AWARE-FEM.md) — Print configuration and directional elasticity notes
- [`docs/RIGID-WALL-SUPPORT.md`](docs/RIGID-WALL-SUPPORT.md) — Frictionless stationary rigid wall support semantics
- [`docs/PALETTES.md`](docs/PALETTES.md) — Built-in and custom result color palettes
- [`docs/materials/MATERIAL-REFERENCE-V2.md`](docs/materials/MATERIAL-REFERENCE-V2.md) — Bundled material catalog structure and provenance
- [`web/mesh-gallery/README.md`](web/mesh-gallery/README.md) — Interactive Mesh Gallery diagnostic reference (`/mesh-gallery/`)

---

## Licensing & third-party components

Application-authored code is licensed under the **MIT License** ([`LICENSE`](LICENSE)).

Third-party libraries and optional native solvers are **not vendored** in this repository—they are installed locally from upstream sources and retain their own licenses (notably **Gmsh** under GPL v2-or-later and optional **CalculiX** under GPL v2). See [`THIRD_PARTY.md`](THIRD_PARTY.md) for the complete dependency table, attribution notes, and upstream links.
