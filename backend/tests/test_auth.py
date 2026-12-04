import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlmodel import Session, SQLModel, create_engine
from sqlmodel.pool import StaticPool

from app.config import DEFAULT_TRUSTED_NETWORKS, DEFAULT_TRUSTED_PROXIES, settings
from app.database import get_session
from app.main import app, create_app
from app.models import AuthConfig
from app.services.auth import COOKIE_NAME, reset_rate_limiter


@pytest.fixture(autouse=True)
def clean_auth_state(monkeypatch):
    reset_rate_limiter()
    monkeypatch.setattr(settings, "auth_mode", "home_bypass")
    monkeypatch.setattr(settings, "auth_always", False)
    monkeypatch.setattr(settings, "auth_password", "")
    monkeypatch.setattr(settings, "secret_key", "")
    monkeypatch.setattr(settings, "trusted_networks", DEFAULT_TRUSTED_NETWORKS)
    monkeypatch.setattr(settings, "home_ips", "")
    monkeypatch.setattr(settings, "trusted_proxies", DEFAULT_TRUSTED_PROXIES)
    monkeypatch.setattr(settings, "public_frontend_url", "http://192.168.1.20:8080")
    yield
    reset_rate_limiter()


@pytest.fixture
def db_engine():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    SQLModel.metadata.create_all(engine)

    def override():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_session] = override
    yield engine
    app.dependency_overrides.clear()


def make_client(peer_ip: str = "192.168.1.45", target_app=app) -> TestClient:
    # No `with` block so the lifespan never touches the real database file.
    return TestClient(target_app, client=(peer_ip, 51234))


def tiny_jpeg() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), (180, 90, 40)).save(buf, format="JPEG")
    return buf.getvalue()


# ---------- home network bypass ----------


@pytest.mark.parametrize(
    "lan_ip",
    [
        "127.0.0.1",
        "192.168.1.45",
        "10.0.0.12",
        "172.16.5.9",
        "::1",
        "fd12:3456:789a::1",
        "fe80::1234",
        "::ffff:192.168.1.88",
    ],
)
def test_home_wifi_and_localhost_need_no_password(db_engine, lan_ip):
    c = make_client(lan_ip)
    st = c.get("/api/auth/status").json()
    assert st["home_network"] is True
    assert st["auth_required"] is False
    assert st["authenticated"] is True
    assert c.post("/api/locations", json={"name": f"Room {lan_ip[-3:]}"}).status_code in (201, 409)
    assert c.get("/api/locations").status_code == 200
    assert c.get("/api/backup").status_code == 200


# ---------- public internet enforcement & anti-spoofing ----------


def test_public_internet_fails_closed_until_password_is_configured(db_engine):
    pub = make_client("203.0.113.10")
    # Health and auth status stay reachable; all home data is locked (403).
    assert pub.get("/api/health").status_code == 200
    st = pub.get("/api/auth/status").json()
    assert st == {
        "home_network": False,
        "auth_required": True,
        "authenticated": False,
        "password_configured": False,
        "password_source": "none",
        "auth_mode": "home_bypass",
    }
    res = pub.get("/api/locations")
    assert res.status_code == 403
    assert "home password" in res.json()["detail"].lower()
    assert pub.get("/api/search?q=bed").status_code == 403
    assert pub.get("/api/backup").status_code == 403


def test_direct_internet_caller_cannot_spoof_forwarded_headers(db_engine, monkeypatch):
    monkeypatch.setattr(settings, "auth_password", "mango-tree")
    pub = make_client("203.0.113.10")
    spoof_headers = {
        "X-Forwarded-For": "192.168.1.5",
        "CF-Connecting-IP": "127.0.0.1",
        "X-Real-IP": "10.0.0.2",
    }
    st = pub.get("/api/auth/status", headers=spoof_headers).json()
    assert st["home_network"] is False
    assert st["auth_required"] is True
    assert pub.get("/api/locations", headers=spoof_headers).status_code == 401


