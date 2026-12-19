"""Sign-up with an emailed code, sign-in, password reset, account deletion."""

from datetime import timedelta

import pytest
from sqlmodel import Session, select

from app.config import settings
from app.models import EmailCode, User
from app.services import auth as auth_service
from app.services import ratelimit

from conftest import PASSWORD

EMAIL = "newuser@example.com"


def code_from(outbox, purpose="signup", to=EMAIL):
    sent = [m for m in outbox() if m["purpose"] == purpose and m["to"] == to]
    assert sent, "no email was sent"
    return sent[-1]["code"]


def signup(anon, email=EMAIL, password=PASSWORD):
    return anon.post("/api/auth/signup", json={"email": email, "password": password})


def verify(anon, code, email=EMAIL):
    return anon.post("/api/auth/verify", json={"email": email, "code": code})


def login(anon, email=EMAIL, password=PASSWORD, **extra):
    return anon.post("/api/auth/login", json={"email": email, "password": password, **extra})


def test_signup_creates_nothing_until_the_code_is_typed(anon, engine, outbox):
    res = signup(anon)
    assert res.status_code == 202
    with Session(engine) as s:
        assert s.exec(select(User)).all() == []
        assert len(s.exec(select(EmailCode)).all()) == 1
    assert login(anon).status_code == 401  # cannot sign in before verifying
    assert len(code_from(outbox)) == 6


def test_full_signup_flow_signs_in_and_makes_a_first_home(anon, outbox):
    signup(anon)
    res = verify(anon, code_from(outbox))
    assert res.status_code == 201
    body = res.json()
    assert body["email"] == EMAIL and body["token"]
    assert "fmi_session" in res.headers["set-cookie"] and "HttpOnly" in res.headers["set-cookie"]
    # the cookie alone now opens the app
    homes = anon.get("/api/homes")
    assert homes.status_code == 200
    assert [h["name"] for h in homes.json()] == ["My home"]
    assert anon.get("/api/auth/status").json() == {
        "authenticated": True, "email": EMAIL, "signups_open": True, "is_superadmin": False,
    }


def test_signup_answer_is_identical_for_new_and_existing_emails(anon, make_client, outbox):
    make_client("taken@example.com")
    fresh = signup(anon, "fresh@example.com")
    taken = signup(anon, "taken@example.com")
    assert fresh.status_code == taken.status_code == 202
    assert fresh.json() == taken.json()
    recipients = [m["to"] for m in outbox()]
    assert "fresh@example.com" in recipients and "taken@example.com" not in recipients


def test_email_is_lowercased_and_trimmed(anon, outbox):
    signup(anon, "  MiXed@Example.COM ")
    code = code_from(outbox, to="mixed@example.com")
    assert verify(anon, code, "mixed@example.com").status_code == 201
    assert login(anon, "MIXED@example.com").status_code == 200


@pytest.mark.parametrize("email", ["nope", "a@b", "a b@example.com", "@example.com", "x@@example.com", "a@example"])
def test_bad_emails_are_refused(anon, email):
    assert signup(anon, email).status_code == 422


@pytest.mark.parametrize("password", ["short1", "password", "12345678", "aaaaaaaaaa", "newuser@example.com", "newuser"])
def test_weak_passwords_are_refused(anon, password):
    res = signup(anon, password=password)
    assert res.status_code == 422
    assert isinstance(res.json()["detail"], (str, list))


def test_wrong_code_is_refused_and_five_wrong_tries_kill_the_code(anon, outbox):
    signup(anon)
    right = code_from(outbox)
    wrong = "000000" if right != "000000" else "111111"
    for _ in range(5):
        assert verify(anon, wrong).status_code == 400
    assert verify(anon, right).status_code == 400  # burnt: ask for a new one


def test_expired_code_is_refused(anon, engine, outbox):
    signup(anon)
    code = code_from(outbox)
    with Session(engine) as s:
        row = s.exec(select(EmailCode)).one()
        row.expires_at = auth_service.now_utc() - timedelta(minutes=1)
        s.add(row)
        s.commit()
    assert verify(anon, code).status_code == 400


