// Single source of truth for user-facing definitions across the app.
// Area definitions pages select terms by ID (data-terms on a grid); the glossary
// page lists all terms with tag filters. Edit a definition here, not on a page.
//
// Term record:
//   id        stable identifier; cards render with id="term-<id>" for deep links
//   term      display name
//   unit      optional short qualifier shown beside the name (e.g. MPa, %)
//   tags      high-level filter tags for the glossary (see TAGS)
//   shortDefinition  optional concise measurement description for result legends
//   question  optional framing question grounded in practical observations,
//             assumptions, and decisions (no formal FEA training assumed;
//             introduce engineering concepts in `body`, not `question`)
//   body      string or array of paragraphs; plain maker language first
//   whenExpected  optional plain-language guidance for when a cue/metric is normal
//   howToCheck    optional observable checks to tell benign cases from ones needing action
//                 (always pair `whenExpected` + `howToCheck` on diagnostic cards)
//
// Voice: write TO the reader (you, your part), never ABOUT the audience
// ("hobbyists…", "users…", "a maker would…"). The reader is the maker.
// For diagnostic metrics and cues, avoid stopping at a list of "may indicate"
// possibilities — give concrete checks in `whenExpected` / `howToCheck`.
//   technical optional rigorous definition behind a disclosure
//   seeAlso   optional term IDs for lateral "you may also want this" links.
//             Keep these few and useful — a thicket of links reads as homework.
//   seeAlsoTags optional tag IDs rendered as filter links beside See also.
//   contrasts optional term IDs for genuinely confused-opposite pairs only.
//             Rendered symmetrically: declaring it once links both cards.

export const TAGS = [
  { id: 'fem', label: 'FEM / structural' },
  { id: 'studies', label: 'Design studies' },
  { id: 'solver', label: 'Solver' },
  { id: 'progress', label: 'Run progress' },
  { id: 'library', label: 'Library' },
  { id: 'materials', label: 'Materials' },
  { id: 'units', label: 'Units' },
  { id: 'meshing', label: 'Meshing' },
  { id: 'viewing', label: 'Viewing' },
  { id: 'setup', label: 'Setup' },
  { id: 'results', label: 'Results' },
  { id: 'connection-cues', label: 'Connection cues' },
];

