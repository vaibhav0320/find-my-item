"""Send the 6-digit codes. Uses only the standard library.

Backends (`FMI_MAIL_BACKEND`):
  smtp     real email through `FMI_SMTP_*`
  console  prints the message in the server log (development only: the code is visible there)
  file     appends one JSON line per message to `FMI_MAIL_FILE` (used by the browser tests)

Sending never raises into the request: a failure is logged without the code, and the user can ask for
another one. That also keeps "this email exists" from showing up as a different response time or error.
"""

from __future__ import annotations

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
