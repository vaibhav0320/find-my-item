// Room geometry shared by the home map and the floor-plan editor: cut-out pieces, rooms inside rooms
// and partition walls. Keep the rules in step with backend/app/services/shapes.py.
//
// A room entry is { x, y, w, h, cuts: [{x,y,w,h}], walls: [{x,y,dir,len,gap?}] }. x/y are on the floor grid;
// cuts and walls are relative to the room, so they move with it.

export const cutsOf = (e) => e.cuts || [];
export const wallsOf = (e) => e.walls || [];

const inRect = (r, x, y) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
const rectsTouch = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

// Is room-relative square (rx, ry) part of the room's own shape?
export const hasCell = (e, rx, ry) =>
  rx >= 0 && ry >= 0 && rx < e.w && ry < e.h && !cutsOf(e).some((c) => inRect(c, rx, ry));

export const coversCell = (e, gx, gy) => hasCell(e, gx - e.x, gy - e.y);

export function area(e) {
  if (!cutsOf(e).length) return e.w * e.h;
  let total = 0;
  for (let x = 0; x < e.w; x++) for (let y = 0; y < e.h; y++) if (hasCell(e, x, y)) total += 1;
  return total;
}

export function isOnePiece(e) {
  const left = new Set();
  for (let x = 0; x < e.w; x++) for (let y = 0; y < e.h; y++) if (hasCell(e, x, y)) left.add(`${x},${y}`);
  if (!left.size) return false;
  const todo = [left.values().next().value];
  left.delete(todo[0]);
  while (todo.length) {
    const [x, y] = todo.pop().split(",").map(Number);
    for (const key of [`${x + 1},${y}`, `${x - 1},${y}`, `${x},${y + 1}`, `${x},${y - 1}`]) {
      if (left.delete(key)) todo.push(key);
    }
  }
  return left.size === 0;
}

function sharedSquares(a, b) {
  let shared = 0;
  for (let x = 0; x < a.w; x++) {
    for (let y = 0; y < a.h; y++) if (hasCell(a, x, y) && coversCell(b, a.x + x, a.y + y)) shared += 1;
  }
  return shared;
}

// `inner` lies completely inside `outer` (and is smaller).
export function isInside(inner, outer) {
  if (!rectsTouch(inner, outer)) return false;
  const size = area(inner);
  return size < area(outer) && sharedSquares(inner, outer) === size;
}

// Two rooms may share a floor when they share no square, or one lies completely inside the other.
export function compatible(a, b) {
  if (!rectsTouch(a, b)) return true;
  const shared = sharedSquares(a, b);
  if (!shared) return true;
  const sizeA = area(a);
  const sizeB = area(b);
  return sizeA !== sizeB && shared === Math.min(sizeA, sizeB);
}

// The squares a room really has: its own shape minus the rooms lying inside it. Returns (rx, ry) => boolean.
export function floorTest(e, others = []) {
  const inner = others.filter((o) => o && o !== e && isInside(o, e));
  return (rx, ry) => hasCell(e, rx, ry) && !inner.some((o) => coversCell(o, e.x + rx, e.y + ry));
}

export function rectOnFloor(r, test) {
  for (let x = r.x; x < r.x + r.w; x++) for (let y = r.y; y < r.y + r.h; y++) if (!test(x, y)) return false;
  return true;
}

// True when a partition runs through the middle of the rectangle (room-relative).
export function wallCrosses(walls, r) {
  return (walls || []).some((wall) =>
    wall.dir === "h"
      ? r.y < wall.y && wall.y < r.y + r.h && wall.x < r.x + r.w && wall.x + wall.len > r.x
      : r.x < wall.x && wall.x < r.x + r.w && wall.y < r.y + r.h && wall.y + wall.len > r.y,
  );
}

// The biggest rectangle of floor, for room names, pins and new walls.
export function largestRect(w, h, test) {
  let best = { x: 0, y: 0, w: 0, h: 0 };
  let bestScore = -1;
  const heights = new Array(w).fill(0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) heights[x] = test(x, y) ? heights[x] + 1 : 0;
    for (let x0 = 0; x0 < w; x0++) {
      let low = Infinity;
      for (let x1 = x0; x1 < w && heights[x1]; x1++) {
        low = Math.min(low, heights[x1]);
        const width = x1 - x0 + 1;
        const score = width * low + Math.min(width, low) / 100;
        if (score > bestScore) {
          bestScore = score;
          best = { x: x0, y: y - low + 1, w: width, h: low };
        }
      }
    }
  }
  return best;
}

