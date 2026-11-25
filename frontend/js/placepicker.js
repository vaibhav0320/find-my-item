// "Choose a place" control: a list of every place PLUS (when the camera is usable) a button
// that scans a place label. Used by the bulk add / bulk move screens.
import { api } from "./api.js?v=5";
import { button, h } from "./ui.js?v=5";
import { cameraProblem, createScanner, parsePlaceToken, secureButtons } from "./scanner.js?v=5";

let activeScanner = null; // only one camera view may be open at a time

/**
 * placePicker({ locations, selectedId, placeholder, onChange }) -> { element, getId, setId }
 * `placeholder` (e.g. "Choose a place…") adds an empty first choice so nothing is pre-selected by accident.
 */
export function placePicker({ locations, selectedId = null, placeholder = null, onChange = () => {} }) {
  const byId = new Map(locations.map((l) => [l.id, l]));
  const fullName = (loc) => {
    const names = [];
    for (let cur = loc; cur; cur = byId.get(cur.parent_id)) names.unshift(cur.name);
    return names.join(" › ");
  };

  const select = h("select", { "aria-label": "Place" });
  if (placeholder) select.append(h("option", { value: "" }, placeholder));
  [...locations]
    .sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }))
    .forEach((loc) => select.append(h("option", { value: loc.id }, `${fullName(loc)}  (${loc.code})`)));
  select.value = selectedId && byId.has(selectedId) ? String(selectedId) : placeholder ? "" : String(select.options[0]?.value ?? "");

  const status = h("div", { class: "help", role: "status", "aria-live": "polite" });
  const getId = () => (select.value ? Number(select.value) : null);
  const setId = (id) => { select.value = String(id); onChange(getId()); };
  select.addEventListener("change", () => { status.textContent = ""; onChange(getId()); });

  const parts = [select];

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
          if (!byId.has(place.id)) throw new Error("That place is new. Please reload this page and try again.");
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

  parts.push(status);
  return { element: h("div", { class: "place-picker" }, ...parts), getId, setId };
}