@pytest.mark.parametrize(
    "proxy_ip,headers",
    [
        ("127.0.0.1", {"CF-Connecting-IP": "49.36.120.5"}),
        ("127.0.0.1", {"X-Forwarded-For": "49.36.120.5"}),
        ("127.0.0.1", {"X-Forwarded-For": "192.168.1.5, 49.36.120.5"}),
        ("192.168.1.1", {"X-Real-IP": "49.36.120.5"}),
        ("172.18.0.2", {"Forwarded": "for=49.36.120.5;proto=https"}),
        ("127.0.0.1", {"Tailscale-Funnel-Request": "?1"}),
    ],
)
def test_local_tunnels_and_reverse_proxies_require_auth_for_public_visitors(
    db_engine, monkeypatch, proxy_ip, headers
):
    monkeypatch.setattr(settings, "auth_password", "mango-tree")
    tunnel = make_client(proxy_ip)
    st = tunnel.get("/api/auth/status", headers=headers).json()
    assert st["home_network"] is False
    assert st["auth_required"] is True
    assert tunnel.get("/api/locations", headers=headers).status_code == 401


# ---------- cloud / Docker provider mode (`auth_mode="always"`) ----------


def test_cloud_always_mode_never_trusts_internal_vpc_or_docker_ips(db_engine, monkeypatch):
    monkeypatch.setattr(settings, "auth_mode", "always")
    monkeypatch.setattr(settings, "auth_password", "cloud-pass")
    for internal_ip in ("10.0.1.15", "172.18.0.4", "192.168.0.10", "127.0.0.1"):
        c = make_client(internal_ip)
        assert c.get("/api/health").status_code == 200  # Docker / cloud healthcheck still works
        st = c.get("/api/auth/status").json()
        assert st["auth_required"] is True and st["home_network"] is False
        assert c.get("/api/locations").status_code == 401


def test_cloud_mode_allows_explicit_home_public_ip_behind_trusted_load_balancer(db_engine, monkeypatch):
    monkeypatch.setattr(settings, "auth_mode", "always")
    monkeypatch.setattr(settings, "auth_password", "cloud-pass")
    monkeypatch.setattr(settings, "trusted_proxies", "10.0.0.0/8,172.16.0.0/12")
    monkeypatch.setattr(settings, "home_ips", "203.0.113.50/32")

    lb = make_client("10.0.2.9")
    # Real request from the owner's static home IP -> passwordless!
    assert lb.get("/api/locations", headers={"X-Forwarded-For": "203.0.113.50"}).status_code == 200

    # Attacker spoofs X-Forwarded-For: 203.0.113.50, cloud LB appends attacker's real IP 198.51.100.77 -> blocked!
    spoofed = {"X-Forwarded-For": "203.0.113.50, 198.51.100.77"}
    assert lb.get("/api/locations", headers=spoofed).status_code == 401


# ---------- login, cookies, bearer tokens, media URLs, QR links & logout ----------


