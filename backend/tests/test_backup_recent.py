import io
import json
import zipfile

from app.config import settings

from test_photos import picture, upload


def _place(client):
    return client.post("/api/locations", json={"name": "Bedroom"}).json()["id"]


def test_recent_items_newest_first_and_limited(client):
    place = _place(client)
    for name in ("Apple", "Zebra", "Mango"):
        client.post("/api/items", json={"name": name, "location_id": place})
    res = client.get("/api/items", params={"sort": "recent", "limit": 2})
    assert res.status_code == 200
    assert [i["name"] for i in res.json()] == ["Mango", "Zebra"]


def test_default_sort_is_by_name(client):
    place = _place(client)
    for name in ("Zebra", "Apple"):
        client.post("/api/items", json={"name": name, "location_id": place})
    names = [i["name"] for i in client.get("/api/items").json()]
    assert names == sorted(names)


def test_bad_sort_or_limit_rejected(client):
    assert client.get("/api/items", params={"sort": "random"}).status_code == 422
    assert client.get("/api/items", params={"limit": 0}).status_code == 422


def test_export_zip_has_my_data_and_my_photos_only(client, other_client):
    place = _place(client)
    item = client.post("/api/items", json={"name": "Torch", "location_id": place}).json()
    assert upload(client, f"/api/items/{item['id']}/photos", picture()).status_code == 201
    # someone else's data and photos must never be in my export
    other_place = _place(other_client)
    other_item = other_client.post("/api/items", json={"name": "Secret diary", "location_id": other_place}).json()
    upload(other_client, f"/api/items/{other_item['id']}/photos", picture())

    res = client.get("/api/backup")
    assert res.status_code == 200
    assert res.headers["content-type"] == "application/zip"
    assert "attachment" in res.headers["content-disposition"]
    zf = zipfile.ZipFile(io.BytesIO(res.content))
    names = zf.namelist()
    data = json.loads(zf.read("data.json"))
    assert data["account"] == "alice@example.com"
    assert [i["name"] for i in data["items"]] == ["Torch"]
    assert "Secret diary" not in zf.read("data.json").decode()
    photos = [n for n in names if n.startswith("media/")]
    assert len(photos) == 2  # full + thumbnail
    assert all("/u1/" in n or n.startswith("media/u1/") for n in photos)
    assert settings.media_dir.joinpath(photos[0][len("media/"):]).exists()
