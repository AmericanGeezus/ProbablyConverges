import * as THREE from 'three';
import { BEARING_QUADRANTS, yProjectedFrame } from './frames.js';

// Same bore frame as the contact solver; rotating it never moves the shaft axis.
export function boreRegionFrame(axisValues, rotationDegrees) {
  const { axis, x, y } = yProjectedFrame(axisValues, rotationDegrees);
  return {
    axis: new THREE.Vector3(...axis),
    x: new THREE.Vector3(...x),
    y: new THREE.Vector3(...y),
  };
}

export function shaftRegionGuides(spec) {
  const bearing = spec?.bearing;
  if (!bearing) return null;
  const origin = new THREE.Vector3(...spec.origin);
  const { axis, x, y } = boreRegionFrame(spec.axis, bearing.bore_rotation_deg);
  const radius = bearing.bore_radius_mm;
  const cross = [
    origin.clone().addScaledVector(x, -radius),
    origin.clone().addScaledVector(x, radius),
    origin.clone().addScaledVector(y, -radius),
    origin.clone().addScaledVector(y, radius),
  ];
  // Order matches the solver's half-planes: (-x,-y), (-x,+y), (+x,+y), (+x,-y).
  const quarters = BEARING_QUADRANTS.map(({ arcStartRad: start }) =>
    Array.from({ length: 17 }, (_, i) => {
      const angle = start + (i * Math.PI) / 32;
      return origin
        .clone()
        .addScaledVector(x, radius * Math.cos(angle))
        .addScaledVector(y, radius * Math.sin(angle));
    }),
  );
  const digits = [
    [[0, -1, 0, 1]],
    [
      [-1, 1, 1, 1],
      [1, 1, 1, 0],
      [1, 0, -1, 0],
      [-1, 0, -1, -1],
      [-1, -1, 1, -1],
    ],
    [
      [-1, 1, 1, 1],
      [1, 1, 1, -1],
      [-1, 0, 1, 0],
      [-1, -1, 1, -1],
    ],
    [
      [-1, 1, -1, 0],
      [-1, 0, 1, 0],
      [1, 1, 1, -1],
    ],
  ];
  const digitCenters = BEARING_QUADRANTS.map(({ signX, signY }) => [signX, signY]);
  const numbers = [];
  digitCenters.forEach(([sx, sy], index) => {
    const center = origin
      .clone()
      .addScaledVector(x, sx * radius * 0.9)
      .addScaledVector(y, sy * radius * 0.9);
    const size = radius * 0.09;
    const strokes = [];
    for (const [x1, y1, x2, y2] of digits[index])
      strokes.push(
        center
          .clone()
          .addScaledVector(x, x1 * size)
          .addScaledVector(y, y1 * size),
        center
          .clone()
          .addScaledVector(x, x2 * size)
          .addScaledVector(y, y2 * size),
      );
    numbers.push(strokes);
  });
  let seat = [];
  if (bearing.seat_point && bearing.seat_normal) {
    const normal = new THREE.Vector3(...bearing.seat_normal).normalize();
    const point = new THREE.Vector3(...bearing.seat_point);
    const dot = normal.dot(axis);
    if (Math.abs(dot) > 0.1) {
      const center = origin
        .clone()
        .addScaledVector(axis, normal.dot(point.clone().sub(origin)) / dot);
      seat = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
        [-1, -1],
      ].map(([a, b]) => {
        const corner = center
          .clone()
          .addScaledVector(x, a * bearing.seat_half_width_mm)
          .addScaledVector(y, b * bearing.seat_half_height_mm);
        return corner.addScaledVector(axis, normal.dot(center.clone().sub(corner)) / dot);
      });
    }
  }
  return { cross, quarters, seat, numbers };
}

/** Drawing-only shaft insertion and selected-face contact preview.
 * Optional indices let a retained viewer reuse its selected-face lookup.
 * The patches are tessellation samples, never solved active-contact results.
 */
