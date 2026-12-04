// "Choose a place" control: a list of every place PLUS (when the camera is usable) a button
// that scans a place label. Used by the bulk add / bulk move screens.
import { api } from "./api.js?v=15";
import { button, h } from "./ui.js?v=15";
import { cameraProblem, createScanner, parsePlaceToken, secureButtons } from "./scanner.js?v=15";

let activeScanner = null; // only one camera view may be open at a time

export const NONE_PLACE_VALUE = "__none__";

/**
 * placePicker({ locations, selectedId, placeholder, allowNone, noneLabel, selectNone, onChange })
 * -> { element, getId, setId, isNone, hasChoice }
 * `placeholder` (e.g. "Choose a place…") adds an empty first choice so nothing is pre-selected by accident.
 * `allowNone` adds an explicit "no place / adhoc" choice distinct from `placeholder`.
 */
export function placePicker({
  locations,
  selectedId = null,
  placeholder = null,
  allowNone = false,
  noneLabel = "No specific place yet (adhoc)",
  selectNone = false,
  onChange = () => {},
  showHomeName = false,
}) {
  const byId = new Map(locations.map((l) => [l.id, l]));
  const fullName = (loc) => {
    const names = [];
    for (let cur = loc; cur; cur = byId.get(cur.parent_id)) names.unshift(cur.name);
    return names.join(" › ");
  };

  const select = h("select", { "aria-label": "Place" });
  if (placeholder) select.append(h("option", { value: "" }, placeholder));
  if (allowNone) select.append(h("option", { value: NONE_PLACE_VALUE }, noneLabel));
  [...locations]
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }))
    .forEach((loc) => {
      const homeBit = showHomeName && loc.home_name ? `${loc.home_name} · ` : "";
      select.append(h("option", { value: loc.id }, `${homeBit}${fullName(loc)}  (${loc.code})`));
    });
  if (selectedId && byId.has(selectedId)) {
    select.value = String(selectedId);
  } else if (selectNone && allowNone) {
    select.value = NONE_PLACE_VALUE;
  } else if (placeholder) {
    select.value = "";
  } else if (allowNone && selectedId === null) {
    select.value = NONE_PLACE_VALUE;
  } else {
    select.value = String(select.options[0]?.value ?? "");
  }

  const status = h("div", { class: "help", role: "status", "aria-live": "polite" });
  const isNone = () => select.value === NONE_PLACE_VALUE;
  const hasChoice = () => select.value !== "";
  const getId = () => (select.value && select.value !== NONE_PLACE_VALUE ? Number(select.value) : null);
  const setId = (id) => {
    select.value = id === null && allowNone ? NONE_PLACE_VALUE : String(id ?? "");
    onChange(getId(), isNone());
  };
  select.addEventListener("change", () => { status.textContent = ""; onChange(getId(), isNone()); });

  const parts = [select];

  if (locations.length) {
    if (cameraProblem()) {
      // Same fix as the Scan tab: the camera needs the secure version of the page.
      parts.push(h("div", { class: "help" }, "The camera needs the secure version of this page. For now, please pick from the list."), secureButtons());
    } else {
      const scanButton = button("Scan the label", { iconName: "scan" });
      const closeButton = button("Close the camera", { iconName: "back" });
      closeButton.hidden = true;

      const scanner = createScanner({
        onStateChange: (running) => { scanButton.hidden = running; closeButton.hidden = !running; },
        onCode: async (text) => {
          const token = parsePlaceToken(text);
          if (!token) { status.textContent = "That code is not one of our place labels. Please try another."; return; }
          try {
            const place = await api.locations.byToken(token);
            if (!byId.has(place.id)) {
              const row = {
                id: place.id,
                name: place.name,
                code: place.code,
                parent_id: place.parent_id,
                home_name: place.home_name,
              };
              byId.set(place.id, row);
              locations.push(row);
              const homeBit = showHomeName && row.home_name ? `${row.home_name} · ` : "";
              const path = place.path?.length
                ? place.path.map((p) => p.name).join(" › ")
                : row.name;
              select.append(h("option", { value: row.id }, `${homeBit}${path}  (${row.code})`));
            }
            setId(place.id);
            status.textContent = `Scanned: ${fullName(byId.get(place.id))}`;
            scanner.stop();
          } catch (err) {
            status.textContent = err.message;
          }
        },
      });

      scanButton.addEventListener("click", async () => {
        if (activeScanner && activeScanner !== scanner) activeScanner.stop();
        try {
          await scanner.start();
          activeScanner = scanner;
          status.textContent = "Point the camera at the square code on the cabinet.";
        } catch (err) {
          status.textContent = err.message;
        }
      });
      closeButton.addEventListener("click", () => { scanner.stop(); status.textContent = ""; });

      parts.push(h("div", { class: "actions" }, scanButton, closeButton), scanner.element);
    }
  }

  parts.push(status);
  return { element: h("div", { class: "place-picker" }, ...parts), getId, setId, isNone, hasChoice };
}
