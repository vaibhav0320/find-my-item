import { api } from "./api.js?v=24";
import { homeMinimap } from "./minimap.js?v=24";
import { adoptHomeFromRecord, getActiveHomeId, loadHomes } from "./homes.js?v=24";
import {
  button, emptyState, fill, formatItemPath, h, icon, itemRow, locationTile, mountShell, params, pillGroup, plural, thumb,
} from "./ui.js?v=24";

const { main } = mountShell({ title: "Search", activeTab: "search" });

let result = null; // latest answer from the server
let seq = 0; // ignore answers that arrive after a newer search
let timer = null;
let selectMode = false;
let selected = new Set();
let pinnedItem = null;
let mapCache = null;
let homeFilter = null; // null = all homes
let homes = [];
let mapEl = null;
const pinSlot = h("div", { class: "pin-map-slot" });

function pinDetailsFor(item) {
  const last = item.location_path?.[item.location_path.length - 1];
  return {
    label: item.name,
    subLabel: last ? `${last.name} (${last.code})` : "",
    href: `item.html?id=${item.id}`,
  };
}

async function ensureMapCache(homeId) {
  const hid = homeId || getActiveHomeId();
  if (mapCache && mapCache.homeId === hid) return mapCache;
  const scope = { home_id: hid };
  const [locations, floors] = await Promise.all([
    api.locations.list(scope),
    api.floors.list(scope).catch(() => []),
  ]);
  mapCache = { homeId: hid, locations, floors };
  return mapCache;
}

async function renderPinSlot(scrollToMap = false) {
  if (!pinnedItem) {
    mapEl = null;
    fill(pinSlot);
    return;
  }
  adoptHomeFromRecord(pinnedItem);
  const { locations, floors } = await ensureMapCache(pinnedItem.home_id);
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
  if (pinnedItem?.home_id !== item.home_id) {
    mapCache = null;
    mapEl = null;
  }
  pinnedItem = item;
  render();
  await renderPinSlot(true);
}

const input = h("input", {
  type: "search", id: "q", placeholder: "For example: blanket, or BED-L1",
  autocomplete: "off", enterkeyhint: "search", "aria-label": "What are you looking for?",
});
const resultsBox = h("div", {});
const filterBox = h("div", { class: "field", hidden: true });
const selectToolbar = h("div", { class: "search-select-tools no-print" });
const moveBarDock = h("div", { class: "bulk-move-bar bulk-move-bar-dock no-print", hidden: true });

function mountMoveDock() {
  const nav = document.getElementById("nav");
  const app = document.querySelector(".app");
  if (!nav || !app || moveBarDock.parentElement === app) return;
  app.insertBefore(moveBarDock, nav);
}

function tearDownMoveDock() {
  moveBarDock.remove();
  moveBarDock.hidden = true;
}

function exitSelectMode() {
  selectMode = false;
  selected = new Set();
  pinnedItem = null;
  mapEl = null;
  fill(pinSlot);
  render();
}

// ---------- search ----------
async function run(raw, { updateUrl = true } = {}) {
  const q = raw.trim();
  const mine = ++seq;
  if (updateUrl) history.replaceState(null, "", q ? `?q=${encodeURIComponent(q)}` : location.pathname);
  if (!q) {
    result = null;
    selected = new Set();
    pinnedItem = null;
    mapEl = null;
    fill(pinSlot);
    render();
    return;
  }
  try {
    const found = await api.search(q, homeFilter ? { home_id: homeFilter } : {});
    if (mine !== seq) return;
    result = found;
    selected = new Set([...selected].filter((id) => found.items.some((i) => i.id === id)));
    if (pinnedItem && !found.items.some((i) => i.id === pinnedItem.id)) {
      pinnedItem = null;
      mapEl = null;
      fill(pinSlot);
    }
    render();
  } catch (err) {
    if (mine !== seq) return;
    fill(resultsBox, h("div", { class: "notice error", role: "alert" }, err.message));
  }
}

input.addEventListener("input", () => {
  clearTimeout(timer);
  timer = setTimeout(() => run(input.value), 300); // search while typing, without spamming the server
});

// ---------- results ----------
function selectableRow(item) {
  const box = h("input", { type: "checkbox", "aria-label": `Choose ${item.name}` });
  box.checked = selected.has(item.id);
  box.addEventListener("change", () => {
    if (box.checked) {
      selected.add(item.id);
      if (item.location_id) {
        pinnedItem = item;
        renderPinSlot(false);
      }
    } else {
      selected.delete(item.id);
      if (pinnedItem?.id === item.id) {
        const lastPlacedId = [...selected].reverse().find((id) => result?.items.find((i) => i.id === id)?.location_id);
        pinnedItem = lastPlacedId ? result?.items.find((i) => i.id === lastPlacedId) || null : null;
        renderPinSlot(false);
      }
    }
    renderMoveBar();
  });
  return h(
    "label",
    { class: "check-row" },
    box,
    thumb(item, { size: 84, fallback: "camera" }),
    h("div", { class: "row-text" },
      h("div", { class: "row-title" }, item.name, item.quantity > 1 ? h("span", { class: "muted" }, ` × ${item.quantity}`) : null),
      h("div", { class: "row-where" + (item.location_id ? "" : " unplaced") }, formatItemPath(item))),
  );
}

