# ProbablyConverges

ProbablyConverges uses finite element analysis (FEA) to estimate how your part will perform if you 3D print it. The goal is to get close enough to decide whether to change the design, try a different filament or print it as is.

Import a STEP file, choose your filament and print orientation, then show where the part is held and where the load goes. The simulation estimates how far the part bends, where stress builds up and how hard the load pulls the layers apart. It runs on your computer and opens in your browser.

![Material stress on a printed bag handle, with bright spots at the inside curves of both hooks](docs/screenshots/bag-handle/stress.png)

*Material stress in a [PETG-CF bag handle](#try-it-with-a-bag-handle) with a downward force of 150 N on each hook.*

When my niece and nephew started getting into 3D modeling and printing, I wanted a way to show them what happens to the things they design when you put a load on them. I put together a way for them to click on faces and run my CalculiX scripts. It grew from there.

The finite element method (FEM) relies on assumptions. We've made quite a few for you in the defaults, including how stiff the plastic is and how well the layers stick together. For a first pass, those should give you an idea of whether you can get away with printing the part in plastic or ought to make it out of aluminum. If it matters what happens when it breaks, test the real part.

## Getting started

You'll need **Python 3.12 or newer** and a modern browser with WebGL 2. The launcher installs the Python packages in the project folder on the first run. The built-in **scikit-fem** solver is enough for the three examples below.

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

Import [FEM-BagHandle.step](test%20models/FEM-BagHandle.step) and follow **Guided setup**. Imagine you're carrying a grocery bag on each hook. What happens if you put all the heavy stuff on one side?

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

### Where does it bend?

In **Results**, select **Movement**. The yellow tips moved the farthest, about **0.39 mm** in this run. Switch to **Material stress** and the bright spots move to the tight curves near the middle, as shown at the top of the page.

![Movement ranges from zero at the grip to 0.39 mm at the tips of the hooks](docs/screenshots/bag-handle/movement.png)

<details>
<summary>Find the peak values and check the assumptions</summary>

Open **Peak points** to see where each reading is highest. Pick a field to see its markers on the mesh.

![Colored markers on the mesh show where movement, stress and layer readings peak](docs/screenshots/bag-handle/peaks.png)

Open **Notes & warnings** to see what the solver assumed about the supports, loads and material. Even with no warnings, it's worth asking how closely that fixed face matches your grip.

![Notes grouped by model assumptions, supports, loads, layers and mesh](docs/screenshots/bag-handle/notes.png)

</details>

Where would you add more plastic? Choose **Copy to Draft** and try **250 N** on one hook and **50 N** on the other. The total is still 300 N. Calculate again and open **Compare**. Would you reinforce the same spot?

### Try the other examples

1. Import [FEM-AngleBracket.step](test%20models/FEM-AngleBracket.step) from the `test models` folder and follow **Guided setup**.
2. Orient the bracket the way you'd mount it. Choose a filament and pick the face that would sit on the print bed. You can print the bracket on its side and still mount it upright.
3. For a first pass, fix the flat face against the wall. Put a downward load on the other leg where the shelf would sit.
4. Click **Calculate**. In **Results**, look at how far the end moves. Exaggerate the movement to see where it bends, then check the actual displacement in millimeters.
5. Change just the print-bed face and calculate again. Open **Compare** and look at the load pulling the layers apart in each print orientation.

Try the [lamp wall mount](test%20models/FEM-LampWallMount.step) next. How much does it matter how far the weight sits from the wall?

## What you can do with it

### Set up the part the way you'll use it

- Import a single part or an assembly from a STEP file. Use faces, edges, axes or two points to line it up. Gravity acts down the study's Z axis.
- Choose a material for each part. Check the sources behind the numbers or enter your own stiffness, density and strength values.
- Set the print direction, walls, top and bottom skins and infill. The model estimates how those settings affect the part as a whole. It doesn't trace each line of filament. [How print layers are modeled](docs/LAYER-AWARE-FEM.md)
- Split a flat face in **Face Workshop** to load just the area under a washer or clamp. You can go back to the original geometry.
- Add notes to a face, edge or bore. They stay with that geometry across runs.

### Hold it, load it or move it

- Fix a face, support a screw or pin hole, restrain a point or let a face slide along a plane. Apply a force, the weight of an object, pressure or torque. Include the part's own weight if it matters.
- With CalculiX, try a soft grip, a shaft with the load out beyond the bearing, or a [rigid wall](docs/RIGID-WALL-SUPPORT.md) that the part can push against and lift away from. For a single part screwed to a wall, set the preload on each screw and see where the part pulls away.
- Know how far a tab has to bend to snap into place? Use [prescribed displacement](docs/PRESCRIBED-DISPLACEMENT.md) in CalculiX to move or twist selected faces and find the force or torque it takes.
- Check a pin against a rigid virtual bore in CalculiX without drawing the mating part. Inspect the fit in cross section and estimate the force or torque needed to start it moving once seated. The estimate doesn't cover the peak force as the pin first enters the hole.

### Put parts together

Import a multi-part STEP file and review the matching faces the app finds. With CalculiX you can bond them, let them push against each other and separate, or add friction. Set a clearance or press fit and see how the load passes from one part to the next. Each printed part can have its own material and print direction.

### Check the mesh and the results

- Set the mesh size for the whole model, individual parts or selected faces. Try a finer mesh around a hole or fillet and check whether the result changes. The [mesh assessment guide](http://127.0.0.1:8766/mesh-gallery/start.html) shows what to look for.
- Queue several runs while you keep working. Each run keeps the setup you used. The run receipt records how the solve went.
- Switch between displacement, stress, strain, layer opening and layer shear. Cut through the model with section planes, inspect a peak or check the forces at supports and connections.
- Drop a probe to read a value at a point or take a series of readings across a face. In **Compare**, link the views, use the same color scale and pair probes to compare the same spot across two runs. **Setup differences** shows what changed.
- Adjust the colors, labels and legend. Save an appearance template, copy the view to the clipboard or download it as a PNG.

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
