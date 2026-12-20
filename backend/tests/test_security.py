"""Security headers, CORS, cross-site request checks, body limits, text cleaning, legacy-database archive."""

import sqlite3

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.database import archive_legacy_sqlite
from app.main import create_app
from app.schemas import strip_unsafe


# ---------- headers ----------


def test_api_responses_carry_security_headers(client):
    res = client.get("/api/homes")
    h = res.headers
    assert h["x-content-type-options"] == "nosniff"
    assert h["x-frame-options"] == "DENY"
    assert h["referrer-policy"] == "no-referrer"
    assert "camera=(self)" in h["permissions-policy"] and "microphone=()" in h["permissions-policy"]
    assert h["cache-control"] == "no-store"
    assert "frame-ancestors 'none'" in h["content-security-policy"]
    assert "strict-transport-security" not in h  # plain http


def test_hsts_only_over_https(client, monkeypatch):
    assert "strict-transport-security" not in client.get("/api/health").headers
    assert "max-age=" in client.get("/api/health", headers={"X-Forwarded-Proto": "https"}).headers["strict-transport-security"]
    monkeypatch.setattr(settings, "https", True)
    assert "strict-transport-security" in client.get("/api/health").headers


def test_photos_are_private_cached_and_never_sniffed(client):
    from test_photos import picture, upload

    room = client.post("/api/locations", json={"name": "Bedroom"}).json()
    body = upload(client, f"/api/locations/{room['id']}/photo", picture()).json()
    res = client.get(body["photo_url"])
    assert res.headers["cache-control"].startswith("private")
    assert "public" not in res.headers["cache-control"]
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["content-type"] == "image/jpeg"
    assert client.get(f"/api/locations/{room['id']}/qr.png").headers["cache-control"].startswith("private")


def test_the_page_policy_is_strict():
    from app.security import csp_for_page

    csp = csp_for_page("http://192.168.1.5:8000")
    assert "script-src 'self'" in csp and "unsafe-inline" not in csp and "unsafe-eval" not in csp
    assert "object-src 'none'" in csp and "frame-ancestors 'none'" in csp and "base-uri 'none'" in csp
    assert "connect-src 'self' http://192.168.1.5:8000" in csp


def test_interactive_docs_are_off_by_default(client):
    assert client.get("/docs").status_code == 404
    assert client.get("/openapi.json").status_code == 404


def test_static_pages_get_the_same_headers(monkeypatch, engine):
    monkeypatch.setattr(settings, "serve_frontend", True)
    app = create_app(serve_frontend=True)
    res = TestClient(app).get("/login.html")
    assert res.status_code == 200
    assert "script-src 'self'" in res.headers["content-security-policy"]
    assert res.headers["x-frame-options"] == "DENY"


# ---------- cross-site requests ----------


def test_cross_site_writes_are_refused_even_when_signed_in(client):
    for origin in ("https://evil.example", "null", "http://192.168.1.5.evil.example", "ftp://x"):
        res = client.post("/api/locations", json={"name": "X"}, headers={"Origin": origin})
        assert res.status_code == 403, origin
    assert client.get("/api/locations").json() == []


def test_same_origin_and_local_pages_can_write(client):
    assert client.post("/api/locations", json={"name": "A"}, headers={"Origin": "http://testserver"}).status_code == 201
    for origin in ("http://localhost:8080", "http://192.168.1.20:8080", "http://127.0.0.1:8080", "http://mypc.local:8080"):
        res = client.post("/api/locations", json={"name": "B"}, headers={"Origin": origin})
        assert res.status_code == 201, origin


def test_fetch_metadata_blocks_cross_site_without_origin(client):
    res = client.post("/api/locations", json={"name": "X"}, headers={"Sec-Fetch-Site": "cross-site"})
    assert res.status_code == 403
    assert client.post("/api/locations", json={"name": "X"}, headers={"Sec-Fetch-Site": "same-origin"}).status_code == 201


