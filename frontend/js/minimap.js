// Home floor map (rotatable 3D isometric cutaway view) + shared floor-plan geometry helpers.
// - Shows the floor list, Rotate buttons, bounded pinch-to-zoom (up to Admin panel max zoom) + −/+ controls, and interactive 3D map.
// - Drag sideways on the 3D map (or use Rotate left / Rotate right / Reset angle) to turn it; when zoomed in, dragging pans.
// - Front-facing walls automatically lower as cutaway walls so shelves, tables, sofas, beds, and doors on all 4 walls are visible.
// - Tap any room floor or 3D furniture/shelf/cabinet to open that place; tap any stairs to jump to the connected floor.
import { DEFAULT_APP_SETTINGS, getCachedAppSettings, loadAppSettings, mediaUrl } from "./api.js?v=30";
import { button, fill, h, icon } from "./ui.js?v=30";
import { ISO_X, ISO_Y, ISO_Z, S_X, S_Y } from "./isoconst.js?v=30";
import { fitModel, frameFor, frameLayout } from "./modelfit.js?v=30";
import { boxAt, sortBoxes } from "./isosort.js?v=30";
import { DETAIL_FRAMES, detailUnavailable, detailedSprite } from "./modelstretch.js?v=30";
import {
  area, compatible, coversCell, doorLine, doorStep, floorTest, hasCell, insetLoop, largestRect, outlineLoops,
  rectOnFloor, wallCrosses, wallRuns, wallsOf,
} from "./shapes.js?v=30";

export const MIN_ZOOM = 1;
export const ZOOM_STEP = 0.25;

export function sanitizeMaxZoom(maxZoom = DEFAULT_APP_SETTINGS.map_max_zoom) {
  const num = Number(maxZoom);
  if (!Number.isFinite(num)) return DEFAULT_APP_SETTINGS.map_max_zoom;
  return Math.min(4.0, Math.max(MIN_ZOOM, Math.round(num * 100) / 100));
}

export function clampZoom(scale, maxZoom = DEFAULT_APP_SETTINGS.map_max_zoom) {
  const effMax = sanitizeMaxZoom(maxZoom);
  const num = Number(scale);
  if (!Number.isFinite(num)) return MIN_ZOOM;
  const bounded = Math.min(effMax, Math.max(MIN_ZOOM, Math.round(num * 1000) / 1000));
  return bounded - MIN_ZOOM < 0.02 ? MIN_ZOOM : bounded;
}

export function computeZoomScroll({ prevScale, nextScale, scrollLeft = 0, scrollTop = 0, focalX = 0, focalY = 0 }) {
  if (!prevScale || nextScale <= MIN_ZOOM + 0.001) return { scrollLeft: 0, scrollTop: 0 };
  const ratio = nextScale / prevScale;
  return {
    scrollLeft: Math.max(0, (scrollLeft + focalX) * ratio - focalX),
    scrollTop: Math.max(0, (scrollTop + focalY) * ratio - focalY),
  };
}

export const GRID_W = 40;
export const GRID_H = 28;
export const MIN_ROOM = 2;
export const DOOR = 3; // standard 3-unit wide door (clamped to 2 on narrow 2-unit walls)
export const STAIRS_W = 3;
export const STAIRS_H = 4;
export const AUTO_SIZES = [[10, 8], [8, 6], [6, 5], [4, 4], [3, 3], [2, 2]];
// How tall a piece of furniture may be made, in percent of its normal height (mirrors schemas.ContainerSlotIn).
export const MIN_ITEM_HEIGHT = 50;
export const MAX_ITEM_HEIGHT = 200;
export const ITEM_HEIGHT_STEP = 10;

export const SIDES = [
  { key: "N", label: "Top" },
  { key: "E", label: "Right" },
  { key: "S", label: "Bottom" },
  { key: "W", label: "Left" },
];

export const DOOR_WIDTHS = [
  { key: 2, label: "Narrow (2)" },
  { key: 3, label: "Standard (3)" },
  { key: 4, label: "Wide (4)" },
];

export const DOOR_SVG =
  '<svg viewBox="0 0 2 2" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="0.15" stroke-linecap="round">' +
  '<path d="M0 2V0"/><path d="M0 0A2 2 0 0 1 2 2" stroke-dasharray="0.3 0.24"/></svg>';
export const STAIRS_SVG =
  '<svg viewBox="0 0 3 4" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="0.12">' +
  '<rect x="0.06" y="0.06" width="2.88" height="3.88"/><path d="M0 0.8H3M0 1.6H3M0 2.4H3M0 3.2H3"/></svg>';
export const STAIRS_SVG_EW =
  '<svg viewBox="0 0 4 3" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="0.12">' +
  '<rect x="0.06" y="0.06" width="3.88" height="2.88"/><path d="M0.8 0V3M1.6 0V3M2.4 0V3M3.2 0V3"/></svg>';
export const stairsSvgFor = (rot = 0) => (rot === 90 || rot === 270 ? STAIRS_SVG_EW : STAIRS_SVG);

// 30-degree isometric projection constants (SVG user units per grid square)
const DEFAULT_YAW_DEG = 45;
const YAW_STORAGE_KEY = "fmi_map_yaw_deg";

const WALL_H = 2.24;
const WALL_CUT_H = 0.56;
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

function normalizeYaw(deg) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return DEFAULT_YAW_DEG;
  return ((n % 360) + 360) % 360;
}

// Settle on an angle there is a model picture for, so models line up with the walls. A device that cannot draw
// the extra pictures only has the 16 saved ones.
const snapYaw = (deg) => {
  const step = 360 / (detailUnavailable() ? 16 : DETAIL_FRAMES);
  return normalizeYaw(Math.round(normalizeYaw(deg) / step) * step);
};

function savedYaw() {
  try {
    const raw = localStorage.getItem(YAW_STORAGE_KEY);
    return raw !== null ? snapYaw(Number(raw)) : DEFAULT_YAW_DEG;
  } catch {
    return DEFAULT_YAW_DEG;
  }
}

