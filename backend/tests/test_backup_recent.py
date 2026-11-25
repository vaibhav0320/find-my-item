import io
import zipfile

from fastapi.testclient import TestClient

from app.config import settings
from app.main import app

client = TestClient(app)


def _place():
    room = client.post("/api/locations", json={"name": "Bedroom", "kind": "room"}).json()
    return room["id"]


def test_recent_items_newest_first_and_limited():
    place = _place()
    for name in ("Apple", "Zebra", "Mango"):
        client.post("/api/items", json={"name": name, "location_id": place})
    res = client.get("/api/items", params={"sort": "recent", "limit": 2})
    assert res.status_code == 200
    assert [i["name"] for i in res.json()] == ["Mango", "Zebra"]


def test_default_sort_is_by_name():
    place = _place()
    for name in ("Zebra", "Apple"):
        client.post("/api/items", json={"name": name, "location_id": place})
    names = [i["name"] for i in client.get("/api/items").json()]
    assert names == sorted(names)


def test_bad_sort_or_limit_rejected():
    assert client.get("/api/items", params={"sort": "random"}).status_code == 422
    assert client.get("/api/items", params={"limit": 0}).status_code == 422


def test_backup_zip_has_database_and_photos():
    (settings.media_dir / "items").mkdir(parents=True, exist_ok=True)
    (settings.media_dir / "items" / "x.jpg").write_bytes(b"fake")
    _place()
    res = client.get("/api/backup")
    assert res.status_code == 200
    assert res.headers["content-type"] == "application/zip"
    assert "attachment" in res.headers["content-disposition"]
    names = zipfile.ZipFile(io.BytesIO(res.content)).namelist()
    assert "app.db" in names
    assert "media/items/x.jpg" in names
