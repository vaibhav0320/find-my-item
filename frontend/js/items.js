import { api } from "./api.js?v=5";
import { button, emptyState, h, itemRow, mountShell, pillGroup, plural, showError, fill } from "./ui.js?v=5";

const { main } = mountShell({ title: "All items", activeTab: "items" });

const SORTS = [
  { key: "name", label: "A to Z" },
  { key: "newest", label: "Newest first" },
];

let items = [];
let sort = "name";
let roomFilter = "all";

// The first step of an item's breadcrumb is always its room.
const roomOf = (item) => item.location_path[0];

function visibleItems() {
  const list = items.filter((i) => roomFilter === "all" || roomOf(i).id === Number(roomFilter));
  return list.sort((a, b) =>
    sort === "newest"
      ? b.created_at.localeCompare(a.created_at) || b.id - a.id
      : a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
  );
}

function roomSelect() {
  const rooms = new Map();
  for (const item of items) {
    const room = roomOf(item);
    rooms.set(room.id, { room, count: (rooms.get(room.id)?.count || 0) + 1 });
  }
  const select = h("select", { id: "room-filter" }, h("option", { value: "all" }, `All rooms (${items.length})`));
  [...rooms.values()]
    .sort((a, b) => a.room.name.localeCompare(b.room.name))
    .forEach(({ room, count }) => select.append(h("option", { value: room.id }, `${room.name} (${count})`)));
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
  fill(main, 
    h("div", { class: "field" }, h("label", { for: "room-filter" }, "Show items from"), roomSelect()),
    h("div", { class: "field" }, h("div", { class: "label" }, "Put them in order"),
      pillGroup(SORTS, sort, (v) => { sort = v; render(); })),
    h("h2", { class: "section-title" }, "Showing ", plural(list.length, "item")),
    h("div", { class: "list" }, list.map((i) => itemRow(i))),
  );
}

async function load() {
  try {
    items = await api.items.list();
    render();
  } catch (err) {
    showError(main, err, load);
  }
}
load();
