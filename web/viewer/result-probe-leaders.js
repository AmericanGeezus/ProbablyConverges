// Depth-tested WebGL renderer for orthogonal (90-degree) probe and annotation
// leaders. Each leader is extruded in screen-space CSS pixels into exact
// axis-aligned quads at its anchor's NDC depth (with a tiny camera-ward bias
// to prevent self-z-fighting), so opaque model geometry cleanly occludes
// leaders attached to hidden back faces or interior pockets.
import * as THREE from 'three';

const DEFAULT_LEADER_COLOR = '#f59e0b';
const LEADER_DEPTH_BIAS = 0.0005;
const SHADOW_DEPTH_BIAS = 0.00045;
const SHADOW_OFFSET_Y = 1;
const SHADOW_ALPHA_SCALE = 0.55;
const INITIAL_CAPACITY_VERTS = 192; // 8 leaders * 24 verts
const FLOATS_PER_POS = 3;
const FLOATS_PER_COLOR = 4;

const VERTEX_SHADER = `
attribute vec4 color;
varying vec4 vColor;
void main() {
  vColor = color;
  gl_Position = vec4(position.xyz, 1.0);
}
`;

const FRAGMENT_SHADER = `
varying vec4 vColor;
void main() {
  gl_FragColor = vColor;
  #include <colorspace_fragment>
}
`;

/**
 * Compute non-overlapping screen-space quads for a probe/annotation leader.
 * Modes:
 *   'vh'     — vertical first:   (x0, y0) -> (x0, y1) -> (x1, y1) (default)
 *   'hv'     — horizontal first: (x0, y0) -> (x1, y0) -> (x1, y1)
 *   'direct' — straight diagonal quad from (x0, y0) to (x1, y1)
 * Exported for unit testing.
 * @param {{ x0: number, y0: number, x1: number, y1: number }} seg
 * @param {number} lineWidth
 * @param {'vh'|'hv'|'direct'} [mode]
 * @returns {Array<{ left?: number, top?: number, right?: number, bottom?: number, corners?: Array<{ x: number, y: number }> }>}
 */
export function buildOrthogonalLeaderQuads(seg, lineWidth, mode = seg?.leaderMode || 'vh') {
  const { x0, y0, x1, y1 } = seg;
  const half = Math.max(0.25, lineWidth * 0.5);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const hasVert = Math.abs(dy) >= 0.001;
  const hasHoriz = Math.abs(dx) >= 0.001;
  if (!hasVert && !hasHoriz) return [];

  if (mode === 'direct') {
    const len = Math.hypot(dx, dy);
    if (!(len >= 0.001)) return [];
    const nx = (-dy / len) * half;
    const ny = (dx / len) * half;
    return [{
      corners: [
        { x: x0 + nx, y: y0 + ny },
        { x: x0 - nx, y: y0 - ny },
        { x: x1 - nx, y: y1 - ny },
        { x: x1 + nx, y: y1 + ny },
      ],
    }];
  }

  const quads = [];
  if (hasVert && hasHoriz) {
    const dirY = dy >= 0 ? 1 : -1;
    const dirX = dx >= 0 ? 1 : -1;
    if (mode === 'hv') {
      // Horizontal exit includes the elbow square at (x1, y0) and square cap at x0.
      const hx0 = x0 - dirX * half;
      const hx1 = x1 + dirX * half;
      quads.push({
        left: Math.min(hx0, hx1),
        right: Math.max(hx0, hx1),
        top: y0 - half,
        bottom: y0 + half,
      });
      // Vertical arm starts right at the edge of the horizontal stem so alpha never double-blends.
      const vy0 = y0 + dirY * half;
      const vy1 = y1 + dirY * half;
      if ((dirY > 0 && vy1 > vy0) || (dirY < 0 && vy1 < vy0)) {
        quads.push({
          left: x1 - half,
          right: x1 + half,
          top: Math.min(vy0, vy1),
          bottom: Math.max(vy0, vy1),
        });
      }
    } else {
      // Vertical stem includes the elbow square at (x0, y1) and square cap at y0.
      const vy0 = y0 - dirY * half;
      const vy1 = y1 + dirY * half;
      quads.push({
        left: x0 - half,
        right: x0 + half,
        top: Math.min(vy0, vy1),
        bottom: Math.max(vy0, vy1),
      });
      // Horizontal arm starts right at the edge of the vertical stem so alpha
      // never double-blends at the elbow.
      const hx0 = x0 + dirX * half;
      const hx1 = x1 + dirX * half;
      if ((dirX > 0 && hx1 > hx0) || (dirX < 0 && hx1 < hx0)) {
        quads.push({
          left: Math.min(hx0, hx1),
          right: Math.max(hx0, hx1),
          top: y1 - half,
          bottom: y1 + half,
        });
      }
    }
  } else if (hasVert) {
    const dirY = dy >= 0 ? 1 : -1;
    const vy0 = y0 - dirY * half;
    const vy1 = y1 + dirY * half;
    quads.push({
      left: x0 - half,
      right: x0 + half,
      top: Math.min(vy0, vy1),
      bottom: Math.max(vy0, vy1),
    });
  } else {
    const dirX = dx >= 0 ? 1 : -1;
    const hx0 = x0 - dirX * half;
    const hx1 = x1 + dirX * half;
    quads.push({
      left: Math.min(hx0, hx1),
      right: Math.max(hx0, hx1),
      top: y1 - half,
      bottom: y1 + half,
    });
  }
  return quads;
}

