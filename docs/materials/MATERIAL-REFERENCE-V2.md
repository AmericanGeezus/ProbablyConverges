# Material reference data v2

`pc/materials.json` defines the bundled material library. Top-level elastic inputs feed the
solver. Strength references, `solver_basis`, and `reference_data` describe those inputs and their
sources. The reference version applies to the metadata record.

Every bundled material also has the same top-level `layer_model` field. It is `null`
when no directional layer preset exists. A non-null preset contains `model`,
`properties`, `value_basis`, `source`, and `assumptions` for the layer-aware
structural workflow; see [Layer-aware FEM](../LAYER-AWARE-FEM.md).

Every material has an optional top-level `plasticity_model`, currently `null` for all
bundled materials. It is reserved for a future solver-ready plastic/hardening preset;
it does not enable plasticity in the current solver. Evidence and candidate datasets
stay in `reference_data.model_data.plasticity`, including their measured, digitized
or estimated basis and source. When `plasticity_model` is populated, use `model`,
`parameters`, `value_basis`, `hardening_curves`, `source`, and `assumptions`.
Unavailable parameters or curves use empty objects/arrays. Each hardening curve
records its `quantity`, `points`, `units`, optional material-axis `direction`,
`direction_basis`, `conditions`, and its own `basis`
(`measured`, `digitized`, `approximation`, or `assumed`) plus `source`. The per-value
and per-curve basis stays separate from source information, so an approximation is
not presented as a measurement.

Every bundled material has the same `model_data` slots. A null slot means no constitutive dataset has been established for that material; it does not mean zero, and it does not erase the manufacturer property tables. The existing `mechanical_properties` and `physical_properties` preserve reported values, units, orientations and source pages. Their presence alone does not establish a complete model. The maker approximation links its research evidence through `evidence_sources`; those measurements are not silently promoted to its own grade-specific constitutive inputs.

When a dataset is added, record `values`, `units`, and `basis`: `data_reference`, `research_estimate`, or `wag` (wild-ass guess). Include a `source` when a data reference is available. Conditions and other notes are optional; include details such as direction, temperature, or loading when needed to interpret or use the values. A dataset's `values` may contain a list of records. Use explicit component names and units, not positional assumptions. The intended content of the slots is:

- `orthotropic_elasticity`: directional elastic moduli, Poisson ratios and shear moduli with material axes and reciprocal convention.
- `plasticity`: yield definition and stress versus plastic strain or a named hardening law with its parameters; identify engineering versus true quantities.
- `damage_fracture`: failure or damage criterion, strengths, fracture energies and relevant directions and calibration.
- `creep_relaxation`: time-dependent response or named law, stress, temperature and duration.
- `fatigue`: stress or strain-life data, cycle count, stress ratio, loading conditions and runouts.
- `thermal_expansion` and `thermal_conductivity`: coefficients and direction, temperature and units.
- `temperature_dependence`: property values or laws over measured temperatures and relevant conditions.

A future Calculate implementation should evaluate each option's specific required parameters, units and applicability, including whether an estimate is suitable, and explain missing inputs. A non-null dataset alone is not proof of eligibility or a recommendation; solver availability also depends on the implemented backend. Existing elastic values and assumed strength retain their current meaning. This schema does not enable new models or change current calculations.