def test_code_cannot_be_used_twice(anon, outbox):
    signup(anon)
    code = code_from(outbox)
    assert verify(anon, code).status_code == 201
    assert verify(anon, code).status_code == 400


def test_code_for_another_email_does_not_work(anon, outbox):
    signup(anon, "one@example.com")
    signup(anon, "two@example.com")
    code_one = code_from(outbox, to="one@example.com")
    assert verify(anon, code_one, "two@example.com").status_code == 400


def test_resend_waits_a_minute_then_sends_a_new_code(anon, engine, outbox):
    signup(anon)
    assert len(outbox()) == 1
    anon.post("/api/auth/resend", json={"email": EMAIL})
    assert len(outbox()) == 1  # too soon: still just the first mail
    with Session(engine) as s:
        row = s.exec(select(EmailCode)).one()
        row.last_sent_at = auth_service.now_utc() - timedelta(seconds=120)
        s.add(row)
        s.commit()
    assert anon.post("/api/auth/resend", json={"email": EMAIL}).status_code == 202
    assert len(outbox()) == 2
    assert verify(anon, code_from(outbox)).status_code == 201


def test_signups_per_ip_are_limited(anon):
    for n in range(settings.__class__.model_fields["signups_per_ip_per_hour"].default):
        assert signup(anon, f"person{n}@example.com").status_code == 202
    assert signup(anon, "onemore@example.com").status_code == 429


def test_account_limit_closes_signups(anon, make_client, monkeypatch):
    make_client("first@example.com")
    monkeypatch.setattr(settings, "max_users", 1)
    assert signup(anon).status_code == 403
    assert anon.get("/api/auth/status").json()["signups_open"] is False


# ---------- sign in ----------


def make_account(anon, outbox, email=EMAIL):
    signup(anon, email)
    verify(anon, code_from(outbox, to=email), email)
    anon.cookies.clear()
    anon.headers.pop("Authorization", None)


def test_login_logout_roundtrip(anon, outbox):
    make_account(anon, outbox)
    assert anon.get("/api/homes").status_code == 401
    res = login(anon)
    assert res.status_code == 200 and res.json()["email"] == EMAIL
    assert anon.get("/api/homes").status_code == 200
    assert anon.post("/api/auth/logout").status_code == 204
    anon.cookies.clear()
    assert anon.get("/api/homes").status_code == 401


def test_wrong_password_and_unknown_email_give_the_same_error(anon, outbox):
    make_account(anon, outbox)
    wrong = login(anon, password="not-the-password-1")
    unknown = login(anon, "ghost@example.com")
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()


def test_five_wrong_passwords_lock_that_email_for_a_while(anon, outbox):
    make_account(anon, outbox)
    for _ in range(5):
        assert login(anon, password="wrong-password-1").status_code == 401
    assert login(anon, password="wrong-password-1").status_code == 429
    assert login(anon).status_code == 429  # even the right password waits


def test_data_routes_need_a_session(anon):
    for path in ("/api/locations", "/api/items", "/api/homes", "/api/floors", "/api/settings",
                 "/api/search?q=a", "/api/backup", "/api/auth/me", "/api/photos/1", "/api/locations/1/qr.png"):
        assert anon.get(path).status_code == 401, path


def test_bad_tokens_are_refused(anon, client):
    token = client.headers["Authorization"].split()[1]
    for bad in (token[:-2] + "xx", "garbage", "a.b", token.split(".")[0], ""):
        assert anon.get("/api/homes", headers={"Authorization": f"Bearer {bad}"}).status_code == 401


def test_query_token_works_only_in_two_server_mode(anon, client, monkeypatch):
    token = client.headers["Authorization"].split()[1]
    assert anon.get("/api/homes", params={"auth": token}).status_code == 200
    monkeypatch.setattr(settings, "serve_frontend", True)
    assert anon.get("/api/homes", params={"auth": token}).status_code == 401
    assert anon.get("/api/homes", headers={"Authorization": f"Bearer {token}"}).status_code == 200


