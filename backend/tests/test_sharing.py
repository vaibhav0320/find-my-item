"""Inviting people to a home: roles, limits, pending invitations, and who can see what."""

import pytest

from app.config import settings
from app.services import ratelimit

from conftest import PASSWORD
from test_photos import picture, upload


@pytest.fixture
def home(client):
    return client.get("/api/homes").json()[0]


def members(client, home_id):
    res = client.get(f"/api/homes/{home_id}/members")
    assert res.status_code == 200, res.text
    return res.json()


def invite(client, home_id, email, role="viewer"):
    return client.post(f"/api/homes/{home_id}/members", json={"email": email, "role": role})


def answer(person, action="accept"):
    """The invited person answers every open invitation. Returns the invitations that were open."""
    open_ones = person.get("/api/invitations").json()
    for inv in open_ones:
        if action == "accept":
            assert person.post(f"/api/invitations/{inv['id']}/accept").status_code == 200
        else:
            assert person.delete(f"/api/invitations/{inv['id']}").status_code == 204
    return open_ones


def join(owner, person, home_id, role="viewer", email="bob@example.com"):
    """Invite `person` and let them accept."""
    assert invite(owner, home_id, email, role).status_code == 201
    assert answer(person)


def test_the_creator_is_the_owner_and_only_member(client, home):
    assert home["role"] == "admin" and home["is_owner"] is True
    assert home["people"] == 1 and home["people_limit"] == 4
    assert [(m["email"], m["role"], m["is_owner"], m["is_me"]) for m in members(client, home["id"])] == [
        ("alice@example.com", "admin", True, True)
    ]


def test_an_invited_person_sees_nothing_until_they_accept(client, other_client, home, outbox):
    place = client.post("/api/locations", json={"name": "Bedroom", "home_id": home["id"]}).json()
    assert invite(client, home["id"], "Bob@Example.com", "viewer").status_code == 201

    # not a member yet: the home does not exist for them
    assert other_client.get(f"/api/locations/{place['id']}").status_code == 404
    assert home["id"] not in [h["id"] for h in other_client.get("/api/homes").json()]
    assert other_client.get(f"/api/homes/{home['id']}/members").status_code == 404
    assert other_client.get("/api/locations").json() == []
    waiting = other_client.get("/api/invitations").json()
    assert [(i["home_name"], i["invited_by_email"], i["role"]) for i in waiting] == [("My home", "alice@example.com", "viewer")]
    assert set(waiting[0]) == {"id", "home_name", "invited_by_email", "role"}  # nothing else leaks
    admin_view = [m for m in members(client, home["id"]) if m["email"] == "bob@example.com"][0]
    assert admin_view["status"] == "invited" and admin_view["pending"] is False

    assert other_client.post(f"/api/invitations/{waiting[0]['id']}/accept").status_code == 200
    assert other_client.get(f"/api/locations/{place['id']}").status_code == 200
    shared = [h for h in other_client.get("/api/homes").json() if h["id"] == home["id"]][0]
    assert shared["role"] == "viewer" and shared["is_owner"] is False
    assert shared["owner_email"] == "alice@example.com"
    assert other_client.get("/api/invitations").json() == []

    mail = [m for m in outbox() if m["purpose"] == "invite"]
    assert mail == [mail[0]] and mail[0]["to"] == "bob@example.com" and mail[0]["has_account"] is True
    assert "code" not in mail[0]


def test_declining_removes_the_invitation_and_frees_the_place(client, other_client, home):
    invite(client, home["id"], "bob@example.com", "editor")
    assert [h for h in client.get("/api/homes").json() if h["id"] == home["id"]][0]["people"] == 2
    assert answer(other_client, "decline")
    assert other_client.get("/api/invitations").json() == []
    assert home["id"] not in [h["id"] for h in other_client.get("/api/homes").json()]
    assert [m["email"] for m in members(client, home["id"])] == ["alice@example.com"]
    assert invite(client, home["id"], "bob@example.com", "viewer").status_code == 201  # may ask again


