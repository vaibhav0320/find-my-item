// Dedicated 2D floor-plan & room-interior editor (map.html).
// - Floor view: place/resize rooms on the 40 x 28 grid, manage multiple doors (including Narrow/Standard/Wide widths), and place ↑/↓ stairs.
// - Inside-room view: zoom into any room to arrange doors, shelves, tables, sofas, beds, wardrobes, wall units, and lofts (or add new ones).
// - Rooms, stairs, and interior items never snap back mid-drag; overlaps are highlighted visually and checked when saving.
import { api } from "./api.js?v=19";
import { openModelPicker } from "./modelpicker.js?v=19";
import { getActiveHomeId, homeScope } from "./homes.js?v=19";
import {
  DOOR_SVG,
  DOOR_WIDTHS,
  GRID_H,
  GRID_W,
  MIN_ROOM,
  SIDES,
  STAIRS_H,
  STAIRS_SVG,
  STAIRS_W,
  addDoorToRoom,
  clamp,
  computeLayout,
  computeRoomInteriorLayout,
  computeStairWallGaps,
  defaultItemSize,
  doorCenterFor,
  doorSpanFor,
  dragDoorTo,
  findFreeSpot,
  fixDoor,
  normalizeFloorStairs,
  overlaps,
  setDoorWall,
  setDoorWidth,
  slideDoorAlongWall,
  stairDims,
  stairEntryKeepoutRect,
  stairRect,
  stairsSvgFor,
  targetFloorForStair,
  underStairsFreeRect,
  wallLength,
} from "./minimap.js?v=19";
import {
  CABINET_TYPES,
  button,
  codeChip,
  confirmSheet,
  emptyState,
  errorBox,
  fill,
  h,
  icon,
  locationIconName,
  mountShell,
  params,
  pillGroup,
  plural,
  showError,
  thumb,
} from "./ui.js?v=19";

const { main } = mountShell({ title: "Edit map", backHref: "index.html", activeTab: "home" });

const STAIR_DIRECTIONS = [
  { key: "up", label: "↑ Going up" },
  { key: "down", label: "↓ Going down" },
];

const ITEM_POSITIONS = [
  { key: "Floor", label: "On floor" },
  { key: "Wall", label: "On wall" },
  { key: "Loft", label: "High loft" },
];

const FLOOR_ONLY_TYPES = ["Sofa", "Bed", "Table", "Desk", "Chair", "Rug", "TV unit", "Fridge", "Plant"];
const QUICK_FURNITURE_TYPES = ["Shelf", "Table", "Sofa", "Bed", "Desk", "Chair", "Lamp", "Rug", "TV unit", "Fridge", "Plant", "Wardrobe", "Cabinet", "Drawer", "Box"];

const FACING_LABELS = {
  0: "Facing bottom (↓)",
  90: "Facing left (←)",
  180: "Facing top (↑)",
  270: "Facing right (→)",
};

const FACING_ARROWS = { 0: "↓", 90: "←", 180: "↑", 270: "→" };

const STAIR_HEADING_LABELS = {
  0: "Heading top (↑)",
  90: "Heading right (→)",
  180: "Heading bottom (↓)",
  270: "Heading left (←)",
};
const STAIR_HEADING_ARROWS = { 0: "↑", 90: "→", 180: "↓", 270: "←" };

function sizeControl(labelText, inputId, initialValue, min, max, onCommit) {
  const input = h("input", {
    id: inputId,
    type: "number",
    class: "dim-input",
    min: String(min),
    max: String(max),
    step: "1",
    inputmode: "numeric",
    value: String(initialValue),
  });
  const apply = (raw) => {
    const parsed = Math.round(Number(raw));
    if (!Number.isFinite(parsed)) return;
    const next = clamp(parsed, min, max);
    input.value = String(next);
    onCommit(next);
  };
  input.addEventListener("change", () => apply(input.value));
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      apply(input.value);
    }
  });
  const dec = h(
    "button",
    {
      type: "button",
      class: "btn small dim-step",
      "aria-label": `Decrease ${labelText.toLowerCase()}`,
      onclick: () => apply(Number(input.value) - 1),
    },
    icon("minus", 18),
  );
  const inc = h(
    "button",
    {
      type: "button",
      class: "btn small dim-step",
      "aria-label": `Increase ${labelText.toLowerCase()}`,
      onclick: () => apply(Number(input.value) + 1),
    },
    icon("plus", 18),
  );
  return {
    element: h(
      "div",
      { class: "dim-field" },
      h("label", { for: inputId }, labelText),
      h("div", { class: "dim-stepper" }, dec, input, inc),
    ),
    set(val) {
      if (document.activeElement !== input) input.value = String(val);
    },
    get() {
      const parsed = Math.round(Number(input.value));
      return Number.isFinite(parsed) ? clamp(parsed, min, max) : initialValue;
    },
  };
}

async function load() {
  try {
    const [allLocations, floorsIn] = await Promise.all([
      api.locations.list(homeScope()),
      api.floors.list(homeScope()).catch(() => []),
    ]);
    const rooms = allLocations.filter((l) => l.kind === "room");
    if (!rooms.length) {
      fill(
        main,
        emptyState(
          "You have not added any rooms yet. Add a room first, then come back here to arrange your map.",
          button("Add my first room", { href: "add.html?mode=room", primary: true, iconName: "plus" }),
        ),
      );
      return;
    }
    renderEditor(allLocations, rooms, floorsIn);
  } catch (err) {
    showError(main, err, load);
  }
}

