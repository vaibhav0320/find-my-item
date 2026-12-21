"""Handing a home to someone else, and what happens to shared homes when an account is deleted."""

import pytest
from sqlmodel import Session, select

from app.config import settings
from app.models import Floor, Home, HomeMember, Item, Location, Photo, User

from conftest import PASSWORD
from test_photos import picture, upload
from test_sharing import answer, invite, join, members


@pytest.fixture
def home(client):
    return client.get("/api/homes").json()[0]


@pytest.fixture
def stocked(client, home):
    """Alice's home with a place, an item and a photo."""
    room = client.post("/api/locations", json={"name": "Bedroom", "home_id": home["id"]}).json()
    item = client.post("/api/items", json={"name": "Torch", "location_id": room["id"]}).json()
    assert upload(client, f"/api/items/{item['id']}/photos", picture()).status_code in (200, 201)
    return room, item


def row_of(c, home_id, email):
    return [m for m in members(c, home_id) if m["email"] == email][0]


def hand_over(c, home_id, to, password=PASSWORD, leave=False):
    member = row_of(c, home_id, to)["id"]
    return c.post(f"/api/homes/{home_id}/transfer", json={"member_id": member, "password": password, "leave": leave})


def test_everything_follows_the_home_to_the_new_owner(client, other_client, home, stocked, engine, outbox):
    room, item = stocked
    join(client, other_client, home["id"], "editor")
    used = client.get("/api/auth/me").json()["storage_used_bytes"]
    assert used > 0 and other_client.get("/api/auth/me").json()["storage_used_bytes"] == 0

    res = hand_over(client, home["id"], "bob@example.com")
    assert res.status_code == 200, res.text

    with Session(engine) as s:
        bob = s.exec(select(User).where(User.email == "bob@example.com")).one()
        assert s.get(Home, home["id"]).owner_id == bob.id
        for model in (Location, Floor, Item, Photo):
            owners = set(s.exec(select(model.owner_id).where(model.home_id == home["id"])).all())
            assert owners == {bob.id}, model.__name__
    # who pays moved with it
    assert other_client.get("/api/auth/me").json()["storage_used_bytes"] == used
    assert client.get("/api/auth/me").json()["storage_used_bytes"] == 0
    # roles: Bob is the owner and an administrator; Alice stays an administrator
    mine = [h for h in other_client.get("/api/homes").json() if h["id"] == home["id"]][0]
    assert mine["is_owner"] and mine["role"] == "admin"
    ppl = {m["email"]: m for m in members(other_client, home["id"])}
    assert ppl["bob@example.com"]["is_owner"] and ppl["bob@example.com"]["role"] == "admin"
    assert ppl["alice@example.com"]["role"] == "admin" and not ppl["alice@example.com"]["is_owner"]
    # Alice can still use the home, and her photo is still served
    assert client.get(f"/api/items/{item['id']}").status_code == 200
    assert client.post("/api/items", json={"name": "Spare", "location_id": room["id"]}).status_code == 201
    assert client.get(f"/api/photos/{[p for p in client.get(f'/api/items/{item['id']}').json()['photos']][0]['id']}").status_code == 200
    # the new owner is told
    assert [m for m in outbox() if m["purpose"] == "transfer"][-1]["to"] == "bob@example.com"
    # the old owner is no longer protected: she can leave, the new owner cannot be removed
    assert other_client.delete(f"/api/homes/{home['id']}/members/{ppl['bob@example.com']['id']}").status_code == 409
    assert client.delete(f"/api/homes/{home['id']}/members/me").status_code == 204


def test_hand_over_and_leave_in_one_step(client, other_client, home, stocked):
    join(client, other_client, home["id"], "viewer")
    assert hand_over(client, home["id"], "bob@example.com", leave=True).status_code == 200
    assert home["id"] not in [h["id"] for h in client.get("/api/homes").json()]
    assert client.get(f"/api/homes/{home['id']}/members").status_code == 404
    assert [m["email"] for m in members(other_client, home["id"])] == ["bob@example.com"]


def test_only_the_owner_with_the_right_password_can_hand_over(client, other_client, make_client, home):
    join(client, other_client, home["id"], "editor")
    bob = row_of(client, home["id"], "bob@example.com")
    assert hand_over(client, home["id"], "bob@example.com", password="wrong-password-1").status_code == 401
    # an administrator who is not the owner cannot
    client.patch(f"/api/homes/{home['id']}/members/{bob['id']}", json={"role": "admin"})
    alice = row_of(client, home["id"], "alice@example.com")
    res = other_client.post(f"/api/homes/{home['id']}/transfer", json={"member_id": alice["id"], "password": PASSWORD})
    assert res.status_code == 403
    # a stranger finds nothing
    eve = make_client("eve@example.com")
    assert eve.post(f"/api/homes/{home['id']}/transfer", json={"member_id": 1, "password": PASSWORD}).status_code == 404
    assert [h["is_owner"] for h in client.get("/api/homes").json() if h["id"] == home["id"]] == [True]


