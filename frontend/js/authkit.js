// Small pieces shared by the sign-in, sign-up, verify, forgot-password and account pages.
import { fill, h } from "./ui.js?v=20";

const PENDING_EMAIL_KEY = "fmi_pending_email";

export function rememberPendingEmail(email) {
  try {
    sessionStorage.setItem(PENDING_EMAIL_KEY, email);
  } catch {
    /* private mode: the verify page will ask for the email again */
  }
}

export function pendingEmail() {
  try {
    return sessionStorage.getItem(PENDING_EMAIL_KEY) || "";
  } catch {
    return "";
  }
}

export function forgetPendingEmail() {
  try {
    sessionStorage.removeItem(PENDING_EMAIL_KEY);
  } catch {
    /* nothing to forget */
  }
}

// Email box with a proper label (phones then offer the right keyboard and saved addresses).
export function emailField(label = "Your email", { id = "email", value = "", autocomplete = "username" } = {}) {
  const input = h("input", {
    type: "email",
    id,
    value,
    autocomplete,
    inputmode: "email",
    autocapitalize: "none",
    autocorrect: "off",
    spellcheck: "false",
    maxlength: "254",
    placeholder: "name@example.com",
    required: true,
  });
  const element = h("div", { class: "field" }, h("label", { for: id }, label), input);
  return { element, input, getValue: () => input.value.trim() };
}

// Big box for the 6-digit code from the email.
export function codeField({ id = "code" } = {}) {
  const input = h("input", {
    type: "text",
    id,
    class: "code-input",
    inputmode: "numeric",
    autocomplete: "one-time-code",
    pattern: "[0-9]*",
    maxlength: "7",
    placeholder: "000000",
    "aria-label": "6-digit code",
    required: true,
  });
  const element = h(
    "div",
    { class: "field" },
    h("label", { for: id }, "The 6-digit code from the email"),
    input,
  );
  return { element, input, getValue: () => input.value.replace(/\s+/g, "") };
}

// A "Send a new code" button that waits 60 seconds after every send (the server enforces it too).
export function resendButton(label, send, { seconds = 60 } = {}) {
  const btn = h("button", { type: "button", class: "btn block" });
  const note = h("p", { class: "muted small", role: "status" });
  let timer = null;
  let left = 0;

  const paint = () => {
    btn.disabled = left > 0;
    fill(btn, left > 0 ? `${label} (wait ${left} s)` : label);
  };
  const countdown = () => {
    clearInterval(timer);
    left = seconds;
    paint();
    timer = setInterval(() => {
      left -= 1;
      paint();
      if (left <= 0) clearInterval(timer);
    }, 1000);
  };

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    note.textContent = "";
    try {
      const out = await send();
      note.textContent = out?.message || "We sent a new code.";
    } catch (ex) {
      note.textContent = ex.message;
    }
    countdown();
  });

  countdown();
  return { element: h("div", { class: "resend" }, btn, note), restart: countdown };
}

export function linkRow(...links) {
  return h("div", { class: "auth-links" }, ...links);
}

export const textLink = (label, href) => h("a", { class: "auth-link", href }, label);

const MB = 1024 * 1024;
export const fmtSize = (bytes) => {
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(1)} GB`;
  if (bytes >= 100 * MB) return `${Math.round(bytes / MB)} MB`;
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  if (bytes > 0) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return "0 MB";
};
