import * as THREE from 'three';

export const palettes = Object.create(null);
export let catalogRevision = '';
export let paletteErrors = [];
const cache = new Map();
let loading;

function validateDefinition(definition) {
  const allowed = new Set([
    'schema_version',
    'id',
    'name',
    'order',
    'color_space',
    'linear_rgb',
    'description',
    'source',
    'editor',
    'revision',
  ]);
  if (definition && Object.keys(definition).some((key) => !allowed.has(key)))
    throw Error('Unknown palette fields: ' + definition.id);
  const editor = definition?.editor;
  if (
    !definition ||
    definition.schema_version !== 1 ||
    !/^[a-z][a-z0-9_-]{0,63}$/.test(definition.id) ||
    typeof definition.name !== 'string' ||
    !definition.name.trim() ||
    definition.name.length > 120 ||
    !Number.isInteger(definition.order ?? 0) ||
    Math.abs(definition.order ?? 0) > 100000 ||
    (definition.description !== undefined &&
      (typeof definition.description !== 'string' || definition.description.length > 2000)) ||
    (definition.source !== undefined &&
      (!definition.source ||
        Array.isArray(definition.source) ||
        typeof definition.source !== 'object' ||
        Object.values(definition.source).some(
          (value) => typeof value !== 'string' || value.length > 2000,
        ))) ||
    (editor !== undefined &&
      (!editor ||
        editor.version !== 1 ||
        !['preserve', 'oklab-ramp'].includes(editor.mode) ||
        !Array.isArray(editor.swatches) ||
        editor.swatches.length < 2 ||
        editor.swatches.length > 4096 ||
        editor.swatches.some(
          (hex) => typeof hex !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hex),
        ))) ||
    definition.color_space !== 'linear-srgb' ||
    !Array.isArray(definition.linear_rgb) ||
    definition.linear_rgb.length < 2 ||
    definition.linear_rgb.length > 4096 ||
    definition.linear_rgb.some(
      (rgb) =>
        !Array.isArray(rgb) ||
        rgb.length !== 3 ||
        rgb.some((c) => typeof c !== 'number' || !Number.isFinite(c) || c < 0 || c > 1),
    ) ||
    !/^[a-f0-9]{64}$/.test(definition.revision)
  )
    throw Error('Invalid palette definition: ' + (definition?.id || 'unknown'));
  return Object.freeze({
    ...definition,
    linear_rgb: Object.freeze(definition.linear_rgb.map((rgb) => Object.freeze([...rgb]))),
  });
}

// Atomically publish a validated catalog. Existing resolved tables stay immutable.
export function installPalettes(catalog) {
  if (catalog?.schema_version !== 1 || !Array.isArray(catalog.palettes))
    throw Error('Unsupported palette catalog.');
  const next = Object.create(null);
  for (const raw of catalog.palettes) {
    const definition = validateDefinition(raw);
    if (next[definition.id]) throw Error('Duplicate palette id: ' + definition.id);
    next[definition.id] = definition;
  }
  for (const id of Object.keys(palettes)) delete palettes[id];
  Object.assign(palettes, next);
  catalogRevision = catalog.revision;
  paletteErrors = catalog.errors || [];
  const validKeys = new Set(
    Object.values(next).map((definition) => definition.id + ':' + definition.revision),
  );
  for (const key of cache.keys()) if (!validKeys.has(key)) cache.delete(key);
  return palettes;
}

async function fileCatalog() {
  const { readdir, readFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const roots = [
    new URL('../palettes/available/', import.meta.url),
    new URL('../data/palettes/available/', import.meta.url),
  ];
  const definitions = [],
    errors = [],
    seen = new Set(),
    duplicates = new Set();
  for (const root of roots) {
    let files;
    try {
      files = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!file.name.endsWith('.json')) continue;
      try {
        if (!file.isFile()) throw Error('Palette must be a regular file.');
        const text = await readFile(new URL(file.name, root), 'utf8');
        if (text.length > 2000000) throw Error('Palette file is too large.');
        const definition = JSON.parse(text);
        const digest = createHash('sha256').update('palette-v1\0' + definition.id + '\0');
        for (const rgb of definition.linear_rgb) {
          const bytes = Buffer.alloc(24);
          rgb.forEach((c, i) => bytes.writeDoubleBE(c, i * 8));
          digest.update(bytes);
        }
        definition.revision = digest.digest('hex');
        validateDefinition(definition);
        if (seen.has(definition.id)) {
          duplicates.add(definition.id);
          throw Error('Duplicate palette id: ' + definition.id);
        }
        seen.add(definition.id);
        definitions.push(definition);
      } catch (error) {
        errors.push({ file: file.name, message: error.message });
      }
    }
  }
  const available = definitions
    .filter((d) => !duplicates.has(d.id))
    .sort(
      (a, b) =>
        (a.order || 0) - (b.order || 0) ||
        a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
        a.id.localeCompare(b.id),
    );
  return {
    schema_version: 1,
    revision: createHash('sha256').update(JSON.stringify(available)).digest('hex'),
    palettes: available,
    errors,
  };
}