/**
 * Create a single-draw-call WebGL mesh for depth-tested 90-degree leaders.
 */
export function createResultProbeLeaderMesh() {
  let capacityVerts = INITIAL_CAPACITY_VERTS;
  let positions = new Float32Array(capacityVerts * FLOATS_PER_POS);
  let colors = new Float32Array(capacityVerts * FLOATS_PER_COLOR);

  const geometry = new THREE.BufferGeometry();
  let posAttr = new THREE.BufferAttribute(positions, FLOATS_PER_POS);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  let colorAttr = new THREE.BufferAttribute(colors, FLOATS_PER_COLOR);
  colorAttr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('color', colorAttr);
  geometry.setDrawRange(0, 0);

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'result-probe-leaders';
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  mesh.visible = false;

  const tmpColor = new THREE.Color();

  function ensureCapacity(neededVerts) {
    if (neededVerts <= capacityVerts) return;
    while (capacityVerts < neededVerts) capacityVerts *= 2;
    positions = new Float32Array(capacityVerts * FLOATS_PER_POS);
    colors = new Float32Array(capacityVerts * FLOATS_PER_COLOR);
    posAttr = new THREE.BufferAttribute(positions, FLOATS_PER_POS);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colorAttr = new THREE.BufferAttribute(colors, FLOATS_PER_COLOR);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('color', colorAttr);
  }

  function emitQuad(vertIndex, rect, ndcZ, width, height, r, g, b, a) {
    const p = vertIndex * FLOATS_PER_POS;
    if (rect.corners) {
      const toX = (x) => (x / width) * 2 - 1;
      const toY = (y) => 1 - (y / height) * 2;
      const [c0, c1, c2, c3] = rect.corners;
      positions[p + 0] = toX(c0.x); positions[p + 1] = toY(c0.y); positions[p + 2] = ndcZ;
      positions[p + 3] = toX(c1.x); positions[p + 4] = toY(c1.y); positions[p + 5] = ndcZ;
      positions[p + 6] = toX(c2.x); positions[p + 7] = toY(c2.y); positions[p + 8] = ndcZ;
      positions[p + 9] = toX(c0.x); positions[p + 10] = toY(c0.y); positions[p + 11] = ndcZ;
      positions[p + 12] = toX(c2.x); positions[p + 13] = toY(c2.y); positions[p + 14] = ndcZ;
      positions[p + 15] = toX(c3.x); positions[p + 16] = toY(c3.y); positions[p + 17] = ndcZ;
    } else {
      const xL = (rect.left / width) * 2 - 1;
      const xR = (rect.right / width) * 2 - 1;
      const yT = 1 - (rect.top / height) * 2;
      const yB = 1 - (rect.bottom / height) * 2;

      // Triangle 1: TL, BL, BR
      positions[p + 0] = xL; positions[p + 1] = yT; positions[p + 2] = ndcZ;
      positions[p + 3] = xL; positions[p + 4] = yB; positions[p + 5] = ndcZ;
      positions[p + 6] = xR; positions[p + 7] = yB; positions[p + 8] = ndcZ;
      // Triangle 2: TL, BR, TR
      positions[p + 9] = xL; positions[p + 10] = yT; positions[p + 11] = ndcZ;
      positions[p + 12] = xR; positions[p + 13] = yB; positions[p + 14] = ndcZ;
      positions[p + 15] = xR; positions[p + 16] = yT; positions[p + 17] = ndcZ;
    }

    const c = vertIndex * FLOATS_PER_COLOR;
    for (let i = 0; i < 6; i++) {
      const o = c + i * FLOATS_PER_COLOR;
      colors[o + 0] = r;
      colors[o + 1] = g;
      colors[o + 2] = b;
      colors[o + 3] = a;
    }
    return vertIndex + 6;
  }

  /**
   * Rebuild leader quads for the current frame.
   * @param {Array<{ x0: number, y0: number, x1: number, y1: number, ndcZ: number, color?: string, isAnnotation?: boolean }>} leaders
   * @param {number} width Viewport CSS width
   * @param {number} height Viewport CSS height
   * @param {object} style Viewer appearance style object
   */
  function update(leaders, width, height, style = {}) {
    if (!Array.isArray(leaders) || !leaders.length || !(width > 0) || !(height > 0)) {
      geometry.setDrawRange(0, 0);
      mesh.visible = false;
      return;
    }

    // Worst case: 2 shadow quads + 2 stroke quads = 4 quads * 6 verts = 24 verts per leader.
    ensureCapacity(leaders.length * 24);

    let vertCount = 0;
    for (const seg of leaders) {
      if (!Number.isFinite(seg?.ndcZ)) continue;
      const isAnn = Boolean(seg.isAnnotation);
      const lineWidth = Number(
        isAnn ? (style.annotation_leader_width ?? 1.25) : (style.result_probe_leader_width ?? 1.25),
      );
      const opacity = Number(
        isAnn ? (style.annotation_leader_opacity ?? 0.85) : (style.result_probe_leader_opacity ?? 0.85),
      );
      if (!(lineWidth > 0) || !(opacity > 0)) continue;

      const leaderMode = seg.leaderMode
        || (isAnn ? style.annotation_leader_mode : style.result_probe_leader_mode)
        || 'vh';
      const quads = buildOrthogonalLeaderQuads(seg, lineWidth, leaderMode);
      if (!quads.length) continue;

      const shadowZ = Math.max(-1, seg.ndcZ - SHADOW_DEPTH_BIAS);
      const strokeZ = Math.max(-1, seg.ndcZ - LEADER_DEPTH_BIAS);
      const shadowAlpha = Math.min(1, opacity * SHADOW_ALPHA_SCALE);

      // Emit subtle dark drop-shadow first (also depth-tested against the model).
      for (const q of quads) {
        const shadowQuad = q.corners
          ? { corners: q.corners.map((pt) => ({ x: pt.x, y: pt.y + SHADOW_OFFSET_Y })) }
          : {
            left: q.left,
            right: q.right,
            top: q.top + SHADOW_OFFSET_Y,
            bottom: q.bottom + SHADOW_OFFSET_Y,
          };
        vertCount = emitQuad(
          vertCount,
          shadowQuad,
          shadowZ,
          width,
          height,
          0,
          0,
          0,
          shadowAlpha,
        );
      }

      try {
        tmpColor.set(seg.color || DEFAULT_LEADER_COLOR);
      } catch {
        tmpColor.set(DEFAULT_LEADER_COLOR);
      }
      for (const q of quads) {
        vertCount = emitQuad(
          vertCount,
          q,
          strokeZ,
          width,
          height,
          tmpColor.r,
          tmpColor.g,
          tmpColor.b,
          opacity,
        );
      }
    }

    posAttr.needsUpdate = true;
    colorAttr.needsUpdate = true;
    geometry.setDrawRange(0, vertCount);
    mesh.visible = vertCount > 0;
  }

  function clear() {
    geometry.setDrawRange(0, 0);
    mesh.visible = false;
  }

  function dispose() {
    clear();
    geometry.dispose();
    material.dispose();
  }

  return { mesh, update, clear, dispose };
}