// Closed outlines of a set of squares, as lists of corner points (clockwise; holes run the other way).
export function outlineLoops(w, h, test) {
  const has = (x, y) => x >= 0 && y >= 0 && x < w && y < h && test(x, y);
  const from = new Map(); // "x,y" -> edges starting there
  const add = (x0, y0, x1, y1) => {
    const key = `${x0},${y0}`;
    if (!from.has(key)) from.set(key, []);
    from.get(key).push({ x0, y0, x1, y1 });
  };
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      if (!has(x, y)) continue;
      if (!has(x, y - 1)) add(x, y, x + 1, y);
      if (!has(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!has(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!has(x - 1, y)) add(x, y + 1, x, y);
    }
  }
  const loops = [];
  while (from.size) {
    let [edges] = from.values();
    let edge = edges[0];
    const points = [];
    while (edge) {
      const key = `${edge.x0},${edge.y0}`;
      edges = from.get(key);
      edges.splice(edges.indexOf(edge), 1);
      if (!edges.length) from.delete(key);
      points.push([edge.x0, edge.y0]);
      const next = from.get(`${edge.x1},${edge.y1}`) || [];
      const dx = edge.x1 - edge.x0;
      const dy = edge.y1 - edge.y0;
      // where two outlines meet at a corner, turn right so each stays with its own squares
      edge = next.find((n) => n.x1 - n.x0 === -dy && n.y1 - n.y0 === dx) || next[0];
    }
    const corners = points.filter((p, i) => {
      const a = points[(i - 1 + points.length) % points.length];
      const b = points[(i + 1) % points.length];
      return (a[0] - p[0]) * (b[1] - p[1]) !== (a[1] - p[1]) * (b[0] - p[0]);
    });
    loops.push(corners);
  }
  return loops;
}

// Move an outline `d` squares towards the floor side.
export function insetLoop(loop, d) {
  const normal = (a, b) => [-Math.sign(b[1] - a[1]), Math.sign(b[0] - a[0])];
  return loop.map((p, i) => {
    const n1 = normal(loop[(i - 1 + loop.length) % loop.length], p);
    const n2 = normal(p, loop[(i + 1) % loop.length]);
    return [p[0] + d * (n1[0] + n2[0]), p[1] + d * (n1[1] + n2[1])];
  });
}

// Every straight piece of wall of a room's own shape: { side, inset, start, len }.
// `side` is the way the wall faces, `inset` how far it sits in from that side of the room's rectangle.
export function wallRuns(e) {
  const runs = [];
  for (const side of ["N", "E", "S", "W"]) {
    const horizontal = side === "N" || side === "S";
    const along = horizontal ? e.w : e.h;
    const depth = horizontal ? e.h : e.w;
    for (let inset = 0; inset < depth; inset++) {
      const row = side === "N" || side === "W" ? inset : depth - inset - 1;
      const behind = side === "N" || side === "W" ? row - 1 : row + 1;
      const isWall = (i) =>
        horizontal ? hasCell(e, i, row) && !hasCell(e, i, behind) : hasCell(e, row, i) && !hasCell(e, behind, i);
      for (let i = 0; i < along; i++) {
        if (!isWall(i)) continue;
        let end = i + 1;
        while (end < along && isWall(end)) end += 1;
        runs.push({ side, inset, start: i, len: end - i });
        i = end;
      }
    }
  }
  return runs;
}

// Where a door's wall is on the floor grid: { horizontal, line, from }.
export function doorLine(e, door) {
  const side = door?.side || "S";
  const inset = door?.inset || 0;
  const offset = door?.offset ?? 0;
  if (side === "N") return { horizontal: true, line: e.y + inset, from: e.x + offset };
  if (side === "S") return { horizontal: true, line: e.y + e.h - inset, from: e.x + offset };
  if (side === "W") return { horizontal: false, line: e.x + inset, from: e.y + offset };
  return { horizontal: false, line: e.x + e.w - inset, from: e.y + offset };
}

// The row of squares just inside a door (room-relative), so furniture can keep clear of it.
export function doorStep(e, door, len) {
  const inset = door.inset || 0;
  if (door.side === "N") return { x: door.offset, y: inset, w: len, h: 1 };
  if (door.side === "S") return { x: door.offset, y: e.h - inset - 1, w: len, h: 1 };
  if (door.side === "W") return { x: inset, y: door.offset, w: 1, h: len };
  return { x: e.w - inset - 1, y: door.offset, w: 1, h: len };
}

// Keep cuts and walls sensible when a room is resized: pieces against the right or bottom edge stay there.
// Returns null when the new size would leave no room or split it in two.
export function resizeShape(e, w, h) {
  const fit = (start, len, oldSize, size) => {
    if (start + len !== oldSize) return [Math.min(start, size), Math.max(0, Math.min(len, size - start))];
    if (start === 0) return [0, size];
    const kept = Math.min(len, size);
    return [size - kept, kept];
  };
  const cuts = [];
  for (const c of cutsOf(e)) {
    const [x, cw] = fit(c.x, c.w, e.w, w);
    const [y, ch] = fit(c.y, c.h, e.h, h);
    if (cw >= 1 && ch >= 1) cuts.push({ x, y, w: cw, h: ch });
  }
  const walls = [];
  for (const wall of wallsOf(e)) {
    const flat = wall.dir === "h";
    const [start, len] = flat ? fit(wall.x, wall.len, e.w, w) : fit(wall.y, wall.len, e.h, h);
    const line = Math.min(flat ? wall.y : wall.x, (flat ? h : w) - 1);
    if (len < 1 || line < 1) continue;
    const next = flat ? { x: start, y: line, dir: "h", len } : { x: line, y: start, dir: "v", len };
    if (wall.gap) {
      const width = Math.min(wall.gap.width, len);
      next.gap = { ...wall.gap, width, offset: Math.min(wall.gap.offset, len - width) };
    }
    walls.push(next);
  }
  const next = { ...e, w, h, cuts, walls };
  return !cuts.length || isOnePiece(next) ? next : null;
}
