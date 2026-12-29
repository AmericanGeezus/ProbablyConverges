# Third-party components

The release includes the Three.js modules used by the viewer and their MIT license. Development uses the same version from npm. The launcher installs Python packages through pip. Application-authored code is licensed under the MIT License ([LICENSE](LICENSE)).

| Component | Role | Upstream |
| --- | --- | --- |
| Gmsh (GPL v2 or later with exceptions) | OpenCASCADE STEP import and meshing | https://gmsh.info/ |
| CalculiX (GPL v2; native package retains its own notices) | Optional native static structural solver | https://www.dhondt.de/ |
| scikit-fem (BSD-3-Clause) | Finite-element assembly | https://github.com/kinnala/scikit-fem |
| SciPy / NumPy (BSD licenses) | Sparse solve and numerical arrays | https://scipy.org/ / https://numpy.org/ |
| ReportLab / Pillow | PDF report layout and embedded image handling | https://www.reportlab.com/ / https://python-pillow.org/ |
| Three.js (MIT) | Browser rendering, orbit controls and line drawing | https://threejs.org/ |
| FastAPI / Starlette / Uvicorn / Pydantic | Local HTTP service and input validation | See installed distribution license files |
| threadpoolctl | Local numerical thread limits | https://github.com/joblib/threadpoolctl |

Material values are attributed individually in `pc/materials.json`. Datasheets themselves are not redistributed. The ABS starter values are labeled assumptions. Dependency license texts are installed with their respective distributions.

The optional CalculiX installer downloads `https://www.dhondt.de/calculix_2.23_4win.zip` (SHA256 `87fc4e1721df37370ec67d0a244bb14f9bf804b0a95df49e2ae7369d30ec72e8`). This is linked by the upstream author's download page. The archive's `README_Install` identifies its Windows builder, matrix solvers and corresponding source archives. Binaries and upstream installation files are kept under ignored `tools/calculix`, not redistributed in Git. The app invokes the executable through files and a child process. The MIT License on this repository does not replace CalculiX's license or its bundled dependencies' terms.

Adapter references: [native output fields](https://www.feacluster.com/CalculiX/ccx_2.18/doc/ccx/node266.html), [external forces versus support reactions](https://www.feacluster.com/CalculiX/ccx_2.18/doc/ccx/node201.html), and [upstream DAT writer](https://github.com/Dhondtguido/CalculiX/blob/master/src/printout.f).

Bundled [Three.js 0.180.0](https://www.npmjs.com/package/three/v/0.180.0) modules are distributed under the [Three.js MIT license](web/vendor/three/LICENSE).
