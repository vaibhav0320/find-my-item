"""Web security layer: response headers (CSP etc.), CORS rules, cross-site request checks, body limits.

All middleware here is plain ASGI so it also works for streamed file responses.
"""

from __future__ import annotations

import json
import re
from urllib.parse import urlsplit

from .config import settings

UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}

# Pages opened from this computer or from the home network (two-server home setup only).
_LOCAL_ORIGIN_RE = (
    r"https?://("
    r"localhost|127\.0\.0\.1|\[::1\]|[A-Za-z0-9-]+\.local|"
    r"10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|"
    r"169\.254(?:\.\d{1,3}){2}"
    r")(?::\d{1,5})?"
)


def _origin(url: str) -> str | None:
    parts = urlsplit(url.strip())
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return None
    return f"{parts.scheme}://{parts.netloc}".lower()


def explicit_origins() -> list[str]:
    """Origins named in FMI_CORS_ORIGINS (a wildcard is ignored on purpose) plus our own public pages."""
    found: list[str] = []
    for raw in settings.cors_origins.split(","):
        raw = raw.strip()
        if raw and raw != "*" and (o := _origin(raw)):
            found.append(o)
    if not settings.serve_frontend:
        for url in (settings.public_frontend_url, settings.public_api_url):
            if url and (o := _origin(url)):
                found.append(o)
    return sorted(set(found))


def cors_settings() -> tuple[list[str], str | None]:
    """(allowed origins, regex) for the CORS middleware.

    Single-port deployments need no cross-origin access at all. The two-server home setup lets
    pages from localhost / the home network talk to the API; nothing from the public internet.
    """
    origins = explicit_origins()
    explicit_list = any(r.strip() and r.strip() != "*" for r in settings.cors_origins.split(","))
    if settings.serve_frontend and not explicit_list:
        return [], None
    regex = None if explicit_list else _LOCAL_ORIGIN_RE
    return origins, regex


def origin_allowed(origin: str, host: str | None) -> bool:
    o = _origin(origin)
    if o is None:
        return False
    if host and urlsplit(o).netloc == host.lower():
        return True  # same origin
    if o in explicit_origins():
        return True
    _, regex = cors_settings()
    return bool(regex and re.fullmatch(regex, o, re.IGNORECASE))


# ---------- headers ----------


def csp_for_page(api_origin: str | None = None) -> str:
    """Policy for HTML pages. `api_origin` is only needed in the two-server setup."""
    extra = f" {api_origin}" if api_origin else ""
    return "; ".join(
        [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self'",
            f"img-src 'self' data: blob:{extra}",
            f"connect-src 'self'{extra}",
            "media-src 'self' blob:",
            "font-src 'self'",
            "manifest-src 'self'",
            "object-src 'none'",
            "base-uri 'none'",
            "frame-ancestors 'none'",
            "form-action 'self'",
        ]
    )


API_CSP = "default-src 'none'; frame-ancestors 'none'"

SECURITY_HEADERS = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=(self), microphone=(), geolocation=(), payment=(), usb=()",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-site",
}
HSTS = "max-age=31536000; includeSubDomains"


class SecurityHeadersMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        is_api = path.startswith("/api/") or path.startswith("/l/")
        request_headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope["headers"]}
        secure = (
            settings.https
            or scope.get("scheme") == "https"
            or request_headers.get("x-forwarded-proto", "").split(",")[0].strip().lower() == "https"
        )

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                headers = list(message.get("headers", []))
                present = {k.decode("latin-1").lower() for k, _ in headers}

                def add(name: str, value: str) -> None:
                    if name not in present:
                        headers.append((name.encode("latin-1"), value.encode("latin-1")))
                        present.add(name)

                for name, value in SECURITY_HEADERS.items():
                    if name == "cross-origin-opener-policy" and not secure:
                        continue  # browsers ignore it (and log an error) on a plain-http LAN address
                    add(name, value)
                add("content-security-policy", API_CSP if is_api else csp_for_page())
                if secure:
                    add("strict-transport-security", HSTS)
                if is_api:
                    add("cache-control", "no-store")
                message["headers"] = headers
            await send(message)

        await self.app(scope, receive, send_with_headers)


# ---------- cross-site request check ----------


async def _json_response(send, status: int, detail: str) -> None:
    body = json.dumps({"detail": detail}).encode()
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
        }
    )
    await send({"type": "http.response.body", "body": body})


class OriginCheckMiddleware:
    """Refuse state-changing requests that a different website made with the visitor's cookie (CSRF)."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["method"] in UNSAFE_METHODS:
            headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope["headers"]}
            origin = headers.get("origin")
            if origin is not None:
                if not origin_allowed(origin, headers.get("host")):
                    await _json_response(send, 403, "This request came from a page we do not trust.")
                    return
            elif headers.get("sec-fetch-site") == "cross-site":
                await _json_response(send, 403, "This request came from a page we do not trust.")
                return
        await self.app(scope, receive, send)


# ---------- request size ----------


def _body_too_big_detail(scope) -> str:
    path = scope.get("path", "")
    if path.endswith("/photos") or path.endswith("/photo"):
        return f"That photo is too big. Please choose one under {settings.max_upload_mb} MB."
    return "That request is too big."


class BodyLimitMiddleware:
    """Reject oversized request bodies early (before they are read into memory)."""

    def __init__(self, app):
        self.app = app

    def _limit(self, scope) -> int:
        content_type = ""
        for k, v in scope["headers"]:
            if k == b"content-type":
                content_type = v.decode("latin-1").lower()
        if content_type.startswith("multipart/form-data"):
            path = scope.get("path", "")
            if path.startswith("/api/models") or path.startswith("/api/admin/models"):
                return (settings.max_model_mb + settings.max_sprite_mb) * 1024 * 1024 + 512 * 1024  # .glb + sprite sheet
            return settings.max_upload_mb * 1024 * 1024 + 256 * 1024
        return settings.max_json_kb * 1024

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            await self.app(scope, receive, send)
            return
        limit = self._limit(scope)
        declared = None
        for k, v in scope["headers"]:
            if k == b"content-length":
                try:
                    declared = int(v)
                except ValueError:
                    declared = None
        if declared is not None and declared > limit:
            await _json_response(send, 413, _body_too_big_detail(scope))
            return

        seen = 0
        too_big = False

        async def limited_receive():
            nonlocal seen, too_big
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > limit:
                    too_big = True
                    return {"type": "http.request", "body": b"", "more_body": False}
            return message

        started = False

        async def guarded_send(message):
            nonlocal started
            if too_big and not started:
                started = True
                await _json_response(send, 413, _body_too_big_detail(scope))
                return
            if too_big:
                return
            started = True
            await send(message)

        await self.app(scope, limited_receive, guarded_send)
