"""Accounts: password hashing, signed session tokens, one-time email codes, and the route guards.

Every data route depends on `get_session`, which finds the signed-in user from the request and
returns a database session that is *scoped* to that user (see `app/scope.py`). Anything that is not
signed in gets 401 before a route body runs.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import re
import secrets
import shutil
import time
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

from fastapi import Depends, HTTPException, Request
from sqlalchemy import delete, update
from sqlmodel import Session, col, select

from ..config import settings
from ..database import get_db
from ..models import (
    AppConfig, EmailCode, Floor, Home, HomeMember, Item, Location, Model3D, ModelAdminLog, Photo, PublicModel,
    ServerSecret, User,
)
from ..scope import scope_session

COOKIE_NAME = "fmi_session"
SHORT_SESSION_HOURS = 12
MAX_CODE_ATTEMPTS = 5
CODE_RESEND_SECONDS = 60

# scrypt cost. 2**15 = 32 MB of memory per hash, about 0.1 s. The cost is stored inside every hash,
# so it can be raised later without locking anyone out. Tests lower it to stay fast.
SCRYPT_N = 2**15
SCRYPT_R = 8
SCRYPT_P = 1

IPNetwork = ipaddress.IPv4Network | ipaddress.IPv6Network
IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address

_FORWARDED_FOR_RE = re.compile(r'for="?([^";,\s]+)"?', re.IGNORECASE)

COMMON_PASSWORDS = frozenset(
    """
    password password1 password12 password123 passw0rd p@ssw0rd p@ssword 12345678 123456789 1234567890
    11111111 00000000 87654321 qwertyui qwerty123 qwertyuiop 1q2w3e4r 1q2w3e4r5t iloveyou iloveyou1
    admin123 administrator welcome welcome1 welcome123 letmein123 changeme changeme123 abc12345 abcd1234
    monkey123 dragon123 football1 baseball1 sunshine1 princess1 superman1 whatever1 trustno1 master123
    login123 passwort test1234 testing123 guest1234 default123 asdfghjk zxcvbnm1 findmyitem findmyitem1
    """.split()
)


# ---------- visitor address (for rate limits and logs) ----------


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
    if s.startswith("["):
        end = s.find("]")
        if end != -1:
            s = s[1:end]
    elif s.count(":") == 1:
        host_part, port_part = s.rsplit(":", 1)
        if port_part.isdigit():
            s = host_part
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
    return any(ip.version == net.version and ip in net for net in networks)


def _forwarded_hops(request: Request) -> list[str]:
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


def effective_client_ip(request: Request) -> str:
    """The real visitor address, using right-to-left trusted-proxy stripping.

    A direct caller cannot spoof `X-Forwarded-For`: it is only believed when the TCP peer itself is a
    trusted proxy (`FMI_TRUSTED_PROXIES`). Behind a proxy, hops are stripped from the right until the
    first untrusted address, which is the visitor.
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


def is_secure_request(request: Request) -> bool:
    if settings.https or request.url.scheme == "https":
        return True
    proto = request.headers.get("x-forwarded-proto", "").split(",", 1)[0].strip().lower()
    return proto == "https"


# ---------- passwords ----------


def validate_new_password(password: str, email: str | None = None) -> str:
    """Return the password if it is acceptable, else raise a 422 that explains what to change."""
    if len(password) < 8:
        raise HTTPException(422, "Please choose a password with at least 8 characters.")
    if len(password) > 128:
        raise HTTPException(422, "That password is too long. Please use at most 128 characters.")
    if any(ord(ch) < 32 for ch in password):
        raise HTTPException(422, "That password has a character we cannot use.")
    lowered = password.strip().lower()
    if lowered in COMMON_PASSWORDS or len(set(lowered)) < 3:
        raise HTTPException(422, "That password is too easy to guess. Please choose a different one.")
    if email and (lowered == email or lowered == email.split("@", 1)[0]):
        raise HTTPException(422, "Your password should not be your email address.")
    return password


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = _scrypt(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P)
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${digest.hex()}"


