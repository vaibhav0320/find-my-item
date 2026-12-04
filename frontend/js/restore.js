// Bring a place back under the code already printed on its label (used after data loss, so labels
// never have to be reprinted). Opened with ?code=BED-1.1 (and &back=<code> while parents are restored first).
import { api } from "./api.js?v=15";
import { getActiveHomeId } from "./homes.js?v=15";
import {
  CABINET_TYPES, button, codeChip, emptyState, errorBox, field, h, mountShell, params, photoPicker, pillGroup,
  showError, submitWith, fill,
} from "./ui.js?v=15";

const { main } = mountShell({ title: "Bring a place back", activeTab: "scan", backHref: "scan.html" });

const code = (params.get("code") || "").trim().toUpperCase();
const back = (params.get("back") || "").trim().toUpperCase();

// Same rule as the server: BED-1.1 lives in BED-1, BED-L1 lives in BED, a room has no parent.
function parentCode(c) {
  if (c.includes(".")) return c.slice(0, c.lastIndexOf("."));
  const dash = c.indexOf("-");
  return dash > 0 ? c.slice(0, dash) : null;
}

const restoreLink = (target, label) =>
  button(label, { href: `restore.html?code=${encodeURIComponent(target)}&back=${encodeURIComponent(back || code)}`, primary: true, iconName: "plus" });

async function exists(c) {
  try { return await api.locations.byCode(c); } catch { return null; }
}

function form(parent) {
  const isRoom = parent === null;
  let type = "Cabinet";
  const name = h("input", { type: "text", placeholder: isRoom ? "For example: Kitchen" : "For example: Big wardrobe", autocomplete: "off" });
  const hint = h("input", { type: "text", placeholder: "For example: Above the bed, use the step-stool (optional)" });
  const photo = photoPicker();
  const err = errorBox();

  return h("form", {
    onsubmit: (e) => submitWith(e, err, async () => {
      if (!name.value.trim()) throw new Error("Please type a name for it.");
      const created = await api.locations.restore({
        code,
        name: name.value.trim(),
        type: isRoom ? null : type,
        hint: hint.value.trim() || null,
        home_id: getActiveHomeId(),
      });
      if (photo.getFiles().length) {
        try { await api.locations.uploadPhoto(created.id, photo.getFiles()[0]); } catch { /* saved without the photo */ }
      }
      // Still more to bring back? Return to the label that was scanned first.
      location.href = back && back !== code ? `restore.html?code=${encodeURIComponent(back)}` : `location.html?id=${created.id}`;
    }),
  },
    field("Name", name),
    isRoom ? null : h("div", { class: "field" }, h("div", { class: "label" }, "What kind is it?"),
      pillGroup(CABINET_TYPES.map((t) => ({ key: t, label: t })), type, (v) => { type = v; })),
    field("How to find it", hint, "A short tip for anyone looking for it."),
    h("div", { class: "field" }, h("div", { class: "label" }, "Photo of it"), photo.element, h("div", { class: "help" }, "Optional.")),
    err,
    h("div", { class: "actions" }, button("Bring it back", { primary: true, type: "submit" })),
  );
}

async function load() {
  try {
    if (!code) {
      fill(main, emptyState("No label was given. Scan a label to start.", button("Scan a label", { href: "scan.html", primary: true, iconName: "scan" })));
      return;
    }
    const already = await exists(code);
    if (already) { location.href = `location.html?id=${already.id}`; return; }

    const parent = parentCode(code);
    if (parent && !(await exists(parent))) {
      fill(main,
        h("div", { class: "notice" },
          h("p", {}, `This label is for ${code}, which is not in the app yet. It sits inside ${parent}, so please bring ${parent} back first.`)),
        h("div", { class: "actions" }, restoreLink(parent, `Bring ${parent} back first`)),
      );
      return;
    }
    fill(main,
      h("div", { class: "notice" },
        h("p", {}, "This label is not in the app yet. Tell us what it is and it will work again. You do not need a new label."),
        h("div", { class: "code-preview" }, h("span", {}, "Label code"), codeChip(code))),
      form(parent),
    );
  } catch (err) {
    showError(main, err, load);
  }
}
load();
