// Pure nearest-node index for additional result-field samples. The viewer
// builds one index per retained geometry; this module copies no field values
// and retains only typed node-order and split-axis indexes.

const LEAF_SIZE = 16;

function swap(order, a, b) {
  const value = order[a];
  order[a] = order[b];
  order[b] = value;
}

// Partition one node range so the requested median lands at `median`.
function partitionAtMedian(order, low, high, median, axis, points) {
  while (high - low > 1) {
    const pivot = points[order[(low + high) >> 1]][axis];
    let lower = low;
    let scan = low;
    let upper = high - 1;
    while (scan <= upper) {
      const value = points[order[scan]][axis];
      if (value < pivot) swap(order, lower++, scan++);
      else if (value > pivot) swap(order, scan, upper--);
      else scan++;
    }
    if (median < lower) high = lower;
    else if (median >= scan) low = scan;
    else return;
  }
}

/**
 * Build a balanced kd-tree over the distinct points referenced by `nodeIndex`.
 * Construction is lazy at the caller and uses O(referenced points) typed
 * storage; nearest queries inspect bounded leaves rather than the full mesh.
 * @param {ArrayLike<ArrayLike<number>>} points Undeformed geometry points.
 * @param {Uint32Array} nodeIndex Corner-to-node map for the current geometry.
 * @returns {{nearestNode: (point: ArrayLike<number>) => number | null} | null}
 */
export function createNearestNodeIndex(points, nodeIndex) {
  if (!points || !nodeIndex || !nodeIndex.length) return null;
  const used = new Uint8Array(points.length);
  let count = 0;
  for (let i = 0; i < nodeIndex.length; i++) {
    const node = nodeIndex[i];
    if (!used[node]) {
      used[node] = 1;
      count++;
    }
  }
  if (!count) return null;

  const order = new Uint32Array(count);
  let offset = 0;
  for (let i = 0; i < nodeIndex.length; i++) {
    const node = nodeIndex[i];
    if (used[node]) {
      used[node] = 0;
      order[offset++] = node;
    }
  }
  const axes = new Uint8Array(count);

  function build(low, high, depth) {
    if (high - low <= LEAF_SIZE) return;
    const axis = depth % 3;
    const median = (low + high) >> 1;
    axes[median] = axis;
    partitionAtMedian(order, low, high, median, axis, points);
    build(low, median, depth + 1);
    build(median + 1, high, depth + 1);
  }
  build(0, count, 0);

  function nearestNode(point) {
    if (!point || point.length !== 3 || !Number.isFinite(point[0]) ||
        !Number.isFinite(point[1]) || !Number.isFinite(point[2])) return null;
    let bestNode = null;
    let bestDistanceSq = Infinity;

    function search(low, high, depth) {
      if (low >= high) return;
      if (high - low <= LEAF_SIZE) {
        for (let i = low; i < high; i++) {
          const node = order[i];
          const candidate = points[node];
          const dx = point[0] - candidate[0];
          const dy = point[1] - candidate[1];
          const dz = point[2] - candidate[2];
          const distanceSq = dx * dx + dy * dy + dz * dz;
          if (distanceSq < bestDistanceSq) {
            bestDistanceSq = distanceSq;
            bestNode = node;
          }
        }
        return;
      }
      const median = (low + high) >> 1;
      const node = order[median];
      const candidate = points[node];
      const dx = point[0] - candidate[0];
      const dy = point[1] - candidate[1];
      const dz = point[2] - candidate[2];
      const distanceSq = dx * dx + dy * dy + dz * dz;
      if (distanceSq < bestDistanceSq) {
        bestDistanceSq = distanceSq;
        bestNode = node;
      }
      const axis = axes[median];
      const delta = point[axis] - candidate[axis];
      if (delta <= 0) {
        search(low, median, depth + 1);
        if (delta * delta < bestDistanceSq) search(median + 1, high, depth + 1);
      } else {
        search(median + 1, high, depth + 1);
        if (delta * delta < bestDistanceSq) search(low, median, depth + 1);
      }
    }

    search(0, count, 0);
    return bestNode;
  }

  return { nearestNode };
}
