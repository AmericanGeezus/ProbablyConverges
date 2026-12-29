// Adaptive screen-space contrast rims for measurement overlays.
//
// Original sweep Line/Mesh objects remain authoritative in the main scene. This
// module renders only transparent-core outline rings. A partitioned scene pass
// preserves native transparent ordering and depth while sampling a linear-color
// GPU texture of the background without the comb itself. No CPU pixel readback,
// per-station scene renders, or scene hooks are used.
import * as THREE from 'three';

export const ADAPTIVE_OUTLINE_TUNING = Object.freeze({
  outlineWidthCss: 0.72,
  dotOutlineWidthCss: 0.65,
  featherCss: 0.25,
  lineFeatherCss: 0.25,
  lineMaxOpacity: 0.42,
  datumOpacityScale: 0.75,
  sampleOffsetCss: 0.75,
  neighborhoodRadiusCss: 1.25,
  weakContrast: 1.25,
  sufficientContrast: 2.6,
  maxOpacity: 0.56,
  polarityTransitionOpacity: 0.22,
  darkColor: 0x0b1020,
  lightColor: 0xf8fafc,
});

const QUAD_POSITIONS = new Float32Array([
  -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0,
]);

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

function smoothstep(edge0, edge1, value) {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** Convert one sRGB channel (0..1) to linear light. */
export function adaptiveSrgbToLinear(value) {
  const c = clamp01(value);
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance for linear-light RGB channels (0..1). */
export function adaptiveRelativeLuminance(rgb) {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

/** WCAG contrast ratio for two linear-light RGB colors. */
export function adaptiveContrastRatio(a, b) {
  const la = adaptiveRelativeLuminance(a);
  const lb = adaptiveRelativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Pure counterpart of the fragment contrast policy, useful in Node tests.
 * @param {number[]} backgroundLinear Linear-light RGB.
 * @param {number[]} foregroundLinear Linear-light RGB.
 * @param {number} foregroundOpacity Effective foreground alpha.
 * @returns {{color: number[], opacity: number, polarity: 'light' | 'dark'}}
 */
export function adaptiveOutlineStyle(
  backgroundLinear,
  foregroundLinear,
  foregroundOpacity,
  tuning = ADAPTIVE_OUTLINE_TUNING,
) {
  const bg = backgroundLinear.map((value) => clamp01(value));
  const alpha = clamp01(foregroundOpacity);
  const fg = bg.map((value, index) => value + (clamp01(foregroundLinear[index]) - value) * alpha);
  const bgLuminance = adaptiveRelativeLuminance(bg);
  const fgLuminance = adaptiveRelativeLuminance(fg);
  const midLuminance = bgLuminance + (fgLuminance - bgLuminance) * 0.45;
  const dark = new THREE.Color(tuning.darkColor).toArray();
  const light = new THREE.Color(tuning.lightColor).toArray();
  const darkLum = adaptiveRelativeLuminance(dark);
  const lightLum = adaptiveRelativeLuminance(light);
  const darkRatio = (Math.max(midLuminance, darkLum) + 0.05) / (Math.min(midLuminance, darkLum) + 0.05);
  const lightRatio = (Math.max(midLuminance, lightLum) + 0.05) / (Math.min(midLuminance, lightLum) + 0.05);
  const lightWeight = smoothstep(-1.0, 1.0, lightRatio - darkRatio);
  const outlineRatio = darkRatio + (lightRatio - darkRatio) * lightWeight;
  const fgRatio =
    (Math.max(bgLuminance, fgLuminance) + 0.05) / (Math.min(bgLuminance, fgLuminance) + 0.05);
  const strength =
    1 - smoothstep(tuning.weakContrast, tuning.sufficientContrast, Math.min(fgRatio, outlineRatio));
  const crossover = smoothstep(0, 0.25, Math.abs(lightWeight - 0.5));
  const transition =
    tuning.polarityTransitionOpacity + (1 - tuning.polarityTransitionOpacity) * crossover;
  return {
    color: dark.map((c, i) => c + (light[i] - c) * lightWeight),
    opacity: strength * tuning.maxOpacity * alpha * transition,
    polarity: lightWeight >= 0.5 ? 'light' : 'dark',
  };
}

const OUTLINE_VERTEX_HEADER = `
uniform vec2 uViewportCss;
uniform float uPixelRatio;
uniform float uOutlineWidthCss;
varying vec3 vColor;
varying float vOpacity;
varying vec2 vPointPx;
`;

const OUTLINE_FRAGMENT_HEADER = `
uniform sampler2D uSceneTexture;
uniform float uHasSceneTexture;
uniform vec2 uViewportCss;
uniform float uPixelRatio;
uniform float uFeatherCss;
uniform float uLineFeatherCss;
uniform float uOutlineWidthCss;
uniform float uDotOutlineWidthCss;
uniform float uInset;
uniform float uMaxOpacity;
uniform float uLineMaxOpacity;
uniform float uSampleOffsetCss;
uniform float uNeighborhoodRadiusCss;
uniform float uWeakContrast;
uniform float uSufficientContrast;
uniform float uPolarityTransitionOpacity;
uniform vec3 uDarkColor;
uniform vec3 uLightColor;
uniform vec3 uFallbackBackground;
varying vec3 vColor;
varying float vOpacity;
varying vec2 vPointPx;

float adaptiveLuminance(vec3 rgb) {
  return dot(rgb, vec3(0.2126, 0.7152, 0.0722));
}

float contrast(float a, float b) {
  return (max(a, b) + 0.05) / (min(a, b) + 0.05);
}

vec3 localBackground(vec2 uv) {
  vec3 fallback = uFallbackBackground;
  if (uHasSceneTexture < 0.5) return fallback;
  vec3 sum = vec3(0.0);
  float alphaSum = 0.0;
  for (int i = 0; i < 9; i++) {
    float angle = float(i) * 0.78539816339;
    vec2 offset = vec2(cos(angle), sin(angle)) * uNeighborhoodRadiusCss / uViewportCss;
    vec4 sampleColor = texture2D(uSceneTexture, clamp(uv + offset, vec2(0.001), vec2(0.999)));
    sum += sampleColor.rgb * sampleColor.a;
    alphaSum += sampleColor.a;
  }
  vec3 averaged = alphaSum > 0.0001 ? sum / alphaSum : fallback;
  return clamp(mix(fallback, averaged, clamp(alphaSum / 9.0, 0.0, 1.0)), 0.0, 1.0);
}

vec4 adaptiveRim(vec2 uv, float distancePx, float coreRadiusPx, float outlineWidthPx,
  float featherPx, float maxOpacity) {
  float coverage;
  if (uInset > 0.5) {
    float innerRadiusPx = max(0.0, coreRadiusPx - outlineWidthPx);
    float inner = smoothstep(innerRadiusPx, innerRadiusPx + featherPx, distancePx);
    float outer = 1.0 - smoothstep(coreRadiusPx - featherPx, coreRadiusPx, distancePx);
    coverage = inner * outer;
  } else {
    float inner = smoothstep(coreRadiusPx, coreRadiusPx + featherPx, distancePx);
    float outer = 1.0 - smoothstep(coreRadiusPx + outlineWidthPx - featherPx,
      coreRadiusPx + outlineWidthPx, distancePx);
    coverage = inner * outer;
  }
  if (coverage < 0.004 || vOpacity < 0.001) discard;

  vec3 background = localBackground(uv);
  float bgLuminance = adaptiveLuminance(background);
  vec3 foreground = mix(background, vColor, vOpacity);
  float fgLuminance = adaptiveLuminance(foreground);
  float midLuminance = mix(bgLuminance, fgLuminance, 0.45);
  float darkLuminance = adaptiveLuminance(uDarkColor);
  float lightLuminance = adaptiveLuminance(uLightColor);
  float darkRatio = contrast(midLuminance, darkLuminance);
  float lightRatio = contrast(midLuminance, lightLuminance);
  float lightWeight = smoothstep(-1.0, 1.0, lightRatio - darkRatio);
  float outlineRatio = mix(darkRatio, lightRatio, lightWeight);
  float fgRatio = contrast(bgLuminance, fgLuminance);
  float strength = 1.0 - smoothstep(uWeakContrast, uSufficientContrast, min(fgRatio, outlineRatio));
  float crossover = smoothstep(0.0, 0.25, abs(lightWeight - 0.5));
  float transition = uPolarityTransitionOpacity + (1.0 - uPolarityTransitionOpacity) * crossover;
  // Gently tint the light rim toward a lifted version of the tooth's own hue
  // so dark-on-dark teeth stay colorful instead of washing out to gray-white.
  float fgPeak = max(max(vColor.r, vColor.g), max(vColor.b, 0.001));
  vec3 liftedFg = mix(vColor / fgPeak, vec3(1.0), 0.55);
  vec3 lightRim = mix(uLightColor, liftedFg, 0.35);
  vec3 outlineColor = mix(uDarkColor, lightRim, lightWeight);
  return vec4(outlineColor, strength * maxOpacity * vOpacity * transition * coverage);
}
`;

const LINE_VERTEX_SHADER =
  OUTLINE_VERTEX_HEADER +
  `
uniform float uCoreRadiusCss;
attribute vec3 aStart;
attribute vec3 aEnd;
attribute vec3 aColor;
attribute float aOpacity;
varying vec2 vStartPx;
varying vec2 vEndPx;

void main() {
  vec4 startClip = projectionMatrix * modelViewMatrix * vec4(aStart, 1.0);
  vec4 endClip = projectionMatrix * modelViewMatrix * vec4(aEnd, 1.0);
  float nearW = 0.0001;
  if (startClip.w < nearW && endClip.w < nearW) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = aColor;
    vOpacity = aOpacity;
    vPointPx = vec2(0.0);
    vStartPx = vec2(0.0);
    vEndPx = vec2(0.0);
    return;
  }
  if (startClip.w < nearW) startClip = mix(startClip, endClip, (nearW - startClip.w) / (endClip.w - startClip.w));
  if (endClip.w < nearW) endClip = mix(endClip, startClip, (nearW - endClip.w) / (startClip.w - endClip.w));

  vec2 startNdc = startClip.xy / startClip.w;
  vec2 endNdc = endClip.xy / endClip.w;
  vec2 startPx = (startNdc * 0.5 + 0.5) * uViewportCss;
  vec2 endPx = (endNdc * 0.5 + 0.5) * uViewportCss;
  vec2 deltaPx = endPx - startPx;
  float lengthPx = length(deltaPx);
  vec2 tangent = lengthPx < 0.0001 ? vec2(1.0, 0.0) : deltaPx / lengthPx;
  vec2 normal = vec2(-tangent.y, tangent.x);
  // Native THREE.Line is one DEVICE pixel wide; LineSegments2 passes its
  // half-width via uCoreRadiusCss so the rim wraps cleanly outside the stroke.
  float coreRadiusPx = uCoreRadiusCss > 0.0 ? uCoreRadiusCss : (1.0 / uPixelRatio);
  float outerRadiusPx = coreRadiusPx + uOutlineWidthCss;
  // Real teeth end flush at the datum spine. Only degenerate projected
  // segments need a cap extension so they remain visible as a small marker.
  float capExtensionPx = lengthPx < 0.001 ? outerRadiusPx : 0.0;
  float along = position.x * capExtensionPx;
  vec2 offsetPx = tangent * along + normal * position.y * outerRadiusPx;
  vec2 centerPx = mix(startPx, endPx, position.x * 0.5 + 0.5);
  vec4 clip = mix(startClip, endClip, position.x * 0.5 + 0.5);
  clip.xy += offsetPx * 2.0 / uViewportCss * clip.w;
  vColor = aColor;
  vOpacity = aOpacity;
  vPointPx = centerPx + offsetPx;
  vStartPx = startPx;
  vEndPx = endPx;
  gl_Position = clip;
}
`;

const LINE_FRAGMENT_SHADER =
  OUTLINE_FRAGMENT_HEADER +
  `
uniform float uCoreRadiusCss;
varying vec2 vStartPx;
varying vec2 vEndPx;

float segmentDistance(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 0.00001), 0.0, 1.0);
  return length(p - (a + ab * t));
}

void main() {
  float distancePx = segmentDistance(vPointPx, vStartPx, vEndPx);
  vec2 nearest = vStartPx + (vEndPx - vStartPx) *
    clamp(dot(vPointPx - vStartPx, vEndPx - vStartPx) /
    max(dot(vEndPx - vStartPx, vEndPx - vStartPx), 0.00001), 0.0, 1.0);
  vec2 radial = length(vPointPx - nearest) > 0.0001 ? normalize(vPointPx - nearest) : vec2(0.0);
  vec2 uv = vPointPx / uViewportCss + radial * uSampleOffsetCss / uViewportCss;
  float coreRadiusPx = uCoreRadiusCss > 0.0 ? uCoreRadiusCss : (1.0 / uPixelRatio);
  gl_FragColor = adaptiveRim(uv, distancePx, coreRadiusPx, uOutlineWidthCss,
    uLineFeatherCss, uLineMaxOpacity);
  #include <colorspace_fragment>
}
`;

const DOT_VERTEX_SHADER =
  OUTLINE_VERTEX_HEADER +
  `
uniform float uDotOutlineWidthCss;
attribute vec3 aCenter;
attribute float aRadiusWorld;
attribute float aRadiusPx;
attribute vec3 aColor;
attribute float aOpacity;
uniform float uWorldPerPixel;
uniform float uPerspective;
varying vec2 vCenterPx;
varying float vRadiusPx;

void main() {
  vec4 centerClip = projectionMatrix * modelViewMatrix * vec4(aCenter, 1.0);
  if (centerClip.w <= 0.0001) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = aColor;
    vOpacity = aOpacity;
    vPointPx = vec2(0.0);
    vCenterPx = vec2(0.0);
    vRadiusPx = 0.0;
    return;
  }
  vec2 centerPx = (centerClip.xy / centerClip.w * 0.5 + 0.5) * uViewportCss;
  float depthScale = uPerspective > 0.5 ? max(centerClip.w, 0.0001) : 1.0;
  float worldPerPixel = max(uWorldPerPixel * depthScale, 0.0000001);
  float radiusPx = aRadiusPx > 0.0 ? aRadiusPx : aRadiusWorld / worldPerPixel;
  float coreRadiusPx = max(radiusPx, 0.35 / uPixelRatio);
  float outerRadiusPx = coreRadiusPx + uDotOutlineWidthCss;
  vec2 offsetPx = position.xy * outerRadiusPx;
  vec4 clip = centerClip;
  clip.xy += offsetPx * 2.0 / uViewportCss * clip.w;
  vColor = aColor;
  vOpacity = aOpacity;
  vPointPx = centerPx + offsetPx;
  vCenterPx = centerPx;
  vRadiusPx = coreRadiusPx;
  gl_Position = clip;
}
`;

const DOT_FRAGMENT_SHADER =
  OUTLINE_FRAGMENT_HEADER +
  `
varying vec2 vCenterPx;
varying float vRadiusPx;

void main() {
  float distancePx = length(vPointPx - vCenterPx);
  vec2 radial = distancePx > 0.0001 ? (vPointPx - vCenterPx) / distancePx : vec2(0.0);
  vec2 uv = vPointPx / uViewportCss + radial * uSampleOffsetCss / uViewportCss;
  gl_FragColor = adaptiveRim(uv, distancePx, vRadiusPx, uDotOutlineWidthCss,
    uFeatherCss, uMaxOpacity);
  #include <colorspace_fragment>
}
`;

const BLIT_VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const BLIT_FRAGMENT_SHADER = `
uniform sampler2D uColorTexture;
uniform sampler2D uDepthTexture;
varying vec2 vUv;
void main() {
  gl_FragColor = texture2D(uColorTexture, vUv);
  gl_FragDepth = texture2D(uDepthTexture, vUv).r;
  #include <colorspace_fragment>
}
`;

function finiteBuffer(value, name) {
  if (!value || !Number.isFinite(value.length))
    throw new TypeError(name + ' must be an array-like numeric buffer.');
  return value;
}

function copyFinite(source, target, targetOffset, count, name, sourceOffset = targetOffset) {
  for (let i = 0; i < count; i++) {
    const value = Number(source[sourceOffset + i]);
    if (!Number.isFinite(value)) throw new TypeError(name + ' must contain only finite numbers.');
    target[targetOffset + i] = value;
  }
}

function makeInstanceGeometry(attributes, count) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(QUAD_POSITIONS.slice(), 3));
  for (const [name, itemSize, values] of attributes) {
    const attribute = new THREE.InstancedBufferAttribute(values, itemSize);
    attribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name, attribute);
  }
  geometry.instanceCount = count;
  return geometry;
}

/**
 * Create the reusable adaptive-outline pass. `group` lives in the main scene;
 * callers may give it the same world matrix as their model root. Ring coordinates
 * then remain in the original source/local frame.
 */
export function createAdaptiveContrastOutlines({
  renderer,
  scene,
  getBackground = () => '#101722',
  tuning = {},
} = {}) {
  if (!renderer || !scene) throw Error('createAdaptiveContrastOutlines needs renderer and scene.');
  const options = { ...ADAPTIVE_OUTLINE_TUNING, ...tuning };
  const group = new THREE.Group();
  group.name = 'adaptive-contrast-outlines';
  group.matrixAutoUpdate = false;
  scene.add(group);

  const resources = new Set();
  const drawingSize = new THREE.Vector2();
  const cssSize = new THREE.Vector2();
  const fallbackColor = new THREE.Color();
  const sharedUniforms = {
    uSceneTexture: { value: null },
    uHasSceneTexture: { value: 0 },
    uViewportCss: { value: new THREE.Vector2(1, 1) },
    uPixelRatio: { value: renderer.getPixelRatio() },
    uOutlineWidthCss: { value: options.outlineWidthCss },
    uDotOutlineWidthCss: { value: options.dotOutlineWidthCss },
    uFeatherCss: { value: options.featherCss },
    uLineFeatherCss: { value: options.lineFeatherCss },
    uSampleOffsetCss: { value: options.sampleOffsetCss },
    uNeighborhoodRadiusCss: { value: options.neighborhoodRadiusCss },
    uWeakContrast: { value: options.weakContrast },
    uSufficientContrast: { value: options.sufficientContrast },
    uMaxOpacity: { value: options.maxOpacity },
    uLineMaxOpacity: { value: options.lineMaxOpacity },
    uPolarityTransitionOpacity: { value: options.polarityTransitionOpacity },
    uDarkColor: { value: new THREE.Color(options.darkColor) },
    uLightColor: { value: new THREE.Color(options.lightColor) },
    uFallbackBackground: { value: new THREE.Color(options.darkColor) },
    uWorldPerPixel: { value: 1 },
    uPerspective: { value: 0 },
  };

  let target = null;
  let blitScene = null;
  let blitCamera = null;
  let blitMaterial = null;
  let blitGeometry = null;
  let disposed = false;

  function makeMaterial(vertexShader, fragmentShader, extraUniforms = { uInset: { value: 0 } }) {
    return new THREE.ShaderMaterial({
      uniforms: { ...sharedUniforms, ...extraUniforms },
      vertexShader,
      fragmentShader,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
      blending: THREE.NormalBlending,
    });
  }

  function registerHandle(geometry, material, renderOrder) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.renderOrder = renderOrder;
    mesh.frustumCulled = false;
    group.add(mesh);
    const handle = {
      mesh,
      dispose() {
        if (!resources.delete(handle)) return;
        group.remove(mesh);
        mesh.geometry?.dispose();
        material.dispose();
      },
    };
    resources.add(handle);
    return handle;
  }

  function createLineRing({
    positions = [],
    color = '#ffffff',
    opacity = 1,
    colors = null,
    coreRadiusCss = 0,
    renderOrder = 10.5,
    opacityScale = 1,
  } = {}) {
    let starts = new Float32Array(0);
    let ends = new Float32Array(0);
    let colorValues = new Float32Array(0);
    let opacityValues = new Float32Array(0);
    let count = 0;
    let capacity = 0;
    let geometry = null;
    const coreRadiusUniform = { value: Math.max(0, Number(coreRadiusCss) || 0) };
    const material = makeMaterial(LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER, {
      uInset: { value: 0 },
      uCoreRadiusCss: coreRadiusUniform,
    });
    const handle = registerHandle(new THREE.BufferGeometry(), material, renderOrder);
    const mesh = handle.mesh;
    const tint = new THREE.Color(color);
    const opacityScaleValue = Number.isFinite(opacityScale) ? clamp01(opacityScale) : 1;
    let lineOpacity = clamp01((Number.isFinite(opacity) ? opacity : 1) * opacityScaleValue);
    let initialized = false;

    function ensureCapacity(needed) {
      if (capacity > 0 && needed <= capacity) return;
      const nextCapacity = Math.max(1, needed, capacity * 2);
      const nextGeometry = makeInstanceGeometry(
        [
          ['aStart', 3, new Float32Array(nextCapacity * 3)],
          ['aEnd', 3, new Float32Array(nextCapacity * 3)],
          ['aColor', 3, new Float32Array(nextCapacity * 3)],
          ['aOpacity', 1, new Float32Array(nextCapacity)],
        ],
        0,
      );
      const previous = geometry;
      geometry = nextGeometry;
      mesh.geometry = geometry;
      previous?.dispose();
      starts = geometry.getAttribute('aStart').array;
      ends = geometry.getAttribute('aEnd').array;
      colorValues = geometry.getAttribute('aColor').array;
      opacityValues = geometry.getAttribute('aOpacity').array;
      capacity = nextCapacity;
    }

    function write() {
      for (const name of ['aStart', 'aEnd', 'aColor', 'aOpacity']) {
        geometry.getAttribute(name).needsUpdate = true;
      }
      geometry.instanceCount = count;
      mesh.visible = count > 0 && opacityValues.some((value) => value > 0.001);
    }

    handle.setPositions = (nextPositions, { preserveAppearance = true } = {}) => {
      const source = finiteBuffer(nextPositions, 'positions');
      if (source.length % 6 !== 0)
        throw new TypeError('positions must contain complete segment pairs.');
      const nextCount = source.length / 6;
      ensureCapacity(nextCount);
      const appearanceReset = !initialized || !preserveAppearance || nextCount !== count;
      for (let i = 0; i < nextCount; i++) {
        for (let component = 0; component < 3; component++) {
          const start = Number(source[i * 6 + component]);
          const end = Number(source[i * 6 + 3 + component]);
          if (!Number.isFinite(start) || !Number.isFinite(end)) {
            throw new TypeError('positions must contain only finite numbers.');
          }
          starts[i * 3 + component] = start;
          ends[i * 3 + component] = end;
        }
      }
      count = nextCount;
      if (appearanceReset) {
        for (let i = 0; i < count; i++) {
          colorValues.set(tint.toArray(), i * 3);
          opacityValues[i] = lineOpacity;
        }
      }
      initialized = true;
      write();
    };

    handle.setColors = (nextColors) => {
      const source = finiteBuffer(nextColors, 'colors');
      if (source.length === count * 6) {
        // Native LineSegments color attributes carry one RGB triplet per
        // endpoint. Rims are one instance per segment, so collapse each pair.
        for (let i = 0; i < count; i++) {
          copyFinite(source, colorValues, i * 3, 3, 'colors', i * 6);
        }
      } else if (source.length === count * 3) {
        copyFinite(source, colorValues, 0, source.length, 'colors');
      } else {
        throw new TypeError(
          'colors must provide one RGB triplet per segment or per segment endpoint.',
        );
      }
      write();
    };

    handle.setAppearance = ({ color: nextColor, opacity: nextOpacity, coreRadiusCss: nextCoreRadius } = {}) => {
      if (nextColor != null) tint.set(nextColor);
      if (nextOpacity != null) {
        if (!Number.isFinite(Number(nextOpacity))) throw new TypeError('opacity must be finite.');
        lineOpacity = clamp01(Number(nextOpacity) * opacityScaleValue);
      }
      if (nextCoreRadius != null && Number.isFinite(Number(nextCoreRadius))) {
        coreRadiusUniform.value = Math.max(0, Number(nextCoreRadius));
      }
      for (let i = 0; i < count; i++) {
        colorValues.set(tint.toArray(), i * 3);
        opacityValues[i] = lineOpacity;
      }
      write();
    };

    handle.setPositions(positions);
    if (colors) handle.setColors(colors);
    return handle;
  }

  function createDotRing({ entries = [], renderOrder = 12.5 } = {}) {
    if (!Array.isArray(entries)) throw new TypeError('entries must be an array.');
    let centers = new Float32Array(0);
    let worldRadii = new Float32Array(0);
    let pixelRadii = new Float32Array(0);
    let colorValues = new Float32Array(0);
    let opacityValues = new Float32Array(0);
    let count = 0;
    let capacity = 0;
    let geometry = null;
    const material = makeMaterial(DOT_VERTEX_SHADER, DOT_FRAGMENT_SHADER, {
      uInset: { value: 0 },
    });
    const handle = registerHandle(new THREE.BufferGeometry(), material, renderOrder);
    const mesh = handle.mesh;
    const tint = new THREE.Color();

    function ensureCapacity(needed) {
      if (capacity > 0 && needed <= capacity) return;
      const nextCapacity = Math.max(1, needed, capacity * 2);
      const nextGeometry = makeInstanceGeometry(
        [
          ['aCenter', 3, new Float32Array(nextCapacity * 3)],
          ['aRadiusWorld', 1, new Float32Array(nextCapacity)],
          ['aRadiusPx', 1, new Float32Array(nextCapacity)],
          ['aColor', 3, new Float32Array(nextCapacity * 3)],
          ['aOpacity', 1, new Float32Array(nextCapacity)],
        ],
        0,
      );
      const previous = geometry;
      geometry = nextGeometry;
      mesh.geometry = geometry;
      previous?.dispose();
      centers = geometry.getAttribute('aCenter').array;
      worldRadii = geometry.getAttribute('aRadiusWorld').array;
      pixelRadii = geometry.getAttribute('aRadiusPx').array;
      colorValues = geometry.getAttribute('aColor').array;
      opacityValues = geometry.getAttribute('aOpacity').array;
      capacity = nextCapacity;
    }

    handle.setEntries = (nextEntries) => {
      if (!Array.isArray(nextEntries)) throw new TypeError('entries must be an array.');
      const active = nextEntries.filter((entry) => {
        if (!entry) return false;
        const radiusPx = Number(entry.radiusPx);
        const radiusWorld = Number(entry.radius);
        const opacity = Number(entry.opacity ?? 1);
        return (radiusPx > 0 || radiusWorld > 0) && Number.isFinite(opacity) && opacity > 0.001;
      });
      ensureCapacity(active.length);
      count = active.length;
      for (let i = 0; i < count; i++) {
        const entry = active[i];
        const position = finiteBuffer(entry.position, 'entry.position');
        if (position.length !== 3)
          throw new TypeError('entry.position must contain three coordinates.');
        copyFinite(position, centers, i * 3, 3, 'entry.position', 0);
        const radiusWorld = Number(entry.radius ?? 0);
        const radiusPx = Number(entry.radiusPx ?? 0);
        if (
          !Number.isFinite(radiusWorld) ||
          radiusWorld < 0 ||
          !Number.isFinite(radiusPx) ||
          radiusPx < 0
        ) {
          throw new TypeError('Dot radii must be non-negative finite numbers.');
        }
        worldRadii[i] = radiusWorld;
        pixelRadii[i] = radiusPx;
        tint.set(entry.color ?? '#ffffff');
        colorValues.set(tint.toArray(), i * 3);
        opacityValues[i] = Math.min(1, Number(entry.opacity ?? 1));
      }
      for (const name of ['aCenter', 'aRadiusWorld', 'aRadiusPx', 'aColor', 'aOpacity']) {
        geometry.getAttribute(name).needsUpdate = true;
      }
      geometry.instanceCount = count;
      mesh.visible = count > 0;
    };

    handle.setEntries(entries);
    return handle;
  }

  function hasVisibleOutlines() {
    if (!group.visible) return false;
    for (const resource of resources) if (resource.mesh.visible) return true;
    return false;
  }

  function disposeTarget() {
    target?.dispose();
    target = null;
    sharedUniforms.uSceneTexture.value = null;
    sharedUniforms.uHasSceneTexture.value = 0;
  }

  function ensureBlit() {
    if (blitScene) return;
    blitGeometry = new THREE.PlaneGeometry(2, 2);
    blitMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uColorTexture: { value: null },
        uDepthTexture: { value: null },
      },
      vertexShader: BLIT_VERTEX_SHADER,
      fragmentShader: BLIT_FRAGMENT_SHADER,
      depthTest: true,
      depthWrite: true,
      depthFunc: THREE.AlwaysDepth,
      toneMapped: false,
    });
    blitScene = new THREE.Scene();
    blitScene.name = 'adaptive-contrast-scene-blit';
    const quad = new THREE.Mesh(blitGeometry, blitMaterial);
    quad.frustumCulled = false;
    blitScene.add(quad);
    blitCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
    blitCamera.position.z = 1;
  }

  function ensureTarget() {
    renderer.getDrawingBufferSize(drawingSize);
    if (target && target.width === drawingSize.x && target.height === drawingSize.y) return true;
    disposeTarget();
    if (drawingSize.x < 1 || drawingSize.y < 1) return false;
    let depthTexture = null;
    try {
      depthTexture = new THREE.DepthTexture(drawingSize.x, drawingSize.y, THREE.UnsignedIntType);
      const useHalfFloat = Boolean(renderer.extensions?.has?.('EXT_color_buffer_float'));
      target = new THREE.WebGLRenderTarget(drawingSize.x, drawingSize.y, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: useHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        depthBuffer: true,
        stencilBuffer: false,
        samples: Math.min(4, Math.max(0, Number(renderer.capabilities?.maxSamples) || 0)),
      });
      // Half-float retains linear precision. On RGBA8 fallback, store display
      // sRGB instead so dark measurement cores do not quantize in linear space.
      target.texture.colorSpace = useHalfFloat ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
      target.texture.generateMipmaps = false;
      target.depthTexture = depthTexture;
      sharedUniforms.uSceneTexture.value = target.texture;
      sharedUniforms.uHasSceneTexture.value = 1;
      return true;
    } catch {
      depthTexture?.dispose();
      disposeTarget();
      return false;
    }
  }

  function updateCameraUniforms(camera) {
    const height = Math.max(1, cssSize.y);
    if (camera.isPerspectiveCamera) {
      const zoom = Number(camera.zoom) || 1;
      sharedUniforms.uPerspective.value = 1;
      sharedUniforms.uWorldPerPixel.value =
        (2 * Math.tan(THREE.MathUtils.degToRad(Number(camera.fov) * 0.5))) / (zoom * height);
    } else {
      const zoom = Number(camera.zoom) || 1;
      sharedUniforms.uPerspective.value = 0;
      sharedUniforms.uWorldPerPixel.value =
        (Number(camera.top) - Number(camera.bottom)) / (zoom * height);
    }
  }

  function render(camera, { overlayCutoff = 10 } = {}) {
    if (disposed) return;
    renderer.getSize(cssSize);
    renderer.getDrawingBufferSize(drawingSize);
    sharedUniforms.uViewportCss.value.copy(cssSize);
    sharedUniforms.uPixelRatio.value = renderer.getPixelRatio();
    updateCameraUniforms(camera);
    fallbackColor.set(getBackground());
    sharedUniforms.uFallbackBackground.value.copy(fallbackColor);

    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    if (!hasVisibleOutlines()) {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      return;
    }

    const high = [];
    const low = [];
    scene.traverse((object) => {
      if (!(object.isMesh || object.isLine || object.isPoints || object.isSprite)) return;
      const material = Array.isArray(object.material) ? null : object.material;
      if (!material) return;
      const record = { object, visible: object.visible };
      if (material.transparent && object.renderOrder >= overlayCutoff) {
        high.push(record);
        object.visible = false;
      } else {
        low.push(record);
      }
    });
    const previousBackground = scene.background;
    try {
      const textureReady = ensureTarget();
      if (textureReady) {
        ensureBlit();
        blitMaterial.uniforms.uColorTexture.value = target.texture;
        blitMaterial.uniforms.uDepthTexture.value = target.depthTexture;
        renderer.setRenderTarget(target);
      } else {
        // Same ordering/depth behavior, but local sampling uses the clear color.
        renderer.setRenderTarget(null);
      }
      renderer.autoClear = true;
      renderer.render(scene, camera); // opaque + lower-transparent background

      for (const record of high) record.object.visible = record.visible;
      for (const record of low) record.object.visible = false;
      scene.background = null;
      renderer.autoClear = true;
      if (textureReady) {
        renderer.setRenderTarget(null);
        renderer.render(blitScene, blitCamera); // restore color AND scene depth
      }
      renderer.autoClear = false;
      renderer.render(scene, camera); // native high-transparent order, rims first
    } finally {
      for (const record of high) record.object.visible = record.visible;
      for (const record of low) record.object.visible = record.visible;
      scene.background = previousBackground;
      renderer.autoClear = previousAutoClear;
      renderer.setRenderTarget(previousTarget);
    }
  }

  function resize() {
    renderer.getDrawingBufferSize(drawingSize);
    if (target && (target.width !== drawingSize.x || target.height !== drawingSize.y))
      disposeTarget();
  }

  return {
    group,
    createLineRing,
    createDotRing,
    render,
    hasVisibleOutlines,
    supported: () => Boolean(target),
    resize,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const resource of [...resources]) resource.dispose();
      resources.clear();
      disposeTarget();
      blitGeometry?.dispose();
      blitMaterial?.dispose();
      blitScene?.clear();
      blitScene = null;
      scene.remove(group);
    },
  };
}
