// Sharing: who is in this home, and what each person may do. Invite by email, change roles, leave.
// Home administrators manage people; everyone else can see the list and leave.
import { api } from "./api.js?v=21";
import { getActiveHomeId, loadHomes, setActiveHomeId } from "./homes.js?v=21";
import { emailField } from "./authkit.js?v=21";
import {
  button, confirmSheet, errorBox, field, fill, h, mountShell, pillGroup, showError, submitWith,
} from "./ui.js?v=21";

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
      tag(ROLE_LABEL[m.role]),
    ),
    h("p", { class: "muted small" }, ROLE_HELP[m.role]),
    isAdmin && !m.is_owner
      ? h(
          "div",
          {},
          field("What can they do?", roleSelect),
          h(
            "div",
            { class: "actions" },
            button(m.is_me ? "Leave this home" : "Remove from this home", {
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
            fresh.textContent = `We told ${address}. If they have no account yet, the home appears as soon as they sign up with that address.`;
            fresh.hidden = false;
          }
        }),
    },
    h("h2", {}, "Invite someone"),
    h("p", { class: "muted" }, "They will see this home in their own account. Your photos still count toward your storage."),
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
