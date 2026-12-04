import { api, mediaUrl } from "./api.js?v=15";
import { homeScope } from "./homes.js?v=15";
import { button, emptyState, h, mountShell, params, pillGroup, plural, showError, fill } from "./ui.js?v=15";

const singleId = Number(params.get("id")) || null;
const { main } = mountShell({
  title: "Print labels",
  backHref: singleId ? `location.html?id=${singleId}` : null,
  activeTab: "home", // Labels has no tab of its own; it is reached from Home
});

const KINDS = [
  { key: "all", label: "Everything" },
  { key: "Loft", label: "Loft cabinets" },
  { key: "Wall", label: "Wall cabinets" },
  { key: "Floor", label: "Floor cabinets" },
];

let locations = [];
let byId = new Map();
let roomFilter = "all";
let kindFilter = "all";

const rootOf = (loc) => {
  let cur = loc;
  while (cur.parent_id) cur = byId.get(cur.parent_id);
  return cur;
};

const byCode = (a, b) => a.code.localeCompare(b.code, undefined, { numeric: true });

function visible() {
  if (singleId) return locations.filter((l) => l.id === singleId);
  return locations
    .filter((l) => roomFilter === "all" || rootOf(l).id === Number(roomFilter))
    .filter((l) => kindFilter === "all" || l.position === kindFilter)
    .sort(byCode);
}

function labelCard(loc) {
  const isLoft = loc.position === "Loft";
  // Loft cabinets are read from below on a step-stool, so they get an extra-large label.
  return h(
    "div",
    { class: "print-label" + (isLoft ? " xl" : "") },
    h("img", {
      class: "qr",
      src: mediaUrl(`${loc.qr_url}?box_size=${isLoft ? 14 : 10}`),
      alt: `QR code for ${loc.code}`,
    }),
    h("div", { class: "label-code" }, loc.code),
  );
}

function render() {
  const list = visible();
  const rooms = locations.filter((l) => l.kind === "room");

  const controls = singleId
    ? null
    : h(
        "div",
        { class: "no-print" },
        h(
          "div",
          { class: "field" },
          h("label", { for: "room-filter" }, "Which room?"),
          (() => {
            const select = h("select", { id: "room-filter" }, h("option", { value: "all" }, "All rooms"),
              rooms.map((r) => h("option", { value: r.id }, `${r.name} (${r.code})`)));
            select.value = roomFilter;
            select.addEventListener("change", () => { roomFilter = select.value; render(); });
            return select;
          })(),
        ),
        h("div", { class: "field" }, h("div", { class: "label" }, "Which cabinets?"),
          pillGroup(KINDS, kindFilter, (v) => { kindFilter = v; render(); })),
      );

  fill(main, 
    controls,
    list.length
      ? [
          h(
            "div",
            { class: "actions no-print" },
            button(`Print ${plural(list.length, "label")}`, { primary: true, iconName: "print", onclick: () => window.print() }),
            h("p", { class: "muted small" }, "Stick each label on its cabinet door. Loft labels print extra large so they can be read from below."),
          ),
          h("div", { class: "labels" }, list.map(labelCard)),
        ]
      : emptyState("No labels match. Try choosing a different room or cabinet type."),
  );
}

async function load() {
  try {
    locations = await api.locations.list(homeScope());
    byId = new Map(locations.map((l) => [l.id, l]));
    if (singleId && !byId.has(singleId)) throw new Error("We could not find that place.");
    render();
  } catch (err) {
    showError(main, err, load);
  }
}
load();
window.addEventListener("fmi-home-changed", () => load());
