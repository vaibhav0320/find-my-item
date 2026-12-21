import { api, mediaUrl } from "./api.js?v=22";
import { adoptHomeFromRecord } from "./homes.js?v=22";
import { homeMinimap } from "./minimap.js?v=22";
import {
  button, codeChip, confirmSheet, errorBox, fileButton, fill, formatItemPath, h, mountShell, openPhotoSheet, params, plural, showError, thumb,
} from "./ui.js?v=22";

const id = Number(params.get("id"));
const { main } = mountShell({ title: "Loading…" });

function photoSection(item, err) {
  const uploadFiles = async (files) => {
    try {
      for (const file of files) await api.items.uploadPhoto(item.id, file);
      load();
    } catch (ex) {
      err.show(ex.message || String(ex));
    }
  };
  const removePhoto = async (photoId) => {
    if (!(await confirmSheet("Remove this photo?", { confirmLabel: "Remove photo", danger: true }))) return;
    try {
      await api.photos.remove(photoId);
      load();
    } catch (ex) {
      err.show(ex.message || String(ex));
    }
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
            openPhotoSheet(mediaUrl(p.url), `Photo of ${item.name}`, {
              changeLabel: "Add photo",
              onChangeFile: uploadFiles,
              onRemove: () => removePhoto(p.id),
            }),
        },
        h("img", { src: mediaUrl(p.thumb_url), alt: `Photo of ${item.name}`, width: 80, height: 80, loading: "lazy" }),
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
    const item = await api.items.get(id);
    adoptHomeFromRecord(item);
    const scope = { home_id: item.home_id };
    const [allLocations, floors] = await Promise.all([
      api.locations.list(scope).catch(() => []),
      api.floors.list(scope).catch(() => []),
    ]);
    const where = item.location_path || [];
    const hasPlace = Boolean(item.location_id && where.length);
    const last = hasPlace ? where[where.length - 1] : null;
    mountShell({
      title: item.name,
      backHref: hasPlace ? `location.html?id=${item.location_id}` : "items.html",
      crumbs: hasPlace ? where : [{ name: "All items", href: "items.html" }, { name: item.name }],
    });

    const err = errorBox();

    const uploadItemPhotos = async (files) => {
      try {
        for (const file of files) await api.items.uploadPhoto(item.id, file);
        load();
      } catch (ex) {
        err.show(ex.message || String(ex));
      }
    };

    fill(main,
      err,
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
                  try {
                    await api.photos.remove(item.photos[0].id);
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
            h("div", { class: "row-title" }, item.name),
            h(
              "div",
              { class: "muted small" },
              hasPlace
                ? `${plural(item.quantity, "item")} · Kept in ${last.name}`
                : `${plural(item.quantity, "item")} · No place assigned yet`,
            ),
            h("div", { class: "muted small" }, item.has_photo ? "Tap photo to view or edit" : "Tap icon to add a photo"),
          ),
          hasPlace ? codeChip(last.code) : h("span", { class: "code-chip pos-adhoc" }, "No place"),
        ),
        h("h2", {}, "Where to find it"),
        hasPlace
          ? [
              h("p", { class: "where-path" }, formatItemPath(item)),
              button(`Go to ${last.name} (${last.code})`, { href: `location.html?id=${last.id}`, primary: true, iconName: "box" }),
            ]
          : [
              h("p", { class: "where-path muted" }, "Not put in a specific room or cabinet yet."),
              button("Put it in a place", { href: `edit.html?item=${item.id}`, primary: true, iconName: "box" }),
            ],
      ),
      hasPlace && allLocations.length
        ? homeMinimap({
            locations: allLocations,
            floors,
            activeLocationId: item.location_id,
            pin: {
              label: item.name,
              subLabel: `${last.name} (${last.code})`,
              href: `location.html?id=${last.id}`,
            },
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
          button(hasPlace ? "Change details or move it" : "Change details or put in a place", {
            href: `edit.html?item=${item.id}`,
            primary: true,
            iconName: "edit",
          }),
        ),
      ),
      photoSection(item, err),
      h(
        "div",
        { class: "actions" },
        button("Remove this item", {
          danger: true,
          needsEdit: true,
          iconName: "trash",
          onclick: async () => {
            if (!(await confirmSheet(`Remove "${item.name}"? This cannot be undone.`, { confirmLabel: "Remove it", danger: true }))) return;
            try {
              await api.items.remove(item.id);
              location.href = hasPlace ? `location.html?id=${item.location_id}` : "items.html";
            } catch (ex) {
              err.show(ex.message || String(ex));
              err.scrollIntoView({ behavior: "smooth", block: "center" });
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
