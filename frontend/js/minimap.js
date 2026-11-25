// Home floor map (3D isometric cutaway view) + shared floor-plan geometry helpers.
// - Shows the floor list to choose from and the interactive 3D map (plus a compact "Edit map" link on Home).
// - Tap any room on the map to open that room directly; tap any stairs to jump to the connected floor.
// - On a Place or Item page, the current room and cabinet are marked "You are here".
// - Room placement, multi-door editing, directional stairs, and floor management live in map.html (js/map.js).
import { button, fill, h } from "./ui.js?v=5";

export const GRID_W = 40;
export const GRID_H = 28;
export const MIN_ROOM = 2;
export const DOOR = 3; // standard 3-unit wide door (clamped to 2 on narrow 2-unit walls)
export const STAIRS_W = 3;
export const STAIRS_H = 4;
export const AUTO_SIZES = [[10, 8], [8, 6], [6, 5], [4, 4], [3, 3], [2, 2]];

export const SIDES = [
  { key: "N", label: "Top" },
  { key: "E", label: "Right" },
  { key: "S", label: "Bottom" },
  { key: "W", label: "Left" },
];

export const DOOR_SVG =
  '<svg viewBox="0 0 2 2" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="0.15" stroke-linecap="round">' +
  '<path d="M0 2V0"/><path d="M0 0A2 2 0 0 1 2 2" stroke-dasharray="0.3 0.24"/></svg>';
export const STAIRS_SVG =
  '<svg viewBox="0 0 3 4" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="0.12">' +
  '<rect x="0.06" y="0.06" width="2.88" height="3.88"/><path d="M0 0.8H3M0 1.6H3M0 2.4H3M0 3.2H3"/></svg>';

// 30-degree isometric projection constants (SVG user units per grid square)
const ISO_X = 17.32;
const ISO_Y = 10;
const ISO_Z = 16.5;
const WALL_H = 2.24;
const WALL_T = 0.28;
const DOOR_H = 2.08;

let clipSeq = 0;

const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined && child !== false) {
      node.append(child.nodeType ? child : document.createTextNode(String(child)));
    }
  }
  return node;
}

// ---------- pure geometry (shared with js/map.js) ----------
export const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
export const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
export const validRect = (r) =>
  [r.x, r.y, r.w, r.h].every(Number.isInteger) &&
  r.w >= MIN_ROOM && r.h >= MIN_ROOM && r.x >= 0 && r.y >= 0 && r.x + r.w <= GRID_W && r.y + r.h <= GRID_H;

export function findFreeSpot(taken, sizes = AUTO_SIZES) {
  for (const [w, h] of sizes) {
    if (w < MIN_ROOM || h < MIN_ROOM || w > GRID_W || h > GRID_H) continue;
    for (let y = 0; y + h <= GRID_H; y++) {
      for (let x = 0; x + w <= GRID_W; x++) {
        const rect = { x, y, w, h };
        if (!taken.some((t) => overlaps(t, rect))) return rect;
      }
    }
  }
  return null;
}

export const wallLength = (e, side) => (side === "N" || side === "S" ? e.w : e.h);
export const doorWidthForWall = (wallLen) => Math.min(DOOR, Math.max(1, wallLen));

function validOffsetsOnWall(wLen, dLen, existingOffsets) {
  const max = Math.max(0, wLen - dLen);
  const out = [];
  for (let off = 0; off <= max; off++) {
    if (!existingOffsets.some((o) => off < o + dLen && o < off + dLen)) out.push(off);
  }
  return out;
}

function evenOffsets(wLen, dLen, count) {
  const slack = Math.max(0, wLen - count * dLen);
  const out = [];
  for (let i = 0; i < count; i++) {
    const gap = Math.floor(((i + 1) * slack) / (count + 1));
    const prevEnd = i === 0 ? 0 : out[i - 1] + dLen;
    out.push(Math.max(prevEnd, i * dLen + gap));
  }
  return out;
}

// Normalize a room's doors array so every door fits its wall and no two doors on the same wall overlap.
export function fixDoor(e) {
  const rawList =
    Array.isArray(e.doors) && e.doors.length
      ? e.doors
      : [{ side: e.door_side, offset: e.door_offset }];

  const cleaned = rawList.map((d) => ({
    side: SIDES.some((s) => s.key === d?.side) ? d.side : "S",
    offset: Number.isInteger(d?.offset) ? d.offset : null,
  }));

  const placedBySide = { N: [], E: [], S: [], W: [] };
  const result = [];
  const overflow = [];

  for (const d of cleaned) {
    const wLen = wallLength(e, d.side);
    const dLen = doorWidthForWall(wLen);
    const max = Math.max(0, wLen - dLen);
    const wanted = d.offset !== null ? clamp(d.offset, 0, max) : Math.floor(max / 2);
    const valid = validOffsetsOnWall(wLen, dLen, placedBySide[d.side]);
    if (valid.length) {
      const chosen = valid.reduce((best, cur) => (Math.abs(cur - wanted) < Math.abs(best - wanted) ? cur : best), valid[0]);
      placedBySide[d.side].push(chosen);
      result.push({ side: d.side, offset: chosen });
    } else if ((placedBySide[d.side].length + 1) * dLen <= wLen) {
      const count = placedBySide[d.side].length + 1;
      const repacked = evenOffsets(wLen, dLen, count);
      placedBySide[d.side] = [...repacked];
      let idx = 0;
      for (const item of result) {
        if (item.side === d.side) item.offset = repacked[idx++];
      }
      result.push({ side: d.side, offset: repacked[idx] });
    } else {
      overflow.push(d);
    }
  }

  for (const extra of overflow) {
    for (const candidate of ["S", "E", "N", "W"]) {
      const wLen = wallLength(e, candidate);
      const dLen = doorWidthForWall(wLen);
      const valid = validOffsetsOnWall(wLen, dLen, placedBySide[candidate]);
      if (valid.length) {
        const mid = Math.floor((wLen - dLen) / 2);
        const chosen = valid.reduce((best, cur) => (Math.abs(cur - mid) < Math.abs(best - mid) ? cur : best), valid[0]);
        placedBySide[candidate].push(chosen);
        result.push({ side: candidate, offset: chosen });
        break;
      }
    }
  }

  if (!result.length) {
    const wLen = wallLength(e, "S");
    const dLen = doorWidthForWall(wLen);
    result.push({ side: "S", offset: Math.floor(Math.max(0, wLen - dLen) / 2) });
  }

  return {
    ...e,
    doors: result,
    door_side: result[0].side,
    door_offset: result[0].offset,
  };
}

export function doorCenterFor(e, door) {
  const side = door?.side || "S";
  const dLen = doorWidthForWall(wallLength(e, side));
  const offset = door?.offset ?? 0;
  const half = dLen / 2;
  if (side === "N") return { x: e.x + offset + half, y: e.y, len: dLen };
  if (side === "S") return { x: e.x + offset + half, y: e.y + e.h, len: dLen };
  if (side === "W") return { x: e.x, y: e.y + offset + half, len: dLen };
  return { x: e.x + e.w, y: e.y + offset + half, len: dLen };
}

export function doorCenter(e) {
  const first = (e.doors && e.doors[0]) || { side: e.door_side || "S", offset: e.door_offset || 0 };
  return doorCenterFor(e, first);
}

// Add one more door to a room on the best open wall (or another free spot if all 4 walls already have one).
export function addDoorToRoom(e) {
  const cur = fixDoor(e);
  if (cur.doors.length >= 16) return null;
  const counts = { N: 0, E: 0, S: 0, W: 0 };
  for (const d of cur.doors) counts[d.side] = (counts[d.side] || 0) + 1;
  const orderedSides = ["S", "E", "N", "W"].sort((a, b) => counts[a] - counts[b]);

  for (const side of orderedSides) {
    const wLen = wallLength(cur, side);
    const dLen = doorWidthForWall(wLen);
    if ((counts[side] + 1) * dLen <= wLen) {
      const next = fixDoor({ ...cur, doors: [...cur.doors, { side, offset: null }] });
      if (next.doors.length > cur.doors.length) return next;
    }
  }
  return null;
}

