import * as THREE from 'three';
import { yProjectedFrame } from './frames.js';
import { formatNumber } from './number-format.js';

export function offsetAssemblyPoints(spec) {
  const frame = yProjectedFrame(spec.axis, spec.rotation_deg);
  const axis = new THREE.Vector3(...frame.axis);
  const side = new THREE.Vector3(...frame.x);
  const points = [new THREE.Vector3(...spec.origin)];
  let turn = 0;
  spec.lengths_mm.forEach((length, index) => {
    if (index) turn += THREE.MathUtils.degToRad(180 - spec.angles_deg[index - 1]) * (spec.bend_sides?.[index - 1] ?? 1);
    const direction = axis.clone().multiplyScalar(Math.cos(turn)).addScaledVector(side, Math.sin(turn));
    points.push(points.at(-1).clone().addScaledVector(direction, length));
  });
  return points;
}

// Turning the assembly around the bore can align its offset with the load.
export function shaftRotationSuggestions(spec, forceValues) {
  const axis = new THREE.Vector3(...spec.axis).normalize();
  const lever = offsetAssemblyPoints(spec).at(-1).sub(new THREE.Vector3(...spec.origin));
  lever.addScaledVector(axis, -lever.dot(axis));
  const force = new THREE.Vector3(...forceValues);
  force.addScaledVector(axis, -force.dot(axis));
  if (lever.lengthSq() < 1e-18 || force.lengthSq() < 1e-18) return [];
  const delta = THREE.MathUtils.radToDeg(Math.atan2(axis.dot(lever.clone().cross(force)), lever.dot(force)));
  const normalize = (value) => ((value + 180) % 360 + 360) % 360 - 180;
  return [normalize(delta), normalize(delta + 180)]
    .sort((a, b) => Math.abs(a) - Math.abs(b))
    .map((change) => {
      const angle = normalize(spec.rotation_deg + change), nearest = Math.round(angle);
      if (Math.abs(angle - nearest) < 0.01) {
        const offset = offsetAssemblyPoints({ ...spec, rotation_deg: nearest }).at(-1)
          .sub(new THREE.Vector3(...spec.origin));
        const moment = offset.cross(new THREE.Vector3(...forceValues));
        if (Math.abs(moment.dot(axis)) <= 1e-5 * Math.max(moment.length(), 1)) return nearest || 0;
      }
      return angle;
    });
}

function label(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  ctx.font = 'bold 38px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 7;
  ctx.strokeStyle = '#152434';
  ctx.strokeText(text, 256, 48);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, 256, 48);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
  sprite.userData.texture = texture;
  return sprite;
}

export function createOffsetLoadView(scene) {
  const group = new THREE.Group();
  scene.add(group);
  let key = '', points = [];
  function clear() {
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse((object) => {
        object.geometry?.dispose();
        object.userData.texture?.dispose();
        object.material?.dispose();
      });
    }
  }
  return {
    update(spec) {
      const next = JSON.stringify(spec || null);
      if (next === key) return;
      key = next;
      clear();
      points = spec ? offsetAssemblyPoints(spec) : [];
      if (!spec) return;
      const span = Math.max(...spec.lengths_mm, 1), scale = Math.max(3, span * 0.08);
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ transparent: true, depthTest: false }));
      line.userData.kind = 'line'; line.renderOrder = 30; group.add(line);
      const firstDirection = points[1].clone().sub(points[0]).normalize();
      const planeNormal = firstDirection.clone().cross(points[2]?.clone().sub(points[1]) || new THREE.Vector3());
      if (planeNormal.lengthSq() < 1e-12) {
        const fallback = Math.abs(firstDirection.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
        planeNormal.copy(firstDirection).cross(fallback);
      }
      planeNormal.normalize();
      for (let i = 0; i < spec.lengths_mm.length; i++) {
        const a = points[i], b = points[i + 1];
        const offset = planeNormal.clone().cross(b.clone().sub(a)).normalize().multiplyScalar(scale * 0.5);
        const text = label(`${formatNumber(spec.lengths_mm[i], 2)} mm`);
        text.position.copy(a).add(b).multiplyScalar(0.5).add(offset);
        text.userData.kind = 'length'; text.userData.baseScale = scale; group.add(text);
        if (i > 0) {
          const angle = label(`${formatNumber(spec.angles_deg[i - 1], 1)}°`);
          angle.position.copy(a).add(offset.clone().multiplyScalar(1.5));
          angle.userData.kind = 'angle'; angle.userData.baseScale = scale; group.add(angle);
        }
      }
      const weight = new THREE.Group();
      weight.userData.kind = 'weight'; weight.userData.baseScale = scale;
      const body = new THREE.Mesh(new THREE.SphereGeometry(0.38, 16, 12), new THREE.MeshBasicMaterial({ transparent: true, depthTest: false }));
      const handle = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.055, 8, 24, Math.PI), new THREE.MeshBasicMaterial({ transparent: true, depthTest: false }));
      handle.position.y = 0.28; weight.add(body, handle); weight.position.copy(points.at(-1)); group.add(weight);
    },
    apply(c, applicable) {
      group.visible = !!applicable;
      for (const child of group.children) {
        const kind = child.userData.kind;
        child.visible = kind === 'line' ? c.femOffsetLines : kind === 'length' ? c.femOffsetLengths : kind === 'angle' ? c.femOffsetAngles : c.femOffsetWeight;
        const scale = child.userData.baseScale;
        if (kind === 'length' || kind === 'angle') child.scale.set(scale * 4 * c.femOffsetLabelSize, scale * 0.75 * c.femOffsetLabelSize, 1);
        if (kind === 'weight') child.scale.setScalar(scale * c.femOffsetWeightSize);
        child.traverse((object) => {
          if (!object.material) return;
          object.material.color.set(c.femOffsetColor);
          object.material.opacity = c.femOffsetOpacity / 100;
        });
      }
    },
    points: () => points,
  };
}
