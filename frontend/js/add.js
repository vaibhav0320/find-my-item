import { api } from "./api.js?v=15";
import { getActiveHomeId, homeScope } from "./homes.js?v=15";
import {
  CABINET_TYPES, button, codeChip, errorBox, field, h, mountShell, params, photoPicker, pillGroup, showError,
  stepper, submitWith, fill } from "./ui.js?v=15";

const { main } = mountShell({ title: "Add something", activeTab: "add" });

const POSITIONS = [
  { key: "Floor", label: "On the floor" },
  { key: "Wall", label: "On the wall" },
  { key: "Loft", label: "Loft (near ceiling)" },
];

let mode = ["item", "cabinet", "room"].includes(params.get("mode")) ? params.get("mode") : "item";
let locations = [];
let byId = new Map();

const fullName = (loc) => {
  const names = [];
  for (let cur = loc; cur; cur = byId.get(cur.parent_id)) names.unshift(cur.name);
  return names.join(" › ");
};

function locationSelect(selectedId) {
  const select = h("select", { "aria-label": "Place" });
  for (const loc of locations) {
    const opt = h("option", { value: loc.id }, `${fullName(loc)}  (${loc.code})`);
    if (loc.id === selectedId) opt.selected = true;
    select.append(opt);
  }
  return select;
}

// The thing itself is already saved when this runs, so a failed photo must not lose it.
async function uploadPhotos(files, upload) {
  const problems = [];
  for (const file of files) {
    try { await upload(file); } catch (ex) { problems.push(ex.message); }
  }
  if (problems.length) {
    alert(`Saved, but ${problems.length === 1 ? "a photo" : problems.length + " photos"} could not be added.\n\n${problems[0]}`);
  }
}

// ---------- forms ----------
function itemForm() {
  const locParam = params.get("location_id");
  const startNoPlace = locParam === "none" || !locations.length;
  const start = (!startNoPlace && Number(locParam)) || locations[0]?.id;
  let usePlace = !startNoPlace;
  const qty = stepper(1);
  const name = h("input", { type: "text", placeholder: "For example: Winter blanket", autocomplete: "off" });
  const notes = h("textarea", { placeholder: "Anything that helps you remember (optional)" });
  const tags = h("input", { type: "text", placeholder: "For example: winter, bedding (optional)", autocapitalize: "none", autocorrect: "off", autocomplete: "off", enterkeyhint: "done" });
  const where = locations.length ? locationSelect(start) : null;
  const adhocHelp = h(
    "div",
    { class: "help" },
    locations.length
      ? "Saved without a place — you can still find it in Search and All items, and put it in a place anytime."
      : "No rooms added yet — this item will be saved without a place and will still be searchable. You can put it in a room later.",
  );
  const whereSlot = h("div", {});
  const paintWhere = () => {
    if (!locations.length) {
      fill(whereSlot, adhocHelp);
      return;
    }
    fill(whereSlot, usePlace ? where : adhocHelp);
  };
  paintWhere();

  const whereField = h(
    "div",
    { class: "field" },
    h("div", { class: "label" }, "Where are you putting it?"),
    locations.length
      ? pillGroup(
          [
            { key: "place", label: "In a room or cabinet" },
            { key: "adhoc", label: "No place yet (adhoc)" },
          ],
          usePlace ? "place" : "adhoc",
          (v) => {
            usePlace = v === "place";
            paintWhere();
          },
        )
      : null,
    whereSlot,
  );

  const photos = photoPicker({ multiple: true });
  const err = errorBox();

  return h("form", {
    onsubmit: (e) => submitWith(e, err, async () => {
      if (!name.value.trim()) throw new Error("Please type what the item is called.");
      const item = await api.items.create({
        name: name.value.trim(),
        description: notes.value.trim() || null,
        quantity: qty.get(),
        tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean),
        location_id: usePlace && where ? Number(where.value) : null,
        home_id: getActiveHomeId(),
      });
      await uploadPhotos(photos.getFiles(), (f) => api.items.uploadPhoto(item.id, f));
      location.href = item.location_id ? `location.html?id=${item.location_id}` : `item.html?id=${item.id}`;
    }),
  },
    field("What is it called?", name),
    whereField,
    h("div", { class: "field" }, h("div", { class: "label" }, "How many?"), qty.element),
    h("div", { class: "field" }, h("div", { class: "label" }, "Photos"), photos.element,
      h("div", { class: "help" }, "Optional. A picture makes it much easier to recognise.")),
    field("Notes", notes),
    field("Tags", tags, "Words that help search later. Separate with commas."),
    err,
    h("div", { class: "actions" }, button("Save item", { primary: true, type: "submit" })),
  );
}