// Move door `doorIdx` onto `side` (returns null if `side` is already full of other doors).
export function setDoorWall(e, doorIdx, side) {
  const cur = fixDoor(e);
  if (doorIdx < 0 || doorIdx >= cur.doors.length) return null;
  const wLen = wallLength(cur, side);
  const dLen = doorWidthForWall(wLen);
  const othersOnSide = cur.doors.filter((d, i) => i !== doorIdx && d.side === side);
  if ((othersOnSide.length + 1) * dLen > wLen) return null;

  const existingOffsets = othersOnSide.map((d) => d.offset);
  const valid = validOffsetsOnWall(wLen, dLen, existingOffsets);
  const nextDoors = cur.doors.map((d) => ({ ...d }));
  if (valid.length) {
    const mid = Math.floor((wLen - dLen) / 2);
    const chosen = valid.reduce((best, c) => (Math.abs(c - mid) < Math.abs(best - mid) ? c : best), valid[0]);
    nextDoors[doorIdx] = { side, offset: chosen };
  } else {
    const repacked = evenOffsets(wLen, dLen, othersOnSide.length + 1);
    let k = 0;
    for (let i = 0; i < nextDoors.length; i++) {
      if (i === doorIdx || nextDoors[i].side === side) {
        nextDoors[i] = { side, offset: repacked[k++] };
      }
    }
  }
  return fixDoor({ ...cur, doors: nextDoors });
}

// Drag door `doorIdx` toward `(side, rawOffset)` without overlapping sibling doors on that wall.
export function dragDoorTo(e, doorIdx, side, rawOffset) {
  const cur = fixDoor(e);
  if (doorIdx < 0 || doorIdx >= cur.doors.length) return cur;
  const wLen = wallLength(cur, side);
  const dLen = doorWidthForWall(wLen);
  const othersOnSide = cur.doors.filter((d, i) => i !== doorIdx && d.side === side).map((d) => d.offset);
  const valid = validOffsetsOnWall(wLen, dLen, othersOnSide);
  if (!valid.length) return cur;
  const wanted = clamp(rawOffset, 0, Math.max(0, wLen - dLen));
  const chosen = valid.reduce((best, c) => (Math.abs(c - wanted) < Math.abs(best - wanted) ? c : best), valid[0]);
  const nextDoors = cur.doors.map((d, i) => (i === doorIdx ? { side, offset: chosen } : { ...d }));
  return {
    ...cur,
    doors: nextDoors,
    door_side: nextDoors[0].side,
    door_offset: nextDoors[0].offset,
  };
}

// Button/keyboard twin for sliding door `doorIdx` along its current wall by `delta` (-1 or +1).
export function slideDoorAlongWall(e, doorIdx, delta) {
  const cur = fixDoor(e);
  const door = cur.doors[doorIdx];
  if (!door) return cur;
  const wLen = wallLength(cur, door.side);
  const dLen = doorWidthForWall(wLen);
  const othersOnSide = cur.doors.filter((d, i) => i !== doorIdx && d.side === door.side).map((d) => d.offset);
  const valid = validOffsetsOnWall(wLen, dLen, othersOnSide);
  const step = delta < 0 ? -1 : 1;
  const candidates = step < 0 ? valid.filter((v) => v < door.offset).reverse() : valid.filter((v) => v > door.offset);
  if (!candidates.length) return cur;
  const nextDoors = cur.doors.map((d, i) => (i === doorIdx ? { ...d, offset: candidates[0] } : { ...d }));
  return {
    ...cur,
    doors: nextDoors,
    door_side: nextDoors[0].side,
    door_offset: nextDoors[0].offset,
  };
}

export function normalizeFloorStairs(floor) {
  if (!floor) return [];
  if (Array.isArray(floor.stairs) && floor.stairs.length) {
    return floor.stairs.map((s) => ({
      x: clamp(Math.round(Number(s.x) || 0), 0, GRID_W - STAIRS_W),
      y: clamp(Math.round(Number(s.y) || 0), 0, GRID_H - STAIRS_H),
      direction: s.direction === "down" ? "down" : "up",
    }));
  }
  if (Number.isInteger(floor.stairs_x) && Number.isInteger(floor.stairs_y)) {
    return [
      {
        x: clamp(floor.stairs_x, 0, GRID_W - STAIRS_W),
        y: clamp(floor.stairs_y, 0, GRID_H - STAIRS_H),
        direction: "up",
      },
    ];
  }
  return [];
}

export function targetFloorForStair(floors, currentFloorId, direction) {
  const idx = floors.findIndex((f) => f.id === currentFloorId);
  if (idx < 0) return null;
  return direction === "down"
    ? (idx > 0 ? floors[idx - 1] : null)
    : (idx + 1 < floors.length ? floors[idx + 1] : null);
}

// Compute wall units where stairs cross or connect through walls so walls never slice through stairs.
export function computeStairWallGaps(here, plan, stairsList) {
  const grid = Array.from({ length: GRID_W }, () => Array(GRID_H).fill(null));
  for (const room of here) {
    const e = plan.get(room.id);
    if (!e) continue;
    for (let gx = e.x; gx < e.x + e.w; gx++) {
      for (let gy = e.y; gy < e.y + e.h; gy++) {
        if (gx >= 0 && gx < GRID_W && gy >= 0 && gy < GRID_H) grid[gx][gy] = room;
      }
    }
  }
  const cellAt = (gx, gy) => (gx >= 0 && gx < GRID_W && gy >= 0 && gy < GRID_H ? grid[gx][gy] : null);
  const stairGapH = new Set();
  const stairGapV = new Set();

  for (const st of stairsList) {
    let insideSomeRoom = false;
    for (let gx = st.x; gx < st.x + STAIRS_W; gx++) {
      for (let gy = st.y; gy < st.y + STAIRS_H; gy++) {
        if (cellAt(gx, gy)) insideSomeRoom = true;
      }
    }

    // 1. Any wall strictly crossed by the stair body must open completely.
    for (let gy = st.y + 1; gy < st.y + STAIRS_H; gy++) {
      for (let gx = st.x; gx < st.x + STAIRS_W; gx++) {
        if (cellAt(gx, gy - 1) !== cellAt(gx, gy)) stairGapH.add(`${gx},${gy}`);
      }
    }
    for (let gx = st.x + 1; gx < st.x + STAIRS_W; gx++) {
      for (let gy = st.y; gy < st.y + STAIRS_H; gy++) {
        if (cellAt(gx - 1, gy) !== cellAt(gx, gy)) stairGapV.add(`${gx},${gy}`);
      }
    }

    // 2. Top & bottom landings open when connecting two rooms or when exterior stairs touch a room wall.
    let openedLanding = false;
    for (const gy of [st.y, st.y + STAIRS_H]) {
      for (let gx = st.x; gx < st.x + STAIRS_W; gx++) {
        const nRoom = cellAt(gx, gy - 1);
        const sRoom = cellAt(gx, gy);
        if (nRoom === sRoom) continue;
        if ((nRoom && sRoom) || !insideSomeRoom) {
          stairGapH.add(`${gx},${gy}`);
          openedLanding = true;
        }
      }
    }

    // 3. Exterior stairs placed flush alongside a room's East/West wall get a doorway opening into that room.
    if (!insideSomeRoom && !openedLanding) {
      for (const gx of [st.x, st.x + STAIRS_W]) {
        for (let gy = st.y; gy < st.y + STAIRS_H; gy++) {
          if (cellAt(gx - 1, gy) !== cellAt(gx, gy)) stairGapV.add(`${gx},${gy}`);
        }
      }
    }
  }

  return { grid, cellAt, stairGapH, stairGapV };
}

// Where every placed room sits. Rooms marked plan_unplaced stay off the map.
// Saved rectangles are kept; rooms with none (and not unplaced) get the first free spot.
export function computeLayout(rooms, defaultFloorId, { ignoreUnplaced = false } = {}) {
  const plan = new Map();
  const perFloor = new Map();
  for (const r of rooms) {
    if (!ignoreUnplaced && r.plan_unplaced) continue;
    const fid = r.floor_id ?? defaultFloorId;
    if (!perFloor.has(fid)) perFloor.set(fid, []);
    perFloor.get(fid).push(r);
  }
  for (const [fid, list] of perFloor) {
    const taken = [];
    const loose = [];
    for (const r of [...list].sort((a, b) => a.id - b.id)) {
      const rect = { x: r.plan_x, y: r.plan_y, w: r.plan_w, h: r.plan_h };
      if (!ignoreUnplaced && validRect(rect) && !taken.some((t) => overlaps(t, rect))) {
        taken.push(rect);
        plan.set(
          r.id,
          fixDoor({
            floor_id: fid,
            ...rect,
            doors: r.doors,
            door_side: r.door_side,
            door_offset: r.door_offset,
          }),
        );
      } else {
        loose.push(r);
      }
    }
    for (const r of loose) {
      const rect = findFreeSpot(taken, AUTO_SIZES) || { x: 0, y: 0, w: MIN_ROOM, h: MIN_ROOM };
      taken.push(rect);
      plan.set(r.id, fixDoor({ floor_id: fid, ...rect }));
    }
  }
  return plan;
}