export function shaftTailPreview(spec, model = null, triangleIndices = null) {
  const tail = spec?.bearing?.tail;
  if (!tail || !Number.isFinite(tail.length_mm) || tail.length_mm <= 0) return null;
  const axis = new THREE.Vector3(...spec.axis).normalize();
  const origin = new THREE.Vector3(...spec.origin);
  const seatPoint = new THREE.Vector3(...(spec.bearing.seat_point || spec.origin));
  const seatNormal = new THREE.Vector3(...(spec.bearing.seat_normal || spec.axis)).normalize();
  const denominator = seatNormal.dot(axis);
  const entrance = origin.clone().addScaledVector(axis,
    Math.abs(denominator) > 0.1 ? seatNormal.dot(seatPoint.sub(origin)) / denominator : 0);
  const boreDepth = Math.max(0, entrance.clone().sub(new THREE.Vector3(...spec.other_end)).dot(axis));
  const radius = spec.bearing.bore_radius_mm;
  const preview = {
    entrance, axis, radius, length: tail.length_mm, boreDepth,
    facePicked: Number.isInteger(tail.face), candidate: [], interference: [],
    candidateCount: 0, interferenceCount: 0, maxOverlap: 0,
  };
  if (!model || !preview.facePicked) return preview;
  for (const index of triangleIndices ?? model.triangles.keys()) {
    if (model.face_ids[index] !== tail.face) continue;
    const [a,b,c] = model.triangles[index].map(id => new THREE.Vector3(...model.points[id]));
    const ab = a.clone().add(b).multiplyScalar(0.5);
    const bc = b.clone().add(c).multiplyScalar(0.5);
    const ca = c.clone().add(a).multiplyScalar(0.5);
    for (const vertices of [[a,ab,ca],[ab,b,bc],[ca,bc,c],[ab,bc,ca]]) {
      const center = vertices[0].clone().add(vertices[1]).add(vertices[2]).multiplyScalar(1/3);
      const relative = center.sub(entrance), depth = -relative.dot(axis);
      const radial = relative.addScaledVector(axis,depth), distance = radial.length();
      const normal = vertices[1].clone().sub(vertices[0]).cross(vertices[2].clone().sub(vertices[0])).normalize();
      if (depth < boreDepth || depth > tail.length_mm || distance < 1e-9 ||
          distance > radius + Math.max(0, tail.capture_mm || 0) || normal.dot(radial.clone().normalize()) >= -0.2) continue;
      const gap = distance-radius;
      const positions = gap < 0 ? preview.interference : preview.candidate;
      if (gap < 0) preview.interferenceCount++; else preview.candidateCount++;
      preview.maxOverlap = Math.max(preview.maxOverlap,-gap);
      for (const vertex of vertices) positions.push(...vertex.toArray());
    }
  }
  return preview;
}

