// Sharing: who is in this home, and what each person may do. Invite by email, change roles, leave.
// Home administrators manage people; everyone else can see the list and leave.
import { api } from "./api.js?v=24";
import { getActiveHomeId, loadHomes, setActiveHomeId } from "./homes.js?v=24";
import { emailField } from "./authkit.js?v=24";
import {
  button, confirmSheet, errorBox, field, fill, h, mountShell, passwordField, pillGroup, showError, submitWith,
} from "./ui.js?v=24";

const { main } = mountShell({ title: "Sharing", backHref: "index.html", activeTab: "home", homeSwitcher: false });

const ROLE_LABEL = { admin: "Administrator", editor: "Editor", viewer: "Viewer" };
const ROLE_HELP = {
  admin: "Can change everything, including who is in the home.",
  editor: "Can add, change, move and remove things.",
  viewer: "Can look and search, but cannot change anything.",
};

const wanted = Number(new URLSearchParams(location.search).get("home"));
const err = errorBox();
let home = null;

const tag = (text, cls = "") => h("span", { class: `user-tag ${cls}`.trim() }, text);

async function run(work) {
  err.hidden = true;
  try {
    await work();
    await load();
  } catch (ex) {
    err.show(ex.message || String(ex));
  }
}

function memberCard(m, isAdmin) {
  const roleSelect = h(
    "select",
    {
      id: `role-${m.id}`,
      "aria-label": `What ${m.email} can do`,
      onchange: (e) => run(() => api.homes.members.setRole(home.id, m.id, e.target.value)),
    },
    ...Object.keys(ROLE_LABEL).map((r) => h("option", { value: r, selected: r === m.role }, ROLE_LABEL[r])),
  );
  return h(
    "section",
    { class: "card user-card", "data-email": m.email },
    h("h2", { class: "user-email" }, m.email),
    h(
      "div",
      { class: "user-tags" },
      m.is_me ? tag("You") : null,
      m.is_owner ? tag("Owner", "admin") : null,
      m.pending ? tag("Waiting to sign up", "off") : null,
      m.status === "invited" && !m.pending ? tag("Invited, no answer yet", "off") : null,
      tag(ROLE_LABEL[m.role]),
    ),
    h("p", { class: "muted small" }, m.status === "invited" ? `Will be ${ROLE_LABEL[m.role].toLowerCase()} once they accept. ${ROLE_HELP[m.role]}` : ROLE_HELP[m.role]),
    isAdmin && !m.is_owner
      ? h(
          "div",
          {},
          field("What can they do?", roleSelect),
          h(
            "div",
            { class: "actions" },
            home.is_owner && !m.pending && m.status === "active"
              ? button("Make owner", { iconName: "key", onclick: () => openTransferDialog(m) })
              : null,
            button(m.is_me ? "Leave this home" : m.status === "invited" ? "Cancel invitation" : "Remove from this home", {
              danger: true,
              iconName: "close",
              onclick: async () => {
                const text = m.is_me
                  ? `Leave "${home.name}"? You will no longer see anything in it.`
                  : `Remove ${m.email} from "${home.name}"? They will no longer see anything in it.`;
                if (!(await confirmSheet(text, { confirmLabel: m.is_me ? "Leave" : "Remove", danger: true }))) return;
                if (m.is_me) await leave();
                else await run(() => api.homes.members.remove(home.id, m.id));
              },
            }),
          ),
        )
      : null,
  );
}

function openTransferDialog(m) {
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
  const pw = passwordField("Your password", { id: "transfer-password", autocomplete: "current-password" });
  const leaveBox = h("input", { type: "checkbox", id: "transfer-leave" });
  const form = h(
    "form",
    {
      class: "auth-modal",
      id: "transfer-form",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "transfer-title",
      onsubmit: (e) =>
        submitWith(e, dialogErr, async () => {
          if (!pw.getValue()) throw new Error("Please type your password.");
          await api.homes.members.transfer(home.id, { member_id: m.id, password: pw.getValue(), leave: leaveBox.checked });
          close();
          await loadHomes({ force: true });
          if (leaveBox.checked) location.replace("index.html");
          else await load();
        }),
    },
    h("h2", { id: "transfer-title" }, "Hand over this home"),
    h(
      "p",
      {},
      `${m.email} will own \u201c${home.name}\u201d. Its photos then count toward their storage, and only they can hand it on. You stay an administrator unless you also leave.`,
    ),
    dialogErr,
    pw.element,
    h("label", { class: "auth-check", for: "transfer-leave" }, leaveBox, h("span", {}, "Also leave this home")),
    h(
      "div",
      { class: "actions" },
      button("Hand it over", { type: "submit", primary: true, iconName: "key" }),
      button("Cancel", { onclick: close }),
    ),
  );
  const overlay = h("div", { class: "auth-backdrop", onclick: (e) => { if (e.target === overlay) close(); } }, form);
  document.addEventListener("keydown", onKey, true);
  document.body.append(overlay);
  pw.input.focus();
}

