import { api } from "./api.js?v=14";
import { looksLikeCode } from "./scanner.js?v=14";
import {
  button, errorBox, fill, h, icon, mountShell, params, passwordField, showError, submitWith,
} from "./ui.js?v=14";

const { main } = mountShell({ title: "Sign in", hideTabs: true });

function safeNextPage() {
  const raw = (params.get("next") || "").trim();
  if (!raw) return "index.html";
  // Only allow local page filenames (e.g. "item.html?id=4"), never external URLs or login loops.
  if (
    raw.startsWith("/") ||
    raw.includes("://") ||
    raw.includes("\\") ||
    /^login\.html/i.test(raw) ||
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

function renderLockedNotice(status) {
  const howToFix =
    status.auth_mode === "always"
      ? "Ask the person who set up this server to set FMI_AUTH_PASSWORD in the server settings and restart it."
      : "Connect your phone or computer to your home Wi-Fi first, open Find My Item, and tap “Outside-home password” at the bottom of the Home page.";

  fill(
    main,
    h(
      "section",
      { class: "card auth-card" },
      h(
        "div",
        { class: "auth-hero" },
        h("span", { class: "auth-badge" }, icon("lock", 28)),
        h("h2", {}, "No home password set yet"),
      ),
      h(
        "p",
        { class: "auth-lead" },
        "For your safety, Find My Item stays locked from outside your home until a password is chosen.",
      ),
      h("p", { class: "muted" }, howToFix),
      h(
        "div",
        { class: "actions" },
        button("Check again", { primary: true, onclick: load }),
      ),
    ),
  );
}

function renderLoginForm(status) {
  const scanToken = (params.get("scan") || "").trim();
  const err = errorBox();
  const pw = passwordField("Home password", {
    id: "login-password",
    placeholder: "Type your home password",
    autocomplete: "current-password",
  });
  pw.input.setAttribute("enterkeyhint", "go");

  const rememberInput = h("input", {
    type: "checkbox",
    id: "login-remember",
    checked: true,
  });
  const rememberRow = h(
    "label",
    { class: "auth-check", for: "login-remember" },
    rememberInput,
    h("span", {}, "Keep me signed in on this device"),
  );

  const introText =
    status.auth_mode === "always"
      ? "Enter your home password to see your rooms, cabinets and items."
      : "You are away from your home Wi-Fi. Enter your home password to open Find My Item.";

  const form = h(
    "form",
    {
      class: "card auth-card",
      onsubmit: (e) =>
        submitWith(e, err, async () => {
          const password = pw.getValue();
          if (!password.trim()) {
            throw new Error("Please type your home password first.");
          }
          await api.auth.login({
            password,
            remember: rememberInput.checked,
          });
          await finishDestination();
        }),
    },
    h(
      "div",
      { class: "auth-hero" },
      h("span", { class: "auth-badge" }, icon("lock", 28)),
      h("h2", {}, "Unlock Find My Item"),
    ),
    h("p", { class: "auth-lead" }, introText),
    scanToken
      ? h(
          "div",
          { class: "notice auth-scan-note" },
          `Scanned label ${scanToken.toUpperCase()} will open right after you sign in.`,
        )
      : null,
    err,
    pw.element,
    rememberRow,
    h(
      "div",
      { class: "actions" },
      button("Unlock Find My Item", { type: "submit", primary: true, iconName: "unlock" }),
    ),
  );

  fill(main, form);
  pw.input.focus();
}

async function load() {
  try {
    const status = await api.auth.status();
    if (!status.auth_required || status.authenticated) {
      await finishDestination();
      return;
    }
    if (!status.password_configured) {
      renderLockedNotice(status);
      return;
    }
    renderLoginForm(status);
  } catch (err) {
    showError(main, err, load);
  }
}

load();
