def make(client, name, parent_id=None, **extra):
    res = client.post("/api/locations", json={"name": name, "parent_id": parent_id, **extra})
    assert res.status_code == 201, res.text
    return res.json()


def test_health(client):
    assert client.get("/api/health").json() == {"status": "ok"}


def test_room_codes_are_three_letters_and_unique(client):
    assert make(client, "Bedroom")["code"] == "BED"
    assert make(client, "Bedroom")["code"] == "BED2"
    assert make(client, "Kitchen")["code"] == "KIT"
    assert make(client, "Garage", code_prefix="gar")["code"] == "GAR"


def test_cabinet_codes_by_position(client):
    bed = make(client, "Bedroom")
    assert make(client, "Wardrobe", bed["id"], position="Floor")["code"] == "BED-1"
    assert make(client, "Bedside drawer", bed["id"])["code"] == "BED-2"  # default Floor
    assert make(client, "Loft cabinet", bed["id"], position="Loft")["code"] == "BED-L1"
    assert make(client, "Loft cabinet 2", bed["id"], position="Loft")["code"] == "BED-L2"
    assert make(client, "Overhead", bed["id"], position="Wall")["code"] == "BED-W1"


def test_nested_codes_and_position_ignored_below_a_cabinet(client):
    bed = make(client, "Bedroom")
    wardrobe = make(client, "Wardrobe", bed["id"])
    shelf = make(client, "Top shelf", wardrobe["id"], position="Loft")
    assert shelf["code"] == "BED-1.1"
    assert shelf["position"] is None
    assert make(client, "Box", shelf["id"])["code"] == "BED-1.1.1"
    assert make(client, "Bottom shelf", wardrobe["id"])["code"] == "BED-1.2"


def test_codes_are_never_reused_after_delete(client):
    bed = make(client, "Bedroom")
    first = make(client, "Loft A", bed["id"], position="Loft")
    make(client, "Loft B", bed["id"], position="Loft")
    assert client.delete(f"/api/locations/{first['id']}").status_code == 204
    assert make(client, "Loft C", bed["id"], position="Loft")["code"] == "BED-L3"


def test_next_code_preview_matches_creation(client):
    bed = make(client, "Bedroom")
    res = client.get("/api/locations/next-code", params={"parent_id": bed["id"], "position": "Loft"})
    assert res.json() == {"code": "BED-L1"}
    assert make(client, "Loft", bed["id"], position="Loft")["code"] == "BED-L1"


def test_list_filters_and_breadcrumb(client):
    bed = make(client, "Bedroom")
    kit = make(client, "Kitchen")
    wardrobe = make(client, "Wardrobe", bed["id"])
    shelf = make(client, "Top shelf", wardrobe["id"])

    roots = client.get("/api/locations", params={"parent_id": "null"}).json()
    assert {r["id"] for r in roots} == {bed["id"], kit["id"]}
    kids = client.get("/api/locations", params={"parent_id": bed["id"]}).json()
    assert [k["id"] for k in kids] == [wardrobe["id"]]
    assert len(client.get("/api/locations").json()) == 4

    detail = client.get(f"/api/locations/{shelf['id']}").json()
    assert [p["name"] for p in detail["path"]] == ["Bedroom", "Wardrobe", "Top shelf"]


def test_delete_refuses_non_empty_place(client):
    bed = make(client, "Bedroom")
    make(client, "Wardrobe", bed["id"])
    res = client.delete(f"/api/locations/{bed['id']}")
    assert res.status_code == 409


def test_update_name_type_hint_but_not_position(client):
    bed = make(client, "Bedroom")
    loft = make(client, "Loft", bed["id"], position="Loft")
    res = client.patch(
        f"/api/locations/{loft['id']}",
        json={"name": "Big loft", "type": "Loft cabinet", "hint": "Use the stool", "position": "Wall"},
    )
    body = res.json()
    assert body["name"] == "Big loft" and body["hint"] == "Use the stool"
    assert body["position"] == "Loft" and body["code"] == "BED-L1"


def test_unknown_parent_is_404(client):
    res = client.post("/api/locations", json={"name": "X", "parent_id": 999})
    assert res.status_code == 404
