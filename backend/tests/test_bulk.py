def make_loc(client, name, parent_id=None, **extra):
    return client.post("/api/locations", json={"name": name, "parent_id": parent_id, **extra}).json()


def make_item(client, name, location_id):
    return client.post("/api/items", json={"name": name, "location_id": location_id}).json()


def all_items(client):
    return client.get("/api/items").json()


# ---------- bulk create ----------


def test_bulk_create_saves_all_in_request_order(client):
    loft = make_loc(client, "Bedroom")
    res = client.post(
        "/api/items/bulk",
        json={
            "location_id": loft["id"],
            "items": [
                {"name": "Winter blanket", "quantity": 3, "tags": ["winter", "Winter"]},
                {"name": "  Pillow  "},
                {"name": "Diwali lights", "description": "red box"},
            ],
        },
    )
    assert res.status_code == 201
    body = res.json()
    assert [i["name"] for i in body] == ["Winter blanket", "Pillow", "Diwali lights"]
    assert body[0]["quantity"] == 3 and body[0]["tags"] == ["winter"]
    assert body[1]["quantity"] == 1
    assert all(i["location_path"][-1]["name"] == "Bedroom" for i in body)
    assert len(all_items(client)) == 3


def test_bulk_create_unknown_place_creates_nothing(client):
    res = client.post("/api/items/bulk", json={"location_id": 99, "items": [{"name": "A"}]})
    assert res.status_code == 404
    assert all_items(client) == []


def test_bulk_create_with_one_bad_row_creates_nothing(client):
    bed = make_loc(client, "Bedroom")
    res = client.post(
        "/api/items/bulk",
        json={"location_id": bed["id"], "items": [{"name": "Good"}, {"name": "   "}]},
    )
    assert res.status_code == 422
    assert all_items(client) == []


def test_bulk_create_limits(client):
    bed = make_loc(client, "Bedroom")
    assert client.post("/api/items/bulk", json={"location_id": bed["id"], "items": []}).status_code == 422
    too_many = [{"name": f"Thing {i}"} for i in range(101)]
    assert client.post("/api/items/bulk", json={"location_id": bed["id"], "items": too_many}).status_code == 422
    assert all_items(client) == []


# ---------- bulk move ----------


def test_move_many_items_to_a_new_place(client):
    bed = make_loc(client, "Bedroom")
    loft = make_loc(client, "Loft", bed["id"], position="Loft")
    a, b, c = (make_item(client, n, bed["id"]) for n in ("Blanket", "Pillow", "Torch"))
    res = client.post("/api/items/move", json={"item_ids": [a["id"], c["id"]], "location_id": loft["id"]})
    assert res.status_code == 200
    moved = res.json()
    assert [i["name"] for i in moved] == ["Blanket", "Torch"]
    assert all([p["code"] for p in i["location_path"]] == ["BED", "BED-L1"] for i in moved)

    by_name = {i["name"]: i for i in all_items(client)}
    assert by_name["Pillow"]["location_id"] == bed["id"]  # untouched
    assert by_name["Blanket"]["location_id"] == loft["id"]
    assert by_name["Blanket"]["updated_at"] >= a["updated_at"]
    assert client.get(f"/api/locations/{loft['id']}").json()["item_count"] == 2


def test_move_with_a_missing_item_moves_nothing(client):
    bed = make_loc(client, "Bedroom")
    kit = make_loc(client, "Kitchen")
    a = make_item(client, "Blanket", bed["id"])
    res = client.post("/api/items/move", json={"item_ids": [a["id"], 999], "location_id": kit["id"]})
    assert res.status_code == 404
    assert client.get(f"/api/items/{a['id']}").json()["location_id"] == bed["id"]


def test_move_to_unknown_place_is_404_and_moves_nothing(client):
    bed = make_loc(client, "Bedroom")
    a = make_item(client, "Blanket", bed["id"])
    res = client.post("/api/items/move", json={"item_ids": [a["id"]], "location_id": 999})
    assert res.status_code == 404
    assert client.get(f"/api/items/{a['id']}").json()["location_id"] == bed["id"]


def test_move_ignores_duplicate_ids(client):
    bed = make_loc(client, "Bedroom")
    kit = make_loc(client, "Kitchen")
    a = make_item(client, "Blanket", bed["id"])
    res = client.post("/api/items/move", json={"item_ids": [a["id"], a["id"]], "location_id": kit["id"]})
    assert res.status_code == 200 and len(res.json()) == 1


def test_move_needs_at_least_one_item(client):
    kit = make_loc(client, "Kitchen")
    assert client.post("/api/items/move", json={"item_ids": [], "location_id": kit["id"]}).status_code == 422


def test_bulk_routes_do_not_clash_with_item_routes(client):
    bed = make_loc(client, "Bedroom")
    a = make_item(client, "Blanket", bed["id"])
    assert client.get(f"/api/items/{a['id']}").status_code == 200
    assert client.get("/api/items/bulk").status_code in (404, 405, 422)


def test_bulk_create_and_move_adhoc_items(client):
    res = client.post(
        "/api/items/bulk",
        json={
            "location_id": None,
            "items": [
                {"name": "Spare charger", "quantity": 2},
                {"name": "Sunglasses"},
            ],
        },
    )
    assert res.status_code == 201, res.text
    created = res.json()
    assert [i["name"] for i in created] == ["Spare charger", "Sunglasses"]
    assert all(i["location_id"] is None and i["location_path"] == [] for i in created)

    bed = make_loc(client, "Bedroom")
    moved = client.post(
        "/api/items/move",
        json={"item_ids": [i["id"] for i in created], "location_id": bed["id"]},
    )
    assert moved.status_code == 200
    assert all(i["location_id"] == bed["id"] for i in moved.json())
