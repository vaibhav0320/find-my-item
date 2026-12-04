import { api } from "./api.js?v=15";
import { getActiveHomeId, homeScope } from "./homes.js?v=15";
import {
  button, emptyState, errorBox, fileButton, h, mountShell, params, plural, showError, stepper, submitWith, fill } from "./ui.js?v=15";
import { placePicker } from "./placepicker.js?v=15";

const startNoPlace = params.get("location_id") === "none";
const presetId = !startNoPlace ? (Number(params.get("location_id")) || null) : null;
const { main } = mountShell({
  title: "Add many items",
  backHref: presetId ? `location.html?id=${presetId}` : "add.html",
  activeTab: "add",
});

let locations = [];
let byId = new Map();
let rows = [];
let picker;
let list; // container of the row elements

const placeName = (id) => {
  const names = [];
  for (let cur = byId.get(id); cur; cur = byId.get(cur.parent_id)) names.unshift(cur.name);
  return names.join(" › ");
};

// ---------- pasted text -> rows ----------
// Understands "Blanket", "Blanket x3", "Blanket × 3", "3 x Blanket", and ignores bullets / numbering.
export function parseLine(raw) {
  const line = raw.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, "");
  if (!line) return null;
  let m = line.match(/^(\d+)\s*(?:x|×)\s+(.+)$/i);
  if (m) return { name: m[2].trim(), qty: Number(m[1]) };
  m = line.match(/^(.+?)(?:\s+x|\s*×)\s*(\d+)$/i);
  if (m) return { name: m[1].trim(), qty: Number(m[2]) };
  return { name: line, qty: 1 };
}

// ---------- rows ----------
function renumber() {
  rows.forEach((r, i) => { r.title.textContent = `Item ${i + 1}`; });
}

function addRow(data = {}, { focus = false } = {}) {
  const row = makeRow(data);
  rows.push(row);
  list.append(row.el);
  renumber();
  if (focus) row.nameInput.focus();
  return row;
}

function removeRow(row) {
  rows = rows.filter((r) => r !== row);
  row.el.remove();
  if (!rows.length) addRow();
  renumber();
}

function makeRow({ name = "", qty = 1 }) {
  let file = null;
  let previewUrl = null;

  const title = h("strong", {}, "Item");
  const nameInput = h("input", { type: "text", placeholder: "What is it called?", autocomplete: "off", "aria-label": "Item name" });
  nameInput.value = name;
  const quantity = stepper(Math.max(1, Math.min(9999, qty)));
  const photoBox = h("div", { class: "row-photo" });

  const paintPhoto = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = file ? URL.createObjectURL(file) : null;
    fill(photoBox, 
      ...(file
        ? [
            h("img", { class: "mini-photo", src: previewUrl, alt: "Chosen photo" }),
            h("button", { type: "button", class: "btn small", onclick: () => { file = null; paintPhoto(); } }, "Remove photo"),
          ]
        : [fileButton("Add a photo", { small: true, onFiles: ([f]) => { file = f; paintPhoto(); } })]),
    );
  };
  paintPhoto();

  // Enter on a computer keyboard = "next item" (never submits the form by accident).
  nameInput.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (nameInput.value.trim()) addRow({}, { focus: true });
  });

  const el = h(
    "div",
    { class: "bulk-row" },
    h("div", { class: "bulk-row-head" }, title, h("button", { type: "button", class: "btn small danger", onclick: () => removeRow(row) }, "Remove")),
    nameInput,
    h("div", { class: "bulk-row-tools" }, quantity.element, photoBox),
  );
  const row = { el, title, nameInput, name: () => nameInput.value.trim(), qty: quantity.get, file: () => file };
  return row;
}

