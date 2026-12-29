// Draw order ("painter's order") for the isometric map. No DOM.
//
// Comparing only the middle points of two things goes wrong as soon as one of them is long: a bed beside a wall
// was painted over the wall. Instead every thing is a box in map units, two boxes are compared only if they
// overlap on screen, and the side that separates them says which one is in front.

const EPS = 1e-3; // boxes that only touch still count as separate
const SCREEN_EPS = 0.05; // SVG units

export const boxAt = (x0, y0, z0, x1, y1, z1) => ({ x0, y0, z0, x1, y1, z1 });

// Screen shape of a box as its extent across each of the three edge directions (enough to test overlap exactly).
function outline(cam, box, normals) {
  const corners = [];
  for (const x of [box.x0, box.x1]) {
    for (const y of [box.y0, box.y1]) {
      for (const z of [box.z0, box.z1]) corners.push(cam.iso(x, y, z));
    }
  }
  return normals.map(([nx, ny]) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const [sx, sy] of corners) {
      const d = sx * nx + sy * ny;
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
    return [lo, hi];
  });
}

function screenNormals(cam) {
  const origin = cam.iso(0, 0, 0);
  return [cam.iso(8, 0, 0), cam.iso(0, 8, 0), cam.iso(0, 0, 8)].map(([sx, sy]) => {
    const dx = sx - origin[0];
    const dy = sy - origin[1];
    const len = Math.hypot(dx, dy) || 1;
    return [-dy / len, dx / len];
  });
}

const overlapOnScreen = (a, b) =>
  a.every(([lo, hi], i) => lo < b[i][1] - SCREEN_EPS && b[i][0] < hi - SCREEN_EPS);

const middleDepth = (cam, b) =>
  ((b.x0 + b.x1) / 2) * cam.sinA + ((b.y0 + b.y1) / 2) * cam.cosA + ((b.z0 + b.z1) / 2) * 0.28;

// -1: `a` is behind `b` (draw it first), 1: `a` is in front, 0: they run through each other.
export function compareBoxes(cam, a, b) {
  // [a's far edge, b's near edge, a's near edge, b's far edge, how much "bigger" means "closer to the viewer"]
  const axes = [
    [a.x1, b.x0, a.x0, b.x1, cam.sinA],
    [a.y1, b.y0, a.y0, b.y1, cam.cosA],
    [a.z1, b.z0, a.z0, b.z1, 1], // we look down, so higher is closer
  ];
  for (const [aMax, bMin, aMin, bMax, toward] of axes) {
    if (Math.abs(toward) < EPS) continue;
    if (aMax <= bMin + EPS) return toward > 0 ? -1 : 1;
    if (bMax <= aMin + EPS) return toward > 0 ? 1 : -1;
  }
  return 0;
}

// Small binary heap of numbers, smallest first.
function heapPush(heap, value) {
  let i = heap.push(value) - 1;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (heap[parent] <= value) break;
    heap[i] = heap[parent];
    i = parent;
  }
  heap[i] = value;
}

function heapPop(heap) {
  const top = heap[0];
  const last = heap.pop();
  if (heap.length) {
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= heap.length) break;
      if (child + 1 < heap.length && heap[child + 1] < heap[child]) child += 1;
      if (heap[child] >= last) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = last;
  }
  return top;
}

// `items` = [{ box, ... }] -> the same objects, back to front, for this camera ({ iso, sinA, cosA }).
export function sortBoxes(items, cam) {
  const normals = screenNormals(cam);
  const list = items
    .map((item) => ({ item, depth: middleDepth(cam, item.box) }))
    .sort((a, b) => a.depth - b.depth);
  for (const entry of list) {
    entry.shape = outline(cam, entry.item.box, normals);
    entry.after = [];
    entry.waiting = 0;
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      if (!overlapOnScreen(list[i].shape, list[j].shape)) continue;
      // things that run through each other keep the order of their middle points (i before j)
      const [first, second] = compareBoxes(cam, list[i].item.box, list[j].item.box) > 0 ? [j, i] : [i, j];
      list[first].after.push(second);
      list[second].waiting += 1;
    }
  }

  const ready = [];
  list.forEach((entry, i) => {
    if (!entry.waiting) heapPush(ready, i);
  });
  const out = [];
  const done = new Array(list.length).fill(false);
  let stuckFrom = 0;
  while (out.length < list.length) {
    let i;
    if (ready.length) i = heapPop(ready);
    else {
      while (done[stuckFrom]) stuckFrom += 1; // three things overlapping in a circle: take the farthest
      i = stuckFrom;
    }
    if (done[i]) continue;
    done[i] = true;
    out.push(list[i].item);
    for (const j of list[i].after) {
      list[j].waiting -= 1;
      if (!list[j].waiting && !done[j]) heapPush(ready, j);
    }
  }
  return out;
}
