"""Administrators: an overview of accounts and a few controls. Never anyone's places, items or photos."""

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlmodel import Session, select

from app.migrations import ensure_user_columns
from app.models import User
from conftest import PASSWORD, create_user
from test_photos import picture, upload


def set_flags(engine, email, **flags):
    with Session(engine) as session:
        user = session.exec(select(User).where(User.email == email)).one()
        for key, value in flags.items():
            setattr(user, key, value)
        session.add(user)
        session.commit()


@pytest.fixture
def admin(make_client, engine):
    client = make_client("root@example.com")
    set_flags(engine, "root@example.com", is_superadmin=True)
    return client


def user_id(client, email):
    return next(u["id"] for u in client.get("/api/admin/users").json() if u["email"] == email)


ADMIN_ROUTES = [
    ("get", "/api/admin/overview"),
    ("get", "/api/admin/users"),
    ("patch", "/api/admin/users/1"),
    ("post", "/api/admin/users/1/signout"),
]


@pytest.mark.parametrize("method,path", ADMIN_ROUTES)
def test_signed_out_visitors_get_401(anon, method, path):
    assert getattr(anon, method)(path).status_code == 401


@pytest.mark.parametrize("method,path", ADMIN_ROUTES)
def test_normal_accounts_get_403(client, method, path):
    kwargs = {"json": {"is_superadmin": True}} if method == "patch" else {}
    res = getattr(client, method)(path, **kwargs)
    assert res.status_code == 403
    assert "administrators" in res.json()["detail"]


def test_status_and_me_say_whether_i_am_an_admin(admin, client):
    assert admin.get("/api/auth/status").json()["is_superadmin"] is True
    assert admin.get("/api/auth/me").json()["is_superadmin"] is True
    assert client.get("/api/auth/status").json()["is_superadmin"] is False
    assert client.get("/api/auth/me").json()["is_superadmin"] is False


def test_admin_sees_every_account_with_usage_but_no_content(admin, client):
    room = client.post("/api/locations", json={"name": "SecretRoom"}).json()
    item = client.post("/api/items", json={"name": "Diary", "location_id": room["id"]}).json()
    upload(client, f"/api/items/{item['id']}/photos", picture())
    rows = {u["email"]: u for u in admin.get("/api/admin/users").json()}
    assert set(rows) == {"root@example.com", "alice@example.com"}
    alice = rows["alice@example.com"]
    assert alice["items"] == 1 and alice["places"] == 1 and alice["homes"] == 1
    assert alice["storage_used_bytes"] > 0 and alice["storage_limit_bytes"] > alice["storage_used_bytes"]
    assert alice["is_superadmin"] is False and alice["disabled"] is False
    body = admin.get("/api/admin/users").text + admin.get("/api/admin/overview").text
    assert "SecretRoom" not in body and "Diary" not in body
    assert "password" not in body.lower()


def test_overview_has_server_totals(admin, client):
    data = admin.get("/api/admin/overview").json()
    assert data["users"] == 2 and data["admins"] == 1 and data["disabled"] == 0
    assert data["free_disk_bytes"] > 0 and data["default_quota_mb"] > 0


def test_an_admin_still_cannot_read_other_peoples_content(admin, client):
    room = client.post("/api/locations", json={"name": "Private"}).json()
    item = client.post("/api/items", json={"name": "Diary", "location_id": room["id"]}).json()
    photo = upload(client, f"/api/items/{item['id']}/photos", picture()).json()["photos"][0]
    assert admin.get(f"/api/locations/{room['id']}").status_code == 404
    assert admin.get(f"/api/items/{item['id']}").status_code == 404
    assert admin.get(f"/api/locations/{room['id']}/items").status_code == 404
    assert admin.get(f"/api/photos/{photo['id']}").status_code in (404, 405)
    assert admin.get("/api/items").json() == []
    assert admin.get("/api/search", params={"q": "diary"}).json()["items"] == []


def test_only_an_admin_can_grant_or_remove_admin(admin, client, other_client):
    bob = user_id(admin, "bob@example.com")
    # A normal account (even for itself) is refused.
    alice = user_id(admin, "alice@example.com")
    assert client.patch(f"/api/admin/users/{alice}", json={"is_superadmin": True}).status_code == 403
    # An admin can.
    res = admin.patch(f"/api/admin/users/{bob}", json={"is_superadmin": True})
    assert res.status_code == 200 and res.json()["is_superadmin"] is True
    # ...and the new admin can use admin routes, and remove the grant again.
    assert other_client.get("/api/admin/users").status_code == 200
    assert other_client.patch(f"/api/admin/users/{alice}", json={"is_superadmin": True}).json()["is_superadmin"] is True
    assert admin.patch(f"/api/admin/users/{bob}", json={"is_superadmin": False}).json()["is_superadmin"] is False
    assert other_client.get("/api/admin/users").status_code == 403  # removal acts at once


