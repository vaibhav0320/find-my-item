// Administration (admins only): every account with its storage and counts, plus a few controls.
// Administrators never see anyone's places, items or photos: the server only sends totals.
import { api } from "./api.js?v=22";
import { fmtSize } from "./authkit.js?v=22";
import { button, confirmSheet, errorBox, fill, h, icon, mountShell, showError, submitWith } from "./ui.js?v=22";

const { main } = mountShell({ title: "Administration", backHref: "index.html", activeTab: "home", homeSwitcher: false });

const fmtNumber = (n) => Number(n).toLocaleString();
const fmtDate = (iso) => {
  if (!iso) return "never";
  const when = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(when.getTime())
    ? "never"
    : when.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

let myEmail = "";
const err = errorBox();

function stat(label, value) {
  return h("div", { class: "account-row" }, h("span", {}, label), h("strong", {}, value));
}

function overviewCard(o) {
  return h(
    "section",
    { class: "card" },
    h("h2", {}, "This server"),
    stat("Accounts", `${fmtNumber(o.users)} of ${fmtNumber(o.max_users)}`),
    stat("Administrators", fmtNumber(o.admins)),
    stat("Switched off", fmtNumber(o.disabled)),
    stat("Waiting for an e-mail code", fmtNumber(o.pending_signups)),
    stat("Photos stored", fmtSize(o.storage_used_bytes)),
    stat("Free space on the server", fmtSize(o.free_disk_bytes)),
    stat("Standard photo limit per account", `${fmtNumber(o.default_quota_mb)} MB`),
  );
}

function tag(text, cls = "") {
  return h("span", { class: `user-tag ${cls}`.trim() }, text);
}

async function run(work) {
  err.hidden = true;
  try {
    await work();
    await load();
  } catch (ex) {
    err.show(ex.message);
  }
}

function openQuotaDialog(user, defaultMb) {
  const previous = document.activeElement;
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    overlay.remove();
    if (previous && previous.focus) previous.focus();
  };
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
  };
  const dialogErr = errorBox();
  const input = h("input", {
    type: "number",
    id: "quota-mb",
    min: "0",
    max: "100000",
    step: "1",
    inputmode: "numeric",
    value: String(user.quota_mb ?? defaultMb),
  });
  const form = h(
    "form",
    {
      class: "auth-modal",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "quota-title",
      onsubmit: (e) =>
        submitWith(e, dialogErr, async () => {
          const mb = Number(input.value);
          if (!Number.isInteger(mb) || mb < 0) throw new Error("Please type a whole number of megabytes (0 or more).");
          await api.admin.update(user.id, { quota_mb: mb });
          close();
          await load();
        }),
    },
    h("h2", { id: "quota-title" }, "Photo storage limit"),
    h("p", { class: "muted" }, `For ${user.email}. Now using ${fmtSize(user.storage_used_bytes)}.`),
    dialogErr,
    h("div", { class: "field" }, h("label", { for: "quota-mb" }, "Limit in megabytes (MB)"), input),
    h(
      "div",
      { class: "actions" },
      button("Save limit", { type: "submit", primary: true, iconName: "save" }),
      button(`Use the standard ${defaultMb} MB`, {
        onclick: async () => {
          try {
            await api.admin.update(user.id, { use_default_quota: true });
            close();
            await load();
          } catch (ex) {
            dialogErr.show(ex.message);
          }
        },
      }),
      button("Cancel", { onclick: close }),
    ),
  );
  const overlay = h("div", { class: "auth-backdrop", onclick: (e) => { if (e.target === overlay) close(); } }, form);
  document.addEventListener("keydown", onKey, true);
  document.body.append(overlay);
  input.focus();
  input.select();
}

function userCard(user, defaultMb) {
  const mine = user.email === myEmail;
  const pct = user.storage_limit_bytes > 0 ? Math.min(100, Math.round((user.storage_used_bytes / user.storage_limit_bytes) * 100)) : 100;
  const meter = h("progress", {
    class: "storage-meter" + (pct >= 100 ? " full" : pct >= 80 ? " warn" : ""),
    max: "100",
    value: String(pct),
    "aria-label": `${user.email} storage ${pct} percent used`,
  });
  const actions = [
    button("Change storage limit", { iconName: "edit", onclick: () => openQuotaDialog(user, defaultMb) }),
    button("Sign out everywhere", {
      iconName: "lock",
      onclick: async () => {
        if (!(await confirmSheet(`Sign ${user.email} out on every device?`, { confirmLabel: "Sign out" }))) return;
        await run(() => api.admin.signOut(user.id));
      },
    }),
  ];
  if (!mine) {
    actions.push(
      user.disabled
        ? button("Switch account on", {
            iconName: "unlock",
            onclick: () => run(() => api.admin.update(user.id, { disabled: false })),
          })
        : button("Switch account off", {
            iconName: "close",
            danger: true,
            onclick: async () => {
              const ok = await confirmSheet(
                `Switch off ${user.email}? They are signed out at once and cannot sign in until you switch it on again. Their things are kept.`,
                { confirmLabel: "Switch off", danger: true },
              );
              if (ok) await run(() => api.admin.update(user.id, { disabled: true }));
            },
          }),
    );
  }
  actions.push(
    user.is_superadmin
      ? button("Remove administrator", {
          iconName: "users",
          onclick: async () => {
            if (!(await confirmSheet(`Stop ${user.email} being an administrator?`, { confirmLabel: "Remove" }))) return;
            await run(() => api.admin.update(user.id, { is_superadmin: false }));
          },
        })
      : button("Make administrator", {
          iconName: "users",
          onclick: async () => {
            const ok = await confirmSheet(
              `Make ${user.email} an administrator? They will see the list of accounts and can make others administrators.`,
              { confirmLabel: "Make administrator" },
            );
            if (ok) await run(() => api.admin.update(user.id, { is_superadmin: true }));
          },
        }),
  );

  return h(
    "section",
    { class: "card user-card" + (user.disabled ? " is-disabled" : ""), "data-email": user.email },
    h("h2", { class: "user-email" }, user.email),
    h(
      "div",
      { class: "user-tags" },
      mine ? tag("You") : null,
      user.is_superadmin ? tag("Administrator", "admin") : null,
      user.disabled ? tag("Switched off", "off") : null,
    ),
    meter,
    h(
      "p",
      { class: "account-storage-text" },
      `${fmtSize(user.storage_used_bytes)} of ${fmtSize(user.storage_limit_bytes)}`,
      user.quota_mb === null ? "" : " (own limit)",
    ),
    stat("Things", fmtNumber(user.items)),
    stat("Places", fmtNumber(user.places)),
    stat("Homes", fmtNumber(user.homes)),
    stat("Joined", fmtDate(user.created_at)),
    stat("Last signed in", fmtDate(user.last_login)),
    h("div", { class: "actions stack" }, ...actions),
  );
}

async function load() {
  const [overview, users] = await Promise.all([api.admin.overview(), api.admin.users()]);
  fill(
    main,
    h("p", { class: "muted" }, "You can see who has an account and how much they use. You cannot see anyone's places, things or photos."),
    err,
    overviewCard(overview),
    ...users.map((u) => userCard(u, overview.default_quota_mb)),
  );
}

async function start() {
  try {
    const status = await api.auth.status();
    if (!status.authenticated) {
      location.replace("login.html?next=admin-users.html");
      return;
    }
    if (!status.is_superadmin) {
      location.replace("index.html");
      return;
    }
    myEmail = status.email;
    await load();
  } catch (ex) {
    showError(main, ex, start);
  }
}

start();
