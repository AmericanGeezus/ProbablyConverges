# ProbablyConverges

ProbablyConverges uses finite element analysis (FEA) to estimate how your part will perform if you 3D print it. The goal is to give you numbers to reason around so you can drive changes to your design, decide whether to switch from PLA to ABS, or realize a part ought to be made out of aluminum.

I started it as a simplified visual interface for my own CalculiX scripts when my niece and nephew got into 3D modeling and printing. From the start, the point was to make something that normally requires a lot of upfront study immediately approachable. How defensible your results are still depends on how well you understand the nuances and assumptions behind your setup. We trust you to understand that limitation, and aim to give you enough information along the way to reason through your design as you learn more about FEA.

![Material stress on a printed bag handle, with bright spots at the inside curves of both hooks](docs/screenshots/bag-handle/stress.png)

*Material stress in a [PETG-CF bag handle](#try-it-with-a-bag-handle) with a downward force of 150 N on each hook.*

Import a STEP file, choose your filament and print orientation, then show where the part is held and where the load goes. The simulation estimates how far the part bends, where stress builds up, and how hard the load pulls the layers apart. It runs locally on your computer and opens in your browser.

To get you moving quickly, the defaults make quite a few assumptions for you, including how stiff the plastic is and how well the layers stick together. You can inspect the sources behind those numbers, review what the solver assumed in **Notes & warnings**, and override them as you go. If it matters what happens when a part breaks, test the real part.

## Getting started

You'll need **Python 3.12 or newer** and a modern browser with WebGL 2. The launcher installs the Python packages in the project folder on the first run. The built-in **scikit-fem** solver is enough for the examples below.

Three.js comes with the app. You don't need Node.js or npm to run it.

Download and extract the repository ZIP, or use Git to get a copy.

```sh
git clone https://github.com/AmericanGeezus/ProbablyConverges.git
cd ProbablyConverges
```

### Windows

Open PowerShell in the project folder and run the [Windows launcher](Start-ProbablyConverges.ps1).

```powershell
.\Start-ProbablyConverges.ps1
```

The workspace opens at <http://127.0.0.1:8766>. Closing the tab leaves calculations running. Run the launcher again to reconnect. To stop the server, choose **Shut down** in the app or run [`.\Stop-ProbablyConverges.ps1`](Stop-ProbablyConverges.ps1).

Use `-Port 8767` to change the port, `-NoBrowser` to skip opening a tab or `-NoPause` to skip the prompt when the launcher exits.

### Linux

On Debian or Ubuntu, install the virtual environment and graphics libraries first. Then run the [Linux launcher](Start-ProbablyConverges.sh) from the project folder.

```bash
sudo apt install python3-venv libglu1-mesa
bash Start-ProbablyConverges.sh
```

Use `--install-only` to install dependencies without starting the app, `--no-browser` to skip opening a tab or `--port 8767` to change the port. Stop the server with Ctrl+C or **Shut down**.

<details>
<summary>Manual setup on macOS or Linux</summary>

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m pc.serve --port 8766 --open-browser
```

</details>

### Optional CalculiX installation

Add CalculiX when you want to work with assemblies, parts that touch or slide against each other, large deflections or materials that yield.

- On Windows, run [`.\Install-CalculiX.ps1`](Install-CalculiX.ps1) to install CalculiX 2.23 in `tools/calculix/`, then restart the app.
- On Debian or Ubuntu, stop the server and run `bash Start-ProbablyConverges.sh --with-calculix` to install the distribution's `calculix-ccx` package.
- If you already have CalculiX, put `ccx` on your PATH or set `PC_CCX` to the executable's full path before starting the app.

## Try it with a bag handle

Import [FEM-BagHandle.step](test%20models/FEM-BagHandle.step) and follow **Guided setup**. We'll start with an even load on both hooks, then shift most of the weight to one side to see how the stress changes.

### Line up the handle with the workspace

In **Geometry & orientation**, set the handle upright so a downward load pulls on the hooks. Dragging to rotate the view only moves the camera.

1. Click **+ CAD axis**. Under **Original CAD axis**, choose **CAD +Z**. Under **Align with study direction**, choose **Right +X**.
2. Click **+ CAD axis** again. For this second rule, choose **CAD +Y** and **Up +Z**.
3. Check **Center model at origin (0, 0, 0)** and click **Confirm & continue**.

To match the screenshots, click **+X** on the axis indicator in the upper right. You should be looking straight at the broad side of the handle, with the grip across the top and both hooks opening upward at the bottom.

### Start with the weight evenly split

1. Choose **PETG-CF** under Bambu Lab. For **Print-bed face**, pick the broad flat side facing you (face 21). This tells the solver how you printed the handle without changing how it hangs.
2. Right-click the flat face inside the top of the grip and choose **Fixed**. For this first pass we're assuming your fingers hold that whole face still.
3. Under **Loads**, choose **Direct surface load**. Put **150 N** downward on the inside curve of one hook. Choose **New load** and do the same on the other hook. That's 300 N total, about the weight of 31 kg or 67 lb.

![Two downward arrows on the hooks, with a separate 150 N load on each selected face](docs/screenshots/bag-handle/loads.png)

<details>
<summary>See how to pick the filament and hold the handle</summary>

The picker shows stiffness along the layers and through them. PETG HF is highlighted here. Pick **PETG-CF** one row down to match the run.

![Bambu Lab filament presets with PETG-CF just below PETG HF](docs/screenshots/bag-handle/material.png)

Right-click where your fingers would go and choose **Fixed**.

![Support menu with Fixed highlighted on the inside of the grip](docs/screenshots/bag-handle/support-menu.png)

Check that the green strip is where you meant to hold the handle.

![One fixed face highlighted in green along the underside of the grip](docs/screenshots/bag-handle/support.png)

</details>

### Run the calculation

Under **Mesh & solver**, choose **scikit-fem** and set the mesh size to **5 mm** to match this example. Confirm the setup and click **Calculate**.

<details>
<summary>See the mesh settings and follow the solve</summary>

![Last step of Guided setup with a 5 mm mesh and the built-in solver selected](docs/screenshots/bag-handle/mesh.png)

Click **Active job** at the top to see how far it's gotten. Here the mesh is done and the solver is working out how far each point moves.

![Setup ledger and running calculation with 14,158 tetrahedra in the mesh](docs/screenshots/bag-handle/solve.png)

</details>

### Inspect the results

In **Results**, select **Movement**. The yellow tips moved the farthest, about **0.39 mm** in this run. Switch to **Material stress** and the bright spots move to the tight curves near the middle, as shown at the top of the page.

![Movement ranges from zero at the grip to 0.39 mm at the tips of the hooks](docs/screenshots/bag-handle/movement.png)

<details>
<summary>Find the peak values and check the assumptions</summary>

Open **Peak points** to see where each reading is highest. Pick a field to see its markers on the mesh.

![Colored markers on the mesh show where movement, stress and layer readings peak](docs/screenshots/bag-handle/peaks.png)

Open **Notes & warnings** to see what the solver assumed about the supports, loads and material. Even with no warnings, it's worth asking how closely that fixed face matches your grip.

![Notes grouped by model assumptions, supports, loads, layers and mesh](docs/screenshots/bag-handle/notes.png)

</details>

Next, choose **Copy to Draft** and try an uneven load: **250 N** on one hook and **50 N** on the other (still 300 N total). Calculate again and open **Compare** to see how the peak stress shifts.

### Try the other examples

1. Import [FEM-AngleBracket.step](test%20models/FEM-AngleBracket.step) from the `test models` folder and follow **Guided setup**.
2. Orient the bracket the way you'd mount it. Choose a filament and pick the face that would sit on the print bed. You can print the bracket on its side and still mount it upright.
3. For a first pass, fix the flat face against the wall. Put a downward load on the other leg where the shelf would sit.
4. Click **Calculate**. In **Results**, look at how far the end moves. Exaggerate the movement to see where it bends, then check the actual displacement in millimeters.
5. Change just the print-bed face and calculate again. Open **Compare** and look at the load pulling the layers apart in each print orientation.

We've included more models in [`test models`](test%20models/) to help get you started.

## What you can do with it

### Geometry, materials, and print settings

- **Geometry and orientation:** Import single parts or assemblies from STEP files and align them using faces, edges, axes, or two points. Gravity acts down the study's Z axis.
- **Materials:** Assign a material per part, inspect the sources behind the preset values, or enter your own stiffness, density, and strength.
- **Print layers and infill:** Set print orientation, walls, top and bottom skins, and infill. The solver estimates how those settings affect the part as a whole rather than tracing individual extrusions. ([How print layers are modeled](docs/LAYER-AWARE-FEM.md))
- **Face Workshop and notes:** Split flat faces in **Face Workshop** to load just the area under a washer or clamp (without losing the original geometry), and attach notes to faces, edges, or bores that persist across runs.

### Supports, loads, and motion

- **Standard supports and loads:** Fix faces, support screw or pin holes, restrain points, or let a face slide along a plane. Apply forces, object weights, pressure, torque, and gravity.
- **Advanced supports (CalculiX):** Model compliant grips, bearing supports, and [rigid walls](docs/RIGID-WALL-SUPPORT.md) that a part can push against and lift off from, including bolted wall mounts with screw preload.
- **Prescribed motion and virtual fits (CalculiX):** Use [prescribed displacement](docs/PRESCRIBED-DISPLACEMENT.md) to bend or twist faces a set distance (like a snap-fit tab) and read the required force or torque. You can also check a pin against a rigid virtual bore without modeling the mating part to inspect the fit and estimate breakaway force or torque once seated.

### Multi-part assemblies

- **Automatic face matching:** Import a multi-part STEP file, review the mating faces the app finds, and assign each printed part its own material and print orientation.
- **Contact and fits (CalculiX):** Bond parts together, allow them to push against each other and separate, add friction, or specify a clearance or press fit to see how loads transfer across parts.

![Multi-part assembly setup of a 32-body cube frame mixing isotropic 6061-T6 aluminum bars with layer-aware PETG HF and PETG-CF corner brackets](docs/screenshots/assembly/setup.png)

*A 32-body assembly mixing isotropic 6061-T6 aluminum bars with layer-aware PETG HF and PETG-CF printed corner brackets, each with its own print direction.*

### Meshing, runs, and results

- **Mesh control:** Set mesh size globally, per part, or on selected faces, and refine around holes or fillets to check whether results change. The [mesh assessment guide](http://127.0.0.1:8766/mesh-gallery/start.html) shows what to look for.
- **Queued runs and receipts:** Queue multiple runs while you keep working. Each run stores its full setup, **Notes & warnings**, and a run receipt recording what was assumed and how the solve went.
- **Fields and inspection:** Switch between displacement, stress, strain, layer opening, and layer shear. Slice through the model with section planes, inspect peak points, and check reaction forces at supports and connections.
- **Probes and comparison:** Drop point probes or take a line of readings across a face. In **Compare**, link views, share a color scale, pair probes across two runs, and review **Setup differences**.
- **Visuals and export:** Customize color palettes, labels, and legends, save appearance templates, and copy or download views as PNGs.

![Full-assembly yield onset results on the 32-body cube frame with 2x deformation, geometry note, and bodies grouped by material](docs/screenshots/assembly/results.jpg)

![Isolated PETG-CF corner bracket showing peak material stress, layer opening, layer shear, layer demand, yield onset, and persistent geometry note](docs/screenshots/assembly/isolated-body.jpg)

*Full-assembly yield onset results with bodies grouped by material (top), and an isolated corner bracket showing per-body peak stress, layer indicators, and a note attached to the hot spot (bottom).*

## Where things are saved

Your studies, imported models, setup drafts and results live in `data/` inside the project folder. If you're moving to another computer, shut down the app and copy that folder too. Git ignores it.

## References

The [project page](http://127.0.0.1:8766/project.html), [glossary](http://127.0.0.1:8766/glossary.html) and mesh guide open in the running app. If you chose a different port, replace `8766` in those links.

- [Material properties and their sources](docs/materials/MATERIAL-REFERENCE-V2.md)
- [Print layers and material direction](docs/LAYER-AWARE-FEM.md)
- [Rigid wall supports](docs/RIGID-WALL-SUPPORT.md)
- [Prescribed motion and interference fits](docs/PRESCRIBED-DISPLACEMENT.md)
- [Mesh gallery notes](web/mesh-gallery/README.md)
- [Color palettes](docs/PALETTES.md) and [example appearance templates](docs/examples/appearance-templates.json)

## License

ProbablyConverges code is available under the [MIT License](LICENSE). The libraries and optional solvers installed separately have their own licenses. See [third-party components](THIRD_PARTY.md) for sources and license details.
