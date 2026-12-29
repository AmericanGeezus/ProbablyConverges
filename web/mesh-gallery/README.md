# Mesh quality and suitability gallery

This standalone gallery teaches the difference between element shape, mesh resolution,
connectivity, and load/support idealization. It uses handcrafted synthetic tetrahedra and
the same Three.js viewer and `minSICN` inspection concepts as the workspace Mesh quality tool.

## Pages

- [Start here](http://127.0.0.1:8766/mesh-gallery/start.html): the four-question mental model,
  decision guide, and full curriculum.
- [Comparison gallery](http://127.0.0.1:8766/mesh-gallery/): two independent side-by-side mesh
  panels with grouped selectors, metrics, annotations, result-impact notes, and run decisions.
- [Full lesson](http://127.0.0.1:8766/mesh-gallery/lesson.html?id=reference): a deeper single-case
  view with what to look for, a practical check, a takeaway, and paired-case navigation.

Open these through the existing local ProbablyConverges server. If it uses another port, append
`/mesh-gallery/` to its address. No server restart is needed for static gallery updates.

## The four checks

A suitable structural mesh must pass four independent questions:

1. **Shape:** are the tetrahedra well conditioned? `minSICN`, median quality, and low-quality
   markers answer this.
2. **Resolution:** are there enough elements to represent the geometry and result gradients?
   Element size, local refinement, and result comparison answer this.
3. **Connectivity:** does the mesh represent the intended bonded, tied, or contact load path?
   Shared nodes, interface density, and the joint definition answer this.
4. **Boundary idealization:** do loads and supports match the real engaged area without artificial
   singularities? Boundary refinement and convergence behavior answer this.

Every case has a decision:

- **Proceed:** no shape-quality blocker; verify resolution and assumptions.
- **Review:** location or physics determines whether to continue.
- **Stop:** cancel before solving and repair or remesh.

## Curriculum

[The selector manifest](examples/manifest.json) holds summaries, observations, result-impact
notes, inspection cues, practical checks, takeaways, annotations, and decisions.

| Group | Cases |
| --- | --- |
| Start here | Regular reference mesh |
| Element shape | Local slivers, strongly stretched tetrahedra, inverted tetrahedron |
| Mesh resolution | Abrupt transition, coarse thin wall, under-resolved/refined hole |
| Connectivity & contact | Matched/mismatched contact resolution, shared-node/unmerged interface |
| Boundary idealization | Coarse/refined load-support patches, point-load singularity, distributed finite-area load |

The paired cases are intentional: they show that a quality score can stay healthy—or even get
slightly worse—while the structural suitability improves. The reusable concepts are also defined
in the shared glossary (`web/glossary-data.js`) for use elsewhere in the application.

## Inspecting elements

Every lesson has at least two measured inspection elements, selected together on entry.
Click a marker or its row to add/remove that tetrahedron without replacing the others.
Selected colors identify elements; stronger-filled triangles identify their inspection
faces. Tet shape quality and triangular-face shape quality are separate Gmsh minSICN
measurements. Face areas use the synthetic example's arbitrary units. The comparison
reports shared mesh-node identities, coincident-but-unmerged faces, and inspection-face
area ratios. The idealized tet remains an optional constructed reference, not a member
of the reference mesh. **Show lesson pair** restores the chosen comparison; **Clear
selected** removes all highlighted elements.

## Isolation

All gallery files live under `web/mesh-gallery/`. The page reads static assets and local JSON.
It makes no `/api` calls, creates no workspace records, writes nothing to `data/`, and runs no
jobs or solvers. It uses the shared viewer's single- and multiple-tetrahedron highlight
entry points; the workspace's existing single-element inspection keeps its own behavior.
