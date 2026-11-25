import { api } from "./api.js?v=5";
import {
  button, emptyState, fill, formatItemPath, h, itemRow, locationTile, mountShell, params, plural, thumb,
} from "./ui.js?v=5";

const { main } = mountShell({ title: "Search", activeTab: "search" });

let result = null; // latest answer from the server
let seq = 0; // ignore answers that arrive after a newer search
let timer = null;
let selectMode = false;
let selected = new Set();

const input = h("input", {
  type: "search", id: "q", placeholder: "For example: blanket, or BED-L1",
  autocomplete: "off", enterkeyhint: "search", "aria-label": "What are you looking for?",
});
const resultsBox = h("div", {});

// ---------- search ----------
async function run(raw, { updateUrl = true } = {}) {
  const q = raw.trim();
  const mine = ++seq;
  if (updateUrl) history.replaceState(null, "", q ? `?q=${encodeURIComponent(q)}` : location.pathname);
  if (!q) { result = null; selected = new Set(); render(); return; }
  try {
    const found = await api.search(q);
    if (mine !== seq) return;
    result = found;
    selected = new Set([...selected].filter((id) => found.items.some((i) => i.id === id)));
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
    if (box.checked) selected.add(item.id); else selected.delete(item.id);
    renderMoveBar();
  });
  return h(
    "label",
    { class: "check-row" },
    box,
    thumb(item, { size: 84, fallback: "camera" }),
    h("div", { class: "row-text" },
      h("div", { class: "row-title" }, item.name, item.quantity > 1 ? h("span", { class: "muted" }, ` × ${item.quantity}`) : null),
      h("div", { class: "row-where" }, formatItemPath(item))),
  );
}

const moveBar = h("div", {});
function renderMoveBar() {
  if (!selectMode) { fill(moveBar); return; }
  const n = selected.size;
  const go = button(n ? `Move ${plural(n, "item")}` : "Move items", {
    primary: true, iconName: "box",
    onclick: () => { location.href = `bulk-move.html?items=${[...selected].join(",")}`; },
  });
  go.disabled = n === 0;
  fill(moveBar,
    h("p", { class: "muted", role: "status", "aria-live": "polite" }, n ? `${plural(n, "item")} chosen.` : "Tick the items you want to move."),
    h("div", { class: "actions" }, go,
      button("Cancel", { onclick: () => { selectMode = false; selected = new Set(); render(); } })));
}

function render() {
  if (!result) {
    fill(resultsBox,
      h("div", { class: "card" },
        h("h2", {}, "How to search"),
        h("p", { class: "muted" }, "Type what you are looking for. Try a few words together, like “blanket loft”, or a label code like BED-L1.")));
    return;
  }
  const { items, places, item_total: itemTotal, place_total: placeTotal, query } = result;
  if (!items.length && !places.length) {
    fill(resultsBox, emptyState(`Nothing found for “${query}”. Try fewer words, or check the spelling.`));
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
            ? h("div", { class: "actions row-actions" }, button("Choose items to move", { small: true, iconName: "box", onclick: () => { selectMode = true; render(); } }))
            : null,
          h("div", { class: "list" }, items.map((i) => (selectMode ? selectableRow(i) : itemRow(i)))),
          itemTotal > items.length ? h("p", { class: "muted small" }, `Showing the first ${items.length}. Type more to narrow it down.`) : null,
          moveBar,
        ]
      : null,
  );
  renderMoveBar();
}

// ---------- page ----------
fill(main,
  h("form", {
    role: "search",
    onsubmit: (e) => { e.preventDefault(); clearTimeout(timer); run(input.value); input.blur(); },
  },
    h("div", { class: "field" }, h("label", { for: "q" }, "What are you looking for?"), input),
    h("div", { class: "actions" }, button("Search", { primary: true, iconName: "search", type: "submit" })),
  ),
  resultsBox,
);

const start = params.get("q") || "";
input.value = start;
if (start) run(start, { updateUrl: false }); else { render(); input.focus(); }