async function leave() {
  try {
    await api.homes.members.leave(home.id);
    await loadHomes({ force: true });
    location.replace("index.html");
  } catch (ex) {
    err.show(ex.message || String(ex));
  }
}

function inviteCard() {
  const formErr = errorBox();
  const email = emailField("Their email address", { id: "invite-email", autocomplete: "off" });
  let role = "editor";
  return h(
    "form",
    {
      class: "card",
      id: "invite-form",
      onsubmit: (e) =>
        submitWith(e, formErr, async () => {
          const address = email.getValue();
          if (!address) throw new Error("Please type their email address.");
          await api.homes.members.invite(home.id, { email: address, role });
          email.input.value = "";
          await load();
          const fresh = document.getElementById("invite-note");
          if (fresh) {
            fresh.textContent = `We invited ${address}. The home appears for them once they accept. If they have no account yet, they are asked after they sign up with that address.`;
            fresh.hidden = false;
          }
        }),
    },
    h("h2", {}, "Invite someone"),
    h("p", { class: "muted" }, "They get an email and choose Accept or Decline. Until they accept they cannot see anything. Your photos still count toward your storage."),
    formErr,
    email.element,
    h(
      "div",
      { class: "field" },
      h("div", { class: "label" }, "What can they do?"),
      pillGroup(
        [
          { key: "editor", label: "Editor" },
          { key: "viewer", label: "Viewer" },
        ],
        role,
        (key) => { role = key; },
      ),
      h("p", { class: "muted small" }, "Editor: add, change, move and remove things. Viewer: look and search only."),
    ),
    h("div", { class: "actions" }, button("Send invitation", { type: "submit", primary: true, iconName: "plus" })),
  );
}

async function load() {
  try {
    const homes = await loadHomes({ force: true });
    home = homes.find((x) => x.id === wanted) || homes.find((x) => x.id === getActiveHomeId()) || homes[0];
    if (!home) throw new Error("We could not find your home.");
    if (home.id !== getActiveHomeId()) setActiveHomeId(home.id);
    const people = await api.homes.members.list(home.id);
    const isAdmin = home.role === "admin";
    const full = people.length >= home.people_limit;
    fill(
      main,
      h(
        "section",
        { class: "card" },
        h("h2", {}, home.name),
        h("p", { class: "muted" }, `${people.length} of ${home.people_limit} people`),
        home.is_owner
          ? h("p", { class: "muted small" }, "You own this home.")
          : h("p", { class: "muted small" }, `Owned by ${home.owner_email}. You are ${ROLE_LABEL[home.role].toLowerCase()}.`),
      ),
      h("div", { id: "invite-note", class: "notice auth-saved-note", role: "status", hidden: true }),
      err,
      ...people.map((m) => memberCard(m, isAdmin)),
      isAdmin
        ? full
          ? h("div", { class: "notice" }, `This home has ${home.people_limit} people, which is the most it can have. Remove someone to invite another.`)
          : inviteCard()
        : h("div", { class: "notice" }, "Only a home administrator can invite or remove people."),
      !home.is_owner
        ? h(
            "div",
            { class: "actions" },
            button("Leave this home", {
              danger: true,
              iconName: "close",
              onclick: async () => {
                if (await confirmSheet(`Leave "${home.name}"? You will no longer see anything in it.`, { confirmLabel: "Leave", danger: true })) await leave();
              },
            }),
          )
        : null,
    );
  } catch (ex) {
    showError(main, ex, load);
  }
}

load();