def test_nobody_else_can_answer_or_see_my_invitation(client, other_client, make_client, home):
    invite(client, home["id"], "bob@example.com", "editor")
    inv = other_client.get("/api/invitations").json()[0]
    eve = make_client("eve@example.com")
    assert eve.get("/api/invitations").json() == []
    assert eve.post(f"/api/invitations/{inv['id']}/accept").status_code == 404
    assert eve.delete(f"/api/invitations/{inv['id']}").status_code == 404
    assert client.post(f"/api/invitations/{inv['id']}/accept").status_code == 404  # not even the inviter
    assert other_client.post(f"/api/invitations/{inv['id']}/accept").status_code == 200
    assert other_client.post(f"/api/invitations/{inv['id']}/accept").status_code == 404  # only once


def test_an_admin_can_cancel_an_invitation(client, other_client, home):
    invite(client, home["id"], "bob@example.com", "editor")
    row = [m for m in members(client, home["id"]) if m["email"] == "bob@example.com"][0]
    assert client.delete(f"/api/homes/{home['id']}/members/{row['id']}").status_code == 204
    assert other_client.get("/api/invitations").json() == []


def test_invitation_for_a_new_address_waits_then_asks_after_signup(client, home, anon, outbox):
    assert invite(client, home["id"], "carol@example.com", "editor").status_code == 201
    row = [m for m in members(client, home["id"]) if m["email"] == "carol@example.com"][0]
    assert row["pending"] is True and row["role"] == "editor"

    anon.post("/api/auth/signup", json={"email": "carol@example.com", "password": PASSWORD})
    code = [m for m in outbox() if m["purpose"] == "signup"][-1]["code"]
    assert anon.post("/api/auth/verify", json={"email": "carol@example.com", "code": code}).status_code == 201
    assert [h["id"] for h in anon.get("/api/homes").json()] != [home["id"]]
    assert home["id"] not in [h["id"] for h in anon.get("/api/homes").json()]  # still has to accept
    assert [i["home_name"] for i in anon.get("/api/invitations").json()] == ["My home"]
    assert answer(anon)
    homes = {h["id"]: h for h in anon.get("/api/homes").json()}
    assert homes[home["id"]]["role"] == "editor"
    assert len(homes) == 2  # her own "My home" too
    row = [m for m in members(client, home["id"]) if m["email"] == "carol@example.com"][0]
    assert row["pending"] is False and row["status"] == "active"


def test_invitations_from_several_homes_all_wait_for_an_answer(make_client, anon, outbox):
    a, b = make_client("a@example.com"), make_client("b@example.com")
    ha, hb = a.get("/api/homes").json()[0], b.get("/api/homes").json()[0]
    invite(a, ha["id"], "dave@example.com", "viewer")
    invite(b, hb["id"], "dave@example.com", "editor")
    anon.post("/api/auth/signup", json={"email": "dave@example.com", "password": PASSWORD})
    code = [m for m in outbox() if m["purpose"] == "signup"][-1]["code"]
    anon.post("/api/auth/verify", json={"email": "dave@example.com", "code": code})
    assert len(anon.get("/api/invitations").json()) == 2
    assert {h["id"] for h in anon.get("/api/homes").json()}.isdisjoint({ha["id"], hb["id"]})
    answer(anon)
    roles = {h["id"]: h["role"] for h in anon.get("/api/homes").json()}
    assert roles[ha["id"]] == "viewer" and roles[hb["id"]] == "editor"


def test_viewer_can_look_but_not_change(client, other_client, home):
    place = client.post("/api/locations", json={"name": "Bedroom", "home_id": home["id"]}).json()
    item = client.post("/api/items", json={"name": "Torch", "location_id": place["id"]}).json()
    join(client, other_client, home["id"], "viewer")

    assert other_client.get(f"/api/items/{item['id']}").status_code == 200
    assert other_client.get("/api/search", params={"q": "Torch"}).status_code == 200
    assert other_client.post("/api/items", json={"name": "Nope", "location_id": place["id"]}).status_code == 403
    assert other_client.patch(f"/api/items/{item['id']}", json={"name": "Renamed"}).status_code == 403
    assert other_client.delete(f"/api/items/{item['id']}").status_code == 403
    assert other_client.post("/api/locations", json={"name": "Kitchen", "home_id": home["id"]}).status_code == 403
    assert client.get(f"/api/items/{item['id']}").json()["name"] == "Torch"


