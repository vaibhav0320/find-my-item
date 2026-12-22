// "3D models": my own models (private) and the library everybody can use. Add, rename, share, delete.
import { api } from "./api.js?v=25";
import { button, confirmSheet, emptyState, errorBox, fill, h, mountShell, pillGroup, plural, showError } from "./ui.js?v=25";
import { askText, fmtMb, modelThumb, shareChip } from "./modelpicker.js?v=25";

const { main } = mountShell({ title: "3D models", backHref: "index.html", activeTab: "home", homeSwitcher: false });

let tab = "mine";
let isAdmin = false;
const err = errorBox();
const viewHref = (kind, m) => `model-view.html?kind=${kind}&id=${m.id}&name=${encodeURIComponent(m.name)}`;

// Small square icon control; `title` shows the name on hover (desktop).
const modelAction = (label, opts) => button(label, { small: true, iconOnly: true, ...opts });

async function run(work) {
  err.hidden = true;
  try {
    await work();
    await load();
  } catch (ex) {
    err.show(ex.message);
  }
}

function helpCard() {
  return h(
    "section",
    { class: "card" },
    h("h2", {}, "Make the map look like your home"),
    h("p", {}, "Add a 3D model of your sofa, bed, lamp or cupboard, and it will appear on your home map instead of a plain box."),
    h("div", { class: "actions" }, button("Add a 3D model", { href: "model-new.html", primary: true, iconName: "plus" })),
    h(
      "details",
      { class: "help-details" },
      h("summary", {}, "Where do I get a 3D model?"),
      h(
        "ul",
        {},
        h("li", {}, "Download one from a website such as Sketchfab (choose the glTF / GLB download)."),
        h("li", {}, "Scan your own furniture with a free phone app such as Polycam or Scaniverse and export it as GLB."),
        h("li", {}, "Make one in a program like Blender and export it as one single .glb file."),
      ),
      h("p", { class: "muted small" }, "The file must be one single .glb. Only add models you are allowed to use. Administrators of this server can see the models you add."),
    ),
  );
}

function renameAction(m) {
  return modelAction("Rename", {
    iconName: "edit",
    onclick: async () => {
      const name = await askText({ title: "Rename this model", label: "Name", value: m.name });
      if (name && name !== m.name) await run(() => api.models.rename(m.id, name));
    },
  });
}

function shareAction(m) {
  if (m.share_status === "public") return null;
  if (m.share_status === "pending") {
    return modelAction("Withdraw sharing request", { iconName: "close", onclick: () => run(() => api.models.withdraw(m.id)) });
  }
  const label = m.share_status === "rejected" ? "Ask again to share" : "Share with everyone";
  return modelAction(label, {
    iconName: "users",
    onclick: async () => {
      const ok = await confirmSheet(
        `Share "${m.name}" with everyone? An administrator will check it first. Once approved, every person using this server can use it.`,
        { confirmLabel: "Ask to share" },
      );
      if (ok) await run(() => api.models.share(m.id));
    },
  });
}

function deleteAction(m) {
  return modelAction("Delete", {
    iconName: "trash",
    danger: true,
    onclick: async () => {
      const where = m.used_by ? ` ${plural(m.used_by, "place")} using it will go back to the plain box shape.` : "";
      const ok = await confirmSheet(`Delete "${m.name}"?${where}`, { confirmLabel: "Delete", danger: true });
      if (ok) await run(() => api.models.remove(m.id));
    },
  });
}

function modelActions(...els) {
  const visible = els.filter(Boolean);
  if (!visible.length) return null;
  return h("div", { class: "model-card-actions", role: "toolbar", "aria-label": "Actions for this model" }, visible);
}

function myCard(m) {
  return h(
    "section",
    { class: "card model-card model-card-compact", "data-model": String(m.id) },
    h(
      "div",
      { class: "model-card-head" },
      modelThumb(m, 72),
      h(
        "div",
        { class: "model-card-text" },
        h("h2", {}, m.name),
        h("p", { class: "muted small" }, `${fmtMb(m.glb_bytes + m.sprite_bytes)} · ${m.used_by ? `used in ${plural(m.used_by, "place")}` : "not used yet"}`),
        shareChip(m.share_status),
        m.share_status === "rejected" && m.reject_reason ? h("p", { class: "muted small" }, `Reason: ${m.reject_reason}`) : null,
      ),
      modelActions(
        modelAction("See in 3D", { href: viewHref("private", m), iconName: "eye" }),
        renameAction(m),
        shareAction(m),
        deleteAction(m),
      ),
    ),
  );
}

function libraryCard(m) {
  return h(
    "section",
    { class: "card model-card model-card-compact", "data-model": String(m.id) },
    h(
      "div",
      { class: "model-card-head" },
      modelThumb(m, 72),
      h(
        "div",
        { class: "model-card-text" },
        h("h2", {}, m.name),
        h("p", { class: "muted small" }, [m.category, m.used_by ? `used in ${plural(m.used_by, "place")}` : null].filter(Boolean).join(" · ") || "From the library"),
      ),
      modelActions(modelAction("See in 3D", { href: viewHref("public", m), iconName: "eye" })),
    ),
  );
}

async function load() {
  const [mine, library] = await Promise.all([api.models.list(), api.library.list()]);
  const tabs = pillGroup(
    [
      { key: "mine", label: `My models (${mine.length})` },
      { key: "library", label: `Library (${library.length})` },
    ],
    tab,
    (key) => {
      tab = key;
      load().catch((ex) => showError(main, ex, load));
    },
  );
  const list =
    tab === "mine"
      ? mine.length
        ? mine.map(myCard)
        : [emptyState("You have not added any 3D models yet.", button("Add a 3D model", { href: "model-new.html", primary: true, iconName: "plus" }))]
      : library.length
        ? library.map(libraryCard)
        : [emptyState("The library is empty for now. Models that administrators approve will appear here.")];
  fill(
    main,
    helpCard(),
    isAdmin ? h("div", { class: "actions" }, button("Manage all 3D models", { href: "admin-models.html", iconName: "settings" })) : null,
    err,
    tabs,
    ...list,
  );
}

async function start() {
  try {
    const status = await api.auth.status();
    isAdmin = Boolean(status?.is_superadmin);
    await load();
  } catch (ex) {
    showError(main, ex, start);
  }
}

start();