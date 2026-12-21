import { api } from "./api.js?v=24";
import { adoptHomeFromRecord, homeScope } from "./homes.js?v=24";
import { homeMinimap } from "./minimap.js?v=24";
import {
  button, codeChip, confirmSheet, emptyState, errorBox, fileButton, h, itemRow, locationIconName, locationTile,
  MAP_FACING, mountShell, params, photoImg, plural, showError, thumb, fill } from "./ui.js?v=24";

const id = Number(params.get("id"));
const shell = mountShell({ title: "Loading…", activeTab: "home" });
const main = shell.main;

const GROUPS = [
  { key: "Loft", label: "Loft cabinets (up near the ceiling)" },
  { key: "Wall", label: "Wall cabinets & shelves" },
  { key: "Floor", label: "On the floor (cabinets, shelves & furniture)" },
];

async function load() {
  try {
    const [loc, allLocations, items, floors] = await Promise.all([
      api.locations.get(id),
      api.locations.list(homeScope()),
      api.locations.items(id),
      api.floors.list(homeScope()).catch(() => []),
    ]);
    adoptHomeFromRecord(loc);
    const children = allLocations.filter((l) => l.parent_id === id);
    const parentHref = loc.parent_id ? `location.html?id=${loc.parent_id}` : "index.html";
    mountShell({
      title: loc.name,
      backHref: parentHref,
      crumbs: loc.path,
      activeTab: "home",
    });
    render(loc, children, items, parentHref, allLocations, floors);
  } catch (err) {
    showError(main, err, load);
  }
}

function identity(loc, err) {
  const bits = [loc.type, loc.position && loc.kind === "container" ? `${loc.position} position` : null].filter(Boolean);
  return h(
    "div",
    { class: "card detail-card" },
    h(
      "div",
      { class: "detail-hero" },
      thumb(loc, {
        size: 72,
        fallback: locationIconName(loc),
        imgClass: "photo-big",
        fullUrl: loc.photo_url,
        alt: `Photo of ${loc.name}`,
        onChangeFile: async ([file]) => {
          try {
            await api.locations.uploadPhoto(loc.id, file);
            load();
          } catch (ex) {
            err.show(ex.message || String(ex));
          }
        },
        onRemove: loc.has_photo
          ? async () => {
              if (!(await confirmSheet("Remove this photo?", { confirmLabel: "Remove photo", danger: true }))) return;
              try {
                await api.locations.removePhoto(loc.id);
                load();
              } catch (ex) {
                err.show(ex.message || String(ex));
              }
            }
          : null,
      }),
      h(
        "div",
        { class: "detail-hero-text" },
        codeChip(loc.code, loc.position),
        bits.length ? h("div", { class: "muted small" }, bits.join(" · ")) : null,
        h("div", { class: "muted small" }, loc.has_photo ? "Tap photo to view or edit" : "Tap icon to add a photo"),
      ),
    ),
    loc.hint ? h("div", { class: "hint-box" }, h("strong", {}, "How to find it:"), h("span", {}, loc.hint)) : null,
  );
}

function childSections(loc, children) {
  if (!children.length) return [];
  const isRoom = loc.kind === "room";
  if (!isRoom) {
    return [
      h("h2", { class: "section-title" }, "Inside ", loc.name, h("span", { class: "count" }, `(${children.length})`)),
      h("div", { class: "grid" }, children.map(locationTile)),
    ];
  }
  return GROUPS.flatMap((g) => {
    const group = children.filter((c) => (c.position || "Floor") === g.key);
    if (!group.length) return [];
    return [
      h("h2", { class: "section-title" }, g.label, h("span", { class: "count" }, `(${group.length})`)),
      h("div", { class: "grid" }, group.map(locationTile)),
    ];
  });
}