def test_session_cookie_is_secure_over_https(anon, outbox, monkeypatch):
    monkeypatch.setattr(settings, "https", True)
    signup(anon)
    res = verify(anon, code_from(outbox))
    assert "Secure" in res.headers["set-cookie"] and "SameSite=lax" in res.headers["set-cookie"]


# ---------- password change / reset ----------


def test_change_password_signs_out_other_devices(client, anon):
    old_token = client.headers["Authorization"].split()[1]
    res = client.post(
        "/api/auth/password", json={"current_password": PASSWORD, "new_password": "brand-new-pass-9"}
    )
    assert res.status_code == 200
    assert anon.get("/api/homes", headers={"Authorization": f"Bearer {old_token}"}).status_code == 401
    new_token = res.json()["token"]
    assert anon.get("/api/homes", headers={"Authorization": f"Bearer {new_token}"}).status_code == 200
    assert login(anon, "alice@example.com", "brand-new-pass-9").status_code == 200
    assert login(anon, "alice@example.com", PASSWORD).status_code == 401


def test_change_password_needs_the_current_one_and_a_good_new_one(client):
    assert client.post(
        "/api/auth/password", json={"current_password": "wrong-one-12", "new_password": "brand-new-pass-9"}
    ).status_code == 401
    assert client.post(
        "/api/auth/password", json={"current_password": PASSWORD, "new_password": "password"}
    ).status_code == 422


def test_forgot_password_flow(anon, outbox, make_client):
    make_client("alice@example.com")
    old = anon.post("/api/auth/login", json={"email": "alice@example.com", "password": PASSWORD}).json()["token"]
    res = anon.post("/api/auth/forgot", json={"email": "alice@example.com"})
    assert res.status_code == 202
    ghost = anon.post("/api/auth/forgot", json={"email": "ghost@example.com"})
    assert ghost.status_code == 202 and ghost.json() == res.json()  # no hint about who has an account
    assert [m["to"] for m in outbox()] == ["alice@example.com"]

    code = code_from(outbox, "reset", "alice@example.com")
    bad = anon.post("/api/auth/reset", json={"email": "alice@example.com", "code": code, "new_password": "short"})
    assert bad.status_code == 422  # a weak password does not use up the code
    ok = anon.post(
        "/api/auth/reset",
        json={"email": "alice@example.com", "code": code, "new_password": "a-new-strong-pass-1"},
    )
    assert ok.status_code == 200
    assert anon.get("/api/homes", headers={"Authorization": f"Bearer {old}"}).status_code == 401
    assert login(anon, "alice@example.com", "a-new-strong-pass-1").status_code == 200
    again = anon.post(
        "/api/auth/reset",
        json={"email": "alice@example.com", "code": code, "new_password": "another-pass-77"},
    )
    assert again.status_code == 400  # the code worked once


# ---------- usage + delete ----------


def test_me_reports_usage_and_limits(client):
    me = client.get("/api/auth/me").json()
    assert me["email"] == "alice@example.com"
    assert me["storage_used_bytes"] == 0
    assert me["storage_limit_bytes"] == settings.user_quota_mb * 1024 * 1024
    assert me["homes"] == 1 and me["items"] == 0 and me["places"] == 0


def test_delete_account_removes_everything(client, other_client, engine, media_dir):
    from test_photos import picture, upload

    room = client.post("/api/locations", json={"name": "Bedroom"}).json()
    item = client.post("/api/items", json={"name": "Torch", "location_id": room["id"]}).json()
    upload(client, f"/api/items/{item['id']}/photos", picture())
    other_client.post("/api/locations", json={"name": "Bedroom"})
    assert any(media_dir.rglob("*.jpg"))

    assert client.request("DELETE", "/api/auth/account", json={"password": "wrong-pass-123"}).status_code == 401
    assert client.request("DELETE", "/api/auth/account", json={"password": PASSWORD}).status_code == 204
    assert client.get("/api/homes").status_code == 401
    assert not any(media_dir.rglob("*.jpg"))
    with Session(engine) as s:
        assert [u.email for u in s.exec(select(User)).all()] == ["bob@example.com"]
    assert len(other_client.get("/api/locations").json()) == 1  # the other account is untouched