export async function loadPalettes({ refresh = false } = {}) {
  if (!refresh && Object.keys(palettes).length) return palettes;
  if (loading) return loading;
  loading = (async () => {
    const isNode = typeof process !== 'undefined' && !!process.versions?.node;
    let catalog;
    if (isNode) catalog = await fileCatalog();
    else {
      const response = await fetch('/api/palettes', { cache: 'no-store' });
      if (!response.ok) throw Error('Cannot load palette catalog (' + response.status + ').');
      catalog = await response.json();
    }
    return installPalettes(catalog);
  })();
  try {
    return await loading;
  } finally {
    loading = undefined;
  }
}

export function resolvePalette(reference) {
  const id = typeof reference === 'string' ? reference : reference?.id;
  const definition = palettes[id];
  if (!definition)
    throw Error('Palette ' + String(id) + ' is unavailable. Select an available palette.');
  if (reference?.revision && definition.revision !== reference.revision)
    throw Error('Palette definition changed. Refresh and select the current palette.');
  return definition;
}
export function paletteReference(reference) {
  const definition = resolvePalette(reference);
  return { id: definition.id, revision: definition.revision };
}
export function paletteRevision(reference) {
  return resolvePalette(reference).revision;
}
export function paletteStops(reference) {
  const definition = resolvePalette(reference);
  const key = definition.id + ':' + definition.revision;
  if (!cache.has(key))
    cache.set(
      key,
      definition.linear_rgb.map((rgb, i, all) => ({
        position: i / (all.length - 1),
        color: new THREE.Color().setRGB(...rgb),
      })),
    );
  return cache.get(key);
}
export function samplePalette(stops, value) {
  const t = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  const p = t * (stops.length - 1),
    i = Math.min(stops.length - 2, Math.floor(p));
  return stops[i].color.clone().lerp(stops[i + 1].color, p - i);
}
export function paletteSamples(stops) {
  return Array.from({ length: 257 }, (_, i) => ({
    position: i / 256,
    hex: '#' + samplePalette(stops, i / 256).getHexString(),
  }));
}
export function paletteCss(stops) {
  return (
    'linear-gradient(90deg,' +
    paletteSamples(stops)
      .map((s) => s.hex + ' ' + s.position * 100 + '%')
      .join(',') +
    ')'
  );
}
export function mappedPaletteStops(
  reference,
  { paletteMin = 0, paletteMax = 1, inverted = false } = {},
) {
  const source = paletteStops(reference);
  if (paletteMin === 0 && paletteMax === 1 && !inverted) return source;
  const low = Math.max(0, Math.min(0.9999, Number.isFinite(paletteMin) ? paletteMin : 0));
  const high = Math.max(low + 0.0001, Math.min(1, Number.isFinite(paletteMax) ? paletteMax : 1));
  return Array.from({ length: 257 }, (_, i) => ({
    position: i / 256,
    color: samplePalette(source, low + (high - low) * (inverted ? 1 - i / 256 : i / 256)),
  }));
}
export function scalePosition(value, minimum = 0, maximum = 1) {
  return Number.isFinite(value) && maximum > minimum
    ? Math.max(0, Math.min(1, (value - minimum) / (maximum - minimum)))
    : 0;
}
export function recolorPaletteAttribute(
  attribute,
  values,
  { palette, minimum = 0, maximum = 1, paletteWindow } = {},
) {
  const stops = mappedPaletteStops(palette, paletteWindow);
  for (let i = 0; i < values.length; i++) {
    const color = samplePalette(stops, scalePosition(values[i], minimum, maximum));
    attribute.setXYZ(i, color.r, color.g, color.b);
  }
  attribute.needsUpdate = true;
  return attribute;
}

// Node functional tests use the real files without starting an HTTP server.
if (typeof process !== 'undefined' && process.versions?.node) await loadPalettes();
