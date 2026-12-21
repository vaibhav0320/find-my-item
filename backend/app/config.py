import socket
from pathlib import Path
from typing import Literal

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
MEDIA_DIR = BASE_DIR / "media"
FRONTEND_DIR = BASE_DIR.parent / "frontend"
CERT_DIR = BASE_DIR.parent / "certs"  # local HTTPS certificates (scripts/make_cert.sh)

DEFAULT_TRUSTED_PROXIES = "127.0.0.1/32,::1/128"
MailBackend = Literal["smtp", "console", "file"]


def detect_lan_ip() -> str:
    """The laptop's address on the home network (what a phone must use to reach it)."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("10.255.255.255", 1))  # UDP: nothing is actually sent
        return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


_LAN_IP = detect_lan_ip()


class Settings(BaseSettings):
    """Settings can be overridden with FMI_* env vars or backend/.env."""

    model_config = SettingsConfigDict(
        env_file=BASE_DIR / ".env", env_prefix="FMI_", extra="ignore"
    )

    database_url: str = f"sqlite:///{DATA_DIR / 'app.db'}"
    # Browsers allowed to call the API from ANOTHER origin (comma separated, e.g. https://app.example.com).
    # Empty = sensible default: nothing in single-port mode, and localhost / home-network pages in the
    # two-server home setup. "*" is never honoured (cookies + wildcard would let any website read your data).
    cors_origins: str = ""
    # Optional: only answer requests addressed to these Host names (comma separated).
    allowed_hosts: str = ""
    # Where uploaded photos are stored (originals are resized; thumbnails sit next to them).
    media_dir: Path = MEDIA_DIR
    # HTTPS (needed for the phone camera). The run scripts read the same settings, so one switch does it all.
    # Prototype: `scripts/make_cert.sh` makes the files below. Real domain later: point these two at the
    # Let's Encrypt fullchain.pem / privkey.pem instead.
    https: bool = False
    tls_cert: Path = CERT_DIR / "server.pem"
    tls_key: Path = CERT_DIR / "server-key.pem"
    # Addresses a PHONE can reach (never "localhost"): they end up inside printed QR codes.
    # Left empty they are built from the detected home-network IP (https:// when `https` is on),
    # except in single-port `serve_frontend` mode where relative redirects work on any cloud domain.
    public_api_url: str = ""
    public_frontend_url: str = ""
    # Single-port mode (Docker / cloud PaaS): FastAPI also serves `frontend/` on the same port.
    serve_frontend: bool = False
    # Interactive API docs (/docs). Off by default: they load scripts from a CDN and list every route.
    enable_docs: bool = False

    # ---------- accounts & sessions ----------
    secret_key: str = ""  # session signing key; auto-generated & saved in the database if left blank
    session_days: int = 30  # how long "Keep me signed in on this device" lasts
    trusted_proxies: str = DEFAULT_TRUSTED_PROXIES  # proxies allowed to set X-Forwarded-For
    max_users: int = 500  # sign-ups close when this many accounts exist
    max_pending_signups: int = 2000  # unverified sign-ups kept at once (expired ones are purged)
    signups_per_ip_per_hour: int = 5
    code_minutes: int = 15  # how long an emailed code works

    # ---------- email ----------
    # "smtp" sends real mail. "console" prints the code in the server log (development only).
    # "file" appends each message to `mail_file` as JSON lines (used by the browser tests).
    mail_backend: MailBackend = "console"
    mail_file: Path = DATA_DIR / "outbox.jsonl"
    mail_from: str = "Find My Item <no-reply@localhost>"
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_tls: Literal["starttls", "ssl", "none"] = "starttls"

    # ---------- limits (stop one account from filling the disk) ----------
    user_quota_mb: int = 200  # photos per account (originals + thumbnails)
    max_upload_mb: int = 8  # one photo
    max_image_megapixels: int = 40  # refuse "decompression bomb" pictures
    max_photos_per_item: int = 10
    max_items_per_user: int = 5000
    max_places_per_user: int = 1000
    max_homes_per_user: int = 5
    max_members_per_home: int = 4  # people in one home, the owner and waiting invitations included
    invites_per_hour: int = 20  # invitations one person may send per hour
    uploads_per_minute: int = 30  # per account
    min_free_disk_mb: int = 500  # refuse uploads when the server disk is nearly full
    max_json_kb: int = 1024  # biggest non-upload request body
    # 3D models (the browser makes the sprite sheet; the server only stores and checks the files)
    max_model_mb: int = 25  # one .glb file
    max_sprite_mb: int = 6  # one sprite sheet picture
    model_quota_mb: int = 100  # private 3D models per account (.glb + sprite sheets)
    max_models_per_user: int = 30
    max_pending_shares_per_user: int = 5  # "Share with everyone" requests waiting for an administrator

    @model_validator(mode="after")
    def _default_public_urls(self):
        scheme = "https" if self.https else "http"
        if not self.public_api_url:
            self.public_api_url = f"{scheme}://{_LAN_IP}:8000"
        if not self.public_frontend_url and not self.serve_frontend:
            self.public_frontend_url = f"{scheme}://{_LAN_IP}:8080"
        return self


settings = Settings()
