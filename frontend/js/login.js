import { api } from "./api.js?v=19";
import { emailField, linkRow, textLink } from "./authkit.js?v=19";
import { looksLikeCode } from "./scanner.js?v=19";
import {
  button, errorBox, fill, h, icon, mountShell, params, passwordField, showError, submitWith,
} from "./ui.js?v=19";

const { main } = mountShell({ title: "Sign in", hideTabs: true });

function safeNextPage() {
  const raw = (params.get("next") || "").trim();
  if (!raw) return "index.html";
  // Only allow local page filenames (e.g. "item.html?id=4"), never external URLs or login loops.
  if (
    raw.startsWith("/") ||
    raw.includes("://") ||
    raw.includes("\\") ||
    /^(welcome|login|signup|verify|forgot)\.html/i.test(raw) ||
    !/^[A-Za-z0-9._-]+\.html(\?.*)?$/.test(raw)
  ) {
    return "index.html";
  }
  return raw;
}

async function finishDestination() {
  const scanToken = (params.get("scan") || "").trim();
  if (scanToken) {
    try {
      const loc = await api.locations.byToken(scanToken);
      location.replace(`location.html?id=${loc.id}`);
      return;
    } catch {
      const upper = scanToken.toUpperCase();
      if (looksLikeCode(upper)) {
        location.replace(`restore.html?code=${encodeURIComponent(upper)}`);
        return;
      }
      location.replace("scan.html");
      return;
    }
  }
  location.replace(safeNextPage());
}

function renderLoginForm(status) {
  const scanToken = (params.get("scan") || "").trim();
  const err = errorBox();
  const email = emailField("Your email", { id: "login-email", autocomplete: "username" });
  const pw = passwordField("Password", {
    id: "login-password",
    placeholder: "Type your password",
    autocomplete: "current-password",
  });
  pw.input.setAttribute("enterkeyhint", "go");

  const rememberInput = h("input", { type: "checkbox", id: "login-remember", checked: true });
  const rememberRow = h(
    "label",
    { class: "auth-check", for: "login-remember" },
    rememberInput,
    h("span", {}, "Keep me signed in on this device"),
  );

  const notice = params.get("reset")
    ? h("div", { class: "notice auth-saved-note", role: "status" }, "Your password was changed. Please sign in with the new one.")
    : null;

  const form = h(
    "form",
    {
      class: "card auth-card",
      onsubmit: (e) =>
        submitWith(e, err, async () => {
          const address = email.getValue();
          const password = pw.getValue();
          if (!address) throw new Error("Please type your email address.");
          if (!password) throw new Error("Please type your password.");
          await api.auth.login({ email: address, password, remember: rememberInput.checked });
          await finishDestination();
        }),
    },
    h(
      "div",
      { class: "auth-hero" },
      h("span", { class: "auth-badge" }, icon("lock", 28)),
      h("h2", {}, "Sign in to Find My Item"),
    ),
    h("p", { class: "auth-lead" }, "Enter your email and password to see your rooms, cabinets and items."),
    notice,
    scanToken
      ? h(
          "div",
          { class: "notice auth-scan-note" },
          `Scanned label ${scanToken.toUpperCase()} will open right after you sign in.`,
        )
      : null,
    err,
    email.element,
    pw.element,
    rememberRow,
    h("div", { class: "actions" }, button("Sign in", { type: "submit", primary: true, iconName: "unlock" })),
    linkRow(
      textLink("Forgot your password?", "forgot.html"),
      status.signups_open ? textLink("New here? Create an account", "signup.html") : null,
    ),
  );

  fill(main, form);
  email.input.focus();
}

async function load() {
  try {
    const status = await api.auth.status();
    if (status.authenticated) {
      await finishDestination();
      return;
    }
    renderLoginForm(status);
  } catch (err) {
    showError(main, err, load);
  }
}

load();