def test_cors_never_allows_other_websites_with_cookies(client):
    res = client.get("/api/homes", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in res.headers
    ok = client.get("/api/homes", headers={"Origin": "http://localhost:8080"})
    assert ok.headers["access-control-allow-origin"] == "http://localhost:8080"
    assert ok.headers["access-control-allow-credentials"] == "true"
    pre = client.options(
        "/api/locations",
        headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"},
    )
    assert "access-control-allow-origin" not in pre.headers


def test_wildcard_cors_setting_is_ignored(monkeypatch, engine):
    monkeypatch.setattr(settings, "cors_origins", "*")
    res = TestClient(create_app()).get("/api/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in res.headers


def test_explicit_origins_replace_the_home_network_defaults(monkeypatch, engine):
    monkeypatch.setattr(settings, "cors_origins", "https://app.example.com")
    app = create_app()
    c = TestClient(app)
    assert c.get("/api/health", headers={"Origin": "https://app.example.com"}).headers["access-control-allow-origin"] == "https://app.example.com"
    assert "access-control-allow-origin" not in c.get("/api/health", headers={"Origin": "http://localhost:8080"}).headers


def test_single_port_mode_has_no_cors_at_all(monkeypatch, engine):
    monkeypatch.setattr(settings, "serve_frontend", True)
    res = TestClient(create_app(serve_frontend=False)).get("/api/health", headers={"Origin": "http://localhost:8080"})
    assert "access-control-allow-origin" not in res.headers


def test_allowed_hosts(monkeypatch, engine):
    monkeypatch.setattr(settings, "allowed_hosts", "app.example.com")
    c = TestClient(create_app())
    assert c.get("/api/health", headers={"Host": "app.example.com"}).status_code == 200
    assert c.get("/api/health", headers={"Host": "evil.example"}).status_code == 400


# ---------- request size ----------


def test_big_json_bodies_are_refused(client):
    res = client.post("/api/items", content=b'{"name":"' + b"a" * (settings.max_json_kb * 1024) + b'"}',
                      headers={"Content-Type": "application/json"})
    assert res.status_code == 413


def test_big_uploads_are_refused_before_reading(client):
    room = client.post("/api/locations", json={"name": "Bedroom"}).json()
    big = b"x" * (settings.max_upload_mb * 1024 * 1024 + 512 * 1024)
    res = client.post(f"/api/locations/{room['id']}/photo", files={"file": ("p.png", big, "image/png")})
    assert res.status_code == 413
    assert "too big" in res.json()["detail"].lower()
    assert str(settings.max_upload_mb) in res.json()["detail"]


def test_big_upload_413_includes_cors_for_two_server(client):
    """Early body-limit 413 must be readable from the frontend on another port."""
    room = client.post("/api/locations", json={"name": "Bedroom"}).json()
    big = b"x" * (settings.max_upload_mb * 1024 * 1024 + 512 * 1024)
    res = client.post(
        f"/api/locations/{room['id']}/photo",
        files={"file": ("p.png", big, "image/png")},
        headers={"Origin": "http://127.0.0.1:8080"},
    )
    assert res.status_code == 413
    assert res.headers.get("access-control-allow-origin") == "http://127.0.0.1:8080"


# ---------- text cleaning (stored XSS / spoofing hygiene) ----------


def test_control_and_direction_characters_are_removed():
    assert strip_unsafe("a\x00b\x07c") == "abc"
    assert strip_unsafe("evil\u202etxt.exe") == "eviltxt.exe"
    assert strip_unsafe("line1\nline2") == "line1line2"
    assert strip_unsafe("line1\r\nline2", multiline=True) == "line1\nline2"
    assert strip_unsafe("zero\u200bwidth") == "zerowidth"


def test_markup_is_stored_as_plain_text_and_text_is_cleaned(client):
    xss = '<img src=x onerror=alert(1)>'
    room = client.post("/api/locations", json={"name": f"{xss}\x00\u202e", "hint": "<script>x</script>\x07"}).json()
    assert room["name"] == xss  # kept as text; the pages only ever show it with textContent
    assert room["hint"] == "<script>x</script>"
    item = client.post(
        "/api/items",
        json={"name": "ok\x00", "tags": ["a,b", " \u202e ", "x" * 100, "\x01"], "location_id": room["id"], "description": "n\x00ote"},
    ).json()
    assert item["name"] == "ok" and item["description"] == "note"
    assert item["tags"] == ["a b", "x" * 40]
    assert client.post("/api/items", json={"name": "\x00\x01"}).status_code == 422


def test_too_many_tags_are_refused(client):
    assert client.post("/api/items", json={"name": "x", "tags": [f"t{n}" for n in range(31)]}).status_code == 422


# ---------- old (pre-accounts) databases ----------


def _make_old_db(path):
    con = sqlite3.connect(path)
    con.execute("CREATE TABLE location (id INTEGER PRIMARY KEY, name TEXT)")
    con.execute("INSERT INTO location VALUES (1, 'Old room')")
    con.commit()
    con.close()


def test_old_database_is_archived_not_deleted(tmp_path):
    db = tmp_path / "app.db"
    media = tmp_path / "media"
    (media / "items").mkdir(parents=True)
    (media / "items" / "x.jpg").write_bytes(b"photo")
    _make_old_db(db)

    archived = archive_legacy_sqlite(db, media)
    assert archived is not None and archived.name.startswith("app.db.legacy-")
    assert not db.exists()
    con = sqlite3.connect(archived)
    assert con.execute("SELECT name FROM location").fetchone() == ("Old room",)
    con.close()
    assert media.is_dir() and list(media.iterdir()) == []  # fresh, empty
    old_media = [p for p in tmp_path.iterdir() if p.name.startswith("media.legacy-")]
    assert len(old_media) == 1 and (old_media[0] / "items" / "x.jpg").read_bytes() == b"photo"


def test_new_or_missing_databases_are_left_alone(tmp_path):
    db = tmp_path / "app.db"
    assert archive_legacy_sqlite(db, tmp_path / "media") is None
    con = sqlite3.connect(db)
    con.execute("CREATE TABLE location (id INTEGER PRIMARY KEY)")
    con.execute('CREATE TABLE "user" (id INTEGER PRIMARY KEY)')
    con.commit()
    con.close()
    assert archive_legacy_sqlite(db, tmp_path / "media") is None
    assert db.exists()


def test_init_db_creates_the_new_schema_after_archiving(tmp_path, monkeypatch):
    from sqlalchemy import inspect
    from sqlmodel import create_engine

    from app import database

    db = tmp_path / "app.db"
    _make_old_db(db)
    eng = create_engine(f"sqlite:///{db}")
    monkeypatch.setattr(database, "engine", eng)
    monkeypatch.setattr(settings, "media_dir", tmp_path / "media")
    database.init_db()
    tables = set(inspect(eng).get_table_names())
    assert {"user", "location", "emailcode", "serversecret", "home", "item", "photo"} <= tables
    cols = {c["name"] for c in inspect(eng).get_columns("location")}
    assert "owner_id" in cols
    assert any(p.name.startswith("app.db.legacy-") for p in tmp_path.iterdir())


def test_landing_page_is_public_and_gets_the_strict_headers(monkeypatch, engine):
    monkeypatch.setattr(settings, "serve_frontend", True)
    app = create_app(serve_frontend=True)
    res = TestClient(app).get("/welcome.html")
    assert res.status_code == 200
    assert "script-src 'self'" in res.headers["content-security-policy"]
    assert "<script>" not in res.text and "style=" not in res.text
    assert TestClient(app).get("/css/welcome.css").status_code == 200