def test_wrong_passwords_are_rate_limited(client, other_client, home):
    join(client, other_client, home["id"], "editor")
    codes = [hand_over(client, home["id"], "bob@example.com", password="nope-nope-1").status_code for _ in range(6)]
    assert codes[:5] == [401] * 5 and codes[5] == 429


def test_only_joined_people_with_accounts_can_receive_a_home(client, other_client, home):
    invite(client, home["id"], "bob@example.com", "editor")  # not accepted yet
    invite(client, home["id"], "carol@example.com", "editor")  # no account
    assert hand_over(client, home["id"], "bob@example.com").status_code == 409
    assert hand_over(client, home["id"], "carol@example.com").status_code == 409
    me = row_of(client, home["id"], "alice@example.com")
    assert client.post(f"/api/homes/{home['id']}/transfer", json={"member_id": me["id"], "password": PASSWORD}).status_code == 409
    assert client.post(f"/api/homes/{home['id']}/transfer", json={"member_id": 9999, "password": PASSWORD}).status_code == 404


def test_refused_when_the_new_owner_could_not_afford_it(client, other_client, home, stocked, monkeypatch, engine):
    join(client, other_client, home["id"], "editor")

    monkeypatch.setattr(settings, "max_items_per_user", 0)
    res = hand_over(client, home["id"], "bob@example.com")
    assert res.status_code == 409 and "limit of 0 items" in res.json()["detail"]
    monkeypatch.setattr(settings, "max_items_per_user", 5000)

    monkeypatch.setattr(settings, "max_places_per_user", 0)
    assert "limit of 0 places" in hand_over(client, home["id"], "bob@example.com").json()["detail"]
    monkeypatch.setattr(settings, "max_places_per_user", 1000)

    monkeypatch.setattr(settings, "max_homes_per_user", 1)  # Bob already owns his own home
    assert "already own 1 homes" in hand_over(client, home["id"], "bob@example.com").json()["detail"]
    monkeypatch.setattr(settings, "max_homes_per_user", 5)

    with Session(engine) as s:  # Bob's storage allowance is 0 MB
        bob = s.exec(select(User).where(User.email == "bob@example.com")).one()
        bob.quota_mb = 0
        s.add(bob)
        s.commit()
    assert "storage limit of 0 MB" in hand_over(client, home["id"], "bob@example.com").json()["detail"]

    # nothing moved
    with Session(engine) as s:
        alice = s.exec(select(User).where(User.email == "alice@example.com")).one()
        assert s.get(Home, home["id"]).owner_id == alice.id
        assert set(s.exec(select(Item.owner_id).where(Item.home_id == home["id"])).all()) == {alice.id}


def test_the_new_owner_can_hand_it_on(client, other_client, home):
    join(client, other_client, home["id"], "editor")
    assert hand_over(client, home["id"], "bob@example.com").status_code == 200
    assert hand_over(client, home["id"], "bob@example.com").status_code == 403  # Alice is no longer the owner
    assert hand_over(other_client, home["id"], "alice@example.com").status_code == 200


def test_an_owner_cannot_delete_an_account_while_people_use_the_home(client, other_client, home, stocked):
    join(client, other_client, home["id"], "editor")
    res = client.request("DELETE", "/api/auth/account", json={"password": PASSWORD})
    assert res.status_code == 409 and "My home" in res.json()["detail"]
    assert client.get("/api/homes").status_code == 200  # still signed in, still there
    # a waiting invitation counts too
    other_client.delete(f"/api/homes/{home['id']}/members/me")
    invite(client, home["id"], "carol@example.com", "viewer")
    assert client.request("DELETE", "/api/auth/account", json={"password": PASSWORD}).status_code == 409


def test_deleting_for_everyone_removes_the_shared_home(client, other_client, home, stocked):
    join(client, other_client, home["id"], "editor")
    res = client.request("DELETE", "/api/auth/account", json={"password": PASSWORD, "delete_shared": True})
    assert res.status_code == 204
    assert home["id"] not in [h["id"] for h in other_client.get("/api/homes").json()]
    assert other_client.get("/api/homes").json()  # Bob still has his own


def test_after_handing_over_the_account_can_be_deleted_and_the_home_stays(client, other_client, home, stocked):
    room, item = stocked
    join(client, other_client, home["id"], "editor")
    hand_over(client, home["id"], "bob@example.com")
    assert client.request("DELETE", "/api/auth/account", json={"password": PASSWORD}).status_code == 204
    assert other_client.get(f"/api/items/{item['id']}").status_code == 200
    assert [m["email"] for m in members(other_client, home["id"])] == ["bob@example.com"]


def test_a_home_nobody_else_uses_is_deleted_without_asking(client, home):
    assert client.request("DELETE", "/api/auth/account", json={"password": PASSWORD}).status_code == 204


def test_signing_up_again_with_the_same_email_leaves_nothing_behind(client, other_client, home, engine):
    join(client, other_client, home["id"], "viewer")
    other_client.request("DELETE", "/api/auth/account", json={"password": PASSWORD})
    with Session(engine) as s:
        assert s.exec(select(HomeMember).where(HomeMember.email == "bob@example.com")).all() == []