// ---------- isometric 3D projection helpers ----------
const iso = (gx, gy, gz = 0) => [
  Number(((gx - gy) * ISO_X).toFixed(2)),
  Number(((gx + gy) * ISO_Y - gz * ISO_Z).toFixed(2)),
];
const pts = (coords) => coords.map(([x, y]) => `${x},${y}`).join(" ");
const poly = (coords, fillCol, extra = {}) =>
  svgEl("polygon", {
    points: pts(coords),
    fill: fillCol,
    stroke: extra.stroke ?? fillCol,
    "stroke-width": extra["stroke-width"] ?? "0.45",
    "stroke-linejoin": "round",
    ...extra,
  });

// Axis-aligned 3D rectangular prism [x0..x1, y0..y1, z0..z1] viewed from South-East-Above (+x, +y, +z).
function isoBox(x0, y0, z0, x1, y1, z1, { top, south, east, cls = null, rimStroke = false }) {
  const p000 = iso(x0, y0, z0), p100 = iso(x1, y0, z0), p110 = iso(x1, y1, z0), p010 = iso(x0, y1, z0);
  const p001 = iso(x0, y0, z1), p101 = iso(x1, y0, z1), p111 = iso(x1, y1, z1), p011 = iso(x0, y1, z1);
  return svgEl(
    "g",
    { class: cls },
    poly([p010, p110, p111, p011], south),
    poly([p100, p110, p111, p101], east),
    poly(
      [p001, p101, p111, p011],
      top,
      rimStroke ? { stroke: "var(--iso-rim-line)", "stroke-width": "0.55" } : {},
    ),
  );
}

// Find the top-level room and the cabinet directly inside it for any location id.
function resolveFocus(byId, targetId) {
  if (!targetId || !byId.has(targetId)) return { roomId: null, cabinetId: null, targetLoc: null };
  const chain = [];
  let cur = byId.get(targetId);
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parent_id ? byId.get(cur.parent_id) : null;
  }
  return {
    roomId: chain[0]?.kind === "room" ? chain[0].id : null,
    cabinetId: chain.length >= 2 ? chain[1].id : null,
    targetLoc: byId.get(targetId) || null,
  };
}

// Larger, full-cutout 3D open doorway with jamb posts, threshold, floor swing arc, panelled leaf & brass knob.
// Hinges are chosen per wall so every door swings into its room AND faces the isometric camera wide-on.
function buildIsoDoor(orient, x0, y0, x1, y1, side, isExterior) {
  const frameCol = "var(--iso-door-frame)";
  const frameTop = "var(--iso-cab-floor-top)";
  const leafCol = orient === "H" ? "var(--iso-door)" : "var(--iso-door-shade)";
  const leafTopCol = "var(--iso-cab-top)";
  const panelCol = "var(--iso-door-panel)";
  const knobCol = "var(--iso-door-knob)";
  const postW = 0.22;
  const zTop = DOOR_H;

  if (orient === "H") {
    const span = x1 - x0;
    const ym = (y0 + y1) / 2;
    const sill = poly(
      [iso(x0, y0 - 0.08, 0.02), iso(x1, y0 - 0.08, 0.02), iso(x1, y1 + 0.08, 0.02), iso(x0, y1 + 0.08, 0.02)],
      "var(--iso-cab-floor-top)",
      { stroke: frameCol, "stroke-width": "0.5" },
    );
    const matY0 = side === "N" ? y0 - 0.72 : y1 + 0.06;
    const matY1 = side === "N" ? y0 - 0.06 : y1 + 0.72;
    const mat = isExterior
      ? poly(
          [iso(x0 + 0.16, matY0, 0.01), iso(x1 - 0.16, matY0, 0.01), iso(x1 - 0.16, matY1, 0.01), iso(x0 + 0.16, matY1, 0.01)],
          "var(--iso-mat)",
        )
      : null;

    const postL = isoBox(x0, y0 - 0.03, 0, x0 + postW, y1 + 0.03, zTop + 0.08, {
      top: frameTop, south: frameCol, east: panelCol, rimStroke: true,
    });
    const postR = isoBox(x1 - postW, y0 - 0.03, 0, x1, y1 + 0.03, zTop + 0.08, {
      top: frameTop, south: frameCol, east: panelCol, rimStroke: true,
    });

    const leafLen = Math.max(1.35, (span - postW * 2) * 0.86);
    const hx = side === "N" ? x1 - postW : x0 + postW;
    const hy = ym;
    const tx = side === "N" ? hx - leafLen * 0.78 : hx + leafLen * 0.78;
    const ty = side === "N" ? hy + leafLen * 0.44 : hy - leafLen * 0.44;
    const closedX = side === "N" ? x0 + postW : x1 - postW;

    const arcPts = [iso(hx, hy, 0.03)];
    const steps = 8;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const ang = t * 0.54;
      const dirX = side === "N" ? -1 : 1;
      const dirY = side === "N" ? 1 : -1;
      arcPts.push(iso(hx + dirX * leafLen * Math.cos(ang), hy + dirY * leafLen * Math.sin(ang), 0.03));
    }
    const swing = poly(arcPts, "var(--iso-ao)", {
      stroke: frameCol,
      "stroke-width": "0.65",
      "stroke-dasharray": "2.2 1.8",
    });
    const closedLine = svgEl("line", {
      x1: iso(hx, hy, 0.03)[0], y1: iso(hx, hy, 0.03)[1],
      x2: iso(closedX, hy, 0.03)[0], y2: iso(closedX, hy, 0.03)[1],
      stroke: frameCol, "stroke-width": "0.65", "stroke-dasharray": "2 2",
    });

    const thick = 0.09;
    const nx = thick * 0.45;
    const ny = thick * 0.85;
    const f0 = iso(hx, hy + ny, 0.04), f1 = iso(tx, ty + ny, 0.04);
    const f2 = iso(tx, ty + ny, zTop), f3 = iso(hx, hy + ny, zTop);
    const b0 = iso(hx - nx, hy, 0.04), b1 = iso(tx - nx, ty, 0.04);
    const b2 = iso(tx - nx, ty, zTop), b3 = iso(hx - nx, hy, zTop);

    const leafFace = poly([f0, f1, f2, f3], leafCol, { stroke: frameCol, "stroke-width": "0.8" });
    const leafEdge = poly([b1, f1, f2, b2], panelCol);
    const leafTop = poly([b3, b2, f2, f3], leafTopCol, { stroke: frameCol, "stroke-width": "0.55" });

    const lerp2 = (u, z) => iso(hx + (tx - hx) * u, hy + ny + (ty - hy) * u, z);
    const pTop = poly([lerp2(0.14, 1.12), lerp2(0.84, 1.12), lerp2(0.84, zTop - 0.2), lerp2(0.14, zTop - 0.2)], "none", {
      stroke: panelCol, "stroke-width": "0.95",
    });
    const pBot = poly([lerp2(0.14, 0.22), lerp2(0.84, 0.22), lerp2(0.84, 0.94), lerp2(0.14, 0.94)], "none", {
      stroke: panelCol, "stroke-width": "0.95",
    });
    const [kx, ky] = lerp2(0.82, 1.02);
    const knob = svgEl("circle", { cx: kx, cy: ky, r: "1.95", fill: knobCol, stroke: frameCol, "stroke-width": "0.55" });

    return svgEl("g", { class: "plan-door" }, mat, sill, swing, closedLine, postL, leafEdge, leafFace, pTop, pBot, leafTop, knob, postR);
  }

  // Vertical wall ("W" or "E")
  const span = y1 - y0;
  const xm = (x0 + x1) / 2;
  const sill = poly(
    [iso(x0 - 0.08, y0, 0.02), iso(x1 + 0.08, y0, 0.02), iso(x1 + 0.08, y1, 0.02), iso(x0 - 0.08, y1, 0.02)],
    "var(--iso-cab-floor-top)",
    { stroke: frameCol, "stroke-width": "0.5" },
  );
  const matX0 = side === "W" ? x0 - 0.72 : x1 + 0.06;
  const matX1 = side === "W" ? x0 - 0.06 : x1 + 0.72;
  const mat = isExterior
    ? poly(
        [iso(matX0, y0 + 0.16, 0.01), iso(matX1, y0 + 0.16, 0.01), iso(matX1, y1 - 0.16, 0.01), iso(matX0, y1 - 0.16, 0.01)],
        "var(--iso-mat)",
      )
    : null;

  const postN = isoBox(x0 - 0.03, y0, 0, x1 + 0.03, y0 + postW, zTop + 0.08, {
    top: frameTop, south: frameCol, east: panelCol, rimStroke: true,
  });
  const postS = isoBox(x0 - 0.03, y1 - postW, 0, x1 + 0.03, y1, zTop + 0.08, {
    top: frameTop, south: frameCol, east: panelCol, rimStroke: true,
  });

  const leafLen = Math.max(1.35, (span - postW * 2) * 0.86);
  const hx = xm;
  const hy = side === "W" ? y1 - postW : y0 + postW;
  const tx = side === "W" ? hx + leafLen * 0.44 : hx - leafLen * 0.44;
  const ty = side === "W" ? hy - leafLen * 0.78 : hy + leafLen * 0.78;
  const closedY = side === "W" ? y0 + postW : y1 - postW;

  const arcPts = [iso(hx, hy, 0.03)];
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = t * 0.54;
    const dirX = side === "W" ? 1 : -1;
    const dirY = side === "W" ? -1 : 1;
    arcPts.push(iso(hx + dirX * leafLen * Math.sin(ang), hy + dirY * leafLen * Math.cos(ang), 0.03));
  }
  const swing = poly(arcPts, "var(--iso-ao)", {
    stroke: frameCol,
    "stroke-width": "0.65",
    "stroke-dasharray": "2.2 1.8",
  });
  const closedLine = svgEl("line", {
    x1: iso(hx, hy, 0.03)[0], y1: iso(hx, hy, 0.03)[1],
    x2: iso(hx, closedY, 0.03)[0], y2: iso(hx, closedY, 0.03)[1],
    stroke: frameCol, "stroke-width": "0.65", "stroke-dasharray": "2 2",
  });

  const thick = 0.09;
  const nx = thick * 0.85;
  const ny = thick * 0.45;
  const f0 = iso(hx + nx, hy, 0.04), f1 = iso(tx + nx, ty, 0.04);
  const f2 = iso(tx + nx, ty, zTop), f3 = iso(hx + nx, hy, zTop);
  const b0 = iso(hx, hy - ny, 0.04), b1 = iso(tx, ty - ny, 0.04);
  const b2 = iso(tx, ty - ny, zTop), b3 = iso(hx, hy - ny, zTop);

  const leafFace = poly([f0, f1, f2, f3], leafCol, { stroke: frameCol, "stroke-width": "0.8" });
  const leafEdge = poly([b1, f1, f2, b2], panelCol);
  const leafTop = poly([b3, b2, f2, f3], leafTopCol, { stroke: frameCol, "stroke-width": "0.55" });

  const lerp2 = (u, z) => iso(hx + nx + (tx - hx) * u, hy + (ty - hy) * u, z);
  const pTop = poly([lerp2(0.14, 1.12), lerp2(0.84, 1.12), lerp2(0.84, zTop - 0.2), lerp2(0.14, zTop - 0.2)], "none", {
    stroke: panelCol, "stroke-width": "0.95",
  });
  const pBot = poly([lerp2(0.14, 0.22), lerp2(0.84, 0.22), lerp2(0.84, 0.94), lerp2(0.14, 0.94)], "none", {
    stroke: panelCol, "stroke-width": "0.95",
  });
  const [kx, ky] = lerp2(0.82, 1.02);
  const knob = svgEl("circle", { cx: kx, cy: ky, r: "1.95", fill: knobCol, stroke: frameCol, "stroke-width": "0.55" });

  return svgEl("g", { class: "plan-door" }, mat, sill, swing, closedLine, postN, leafEdge, leafFace, pTop, pBot, leafTop, knob, postS);
}

