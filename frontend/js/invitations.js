// Invitations to someone else's home: shown on the Home page until answered.
// Nothing of the home is visible until the person accepts.
import { api } from "./api.js?v=24";
import { loadHomes, setActiveHomeId } from "./homes.js?v=24";
import { button, confirmSheet, errorBox, fill, h } from "./ui.js?v=24";

const ROLE_WORDS = {
  admin: "an administrator",
  editor: "an editor (can add and change things)",
  viewer: "a viewer (can look but not change)",
};

/** Puts a card per open invitation just above `anchor`. Returns a function that refreshes them. */
export function mountInvitations(anchor) {
  const slot = h("div", { id: "invitations" });
  anchor.before(slot);

  const card = (inv) => {
    const err = errorBox();
    const who = inv.invited_by_email || "Someone";
    const body = h("section", { class: "card invite-card", "data-invitation": String(inv.id) });
    const ask = () =>
      fill(
        body,
        h("h2", {}, "You have been invited"),
        h("p", {}, `${who} invited you to join \u201c${inv.home_name}\u201d as ${ROLE_WORDS[inv.role] || inv.role}.`),
        h("p", { class: "muted small" }, "You will not see anything in that home until you accept."),
        err,
        h(
          "div",
          { class: "actions" },
          button("Accept", {
            primary: true,
            iconName: "plus",
            onclick: async () => {
              try {
                const accepted = await api.invitations.accept(inv.id);
                const homes = await loadHomes({ force: true });
                const joined = homes.find((x) => x.id === accepted.home_id);
                fill(
                  body,
                  h("h2", {}, `You joined \u201c${inv.home_name}\u201d`),
                  h(
                    "div",
                    { class: "actions" },
                    button("Open it now", {
                      primary: true,
                      iconName: "home",
                      onclick: () => {
                        if (joined) setActiveHomeId(joined.id);
                        location.replace("index.html");
                      },
                    }),
                    button("Not now", { onclick: () => location.reload() }),
                  ),
                );
              } catch (ex) {
                err.show(ex.message || String(ex));
              }
            },
          }),
          button("Decline", {
            iconName: "close",
            onclick: async () => {
              if (!(await confirmSheet(`Decline the invitation to \u201c${inv.home_name}\u201d?`, { confirmLabel: "Decline", danger: true }))) return;
              try {
                await api.invitations.decline(inv.id);
                body.remove();
              } catch (ex) {
                err.show(ex.message || String(ex));
              }
            },
          }),
        ),
      );
    ask();
    return body;
  };

  const paint = async () => {
    try {
      const list = await api.invitations.list();
      fill(slot, ...list.map(card));
    } catch {
      /* invitations are a nicety: the page works without them */
    }
  };
  paint();
  return paint;
}
