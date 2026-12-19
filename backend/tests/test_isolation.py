"""One account must never see, change, or learn about another account's data."""

import pytest

from test_photos import picture, upload


@pytest.fixture
def alice(client):
    """Alice (the `client` user) owns a full little home with photos."""
    home = client.get("/api/homes").json()[0]
    room = client.post("/api/locations", json={"name": "Bedroom", "home_id": home["id"]}).json()
    cabinet = client.post(
        "/api/locations", json={"name": "Wardrobe", "parent_id": room["id"], "position": "Loft"}
    ).json()
    item = client.post("/api/items", json={"name": "Passport", "location_id": cabinet["id"], "tags": ["docs"]}).json()
    adhoc = client.post("/api/items", json={"name": "Loose key", "home_id": home["id"]}).json()
    upload(client, f"/api/locations/{room['id']}/photo", picture())
    with_photo = upload(client, f"/api/items/{item['id']}/photos", picture()).json()
    floor = client.get("/api/floors", params={"home_id": home["id"]}).json()[0]
    return dict(
        home=home, room=room, cabinet=cabinet, item=item, adhoc=adhoc, floor=floor,
        photo=with_photo["photos"][0],
    )


def test_lists_only_show_my_own_things(alice, other_client):
    assert other_client.get("/api/locations").json() == []
    assert other_client.get("/api/items").json() == []
    assert other_client.get("/api/items", params={"unplaced": True}).json() == []
    assert [h["name"] for h in other_client.get("/api/homes").json()] == ["My home"]
    assert other_client.get("/api/homes").json()[0]["id"] != alice["home"]["id"]
    bob_floors = other_client.get("/api/floors").json()
    assert alice["floor"]["id"] not in [f["id"] for f in bob_floors]


def test_search_never_returns_other_peoples_things(alice, other_client):
    for q in ("passport", "bedroom", "BED", "docs", "wardrobe", "adhoc", "key"):
        body = other_client.get("/api/search", params={"q": q}).json()
        assert body["items"] == [] and body["places"] == [], q


@pytest.mark.parametrize(
    "method,path_template",
    [
        ("GET", "/api/locations/{room}"),
        ("PATCH", "/api/locations/{room}"),
        ("DELETE", "/api/locations/{room}"),
        ("GET", "/api/locations/{room}/items"),
        ("GET", "/api/locations/{room}/photo"),
        ("GET", "/api/locations/{room}/thumb"),
        ("DELETE", "/api/locations/{room}/photo"),
        ("GET", "/api/locations/{room}/qr.png"),
        ("POST", "/api/locations/{room}/photo"),
        ("GET", "/api/locations/next-code?parent_id={room}"),
        ("GET", "/api/items/{item}"),
        ("PATCH", "/api/items/{item}"),
        ("DELETE", "/api/items/{item}"),
        ("POST", "/api/items/{item}/photos"),
        ("GET", "/api/photos/{photo}"),
        ("GET", "/api/photos/{photo}/thumb"),
        ("DELETE", "/api/photos/{photo}"),
        ("PATCH", "/api/floors/{floor}"),
        ("DELETE", "/api/floors/{floor}"),
    ],
)
def test_every_route_says_404_for_other_peoples_ids(alice, other_client, client, method, path_template):
    path = path_template.format(
        room=alice["room"]["id"], item=alice["item"]["id"], photo=alice["photo"]["id"], floor=alice["floor"]["id"]
    )
    kwargs = {}
    if method == "PATCH":
        kwargs["json"] = {"name": "Hacked"}
    if method == "POST" and path.endswith("/photo"):
        kwargs["files"] = {"file": ("p.png", picture(), "image/png")}
    if method == "POST" and path.endswith("/photos"):
        kwargs["files"] = {"file": ("p.png", picture(), "image/png")}
    res = other_client.request(method, path, **kwargs)
    assert res.status_code == 404, f"{method} {path} -> {res.status_code} {res.text[:100]}"
    # ...and nothing of Alice's changed
    assert client.get(f"/api/locations/{alice['room']['id']}").json()["name"] == "Bedroom"
    assert client.get(f"/api/items/{alice['item']['id']}").json()["name"] == "Passport"
    assert client.get(f"/api/photos/{alice['photo']['id']}").status_code == 200


def test_cannot_look_up_other_peoples_labels(alice, other_client):
    code = alice["room"]["code"]
    assert other_client.get(f"/api/locations/by-code/{code}").status_code == 404
    assert other_client.get(f"/api/locations/by-token/{code}").status_code == 404
    res = other_client.get(f"/l/{code}", follow_redirects=False)
    # Bob is sent to "bring this place back" in HIS account, exactly like an unknown code
    assert res.status_code == 302 and "restore.html" in res.headers["location"]
    assert "location.html" not in res.headers["location"]


