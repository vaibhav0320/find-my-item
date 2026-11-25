import { api } from "./api.js?v=5";
import { homeMinimap } from "./minimap.js?v=5";
import { button, emptyState, fill, h, icon, locationTile, mountShell, showError } from "./ui.js?v=5";

const { main } = mountShell({ title: "Find My Item", activeTab: "home" });

async function load() {
  try {
    const [allLocations, floors] = await Promise.all([
      api.locations.list(),
      api.floors.list().catch(() => []), // the map still works (one floor) if this fails
    ]);
    const rooms = allLocations.filter((l) => l.kind === "room");
    if (!rooms.length) {
      fill(
        main,
        emptyState(
          "Nothing here yet. Start by adding a room, for example Kitchen or Bedroom.",
          button("Add my first room", { href: "add.html?mode=room", primary: true, iconName: "plus" }),
        ),
      );
      return;
    }

    const totalItems = rooms.reduce((sum, r) => sum + (r.item_count || 0), 0);
    const totalAreas = Math.max(0, allLocations.length - rooms.length);

    fill(
      main,
      homeMinimap({ locations: allLocations, floors, allowArrange: true, title: "Map of your home" }),
      h(
        "details",
        { class: "rooms-expander" },
        h(
          "summary",
          { class: "rooms-summary" },
          h(
            "span",
            { class: "rooms-summary-title" },
            icon("door", 22),
            h("span", {}, "All rooms"),
            h("span", { class: "count" }, `(${rooms.length})`),
          ),
          icon("chevron", 20),
        ),
        h(
          "div",
          { class: "grid rooms-grid" },
          rooms.map(locationTile),
          h("a", { class: "tile add", href: "add.html?mode=room" }, "+ Add a room"),
        ),
      ),
      h(
        "section",
        { class: "hero-card" },
        h(
          "div",
          { class: "hero-stats" },
          h("span", { class: "stat-pill stat-blue" }, `${rooms.length} ${rooms.length === 1 ? "room" : "rooms"}`),
          h("span", { class: "stat-pill stat-indigo" }, `${totalAreas} ${totalAreas === 1 ? "cabinet" : "cabinets"}`),
          h("span", { class: "stat-pill stat-teal" }, `${totalItems} ${totalItems === 1 ? "item" : "items"}`),
        ),
        h(
          "div",
          { class: "actions hero-actions" },
          button("Search for an item or place", { href: "search.html", primary: true, iconName: "search" }),
          button("Scan a place label", { href: "scan.html", iconName: "scan" }),
        ),
      ),
      h(
        "div",
        { class: "actions" },
        button("Print labels", { href: "labels.html", iconName: "qr" }),
        button("Save a backup copy", { href: api.backupUrl(), iconName: "download" }),
      ),
    );
  } catch (err) {
    showError(main, err, load);
  }
}
load();
