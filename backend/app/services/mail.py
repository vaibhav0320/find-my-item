"""Send the 6-digit codes. Uses only the standard library.

Backends (`FMI_MAIL_BACKEND`):
  smtp     real email through `FMI_SMTP_*`
  console  prints the message in the server log (development only: the code is visible there)
  file     appends one JSON line per message to `FMI_MAIL_FILE` (used by the browser tests)

Sending never raises into the request: a failure is logged without the code, and the user can ask for
another one. That also keeps "this email exists" from showing up as a different response time or error.
"""

from __future__ import annotations

import html
import json
import logging
import smtplib
import ssl
from datetime import datetime, timezone
from email.message import EmailMessage

from ..config import settings

log = logging.getLogger("fmi.mail")

SUBJECTS = {
    "signup": "Your Find My Item sign-up code",
    "reset": "Your Find My Item password reset code",
}
INTROS = {
    "signup": "Use this code to finish creating your Find My Item account:",
    "reset": "Use this code to choose a new Find My Item password:",
}
HEADINGS = {
    "signup": "Finish creating your account",
    "reset": "Choose a new password",
}
PREHEADERS = {
    "signup": "Your Find My Item sign-up code is inside. It works for a few minutes.",
    "reset": "Your Find My Item password reset code is inside. It works for a few minutes.",
}

# Website theme (frontend/css/styles.css): warm cream, dark brown ink, terracotta accent.
# Email clients ignore external stylesheets, so every style below is inline and the
# layout is tables; plain-text is always sent alongside for clients that block HTML.
_FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, 'Segoe UI', Roboto, sans-serif"
_MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"


def _layout(*, preheader: str, heading: str, body_html: str) -> str:
    """One branded shell for every email: header band, cream card, quiet footer."""
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        "<title>Find My Item</title></head>"
        '<body style="margin:0;padding:0;background-color:#faf6f0;">'
        f'<div style="display:none;max-height:0;overflow:hidden;opacity:0;">{html.escape(preheader)}</div>'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        'style="background-color:#faf6f0;"><tr><td align="center" style="padding:24px 12px;">'
        '<table role="presentation" width="600" cellpadding="0" cellspacing="0" '
        'style="width:100%;max-width:600px;background-color:#fffdf9;border:1px solid #dfd5c6;'
        'border-radius:16px;overflow:hidden;">'
        '<tr><td style="background-color:#b84a24;padding:20px 28px;">'
        f'<span style="font-family:{_FONT};font-size:20px;font-weight:700;color:#ffffff;">Find My Item</span>'
        f'<br><span style="font-family:{_FONT};font-size:13px;color:#f3ece1;">'
        "Never lose track of where things are</span></td></tr>"
        '<tr><td style="padding:28px;">'
        f'<h1 style="margin:0 0 16px;font-family:{_FONT};font-size:26px;line-height:1.2;color:#2b2118;">'
        f"{html.escape(heading)}</h1>"
        f"{body_html}"
        "</td></tr></table>"
        f'<p style="margin:16px 0 0;font-family:{_FONT};font-size:13px;line-height:1.5;color:#6e5d4f;">'
        "Find My Item &middot; Never lose track of where things are</p>"
        "</td></tr></table></body></html>"
    )


def _paragraph(text: str) -> str:
    return (
        f'<p style="margin:0 0 16px;font-family:{_FONT};font-size:16px;'
        f'line-height:1.55;color:#2b2118;">{html.escape(text)}</p>'
    )


def _code_html(code: str, purpose: str) -> str:
    body = (
        _paragraph(INTROS[purpose])
        + '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;">'
        '<tr><td align="center" style="background-color:#f3ece1;border:1px solid #dfd5c6;'
        'border-radius:12px;padding:18px 12px;">'
        f'<span style="font-family:{_MONO};font-size:34px;font-weight:800;letter-spacing:8px;'
        f'color:#2b2118;">{html.escape(code)}</span></td></tr></table>'
        + _paragraph(
            f"It works for {settings.code_minutes} minutes. If you did not ask for this, you can "
            "ignore this email: nothing will happen to anyone's account."
        )
    )
    return _layout(preheader=PREHEADERS[purpose], heading=HEADINGS[purpose], body_html=body)