function moveButtonLabel(n) {
  if (n > 1) return `Move all ${n} selected items`;
  if (n === 1) return "Move 1 selected item";
  return "Move selected items";
}

function renderSelectToolbar(items) {
  if (!selectMode || !items.length) {
    fill(selectToolbar);
    return;
  }
  const setAll = (on) => {
    if (on) {
      selected = new Set(items.map((i) => i.id));
      pinnedItem = items.find((i) => i.location_id) || null;
      renderPinSlot(false);
    } else {
      selected = new Set();
      pinnedItem = null;
      fill(pinSlot);
      mapEl = null;
    }
    render();
  };
  fill(
    selectToolbar,
    h(
      "div",
      { class: "actions row-actions" },
      button("Tick all", { small: true, onclick: () => setAll(true) }),
      button("Untick all", { small: true, onclick: () => setAll(false) }),
      button("Cancel", { small: true, onclick: exitSelectMode }),
    ),
    selected.size === 0
      ? h("p", { class: "muted small" }, "Tick items below. The Move button will stay at the bottom once you choose some.")
      : null,
  );
}

function renderMoveBar() {
  const n = selected.size;
  if (!selectMode || n === 0) {
    fill(moveBarDock);
    tearDownMoveDock();
    return;
  }
  mountMoveDock();
  const go = button(moveButtonLabel(n), {
    primary: true,
    iconName: "box",
    onclick: () => {
      location.href = `bulk-move.html?items=${[...selected].join(",")}`;
    },
  });
  fill(
    moveBarDock,
    h("p", { class: "muted", role: "status", "aria-live": "polite" }, `${plural(n, "item")} chosen.`),
    h("div", { class: "actions" }, go, button("Cancel", { small: true, onclick: exitSelectMode })),
  );
  moveBarDock.hidden = false;
}

function render() {
  if (!result) {
    fill(resultsBox,
      h("div", { class: "card" },
        h("h2", {}, "How to search"),
        h("p", { class: "muted" }, "Type what you are looking for — including items saved without a place. Try a few words together, like “blanket loft”, a label code like BED-L1, or “adhoc”.")));
    renderSelectToolbar([]);
    renderMoveBar();
    return;
  }
  const { items, places, item_total: itemTotal, place_total: placeTotal, query } = result;
  if (!items.length && !places.length) {
    fill(resultsBox, emptyState(`Nothing found for “${query}”. Try fewer words, or check the spelling.`));
    renderSelectToolbar([]);
    renderMoveBar();
    return;
  }
  fill(resultsBox,
    places.length
      ? [
          h("h2", { class: "section-title" }, "Places", h("span", { class: "count" }, `(${placeTotal})`)),
          h("div", { class: "grid" }, places.map(locationTile)),
          placeTotal > places.length ? h("p", { class: "muted small" }, `Showing the first ${places.length}. Type more to narrow it down.`) : null,
        ]
      : null,
    items.length
      ? [
          h("h2", { class: "section-title" }, "Things", h("span", { class: "count" }, `(${itemTotal})`)),
          !selectMode
            ? h(
                "div",
                { class: "actions row-actions" },
                button("Choose items to move", {
                  small: true,
                  needsEdit: true,
                  iconName: "box",
                  onclick: () => {
                    selectMode = true;
                    render();
                  },
                }),
              )
            : selectToolbar,
          pinSlot,
          h(
            "div",
            { class: "list" },
            items.map((i) =>
              selectMode
                ? selectableRow(i)
                : itemRow(i, {
                    isPinned: pinnedItem?.id === i.id,
                    onPin: togglePinItem,
                  }),
            ),
          ),
          itemTotal > items.length
            ? h("p", { class: "muted small" }, `Showing the first ${items.length}. Type more to narrow it down.`)
            : null,
          selectMode && selected.size > 0 ? h("div", { class: "bulk-move-dock-spacer", "aria-hidden": "true" }) : null,
        ]
      : null,
  );
  renderSelectToolbar(items);
  renderMoveBar();
}

// ---------- page ----------
async function paintHomeFilter() {
  homes = await loadHomes();
  if (homes.length <= 1) {
    filterBox.hidden = true;
    fill(filterBox);
    return;
  }
  filterBox.hidden = false;
  const pills = [{ key: "all", label: "All homes" }, ...homes.map((home) => ({ key: String(home.id), label: home.name }))];
  const active = homeFilter ? String(homeFilter) : "all";
  fill(
    filterBox,
    h("div", { class: "label" }, "Show results from"),
    pillGroup(pills, active, (key) => {
      homeFilter = key === "all" ? null : Number(key);
      mapCache = null;
      mapEl = null;
      run(input.value);
    }),
  );
}

fill(main,
  h("form", {
    role: "search",
    onsubmit: (e) => { e.preventDefault(); clearTimeout(timer); run(input.value); input.blur(); },
  },
    h("div", { class: "field" }, h("label", { for: "q" }, "What are you looking for?"), input),
    h("div", { class: "actions" }, button("Search", { primary: true, iconName: "search", type: "submit" })),
  ),
  filterBox,
  resultsBox,
);

paintHomeFilter();
const start = params.get("q") || "";
input.value = start;
if (start) run(start, { updateUrl: false }); else { render(); input.focus(); }
