import pytest

from app.services.codes import ParsedCode, parse_code


def restore(client, code, name="Thing", **extra):
    return client.post("/api/locations/restore", json={"code": code, "name": name, **extra})


@pytest.mark.parametrize(
    "code,expected",
    [
        ("BED", ParsedCode(None, None)),
        ("BED2", ParsedCode(None, None)),
        ("BED-1", ParsedCode("BED", "Floor")),
        ("BED-L1", ParsedCode("BED", "Loft")),
        ("BED-W12", ParsedCode("BED", "Wall")),
        ("BED-1.1", ParsedCode("BED-1", None)),
        ("BED-L1.2.3", ParsedCode("BED-L1.2", None)),
    ],
)
def test_parse_code_valid(code, expected):
    assert parse_code(code) == expected


@pytest.mark.parametrize(
    "code", ["", "bed", "TOOLONGROOM", "BED-", "BED-0", "BED-01", "BED-X1", "BED.1", "BED-1.", "BED-1..2", "0123456789AB", "BED 1"]
)
def test_parse_code_invalid(code):
    assert parse_code(code) is None


def test_restore_rebuilds_whole_tree_with_same_codes(client):
    room = restore(client, "BED", "Bedroom")
    assert room.status_code == 201
    assert room.json()["code"] == "BED" and room.json()["kind"] == "room"

    loft = restore(client, "BED-L2", "Loft cabinet", type="Cabinet", hint="  use stool ")
    assert loft.status_code == 201
    body = loft.json()
    assert (body["code"], body["position"], body["kind"]) == ("BED-L2", "Loft", "container")
    assert body["parent_id"] == room.json()["id"]
    assert body["hint"] == "use stool"

    shelf = restore(client, "BED-L2.3", "Top shelf")
    assert shelf.status_code == 201
    assert shelf.json()["position"] is None
    assert shelf.json()["parent_id"] == body["id"]
    assert [p["code"] for p in shelf.json()["path"]] == ["BED", "BED-L2", "BED-L2.3"]


def test_restore_is_case_insensitive(client):
    assert restore(client, " bed ", "Bedroom").json()["code"] == "BED"


def test_new_codes_never_collide_with_restored_ones(client):
    room = restore(client, "BED", "Bedroom").json()
    restore(client, "BED-5", "Old wardrobe")
    new = client.post("/api/locations", json={"name": "New", "parent_id": room["id"]}).json()
    assert new["code"] == "BED-6"


def test_restore_needs_parent_first(client):
    res = restore(client, "BED-1.1")
    assert res.status_code == 409
    assert "BED-1" in res.json()["detail"]
    restore(client, "BED", "Bedroom")
    res = restore(client, "BED-1.1")  # BED-1 itself is still missing
    assert res.status_code == 409
    assert client.get("/api/locations").json().__len__() == 1


def test_restore_rejects_duplicates_bad_codes_and_blank_names(client):
    assert restore(client, "BED", "Bedroom").status_code == 201
    assert restore(client, "BED", "Again").status_code == 409
    assert restore(client, "nonsense!!").status_code == 422
    assert restore(client, "KIT", "   ").status_code == 422


def test_restored_place_is_found_by_its_label_text(client):
    restore(client, "BED", "Bedroom")
    loc = restore(client, "BED-1", "Wardrobe").json()
    assert client.get("/api/locations/by-token/BED-1").json()["id"] == loc["id"]
    assert loc["scan_url"].endswith("/l/BED-1")
