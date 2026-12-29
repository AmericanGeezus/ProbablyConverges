import * as THREE from 'three';

// Camera-only operations shared by every viewport. Never change model coordinates.
export function cameraActions({
  camera,
  controls,
  getBounds,
  axis = (i) => new THREE.Vector3().setComponent(i, 1),
  onChange = () => {},
  onMessage = () => {},
  enabled = () => true,
  onCenter,
}) {
  const finish = () => {
    camera.lookAt(controls.target);
    controls.update();
    onChange();
  };
  return {
    step(kind, degrees) {
      if (!enabled()) return;
      const offset = camera.position.clone().sub(controls.target),
        forward = offset.clone().normalize().negate();
      const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize(),
        up = new THREE.Vector3().crossVectors(right, forward).normalize();
      const rotation = new THREE.Quaternion().setFromAxisAngle(
        kind === 'roll' ? forward : kind === 'pitch' ? right : up,
        THREE.MathUtils.degToRad(degrees),
      );
      if (kind !== 'roll')
        camera.position.copy(controls.target).add(offset.applyQuaternion(rotation));
      camera.up.copy(up.applyQuaternion(rotation));
      finish();
    },
    snap(i) {
      if (!enabled()) return;
      const distance = camera.position.distanceTo(controls.target);
      camera.position.copy(controls.target).addScaledVector(axis(i), distance);
      camera.up.copy(axis(i === 2 ? 1 : 2));
      finish();
    },
    upright() {
      if (!enabled()) return;
      const direction = controls.target.clone().sub(camera.position).normalize(),
        up = axis(2).clone();
      up.addScaledVector(direction, -up.dot(direction));
      if (up.lengthSq() < 1e-10) {
        onMessage('Looking directly along Z: orbit slightly, then use Z upright.');
        return;
      }
      camera.up.copy(up.normalize());
      finish();
    },
    center() {
      if (!enabled()) return;
      if (onCenter) {
        onCenter();
        return;
      }
      const bounds = getBounds();
      if (!bounds) return;
      const center = new THREE.Vector3(...[0, 1, 2].map((i) => (bounds[i] + bounds[i + 3]) / 2));
      camera.position.add(center.clone().sub(controls.target));
      controls.target.copy(center);
      finish();
    },
  };
}

export function mountCameraControls(host, options) {
  const actions = cameraActions(options),
    pad = document.createElement('div');
  pad.className = 'camera-pad ' + (options.className || '');
  pad.setAttribute('role', 'group');
  pad.setAttribute('aria-label', 'Camera controls');
  for (const [text, label, action] of [
    ['↶', 'Roll counterclockwise 15 degrees', () => actions.step('roll', 15)],
    ['↑', 'Orbit up 15 degrees', () => actions.step('pitch', -15)],
    ['↷', 'Roll clockwise 15 degrees', () => actions.step('roll', -15)],
    ['←', 'Orbit left 15 degrees', () => actions.step('yaw', -15)],
    ['15°', null, null],
    ['→', 'Orbit right 15 degrees', () => actions.step('yaw', 15)],
    ['X', 'Look from X; Z upright', () => actions.snap(0)],
    ['↓', 'Orbit down 15 degrees', () => actions.step('pitch', 15)],
    ['Y', 'Look from Y; Z upright', () => actions.snap(1)],
    ['Z', 'Look from Z; Y upright', () => actions.snap(2)],
    [
      'Z upright',
      'Remove camera roll; preserve viewing direction and zoom',
      () => actions.upright(),
    ],
    ['Center model', 'Center model; preserve viewing angle, tilt and zoom', () => actions.center()],
  ]) {
    const element = document.createElement(action ? 'button' : 'span');
    element.textContent = text;
    if (action) {
      element.type = 'button';
      element.title = label;
      element.setAttribute('aria-label', label);
      element.onclick = action;
    }
    if (text === 'Z upright' || text === 'Center model') element.className = 'camera-wide';
    pad.append(element);
  }
  host.append(pad);
  return pad;
}
