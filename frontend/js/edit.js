// Change the details of an existing item (?item=ID) or place (?place=ID).
// Photos are changed on the item / place page itself; label codes and positions never change.
import { api } from "./api.js?v=24";
import {
  CABINET_TYPES, MAP_FACING, button, codeChip, confirmSheet, errorBox, field, fill, h, locationIconName, mountShell, params, pillGroup,
  showError, stepper, submitWith, thumb,
} from "./ui.js?v=24";
import { placePicker } from "./placepicker.js?v=24";
import { modelThumb, openModelPicker } from "./modelpicker.js?v=24";

const itemId = Number(params.get("item")) || null;
const placeId = Number(params.get("place")) || null;
const { main } = mountShell({ title: "Change details", activeTab: "home" });

// What is being edited: a picture and name, so people can see they opened the right thing.
const whoIs = (entity, name, iconName) =>
  h("div", { class: "card detail-hero" }, thumb(entity, { size: 64, fallback: iconName }), h("strong", {}, name));

const cancelButton = (href) => button("Cancel", { href });

// ---------- item ----------
async function editItem() {
  const item = await api.items.get(itemId);
  const locations = await api.locations.list();
  const back = `item.html?id=${item.id}`;
  const hasPlace = Boolean(item.location_id && item.location_path?.length);
  mountShell({
    title: "Change item",
    backHref: back,
    crumbs: hasPlace ? item.location_path : [{ name: "All items", href: "items.html" }, { name: item.name, href: back }],
    activeTab: "home",
  });

  const name = h("input", { type: "text", value: item.name, autocomplete: "off", maxlength: "120" });
  const notes = h("textarea", { maxlength: "1000", placeholder: "Anything that helps you remember (optional)" });
  notes.value = item.description || "";
  const tags = h("input", { type: "text", value: item.tags.join(", "), placeholder: "For example: winter, bedding (optional)", autocapitalize: "none", autocorrect: "off", autocomplete: "off", enterkeyhint: "done" });
  const qty = stepper(item.quantity);
  const where = placePicker({
    locations,
    selectedId: item.location_id,
    allowNone: true,
    selectNone: !hasPlace,
    noneLabel: "No specific place yet (adhoc)",
    showHomeName: true,
  });
  const err = errorBox();

  fill(
    main,
    whoIs(item, item.name, "camera"),
    h(
      "form",
      {
        onsubmit: (e) => submitWith(e, err, async () => {
          if (!name.value.trim()) throw new Error("Please type what the item is called.");
          if (!where.hasChoice()) throw new Error("Please choose where the item is kept.");
          const payload = {
            name: name.value.trim(),
            description: notes.value.trim() || null,
            quantity: qty.get(),
            tags: tags.value.split(",").map((t) => t.trim()).filter(Boolean),
            location_id: where.isNone() ? null : where.getId(),
          };
          if (where.isNone()) payload.home_id = item.home_id;
          await api.items.update(item.id, payload);
          location.href = back;
        }),
      },
      field("What is it called?", name),
      field("Where is it kept?", where.element, "Choose a place, or leave it with no specific place yet."),
      h("div", { class: "field" }, h("div", { class: "label" }, "How many?"), qty.element),
      field("Notes", notes),
      field("Tags", tags, "Words that help search later. Separate with commas."),
      err,
      h("div", { class: "actions" }, button("Save changes", { primary: true, type: "submit", iconName: "edit" }), cancelButton(back)),
    ),
  );
}