export function createShaftBearingView(scene) {
  const group = new THREE.Group();
  scene.add(group);
  let key = '';
  let previousModel = null, previousResult = null, stats = null;
  function clear() {
    for (const child of [...group.children]) {
      group.remove(child);
      child.geometry.dispose();
      child.material.dispose();
    }
  }
  return {
    update(spec, model = null, result = null) {
      const next = JSON.stringify(spec || null);
      if (key === next && previousModel === model && previousResult === result) return stats;
      key = next;
      previousModel = model;
      previousResult = result;
      stats = null;
      clear();
      const guides = shaftRegionGuides(spec);
      if (!guides) return;
      const add = (points, kind, segments = false, dimmed = false) => {
        if (!points.length) return;
        const geometry = new THREE.BufferGeometry().setFromPoints(points);
        const material = new THREE.LineBasicMaterial({ transparent: true, depthTest: false });
        const line = segments
          ? new THREE.LineSegments(geometry, material)
          : new THREE.Line(geometry, material);
        line.userData.kind = kind;
        line.userData.dimmed = dimmed;
        line.renderOrder = 31;
        group.add(line);
      };
      add(guides.cross, 'bore', true);
      const selected = new Set(spec.bearing.bore_quarters ?? [0, 1, 2, 3]);
      guides.quarters.forEach((points, index) => add(points, 'bore', false, !selected.has(index)));
      guides.numbers.forEach((points, index) => add(points, 'bore', true, !selected.has(index)));
      add(guides.seat, 'seat');
      const tail = spec.bearing.tail;
      if (tail && tail.length_mm > 0 && Number.isFinite(tail.length_mm)) {
        const preview = shaftTailPreview(spec, result ? null : model);
        const cylinder = new THREE.Mesh(
          new THREE.CylinderGeometry(preview.radius, preview.radius, preview.length, 48, 1, true),
          new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide }),
        );
        cylinder.position.copy(preview.entrance).addScaledVector(preview.axis, -preview.length / 2);
        cylinder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), preview.axis);
        cylinder.userData.kind = 'shaft';
        group.add(cylinder);
        if (model && tail.face != null && !result) {
          [preview.candidate,preview.interference].forEach((positions,index) => {
            if (!positions.length) return;
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
            const mesh = new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({transparent:true,side:THREE.DoubleSide,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2}));
            mesh.userData.kind = index ? 'interference' : 'candidate';
            mesh.renderOrder = 32;
            group.add(mesh);
          });
          stats = {count:preview.candidateCount+preview.interferenceCount,overlap:preview.maxOverlap};
        }
        if (result?.active_points_mm?.length) {
          const geometry = new THREE.BufferGeometry().setFromPoints(result.active_points_mm.map((p) => new THREE.Vector3(...p)));
          const points = new THREE.Points(geometry, new THREE.PointsMaterial({ size: Math.max(spec.bearing.bore_radius_mm * 0.08, 0.15), transparent: true, depthTest: false }));
          points.frustumCulled = false;
          points.userData.kind = 'active';
          points.userData.baseSize = points.material.size;
          points.userData.base = result.active_points_mm.flat();
          points.userData.displacement = (result.active_displacements_mm || []).flat();
          points.renderOrder = 33;
          group.add(points);
        }
        if (result?.base_active_points_mm?.length) {
          const geometry = new THREE.BufferGeometry().setFromPoints(result.base_active_points_mm.map((p) => new THREE.Vector3(...p)));
          const points = new THREE.Points(geometry, new THREE.PointsMaterial({ size: Math.max(spec.bearing.bore_radius_mm * 0.08, 0.15), transparent: true, depthTest: false }));
          points.frustumCulled = false;
          points.userData.kind = 'activeBase';
          points.userData.baseSize = points.material.size;
          points.userData.base = result.base_active_points_mm.flat();
          points.userData.displacement = (result.base_active_displacements_mm || []).flat();
          points.renderOrder = 33;
          group.add(points);
        }
      }
      return stats;
    },
    apply(appearance, applicable) {
      group.visible = !!applicable;
      for (const child of group.children) {
        const kind = child.userData.kind;
        child.visible = kind === 'bore' ? appearance.femBearingBoreGuide : kind === 'seat' ? appearance.femBearingSeatGuide : kind === 'shaft' ? appearance.femBearingTailShaft : kind === 'active' ? appearance.femBearingTailActive : kind === 'activeBase' ? appearance.femBearingBaseActive : appearance.femBearingTailCandidate;
        child.material.color.set(kind === 'shaft' ? appearance.femBearingTailColor : kind === 'candidate' ? appearance.femBearingCandidateColor : kind === 'interference' ? appearance.femBearingInterferenceColor : kind === 'active' ? appearance.femBearingActiveColor : kind === 'activeBase' ? appearance.femBearingBaseActiveColor : appearance.femBearingGuideColor);
        if (kind === 'active' || kind === 'activeBase') child.material.size = child.userData.baseSize * appearance.femBearingTailPointSize;
        child.material.opacity =
          (appearance.femBearingGuideOpacity / 100) * (kind === 'shaft' ? 0.16 : child.userData.dimmed ? 0.2 : 1);
      }
    },
    deform(scale) {
      for (const child of group.children) {
        if (!['active', 'activeBase'].includes(child.userData.kind) || child.userData.lastScale === scale) continue;
        const { base, displacement } = child.userData;
        const position = child.geometry.attributes.position;
        for (let i = 0; i < position.count; i++)
          position.setXYZ(i, base[3 * i] + (displacement[3 * i] || 0) * scale, base[3 * i + 1] + (displacement[3 * i + 1] || 0) * scale, base[3 * i + 2] + (displacement[3 * i + 2] || 0) * scale);
        position.needsUpdate = true;
        child.userData.lastScale = scale;
      }
    },
  };
}
