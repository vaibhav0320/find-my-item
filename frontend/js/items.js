import { api } from "./api.js?v=15";
import { homeScope } from "./homes.js?v=15";
import { homeMinimap } from "./minimap.js?v=15";
import { button, emptyState, formatItemPath, h, icon, itemRow, mountShell, params, pillGroup, plural, showError, fill } from "./ui.js?v=15";

const { main } = mountShell({ title: "All items", activeTab: "items" });

const SORTS = [
  { key: "name", label: "A to Z" },
  { key: "newest", label: "Newest first" },
];

let items = [];
let sort = "name";
let roomFilter = params.get("filter") === "unplaced" ? "unplaced" : "all";
let pinnedItem = null;
let mapCache = null;
let mapEl = null;
const pinSlot = h("div", { class: "pin-map-slot" });

// The first step of an item's breadcrumb is always its room (null for adhoc / unplaced items).
const roomOf = (item) => item.location_path?.[0] || null;

function pinDetailsFor(item) {
  const last = item.location_path[item.location_path.length - 1];
  return {
    label: item.name,
    subLabel: last ? `${last.name} (${last.code})` : "",
    href: `item.html?id=${item.id}`,
  };
}

async function ensureMapCache() {
  if (mapCache) return mapCache;
  const [locations, floors] = await Promise.all([
    api.locations.list(homeScope()),
    api.floors.list(homeScope()).catch(() => []),
  ]);
  mapCache = { locations, floors };
  return mapCache;
}

async function renderPinSlot(scrollToMap = false) {
  if (!pinnedItem) {
    mapEl = null;
    fill(pinSlot);
    return;
  }
  const { locations, floors } = await ensureMapCache();
  if (!pinnedItem) return;
  const pinInfo = pinDetailsFor(pinnedItem);
  if (!mapEl) {
    mapEl = homeMinimap({
      locations,
      floors,
      activeLocationId: pinnedItem.location_id,
      pin: pinInfo,
      title: `Pinned item: ${pinnedItem.name}`,
    });
  } else {
    mapEl.setPin({ activeLocationId: pinnedItem.location_id, pin: pinInfo });
  }

  fill(
    pinSlot,
    h(
      "div",
      { class: "card pin-preview-bar" },
      h(
        "div",
        { class: "pin-preview-info" },
        h("div", { class: "pin-preview-title" }, icon("pin", 20), h("strong", {}, pinnedItem.name)),
        h("div", { class: "muted small" }, formatItemPath(pinnedItem)),
      ),
      h(
        "div",
        { class: "row-actions" },
        button("Open item", { href: `item.html?id=${pinnedItem.id}`, small: true, primary: true }),
        button("Hide map", {
          small: true,
          onclick: () => {
            pinnedItem = null;
            renderPinSlot(false);
            render();
          },
        }),
      ),
    ),
    mapEl,
  );
  if (scrollToMap) {
    pinSlot.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

async function togglePinItem(item) {
  if (!item.location_id) return;
  if (pinnedItem?.id === item.id) {
    pinnedItem = null;
    await renderPinSlot(false);
    render();
    return;
  }
  pinnedItem = item;
  render();
  await renderPinSlot(true);
}

function visibleItems() {
  const list = items.filter((i) => {
    if (roomFilter === "all") return true;
    if (roomFilter === "unplaced") return !i.location_id;
    const room = roomOf(i);
    return room ? room.id === Number(roomFilter) : false;
  });
  return list.sort((a, b) =>
    sort === "newest"
      ? b.created_at.localeCompare(a.created_at) || b.id - a.id
      : a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

function roomSelect() {
  const rooms = new Map();
  let unplacedCount = 0;
  for (const item of items) {
    const room = roomOf(item);
    if (!room) {
      unplacedCount += 1;
      continue;
    }
    rooms.set(room.id, { room, count: (rooms.get(room.id)?.count || 0) + 1 });
  }
  const allLabel = unplacedCount ? `All items (${items.length})` : `All rooms (${items.length})`;
  const select = h("select", { id: "room-filter" }, h("option", { value: "all" }, allLabel));
  [...rooms.values()]
    .sort((a, b) => a.room.name.localeCompare(b.room.name))
    .forEach(({ room, count }) => select.append(h("option", { value: room.id }, `${room.name} (${count})`)));
  if (unplacedCount > 0 || roomFilter === "unplaced") {
    select.append(h("option", { value: "unplaced" }, `No place assigned yet (${unplacedCount})`));
  }
  select.value = roomFilter;
  select.addEventListener("change", () => { roomFilter = select.value; render(); });
  return select;
}

function render() {
  if (!items.length) {
    fill(main, 
      emptyState(
        "No items have been added yet.",
        button("Add the first item", { href: "add.html?mode=item", primary: true, iconName: "plus" }),
      ),
    );
    return;
  }
  const list = visibleItems();
  if (pinnedItem && !list.some((i) => i.id === pinnedItem.id)) {
    pinnedItem = null;
    mapEl = null;
    fill(pinSlot);
  }
  fill(main,
    h("div", { class: "field" }, h("label", { for: "room-filter" }, "Show items from"), roomSelect()),
    h("div", { class: "field" }, h("div", { class: "label" }, "Put them in order"),
      pillGroup(SORTS, sort, (v) => { sort = v; render(); })),
    pinSlot,
    h("h2", { class: "section-title" }, "Showing ", plural(list.length, "item")),
    list.length
      ? h(
          "div",
          { class: "list" },
          list.map((i) =>
            itemRow(i, {
              isPinned: pinnedItem?.id === i.id,
              onPin: togglePinItem,
            }),
          ),
        )
      : emptyState(
          roomFilter === "unplaced"
            ? "Every item currently has a place assigned."
            : "No items match that filter.",
          button("Show all items", { onclick: () => { roomFilter = "all"; render(); } }),
        ),
  );
}

async function load() {
  try {
    items = await api.items.list(homeScope());
    render();
  } catch (err) {
    showError(main, err, load);
  }
}
load();
window.addEventListener("fmi-home-changed", () => load());
