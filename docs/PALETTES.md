**Unified palette files**

The palette registry discovers JSON files in `palettes/available/` and
`data/palettes/available/`. Every browser workbench uses those
same definitions. Add, edit, or remove a file, then reload the page or request a
catalog refresh. No JavaScript imports, hard-coded ID list, generated aggregate,
or server restart is needed. Directory discovery is independent of the shell's
working directory. Live filesystem watching is not required.

`palettes/archived/` preserves the three novelty palettes in the same validated
format. Archived files are excluded from runtime discovery. Moving one into an
available directory enables it without conversion. Do not copy it into two
available directories: duplicate IDs exclude every conflicting definition.

A complete minimal file:

```json
{
  "schema_version": 1,
  "id": "custom_ice",
  "name": "Custom ice",
  "order": 100,
  "color_space": "linear-srgb",
  "linear_rgb": [[0, 0.02, 0.1], [0.6, 0.9, 1]],
  "description": "A dark blue to pale cyan scale.",
  "source": { "title": "Personal palette" }
}
```

The filename is for organization; `id` is the identity. IDs use 1–64 lowercase
letters, digits, underscores or hyphens, beginning with a letter. A name contains
1–120 characters. `order` is an optional integer from -100000 to 100000, defaulting
to zero; equal orders sort by name and then ID. `linear_rgb` contains 2–4096 RGB
triples, with finite channel values from zero to one. These are **linear-light**
values, not display hex values. Samples are evenly spaced from zero to one. The
runtime interpolates between adjacent samples in linear light and clamps scalar
coordinates to the endpoints. Nonfinite scalar values map to the zero endpoint.
Degenerate numeric ranges likewise map to zero. Palette files have a 2 MB limit.
Description and string-valued source metadata are optional. Unknown fields and
unsupported schemas are rejected with a file-specific catalog error.

The catalog is `/api/palettes`; definitions are resolved by stable ID and content
revision. Revisions are derived by the registry, not stored in files. Editing colors
changes the definition revision; editing a name or order changes the catalog revision
without changing its color revision. A refresh publishes a validated catalog snapshot
atomically. Malformed files do not prevent unrelated valid palettes from loading.
Resolved data are detached from registry-owned records, and caches are bounded to
the current catalog or active rendering transactions.

**Authoring and the color contract**

`web/palette-authoring.js` exports `compilePaletteRecipe({version, mode, swatches})`.
`swatches` contains six-digit display hex colors. Version 1 supports:

- `preserve`: decode those colors into the authoritative linear RGB table.
- `oklab-ramp`: retain their hue/chroma trajectory while applying the app's dark-to-light
  Oklab ramp and gamut reduction, producing 257 canonical samples.

An optional `editor` field stores that recipe with the file. Browser and Python
renderers read only `linear_rgb`; they never independently run or reinterpret the
editing recipe. When authoring, compile and save the recipe and canonical table
together. Original retains seven anchors, the scientific maps retain all 256
published samples, and adapted thermal/novelty maps retain 257 resolved samples.

Three.js model buffers and canonical tables use linear sRGB. CSS and canvas legends require display sRGB. The output transform uses
the same piecewise conversion as Three.js ColorManagement/WebGL:
`12.92*c` for `c <= 0.0031308`, otherwise `1.055*c^0.41666 - 0.055`.
Python's `linear_to_srgb` deliberately matches the renderer's exponent precision.
Avoid applying the transform twice. Integer legends may quantize by one channel
level; compare numeric float colors before quantization where possible.

Gradient crop/inversion, numeric min/max, units, and point visibility filters belong
to the workflow, not to a palette definition. An exact selected reference is
`{"id":"custom_ice","revision":"<derived SHA-256>"}`. Unknown or stale references
require an explicit selection of an available definition. No historical palette
store is maintained.

**Customization**

Local palette files use the same schema as bundled palettes. Place a definition in
`data/palettes/available/` and reload the page to use it. A client editor and write API
are follow-up features.

Scientific source metadata stays with each file. Rocket and Mako retain the Seaborn
v0.13.2 attribution and [license notice](../palettes/SEABORN-COLORMAP-LICENSE.md).

**Verification**

The [application baseline](../README.md#verification) checks the Original palette
endpoints as WebGL pixels on a saved stress field. For a palette change, verify the
affected samples or interpolation against known values. Use the browser when the
change affects the rendered colors or legend.
