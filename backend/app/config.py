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

DEFAULT_TRUSTED_NETWORKS = (
    "127.0.0.0/8,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,"
    "169.254.0.0/16,::1/128,fc00::/7,fe80::/10"
)
DEFAULT_TRUSTED_PROXIES = "127.0.0.1/32,::1/128"
AuthMode = Literal["home_bypass", "always"]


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
    # "*" is fine on a trusted home network; use a comma separated list otherwise.
    cors_origins: str = "*"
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
    # Authentication:
    # - "home_bypass" (default for a home laptop/Pi): no password on home Wi-Fi (`trusted_networks`),
    #   password required from the public internet.
    # - "always" (for cloud / Docker service providers where 10.x / 172.x are provider networks):
    #   password required everywhere except explicit `home_ips`.
    auth_mode: AuthMode = "home_bypass"
    auth_always: bool = False  # convenience flag (`FMI_AUTH_ALWAYS=1` -> `auth_mode="always"`)
    auth_password: str = ""  # optional shared household password (overrides UI-saved password when set)
    secret_key: str = ""  # session signing key; auto-generated & saved in SQLite if left blank
    session_days: int = 30  # how long "Keep me signed in on this device" lasts
    trusted_networks: str = DEFAULT_TRUSTED_NETWORKS
    home_ips: str = ""  # optional public static home IP / VPN CIDRs trusted even in `always` mode
    trusted_proxies: str = DEFAULT_TRUSTED_PROXIES

    @model_validator(mode="after")
    def _default_public_urls(self):
        if self.auth_always:
            self.auth_mode = "always"
        scheme = "https" if self.https else "http"
        if not self.public_api_url:
            self.public_api_url = f"{scheme}://{_LAN_IP}:8000"
        if not self.public_frontend_url and not self.serve_frontend:
            self.public_frontend_url = f"{scheme}://{_LAN_IP}:8080"
        return self


settings = Settings()
