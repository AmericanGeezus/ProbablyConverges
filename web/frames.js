// Shared browser coordinate-frame conventions, mirroring pc/frames.py.
//
// Pure JavaScript with no Three.js or DOM dependency so parity checks against
// pc/frames.py run directly in Node without a WebGL renderer.

/**
 * Bearing quadrant convention shared with pc/frames.py :: BEARING_QUADRANT_SPECS.
 *
 * Solver half-planes retain points satisfying `normal . p <= normal . origin`.
 * For each quadrant, `halfPlaneSigns` are `[a, b]` on `(a*x, b*y)`, so the
 * retained sector is `signX = -a`, `signY = -b`, spanning `[arcStartRad, arcStartRad + pi/2]`.
 */
export const BEARING_QUADRANTS = Object.freeze([
  Object.freeze({ index: 0, label: '1', halfPlaneSigns: Object.freeze([1, 1]), signX: -1, signY: -1, arcStartRad: Math.PI }),
  Object.freeze({ index: 1, label: '2', halfPlaneSigns: Object.freeze([1, -1]), signX: -1, signY: 1, arcStartRad: Math.PI / 2 }),
  Object.freeze({ index: 2, label: '3', halfPlaneSigns: Object.freeze([-1, -1]), signX: 1, signY: 1, arcStartRad: 0 }),
  Object.freeze({ index: 3, label: '4', halfPlaneSigns: Object.freeze([-1, 1]), signX: 1, signY: -1, arcStartRad: (3 * Math.PI) / 2 }),
]);

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 0)) throw new Error('Axis must be a nonzero 3D vector.');
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Right-handed `(x, y, axis)` frame using +Y projection with +X fallback when
 * `axis` is nearly parallel to +/-Y (`||proj|| < 1e-6`, i.e. `||proj||^2 < 1e-12`),
 * rotated about `+axis` by `rotationDegrees`.
 *
 * Mirrors `pc/frames.py :: y_projected_frame`.
 *
 * @param {number[]} axisValues
 * @param {number} [rotationDegrees=0]
 * @returns {{ axis: number[], x: number[], y: number[] }}
 */
export function yProjectedFrame(axisValues, rotationDegrees = 0) {
  const axis = normalize3(axisValues);
  let x = [-axis[0] * axis[1], 1 - axis[1] * axis[1], -axis[2] * axis[1]];
  if (x[0] * x[0] + x[1] * x[1] + x[2] * x[2] < 1e-12) {
    x = [1 - axis[0] * axis[0], -axis[1] * axis[0], -axis[2] * axis[0]];
  }
  x = normalize3(x);
  if (rotationDegrees) {
    const rad = (rotationDegrees * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const k = cross3(axis, x);
    x = [x[0] * c + k[0] * s, x[1] * c + k[1] * s, x[2] * c + k[2] * s];
  }
  const y = normalize3(cross3(axis, x));
  return { axis, x, y };
}
