import io
from urllib.parse import quote

import qrcode
from qrcode.constants import ERROR_CORRECT_M

from ..config import settings
from ..models import Location


def scan_url(loc: Location) -> str:
    """The short, stable path printed inside a location's QR code.

    It carries only `/l/{code}` (e.g. `/l/BED-1.1`), with no IP address, random token, or
    database id, so labels never go stale when the network IP changes or after data loss.
    """
    return f"/l/{loc.code}"


def _frontend_base() -> str:
    return settings.public_frontend_url.rstrip("/")


def frontend_location_url(loc: Location) -> str:
    return f"{_frontend_base()}/location.html?id={loc.id}"


def frontend_restore_url(code: str) -> str:
    return f"{_frontend_base()}/restore.html?code={quote(code, safe='')}"


def frontend_login_scan_url(token: str) -> str:
    return f"{_frontend_base()}/login.html?scan={quote(token.strip(), safe='')}"


def make_qr_png(data: str, box_size: int = 10) -> bytes:
    qr = qrcode.QRCode(error_correction=ERROR_CORRECT_M, box_size=box_size, border=2)
    qr.add_data(data)
    qr.make(fit=True)
    image = qr.make_image(fill_color="black", back_color="white")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()
