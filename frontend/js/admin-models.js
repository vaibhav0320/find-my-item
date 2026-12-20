// 3D models administration (administrators only): approve or refuse shared models, manage the public library,
// and look after any account's private models. Places, things and photos stay hidden from administrators.
import { api } from "./api.js?v=20";
import { button, confirmSheet, emptyState, errorBox, fill, h, mountShell, plural, showError } from "./ui.js?v=20";
import { askText, fmtMb, modelThumb } from "./modelpicker.js?v=20";

const { main } = mountShell({ title: "3D models administration", backHref: "admin-users.html", activeTab: "home", homeSwitcher: false });

const err = errorBox();
const viewHref = (scope, m) => `model-view.html?kind=admin-${scope === "private" ? "private" : "public"}&id=${m.id}&name=${encodeURIComponent(m.name)}&back=admin-models.html`;
const when = (iso) => {
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

async function run(work) {
  err.hidden = true;
  try {
    await work();
    await load();
  } catch (ex) {
    err.show(ex.message);
  }
}

function card(m, actions, extra = []) {
  return h(
    "section",
    { class: "card model-card", "data-model": String(m.id), "data-scope": m.scope },
    h(
      "div",
      { class: "model-card-head" },
      modelThumb(m, 96),
      h(
        "div",
        { class: "model-card-text" },
        h("h2", {}, m.name),
        h("p", { class: "muted small" }, [m.category, fmtMb(m.glb_bytes + m.sprite_bytes), m.used_by ? `used in ${plural(m.used_by, "place")}` : "not used"].filter(Boolean).join(" · ")),
        ...extra,
      ),
    ),
    h("div", { class: "actions stack" }, button("See in 3D", { href: viewHref(m.scope, m), iconName: "eye" }), ...actions),
  );
}

const approveBtn = (m, label = "Approve") =>
  button(label, { iconName: "save", primary: true, onclick: () => run(() => api.admin.models.approve(m.id)) });

const rejectBtn = (m) =>
  button("Do not accept", {
    iconName: "close",
    danger: true,
    onclick: async () => {
      const reason = await askText({
        title: "Do not accept this model",
        label: "Reason (the person will see it)",
        required: false,
        maxLength: 200,
        confirmLabel: "Do not accept",
      });
      if (reason !== null) await run(() => api.admin.models.reject(m.id, reason));
    },
  });

const deletePublicBtn = (m) =>
  button("Delete for good", {
    iconName: "trash",
    danger: true,
    onclick: async () => {
      const where = m.used_by ? ` ${plural(m.used_by, "place")} using it will go back to the plain box shape.` : "";
      if (await confirmSheet(`Delete "${m.name}" for good?${where}`, { confirmLabel: "Delete", danger: true })) {
        await run(() => api.admin.models.removePublic(m.id));
      }
    },
  });

function pendingCard(m) {
  return card(m, [approveBtn(m), rejectBtn(m)], [h("p", { class: "muted small" }, `Shared by ${m.owner_email || "someone who left"} · ${when(m.created_at)}`)]);
}

function publicCard(m) {
  return card(
    m,
    [
      button("Change name or group", {
        iconName: "edit",
        onclick: async () => {
          const name = await askText({ title: "Name this model", label: "Name", value: m.name });
          if (name === null) return;
          const category = await askText({ title: "Group", label: "Group (optional, for example Sofas)", value: m.category || "", required: false, maxLength: 40 });
          if (category === null) return;
          await run(() => api.admin.models.edit(m.id, { name, category }));
        },
      }),
      button("Remove from the library", {
        iconName: "close",
        onclick: async () => {
          const where = m.used_by ? ` ${plural(m.used_by, "place")} using it will go back to the plain box shape.` : "";
          if (await confirmSheet(`Remove "${m.name}" from the library?${where}`, { confirmLabel: "Remove", danger: true })) {
            await run(() => api.admin.models.unpublish(m.id, null));
          }
        },
      }),
      deletePublicBtn(m),
    ],
    m.owner_email ? [h("p", { class: "muted small" }, `Shared by ${m.owner_email}`)] : [],
  );
}

function rejectedCard(m) {
  return card(m, [approveBtn(m, "Approve after all"), deletePublicBtn(m)], [
    m.reject_reason ? h("p", { class: "muted small" }, `Reason: ${m.reject_reason}`) : null,
  ]);
}

function privateCard(m) {
  return card(
    m,
    [
      button("Delete", {
        iconName: "trash",
        danger: true,
        onclick: async () => {
          const where = m.used_by ? ` ${plural(m.used_by, "place")} using it will go back to the plain box shape.` : "";
          const ok = await confirmSheet(`Delete "${m.name}" from ${m.owner_email}'s models?${where}`, { confirmLabel: "Delete", danger: true });
          if (ok) await run(() => api.admin.models.removePrivate(m.id));
        },
      }),
    ],
  );
}

function section(title, hint, cards, empty) {
  return h("section", { class: "model-section" }, h("h2", {}, title), hint ? h("p", { class: "muted" }, hint) : null, ...(cards.length ? cards : [emptyState(empty)]));
}

function privateByOwner(rows) {
  if (!rows.length) return [emptyState("Nobody has added a private 3D model yet.")];
  const owners = new Map();
  for (const m of rows) {
    const key = m.owner_email || "(unknown)";
    if (!owners.has(key)) owners.set(key, []);
    owners.get(key).push(m);
  }
  return [...owners].map(([email, list]) =>
    h("div", { class: "model-owner", "data-owner": email }, h("h3", {}, `${email} · ${plural(list.length, "model")}`), ...list.map(privateCard)),
  );
}

function logList(rows) {
  if (!rows.length) return h("p", { class: "muted" }, "Nothing yet.");
  return h(
    "ul",
    { class: "model-log" },
    rows.map((e) =>
      h("li", {}, `${when(e.created_at)} · ${e.admin_email || "an administrator"} · ${e.action} · ${e.target_kind} model "${e.target_name}"${e.owner_email ? ` (${e.owner_email})` : ""}`),
    ),
  );
}

async function load() {
  const [all, log] = await Promise.all([api.admin.models.list(), api.admin.models.log()]);
  const by = (scope) => all.filter((m) => m.scope === scope);
  fill(
    main,
    h("p", { class: "muted" }, "Here you can look after the 3D models. You can see every account's private 3D models, but never their places, things or photos."),
    err,
    h("div", { class: "actions" }, button("Add a model to the library", { href: "model-new.html?library=1", primary: true, iconName: "plus" })),
    section("Waiting for your decision", "People asked to share these with everyone.", by("pending").map(pendingCard), "Nothing is waiting."),
    section("Public library", "Everyone on this server can use these.", by("public").map(publicCard), "The library is empty. Add a model above or approve one that was shared."),
    section("Not accepted", null, by("rejected").map(rejectedCard), "Nothing here."),
    h("section", { class: "model-section" }, h("h2", {}, "People's own models"), h("p", { class: "muted" }, "Private to each account. You can look at them and delete them."), ...privateByOwner(by("private"))),
    h("section", { class: "model-section" }, h("h2", {}, "Recent activity"), logList(log)),
  );
}

async function start() {
  try {
    const status = await api.auth.status();
    if (!status.authenticated) {
      location.replace("login.html?next=admin-models.html");
      return;
    }
    if (!status.is_superadmin) {
      location.replace("index.html");
      return;
    }
    await load();
  } catch (ex) {
    showError(main, ex, start);
  }
}

start();
