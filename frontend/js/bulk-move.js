import { api } from "./api.js?v=15";
import {
  button, confirmSheet, emptyState, errorBox, h, mountShell, params, pillGroup, plural, showError, thumb, fill } from "./ui.js?v=15";
import { getActiveHomeId, homeById, homeScope, loadHomes } from "./homes.js?v=15";
import { placePicker } from "./placepicker.js?v=15";

const fromNone = params.get("from") === "none";
const fromId = !fromNone ? (Number(params.get("from")) || null) : null; // place the items are in now
const toId = Number(params.get("to")) || null; // place they should go to
// Coming from Search: a hand-picked list of items (?items=3,5,8). No source place is needed.
const pickedIds = (params.get("items") || "").split(",").map(Number).filter(Boolean);
const picked = pickedIds.length > 0;
const { main } = mountShell({
  title: "Move items",
  backHref: picked ? "search.html" : fromId || toId ? `location.html?id=${fromId || toId}` : "add.html",
  activeTab: "add",
});

const SCOPES = [
  { key: "here", label: "Only things kept right there" },
  { key: "all", label: "Everything inside it too" },
];

let homes = [];
let locations = [];
let allLocations = [];
let byId = new Map();
let destCrossHome = false;
let destHomeId = getActiveHomeId();
let items = [];
let selected = new Set();
let sourceId = null;
let sourceUnplaced = false;
let recursive = picked; // picked items can come from anywhere, so always show where each one is
let loadToken = 0; // ignore answers from an older choice of place

const placeName = (id) => {
  const names = [];
  for (let cur = byId.get(id); cur; cur = byId.get(cur.parent_id)) names.unshift(cur.name);
  return names.join(" › ");
};

const listBox = h("div", {});
const actionBoxTop = h("div", { class: "bulk-move-bar bulk-move-bar-top no-print" });
const actionBoxDock = h("div", { class: "bulk-move-bar bulk-move-bar-dock no-print", hidden: true });
const err = errorBox();
const appEl = document.querySelector(".app");
let destPicker;
const destPickerSlot = h("div", {});

function mountDock() {
  const nav = document.getElementById("nav");
  if (!nav || actionBoxDock.parentElement === appEl) return;
  appEl.insertBefore(actionBoxDock, nav);
}

function tearDownDock() {
  actionBoxDock.remove();
  actionBoxDock.hidden = true;
}

// ---------- items list ----------
async function loadItems() {
  const token = ++loadToken;
  selected = new Set();
  if (!sourceId && !sourceUnplaced) { items = []; renderList(); renderAction(); return; }
  fill(listBox, h("p", { class: "muted" }, "Loading…"));
  try {
    const found = sourceUnplaced
      ? await api.items.list({ unplaced: true, ...homeScope() })
      : await api.locations.items(sourceId, recursive);
    if (token !== loadToken) return;
    items = found;
  } catch (ex) {
    if (token !== loadToken) return;
    items = [];
    fill(listBox, h("div", { class: "notice error", role: "alert" }, ex.message));
    renderAction();
    return;
  }
  renderList();
  renderAction();
}

async function loadPicked() {
  fill(listBox, h("p", { class: "muted" }, "Loading…"));
  try {
    items = await api.items.list({ ids: pickedIds.join(",") });
    selected = new Set(items.map((i) => i.id)); // everything chosen in Search starts ticked
  } catch (ex) {
    items = [];
    fill(listBox, h("div", { class: "notice error", role: "alert" }, ex.message));
    renderAction();
    return;
  }
  renderList();
  renderAction();
}

function checkRow(item) {
  const box = h("input", { type: "checkbox", "aria-label": `Move ${item.name}` });
  box.checked = selected.has(item.id);
  box.addEventListener("change", () => {
    if (box.checked) selected.add(item.id); else selected.delete(item.id);
    renderAction();
  });
  const pathText = item.location_path?.length
    ? item.location_path.map((p) => p.name).join(" › ")
    : "No place assigned yet";
  return h(
    "label",
    { class: "check-row" },
    box,
    thumb(item, { size: 48, fallback: "camera" }),
    h("div", { class: "row-text" },
      h("div", { class: "row-title" }, item.name, item.quantity > 1 ? h("span", { class: "muted" }, ` × ${item.quantity}`) : null),
      recursive ? h("div", { class: "muted small" }, pathText) : null),
  );
}

