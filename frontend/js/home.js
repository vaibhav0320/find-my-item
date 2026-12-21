import { api } from "./api.js?v=24";
import { homeMinimap } from "./minimap.js?v=24";
import { homeScope } from "./homes.js?v=24";
import { mountInvitations } from "./invitations.js?v=24";
import {
  button, emptyState, fill, h, icon, locationTile, mountShell, showError,
} from "./ui.js?v=24";

const { main } = mountShell({ title: "Find My Item", activeTab: "home" });
mountInvitations(main);

async function load() {
  try {
    const scope = homeScope();
    const [allLocations, floors, unplacedItems] = await Promise.all([
      api.locations.list(scope),
      api.floors.list(scope).catch(() => []),
      api.items.list({ unplaced: true, ...scope }).catch(() => []),
    ]);
    const rooms = allLocations.filter((l) => l.kind === "room");
    const unplacedCount = unplacedItems.length;
    if (!rooms.length) {
      if (unplacedCount) {
        fill(
          main,
          h(
            "div",
            { class: "card" },
            h("h2", {}, `${unplacedCount} ${unplacedCount === 1 ? "item" : "items"} saved without a place`),
            h("p", { class: "muted" }, "You can search or view these items right now, or add rooms whenever you are ready."),
            h(
              "div",
              { class: "actions" },
              button(`See items (${unplacedCount})`, { href: "items.html?filter=unplaced", primary: true, iconName: "list" }),
              button("Add another item", { href: "add.html?mode=item&location_id=none", iconName: "plus" }),
              button("Search", { href: "search.html", iconName: "search" }),
              button("Add my first room", { href: "add.html?mode=room", iconName: "door" }),
            ),
          ),
        );
        return;
      }
      fill(
        main,
        emptyState(
          "Nothing here yet. Start by adding a room, or jot down an item without a place.",
          h(
            "div",
            { class: "actions" },
            button("Add my first room", { href: "add.html?mode=room", primary: true, iconName: "plus" }),
            button("Add an item without a place", { href: "add.html?mode=item&location_id=none", iconName: "list" }),
          ),
        ),
      );
      return;
    }

    const placedItems = rooms.reduce((sum, r) => sum + (r.item_count || 0), 0);
    const totalItems = placedItems + unplacedCount;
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
          h("a", { class: "tile add needs-edit", href: "add.html?mode=room" }, "+ Add a room"),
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
          unplacedCount
            ? h(
                "a",
                { class: "stat-pill stat-adhoc", href: "items.html?filter=unplaced" },
                `${unplacedCount} without a place`,
              )
            : null,
        ),
        h(
          "div",
          { class: "actions hero-actions" },
          button("Search for an item or place", { href: "search.html", primary: true, iconName: "search" }),
          button("Scan a place label", { href: "scan.html", iconName: "scan" }),
        ),
      ),
    );
  } catch (err) {
    showError(main, err, load);
  }
}
load();
window.addEventListener("fmi-home-changed", () => load());
