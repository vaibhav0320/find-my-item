// My account: who I am, how much space I use, change password, download my data, sign out, delete.
import { api } from "./api.js?v=24";
import { fmtSize } from "./authkit.js?v=24";
import { chooseDefaultHome, loadHomes } from "./homes.js?v=24";
import {
  button, confirmSheet, errorBox, fill, h, icon, mountShell, passwordField, pillGroup, showError, submitWith,
} from "./ui.js?v=24";

const { main } = mountShell({ title: "My account", backHref: "index.html", activeTab: "home", homeSwitcher: false });

const fmtNumber = (n) => Number(n).toLocaleString();

function usageRow(label, used, limit) {
  return h(
    "div",
    { class: "account-row" },
    h("span", {}, label),
    h("strong", {}, `${fmtNumber(used)} of ${fmtNumber(limit)}`),
  );
}

function storageCard(me) {
  const used = me.storage_used_bytes;
  const limit = me.storage_limit_bytes;
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100;
  const meter = h("progress", {
    class: "storage-meter" + (pct >= 100 ? " full" : pct >= 80 ? " warn" : ""),
    max: "100",
    value: String(pct),
    "aria-label": `Photo storage ${pct} percent used`,
  });
  return h(
    "section",
    { class: "card" },
    h("h2", {}, "Photo storage"),
    meter,
    h("p", { class: "account-storage-text" }, `${fmtSize(used)} used of ${fmtSize(limit)} (${pct}%)`),
    pct >= 100
      ? h("div", { class: "notice error", role: "alert" }, "Your photo storage is full. Delete some photos or things you no longer need to add new ones.")
      : pct >= 80
        ? h("div", { class: "notice", role: "status" }, "Your photo storage is almost full.")
        : null,
    h("p", { class: "muted small" }, `Each photo can be up to ${fmtSize(me.photo_limit_bytes_per_upload)}.`),
    usageRow("Things", me.items, me.items_limit),
    usageRow("Places", me.places, me.places_limit),
    usageRow("Homes", me.homes, me.homes_limit),
  );
}

function passwordCard() {
  const err = errorBox();
  const note = h("div", { class: "notice auth-saved-note", role: "status", hidden: true });
  const current = passwordField("Current password", { id: "pw-current", autocomplete: "current-password" });
  const next = passwordField("New password", {
    id: "pw-new",
    placeholder: "At least 8 characters",
    autocomplete: "new-password",
  });
  return h(
    "form",
    {
      class: "card",
      onsubmit: (e) =>
        submitWith(e, err, async () => {
          note.hidden = true;
          if (!current.getValue()) throw new Error("Please type your current password.");
          if (next.getValue().length < 8) throw new Error("Please choose a new password with at least 8 characters.");
          await api.auth.changePassword({ current_password: current.getValue(), new_password: next.getValue() });
          current.input.value = "";
          next.input.value = "";
          note.textContent = "Your password was changed. Other devices were signed out.";
          note.hidden = false;
          const btn = e.target.querySelector("button[type=submit]");
          if (btn) { btn.disabled = false; fill(btn, icon("save", 20), "Change password"); }
        }),
    },
    h("h2", {}, "Change my password"),
    note,
    err,
    current.element,
    next.element,
    h("div", { class: "actions" }, button("Change password", { type: "submit", primary: true, iconName: "save" })),
  );
}

