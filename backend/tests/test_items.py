def make_loc(client, name, parent_id=None, **extra):
    return client.post("/api/locations", json={"name": name, "parent_id": parent_id, **extra}).json()


def make_item(client, name, location_id, **extra):
    res = client.post("/api/items", json={"name": name, "location_id": location_id, **extra})
    assert res.status_code == 201, res.text
    return res.json()


def test_create_item_has_breadcrumb_and_clean_tags(client):
    bed = make_loc(client, "Bedroom")
    loft = make_loc(client, "Loft", bed["id"], position="Loft")
    item = make_item(client, "Winter blanket", loft["id"], quantity=2, tags=["Winter ", "winter", "bedding"])
    assert item["quantity"] == 2
    assert item["tags"] == ["Winter", "bedding"]
    assert [p["code"] for p in item["location_path"]] == ["BED", "BED-L1"]


def test_item_needs_a_real_location(client):
    res = client.post("/api/items", json={"name": "Lost", "location_id": 42})
    assert res.status_code == 404


def test_recursive_listing_and_counts(client):
    bed = make_loc(client, "Bedroom")
    wardrobe = make_loc(client, "Wardrobe", bed["id"])
    shelf = make_loc(client, "Top shelf", wardrobe["id"])
    make_item(client, "Suitcase", shelf["id"])
    make_item(client, "Iron", wardrobe["id"])

    direct = client.get(f"/api/locations/{wardrobe['id']}/items").json()
    assert [i["name"] for i in direct] == ["Iron"]
    deep = client.get(f"/api/locations/{wardrobe['id']}/items", params={"recursive": True}).json()
    assert [i["name"] for i in deep] == ["Iron", "Suitcase"]

    assert client.get(f"/api/locations/{bed['id']}").json()["item_count"] == 2
    assert client.get(f"/api/locations/{shelf['id']}").json()["item_count"] == 1


def test_move_item_and_edit(client):
    bed = make_loc(client, "Bedroom")
    kit = make_loc(client, "Kitchen")
    item = make_item(client, "Torch", bed["id"])
    res = client.patch(f"/api/items/{item['id']}", json={"location_id": kit["id"], "quantity": 3})
    assert res.json()["location_path"][0]["name"] == "Kitchen"
    assert res.json()["quantity"] == 3


def test_filter_by_text_and_location(client):
    bed = make_loc(client, "Bedroom")
    kit = make_loc(client, "Kitchen")
    make_item(client, "Blue blanket", bed["id"], tags=["winter"])
    make_item(client, "Rice cooker", kit["id"], description="for the blanket rice")
    assert len(client.get("/api/items", params={"q": "blanket"}).json()) == 2
    assert len(client.get("/api/items", params={"q": "WINTER"}).json()) == 1
    assert len(client.get("/api/items", params={"location_id": kit["id"]}).json()) == 1


def test_delete_item_then_location_can_go(client):
    bed = make_loc(client, "Bedroom")
    item = make_item(client, "Torch", bed["id"])
    assert client.delete(f"/api/locations/{bed['id']}").status_code == 409
    assert client.delete(f"/api/items/{item['id']}").status_code == 204
    assert client.get(f"/api/items/{item['id']}").status_code == 404
    assert client.delete(f"/api/locations/{bed['id']}").status_code == 204


def test_create_adhoc_item_without_any_locations(client):
    res = client.post(
        "/api/items",
        json={"name": "Spare house keys", "description": "With blue tag", "quantity": 2, "tags": ["keys", "daily"]},
    )
    assert res.status_code == 201, res.text
    item = res.json()
    assert item["location_id"] is None
    assert item["location_path"] == []
    assert item["floor_name"] is None
    assert item["quantity"] == 2
    assert item["tags"] == ["keys", "daily"]

    unplaced = client.get("/api/items", params={"unplaced": True}).json()
    assert [i["id"] for i in unplaced] == [item["id"]]


def test_unplaced_filter_excludes_placed_items(client):
    bed = make_loc(client, "Bedroom")
    make_item(client, "Blanket", bed["id"])
    adhoc = client.post("/api/items", json={"name": "Passport", "location_id": None}).json()

    only_unplaced = client.get("/api/items", params={"unplaced": True}).json()
    assert [i["name"] for i in only_unplaced] == ["Passport"]
    assert only_unplaced[0]["id"] == adhoc["id"]
    assert len(client.get("/api/items").json()) == 2