function persistYaw(deg) {
  try {
    localStorage.setItem(YAW_STORAGE_KEY, String(Math.round(normalizeYaw(deg))));
  } catch {
    // private mode / storage disabled: ignore
  }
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
export const doorSpanFor = (door, wallLen) => {
  const maxW = Math.max(1, wallLen);
  if (Number.isInteger(door?.width) && door.width >= 1) return Math.min(door.width, maxW);
  return doorWidthForWall(maxW);
};

// The piece of wall a door sits on (see wallRuns in shapes.js); null if there is none there.
export const doorRun = (e, door, runs = wallRuns(e)) =>
  runs.find(
    (r) =>
      r.side === door.side && r.inset === (door.inset || 0) && door.offset >= r.start && door.offset < r.start + r.len,
  ) || null;

export const doorRunLen = (e, door) => doorRun(e, door)?.len ?? wallLength(e, door.side);

function spansOverlap(offA, lenA, offB, lenB) {
  return offA < offB + lenB && offB < offA + lenA;
}

function validOffsetsOnRun(run, dLen, existingSpans) {
  const out = [];
  for (let off = run.start; off <= run.start + run.len - dLen; off++) {
    if (!existingSpans.some((sp) => spansOverlap(off, dLen, sp.offset, sp.len))) out.push(off);
  }
  return out;
}

function evenSpanOffsets(wLen, lengths) {
  const total = lengths.reduce((s, n) => s + n, 0);
  const slack = Math.max(0, wLen - total);
  const out = [];
  let cursor = 0;
  for (let i = 0; i < lengths.length; i++) {
    const gap = Math.floor(((i + 1) * slack) / (lengths.length + 1)) - Math.floor((i * slack) / (lengths.length + 1));
    cursor += Math.max(0, gap);
    out.push(Math.min(cursor, Math.max(0, wLen - lengths[i])));
    cursor = out[i] + lengths[i];
  }
  return out;
}

const nearestTo = (values, wanted) =>
  values.reduce((best, cur) => (Math.abs(cur - wanted) < Math.abs(best - wanted) ? cur : best), values[0]);

const middleOf = (run, len) => run.start + Math.floor(Math.max(0, run.len - len) / 2);

function makeDoor(side, inset, offset, width) {
  const door = { side, offset };
  if (width !== null && width !== undefined) door.width = width;
  if (inset) door.inset = inset;
  return door;
}

const withDoors = (e, doors) => ({ ...e, doors, door_side: doors[0].side, door_offset: doors[0].offset });

// Normalize a room's doors so every door sits on a real wall (honoring optional custom width) and none overlap.
export function fixDoor(e) {
  const runs = wallRuns(e);
  const rawList =
    Array.isArray(e.doors) && e.doors.length
      ? e.doors
      : [{ side: e.door_side, offset: e.door_offset }];

  const cleaned = rawList.map((d) => ({
    side: SIDES.some((s) => s.key === d?.side) ? d.side : "S",
    offset: Number.isInteger(d?.offset) ? d.offset : null,
    inset: Number.isInteger(d?.inset) && d.inset > 0 ? d.inset : 0,
    width: Number.isInteger(d?.width) && d.width >= 1 ? clamp(d.width, 1, 8) : null,
  }));

  const spans = new Map(runs.map((r) => [r, []])); // run -> [{ offset, len, door }]
  const result = [];
  const preference = ["S", "E", "N", "W"];

  for (const d of cleaned) {
    const away = (r) => (d.offset === null ? 0 : Math.max(0, r.start - d.offset, d.offset - (r.start + r.len - 1)));
    const same = runs.filter((r) => r.side === d.side && r.inset === d.inset).sort((a, b) => away(a) - away(b));
    const facing = runs
      .filter((r) => r.side === d.side && r.inset !== d.inset)
      .sort((a, b) => Math.abs(a.inset - d.inset) - Math.abs(b.inset - d.inset) || b.len - a.len);
    const rest = runs
      .filter((r) => r.side !== d.side)
      .sort((a, b) => preference.indexOf(a.side) - preference.indexOf(b.side) || a.inset - b.inset || b.len - a.len);

    for (const run of [...same, ...facing, ...rest]) {
      const here = spans.get(run);
      const dLen = doorSpanFor(d, run.len);
      const wanted =
        same.includes(run) && d.offset !== null ? clamp(d.offset, run.start, run.start + run.len - dLen) : middleOf(run, dLen);
      const valid = validOffsetsOnRun(run, dLen, here);
      let offset = valid.length ? nearestTo(valid, wanted) : null;
      // no free stretch on its own wall, but the wall is long enough: space the doors out evenly
      if (offset === null && same.includes(run) && here.reduce((s, sp) => s + sp.len, 0) + dLen <= run.len) {
        const repacked = evenSpanOffsets(run.len, [...here.map((sp) => sp.len), dLen]).map((o) => o + run.start);
        here.forEach((sp, i) => {
          sp.offset = repacked[i];
          sp.door.offset = repacked[i];
        });
        offset = repacked[here.length];
      }
      if (offset === null) continue;
      const door = makeDoor(run.side, run.inset, offset, d.width !== null ? dLen : null);
      here.push({ offset, len: dLen, door });
      result.push(door);
      break;
    }
  }

  if (!result.length && runs.length) {
    const run = [...runs].sort((a, b) => preference.indexOf(a.side) - preference.indexOf(b.side) || b.len - a.len)[0];
    result.push(makeDoor(run.side, run.inset, middleOf(run, doorWidthForWall(run.len)), null));
  }

  return withDoors(e, result);
}

export function doorCenterFor(e, door) {
  const len = doorSpanFor(door, doorRunLen(e, { ...door, side: door?.side || "S" }));
  const at = doorLine(e, door);
  return at.horizontal
    ? { x: at.from + len / 2, y: at.line, len }
    : { x: at.line, y: at.from + len / 2, len };
}

export function doorCenter(e) {
  const first = (e.doors && e.doors[0]) || { side: e.door_side || "S", offset: e.door_offset || 0 };
  return doorCenterFor(e, first);
}

// The other doors already standing on one piece of wall.
const othersOnRun = (cur, doorIdx, run, runs) =>
  cur.doors
    .filter((d, i) => i !== doorIdx && doorRun(cur, d, runs) === run)
    .map((d) => ({ offset: d.offset, len: doorSpanFor(d, run.len) }));

// Move one door onto a given piece of wall (spacing its neighbours out if needed); null if it cannot fit.
function placeDoorOnRun(cur, doorIdx, run, runs) {
  const target = cur.doors[doorIdx];
  const dLen = doorSpanFor(target, run.len);
  const others = othersOnRun(cur, doorIdx, run, runs);
  if (others.reduce((s, sp) => s + sp.len, 0) + dLen > run.len) return null;
  const width = target.width !== undefined ? dLen : null;
  const nextDoors = cur.doors.map((d) => ({ ...d }));
  const valid = validOffsetsOnRun(run, dLen, others);
  if (valid.length) {
    nextDoors[doorIdx] = makeDoor(run.side, run.inset, nearestTo(valid, middleOf(run, dLen)), width);
  } else {
    const group = nextDoors.map((d, i) => (i === doorIdx || doorRun(cur, d, runs) === run ? i : -1)).filter((i) => i >= 0);
    const lengths = group.map((i) => doorSpanFor(i === doorIdx ? target : nextDoors[i], run.len));
    const repacked = evenSpanOffsets(run.len, lengths);
    group.forEach((gi, k) => {
      const orig = gi === doorIdx ? target : nextDoors[gi];
      nextDoors[gi] = makeDoor(run.side, run.inset, run.start + repacked[k], orig.width !== undefined ? lengths[k] : null);
    });
  }
  return fixDoor({ ...cur, doors: nextDoors });
}

export function addDoorToRoom(e) {
  const cur = fixDoor(e);
  if (cur.doors.length >= 16) return null;
  const runs = wallRuns(cur);
  const counts = { N: 0, E: 0, S: 0, W: 0 };
  for (const d of cur.doors) counts[d.side] = (counts[d.side] || 0) + 1;
  const order = ["S", "E", "N", "W"].sort((a, b) => counts[a] - counts[b]);
  const ordered = [...runs].sort((a, b) => order.indexOf(a.side) - order.indexOf(b.side) || b.len - a.len);

  for (const run of ordered) {
    const used = othersOnRun(cur, -1, run, runs).reduce((s, sp) => s + sp.len, 0);
    if (used + doorWidthForWall(run.len) > run.len) continue;
    const next = fixDoor({ ...cur, doors: [...cur.doors, { side: run.side, inset: run.inset, offset: null }] });
    if (next.doors.length > cur.doors.length) return next;
  }
  return null;
}

// Put a door on the longest wall facing `side` that has room for it.
export function setDoorWall(e, doorIdx, side) {
  const cur = fixDoor(e);
  if (doorIdx < 0 || doorIdx >= cur.doors.length) return null;
  const runs = wallRuns(cur);
  const facing = runs.filter((r) => r.side === side).sort((a, b) => b.len - a.len || a.inset - b.inset);
  for (const run of facing) {
    const next = placeDoorOnRun(cur, doorIdx, run, runs);
    if (next) return next;
  }
  return null;
}

// Step a door on to the next piece of wall (the button way to reach the inner walls of an odd-shaped room).
export function moveDoorToNextWall(e, doorIdx) {
  const cur = fixDoor(e);
  const door = cur.doors[doorIdx];
  if (!door) return null;
  const runs = wallRuns(cur);
  const at = runs.indexOf(doorRun(cur, door, runs));
  for (let step = 1; step < runs.length; step++) {
    const next = placeDoorOnRun(cur, doorIdx, runs[(at + step) % runs.length], runs);
    if (next) return next;
  }
  return null;
}

export function setDoorWidth(e, doorIdx, wantedWidth) {
  const cur = fixDoor(e);
  const door = cur.doors[doorIdx];
  if (!door) return null;
  const runs = wallRuns(cur);
  const run = doorRun(cur, door, runs);
  if (!run) return null;
  const dLen = clamp(Math.round(Number(wantedWidth) || DOOR), 1, run.len);
  if (othersOnRun(cur, doorIdx, run, runs).reduce((s, sp) => s + sp.len, 0) + dLen > run.len) return null;
  const nextDoors = cur.doors.map((d, i) =>
    i === doorIdx ? makeDoor(d.side, d.inset, d.offset, dLen === doorWidthForWall(run.len) ? null : dLen) : { ...d },
  );
  return fixDoor({ ...cur, doors: nextDoors });
}

// Drag a door to a wall `run`; `rawOffset` is where along that side of the room the door should start.
export function dragDoorTo(e, doorIdx, run, rawOffset) {
  const cur = fixDoor(e);
  if (doorIdx < 0 || doorIdx >= cur.doors.length) return cur;
  const target = cur.doors[doorIdx];
  const runs = wallRuns(cur);
  const own = runs.find((r) => r.side === run.side && r.inset === run.inset && r.start === run.start);
  if (!own) return cur;
  const dLen = doorSpanFor(target, own.len);
  const valid = validOffsetsOnRun(own, dLen, othersOnRun(cur, doorIdx, own, runs));
  if (!valid.length) return cur;
  const chosen = nearestTo(valid, clamp(rawOffset, own.start, own.start + own.len - dLen));
  const updated = makeDoor(own.side, own.inset, chosen, target.width !== undefined ? dLen : null);
  return withDoors(cur, cur.doors.map((d, i) => (i === doorIdx ? updated : { ...d })));
}

export function slideDoorAlongWall(e, doorIdx, delta) {
  const cur = fixDoor(e);
  const door = cur.doors[doorIdx];
  if (!door) return cur;
  const runs = wallRuns(cur);
  const run = doorRun(cur, door, runs);
  if (!run) return cur;
  const valid = validOffsetsOnRun(run, doorSpanFor(door, run.len), othersOnRun(cur, doorIdx, run, runs));
  const candidates = delta < 0 ? valid.filter((v) => v < door.offset).reverse() : valid.filter((v) => v > door.offset);
  if (!candidates.length) return cur;
  return withDoors(cur, cur.doors.map((d, i) => (i === doorIdx ? { ...d, offset: candidates[0] } : { ...d })));
}

export const stairDims = (rot = 0) =>
  rot === 90 || rot === 270 ? { w: STAIRS_H, h: STAIRS_W } : { w: STAIRS_W, h: STAIRS_H };

export const stairRect = (st) => {
  const { w, h } = stairDims(st?.rot || 0);
  return { x: st.x, y: st.y, w, h };
};

// For an upward ("up") staircase, the raised upper half has ~1.0..1.98 units of open headroom underneath!
// rot=0 climbs North (high end at N), rot=90 climbs East (high end at E), rot=180 climbs South (high end at S), rot=270 climbs West (high end at W).
export function underStairsFreeRect(st) {
  if (!st || st.direction === "down") return null;
  const rot = st.rot || 0;
  if (rot === 0) return { x: st.x, y: st.y, w: STAIRS_W, h: 2 };
  if (rot === 180) return { x: st.x, y: st.y + 2, w: STAIRS_W, h: 2 };
  if (rot === 90) return { x: st.x + 2, y: st.y, w: 2, h: STAIRS_W };
  return { x: st.x, y: st.y, w: 2, h: STAIRS_W };
}

// Low entry half of an "up" staircase (or full footprint of a "down" sunken stairwell) where floor furniture cannot stand.
export function stairEntryKeepoutRect(st) {
  if (!st) return null;
  if (st.direction === "down") return stairRect(st);
  const rot = st.rot || 0;
  if (rot === 0) return { x: st.x, y: st.y + 2, w: STAIRS_W, h: 2 };
  if (rot === 180) return { x: st.x, y: st.y, w: STAIRS_W, h: 2 };
  if (rot === 90) return { x: st.x, y: st.y, w: 2, h: STAIRS_W };
  return { x: st.x + 2, y: st.y, w: 2, h: STAIRS_W };
}
export function defaultItemSize(loc, roomW = 8, roomH = 6) {
  const t = (loc?.type || "").toLowerCase();
  let w = 2;
  let h = 1;
  if (t === "sofa") {
    w = 3;
    h = 2;
  } else if (t === "bed") {
    w = 3;
    h = 3;
  } else if (t === "table" || t === "desk") {
    w = 2;
    h = 2;
  } else if (t === "box") {
    w = 1;
    h = 1;
  }
  return {
    w: clamp(w, 1, Math.max(1, roomW)),
    h: clamp(h, 1, Math.max(1, roomH)),
  };
}

// Compute room-relative slots { x, y, w, h, rot, auto } for direct children of one room.
export function computeRoomInteriorLayout(roomEntry, children, stairsOnFloor = [], { ignoreUnplaced = false, others = [] } = {}) {
  const out = new Map();
  if (!roomEntry || !children?.length) return out;
  const rw = roomEntry.w;
  const rh = roomEntry.h;
  // cut-out pieces and rooms inside this one are not floor; partitions cannot run through furniture
  const onFloor = floorTest(roomEntry, others);
  const walls = wallsOf(roomEntry);
  const stands = (r) => rectOnFloor(r, onFloor) && !wallCrosses(walls, r);
  const isFloor = (x, y) => x >= 0 && y >= 0 && x < rw && y < rh && onFloor(x, y);
  const wallAlong = (r, side) => {
    const across = side === "N" || side === "S";
    for (let i = 0; i < (across ? r.w : r.h); i++) {
      if (side === "N" && !isFloor(r.x + i, r.y - 1)) return true;
      if (side === "S" && !isFloor(r.x + i, r.y + r.h)) return true;
      if (side === "W" && !isFloor(r.x - 1, r.y + i)) return true;
      if (side === "E" && !isFloor(r.x + r.w, r.y + i)) return true;
    }
    return walls.some((w) =>
      across
        ? w.dir === "h" && w.y === (side === "N" ? r.y : r.y + r.h) && w.x < r.x + r.w && w.x + w.len > r.x
        : w.dir === "v" && w.x === (side === "W" ? r.x : r.x + r.w) && w.y < r.y + r.h && w.y + w.len > r.y,
    );
  };

  // Mark cells near doorways or staircases so auto-placed furniture avoids blocking doors/stairs
  const doorKeepout = [];
  const doors = roomEntry.doors?.length ? roomEntry.doors : [{ side: roomEntry.door_side || "S", offset: roomEntry.door_offset || 0 }];
  for (const d of doors) doorKeepout.push(doorStep(roomEntry, d, doorSpanFor(d, doorRunLen(roomEntry, d))));
  const stairKeepout = stairsOnFloor
    .map((st) => stairEntryKeepoutRect(st))
    .filter((kr) => kr && overlaps({ x: roomEntry.x, y: roomEntry.y, w: rw, h: rh }, kr))
    .map((kr) => ({
      x: Math.max(0, kr.x - roomEntry.x),
      y: Math.max(0, kr.y - roomEntry.y),
      w: Math.min(rw, kr.x + kr.w - roomEntry.x) - Math.max(0, kr.x - roomEntry.x),
      h: Math.min(rh, kr.y + kr.h - roomEntry.y) - Math.max(0, kr.y - roomEntry.y),
    }));

  const takenByTier = { Floor: [], Wall: [], Loft: [] };
  const loose = [];

  for (const c of [...children].sort((a, b) => a.id - b.id)) {
    if (!ignoreUnplaced && c.plan_unplaced) continue;
    const tier = c.position === "Loft" ? "Loft" : c.position === "Wall" ? "Wall" : "Floor";
    const rot = [0, 90, 180, 270].includes(c.plan_rot) ? c.plan_rot : 0;
    const hasSaved =
      [c.plan_x, c.plan_y, c.plan_w, c.plan_h].every(Number.isInteger) &&
      c.plan_w >= 1 &&
      c.plan_h >= 1 &&
      c.plan_x >= 0 &&
      c.plan_y >= 0 &&
      c.plan_x + c.plan_w <= rw &&
      c.plan_y + c.plan_h <= rh &&
      stands({ x: c.plan_x, y: c.plan_y, w: c.plan_w, h: c.plan_h });

    if (hasSaved && !takenByTier[tier].some((t) => overlaps(t, { x: c.plan_x, y: c.plan_y, w: c.plan_w, h: c.plan_h }))) {
      const slot = { x: c.plan_x, y: c.plan_y, w: c.plan_w, h: c.plan_h, rot, auto: false };
      takenByTier[tier].push(slot);
      out.set(c.id, slot);
    } else {
      loose.push({ c, tier, rot });
    }
  }

  for (const { c, tier, rot } of loose) {
    const def = defaultItemSize(c, rw, rh);
    const candidates = [
      [def.w, def.h],
      [def.h, def.w],
      [Math.min(2, rw), 1],
      [1, Math.min(2, rh)],
      [1, 1],
    ];
    let chosen = null;
    // Prefer wall-adjacent spots for Loft/Wall/Wardrobe/Shelf, or neat interior spots for Table/Sofa/Bed
    for (const avoidDoors of [true, false]) {
      for (const [cw, ch] of candidates) {
        if (cw < 1 || ch < 1 || cw > rw || ch > rh) continue;
        for (let y = 0; y + ch <= rh; y++) {
          for (let x = 0; x + cw <= rw; x++) {
            const rect = { x, y, w: cw, h: ch };
            if (!stands(rect)) continue;
            if (tier === "Loft" && !wallAlong(rect, "N") && !wallAlong(rect, "W")) continue;
            if (tier === "Wall" && !["N", "E", "S", "W"].some((side) => wallAlong(rect, side))) continue;
            if (takenByTier[tier].some((t) => overlaps(t, rect))) continue;
            if (stairKeepout.some((st) => overlaps(st, rect))) continue;
            if (avoidDoors && tier !== "Loft" && doorKeepout.some((dk) => overlaps(dk, rect))) continue;
            chosen = {
              ...rect,
              rot: tier === "Wall" && x === 0 && cw < ch ? 270 : rot,
              auto: true,
            };
            break;
          }
          if (chosen) break;
        }
        if (chosen) break;
      }
      if (chosen) break;
    }
    if (chosen) {
      takenByTier[tier].push(chosen);
      out.set(c.id, chosen);
    }
  }

  return out;
}

export function normalizeFloorStairs(floor) {
  if (!floor) return [];
  if (Array.isArray(floor.stairs) && floor.stairs.length) {
    return floor.stairs.map((s) => {
      const rot = [0, 90, 180, 270].includes(s.rot) ? s.rot : 0;
      const { w, h } = stairDims(rot);
      return {
        x: clamp(Math.round(Number(s.x) || 0), 0, GRID_W - w),
        y: clamp(Math.round(Number(s.y) || 0), 0, GRID_H - h),
        direction: s.direction === "down" ? "down" : "up",
        rot,
      };
    });
  }
  if (Number.isInteger(floor.stairs_x) && Number.isInteger(floor.stairs_y)) {
    return [
      {
        x: clamp(floor.stairs_x, 0, GRID_W - STAIRS_W),
        y: clamp(floor.stairs_y, 0, GRID_H - STAIRS_H),
        direction: "up",
        rot: 0,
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

// Compute wall units where stairs cross or connect through walls (honoring 0°/90°/180°/270° stair rotation).
export function computeStairWallGaps(here, plan, stairsList) {
  const grid = Array.from({ length: GRID_W }, () => Array(GRID_H).fill(null));
  const bySize = here.filter((room) => plan.get(room.id)).sort((a, b) => area(plan.get(b.id)) - area(plan.get(a.id)));
  for (const room of bySize) {
    const e = plan.get(room.id);
    for (let gx = e.x; gx < e.x + e.w; gx++) {
      for (let gy = e.y; gy < e.y + e.h; gy++) {
        if (gx >= 0 && gx < GRID_W && gy >= 0 && gy < GRID_H && coversCell(e, gx, gy)) grid[gx][gy] = room;
      }
    }
  }
  const cellAt = (gx, gy) => (gx >= 0 && gx < GRID_W && gy >= 0 && gy < GRID_H ? grid[gx][gy] : null);
  const stairGapH = new Set();
  const stairGapV = new Set();

  for (const st of stairsList) {
    const { w: sw, h: sh } = stairDims(st.rot || 0);
    const climbsEW = st.rot === 90 || st.rot === 270;
    let insideSomeRoom = false;
    for (let gx = st.x; gx < st.x + sw; gx++) {
      for (let gy = st.y; gy < st.y + sh; gy++) {
        if (cellAt(gx, gy)) insideSomeRoom = true;
      }
    }

    for (let gy = st.y + 1; gy < st.y + sh; gy++) {
      for (let gx = st.x; gx < st.x + sw; gx++) {
        if (cellAt(gx, gy - 1) !== cellAt(gx, gy)) stairGapH.add(`${gx},${gy}`);
      }
    }
    for (let gx = st.x + 1; gx < st.x + sw; gx++) {
      for (let gy = st.y; gy < st.y + sh; gy++) {
        if (cellAt(gx - 1, gy) !== cellAt(gx, gy)) stairGapV.add(`${gx},${gy}`);
      }
    }

    let openedLanding = false;
    if (!climbsEW) {
      for (const gy of [st.y, st.y + sh]) {
        for (let gx = st.x; gx < st.x + sw; gx++) {
          const nRoom = cellAt(gx, gy - 1);
          const sRoom = cellAt(gx, gy);
          if (nRoom === sRoom) continue;
          if ((nRoom && sRoom) || !insideSomeRoom) {
            stairGapH.add(`${gx},${gy}`);
            openedLanding = true;
          }
        }
      }
      if (!insideSomeRoom && !openedLanding) {
        for (const gx of [st.x, st.x + sw]) {
          for (let gy = st.y; gy < st.y + sh; gy++) {
            if (cellAt(gx - 1, gy) !== cellAt(gx, gy)) stairGapV.add(`${gx},${gy}`);
          }
        }
      }
    } else {
      for (const gx of [st.x, st.x + sw]) {
        for (let gy = st.y; gy < st.y + sh; gy++) {
          const wRoom = cellAt(gx - 1, gy);
          const eRoom = cellAt(gx, gy);
          if (wRoom === eRoom) continue;
          if ((wRoom && eRoom) || !insideSomeRoom) {
            stairGapV.add(`${gx},${gy}`);
            openedLanding = true;
          }
        }
      }
      if (!insideSomeRoom && !openedLanding) {
        for (const gy of [st.y, st.y + sh]) {
          for (let gx = st.x; gx < st.x + sw; gx++) {
            if (cellAt(gx, gy - 1) !== cellAt(gx, gy)) stairGapH.add(`${gx},${gy}`);
          }
        }
      }
    }
  }

  return { grid, cellAt, stairGapH, stairGapV };
}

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
      const shaped = { ...rect, cuts: r.cuts || [], walls: r.walls || [] };
      // rooms may sit inside one another, but not partly overlap
      if (!ignoreUnplaced && validRect(rect) && taken.every((t) => compatible(t, shaped))) {
        taken.push(shaped);
        plan.set(
          r.id,
          fixDoor({
            floor_id: fid,
            ...shaped,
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
      plan.set(r.id, fixDoor({ floor_id: fid, ...rect, cuts: [], walls: [] }));
    }
  }
  return plan;
}

// ---------- rotatable 3D isometric camera ----------
function createCamera(cx, cy, yawDeg = DEFAULT_YAW_DEG) {
  const rad = (normalizeYaw(yawDeg) * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  return {
    cx,
    cy,
    yawDeg: normalizeYaw(yawDeg),
    cosA,
    sinA,
    visS: cosA > 1e-5,
    visN: cosA < -1e-5,
    visE: sinA > 1e-5,
    visW: sinA < -1e-5,
    iso(gx, gy, gz = 0) {
      const dx = gx - cx;
      const dy = gy - cy;
      const rx = dx * cosA - dy * sinA;
      const ry = dx * sinA + dy * cosA;
      return [Number((rx * S_X).toFixed(2)), Number((ry * S_Y - gz * ISO_Z).toFixed(2))];
    },
    depth(gx, gy, gz = 0) {
      return (gx - cx) * sinA + (gy - cy) * cosA + gz * 0.28;
    },
  };
}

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

// Camera-aware 3D rectangular prism [x0..x1, y0..y1, z0..z1] that draws whichever vertical faces face the viewer.
function isoBox(cam, x0, y0, z0, x1, y1, z1, { top, south, north, east, west, cls = null, rimStroke = false }) {
  const p000 = cam.iso(x0, y0, z0), p100 = cam.iso(x1, y0, z0), p110 = cam.iso(x1, y1, z0), p010 = cam.iso(x0, y1, z0);
  const p001 = cam.iso(x0, y0, z1), p101 = cam.iso(x1, y0, z1), p111 = cam.iso(x1, y1, z1), p011 = cam.iso(x0, y1, z1);
  const faces = [];
  if (cam.visS) faces.push(poly([p010, p110, p111, p011], south));
  else if (cam.visN) faces.push(poly([p000, p100, p101, p001], north ?? south));
  if (cam.visE) faces.push(poly([p100, p110, p111, p101], east));
  else if (cam.visW) faces.push(poly([p000, p010, p011, p001], west ?? east));
  faces.push(
    poly(
      [p001, p101, p111, p011],
      top,
      rimStroke ? { stroke: "var(--iso-rim-line)", "stroke-width": "0.55" } : {},
    ),
  );
  return svgEl("g", { class: cls }, faces);
}

// Render multiple 3D sub-boxes inside one group, back to front for the current camera angle.
function sortedSubGroup(cam, parts, attrs = {}) {
  return svgEl("g", attrs, sortBoxes(parts, cam).map((p) => p.node));
}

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

// 3D open doorway (supports custom door width, jamb posts, threshold, floor swing arc, panelled leaf & knob).
// What lies flat on the floor (`ground`) is painted with the floor; posts and leaf stand up and are sorted.
const doorPieces = (mat, sill, swing, closedLine, parts) => ({
  ground: svgEl("g", { class: "plan-door" }, mat, sill, swing, closedLine),
  parts: parts.map((p) => ({ box: p.box, node: svgEl("g", { class: "plan-door-part" }, p.node) })),
});

function buildIsoDoor(cam, orient, x0, y0, x1, y1, side, isExterior) {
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
      [cam.iso(x0, y0 - 0.08, 0.02), cam.iso(x1, y0 - 0.08, 0.02), cam.iso(x1, y1 + 0.08, 0.02), cam.iso(x0, y1 + 0.08, 0.02)],
      "var(--iso-cab-floor-top)",
      { stroke: frameCol, "stroke-width": "0.5" },
    );
    const matY0 = side === "N" ? y0 - 0.72 : y1 + 0.06;
    const matY1 = side === "N" ? y0 - 0.06 : y1 + 0.72;
    const mat = isExterior
      ? poly(
          [cam.iso(x0 + 0.16, matY0, 0.01), cam.iso(x1 - 0.16, matY0, 0.01), cam.iso(x1 - 0.16, matY1, 0.01), cam.iso(x0 + 0.16, matY1, 0.01)],
          "var(--iso-mat)",
        )
      : null;

    const leafLen = Math.min(2.6, Math.max(1.15, (span - postW * 2) * 0.84));
    const hx = side === "N" ? x1 - postW : x0 + postW;
    const hy = ym;
    const tx = side === "N" ? hx - leafLen * 0.78 : hx + leafLen * 0.78;
    const ty = side === "N" ? hy + leafLen * 0.44 : hy - leafLen * 0.44;
    const closedX = side === "N" ? x0 + postW : x1 - postW;

    const arcPts = [cam.iso(hx, hy, 0.03)];
    const steps = 8;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const ang = t * 0.54;
      const dirX = side === "N" ? -1 : 1;
      const dirY = side === "N" ? 1 : -1;
      arcPts.push(cam.iso(hx + dirX * leafLen * Math.cos(ang), hy + dirY * leafLen * Math.sin(ang), 0.03));
    }
    const swing = poly(arcPts, "var(--iso-ao)", {
      stroke: frameCol,
      "stroke-width": "0.65",
      "stroke-dasharray": "2.2 1.8",
    });
    const closedLine = svgEl("line", {
      x1: cam.iso(hx, hy, 0.03)[0], y1: cam.iso(hx, hy, 0.03)[1],
      x2: cam.iso(closedX, hy, 0.03)[0], y2: cam.iso(closedX, hy, 0.03)[1],
      stroke: frameCol, "stroke-width": "0.65", "stroke-dasharray": "2 2",
    });

    const thick = 0.09;
    const nx = thick * 0.45;
    const ny = thick * 0.85;
    const f0 = cam.iso(hx, hy + ny, 0.04), f1 = cam.iso(tx, ty + ny, 0.04);
    const f2 = cam.iso(tx, ty + ny, zTop), f3 = cam.iso(hx, hy + ny, zTop);
    const b0 = cam.iso(hx - nx, hy, 0.04), b1 = cam.iso(tx - nx, ty, 0.04);
    const b2 = cam.iso(tx - nx, ty, zTop), b3 = cam.iso(hx - nx, hy, zTop);

    const leafFront = cam.depth((hx + tx) / 2, (hy + ty) / 2 + ny) >= cam.depth((hx + tx) / 2 - nx, (hy + ty) / 2);
    const mainFaceCoords = leafFront ? [f0, f1, f2, f3] : [b0, b1, b2, b3];
    const leafFace = poly(mainFaceCoords, leafCol, { stroke: frameCol, "stroke-width": "0.8" });
    const leafEdge = poly([b1, f1, f2, b2], panelCol);
    const leafTop = poly([b3, b2, f2, f3], leafTopCol, { stroke: frameCol, "stroke-width": "0.55" });

    const lerp2 = (u, z) =>
      leafFront
        ? cam.iso(hx + (tx - hx) * u, hy + ny + (ty - hy) * u, z)
        : cam.iso(hx - nx + (tx - hx) * u, hy + (ty - hy) * u, z);
    const pTop = poly([lerp2(0.14, 1.12), lerp2(0.84, 1.12), lerp2(0.84, zTop - 0.2), lerp2(0.14, zTop - 0.2)], "none", {
      stroke: panelCol, "stroke-width": "0.95",
    });
    const pBot = poly([lerp2(0.14, 0.22), lerp2(0.84, 0.22), lerp2(0.84, 0.94), lerp2(0.14, 0.94)], "none", {
      stroke: panelCol, "stroke-width": "0.95",
    });
    const [kx, ky] = lerp2(0.82, 1.02);
    const knob = svgEl("circle", { cx: kx, cy: ky, r: "1.95", fill: knobCol, stroke: frameCol, "stroke-width": "0.55" });

    const parts = [
      {
        box: boxAt(x0, y0 - 0.03, 0, x0 + postW, y1 + 0.03, zTop + 0.08),
        node: isoBox(cam, x0, y0 - 0.03, 0, x0 + postW, y1 + 0.03, zTop + 0.08, {
          top: frameTop, south: frameCol, east: panelCol, rimStroke: true,
        }),
      },
      {
        box: boxAt(x1 - postW, y0 - 0.03, 0, x1, y1 + 0.03, zTop + 0.08),
        node: isoBox(cam, x1 - postW, y0 - 0.03, 0, x1, y1 + 0.03, zTop + 0.08, {
          top: frameTop, south: frameCol, east: panelCol, rimStroke: true,
        }),
      },
      {
        box: boxAt(
          Math.min(hx - nx, tx - nx), Math.min(hy, ty), 0.04,
          Math.max(hx, tx), Math.max(hy, ty) + ny, zTop,
        ),
        node: svgEl("g", {}, leafEdge, leafFace, pTop, pBot, leafTop, knob),
      },
    ];

    return doorPieces(mat, sill, swing, closedLine, parts);
  }

  // Vertical wall ("W" or "E")
  const span = y1 - y0;
  const xm = (x0 + x1) / 2;
  const sill = poly(
    [cam.iso(x0 - 0.08, y0, 0.02), cam.iso(x1 + 0.08, y0, 0.02), cam.iso(x1 + 0.08, y1, 0.02), cam.iso(x0 - 0.08, y1, 0.02)],
    "var(--iso-cab-floor-top)",
    { stroke: frameCol, "stroke-width": "0.5" },
  );
  const matX0 = side === "W" ? x0 - 0.72 : x1 + 0.06;
  const matX1 = side === "W" ? x0 - 0.06 : x1 + 0.72;
  const mat = isExterior
    ? poly(
        [cam.iso(matX0, y0 + 0.16, 0.01), cam.iso(matX1, y0 + 0.16, 0.01), cam.iso(matX1, y1 - 0.16, 0.01), cam.iso(matX0, y1 - 0.16, 0.01)],
        "var(--iso-mat)",
      )
    : null;

  const leafLen = Math.min(2.6, Math.max(1.15, (span - postW * 2) * 0.84));
  const hx = xm;
  const hy = side === "W" ? y1 - postW : y0 + postW;
  const tx = side === "W" ? hx + leafLen * 0.44 : hx - leafLen * 0.44;
  const ty = side === "W" ? hy - leafLen * 0.78 : hy + leafLen * 0.78;
  const closedY = side === "W" ? y0 + postW : y1 - postW;

  const arcPts = [cam.iso(hx, hy, 0.03)];
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = t * 0.54;
    const dirX = side === "W" ? 1 : -1;
    const dirY = side === "W" ? -1 : 1;
    arcPts.push(cam.iso(hx + dirX * leafLen * Math.sin(ang), hy + dirY * leafLen * Math.cos(ang), 0.03));
  }
  const swing = poly(arcPts, "var(--iso-ao)", {
    stroke: frameCol,
    "stroke-width": "0.65",
    "stroke-dasharray": "2.2 1.8",
  });
  const closedLine = svgEl("line", {
    x1: cam.iso(hx, hy, 0.03)[0], y1: cam.iso(hx, hy, 0.03)[1],
    x2: cam.iso(hx, closedY, 0.03)[0], y2: cam.iso(hx, closedY, 0.03)[1],
    stroke: frameCol, "stroke-width": "0.65", "stroke-dasharray": "2 2",
  });

  const thick = 0.09;
  const nx = thick * 0.85;
  const ny = thick * 0.45;
  const f0 = cam.iso(hx + nx, hy, 0.04), f1 = cam.iso(tx + nx, ty, 0.04);
  const f2 = cam.iso(tx + nx, ty, zTop), f3 = cam.iso(hx + nx, hy, zTop);
  const b0 = cam.iso(hx, hy - ny, 0.04), b1 = cam.iso(tx, ty - ny, 0.04);
  const b2 = cam.iso(tx, ty - ny, zTop), b3 = cam.iso(hx, hy - ny, zTop);

  const leafFront = cam.depth((hx + tx) / 2 + nx, (hy + ty) / 2) >= cam.depth((hx + tx) / 2, (hy + ty) / 2 - ny);
  const mainFaceCoords = leafFront ? [f0, f1, f2, f3] : [b0, b1, b2, b3];
  const leafFace = poly(mainFaceCoords, leafCol, { stroke: frameCol, "stroke-width": "0.8" });
  const leafEdge = poly([b1, f1, f2, b2], panelCol);
  const leafTop = poly([b3, b2, f2, f3], leafTopCol, { stroke: frameCol, "stroke-width": "0.55" });

  const lerp2 = (u, z) =>
    leafFront
      ? cam.iso(hx + nx + (tx - hx) * u, hy + (ty - hy) * u, z)
      : cam.iso(hx + (tx - hx) * u, hy - ny + (ty - hy) * u, z);
  const pTop = poly([lerp2(0.14, 1.12), lerp2(0.84, 1.12), lerp2(0.84, zTop - 0.2), lerp2(0.14, zTop - 0.2)], "none", {
    stroke: panelCol, "stroke-width": "0.95",
  });
  const pBot = poly([lerp2(0.14, 0.22), lerp2(0.84, 0.22), lerp2(0.84, 0.94), lerp2(0.14, 0.94)], "none", {
    stroke: panelCol, "stroke-width": "0.95",
  });
  const [kx, ky] = lerp2(0.82, 1.02);
  const knob = svgEl("circle", { cx: kx, cy: ky, r: "1.95", fill: knobCol, stroke: frameCol, "stroke-width": "0.55" });

  const parts = [
    {
      box: boxAt(x0 - 0.03, y0, 0, x1 + 0.03, y0 + postW, zTop + 0.08),
      node: isoBox(cam, x0 - 0.03, y0, 0, x1 + 0.03, y0 + postW, zTop + 0.08, {
        top: frameTop, south: frameCol, east: panelCol, rimStroke: true,
      }),
    },
    {
      box: boxAt(x0 - 0.03, y1 - postW, 0, x1 + 0.03, y1, zTop + 0.08),
      node: isoBox(cam, x0 - 0.03, y1 - postW, 0, x1 + 0.03, y1, zTop + 0.08, {
        top: frameTop, south: frameCol, east: panelCol, rimStroke: true,
      }),
    },
    {
      box: boxAt(
        Math.min(hx, tx), Math.min(hy, ty) - ny, 0.04,
        Math.max(hx, tx) + nx, Math.max(hy, ty), zTop,
      ),
      node: svgEl("g", {}, leafEdge, leafFace, pTop, pBot, leafTop, knob),
    },
  ];

  return doorPieces(mat, sill, swing, closedLine, parts);
}

function buildIsoWindow(cam, orient, x0, y0, x1, y1, wallTopZ) {
  if (wallTopZ < 1.8) return null; // skip windows on lowered front cutaway walls
  const z0 = 0.68, z1 = 1.72;
  const frameCol = "var(--iso-win-frame)";
  const glassCol = "var(--iso-glass)";
  const glintCol = "var(--iso-glass-glint)";
  if (orient === "H") {
    const wy = y1;
    const mx = (x0 + x1) / 2;
    return svgEl(
      "g",
      { class: "iso-window" },
      poly([cam.iso(x0, wy, z0), cam.iso(x1, wy, z0), cam.iso(x1, wy, z1), cam.iso(x0, wy, z1)], frameCol),
      poly([cam.iso(x0 + 0.14, wy, z0 + 0.11), cam.iso(x1 - 0.14, wy, z0 + 0.11), cam.iso(x1 - 0.14, wy, z1 - 0.11), cam.iso(x0 + 0.14, wy, z1 - 0.11)], glassCol),
      poly([cam.iso(x0 + 0.24, wy, z0 + 0.2), cam.iso(x0 + 0.52, wy, z0 + 0.2), cam.iso(x0 + 0.78, wy, z1 - 0.2), cam.iso(x0 + 0.5, wy, z1 - 0.2)], glintCol),
      svgEl("line", { x1: cam.iso(mx, wy, z0 + 0.08)[0], y1: cam.iso(mx, wy, z0 + 0.08)[1], x2: cam.iso(mx, wy, z1 - 0.08)[0], y2: cam.iso(mx, wy, z1 - 0.08)[1], stroke: frameCol, "stroke-width": "1.2" }),
    );
  }
  const wx = x1;
  const my = (y0 + y1) / 2;
  return svgEl(
    "g",
    { class: "iso-window" },
    poly([cam.iso(wx, y0, z0), cam.iso(wx, y1, z0), cam.iso(wx, y1, z1), cam.iso(wx, y0, z1)], frameCol),
    poly([cam.iso(wx, y0 + 0.14, z0 + 0.11), cam.iso(wx, y1 - 0.14, z0 + 0.11), cam.iso(wx, y1 - 0.14, z1 - 0.11), cam.iso(wx, y0 + 0.14, z1 - 0.11)], glassCol),
    poly([cam.iso(wx, y0 + 0.24, z0 + 0.2), cam.iso(wx, y0 + 0.52, z0 + 0.2), cam.iso(wx, y0 + 0.78, z1 - 0.2), cam.iso(wx, y0 + 0.5, z1 - 0.2)], glintCol),
    svgEl("line", { x1: cam.iso(wx, my, z0 + 0.08)[0], y1: cam.iso(wx, my, z0 + 0.08)[1], x2: cam.iso(wx, my, z1 - 0.08)[0], y2: cam.iso(wx, my, z1 - 0.08)[1], stroke: frameCol, "stroke-width": "1.2" }),
  );
}

// Plain-box heights for furniture that has no special miniature of its own (grid units, like the walls).
const BOX_HEIGHTS = {
  drawer: 0.9, box: 0.58, wardrobe: 1.72, cupboard: 1.72,
  chair: 0.92, lamp: 1.5, rug: 0.06, "tv unit": 0.62, fridge: 1.72, plant: 0.9,
};

// Outline (convex hull) of a few screen points, for a click area that ignores the see-through corners of a picture.
function convexHull(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const build = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...build(sorted), ...build([...sorted].reverse())];
}

// An uploaded 3D model: the browser drew it from 16 camera angles into one picture (see model3d.js). Here we show
// the angle that matches the camera, scaled to sit inside the place's rectangle, resting on the floor.
const spriteImages = new WeakMap(); // place -> its <image>, kept between redraws so it never flashes while turning

function buildModelGroup(cam, cab, x0, y0, x1, y1, rot, isHere, baseZ, maxHeightCap, onSpriteReady) {
  const own = cab.model.meta;
  const k = heightScale(cab);
  const percent = Math.round(k * 100);
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const fitted = fitModel(k === 1 ? own : { ...own, bh: own.bh * k }, x1 - x0, y1 - y0, rot, maxHeightCap);
  const s = fitted.s;
  // A new height, or an angle between the saved pictures, needs more pictures; until they are drawn the model
  // shows its saved one (normal height, nearest angle).
  const turnedSteps = cam.yawDeg / (360 / own.frames);
  const between = own.frames < DETAIL_FRAMES && Math.abs(turnedSteps - Math.round(turnedSteps)) > 1e-6;
  const drawn = detailedSprite(cab.model, percent, { wanted: percent !== 100 || between, onReady: onSpriteReady });
  const meta = drawn?.meta ?? own;
  const height = drawn || percent === 100 ? fitted.height : own.bh * s;
  const lay = frameLayout(meta, frameFor(meta, cam.yawDeg, rot), s);
  const [px, py] = cam.iso(cx, cy, baseZ);

  const href = drawn?.url ?? mediaUrl(cab.model.sprite_url);
  let image = spriteImages.get(cab);
  if (image?.getAttribute("href") !== href) {
    image = svgEl("image", {
      href,
      x: 0,
      y: 0,
      width: lay.sheetW,
      height: lay.sheetH,
      preserveAspectRatio: "none",
      "pointer-events": "none",
    });
    spriteImages.set(cab, image);
  }
  const sprite = svgEl(
    "svg",
    {
      class: "plan-model-sprite",
      "data-height": String(drawn ? percent : 100),
      "data-frames": String(meta.frames),
      x: (px - lay.anchorX).toFixed(2),
      y: (py - lay.anchorY).toFixed(2),
      width: lay.width.toFixed(2),
      height: lay.height.toFixed(2),
      viewBox: `${lay.sx} ${lay.sy} ${meta.frame_w} ${meta.frame_h}`,
      preserveAspectRatio: "none",
      overflow: "hidden",
      "pointer-events": "none",
    },
    image,
  );

  // The model's own footprint (it keeps its proportions, so it can be smaller than the place's rectangle).
  const turned = rot === 90 || rot === 270;
  const hw = ((turned ? meta.bd : meta.bw) * s) / 2;
  const hd = ((turned ? meta.bw : meta.bd) * s) / 2;
  const floor = [[cx - hw, cy - hd], [cx + hw, cy - hd], [cx + hw, cy + hd], [cx - hw, cy + hd]];
  const outline = convexHull([...floor.map(([x, y]) => cam.iso(x, y, baseZ)), ...floor.map(([x, y]) => cam.iso(x, y, baseZ + height))]);
  const hit = poly(outline, "transparent", { stroke: "none", "pointer-events": "all", class: "plan-model-hit" });
  const nodes = [];
  if (isHere) {
    nodes.push(
      poly(floor.map(([x, y]) => cam.iso(x - 0.06, y - 0.06, baseZ + 0.02)), "var(--accent-soft)", {
        stroke: "var(--accent)",
        "stroke-width": "1.6",
        class: "plan-model-here",
      }),
    );
  }
  nodes.push(sprite, hit);
  return { node: svgEl("g", { class: `plan-cab model type-${(cab.type || "cabinet").toLowerCase()}` + (isHere ? " here" : "") }, nodes), image, height };
}

// ---------- 3D miniature models for interior items (Shelf, Table, Sofa, Bed, Cabinets) ----------
// Returns { node, top } where `top` is how high the drawing reaches (used to draw things in the right order).
function buildIsoInteriorItem(cam, cab, x0, y0, x1, y1, rot, isHere, shouldAllowClick, maxHeightCap = null, onSpriteReady = null) {
  const t = (cab.type || "").toLowerCase();
  const pos = cab.position || "Floor";
  const baseZ = pos === "Loft" ? 1.44 : pos === "Wall" ? 0.84 : 0;
  const k = heightScale(cab);
  const cap = pos === "Floor" ? maxHeightCap : null;
  // every height is measured up from the item's own base; a stretched item still has to fit under stairs
  const zAt = (z) => {
    const v = baseZ + (z - baseZ) * k;
    return cap !== null && k > 1 ? Math.min(v, Math.max(cap, z)) : v;
  };

  const palette = isHere
    ? {
        top: "var(--accent)",
        south: "var(--accent)",
        east: "var(--iso-wall-ext-dark)",
        trim: "var(--iso-door-knob)",
        cushion: "var(--iso-floor-here)",
      }
    : {
        top: "var(--iso-cab-top)",
        south: "var(--iso-cab-floor)",
        east: "var(--iso-cab-floor-shade)",
        trim: "var(--iso-door-frame)",
        cushion: "var(--iso-wall-in-light)",
      };

  const modelGroup = cab.model?.meta
    ? buildModelGroup(cam, cab, x0, y0, x1, y1, rot, isHere, baseZ, cap, onSpriteReady)
    : null;

  const parts = [];
  let top = modelGroup ? baseZ + modelGroup.height : baseZ;
  const pushBox = (bx0, by0, bz0, bx1, by1, bz1, cols) => {
    const z0 = zAt(bz0);
    const z1 = zAt(bz1);
    top = Math.max(top, z1);
    parts.push({
      box: boxAt(bx0, by0, z0, bx1, by1, z1),
      node: isoBox(cam, bx0, by0, z0, bx1, by1, z1, { rimStroke: true, ...cols }),
    });
  };

  if (modelGroup) {
    // an uploaded 3D model is drawn instead of the boxes
  } else if (t === "shelf") {
    const rawH = pos === "Loft" ? 0.62 : pos === "Wall" ? 0.74 : 1.48;
    const hTot = cap !== null ? Math.min(rawH, cap / k) : rawH;
    const post = Math.min(0.11, (x1 - x0) * 0.14, (y1 - y0) * 0.14);
    const corners = [
      [x0, y0, x0 + post, y0 + post],
      [x1 - post, y0, x1, y0 + post],
      [x0, y1 - post, x0 + post, y1],
      [x1 - post, y1 - post, x1, y1],
    ];
    for (const [px0, py0, px1, py1] of corners) {
      pushBox(px0, py0, baseZ, px1, py1, baseZ + hTot, {
        top: palette.trim, south: palette.trim, east: palette.east,
      });
    }
    const tiers =
      pos === "Loft" || hTot < 1.05
        ? [0.08, hTot - 0.08]
        : [0.14, hTot * 0.52, hTot - 0.08];
    for (const tz of tiers) {
      pushBox(x0, y0, baseZ + tz, x1, y1, baseZ + tz + 0.08, {
        top: palette.top, south: palette.south, east: palette.east,
      });
    }
  } else if ((t === "table" || t === "desk") && pos === "Floor") {
    const leg = Math.min(0.14, (x1 - x0) * 0.16, (y1 - y0) * 0.16);
    const topZ0 = 0.72;
    const topZ1 = 0.84;
    const inset = 0.05;
    const legs = [
      [x0 + inset, y0 + inset, x0 + inset + leg, y0 + inset + leg],
      [x1 - inset - leg, y0 + inset, x1 - inset, y0 + inset + leg],
      [x0 + inset, y1 - inset - leg, x0 + inset + leg, y1 - inset],
      [x1 - inset - leg, y1 - inset - leg, x1 - inset, y1 - inset],
    ];
    for (const [lx0, ly0, lx1, ly1] of legs) {
      pushBox(lx0, ly0, 0, lx1, ly1, topZ0, {
        top: palette.trim, south: palette.trim, east: palette.east,
      });
    }
    pushBox(x0, y0, topZ0, x1, y1, topZ1, {
      top: isHere ? "var(--accent)" : "var(--iso-cab-floor-top)",
      south: palette.south,
      east: palette.east,
    });
  } else if (t === "sofa" && pos === "Floor") {
    const backT = clamp(Math.min(x1 - x0, y1 - y0) * 0.28, 0.22, 0.44);
    const armT = clamp(Math.min(x1 - x0, y1 - y0) * 0.2, 0.16, 0.32);
    const seatTop = isHere ? "var(--accent)" : "var(--iso-cab-loft)";
    const backTop = isHere ? "var(--accent)" : "var(--iso-wall-ext-light)";
    const shade = isHere ? "var(--iso-wall-ext-dark)" : "var(--iso-door-panel)";

    // Seat base
    pushBox(x0, y0, 0.06, x1, y1, 0.42, { top: seatTop, south: palette.south, east: shade });

    // Backrest + armrests oriented by rot (0: faces S -> back on N; 90: faces W -> back on E; 180: back on S; 270: back on W)
    if (rot === 0) {
      pushBox(x0, y0, 0.42, x1, y0 + backT, 0.96, { top: backTop, south: backTop, east: shade });
      pushBox(x0, y0 + backT, 0.42, x0 + armT, y1, 0.68, { top: seatTop, south: palette.south, east: shade });
      pushBox(x1 - armT, y0 + backT, 0.42, x1, y1, 0.68, { top: seatTop, south: palette.south, east: shade });
    } else if (rot === 180) {
      pushBox(x0, y1 - backT, 0.42, x1, y1, 0.96, { top: backTop, south: backTop, east: shade });
      pushBox(x0, y0, 0.42, x0 + armT, y1 - backT, 0.68, { top: seatTop, south: palette.south, east: shade });
      pushBox(x1 - armT, y0, 0.42, x1, y1 - backT, 0.68, { top: seatTop, south: palette.south, east: shade });
    } else if (rot === 90) {
      pushBox(x1 - backT, y0, 0.42, x1, y1, 0.96, { top: backTop, south: backTop, east: shade });
      pushBox(x0, y0, 0.42, x1 - backT, y0 + armT, 0.68, { top: seatTop, south: palette.south, east: shade });
      pushBox(x0, y1 - armT, 0.42, x1 - backT, y1, 0.68, { top: seatTop, south: palette.south, east: shade });
    } else {
      pushBox(x0, y0, 0.42, x0 + backT, y1, 0.96, { top: backTop, south: backTop, east: shade });
      pushBox(x0 + backT, y0, 0.42, x1, y0 + armT, 0.68, { top: seatTop, south: palette.south, east: shade });
      pushBox(x0 + backT, y1 - armT, 0.42, x1, y1, 0.68, { top: seatTop, south: palette.south, east: shade });
    }
  } else if (t === "bed" && pos === "Floor") {
    const headT = clamp(Math.min(x1 - x0, y1 - y0) * 0.16, 0.16, 0.28);
    const mattressTop = isHere ? "var(--accent)" : "var(--iso-wall-top)";
    const blanketTop = isHere ? "var(--accent)" : "var(--iso-cab-loft)";
    // Bed frame + mattress
    pushBox(x0, y0, 0, x1, y1, 0.28, { top: palette.trim, south: palette.trim, east: palette.east });
    pushBox(x0 + 0.06, y0 + 0.06, 0.28, x1 - 0.06, y1 - 0.06, 0.50, {
      top: mattressTop, south: palette.cushion, east: palette.south,
    });
    // Headboard & pillow along back edge per rot
    if (rot === 0) {
      pushBox(x0, y0, 0.28, x1, y0 + headT, 1.04, { top: palette.trim, south: palette.trim, east: palette.east });
      pushBox(x0 + 0.18, y0 + headT + 0.05, 0.50, x1 - 0.18, y0 + headT + 0.48, 0.62, { top: palette.top, south: palette.cushion, east: palette.south });
      pushBox(x0 + 0.05, y0 + (y1 - y0) * 0.45, 0.50, x1 - 0.05, y1 - 0.05, 0.55, { top: blanketTop, south: blanketTop, east: palette.east });
    } else if (rot === 180) {
      pushBox(x0, y1 - headT, 0.28, x1, y1, 1.04, { top: palette.trim, south: palette.trim, east: palette.east });
      pushBox(x0 + 0.18, y1 - headT - 0.48, 0.50, x1 - 0.18, y1 - headT - 0.05, 0.62, { top: palette.top, south: palette.cushion, east: palette.south });
      pushBox(x0 + 0.05, y0 + 0.05, 0.50, x1 - 0.05, y1 - (y1 - y0) * 0.45, 0.55, { top: blanketTop, south: blanketTop, east: palette.east });
    } else if (rot === 90) {
      pushBox(x1 - headT, y0, 0.28, x1, y1, 1.04, { top: palette.trim, south: palette.trim, east: palette.east });
      pushBox(x1 - headT - 0.48, y0 + 0.18, 0.50, x1 - headT - 0.05, y1 - 0.18, 0.62, { top: palette.top, south: palette.cushion, east: palette.south });
    } else {
      pushBox(x0, y0, 0.28, x0 + headT, y1, 1.04, { top: palette.trim, south: palette.trim, east: palette.east });
      pushBox(x0 + headT + 0.05, y0 + 0.18, 0.50, x0 + headT + 0.48, y1 - 0.18, 0.62, { top: palette.top, south: palette.cushion, east: palette.south });
    }
  } else {
    // Wardrobe, Cupboard, Cabinet, Drawer, Box, Wall unit, or Loft unit
    const rawZ1 =
      pos === "Loft"
        ? 2.06
        : pos === "Wall"
          ? 1.52
          : (BOX_HEIGHTS[t] ?? 1.32);
    const z1 = cap !== null ? Math.min(rawZ1, cap / k) : rawZ1;
    const topCol = isHere
      ? "var(--accent)"
      : pos === "Floor"
        ? "var(--iso-cab-floor-top)"
        : "var(--iso-cab-top)";
    const southCol = isHere
      ? "var(--accent)"
      : pos === "Loft"
        ? "var(--iso-cab-loft)"
        : pos === "Wall"
          ? "var(--iso-cab-wall)"
          : "var(--iso-cab-floor)";
    const eastCol = isHere ? "var(--iso-wall-ext-dark)" : pos === "Floor" ? "var(--iso-cab-floor-shade)" : "var(--iso-cab-shade)";
    pushBox(x0, y0, baseZ, x1, y1, z1, { top: topCol, south: southCol, east: eastCol });
  }

  const group =
    modelGroup?.node ||
    sortedSubGroup(cam, parts, {
      class: `plan-cab ${pos.toLowerCase()} type-${t || "cabinet"}` + (isHere ? " here" : ""),
    });

  const link = svgEl(
    "a",
    {
      href: `location.html?id=${cab.id}`,
      "data-cab": String(cab.id),
      class: "plan-cab-link",
      "aria-label": `${cab.name} (${cab.code})${cab.type ? ` — ${cab.type}` : ""}${isHere ? " — You are here" : ""}`,
    },
    svgEl("title", {}, `${cab.name} (${cab.code})`),
    group,
  );
  link.addEventListener("click", (ev) => {
    if (!shouldAllowClick()) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  });
  if (modelGroup) {
    // If the picture cannot be loaded, quietly go back to the plain box shape.
    modelGroup.image.onerror = () => { // a property, so redraws replace it rather than pile up
      link.replaceWith(buildIsoInteriorItem(cam, { ...cab, model: null }, x0, y0, x1, y1, rot, isHere, shouldAllowClick, maxHeightCap).node);
    };
  }
  return { node: link, top };
}

// Push 3D staircase geometry into items3d (supporting rot 0°/90°/180°/270° and hollow open-underneath upward treads).
function pushIsoStaircase(items3d, cam, st, insets, ariaLabel, onActivate, defsLayer) {
  const rot = st.rot || 0;
  const { w: sw, h: sh } = stairDims(rot);
  const x0 = st.x + insets.west;
  const x1 = st.x + sw - insets.east;
  const y0 = st.y + insets.north;
  const y1 = st.y + sh - insets.south;
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  const steps = 6;

  // Map normalized step slice [u0, u1] in [0..1] (where u=0 is entry/bottom and u=1 is destination/far end) to world [sx0, sy0, sx1, sy1]
  const sliceBox = (u0, u1, sidePad = 0.04) => {
    if (rot === 0) {
      // Entry at South (y1), climbs North (y0)
      return [x0 + sidePad, y1 - u1 * (y1 - y0), x1 - sidePad, y1 - u0 * (y1 - y0)];
    }
    if (rot === 180) {
      // Entry at North (y0), climbs South (y1)
      return [x0 + sidePad, y0 + u0 * (y1 - y0), x1 - sidePad, y0 + u1 * (y1 - y0)];
    }
    if (rot === 90) {
      // Entry at West (x0), climbs East (x1)
      return [x0 + u0 * (x1 - x0), y0 + sidePad, x0 + u1 * (x1 - x0), y1 - sidePad];
    }
    // rot === 270: Entry at East (x1), climbs West (x0)
    return [x1 - u1 * (x1 - x0), y0 + sidePad, x1 - u0 * (x1 - x0), y1 - sidePad];
  };

  // Map normalized (u along climb 0..1, v across width -0.5..0.5) to world [gx, gy]
  const stairPt = (u, v = 0) => {
    if (rot === 0) return [mx + v * (x1 - x0), y1 - u * (y1 - y0)];
    if (rot === 180) return [mx - v * (x1 - x0), y0 + u * (y1 - y0)];
    if (rot === 90) return [x0 + u * (x1 - x0), my + v * (y1 - y0)];
    return [x1 - u * (x1 - x0), my - v * (y1 - y0)];
  };

  if (st.direction === "down") {
    const clipId = `iso-stair-clip-${++clipSeq}`;
    defsLayer.append(
      svgEl(
        "clipPath",
        { id: clipId },
        poly([cam.iso(x0, y0, 0), cam.iso(x1, y0, 0), cam.iso(x1, y1, 0), cam.iso(x0, y1, 0)], "#000"),
      ),
    );

    const wellWalls = [
      poly([cam.iso(x0, y0, 0), cam.iso(x1, y0, 0), cam.iso(x1, y0, -1.55), cam.iso(x0, y0, -1.55)], "var(--iso-wall-ext-dark)"),
      poly([cam.iso(x0, y1, 0), cam.iso(x1, y1, 0), cam.iso(x1, y1, -1.55), cam.iso(x0, y1, -1.55)], "var(--iso-wall-ext-dark)"),
      poly([cam.iso(x0, y0, 0), cam.iso(x0, y1, 0), cam.iso(x0, y1, -1.55), cam.iso(x0, y0, -1.55)], "var(--iso-wall-ext-light)"),
      poly([cam.iso(x1, y0, 0), cam.iso(x1, y1, 0), cam.iso(x1, y1, -1.55), cam.iso(x1, y0, -1.55)], "var(--iso-wall-ext-light)"),
    ];
    const stepParts = [];
    for (let i = 0; i < steps; i++) {
      const [bx0, by0, bx1, by1] = sliceBox(i / steps, (i + 1) / steps, 0.05);
      const zTop = -0.14 - i * 0.22;
      const zBot = zTop - 0.26;
      stepParts.push({
        depth: cam.depth((bx0 + bx1) / 2, (by0 + by1) / 2, zTop),
        node: isoBox(cam, bx0, by0, zBot, bx1, by1, zTop, {
          top: "var(--iso-cab-floor-top)",
          south: "var(--iso-door-shade)",
          east: "var(--iso-door-panel)",
          rimStroke: true,
        }),
      });
    }
    stepParts.sort((a, b) => a.depth - b.depth);

    const a0 = cam.iso(...stairPt(0.14, 0), -0.12);
    const a1 = cam.iso(...stairPt(0.62, 0), -0.78);
    const ahL = cam.iso(...stairPt(0.46, -0.16), -0.62);
    const ahR = cam.iso(...stairPt(0.46, 0.16), -0.62);
    const arrowNodes = [
      svgEl("line", { x1: a0[0], y1: a0[1], x2: a1[0], y2: a1[1], stroke: "var(--iso-door-knob)", "stroke-width": "1.9", "stroke-linecap": "round" }),
      svgEl("polyline", { points: pts([ahL, a1, ahR]), fill: "none", stroke: "var(--iso-door-knob)", "stroke-width": "1.9", "stroke-linecap": "round", "stroke-linejoin": "round" }),
    ];

    const clippedWell = svgEl("g", { "clip-path": `url(#${clipId})` }, ...wellWalls, ...stepParts.map((p) => p.node), ...arrowNodes);
    const rimBorder = poly(
      [cam.iso(x0, y0, 0.02), cam.iso(x1, y0, 0.02), cam.iso(x1, y1, 0.02), cam.iso(x0, y1, 0.02)],
      "none",
      { stroke: "var(--iso-door-frame)", "stroke-width": "1.5" },
    );

    // 3-sided safety guardrail around the sunken stairwell (open at u=0 entry)
    const railH = 0.72;
    const railCol = "var(--iso-door-frame)";
    const railCorners = [stairPt(0.06, -0.48), stairPt(0.98, -0.48), stairPt(0.98, 0.48), stairPt(0.06, 0.48)];
    const posts = railCorners.map(([px, py]) =>
      svgEl("line", {
        x1: cam.iso(px, py, 0.02)[0], y1: cam.iso(px, py, 0.02)[1],
        x2: cam.iso(px, py, railH)[0], y2: cam.iso(px, py, railH)[1],
        stroke: railCol, "stroke-width": "1.7", "stroke-linecap": "round",
      }),
    );
    const topRail = svgEl("polyline", {
      points: pts(railCorners.map(([px, py]) => cam.iso(px, py, railH))),
      fill: "none",
      stroke: railCol,
      "stroke-width": "2.0",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    });

    items3d.push({
      box: boxAt(x0, y0, -1.55, x1, y1, railH),
      node: svgEl(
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
      ),
    });
    return;
  }

  // Upward stairs: open-underneath angled treads so shelves/cabinets can sit neatly in the free space under the upper steps!
  // Entry landing pad only covers the low entry half (u = 0..0.5), leaving the floor under u = 0.5..1.0 open!
  const [padX0, padY0, padX1, padY1] = sliceBox(0, 0.5, 0);
  items3d.push({
    box: boxAt(padX0, padY0, 0, padX1, padY1, 0.01),
    node: svgEl(
      "g",
      { class: "plan-stairs plan-stairs-up", onclick: onActivate },
      poly(
        [cam.iso(padX0, padY0, 0.01), cam.iso(padX1, padY0, 0.01), cam.iso(padX1, padY1, 0.01), cam.iso(padX0, padY1, 0.01)],
        "var(--iso-floor-sel)",
        { stroke: "var(--iso-door-frame)", "stroke-width": "0.65" },
      ),
    ),
  });

  // Push each step individually into items3d so high treads (z = 1.0..1.98) depth-sort cleanly ABOVE any under-stairs shelf!
  for (let i = 0; i < steps; i++) {
    const u0 = i / steps;
    const u1 = (i + 1) / steps;
    const [bx0, by0, bx1, by1] = sliceBox(u0, u1, 0.04);
    const zTop = ((i + 1) / steps) * 1.98;
    const zBot = i === 0 ? 0 : Math.max(0, zTop - 0.36);
    items3d.push({
      box: boxAt(bx0, by0, zBot, bx1, by1, zTop),
      node: svgEl(
        "g",
        {
          class: "plan-stairs plan-stairs-up",
          role: i === steps - 1 ? "button" : null,
          "aria-label": i === steps - 1 ? ariaLabel : null,
          onclick: onActivate,
        },
        isoBox(cam, bx0, by0, zBot, bx1, by1, zTop, {
          top: "var(--iso-cab-top)",
          south: "var(--iso-door)",
          east: "var(--iso-door-shade)",
          rimStroke: true,
        }),
      ),
    });
  }

  // Sloped handrail + climb arrow on top of the treads
  const [rx0, ry0] = stairPt(0.06, 0.46);
  const [rx1, ry1] = stairPt(0.95, 0.46);
  const botPost = [cam.iso(rx0, ry0, 0.28), cam.iso(rx0, ry0, 0.96)];
  const topPost = [cam.iso(rx1, ry1, 1.95), cam.iso(rx1, ry1, 2.48)];
  const railCol = "var(--iso-door-frame)";
  const a0 = cam.iso(...stairPt(0.14, 0), 0.44);
  const a1 = cam.iso(...stairPt(0.86, 0), 1.92);
  const ahL = cam.iso(...stairPt(0.70, -0.15), 1.62);
  const ahR = cam.iso(...stairPt(0.70, 0.15), 1.62);

  // the handrail runs above every tread, so it is painted over them
  items3d.push({
    box: boxAt(x0, y0, 1.99, x1, y1, 2.48),
    node: svgEl(
      "g",
      { class: "plan-stairs plan-stairs-up", onclick: onActivate },
      svgEl("line", { x1: botPost[0][0], y1: botPost[0][1], x2: botPost[1][0], y2: botPost[1][1], stroke: railCol, "stroke-width": "1.8", "stroke-linecap": "round" }),
      svgEl("line", { x1: topPost[0][0], y1: topPost[0][1], x2: topPost[1][0], y2: topPost[1][1], stroke: railCol, "stroke-width": "1.8", "stroke-linecap": "round" }),
      svgEl("line", { x1: botPost[1][0], y1: botPost[1][1], x2: topPost[1][0], y2: topPost[1][1], stroke: railCol, "stroke-width": "2.2", "stroke-linecap": "round" }),
      svgEl("line", { x1: a0[0], y1: a0[1], x2: a1[0], y2: a1[1], stroke: railCol, "stroke-width": "2.0", "stroke-linecap": "round" }),
      svgEl("polyline", { points: pts([ahL, a1, ahR]), fill: "none", stroke: railCol, "stroke-width": "2.0", "stroke-linecap": "round", "stroke-linejoin": "round" }),
    ),
  });
}

// The height somebody chose for a piece of furniture, as a factor (1 = normal).
export const heightScale = (cab) =>
  clamp(Number(cab?.plan_height) || 100, MIN_ITEM_HEIGHT, MAX_ITEM_HEIGHT) / 100;

// Exact top-surface Z height of a 3D interior container/furniture model so map pins sit right on top.
export function interiorItemTopZ(cab, isUnderStairs = false, slot = null) {
  if (!cab) return 1.32;
  const t = (cab.type || "").toLowerCase();
  const pos = cab.position || "Floor";
  const base = pos === "Loft" ? 1.44 : pos === "Wall" ? 0.84 : 0;
  const k = heightScale(cab);
  const cap = isUnderStairs && pos === "Floor" ? 0.92 : null;
  if (cab.model?.meta && slot) {
    const meta = { ...cab.model.meta, bh: cab.model.meta.bh * k };
    return base + fitModel(meta, slot.w, slot.h, slot.rot || 0, cap).height;
  }
  const scaled = (top) => base + (top - base) * k;
  if (pos === "Loft") return scaled(2.06);
  if (pos === "Wall") return scaled(t === "shelf" ? 1.58 : 1.52);
  const fixed = t === "table" || t === "desk" ? 0.84 : t === "sofa" ? 0.92 : t === "bed" ? 0.62 : null;
  if (fixed !== null) {
    const v = scaled(fixed);
    return cap !== null && k > 1 ? Math.min(v, Math.max(cap, fixed)) : v;
  }
  const v = scaled(t === "shelf" ? 1.48 : (BOX_HEIGHTS[t] ?? 1.32));
  return cap !== null ? Math.min(v, cap) : v;
}

// Compute the exact 3D world anchor { gx, gy, baseZ, tipZ, onContainer } for a pinned item or place on this floor.
export function computePinAnchor(focus, here, plan, childrenOf, stairsList = []) {
  if (!focus?.roomId || !plan.has(focus.roomId)) return null;
  if (!here.some((r) => r.id === focus.roomId)) return null;
  const e = plan.get(focus.roomId);
  const others = here.filter((r) => r.id !== focus.roomId).map((r) => plan.get(r.id));

  if (focus.cabinetId) {
    const cabs = childrenOf(focus.roomId);
    const cab = cabs.find((c) => c.id === focus.cabinetId);
    const interiorSlots = computeRoomInteriorLayout(e, cabs, stairsList, { others });
    const slot = interiorSlots.get(focus.cabinetId);
    if (cab && slot) {
      const worldRect = { x: e.x + slot.x, y: e.y + slot.y, w: slot.w, h: slot.h };
      const isUnderStairs =
        (cab.position || "Floor") === "Floor" &&
        stairsList.some((st) => st.direction !== "down" && overlaps(worldRect, stairRect(st)));
      const gx = e.x + slot.x + slot.w / 2;
      const gy = e.y + slot.y + slot.h / 2;
      const baseZ = interiorItemTopZ(cab, isUnderStairs, { w: slot.w - 0.24, h: slot.h - 0.24, rot: slot.rot });
      const tipZ = Math.max(baseZ + 0.42, WALL_CUT_H + 0.65);
      return { gx, gy, baseZ, tipZ, onContainer: true };
    }
  }

  const open = largestRect(e.w, e.h, floorTest(e, others));
  return {
    gx: e.x + open.x + open.w / 2,
    gy: e.y + open.y + open.h / 2,
    baseZ: 0.06,
    tipZ: 0.96,
    onContainer: false,
  };
}

function isoRingPoints(cam, gx, gy, gz, radius, segments = 16) {
  const ring = [];
  for (let i = 0; i < segments; i++) {
    const ang = (i / segments) * Math.PI * 2;
    ring.push(cam.iso(gx + Math.cos(ang) * radius, gy + Math.sin(ang) * radius, gz));
  }
  return pts(ring);
}

// Build highlighted 3D map pin (pulsing target ring + vertical stem + bobbing teardrop pin) rendered above walls.
function buildIsoMapPin(cam, anchor, pinInfo, shouldAllowClick) {
  const { gx, gy, baseZ, tipZ } = anchor;
  const [bx, by] = cam.iso(gx, gy, baseZ);
  const [tx, ty] = cam.iso(gx, gy, tipZ);

  const pulseRing = svgEl("polygon", {
    points: isoRingPoints(cam, gx, gy, baseZ, anchor.onContainer ? 0.68 : 0.92),
    class: "iso-pin-pulse",
  });
  const targetRing = svgEl("polygon", {
    points: isoRingPoints(cam, gx, gy, baseZ, anchor.onContainer ? 0.36 : 0.48),
    class: "iso-pin-ring",
  });
  const baseDot = svgEl("circle", {
    cx: bx.toFixed(1),
    cy: by.toFixed(1),
    r: "2.4",
    class: "iso-pin-dot",
  });

  const stemHalo = svgEl("line", {
    x1: bx.toFixed(1),
    y1: by.toFixed(1),
    x2: tx.toFixed(1),
    y2: ty.toFixed(1),
    class: "iso-pin-stem-halo",
  });
  const stem = svgEl("line", {
    x1: bx.toFixed(1),
    y1: by.toFixed(1),
    x2: tx.toFixed(1),
    y2: ty.toFixed(1),
    class: "iso-pin-stem",
  });

  const head = svgEl(
    "g",
    { transform: `translate(${tx.toFixed(1)},${ty.toFixed(1)})` },
    svgEl(
      "g",
      { class: "iso-map-pin-bob" },
      svgEl("path", {
        d: "M 0 0 C -3.6 -5.6 -9.8 -10.8 -9.8 -17 A 9.8 9.8 0 1 1 9.8 -17 C 9.8 -10.8 3.6 -5.6 0 0 Z",
        class: "iso-map-pin-body",
      }),
      svgEl("circle", { cx: "0", cy: "-17", r: "3.9", class: "iso-map-pin-core" }),
    ),
  );

  const labelText = pinInfo?.subLabel ? `${pinInfo.label} — ${pinInfo.subLabel}` : pinInfo?.label || "Pinned here";
  const content = [svgEl("title", {}, labelText), pulseRing, targetRing, stemHalo, stem, baseDot, head];

  if (pinInfo?.href) {
    const link = svgEl(
      "a",
      {
        href: pinInfo.href,
        class: "iso-map-pin",
        "aria-label": `Pinned on map: ${labelText}`,
      },
      content,
    );
    link.addEventListener("click", (ev) => {
      if (!shouldAllowClick()) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    });
    return { node: link, tx, ty };
  }

  return {
    node: svgEl("g", { class: "iso-map-pin", role: "img", "aria-label": `Pinned on map: ${labelText}` }, content),
    tx,
    ty,
  };
}

export function homeMinimap({
  locations = [],
  floors: floorsIn = [],
  activeLocationId = null,
  pin = undefined,
  allowArrange = false,
  title = "Map of your home",
} = {}) {
  const rooms = locations.filter((l) => l.kind === "room");
  if (!rooms.length) return null;

  const byId = new Map(locations.map((l) => [l.id, l]));
  const resolvePinState = (locId, pinOpt) => {
    const foc = resolveFocus(byId, locId);
    let resolvedPin = null;
    if (pinOpt && typeof pinOpt === "object" && pinOpt.label) {
      resolvedPin = pinOpt;
    } else if (pinOpt !== false && foc.targetLoc) {
      resolvedPin = {
        label: foc.targetLoc.name,
        subLabel: foc.targetLoc.code,
        href: null,
      };
    }
    return { foc, resolvedPin };
  };

  let { foc: focus, resolvedPin: activePin } = resolvePinState(activeLocationId, pin);
  const floors = !floorsIn.length
    ? [{ id: null, name: "Ground floor", level: 0, stairs_x: null, stairs_y: null, stairs: [] }]
    : [...floorsIn].sort((a, b) => a.level - b.level || a.id - b.id);
  const defaultFloorId = (floors.find((f) => f.level === 0) ?? floors[0]).id;
  const childrenOf = (parentId) => locations.filter((l) => l.parent_id === parentId);

  const plan = computeLayout(rooms, defaultFloorId);
  const stairs = new Map(floors.map((f) => [f.id, normalizeFloorStairs(f)]));

  const roomsOnFloor = (fid) => rooms.filter((r) => plan.has(r.id) && plan.get(r.id).floor_id === fid);
  const hasContentOnFloor = (fid) => roomsOnFloor(fid).length > 0 || (stairs.get(fid) || []).length > 0;
  const pinnedFloorId = () => (focus.roomId && plan.has(focus.roomId) ? plan.get(focus.roomId).floor_id : null);
  const initialFloorId =
    pinnedFloorId() !== null
      ? pinnedFloorId()
      : roomsOnFloor(defaultFloorId).length
        ? defaultFloorId
        : (floors.find((f) => hasContentOnFloor(f.id)) ?? floors[0]).id;
  let currentFloorId = initialFloorId;
  let stairStatusText = null;
  let maxZoom = sanitizeMaxZoom(getCachedAppSettings().map_max_zoom);
  let zoomScale = MIN_ZOOM;
  let isPinching = false;
  let yawDeg = savedYaw();
  let suppressClickUntil = 0;

  // Live DOM refs so pinch / wheel / button zoom updates styles & scroll in place without rebuilding viewportEl
  let activeViewportEl = null;
  let activePlanEl = null;
  let zoomOutBtn = null;
  let zoomInBtn = null;
  let zoomResetBtn = null;
  let resetAngleBtn = null;
  let rotateHintEl = null;
  let angleReadoutEl = null;
  let activeRedraw = null; // draws the current floor again in place (set by buildIsoPlan)
  const redrawScene = () => activeRedraw?.();

  const shouldAllowClick = () => !isPinching && Date.now() >= suppressClickUntil;

  const root = h("section", { class: "card minimap no-print", "aria-label": title });

  function syncRotateBarDom() {
    if (angleReadoutEl) angleReadoutEl.textContent = `${Math.round(yawDeg)}°`;
    if (resetAngleBtn) resetAngleBtn.hidden = yawDeg === DEFAULT_YAW_DEG;
    if (rotateHintEl) rotateHintEl.hidden = zoomScale > MIN_ZOOM + 0.001; // when zoomed, dragging moves the map
  }

  function syncZoomToolbarDom() {
    syncRotateBarDom();
    const isZoomed = zoomScale > MIN_ZOOM + 0.001;
    if (zoomOutBtn) zoomOutBtn.disabled = !isZoomed;
    if (zoomInBtn) zoomInBtn.disabled = zoomScale >= maxZoom - 0.001;
    if (zoomResetBtn) {
      zoomResetBtn.hidden = !isZoomed;
      zoomResetBtn.textContent = `${Math.round(zoomScale * 100)}%`;
      zoomResetBtn.setAttribute("aria-label", `Zoomed to ${Math.round(zoomScale * 100)}%. Tap to fit map at 100%`);
    }
  }

  function applyZoomInPlace(targetScale, focalPoint = null) {
    const prevScale = zoomScale;
    const nextScale = clampZoom(targetScale, maxZoom);
    zoomScale = nextScale;
    const isZoomed = nextScale > MIN_ZOOM + 0.001;

    if (activePlanEl && activeViewportEl) {
      const fx = focalPoint ? focalPoint.x : activeViewportEl.clientWidth / 2;
      const fy = focalPoint ? focalPoint.y : activeViewportEl.clientHeight / 2;
      const prevScrollLeft = activeViewportEl.scrollLeft;
      const prevScrollTop = activeViewportEl.scrollTop;

      activePlanEl.style.width = isZoomed ? `${(nextScale * 100).toFixed(2)}%` : "100%";
      activePlanEl.classList.toggle("zoomed", isZoomed);
      activeViewportEl.classList.toggle("is-zoomed", isZoomed);

      if (isZoomed && Math.abs(nextScale - prevScale) > 0.0005) {
        const nextScroll = computeZoomScroll({
          prevScale,
          nextScale,
          scrollLeft: prevScrollLeft,
          scrollTop: prevScrollTop,
          focalX: fx,
          focalY: fy,
        });
        activeViewportEl.scrollLeft = nextScroll.scrollLeft;
        activeViewportEl.scrollTop = nextScroll.scrollTop;
      } else if (!isZoomed) {
        activeViewportEl.scrollLeft = 0;
        activeViewportEl.scrollTop = 0;
      }
    }
    syncZoomToolbarDom();
  }

  // Sync household max_map_zoom from backend /api/settings seamlessly
  loadAppSettings().then((cfg) => {
    const serverMax = sanitizeMaxZoom(cfg?.map_max_zoom);
    if (serverMax !== maxZoom) {
      maxZoom = serverMax;
      zoomScale = clampZoom(zoomScale, maxZoom);
      paint();
    }
  });

  function activateStair(st, fromFloor) {
    if (!shouldAllowClick()) return;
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

  // Populate svgEl and stair badge overlay inside planEl for the current yawDeg without rebuilding planEl/viewportEl.
  function populateIsoScene(planEl, svg, stairLayer, here, stairsList, floorObj) {
    const { cellAt, stairGapH, stairGapV } = computeStairWallGaps(here, plan, stairsList);

    const allRects = [
      ...here.map((r) => plan.get(r.id)),
      ...stairsList.map((st) => stairRect(st)),
    ];
    const gxMin = Math.min(...allRects.map((r) => r.x));
    const gxMax = Math.max(...allRects.map((r) => r.x + r.w));
    const gyMin = Math.min(...allRects.map((r) => r.y));
    const gyMax = Math.max(...allRects.map((r) => r.y + r.h));
    const cx = (gxMin + gxMax) / 2;
    const cy = (gyMin + gyMax) / 2;

    const cam = createCamera(cx, cy, yawDeg);
    const pinAnchor = activePin ? computePinAnchor(focus, here, plan, childrenOf, stairsList) : null;

    // Tight framing around actual placed rooms, stairs & any elevated map pin at the current rotation angle
    const samplePts = [];
    for (const r of here) {
      const e = plan.get(r.id);
      for (const gx of [e.x - 0.35, e.x + e.w + 0.45]) {
        for (const gy of [e.y - 0.35, e.y + e.h + 0.45]) {
          samplePts.push(cam.iso(gx, gy, 0), cam.iso(gx, gy, WALL_H + 0.2));
        }
      }
    }
    // furniture made taller than the walls must not be cut off at the edge of the drawing
    for (const room of here) {
      const e = plan.get(room.id);
      const cabs = childrenOf(room.id);
      const slots = computeRoomInteriorLayout(e, cabs, stairsList, {
        others: here.filter((r) => r.id !== room.id).map((r) => plan.get(r.id)),
      });
      for (const cab of cabs) {
        const slot = slots.get(cab.id);
        const top = slot ? interiorItemTopZ(cab, false, slot) : 0;
        if (top <= WALL_H) continue;
        for (const gx of [e.x + slot.x, e.x + slot.x + slot.w]) {
          for (const gy of [e.y + slot.y, e.y + slot.y + slot.h]) samplePts.push(cam.iso(gx, gy, top));
        }
      }
    }
    for (const st of stairsList) {
      const { w: sw, h: sh } = stairDims(st.rot || 0);
      const zBot = st.direction === "down" ? -1.45 : 0;
      for (const gx of [st.x - 0.25, st.x + sw + 0.25]) {
        for (const gy of [st.y - 0.25, st.y + sh + 0.25]) {
          samplePts.push(cam.iso(gx, gy, zBot), cam.iso(gx, gy, WALL_H + 0.3));
        }
      }
    }
    if (pinAnchor) {
      samplePts.push(cam.iso(pinAnchor.gx, pinAnchor.gy, pinAnchor.tipZ + 3.1)); // pin and its name label
    }
    const minX = Math.min(...samplePts.map((p) => p[0])) - 6;
    const maxX = Math.max(...samplePts.map((p) => p[0])) + 6;
    const minY = Math.min(...samplePts.map((p) => p[1])) - 5;
    const maxY = Math.max(...samplePts.map((p) => p[1])) + 6;
    const vbW = Math.max(40, maxX - minX);
    const vbH = Math.max(30, maxY - minY);

    svg.setAttribute("viewBox", `${minX.toFixed(1)} ${minY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}`);
    planEl.style.aspectRatio = `${vbW.toFixed(1)} / ${vbH.toFixed(1)}`;

    const defsLayer = svgEl("defs");
    const groundLayer = svgEl("g", { class: "iso-ground", "aria-hidden": "true" });
    for (let gx = gxMin - 1; gx <= gxMax + 1; gx += 2) {
      const [x1, y1] = cam.iso(gx, gyMin - 1.1, 0);
      const [x2, y2] = cam.iso(gx, gyMax + 1.1, 0);
      groundLayer.append(svgEl("line", { x1, y1, x2, y2, stroke: "var(--iso-grid)", "stroke-width": "0.65" }));
    }
    for (let gy = gyMin - 1; gy <= gyMax + 1; gy += 2) {
      const [x1, y1] = cam.iso(gxMin - 1.1, gy, 0);
      const [x2, y2] = cam.iso(gxMax + 1.1, gy, 0);
      groundLayer.append(svgEl("line", { x1, y1, x2, y2, stroke: "var(--iso-grid)", "stroke-width": "0.65" }));
    }
    const shDx = cam.cosA * 0.35 + cam.sinA * 0.1;
    const shDy = cam.cosA * 0.42 - cam.sinA * 0.1;
    const othersOf = (room) => here.filter((r) => r.id !== room.id).map((r) => plan.get(r.id));
    const floorTests = new Map(here.map((room) => [room.id, floorTest(plan.get(room.id), othersOf(room))]));
    // one path for a room's outline; a room inside it (or a courtyard) is a hole
    const outlinePath = (e, loops, dx, dy, z) =>
      loops
        .map((loop) => `M${loop.map(([x, y]) => cam.iso(e.x + x + dx, e.y + y + dy, z).join(",")).join("L")}Z`)
        .join("");

    for (const room of here) {
      const e = plan.get(room.id);
      groundLayer.append(
        svgEl("path", {
          d: outlinePath(e, outlineLoops(e.w, e.h, floorTests.get(room.id)), shDx, shDy, 0),
          fill: "var(--iso-shadow)",
          "fill-rule": "evenodd",
          stroke: "none",
        }),
      );
    }

    // Room floors sorted back-to-front + compact ground-painted room labels
    const floorLayer = svgEl("g", { class: "iso-floors" });
    const sortedRooms = [...here].sort((ra, rb) => {
      const ea = plan.get(ra.id);
      const eb = plan.get(rb.id);
      return (
        area(eb) - area(ea) ||
        cam.depth(ea.x + ea.w / 2, ea.y + ea.h / 2) - cam.depth(eb.x + eb.w / 2, eb.y + eb.h / 2)
      );
    });

    for (const room of sortedRooms) {
      const e = plan.get(room.id);
      const onFloor = floorTests.get(room.id);
      const loops = outlineLoops(e.w, e.h, onFloor);
      const open = largestRect(e.w, e.h, onFloor);
      const isHere = focus.roomId === room.id;
      const fillVar = isHere ? "var(--iso-floor-here)" : "var(--iso-floor)";
      const rg = svgEl("a", {
        href: `location.html?id=${room.id}`,
        "data-room": String(room.id),
        class: "plan-room plan-room-ground iso-room-floor" + (isHere ? " here" : ""),
        "aria-label": `${room.name} (${room.code})${isHere ? " — You are here" : ""}`,
        "aria-current": isHere ? "location" : null,
      });
      rg.addEventListener("click", (ev) => {
        if (!shouldAllowClick()) {
          ev.preventDefault();
          ev.stopPropagation();
        }
      });

      rg.append(
        svgEl("path", {
          d: outlinePath(e, loops, 0, 0, 0),
          fill: fillVar,
          "fill-rule": "evenodd",
          stroke: fillVar,
          "stroke-width": "0.45",
          "stroke-linejoin": "round",
        }),
      );
      // floor boards: one line per grid column, broken where the floor is
      for (let gx = 1; gx < e.w; gx++) {
        for (let gy = 0; gy < e.h; gy++) {
          if (!onFloor(gx - 1, gy) || !onFloor(gx, gy)) continue;
          let end = gy + 1;
          while (end < e.h && onFloor(gx - 1, end) && onFloor(gx, end)) end += 1;
          const [x1, y1] = cam.iso(e.x + gx, e.y + gy + 0.08, 0);
          const [x2, y2] = cam.iso(e.x + gx, e.y + end - 0.08, 0);
          rg.append(svgEl("line", { x1, y1, x2, y2, stroke: "var(--iso-plank)", "stroke-width": "0.6" }));
          gy = end;
        }
      }
      if (isHere) {
        rg.append(
          svgEl("path", {
            d: outlinePath(e, loops.map((loop) => insetLoop(loop, 0.24)), 0, 0, 0),
            fill: "none",
            stroke: "var(--accent)",
            "stroke-width": "1.6",
            "stroke-linejoin": "round",
          }),
        );
      }

      // the name sits on the largest open part of the room
      const lbx = e.x + open.x;
      const lby = e.y + open.y;
      const roomClipId = `iso-room-clip-${++clipSeq}`;
      const cPad = 0.14;
      defsLayer.append(
        svgEl(
          "clipPath",
          { id: roomClipId },
          poly(
            [
              cam.iso(lbx + cPad, lby + cPad, 0),
              cam.iso(lbx + open.w - cPad, lby + cPad, 0),
              cam.iso(lbx + open.w - cPad, lby + open.h - cPad, 0),
              cam.iso(lbx + cPad, lby + open.h - cPad, 0),
            ],
            "#000",
          ),
        ),
      );

      const [lx, ly] = cam.iso(lbx + open.w * 0.5, lby + open.h * 0.5, 0.02);
      const minDim = Math.min(open.w, open.h);
      const maxTextW = (open.w + open.h) * ISO_X * 0.45;
      const baseSz = clamp(minDim * 1.65, 7.2, 11.6);
      const nameSz = Number(clamp(maxTextW / Math.max(5.2, room.name.length * 0.6), 6.8, baseSz).toFixed(1));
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

    for (const key of stairGapH) {
      const [gx, gy] = key.split(",").map(Number);
      floorLayer.append(
        poly(
          [cam.iso(gx, gy - WALL_T, 0.01), cam.iso(gx + 1, gy - WALL_T, 0.01), cam.iso(gx + 1, gy + WALL_T, 0.01), cam.iso(gx, gy + WALL_T, 0.01)],
          "var(--iso-floor)",
          { stroke: "none" },
        ),
      );
    }
    for (const key of stairGapV) {
      const [gx, gy] = key.split(",").map(Number);
      floorLayer.append(
        poly(
          [cam.iso(gx - WALL_T, gy, 0.01), cam.iso(gx + WALL_T, gy, 0.01), cam.iso(gx + WALL_T, gy + 1, 0.01), cam.iso(gx - WALL_T, gy + 1, 0.01)],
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
        const dLen = doorSpanFor(d, doorRunLen(e, d));
        const at = doorLine(e, d);
        if (at.horizontal) {
          const gy = at.line;
          const gx0 = at.from;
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
          });
        } else {
          const gx = at.line;
          const gy0 = at.from;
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

    // Dynamic cutaway wall height: exterior walls on the camera-facing front of a room smoothly lower
    // so furniture/shelves on all 4 walls become clearly visible as you rotate through 360°.
    const horizWallHeight = (nRoom, sRoom) => {
      if (nRoom && !sRoom) {
        const front = Math.max(0, cam.cosA);
        return WALL_H - front * (WALL_H - WALL_CUT_H);
      }
      if (!nRoom && sRoom) {
        const front = Math.max(0, -cam.cosA);
        return WALL_H - front * (WALL_H - WALL_CUT_H);
      }
      return WALL_H * 0.78;
    };
    const vertWallHeight = (wRoom, eRoom) => {
      if (wRoom && !eRoom) {
        const front = Math.max(0, cam.sinA);
        return WALL_H - front * (WALL_H - WALL_CUT_H);
      }
      if (!wRoom && eRoom) {
        const front = Math.max(0, -cam.sinA);
        return WALL_H - front * (WALL_H - WALL_CUT_H);
      }
      return WALL_H * 0.78;
    };

    const unbrokenH = new Set();
    const wallTopH = new Map();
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
        const northCol = !nRoom ? extLight : inLight;
        const eastCol = !cellAt(gx + 1, gy - 1) && !cellAt(gx + 1, gy) ? extDark : inShade;
        const westCol = !cellAt(gx - 1, gy - 1) && !cellAt(gx - 1, gy) ? extDark : inShade;
        const wh = horizWallHeight(nRoom, sRoom);
        wallTopH.set(key, wh);
        items3d.push({
          box: boxAt(gx, y0, 0, gx + 1, y1, wh),
          node: isoBox(cam, gx, y0, 0, gx + 1, y1, wh, {
            top: rimCol, south: southCol, north: northCol, east: eastCol, west: westCol, cls: "iso-wall",
          }),
        });
      }
    }

    const unbrokenV = new Set();
    const wallTopV = new Map();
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
        const westCol = !wRoom ? extDark : inShade;
        const southCol = !cellAt(gx - 1, gy + 1) && !cellAt(gx, gy + 1) ? extLight : inLight;
        const northCol = !cellAt(gx - 1, gy - 1) && !cellAt(gx, gy - 1) ? extLight : inLight;
        const wh = vertWallHeight(wRoom, eRoom);
        wallTopV.set(key, wh);
        items3d.push({
          box: boxAt(x0, gy, 0, x1, gy + 1, wh),
          node: isoBox(cam, x0, gy, 0, x1, gy + 1, wh, {
            top: rimCol, south: southCol, north: northCol, east: eastCol, west: westCol, cls: "iso-wall",
          }),
        });
      }
    }

    const addDoor = ({ ground, parts }) => {
      floorLayer.append(ground);
      items3d.push(...parts);
    };

    // Partition walls inside rooms, one grid square at a time (with their door or open gap)
    const partitionH = WALL_H * 0.78;
    const pT = WALL_T * 0.42; // half thickness
    for (const room of here) {
      const e = plan.get(room.id);
      for (const wall of wallsOf(e)) {
        const flat = wall.dir === "h";
        const gap = wall.gap;
        for (let i = 0; i < wall.len; i++) {
          if (gap && i >= gap.offset && i < gap.offset + gap.width) continue;
          const gx = e.x + wall.x + (flat ? i : 0);
          const gy = e.y + wall.y + (flat ? 0 : i);
          // only where both sides are this room's floor (not across a cut-out or an inner room)
          if (cellAt(gx, gy) !== room || cellAt(flat ? gx : gx - 1, flat ? gy - 1 : gy) !== room) continue;
          const [x0, y0, x1, y1] = flat ? [gx, gy - pT, gx + 1, gy + pT] : [gx - pT, gy, gx + pT, gy + 1];
          items3d.push({
            box: boxAt(x0, y0, 0, x1, y1, partitionH),
            node: isoBox(cam, x0, y0, 0, x1, y1, partitionH, {
              top: rimCol, south: inLight, north: inLight, east: inShade, west: inShade, cls: "iso-wall iso-partition",
            }),
          });
        }
        if (gap?.door) {
          const gx = e.x + wall.x + (flat ? gap.offset : 0);
          const gy = e.y + wall.y + (flat ? 0 : gap.offset);
          const [x0, y0, x1, y1] = flat
            ? [gx, gy - pT, gx + gap.width, gy + pT]
            : [gx - pT, gy, gx + pT, gy + gap.width];
          addDoor(buildIsoDoor(cam, flat ? "H" : "V", x0, y0, x1, y1, flat ? "N" : "W", false));
        }
      }
    }

    for (const d of doorSpecs) addDoor(buildIsoDoor(cam, d.orient, d.x0, d.y0, d.x1, d.y1, d.side, d.isExt));

    // Windows on tall unbroken exterior back walls
    const touchesStair = (gx, gy) =>
      stairsList.some((st) => {
        const { w: sw, h: sh } = stairDims(st.rot || 0);
        return gx >= st.x - 1 && gx <= st.x + sw && gy >= st.y - 1 && gy <= st.y + sh;
      });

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
          const mine = cellAt(gx, side === "N" ? gy : gy - 1) === room;
          if (mine && !cellAt(gx, outsideY) && unbrokenH.has(key) && !touchesStair(gx, gy)) free.push(gx);
          else if (free.length < 2) free.length = 0;
        }
        if (free.length >= 2) {
          const mid = free[Math.floor((free.length - 1) / 2)];
          const wh = wallTopH.get(`${mid},${gy}`) ?? WALL_H;
          const yFace = side === "N" ? gy + WALL_T + 0.02 : gy - WALL_T - 0.02;
          const win = buildIsoWindow(cam, "H", mid + 0.15, yFace, mid + 1.85, yFace, wh);
          if (win) items3d.push({ box: boxAt(mid + 0.15, yFace, 0.68, mid + 1.85, yFace, 1.72), node: win });
        }
      }
      for (const side of ["E", ...(hasWallCab ? [] : ["W"])]) {
        const gx = side === "W" ? e.x : e.x + e.w;
        const outsideX = side === "W" ? gx - 1 : gx;
        const free = [];
        for (let gy = e.y + 1; gy < e.y + e.h - 1; gy++) {
          const key = `${gx},${gy}`;
          const mine = cellAt(side === "W" ? gx : gx - 1, gy) === room;
          if (mine && !cellAt(outsideX, gy) && unbrokenV.has(key) && !touchesStair(gx, gy)) free.push(gy);
          else if (free.length < 2) free.length = 0;
        }
        if (free.length >= 2) {
          const mid = free[Math.floor((free.length - 1) / 2)];
          const wh = wallTopV.get(`${gx},${mid}`) ?? WALL_H;
          const xFace = side === "W" ? gx + WALL_T + 0.02 : gx - WALL_T - 0.02;
          const win = buildIsoWindow(cam, "V", xFace, mid + 0.15, xFace, mid + 1.85, wh);
          if (win) items3d.push({ box: boxAt(xFace, mid + 0.15, 0.68, xFace, mid + 1.85, 1.72), node: win });
        }
      }
    }

    // Room interior items (Shelves, Tables, Sofas, Beds, Wardrobes, Cabinets, Lofts — including under-stairs shelves!)
    for (const room of here) {
      const cabs = childrenOf(room.id);
      if (!cabs.length) continue;
      const e = plan.get(room.id);
      const interiorSlots = computeRoomInteriorLayout(e, cabs, stairsList, { others: othersOf(room) });
      const onFloor = floorTests.get(room.id);

      for (const cab of cabs) {
        const slot = interiorSlots.get(cab.id);
        if (!slot) continue;
        const margin = 0.12;
        // stand clear of the wall on any side where the floor stops
        const edge = (xs, ys) =>
          xs.some((x) => ys.some((y) => x < 0 || y < 0 || x >= e.w || y >= e.h || !onFloor(x, y)));
        const across = Array.from({ length: slot.w }, (_, i) => slot.x + i);
        const down = Array.from({ length: slot.h }, (_, i) => slot.y + i);
        const padW = edge([slot.x - 1], down) ? WALL_T + 0.05 : margin;
        const padE = edge([slot.x + slot.w], down) ? WALL_T + 0.05 : margin;
        const padN = edge(across, [slot.y - 1]) ? WALL_T + 0.05 : margin;
        const padS = edge(across, [slot.y + slot.h]) ? WALL_T + 0.05 : margin;
        const x0 = e.x + slot.x + padW;
        const x1 = Math.max(x0 + 0.45, e.x + slot.x + slot.w - padE);
        const y0 = e.y + slot.y + padN;
        const y1 = Math.max(y0 + 0.45, e.y + slot.y + slot.h - padS);
        const isHere = focus.cabinetId === cab.id;
        const worldRect = { x: e.x + slot.x, y: e.y + slot.y, w: slot.w, h: slot.h };
        const isUnderStairs =
          (cab.position || "Floor") === "Floor" &&
          stairsList.some((st) => st.direction !== "down" && overlaps(worldRect, stairRect(st)));
        const maxHCap = isUnderStairs ? 0.92 : null;
        const baseZ = cab.position === "Loft" ? 1.44 : cab.position === "Wall" ? 0.84 : 0;
        const { node, top } = buildIsoInteriorItem(
          cam, cab, x0, y0, x1, y1, slot.rot, isHere, shouldAllowClick, maxHCap, redrawScene,
        );
        items3d.push({ box: boxAt(x0, y0, baseZ, x1, y1, top), node });
      }
    }

    // 3D staircases (clickable to switch floors; rotatable 0°/90°/180°/270°)
    const stairOverlays = [];
    stairsList.forEach((st) => {
      const { w: sw, h: sh } = stairDims(st.rot || 0);
      const hasWallWest = Array.from({ length: sh }, (_, k) => unbrokenV.has(`${st.x},${st.y + k}`)).some(Boolean);
      const hasWallEast = Array.from({ length: sh }, (_, k) => unbrokenV.has(`${st.x + sw},${st.y + k}`)).some(Boolean);
      const hasWallNorth = Array.from({ length: sw }, (_, k) => unbrokenH.has(`${st.x + k},${st.y}`)).some(Boolean);
      const hasWallSouth = Array.from({ length: sw }, (_, k) => unbrokenH.has(`${st.x + k},${st.y + sh}`)).some(Boolean);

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

      pushIsoStaircase(items3d, cam, st, insets, ariaLabel, onActivate, defsLayer);

      const badgeZ = st.direction === "down" ? 0.18 : 1.15;
      const [sx, sy] = cam.iso(st.x + sw / 2, st.y + sh / 2, badgeZ);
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

    const sceneLayer = svgEl("g", { class: "iso-scene" }, sortBoxes(items3d, cam).map((it) => it.node));
    const pinLayer = svgEl("g", { class: "iso-pin-layer" });

    let pinOverlayEl = null;
    if (pinAnchor && activePin) {
      const builtPin = buildIsoMapPin(cam, pinAnchor, activePin, shouldAllowClick);
      pinLayer.append(builtPin.node);
      const leftPct = clamp(((builtPin.tx - minX) / vbW) * 100, 14, 86);
      const topPct = clamp(((builtPin.ty - 27 - minY) / vbH) * 100, 6, 86);
      const calloutTag = activePin.href ? "a" : "div";
      const calloutAttrs = {
        class: "plan-pin-callout",
        style: `left:${leftPct.toFixed(2)}%;top:${topPct.toFixed(2)}%;`,
        href: activePin.href || null,
      };
      pinOverlayEl = h(
        calloutTag,
        calloutAttrs,
        icon("pin", 15),
        h("span", { class: "plan-pin-title" }, activePin.label),
        activePin.subLabel ? h("span", { class: "plan-pin-sub" }, activePin.subLabel) : null,
      );
      if (activePin.href) {
        pinOverlayEl.addEventListener("click", (ev) => {
          if (!shouldAllowClick()) {
            ev.preventDefault();
            ev.stopPropagation();
          }
        });
      }
    }

    fill(svg, defsLayer, groundLayer, floorLayer, sceneLayer, pinLayer);

    fill(
      stairLayer,
      stairOverlays.map((so) =>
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
      ),
      pinOverlayEl,
    );
  }

  function buildIsoPlan(here, stairsList, floorObj) {
    const isZoomed = zoomScale > MIN_ZOOM + 0.001;
    const canZoom = maxZoom > MIN_ZOOM + 0.001;
    const svg = svgEl("svg", { class: "plan-iso-svg" });
    const stairLayer = h("div", { class: "plan-stair-layer" });
    const planEl = h(
      "div",
      {
        class: "plan plan-iso" + (isZoomed ? " zoomed" : ""),
        style: isZoomed ? `width:${(zoomScale * 100).toFixed(2)}%;` : "width:100%;",
      },
      svg,
      stairLayer,
    );

    activeRedraw = () => populateIsoScene(planEl, svg, stairLayer, here, stairsList, floorObj);
    activeRedraw();

    const viewportEl = h(
      "div",
      {
        class: "plan-iso-viewport" + (isZoomed ? " is-zoomed" : ""),
        tabindex: canZoom ? "0" : null,
        "aria-label": canZoom
          ? `${floorObj.name} 3D map. Pinch or press plus and minus to zoom up to ${Math.round(maxZoom * 100)}%.`
          : null,
      },
      planEl,
    );

    activePlanEl = planEl;
    activeViewportEl = viewportEl;

    //Bounded two-finger pinch-to-zoom + trackpad pinch + keyboard shortcuts + mouse drag-pan
    if (canZoom) {
      let pinchStartDist = 0;
      let pinchStartScale = MIN_ZOOM;

      const touchDist = (t0, t1) => Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      const touchMid = (t0, t1) => {
        const rect = viewportEl.getBoundingClientRect();
        return {
          x: (t0.clientX + t1.clientX) / 2 - rect.left,
          y: (t0.clientY + t1.clientY) / 2 - rect.top,
        };
      };

      viewportEl.addEventListener(
        "touchstart",
        (ev) => {
          if (ev.touches.length >= 2) {
            ev.preventDefault();
            isPinching = true;
            pinchStartDist = Math.max(12, touchDist(ev.touches[0], ev.touches[1]));
            pinchStartScale = zoomScale;
          }
        },
        { passive: false },
      );

      viewportEl.addEventListener(
        "touchmove",
        (ev) => {
          if (ev.touches.length >= 2 && isPinching) {
            ev.preventDefault();
            const curDist = Math.max(12, touchDist(ev.touches[0], ev.touches[1]));
            const mid = touchMid(ev.touches[0], ev.touches[1]);
            applyZoomInPlace(pinchStartScale * (curDist / pinchStartDist), mid);
          }
        },
        { passive: false },
      );

      const finishPinch = (ev) => {
        if (isPinching && (!ev.touches || ev.touches.length < 2)) {
          isPinching = false;
          suppressClickUntil = Date.now() + 280;
        }
      };
      viewportEl.addEventListener("touchend", finishPinch);
      viewportEl.addEventListener("touchcancel", finishPinch);

      // Prevent iOS Safari whole-page gesture zoom when pinching inside the map viewport
      viewportEl.addEventListener("gesturestart", (ev) => ev.preventDefault(), { passive: false });
      viewportEl.addEventListener("gesturechange", (ev) => ev.preventDefault(), { passive: false });

      // Trackpad pinch (ctrlKey / metaKey wheel)
      viewportEl.addEventListener(
        "wheel",
        (ev) => {
          if (!ev.ctrlKey && !ev.metaKey) return;
          ev.preventDefault();
          const rect = viewportEl.getBoundingClientRect();
          const factor = Math.exp(-ev.deltaY * 0.006);
          applyZoomInPlace(zoomScale * factor, {
            x: ev.clientX - rect.left,
            y: ev.clientY - rect.top,
          });
        },
        { passive: false },
      );

      // Keyboard zoom twins (+, -, 0) when viewport is focused
      viewportEl.addEventListener("keydown", (ev) => {
        if (ev.key === "+" || ev.key === "=") {
          ev.preventDefault();
          applyZoomInPlace(zoomScale + ZOOM_STEP);
        } else if (ev.key === "-" || ev.key === "_") {
          ev.preventDefault();
          applyZoomInPlace(zoomScale - ZOOM_STEP);
        } else if (ev.key === "0") {
          ev.preventDefault();
          applyZoomInPlace(MIN_ZOOM);
        }
      });

      // Desktop mouse drag-to-pan when zoomed in (a finger pans natively)
      viewportEl.addEventListener("pointerdown", (downEv) => {
        if (downEv.pointerType !== "mouse" || downEv.button !== 0 || zoomScale <= MIN_ZOOM + 0.001) return;
        const startX = downEv.clientX;
        const startY = downEv.clientY;
        const startSL = viewportEl.scrollLeft;
        const startST = viewportEl.scrollTop;
        let panned = false;

        const onPanMove = (ev) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (!panned && Math.hypot(dx, dy) < 4) return;
          panned = true;
          viewportEl.scrollLeft = Math.max(0, startSL - dx);
          viewportEl.scrollTop = Math.max(0, startST - dy);
        };
        const onPanUp = () => {
          window.removeEventListener("pointermove", onPanMove);
          window.removeEventListener("pointerup", onPanUp);
          window.removeEventListener("pointercancel", onPanUp);
          if (panned) suppressClickUntil = Date.now() + 220;
        };
        window.addEventListener("pointermove", onPanMove);
        window.addEventListener("pointerup", onPanUp);
        window.addEventListener("pointercancel", onPanUp);
      });
    }

    // Drag sideways to turn the map (in place). Up / down swipes still scroll the page, two fingers still zoom,
    // and once zoomed in, dragging moves around the map instead (the Rotate buttons still turn it).
    planEl.addEventListener("dragstart", (ev) => ev.preventDefault()); // rooms are links: no ghost-link dragging
    planEl.addEventListener("pointerdown", (downEv) => {
      if (isPinching || zoomScale > MIN_ZOOM + 0.001 || downEv.isPrimary === false) return;
      if (downEv.button !== undefined && downEv.button !== 0) return;
      const pointerId = downEv.pointerId;
      const startX = downEv.clientX;
      const startY = downEv.clientY;
      const startYaw = yawDeg;
      let moved = false;
      let rafPending = false;
      const widthPx = Math.max(180, planEl.getBoundingClientRect?.()?.width || 320);

      const cleanupRotate = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
      };

      const redraw = () => {
        rafPending = false;
        redrawScene();
      };
      const queueRedraw = () => {
        if (rafPending) return;
        rafPending = true;
        if (window.requestAnimationFrame) window.requestAnimationFrame(redraw);
        else redraw();
      };

      const onMove = (ev) => {
        if (isPinching) {
          cleanupRotate();
          return;
        }
        if (ev.pointerId !== pointerId) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!moved) {
          if (Math.hypot(dx, dy) < 8) return;
          if (Math.abs(dy) > Math.abs(dx)) {
            cleanupRotate(); // an up / down swipe is for scrolling the page
            return;
          }
          moved = true;
        }
        yawDeg = normalizeYaw(startYaw - (dx / widthPx) * 200);
        syncRotateBarDom();
        queueRedraw();
      };

      const onUp = (ev) => {
        if (ev.pointerId !== undefined && ev.pointerId !== pointerId) return;
        cleanupRotate();
        if (moved && !isPinching) {
          suppressClickUntil = Date.now() + 260;
          yawDeg = snapYaw(yawDeg);
          persistYaw(yawDeg);
          syncRotateBarDom();
          queueRedraw();
        }
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    });

    if (isZoomed) {
      window.requestAnimationFrame?.(() => {
        viewportEl.scrollLeft = Math.max(0, (viewportEl.scrollWidth - viewportEl.clientWidth) / 2);
        viewportEl.scrollTop = Math.max(0, (viewportEl.scrollHeight - viewportEl.clientHeight) / 2);
      });
    }
    return viewportEl;
  }

  function stepRotation(deltaDeg) {
    yawDeg = normalizeYaw(yawDeg + deltaDeg);
    persistYaw(yawDeg);
    paint();
  }

  function paint() {
    const here = roomsOnFloor(currentFloorId);
    const floor = floors.find((f) => f.id === currentFloorId) || floors[0];
    const stairsList = stairs.get(currentFloorId) || [];
    const hasMap = here.length > 0 || stairsList.length > 0;
    const targetFid = pinnedFloorId();
    const pinnedFloorObj = targetFid !== null ? floors.find((f) => f.id === targetFid) : null;

    const floorTabs = h(
      "div",
      { class: "pills plan-floors", role: "group", "aria-label": "Floors" },
      [...floors].reverse().map((f) => {
        const hasPinHere = Boolean(activePin && targetFid !== null && f.id === targetFid && floors.length > 1);
        return h(
          "button",
          {
            type: "button",
            class: "pill pill-compact" + (hasPinHere ? " has-pin" : ""),
            "aria-pressed": String(f.id === currentFloorId),
            onclick: () => {
              currentFloorId = f.id;
              stairStatusText = null;
              paint();
            },
          },
          hasPinHere ? icon("pin", 15) : null,
          f.name,
        );
      }),
    );

    const pinJumpBar =
      activePin && pinnedFloorObj && currentFloorId !== pinnedFloorObj.id
        ? h(
            "button",
            {
              type: "button",
              class: "btn small minimap-pin-jump",
              onclick: () => {
                currentFloorId = pinnedFloorObj.id;
                stairStatusText = null;
                paint();
              },
            },
            icon("pin", 18),
            `${activePin.label} is pinned on ${pinnedFloorObj.name} — tap to view`,
          )
        : null;

    const canZoom = hasMap && maxZoom > MIN_ZOOM + 0.001;
    if (canZoom) {
      zoomOutBtn = h(
        "button",
        {
          type: "button",
          class: "btn small btn-icon minimap-zoom-btn",
          "aria-label": "Zoom out on map",
          onclick: () => applyZoomInPlace(zoomScale - ZOOM_STEP),
        },
        icon("minus", 18),
      );
      zoomResetBtn = h(
        "button",
        {
          type: "button",
          class: "btn small minimap-zoom-reset",
          onclick: () => applyZoomInPlace(MIN_ZOOM),
        },
        `${Math.round(zoomScale * 100)}%`,
      );
      zoomInBtn = h(
        "button",
        {
          type: "button",
          class: "btn small btn-icon minimap-zoom-btn",
          "aria-label": "Zoom in on map",
          onclick: () => applyZoomInPlace(zoomScale + ZOOM_STEP),
        },
        icon("plus", 18),
      );
    } else {
      zoomOutBtn = null;
      zoomResetBtn = null;
      zoomInBtn = null;
    }
    const zoomControls = canZoom
      ? h("div", { class: "minimap-zoom-group", role: "group", "aria-label": "Map zoom" }, zoomOutBtn, zoomResetBtn, zoomInBtn)
      : null;

    angleReadoutEl = h("span", { class: "minimap-angle-readout", "aria-live": "polite" }, `${Math.round(yawDeg)}°`);
    rotateHintEl = h("span", { class: "minimap-rotate-hint" }, "Drag the map to turn it · ", angleReadoutEl);
    resetAngleBtn = h(
      "button",
      {
        type: "button",
        class: "btn small",
        onclick: () => {
          yawDeg = DEFAULT_YAW_DEG;
          persistYaw(yawDeg);
          paint();
        },
      },
      "Reset angle",
    );

    const rotateBar = hasMap
      ? h(
          "div",
          { class: "minimap-rotate-bar", role: "group", "aria-label": "Rotate 3D map" },
          h(
            "button",
            { type: "button", class: "btn small", onclick: () => stepRotation(-45) },
            icon("rotateLeft", 18),
            "Rotate left",
          ),
          h(
            "button",
            { type: "button", class: "btn small", onclick: () => stepRotation(45) },
            icon("rotateRight", 18),
            "Rotate right",
          ),
          resetAngleBtn,
          rotateHintEl,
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
          zoomControls,
          allowArrange ? button("Edit map", { href: "map.html", small: true, iconName: "edit", iconOnly: true }) : null,
        ),
      ),
      rotateBar,
      pinJumpBar,
      stairStatusText ? h("div", { class: "minimap-stair-note", role: "status" }, stairStatusText) : null,
      hasMap
        ? buildIsoPlan(here, stairsList, floor)
        : h(
            "div",
            { class: "empty-state minimap-empty" },
            h("p", {}, `No rooms placed on ${floor.name} yet.`),
            allowArrange ? button("Place rooms on map", { href: "map.html", primary: true, small: true, iconName: "edit" }) : null,
          ),
    );
    syncZoomToolbarDom();
  }

  // Allow live retargeting of the map pin without recreating the minimap card
  root.setPin = ({ activeLocationId: nextLocId = null, pin: nextPin = undefined } = {}) => {
    const next = resolvePinState(nextLocId, nextPin);
    focus = next.foc;
    activePin = next.resolvedPin;
    const nextFid = pinnedFloorId();
    if (nextFid !== null) currentFloorId = nextFid;
    stairStatusText = null;
    paint();
  };

  paint();
  return root;
}
