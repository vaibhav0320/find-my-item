import { api } from "./api.js?v=19";
import { codeField, emailField, linkRow, resendButton, textLink } from "./authkit.js?v=19";
import { button, errorBox, fill, h, icon, mountShell, passwordField, submitWith } from "./ui.js?v=19";

const { main } = mountShell({ title: "Forgot password", hideTabs: true });

function renderEmailStep() {
  const err = errorBox();
  const email = emailField("Your email", { id: "forgot-email" });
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
            await api.auth.forgot({ email: address });
            renderCodeStep(address);
          }),
      },
      h(
        "div",
        { class: "auth-hero" },
        h("span", { class: "auth-badge" }, icon("key", 28)),
        h("h2", {}, "Forgot your password?"),
      ),
      h("p", { class: "auth-lead" }, "Type your email. We will send you a 6-digit code so you can choose a new password."),
      err,
      email.element,
      h("div", { class: "actions" }, button("Send me a code", { type: "submit", primary: true, iconName: "chevron" })),
      linkRow(textLink("Back to sign in", "login.html")),
    ),
  );
  email.input.focus();
}

function renderCodeStep(address) {
  const err = errorBox();
  const code = codeField({ id: "reset-code" });
  const pw = passwordField("New password", {
    id: "reset-password",
    placeholder: "At least 8 characters",
    autocomplete: "new-password",
  });
  const resend = resendButton("Send a new code", () => api.auth.forgot({ email: address }));

  fill(
    main,
    h(
      "form",
      {
        class: "card auth-card",
        onsubmit: (e) =>
          submitWith(e, err, async () => {
            const digits = code.getValue();
            const password = pw.getValue();
            if (!/^\d{6}$/.test(digits)) throw new Error("The code is 6 numbers. Please check the email and try again.");
            if (password.length < 8) throw new Error("Please choose a password with at least 8 characters.");
            await api.auth.reset({ email: address, code: digits, new_password: password });
            location.replace("login.html?reset=1");
          }),
      },
      h("h2", {}, "Check your email"),
      h(
        "p",
        { class: "auth-lead" },
        "If ",
        h("strong", { class: "auth-email" }, address),
        " has an account, we sent it a 6-digit code. Type it here and choose a new password.",
      ),
      err,
      code.element,
      pw.element,
      h("div", { class: "actions" }, button("Save new password", { type: "submit", primary: true, iconName: "save" })),
      resend.element,
      linkRow(textLink("Use a different email", "forgot.html"), textLink("Back to sign in", "login.html")),
    ),
  );
  code.input.focus();
}

renderEmailStep();