def test_editor_can_change_things_and_the_owner_is_charged(client, other_client, home, engine):
    from sqlmodel import Session, func, select

    from app.models import Photo

    join(client, other_client, home["id"], "editor")
    place = other_client.post("/api/locations", json={"name": "Garage", "home_id": home["id"]})
    assert place.status_code == 201
    item = other_client.post("/api/items", json={"name": "Drill", "location_id": place.json()["id"]}).json()
    assert upload(other_client, f"/api/items/{item['id']}/photos", picture()).status_code in (200, 201)
    assert client.get(f"/api/items/{item['id']}").json()["name"] == "Drill"
    with Session(engine) as s:
        owners = set(s.exec(select(Photo.owner_id)).all())
    assert owners == {1}  # Alice pays, whoever uploaded
    assert client.get("/api/auth/me").json()["storage_used_bytes"] > 0
    assert other_client.get("/api/auth/me").json()["storage_used_bytes"] == 0
    # an editor cannot manage people
    assert invite(other_client, home["id"], "x@example.com").status_code == 403
    assert other_client.get(f"/api/homes/{home['id']}/members").status_code == 200


def test_only_admins_invite_change_roles_and_remove(client, other_client, make_client, home):
    join(client, other_client, home["id"], "editor")
    bob_row = [m for m in members(client, home["id"]) if m["email"] == "bob@example.com"][0]
    assert other_client.patch(f"/api/homes/{home['id']}/members/{bob_row['id']}", json={"role": "admin"}).status_code == 403
    assert other_client.delete(f"/api/homes/{home['id']}/members/{bob_row['id']}").status_code == 403

    # an outsider sees nothing at all
    eve = make_client("eve@example.com")
    assert eve.get(f"/api/homes/{home['id']}/members").status_code == 404
    assert invite(eve, home["id"], "x@example.com").status_code == 404


def test_promoting_to_admin_lets_them_invite(client, other_client, home):
    join(client, other_client, home["id"], "editor")
    row = [m for m in members(client, home["id"]) if m["email"] == "bob@example.com"][0]
    res = client.patch(f"/api/homes/{home['id']}/members/{row['id']}", json={"role": "admin"})
    assert res.status_code == 200 and res.json()["role"] == "admin"
    assert invite(other_client, home["id"], "zed@example.com").status_code == 201


def test_the_owner_cannot_be_demoted_or_removed(client, other_client, home):
    join(client, other_client, home["id"], "editor")
    bob = [m for m in members(client, home["id"]) if m["email"] == "bob@example.com"][0]
    client.patch(f"/api/homes/{home['id']}/members/{bob['id']}", json={"role": "admin"})
    owner = [m for m in members(client, home["id"]) if m["is_owner"]][0]
    assert other_client.patch(f"/api/homes/{home['id']}/members/{owner['id']}", json={"role": "viewer"}).status_code == 409
    assert other_client.delete(f"/api/homes/{home['id']}/members/{owner['id']}").status_code == 409
    assert client.delete(f"/api/homes/{home['id']}/members/me").status_code == 409  # owner cannot leave


def test_removed_people_lose_access(client, other_client, home):
    place = client.post("/api/locations", json={"name": "Bedroom", "home_id": home["id"]}).json()
    join(client, other_client, home["id"], "editor")
    assert other_client.get(f"/api/locations/{place['id']}").status_code == 200
    row = [m for m in members(client, home["id"]) if m["email"] == "bob@example.com"][0]
    assert client.delete(f"/api/homes/{home['id']}/members/{row['id']}").status_code == 204
    assert other_client.get(f"/api/locations/{place['id']}").status_code == 404
    assert home["id"] not in [h["id"] for h in other_client.get("/api/homes").json()]


def test_a_member_can_leave(client, other_client, home):
    join(client, other_client, home["id"], "viewer")
    assert other_client.delete(f"/api/homes/{home['id']}/members/me").status_code == 204
    assert other_client.get(f"/api/homes/{home['id']}/members").status_code == 404
    assert [m["email"] for m in members(client, home["id"])] == ["alice@example.com"]


def test_four_people_is_the_limit_and_pending_invites_count(client, home):
    assert settings.max_members_per_home == 4
    for email in ("a@example.com", "b@example.com", "c@example.com"):
        assert invite(client, home["id"], email).status_code == 201
    res = invite(client, home["id"], "d@example.com")
    assert res.status_code == 409 and "4 people" in res.json()["detail"]
    row = [m for m in members(client, home["id"]) if m["email"] == "a@example.com"][0]
    client.delete(f"/api/homes/{home['id']}/members/{row['id']}")
    assert invite(client, home["id"], "d@example.com").status_code == 201
    assert [h for h in client.get("/api/homes").json() if h["id"] == home["id"]][0]["people"] == 4