function renderList() {
  if (!picked && !sourceId && !sourceUnplaced) {
    fill(listBox, h("p", { class: "muted" }, "Choose where the items are now, above."));
    return;
  }
  if (!items.length) {
    fill(listBox, emptyState(
      picked ? "Those items could not be found. They may have been removed."
        : sourceUnplaced ? "There are no items without a place right now."
        : recursive ? "There are no items in that place at all." : "No items are kept directly in that place."));
    return;
  }
  const setAll = (on) => { selected = on ? new Set(items.map((i) => i.id)) : new Set(); renderList(); renderAction(); };
  fill(listBox, 
    h("div", { class: "actions row-actions" },
      button("Tick all", { small: true, onclick: () => setAll(true) }),
      button("Untick all", { small: true, onclick: () => setAll(false) })),
    h("div", { class: "list" }, items.map(checkRow)),
  );
}

// ---------- move ----------
function moveBar(n, { live = false } = {}) {
  const btn = button(n ? `Move ${plural(n, "item")}` : "Move items", {
    primary: true,
    iconName: "box",
    onclick: doMove,
  });
  btn.disabled = n === 0;
  const status = h(
    "p",
    { class: "muted", ...(live ? { role: "status", "aria-live": "polite" } : {}) },
    n ? `${plural(n, "item")} ticked.` : "Tick the items you want to move.",
  );
  return [status, h("div", { class: "actions" }, btn)];
}

function renderAction() {
  const n = selected.size;
  fill(actionBoxTop, ...moveBar(n));
  fill(actionBoxDock, ...moveBar(n, { live: true }));
  actionBoxDock.hidden = false;
}

function setMoveButtonsDisabled(disabled) {
  [actionBoxTop, actionBoxDock].forEach((box) => {
    box.querySelectorAll("button").forEach((b) => {
      b.disabled = disabled;
    });
  });
}

function movingItemsAlreadyThere(destId) {
  return items.some((i) => selected.has(i.id) && i.location_id === destId);
}

function destinationLabel() {
  if (destPicker.isNone()) {
    const name = homeById(homes, destCrossHome ? destHomeId : getActiveHomeId())?.name || "this home";
    return `${name} (no place yet)`;
  }
  const destId = destPicker.getId();
  if (!destId) return "";
  return placeName(destId);
}

function rebuildDestPicker() {
  const locs = destCrossHome
    ? allLocations.filter((l) => l.home_id === destHomeId)
    : locations;
  byId = new Map([...locations, ...allLocations].map((l) => [l.id, l]));
  destPicker = placePicker({
    locations: locs,
    selectedId: toId,
    placeholder: "Choose a place…",
    allowNone: true,
    noneLabel: destCrossHome ? "No place yet in that home" : "No place yet (adhoc)",
    showHomeName: destCrossHome,
  });
  fill(destPickerSlot, destPicker.element);
}

async function doMove() {
  err.hidden = true;
  try {
    if (!selected.size) throw new Error("Please tick the items you want to move.");
    if (!destPicker.hasChoice()) throw new Error("Please choose where the items should go.");
    const destNone = destPicker.isNone();
    const destId = destPicker.getId();
    const moving = items.filter((i) => {
      if (!selected.has(i.id)) return false;
      if (destNone) return true;
      return i.location_id !== destId;
    });
    if (!moving.length) {
      if (!destNone && destId && movingItemsAlreadyThere(destId)) {
        throw new Error(`These items are already in ${placeName(destId)}.`);
      }
      throw new Error("Nothing would change with this move.");
    }

    const destText = destinationLabel();
    const from = picked
      ? ""
      : sourceUnplaced
        ? " (currently without a place)"
        : ` from ${placeName(sourceId)}${recursive ? " (and everything inside it)" : ""}`;
    if (!(await confirmSheet(`Move ${plural(moving.length, "item")}${from} to ${destText}?`, { confirmLabel: "Yes, move them" }))) return;

    setMoveButtonsDisabled(true);
    const body = {
      item_ids: moving.map((i) => i.id),
      location_id: destNone ? null : destId,
    };
    if (destNone) body.home_id = destCrossHome ? destHomeId : getActiveHomeId();
    const moved = await api.items.move(body);
    showDone(destNone ? null : destId, moved.length, destText);
  } catch (ex) {
    err.show(ex.message);
    renderAction();
  }
}

