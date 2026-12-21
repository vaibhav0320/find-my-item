"""Themed HTML email templates: multipart structure, theme, escaping and links."""

from app.config import settings
from app.services.mail import build_invite, build_message


def _parts(msg):
    plain = html = None
    for part in msg.walk():
        if part.get_content_type() == "text/plain":
            plain = part.get_content()
        elif part.get_content_type() == "text/html":
            html = part.get_content()
    return plain, html


def test_signup_code_email_is_multipart_and_themed():
    msg = build_message("new@example.com", "123456", "signup")
    assert msg["Subject"] == "Your Find My Item sign-up code"
    assert msg.is_multipart()
    plain, html = _parts(msg)
    assert "123456" in plain
    assert "finish creating your Find My Item account" in plain
    # Themed HTML: brand header, cream card, terracotta accent, big code.
    assert "Find My Item" in html
    assert "#faf6f0" in html
    assert "#fffdf9" in html
    assert "#b84a24" in html
    assert "Finish creating your account" in html
    assert "123456" in html
    assert f"It works for {settings.code_minutes} minutes" in html


def test_reset_code_email_uses_reset_wording():
    msg = build_message("user@example.com", "654321", "reset")
    assert msg["Subject"] == "Your Find My Item password reset code"
    plain, html = _parts(msg)
    assert "654321" in plain
    assert "Choose a new password" in html
    assert "654321" in html


def test_invite_email_is_themed_and_links_to_signup(monkeypatch):
    monkeypatch.setattr(settings, "public_frontend_url", "https://find.example.test")
    msg = build_invite("guest@example.com", "alice@example.com", "Sunny Villa", "editor", False)
    plain, html = _parts(msg)
    assert "Sunny Villa" in plain
    assert "https://find.example.test/signup.html" in plain
    assert "You have been invited to a home" in html
    assert "Sunny Villa" in html
    assert "an editor (can add, change and move things)" in html
    assert 'href="https://find.example.test/signup.html"' in html
    assert "Create your free account" in html


def test_invite_email_links_to_login_for_existing_accounts(monkeypatch):
    monkeypatch.setattr(settings, "public_frontend_url", "https://find.example.test")
    msg = build_invite("guest@example.com", "alice@example.com", "Sunny Villa", "viewer", True)
    _, html = _parts(msg)
    assert 'href="https://find.example.test/login.html"' in html
    assert "Open Find My Item" in html


def test_invite_html_escapes_user_controlled_text(monkeypatch):
    monkeypatch.setattr(settings, "public_frontend_url", "https://find.example.test")
    msg = build_invite(
        "guest@example.com",
        'evil"><script>alert(1)</script>@example.com',
        '<img src=x onerror=alert(1)>',
        "viewer",
        True,
    )
    _, html = _parts(msg)
    assert "<script>" not in html
    assert "<img" not in html
    assert "&lt;script&gt;" in html
    assert "&lt;img" in html