function cabinetForm() {
  const start = Number(params.get("parent_id")) || locations[0]?.id;
  let type = "Cabinet";
  let position = "Floor";
  const parent = locationSelect(start);
  const name = h("input", { type: "text", placeholder: "For example: Big wardrobe", autocomplete: "off" });
  const hint = h("input", { type: "text", placeholder: "For example: Above the bed, use the step-stool (optional)" });
  const photo = photoPicker();
  const positionField = h("div", { class: "field" });
  const codeBox = h("div", { class: "code-preview" });
  const err = errorBox();

  const parentIsRoom = () => byId.get(Number(parent.value))?.kind === "room";

  async function refresh() {
    positionField.hidden = !parentIsRoom();
    try {
      const { code } = await api.locations.nextCode(Number(parent.value), parentIsRoom() ? position : undefined);
      fill(codeBox, h("span", {}, "Its label code will be"), codeChip(code));
    } catch { fill(codeBox, ); }
  }

  positionField.append(
    h("div", { class: "label" }, "Where in the room is it?"),
    pillGroup(POSITIONS, position, (v) => { position = v; refresh(); }),
  );
  parent.addEventListener("change", refresh);
  refresh();

  return h("form", {
    onsubmit: (e) => submitWith(e, err, async () => {
      if (!name.value.trim()) throw new Error("Please type a name for it.");
      const created = await api.locations.create({
        name: name.value.trim(),
        parent_id: Number(parent.value),
        type,
        position: parentIsRoom() ? position : null,
        hint: hint.value.trim() || null,
      });
      await uploadPhotos(photo.getFiles(), (f) => api.locations.uploadPhoto(created.id, f));
      location.href = `location.html?id=${created.id}`;
    }),
  },
    field("Which room or cabinet is it in?", parent),
    h("div", { class: "field" }, h("div", { class: "label" }, "What kind is it?"),
      pillGroup(CABINET_TYPES.map((t) => ({ key: t, label: t })), type, (v) => { type = v; })),
    positionField,
    field("Name", name),
    field("How to find it", hint, "A short tip for anyone looking for it."),
    h("div", { class: "field" }, h("div", { class: "label" }, "Photo of it"), photo.element,
      h("div", { class: "help" }, "Optional. A picture of the cabinet helps everyone spot it.")),
    codeBox,
    err,
    h("div", { class: "actions" }, button("Save", { primary: true, type: "submit" })),
  );
}

function roomForm() {
  const name = h("input", { type: "text", placeholder: "For example: Kitchen", autocomplete: "off" });
  const prefix = h("input", { type: "text", maxlength: "6", placeholder: "Automatic (optional)", autocapitalize: "characters", autocorrect: "off", autocomplete: "off", spellcheck: "false" });
  const photo = photoPicker();
  const err = errorBox();
  return h("form", {
    onsubmit: (e) => submitWith(e, err, async () => {
      if (!name.value.trim()) throw new Error("Please type a name for the room.");
      const created = await api.locations.create({
        name: name.value.trim(),
        code_prefix: prefix.value.trim() || null,
        home_id: getActiveHomeId(),
      });
      await uploadPhotos(photo.getFiles(), (f) => api.locations.uploadPhoto(created.id, f));
      location.href = `location.html?id=${created.id}`;
    }),
  },
    field("Room name", name),
    field("Short code", prefix, "Three letters used on labels, such as KIT for Kitchen. Leave empty and we will pick one."),
    h("div", { class: "field" }, h("div", { class: "label" }, "Photo of the room"), photo.element,
      h("div", { class: "help" }, "Optional.")),
    err,
    h("div", { class: "actions" }, button("Save room", { primary: true, type: "submit" })),
  );
}

// ---------- page ----------
function render() {
  const modes = [
    { key: "item", label: "An item" },
    { key: "cabinet", label: "A cabinet, shelf or drawer" },
    { key: "room", label: "A room" },
  ];
  const needsPlaces = mode === "cabinet" && !locations.length;
  fill(main, 
    h("div", { class: "field" }, h("div", { class: "label" }, "What do you want to add?"),
      pillGroup(modes, mode, (v) => { mode = v; render(); })),
    mode === "item"
      ? h("div", { class: "card" },
          h("h2", {}, "Doing lots of items at once?"),
          h("div", { class: "actions" },
            button("Add many items", { href: "bulk-add.html", iconName: "list" }),
            locations.length ? button("Move items to another place", { href: "bulk-move.html", iconName: "box" }) : null))
      : null,
    needsPlaces
      ? h("div", { class: "empty-state" }, h("p", {}, "You need at least one room first."), button("Add a room", { primary: true, onclick: () => { mode = "room"; render(); } }))
      : mode === "item" ? itemForm() : mode === "cabinet" ? cabinetForm() : roomForm(),
  );
}

async function load() {
  try {
    locations = await api.locations.list(homeScope());
    byId = new Map(locations.map((l) => [l.id, l]));
    render();
  } catch (err) { showError(main, err, load); }
}
load();
window.addEventListener("fmi-home-changed", () => load());