def test_cannot_use_other_peoples_places_homes_or_items_as_targets(alice, other_client):
    bob_room = other_client.post("/api/locations", json={"name": "Study"}).json()
    # create inside Alice's place / home
    assert other_client.post("/api/locations", json={"name": "X", "parent_id": alice["room"]["id"]}).status_code == 404
    assert other_client.post("/api/locations", json={"name": "X", "home_id": alice["home"]["id"]}).status_code == 404
    assert other_client.post("/api/items", json={"name": "X", "location_id": alice["room"]["id"]}).status_code == 404
    assert other_client.post("/api/items", json={"name": "X", "home_id": alice["home"]["id"]}).status_code == 404
    assert other_client.post(
        "/api/items/bulk", json={"location_id": alice["room"]["id"], "items": [{"name": "X"}]}
    ).status_code == 404
    assert other_client.post("/api/floors", params={"home_id": alice["home"]["id"]}, json={"name": "Loft"}).status_code == 404
    # move Alice's item (or Bob's item into Alice's place)
    assert other_client.post(
        "/api/items/move", json={"item_ids": [alice["item"]["id"]], "location_id": bob_room["id"]}
    ).status_code == 404
    bob_item = other_client.post("/api/items", json={"name": "Mine", "location_id": bob_room["id"]}).json()
    assert other_client.post(
        "/api/items/move", json={"item_ids": [bob_item["id"]], "location_id": alice["room"]["id"]}
    ).status_code == 404
    assert other_client.patch(f"/api/items/{bob_item['id']}", json={"location_id": alice["room"]["id"]}).status_code == 404
    # restore a place under Alice's room code lands in Bob's own account only
    restored = other_client.post("/api/locations/restore", json={"code": "BED", "name": "Mine"})
    assert restored.status_code == 201 and restored.json()["home_id"] != alice["home"]["id"]
    assert sorted(p["name"] for p in other_client.get("/api/locations").json()) == ["Mine", "Study"]


def test_items_filters_and_ids_cannot_reach_other_accounts(alice, other_client):
    ids = f"{alice['item']['id']},{alice['adhoc']['id']}"
    assert other_client.get("/api/items", params={"ids": ids}).json() == []
    assert other_client.get("/api/items", params={"location_id": alice["cabinet"]["id"]}).json() == []
    assert other_client.get("/api/items", params={"q": "Passport"}).json() == []
    assert other_client.get("/api/locations", params={"parent_id": alice["room"]["id"]}).json() == []
    assert other_client.get("/api/locations", params={"home_id": alice["home"]["id"]}).status_code == 404


def test_map_layout_cannot_move_other_peoples_rooms(alice, other_client, client):
    res = other_client.put(
        "/api/locations/map-layout",
        json={"positions": [{"id": alice["room"]["id"], "x": 0, "y": 0, "w": 6, "h": 6}]},
    )
    assert res.status_code == 404
    assert client.get(f"/api/locations/{alice['room']['id']}").json()["plan_x"] is None


def test_settings_are_per_account(client, other_client):
    client.patch("/api/settings", json={"map_max_zoom": 3.5, "photo_max_px": 900})
    assert other_client.get("/api/settings").json()["map_max_zoom"] == 2.5
    assert other_client.get("/api/settings").json()["photo_max_px"] == 1600
    assert client.get("/api/settings").json()["map_max_zoom"] == 3.5


def test_two_accounts_can_use_the_same_label_codes(client, other_client):
    a = client.post("/api/locations", json={"name": "Bedroom"}).json()
    b = other_client.post("/api/locations", json={"name": "Bedroom"}).json()
    assert a["code"] == b["code"] == "BED"
    assert a["id"] != b["id"]
    assert other_client.get("/api/locations/by-code/BED").json()["id"] == b["id"]
    assert client.get("/api/locations/by-code/BED").json()["id"] == a["id"]
    a2 = client.post("/api/locations", json={"name": "Bedroom"}).json()
    assert a2["code"] == "BED2"  # still unique inside one account


def test_scanning_my_own_label_opens_my_place(client, other_client):
    mine = client.post("/api/locations", json={"name": "Bedroom"}).json()
    theirs = other_client.post("/api/locations", json={"name": "Bedroom"}).json()
    res = client.get("/l/BED", follow_redirects=False)
    assert res.headers["location"].endswith(f"/location.html?id={mine['id']}")
    res = other_client.get("/l/BED", follow_redirects=False)
    assert res.headers["location"].endswith(f"/location.html?id={theirs['id']}")


def test_signed_out_scan_goes_to_sign_in_without_revealing_anything(alice, anon):
    known = anon.get(f"/l/{alice['room']['code']}", follow_redirects=False)
    unknown = anon.get("/l/ZZZ-9", follow_redirects=False)
    assert known.status_code == unknown.status_code == 302
    assert known.headers["location"].split("scan=")[0] == unknown.headers["location"].split("scan=")[0]
    assert "login.html" in known.headers["location"]


def test_photo_files_live_in_a_folder_per_home(alice, client, media_dir):
    home = alice["home"]["id"]
    assert (media_dir / f"h{home}").is_dir()
    files = sorted(p.relative_to(media_dir).parts[0] for p in media_dir.rglob("*.jpg"))
    assert set(files) == {f"h{home}"}


def test_other_accounts_cannot_download_my_photos_even_with_a_guessed_url(alice, other_client):
    assert other_client.get(alice["room"]["photo_url"] or f"/api/locations/{alice['room']['id']}/photo").status_code == 404
    assert other_client.get(f"/api/photos/{alice['photo']['id']}").status_code == 404


def test_deleting_my_account_does_not_touch_theirs(alice, other_client, client):
    from conftest import PASSWORD

    other_client.post("/api/locations", json={"name": "Study"})
    assert client.request("DELETE", "/api/auth/account", json={"password": PASSWORD}).status_code == 204
    assert [l["name"] for l in other_client.get("/api/locations").json()] == ["Study"]
