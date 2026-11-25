import socket
from pathlib import Path

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
MEDIA_DIR = BASE_DIR / "media"
CERT_DIR = BASE_DIR.parent / "certs"  # local HTTPS certificates (scripts/make_cert.sh)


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
    # Left empty they are built from the detected home-network IP (https:// when `https` is on).
    public_api_url: str = ""
    public_frontend_url: str = ""

    @model_validator(mode="after")
    def _default_public_urls(self):
        scheme = "https" if self.https else "http"
        if not self.public_api_url:
            self.public_api_url = f"{scheme}://{_LAN_IP}:8000"
        if not self.public_frontend_url:
            self.public_frontend_url = f"{scheme}://{_LAN_IP}:8080"
        return self


settings = Settings()