function buildIsoWindow(orient, x0, y0, x1, y1) {
  const z0 = 0.68, z1 = 1.72;
  const frameCol = "var(--iso-win-frame)";
  const glassCol = "var(--iso-glass)";
  const glintCol = "var(--iso-glass-glint)";
  if (orient === "H") {
    const wy = y1 + 0.025;
    const mx = (x0 + x1) / 2;
    return svgEl(
      "g",
      { class: "iso-window" },
      poly([iso(x0, wy, z0), iso(x1, wy, z0), iso(x1, wy, z1), iso(x0, wy, z1)], frameCol),
      poly([iso(x0 + 0.14, wy, z0 + 0.11), iso(x1 - 0.14, wy, z0 + 0.11), iso(x1 - 0.14, wy, z1 - 0.11), iso(x0 + 0.14, wy, z1 - 0.11)], glassCol),
      poly([iso(x0 + 0.24, wy, z0 + 0.2), iso(x0 + 0.52, wy, z0 + 0.2), iso(x0 + 0.78, wy, z1 - 0.2), iso(x0 + 0.5, wy, z1 - 0.2)], glintCol),
      svgEl("line", { x1: iso(mx, wy, z0 + 0.08)[0], y1: iso(mx, wy, z0 + 0.08)[1], x2: iso(mx, wy, z1 - 0.08)[0], y2: iso(mx, wy, z1 - 0.08)[1], stroke: frameCol, "stroke-width": "1.2" }),
    );
  }
  const wx = x1 + 0.025;
  const my = (y0 + y1) / 2;
  return svgEl(
    "g",
    { class: "iso-window" },
    poly([iso(wx, y0, z0), iso(wx, y1, z0), iso(wx, y1, z1), iso(wx, y0, z1)], frameCol),
    poly([iso(wx, y0 + 0.14, z0 + 0.11), iso(wx, y1 - 0.14, z0 + 0.11), iso(wx, y1 - 0.14, z1 - 0.11), iso(wx, y0 + 0.14, z1 - 0.11)], glassCol),
    poly([iso(wx, y0 + 0.24, z0 + 0.2), iso(wx, y0 + 0.52, z0 + 0.2), iso(wx, y0 + 0.78, z1 - 0.2), iso(wx, y0 + 0.5, z1 - 0.2)], glintCol),
    svgEl("line", { x1: iso(wx, my, z0 + 0.08)[0], y1: iso(wx, my, z0 + 0.08)[1], x2: iso(wx, my, z1 - 0.08)[0], y2: iso(wx, my, z1 - 0.08)[1], stroke: frameCol, "stroke-width": "1.2" }),
  );
}

