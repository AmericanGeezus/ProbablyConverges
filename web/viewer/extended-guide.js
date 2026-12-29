import * as THREE from 'three';

// Intersect orthographic view rays with a world-space guide. A viewport quad
// keeps the cost fixed and avoids extending the camera clipping range, which
// would reduce the depth precision available to the model.
const vertexShader = /* glsl */ `
  uniform mat4 guideViewToWorld;
  varying vec3 rayPoint;

  void main() {
    rayPoint = (guideViewToWorld * vec4(position.xy, 0.0, 1.0)).xyz;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform mat4 guideWorldToView;
  uniform vec3 guideDirection;
  uniform vec3 guideOrigin;
  uniform vec3 guideU;
  uniform vec3 guideV;
  uniform vec3 guideNormal;
  uniform vec3 guideColor;
  uniform vec3 accentColor;
  uniform float guideOpacity;
  uniform float accentOpacity;
  uniform float radius;
  uniform float spacing;
  varying vec3 rayPoint;

  void main() {
    float alignment = dot(guideNormal, guideDirection);
    if (abs(alignment) < 0.000001) discard;

    vec3 offset = rayPoint - guideOrigin;
    offset -= guideDirection * (dot(guideNormal, offset) / alignment);
    vec2 point = vec2(dot(offset, guideU), dot(offset, guideV));
    vec2 pixel = max(fwidth(point), vec2(0.000001));
    float edge = max(abs(point.x), abs(point.y));
    if (radius > 0.0 && any(greaterThan(abs(point), vec2(radius) + pixel))) discard;

    float base;
    float accent;
    #ifdef DRAW_GRID
      float pitch = max(spacing, 0.000000001);
      vec2 repeatDistance = abs(fract(point / pitch + 0.5) - 0.5) * pitch;
      vec2 minor = (1.0 - smoothstep(vec2(0.0), pixel, repeatDistance))
        * (1.0 - smoothstep(vec2(0.25), vec2(0.8), pixel / pitch));
      vec2 center = 1.0 - smoothstep(vec2(0.0), pixel, abs(point));
      if (radius > 0.0 && edge > radius) discard;
      accent = max(center.x, center.y) * accentOpacity;
      base = max(minor.x * (1.0 - center.x), minor.y * (1.0 - center.y)) * guideOpacity;
    #else
      base = (radius <= 0.0 || edge <= radius) ? guideOpacity : 0.0;
      vec2 edgePixels = abs(abs(point) - radius) / pixel;
      accent = radius > 0.0 ? (1.0 - smoothstep(0.0, 1.0, min(edgePixels.x, edgePixels.y))) * accentOpacity : 0.0;
    #endif

    float opacity = accent + base * (1.0 - accent);
    if (opacity <= 0.0) discard;
    vec4 projected = guideWorldToView * vec4(guideOrigin + offset, 1.0);
    // Beyond the model's depth range, keep the guide in front of or behind all model fragments.
    gl_FragDepth = clamp(projected.z * 0.5 + 0.5, 0.0, 1.0);
    gl_FragColor = vec4(mix(guideColor, accentColor, accent / opacity), opacity);
    #include <colorspace_fragment>
  }
`;

export function createExtendedGuide({ axes, grid = false }) {
  const u = new THREE.Vector3().setComponent(axes[0], 1);
  const v = new THREE.Vector3().setComponent(axes[1], 1);
  const uniforms = {
    guideViewToWorld: { value: new THREE.Matrix4() },
    guideWorldToView: { value: new THREE.Matrix4() },
    guideDirection: { value: new THREE.Vector3() },
    guideOrigin: { value: new THREE.Vector3() },
    guideU: { value: u },
    guideV: { value: v },
    guideNormal: { value: new THREE.Vector3().crossVectors(u, v) },
    guideColor: { value: new THREE.Color() },
    accentColor: { value: new THREE.Color() },
    guideOpacity: { value: 0 },
    accentOpacity: { value: 0 },
    radius: { value: 0 }, // zero represents an unbounded guide
    spacing: { value: 1 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    defines: grid ? { DRAW_GRID: 1 } : {},
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    uniforms.guideViewToWorld.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    uniforms.guideWorldToView.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    camera.getWorldDirection(uniforms.guideDirection.value);
  };
  return mesh;
}