def build_message(to: str, code: str, purpose: str) -> EmailMessage:
    msg = EmailMessage()
    msg["From"] = settings.mail_from
    msg["To"] = to
    msg["Subject"] = SUBJECTS[purpose]
    msg.set_content(
        f"{INTROS[purpose]}\n\n"
        f"    {code}\n\n"
        f"It works for {settings.code_minutes} minutes. If you did not ask for this, you can ignore this email: "
        f"nothing will happen to anyone's account.\n"
    )
    msg.add_alternative(_code_html(code, purpose), subtype="html")
    return msg


def _send_smtp(msg: EmailMessage) -> None:
    if not settings.smtp_host:
        raise RuntimeError("FMI_SMTP_HOST is not set")
    timeout = 15
    if settings.smtp_tls == "ssl":
        server: smtplib.SMTP = smtplib.SMTP_SSL(
            settings.smtp_host, settings.smtp_port, timeout=timeout, context=ssl.create_default_context()
        )
    else:
        server = smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=timeout)
    with server:
        if settings.smtp_tls == "starttls":
            server.starttls(context=ssl.create_default_context())
        if settings.smtp_user:
            server.login(settings.smtp_user, settings.smtp_password)
        server.send_message(msg)


def send_code(to: str, code: str, purpose: str) -> None:
    try:
        msg = build_message(to, code, purpose)
        backend = settings.mail_backend
        if backend == "smtp":
            _send_smtp(msg)
        elif backend == "file":
            path = settings.mail_file
            path.parent.mkdir(parents=True, exist_ok=True)
            line = {
                "to": to,
                "purpose": purpose,
                "code": code,
                "at": datetime.now(timezone.utc).isoformat(),
            }
            with open(path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(line) + "\n")
        else:
            log.warning("DEV MAIL to=%s purpose=%s code=%s", to, purpose, code)
    except Exception:  # noqa: BLE001 - never leak details (or the code) into the request
        log.error("Could not send a %s email (backend=%s)", purpose, settings.mail_backend, exc_info=False)


ROLE_WORDS = {
    "admin": "an administrator (can change everything, including who is in the home)",
    "editor": "an editor (can add, change and move things)",
    "viewer": "a viewer (can look and search, but not change anything)",
}


def _invite_html(inviter: str, home_name: str, role: str, has_account: bool, where: str) -> str:
    role_word = ROLE_WORDS.get(role, role)
    how = (
        "Sign in to Find My Item with this email address, then choose Accept or Decline on the Home page."
        if has_account
        else "Create an account with this email address. After you sign up you will be asked to accept or decline."
    )
    button = ""
    if where:
        url = f"{where}/{'login.html' if has_account else 'signup.html'}"
        label = "Open Find My Item" if has_account else "Create your free account"
        button = (
            '<p style="margin:0 0 16px;">'
            f'<a href="{html.escape(url, quote=True)}" '
            'style="display:inline-block;background-color:#b84a24;color:#ffffff;text-decoration:none;'
            f'font-family:{_FONT};font-size:16px;font-weight:700;padding:14px 28px;border-radius:999px;">'
            f"{label}</a></p>"
        )
    detail = (
        f"{inviter} invited you to join the home \u201c{home_name}\u201d as {role_word}."
    )
    body = _paragraph(detail) + _paragraph(how) + button + _paragraph(
        "If you were not expecting this, you can ignore this email."
    )
    return _layout(
        preheader=f"{inviter} invited you to join the home {home_name} on Find My Item.",
        heading="You have been invited to a home",
        body_html=body,
    )