export const TERMS = [
  {
    id: 'contact-fit',
    term: 'Contact fit and preload',
    tags: ['fem', 'setup', 'solver'],
    question: 'What happens before I apply the working load?',
    body: 'A specified fit sets the gap used by the contact solver instead of the spacing in the CAD geometry. A positive gap leaves clearance; a negative gap makes the parts press together. The interference is resolved in a separate preload step before the working loads are applied. When a Screw mount is also present, its tightening and the fit preload resolve together in the same first step.',
    technical: 'CalculiX takes a signed gap normal to each contact pair. Diametral fit and total slot gap are divided by two to give the gap on each side. The CAD mesh keeps its geometry while contact uses the specified fit.',
    seeAlso: ['contact-friction', 'preload-retention'],
  },
  {
    id: 'contact-friction',
    term: 'Contact friction',
    tags: ['fem', 'setup', 'solver'],
    question: 'How does friction resist sliding?',
    body: 'Push-only contact lets faces separate when pulled apart. Adding friction lets touching faces resist sliding sideways in proportion to how hard they are pressed together—a higher friction value means more grip before the joint slides. Pick the preset closest to your surfaces, or enter your own estimate.',
    technical: 'Models isotropic Coulomb friction with limiting shear traction τ = μ · p_n. The default is frictionless contact. A dry surface-pair preset carries a test condition and proxy rationale. Coatings, lubrication, finish, and manufacturing can change the coefficient.',
    seeAlso: ['surface-friction', 'patch-friction-utilization', 'contact-fit'],
  },
  {
    id: 'patch-engagement',
    term: 'Patch engagement',
    unit: '%',
    tags: ['fem', 'results'],
    question: 'How much of the intended contact face is actually touching?',
    body: 'Think of bluing ink or lipstick on a mating flange: 100% means the whole contact face is touching, while 30% means only part of it—like one edge or corner—is carrying contact. It tells you how much area is touching, not how hard it is pressed or whether it will break.',
    whenExpected: 'Curved surfaces, line contacts, a stop where only one edge bears load, or thin-walled press-fit sleeves (where stiff corners carry the clamp while the flat wall bows slightly outward) often show partial engagement.',
    howToCheck: 'Turn on deformation preview to see whether the joint is tipping or lifting off. If two flat faces were meant to sit flush, turn on the calculation mesh overlay—if only a few large triangles span the face, refine the contact faces and re-run to see if engagement climbs.',
    technical:
      'Engagement = contact_area_mm2 / undeformed_secondary_area_mm2. Deformation, curved contact, and coarse surface meshes can make the ratio differ from a simple CAD footprint.',
    seeAlso: ['patch-average-pressure', 'low-patch-engagement', 'contact-mesh-mismatch'],
  },
  {
    id: 'patch-average-pressure',
    term: 'Patch-average pressure',
    unit: 'MPa',
    tags: ['fem', 'results'],
    question: 'Is this the highest pressure anywhere on the joint?',
    body: 'No. It spreads the clamping force evenly over the area that is actually touching—like spreading a 10 kg weight across a 1 cm × 1 cm pad (1 MPa) instead of balancing it on one sharp corner. Real pressure can be much higher at a sharp edge, and the saved result does not include that local peak.',
    whenExpected: 'Moderate average pressures (a few MPa in printed plastics, higher in metals) are normal on loaded bearing pads, press-fit collars, and bolted flanges where clamping force is concentrated over a modest footprint.',
    howToCheck: 'Compare the average pressure against your material’s strength ballpark (for printed plastics, a few MPa is usually mild; tens of MPa is getting close to local crushing). If the number looks high or the contact sits near a sharp edge, inspect Material stress on that face to see where local stress concentrates.',
    technical:
      'CalculiX reports signed scalar normal force with + = tension. Compressive contact is negative, so patch-average pressure = −integrated_normal_force_n / contact_area_mm2. On curved patches this scalar is projected onto the patch mean normal; it is not a complete local pressure field. The saved normal-force vector is reported separately.',
    seeAlso: ['patch-engagement', 'contact-resultants', 'material-stress'],
  },
  {
    id: 'patch-friction-utilization',
    term: 'Friction demand',
    unit: '%',
    tags: ['fem', 'results'],
    question: 'How hard is this joint leaning on friction?',
    body: 'Think of this as how much of your friction budget is being used up. At 0%, the load isn’t trying to slide the joint at all. At 100%, the sideways push has reached the most grip a flat face can hold under your friction setting—for example, 100 N of clamp at a friction setting of 0.3 holds 30 N sideways, so 30 N is 100%. Above 100% means the sideways push asks for more grip than that flat-face limit. It is computed from whole-patch totals, not a measurement of actual slip distance.',
    whenExpected: 'Joints already backed up by a bolt, pin, or shoulder—or curved faces like a pin in a hole, where opposing clamping pushes around the curve partially cancel in the single patch total and inflate the percentage—can read high without slipping.',
    howToCheck: 'Check whether friction is the only thing keeping these parts aligned. If it is, verify that your friction setting is realistic for your surface finish, inspect the mesh on the contact faces, or add a physical stop rather than relying on friction alone.',
    technical:
      'Friction demand = integrated_shear_force_n / (μ × |integrated_normal_force_n|). It is computed only for frictional pairs with normal force above a small model-load-relative noise floor. No contact slip distance or direction is saved.',
    seeAlso: ['contact-friction', 'contact-resultants', 'high-friction-utilization'],
  },
  {
    id: 'preload-retention',
    term: 'Preload retention',
    unit: '%',
    tags: ['fem', 'results'],
    question: 'Did the working load loosen the press fit?',
    body: 'For parts pressed together during assembly, such as a press-fit pin or tight collar, this compares the clamping force under the working load to the initial clamping force. Below 100% means the working load relaxed the squeeze (0% means it lost its clamp completely); above 100% means the load wedged it even tighter. Joints with no starting press-fit clamp are left out.',
    whenExpected: 'Values near 100% (or slightly above 100% on the compression side of a bent joint) are normal when the press fit easily carries the working load. A modest drop (say 80–95%) is also common on the tension side of a lightly loaded fit that stays well seated.',
    howToCheck: 'Read retention alongside the remaining clamping force and patch engagement. A modest drop that still leaves solid clamping and full engagement is very different from dropping near zero or opening on one side.',
    technical:
      'Retention = working integrated_normal_force_n / Step 1 integrated_normal_force_n for compressive preload pairs above the normal-force noise floor. Both signed forces are normally negative, giving a positive retention ratio.',
    seeAlso: ['contact-fit', 'preload-loss-cue', 'contact-resultants'],
  },
  {
    id: 'net-transferred-force',
    term: 'Net transferred force',
    unit: 'N',
    tags: ['fem', 'results'],
    question: 'Why can a joint clamp tightly yet show very little net force transfer?',
    body: 'This is the overall force one part passes to another after pushes in opposite directions cancel out. Picture a press-fit pin in a round hole: the pin pushes outward equally all around, so left cancels right and top cancels bottom—huge local clamping, near-zero net push sideways. It shows the net load crossing the joint, not how tightly the faces are pressed together.',
    technical:
      'Contact groups sum normal and shear force vectors. Distinct bonded body-pair force estimates are included once. Approximate bonded resultants are identified separately from contact output.',
    seeAlso: ['bonded-connection'],
    contrasts: ['total-clamping-force'],
  },
  {
    id: 'total-clamping-force',
    term: 'Total clamping force',
    unit: 'N',
    tags: ['fem', 'results'],
    question: 'Why can the total clamping force be much higher than the net force across a joint?',
    body: 'This adds up how hard all the contact patches in a group are pressed together—like adding up the squeeze on every jaw of a chuck or every side of a press-fit pin, without letting opposite sides cancel each other out. Use it to see how tightly a press fit or clamped joint is squeezing overall, separately from the net force transferred across the joint.',
    technical:
      'Total clamping = Σ max(0, −integrated_normal_force_n) over contact pairs, counting compression only. On curved patches the scalar uses CalculiX’s mean-normal projection, so this is reported scalar clamping rather than a complete radial-force measurement. It is unavailable when any included scalar normal force is missing; vector magnitudes are not substituted.',
    seeAlso: ['contact-resultants'],
  },
  {
    id: 'contact-resultants',
    term: 'Contact resultants',
    tags: ['fem', 'results'],
    question: 'What does the app actually measure at a touching joint?',
    body: 'Resultants are the summary totals saved for each contact pair: how hard the faces press together, how much sideways shear they carry, how much area is touching, and your fit and friction settings. Think of them as whole-joint totals and averages—not a local pressure map, a slip measurement, a force history, or a twisting moment on each pair.',
    technical:
      'CalculiX scalar normal force uses + = tension and is negative in compression. On curved patches it is projected onto the patch mean normal; an unexpected positive value above numerical noise is surfaced as a diagnostic. Scalar and vector output are parsed from the same contact statistics block. Bonded force and moment estimates come from secondary-side element stresses and are approximate.',
    seeAlso: ['patch-average-pressure', 'patch-friction-utilization'],
  },
  {
    id: 'assessing-flagged-cues',
    term: 'Assessing flagged connection cues',
    tags: ['fem', 'results', 'connection-cues'],
    question: 'Why are my connections flagged?',
    body: [
      'The Flagged count shows how many connection pairs have something worth a quick look—open contact, low engagement, friction demand over 100%, or lost preload—plus any saved warnings about parts that could move while contact is open. A pair with several cues is counted once. On preloaded press-fit joints, low engagement only flags pairs whose touching area actually shrank under the working load, so steady press-fit sleeves don’t drown out joints that shifted.',
      'The Flagged list also shows the three pairs with the highest average pressure and the three with the strongest clamping so you can inspect the extremes; those do not add to the count unless they also carry a cue. On large assemblies, open Connection diagnostics to filter cues by type and locate them in 3D. Use the list to choose what to inspect first—it is not a pass/fail verdict.',
    ],
    technical:
      'Attention cues are open/zero-area contact, patch engagement below 50% (for preloaded press fits, only when working contact area also shrinks below 75% of Step-1 area), friction demand above 100%, and preload retention below 90%. Saved warnings containing “while contact is open” are counted separately. The count is pairs plus warnings, not the number of individual cue labels.',
    seeAlsoTags: ['connection-cues'],
  },
  {
    id: 'open-contact-pair',
    term: 'Open or zero-area contact pair',
    tags: ['fem', 'results', 'connection-cues'],
    question: 'Why is this contact pair flagged as open?',
    body: 'The solver found no touching area between these faces—they either stayed apart or pulled apart under load.',
    whenExpected: 'A clearance gap, a safety stop that the current load never reached, or the unloaded side of a pin or bore will naturally stay open.',
    howToCheck: 'If these faces are supposed to carry load, inspect the deformed shape to see whether the parts moved away from each other or simply failed to close the initial gap. Check your CAD clearance and contact fit in Setup, and refine the contact faces if the touching strip is narrower than the mesh elements.',
    technical:
      'Open means reported contact_area_mm2 is at or below 1e-6 mm². A missing area value is unavailable, not open. Zero area on one pair does not mean the rest of the assembly is disconnected.',
    seeAlso: ['patch-engagement', 'mesh-connectivity', 'assessing-flagged-cues'],
  },
  {
    id: 'low-patch-engagement',
    term: 'Low patch engagement cue',
    tags: ['fem', 'results', 'connection-cues'],
    question: 'Why is only part of this joint touching?',
    body: 'These faces are touching, but over less than half of the intended contact face—like a bracket sitting on one corner instead of flat on its pad. On preloaded press fits, this cue only fires when your working load actually shrinks the touching area compared with the initial press-fit seating, rather than flagging every thin-walled sleeve that naturally seats on its stiff corners.',
    whenExpected: 'Curved surfaces, line contacts, a stop where only one edge bears load, or a press-fit joint where the working load tips the rail onto a narrower bearing edge while still keeping plenty of clamp.',
    howToCheck: 'Turn on deformation preview to see whether the joint is tipping or peeling open more than your design allows. If two flat faces were meant to sit flush, turn on the calculation mesh overlay—if only a few large triangles span the face, refine the contact faces and re-run to see if engagement climbs.',
    technical:
      'This cue uses patch engagement below 50%. On preloaded press-fit pairs with measurable Step-1 contact, it is raised only if the working load also shrinks contact area below 75% of Step-1 area (so naturally narrow press-fit sleeves that stay seated do not flood the Flagged list). It is an inspection threshold, not a physical acceptance limit. The separate overlay calls a patch fully engaged at 99% or more to avoid labeling tiny numerical deficits as partial.',
    seeAlso: ['patch-engagement', 'open-contact-pair', 'assessing-flagged-cues'],
  },
  {
    id: 'high-friction-utilization',
    term: 'Friction demand over 100%',
    tags: ['fem', 'results', 'connection-cues'],
    question: 'Does friction demand over 100% mean this joint is about to slide?',
    body: 'Not necessarily. Above 100%, the sideways force across this face asks for more grip than a flat face can provide under your friction setting; it does not mean the joint has extra friction. The cue flags that excess demand, but it does not measure actual slip distance.',
    whenExpected: 'Another feature (a bolt, pin, or shoulder) already blocks sliding—or the contact face wraps around a curve (like a pin in a hole), where opposing clamping pushes around the curve partially cancel in the single patch total and inflate the percentage even when local grip is fine.',
    howToCheck: 'Ask whether friction is the only thing keeping these parts aligned. If it is, check whether your friction setting is realistic for your surface finish, inspect the mesh on the contact patch, and consider adding a physical stop or more clamp rather than trusting friction alone.',
    technical:
      'The cue is raised only when integrated_shear_force_n / (μ × |integrated_normal_force_n|) exceeds 1 for a frictional pair above the normal-force noise floor. It is computed from saved whole-patch contact resultants.',
    seeAlso: ['patch-friction-utilization', 'contact-friction', 'assessing-flagged-cues'],
  },
  {
    id: 'preload-loss-cue',
    term: 'Large preload-loss cue',
    tags: ['fem', 'results', 'connection-cues'],
    question: 'Why did this joint lose its squeeze?',
    body: 'These parts pressed together when the press fit first seated, and your working load reduced that clamping force by more than 10%.',
    whenExpected: 'A press fit with generous starting clamp can lose 10–20% under load and still stay tightly seated with full engagement.',
    howToCheck: 'Check how much clamping force remains and whether patch engagement also fell. Staying tightly clamped with full contact is very different from dropping near zero or opening on one side, which means the working load is prying the fit loose.',
    technical:
      'Retention below 90% is an inspection cue, not a universal fit limit. Pairs without measurable compressive Step-1 preload are excluded. Retention above 100% means clamping grew and is not a preload-loss cue.',
    seeAlso: ['preload-retention', 'contact-fit', 'assessing-flagged-cues'],
  },
  {
    id: 'contact-restraint-warning',
    term: 'Saved contact-restraint warning',
    tags: ['fem', 'results', 'connection-cues'],
    question: 'Does this warning mean contact actually opened?',
    body: 'No. It is a pre-solve warning that some parts could float or spin if contact stays open. The finished result’s open and engaged pair counts show what actually happened.',
    whenExpected: 'If the solve converged cleanly, equilibrium balanced, and the named part’s contact pairs actually engaged under load, the warning was just a pre-solve heads-up.',
    howToCheck: 'Read the full warning to see which part it names, then check whether that part’s contact pairs ended up open or whether it shows huge, unrealistic movement in the deformed view. If so, add a support, tighten the fit, or bond the joint.',
    technical:
      'These warnings are saved from the structural-restraint review and identified by the phrase “while contact is open.” They count separately from flagged pairs and are preserved from the original run record rather than synthesized from solved contact forces.',
    seeAlso: ['open-contact-pair', 'assessing-flagged-cues'],
  },
  {
    id: 'connection-extremes',
    term: 'Highest pressure and clamping pairs',
    tags: ['fem', 'results', 'connection-cues'],
    question: 'Why are pairs with the highest average pressure or clamping force shown even when they are not flagged?',
    body: 'The Flagged list also surfaces the three pairs with the highest average pressure and the three with the strongest clamping so you can inspect the heaviest-loaded joints. Being the highest does not by itself mean something is wrong, and it does not increase the Flagged count unless that pair also carries a cue.',
    whenExpected: 'Every assembly with contact pairs has a top-three pressure and clamping set — seeing your main load-bearing brackets, stops, or tight press-fit faces here is completely expected.',
    howToCheck: 'Check that your highest pressure and clamping sit on the joints you actually expect to carry load, and inspect Material stress near those faces if the average pressure is high for your material.',
    technical:
      'Patch-average pressure is not a true local peak. Total clamping force is distinct from net transferred force; large opposing contact forces can clamp hard while their net resultant is small.',
    seeAlso: ['patch-average-pressure', 'total-clamping-force', 'net-transferred-force', 'assessing-flagged-cues'],
  },
  // --- Structural setup -------------------------------------------------
  {
    id: 'step-file',
    term: 'STEP file',
    tags: ['fem', 'setup'],
    question: 'What kind of file do I import?',
    body: 'STEP is the common exchange format almost every CAD program can export. Import the part as you intend to use it — for an assembly you want to treat as one solid, fuse or export it as a single body first.',
    technical:
      'STEP (ISO 10303) is a boundary-representation CAD exchange format. On import the geometry is converted to millimeters and meshed as one connected solid; multiple disconnected bodies are not automatically joined.',
  },
  {
    id: 'dimensions-check',
    term: 'Dimensions check',
    tags: ['fem', 'units', 'setup'],
    question: 'Why does it show me the size after import?',
    body: 'So you can catch a units mistake before simulating anything. If your 100 mm bracket shows up as 1000 mm, the CAD file used different units — re-export or check the source before going further.',
    technical:
      'Imported STEP units are converted to millimeters and the bounding box is displayed for confirmation. All structural inputs and results use N/mm/MPa.',
  },
  {
    id: 'material-preset',
    term: 'Material preset',
    tags: ['fem', 'materials', 'setup'],
    question: 'Which material preset should I start with?',
    body: 'Pick the preset closest to the material you are using. Presets carry published or clearly labeled assumed values, and you can edit any of them—the source and your changes are recorded with the run.',
    technical:
      'Each preset supplies an isotropic elastic modulus, Poisson ratio, density, and an optional strength reference, with source and specimen conditions retained in reference_data. Assumed values are identified as assumed.',
    seeAlso: ['part-groups', 'stiffness', 'yield-reference'],
  },
  {
    id: 'stiffness',
    seeAlso: ['mpa', 'layer-aware-material'],
    term: 'Stiffness',
    tags: ['fem', 'materials'],
    question: 'How much will this material flex for a given load?',
    body: 'For the same part and load, a stiffer material bends less. PETG is often more flexible than PLA, and carbon-fiber-filled grades are often stiffer still, but compare the values for the grades you use. Stiffness is the first property to check when exploring how a material change affects bending.',
    technical:
      "Young's modulus E, in MPa: the slope of the elastic stress–strain law. Standard studies are linear elastic and isotropic, so E and the Poisson ratio fully define the material response. Layer-aware studies instead use direction-dependent (transversely isotropic) stiffness, with separate in-plane and through-layer values.",
  },
  {
    id: 'yield-reference',
    term: 'Stress reference',
    tags: ['fem', 'materials', 'setup'],
    question: 'What stress level should I compare against?',
    body: 'An optional stress comparison threshold used to express results as a percentage, such as "the peak reached 40% of this reference." When entering a value manually, use the stress where you draw the line: an ultimate strength for "percent of breaking," a yield strength for "percent of permanent bending," or a deliberately lower number for built-in margin. It is a stress, not a load, so how many kilograms produce it depends on your part’s shape. It is a comparison stick you choose, not a material model or a prediction of when your printed part will fail.',
    seeAlso: ['datasheet-choice', 'plasticity'],
    technical:
      'The reference margin / utilization field divides von Mises stress by this threshold whenever a stress reference is supplied (for both elastic and elastoplastic runs). It is a post-processing comparison benchmark, separate from the hardening curve used when Response is set to Yielding.',
  },
  {
    id: 'support-types',
    term: 'Supports & constraints',
    tags: ['fem', 'setup'],
    question: 'Which approximation matches what I want to investigate?',
    body: [
      'When you test a part in isolation, supports and constraints approximate the walls, bolts, tables, rails, or hands that exist in real life but aren’t in your CAD model.',
      'Consider a printed hook held to a wall with one screw: if you want to know whether the hook arm bends, a Fixed face on the mounting pad is fast and reasonable. If you want to know whether the hook twists around the screw, fixing the pad hides that rotation, so use a Pinned hole or Screw mount instead. If you care whether tightening crushes the plastic or whether the pad lifts off, use a Screw mount.',
      'Supports hold your part in place; Constraints guide or limit movement (like a rail, slot, or stop) without holding a free part on their own. You can combine them freely on separate faces.',
    ],
    items: [
      { label: 'Fixed face (Support)', text: 'locks a face completely still. Fastest baseline when movement at the mount isn’t your question.' },
      { label: 'Pinned hole (Support)', text: 'holds a round hole center in place while letting your part pivot around a pin or bolt. Ignores tightening.' },
      { label: 'Screw mount (Support)', text: 'clamps your part against a flat backing surface with tightening force and friction. Use when slip, lift-off, or crush under the head matters (CalculiX).' },
      { label: 'Compliant support (Support)', text: 'cushions the hold with a springy feel, like a hand grip, foam pad, or rubber mount (CalculiX).' },
      { label: 'Sliding plane (Constraint)', text: 'keeps a flat face locked to its plane in both directions while letting it slide and turn along the plane (CalculiX).' },
      { label: 'Rigid stop (Constraint)', text: 'stationary one-way barrier. Your part moves freely until it hits the stop, and can pull away freely (CalculiX).' },
      { label: 'Point restraint (Constraint)', text: 'pins one spot along chosen X, Y, or Z axes to stop remaining drift or approximate a narrow contact (CalculiX).' },
    ],
    seeAlso: [
      'fixed-face',
      'pinned-hole',
      'screw-mount',
      'elastic-support',
      'sliding-plane',
      'rigid-stop',
      'point-restraint',
      'open-contact-restraint',
      'rigid-body-restraint',
    ],
  },
  {
    id: 'fixed-face',
    term: 'Fixed face',
    tags: ['fem', 'setup'],
    question: 'When is locking a face completely still a good approximation?',
    body: [
      'Holds every point on the selected face completely motionless, with no sliding, lifting, tilting, or stretching along that face. Use it when your part is solidly mounted, glued, or firmly clamped and you want to investigate how the rest of the part flexes or carries stress.',
      'You are assuming the real mount is much stiffer than your part and never slips or peels away. If the edges of the fixed face show sharp local stress peaks, or if pivoting, prying lift-off, or tightening crush at the mount is what you’re investigating, step up to a Pinned hole or Screw mount.',
    ],
    technical:
      'All mesh nodes on the selected CAD faces receive zero-displacement constraints in X, Y, and Z. Because the face cannot contract laterally (Poisson effect) or rotate, sharp artificial stress peaks often appear right along the perimeter of a fixed face; evaluate stresses away from that boundary or refine the support model if mount stress matters.',
    seeAlso: ['screw-mount', 'pinned-hole', 'sliding-plane'],
  },
  {
    id: 'screw-mount',
    term: 'Screw mount',
    tags: ['fem', 'setup', 'contact'],
    question: 'When should I model screws clamping my part against a surface?',
    body: [
      'Use a Screw mount when your part is screwed or bolted against a flat surface (a wall, table, chassis plate, ceiling, or angled flange) and you want to investigate tightening stress under the screw head, friction resistance to sliding or twisting, or prying lift-off.',
      'The backing surface can separate freely where the load tries to pry your part away, resists sliding with friction wherever it stays pressed down, and catches sideways shear against the screw shank if friction slips. You can add multiple screws sharing the same backing surface with independent hardware sizes and clamp forces, and combine a Screw mount with Rigid stops or other constraints on separate faces.',
      'You are assuming the backing structure itself is rigid and flat, and that the screw shank stays anchored perpendicular to it. If the mount stays tight and you only care about bending far away from the screws, a Fixed face solves much faster.',
    ],
    items: [
      { label: 'Backing surface', text: 'the flat face of your part that presses against the mounting surface.' },
      { label: 'Screw hole', text: 'the cylindrical bore each screw shank passes through.' },
      { label: 'Head seat', text: 'the flat pad or conical countersink where each screw head bears down.' },
      { label: 'Clamp force & surface friction', text: 'the axial tightening force on each screw (N) and friction (μ) against the backing surface.' },
    ],
    technical:
      'CalculiX runs a two-stage static solve. Step 1 (screw_preload) applies each screw’s axial force to a rigid generated head bearing against the CAD seat while the backing surface contacts a rigid planar fixture with Coulomb friction (τ ≤ μ · p_n). Step 2 (working) locks each rigid head at its seated axial position before applying working loads, so working head forces are contact reactions. The backing plane, head, and shank are rigid; head and shank contact are frictionless. When preloaded threaded assembly fasteners (Connection fasteners) are also present, they tighten together with the screw mount in the same Step 1; sequential tightening is not currently supported.',
    seeAlso: ['surface-friction', 'fixed-face', 'pinned-hole', 'rigid-stop'],
  },
  {
    id: 'surface-friction',
    term: 'Surface friction',
    tags: ['fem', 'setup'],
    question: 'What friction value should I use between my part and its mounting surface?',
    body: [
      'Enter the friction coefficient (μ) for the two surfaces that actually touch, whether your print rests against painted drywall, bare wood, anodized aluminum, steel, or a rubber pad. Setting 0 makes the backing surface completely frictionless, forcing the screw shanks (or any stops) to carry all sideways load.',
      'If you haven’t measured your surfaces, try 0.4 as a starting trial and compare 0.2 versus 0.6 to see how sensitive your design is to grip. At 50 N of clamp force, μ = 0.2, 0.4, and 0.6 provide up to 10 N, 20 N, and 30 N of straight sliding resistance; resistance to twisting also depends on how wide the pressed footprint is.',
      'Quick home test: place a sample of your print on the same surface finish and slowly tilt until it starts to slide. The tangent of that tilt angle is your estimate (about 22° gives μ ≈ 0.4).',
    ],
    technical:
      'At breakaway on an incline, μ_s ≈ tan θ. CalculiX applies a single isotropic Coulomb friction coefficient across the backing contact patch, limiting local shear traction to μ times local compressive pressure. Higher clamp pressures, surface wear, print-line orientation, and coatings can shift real-world friction.',
    seeAlso: ['screw-mount', 'contact-friction', 'patch-friction-utilization'],
  },
  {
    id: 'pinned-hole',
    term: 'Pinned hole',
    tags: ['fem', 'setup'],
    question: 'When should I hold a hole with a pin or bolt instead of fixing it?',
    body: [
      'Holds a cylindrical hole’s center in place in all three directions while letting your part pivot freely around that center. Use it when a dowel pin, clevis pin, or bolt holds your part through a hole and you want to see how loads transfer or whether the part tries to rotate, without modeling screw tightening or friction.',
      'What can still move: one pinned hole stops sliding in every direction, but leaves your part free to spin around that hole in all directions. Two pinned holes stop rotation except hinging around the line joining their centers. Pair pinned holes with another hole off that line, a Sliding plane, a Fixed face, or a Point restraint to stop remaining rotation.',
      'You are assuming the pin or bolt is rigid and snug enough that the hole keeps its circular shape; local bore crushing, clearance slop, and screw preload are not modeled here. Use a Screw mount if tightening force or clamping friction matters.',
    ],
    technical:
      'Each connected cylindrical bore patch is tied to a reference node via CalculiX *RIGID BODY whose three translations are fixed while rotations remain free. The surrounding solid deforms normally; local bore ovalization, fastener clearance, friction, and preload are not modeled. Supports small- and large-deformation CalculiX runs.',
    seeAlso: ['screw-mount', 'sliding-plane', 'rigid-body-restraint'],
  },
  {
    id: 'sliding-plane',
    term: 'Sliding plane',
    tags: ['fem', 'setup'],
    question: 'When should I keep a flat face on its plane while letting it slide?',
    body: [
      'Keeps a flat face locked to its plane, neither pushing through it nor lifting off it, while letting the face slide and turn freely anywhere along that plane. Use it for a part guided inside a flat channel or track, a flat mounting face that can slide along a surface without lifting, or a symmetry cut plane.',
      'What can still move: a single sliding plane only stops motion perpendicular to that face; your part can still slide sideways along the plane and spin around the face normal until another support (such as a Pinned hole, Fixed face, or Point restraint) stops that drift.',
      'Important assumption: a Sliding plane works in both directions, acting as if the face cannot peel away from the plane. If your part should be free to lift off or starts with a clearance gap before hitting a stop, use a Rigid stop instead.',
    ],
    technical:
      'Enforces zero displacement along the planar CAD face’s unit normal (u · n = 0) via nodal *EQUATION constraints while leaving both in-plane tangential directions free. Bilateral constraint: resists both penetration and separation, with zero friction.',
    contrasts: ['rigid-stop'],
    seeAlso: ['fixed-face', 'pinned-hole', 'rigid-body-restraint'],
  },
  {
    id: 'rigid-stop',
    term: 'Rigid stop',
    tags: ['fem', 'setup', 'solver'],
    question: 'How do I model a nearby rail, floor, or housing lip that my part might hit?',
    body: [
      'A Rigid stop places a stationary, frictionless one-way barrier in space, like a guide rail next to an L-bracket, a cabinet wall behind a flexible clip, or a tabletop a part can lift off from. Pick the faces on your part (flat or curved) that might reach the stop, align it to a face or position, and set any starting clearance gap.',
      'Your part moves completely freely on the free side until a selected face touches the stop. When it hits, the stop pushes back in compression, lets the face slide without friction, and lets it separate cleanly if pulled away. If there is an initial gap, or if the load pushes the other way, the stop may never engage at all.',
      'Because a Rigid stop only blocks one direction (and may stay open), it cannot hold a free part in place on its own. Always pair Rigid stops with a support such as a Fixed face, Screw mount, or Pinned hole.',
    ],
    technical:
      'CalculiX only (small- or large-deformation static runs, including plasticity and assemblies). Emits a stationary rigid C3D8 master plane at stop_point_mm = origin_mm − clearance_mm · n̂ (with n̂ pointing into the free side) paired to the selected C3D10 slave faces using finite-sliding *CONTACT PAIR, TYPE=SURFACE TO SURFACE with linear penalty stiffness k_n = 50 E / h and zero friction. Reports engagement status, contact area, reaction force, center of pressure, peak pressure, tangential slip, and penalty overclosure.',
    contrasts: ['sliding-plane'],
    seeAlso: ['screw-mount', 'fixed-face', 'contact-resultants', 'rigid-body-restraint'],
  },
  {
    id: 'elastic-support',
    term: 'Compliant support',
    tags: ['fem', 'setup'],
    question: 'What if my part is held by something soft that gives under load?',
    body: [
      'A Compliant support cushions the selected faces with distributed springs instead of locking them motionless, which is useful when your part is held by a hand, foam pad, rubber foot, or flexible mount. Pick the faces matching the real contact area (use Face Workshop to split a large face if only part of it is gripped).',
      'Starting from your part’s initial position, the springs push back proportionally to movement both perpendicular to the face and sideways along it. You can compare two grip stiffnesses (for example, Tender vs. Hard) to see how sensitive your part’s bending and stress are to a firmer or softer hold.',
      'You are assuming the soft hold stays attached in both push and pull. It does not model lifting off, clamping squeeze, friction slip, or a separate deformable solid.',
    ],
    technical:
      'CalculiX small-deformation path using distributed linear *SPRING (SPRING1) elements with local *ORIENTATION cards and lumped area weights (A_sub / 3 per linear subtriangle corner), so refining the mesh redistributes stiffness rather than multiplying it. Normal stiffness k_n and isotropic tangential stiffness k_t are entered in N/mm³ (MPa/mm). Bilateral linear elastic foundation only: no unilateral lift-off, squeeze preload, Coulomb friction, force cap, slip, or damping. Saved records retain actual stiffness values alongside optional preset_id origin.',
    seeAlso: ['human-grip', 'support-stiffness', 'rigid-body-restraint', 'boundary-idealization'],
    contrasts: ['fixed-face'],
  },
  {
    id: 'human-grip',
    term: 'Human Grip presets',
    tags: ['fem', 'setup'],
    question: 'Where should I start if a hand is holding my part?',
    body: [
      'Two starting presets set normal and tangential support stiffness for hand-held parts: Human Grip (Tender), a light, compliant finger or palm hold (normal 0.02 N/mm³, tangential 0.006 N/mm³); and Human Grip (Hard), a firm, white-knuckle grip under heavy load (normal 0.08 N/mm³, tangential 0.024 N/mm³).',
      'For a part like a bag handle where the load pulls on the attachment regions and your hand holds the grip region, start with either preset, or compare otherwise identical runs using Human Grip (Hard) versus Human Grip (Tender). Hard is four times as stiff in both directions, letting you see how sensitive your part’s bending and stress are to a firmer or looser hold without claiming either preset bounds every possible grip. You can edit either stiffness value directly; saved runs keep both your actual numbers and the preset they started from.',
    ],
    technical:
      'Human Grip (Tender) (normal_stiffness_n_mm3 = 0.02, tangential_stiffness_n_mm3 = 0.006) and Human Grip (Hard) (normal_stiffness_n_mm3 = 0.08, tangential_stiffness_n_mm3 = 0.024) are user-selected starting defaults for comparative structural experiments, informed by the scale and variability of hand soft-tissue behavior rather than population percentiles, calibrated grip-force levels, or guaranteed bounds. Spartacus et al. (2021, DOI 10.1371/journal.pone.0261008) measured in vivo hand soft-tissue compression with a 3 mm flat indenter (7.07 mm²); Table 1 combined participant means at neutral wrist / 0.2 Hz are 0.26 N/mm (small deformation) and 0.54 N/mm (large deformation), which divide by probe area to roughly 0.037 and 0.076 N/mm³, an approximate conversion of local indentation stiffness, not measured whole-grip properties or direct validation of either preset. Dzidek et al. (2017, DOI 10.1098/rsif.2016.0935) documents nonlinear, load-dependent finger-pad compression (initial gross moduli around 30–36 kPa). Delhaye et al. (2016, DOI 10.1098/rsif.2015.0874) characterizes fingertip skin shear deformation and slip progression, and Pataky, Latash, and Zatsiorsky (2005, DOI 10.1016/j.jbiomech.2004.07.004) shows incremental tangential stiffness depends on normal force and joint restraint; both presets use an explicitly assumed tangential-to-normal ratio of 0.3 as a starting convention, not a universal measured law. Editing a value keeps your entered numbers alongside preset_id; preset origin does not make the values measured tissue constants.',
    seeAlso: ['elastic-support', 'support-stiffness'],
  },
  {
    id: 'support-stiffness',
    term: 'Support stiffness',
    unit: 'N/mm³',
    tags: ['fem', 'units', 'setup'],
    question: 'Why are there two stiffness numbers here, and how firm do they actually feel?',
    body: [
      'Support stiffness sets how strongly a compliant support pushes back per millimeter of movement for every square millimeter of selected area. Push/pull (normal) stiffness resists moving into or away from the face; sideways (tangential) stiffness resists sliding along the face.',
      'For uniform movement of a flat patch, total spring rate (N/mm) equals the entered stiffness (N/mm³) times the selected area (mm²). For example, over a 100 mm² patch, 0.02 N/mm³ (Human Grip · Tender) gives 2 N of reaction at 1 mm of movement, while 0.08 N/mm³ (Human Grip · Hard) gives 8 N. Refining the mesh spreads the same total stiffness across more nodes instead of making the hold stiffer.',
    ],
    technical:
      'Distributed bilateral foundation stiffness per unit surface area: normal_stiffness_n_mm3 (k_n) and tangential_stiffness_n_mm3 (k_t) in N/mm³ (= N/mm/mm² = MPa/mm). For rigid normal translation δ_n of a flat region of area A, total reaction is F_n = k_n · A · δ_n independent of mesh density. Area-weighted assembly over four linear subtriangles per quadratic boundary face preserves total stiffness under mesh refinement. Setting either k_n or k_t to 0 removes elastic restraint in that direction; the pre-solve restraint screen counts only directions with positive stiffness.',
    seeAlso: ['elastic-support', 'human-grip', 'rigid-body-restraint'],
    contrasts: ['stiffness'],
  },
  {
    id: 'rigid-body-restraint',
    term: 'Free motion check',
    tags: ['fem', 'setup', 'solver'],
    question: 'Why does Setup say my part can still slide or tip before it even runs?',
    body: [
      'A static calculation expects your part to stay anchored while it flexes. Before meshing, Setup checks whether your part can still drift in any direction (X, Y, Z) or rotate about any axis without engaging a support. If any free motion remains, you’ll see which directions are still unstopped.',
      'Common situations: a single Sliding plane still lets your part slide and spin along that plane; one Pinned hole holds the hole center in place while letting the part spin in any direction; two Pinned holes still allow hinging around the line between them; and Rigid stops alone cannot hold a free part because they only push back one way and may start with a gap.',
    ],
    whenExpected:
      'When your supports stop all six rigid-body motions, the check reports “Held against free drift and tipping.” That confirms your part won’t fly off into space, though it does not judge whether your chosen approximation matches real-world behavior. For a Screw mount, tightening and backing friction are checked during the solve itself.',
    howToCheck:
      'Picture holding your part with only your current supports active and look at the free motion named in the status bar. Add the real-world feature that stops it: a second Pinned hole off the pivot line, a Sliding plane or Fixed face on another surface, positive sideways stiffness on a Compliant support, or a Point restraint on a flat face to stop a small remaining drift.',
    technical:
      'Preflight screens six rigid-body modes per mechanically linked component using rows [d, ((p − c) / span) × d] in the aligned study frame (orthonormal Gram-Schmidt in the browser, SVD on the server). Fixed faces and Screw mount backing surfaces provide full 6-mode screening; Sliding planes contribute surface normals; Compliant supports contribute normals where k_n > 0 and tangents where k_t > 0; Pinned holes contribute three translations per connected bore center; Point restraints contribute their locked study axes. Rigid stops are intentionally excluded because one-way barriers may remain open.',
    seeAlso: ['support-types', 'pinned-hole', 'sliding-plane', 'rigid-stop', 'equilibrium-checks'],
  },
  {
    id: 'point-restraint',
    term: 'Point restraint',
    tags: ['fem', 'setup'],
    question: 'When should I pin a single point instead of a whole face?',
    body: [
      'A Point restraint locks one spot on a flat face along the axes you pick (X, Y, or Z). Use it sparingly to stop a remaining slide or twist when your main supports leave one direction slightly loose, or to approximate an unconventional narrow contact where full-face supports don’t fit.',
      'What to watch out for: because all the reaction force concentrates at a single mesh node, stress right at the pinned spot is an artificial numerical spike. Read stresses away from the point restraint, and use a face support wherever load spreads across a real pad or bore.',
    ],
    technical:
      'Applies single-node Dirichlet zero-displacement constraints along selected study axes (X, Y, and/or Z) at the nearest surface mesh node to the picked point. Requires CalculiX with small deformation.',
    seeAlso: ['rigid-body-restraint', 'sliding-plane', 'fixed-face'],
  },
  {
    id: 'load-arrangement',
    term: 'Load arrangement',
    tags: ['fem', 'setup'],
    question: 'What do I know about how my part is loaded?',
    body: 'Start with what you can measure or set in the workshop.',
    items: [
      { label: 'Direct surface load', text: 'you know the weight, force, pressure or twist applied to a set of faces.' },
      { label: 'Shaft & arm loading', text: 'a load out on an arm reaches your part through a shaft. The arm length sets how much leverage it has.' },
      { label: 'Prescribed displacement', text: 'you know how far to move or turn a face and want to find the effort it takes.' },
      { label: 'Interference fit', text: 'you know the hole size or how tight the fit is and want to see how it squeezes your pin.' },
    ],
    technical:
      'Direct and shaft loads specify external forces or moments. Prescribed motion imposes a displacement or rotation and recovers the corresponding reaction. A virtual bore introduces unilateral contact with an initial gap or overlap. The last two arrangements require CalculiX.',
    seeAlso: ['load-region', 'shaft-arm-loading', 'prescribed-displacement', 'interference-fit'],
  },
  {
    id: 'prescribed-displacement',
    term: 'Prescribed displacement',
    tags: ['fem', 'setup', 'solver'],
    question: 'How much force does it take to bend my clip far enough to latch?',
    body: [
      'Pick the faces you move, choose how they move and enter the travel or angle. If the tip of your clip has to move down 2 mm, set that travel and CalculiX finds the force it takes. For a twist, it finds the torque.',
      'Think about what holds the other end. If the whole clip can move down with the tip, it has little reason to bend.',
    ],
    technical:
      'The prescribed value is a displacement boundary condition reached over the load step. Each item has a face set, motion direction or axis, and coupling. A local constraint fixes one component per node. Rigid coupling imposes one component of the rigid body motion. The conjugate force or moment is recovered at accepted increments.',
    seeAlso: ['motion-mode', 'motion-axis', 'motion-coupling', 'generalized-reaction', 'support-types'],
  },
  {
    id: 'motion-mode',
    term: 'Prescribed motion mode',
    tags: ['fem', 'setup'],
    question: 'Should every point move in the same direction?',
    body: 'Picture the end of a tube. You could slide it sideways, open it wider or twist it.',
    items: [
      { label: 'Linear direction', text: 'set travel along one direction shared by all selected faces.' },
      { label: 'Perpendicular to face', text: 'follow the surface at each point. On the inside wall of a tube, moving out of the material takes you toward the center.' },
      { label: 'Radial from axis', text: 'move away from or toward a centerline. Moving the whole inside wall 0.5 mm away opens the diameter by 1 mm.' },
      { label: 'Rotation about axis', text: 'turn through an angle in degrees. Points farther from the axis travel farther.' },
    ],
    technical:
      'For local travel the constraint is u · d = s. The unit direction d is constant for linear motion, the area-weighted outward nodal normal for face-normal motion, or the radial unit vector for radial motion. Local rotation imposes tangential travel rθ with θ in radians. These last three directions use the original geometry and require small deflection.',
    seeAlso: ['motion-axis', 'motion-coupling', 'large-deflection'],
  },
  {
    id: 'motion-axis',
    term: 'Motion direction and axis',
    tags: ['fem', 'setup'],
    question: 'How do I turn a part around the center of its hole?',
    body: [
      'Select a cylindrical face and choose “Use cylinder axis” to pick up its centerline. To set the line yourself, put the axis origin anywhere on it and give its direction. Two parallel lines can point the same way and still turn your part around different centers.',
      'Look from the positive end of the axis toward the origin. A positive angle turns counterclockwise. For straight travel, the vector points the way and Travel sets the distance.',
    ],
    technical:
      'The origin is a point in study coordinates (mm). The direction vector is normalized. For unit axis a through o, the radial vector at x is (x − o) − a[a · (x − o)]. Its length is the lever arm. The vector a × (x − o) points along the positive tangent.',
    seeAlso: ['motion-mode', 'motion-coupling'],
  },
  {
    id: 'motion-coupling',
    term: 'Motion coupling',
    tags: ['fem', 'setup'],
    question: 'Can the end of my part change shape while I pull it?',
    body: [
      'Local travel lets the end narrow as you stretch the part. Each point has to travel the distance you set along the pull, but it can still move sideways.',
      'Choose Move together if a stiff grip keeps the selected faces in shape. The faces move as one piece, even across a gap between them. That grip can change how much force it takes to pull.',
    ],
    technical:
      'Local travel constrains a single nodal component. Move together uses a CalculiX rigid body for linear or angular motion. One translation or rotation is prescribed in the transformed frame. The other five rigid body degrees of freedom have weak spring stabilization. Use rigid coupling for finite rotation with large deflection.',
    seeAlso: ['motion-mode', 'generalized-reaction', 'large-deflection'],
  },
  {
    id: 'motion-history',
    term: 'Motion history, stiffness and work',
    tags: ['fem', 'results'],
    question: 'Does each extra millimetre take the same extra push?',
    body: [
      'A steeper line means a larger change in effort for the same extra travel. Secant stiffness gives you one slope between the first and last saved points. A bend in the line can be a clue that another surface has come into contact.',
      'Work measures the energy you put in through this motion. A negative value means the part gave energy back through it. The estimate covers only the saved interval. If your first reading is already under load, the work to get there is missing.',
    ],
    technical:
      'Secant stiffness is ΔF/Δu or ΔM/Δθ. Work is the signed trapezoidal integral of generalized effort along the saved displacement history in step order. Angles are converted to radians. One N·mm equals one mJ. With multiple loads or motions this contribution alone does not give total strain energy.',
    seeAlso: ['generalized-reaction', 'stiffness'],
  },
  {
    id: 'generalized-reaction',
    term: 'Generalized reaction',
    tags: ['fem', 'setup', 'results'],
    question: 'How hard does my part push back as I move it?',
    body: [
      'Applied effort is the push or twist needed to reach the motion you set. The reaction is what your part gives back in the opposite direction.',
      'When you expand a ring, opposite sides push toward the center. Those pushes balance across the ring, yet you still have to work to open it. The reaction for radial travel counts the resistance all the way around.',
    ],
    technical:
      'Generalized effort is work per unit prescribed motion, in N for translation or N·mm for rotation in radians. Local contributions are projections of nodal forces along each constrained direction, weighted by radius for angular motion. Rigid coupling uses surface resultants corrected for applied nodal loads and deformed moment arms under large deflection.',
    seeAlso: ['prescribed-displacement', 'motion-coupling', 'motion-history', 'stiffness'],
  },
  {
    id: 'interference-fit',
    term: 'Interference fit',
    tags: ['fem', 'setup', 'solver'],
    question: 'How tightly will a hole squeeze my pin once it’s in place?',
    body: [
      'Detect pin finds the outside of your pin. Give the hole diameter or how much smaller it is than the pin, then choose how much of the pin sits inside. CalculiX shows where the hole presses and how much the pin compresses.',
      'The hole stays rigid. Friction lets you estimate how hard the seated pin is to slide or turn. The peak force as the tip first goes in is still unknown.',
    ],
    technical:
      'One virtual cylindrical bore per single-part study. CalculiX solves the seated state with frictionless normal contact. The insertion direction and friction coefficients enter the subsequent resistance estimates. A mating part that can expand requires a separate deformable body and assembly contact.',
    seeAlso: ['virtual-bore', 'signed-fit', 'bore-engagement', 'fit-friction', 'derived-friction-estimate'],
  },
  {
    id: 'virtual-bore',
    term: 'Virtual bore',
    tags: ['fem', 'setup', 'solver'],
    question: 'Where does the hole come from if I only drew the pin?',
    body: [
      'Setup builds a rigid sleeve around the pin using the detected centerline and the size you give it. Check the preview to see that the sleeve follows the right part of the pin, especially if it has ribs or shoulders.',
      'This works best when the housing is much stiffer than the pin. A thin printed housing can stretch open and leave you with a looser grip than the rigid sleeve predicts.',
    ],
    technical:
      'The stationary master surface is the inside of a 120-segment C3D8 sleeve circumscribed about the specified bore. Its facets are tangent to the nominal cylinder. The selected exterior pin facets carry unilateral surface-to-surface penalty contact. The sleeve can exert compression only.',
    seeAlso: ['signed-fit', 'bore-engagement', 'contact-fit'],
  },
  {
    id: 'signed-fit',
    term: 'Signed fit and mating bore diameter',
    tags: ['fem', 'setup'],
    question: 'Do I enter the difference across the pin or on each side?',
    body: [
      'For a 5.9 mm pin in a 5.8 mm hole, enter 5.8 mm under Mating bore Ø. You can describe the same fit with Signed fit. Choose diametral for the full difference (−0.10 mm) or radial for one side (−0.05 mm).',
      'A negative value means the pin is larger than the hole. Zero means the sizes match, called a line-to-line fit. A positive value leaves clearance.',
    ],
    technical:
      'Diametral fit is bore diameter minus detected pin outside diameter. The initial nominal radial gap is half that difference. Local gaps vary with the pin profile, so the specified interference alone does not determine the contact area or the achieved compression.',
    seeAlso: ['virtual-bore', 'bore-engagement', 'contact-fit'],
  },
  {
    id: 'bore-engagement',
    term: 'Bore engagement and insertion direction',
    tags: ['fem', 'setup'],
    question: 'Which part of my pin sits inside the hole?',
    body: [
      'Start and End mark the two ends of the sleeve, measured from the same reference point along the pin. From 5 mm to 20 mm gives 15 mm of engagement. Move Section to inspect a slice without changing the fit.',
      'Insertion direction picks which way you push the pin in. Reversing the arrow leaves the sleeve in place. The calculation starts with the pin seated.',
    ],
    technical:
      'The engagement interval uses axial projections onto the detected axis relative to its origin. Partial engagement selects surface facets by centroid within the interval. Actual contact can cover less than the selected span. Insertion direction sets the positive axial direction for resistance estimates.',
    seeAlso: ['virtual-bore', 'signed-fit', 'derived-friction-estimate'],
  },
  {
    id: 'fit-friction',
    term: 'Sliding and breakaway friction',
    tags: ['fem', 'setup'],
    question: 'Why might it take a harder push to get the pin moving than to keep it moving?',
    body: [
      'Breakaway describes the grip just before the pin starts to slip. Sliding describes the grip once it’s moving. A higher value means more resistance for the same squeeze.',
      'Choose a material pair as a starting estimate. Surface finish and lubrication can change the grip. Breakaway follows Sliding until you enter a separate value. Link to sliding makes them track together again.',
    ],
    technical:
      'The dimensionless static coefficient μₛ sets the Coulomb limit for incipient slip. The kinetic coefficient μ sets sliding resistance. Both apply to the solved normal force distribution in post-processing, so changing them alone leaves seated pressure and deformation unchanged.',
    seeAlso: ['derived-friction-estimate', 'interference-fit', 'contact-friction'],
  },
  {
    id: 'bore-pressure-profile',
    term: 'Contact along the pin',
    tags: ['fem', 'results'],
    question: 'Can the pin grip less tightly even when the pressure is higher?',
    body: [
      'Yes. A narrow rib can press hard on a tiny spot. A wider patch can carry more force at a lower pressure. Look at the area and force together when you select a band.',
      'Each bar averages the pressure where the pin touches the bore in that stretch of its length. Two separated ribs can contribute to the same bar. The chart cannot tell which side of the pin is carrying the load.',
    ],
    technical:
      'Each axial band reports summed normal force divided by active area. Surface samples are grouped by axial position and their area weights are scaled to the solver’s total contact area. Local averages depend on mesh resolution and pressure variation within a facet. The full bore mean uses radial force divided by π times bore diameter times engagement length.',
    seeAlso: ['bore-engagement', 'virtual-bore', 'derived-friction-estimate'],
  },
  {
    id: 'derived-friction-estimate',
    term: 'Derived friction estimate',
    tags: ['fem', 'setup', 'results'],
    question: 'Can I use the insertion estimate to size my press?',
    body: [
      'It tells you how much push it would take to slide the pin with the grip it has once seated. The same grip gives estimates for pulling it out or turning it.',
      'The tip catching on the rim or a rib shaving down on the way in can change the peak force. You’ll need more than the seated estimate to size a press for that peak.',
    ],
    technical:
      'For radial bore normals, axial resistance is Σ μFₙ and resisting torque is Σ μFₙr over the contact patches. Breakaway uses μₛ. The cylindrical master contributes zero axial wedging. A separate chamfer estimate uses pin facet normals. No progressive axial insertion or time-dependent relaxation is solved.',
    seeAlso: ['fit-friction', 'bore-engagement', 'interference-fit'],
  },
  {
    id: 'shaft-arm-loading',
    term: 'Shaft & arm loading',
    tags: ['fem', 'setup'],
    question: 'Does the load reach my part through a shaft or arms?',
    body: 'Choose the hole the shaft sits in and lay out the arms to put the load where it acts. Imagine hanging a weight from a crank. Moving the weight farther out along a horizontal arm gives the same weight more leverage on the shaft and the hole around it.',
    technical:
      'The offset assembly defines the load application point relative to the bore. The load transfers as an equivalent force and moment on the bore, or through rigid-shaft bearing contact when that contact model is selected. The arms are geometric guides, not deformable meshed parts.',
    seeAlso: ['load-arrangement', 'shaft-bore', 'shoulder-contact'],
  },
  {
    id: 'shaft-bore',
    term: 'Shaft bore',
    tags: ['fem', 'setup'],
    question: 'Which hole receives the loaded shaft?',
    body: 'Choose the cylindrical inside surface of the hole that the loaded shaft passes through. This is the shaft’s opening in your part, separate from screw holes used to mount the part to a wall.',
    technical:
      'Connected cylindrical CAD faces define one bore axis and radius for the offset assembly and its load transfer.',
    seeAlso: ['shaft-arm-loading', 'shoulder-contact'],
  },
  {
    id: 'bore-contact-quadrants',
    term: 'Bore contact quadrants',
    tags: ['fem', 'setup'],
    question: 'Which parts of the hole can the shaft press against?',
    body: 'The bore wall is divided into four quarter-circle regions, labeled Q1–Q4 in the viewport. Checked quadrants are allowed to carry contact from the shaft; unchecked ones are excluded and shown dimmed. A checked quadrant does not necessarily carry load—the calculation determines where the shaft actually presses. Quadrant rotation turns the dividing lines and their labels around the bore without moving the shaft or changing the load direction.',
    technical:
      'Two perpendicular planes through the bore axis define four 90° sectors. UI Q1–Q4 map to saved indices 0–3: (−x, −y), (−x, +y), (+x, +y), (+x, −y) in the bore-local contact basis. Local x is study +Y projected perpendicular to the bore axis, with a +X fallback when parallel; the contact rotation turns this basis about the bore axis, and local y completes the right-handed frame. These are contact-eligibility regions on the cylindrical wall, not separate CAD faces or equal shares of the load. Included contact remains frictionless and push-only.',
    seeAlso: ['shaft-bore', 'shoulder-contact'],
  },
  {
    id: 'shoulder-contact',
    term: 'Shoulder contact',
    tags: ['fem', 'setup'],
    question: 'Where does the shaft’s shoulder press against my part?',
    body: 'Choose the flat face of your part that meets the shaft’s shoulder at the end of the bore. The shoulder can push against this face as the shaft carries the load.',
    technical:
      'Selected planar faces at one bore end define frictionless, push-only contact with the rigid shaft shoulder. Contact can carry compression but cannot pull the face toward the shoulder.',
    seeAlso: ['shaft-bore', 'shaft-end-contact'],
  },
  {
    id: 'shaft-end-contact',
    term: 'Shaft-end contact',
    tags: ['fem', 'setup'],
    question: 'Does the far end of the shaft touch another part face?',
    body: 'If the far end of the shaft extends past the bore and bears radially against another face on your part (such as a second coaxial hole or side cradle), select that face as an optional contact region. The transparent shaft shows how far it reaches as you adjust shaft reach. Cyan patches mark nearby contact; red patches show geometric overlap where the shaft would cut into the part. Shaft reach is measured from the shoulder into the part, including the bore depth. Search margin controls how far around the shaft preview looks for nearby points without changing shaft diameter. Leave this option off when the shaft stops at the bore.',
    technical:
      'Optional shaft-end bearing uses a surface-to-surface frictionless contact pair between the rigid extended shaft cylinder (from the bore end to the entered reach) and the selected CAD face. Setup highlights sample the preview tessellation and are not solved contact forces. Geometric overlap beyond the 0.01 mm numerical geometry tolerance is rejected; smaller overlap within tolerance is allowed with a warning because surface-to-surface contact may still introduce unintended interference forces.',
    seeAlso: ['shoulder-contact'],
  },
  {
    id: 'load-region',
    term: 'Direct surface load',
    tags: ['fem', 'setup'],
    question: 'If I select two faces, does each get the full load?',
    body: 'Pick the faces that carry the load. For a 10 N push across two pads, the pads share 10 N in total. Weight and torque work the same way. Pressure applies at the same intensity over the whole load region, so doubling the area doubles the total force.',
    technical:
      'Mass is converted to force with ordinary gravity (9.80665 m/s²). Pressure input is applied as a uniform directional traction, so the total force is the entered pressure times the selected area. Saved inputs use kg, N, MPa, or N·mm.',
    seeAlso: ['load-arrangement', 'load-direction', 'applied-torque'],
  },
  {
    id: 'applied-torque',
    term: 'Applied torque',
    tags: ['fem', 'setup'],
    question: 'How do I apply a twisting load (torque)?',
    body: 'Select the faces you twist and enter the total torque in N·mm or N·m. Point your right thumb along the axis you want to twist about. Your fingers curl in the direction the part is loaded.',
    technical:
      'The solver distributes a pure moment over the selected surface as a linearly varying traction with zero net force. The direction is a right-hand axis in study coordinates. The calculation uses the undeformed surface and requires small deformation.',
    seeAlso: ['load-region', 'load-multiplier'],
  },
  {
    id: 'load-direction',
    term: 'Load direction',
    tags: ['fem', 'setup'],
    question: 'Which way does the load push?',
    body: 'Vertical means straight down in the study’s world—like gravity on the mounted part. Through this face pushes into the surface, Along this face drags across it, and Lateral pushes sideways in the face’s plane. Flip reverses the selected direction.',
    technical:
      'Study up is fixed at model +Z; vertical load and self-weight act along −Z. Face-relative directions come from the selected face\u2019s normal and tangent directions, with the exact vector recorded under advanced controls. Camera rotation never changes the load direction.',
  },
  {
    id: 'load-multiplier',
    term: 'Load multiplier',
    tags: ['fem', 'setup'],
    question: 'What if I want to check more than the expected load?',
    body: 'The multiplier scales your entered load — 2× checks the part under twice that load. It is a "what if" scenario you choose, not a prediction of any specific drop or impact.',
    technical:
      'The multiplier scales only the entered surface load as an equivalent static case; self-weight is a separate checkbox and is not multiplied. No dynamic or impact analysis is performed.',
  },
  {
    id: 'self-weight',
    term: 'Self-weight',
    tags: ['fem', 'setup'],
    question: "Should the part's own weight count?",
    body: 'Check this when the part is heavy enough that holding itself up matters — common for long horizontal prints. It uses the material\u2019s density, so it only works when the density value is sensible.',
    whenExpected: 'Omitting gravity can be intentional for a coupon, press-fit comparison, or another isolated load experiment. A large weight estimate deserves attention when you want to represent the part hanging or supporting itself.',
    howToCheck: 'Compare a run with self-weight enabled. Check changes in movement, stress, and contact at the locations you care about. The reported force ratio is an attention cue, not the percentage change in those results. Without a saved print configuration, the estimate is labeled a bulk-density upper bound.',
    technical:
      'A body load of ρg per unit volume acts opposite study up, using the material\u2019s density at ordinary gravity. It is independent of the surface load and its multiplier. The post-run estimate integrates element volume and density, using shell fraction plus infill where print configuration is saved. Its denominator sums individual applied force magnitudes, excluding gravity and torque. For multiple forces, the directional check uses their magnitude-weighted mean absolute cosine to gravity. Omitted weight transverse to applied force (absolute cosine below 0.7) raises attention by one bin, capped at high severity; dominant still requires a weight/applied-force ratio of at least one.',
  },
  {
    id: 'element-size',
    term: 'Element size',
    tags: ['fem', 'meshing', 'setup'],
    question: 'What does this size control?',
    body: 'The app divides your part into small elements: the pieces used to calculate how it bends, stretches, and carries load. Element size is their target size in millimetres. Smaller elements follow curves and resolve changes in stress more closely, but cost more time and memory.',
    seeAlso: ['choosing-mesh-size', 'local-refinement'],
    technical: 'The requested size is a target, not an exact edge length. CAD curvature, local refinement, and per-body sizes also influence the tetrahedral mesh. The structural adapters use quadratic displacement elements (C3D10 in CalculiX).',
  },
  {
    id: 'choosing-mesh-size',
    term: 'Choosing mesh size',
    tags: ['fem', 'meshing', 'setup'],
    question: 'When should I override the suggested size?',
    body: [
      'Treat the suggested size as a starting point. Choose your own when it misses detail that matters to your question, or when you only need a quicker first look at the overall response. The useful size depends on the features carrying the load and the results you want to compare.',
      'Choose the size around the features carrying the load. An 8 mm target is much larger than a 2 mm wall. The mesher still follows the wall, so it does not disappear, but there may be too little detail across its thickness to resolve bending or a nearby contact patch well. As a first refinement trial, try 0.5–1 mm near that wall, then check the actual mesh and compare results; that range is a starting point, not an accuracy guarantee.',
      'Use the global size for the detail you need throughout the part. Keep it coarser in broad regions where the response changes gradually, and use local refinement on faces around thin bending walls, holes, fillets, supports, and load or contact patches. Give the finer region enough reach to cover the feature and blend into the surrounding mesh. At a joint, consider both mating sides. If small features carry load throughout the model, a finer global size or body-specific sizes may be more useful than many local patches.',
    ],
    whenExpected: 'A coarse global mesh is useful for a quick first look at overall movement and load paths. Even a large part can need fine elements at a small clip, bolt seat, or thin wall; the overall dimensions alone do not determine a suitable size.',
    howToCheck: 'Inspect the calculation mesh around the features that matter, including how many elements span a thin wall rather than just how dense its surface looks. Rerun with a smaller size there, keeping loads, supports, materials, and contact settings unchanged. Compare movement at the same location and the stress or contact quantities driving your decision. Refine again if they still change enough to affect that decision. Good element shape quality alone does not show that you have enough detail.',
    seeAlso: ['element-size', 'local-refinement', 'through-thickness-resolution', 'mesh-convergence'],
    technical:
      'The requested size controls a spatial sizing field, not a uniform grid or an exact edge length. CAD curvature, selected face refinement, and per-body targets also affect the mesh. Gmsh generates tetrahedra; the structural adapters use quadratic displacement elements (C3D10 in CalculiX). Required through-thickness resolution depends on the deformation and quantity of interest. Refinement near an ideal sharp corner or abrupt restraint can keep increasing a singular peak, so inspect its location and surrounding stress distribution as well as the maximum. In a uniformly refined three-dimensional region, halving the target length can produce roughly eight times as many elements; solver memory and time need not grow in the same proportion.',
  },
  {
    id: 'local-refinement',
    term: 'Local refinement',
    tags: ['fem', 'meshing', 'setup'],
    question: 'Can I get more detailed results around specific parts of my model?',
    body: 'Yes — select faces near a sharp corner or loaded region and enter a smaller element size. The mesh then blends back to the overall size over the distance you set. In assemblies, you can also refine both sides of a configured connection group directly. If a contact patch covers only part of a larger mating face, first use the Imprint contact patches operation. This splits the face at the patch boundary in a new STEP revision, keeping refinement at the joint instead of spreading it along an entire rail. You pay for the added detail only where you request it.',
    seeAlso: ['choosing-mesh-size', 'element-size', 'abrupt-mesh-transition'],
    technical:
      'A Gmsh distance/threshold background field ramps element size from the local value at the selected faces to the overall size over the blend distance. Refinement changes only the mesh, never the physics.',
  },
  {
    id: 'solver-choice',
    term: 'Solver choice',
    tags: ['fem', 'setup', 'solver'],
    question: "Built-in or CalculiX — what's the difference?",
    body: 'Both solve the same study and both can use a print-bed direction with directional material values. The built-in solver is always available and suits most brackets. CalculiX (when installed) handles larger meshes, the pinned/bolted-hole option, an optional large-bending mode for parts that flex a lot, and an optional yielding estimate when the material carries a hardening curve.',
    technical:
      'The built-in adapter uses scikit-fem with a SciPy sparse direct solve, with an adjustable limit of 250,000 displacement DOFs by default; it stays linear elastic and small-deformation. CalculiX uses C3D10 elements natively with optional geometric nonlinearity (NLGEOM) and optional isotropic von Mises plasticity from a saved hardening curve. Layer-aware elasticity is transversely isotropic in both: scikit-fem assembles the full rotated stiffness; CalculiX receives orthotropic constants with a local orientation aligned to the layer normal.',
  },

  // --- Design studies ---------------------------------------------------
  {
    id: 'face-suggestions',
    term: 'Face suggestions',
    tags: ['studies', 'fem', 'setup'],
    question: 'What happens to my loads and supports when I bring in a changed model?',
    body: 'When a revised part adds, removes, or renumbers faces, the old selections cannot be trusted blindly. The study proposes matching faces by shape and position — confirm them before calculating.',
    technical:
      'Geometric face matching compares face characteristics between CAD revisions and asks you to confirm ambiguous matches. Loads and supports are never silently attached to uncertain faces.',
  },
  {
    id: 'shared-settings',
    term: 'Shared settings',
    tags: ['studies'],
    question: 'How do I keep my comparison fair when I change the part?',
    body: 'Material, load, and mesh settings you want held constant so the comparison is fair. Change them once and they apply to future calculations of every revision.',
    technical:
      'Shared settings live on the study document and seed new runs; each saved run keeps its own snapshot, and comparison warnings flag runs whose snapshots differ from the current shared values.',
  },
  {
    id: 'linked-views',
    term: 'Linked views',
    tags: ['studies', 'viewing'],
    question: 'Why do the views move together?',
    body: 'Cameras, color scales, and deformation exaggeration stay linked so both revisions are shown the same way. Turning one view turns the other.',
    technical:
      'Comparison views share camera state, result color scales, and movement exaggeration. Models must use the same CAD coordinate frame for the linked views to be meaningful.',
  },
  {
    id: 'settings-differences',
    term: 'Settings differences',
    tags: ['studies'],
    question: 'Why is a run flagged as different?',
    body: 'If a saved run used a different material, load, or mesh than the current shared settings, the study says so — a difference you see might come from the setup, not the geometry.',
    technical:
      "Comparison warnings are computed from each run's saved input snapshot against the study's shared settings; display names and presentation choices never affect the comparison.",
  },

  {
    id: 'load-progress',
    term: 'Load progress',
    tags: ['fem', 'solver', 'progress', 'viewing'],
    question: 'What do the blocks and stripes in the load bar mean?',
    body: [
      'Each teal block is an accepted increment. The solver advanced the active step, found equilibrium, and kept that solution as the starting point for the next increment. On a single-step run, the bar ramps from 0% to 100% of your configured working load; on a two-step press-fit run, the left half settles Fit preload (0–100%, before any working load is applied) and the right half ramps Working load (0–100%). A short block can take a long time.',
      'The amber block shows the latest target the solver has yet to accept, and the increment card names what is ramping along with its cumulative range (for example, 70% → 80% of load). Each attempt is one try at getting there. If a try fails, the solver can retry the same target or cut back to a smaller advance. Accepted progress stays put until an attempt converges.',
      'Each stripe is one equilibrium iteration. The solver checks how far the forces are out of balance and updates its estimate of how the model moves. Where timings are available, wider stripes took longer within that block. Hover a stripe to see its increment, attempt, iteration, and timing when available.',
    ],
    technical:
      'Block width is proportional to the step fraction spanned by the increment. In a run with fit preload and working load, each static step occupies half the bar (unit pseudo-time per CalculiX *STEP). The view combines accepted increments from the CalculiX status table with the latest pending attempt and iteration timings from the recent solver log. The bar reaches 100% at full acceptance. Preparing the saved results can take additional time.',
  },
  {
    id: 'wag',
    term: 'WAG',
    tags: ['fem', 'solver', 'progress'],
    question: 'How does the finish estimate work?',
    body: 'At zero accepted load, dividing elapsed time by accepted load won’t give you a finish time. Ask JavaScript for 1 / 0 and it answers Infinity; ask for 0 / 0 and it answers NaN. Neither helps you decide whether there’s time for lunch. Early iteration timings can still give you a WAG (Wild-Ass Guess). Once enough timed iterations and accepted increments accumulate without an active retry, cutback or gap in the log, the WAG badge clears and measured pace takes over. Result preparation follows the solver finish.',
    technical: 'Before the first acceptance, the WAG budgets one more typical iteration to reach the current target and assumes later targets take the same time per unit of progress. A short first increment with fewer than six timed iterations stays a single-sample WAG; once at least six timed iterations are measured (or two timed acceptances in the final step produce a load-weighted window of up to four checkpoints (three intervals)), the WAG badge clears unless an active retry/cutback or untimed log gap intervenes. If a checkpoint forecast is missing or overdue, elapsed solver time t and accepted fraction p give t(1 − p)/p time remaining. In a two-step run, preload and working load each occupy half the progress scale and can take different amounts of time.',
  },
  {
    id: 'residuals',
    term: 'Residuals',
    tags: ['fem', 'results', 'solver'],
    question: 'Can I trust that the solver actually finished converging on an answer?',
    body: 'Residuals measure the error left when the finished answer is substituted back into the solver’s equations. In Numerical checks, values below 0.01% are shown as <0.01% (hover for the exact figure). Green (< 0.01%) means the equations settled cleanly; amber (0.01% to 0.1%) is worth checking if your decision depends on small differences; red (0.1% or higher) means the solution may not have settled enough to trust.',
    whenExpected: 'Green (< 0.01%) is typical on well-supported linear runs. Slightly higher amber readings can appear on very stiff-next-to-soft multi-material assemblies or models with thin slivers that hurt matrix conditioning.',
    howToCheck: 'Hover the value to see the exact residual, check Notes & warnings for solver or mesh-quality notices, and inspect Mesh quality for sliver elements. Refining tiny thin regions, removing redundant restraints, or switching to CalculiX on nonlinear/contact cases usually brings residuals right back down.',
    technical:
      'Relative free-DOF residual is ||K u − f|| / ||f|| on unconstrained degrees of freedom for the built-in linear solver. Reaching an iteration cap is reported separately from residual convergence; low residuals check equation satisfaction, not mesh convergence or physical realism.',
  },

  // --- Structural results & detailed analysis ---------------------------
  {
    id: 'material-stress',
    shortDefinition: 'Combined stress carried by the material',
    seeAlso: ['mpa'],
    term: 'Material stress',
    unit: 'MPa',
    tags: ['fem', 'results'],
    question: 'Where is this part working hardest under the load?',
    body: 'Look for areas of higher stress when deciding where to reinforce a clip, soften a sharp transition, or compare two designs. This is a general material-stress view; use the layer fields to see how that stress relates to the print orientation.',
    technical:
      'Von Mises equivalent stress reduces the calculated stress tensor to a scalar in MPa. It is commonly compared with a yield reference; it is not itself a direct measurement of layer-bond strength.',
  },
  {
    id: 'layer-opening',
    shortDefinition: 'Stress pulling the printed layers apart',
    term: 'Layer opening',
    unit: 'MPa',
    tags: ['fem', 'results'],
    question: 'Where is the load trying to pull my printed layers apart?',
    body: 'Higher values point to places where the print is being pulled across its layers. Compare orientations to see whether a different bed face moves or reduces those areas—for example, near the root of a bending clip. For a feel of the numbers, glue two pieces face-to-face over a 1 cm × 1 cm patch. Clamp one piece and hang a roughly 10 kg weight from the other to pull them apart. If the force is spread uniformly over that patch, the opening stress is about 1 MPa; whether the joint holds is a separate question.',
    seeAlso: ['mpa'],
    technical:
      'The tensile component of traction normal to the layer plane, in MPa. It is calculated from the local stress tensor and the saved layer normal; compressive normal stress is reported as zero opening. It is stress, not a measured crack opening or a prediction of separation distance.',
  },
  {
    id: 'layer-shear',
    shortDefinition: 'Stress trying to slide neighboring layers',
    term: 'Layer shear',
    unit: 'MPa',
    tags: ['fem', 'results'],
    question: 'Where is the load trying to slide one layer past its neighbor?',
    body: 'Higher values show where layer bonds would have to resist more sideways loading. This can reveal a different vulnerable area when you turn a part on the print bed, even if its overall shape and external load stay the same. For a feel of the numbers, glue two pieces together with a 1 cm × 1 cm overlap. Hold one piece still and apply a sideways force to the other equal to the weight of a 10 kg mass. If the force is spread uniformly over that area, the shear stress is about 1 MPa.',
    seeAlso: ['mpa'],
    technical:
      'The magnitude of the tangential component of traction on a plane parallel to the layers, in MPa. The solver treats the material as bonded; this is the stress across the assumed layer plane, not a calculated amount of slip.',
  },
  {
    id: 'layer-demand',
    shortDefinition: 'Larger of layer opening or shear demand',
    seeAlso: ['layer-opening', 'layer-shear'],
    term: 'Layer demand',
    unit: '%',
    tags: ['fem', 'results'],
    question: 'How close are the layer stresses to the strengths I assumed?',
    body: [
      'Use this to find which locations or print orientations put the most demand on layer bonds. At 80%, the more demanding check has reached 80% of its chosen strength reference. At 100%, it reaches that reference; above 100%, it exceeds it.',
      'Treat these as comparison and warning levels. They are not a percentage chance of failure, and a print will not necessarily break exactly at 100%.',
    ],
    technical:
      'At each location, opening stress is divided by the opening strength reference and layer shear by the shear strength reference. The larger ratio, multiplied by 100, is the displayed demand. For example, opening at 50% and shear at 80% gives a demand of 80%. Their combined effect is not modeled by this indicator.',
  },
  {
    id: 'yield-onset',
    shortDefinition: 'Material stress relative to yield reference',
    seeAlso: ['yield-reference', 'material-stress', 'plasticity'],
    term: 'Yield onset',
    unit: '%',
    tags: ['fem', 'results'],
    question: 'Where might this part start to stay bent after the load is removed?',
    body: "Look for areas approaching or exceeding 100% to see where the calculated stress reaches the chosen yield reference. This can help compare a clip's bending region across designs or print orientations; by itself it does not tell you how much permanent bend will remain — enable yielding in setup for that estimate.",
    technical:
      'Von Mises equivalent stress divided by the chosen yield reference, multiplied by 100. It is an onset indicator derived from the calculated elastic stress, not a plasticity calculation or an estimate of permanent strain.',
  },
  {
    id: 'shared-color-scale',
    term: 'Shared color scale',
    tags: ['viewing', 'results'],
    body: 'Both views use the same colors for the same values. Click the gradient to choose a palette. Whole surface or selected region controls the range used; internal sample display uses the inspected region. Scale to both results fits the comparison; shared reference uses a matching reference when both runs have one.',
  },
  {
    id: 'surface-internal-samples',
    term: 'Surface and internal samples',
    tags: ['fem', 'results'],
    body: 'Surface colors use smoothed nodal values on the exterior. Internal samples use saved values inside the inspected elements. A surface peak and an internal peak can differ because they describe different locations and representations.',
  },
  {
    id: 'mean-and-peak',
    term: 'Mean and peak',
    tags: ['results'],
    body: 'The mean is an area-weighted surface average or a volume-weighted internal average. Peak is the highest value in that selected set.',
  },
  {
    id: 'scale-and-filter',
    term: 'Scale & filter',
    tags: ['viewing', 'results'],
    body: 'Adjust the visible color range and filter which internal points are shown. Filtering changes the view, while regional statistics describe the full inspected region.',
  },
  {
    id: 'print-direction-arrows',
    term: 'Print direction arrows',
    tags: ['fem', 'viewing'],
    body: 'Point away from each run’s saved print-bed face, normal to the layers. They describe print orientation, not the load direction.',
  },
  {
    id: 'layer-lines',
    term: 'Layer lines',
    tags: ['fem', 'viewing'],
    body: 'Stripes on the model surface show where the idealized layer planes meet it. Height, offset, line width, color and opacity change the guide’s appearance.',
  },
  {
    id: 'layer-planes',
    term: 'Layer planes',
    tags: ['fem', 'viewing'],
    body: 'Translucent sections follow the model shape, so the layer orientation can be seen alongside internal points. Plane thickness is a display setting. Dense stacks are sampled for clarity, so not every physical layer is necessarily shown.',
  },
  {
    id: 'load-support-markers',
    term: 'Load arrows and support markers',
    tags: ['viewing', 'fem'],
    body: 'Show the load direction and the saved support locations for each run. A diamond marks a fixed face; a round marker identifies a coupled-hole face. Optional colored face highlights identify loaded and supported surfaces.',
  },
  {
    id: 'point-cloud-peak',
    term: 'Point cloud and peak marker',
    tags: ['viewing', 'results'],
    body: 'Colored points show a preview of saved internal samples; the selected field supplies their color. The regional peak marker identifies the highest saved sample in the inspected region, even if the display filter hides some points.',
  },
  {
    id: 'model-outlines-selection',
    term: 'Model, outlines and selection',
    tags: ['viewing'],
    body: 'Model and outline controls provide shape context. Selection outlines identify the faces used for surface or face-based region inspection. These can be hidden independently of layer guides and points.',
  },
  {
    id: 'plane-guides-camera',
    term: 'Plane guides and camera',
    tags: ['viewing'],
    body: 'Plane guides and handles show and edit the region bounds. Camera controls change the viewpoint, and Fit both frames the models together; neither changes a run’s physical setup.',
  },
  {
    id: 'pin-export',
    term: 'Pin and export',
    tags: ['viewing'],
    body: 'Pin freezes the current view — camera, colors, labels and region — so you can line up exports without losing your place. Use “Export pinned views” to stack up to three images, each keeping its own legend and measurement context. Pins remain in the current tab until it is refreshed.',
  },

  // --- General reference terms ------------------------------------------
  {
    id: 'mpa',
    term: 'MPa (megapascal)',
    tags: ['units'],
    question: 'How much stress is that, practically?',
    body: 'One MPa is roughly the pressure of a 100 g weight pressing on 1 mm². Printed plastics typically have strength references in the tens of MPa.',
    seeAlso: ['material-stress', 'layer-opening', 'layer-shear', 'stiffness'],
    technical:
      'The SI unit of stress and pressure: 1 MPa = 1 N/mm² = 10⁶ Pa. Structural results use MPa throughout.',
  },
  {
    id: 'poisson-ratio',
    term: 'Poisson ratio',
    tags: ['materials', 'fem'],
    question: 'Does squeezing one way bulge the other way?',
    body: 'When you stretch a material, it usually gets thinner sideways; this number says how much. For printed plastics it is often around 0.35–0.4; check the specific value when sideways deformation or a constrained fit matters.',
    technical:
      'The negative ratio of transverse to axial strain in uniaxial loading, dimensionless. Isotropic elasticity is fully defined by E and ν; incompressible materials approach ν = 0.5.',
  },
  {
    id: 'tetrahedron-element',
    term: 'Element (tetrahedron)',
    tags: ['meshing', 'fem'],
    question: 'How is my part divided for the calculation?',
    body: 'Your part is divided into many small, four-faced solids called tetrahedra. The solver uses this mesh to calculate how the part responds to loads. Element size affects both geometric detail and calculation time.',
    seeAlso: ['element-size', 'quadratic-element'],
    technical:
      'Structural meshes use quadratic ten-node tetrahedra (P2 displacement, linear geometry). Element counts and quality checks are stored with each run.',
  },
  {
    id: 'minimum-mesh-quality',
    term: 'Minimum mesh quality',
    tags: ['meshing', 'fem', 'results'],
    question: 'Did the meshing step struggle anywhere on my part?',
    body: 'The mesher divides your CAD geometry into small three-dimensional elements called tetrahedra. This score grades the most distorted element from 0 (paper-thin or squashed) to 1 (evenly proportioned). It tells you whether a tight feature gave the mesher trouble, not whether the mesh is fine enough overall. The count and percentage below 0.20 show how much of the mesh falls into the inspection range.',
    whenExpected: 'A single low-scoring piece tucked into a tiny chamfer, logo, or unloaded corner far from your peak stress and contact faces rarely changes the answer you care about.',
    howToCheck: 'Open Inspect mesh quality to see where the low-scoring pieces sit, and compare against the median quality. If a squashed piece sits right on a stress peak, support, or contact face—or makes a peak look spiky on one triangle—refine that region or simplify tiny CAD slivers.',
    seeAlso: ['tetrahedron-element', 'choosing-mesh-size', 'median-mesh-quality'],
    technical:
      'The reported value is the minimum Gmsh minSICN (signed inverse condition number) across the volume tetrahedra. The mesher rejects non-finite or non-positive values. The 0.20 cutoff is an inspection cue, not a pass/fail boundary. Its count covers the whole volume mesh even when only a bounded subset of markers is displayed. A positive score alone does not establish mesh convergence; refine the mesh and compare results when needed.',
  },
  {
    id: 'median-mesh-quality',
    term: 'Median mesh quality',
    tags: ['meshing', 'fem', 'results'],
    question: 'What does median mesh quality tell me that minimum mesh quality does not?',
    body: 'While Minimum mesh quality reflects the single most distorted element, Median mesh quality grades the typical element across your whole part (0 = severely distorted, 1 = evenly proportioned).',
    whenExpected: 'A low minimum paired with a healthy median usually points to one isolated CAD corner or sliver rather than a bad mesh overall.',
    howToCheck: 'If the median itself is low, distortion is widespread—lower the overall element size or check for very thin walls before trusting fine stress details.',
    seeAlso: ['minimum-mesh-quality', 'sliver-tetrahedron', 'stretched-tetrahedron', 'choosing-mesh-size'],
    technical:
      'The median of Gmsh minSICN across all volume tetrahedra. Read it together with the minimum, the number of elements below the warning cutoff, and where those elements are located.',
  },
  {
    id: 'mesh-convergence',
    term: 'Mesh convergence',
    tags: ['meshing', 'fem', 'results'],
    question: 'How do I know making the mesh finer would not change my answer?',
    body: 'Refine the region that controls the answer and compare movement, stress, strain, or contact pressure. If the values and peak locations stop changing enough to affect your decision, the mesh is adequate for that quantity. One good-looking mesh is not proof.',
    seeAlso: ['choosing-mesh-size', 'local-refinement', 'minimum-mesh-quality'],
    technical:
      'A mesh refinement study compares a quantity of interest across progressively finer meshes. The required tolerance depends on the engineering decision; there is no universal percentage that proves every result is mesh-independent.',
  },
  {
    id: 'sliver-tetrahedron',
    term: 'Sliver tetrahedron',
    tags: ['meshing', 'fem'],
    question: 'Why can a single poorly shaped mesh element affect my results?',
    body: 'A sliver is a tetrahedron with very little height. Its edges can look ordinary, but small displacement differences across that tiny height become large local strains. Stress, permanent strain, and contact pressure near it can be erratic even when the rest of the mesh is healthy.',
    seeAlso: ['minimum-mesh-quality', 'median-mesh-quality'],
    technical:
      'A poorly conditioned tetrahedron with near-coplanar corners and very small relative volume. minSICN approaches zero; the element does not need to have short edges to be a sliver.',
  },
  {
    id: 'stretched-tetrahedron',
    term: 'Stretched tetrahedron',
    tags: ['meshing', 'fem'],
    question: 'Why do long, narrow ribs or walls sometimes produce shaky stress numbers?',
    body: 'A stretched element spans much farther in one direction than the others. It can represent changes across its short direction poorly. When many elements are stretched, the median quality falls too, which is a sign that the whole mesh—not just one peak—may be unreliable.',
    seeAlso: ['minimum-mesh-quality', 'median-mesh-quality', 'choosing-mesh-size'],
    technical:
      'A high-aspect-ratio tetrahedron. Poor interpolation and conditioning can affect stiffness, displacement gradients, stress recovery, and solver convergence across the distorted region.',
  },
  {
    id: 'abrupt-mesh-transition',
    term: 'Abrupt mesh transition',
    tags: ['meshing', 'fem'],
    question: "Why not use a coarse mesh everywhere except the area I'm interested in?",
    body: 'Local refinement is a useful way to reduce solve time, but abrupt transitions between fine and coarse elements can result in larger elements failing to capture rapidly changing stresses or strains, even when the individual elements are well shaped.',
    whenExpected: 'A sharp size step is harmless when it sits out in a quiet, low-stress region (like the middle of a stiff block or far away from loads, fillets, and contacts).',
    howToCheck: 'Turn on the calculation mesh overlay. If high stress colors sit right across the jump from fine to coarse elements, widen your local refinement blend distance or include the neighboring face.',
    seeAlso: ['local-refinement', 'choosing-mesh-size', 'mesh-convergence'],
    technical:
      'A large element-size gradient across a conforming interface. Shape quality can remain high while resolution of the physical gradient degrades on the coarse side.',
  },
  {
    id: 'through-thickness-resolution',
    term: 'Through-thickness resolution',
    tags: ['meshing', 'fem'],
    question: 'Is the mesh detailed enough across my thin walls to trust bending stress?',
    body: 'A mesh can look dense along a wall’s surface while still having only one element layer across its thickness. That may be enough for a rough deflection check, but bending stress, contact pressure, and yielding through a thin wall need more detail.',
    whenExpected: 'One quadratic element across a thin feature is often fine on low-stress decorative ribs, non-structural shrouds, or quick stiffness-only checks away from bending hotspots.',
    howToCheck: 'Turn on the calculation mesh overlay and look at the edge of any thin bending wall or clip arm. If only one element spans its thickness, refine that region so at least two or three elements cross the wall.',
    seeAlso: ['choosing-mesh-size', 'mesh-convergence', 'quadratic-element'],
    technical:
      'The number of element layers resolving a structurally important thin direction. Adequacy is physics- and result-dependent; refine through the thickness and compare the quantity of interest.',
  },
  {
    id: 'mesh-connectivity',
    term: 'Mesh connectivity',
    tags: ['meshing', 'fem', 'setup'],
    question: 'Do touching parts actually share a load path?',
    body: 'Touching geometry alone does not carry load. A single solid carries load continuously across its mesh, while separate assembly parts need an explicit bonded or contact connection between them—otherwise they can pass right through or pull away from each other.',
    seeAlso: ['bonded-connection', 'contact-fit'],
    technical:
      'Conforming meshes share interface nodes. Nonconforming or separate-body meshes rely on explicit ties or contact definitions to transfer load. Duplicate, unconnected nodes can move independently even when the wireframe looks continuous. Mesh quality metrics do not verify the intended physical connection.',
  },
  {
    id: 'contact-mesh-mismatch',
    term: 'Contact mesh mismatch',
    tags: ['meshing', 'fem', 'setup'],
    question: 'Why does contact pressure change when I refine one face?',
    body: 'If one contact face is much coarser than the face pressing against it, the coarse side limits how accurately the touching patch and pressure are captured.',
    whenExpected: 'A size mismatch on a lightly loaded or secondary contact face rarely affects overall deflection or stress elsewhere in the assembly.',
    howToCheck: 'If that pair’s engagement, pressure, or nearby stress drives your design decision, refine the coarser face so both sides have comparable mesh size and compare the results.',
    seeAlso: ['contact-fit', 'choosing-mesh-size', 'mesh-convergence'],
    technical:
      'Surface-to-surface penalty contact does not require identical node-to-node matching, but large differences in surface resolution can bias patch growth and pressure distribution. Refine the coarse face and compare contact results.',
  },
  {
    id: 'surface-load',
    term: 'Surface load (traction)',
    tags: ['fem', 'setup'],
    question: 'How is a force spread over a face?',
    body: 'A force, pressure, or object weight applied to selected faces is distributed across the mesh nodes on that surface. A finer mesh can resolve local load effects more accurately and reduce mesh-dependent peaks, but selecting the real contact area still matters.',
    seeAlso: ['load-region', 'load-direction', 'boundary-idealization', 'choosing-mesh-size'],
    technical:
      'Traction is force per unit area. The solver converts the selected surface loading into consistent nodal forces while preserving the intended total resultant; local pressure distribution still depends on mesh resolution.',
  },
  {
    id: 'boundary-idealization',
    term: 'Boundary idealization',
    tags: ['fem', 'setup', 'results'],
    question: 'Does simplifying where a load or support touches my part affect the results?',
    body: 'An ideal point load, a support on only a few nodes, or a sharp constraint edge can create artificial peaks. Use the real washer, fastener head, cable shoe, wall contact, or supported patch, and refine the loaded and supported faces when their local result matters.',
    seeAlso: ['surface-load', 'fixed-face', 'pinned-hole', 'stress-singularity'],
    technical:
      'Loads and restraints are discretized on the mesh boundary. Concentrated loads, sparse constraint patches, and sharp constraint edges can dominate local results unless the physical engagement area is represented.',
  },
  {
    id: 'stress-singularity',
    term: 'Stress singularity',
    tags: ['fem', 'results'],
    question: 'Why does stress at a sharp corner keep climbing every time I make the mesh finer?',
    body: 'An ideal point force, a zero-radius inside corner, an unfilleted notch, or a sharp support edge can produce a stress spike that never settles. Real parts usually round or spread those loads. Model the real geometry or contact area instead of trusting the non-converging peak.',
    seeAlso: ['boundary-idealization', 'mesh-convergence', 'material-stress'],
    technical:
      'A continuum stress field that grows without bound under an idealized concentrated load or geometric discontinuity. Mesh refinement does not converge the peak; resultants or stresses away from the singularity may remain useful.',
  },
  {
    id: 'quadratic-element',
    term: 'Quadratic element',
    tags: ['meshing', 'fem'],
    question: 'Can a mesh made of straight-sided elements accurately represent curved geometry?',
    body: 'CalculiX tetrahedra have extra midside nodes, so they can bend and represent curved shapes more accurately than straight-sided linear tetrahedra. The mesh wireframe may look simpler, but the calculation uses the higher-order element.',
    seeAlso: ['tetrahedron-element', 'element-size', 'integration-point'],
    technical:
      'C3D10 is a ten-node quadratic tetrahedron with quadratic displacement and linear geometry. Stress and strain are evaluated at four integration points per element.',
  },
  {
    id: 'dof',
    term: 'DOF (degrees of freedom)',
    tags: ['fem'],
    question: 'Why does a more detailed model take longer and use more memory to solve?',
    body: 'Each point in the mesh can move in three directions; counting all those movements gives the problem size. Bigger meshes mean more DOFs, more memory, and more time.',
    seeAlso: ['element-size', 'choosing-mesh-size'],
    technical:
      'Displacement degrees of freedom = 3 × mesh nodes for the vector elasticity problem. The built-in solver defaults to 250,000 displacement DOFs, adjustable in advanced calculation settings; CalculiX is limited by available RAM instead.',
  },
  {
    id: 'integration-point',
    term: 'Integration point',
    tags: ['fem', 'results'],
    question: 'Where does the solver sample stress?',
    body: 'Stress is sampled at specific points inside each element, not everywhere at once. Peak values come from those samples; the colored surface is a smoothed picture of them.',
    technical:
      'Stresses are evaluated at element quadrature points (four per C3D10 tetrahedron). Peak markers report the sample location (built-in) or the containing element center (CalculiX); surface colors average element-mean values to nodes.',
  },
  {
    id: 'exaggeration',
    term: 'Deformation exaggeration',
    tags: ['viewing', 'fem', 'results'],
    question: 'Did my part really bend that much?',
    body: 'Usually not — real movement is often too small to see, so the view can magnify it. At 1× you see true movement; 3× draws every movement three times larger. The number is always shown beside the control.',
    technical:
      'The exaggeration factor scales only the displayed displacement vectors (0–3×). Peak markers and measurements always use original, unexaggerated coordinates; exports record the chosen factor.',
  },

  // --- Print orientation & layer-aware studies --------------------------
  {
    id: 'bonded-connection',
    term: 'Bonded connection',
    tags: ['fem', 'setup'],
    question: 'What does it mean for two parts to be bonded?',
    body: 'A bonded connection makes two selected faces from different assembly bodies move together. The joint can transfer force and turning effect, but it cannot slide, open, or carry a gap. Use it for an ideal glued, fused, or rigidly fastened interface when that is a reasonable approximation of your real joint. It does not model adhesive thickness, peel, joint failure, or fastener preload.',
    technical:
      'Each connection names a primary and secondary CAD face on different instances. CalculiX ties the secondary surface nodes to the primary element surface with a position tolerance and no position adjustment. The model is a rigid kinematic tie, not unilateral contact or friction. Joint force and moment resultants are recovered from secondary-side element stresses.',
    seeAlso: ['contact-fit', 'contact-friction', 'net-transferred-force'],
  },
  {
    id: 'part-groups',
    term: 'Part groups & copies',
    tags: ['fem', 'setup'],
    question: 'What is the difference between a part group and one copy?',
    body: [
      'Your assembly can contain the same part more than once. All copies of one imported part form a group: they share their material, print-bed face, and mesh target, so changing the group updates every copy at once.',
      'Sometimes one copy is genuinely different (a version printed with other settings, or one instance you want to treat on its own). Select that single body to override it for that copy only; the rest of the group keeps the shared settings.',
    ],
    items: [
      { label: 'All N copies of …', text: 'edits the whole group: material, print-bed face, and mesh target apply to every matching copy.' },
      { label: 'This copy only', text: 'overrides one instance without touching its group; the copy keeps its own values even if the group changes later.' },
      { label: 'Clearing an override', text: 'puts the copy back on the group settings again.' },
    ],
    technical:
      'Grouping comes from the imported part identity (the STEP product definition when available, otherwise the shared base name), not from geometry matching. Group actions write every member instance’s assignment record; per-copy overrides replace only that instance’s record.',
    seeAlso: ['print-bed-face', 'choosing-mesh-size'],
  },
  {
    id: 'connection-types',
    term: 'Bonded vs. contact vs. fastened',
    tags: ['fem', 'setup'],
    question: 'Which connection type matches my real joint?',
    body: [
      'Bonded means glued, fused, or welded together: the two faces move as one piece. Force and twisting pass straight across, and the joint cannot slide, open, or come apart. Use it when the real joint is at least as strong as the surrounding material.',
      'Contact means the parts rest, slide, or press against each other: the faces push but never pull, and friction resists sliding. Use it for parts that can separate or slip under load.',
      'Fastened means screws or pins hold the parts together through the joint, optionally with tightening preload pressing the faces together before the working load arrives.',
    ],
    items: [
      { label: 'Bonded', text: 'strongest and simplest, but honest only when the joint genuinely cannot slide, open, or peel.' },
      { label: 'Contact', text: 'physically push-only. It shows lift-off and slip, at the cost of a harder calculation.' },
      { label: 'Fastened', text: 'models tightening and assumes the fastener is stiff and the threads hold (thread detail and torque-tension scatter are not modeled).' },
      { label: 'Simultaneous tightening', text: 'when a Screw mount and preloaded threaded fasteners are both present, they tighten together in Step 1, before working loads.' },
    ],
    technical:
      'Bonded is a rigid kinematic tie (*TIE style) between the named faces. Contact is finite-sliding surface-to-surface with optional Coulomb friction. Threaded-hole fasteners with preload are tightened in the first load step; when a Screw mount is present, its screw_preload step is the same step, so mount and fastener preload are applied simultaneously (sequential tightening is not currently available).',
    seeAlso: ['bonded-connection', 'contact-sides', 'contact-fit', 'contact-friction', 'open-contact-restraint', 'screw-mount'],
  },
  {
    id: 'contact-sides',
    term: 'Contact sides (why order matters)',
    tags: ['fem', 'setup'],
    question: 'Does it matter which face I pick first in a contact pair?',
    body: [
      'Every contact pair names two sides: the Reference surface (the face you pick first) and the Mating surface (the face it presses against). For flat, well-meshed faces the order usually doesn’t change the answer.',
      'Order starts to matter when one side is much finer, much stiffer, or strongly curved. The solver follows the Mating surface from the Reference side, so the finer or flatter side usually makes the better Reference surface (putting it second can spread the touching patch less accurately).',
    ],
    items: [
      { label: 'Reference surface', text: 'the primary side: the surface the contact is measured and projected from.' },
      { label: 'Mating surface', text: 'the secondary side: its nodes are kept on or near the Reference surface within the position tolerance.' },
    ],
    technical:
      'The secondary surface’s nodes are constrained against the primary surface with a position tolerance and no adjustment. Faceted CAD cylinders are straight-sided between mesh nodes, so a coarse curved secondary can locally deviate from the true surface; keeping curved or coarse faces off the secondary side (or refining them) keeps the seated patch within tolerance. Bonded cylindrical pairs are not currently available in Guided Setup.',
    seeAlso: ['connection-types', 'contact-mesh-mismatch', 'contact-fit'],
  },
  {
    id: 'open-contact-restraint',
    term: 'Held only while contact stays closed',
    tags: ['fem', 'setup', 'solver'],
    question: 'Why does Setup warn instead of failing when parts only touch each other?',
    body: [
      'Parts connected only by touching faces are held by push-only contact: as long as the faces stay pressed together, the load passes between them.',
      'If the contact opens under load, nothing else holds those parts to the outside world, and they can drift or tip. Guided Setup flags that with an amber “Held only while contact stays closed” note instead of refusing to run, because the solve can still be correct when the touching faces really do stay closed.',
    ],
    items: [
      { label: 'Held only while contact stays closed', text: 'a warning, not a failure: the part is restrained by push-only contact that must stay closed to keep holding it.' },
      { label: 'Can drift or tip', text: 'if the touching faces open under load, that part has nothing left holding it to the outside world.' },
      { label: 'Making it unconditional', text: 'bond the joint, add threaded fasteners, or support one of the part’s faces directly so it stays put even with contact open.' },
    ],
    whenExpected:
      'The note is expected when a part rests on another by design (a weight sitting on a shelf, or a pin resting in a cradle) and you accept that the model assumes the contact never opens.',
    howToCheck:
      'Run and inspect the open-contact and movement results. If a contact-dependent part shows large movement or its pairs open, add a bonded or fastened connection, or support one of its faces directly.',
    technical:
      'The preflight restraint screen groups bodies that bonded connections and threaded fasteners join into rigid groups; contact-only links are recorded as contact-dependent. Groups reachable only through contact raise a warning, not a hard error, because push-only contact is a valid (conditional) restraint while it stays closed.',
    seeAlso: ['rigid-body-restraint', 'connection-types', 'open-contact-pair'],
  },
  {
    id: 'print-bed-face',
    seeAlso: ['layer-aware-material', 'print-configuration'],
    term: 'Print-bed face',
    tags: ['fem', 'setup'],
    question: 'Which face sat on the print bed?',
    body: 'Select the flat face that rested on the bed when the part was printed. That choice fixes which way the layers run through your part, and it unlocks the layer-aware material values and the layer-opening, layer-shear, and layer-demand result fields. It does not rotate your loads or supports.',
    technical:
      'The selected face’s outward normal defines the layer (build) direction, stored as the run’s print frame separate from camera and load coordinates. Layer-aware runs use a transversely isotropic stiffness oriented by this frame; the frame is never changed by camera movement or load edits.',
  },
  {
    id: 'layer-aware-material',
    seeAlso: ['print-bed-face', 'print-configuration'],
    term: 'Layer-aware material values',
    tags: ['fem', 'materials', 'setup'],
    question: 'Why does the material need different values in different directions?',
    body: 'A printed part is usually stronger within a layer than across the bond between layers. After you choose a print-bed face, you can enter separate stiffness values within the layer plane and through the layers, along with strength references for the layer result fields. Replace any values marked as estimates if you have better data for your filament and settings.',
    technical:
      'The layer-aware model is transversely isotropic: in-plane and through-layer elastic moduli, in-plane and through-layer Poisson ratios, and a through-layer shear modulus. Datasheet XY/Z tensile moduli supply measured anchors; Poisson ratios and through-layer shear are labeled estimates, and strength references are proxies (for example, printed-Z tensile strength used as a layer-opening reference), not measured bond strengths.',
  },
  {
    id: 'print-configuration',
    term: 'Walls, skins, and infill',
    tags: ['fem', 'materials', 'setup'],
    question: 'How does the app account for my walls, skins, and infill settings?',
    body: 'Use these settings when your printed part is not one solid block. On a solid model, the app keeps the perimeters and top/bottom skins as dense printed material, then gives the inside core an effective stiffness based on your infill pattern and percentage. If your STEP already contains an enclosed cavity, the separate cavity choice controls only that void; it does not turn the thin CAD wall into infill. The app uses the existing calculation mesh instead of meshing every extrusion line.',
    whenExpected: 'A mesh element can span both a dense outer wall or skin and the infill region. The app averages their stiffness within that element. This approximation is most useful when you compare print settings without needing a separate mesh for each wall and skin.',
    howToCheck: 'If bending drives your decision, rerun with a finer mesh and compare movement at the same location. Dense material near the outside of a part can resist bending more effectively than the same material spread inward. The reported wall-and-skin volume percentage is not an estimated result error. For more explicit wall placement, a STEP export shelled inward by the perimeter thickness can give the CAD walls their own mesh elements; check that the exported thickness matches your print settings. Top and bottom skins may still be averaged within elements.',
    technical:
      'The homogenized shell/core model requires a layer-aware material, a print-bed face, CalculiX, and elastic behavior. Elements blend the printed layer tensor and core tensor by shell volume fraction using iso-strain Voigt mixing. The default path adds no mesh elements; coarse elements can smear shell stiffness inward and underpredict bending stiffness.',
    seeAlso: ['wall-count-line-width', 'skin-layers', 'infill-percent', 'infill-pattern'],
  },
  {
    id: 'wall-count-line-width',
    term: 'Walls and line width',
    tags: ['fem', 'materials', 'setup'],
    question: 'How does the app account for my wall count and line width?',
    body: 'Wall count times line width gives the modeled perimeter thickness. Three 0.42 mm lines give about 1.26 mm of dense wall. The thickness is measured within each printed layer, so a side wall keeps that in-plane thickness even when the part is tilted relative to the build direction.',
    technical:
      'For a surface normal m and layer normal n, the perimeter band is wall × sqrt(1 − (m·n)²). Flat top/bottom faces have no perimeter band; their dense material is assigned by the skin rules.',
    seeAlso: ['print-configuration', 'skin-layers'],
  },
  {
    id: 'skin-layers',
    term: 'Top and bottom skins',
    tags: ['fem', 'materials', 'setup'],
    question: 'How does the app account for my top and bottom skin layers?',
    body: 'Top and bottom layer counts times layer height give the skin thickness. Five 0.2 mm layers make 1.0 mm of dense material. Zero is allowed: it means that side is exposed infill rather than a solid skin.',
    technical:
      'Skin assignment is recomputed for each run from the saved build direction. Interior sample points are classified as top or bottom skin when a ray along the build direction crosses the printed surface within the corresponding skin thickness.',
    seeAlso: ['print-configuration', 'wall-count-line-width', 'choosing-mesh-size'],
  },
  {
    id: 'infill-percent',
    term: 'Infill percentage',
    tags: ['fem', 'materials', 'setup'],
    question: 'How does the app turn my infill percentage into core stiffness?',
    body: 'Infill percentage describes how much sparse material the slicer asks for, not a straight percentage of solid stiffness—a 20% lattice is much softer than 20% of a solid block because its infill lines bend and its load paths are indirect. The app converts your entered percentage into a reduced effective core stiffness. This is separate from the material density used to calculate weight.',
    technical:
      'The entered percentage is converted to a volume fraction ρ. The current gyroid core uses ρ^1.6 times the printed layer stiffness as an assumed effective modulus. The saved run records both the entered percentage and the derived core moduli.',
    seeAlso: ['print-configuration', 'infill-pattern', 'density'],
  },
  {
    id: 'infill-pattern',
    term: 'Infill pattern',
    tags: ['fem', 'materials', 'setup'],
    question: 'How does the app account for gyroid or grid infill?',
    body: 'Gyroid uses curved, interconnected sheets; grid uses straight crossing lines. They can put material in very different places relative to a wall or load, so equal percentages do not imply equal stiffness. The app uses a fast effective-stiffness approximation for each pattern rather than generating the actual toolpaths.',
    technical:
      'Gyroid is modeled as a near-isotropic sheet lattice with whole-tensor density scaling. Grid is modeled as two stretch-dominated vertical wall families with directional rule-of-mixtures constants. Neither model includes explicit extrusion-line geometry, wall bending, or toolpath defects.',
    seeAlso: ['print-configuration', 'infill-percent', 'near-wall-correction'],
  },
  {
    id: 'cavity-treatment',
    term: 'Hollowed-export cavity',
    tags: ['fem', 'materials', 'setup'],
    question: 'How does the app handle a cavity in my hollowed export?',
    body: 'If you exported a part with an enclosed cavity, this choice controls only the space inside that void. “Model the void as sparse infill” creates a conformal core volume on the existing cavity surface. “Leave the void empty” removes it from the calculation mesh. The surrounding CAD wall is dense material; its thickness should agree with your wall count and line width.',
    technical:
      'Cavity faces bound the generated core without offsets or Booleans. Loads or supports on a filled cavity face are rejected. The run records cavity count, volume, measured CAD wall thickness, and whether that thickness matches the entered perimeter width.',
    seeAlso: ['print-configuration', 'wall-count-line-width'],
  },
  {
    id: 'near-wall-correction',
    term: 'Experimental wall-support correction',
    tags: ['fem', 'materials', 'setup'],
    question: 'Why does the app adjust gyroid stiffness near walls?',
    body: 'This opt-in gyroid calibration softens the infill core near planar and concave walls, where the simple continuum core otherwise braces the wall too strongly. The softening fades over 4 mm and reduces smoothly on convex walls. It changes only the infill contribution, not the printed wall, skins, density, or entered infill percentage. It is an empirical wall-support estimate, not a toolpath or contact simulation.',
    technical:
      'Signed curvature is estimated in the printed-layer plane from neighboring mesh-facet normals. The core tensor multiplier is 0.482 at the inner perimeter and ramps linearly to 1.0. Four bounded correction bins are combined with the shell-fraction bins. Unavailable curvature uses baseline stiffness and is recorded as fallback evidence.',
    seeAlso: ['print-configuration', 'infill-pattern', 'layer-aware-material', 'print-bed-face'],
  },
  {
    id: 'datasheet-choice',
    seeAlso: ['yield-reference'],
    term: 'Choose values from data sheet',
    tags: ['fem', 'materials', 'setup'],
    question: 'Where do the offered numbers come from?',
    body: 'Material presets retain published values with their source and test conditions. This picker lets you choose which value to use for each property or reference. For stiffness, you might choose a tensile or bending modulus; for a strength reference, you might choose a within-layer or through-layer value. A multiplier and your print assumptions travel with the choice.',
    technical:
      'Source property, orientation, test conditions, document identity, factor, and resulting value are retained in the material snapshot and report. A strength reference chosen this way remains a comparison threshold, not a measured yield; direct numeric edits replace the source attribution with a manual-input record.',
  },
  {
    id: 'density',
    term: 'Density',
    unit: 'kg/m³',
    tags: ['materials', 'units'],
    question: 'Why does the material need a density?',
    body: 'Density turns volume into weight. It matters when you include the part’s own weight in a structural study.',
    technical:
      'Structural self-weight applies ρg per unit volume opposite study up. Typical printed plastics are roughly 1000–1400 kg/m³; air at sea level is about 1.2 kg/m³.',
  },

  // --- More structural setup --------------------------------------------
  {
    id: 'plasticity',
    shortDefinition: 'Permanent local strain at full load',
    seeAlso: ['yield-onset', 'yield-reference', 'large-deflection'],
    term: 'Yielding (plasticity)',
    tags: ['fem', 'materials', 'setup', 'solver'],
    question: 'What if my part stays bent after I remove the load?',
    body: 'The elastic calculation treats the material as a perfect spring: unload it and everything returns. When yielding is enabled in CalculiX and the material has a hardening curve, stress follows that curve beyond yield. The run also reports the permanent strain that would remain. Use it to see whether a clip or bracket keeps a permanent bend. It is an estimate from a simplified curve rather than measured test data, and it does not model cracking or layer separation.',
    technical:
      'CalculiX *PLASTIC: isotropic von Mises plasticity with the material’s saved hardening curve (yield stress versus equivalent plastic strain pairs). The result field Permanent strain shows the equivalent plastic strain at full load as a percentage — the shape change that would not recover. Hardening is isotropic even for layer-aware elasticity, where CalculiX admits at most a single linear hardening slope; preset curves are documented estimates derived from datasheet tensile strength and elongation, not measured curves.',
  },
  {
    id: 'large-deflection',
    term: 'Account for large bending',
    tags: ['fem', 'setup', 'solver'],
    question: 'What if my part bends a lot under load?',
    body: 'The ordinary calculation assumes deflections are small. If a clip or arm bends through a large angle, this CalculiX option recalculates the force balance on the bent shape. It can combine with a print-bed direction and with yielding; without yielding it is still elastic — it does not predict snapping or permanent set on its own.',
    technical:
      'CalculiX geometric nonlinearity (NLGEOM) updates equilibrium on the deformed geometry while loads keep their original direction. Layer-aware local material axes rotate with the material under NLGEOM. Combined with plasticity, strain is split into elastic and permanent parts; without it, material behavior remains linear elastic and the yield reference stays a comparison, not a plasticity law.',
  },
  {
    id: 'workers',
    term: 'Worker threads / processes',
    tags: ['setup', 'solver'],
    question: 'How much of my computer should it use?',
    body: 'More workers can speed up meshing and solving, but only up to the capacity of your computer. The default is a sensible share of a typical desktop; lowering it keeps your computer responsive during a long run.',
    technical: 'Worker count sets Gmsh meshing threads and the CalculiX solver thread budget.',
  },
  {
    id: 'coordinate-frame',
    term: 'Study directions (up is +Z)',
    tags: ['viewing', 'setup'],
    question: 'Which way is up, and does rotating the view change the load directions?',
    body: 'Every new study treats model +Z as up: gravity and vertical loads act toward −Z. Turning the camera never turns the physics. Saved runs keep whatever direction they were created with.',
    technical:
      'Onshape-style world frame: +Z up, XY top, XZ front, YZ right. Legacy +Y-up runs retain their recorded study_up and are labeled accordingly.',
    seeAlso: ['part-groups'],
  },

  // --- More structural results & viewer ---------------------------------
  {
    id: 'movement-field',
    shortDefinition: 'Distance moved under the load',
    seeAlso: ['exaggeration'],
    term: 'Movement',
    unit: 'mm',
    tags: ['fem', 'results'],
    question: 'How far does any point actually move?',
    body: 'The total distance each point of the part is predicted to shift under the load. Real values are often fractions of a millimeter — use the exaggeration control to see the shape of the bending, and the number itself to judge the part.',
    technical:
      'Displacement magnitude |u| in millimeters from the solved nodal displacement field. Exaggeration scales only the drawing; reported values and marker positions always use true coordinates.',
  },
  {
    id: 'strain-norm',
    shortDefinition: 'Combined local stretching and squeezing',
    term: 'Strain tensor norm',
    tags: ['fem', 'results'],
    question: 'What does this local deformation value represent?',
    body: 'This detailed view combines local stretching and squeezing into one index. Use it to inspect how deformation is distributed or to compare two designs; it is not a percent-stretch reading.',
    technical:
      'A scalar norm of the small-strain tensor computed from the displacement gradients. It is deliberately not presented as percent stretch; enable it from the technical details when a single deformation index helps a comparison.',
  },
  {
    id: 'peak-markers',
    term: 'Peak markers & locate buttons',
    tags: ['viewing', 'results'],
    question: 'Where exactly is the worst spot?',
    body: 'Colored markers flag the largest movement and the highest stress, with labels you can toggle individually. Locate buttons swing the view to a marker without you hunting for it. Markers sit on the original, unbent shape.',
    technical:
      'Markers use original model coordinates so exaggeration never misplaces them. Built-in solver stress markers sit at the peak sample; CalculiX markers sit at the center of the element containing the peak integration-point sample.',
  },
  {
    id: 'hover-probe',
    term: 'Hover probe',
    tags: ['viewing', 'results'],
    question: 'What is the value right here?',
    body: 'Point at the surface to read the approximate value under the cursor — a quick sanity check without opening any panel.',
    technical:
      'The probe interpolates the displayed nodal field on the surface under the pointer. Values at nodes are smoothed from element means, so probe readings are approximate and can differ from raw solver peaks.',
  },
  {
    id: 'depth-shading',
    term: 'Depth shading',
    tags: ['viewing'],
    question: 'Why do flat faces look slightly different shades?',
    body: 'A gentle light-and-shadow effect that reveals face angles and holes. Turn it off when you want colors to match the legend exactly, for example when comparing screenshots.',
    technical:
      'Depth shading applies view-dependent lighting over the result colors. Disabling it renders flat field colors that correspond directly to the color scale.',
  },
  {
    id: 'original-outline',
    term: 'Original outline',
    tags: ['viewing'],
    question: 'What was the shape before it bent?',
    body: 'A see-through ghost of the unloaded part, so you can compare the bent result against the original shape at a glance.',
    technical:
      'The undeformed surface rendered as a non-occluding overlay. It does not hide leader lines or markers and is never mistaken for a second solid.',
  },
  {
    id: 'calculation-mesh-overlay',
    term: 'Calculation mesh overlay',
    tags: ['viewing', 'meshing'],
    question: 'What grid did the calculation actually use?',
    body: 'Shows the element edges the solver worked on. A quick look tells you whether a suspicious peak sits on one tiny element — a hint that refining there is worthwhile.',
    seeAlso: ['choosing-mesh-size', 'minimum-mesh-quality'],
    technical:
      'The surface faces of the tetrahedral result mesh drawn as an overlay. Mesh-sensitive peaks at sharp corners or ideal supports deserve a refined-mesh comparison before driving a decision.',
  },
  {
    id: 'distance-references',
    term: 'Distance references & scale bar',
    tags: ['viewing'],
    question: 'How big is that feature on screen?',
    body: 'A calibrated grid or edge ticks, plus an independent scale bar, in mm, cm, m, or inches. They measure the view so you can eyeball sizes in screenshots and exports.',
    technical:
      'View-plane measurements: perspective views calibrate at the model center, and dense grids label a multiple of the requested spacing. Captures, pins, and report images include the configured references.',
  },
  {
    id: 'preview-bending',
    term: 'Preview bending',
    tags: ['viewing', 'results'],
    question: 'Is that animation real motion?',
    body: 'No — it is a gentle illustration that flexes the single solved shape back and forth so the bending pattern is easier to see. It is not a video of the part over time and says nothing about impacts or vibration.',
    technical:
      'The preview interpolates between the undeformed shape and the static solution at the chosen exaggeration. It is explicitly illustrative; no dynamic or time-dependent analysis is performed.',
  },
  {
    id: 'pdf-report',
    term: 'PDF report',
    tags: ['fem', 'results'],
    question: 'How do I keep or share this study?',
    body: 'View report builds a finished PDF — plain-language findings first, setup and technical record after — and opens it in a new tab. Save or print it with your browser’s ordinary controls. A copy is also kept in the run folder.',
    technical:
      'The report captures the current view, run inputs, material sources and assumptions, key numbers, and diagnostics, and is archived as report.pdf alongside the run’s raw inputs, geometry, mesh, fields, and logs.',
  },

  // --- General app --------------------------------------------------------
  {
    id: 'run-history',
    term: 'Run history',
    tags: ['results', 'library'],
    question: 'Where did my calculation go?',
    body: 'Every run is saved on this computer with its inputs, geometry, mesh, logs, and results. Closing the browser never stops a calculation; reopen a run from its history or the Library anytime.',
    technical:
      'Runs live under data/ with immutable input snapshots and run details (solver version, executable hash, worker counts). Display changes never rerun a solver, and archived raw files support later postprocessing such as Detailed Analysis.',
  },
  // --- Solver & run progress --------------------------------------------
  {
    id: 'library-archive',
    term: 'Archive & delete',
    tags: ['library'],
    question: 'How do I tidy up without losing work?',
    body: 'Archive hides items from the normal pickers but keeps every file and reference working — the safe cleanup. Delete is permanent, warns you about what is used where, and only removes the folders you selected.',
    technical:
      'Archive stores organization metadata in library.json sidecars and reclaims no disk space. Deletion stops active workers first, removes only selected resource folders, and marks deleted run references inside studies; archived items stay reachable through existing study references and the Archive view.',
  },
  {
    id: 'progress-dashboard',
    term: 'Progress dashboard',
    tags: ['progress', 'viewing'],
    question: 'What am I watching while it calculates?',
    body: 'A live readout of the running job: what stage it is in, how the error measures are trending, and any warnings. Closing the page never stops the calculation — the dashboard is a window onto the job, not the job itself.',
    technical:
      'The dashboard polls the worker’s log and monitor files; the worker runs independently of the browser. Checkpoint, finish, and cancel actions act on the worker; opening a checkpoint results view does not disturb the source calculation.',
  },
  {
    id: 'solver-phases',
    term: 'Solver status messages',
    tags: ['fem', 'solver', 'progress'],
    question: 'Why does the solver status show phases instead of a single completion percentage?',
    body: 'The stages take very different amounts of time—factorizing the stiffness matrix can take far longer than the work that follows. The status reports the solver’s current activity (meshing, ordering, factorizing, solving, or calculating stresses) because stage completion does not translate into a reliable overall percentage.',
    technical:
      'Structural phases are mapped from real CalculiX log lines (matrix structure, PaStiX symbolic/numeric factorization, refinement, stress calculation); meshing distinguishes the HXT and Netgen optimization phases. A stuck phase with no log growth is the signal to check the worker log, not a fake progress fraction.',
  },
  {
    id: 'log-activity',
    term: 'Last log activity',
    tags: ['progress'],
    question: 'It says nothing new for a while — is it stuck?',
    body: 'Usually not: the solver can buffer its output or grind through a slow step quietly. The dashboard flags it only when the silence lasts several normal iterations. Check that your computer isn’t busy or out of memory before deciding to stop.',
    technical:
      'The flag raises when the solver log’s modification age exceeds the larger of 5 minutes or four recent-iteration intervals. Slow solves and buffered output are common benign causes; the raw worker log is the source of truth.',
  },
  {
    id: 'equilibrium-checks',
    term: 'Equilibrium checks',
    tags: ['fem', 'solver', 'results'],
    question: 'Do all the forces and twists balance?',
    body: 'For a stationary part, all the pushes and twists must balance. Opposite sides of a squeezed pin can balance each other even when the grip is strong. This check alone cannot tell you whether the fit is realistic. Numerical checks show any leftover mismatch as a percentage (with tiny rounding dust below 0.01% collapsed to <0.01%; hover any number to see the exact solver value). Text color signals how much attention to give it: green (< 0.01%) means the bookkeeping balances cleanly; amber (0.01% to 0.1%) is a small measurable gap worth a quick look before relying on fine numbers; red (0.1% or higher) means investigate your setup before trusting the results.',
    whenExpected: 'Green (< 0.01%) is normal on well-restrained elastic, plastic, and contact runs. Amber readings (0.01% to 0.5%) can legitimately appear on shaft-bearing gap contact runs, heavy frictional sliding, or tiny total loads where normal solver rounding is a larger fraction of the load.',
    howToCheck: 'Compare Applied load/torque against Support reaction in Load resultants to see which axis is off. If a run lands in amber or red: check whether a fixed support shares an edge with a bonded connection (CalculiX drops reactions on overconstrained tie/fixed edges — move the support clear of the bonded seam), verify no body can slide or rock freely, and review solver.log / attempt history for cutbacks or unconverged contact increments.',
    technical:
      'Relative force balance is ||F_applied + F_reaction|| / ||F_applied||; relative moment balance divides ||M_applied + M_reaction|| by the characteristic moment scale (applied torque or force × model span). Absolute moment balance error is reported in N·mm (values below 0.01 N·mm display as <0.01). CalculiX rejects runs above 0.1% force imbalance or 0.1% moment imbalance (0.5% for shaft-bearing contact).',
  },
  {
    id: 'load-resultants',
    term: 'Load resultants',
    tags: ['fem', 'solver', 'results'],
    question: 'Did the solver apply the load where and how I intended?',
    body: 'Load resultants add forces with their directions. Squeeze a ring evenly and the pushes cancel. For the effort it takes, look at the opposing reaction under Prescribed displacement or the total normal force under Seated fit. They report total force (N), any applied torque (N·mm), the X/Y/Z center of the loaded area, and the opposing support reaction moment. Tiny floating-point noise is shown as 0 for readability; hover any block to see the exact unrounded X, Y, and Z values.',
    whenExpected: 'On a symmetric load, off-axis components should read 0, the loaded area center should match the face(s) you picked, and Support reaction moment should mirror Applied torque (same magnitude, opposite signs).',
    howToCheck: 'Verify the total magnitude and X/Y/Z signs match your intended pull direction and that Loaded area center sits on the right face. If an axis is flipped or off-center, reopen the setup in Copy to Draft and check the selected load faces and direction vector.',
    technical:
      'Resultant force sums nodal loads over each load’s faces; applied torque sums r × f about the model origin; loaded area center is the area-weighted centroid of the loaded faces. Components below 1e-4 (or 1e-5 × vector magnitude) display as 0 while full-precision values remain in the hover tooltip and saved summary.',
    seeAlso: ['equilibrium-checks', 'load-support-markers'],
  },
  {
    id: 'camera-controls',
    term: 'Camera controls',
    tags: ['viewing'],
    question: 'How do I move around the model?',
    body: 'Drag to orbit (including past the poles), scroll to zoom, right-drag to pan. The camera pad offers gentle 15° nudges, straight-on X/Y/Z views, and Center model to find your part again. Moving the camera never changes a load, a support, or a saved result.',
    technical:
      'All 3D viewboxes share the structural workbench camera pad; orthographic analysis and comparison viewers pan at a fixed 1:1 screen-space gain. Camera orientation is a saved preference per model and is kept strictly separate from study coordinates.',
  },
  {
    id: 'analysis-regions',
    term: 'Ways to pick a region',
    tags: ['fem', 'results'],
    question: 'How do I inspect results for a specific region of the model?',
    body: 'Click faces to group them, draw a sphere around the peak stress by radius, project faces through the whole part, or bound a region between planes. Each way answers a different question — "this surface," "near the worst spot," "all the material behind these faces."',
    technical:
      'Surface regions are unions of CAD faces with area-weighted statistics; internal regions select whole elements by center from archived integration-point data and report volume-weighted statistics. Editing a region invalidates prior statistics until the next inspection — no solver run is repeated.',
  },
  {
    id: 'material-reference-points',
    term: 'Material reference points',
    tags: ['fem', 'materials', 'results'],
    question: 'How does the stress in my part compare with the strengths on a material datasheet?',
    body: 'Add several published strengths — tensile, bending, within-layer, through-layer — and see the selected peak, internal peak, and whole-part peak as percentages of each. One number, several measuring sticks.',
    technical:
      'Reference points are stored per run in this browser and never modify the simulation. References borrowed from other materials are identified as such; a percentage is a contextual comparison, not an inferred material law or fatigue limit.',
  },
];

// Legend summaries live with their full glossary definitions to prevent copy drift.
const resultTerms = {
  displacement: 'movement-field',
  von_mises: 'material-stress',
  strain: 'strain-norm',
  layer_opening: 'layer-opening',
  layer_shear: 'layer-shear',
  layer_demand: 'layer-demand',
  yield_demand: 'yield-onset',
  plastic_strain: 'plasticity',
};
const shortDefinitions = new Map(TERMS.map((term) => [term.id, term.shortDefinition || '']));
export function resultFieldDescription(field) {
  return shortDefinitions.get(resultTerms[field]) || '';
}