def test_login_cookie_bearer_and_query_token_unlock_api_photos_qr_and_backup(db_engine, monkeypatch):
    monkeypatch.setattr(settings, "auth_password", "banyan-42")
    home = make_client("192.168.1.20")
    room = home.post("/api/locations", json={"name": "Kitchen"}).json()
    home.post(
        f"/api/locations/{room['id']}/photo",
        files={"file": ("room.jpg", tiny_jpeg(), "image/jpeg")},
    )
    item = home.post(
        "/api/items", json={"name": "Kettle", "location_id": room["id"]}
    ).json()
    photo = home.post(
        f"/api/items/{item['id']}/photos",
        files={"file": ("kettle.jpg", tiny_jpeg(), "image/jpeg")},
    ).json()["photos"][0]

    # Public visitor before login -> every data, photo, QR, and backup route returns 401
    pub = make_client("49.36.99.10")
    for path in (
        "/api/locations",
        "/api/floors",
        "/api/items",
        "/api/search?q=kettle",
        f"/api/locations/{room['id']}/photo",
        f"/api/locations/{room['id']}/thumb",
        f"/api/locations/{room['id']}/qr.png",
        photo["url"],
        photo["thumb_url"],
        "/api/backup",
    ):
        assert pub.get(path).status_code == 401, path

    # Wrong password -> 401
    assert pub.post("/api/auth/login", json={"password": "wrong"}).status_code == 401

    # Correct password behind HTTPS reverse proxy -> sets Secure + HttpOnly cookie and returns token
    login_res = pub.post(
        "/api/auth/login",
        json={"password": "banyan-42", "remember": True},
        headers={"X-Forwarded-Proto": "https"},
    )
    assert login_res.status_code == 200
    set_cookie = login_res.headers["set-cookie"]
    assert f"{COOKIE_NAME}=" in set_cookie
    assert "HttpOnly" in set_cookie and "Secure" in set_cookie
    token = login_res.json()["token"]

    # 1. Cookie session works on a plain HTTP test client
    pub_http = make_client("49.36.99.10")
    pub_http.post("/api/auth/login", json={"password": "banyan-42"})
    assert pub_http.get("/api/auth/status").json()["authenticated"] is True
    assert pub_http.get("/api/locations").status_code == 200
    assert pub_http.get(photo["thumb_url"]).status_code == 200
    assert pub_http.get(f"/api/locations/{room['id']}/qr.png").status_code == 200
    assert pub_http.get("/api/backup").status_code == 200

    # Logout clears the cookie
    assert pub_http.post("/api/auth/logout").status_code == 204
    assert pub_http.get("/api/locations").status_code == 401

    # 2. Fresh client without cookies works via Authorization: Bearer and ?auth= media URLs
    stateless = make_client("49.36.99.11")
    assert stateless.get("/api/items", headers={"Authorization": f"Bearer {token}"}).status_code == 200
    assert stateless.get(f"{photo['thumb_url']}?auth={token}").status_code == 200
    assert stateless.get(f"/api/locations/{room['id']}/qr.png?box_size=8&auth={token}").status_code == 200
    assert stateless.get(f"/api/backup?auth={token}").status_code == 200


# ---------- UI password management & session invalidation ----------


def test_setting_and_rotating_db_password_hashes_with_scrypt_and_invalidates_old_tokens(db_engine):
    home = make_client("192.168.1.30")
    pub = make_client("49.36.88.12")

    # Public unauthenticated user cannot set the initial password
    assert pub.put("/api/auth/password", json={"new_password": "first-password"}).status_code == 401

    # Owner on home Wi-Fi sets initial password without needing current_password
    res = home.put("/api/auth/password", json={"new_password": "first-password"})
    assert res.status_code == 200
    first_token = res.json()["token"]

    # Stored in SQLite hashed (never plaintext)
    with Session(db_engine) as s:
        row = s.get(AuthConfig, 1)
        assert row is not None
        assert row.password_hash and "first-password" not in row.password_hash

    # Public client uses first_token
    assert pub.get("/api/locations", headers={"Authorization": f"Bearer {first_token}"}).status_code == 200

    # Changing an existing DB password requires the current password
    assert home.put("/api/auth/password", json={"new_password": "second-password"}).status_code == 422
    assert (
        home.put(
            "/api/auth/password",
            json={"current_password": "wrong", "new_password": "second-password"},
        ).status_code
        == 401
    )

    # Rotating the password invalidates first_token immediately and issues a fresh token
    rot = home.put(
        "/api/auth/password",
        json={"current_password": "first-password", "new_password": "second-password"},
    )
    assert rot.status_code == 200
    second_token = rot.json()["token"]
    assert pub.get("/api/locations", headers={"Authorization": f"Bearer {first_token}"}).status_code == 401
    assert pub.get("/api/locations", headers={"Authorization": f"Bearer {second_token}"}).status_code == 200


def test_env_password_cannot_be_overwritten_via_api(db_engine, monkeypatch):
    monkeypatch.setattr(settings, "auth_password", "from-env")
    home = make_client("192.168.1.30")
    assert home.get("/api/auth/status").json()["password_source"] == "env"
    res = home.put("/api/auth/password", json={"new_password": "new-one"})
    assert res.status_code == 409
    assert "FMI_AUTH_PASSWORD" in res.json()["detail"]