// Build 3D upward stairs (rising above z=0 with handrail) or downward stairwell (sunken opening below z=0).
function buildIsoStaircase(st, insets, ariaLabel, onActivate, defsLayer) {
  const x0 = st.x + insets.west;
  const x1 = st.x + STAIRS_W - insets.east;
  const y0 = st.y + insets.north;
  const y1 = st.y + STAIRS_H - insets.south;
  const mx = (x0 + x1) / 2;

  if (st.direction === "down") {
    const clipId = `iso-stair-clip-${++clipSeq}`;
    defsLayer.append(
      svgEl(
        "clipPath",
        { id: clipId },
        poly([iso(x0, y0, 0), iso(x1, y0, 0), iso(x1, y1, 0), iso(x0, y1, 0)], "#000"),
      ),
    );

    const steps = 6;
    const wellNodes = [
      poly([iso(x0, y0, 0), iso(x1, y0, 0), iso(x1, y1, -1.55), iso(x0, y1, -1.55)], "var(--iso-wall-ext-dark)"),
      poly([iso(x0, y0, 0), iso(x0, y1, 0), iso(x0, y1, -1.55), iso(x0, y0, -1.55)], "var(--iso-wall-ext-light)"),
    ];
    for (let i = 0; i < steps; i++) {
      const sy0 = y0 + (i * (y1 - y0)) / steps;
      const sy1 = y0 + ((i + 1) * (y1 - y0)) / steps;
      const zTop = -0.14 - i * 0.22;
      const zBot = zTop - 0.26;
      wellNodes.push(
        isoBox(x0 + 0.05, sy0, zBot, x1 - 0.05, sy1, zTop, {
          top: "var(--iso-cab-floor-top)",
          south: "var(--iso-door-shade)",
          east: "var(--iso-door-panel)",
          rimStroke: true,
        }),
      );
    }
    const a0 = iso(mx, y0 + 0.45, -0.12);
    const a1 = iso(mx, y0 + (y1 - y0) * 0.58, -0.78);
    const ahL = iso(mx - 0.42, y0 + (y1 - y0) * 0.44, -0.62);
    const ahR = iso(mx + 0.42, y0 + (y1 - y0) * 0.44, -0.62);
    wellNodes.push(
      svgEl("line", { x1: a0[0], y1: a0[1], x2: a1[0], y2: a1[1], stroke: "var(--iso-door-knob)", "stroke-width": "1.9", "stroke-linecap": "round" }),
      svgEl("polyline", { points: pts([ahL, a1, ahR]), fill: "none", stroke: "var(--iso-door-knob)", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round" }),
    );

    const clippedWell = svgEl("g", { "clip-path": `url(#${clipId})` }, wellNodes);
    const rimBorder = poly(
      [iso(x0, y0, 0.02), iso(x1, y0, 0.02), iso(x1, y1, 0.02), iso(x0, y1, 0.02)],
      "none",
      { stroke: "var(--iso-door-frame)", "stroke-width": "1.5" },
    );
    const railH = 0.72;
    const railCol = "var(--iso-door-frame)";
    const posts = [
      [x0, y0 + 0.12],
      [x0, y1],
      [x1, y1],
      [x1, y0 + 0.12],
    ].map(([px, py]) =>
      svgEl("line", {
        x1: iso(px, py, 0.02)[0], y1: iso(px, py, 0.02)[1],
        x2: iso(px, py, railH)[0], y2: iso(px, py, railH)[1],
        stroke: railCol, "stroke-width": "1.7", "stroke-linecap": "round",
      }),
    );
    const topRail = svgEl("polyline", {
      points: pts([iso(x0, y0 + 0.12, railH), iso(x0, y1, railH), iso(x1, y1, railH), iso(x1, y0 + 0.12, railH)]),
      fill: "none",
      stroke: railCol,
      "stroke-width": "2.0",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });

    return svgEl(
      "g",
      {
        class: "plan-stairs plan-stairs-down",
        role: "button",
        "aria-label": ariaLabel,
        onclick: onActivate,
      },
      clippedWell,
      rimBorder,
      ...posts,
      topRail,
    );
  }

  // Upward stairs: landing pad + 6 ascending steps + sloped handrail + upward arrow
  const basePad = poly(
    [iso(x0, y0, 0.01), iso(x1, y0, 0.01), iso(x1, y1, 0.01), iso(x0, y1, 0.01)],
    "var(--iso-floor-sel)",
    { stroke: "var(--iso-door-frame)", "stroke-width": "0.7" },
  );
  const steps = 6;
  const stepNodes = [basePad];
  for (let i = 0; i < steps; i++) {
    const sy0 = y0 + (i * (y1 - y0)) / steps;
    const sy1 = y0 + ((i + 1) * (y1 - y0)) / steps;
    const z1 = ((steps - i) / steps) * 1.9;
    stepNodes.push(
      isoBox(x0 + 0.04, sy0, 0, x1 - 0.04, sy1, z1, {
        top: "var(--iso-cab-top)",
        south: "var(--iso-door)",
        east: "var(--iso-door-shade)",
        rimStroke: true,
      }),
    );
  }
  const railX = x1 - 0.06;
  const botPost = [iso(railX, y1 - 0.12, 0.28), iso(railX, y1 - 0.12, 0.98)];
  const topPost = [iso(railX, y0 + 0.16, 1.9), iso(railX, y0 + 0.16, 2.45)];
  const railCol = "var(--iso-door-frame)";
  stepNodes.push(
    svgEl("line", { x1: botPost[0][0], y1: botPost[0][1], x2: botPost[1][0], y2: botPost[1][1], stroke: railCol, "stroke-width": "1.8", "stroke-linecap": "round" }),
    svgEl("line", { x1: topPost[0][0], y1: topPost[0][1], x2: topPost[1][0], y2: topPost[1][1], stroke: railCol, "stroke-width": "1.8", "stroke-linecap": "round" }),
    svgEl("line", { x1: botPost[1][0], y1: botPost[1][1], x2: topPost[1][0], y2: topPost[1][1], stroke: railCol, "stroke-width": "2.2", "stroke-linecap": "round" }),
  );
  const a0 = iso(mx, y1 - 0.42, 0.42);
  const a1 = iso(mx, y0 + 0.55, 1.88);
  const ahL = iso(mx - 0.42, y0 + 1.1, 1.56);
  const ahR = iso(mx + 0.42, y0 + 1.1, 1.56);
  stepNodes.push(
    svgEl("line", { x1: a0[0], y1: a0[1], x2: a1[0], y2: a1[1], stroke: "var(--iso-door-frame)", "stroke-width": "2.0", "stroke-linecap": "round" }),
    svgEl("polyline", { points: pts([ahL, a1, ahR]), fill: "none", stroke: "var(--iso-door-frame)", "stroke-width": "2.0", "stroke-linecap": "round", "stroke-linejoin": "round" }),
  );

  return svgEl(
    "g",
    {
      class: "plan-stairs plan-stairs-up",
      role: "button",
      "aria-label": ariaLabel,
      onclick: onActivate,
    },
    stepNodes,
  );
}

export function homeMinimap({
  locations = [],
  floors: floorsIn = [],
  activeLocationId = null,
  allowArrange = false,
  title = "Map of your home",
} = {}) {
  const rooms = locations.filter((l) => l.kind === "room");
  if (!rooms.length) return null;

  const byId = new Map(locations.map((l) => [l.id, l]));
  const focus = resolveFocus(byId, activeLocationId);
  const floors = !floorsIn.length
    ? [{ id: null, name: "Ground floor", level: 0, stairs_x: null, stairs_y: null, stairs: [] }]
    : [...floorsIn].sort((a, b) => a.level - b.level || a.id - b.id);
  const defaultFloorId = (floors.find((f) => f.level === 0) ?? floors[0]).id;
  const childrenOf = (parentId) => locations.filter((l) => l.parent_id === parentId);

  const plan = computeLayout(rooms, defaultFloorId);
  const stairs = new Map(floors.map((f) => [f.id, normalizeFloorStairs(f)]));

  const roomsOnFloor = (fid) => rooms.filter((r) => plan.has(r.id) && plan.get(r.id).floor_id === fid);
  const hasContentOnFloor = (fid) => roomsOnFloor(fid).length > 0 || (stairs.get(fid) || []).length > 0;
  const initialFloorId =
    focus.roomId && plan.has(focus.roomId)
      ? plan.get(focus.roomId).floor_id
      : roomsOnFloor(defaultFloorId).length
        ? defaultFloorId
        : (floors.find((f) => hasContentOnFloor(f.id)) ?? floors[0]).id;
  let currentFloorId = initialFloorId;
  let stairStatusText = null;
  let zoomed = false;

  const root = h("section", { class: "card minimap no-print", "aria-label": title });

  function activateStair(st, fromFloor) {
    const target = targetFloorForStair(floors, currentFloorId, st.direction);
    if (target) {
      currentFloorId = target.id;
      const way = st.direction === "down" ? "down from" : "up from";
      stairStatusText = `Viewing ${target.name} — stairs ${way} ${fromFloor.name}.`;
      paint();
    } else {
      const dirWord = st.direction === "down" ? "below" : "above";
      stairStatusText = allowArrange
        ? `No floor ${dirWord} ${fromFloor.name} yet. Tap Edit map to add one.`
        : `No floor ${dirWord} ${fromFloor.name} yet.`;
      paint();
    }
  }

  function buildIsoPlan(here, stairsList, floorObj) {
    const { cellAt, stairGapH, stairGapV } = computeStairWallGaps(here, plan, stairsList);

    const allRects = [
      ...here.map((r) => plan.get(r.id)),
      ...stairsList.map((st) => ({ x: st.x, y: st.y, w: STAIRS_W, h: STAIRS_H })),
    ];
    const gxMin = Math.min(...allRects.map((r) => r.x));
    const gxMax = Math.max(...allRects.map((r) => r.x + r.w));
    const gyMin = Math.min(...allRects.map((r) => r.y));
    const gyMax = Math.max(...allRects.map((r) => r.y + r.h));

    // Tight framing around actual placed rooms & stairs so the 3D model stays large on mobile screens
    const samplePts = [];
    for (const r of here) {
      const e = plan.get(r.id);
      for (const gx of [e.x - 0.35, e.x + e.w + 0.5]) {
        for (const gy of [e.y - 0.35, e.y + e.h + 0.55]) {
          samplePts.push(iso(gx, gy, 0), iso(gx, gy, WALL_H + 0.2));
        }
      }
    }
    for (const st of stairsList) {
      const zBot = st.direction === "down" ? -1.45 : 0;
      for (const gx of [st.x - 0.25, st.x + STAIRS_W + 0.25]) {
        for (const gy of [st.y - 0.25, st.y + STAIRS_H + 0.25]) {
          samplePts.push(iso(gx, gy, zBot), iso(gx, gy, WALL_H + 0.3));
        }
      }
    }
    const minX = Math.min(...samplePts.map((p) => p[0])) - 6;
    const maxX = Math.max(...samplePts.map((p) => p[0])) + 6;
    const minY = Math.min(...samplePts.map((p) => p[1])) - 5;
    const maxY = Math.max(...samplePts.map((p) => p[1])) + 6;
    const vbW = Math.max(40, maxX - minX);
    const vbH = Math.max(30, maxY - minY);

    const defsLayer = svgEl("defs");
    const groundLayer = svgEl("g", { class: "iso-ground", "aria-hidden": "true" });
    for (let gx = gxMin - 1; gx <= gxMax + 1; gx += 2) {
      const [x1, y1] = iso(gx, gyMin - 1.1, 0);
      const [x2, y2] = iso(gx, gyMax + 1.1, 0);
      groundLayer.append(svgEl("line", { x1, y1, x2, y2, stroke: "var(--iso-grid)", "stroke-width": "0.65" }));
    }
    for (let gy = gyMin - 1; gy <= gyMax + 1; gy += 2) {
      const [x1, y1] = iso(gxMin - 1.1, gy, 0);
      const [x2, y2] = iso(gxMax + 1.1, gy, 0);
      groundLayer.append(svgEl("line", { x1, y1, x2, y2, stroke: "var(--iso-grid)", "stroke-width": "0.65" }));
    }
    for (const room of here) {
      const e = plan.get(room.id);
      groundLayer.append(
        poly(
          [
            iso(e.x + 0.35, e.y + 0.45, 0),
            iso(e.x + e.w + 0.35, e.y + 0.45, 0),
            iso(e.x + e.w + 0.35, e.y + e.h + 0.45, 0),
            iso(e.x + 0.35, e.y + e.h + 0.45, 0),
          ],
          "var(--iso-shadow)",
          { stroke: "none" },
        ),
      );
    }

    // Floors + compact ground-painted room labels (drawn underneath walls & foreground rooms so nothing is blocked)
    const floorLayer = svgEl("g", { class: "iso-floors" });
    for (const room of here) {
      const e = plan.get(room.id);
      const isHere = focus.roomId === room.id;
      const fillVar = isHere ? "var(--iso-floor-here)" : "var(--iso-floor)";
      const rg = svgEl("a", {
        href: `location.html?id=${room.id}`,
        "data-room": String(room.id),
        class: "plan-room plan-room-ground iso-room-floor" + (isHere ? " here" : ""),
        "aria-label": `${room.name} (${room.code})${isHere ? " — You are here" : ""}`,
        "aria-current": isHere ? "location" : null,
      });
      rg.append(
        poly(
          [iso(e.x, e.y, 0), iso(e.x + e.w, e.y, 0), iso(e.x + e.w, e.y + e.h, 0), iso(e.x, e.y + e.h, 0)],
          fillVar,
        ),
      );
      for (let gx = e.x + 1; gx < e.x + e.w; gx++) {
        const [x1, y1] = iso(gx, e.y + 0.08, 0);
        const [x2, y2] = iso(gx, e.y + e.h - 0.08, 0);
        rg.append(svgEl("line", { x1, y1, x2, y2, stroke: "var(--iso-plank)", "stroke-width": "0.6" }));
      }
      rg.append(
        poly([iso(e.x, e.y, 0), iso(e.x + e.w, e.y, 0), iso(e.x + e.w, e.y + 0.42, 0), iso(e.x, e.y + 0.42, 0)], "var(--iso-ao)", { stroke: "none" }),
        poly([iso(e.x, e.y, 0), iso(e.x + 0.42, e.y, 0), iso(e.x + 0.42, e.y + e.h, 0), iso(e.x, e.y + e.h, 0)], "var(--iso-ao)", { stroke: "none" }),
      );
      if (isHere) {
        const pad = 0.24;
        rg.append(
          poly(
            [iso(e.x + pad, e.y + pad, 0), iso(e.x + e.w - pad, e.y + pad, 0), iso(e.x + e.w - pad, e.y + e.h - pad, 0), iso(e.x + pad, e.y + e.h - pad, 0)],
            "none",
            { stroke: "var(--accent)", "stroke-width": "1.6" },
          ),
        );
      }

      // Ground-stuck room label clipped inside this room's floor polygon
      const roomClipId = `iso-room-clip-${++clipSeq}`;
      const cPad = 0.14;
      defsLayer.append(
        svgEl(
          "clipPath",
          { id: roomClipId },
          poly(
            [
              iso(e.x + cPad, e.y + cPad, 0),
              iso(e.x + e.w - cPad, e.y + cPad, 0),
              iso(e.x + e.w - cPad, e.y + e.h - cPad, 0),
              iso(e.x + cPad, e.y + e.h - cPad, 0),
            ],
            "#000",
          ),
        ),
      );

      const cabs = childrenOf(room.id);
      const hasWestCab = cabs.some((c) => c.position === "Wall" || (c.position || "Floor") === "Floor");
      const hasLoftCab = cabs.some((c) => c.position === "Loft");
      const fx = e.w <= 4 ? 0.42 : hasWestCab ? 0.54 : 0.47;
      const fy = e.h <= 4 ? 0.42 : hasLoftCab ? 0.51 : 0.45;
      const [lx, ly] = iso(e.x + e.w * fx, e.y + e.h * fy, 0.02);

      const minDim = Math.min(e.w, e.h);
      const maxTextW = (e.w + e.h) * ISO_X * 0.45;
      const baseSz = clamp(minDim * 1.65, 7.4, 11.8);
      const nameSz = Number(clamp(maxTextW / Math.max(5.2, room.name.length * 0.6), 7.0, baseSz).toFixed(1));
      const codeSz = Number((nameSz * 0.72).toFixed(1));

      const hereTag = isHere
        ? svgEl(
            "text",
            {
              x: "0",
              y: String(-(nameSz * 0.98).toFixed(1)),
              class: "iso-ground-here",
              "font-size": String(codeSz),
            },
            "You are here",
          )
        : null;

      rg.append(
        svgEl(
          "g",
          { class: "iso-ground-label", "clip-path": `url(#${roomClipId})` },
          svgEl(
            "g",
            { transform: `translate(${lx},${ly}) scale(1,0.78)` },
            hereTag,
            svgEl("text", { x: "0", y: "0", class: "iso-ground-name", "font-size": String(nameSz) }, room.name),
            svgEl(
              "text",
              { x: "0", y: String((nameSz * 0.94).toFixed(1)), class: "iso-ground-code", "font-size": String(codeSz) },
              " ",
              room.code,
            ),
          ),
        ),
      );

      floorLayer.append(rg);
    }

    // Draw threshold strips across any wall segments opened for stairs
    for (const key of stairGapH) {
      const [gx, gy] = key.split(",").map(Number);
      floorLayer.append(
        poly(
          [iso(gx, gy - WALL_T, 0.01), iso(gx + 1, gy - WALL_T, 0.01), iso(gx + 1, gy + WALL_T, 0.01), iso(gx, gy + WALL_T, 0.01)],
          "var(--iso-floor)",
          { stroke: "none" },
        ),
      );
    }
    for (const key of stairGapV) {
      const [gx, gy] = key.split(",").map(Number);
      floorLayer.append(
        poly(
          [iso(gx - WALL_T, gy, 0.01), iso(gx + WALL_T, gy, 0.01), iso(gx + WALL_T, gy + 1, 0.01), iso(gx - WALL_T, gy + 1, 0.01)],
          "var(--iso-floor)",
          { stroke: "none" },
        ),
      );
    }

    const doorUnitsH = new Set();
    const doorUnitsV = new Set();
    const doorSpecs = [];
    const seenDoorSpans = new Set();

    for (const room of here) {
      const e = plan.get(room.id);
      const roomDoors = e.doors && e.doors.length ? e.doors : [{ side: e.door_side || "S", offset: e.door_offset || 0 }];
      for (const d of roomDoors) {
        const dLen = doorWidthForWall(wallLength(e, d.side));
        if (d.side === "N" || d.side === "S") {
          const gy = d.side === "N" ? e.y : e.y + e.h;
          const gx0 = e.x + d.offset;
          for (let k = 0; k < dLen; k++) doorUnitsH.add(`${gx0 + k},${gy}`);
          const dedupeKey = `H:${gy}:${gx0}:${dLen}`;
          if (seenDoorSpans.has(dedupeKey)) continue;
          seenDoorSpans.add(dedupeKey);
          const nRoom = cellAt(gx0, gy - 1);
          const sRoom = cellAt(gx0, gy);
          const isExt = !nRoom || !sRoom;
          const y0 = !nRoom ? gy : !sRoom ? gy - WALL_T : gy - WALL_T / 2;
          const y1 = !nRoom ? gy + WALL_T : !sRoom ? gy : gy + WALL_T / 2;
          doorSpecs.push({
            orient: "H",
            side: d.side,
            x0: gx0,
            x1: gx0 + dLen,
            y0,
            y1,
            isExt,
            depth: gx0 + dLen / 2 + (y0 + y1) / 2 + (d.side === "N" ? 0.38 : 0.05),
          });
        } else {
          const gx = d.side === "W" ? e.x : e.x + e.w;
          const gy0 = e.y + d.offset;
          for (let k = 0; k < dLen; k++) doorUnitsV.add(`${gx},${gy0 + k}`);
          const dedupeKey = `V:${gx}:${gy0}:${dLen}`;
          if (seenDoorSpans.has(dedupeKey)) continue;
          seenDoorSpans.add(dedupeKey);
          const wRoom = cellAt(gx - 1, gy0);
          const eRoom = cellAt(gx, gy0);
          const isExt = !wRoom || !eRoom;
          const x0 = !wRoom ? gx : !eRoom ? gx - WALL_T : gx - WALL_T / 2;
          const x1 = !wRoom ? gx + WALL_T : !eRoom ? gx : gx + WALL_T / 2;
          doorSpecs.push({
            orient: "V",
            side: d.side,
            x0,
            x1,
            y0: gy0,
            y1: gy0 + dLen,
            isExt,
            depth: (x0 + x1) / 2 + gy0 + dLen / 2 + (d.side === "W" ? 0.38 : 0.05),
          });
        }
      }
    }

    const items3d = [];
    const rimCol = "var(--iso-wall-top)";
    const inLight = "var(--iso-wall-in-light)";
    const inShade = "var(--iso-wall-in-shade)";
    const extLight = "var(--iso-wall-ext-light)";
    const extDark = "var(--iso-wall-ext-dark)";

    // Horizontal wall segments (full cutouts for both doors and stair openings)
    const unbrokenH = new Set();
    for (let gy = Math.max(0, gyMin); gy <= Math.min(GRID_H, gyMax); gy++) {
      for (let gx = Math.max(0, gxMin); gx < Math.min(GRID_W, gxMax); gx++) {
        const nRoom = cellAt(gx, gy - 1);
        const sRoom = cellAt(gx, gy);
        if (nRoom === sRoom) continue;
        const key = `${gx},${gy}`;
        if (doorUnitsH.has(key) || stairGapH.has(key)) continue;
        unbrokenH.add(key);
        const y0 = !nRoom ? gy : !sRoom ? gy - WALL_T : gy - WALL_T / 2;
        const y1 = !nRoom ? gy + WALL_T : !sRoom ? gy : gy + WALL_T / 2;
        const southCol = !sRoom ? extLight : inLight;
        const eastOutside = !cellAt(gx + 1, gy - 1) && !cellAt(gx + 1, gy);
        const eastCol = eastOutside ? extDark : inShade;
        items3d.push({
          depth: gx + 0.5 + (y0 + y1) / 2,
          node: isoBox(gx, y0, 0, gx + 1, y1, WALL_H, { top: rimCol, south: southCol, east: eastCol, cls: "iso-wall" }),
        });
      }
    }

    // Vertical wall segments (full cutouts for both doors and stair openings)
    const unbrokenV = new Set();
    for (let gx = Math.max(0, gxMin); gx <= Math.min(GRID_W, gxMax); gx++) {
      for (let gy = Math.max(0, gyMin); gy < Math.min(GRID_H, gyMax); gy++) {
        const wRoom = cellAt(gx - 1, gy);
        const eRoom = cellAt(gx, gy);
        if (wRoom === eRoom) continue;
        const key = `${gx},${gy}`;
        if (doorUnitsV.has(key) || stairGapV.has(key)) continue;
        unbrokenV.add(key);
        const x0 = !wRoom ? gx : !eRoom ? gx - WALL_T : gx - WALL_T / 2;
        const x1 = !wRoom ? gx + WALL_T : !eRoom ? gx : gx + WALL_T / 2;
        const eastCol = !eRoom ? extDark : inShade;
        const southOutside = !cellAt(gx - 1, gy + 1) && !cellAt(gx, gy + 1);
        const southCol = southOutside ? extLight : inLight;
        const trimTop = !wRoom && eRoom && !cellAt(gx, gy - 1) ? WALL_T : 0;
        items3d.push({
          depth: (x0 + x1) / 2 + gy + 0.5 + trimTop * 0.2,
          node: isoBox(x0, gy + trimTop, 0, x1, gy + 1, WALL_H, { top: rimCol, south: southCol, east: eastCol, cls: "iso-wall" }),
        });
      }
    }

    for (const d of doorSpecs) {
      items3d.push({
        depth: d.depth,
        node: buildIsoDoor(d.orient, d.x0, d.y0, d.x1, d.y1, d.side, d.isExt),
      });
    }

    // Windows on exterior unbroken walls (skipping doors and stair openings)
    const touchesStair = (gx, gy) =>
      stairsList.some((st) => gx >= st.x - 1 && gx <= st.x + STAIRS_W && gy >= st.y - 1 && gy <= st.y + STAIRS_H);

    for (const room of here) {
      const e = plan.get(room.id);
      const hasLoft = childrenOf(room.id).some((c) => c.position === "Loft");
      const hasWallCab = childrenOf(room.id).some((c) => c.position === "Wall");

      for (const side of ["S", ...(hasLoft ? [] : ["N"])]) {
        const gy = side === "N" ? e.y : e.y + e.h;
        const outsideY = side === "N" ? gy - 1 : gy;
        const free = [];
        for (let gx = e.x + 1; gx < e.x + e.w - 1; gx++) {
          const key = `${gx},${gy}`;
          if (!cellAt(gx, outsideY) && unbrokenH.has(key) && !touchesStair(gx, gy)) free.push(gx);
          else if (free.length < 2) free.length = 0;
        }
        if (free.length >= 2) {
          const mid = free[Math.floor((free.length - 1) / 2)];
          const yFace = side === "N" ? gy + WALL_T : gy;
          items3d.push({
            depth: mid + 1 + yFace + 0.04,
            node: buildIsoWindow("H", mid + 0.15, yFace, mid + 1.85, yFace),
          });
        }
      }
      for (const side of ["E", ...(hasWallCab ? [] : ["W"])]) {
        const gx = side === "W" ? e.x : e.x + e.w;
        const outsideX = side === "W" ? gx - 1 : gx;
        const free = [];
        for (let gy = e.y + 1; gy < e.y + e.h - 1; gy++) {
          const key = `${gx},${gy}`;
          if (!cellAt(outsideX, gy) && unbrokenV.has(key) && !touchesStair(gx, gy)) free.push(gy);
          else if (free.length < 2) free.length = 0;
        }
        if (free.length >= 2) {
          const mid = free[Math.floor((free.length - 1) / 2)];
          const xFace = side === "W" ? gx + WALL_T : gx;
          items3d.push({
            depth: xFace + mid + 1 + 0.04,
            node: buildIsoWindow("V", xFace, mid + 0.15, xFace, mid + 1.85),
          });
        }
      }
    }

    // Cabinets inside rooms (avoiding all doors on N/W walls and any stair footprint)
    const cabBlockedByStairs = (rx, ry, rw, rh) =>
      stairsList.some((st) => overlaps({ x: rx, y: ry, w: rw, h: rh }, { x: st.x, y: st.y, w: STAIRS_W, h: STAIRS_H }));
    const rangeHitsDoor = (start, len, gyOrGx, isHoriz) => {
      const i0 = Math.floor(start);
      const i1 = Math.ceil(start + len);
      for (let i = i0; i < i1; i++) {
        const key = isHoriz ? `${i},${gyOrGx}` : `${gyOrGx},${i}`;
        if ((isHoriz ? doorUnitsH : doorUnitsV).has(key) || (isHoriz ? stairGapH : stairGapV).has(key)) return true;
      }
      return false;
    };

    for (const room of here) {
      const cabs = childrenOf(room.id);
      if (!cabs.length) continue;
      const e = plan.get(room.id);
      const cabColors = (isHere, baseTop, baseSouth, baseEast) =>
        isHere
          ? { top: "var(--accent)", south: "var(--accent)", east: "var(--iso-wall-ext-dark)" }
          : { top: baseTop, south: baseSouth, east: baseEast };

      const lofts = cabs.filter((c) => c.position === "Loft").slice(0, Math.max(1, e.w - 2));
      let nextLoftX = e.x + 0.55;
      lofts.forEach((cab) => {
        let cx = nextLoftX;
        while (cx + 1.05 <= e.x + e.w - 0.35 && (rangeHitsDoor(cx, 1.05, e.y, true) || cabBlockedByStairs(cx, e.y, 1.05, 0.9))) {
          cx += 0.5;
        }
        if (cx + 1.05 > e.x + e.w - 0.35) return;
        nextLoftX = cx + 1.25;
        const y0 = e.y + WALL_T + 0.02;
        const y1 = y0 + 0.58;
        const isHere = focus.cabinetId === cab.id;
        const node = isoBox(cx, y0, 1.46, cx + 1.05, y1, 2.06, {
          ...cabColors(isHere, "var(--iso-cab-top)", "var(--iso-cab-loft)", "var(--iso-cab-shade)"),
          cls: "plan-cab loft" + (isHere ? " here" : ""),
          rimStroke: true,
        });
        node.addEventListener("click", () => { location.href = `location.html?id=${cab.id}`; });
        items3d.push({ depth: cx + 0.52 + y1, node });
      });

      const walls = cabs.filter((c) => c.position === "Wall").slice(0, Math.max(1, e.h - 2));
      let nextWallY = e.y + 0.65;
      walls.forEach((cab) => {
        let cy = nextWallY;
        while (cy + 1.0 <= e.y + e.h - 0.35 && (rangeHitsDoor(cy, 1.0, e.x, false) || cabBlockedByStairs(e.x, cy, 0.9, 1.0))) {
          cy += 0.5;
        }
        if (cy + 1.0 > e.y + e.h - 0.35) return;
        nextWallY = cy + 1.2;
        const x0 = e.x + WALL_T + 0.02;
        const x1 = x0 + 0.55;
        const isHere = focus.cabinetId === cab.id;
        const node = isoBox(x0, cy, 0.86, x1, cy + 1.0, 1.52, {
          ...cabColors(isHere, "var(--iso-cab-top)", "var(--iso-cab-shade)", "var(--iso-cab-wall)"),
          cls: "plan-cab wall" + (isHere ? " here" : ""),
          rimStroke: true,
        });
        node.addEventListener("click", () => { location.href = `location.html?id=${cab.id}`; });
        items3d.push({ depth: x1 + cy + 0.5, node });
      });

      const floorCabs = cabs.filter((c) => (c.position || "Floor") === "Floor").slice(0, Math.max(1, e.h - 2));
      let nextFloorY = e.y + 0.55;
      floorCabs.forEach((cab) => {
        let cy = nextFloorY;
        while (cy + 1.15 <= e.y + e.h - 0.35 && (rangeHitsDoor(cy, 1.15, e.x, false) || cabBlockedByStairs(e.x, cy, 1.1, 1.15))) {
          cy += 0.5;
        }
        if (cy + 1.15 > e.y + e.h - 0.35) return;
        nextFloorY = cy + 1.35;
        const x0 = e.x + WALL_T + 0.04;
        const x1 = x0 + 0.78;
        const isHere = focus.cabinetId === cab.id;
        const node = isoBox(x0, cy, 0, x1, cy + 1.12, 1.32, {
          ...cabColors(isHere, "var(--iso-cab-floor-top)", "var(--iso-cab-floor-shade)", "var(--iso-cab-floor)"),
          cls: "plan-cab floor" + (isHere ? " here" : ""),
          rimStroke: true,
        });
        node.addEventListener("click", () => { location.href = `location.html?id=${cab.id}`; });
        items3d.push({ depth: x1 + cy + 0.56, node });
      });
    }

    // 3D staircases (inset cleanly next to intact side/back walls, clickable to switch floors)
    const stairOverlays = [];
    stairsList.forEach((st) => {
      const hasWallWest = Array.from({ length: STAIRS_H }, (_, k) => unbrokenV.has(`${st.x},${st.y + k}`)).some(Boolean);
      const hasWallEast = Array.from({ length: STAIRS_H }, (_, k) => unbrokenV.has(`${st.x + STAIRS_W},${st.y + k}`)).some(Boolean);
      const hasWallNorth = Array.from({ length: STAIRS_W }, (_, k) => unbrokenH.has(`${st.x + k},${st.y}`)).some(Boolean);
      const hasWallSouth = Array.from({ length: STAIRS_W }, (_, k) => unbrokenH.has(`${st.x + k},${st.y + STAIRS_H}`)).some(Boolean);

      const insets = {
        west: hasWallWest ? WALL_T + 0.06 : 0.08,
        east: hasWallEast ? WALL_T + 0.06 : 0.08,
        north: hasWallNorth ? WALL_T + 0.06 : 0.06,
        south: hasWallSouth ? WALL_T + 0.06 : 0.06,
      };

      const target = targetFloorForStair(floors, currentFloorId, st.direction);
      const arrow = st.direction === "down" ? "↓" : "↑";
      const badgeText = target
        ? `${arrow} ${target.name}`
        : st.direction === "down"
          ? "↓ Lower floor"
          : "↑ Upper floor";
      const ariaLabel = target
        ? `Stairs going ${st.direction} to ${target.name}. Tap to view ${target.name}.`
        : `Stairs going ${st.direction} (${st.direction === "down" ? "no floor below yet" : "no floor above yet"}).`;
      const onActivate = () => activateStair(st, floorObj);

      items3d.push({
        depth: st.x + STAIRS_W / 2 + st.y + STAIRS_H / 2 + 0.08,
        node: buildIsoStaircase(st, insets, ariaLabel, onActivate, defsLayer),
      });

      const badgeZ = st.direction === "down" ? 0.18 : 1.05;
      const [sx, sy] = iso(st.x + STAIRS_W / 2, st.y + STAIRS_H / 2, badgeZ);
      stairOverlays.push({
        direction: st.direction,
        badgeText,
        ariaLabel,
        hasTarget: Boolean(target),
        leftPct: clamp(((sx - minX) / vbW) * 100, 10, 90),
        topPct: clamp(((sy - minY) / vbH) * 100, 8, 92),
        onActivate,
      });
    });

    items3d.sort((a, b) => a.depth - b.depth);
    const sceneLayer = svgEl("g", { class: "iso-scene" }, items3d.map((it) => it.node));

    const svg = svgEl(
      "svg",
      {
        class: "plan-iso-svg",
        viewBox: `${minX.toFixed(1)} ${minY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}`,
      },
      defsLayer,
      groundLayer,
      floorLayer,
      sceneLayer,
    );

    const planEl = h(
      "div",
      {
        class: "plan plan-iso" + (zoomed ? " zoomed" : ""),
        style: `aspect-ratio:${vbW.toFixed(1)} / ${vbH.toFixed(1)};`,
      },
      svg,
    );

    for (const so of stairOverlays) {
      planEl.append(
        h(
          "button",
          {
            type: "button",
            class: `plan-stair-3d stair-${so.direction}` + (so.hasTarget ? "" : " stair-unlinked"),
            style: `left:${so.leftPct.toFixed(2)}%;top:${so.topPct.toFixed(2)}%;`,
            "aria-label": so.ariaLabel,
            title: so.ariaLabel,
            onclick: so.onActivate,
          },
          h("span", { class: "plan-stair-label" }, so.badgeText),
        ),
      );
    }

    const viewportEl = h("div", { class: "plan-iso-viewport" + (zoomed ? " is-zoomed" : "") }, planEl);
    if (zoomed) {
      window.requestAnimationFrame?.(() => {
        viewportEl.scrollLeft = Math.max(0, (viewportEl.scrollWidth - viewportEl.clientWidth) / 2);
        viewportEl.scrollTop = Math.max(0, (viewportEl.scrollHeight - viewportEl.clientHeight) / 2);
      });
    }
    return viewportEl;
  }

  function paint() {
    const here = roomsOnFloor(currentFloorId);
    const floor = floors.find((f) => f.id === currentFloorId) || floors[0];
    const stairsList = stairs.get(currentFloorId) || [];

    const floorTabs = h(
      "div",
      { class: "pills plan-floors", role: "group", "aria-label": "Floors" },
      [...floors].reverse().map((f) =>
        h(
          "button",
          {
            type: "button",
            class: "pill pill-compact",
            "aria-pressed": String(f.id === currentFloorId),
            onclick: () => {
              currentFloorId = f.id;
              stairStatusText = null;
              paint();
            },
          },
          f.name,
        ),
      ),
    );

    const zoomBtn =
      here.length || stairsList.length
        ? h(
            "button",
            {
              type: "button",
              class: "btn small minimap-zoom-btn",
              "aria-pressed": String(zoomed),
              onclick: () => {
                zoomed = !zoomed;
                paint();
              },
            },
            zoomed ? "Fit" : "Zoom +",
          )
        : null;

    fill(
      root,
      h(
        "div",
        { class: "minimap-bar" },
        floorTabs,
        h(
          "div",
          { class: "minimap-actions" },
          zoomBtn,
          allowArrange ? button("Edit map", { href: "map.html", small: true, iconName: "edit" }) : null,
        ),
      ),
      stairStatusText ? h("div", { class: "minimap-stair-note", role: "status" }, stairStatusText) : null,
      here.length || stairsList.length
        ? buildIsoPlan(here, stairsList, floor)
        : h(
            "div",
            { class: "empty-state minimap-empty" },
            h("p", {}, `No rooms placed on ${floor.name} yet.`),
            allowArrange ? button("Place rooms on map", { href: "map.html", primary: true, small: true, iconName: "edit" }) : null,
          ),
    );
  }

  paint();
  return root;
}