function render(loc, children, items, parentHref, allLocations, floors) {
  const isRoom = loc.kind === "room";
  const parent = loc.parent_id ? allLocations.find((l) => l.id === loc.parent_id) : null;
  const inRoom = loc.kind === "container" && parent?.kind === "room";
  const addChildLabel = isRoom ? "Add a shelf, cabinet or furniture here" : "Add a shelf, drawer or box here";
  const err = errorBox();
  const mapRot = [0, 90, 180, 270].includes(loc.plan_rot) ? loc.plan_rot : 0;
  let pinnedItem = null;
  const itemsListEl = h("div", { class: "list" });

  const mapCard = homeMinimap({
    locations: allLocations,
    floors,
    activeLocationId: loc.id,
    pin: { label: loc.name, subLabel: loc.code },
    title: "Where this place is in your home",
  });

  function paintItemsList() {
    fill(
      itemsListEl,
      items.map((i) =>
        itemRow(i, {
          isPinned: pinnedItem?.id === i.id,
          onPin: (picked) => {
            if (pinnedItem?.id === picked.id) {
              pinnedItem = null;
              mapCard?.setPin({ activeLocationId: loc.id, pin: { label: loc.name, subLabel: loc.code } });
            } else {
              pinnedItem = picked;
              mapCard?.setPin({
                activeLocationId: picked.location_id,
                pin: { label: picked.name, subLabel: `${loc.name} (${loc.code})`, href: `item.html?id=${picked.id}` },
              });
              mapCard?.scrollIntoView({ behavior: "smooth", block: "nearest" });
            }
            paintItemsList();
          },
        }),
      ),
    );
  }
  if (items.length) paintItemsList();

  fill(main,
    err,
    identity(loc, err),
    h(
      "div",
      { class: "actions" },
      button("Add an item here", { href: `add.html?mode=item&location_id=${loc.id}`, primary: true, iconName: "plus" }),
      button(addChildLabel, { href: `add.html?mode=cabinet&parent_id=${loc.id}`, iconName: "box" }),
      isRoom ? button("Arrange room map", { href: `map.html?room=${loc.id}`, iconName: "map" }) : null,
      inRoom
        ? button("Turn on map", {
            iconName: "rotateRight",
            onclick: async () => {
              try {
                await api.locations.turnOnMap(loc.id, "right");
                load();
              } catch (ex) {
                err.show(ex.message);
              }
            },
          })
        : null,
      button("Print this label", { href: `labels.html?id=${loc.id}`, iconName: "qr" }),
      button("Change name or details", { href: `edit.html?place=${loc.id}`, iconName: "edit" }),
    ),
    inRoom
      ? h(
          "p",
          { class: "muted small" },
          `On the home map this faces ${MAP_FACING[mapRot] || "south"}. Use Turn on map or Change name or details → Turn on the map for left/right.`,
        )
      : null,
    ...childSections(loc, children),
    h("h2", { class: "section-title" }, "Items kept here", h("span", { class: "count" }, `(${items.length})`)),
    items.length
      ? itemsListEl
      : emptyState("No items stored directly here yet."),
    loc.item_count > items.length
      ? h("p", { class: "muted small" }, `${plural(loc.item_count, "item")} in total, including everything inside.`)
      : null,
    mapCard,
    h("h2", { class: "section-title" }, "Many items at once"),
    h(
      "div",
      { class: "actions" },
      button("Add many items here", { href: `bulk-add.html?location_id=${loc.id}`, iconName: "list" }),
      button("Move items into here", { href: `bulk-move.html?to=${loc.id}`, iconName: "box" }),
      loc.item_count ? button("Move items out of here", { href: `bulk-move.html?from=${loc.id}`, iconName: "back" }) : null,
    ),
    h(
      "div",
      { class: "actions" },
      button("Remove this place", {
        danger: true,
        needsEdit: true,
        iconName: "trash",
        onclick: async () => {
          if (!(await confirmSheet(`Remove "${loc.name}"? This cannot be undone.`, { confirmLabel: "Remove it", danger: true }))) return;
          try {
            await api.locations.remove(loc.id);
            location.href = parentHref;
          } catch (ex) {
            err.show(ex.message || String(ex));
            err.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        },
      }),
    ),
  );
}

if (!id) showError(main, new Error("No place was chosen."));
else load();
