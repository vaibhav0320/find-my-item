// Dedicated 2D floor-plan editor (map.html).
// - Clear all rooms (or remove individual rooms) from the map canvas without deleting your saved rooms or items.
// - Place existing rooms onto any floor with exact Width x Length inputs, or drag/resize freely on the 40 x 28 grid.
// - Add multiple doors per room and upward / downward stairs per floor.
// - Rooms and stairs never snap back mid-drag; overlaps are highlighted visually and checked only when saving.
import { api } from "./api.js?v=5";
import {
  DOOR_SVG,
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
  computeStairWallGaps,
  doorCenterFor,
  doorWidthForWall,
  dragDoorTo,
  findFreeSpot,
  fixDoor,
  normalizeFloorStairs,
  overlaps,
  setDoorWall,
  slideDoorAlongWall,
  targetFloorForStair,
  wallLength,
} from "./minimap.js?v=5";
import {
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
  pillGroup,
  plural,
  showError,
  thumb,
} from "./ui.js?v=5";

const { main } = mountShell({ title: "Edit map", backHref: "index.html", activeTab: "home" });

const STAIR_DIRECTIONS = [
  { key: "up", label: "↑ Going up" },
  { key: "down", label: "↓ Going down" },
];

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
      api.locations.list(),
      api.floors.list().catch(() => []),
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

  let plan = computeLayout(rooms, defaultFloorId());
  let stairs = new Map(floors.map((f) => [f.id, normalizeFloorStairs(f)]));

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

  const err = errorBox();
  const conflictNote = h("div", { class: "notice map-overlap-hint", role: "status", hidden: true });
  const barSlot = h("div", {});

  const snapshot = () => JSON.stringify({ plan: [...plan], stairs: [...stairs] });
  const restore = (text) => {
    const s = JSON.parse(text);
    plan = new Map(s.plan.map(([k, v]) => [k, fixDoor(v)]));
    stairs = new Map(s.stairs.map(([k, v]) => [k, Array.isArray(v) ? v.map((st) => ({ ...st })) : []]));
  };

  const stairRect = (st) => ({ x: st.x, y: st.y, w: STAIRS_W, h: STAIRS_H });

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

  function updateConflictBanner() {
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
    conflictNote.hidden = true;
  }

  function updateStairWallGapsDom() {
    if (!gapLayer) return;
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
    if (selectedRoomId && plan.has(selectedRoomId)) {
      const e = plan.get(selectedRoomId);
      if (activeWidthCtrl) activeWidthCtrl.set(e.w);
      if (activeLengthCtrl) activeLengthCtrl.set(e.h);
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
    selectedDoorIdx = clamp(selectedDoorIdx, 0, next.doors.length - 1);
    err.hidden = true;
    if (next.doors.length !== prevCount) paint();
    else refresh();
  }

  function nudgeStair(idx, dx, dy) {
    const list = stairsOnFloor(currentFloorId);
    const cur = list[idx];
    if (!cur) return;
    const nx = clamp(cur.x + dx, 0, GRID_W - STAIRS_W);
    const ny = clamp(cur.y + dy, 0, GRID_H - STAIRS_H);
    if (nx === cur.x && ny === cur.y) return;
    history.push(snapshot());
    const nextList = list.map((s, i) => (i === idx ? { ...s, x: nx, y: ny } : { ...s }));
    stairs.set(currentFloorId, nextList);
    err.hidden = true;
    refresh();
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
    const nextList = [...curList, { x: spot.x, y: spot.y, direction }];
    stairs.set(currentFloorId, nextList);

    // Also place the matching opposite-direction stairs on the connected floor when free & not yet present
    const linked = targetFloorForStair(floors, currentFloorId, direction);
    const opposite = direction === "up" ? "down" : "up";
    if (linked) {
      const linkedList = stairsOnFloor(linked.id);
      const alreadyHasOpposite = linkedList.some((s) => s.direction === opposite);
      const collides = linkedList.some((s) => overlaps(stairRect(s), { x: spot.x, y: spot.y, w: STAIRS_W, h: STAIRS_H }));
      if (!alreadyHasOpposite && !collides && linkedList.length < 12) {
        stairs.set(linked.id, [...linkedList, { x: spot.x, y: spot.y, direction: opposite }]);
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
    selectedRoomId = null;
    selectedDoorIdx = 0;
    err.hidden = true;
    paint();
  }

  // ---------- pointer dragging (never rebuilds DOM mid-drag) ----------
  function beginDrag(ev, mode, room, subIndex = 0) {
    if (ev.button !== undefined && ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const box = planEl.getBoundingClientRect();
    const toUnits = (cx, cy) => ({
      x: ((cx - box.left) / box.width) * GRID_W,
      y: ((cy - box.top) / box.height) * GRID_H,
    });
    const start = toUnits(ev.clientX, ev.clientY);

    if (mode === "stairs") {
      if (selectedStairIdx !== subIndex || selectedRoomId !== null) {
        selectedRoomId = null;
        selectedStairIdx = subIndex;
        refresh();
        refreshBar();
      }
    } else if (room && (selectedRoomId !== room.id || (mode === "door" && selectedDoorIdx !== subIndex) || selectedStairIdx !== null)) {
      selectedRoomId = room.id;
      selectedStairIdx = null;
      selectedDoorIdx = mode === "door" ? subIndex : clamp(selectedDoorIdx, 0, (plan.get(room.id)?.doors?.length || 1) - 1);
      refresh();
      refreshBar();
    }

    const before = snapshot();
    const e0 = room ? JSON.parse(JSON.stringify(plan.get(room.id))) : null;
    const curStairs0 = mode === "stairs" ? stairsOnFloor(currentFloorId).map((s) => ({ ...s })) : null;
    const s0 = mode === "stairs" && curStairs0[subIndex] ? { ...curStairs0[subIndex] } : null;
    let moved = false;

    const onMove = (m) => {
      if (m.pointerId !== ev.pointerId) return;
      const p = toUnits(m.clientX, m.clientY);
      const dx = Math.round(p.x - start.x);
      const dy = Math.round(p.y - start.y);
      if (mode === "move") {
        plan.set(room.id, { ...e0, x: clamp(e0.x + dx, 0, GRID_W - e0.w), y: clamp(e0.y + dy, 0, GRID_H - e0.h) });
      } else if (mode === "resize") {
        plan.set(
          room.id,
          fixDoor({ ...e0, w: clamp(e0.w + dx, MIN_ROOM, GRID_W - e0.x), h: clamp(e0.h + dy, MIN_ROOM, GRID_H - e0.y) }),
        );
      } else if (mode === "door") {
        const near = [
          ["N", Math.abs(p.y - e0.y)],
          ["S", Math.abs(p.y - (e0.y + e0.h))],
          ["W", Math.abs(p.x - e0.x)],
          ["E", Math.abs(p.x - (e0.x + e0.w))],
        ].sort((a, b) => a[1] - b[1])[0][0];
        const dLen = doorWidthForWall(wallLength(e0, near));
        const along = near === "N" || near === "S" ? p.x - e0.x : p.y - e0.y;
        plan.set(room.id, dragDoorTo(e0, subIndex, near, Math.round(along - dLen / 2)));
      } else if (s0) {
        const nextList = curStairs0.map((item, idx) =>
          idx === subIndex
            ? {
                ...s0,
                x: clamp(s0.x + dx, 0, GRID_W - STAIRS_W),
                y: clamp(s0.y + dy, 0, GRID_H - STAIRS_H),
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
      const curDoorsCount = room ? plan.get(room.id)?.doors?.length || 0 : 0;
      const startDoorsCount = e0 ? e0.doors.length : 0;
      if (room && curDoorsCount !== startDoorsCount) {
        selectedDoorIdx = clamp(selectedDoorIdx, 0, Math.max(0, curDoorsCount - 1));
        paint();
        return;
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

  // ---------- saving ----------
  async function save(reset = false) {
    if (!reset) {
      const overlap = firstOverlapPair();
      if (overlap) {
        currentFloorId = overlap.floor.id;
        selectedRoomId = overlap.a.id;
        selectedStairIdx = null;
        paint();
        err.show(`${overlap.a.name} and ${overlap.b.name} overlap on ${overlap.floor.name}. Move or resize one before saving.`);
        return;
      }
      const sOverlap = firstStairOverlap();
      if (sOverlap) {
        currentFloorId = sOverlap.floor.id;
        selectedRoomId = null;
        selectedStairIdx = sOverlap.index;
        paint();
        err.show(`Two staircases overlap on ${sOverlap.floor.name}. Move one before saving.`);
        return;
      }
    } else {
      const ok = await confirmSheet(
        "Place all rooms back onto the map automatically?",
        { confirmLabel: "Reset map" },
      );
      if (!ok) return;
    }

    saving = true;
    err.hidden = true;
    refreshBar();
    try {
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
      await api.locations.saveMapLayout(positions);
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
        const created = await api.floors.create({ name, level });
        floors = [...floors, created].sort((a, b) => a.level - b.level || a.id - b.id);
        // Carry over matching return stairs if the adjacent floor already has stairs leading to this new floor
        const neighbor = targetFloorForStair(floors, created.id, isUp ? "down" : "up");
        const incomingDir = isUp ? "up" : "down";
        const returnDir = isUp ? "down" : "up";
        const matchingFromNeighbor = neighbor
          ? stairsOnFloor(neighbor.id).filter((s) => s.direction === incomingDir).map((s) => ({ x: s.x, y: s.y, direction: returnDir }))
          : [];
        stairs.set(created.id, matchingFromNeighbor);
        currentFloorId = created.id;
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
      const positions = rooms.map((r) => {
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
      await api.locations.saveMapLayout(positions);
      await api.floors.remove(floor.id);
      floors = floors.filter((f) => f.id !== floor.id);
      stairs.delete(floor.id);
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

  // ---------- 2D grid canvas ----------
  function cabinetMarkers(room) {
    const cabs = childrenOf(room.id);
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

    curStairs.forEach((_, sIdx) => {
      const badge = h("span", { class: "plan-stairs-tag" }, "");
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
            const keys = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
            if (!keys[ev.key]) return;
            ev.preventDefault();
            nudgeStair(sIdx, ...keys[ev.key]);
          },
        },
        h("div", { class: "plan-stairs-glyph", html: STAIRS_SVG }),
        badge,
      );
      planEl.append(stairsEl);

      geo.push(() => {
        const s = stairsOnFloor(currentFloorId)[sIdx];
        stairsEl.hidden = !s;
        if (!s) return;
        place(stairsEl, s.x, s.y, STAIRS_W, STAIRS_H);
        const target = targetFloorForStair(floors, currentFloorId, s.direction);
        const arrow = s.direction === "down" ? "↓" : "↑";
        const shortLabel = target ? `${arrow} ${target.name}` : s.direction === "down" ? "↓ Down" : "↑ Up";
        badge.textContent = shortLabel;
        stairsEl.setAttribute("aria-label", `Stairs ${shortLabel}. Drag or use arrow keys to move.`);
        stairsEl.classList.toggle("selected", selectedStairIdx === sIdx && selectedRoomId === null);
        stairsEl.classList.toggle("stair-down", s.direction === "down");
        stairsEl.classList.toggle("stair-up", s.direction !== "down");
        stairsEl.classList.toggle("conflict", hasStairConflict(currentFloorId, sIdx));
      });
    });

    refresh();
    return planEl;
  }

  // ---------- inspector & room placement controls ----------
  function refreshBar() {
    activeWidthCtrl = null;
    activeLengthCtrl = null;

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

    const undoBtn = button("Undo", {
      small: true,
      onclick: () => {
        restore(history.pop());
        selectedDoorIdx = 0;
        if (selectedStairIdx !== null && !stairsOnFloor(currentFloorId)[selectedStairIdx]) {
          selectedStairIdx = null;
        }
        err.hidden = true;
        paint();
      },
    });
    undoBtn.disabled = !history.length;

    let selectedCard = null;
    if (sel && e) {
      const doorIdx = clamp(selectedDoorIdx, 0, e.doors.length - 1);
      selectedDoorIdx = doorIdx;
      const activeDoor = e.doors[doorIdx];
      const canAddMoreDoors = Boolean(addDoorToRoom(e));

      activeWidthCtrl = sizeControl("Width", "room-width", e.w, MIN_ROOM, GRID_W, (w) => setRoomSize(sel.id, w, plan.get(sel.id).h));
      activeLengthCtrl = sizeControl("Length", "room-length", e.h, MIN_ROOM, GRID_H, (h2) => setRoomSize(sel.id, plan.get(sel.id).w, h2));

      const movePad = [
        ["↑ Up", 0, -1],
        ["← Left", -1, 0],
        ["→ Right", 1, 0],
        ["↓ Down", 0, 1],
      ].map(([label, dx, dy]) => button(label, { small: true, onclick: () => nudge(sel.id, dx, dy, false) }));

      const addDoorBtn = button("Add another door", {
        small: true,
        iconName: "plus",
        onclick: () => addDoor(sel.id),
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
                onclick: () => removeDoor(sel.id, doorIdx),
              }),
            )
          : null;

      const slidePad = h(
        "div",
        { class: "row-actions" },
        button("← Slide door", {
          small: true,
          onclick: () => {
            const cur = plan.get(sel.id);
            const next = slideDoorAlongWall(cur, doorIdx, -1);
            if (JSON.stringify(next.doors) === JSON.stringify(cur.doors)) return;
            history.push(snapshot());
            plan.set(sel.id, next);
            err.hidden = true;
            refresh();
          },
        }),
        button("Slide door →", {
          small: true,
          onclick: () => {
            const cur = plan.get(sel.id);
            const next = slideDoorAlongWall(cur, doorIdx, 1);
            if (JSON.stringify(next.doors) === JSON.stringify(cur.doors)) return;
            history.push(snapshot());
            plan.set(sel.id, next);
            err.hidden = true;
            refresh();
          },
        }),
      );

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
        h("div", { class: "dim-grid" }, activeWidthCtrl.element, activeLengthCtrl.element),
        h("div", { class: "plan-pad", "aria-label": "Move the room" }, movePad),
        h(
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
            const cur = plan.get(sel.id);
            const updated = setDoorWall(cur, doorIdx, side);
            if (!updated) {
              err.show("That wall does not have enough room for another door. Make the room larger or pick another wall.");
              paint();
              return;
            }
            history.push(snapshot());
            plan.set(sel.id, updated);
            err.hidden = true;
            refresh();
            refreshBar();
          }),
          slidePad,
        ),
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
          ),
          button("Remove stairs", { small: true, danger: true, iconName: "trash", onclick: () => removeStair(sIdx) }),
        ),
        h("p", { class: "muted small", style: "margin:0;" }, destNote),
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

    const saveBtn = button(saving ? "Saving…" : "Save map", {
      primary: true,
      onclick: () => save(false),
    });
    saveBtn.disabled = saving;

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
        saveBtn,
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
        h("p", { class: "muted small map-grid-caption" }, `Grid: ${GRID_W} × ${GRID_H} units — drag rooms, doors, or stairs, or use the buttons below.`),
        buildGridCanvas(here),
      ),
      barSlot,
    );
  }

  paint();
}

load();