def build_invite(to: str, inviter: str, home_name: str, role: str, has_account: bool) -> EmailMessage:
    msg = EmailMessage()
    msg["From"] = settings.mail_from
    msg["To"] = to
    msg["Subject"] = f"{inviter} invited you to the home \u201c{home_name}\u201d"
    where = settings.public_frontend_url or settings.public_api_url
    link = f"\nOpen it here: {where}/login.html\n" if where and has_account else (
        f"\nCreate your free account here: {where}/signup.html\n" if where else ""
    )
    how = (
        "Sign in to Find My Item with this email address, then choose Accept or Decline on the Home page."
        if has_account
        else "Create an account with this email address. After you sign up you will be asked to accept or decline."
    )
    msg.set_content(
        f"{inviter} invited you to join the home \u201c{home_name}\u201d as {ROLE_WORDS.get(role, role)}.\n\n"
        f"{how}\n{link}\n"
        "If you were not expecting this, you can ignore this email.\n"
    )
    msg.add_alternative(_invite_html(inviter, home_name, role, has_account, where), subtype="html")
    return msg


def send_invite(to: str, inviter: str, home_name: str, role: str, has_account: bool) -> None:
    """Tell someone a home was shared with them. Never raises, and never contains a code."""
    try:
        msg = build_invite(to, inviter, home_name, role, has_account)
        backend = settings.mail_backend
        if backend == "smtp":
            _send_smtp(msg)
        elif backend == "file":
            path = settings.mail_file
            path.parent.mkdir(parents=True, exist_ok=True)
            line = {
                "to": to,
                "purpose": "invite",
                "home": home_name,
                "role": role,
                "from": inviter,
                "has_account": has_account,
                "at": datetime.now(timezone.utc).isoformat(),
            }
            with open(path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(line) + "\n")
        else:
            log.warning("DEV MAIL to=%s purpose=invite home=%s role=%s", to, home_name, role)
    except Exception:  # noqa: BLE001
        log.error("Could not send an invitation email (backend=%s)", settings.mail_backend, exc_info=False)


def build_transfer_notice(to: str, previous_owner: str, home_name: str) -> EmailMessage:
    msg = EmailMessage()
    msg["From"] = settings.mail_from
    msg["To"] = to
    msg["Subject"] = f"You are now the owner of \u201c{home_name}\u201d"
    text = (
        f"{previous_owner} handed the home \u201c{home_name}\u201d over to you. You are now its owner and an administrator. "
        "Its photos now count toward your storage, and the home can only be handed on by you."
    )
    msg.set_content(text + "\n\nIf this is a surprise, you can open Find My Item and check the Sharing page of that home.\n")
    msg.add_alternative(
        _layout(
            preheader=f"{previous_owner} handed {home_name} over to you.",
            heading="You now own a home",
            body_html=_paragraph(text) + _paragraph("If this is a surprise, open Find My Item and check the Sharing page of that home."),
        ),
        subtype="html",
    )
    return msg


def send_transfer_notice(to: str, previous_owner: str, home_name: str) -> None:
    """Tell the new owner. Never raises, never contains a code."""
    try:
        msg = build_transfer_notice(to, previous_owner, home_name)
        backend = settings.mail_backend
        if backend == "smtp":
            _send_smtp(msg)
        elif backend == "file":
            path = settings.mail_file
            path.parent.mkdir(parents=True, exist_ok=True)
            line = {
                "to": to,
                "purpose": "transfer",
                "home": home_name,
                "from": previous_owner,
                "at": datetime.now(timezone.utc).isoformat(),
            }
            with open(path, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(line) + "\n")
        else:
            log.warning("DEV MAIL to=%s purpose=transfer home=%s", to, home_name)
    except Exception:  # noqa: BLE001
        log.error("Could not send an ownership email (backend=%s)", settings.mail_backend, exc_info=False)
