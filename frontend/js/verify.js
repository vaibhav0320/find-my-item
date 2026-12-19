import { api } from "./api.js?v=19";
import {
  codeField, emailField, forgetPendingEmail, linkRow, pendingEmail, rememberPendingEmail, resendButton, textLink,
} from "./authkit.js?v=19";
import { button, errorBox, fill, h, icon, mountShell, submitWith } from "./ui.js?v=19";

const { main } = mountShell({ title: "Check your email", hideTabs: true });

function askForEmail() {
  const err = errorBox();
  const email = emailField("The email you signed up with", { id: "verify-email" });
  fill(
    main,
    h(
      "form",
      {
        class: "card auth-card",
        onsubmit: (e) =>
          submitWith(e, err, async () => {
            const address = email.getValue().toLowerCase();
            if (!address) throw new Error("Please type your email address.");
            rememberPendingEmail(address);
            renderCodeForm(address);
          }),
      },
      h("h2", {}, "Which email did we send the code to?"),
      err,
      email.element,
      h("div", { class: "actions" }, button("Next", { type: "submit", primary: true })),
      linkRow(textLink("Start again", "signup.html")),
    ),
  );
  email.input.focus();
}

function renderCodeForm(address) {
  const err = errorBox();
  const code = codeField({ id: "verify-code" });
  const resend = resendButton("Send a new code", () => api.auth.resend({ email: address }));

  fill(
    main,
    h(
      "form",
      {
        class: "card auth-card",
        onsubmit: (e) =>
          submitWith(e, err, async () => {
            const digits = code.getValue();
            if (!/^\d{6}$/.test(digits)) throw new Error("The code is 6 numbers. Please check the email and try again.");
            await api.auth.verify({ email: address, code: digits });
            forgetPendingEmail();
            location.replace("index.html");
          }),
      },
      h(
        "div",
        { class: "auth-hero" },
        h("span", { class: "auth-badge" }, icon("lock", 28)),
        h("h2", {}, "Check your email"),
      ),
      h(
        "p",
        { class: "auth-lead" },
        "We sent a 6-digit code to ",
        h("strong", { class: "auth-email" }, address),
        ". It works for 15 minutes. Look in your spam folder if you cannot see it.",
      ),
      err,
      code.element,
      h("div", { class: "actions" }, button("Create my account", { type: "submit", primary: true, iconName: "unlock" })),
      resend.element,
      linkRow(textLink("Wrong email? Start again", "signup.html")),
    ),
  );
  code.input.focus();
}

const known = pendingEmail();
if (known) renderCodeForm(known);
else askForEmail();
