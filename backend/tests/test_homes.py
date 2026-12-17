"""Multiple homes inside one account."""


def test_list_and_create_home(client):
    rows = client.get("/api/homes").json()
    assert len(rows) >= 1
    assert rows[0]["name"] == "My home"

    created = client.post("/api/homes", json={"name": "Beach house"}).json()
    assert created["name"] == "Beach house"
    names = [h["name"] for h in client.get("/api/homes").json()]
    assert "Beach house" in names


def test_locations_scoped_by_home(client):
    beach = client.post("/api/homes", json={"name": "Mountain"}).json()
    hid = beach["id"]
    room = client.post("/api/locations", json={"name": "Shed", "home_id": hid}).json()
    assert room["home_id"] == hid

    all_in_beach = client.get("/api/locations", params={"home_id": hid}).json()
    assert any(l["id"] == room["id"] for l in all_in_beach)
    default_only = client.get("/api/locations", params={"home_id": 1}).json()
    assert all(l["home_id"] == 1 for l in default_only if l["kind"] == "room")


def test_cross_home_move_unplaced(client):
    beach = client.post("/api/homes", json={"name": "City flat"}).json()
    room = client.post("/api/locations", json={"name": "Hall", "home_id": 1}).json()
    item = client.post(
        "/api/items",
        json={"name": "Passport", "location_id": room["id"], "home_id": 1},
    ).json()

    moved = client.post(
        "/api/items/move",
        json={"item_ids": [item["id"]], "location_id": None, "home_id": beach["id"]},
    ).json()
    assert moved[0]["home_id"] == beach["id"]
    assert moved[0]["location_id"] is None


def test_search_filter_by_home(client):
    client.post("/api/homes", json={"name": "Filter home"})
    r1 = client.post("/api/locations", json={"name": "Alpha Room", "home_id": 1}).json()
    client.post("/api/items", json={"name": "Alpha mug", "location_id": r1["id"], "home_id": 1})

    all_hits = client.get("/api/search", params={"q": "alpha"}).json()
    assert all_hits["item_total"] >= 1

    scoped = client.get("/api/search", params={"q": "alpha", "home_id": 1}).json()
    assert scoped["item_total"] >= 1
    assert all(i["home_id"] == 1 for i in scoped["items"])