function openDeleteDialog(email, sharedHomes = []) {
  const previous = document.activeElement;
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
    if (previous && previous.focus) previous.focus();
  };
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
  };
  const err = errorBox();
  const pw = passwordField("Your password", { id: "delete-password", autocomplete: "current-password" });
  const everyone = h("input", { type: "checkbox", id: "delete-shared" });
  const sharedBox = sharedHomes.length
    ? h(
        "div",
        { class: "notice", id: "delete-shared-box" },
        h("p", {}, "These homes are used by other people, so they would lose them:"),
        h(
          "ul",
          {},
          ...sharedHomes.map((x) =>
            h("li", {}, h("strong", {}, x.name), " \u2013 ", h("a", { href: `home-members.html?home=${x.id}` }, "hand it over instead")),
          ),
        ),
        h("label", { class: "auth-check", for: "delete-shared" }, everyone, h("span", {}, "Delete these homes for everyone too")),
      )
    : null;
  const form = h(
    "form",
    {
      class: "auth-modal",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "delete-title",
      onsubmit: (e) =>
        submitWith(e, err, async () => {
          if (!pw.getValue()) throw new Error("Please type your password.");
          if (sharedHomes.length && !everyone.checked)
            throw new Error("Hand those homes over first (use the links above), or tick the box to delete them for everyone.");
          await api.auth.deleteAccount({ password: pw.getValue(), delete_shared: everyone.checked });
          location.replace("login.html");
        }),
    },
    h("h2", { id: "delete-title" }, "Delete my account"),
    h("p", { class: "muted" }, `This removes ${email} with all its places, things and photos for good. Type your password to confirm.`),
    sharedBox,
    err,
    pw.element,
    h(
      "div",
      { class: "actions" },
      button("Delete everything", { type: "submit", danger: true, iconName: "trash" }),
      button("Cancel", { onclick: close }),
    ),
  );
  const overlay = h("div", { class: "auth-backdrop", onclick: (e) => { if (e.target === overlay) close(); } }, form);
  document.addEventListener("keydown", onKey, true);
  document.body.append(overlay);
  pw.input.focus();
}

function startingHomeCard(homes) {
  if (homes.length < 2) return null;
  const note = h("div", { class: "notice auth-saved-note", role: "status", hidden: true });
  const current = homes.find((x) => x.is_default) || homes[0];
  const pills = homes.map((x) => ({
    key: String(x.id),
    label: x.name + (x.role === "viewer" ? " (view only)" : x.is_owner ? "" : " (shared)"),
  }));
  return h(
    "section",
    { class: "card", id: "starting-home" },
    h("h2", {}, "Starting home"),
    h("p", { class: "muted" }, "The home that opens first when you sign in, so you do not have to switch every time."),
    note,
    pillGroup(pills, String(current.id), async (key) => {
      await chooseDefaultHome(Number(key));
      note.textContent = "Saved. This home will open first from now on.";
      note.hidden = false;
    }),
  );
}

function renderAccount(me, homes) {
  fill(
    main,
    h(
      "section",
      { class: "card" },
      h("h2", {}, "Signed in as"),
      h("p", { class: "account-email" }, me.email),
      h(
        "div",
        { class: "actions" },
        button("Sign out", {
          iconName: "lock",
          onclick: async () => {
            if (!(await confirmSheet("Sign out on this device?", { confirmLabel: "Sign out" }))) return;
            await api.auth.logout();
            location.replace("login.html");
          },
        }),
      ),
    ),
    storageCard(me),
    startingHomeCard(homes),
    passwordCard(),
    h(
      "section",
      { class: "card" },
      h("h2", {}, "Download my data"),
      h("p", { class: "muted" }, "A zip file with all your places and things, plus your photos."),
      h("div", { class: "actions" }, button("Download my data", { href: api.backupUrl(), iconName: "download" })),
    ),
    h(
      "section",
      { class: "card danger-zone" },
      h("h2", {}, "Delete my account"),
      h("p", { class: "muted" }, "Removes your account and everything in it. This cannot be undone."),
      h(
        "div",
        { class: "actions" },
        button("Delete my account", {
          danger: true,
          iconName: "trash",
          onclick: async () => {
            const ok = await confirmSheet(
              "Delete your account and ALL your places, things and photos? This cannot be undone.",
              { confirmLabel: "Yes, continue", danger: true },
            );
            if (ok) openDeleteDialog(me.email, homes.filter((x) => x.is_owner && x.people > 1));
          },
        }),
      ),
    ),
  );
}

async function load() {
  try {
    const status = await api.auth.status();
    if (!status.authenticated) {
      location.replace("login.html?next=account.html");
      return;
    }
    const [me, homes] = await Promise.all([api.auth.me(), loadHomes({ force: true })]);
    renderAccount(me, homes);
  } catch (err) {
    showError(main, err, load);
  }
}

load();