function pasteSection() {
  const text = h("textarea", { placeholder: "Winter blanket x3\nPillow x2\nDiwali lights", "aria-label": "Items to paste, one per line" });
  return h(
    "div",
    { class: "card" },
    h("h2", {}, "Got a list already?"),
    h("p", { class: "muted small" }, "Type or paste one item on each line. Write how many after the name, like “Pillow x2”."),
    text,
    h("div", { class: "actions" },
      button("Add these to the list", {
        iconName: "plus",
        onclick: () => {
          const parsed = text.value.split("\n").map(parseLine).filter(Boolean);
          if (!parsed.length) return;
          // Replace a single untouched empty row instead of leaving it dangling at the top.
          if (rows.length === 1 && !rows[0].name() && !rows[0].file()) removeRow(rows[0]);
          parsed.slice(0, 100).forEach((p) => addRow(p));
          text.value = "";
          list.lastElementChild?.scrollIntoView({ block: "center" });
        },
      })),
  );
}

// ---------- saving ----------
function showDone(placeId, created, photoProblems) {
  fill(main, 
    h("div", { class: "card success" },
      h("h2", {}, `Saved ${plural(created.length, "item")}`),
      h(
        "p",
        {},
        placeId
          ? `They are now in ${placeName(placeId)}.`
          : "They are saved without a place yet. You can find them anytime in Search or All items.",
      ),
      photoProblems.length
        ? h("p", { class: "muted" }, `${plural(photoProblems.length, "photo")} could not be added: ${photoProblems[0]} You can add it from the item's page.`)
        : null),
    h("div", { class: "actions" },
      placeId
        ? button(`Go to ${byId.get(placeId).name}`, { href: `location.html?id=${placeId}`, primary: true, iconName: "box" })
        : button("See unplaced items", { href: "items.html?filter=unplaced", primary: true, iconName: "list" }),
      button(placeId ? "Add more items here" : "Add more adhoc items", {
        href: `bulk-add.html?location_id=${placeId ?? "none"}`,
        iconName: "plus",
      })),
  );
  window.scrollTo({ top: 0 });
}

function render() {
  const err = errorBox();
  const progress = h("div", { class: "help", role: "status", "aria-live": "polite" });
  picker = placePicker({
    locations,
    selectedId: presetId,
    placeholder: locations.length && !startNoPlace && !presetId ? "Choose a place…" : null,
    allowNone: true,
    selectNone: startNoPlace || !locations.length,
    noneLabel: "No specific place yet (adhoc items)",
  });
  list = h("div", { class: "bulk-list" });
  rows = [];
  addRow();

  fill(main, 
    h("form", {
      onsubmit: (e) => submitWith(e, err, async () => {
        if (!picker.hasChoice()) throw new Error("Please choose where these items are going.");
        const placeId = picker.getId();
        const filled = rows.filter((r) => r.name() || r.file());
        if (!filled.length) throw new Error("Please type at least one item.");
        const nameless = filled.find((r) => !r.name());
        if (nameless) throw new Error(`Item ${rows.indexOf(nameless) + 1} has a photo but no name. Please type a name.`);

        progress.textContent = `Saving ${plural(filled.length, "item")}…`;
        const created = await api.items.bulkCreate({
          location_id: picker.isNone() ? null : placeId,
          home_id: picker.isNone() ? getActiveHomeId() : undefined,
          items: filled.map((r) => ({ name: r.name(), quantity: r.qty() })),
        });

        // Results come back in the order we sent them, so photos can be matched by position.
        const problems = [];
        for (let i = 0; i < filled.length; i++) {
          const file = filled[i].file();
          if (!file) continue;
          progress.textContent = `Adding photo for ${created[i].name}…`;
          try { await api.items.uploadPhoto(created[i].id, file); } catch (ex) { problems.push(ex.message); }
        }
        showDone(placeId, created, problems);
      }),
    },
      h("h2", { class: "section-title" }, "1. Where are they going?"),
      picker.element,
      h("h2", { class: "section-title" }, "2. What are the items?"),
      list,
      h("div", { class: "actions" }, button("Add another item", { iconName: "plus", onclick: () => addRow({}, { focus: true }) })),
      err,
      progress,
      h("div", { class: "actions" }, button("Save all the items", { primary: true, type: "submit" })),
    ),
    pasteSection(),
  );
}

async function load() {
  try {
    locations = await api.locations.list(homeScope());
    byId = new Map(locations.map((l) => [l.id, l]));
    render();
  } catch (err) {
    showError(main, err, load);
  }
}
load();