def _scrypt(password: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    return hashlib.scrypt(
        password.encode("utf-8"), salt=salt, n=n, r=r, p=p, dklen=32, maxmem=256 * n * r + 2**20
    )


def verify_password_hash(password: str, stored: str) -> bool:
    try:
        scheme, n, r, p, salt_hex, hash_hex = stored.split("$")
        if scheme != "scrypt":
            return False
        digest = _scrypt(password, bytes.fromhex(salt_hex), int(n), int(r), int(p))
    except (ValueError, TypeError):
        return False
    return hmac.compare_digest(digest.hex(), hash_hex)


@lru_cache(maxsize=4)
def _dummy_hash(n: int) -> str:
    return hash_password("not-a-real-password")


def burn_password_check(password: str) -> None:
    """Spend the same time as a real check, so unknown emails cannot be told apart by speed."""
    verify_password_hash(password, _dummy_hash(SCRYPT_N))


# ---------- signed session tokens ----------


def _b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64u_decode(text: str) -> bytes | None:
    try:
        return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))
    except Exception:  # noqa: BLE001
        return None


def signing_key(db: Session, *, create: bool) -> bytes:
    env_secret = settings.secret_key.strip()
    if env_secret:
        return env_secret.encode("utf-8")
    row = db.get(ServerSecret, 1)
    if row is None and create:
        row = ServerSecret(id=1, secret_key=secrets.token_hex(32))
        db.add(row)
        db.commit()
        db.refresh(row)
    return row.secret_key.encode("utf-8") if row else b""


def issue_session_token(db: Session, user: User, *, remember: bool = True) -> tuple[str, datetime, int]:
    key = signing_key(db, create=True)
    max_age = max(1, settings.session_days) * 86400 if remember else SHORT_SESSION_HOURS * 3600
    exp = int(time.time()) + max_age
    payload = _b64u_encode(
        json.dumps({"uid": user.id, "exp": exp, "tv": user.token_version}, separators=(",", ":")).encode()
    )
    sig = _b64u_encode(hmac.new(key, payload.encode("ascii"), hashlib.sha256).digest())
    return f"{payload}.{sig}", datetime.fromtimestamp(exp, tz=timezone.utc), max_age


def user_from_token(db: Session, token: str | None) -> User | None:
    if not token or "." not in token or len(token) > 1000:
        return None
    key = signing_key(db, create=False)
    if not key:
        return None
    payload_b64, sig_b64 = token.split(".", 1)
    expected = _b64u_encode(hmac.new(key, payload_b64.encode("ascii", "ignore"), hashlib.sha256).digest())
    if not hmac.compare_digest(sig_b64, expected):
        return None
    raw = _b64u_decode(payload_b64)
    if raw is None:
        return None
    try:
        data = json.loads(raw.decode("utf-8"))
    except Exception:  # noqa: BLE001
        return None
    if not isinstance(data, dict):
        return None
    uid, exp, tv = data.get("uid"), data.get("exp"), data.get("tv")
    if not (isinstance(uid, int) and isinstance(exp, int) and isinstance(tv, int)):
        return None
    if exp < int(time.time()):
        return None
    user = db.get(User, uid)
    if user is None or user.token_version != tv or user.disabled:
        return None
    return user


def extract_request_token(request: Request) -> str | None:
    auth_header = request.headers.get("authorization", "")
    if auth_header.lower().startswith("bearer "):
        tok = auth_header[7:].strip()
        if tok:
            return tok
    cookie_tok = request.cookies.get(COOKIE_NAME)
    if cookie_tok:
        return cookie_tok
    # `?auth=` lets <img>/download links work when the page and the API are on different ports
    # (two-server home setup). Single-port deployments use the cookie only: URLs end up in logs.
    if not settings.serve_frontend:
        query_tok = request.query_params.get("auth")
        if query_tok:
            return query_tok
    return None


def optional_user(request: Request, db: Session = Depends(get_db)) -> User | None:
    return user_from_token(db, extract_request_token(request))


def current_user(user: User | None = Depends(optional_user)) -> User:
    if user is None:
        raise HTTPException(401, "Please sign in to open Find My Item.")
    return user


def require_admin(user: User = Depends(current_user)) -> User:
    """Administrators only. Read fresh from the database on every request, so removing admin acts at once."""
    if not user.is_superadmin:
        raise HTTPException(403, "Only site administrators can do this.")
    return user


def get_session(db: Session = Depends(get_db), user: User = Depends(current_user)) -> Session:
    """The database session routes use: signed-in users only, and only ever sees that user's rows."""
    scope_session(db, user.id)
    return db


# ---------- one-time email codes ----------


def make_code() -> str:
    return f"{secrets.randbelow(10**6):06d}"