def test_there_is_always_one_active_admin(admin, client):
    me = user_id(admin, "root@example.com")
    assert admin.patch(f"/api/admin/users/{me}", json={"is_superadmin": False}).status_code == 400
    assert admin.patch(f"/api/admin/users/{me}", json={"disabled": True}).status_code == 400
    # With a second admin, stepping down is fine.
    alice = user_id(admin, "alice@example.com")
    admin.patch(f"/api/admin/users/{alice}", json={"is_superadmin": True})
    assert admin.patch(f"/api/admin/users/{me}", json={"is_superadmin": False}).status_code == 200
    # ...but now Alice is the last one.
    last = client.patch(f"/api/admin/users/{alice}", json={"is_superadmin": False})
    assert last.status_code == 400 and "at least one" in last.json()["detail"]


def test_an_admin_cannot_disable_themselves_even_with_other_admins(admin, client):
    alice = user_id(admin, "alice@example.com")
    admin.patch(f"/api/admin/users/{alice}", json={"is_superadmin": True})
    me = user_id(admin, "root@example.com")
    res = admin.patch(f"/api/admin/users/{me}", json={"disabled": True})
    assert res.status_code == 400 and "own account" in res.json()["detail"]


def test_a_disabled_account_cannot_sign_in_and_its_session_stops(admin, client, anon, engine):
    alice = user_id(admin, "alice@example.com")
    assert client.get("/api/items").status_code == 200
    assert admin.patch(f"/api/admin/users/{alice}", json={"disabled": True}).json()["disabled"] is True
    assert client.get("/api/items").status_code == 401  # existing session is dead
    login = anon.post("/api/auth/login", json={"email": "alice@example.com", "password": PASSWORD})
    assert login.status_code == 401  # same plain message as a wrong password
    wrong = anon.post("/api/auth/login", json={"email": "alice@example.com", "password": "nope-nope-1"})
    assert login.json() == wrong.json()
    # Enabling brings her back (a fresh sign-in is needed, the old token was revoked).
    admin.patch(f"/api/admin/users/{alice}", json={"disabled": False})
    assert client.get("/api/items").status_code == 401
    ok = anon.post("/api/auth/login", json={"email": "alice@example.com", "password": PASSWORD})
    assert ok.status_code == 200


def test_a_disabled_account_gets_no_reset_code(admin, client, anon, outbox):
    alice = user_id(admin, "alice@example.com")
    admin.patch(f"/api/admin/users/{alice}", json={"disabled": True})
    res = anon.post("/api/auth/forgot", json={"email": "alice@example.com"})
    unknown = anon.post("/api/auth/forgot", json={"email": "nobody@example.com"})
    assert (res.status_code, res.json()) == (unknown.status_code, unknown.json())  # reveals nothing
    assert outbox() == []


def test_changing_the_quota_takes_effect_for_the_next_upload(admin, client):
    room = client.post("/api/locations", json={"name": "Hall"}).json()
    item = client.post("/api/items", json={"name": "Lamp", "location_id": room["id"]}).json()
    alice = user_id(admin, "alice@example.com")
    res = admin.patch(f"/api/admin/users/{alice}", json={"quota_mb": 0})
    assert res.json()["quota_mb"] == 0 and res.json()["storage_limit_bytes"] == 0
    assert upload(client, f"/api/items/{item['id']}/photos", picture()).status_code in (413, 507, 400, 403)
    back = admin.patch(f"/api/admin/users/{alice}", json={"use_default_quota": True}).json()
    assert back["quota_mb"] is None and back["storage_limit_bytes"] > 0
    assert upload(client, f"/api/items/{item['id']}/photos", picture()).status_code == 201


def test_signing_an_account_out_everywhere(admin, client):
    alice = user_id(admin, "alice@example.com")
    assert admin.post(f"/api/admin/users/{alice}/signout").status_code == 204
    assert client.get("/api/items").status_code == 401
    assert admin.get("/api/admin/users").status_code == 200  # the admin's own session is untouched


def test_unknown_account_and_bad_values(admin):
    assert admin.patch("/api/admin/users/9999", json={"disabled": True}).status_code == 404
    assert admin.post("/api/admin/users/9999/signout").status_code == 404
    me = user_id(admin, "root@example.com")
    assert admin.patch(f"/api/admin/users/{me}", json={"quota_mb": -5}).status_code == 422


def test_old_user_tables_get_the_new_columns():
    eng = create_engine("sqlite://")
    with eng.begin() as conn:
        conn.execute(text('CREATE TABLE "user" (id INTEGER PRIMARY KEY, email TEXT, password_hash TEXT)'))
        conn.execute(text("INSERT INTO \"user\" (email, password_hash) VALUES ('a@b.c', 'x')"))
    ensure_user_columns(eng)
    ensure_user_columns(eng)  # running it twice is harmless
    cols = {c["name"] for c in inspect(eng).get_columns("user")}
    assert {"is_superadmin", "disabled"} <= cols
    with eng.connect() as conn:
        assert conn.execute(text('SELECT is_superadmin, disabled FROM "user"')).one() == (0, 0)
