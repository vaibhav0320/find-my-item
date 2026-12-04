"""Editing existing items and places (the edit screens) and the rules that protect names."""
import pytest


def make_loc(client, name, parent_id=None, **extra):
    res = client.post("/api/locations", json={"name": name, "parent_id": parent_id, **extra})
    assert res.status_code == 201, res.text
    return res.json()


def make_item(client, name, location_id, **extra):
    res = client.post("/api/items", json={"name": name, "location_id": location_id, **extra})
    assert res.status_code == 201, res.text
    return res.json()


@pytest.fixture
def setup(client):
    bed = make_loc(client, "Bedroom")
    kit = make_loc(client, "Kitchen")
    item = make_item(client, "Torch", bed["id"], quantity=2, description="Blue one", tags=["tools"])
    return {"bed": bed, "kit": kit, "item": item}


# ---------- items ----------
def test_edit_every_item_field_at_once(client, setup):
    res = client.patch(
        f"/api/items/{setup['item']['id']}",
        json={
            "name": "  Big torch ",
            "quantity": 5,
            "description": "Red one",
            "tags": ["Tools", " tools", "garage"],
            "location_id": setup["kit"]["id"],
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["name"] == "Big torch"  # trimmed
    assert body["quantity"] == 5 and body["description"] == "Red one"
    assert body["tags"] == ["Tools", "garage"]  # de-duplicated ignoring case
    assert body["location_path"][0]["name"] == "Kitchen"
    assert body["updated_at"] >= setup["item"]["updated_at"]


def test_edit_only_sends_changes_and_keeps_the_rest(client, setup):
    res = client.patch(f"/api/items/{setup['item']['id']}", json={"quantity": 9})
    body = res.json()
    assert body["quantity"] == 9
    assert body["name"] == "Torch" and body["description"] == "Blue one" and body["tags"] == ["tools"]


def test_blank_notes_clear_the_notes_and_tags_can_be_emptied(client, setup):
    res = client.patch(f"/api/items/{setup['item']['id']}", json={"description": "   ", "tags": []})
    body = res.json()
    assert body["description"] is None and body["tags"] == []


@pytest.mark.parametrize("bad", [{"name": ""}, {"name": "   "}, {"name": None}, {"quantity": 0}, {"quantity": None}])
def test_item_edit_rejects_emptying_required_fields(client, setup, bad):
    res = client.patch(f"/api/items/{setup['item']['id']}", json=bad)
    assert res.status_code == 422, res.text
    # ...and nothing was changed
    after = client.get(f"/api/items/{setup['item']['id']}").json()
    assert after["name"] == "Torch" and after["quantity"] == 2


def test_item_edit_can_clear_and_reassign_location(client, setup):
    cleared = client.patch(f"/api/items/{setup['item']['id']}", json={"location_id": None})
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["location_id"] is None
    assert cleared.json()["location_path"] == []

    reassigned = client.patch(f"/api/items/{setup['item']['id']}", json={"location_id": setup["kit"]["id"]})
    assert reassigned.status_code == 200
    assert reassigned.json()["location_id"] == setup["kit"]["id"]
    assert reassigned.json()["location_path"][0]["name"] == "Kitchen"


def test_item_edit_unknown_item_and_unknown_place(client, setup):
    assert client.patch("/api/items/999", json={"name": "X"}).status_code == 404
    assert client.patch(f"/api/items/{setup['item']['id']}", json={"location_id": 999}).status_code == 404


def test_new_item_with_spaces_only_name_is_rejected(client, setup):
    res = client.post("/api/items", json={"name": "   ", "location_id": setup["bed"]["id"]})
    assert res.status_code == 422
    assert len(client.get("/api/items").json()) == 1


def test_new_item_name_is_trimmed(client, setup):
    item = make_item(client, "  Kettle  ", setup["kit"]["id"])
    assert item["name"] == "Kettle"


# ---------- places ----------
def test_edit_place_keeps_its_code_and_can_clear_type_and_hint(client, setup):
    loft = make_loc(client, "Loft", setup["bed"]["id"], position="Loft", type="Cabinet", hint="Use stool")
    res = client.patch(f"/api/locations/{loft['id']}", json={"name": " Top loft ", "type": "", "hint": "   "})
    body = res.json()
    assert body["name"] == "Top loft"
    assert body["type"] is None and body["hint"] is None
    assert body["code"] == "BED-L1" and body["position"] == "Loft"  # identity never changes


@pytest.mark.parametrize("bad", [{"name": ""}, {"name": "  "}, {"name": None}])
def test_place_edit_rejects_empty_name(client, setup, bad):
    res = client.patch(f"/api/locations/{setup['bed']['id']}", json=bad)
    assert res.status_code == 422, res.text
    assert client.get(f"/api/locations/{setup['bed']['id']}").json()["name"] == "Bedroom"


def test_renaming_a_place_shows_up_in_item_breadcrumbs_and_search(client, setup):
    client.patch(f"/api/locations/{setup['bed']['id']}", json={"name": "Master bedroom"})
    item = client.get(f"/api/items/{setup['item']['id']}").json()
    assert item["location_path"][0]["name"] == "Master bedroom"
    found = client.get("/api/search", params={"q": "master torch"}).json()
    assert [i["name"] for i in found["items"]] == ["Torch"]


def test_new_place_with_spaces_only_name_is_rejected(client):
    assert client.post("/api/locations", json={"name": "   "}).status_code == 422
    assert client.get("/api/locations").json() == []


def test_renaming_does_not_change_codes_of_neighbours_or_children(client, setup):
    wardrobe = make_loc(client, "Wardrobe", setup["bed"]["id"])
    shelf = make_loc(client, "Top shelf", wardrobe["id"])
    client.patch(f"/api/locations/{setup['bed']['id']}", json={"name": "Zebra room"})
    assert client.get(f"/api/locations/{wardrobe['id']}").json()["code"] == "BED-1"
    assert client.get(f"/api/locations/{shelf['id']}").json()["code"] == "BED-1.1"