def hash_code(db: Session, email: str, purpose: str, code: str) -> str:
    key = signing_key(db, create=True)
    return hmac.new(key, f"{purpose}|{email}|{code}".encode(), hashlib.sha256).hexdigest()


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def purge_expired_codes(db: Session) -> None:
    db.exec(delete(EmailCode).where(col(EmailCode.expires_at) < now_utc()))
    db.commit()


def start_code(
    db: Session, email: str, purpose: str, password_hash: str | None = None
) -> str | None:
    """Create or refresh the code for `email`. Returns the plain code to email, or None if too soon."""
    row = db.exec(
        select(EmailCode).where(EmailCode.email == email, EmailCode.purpose == purpose)
    ).first()
    now = now_utc()
    if row is not None and (now - _aware(row.last_sent_at)).total_seconds() < CODE_RESEND_SECONDS:
        return None
    code = make_code()
    if row is None:
        row = EmailCode(
            purpose=purpose, email=email, code_hash="", expires_at=now, last_sent_at=now
        )
    row.code_hash = hash_code(db, email, purpose, code)
    row.password_hash = password_hash if purpose == "signup" else None
    row.attempts = 0
    row.last_sent_at = now
    row.expires_at = now + timedelta(minutes=settings.code_minutes)
    db.add(row)
    db.commit()
    return code


def consume_code(db: Session, email: str, purpose: str, code: str) -> EmailCode | None:
    """Check a typed code. Wrong guesses are counted; the code dies after MAX_CODE_ATTEMPTS."""
    row = db.exec(
        select(EmailCode).where(EmailCode.email == email, EmailCode.purpose == purpose)
    ).first()
    if row is None:
        return None
    if _aware(row.expires_at) < now_utc() or row.attempts >= MAX_CODE_ATTEMPTS:
        db.delete(row)
        db.commit()
        return None
    expected = hash_code(db, email, purpose, code)
    if not hmac.compare_digest(expected, row.code_hash):
        row.attempts += 1
        if row.attempts >= MAX_CODE_ATTEMPTS:
            db.delete(row)
        else:
            db.add(row)
        db.commit()
        return None
    return row


# ---------- accounts ----------


def get_user_by_email(db: Session, email: str) -> User | None:
    return db.exec(select(User).where(User.email == email)).first()


def delete_user_data(db: Session, user: User) -> None:
    """Remove an account and every home it owns (rows and photo folders); just leave homes it only belongs to.

    Callers decide beforehand what happens to owned homes that other people use (transfer or delete for all).
    """
    uid = user.id
    home_ids = list(db.exec(select(Home.id).where(Home.owner_id == uid)))
    db.exec(delete(Photo).where(Photo.owner_id == uid))
    db.exec(delete(Item).where(Item.owner_id == uid))
    db.exec(update(Location).where(Location.owner_id == uid).values(parent_id=None))
    db.exec(delete(Location).where(Location.owner_id == uid))
    db.exec(delete(Floor).where(Floor.owner_id == uid))
    db.exec(delete(AppConfig).where(AppConfig.owner_id == uid))
    # private 3D models go with the account (files below); library copies stay but forget who sent them
    private_ids = list(db.exec(select(Model3D.id).where(Model3D.owner_id == uid)))
    if private_ids:
        db.exec(update(Location).where(col(Location.model_id).in_(private_ids)).values(model_id=None))
    db.exec(delete(Model3D).where(Model3D.owner_id == uid))
    db.exec(update(PublicModel).where(PublicModel.submitted_by_user_id == uid).values(submitted_by_user_id=None))
    db.exec(update(ModelAdminLog).where(ModelAdminLog.admin_id == uid).values(admin_id=None))
    if home_ids:
        db.exec(delete(HomeMember).where(col(HomeMember.home_id).in_(home_ids)))
    db.exec(delete(HomeMember).where(HomeMember.user_id == uid))
    db.exec(update(HomeMember).where(HomeMember.invited_by == uid).values(invited_by=None))
    db.exec(delete(Home).where(Home.owner_id == uid))
    db.exec(delete(EmailCode).where(EmailCode.email == user.email))
    db.exec(delete(User).where(User.id == uid))
    db.commit()
    for hid in home_ids:
        shutil.rmtree(Path(settings.media_dir) / f"h{hid}", ignore_errors=True)
    shutil.rmtree(Path(settings.media_dir) / f"u{uid}", ignore_errors=True)  # folders from before shared homes
    shutil.rmtree(Path(settings.media_dir) / "models" / f"u{uid}", ignore_errors=True)