function showDone(destId, count, destText) {
  tearDownDock();
  fill(main, 
    h("div", { class: "card success" },
      h("h2", {}, `Moved ${plural(count, "item")}`),
      h("p", {}, `They are now in ${destText}.`)),
    h("div", { class: "actions" },
      destId
        ? button(`Go to ${byId.get(destId)?.name || "that place"}`, { href: `location.html?id=${destId}`, primary: true, iconName: "box" })
        : button("See all items", { href: "items.html", primary: true, iconName: "list" }),
      button("Move more items", { href: "bulk-move.html", iconName: "list" })),
  );
  window.scrollTo({ top: 0 });
}

// ---------- page ----------
function destSection(title = "Where should they go?") {
  return [
    h("h2", { class: "section-title" }, title),
    h(
      "div",
      { class: "field" },
      h("div", { class: "label" }, "Destination"),
      pillGroup(
        [
          { key: "here", label: "Within this home" },
          { key: "other", label: "Move to another home" },
        ],
        destCrossHome ? "other" : "here",
        (key) => {
          destCrossHome = key === "other";
          if (destCrossHome && homes.length) destHomeId = homes.find((h) => h.id !== getActiveHomeId())?.id || homes[0].id;
          rebuildDestPicker();
        },
      ),
      destCrossHome && homes.length > 1
        ? pillGroup(
            homes.map((home) => ({ key: String(home.id), label: home.name })),
            String(destHomeId),
            (key) => {
              destHomeId = Number(key);
              rebuildDestPicker();
            },
          )
        : null,
      destPickerSlot,
    ),
  ];
}

function renderPicked() {
  mountDock();
  rebuildDestPicker();
  fill(main,
    h("h2", { class: "section-title" }, "1. The items you chose"),
    actionBoxTop,
    listBox,
    destSection("2. Where should they go?"),
    err,
    h("div", { class: "bulk-move-dock-spacer", "aria-hidden": "true" }),
  );
  renderAction();
  loadPicked();
}

function render() {
  if (picked) { renderPicked(); return; }
  sourceId = fromId && byId.has(fromId) ? fromId : null;
  sourceUnplaced = fromNone;
  const scopeField = h("div", { class: "field" }, h("div", { class: "label" }, "Which items?"),
    pillGroup(SCOPES, recursive ? "all" : "here", (v) => { recursive = v === "all"; loadItems(); }));
  scopeField.hidden = sourceUnplaced;
  const sourcePicker = placePicker({
    locations,
    selectedId: sourceId,
    placeholder: "Choose a place…",
    allowNone: true,
    selectNone: fromNone,
    noneLabel: "Items with no place yet (adhoc)",
    onChange: (id, isNone) => {
      sourceId = id;
      sourceUnplaced = isNone;
      scopeField.hidden = isNone;
      loadItems();
    },
  });
  rebuildDestPicker();

  mountDock();
  fill(main, 
    h("h2", { class: "section-title" }, "1. Where are the items now?"),
    sourcePicker.element,
    scopeField,
    h("h2", { class: "section-title" }, "2. Tick the items to move"),
    actionBoxTop,
    listBox,
    destSection("3. Where should they go?"),
    err,
    h("div", { class: "bulk-move-dock-spacer", "aria-hidden": "true" }),
  );
  renderAction();
  loadItems();
}

async function load() {
  try {
    homes = await loadHomes();
    destHomeId = getActiveHomeId();
    locations = await api.locations.list(homeScope());
    allLocations = homes.length > 1 ? await api.locations.list() : locations;
    byId = new Map(locations.map((l) => [l.id, l]));
    if (!locations.length && !picked) {
      tearDownDock();
      fill(main, emptyState("You need a room first.", button("Add a room", { href: "add.html?mode=room", primary: true, iconName: "plus" })));
      return;
    }
    render();
  } catch (ex) {
    showError(main, ex, load);
  }
}
load();
