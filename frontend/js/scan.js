import { api } from "./api.js?v=14";
import { button, h, icon, mountShell, showError, fill } from "./ui.js?v=14";
import { cameraProblem, createScanner, looksLikeCode, parsePlaceToken, restoreButton, secureButtons } from "./scanner.js?v=14";

const { main } = mountShell({ title: "Scan a place", activeTab: "scan" });

let locations = [];
let byId = new Map();
let busy = false; // ignore further scans while we are opening a place

const fullName = (loc) => {
  const names = [];
  for (let cur = loc; cur; cur = byId.get(cur.parent_id)) names.unshift(cur.name);
  return names.join(" › ");
};

const openPlace = (loc) => { location.href = `location.html?id=${loc.id}`; };

const status = h("div", { class: "notice", role: "status", "aria-live": "polite" });
const setStatus = (text, isError = false) => {
  status.textContent = text;
  status.classList.toggle("error", isError);
  status.hidden = !text;
};
setStatus("");

// When a label is not in the app (for example after all data was lost) offer to bring that place back,
// so the printed label never has to be replaced.
const restoreSlot = h("div", { class: "actions" });
restoreSlot.hidden = true;
function offerRestore(code) {
  const show = looksLikeCode(code);
  fill(restoreSlot, show ? restoreButton(code) : null);
  restoreSlot.hidden = !show;
}

async function handleCode(text) {
  if (busy) return;
  offerRestore("");
  const token = parsePlaceToken(text);
  if (!token) {
    setStatus("That code is not one of our place labels. Please try another label.", true);
    return;
  }
  busy = true;
  try {
    const place = await api.locations.byToken(token);
    setStatus(`Found: ${place.name} (${place.code}). Opening…`);
    scanner.stop();
    openPlace(place);
  } catch (err) {
    busy = false;
    setStatus(err.message, true);
    offerRestore(token);
  }
}

const startButton = button("Open the camera", { primary: true, iconName: "scan" });
const stopButton = button("Close the camera", { iconName: "back" });
stopButton.hidden = true;

const scanner = createScanner({
  onCode: handleCode,
  onStateChange: (running) => {
    startButton.hidden = running;
    stopButton.hidden = !running;
  },
});

startButton.addEventListener("click", async () => {
  setStatus("");
  busy = false;
  try {
    await scanner.start();
    setStatus("Point the camera at the square code on the cabinet.");
  } catch (err) {
    setStatus(err.message, true);
  }
});
stopButton.addEventListener("click", () => { scanner.stop(); setStatus(""); });

function pickerSection() {
  const select = h("select", { id: "place-select", "aria-label": "Place" });
  for (const loc of locations) select.append(h("option", { value: loc.id }, `${fullName(loc)}  (${loc.code})`));
  const codeInput = h("input", { type: "text", id: "code-input", placeholder: "For example: BED-L1", autocapitalize: "characters", autocorrect: "off", autocomplete: "off", spellcheck: "false", enterkeyhint: "go" });
  const codeError = h("div", { class: "help", role: "alert" });

  return h(
    "div",
    {},
    h("h2", { class: "section-title" }, "Or pick the place yourself"),
    h("div", { class: "field" }, h("label", { for: "place-select" }, "Choose from the list"), select),
    button("Open this place", { onclick: () => openPlace(byId.get(Number(select.value))) }),
    h("h2", { class: "section-title" }, "Or type the code on the label"),
    h(
      "form",
      {
        onsubmit: async (e) => {
          e.preventDefault();
          codeError.textContent = "";
          offerRestore("");
          if (!codeInput.value.trim()) { codeError.textContent = "Please type the code first."; return; }
          try { openPlace(await api.locations.byCode(codeInput.value)); }
          catch (err) { codeError.textContent = err.message; offerRestore(codeInput.value.trim()); }
        },
      },
      h("div", { class: "field" }, h("label", { for: "code-input" }, "Label code"), codeInput, codeError),
      button("Find it", { type: "submit" }),
    ),
  );
}

async function load() {
  try {
    locations = (await api.locations.list()).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
    byId = new Map(locations.map((l) => [l.id, l]));
    const problem = cameraProblem();
    fill(main, 
      problem
        ? h("div", { class: "notice" }, h("p", {}, problem), secureButtons())
        : h("p", { class: "muted" }, "Hold the phone or laptop camera in front of the square code stuck on the cabinet."),
      scanner.element,
      problem ? null : h("div", { class: "actions" }, startButton, stopButton),
      status,
      restoreSlot,
      locations.length ? pickerSection() : h("p", { class: "muted" }, "Add a room first, then labels can be scanned."),
    );
  } catch (err) {
    showError(main, err, load);
  }
}
load();
