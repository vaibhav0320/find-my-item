"""Household authentication & network-trust service.

At home (`auth_mode == "home_bypass"`), requests from private home Wi-Fi / localhost need no
password unless forwarded through a public tunnel/proxy. From the public internet—or everywhere
when deployed to a cloud/Docker provider (`auth_mode == "always"`)—visitors sign in once with the
shared household password and receive a signed session cookie + token.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import re
import secrets
import time
from datetime import datetime, timedelta, timezone
from functools import lru_cache

from fastapi import Depends, HTTPException, Request
from sqlmodel import Session

from ..config import settings
from ..database import get_session
from ..models import AuthConfig

COOKIE_NAME = "fmi_session"
SHORT_SESSION_HOURS = 12
RATE_WINDOW_SECONDS = 300
RATE_MAX_FAILURES = 5

IPNetwork = ipaddress.IPv4Network | ipaddress.IPv6Network
IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address

_FORWARDED_FOR_RE = re.compile(r'for="?([^";,\s]+)"?', re.IGNORECASE)
_failed_logins: dict[str, list[float]] = {}


def reset_rate_limiter() -> None:
    _failed_logins.clear()


@lru_cache(maxsize=32)
def parse_networks(raw: str) -> tuple[IPNetwork, ...]:
    nets: list[IPNetwork] = []
    for part in (raw or "").split(","):
        item = part.strip()
        if not item:
            continue
        try:
            nets.append(ipaddress.ip_network(item, strict=False))
        except ValueError:
            continue
    return tuple(nets)


def _parse_ip(raw: str | None) -> IPAddress | None:
    if not raw:
        return None
    s = raw.strip().strip('"')
    if s == "testclient":
        return ipaddress.ip_address("127.0.0.1")
    # Strip [ipv6]:port or ipv4:port if present (e.g. RFC 7239 Forwarded header)
    if s.startswith("["):
        end = s.find("]")
        if end != -1:
            s = s[1:end]
    elif s.count(":") == 1:
        host_part, port_part = s.rsplit(":", 1)
        if port_part.isdigit():
            s = host_part
    # Strip IPv6 zone index (%en0) if present
    if "%" in s:
        s = s.split("%", 1)[0]
    try:
        ip = ipaddress.ip_address(s)
    except ValueError:
        return None
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return ip.ipv4_mapped
    return ip


def _ip_in_networks(ip: IPAddress | None, networks: tuple[IPNetwork, ...]) -> bool:
    if ip is None:
        return False
    for net in networks:
        if ip.version == net.version and ip in net:
            return True
    return False


def _forwarded_hops(request: Request) -> list[str]:
    """Ordered left-to-right client hops from proxy headers."""
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return [p.strip() for p in xff.split(",") if p.strip()]
    for header in ("cf-connecting-ip", "fly-client-ip", "x-real-ip"):
        val = request.headers.get(header)
        if val and val.strip():
            return [val.strip()]
    fwd = request.headers.get("forwarded")
    if fwd:
        return [m.group(1) for m in _FORWARDED_FOR_RE.finditer(fwd)]
    return []


def _all_header_hop_tokens(request: Request) -> list[str]:
    """Every IP token mentioned across any forwarding header (for anti-bypass checks)."""
    tokens: list[str] = []
    for header in ("cf-connecting-ip", "fly-client-ip", "x-real-ip", "x-forwarded-for"):
        raw = request.headers.get(header)
        if raw:
            tokens.extend(p.strip() for p in raw.split(",") if p.strip())
    fwd = request.headers.get("forwarded")
    if fwd:
        tokens.extend(m.group(1) for m in _FORWARDED_FOR_RE.finditer(fwd))
    return tokens


def effective_client_ip(request: Request) -> str:
    """Resolve the outer visitor IP using right-to-left trusted-proxy stripping.

    Direct internet callers cannot spoof `X-Forwarded-For` because their TCP socket IP is not in
    `trusted_proxies`. Behind a trusted reverse proxy or cloud load balancer, proxy hops are
    stripped from the right until the first untrusted hop (the real visitor IP) is reached.
    """
    raw_peer = request.client.host if request.client else ""
    peer_ip = _parse_ip(raw_peer)
    proxies = parse_networks(settings.trusted_proxies)
    if not _ip_in_networks(peer_ip, proxies):
        return str(peer_ip) if peer_ip is not None else (raw_peer or "unknown")

    hops = _forwarded_hops(request)
    if not hops:
        return str(peer_ip) if peer_ip is not None else (raw_peer or "unknown")

    chain = [*hops, str(peer_ip)]
    for candidate in reversed(chain):
        parsed = _parse_ip(candidate)
        if parsed is None:
            return candidate
        if not _ip_in_networks(parsed, proxies):
            return str(parsed)
    first = _parse_ip(chain[0])
    return str(first) if first is not None else chain[0]


def is_home_request(request: Request) -> bool:
    """True only when the request genuinely originates from a trusted home network/IP."""
    # Tailscale Funnel explicitly marks public internet ingress even though the daemon is local.
    funnel = request.headers.get("tailscale-funnel-request", "").strip().lower()
    if funnel and funnel not in ("0", "false", "?0"):
        return False

    explicit_home = parse_networks(settings.home_ips)
    client_ip = _parse_ip(effective_client_ip(request))

    if settings.auth_mode == "always":
        # Cloud / Docker PaaS mode: RFC1918 container/VPC ranges are NOT home; only explicit
        # `FMI_HOME_IPS` (for example a static home router IP) may bypass the password.
        return bool(explicit_home) and _ip_in_networks(client_ip, explicit_home)

    # `home_bypass` mode (home laptop / Raspberry Pi):
    # 1. Raw TCP peer itself must be on a trusted home network or explicit home IP.
    raw_peer = _parse_ip(request.client.host if request.client else "")
    home_nets = parse_networks(settings.trusted_networks) + explicit_home
    if not _ip_in_networks(raw_peer, home_nets):
        return False

    # 2. Safety net for local tunnels/reverse-proxies (cloudflared, Caddy, Nginx, Docker):
    # if ANY forwarding header is present with an unparseable or non-home IP, treat as public.
    for token in _all_header_hop_tokens(request):
        hop_ip = _parse_ip(token)
        if hop_ip is None or not _ip_in_networks(hop_ip, home_nets):
            return False

    return _ip_in_networks(client_ip, home_nets)


def is_secure_request(request: Request) -> bool:
    if settings.https or request.url.scheme == "https":
        return True
    proto = request.headers.get("x-forwarded-proto", "").split(",", 1)[0].strip().lower()
    return proto == "https"


# ---------- password hashing & config row ----------


def _scrypt_hex(password: str, salt_hex: str) -> str:
    dk = hashlib.scrypt(
        password.encode("utf-8"),
        salt=bytes.fromhex(salt_hex),
        n=2**14,
        r=8,
        p=1,
        dklen=32,
    )
    return dk.hex()


def _get_auth_row(session: Session) -> AuthConfig | None:
    return session.get(AuthConfig, 1)


def _ensure_auth_row(session: Session) -> AuthConfig:
    row = session.get(AuthConfig, 1)
    if row is None:
        row = AuthConfig(id=1, secret_key=secrets.token_hex(32))
        session.add(row)
        session.commit()
        session.refresh(row)
    return row


def get_password_source(session: Session) -> str:
    if settings.auth_password.strip():
        return "env"
    row = _get_auth_row(session)
    if row is not None and row.password_hash and row.password_salt:
        return "db"
    return "none"


def is_password_configured(session: Session) -> bool:
    return get_password_source(session) != "none"


def _password_version(session: Session) -> str | None:
    """Short fingerprint of the active password; changing the password invalidates old tokens."""
    env_pw = settings.auth_password.strip()
    if env_pw:
        return hashlib.sha256(b"env:" + env_pw.encode("utf-8")).hexdigest()[:16]
    row = _get_auth_row(session)
    if row is not None and row.password_hash:
        return hashlib.sha256(b"db:" + row.password_hash.encode("utf-8")).hexdigest()[:16]
    return None


def _signing_key(session: Session, *, create_if_missing: bool) -> bytes:
    env_secret = settings.secret_key.strip()
    if env_secret:
        return env_secret.encode("utf-8")
    row = _ensure_auth_row(session) if create_if_missing else _get_auth_row(session)
    if row is None or not row.secret_key:
        return b""
    return row.secret_key.encode("utf-8")


def verify_password(session: Session, candidate: str) -> bool:
    env_pw = settings.auth_password.strip()
    variants = [candidate]
    if candidate.strip() != candidate and candidate.strip():
        variants.append(candidate.strip())

    if env_pw:
        expected = env_pw.encode("utf-8")
        return any(hmac.compare_digest(v.encode("utf-8"), expected) for v in variants)

    row = _get_auth_row(session)
    if row is None or not row.password_hash or not row.password_salt:
        return False
    return any(
        hmac.compare_digest(_scrypt_hex(v, row.password_salt), row.password_hash)
        for v in variants
    )


def save_db_password(session: Session, new_password: str) -> None:
    row = _ensure_auth_row(session)
    salt = secrets.token_hex(16)
    row.password_salt = salt
    row.password_hash = _scrypt_hex(new_password.strip(), salt)
    row.updated_at = datetime.now(timezone.utc)
    session.add(row)
    session.commit()


# ---------- signed tokens ----------


def _b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64u_decode(text: str) -> bytes | None:
    try:
        pad = "=" * (-len(text) % 4)
        return base64.urlsafe_b64decode(text + pad)
    except Exception:
        return None


def issue_session_token(session: Session, *, remember: bool = True) -> tuple[str, datetime, int]:
    ver = _password_version(session)
    if not ver:
        raise RuntimeError("Cannot issue a session token before a password is set.")
    key = _signing_key(session, create_if_missing=True)
    max_age = (
        max(1, settings.session_days) * 86400 if remember else SHORT_SESSION_HOURS * 3600
    )
    now = int(time.time())
    exp = now + max_age
    payload = _b64u_encode(json.dumps({"exp": exp, "ver": ver}, separators=(",", ":")).encode())
    sig = _b64u_encode(hmac.new(key, payload.encode("ascii"), hashlib.sha256).digest())
    expires_at = datetime.fromtimestamp(exp, tz=timezone.utc)
    return f"{payload}.{sig}", expires_at, max_age


def verify_session_token(session: Session, token: str | None) -> bool:
    if not token or "." not in token:
        return False
    ver = _password_version(session)
    key = _signing_key(session, create_if_missing=False)
    if not ver or not key:
        return False
    payload_b64, sig_b64 = token.split(".", 1)
    expected_sig = _b64u_encode(
        hmac.new(key, payload_b64.encode("ascii"), hashlib.sha256).digest()
    )
    if not hmac.compare_digest(sig_b64, expected_sig):
        return False
    raw = _b64u_decode(payload_b64)
    if raw is None:
        return False
    try:
        data = json.loads(raw.decode("utf-8"))
    except Exception:
        return False
    if not isinstance(data, dict):
        return False
    exp = data.get("exp")
    tok_ver = data.get("ver")
    if not isinstance(exp, int) or exp < int(time.time()):
        return False
    if not isinstance(tok_ver, str) or not hmac.compare_digest(tok_ver, ver):
        return False
    return True


def extract_request_token(request: Request) -> str | None:
    auth_header = request.headers.get("authorization", "")
    if auth_header.lower().startswith("bearer "):
        tok = auth_header[7:].strip()
        if tok:
            return tok
    cookie_tok = request.cookies.get(COOKIE_NAME)
    if cookie_tok:
        return cookie_tok
    query_tok = request.query_params.get("auth")
    if query_tok:
        return query_tok
    return None


def is_request_authenticated(request: Request, session: Session) -> bool:
    if is_home_request(request):
        return True
    return verify_session_token(session, extract_request_token(request))


# ---------- brute-force rate limiting ----------


def check_login_rate_limit(request: Request) -> None:
    ip = effective_client_ip(request)
    now = time.monotonic()
    recent = [t for t in _failed_logins.get(ip, []) if now - t < RATE_WINDOW_SECONDS]
    if recent:
        _failed_logins[ip] = recent
    else:
        _failed_logins.pop(ip, None)
    if len(recent) >= RATE_MAX_FAILURES:
        raise HTTPException(
            429,
            "Too many wrong password tries. Please wait 5 minutes and try again.",
        )


def record_login_failure(request: Request) -> None:
    ip = effective_client_ip(request)
    now = time.monotonic()
    recent = [t for t in _failed_logins.get(ip, []) if now - t < RATE_WINDOW_SECONDS]
    recent.append(now)
    _failed_logins[ip] = recent


def clear_login_failures(request: Request) -> None:
    _failed_logins.pop(effective_client_ip(request), None)


# ---------- FastAPI route guard ----------


def require_auth(
    request: Request,
    session: Session = Depends(get_session),
) -> None:
    if is_home_request(request):
        return
    if not is_password_configured(session):
        raise HTTPException(
            403,
            "Outside-home access is locked until you set a home password while on your home Wi-Fi "
            "(or set FMI_AUTH_PASSWORD on the server).",
        )
    if not verify_session_token(session, extract_request_token(request)):
        raise HTTPException(
            401,
            "Please enter your home password to open Find My Item from outside your home.",
        )