# ---------- QR redirects & single-port cloud serving ----------


def test_qr_link_redirects_signed_out_public_phone_to_login_without_leaking_places(db_engine, monkeypatch):
    monkeypatch.setattr(settings, "auth_password", " sesame ")
    home = make_client("192.168.1.20")
    bed = home.post("/api/locations", json={"name": "Bedroom"}).json()

    pub = make_client("49.36.77.1")
    # Both existing and non-existing codes redirect identically to login.html?scan=... before login
    hop_real = pub.get(f"/l/{bed['code']}", follow_redirects=False)
    hop_fake = pub.get("/l/NOPE-9", follow_redirects=False)
    assert hop_real.status_code == 302
    assert hop_real.headers["location"] == f"http://192.168.1.20:8080/login.html?scan={bed['code']}"
    assert hop_fake.status_code == 302
    assert hop_fake.headers["location"] == "http://192.168.1.20:8080/login.html?scan=NOPE-9"

    # Once signed in, /l/BED redirects straight to the room page
    pub.post("/api/auth/login", json={"password": "sesame"})
    hop_authed = pub.get(f"/l/{bed['code']}", follow_redirects=False)
    assert hop_authed.status_code == 302
    assert hop_authed.headers["location"] == f"http://192.168.1.20:8080/location.html?id={bed['id']}"


def test_single_port_cloud_app_serves_frontend_and_relative_qr_redirects(db_engine, monkeypatch):
    monkeypatch.setattr(settings, "auth_mode", "always")
    monkeypatch.setattr(settings, "auth_password", "cloud-key")
    monkeypatch.setattr(settings, "public_frontend_url", "")

    cloud_app = create_app(serve_frontend=True)
    cloud_app.dependency_overrides[get_session] = app.dependency_overrides[get_session]
    c = make_client("10.0.1.9", target_app=cloud_app)

    # Static HTML pages load from the same single-port server, while API is protected
    assert c.get("/index.html").status_code == 200
    assert c.get("/login.html").status_code == 200
    assert c.get("/api/locations").status_code == 401

    # Unauthenticated QR scan uses relative redirect on the same cloud domain
    hop = c.get("/l/BED-1", follow_redirects=False)
    assert hop.status_code == 302 and hop.headers["location"] == "/login.html?scan=BED-1"

    # Sign in -> create room -> /l/BED uses relative redirect `/location.html?id=...`
    c.post("/api/auth/login", json={"password": "cloud-key"})
    room = c.post("/api/locations", json={"name": "Bedroom"}).json()
    hop2 = c.get(f"/l/{room['code']}", follow_redirects=False)
    assert hop2.status_code == 302 and hop2.headers["location"] == f"/location.html?id={room['id']}"


# ---------- per-visitor-IP rate limiting ----------


def test_rate_limit_blocks_brute_force_ip_without_blocking_other_visitors_behind_same_proxy(
    db_engine, monkeypatch
):
    monkeypatch.setattr(settings, "auth_mode", "always")
    monkeypatch.setattr(settings, "auth_password", "correct-horse")
    monkeypatch.setattr(settings, "trusted_proxies", "10.0.0.0/8")

    proxy = make_client("10.0.0.5")
    attacker_hdr = {"X-Forwarded-For": "198.51.100.66"}
    family_hdr = {"X-Forwarded-For": "203.0.113.88"}

    for _ in range(5):
        assert proxy.post("/api/auth/login", json={"password": "bad"}, headers=attacker_hdr).status_code == 401

    # 6th attempt from attacker IP is rate-limited (429), even with the right password
    blocked = proxy.post("/api/auth/login", json={"password": "correct-horse"}, headers=attacker_hdr)
    assert blocked.status_code == 429
    assert "wait" in blocked.json()["detail"].lower()

    # Family member coming through the SAME cloud load balancer IP can still sign in!
    ok = proxy.post("/api/auth/login", json={"password": "correct-horse"}, headers=family_hdr)
    assert ok.status_code == 200