def test_duplicates_and_bad_addresses_are_refused(client, home):
    assert invite(client, home["id"], "bob@example.com").status_code == 201
    assert invite(client, home["id"], "BOB@example.com").status_code == 409
    assert invite(client, home["id"], "alice@example.com").status_code == 409  # yourself
    assert invite(client, home["id"], "not-an-email").status_code == 422
    assert client.post(f"/api/homes/{home['id']}/members", json={"email": "x@example.com", "role": "admin"}).status_code == 422


def test_invites_are_rate_limited(client, make_client, home, monkeypatch):
    ratelimit.configure_invite_limit(2)
    try:
        monkeypatch.setattr(settings, "max_members_per_home", 50)
        assert invite(client, home["id"], "a@example.com").status_code == 201
        assert invite(client, home["id"], "b@example.com").status_code == 201
        assert invite(client, home["id"], "c@example.com").status_code == 429
    finally:
        ratelimit.configure_invite_limit(settings.invites_per_hour)


def test_known_and_unknown_addresses_look_the_same_in_the_reply(client, other_client, home):
    known = invite(client, home["id"], "bob@example.com")
    unknown = invite(client, home["id"], "nobody@example.com")
    assert known.status_code == unknown.status_code == 201
    assert known.json() == unknown.json()


def test_same_label_code_in_two_homes_is_fine(client, other_client, home):
    mine = client.post("/api/locations", json={"name": "Bedroom", "home_id": home["id"]}).json()
    bob_home = other_client.get("/api/homes").json()[0]
    theirs = other_client.post("/api/locations", json={"name": "Bedroom", "home_id": bob_home["id"]}).json()
    assert mine["code"] == theirs["code"] == "BED"
    join(client, other_client, home["id"], "viewer")
    assert [p["id"] for p in other_client.get("/api/locations").json() if p["code"] == "BED"].count(mine["id"]) == 1


def test_deleting_an_account_leaves_shared_homes_untouched(client, other_client, home):
    join(client, other_client, home["id"], "editor")
    place = client.post("/api/locations", json={"name": "Bedroom", "home_id": home["id"]}).json()
    assert other_client.request("DELETE", "/api/auth/account", json={"password": PASSWORD}).status_code == 204
    assert client.get(f"/api/locations/{place['id']}").status_code == 200
    assert [m["email"] for m in members(client, home["id"])] == ["alice@example.com"]


def test_default_home_follows_my_choice_and_falls_back(client, other_client, home):
    mine = [h for h in other_client.get("/api/homes").json()][0]
    assert mine["is_default"] is True  # own home until chosen otherwise
    join(client, other_client, home["id"], "viewer")
    homes = {h["id"]: h for h in other_client.get("/api/homes").json()}
    assert homes[mine["id"]]["is_default"] and not homes[home["id"]]["is_default"]

    res = other_client.put("/api/homes/default", json={"home_id": home["id"]})
    assert res.status_code == 200
    assert {h["id"]: h["is_default"] for h in res.json()} == {mine["id"]: False, home["id"]: True}

    # leaving the chosen home quietly falls back to one's own
    assert other_client.delete(f"/api/homes/{home['id']}/members/me").status_code == 204
    again = other_client.get("/api/homes").json()
    assert [h["id"] for h in again if h["is_default"]] == [mine["id"]]


def test_default_home_must_be_one_of_mine(client, other_client, home):
    assert other_client.put("/api/homes/default", json={"home_id": home["id"]}).status_code == 404
    invite(client, home["id"], "bob@example.com", "viewer")  # invited is not a member yet
    assert other_client.put("/api/homes/default", json={"home_id": home["id"]}).status_code == 404
    assert other_client.put("/api/homes/default", json={"home_id": 9999}).status_code == 404


def test_new_things_go_to_the_default_home_when_none_is_named(client, other_client, home):
    join(client, other_client, home["id"], "editor")
    other_client.put("/api/homes/default", json={"home_id": home["id"]})
    room = other_client.post("/api/locations", json={"name": "Garage"}).json()
    assert room["home_id"] == home["id"]