function renderEditor(allLocations, rooms, floorsIn) {
  const virtualFloor = !floorsIn.length;
  let floors = virtualFloor
    ? [{ id: null, name: "Ground floor", level: 0, stairs_x: null, stairs_y: null, stairs: [] }]
    : [...floorsIn].sort((a, b) => a.level - b.level || a.id - b.id);
  const defaultFloorId = () => (floors.find((f) => f.level === 0) ?? floors[0]).id;
  const childrenOf = (parentId) => allLocations.filter((l) => l.parent_id === parentId);
  const tierOf = (loc) => (loc.position === "Loft" ? "Loft" : loc.position === "Wall" ? "Wall" : "Floor");

  let plan = computeLayout(rooms, defaultFloorId());
  let stairs = new Map(floors.map((f) => [f.id, normalizeFloorStairs(f)]));

  // Room-relative interior layout draft: Map<childId, { unplaced, x, y, w, h, rot }>
  // When x === null and !unplaced, the item uses smart auto-placement until arranged.
  let itemPlan = new Map();
  for (const r of rooms) {
    for (const c of childrenOf(r.id)) {
      const rot = [0, 90, 180, 270].includes(c.plan_rot) ? c.plan_rot : 0;
      const hasCoords = [c.plan_x, c.plan_y, c.plan_w, c.plan_h].every(Number.isInteger);
      itemPlan.set(c.id, {
        unplaced: Boolean(c.plan_unplaced),
        x: !c.plan_unplaced && hasCoords ? c.plan_x : null,
        y: !c.plan_unplaced && hasCoords ? c.plan_y : null,
        w: !c.plan_unplaced && hasCoords ? c.plan_w : null,
        h: !c.plan_unplaced && hasCoords ? c.plan_h : null,
        rot,
      });
    }
  }

  const roomsOnFloor = (fid) => rooms.filter((r) => plan.has(r.id) && plan.get(r.id).floor_id === fid);
  const stairsOnFloor = (fid) => stairs.get(fid) || [];
  const unplacedRooms = () => rooms.filter((r) => !plan.has(r.id));

  let currentFloorId =
    roomsOnFloor(defaultFloorId()).length
      ? defaultFloorId()
      : (floors.find((f) => roomsOnFloor(f.id).length) ?? floors[0]).id;
  let selectedRoomId = roomsOnFloor(currentFloorId)[0]?.id || null;
  let selectedDoorIdx = 0;
  let selectedStairIdx = null;

  // Inside-room zoomed editor state (supports ?room=<id> deep-link from location.html)
  const initialRoomParam = Number(params.get("room")) || null;
  let insideRoomId = null;
  let selectedItemId = null;
  let addItemForm = null; // { type, position, name, busy }
  if (initialRoomParam && plan.has(initialRoomParam)) {
    currentFloorId = plan.get(initialRoomParam).floor_id;
    selectedRoomId = initialRoomParam;
    insideRoomId = initialRoomParam;
    selectedItemId = childrenOf(initialRoomParam).find((c) => !itemPlan.get(c.id)?.unplaced)?.id || null;
  }

  let newWidth = 10;
  let newLength = 8;
  let saving = false;
  let floorForm = null; // { mode: "up" | "down" | "rename", value }
  let history = [];
  let geo = [];
  let gapLayer = null;
  let planEl = null;
  let activeWidthCtrl = null;
  let activeLengthCtrl = null;
  let activeItemWCtrl = null;
  let activeItemHCtrl = null;

  const err = errorBox();
  const conflictNote = h("div", { class: "notice map-overlap-hint", role: "status", hidden: true });
  const barSlot = h("div", {});
  const canvasActionsSlot = h("div", { class: "map-canvas-actions" });

  const snapshot = () =>
    JSON.stringify({
      plan: [...plan],
      stairs: [...stairs],
      itemPlan: [...itemPlan],
    });
  const restore = (text) => {
    const s = JSON.parse(text);
    plan = new Map(s.plan.map(([k, v]) => [k, fixDoor(v)]));
    stairs = new Map(s.stairs.map(([k, v]) => [k, Array.isArray(v) ? v.map((st) => ({ ...st })) : []]));
    if (Array.isArray(s.itemPlan)) {
      itemPlan = new Map(s.itemPlan.map(([k, v]) => [k, { ...v }]));
    }
  };

  // Clamp any explicitly placed interior items if their parent room was shrunk
  function clampItemsToRoom(roomId, rw, rh) {
    for (const c of childrenOf(roomId)) {
      const st = itemPlan.get(c.id);
      if (!st || st.unplaced || st.x === null) continue;
      const nw = clamp(st.w, 1, rw);
      const nh = clamp(st.h, 1, rh);
      const nx = clamp(st.x, 0, rw - nw);
      const ny = clamp(st.y, 0, rh - nh);
      if (nw !== st.w || nh !== st.h || nx !== st.x || ny !== st.y) {
        itemPlan.set(c.id, { ...st, x: nx, y: ny, w: nw, h: nh });
      }
    }
  }

  // Effective room-relative slots for all visible items in a room (combining itemPlan drafts + smart auto-placement)
  function effectiveRoomItems(roomId) {
    const e = plan.get(roomId);
    if (!e) return new Map();
    const synthChildren = childrenOf(roomId).map((c) => {
      const st = itemPlan.get(c.id);
      if (!st) return c;
      return {
        ...c,
        plan_unplaced: st.unplaced,
        plan_x: st.x,
        plan_y: st.y,
        plan_w: st.w,
        plan_h: st.h,
        plan_rot: st.rot,
      };
    });
    // For items with explicit draft coords (even if overlapping mid-drag!), preserve their exact draft coords!
    const autoMap = computeRoomInteriorLayout(e, synthChildren, stairsOnFloor(e.floor_id));
    const result = new Map();
    for (const c of synthChildren) {
      if (c.plan_unplaced) continue;
      if (Number.isInteger(c.plan_x)) {
        result.set(c.id, {
          x: clamp(c.plan_x, 0, Math.max(0, e.w - 1)),
          y: clamp(c.plan_y, 0, Math.max(0, e.h - 1)),
          w: clamp(c.plan_w, 1, e.w),
          h: clamp(c.plan_h, 1, e.h),
          rot: c.plan_rot || 0,
          auto: false,
        });
      } else if (autoMap.has(c.id)) {
        result.set(c.id, autoMap.get(c.id));
      }
    }
    return result;
  }

  function ensureMaterializedSlot(roomId, itemId) {
    const st = itemPlan.get(itemId);
    if (st && !st.unplaced && st.x !== null) return { ...st };
    const eff = effectiveRoomItems(roomId).get(itemId);
    const e = plan.get(roomId);
    const loc = allLocations.find((l) => l.id === itemId);
    const def = defaultItemSize(loc, e?.w || 8, e?.h || 6);
    const base = eff || { x: 0, y: 0, w: def.w, h: def.h, rot: st?.rot || 0 };
    const materialized = { unplaced: false, x: base.x, y: base.y, w: base.w, h: base.h, rot: base.rot || 0 };
    itemPlan.set(itemId, materialized);
    return { ...materialized };
  }

  // Room-relative free under-stairs zones overlapping a room (for "up" staircases)
  function freeUnderStairsZones(roomId) {
    const e = plan.get(roomId);
    if (!e) return [];
    const zones = [];
    for (const st of stairsOnFloor(e.floor_id)) {
      const fr = underStairsFreeRect(st);
      if (!fr || !overlaps(e, fr)) continue;
      const x0 = Math.max(0, fr.x - e.x);
      const y0 = Math.max(0, fr.y - e.y);
      const w = Math.min(e.w, fr.x + fr.w - e.x) - x0;
      const h2 = Math.min(e.h, fr.y + fr.h - e.y) - y0;
      if (w >= 1 && h2 >= 1) zones.push({ x: x0, y: y0, w, h: h2 });
    }
    return zones;
  }

  const hasConflict = (id) => {
    const e = plan.get(id);
    if (!e) return false;
    return rooms.some(
      (r) => r.id !== id && plan.has(r.id) && plan.get(r.id).floor_id === e.floor_id && overlaps(e, plan.get(r.id)),
    );
  };

  const hasStairConflict = (fid, idx) => {
    const list = stairsOnFloor(fid);
    const cur = list[idx];
    if (!cur) return false;
    return list.some((other, j) => j !== idx && overlaps(stairRect(cur), stairRect(other)));
  };

  const hasItemConflict = (roomId, itemId, slotsMap = null) => {
    const map = slotsMap || effectiveRoomItems(roomId);
    const cur = map.get(itemId);
    const loc = allLocations.find((l) => l.id === itemId);
    if (!cur || !loc) return false;
    const tier = tierOf(loc);
    return childrenOf(roomId).some((other) => {
      if (other.id === itemId || tierOf(other) !== tier) return false;
      const oSlot = map.get(other.id);
      return Boolean(oSlot && overlaps(cur, oSlot));
    });
  };

  function firstOverlapPair() {
    for (const f of floors) {
      const list = roomsOnFloor(f.id);
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          if (overlaps(plan.get(list[i].id), plan.get(list[j].id))) {
            return { a: list[i], b: list[j], floor: f };
          }
        }
      }
    }
    return null;
  }

  function firstStairOverlap() {
    for (const f of floors) {
      const list = stairsOnFloor(f.id);
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          if (overlaps(stairRect(list[i]), stairRect(list[j]))) {
            return { floor: f, index: i };
          }
        }
      }
    }
    return null;
  }

  function firstInteriorOverlap() {
    for (const r of rooms) {
      if (!plan.has(r.id)) continue;
      const kids = childrenOf(r.id);
      const map = effectiveRoomItems(r.id);
      for (let i = 0; i < kids.length; i++) {
        const a = kids[i];
        const sa = itemPlan.get(a.id);
        if (!sa || sa.unplaced || sa.x === null) continue;
        for (let j = i + 1; j < kids.length; j++) {
          const b = kids[j];
          const sb = itemPlan.get(b.id);
          if (!sb || sb.unplaced || sb.x === null) continue;
          if (tierOf(a) !== tierOf(b)) continue;
          if (overlaps(map.get(a.id), map.get(b.id))) {
            return { room: r, a, b };
          }
        }
      }
    }
    return null;
  }

  function updateConflictBanner() {
    if (insideRoomId && plan.has(insideRoomId)) {
      const r = rooms.find((rm) => rm.id === insideRoomId);
      const kids = childrenOf(insideRoomId);
      const map = effectiveRoomItems(insideRoomId);
      for (let i = 0; i < kids.length; i++) {
        for (let j = i + 1; j < kids.length; j++) {
          if (tierOf(kids[i]) !== tierOf(kids[j])) continue;
          const aSlot = map.get(kids[i].id);
          const bSlot = map.get(kids[j].id);
          if (aSlot && bSlot && overlaps(aSlot, bSlot)) {
            conflictNote.textContent = `${kids[i].name} and ${kids[j].name} overlap inside ${r.name}. Move or resize one before saving.`;
            conflictNote.hidden = false;
            return;
          }
        }
      }
      conflictNote.hidden = true;
      return;
    }

    const pair = firstOverlapPair();
    if (pair) {
      conflictNote.textContent = `${pair.a.name} and ${pair.b.name} overlap on ${pair.floor.name}. Move or resize one before saving.`;
      conflictNote.hidden = false;
      return;
    }
    const sPair = firstStairOverlap();
    if (sPair) {
      conflictNote.textContent = `Two staircases overlap on ${sPair.floor.name}. Move one before saving.`;
      conflictNote.hidden = false;
      return;
    }
    const iPair = firstInteriorOverlap();
    if (iPair) {
      conflictNote.textContent = `${iPair.a.name} and ${iPair.b.name} overlap inside ${iPair.room.name}.`;
      conflictNote.hidden = false;
      return;
    }
    conflictNote.hidden = true;
  }

  function updateStairWallGapsDom() {
    if (!gapLayer || insideRoomId) return;
    const here = roomsOnFloor(currentFloorId);
    const list = stairsOnFloor(currentFloorId);
    if (!here.length || !list.length) {
      fill(gapLayer);
      return;
    }
    const { stairGapH, stairGapV } = computeStairWallGaps(here, plan, list);
    const pctX = (v) => `${(v / GRID_W) * 100}%`;
    const pctY = (v) => `${(v / GRID_H) * 100}%`;
    const nodes = [];
    for (const key of stairGapH) {
      const [gx, gy] = key.split(",").map(Number);
      nodes.push(
        h("div", {
          class: "plan-door-gap stair-wall-gap",
          style: `left:${pctX(gx)};top:calc(${pctY(gy)} - 0.2rem);width:${pctX(1)};height:0.4rem;`,
          "aria-hidden": "true",
        }),
      );
    }
    for (const key of stairGapV) {
      const [gx, gy] = key.split(",").map(Number);
      nodes.push(
        h("div", {
          class: "plan-door-gap stair-wall-gap",
          style: `left:calc(${pctX(gx)} - 0.2rem);top:${pctY(gy)};width:0.4rem;height:${pctY(1)};`,
          "aria-hidden": "true",
        }),
      );
    }
    fill(gapLayer, nodes);
  }

  const refresh = () => {
    geo.forEach((fn) => fn());
    updateStairWallGapsDom();
    if (!insideRoomId && selectedRoomId && plan.has(selectedRoomId)) {
      const e = plan.get(selectedRoomId);
      if (activeWidthCtrl) activeWidthCtrl.set(e.w);
      if (activeLengthCtrl) activeLengthCtrl.set(e.h);
    }
    if (insideRoomId && selectedItemId) {
      const slot = effectiveRoomItems(insideRoomId).get(selectedItemId);
      if (slot) {
        if (activeItemWCtrl) activeItemWCtrl.set(slot.w);
        if (activeItemHCtrl) activeItemHCtrl.set(slot.h);
      }
    }
    updateConflictBanner();
  };

  function setRoomSize(id, nextW, nextH) {
    const e = plan.get(id);
    if (!e) return;
    const w = clamp(nextW, MIN_ROOM, GRID_W);
    const h2 = clamp(nextH, MIN_ROOM, GRID_H);
    const x = clamp(e.x, 0, GRID_W - w);
    const y = clamp(e.y, 0, GRID_H - h2);
    if (w === e.w && h2 === e.h && x === e.x && y === e.y) return;
    const prevCount = e.doors.length;
    history.push(snapshot());
    const updated = fixDoor({ ...e, x, y, w, h: h2 });
    plan.set(id, updated);
    clampItemsToRoom(id, w, h2);
    selectedDoorIdx = clamp(selectedDoorIdx, 0, updated.doors.length - 1);
    err.hidden = true;
    if (updated.doors.length !== prevCount) paint();
    else refresh();
  }

  function nudge(id, dx, dy, resize = false) {
    const e = plan.get(id);
    if (!e) return;
    const next = resize
      ? fixDoor({ ...e, w: clamp(e.w + dx, MIN_ROOM, GRID_W - e.x), h: clamp(e.h + dy, MIN_ROOM, GRID_H - e.y) })
      : { ...e, x: clamp(e.x + dx, 0, GRID_W - e.w), y: clamp(e.y + dy, 0, GRID_H - e.h) };
    if (next.x === e.x && next.y === e.y && next.w === e.w && next.h === e.h) return;
    const prevCount = e.doors.length;
    history.push(snapshot());
    plan.set(id, next);
    if (resize) clampItemsToRoom(id, next.w, next.h);
    selectedDoorIdx = clamp(selectedDoorIdx, 0, next.doors.length - 1);
    err.hidden = true;
    if (next.doors.length !== prevCount) paint();
    else refresh();
  }

  // ---------- room interior item actions ----------
  function nudgeInteriorItem(roomId, itemId, dx, dy, resize = false) {
    const e = plan.get(roomId);
    if (!e) return;
    const before = snapshot();
    const cur = ensureMaterializedSlot(roomId, itemId);
    const next = resize
      ? { ...cur, w: clamp(cur.w + dx, 1, e.w - cur.x), h: clamp(cur.h + dy, 1, e.h - cur.y) }
      : { ...cur, x: clamp(cur.x + dx, 0, e.w - cur.w), y: clamp(cur.y + dy, 0, e.h - cur.h) };
    if (next.x === cur.x && next.y === cur.y && next.w === cur.w && next.h === cur.h) return;
    history.push(before);
    itemPlan.set(itemId, next);
    err.hidden = true;
    refresh();
  }

  function setInteriorItemSize(roomId, itemId, nextW, nextH) {
    const e = plan.get(roomId);
    if (!e) return;
    const before = snapshot();
    const cur = ensureMaterializedSlot(roomId, itemId);
    const w = clamp(nextW, 1, e.w);
    const h2 = clamp(nextH, 1, e.h);
    const x = clamp(cur.x, 0, e.w - w);
    const y = clamp(cur.y, 0, e.h - h2);
    if (w === cur.w && h2 === cur.h && x === cur.x && y === cur.y) return;
    history.push(before);
    itemPlan.set(itemId, { ...cur, x, y, w, h: h2 });
    err.hidden = true;
    refresh();
  }

  function rotateInteriorItem(roomId, itemId) {
    const e = plan.get(roomId);
    if (!e) return;
    const before = snapshot();
    const cur = ensureMaterializedSlot(roomId, itemId);
    const nextRot = ((cur.rot || 0) + 90) % 360;
    // Swap w and h on 90° turn if the swapped footprint fits inside the room
    const canSwap = cur.w !== cur.h && cur.h <= e.w && cur.w <= e.h;
    const nw = canSwap ? cur.h : cur.w;
    const nh = canSwap ? cur.w : cur.h;
    const nx = clamp(cur.x, 0, e.w - nw);
    const ny = clamp(cur.y, 0, e.h - nh);
    history.push(before);
    itemPlan.set(itemId, { ...cur, x: nx, y: ny, w: nw, h: nh, rot: nextRot });
    err.hidden = true;
    refresh();
    refreshBar();
  }

  function resetInteriorItemAuto(itemId) {
    const cur = itemPlan.get(itemId);
    if (!cur) return;
    history.push(snapshot());
    itemPlan.set(itemId, { unplaced: false, x: null, y: null, w: null, h: null, rot: cur.rot || 0 });
    err.hidden = true;
    paint();
  }

  function hideInteriorItem(roomId, itemId) {
    history.push(snapshot());
    itemPlan.set(itemId, { unplaced: true, x: null, y: null, w: null, h: null, rot: 0 });
    if (selectedItemId === itemId) {
      const visible = [...effectiveRoomItems(roomId).keys()];
      selectedItemId = visible[0] || null;
    }
    err.hidden = true;
    paint();
  }

  function showInteriorItem(roomId, itemId) {
    const e = plan.get(roomId);
    const loc = allLocations.find((l) => l.id === itemId);
    if (!e || !loc) return;
    const def = defaultItemSize(loc, e.w, e.h);
    const map = effectiveRoomItems(roomId);
    const sameTierRects = childrenOf(roomId)
      .filter((c) => c.id !== itemId && tierOf(c) === tierOf(loc) && map.has(c.id))
      .map((c) => map.get(c.id));
    let placed = null;
    for (let y = 0; y + def.h <= e.h && !placed; y++) {
      for (let x = 0; x + def.w <= e.w && !placed; x++) {
        const cand = { x, y, w: def.w, h: def.h };
        if (!sameTierRects.some((r) => overlaps(r, cand))) placed = cand;
      }
    }
    if (!placed) placed = { x: 0, y: 0, w: def.w, h: def.h };
    history.push(snapshot());
    itemPlan.set(itemId, { unplaced: false, ...placed, rot: 0 });
    selectedItemId = itemId;
    err.hidden = true;
    paint();
  }

  async function submitAddInteriorItem(roomId) {
    if (!addItemForm || addItemForm.busy) return;
    const name = (addItemForm.name || "").trim();
    if (!name) return err.show("Please enter a name, for example Sofa, Study Table, or Top Shelf.");
    addItemForm.busy = true;
    paint();
    try {
      const created = await api.locations.create({
        name,
        parent_id: roomId,
        type: addItemForm.type,
        position: addItemForm.position,
      });
      allLocations.push(created);
      const e = plan.get(roomId);
      const def = defaultItemSize(created, e.w, e.h);
      const map = effectiveRoomItems(roomId);
      const sameTierRects = childrenOf(roomId)
        .filter((c) => c.id !== created.id && tierOf(c) === tierOf(created) && map.has(c.id))
        .map((c) => map.get(c.id));
      let spot = null;
      for (let y = 0; y + def.h <= e.h && !spot; y++) {
        for (let x = 0; x + def.w <= e.w && !spot; x++) {
          const cand = { x, y, w: def.w, h: def.h };
          if (!sameTierRects.some((r) => overlaps(r, cand))) spot = cand;
        }
      }
      if (!spot) spot = { x: 0, y: 0, w: def.w, h: def.h };
      itemPlan.set(created.id, { unplaced: false, ...spot, rot: 0 });
      selectedItemId = created.id;
      addItemForm = null;
      err.hidden = true;
      paint();
    } catch (ex) {
      if (addItemForm) addItemForm.busy = false;
      err.show(ex.message || String(ex));
      paint();
    }
  }

  async function deleteInteriorItem(room, item) {
    const ok = await confirmSheet(
      `Remove "${item.name}" from ${room.name}? This cannot be undone.`,
      { confirmLabel: "Remove it", danger: true },
    );
    if (!ok) return;
    try {
      await api.locations.remove(item.id);
      const idx = allLocations.findIndex((l) => l.id === item.id);
      if (idx >= 0) allLocations.splice(idx, 1);
      itemPlan.delete(item.id);
      history = history.map((snapText) => {
        const parsed = JSON.parse(snapText);
        if (Array.isArray(parsed.itemPlan)) {
          parsed.itemPlan = parsed.itemPlan.filter(([k]) => k !== item.id);
        }
        return JSON.stringify(parsed);
      });
      if (selectedItemId === item.id) {
        const visible = [...effectiveRoomItems(room.id).keys()];
        selectedItemId = visible[0] || null;
      }
      err.hidden = true;
      paint();
    } catch (ex) {
      err.show(ex.message || String(ex));
      paint();
    }
  }

  async function addUnderStairsShelf(roomId, zone) {
    try {
      const existingCount = childrenOf(roomId).filter((c) => /^Under-stairs Shelf/i.test(c.name)).length;
      const shelfName = existingCount ? `Under-stairs Shelf ${existingCount + 1}` : "Under-stairs Shelf";
      const created = await api.locations.create({
        name: shelfName,
        parent_id: roomId,
        type: "Shelf",
        position: "Floor",
        hint: "Tucked into the open space under the stairs",
      });
      allLocations.push(created);
      history.push(snapshot());
      itemPlan.set(created.id, {
        unplaced: false,
        x: zone.x,
        y: zone.y,
        w: zone.w,
        h: zone.h,
        rot: 0,
      });
      selectedItemId = created.id;
      addItemForm = null;
      err.hidden = true;
      paint();
    } catch (ex) {
      err.show(ex.message || String(ex));
      paint();
    }
  }

  function nudgeStair(idx, dx, dy) {
    const list = stairsOnFloor(currentFloorId);
    const cur = list[idx];
    if (!cur) return;
    const { w: sw, h: sh } = stairDims(cur.rot || 0);
    const nx = clamp(cur.x + dx, 0, GRID_W - sw);
    const ny = clamp(cur.y + dy, 0, GRID_H - sh);
    if (nx === cur.x && ny === cur.y) return;
    history.push(snapshot());
    const nextList = list.map((s, i) => (i === idx ? { ...s, x: nx, y: ny } : { ...s }));
    stairs.set(currentFloorId, nextList);
    err.hidden = true;
    refresh();
  }

  function rotateStair(idx) {
    const list = stairsOnFloor(currentFloorId);
    const cur = list[idx];
    if (!cur) return;
    const nextRot = ((cur.rot || 0) + 90) % 360;
    const { w: sw, h: sh } = stairDims(nextRot);
    const nx = clamp(cur.x, 0, GRID_W - sw);
    const ny = clamp(cur.y, 0, GRID_H - sh);
    history.push(snapshot());
    const nextList = list.map((s, i) => (i === idx ? { ...s, x: nx, y: ny, rot: nextRot } : { ...s }));
    stairs.set(currentFloorId, nextList);
    err.hidden = true;
    paint();
  }

  function addStair(direction) {
    const curList = stairsOnFloor(currentFloorId);
    if (curList.length >= 12) {
      return err.show("This floor already has the maximum number of staircases.");
    }
    const taken = [
      ...roomsOnFloor(currentFloorId).map((r) => plan.get(r.id)),
      ...curList.map(stairRect),
    ];
    const spot =
      findFreeSpot(taken, [[STAIRS_W, STAIRS_H]]) ||
      findFreeSpot(curList.map(stairRect), [[STAIRS_W, STAIRS_H]]) ||
      { x: 0, y: 0 };

    history.push(snapshot());
    const nextList = [...curList, { x: spot.x, y: spot.y, direction, rot: 0 }];
    stairs.set(currentFloorId, nextList);

    const linked = targetFloorForStair(floors, currentFloorId, direction);
    const opposite = direction === "up" ? "down" : "up";
    if (linked) {
      const linkedList = stairsOnFloor(linked.id);
      const alreadyHasOpposite = linkedList.some((s) => s.direction === opposite);
      const collides = linkedList.some((s) => overlaps(stairRect(s), { x: spot.x, y: spot.y, w: STAIRS_W, h: STAIRS_H }));
      if (!alreadyHasOpposite && !collides && linkedList.length < 12) {
        stairs.set(linked.id, [...linkedList, { x: spot.x, y: spot.y, direction: opposite, rot: 0 }]);
      }
    }

    selectedRoomId = null;
    selectedStairIdx = nextList.length - 1;
    err.hidden = true;
    paint();
  }

  function removeStair(idx) {
    const list = stairsOnFloor(currentFloorId);
    if (idx < 0 || idx >= list.length) return;
    history.push(snapshot());
    const nextList = list.filter((_, i) => i !== idx);
    stairs.set(currentFloorId, nextList);
    selectedStairIdx = nextList.length ? Math.min(idx, nextList.length - 1) : null;
    if (selectedStairIdx === null) {
      selectedRoomId = roomsOnFloor(currentFloorId)[0]?.id || null;
      selectedDoorIdx = 0;
    }
    err.hidden = true;
    paint();
  }

  function addDoor(roomId) {
    const e = plan.get(roomId);
    if (!e) return;
    const updated = addDoorToRoom(e);
    if (!updated) {
      return err.show("All four walls of this room are full. Make the room wider or longer to add more doors.");
    }
    history.push(snapshot());
    plan.set(roomId, updated);
    selectedDoorIdx = updated.doors.length - 1;
    err.hidden = true;
    paint();
  }

  function removeDoor(roomId, doorIdx) {
    const e = plan.get(roomId);
    if (!e || e.doors.length <= 1) return;
    history.push(snapshot());
    const remaining = e.doors.filter((_, i) => i !== doorIdx);
    const updated = fixDoor({ ...e, doors: remaining });
    plan.set(roomId, updated);
    selectedDoorIdx = clamp(doorIdx, 0, updated.doors.length - 1);
    err.hidden = true;
    paint();
  }

  function placeRoom(room) {
    const w = clamp(newWidth, MIN_ROOM, GRID_W);
    const h2 = clamp(newLength, MIN_ROOM, GRID_H);
    const taken = roomsOnFloor(currentFloorId).map((r) => plan.get(r.id));
    const spot = findFreeSpot(taken, [[w, h2]]) || { x: 0, y: 0, w, h: h2 };
    history.push(snapshot());
    plan.set(room.id, fixDoor({ floor_id: currentFloorId, x: spot.x, y: spot.y, w: spot.w, h: spot.h }));
    clampItemsToRoom(room.id, spot.w, spot.h);
    selectedRoomId = room.id;
    selectedDoorIdx = 0;
    selectedStairIdx = null;
    err.hidden = true;
    paint();
  }

  function unplaceRoom(id) {
    if (!plan.has(id)) return;
    history.push(snapshot());
    plan.delete(id);
    if (insideRoomId === id) insideRoomId = null;
    if (selectedRoomId === id) {
      selectedRoomId = roomsOnFloor(currentFloorId)[0]?.id || null;
      selectedDoorIdx = 0;
    }
    err.hidden = true;
    paint();
  }

  async function clearAllRooms() {
    if (!plan.size) return;
    const ok = await confirmSheet(
      "Clear all rooms off the map so you can place and size them yourself? Your rooms, cabinets, and items stay safe.",
      { confirmLabel: "Clear all rooms", danger: true },
    );
    if (!ok) return;
    history.push(snapshot());
    plan.clear();
    insideRoomId = null;
    selectedRoomId = null;
    selectedDoorIdx = 0;
    err.hidden = true;
    paint();
  }

  // ---------- pointer dragging (floor view & zoomed inside-room view; never rebuilds DOM mid-drag) ----------
  function beginDrag(ev, mode, targetObj, subIndex = 0) {
    if (ev.button !== undefined && ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();

    const inRoom = insideRoomId && plan.has(insideRoomId) ? plan.get(insideRoomId) : null;
    const gridCols = inRoom ? inRoom.w : GRID_W;
    const gridRows = inRoom ? inRoom.h : GRID_H;

    const box = planEl.getBoundingClientRect();
    const toUnits = (cx, cy) => ({
      x: ((cx - box.left) / box.width) * gridCols,
      y: ((cy - box.top) / box.height) * gridRows,
    });
    const start = toUnits(ev.clientX, ev.clientY);

    if (mode === "item-move" || mode === "item-resize") {
      if (selectedItemId !== targetObj.id) {
        selectedItemId = targetObj.id;
        refresh();
        refreshBar();
      }
    } else if (mode === "stairs") {
      if (selectedStairIdx !== subIndex || selectedRoomId !== null) {
        selectedRoomId = null;
        selectedStairIdx = subIndex;
        refresh();
        refreshBar();
      }
    } else if (targetObj && (selectedRoomId !== targetObj.id || (mode === "door" && selectedDoorIdx !== subIndex) || selectedStairIdx !== null)) {
      selectedRoomId = targetObj.id;
      selectedStairIdx = null;
      selectedDoorIdx = mode === "door" ? subIndex : clamp(selectedDoorIdx, 0, (plan.get(targetObj.id)?.doors?.length || 1) - 1);
      refresh();
      refreshBar();
    }

    const before = snapshot();
    const e0 =
      mode === "move" || mode === "resize" || mode === "door"
        ? JSON.parse(JSON.stringify(plan.get(targetObj.id)))
        : null;
    const item0 =
      (mode === "item-move" || mode === "item-resize") && insideRoomId
        ? ensureMaterializedSlot(insideRoomId, targetObj.id)
        : null;
    const curStairs0 = mode === "stairs" ? stairsOnFloor(currentFloorId).map((s) => ({ ...s })) : null;
    const s0 = mode === "stairs" && curStairs0[subIndex] ? { ...curStairs0[subIndex] } : null;
    let moved = false;

    const onMove = (m) => {
      if (m.pointerId !== ev.pointerId) return;
      const p = toUnits(m.clientX, m.clientY);
      const dx = Math.round(p.x - start.x);
      const dy = Math.round(p.y - start.y);
      if (mode === "move") {
        plan.set(targetObj.id, { ...e0, x: clamp(e0.x + dx, 0, GRID_W - e0.w), y: clamp(e0.y + dy, 0, GRID_H - e0.h) });
      } else if (mode === "resize") {
        const nw = clamp(e0.w + dx, MIN_ROOM, GRID_W - e0.x);
        const nh = clamp(e0.h + dy, MIN_ROOM, GRID_H - e0.y);
        plan.set(targetObj.id, fixDoor({ ...e0, w: nw, h: nh }));
        clampItemsToRoom(targetObj.id, nw, nh);
      } else if (mode === "door") {
        const localX = inRoom ? p.x : p.x - e0.x;
        const localY = inRoom ? p.y : p.y - e0.y;
        const near = [
          ["N", Math.abs(localY)],
          ["S", Math.abs(localY - e0.h)],
          ["W", Math.abs(localX)],
          ["E", Math.abs(localX - e0.w)],
        ].sort((a, b) => a[1] - b[1])[0][0];
        const doorObj = e0.doors[subIndex] || { side: near, offset: 0 };
        const dLen = doorSpanFor(doorObj, wallLength(e0, near));
        const along = near === "N" || near === "S" ? localX : localY;
        plan.set(targetObj.id, dragDoorTo(e0, subIndex, near, Math.round(along - dLen / 2)));
      } else if (mode === "item-move" && item0 && inRoom) {
        itemPlan.set(targetObj.id, {
          ...item0,
          x: clamp(item0.x + dx, 0, inRoom.w - item0.w),
          y: clamp(item0.y + dy, 0, inRoom.h - item0.h),
        });
      } else if (mode === "item-resize" && item0 && inRoom) {
        itemPlan.set(targetObj.id, {
          ...item0,
          w: clamp(item0.w + dx, 1, inRoom.w - item0.x),
          h: clamp(item0.h + dy, 1, inRoom.h - item0.y),
        });
      } else if (s0) {
        const { w: sw, h: sh } = stairDims(s0.rot || 0);
        const nextList = curStairs0.map((item, idx) =>
          idx === subIndex
            ? {
                ...s0,
                x: clamp(s0.x + dx, 0, GRID_W - sw),
                y: clamp(s0.y + dy, 0, GRID_H - sh),
              }
            : { ...item },
        );
        stairs.set(currentFloorId, nextList);
      }
      moved = moved || dx !== 0 || dy !== 0 || mode === "door";
      refresh();
    };
    const finish = (u, cancelled) => {
      if (u.pointerId !== ev.pointerId) return;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (!moved) return;
      if (cancelled) {
        restore(before);
      } else {
        history.push(before);
        err.hidden = true;
      }
      if (e0) {
        const curDoorsCount = plan.get(targetObj.id)?.doors?.length || 0;
        if (curDoorsCount !== e0.doors.length) {
          selectedDoorIdx = clamp(selectedDoorIdx, 0, Math.max(0, curDoorsCount - 1));
          paint();
          return;
        }
      }
      refresh();
      refreshBar();
    };
    const onUp = (u) => finish(u, false);
    const onCancel = (u) => finish(u, true);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  }

  function buildPayload(reset = false) {
    const positions = rooms.map((r) => {
      if (reset) return { id: r.id, unplaced: false, floor_id: null };
      if (!plan.has(r.id)) return { id: r.id, unplaced: true };
      const e = fixDoor(plan.get(r.id));
      return {
        id: r.id,
        unplaced: false,
        floor_id: e.floor_id,
        x: e.x,
        y: e.y,
        w: e.w,
        h: e.h,
        door_side: e.door_side,
        door_offset: e.door_offset,
        doors: e.doors,
      };
    });

    const containers = [];
    for (const r of rooms) {
      for (const c of childrenOf(r.id)) {
        if (reset) {
          containers.push({ id: c.id, unplaced: false, x: null, y: null, w: null, h: null, rot: 0 });
          continue;
        }
        const st = itemPlan.get(c.id);
        if (!st) continue;
        if (st.unplaced) {
          containers.push({ id: c.id, unplaced: true, rot: 0 });
        } else if (st.x === null) {
          containers.push({ id: c.id, unplaced: false, x: null, y: null, w: null, h: null, rot: st.rot || 0 });
        } else {
          containers.push({
            id: c.id,
            unplaced: false,
            x: st.x,
            y: st.y,
            w: st.w,
            h: st.h,
            rot: st.rot || 0,
          });
        }
      }
    }
    return { positions, containers };
  }

  // ---------- saving ----------
  async function save(reset = false) {
    if (!reset) {
      const overlap = firstOverlapPair();
      if (overlap) {
        insideRoomId = null;
        currentFloorId = overlap.floor.id;
        selectedRoomId = overlap.a.id;
        selectedStairIdx = null;
        paint();
        err.show(`${overlap.a.name} and ${overlap.b.name} overlap on ${overlap.floor.name}. Move or resize one before saving.`);
        return;
      }
      const sOverlap = firstStairOverlap();
      if (sOverlap) {
        insideRoomId = null;
        currentFloorId = sOverlap.floor.id;
        selectedRoomId = null;
        selectedStairIdx = sOverlap.index;
        paint();
        err.show(`Two staircases overlap on ${sOverlap.floor.name}. Move one before saving.`);
        return;
      }
      const iOverlap = firstInteriorOverlap();
      if (iOverlap) {
        currentFloorId = plan.get(iOverlap.room.id).floor_id;
        selectedRoomId = iOverlap.room.id;
        insideRoomId = iOverlap.room.id;
        selectedItemId = iOverlap.a.id;
        paint();
        err.show(`${iOverlap.a.name} and ${iOverlap.b.name} overlap inside ${iOverlap.room.name}. Move or resize one before saving.`);
        return;
      }
    } else {
      const ok = await confirmSheet(
        "Place all rooms and furniture back onto the map automatically?",
        { confirmLabel: "Reset map" },
      );
      if (!ok) return;
    }

    saving = true;
    err.hidden = true;
    refreshBar();
    try {
      const { positions, containers } = buildPayload(reset);
      await api.locations.saveMapLayout(positions, containers, getActiveHomeId());
      if (!virtualFloor) {
        for (const f of floors) {
          const nextStairs = reset ? [] : stairsOnFloor(f.id);
          const prevStairs = normalizeFloorStairs(f);
          if (JSON.stringify(nextStairs) !== JSON.stringify(prevStairs)) {
            Object.assign(f, await api.floors.update(f.id, { stairs: nextStairs }));
          }
        }
      }
      location.href = "index.html";
    } catch (ex) {
      saving = false;
      err.show(ex.message || String(ex));
      refreshBar();
    }
  }

  // ---------- floors ----------
  async function submitFloorForm() {
    const name = (floorForm.value || "").trim();
    if (!name) return err.show("Please type a name for the floor, for example First floor.");
    try {
      if (floorForm.mode === "rename") {
        Object.assign(floors.find((f) => f.id === currentFloorId), await api.floors.update(currentFloorId, { name }));
      } else {
        const isUp = floorForm.mode === "up";
        const level = isUp
          ? Math.max(...floors.map((f) => f.level)) + 1
          : Math.min(...floors.map((f) => f.level)) - 1;
        const created = await api.floors.create({ name, level }, getActiveHomeId());
        floors = [...floors, created].sort((a, b) => a.level - b.level || a.id - b.id);
        const neighbor = targetFloorForStair(floors, created.id, isUp ? "down" : "up");
        const incomingDir = isUp ? "up" : "down";
        const returnDir = isUp ? "down" : "up";
        const matchingFromNeighbor = neighbor
          ? stairsOnFloor(neighbor.id)
              .filter((s) => s.direction === incomingDir)
              .map((s) => ({ x: s.x, y: s.y, direction: returnDir, rot: s.rot || 0 }))
          : [];
        stairs.set(created.id, matchingFromNeighbor);
        currentFloorId = created.id;
        insideRoomId = null;
        selectedRoomId = null;
        selectedStairIdx = matchingFromNeighbor.length ? 0 : null;
      }
      floorForm = null;
      err.hidden = true;
      paint();
    } catch (ex) {
      err.show(ex.message || String(ex));
    }
  }

  async function removeFloor() {
    const floor = floors.find((f) => f.id === currentFloorId);
    if (roomsOnFloor(floor.id).length) {
      return err.show("This floor still has rooms on the map. Remove them from the map or move them to another floor first.");
    }
    if (floors.length < 2) return err.show("A home needs at least one floor.");
    if (!(await confirmSheet(`Remove the floor "${floor.name}"?`, { confirmLabel: "Remove floor", danger: true }))) return;
    try {
      const { positions, containers } = buildPayload(false);
      await api.locations.saveMapLayout(positions, containers, getActiveHomeId());
      await api.floors.remove(floor.id);
      floors = floors.filter((f) => f.id !== floor.id);
      stairs.delete(floor.id);
      insideRoomId = null;
      currentFloorId = defaultFloorId();
      selectedRoomId = roomsOnFloor(currentFloorId)[0]?.id || null;
      selectedDoorIdx = 0;
      selectedStairIdx = null;
      err.hidden = true;
      paint();
    } catch (ex) {
      err.show(ex.message || String(ex));
    }
  }

  function moveToFloor(id, floorId) {
    const e = plan.get(id);
    if (!e || e.floor_id === floorId) return;
    const taken = roomsOnFloor(floorId).map((r) => plan.get(r.id));
    const spot = findFreeSpot(taken, [[e.w, e.h]]) || { x: 0, y: 0, w: e.w, h: e.h };
    history.push(snapshot());
    plan.set(id, fixDoor({ ...e, ...spot, floor_id: floorId }));
    currentFloorId = floorId;
    selectedStairIdx = null;
    err.hidden = true;
    paint();
  }

  // ---------- shared Door Controls block (used in both Floor View and Inside-Room View) ----------
  function buildDoorsSection(room, e) {
    const doorIdx = clamp(selectedDoorIdx, 0, e.doors.length - 1);
    selectedDoorIdx = doorIdx;
    const activeDoor = e.doors[doorIdx];
    const wLen = wallLength(e, activeDoor.side);
    const activeWidth = doorSpanFor(activeDoor, wLen);
    const canAddMoreDoors = Boolean(addDoorToRoom(e));

    const addDoorBtn = button("Add another door", {
      small: true,
      iconName: "plus",
      onclick: () => addDoor(room.id),
    });
    addDoorBtn.disabled = !canAddMoreDoors;

    const doorSelector =
      e.doors.length > 1
        ? h(
            "div",
            { class: "map-door-picker" },
            pillGroup(
              e.doors.map((d, idx) => ({
                key: String(idx),
                label: `Door ${idx + 1} (${SIDES.find((s) => s.key === d.side)?.label || d.side})`,
              })),
              String(doorIdx),
              (val) => {
                selectedDoorIdx = Number(val);
                refresh();
                refreshBar();
              },
            ),
            button(`Remove door ${doorIdx + 1}`, {
              small: true,
              danger: true,
              iconName: "trash",
              onclick: () => removeDoor(room.id, doorIdx),
            }),
          )
        : null;

    const widthChoices = DOOR_WIDTHS.filter((dw) => dw.key <= wLen || dw.key === activeWidth).map((dw) => ({
      key: String(dw.key),
      label: dw.label,
    }));

    const widthPicker =
      widthChoices.length > 1
        ? h(
            "div",
            { class: "map-door-width" },
            h("span", { class: "muted small" }, "Door size:"),
            pillGroup(widthChoices, String(activeWidth), (val) => {
              const cur = plan.get(room.id);
              const updated = setDoorWidth(cur, doorIdx, Number(val));
              if (!updated) {
                err.show("That wall does not have enough free space for a wider door.");
                paint();
                return;
              }
              history.push(snapshot());
              plan.set(room.id, updated);
              err.hidden = true;
              refresh();
              refreshBar();
            }),
          )
        : null;

    const slidePad = h(
      "div",
      { class: "row-actions" },
      button("← Slide door", {
        small: true,
        onclick: () => {
          const cur = plan.get(room.id);
          const next = slideDoorAlongWall(cur, doorIdx, -1);
          if (JSON.stringify(next.doors) === JSON.stringify(cur.doors)) return;
          history.push(snapshot());
          plan.set(room.id, next);
          err.hidden = true;
          refresh();
        },
      }),
      button("Slide door →", {
        small: true,
        onclick: () => {
          const cur = plan.get(room.id);
          const next = slideDoorAlongWall(cur, doorIdx, 1);
          if (JSON.stringify(next.doors) === JSON.stringify(cur.doors)) return;
          history.push(snapshot());
          plan.set(room.id, next);
          err.hidden = true;
          refresh();
        },
      }),
    );

    return h(
      "div",
      { class: "field map-doors-section" },
      h(
        "div",
        { class: "map-inspector-head" },
        h("span", { class: "label" }, e.doors.length > 1 ? `Doors (${e.doors.length}) — editing Door ${doorIdx + 1}` : "Doors"),
        addDoorBtn,
      ),
      doorSelector,
      pillGroup(SIDES, activeDoor.side, (side) => {
        const cur = plan.get(room.id);
        const updated = setDoorWall(cur, doorIdx, side);
        if (!updated) {
          err.show("That wall does not have enough room for another door. Make the room larger or pick another wall.");
          paint();
          return;
        }
        history.push(snapshot());
        plan.set(room.id, updated);
        err.hidden = true;
        refresh();
        refreshBar();
      }),
      widthPicker,
      slidePad,
    );
  }

  // ---------- 2D Floor Grid Canvas ----------
  function cabinetMarkers(room) {
    const cabs = childrenOf(room.id).filter((c) => !itemPlan.get(c.id)?.unplaced);
    if (!cabs.length) return null;
    const row = (position, cls) => {
      const group = cabs.filter((c) => (c.position || "Floor") === position);
      return group.length
        ? h(
            "div",
            { class: `plan-cabs ${cls}`, "aria-hidden": "true" },
            group.slice(0, 8).map(() => h("span", { class: "plan-cab" })),
          )
        : null;
    };
    return [row("Loft", "loft"), row("Wall", "wall"), row("Floor", "floor")];
  }

  function buildGridCanvas(here) {
    geo = [];
    const curStairs = stairsOnFloor(currentFloorId);
    const pctX = (v) => `${(v / GRID_W) * 100}%`;
    const pctY = (v) => `${(v / GRID_H) * 100}%`;
    const place = (el, x, y, w, h2) => {
      el.style.left = pctX(x);
      el.style.top = pctY(y);
      if (w !== undefined) el.style.width = pctX(w);
      if (h2 !== undefined) el.style.height = pctY(h2);
    };

    planEl = h("div", {
      class: "plan plan-flat arranging",
      style: `aspect-ratio:${GRID_W} / ${GRID_H};background-size:${100 / GRID_W}% ${100 / GRID_H}%;`,
    });

    if (!here.length && !curStairs.length) {
      planEl.append(
        h(
          "div",
          { class: "plan-empty-hint" },
          "Empty floor grid — pick a room below to place it with the width and length you want.",
        ),
      );
    }

    for (const room of here) {
      const dimBadge = h("span", { class: "plan-room-dim" }, "");
      const label = h(
        "div",
        { class: "plan-room-inner" },
        h("span", { class: "plan-room-name" }, room.name),
        dimBadge,
        codeChip(room.code),
        cabinetMarkers(room),
      );
      const el = h(
        "div",
        {
          "data-room": String(room.id),
          class: "plan-room",
          tabindex: "0",
          role: "group",
          "aria-label": `${room.name}. Drag to move. Arrow keys move; Shift + Arrow keys resize.`,
          onpointerdown: (ev) => beginDrag(ev, "move", room),
          onfocus: () => {
            if (selectedRoomId !== room.id || selectedStairIdx !== null) {
              selectedRoomId = room.id;
              selectedDoorIdx = 0;
              selectedStairIdx = null;
              refresh();
              refreshBar();
            }
          },
          onkeydown: (ev) => {
            const keys = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
            if (!keys[ev.key]) return;
            ev.preventDefault();
            nudge(room.id, ...keys[ev.key], ev.shiftKey);
          },
        },
        label,
      );
      const resize = h(
        "button",
        {
          type: "button",
          class: "plan-resize",
          "aria-label": `Drag to resize ${room.name}`,
          onpointerdown: (ev) => beginDrag(ev, "resize", room),
        },
        "↘",
      );
      el.append(resize);
      planEl.append(el);

      const initialDoors = plan.get(room.id)?.doors || [{ side: "S", offset: 0 }];
      const doorDomList = initialDoors.map((_, dIdx) => {
        const doorTitle = initialDoors.length > 1 ? `Door ${dIdx + 1}` : "Door";
        const gap = h("div", { class: "plan-door-gap", "aria-hidden": "true" });
        const door = h("div", { class: "plan-door", "aria-hidden": "true" }, h("div", { class: "plan-door-glyph", html: DOOR_SVG }));
        const handle = h(
          "button",
          {
            type: "button",
            class: "plan-door-handle",
            "aria-label": `Drag to move ${doorTitle.toLowerCase()} of ${room.name}`,
            onpointerdown: (ev) => beginDrag(ev, "door", room, dIdx),
            onclick: () => {
              selectedRoomId = room.id;
              selectedStairIdx = null;
              selectedDoorIdx = dIdx;
              refresh();
              refreshBar();
            },
          },
          doorTitle,
        );
        planEl.append(gap, door, handle);
        return { gap, door, handle, dIdx };
      });

      geo.push(() => {
        const e = plan.get(room.id);
        if (!e) return;
        place(el, e.x, e.y, e.w, e.h);
        dimBadge.textContent = `${e.w} × ${e.h}`;
        const sel = room.id === selectedRoomId && selectedStairIdx === null;
        el.classList.toggle("selected", sel);
        el.classList.toggle("conflict", hasConflict(room.id));
        el.classList.toggle("narrow", e.w < 6 || e.h < 5);
        resize.hidden = !sel;

        for (const item of doorDomList) {
          const d = e.doors[item.dIdx];
          if (!d) {
            item.gap.hidden = true;
            item.door.hidden = true;
            item.handle.hidden = true;
            continue;
          }
          item.gap.hidden = false;
          item.door.hidden = false;
          const c = doorCenterFor(e, d);
          const dLen = c.len;
          const side = d.side;
          const horizontal = side === "N" || side === "S";
          if (horizontal) {
            item.gap.style.height = "0.4rem";
            item.gap.style.width = pctX(dLen);
            item.gap.style.top = `calc(${pctY(c.y)} - ${side === "S" ? "0.3rem" : "0.05rem"})`;
            item.gap.style.left = pctX(e.x + d.offset);
          } else {
            item.gap.style.width = "0.4rem";
            item.gap.style.height = pctY(dLen);
            item.gap.style.top = pctY(e.y + d.offset);
            item.gap.style.left = `calc(${pctX(c.x)} - ${side === "E" ? "0.3rem" : "0.05rem"})`;
          }
          const bx = side === "E" ? e.x + e.w - dLen : side === "W" ? e.x : e.x + d.offset;
          const by = side === "S" ? e.y + e.h - dLen : side === "N" ? e.y : e.y + d.offset;
          place(item.door, bx, by, dLen, dLen);
          item.door.firstChild.style.transform = `rotate(${{ S: 0, W: 90, N: 180, E: 270 }[side]}deg)`;
          item.handle.style.left = pctX(c.x);
          item.handle.style.top = pctY(c.y);
          item.handle.textContent = e.doors.length > 1 ? `Door ${item.dIdx + 1}` : "Door";
          item.handle.classList.toggle("active-door", sel && item.dIdx === selectedDoorIdx);
          item.handle.hidden = !sel;
        }
      });
    }

    gapLayer = h("div", { class: "plan-stair-gaps-layer", "aria-hidden": "true" });
    planEl.append(gapLayer);

    curStairs.forEach((initStair, sIdx) => {
      const badge = h("span", { class: "plan-stairs-tag" }, "");
      const glyphEl = h("div", { class: "plan-stairs-glyph", html: stairsSvgFor(initStair.rot || 0) });
      const stairsEl = h(
        "div",
        {
          class: "plan-stairs",
          tabindex: "0",
          role: "group",
          onpointerdown: (ev) => beginDrag(ev, "stairs", null, sIdx),
          onfocus: () => {
            if (selectedStairIdx !== sIdx || selectedRoomId !== null) {
              selectedRoomId = null;
              selectedStairIdx = sIdx;
              refresh();
              refreshBar();
            }
          },
          onkeydown: (ev) => {
            if (ev.key === "r" || ev.key === "R") {
              ev.preventDefault();
              rotateStair(sIdx);
              return;
            }
            const keys = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
            if (!keys[ev.key]) return;
            ev.preventDefault();
            nudgeStair(sIdx, ...keys[ev.key]);
          },
        },
        glyphEl,
        badge,
      );
      planEl.append(stairsEl);

      geo.push(() => {
        const s = stairsOnFloor(currentFloorId)[sIdx];
        stairsEl.hidden = !s;
        if (!s) return;
        const { w: sw, h: sh } = stairDims(s.rot || 0);
        place(stairsEl, s.x, s.y, sw, sh);
        const target = targetFloorForStair(floors, currentFloorId, s.direction);
        const arrow = s.direction === "down" ? "↓" : "↑";
        const headingArrow = STAIR_HEADING_ARROWS[s.rot || 0] || "↑";
        const shortLabel = target
          ? `${arrow} ${target.name} (${headingArrow})`
          : s.direction === "down"
            ? `↓ Down (${headingArrow})`
            : `↑ Up (${headingArrow})`;
        badge.textContent = shortLabel;
        stairsEl.setAttribute("aria-label", `Stairs ${shortLabel}. Drag or use arrow keys to move, press R to rotate.`);
        stairsEl.classList.toggle("selected", selectedStairIdx === sIdx && selectedRoomId === null);
        stairsEl.classList.toggle("stair-down", s.direction === "down");
        stairsEl.classList.toggle("stair-up", s.direction !== "down");
        stairsEl.classList.toggle("conflict", hasStairConflict(currentFloorId, sIdx));
      });
    });

    refresh();
    return planEl;
  }

  // ---------- Zoomed 2D Inside-Room Canvas (doors, shelves, tables, sofas, beds, wardrobes) ----------
  function buildInsideRoomCanvas(room) {
    geo = [];
    gapLayer = null;
    const e = plan.get(room.id);
    const pctX = (v) => `${(v / e.w) * 100}%`;
    const pctY = (v) => `${(v / e.h) * 100}%`;
    const place = (el, x, y, w, h2) => {
      el.style.left = pctX(x);
      el.style.top = pctY(y);
      if (w !== undefined) el.style.width = pctX(w);
      if (h2 !== undefined) el.style.height = pctY(h2);
    };

    planEl = h("div", {
      class: "plan plan-flat plan-room-zoom arranging",
      style: `aspect-ratio:${e.w} / ${e.h};background-size:${100 / e.w}% ${100 / e.h}%;`,
    });

    // Show any staircase footprint overlapping this room:
    // - Low entry steps (or sunken "down" stairs) as blocked ghost area
    // - High end of "up" stairs as usable open under-stairs space for a shelf/cabinet!
    const overlappingStairs = stairsOnFloor(e.floor_id).filter((st) => overlaps(e, stairRect(st)));
    for (const st of overlappingStairs) {
      const keepout = stairEntryKeepoutRect(st);
      if (keepout && overlaps(e, keepout)) {
        const sx0 = Math.max(0, keepout.x - e.x);
        const sy0 = Math.max(0, keepout.y - e.y);
        const sw = Math.min(e.w, keepout.x + keepout.w - e.x) - sx0;
        const sh = Math.min(e.h, keepout.y + keepout.h - e.y) - sy0;
        const stGhost = h(
          "div",
          { class: "plan-room-stair-ghost", "aria-hidden": "true" },
          h("span", {}, st.direction === "down" ? "↓ Stairs" : "↑ Stairs"),
        );
        place(stGhost, sx0, sy0, sw, sh);
        planEl.append(stGhost);
      }
      const freeRect = underStairsFreeRect(st);
      if (freeRect && overlaps(e, freeRect)) {
        const fx0 = Math.max(0, freeRect.x - e.x);
        const fy0 = Math.max(0, freeRect.y - e.y);
        const fw = Math.min(e.w, freeRect.x + freeRect.w - e.x) - fx0;
        const fh = Math.min(e.h, freeRect.y + freeRect.h - e.y) - fy0;
        const freeZoneEl = h(
          "div",
          { class: "plan-room-understair-zone", "aria-hidden": "true" },
          h("span", {}, "Under-stairs space"),
        );
        place(freeZoneEl, fx0, fy0, fw, fh);
        planEl.append(freeZoneEl);
      }
    }

    // Room doors around the perimeter (draggable right here too!)
    const initialDoors = e.doors || [{ side: "S", offset: 0 }];
    const doorDomList = initialDoors.map((_, dIdx) => {
      const doorTitle = initialDoors.length > 1 ? `Door ${dIdx + 1}` : "Door";
      const gap = h("div", { class: "plan-door-gap", "aria-hidden": "true" });
      const door = h("div", { class: "plan-door", "aria-hidden": "true" }, h("div", { class: "plan-door-glyph", html: DOOR_SVG }));
      const handle = h(
        "button",
        {
          type: "button",
          class: "plan-door-handle",
          "aria-label": `Drag to move ${doorTitle.toLowerCase()} of ${room.name}`,
          onpointerdown: (ev) => beginDrag(ev, "door", room, dIdx),
          onclick: () => {
            selectedDoorIdx = dIdx;
            refresh();
            refreshBar();
          },
        },
        doorTitle,
      );
      planEl.append(gap, door, handle);
      return { gap, door, handle, dIdx };
    });

    const visibleItems = childrenOf(room.id).filter((c) => !itemPlan.get(c.id)?.unplaced);
    if (!visibleItems.length) {
      planEl.append(
        h(
          "div",
          { class: "plan-empty-hint" },
          `No shelves or furniture placed inside ${room.name} yet — tap "+ Add shelf / furniture" below.`,
        ),
      );
    }

    for (const item of visibleItems) {
      const dimText = h("span", { class: "plan-furn-meta" }, "");
      const tier = tierOf(item);
      const el = h(
        "div",
        {
          "data-furn": String(item.id),
          class: `plan-furn tier-${tier.toLowerCase()}`,
          tabindex: "0",
          role: "group",
          onpointerdown: (ev) => beginDrag(ev, "item-move", item),
          onfocus: () => {
            if (selectedItemId !== item.id) {
              selectedItemId = item.id;
              refresh();
              refreshBar();
            }
          },
          onkeydown: (ev) => {
            if (ev.key === "r" || ev.key === "R") {
              ev.preventDefault();
              rotateInteriorItem(room.id, item.id);
              return;
            }
            if (ev.key === "Delete" || ev.key === "Backspace") {
              ev.preventDefault();
              deleteInteriorItem(room, item);
              return;
            }
            const keys = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
            if (!keys[ev.key]) return;
            ev.preventDefault();
            nudgeInteriorItem(room.id, item.id, ...keys[ev.key], ev.shiftKey);
          },
        },
        h(
          "div",
          { class: "plan-furn-inner" },
          h("span", { class: "plan-furn-head" }, icon(locationIconName(item), 18), h("span", { class: "plan-furn-name" }, item.name)),
          dimText,
        ),
      );

      const resizeBtn = h(
        "button",
        {
          type: "button",
          class: "plan-resize",
          "aria-label": `Drag to resize ${item.name}`,
          onpointerdown: (ev) => beginDrag(ev, "item-resize", item),
        },
        "↘",
      );
      el.append(resizeBtn);
      planEl.append(el);

      geo.push(() => {
        const map = effectiveRoomItems(room.id);
        const slot = map.get(item.id);
        el.hidden = !slot;
        if (!slot) return;
        place(el, slot.x, slot.y, slot.w, slot.h);
        const arrow = FACING_ARROWS[slot.rot || 0] || "↓";
        const tierBadge = tier !== "Floor" ? ` · ${tier}` : "";
        dimText.textContent = `${slot.w}×${slot.h} ${arrow}${tierBadge}`;
        el.setAttribute(
          "aria-label",
          `${item.name} (${item.type || "Cabinet"}, ${slot.w} by ${slot.h}). Drag or arrow keys to move, Shift+Arrows to resize, R to rotate.`,
        );
        const isSel = selectedItemId === item.id;
        el.classList.toggle("selected", isSel);
        el.classList.toggle("conflict", hasItemConflict(room.id, item.id, map));
        el.classList.toggle("compact", slot.w < 2 || slot.h < 2);
        resizeBtn.hidden = !isSel;
      });
    }

    geo.push(() => {
      const curRoom = plan.get(room.id);
      if (!curRoom) return;
      for (const dItem of doorDomList) {
        const d = curRoom.doors[dItem.dIdx];
        if (!d) {
          dItem.gap.hidden = true;
          dItem.door.hidden = true;
          dItem.handle.hidden = true;
          continue;
        }
        dItem.gap.hidden = false;
        dItem.door.hidden = false;
        dItem.handle.hidden = false;
        const dLen = doorSpanFor(d, wallLength(curRoom, d.side));
        const side = d.side;
        const cx = side === "N" || side === "S" ? d.offset + dLen / 2 : side === "W" ? 0 : curRoom.w;
        const cy = side === "W" || side === "E" ? d.offset + dLen / 2 : side === "N" ? 0 : curRoom.h;
        if (side === "N" || side === "S") {
          dItem.gap.style.height = "0.45rem";
          dItem.gap.style.width = pctX(dLen);
          dItem.gap.style.top = side === "N" ? "-0.26rem" : "calc(100% - 0.18rem)";
          dItem.gap.style.left = pctX(d.offset);
        } else {
          dItem.gap.style.width = "0.45rem";
          dItem.gap.style.height = pctY(dLen);
          dItem.gap.style.top = pctY(d.offset);
          dItem.gap.style.left = side === "W" ? "-0.26rem" : "calc(100% - 0.18rem)";
        }
        const bx = side === "E" ? curRoom.w - dLen : side === "W" ? 0 : d.offset;
        const by = side === "S" ? curRoom.h - dLen : side === "N" ? 0 : d.offset;
        place(dItem.door, bx, by, dLen, Math.min(curRoom.h, dLen));
        dItem.door.firstChild.style.transform = `rotate(${{ S: 0, W: 90, N: 180, E: 270 }[side]}deg)`;
        dItem.handle.style.left = pctX(cx);
        dItem.handle.style.top = pctY(cy);
        dItem.handle.textContent = curRoom.doors.length > 1 ? `Door ${dItem.dIdx + 1}` : "Door";
        dItem.handle.classList.toggle("active-door", dItem.dIdx === selectedDoorIdx);
      }
    });

    refresh();
    return planEl;
  }

  // ---------- inspector & placement controls ----------
  function refreshBar() {
    activeWidthCtrl = null;
    activeLengthCtrl = null;
    activeItemWCtrl = null;
    activeItemHCtrl = null;

    const undoBtn = button("Undo", {
      small: true,
      onclick: () => {
        restore(history.pop());
        selectedDoorIdx = 0;
        if (insideRoomId && !plan.has(insideRoomId)) insideRoomId = null;
        if (selectedStairIdx !== null && !stairsOnFloor(currentFloorId)[selectedStairIdx]) {
          selectedStairIdx = null;
        }
        err.hidden = true;
        paint();
      },
    });
    undoBtn.disabled = !history.length;

    const saveBtn = button(saving ? "Saving map…" : "Save map", {
      primary: true,
      iconName: "save",
      iconOnly: true,
      onclick: () => save(false),
    });
    saveBtn.disabled = saving;
    fill(canvasActionsSlot, saveBtn);

    // ---------- INSIDE-ROOM INSPECTOR ----------
    if (insideRoomId && plan.has(insideRoomId)) {
      const room = rooms.find((r) => r.id === insideRoomId);
      const e = plan.get(room.id);
      const kids = childrenOf(room.id);
      const effMap = effectiveRoomItems(room.id);
      const visibleKids = kids.filter((c) => effMap.has(c.id));
      const hiddenKids = kids.filter((c) => itemPlan.get(c.id)?.unplaced);

      if (!selectedItemId || !effMap.has(selectedItemId)) {
        selectedItemId = visibleKids[0]?.id || null;
      }

      const itemPills =
        visibleKids.length > 0
          ? h(
              "div",
              { class: "pills map-stairs-pills", role: "group", "aria-label": `Items inside ${room.name}` },
              visibleKids.map((c) =>
                h(
                  "button",
                  {
                    type: "button",
                    class: "pill pill-compact",
                    "aria-pressed": String(c.id === selectedItemId),
                    onclick: () => {
                      selectedItemId = c.id;
                      refresh();
                      refreshBar();
                    },
                  },
                  `${c.name} (${c.type || c.position || "Item"})`,
                ),
              ),
            )
          : null;

      let itemInspector = null;
      const selItem = selectedItemId ? visibleKids.find((c) => c.id === selectedItemId) : null;
      const selSlot = selItem ? effMap.get(selItem.id) : null;

      if (selItem && selSlot) {
        activeItemWCtrl = sizeControl("Width", "furn-width", selSlot.w, 1, e.w, (w) =>
          setInteriorItemSize(room.id, selItem.id, w, effectiveRoomItems(room.id).get(selItem.id).h),
        );
        activeItemHCtrl = sizeControl("Depth", "furn-depth", selSlot.h, 1, e.h, (h2) =>
          setInteriorItemSize(room.id, selItem.id, effectiveRoomItems(room.id).get(selItem.id).w, h2),
        );

        const movePad = [
          ["↑ Up", 0, -1],
          ["← Left", -1, 0],
          ["→ Right", 1, 0],
          ["↓ Down", 0, 1],
        ].map(([label, dx, dy]) => button(label, { small: true, onclick: () => nudgeInteriorItem(room.id, selItem.id, dx, dy, false) }));

        const isAuto = itemPlan.get(selItem.id)?.x === null;

        itemInspector = h(
          "div",
          { class: "card map-inspector" },
          h(
            "div",
            { class: "map-inspector-head" },
            h(
              "div",
              { class: "map-inspector-title" },
              icon(locationIconName(selItem), 20),
              h("strong", {}, selItem.name),
              codeChip(selItem.code),
              h("span", { class: "muted small" }, `${selItem.type || "Cabinet"} · ${tierOf(selItem)}`),
            ),
            h(
              "div",
              { class: "row-actions" },
              button("Edit details", { href: `edit.html?place=${selItem.id}`, small: true, iconName: "edit" }),
              button(selItem.model ? "3D look: " + selItem.model.name : "3D look", {
                small: true,
                iconName: "sofa",
                onclick: () =>
                  openModelPicker(selItem, (updated) => {
                    const at = allLocations.findIndex((l) => l.id === selItem.id);
                    if (at >= 0) allLocations[at] = { ...allLocations[at], ...updated };
                    refresh();
                  }),
              }),
              button("Hide from map", { small: true, iconName: "minus", onclick: () => hideInteriorItem(room.id, selItem.id) }),
              button("Remove", {
                small: true,
                danger: true,
                iconName: "trash",
                onclick: () => deleteInteriorItem(room, selItem),
              }),
            ),
          ),
          h(
            "div",
            { class: "row-actions" },
            button("Rotate 90°", {
              small: true,
              iconName: "rotateRight",
              onclick: () => rotateInteriorItem(room.id, selItem.id),
            }),
            h("span", { class: "muted small" }, FACING_LABELS[selSlot.rot || 0]),
            !isAuto
              ? button("Auto-place", {
                  small: true,
                  onclick: () => resetInteriorItemAuto(selItem.id),
                })
              : h("span", { class: "muted small" }, "(Auto-placed)"),
          ),
          h("div", { class: "dim-grid" }, activeItemWCtrl.element, activeItemHCtrl.element),
          h("div", { class: "plan-pad", "aria-label": `Move ${selItem.name}` }, movePad),
        );
      }

      const addFormCard = addItemForm
        ? h(
            "form",
            {
              class: "card map-add-furn-form",
              onsubmit: (ev) => {
                ev.preventDefault();
                submitAddInteriorItem(room.id);
              },
            },
            h("strong", {}, `Add shelf or furniture in ${room.name}`),
            h(
              "div",
              { class: "field" },
              h("span", { class: "label" }, "What kind is it?"),
              pillGroup(
                QUICK_FURNITURE_TYPES.map((t) => ({ key: t, label: t })),
                addItemForm.type,
                (t) => {
                  const prevDefault = addItemForm.type;
                  addItemForm.type = t;
                  if (!addItemForm.name || addItemForm.name === prevDefault) addItemForm.name = t;
                  if (FLOOR_ONLY_TYPES.includes(t) && addItemForm.position !== "Floor") {
                    addItemForm.position = "Floor";
                  }
                  paint();
                },
              ),
            ),
            h(
              "div",
              { class: "field" },
              h("span", { class: "label" }, "Where in the room?"),
              pillGroup(ITEM_POSITIONS, addItemForm.position, (pos) => {
                addItemForm.position = pos;
                paint();
              }),
            ),
            h(
              "div",
              { class: "field" },
              h("label", { class: "label", for: "new-furn-name" }, "Name"),
              h("input", {
                id: "new-furn-name",
                type: "text",
                maxlength: "80",
                value: addItemForm.name,
                placeholder: `e.g. ${addItemForm.type}`,
                oninput: (ev) => {
                  addItemForm.name = ev.target.value;
                },
              }),
            ),
            h(
              "div",
              { class: "row-actions" },
              button(addItemForm.busy ? "Adding…" : `Add to ${room.name}`, {
                type: "submit",
                primary: true,
                small: true,
                iconName: "plus",
              }),
              button("Cancel", {
                small: true,
                onclick: () => {
                  addItemForm = null;
                  paint();
                },
              }),
            ),
          )
        : null;

      const hiddenCard =
        hiddenKids.length > 0
          ? h(
              "div",
              { class: "card map-unplaced-card" },
              h("strong", {}, `Hidden from ${room.name} map (${hiddenKids.length})`),
              h(
                "div",
                { class: "map-unplaced-list" },
                hiddenKids.map((c) =>
                  h(
                    "div",
                    { class: "map-unplaced-row" },
                    thumb(c, { size: 40, fallback: locationIconName(c) }),
                    h(
                      "div",
                      { class: "map-unplaced-text" },
                      h("div", { class: "map-unplaced-name" }, c.name, " ", codeChip(c.code)),
                      h("div", { class: "muted small" }, `${c.type || "Cabinet"} · ${tierOf(c)}`),
                    ),
                    h(
                      "div",
                      { class: "row-actions" },
                      button("Show in room", {
                        primary: true,
                        small: true,
                        iconName: "plus",
                        onclick: () => showInteriorItem(room.id, c.id),
                      }),
                      button("Remove", {
                        small: true,
                        danger: true,
                        iconName: "trash",
                        onclick: () => deleteInteriorItem(room, c),
                      }),
                    ),
                  ),
                ),
              ),
            )
          : null;

      const underZones = freeUnderStairsZones(room.id);
      const floorItemRects = visibleKids.filter((c) => tierOf(c) === "Floor").map((c) => effMap.get(c.id));
      const openUnderZone = underZones.find((z) => !floorItemRects.some((r) => r && overlaps(r, z))) || null;

      fill(
        barSlot,
        h(
          "div",
          { class: "row-actions map-quick-bar" },
          button("Back to floor map", {
            small: true,
            iconName: "back",
            onclick: () => {
              insideRoomId = null;
              addItemForm = null;
              paint();
            },
          }),
          button("Add shelf / furniture", {
            small: true,
            primary: !addItemForm,
            iconName: "plus",
            onclick: () => {
              addItemForm = { type: "Shelf", position: "Floor", name: "Shelf", busy: false };
              paint();
            },
          }),
          openUnderZone
            ? button("Add shelf under stairs", {
                small: true,
                iconName: "shelf",
                onclick: () => addUnderStairsShelf(room.id, openUnderZone),
              })
            : null,
          undoBtn,
        ),
        addFormCard,
        itemPills,
        itemInspector,
        h("div", { class: "card map-inspector" }, buildDoorsSection(room, e)),
        hiddenCard,
        h(
          "div",
          { class: "actions" },
          button("Done with room", {
            onclick: () => {
              insideRoomId = null;
              addItemForm = null;
              paint();
            },
          }),
        ),
      );
      return;
    }

    // ---------- FLOOR VIEW INSPECTOR ----------
    const sel =
      selectedStairIdx === null && selectedRoomId && plan.get(selectedRoomId)?.floor_id === currentFloorId
        ? rooms.find((r) => r.id === selectedRoomId)
        : null;
    const e = sel ? plan.get(sel.id) : null;
    const floor = floors.find((f) => f.id === currentFloorId) || floors[0];
    const loose = unplacedRooms();
    const curStairs = stairsOnFloor(currentFloorId);
    const activeStair = selectedStairIdx !== null ? curStairs[selectedStairIdx] || null : null;

    const clearBtn = button("Clear all rooms", {
      small: true,
      danger: true,
      iconName: "trash",
      onclick: clearAllRooms,
    });
    clearBtn.disabled = !plan.size;

    let selectedCard = null;
    if (sel && e) {
      activeWidthCtrl = sizeControl("Width", "room-width", e.w, MIN_ROOM, GRID_W, (w) => setRoomSize(sel.id, w, plan.get(sel.id).h));
      activeLengthCtrl = sizeControl("Length", "room-length", e.h, MIN_ROOM, GRID_H, (h2) => setRoomSize(sel.id, plan.get(sel.id).w, h2));

      const movePad = [
        ["↑ Up", 0, -1],
        ["← Left", -1, 0],
        ["→ Right", 1, 0],
        ["↓ Down", 0, 1],
      ].map(([label, dx, dy]) => button(label, { small: true, onclick: () => nudge(sel.id, dx, dy, false) }));

      const roomKidsCount = childrenOf(sel.id).length;

      const floorSelect =
        !virtualFloor && floors.length > 1
          ? h(
              "div",
              { class: "field" },
              h("label", { for: "plan-floor-select" }, `Move ${sel.name} to another floor`),
              h(
                "select",
                {
                  id: "plan-floor-select",
                  class: "plan-floor-select",
                  onchange: (ev) => moveToFloor(sel.id, Number(ev.target.value)),
                },
                floors.map((f) =>
                  h("option", { value: String(f.id), selected: f.id === e.floor_id ? true : null }, f.name),
                ),
              ),
            )
          : null;

      selectedCard = h(
        "div",
        { class: "card map-inspector" },
        h(
          "div",
          { class: "map-inspector-head" },
          h("div", { class: "map-inspector-title" }, h("strong", {}, sel.name), codeChip(sel.code)),
          button("Remove from map", { small: true, iconName: "minus", onclick: () => unplaceRoom(sel.id) }),
        ),
        button(
          `Arrange inside ${sel.name} (shelves, tables, sofas · ${roomKidsCount})`,
          {
            primary: true,
            small: true,
            iconName: "shelf",
            onclick: () => {
              insideRoomId = sel.id;
              selectedItemId = childrenOf(sel.id).find((c) => !itemPlan.get(c.id)?.unplaced)?.id || null;
              addItemForm = null;
              paint();
            },
          },
        ),
        h("div", { class: "dim-grid" }, activeWidthCtrl.element, activeLengthCtrl.element),
        h("div", { class: "plan-pad", "aria-label": "Move the room" }, movePad),
        buildDoorsSection(sel, e),
        floorSelect,
      );
    } else if (activeStair) {
      const sIdx = selectedStairIdx;
      const target = targetFloorForStair(floors, currentFloorId, activeStair.direction);
      const destNote = target
        ? `Connects ${floor.name} ${activeStair.direction === "down" ? "down to" : "up to"} ${target.name}.`
        : activeStair.direction === "down"
          ? `No floor below ${floor.name} yet — use "Add a floor below" above to connect it.`
          : `No floor above ${floor.name} yet — use "Add a floor above" above to connect it.`;

      const stairMovePad = [
        ["↑ Up", 0, -1],
        ["← Left", -1, 0],
        ["→ Right", 1, 0],
        ["↓ Down", 0, 1],
      ].map(([label, dx, dy]) => button(label, { small: true, onclick: () => nudgeStair(sIdx, dx, dy) }));

      const stairRot = activeStair.rot || 0;
      const { w: sw, h: sh } = stairDims(stairRot);
      selectedCard = h(
        "div",
        { class: "card map-inspector" },
        h(
          "div",
          { class: "map-inspector-head" },
          h(
            "div",
            { class: "map-inspector-title" },
            h("strong", {}, activeStair.direction === "down" ? "Stairs going down ↓" : "Stairs going up ↑"),
            h("span", { class: "muted small" }, `${sw} × ${sh}`),
          ),
          button("Remove stairs", { small: true, danger: true, iconName: "trash", onclick: () => removeStair(sIdx) }),
        ),
        h("p", { class: "muted small", style: "margin:0;" }, destNote),
        activeStair.direction === "up"
          ? h(
              "p",
              { class: "muted small", style: "margin:0;" },
              "Tip: the raised upper half of upward stairs has open space underneath — arrange inside the room to tuck a shelf under the stairs.",
            )
          : null,
        h(
          "div",
          { class: "row-actions" },
          button("Rotate stairs 90°", {
            small: true,
            iconName: "rotateRight",
            onclick: () => rotateStair(sIdx),
          }),
          h("span", { class: "muted small" }, STAIR_HEADING_LABELS[stairRot] || STAIR_HEADING_LABELS[0]),
        ),
        h(
          "div",
          { class: "field" },
          h("span", { class: "label" }, "Direction from this floor"),
          pillGroup(STAIR_DIRECTIONS, activeStair.direction, (dir) => {
            history.push(snapshot());
            const nextList = stairsOnFloor(currentFloorId).map((s, i) => (i === sIdx ? { ...s, direction: dir } : { ...s }));
            stairs.set(currentFloorId, nextList);
            err.hidden = true;
            refresh();
            refreshBar();
          }),
        ),
        h("div", { class: "plan-pad", "aria-label": "Move the stairs" }, stairMovePad),
      );
    }

    const stairsListBar =
      curStairs.length > 0
        ? h(
            "div",
            { class: "pills map-stairs-pills", role: "group", "aria-label": "Stairs on this floor" },
            curStairs.map((st, idx) => {
              const target = targetFloorForStair(floors, currentFloorId, st.direction);
              const arrow = st.direction === "down" ? "↓" : "↑";
              const txt = target ? `Stairs ${arrow} ${target.name}` : `Stairs ${arrow} ${st.direction === "down" ? "down" : "up"}`;
              return h(
                "button",
                {
                  type: "button",
                  class: "pill pill-compact",
                  "aria-pressed": String(selectedStairIdx === idx && selectedRoomId === null),
                  onclick: () => {
                    selectedRoomId = null;
                    selectedStairIdx = idx;
                    refresh();
                    refreshBar();
                  },
                },
                txt,
              );
            }),
          )
        : null;

    const newWCtrl = sizeControl("Width for next room", "new-room-width", newWidth, MIN_ROOM, GRID_W, (v) => { newWidth = v; });
    const newLCtrl = sizeControl("Length for next room", "new-room-length", newLength, MIN_ROOM, GRID_H, (v) => { newLength = v; });

    const unplacedCard = h(
      "div",
      { class: "card map-unplaced-card" },
      h(
        "div",
        { class: "map-inspector-head" },
        h("strong", {}, loose.length ? `Rooms not on map (${loose.length})` : "All rooms are placed on the map"),
        button("Add a new room", { href: "add.html?mode=room", small: true, iconName: "plus" }),
      ),
      loose.length
        ? [
            h("div", { class: "dim-grid" }, newWCtrl.element, newLCtrl.element),
            h(
              "div",
              { class: "map-unplaced-list" },
              loose.map((room) =>
                h(
                  "div",
                  { class: "map-unplaced-row" },
                  thumb(room, { size: 42, fallback: locationIconName(room) }),
                  h(
                    "div",
                    { class: "map-unplaced-text" },
                    h("div", { class: "map-unplaced-name" }, room.name, " ", codeChip(room.code)),
                    h("div", { class: "muted small" }, plural(room.item_count || 0, "item")),
                  ),
                  button(`Place on ${floor.name}`, {
                    primary: true,
                    small: true,
                    iconName: "plus",
                    onclick: () => {
                      newWidth = newWCtrl.get();
                      newLength = newLCtrl.get();
                      placeRoom(room);
                    },
                  }),
                ),
              ),
            ),
          ]
        : null,
    );

    fill(
      barSlot,
      h(
        "div",
        { class: "row-actions map-quick-bar" },
        clearBtn,
        button("Add stairs up ↑", {
          small: true,
          iconName: "plus",
          onclick: () => addStair("up"),
        }),
        button("Add stairs down ↓", {
          small: true,
          iconName: "plus",
          onclick: () => addStair("down"),
        }),
        undoBtn,
      ),
      stairsListBar,
      selectedCard,
      unplacedCard,
      h(
        "div",
        { class: "actions" },
        button("Reset to automatic", { onclick: () => save(true) }),
        button("Cancel", { href: "index.html" }),
      ),
    );
  }

  function floorCard() {
    const tabs = h(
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
              insideRoomId = null;
              currentFloorId = f.id;
              selectedRoomId = roomsOnFloor(f.id)[0]?.id || null;
              selectedDoorIdx = 0;
              selectedStairIdx = selectedRoomId ? null : (stairsOnFloor(f.id).length ? 0 : null);
              paint();
            },
          },
          f.name,
        ),
      ),
    );
    const tools = !virtualFloor
      ? h(
          "div",
          { class: "row-actions" },
          button("Add a floor above", { small: true, onclick: () => { floorForm = { mode: "up", value: "" }; paint(); } }),
          button("Add a floor below", { small: true, onclick: () => { floorForm = { mode: "down", value: "" }; paint(); } }),
          button("Rename this floor", { small: true, onclick: () => { floorForm = { mode: "rename", value: floors.find((f) => f.id === currentFloorId).name }; paint(); } }),
          button("Remove this floor", { small: true, danger: true, onclick: removeFloor }),
        )
      : null;
    const form = floorForm
      ? h(
          "form",
          { class: "plan-floor-form", onsubmit: (ev) => { ev.preventDefault(); submitFloorForm(); } },
          h("label", { for: "floor-name" }, floorForm.mode === "rename" ? "New name for this floor" : "Name of the new floor"),
          h("input", {
            id: "floor-name",
            type: "text",
            maxlength: "40",
            value: floorForm.value,
            autocomplete: "off",
            placeholder: "e.g. First floor",
            oninput: (ev) => { floorForm.value = ev.target.value; },
          }),
          h(
            "div",
            { class: "row-actions" },
            button("Save floor", { small: true, primary: true, type: "submit" }),
            button("Cancel", { small: true, onclick: () => { floorForm = null; paint(); } }),
          ),
        )
      : null;
    return h("section", { class: "card map-floors-card" }, tabs, tools, form);
  }

  function paint() {
    if (insideRoomId && plan.has(insideRoomId)) {
      const room = rooms.find((r) => r.id === insideRoomId);
      const e = plan.get(room.id);
      refreshBar();
      fill(
        main,
        err,
        conflictNote,
        h(
          "section",
          { class: "card map-canvas-card" },
          h(
            "div",
            { class: "map-inspector-head" },
            h("div", { class: "map-inspector-title" }, h("strong", {}, `Inside ${room.name}`), codeChip(room.code)),
            h("span", { class: "muted small" }, `Room grid: ${e.w} × ${e.h} squares`),
          ),
          h(
            "div",
            { class: "map-canvas-toolbar" },
            h("p", { class: "muted small map-grid-caption" }, "Drag shelves, tables, sofas, or doors — or use the buttons below."),
            canvasActionsSlot,
          ),
          buildInsideRoomCanvas(room),
        ),
        barSlot,
      );
      return;
    }

    const here = roomsOnFloor(currentFloorId);
    refreshBar();
    fill(
      main,
      err,
      conflictNote,
      floorCard(),
      h(
        "section",
        { class: "card map-canvas-card" },
        h(
          "div",
          { class: "map-canvas-toolbar" },
          h(
            "p",
            { class: "muted small map-grid-caption" },
            `Grid: ${GRID_W} × ${GRID_H} units — drag rooms, doors, or stairs, or tap a room to arrange inside it.`,
          ),
          canvasActionsSlot,
        ),
        buildGridCanvas(here),
      ),
      barSlot,
    );
  }

  paint();
}

load();
window.addEventListener("fmi-home-changed", () => load());
