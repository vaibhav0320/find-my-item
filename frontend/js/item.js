import { api, API_BASE } from "./api.js?v=5";
import { homeMinimap } from "./minimap.js?v=5";
import {
  button, codeChip, confirmSheet, fileButton, fill, formatItemPath, h, mountShell, openPhotoSheet, params, plural, showError, thumb,
} from "./ui.js?v=5";

const id = Number(params.get("id"));
const { main } = mountShell({ title: "Loading…" });

function photoSection(item) {
  const uploadFiles = async (files) => {
    try {
      for (const file of files) await api.items.uploadPhoto(item.id, file);
    } catch (err) {
      alert(err.message);
    }
    load();
  };
  const removePhoto = async (photoId) => {
    if (!(await confirmSheet("Remove this photo?", { confirmLabel: "Remove photo", danger: true }))) return;
    try { await api.photos.remove(photoId); load(); } catch (err) { alert(err.message); }
  };
  const tiles = item.photos.map((p) =>
    h(
      "div",
      { class: "photo-tile" },
      h(
        "button",
        {
          type: "button",
          class: "photo-tile-btn",
          "aria-label": "View or edit this photo",
          title: "Tap to view or edit photo",
          onclick: () =>
            openPhotoSheet(API_BASE + p.url, `Photo of ${item.name}`, {
              changeLabel: "Add photo",
              onChangeFile: uploadFiles,
              onRemove: () => removePhoto(p.id),
            }),
        },
        h("img", { src: API_BASE + p.thumb_url, alt: `Photo of ${item.name}`, width: 80, height: 80, loading: "lazy" }),
      ),
    ),
  );
  return h(
    "div",
    { class: "card" },
    h("div", { class: "photo-card-head" },
      h("h2", {}, item.photos.length ? "Photos" : "No photo yet"),
      fileButton(item.photos.length ? "Add photo" : "Add a photo", {
        small: true,
        multiple: true,
        onFiles: uploadFiles,
      }),
    ),
    tiles.length ? h("div", { class: "photo-strip" }, tiles) : null,
    tiles.length ? h("div", { class: "muted small" }, "Tap any photo to enlarge or remove it.") : null,
  );
}

async function load() {
  try {
    const [item, allLocations, floors] = await Promise.all([
      api.items.get(id),
      api.locations.list().catch(() => []),
      api.floors.list().catch(() => []),
    ]);
    const where = item.location_path;
    const last = where[where.length - 1];
    mountShell({
      title: item.name,
      backHref: `location.html?id=${item.location_id}`,
      crumbs: where,
    });

    const uploadItemPhotos = async (files) => {
      try {
        for (const file of files) await api.items.uploadPhoto(item.id, file);
      } catch (err) {
        alert(err.message);
      }
      load();
    };

    fill(main, 
      h(
        "div",
        { class: "card detail-card" },
        h(
          "div",
          { class: "detail-hero" },
          thumb(item, {
            size: 72,
            fallback: "camera",
            imgClass: "photo-big",
            fullUrl: item.photos[0]?.url || null,
            alt: `Photo of ${item.name}`,
            onChangeFile: uploadItemPhotos,
            onRemove: item.photos[0]
              ? async () => {
                  if (!(await confirmSheet("Remove this photo?", { confirmLabel: "Remove photo", danger: true }))) return;
                  try { await api.photos.remove(item.photos[0].id); load(); } catch (err) { alert(err.message); }
                }
              : null,
          }),
          h(
            "div",
            { class: "detail-hero-text" },
            h("div", { class: "row-title" }, item.name),
            h(
              "div",
              { class: "muted small" },
              `${plural(item.quantity, "item")} · Kept in ${last.name}`,
            ),
            h("div", { class: "muted small" }, item.has_photo ? "Tap photo to view or edit" : "Tap icon to add a photo"),
          ),
          codeChip(last.code),
        ),
        h("h2", {}, "Where to find it"),
        h("p", { class: "where-path" }, formatItemPath(item)),
        button(`Go to ${last.name} (${last.code})`, { href: `location.html?id=${last.id}`, primary: true, iconName: "box" }),
      ),
      allLocations.length
        ? homeMinimap({
            locations: allLocations,
            floors,
            activeLocationId: item.location_id,
            title: "Where to find it on the home map",
          })
        : null,
      h(
        "div",
        { class: "card" },
        h(
          "dl",
          { class: "facts" },
          h("dt", {}, "How many"), h("dd", {}, item.quantity),
          item.description ? [h("dt", {}, "Notes"), h("dd", {}, item.description)] : null,
          item.tags.length ? [h("dt", {}, "Tags"), h("dd", {}, item.tags.join(", "))] : null,
        ),
        h(
          "div",
          { class: "actions" },
          button("Change details or move it", { href: `edit.html?item=${item.id}`, primary: true, iconName: "edit" }),
        ),
      ),
      photoSection(item),
      h(
        "div",
        { class: "actions" },
        button("Remove this item", {
          danger: true,
          iconName: "trash",
          onclick: async () => {
            if (!(await confirmSheet(`Remove "${item.name}"? This cannot be undone.`, { confirmLabel: "Remove it", danger: true }))) return;
            try {
              await api.items.remove(item.id);
              location.href = `location.html?id=${item.location_id}`;
            } catch (err) {
              alert(err.message);
            }
          },
        }),
      ),
    );
  } catch (err) {
    showError(main, err, load);
  }
}

if (!id) showError(main, new Error("No item was chosen."));
else load();
