import { api } from "./api.js?v=5";
import {
  button, confirmSheet, emptyState, errorBox, h, mountShell, params, pillGroup, plural, showError, thumb, fill } from "./ui.js?v=5";
import { placePicker } from "./placepicker.js?v=5";

const fromId = Number(params.get("from")) || null; // place the items are in now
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

let locations = [];
let byId = new Map();
let items = [];
let selected = new Set();
let sourceId = null;
let recursive = picked; // picked items can come from anywhere, so always show where each one is
let loadToken = 0; // ignore answers from an older choice of place

const placeName = (id) => {
  const names = [];
  for (let cur = byId.get(id); cur; cur = byId.get(cur.parent_id)) names.unshift(cur.name);
  return names.join(" › ");
};

const listBox = h("div", {});
const actionBox = h("div", {});
const err = errorBox();
let destPicker;

// ---------- items list ----------
async function loadItems() {
  const token = ++loadToken;
  selected = new Set();
  if (!sourceId) { items = []; renderList(); renderAction(); return; }
  fill(listBox, h("p", { class: "muted" }, "Loading…"));
  try {
    const found = await api.locations.items(sourceId, recursive);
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
  return h(
    "label",
    { class: "check-row" },
    box,
    thumb(item, { size: 48, fallback: "camera" }),
    h("div", { class: "row-text" },
      h("div", { class: "row-title" }, item.name, item.quantity > 1 ? h("span", { class: "muted" }, ` × ${item.quantity}`) : null),
      recursive ? h("div", { class: "muted small" }, item.location_path.map((p) => p.name).join(" › ")) : null),
  );
}

function renderList() {
  if (!picked && !sourceId) {
    fill(listBox, h("p", { class: "muted" }, "Choose where the items are now, above."));
    return;
  }
  if (!items.length) {
    fill(listBox, emptyState(
      picked ? "Those items could not be found. They may have been removed."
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
function renderAction() {
  const n = selected.size;
  const btn = button(n ? `Move ${plural(n, "item")}` : "Move items", { primary: true, iconName: "box", onclick: doMove });
  btn.disabled = n === 0;
  fill(actionBox, 
    h("p", { class: "muted", role: "status", "aria-live": "polite" }, n ? `${plural(n, "item")} ticked.` : "Tick the items you want to move."),
    h("div", { class: "actions" }, btn),
  );
}

async function doMove() {
  err.hidden = true;
  const destId = destPicker.getId();
  try {
    if (!selected.size) throw new Error("Please tick the items you want to move.");
    if (!destId) throw new Error("Please choose where the items should go.");
    const moving = items.filter((i) => selected.has(i.id) && i.location_id !== destId);
    if (!moving.length) throw new Error(`These items are already in ${placeName(destId)}.`);

    const from = picked ? "" : ` from ${placeName(sourceId)}${recursive ? " (and everything inside it)" : ""}`;
    if (!(await confirmSheet(`Move ${plural(moving.length, "item")}${from} to ${placeName(destId)}?`, { confirmLabel: "Yes, move them" }))) return;

    actionBox.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    const moved = await api.items.move({ item_ids: moving.map((i) => i.id), location_id: destId });
    showDone(destId, moved.length);
  } catch (ex) {
    err.show(ex.message);
    renderAction();
  }
}

function showDone(destId, count) {
  fill(main, 
    h("div", { class: "card success" },
      h("h2", {}, `Moved ${plural(count, "item")}`),
      h("p", {}, `They are now in ${placeName(destId)}.`)),
    h("div", { class: "actions" },
      button(`Go to ${byId.get(destId).name}`, { href: `location.html?id=${destId}`, primary: true, iconName: "box" }),
      button("Move more items", { href: "bulk-move.html", iconName: "list" })),
  );
  window.scrollTo({ top: 0 });
}

// ---------- page ----------
function renderPicked() {
  destPicker = placePicker({ locations, selectedId: toId, placeholder: "Choose a place…" });
  fill(main,
    h("h2", { class: "section-title" }, "1. The items you chose"),
    listBox,
    h("h2", { class: "section-title" }, "2. Where should they go?"),
    destPicker.element,
    err,
    actionBox,
  );
  loadPicked();
}

function render() {
  if (picked) { renderPicked(); return; }
  sourceId = fromId && byId.has(fromId) ? fromId : null;
  const sourcePicker = placePicker({
    locations, selectedId: sourceId, placeholder: "Choose a place…",
    onChange: (id) => { sourceId = id; loadItems(); },
  });
  destPicker = placePicker({ locations, selectedId: toId, placeholder: "Choose a place…" });

  fill(main, 
    h("h2", { class: "section-title" }, "1. Where are the items now?"),
    sourcePicker.element,
    h("div", { class: "field" }, h("div", { class: "label" }, "Which items?"),
      pillGroup(SCOPES, recursive ? "all" : "here", (v) => { recursive = v === "all"; loadItems(); })),
    h("h2", { class: "section-title" }, "2. Tick the items to move"),
    listBox,
    h("h2", { class: "section-title" }, "3. Where should they go?"),
    destPicker.element,
    err,
    actionBox,
  );
  loadItems();
}

async function load() {
  try {
    locations = await api.locations.list();
    byId = new Map(locations.map((l) => [l.id, l]));
    if (!locations.length) {
      fill(main, emptyState("You need a room first.", button("Add a room", { href: "add.html?mode=room", primary: true, iconName: "plus" })));
      return;
    }
    render();
  } catch (ex) {
    showError(main, ex, load);
  }
}
load();