// ---------- place ----------
async function editPlace() {
  const loc = await api.locations.get(placeId);
  const parent = loc.parent_id ? await api.locations.get(loc.parent_id) : null;
  const inRoom = loc.kind === "container" && parent?.kind === "room";
  const back = `location.html?id=${loc.id}`;
  mountShell({ title: "Change place", backHref: back, crumbs: loc.path, activeTab: "home" });

  const isRoom = loc.kind === "room";
  // Keep an older, unusual type selectable so saving never silently changes it.
  const types = loc.type && !CABINET_TYPES.includes(loc.type) ? [...CABINET_TYPES, loc.type] : CABINET_TYPES;
  let type = loc.type || null;
  const name = h("input", { type: "text", value: loc.name, autocomplete: "off", maxlength: "80" });
  const hint = h("input", { type: "text", value: loc.hint || "", maxlength: "200", placeholder: "For example: Above the bed, use the step-stool (optional)" });
  const err = errorBox();

  const mapRot = [0, 90, 180, 270].includes(loc.plan_rot) ? loc.plan_rot : 0;
  const facingNote = h("span", { class: "muted small" }, `On the map: ${MAP_FACING[mapRot] || "South"}`);

  // How the place looks on the 3D map: a plain box, or one of the 3D models.
  const lookCard = h("div", { class: "card model-look" });
  const turnOnMap = async (direction) => {
    err.hidden = true;
    try {
      const updated = await api.locations.turnOnMap(loc.id, direction);
      loc.plan_rot = updated.plan_rot;
      loc.plan_x = updated.plan_x;
      loc.plan_y = updated.plan_y;
      loc.plan_w = updated.plan_w;
      loc.plan_h = updated.plan_h;
      facingNote.textContent = `On the map: ${MAP_FACING[loc.plan_rot] || "South"}`;
    } catch (ex) {
      err.show(ex.message);
    }
  };

  const paintLook = () =>
    fill(
      lookCard,
      h(
        "div",
        { class: "detail-hero" },
        loc.model ? modelThumb(loc.model, 64) : h("span", { class: "model-thumb plain" }, "▭"),
        h("div", {}, h("strong", {}, "Look on the 3D map"), h("div", { class: "muted small" }, loc.model ? loc.model.name : "Plain box shape")),
      ),
      button("Choose a 3D look", {
        iconName: "sofa",
        onclick: () => openModelPicker(loc, (updated) => { loc.model = updated.model; paintLook(); }),
      }),
      inRoom
        ? h(
            "div",
            { class: "field" },
            h("div", { class: "label" }, "Turn on the map"),
            h("p", { class: "muted small" }, "Point it the right way in the room. This updates the 3D home map straight away."),
            facingNote,
            h(
              "div",
              { class: "row-actions" },
              button("Turn left", { iconName: "rotateLeft", onclick: () => turnOnMap("left") }),
              button("Turn right", { iconName: "rotateRight", onclick: () => turnOnMap("right") }),
              button("Move on map", { href: `map.html?room=${parent.id}`, iconName: "map", small: true }),
            ),
          )
        : null,
    );
  paintLook();

  fill(
    main,
    whoIs(loc, loc.name, locationIconName(loc)),
    h(
      "form",
      {
        onsubmit: (e) => submitWith(e, err, async () => {
          if (!name.value.trim()) throw new Error("Please type a name for it.");
          const changes = { name: name.value.trim(), hint: hint.value.trim() || null };
          if (!isRoom) changes.type = type;
          await api.locations.update(loc.id, changes);
          location.href = back;
        }),
      },
      field("Name", name),
      isRoom
        ? null
        : h("div", { class: "field" }, h("div", { class: "label" }, "What kind is it?"),
            pillGroup(types.map((t) => ({ key: t, label: t })), type, (v) => { type = v; })),
      field("How to find it", hint, "A short tip for anyone looking for it."),
      isRoom ? null : lookCard,
      h(
        "div",
        { class: "card" },
        h("div", { class: "detail-hero" }, codeChip(loc.code), h("span", {}, "Its label code")),
        h("p", { class: "muted small" }, "The code stays the same, so labels you have already printed keep working."),
      ),
      err,
      h(
        "div",
        { class: "actions" },
        button("Save changes", { primary: true, type: "submit", iconName: "edit" }),
        cancelButton(back),
      ),
      h(
        "div",
        { class: "actions" },
        button("Remove this place", {
          danger: true,
          iconName: "trash",
          onclick: async () => {
            const ok = await confirmSheet(
              `Remove "${loc.name}"? This cannot be undone.`,
              { confirmLabel: "Remove it", danger: true },
            );
            if (!ok) return;
            try {
              await api.locations.remove(loc.id);
              location.href = loc.parent_id ? `location.html?id=${loc.parent_id}` : "index.html";
            } catch (ex) {
              err.show(ex.message || String(ex));
            }
          },
        }),
      ),
    ),
  );
}

async function load() {
  try {
    if (itemId) await editItem();
    else if (placeId) await editPlace();
    else showError(main, new Error("Nothing was chosen to change."));
  } catch (err) {
    showError(main, err, load);
  }
}
load();
