import { api } from "./api.js?v=19";
import { emailField, linkRow, rememberPendingEmail, textLink } from "./authkit.js?v=19";
import {
  button, errorBox, fill, h, icon, mountShell, passwordField, showError, submitWith,
} from "./ui.js?v=19";

const { main } = mountShell({ title: "Create an account", hideTabs: true });

function renderClosed() {
  fill(
    main,
    h(
      "section",
      { class: "card auth-card" },
      h("h2", {}, "Sign-ups are closed right now"),
      h("p", { class: "auth-lead" }, "New accounts are not being opened at the moment. Please try again later."),
      linkRow(textLink("Already have an account? Sign in", "login.html")),
    ),
  );
}

function renderForm() {
  const err = errorBox();
  const email = emailField("Your email", { id: "signup-email", autocomplete: "username" });
  const pw = passwordField("Choose a password", {
    id: "signup-password",
    placeholder: "At least 8 characters",
    autocomplete: "new-password",
    help: "Tip: three or four ordinary words in a row make a strong password that is easy to remember.",
  });
  pw.input.setAttribute("enterkeyhint", "go");

  const form = h(
    "form",
    {
      class: "card auth-card",
      onsubmit: (e) =>
        submitWith(e, err, async () => {
          const address = email.getValue();
          const password = pw.getValue();
          if (!address) throw new Error("Please type your email address.");
          if (password.length < 8) throw new Error("Please choose a password with at least 8 characters.");
          await api.auth.signup({ email: address, password });
          rememberPendingEmail(address.toLowerCase());
          location.href = "verify.html";
        }),
    },
    h(
      "div",
      { class: "auth-hero" },
      h("span", { class: "auth-badge" }, icon("key", 28)),
      h("h2", {}, "Create your account"),
    ),
    h(
      "p",
      { class: "auth-lead" },
      "Your places and things are private to you. We will email you a 6-digit code to check that the address is yours.",
    ),
    err,
    email.element,
    pw.element,
    h("div", { class: "actions" }, button("Send me a code", { type: "submit", primary: true, iconName: "chevron" })),
    linkRow(textLink("Already have an account? Sign in", "login.html")),
  );

  fill(main, form);
  email.input.focus();
}

async function load() {
  try {
    const status = await api.auth.status();
    if (status.authenticated) {
      location.replace("index.html");
      return;
    }
    if (!status.signups_open) {
      renderClosed();
      return;
    }
    renderForm();
  } catch (err) {
    showError(main, err, load);
  }
}

load();
