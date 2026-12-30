import { api } from "./api.js?v=30";
import { adoptHomeFromRecord, homeScope } from "./homes.js?v=30";
import { homeMinimap } from "./minimap.js?v=30";
import {
  button, codeChip, confirmSheet, emptyState, errorBox, h, icon, itemRow, locationIconName, locationTile,
  MAP_FACING, mountShell, params, plural, showError, thumb, fill } from "./ui.js?v=30";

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

// One card for everything about this place: picture on the left, name, details and actions on the right.
function placeCard(loc, { err, inRoom, parentHref }) {
  const isRoom = loc.kind === "room";
  const bits = [loc.type, loc.position && loc.kind === "container" ? `${loc.position} position` : null].filter(Boolean);
  const mapRot = [0, 90, 180, 270].includes(loc.plan_rot) ? loc.plan_rot : 0;

  // The picture is half the card wide, so use the full photo rather than the small list thumbnail.
  const picture = thumb({ ...loc, thumb_url: loc.photo_url || loc.thumb_url }, {
    size: 160,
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
  });

  const turnOnMap = async () => {
    try {
      await api.locations.turnOnMap(loc.id, "right");
      load();
    } catch (ex) {
      err.show(ex.message);
    }
  };

  const removePlace = async () => {
    if (!(await confirmSheet(`Remove "${loc.name}"? This cannot be undone.`, { confirmLabel: "Remove it", danger: true }))) return;
    try {
      await api.locations.remove(loc.id);
      location.href = parentHref;
    } catch (ex) {
      err.show(ex.message || String(ex));
      err.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  return h(
    "div",
    { class: "card detail-card place-card" },
    h(
      "div",
      { class: "place-card-split" },
      h(
        "div",
        { class: "place-card-media" },
        picture,
        h(
          "div",
          { class: "muted small" + (loc.has_photo ? "" : " needs-edit") },
          loc.has_photo ? "Tap photo to view or edit" : "Tap icon to add a photo",
        ),
      ),
      h(
        "div",
        { class: "place-card-info" },
        h("h2", { class: "place-card-name" }, loc.name),
        codeChip(loc.code, loc.position),
        bits.length ? h("div", { class: "muted small" }, bits.join(" · ")) : null,
        h("div", { class: "muted small" }, plural(loc.item_count || 0, "item")),
        h(
          "div",
          { class: "place-card-actions" },
          button("Add item", { href: `add.html?mode=item&location_id=${loc.id}`, primary: true, iconName: "plus" }),
          button(isRoom ? "Add furniture" : "Add shelf or box", { href: `add.html?mode=cabinet&parent_id=${loc.id}`, iconName: "box" }),
          button("Edit details", { href: `edit.html?place=${loc.id}`, iconName: "edit" }),
          button("Print label", { href: `labels.html?id=${loc.id}`, iconName: "qr" }),
          isRoom ? button("Arrange map", { href: `map.html?room=${loc.id}`, iconName: "map" }) : null,
          inRoom ? button("Turn on map", { iconName: "rotateRight", needsEdit: true, onclick: turnOnMap }) : null,
          button("Remove place", { danger: true, needsEdit: true, iconName: "trash", onclick: removePlace }),
        ),
      ),
    ),
    loc.hint ? h("div", { class: "hint-box" }, h("strong", {}, "How to find it:"), h("span", {}, loc.hint)) : null,
    inRoom
      ? h(
          "p",
          { class: "muted small" },
          `On the home map this faces ${MAP_FACING[mapRot] || "south"}.`,
          h("span", { class: "needs-edit" }, " Use Turn on map, or Edit details → Turn on the map, to turn it left or right."),
        )
      : null,
    h(
      "details",
      { class: "place-card-more needs-edit" },
      h("summary", {}, icon("chevron", 20), "More options"),
      h(
        "div",
        { class: "actions" },
        button("Add many items here", { href: `bulk-add.html?location_id=${loc.id}`, iconName: "list" }),
        button("Move items into here", { href: `bulk-move.html?to=${loc.id}`, iconName: "box" }),
        loc.item_count ? button("Move items out of here", { href: `bulk-move.html?from=${loc.id}`, iconName: "back" }) : null,
      ),
    ),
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
  const err = errorBox();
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
    placeCard(loc, { err, inRoom, parentHref }),
    ...childSections(loc, children),
    h("h2", { class: "section-title" }, "Items kept here", h("span", { class: "count" }, `(${items.length})`)),
    items.length
      ? itemsListEl
      : emptyState("No items stored directly here yet."),
    loc.item_count > items.length
      ? h("p", { class: "muted small" }, `${plural(loc.item_count, "item")} in total, including everything inside.`)
      : null,
    mapCard,
  );
}

if (!id) showError(main, new Error("No place was chosen."));
else load();
