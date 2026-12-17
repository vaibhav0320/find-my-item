"""Limits that stop one account from filling the disk or the database."""

import io

import pytest
from PIL import Image
from sqlmodel import Session, select

from app.config import settings
from app.models import User
from app.services import photos

from test_photos import files_under, picture, upload


@pytest.fixture
def room(client):
    return client.post("/api/locations", json={"name": "Bedroom"}).json()


@pytest.fixture
def item(client, room):
    return client.post("/api/items", json={"name": "Torch", "location_id": room["id"]}).json()


def used(client):
    return client.get("/api/auth/me").json()["storage_used_bytes"]


def test_storage_counts_files_and_thumbnails(client, item, media_dir):
    assert used(client) == 0
    upload(client, f"/api/items/{item['id']}/photos", picture((800, 600)))
    on_disk = sum(p.stat().st_size for p in media_dir.rglob("*.jpg"))
    assert used(client) == on_disk > 0


def test_storage_is_freed_when_photos_are_replaced_or_deleted(client, room, item):
    upload(client, f"/api/locations/{room['id']}/photo", picture((1200, 900)))
    first = used(client)
    upload(client, f"/api/locations/{room['id']}/photo", picture((200, 100)))  # replace with a smaller one
    assert 0 < used(client) < first
    client.delete(f"/api/locations/{room['id']}/photo")
    assert used(client) == 0
    photo = upload(client, f"/api/items/{item['id']}/photos", picture()).json()["photos"][0]
    assert used(client) > 0
    client.delete(f"/api/photos/{photo['id']}")
    assert used(client) == 0
    again = upload(client, f"/api/items/{item['id']}/photos", picture()).json()
    assert used(client) > 0
    client.delete(f"/api/items/{item['id']}")
    assert used(client) == 0 and again


def test_a_full_account_cannot_add_photos_and_leaves_no_files(client, item, media_dir, monkeypatch):
    monkeypatch.setattr(settings, "user_quota_mb", 0)
    res = upload(client, f"/api/items/{item['id']}/photos", picture())
    assert res.status_code == 413
    assert "storage is full" in res.json()["detail"]
    assert files_under(media_dir) == []
    assert client.get(f"/api/items/{item['id']}").json()["photos"] == []


def test_quota_can_be_raised_for_one_user_only(client, other_client, engine, item, monkeypatch):
    monkeypatch.setattr(settings, "user_quota_mb", 0)
    with Session(engine) as s:
        alice = s.exec(select(User).where(User.email == "alice@example.com")).one()
        alice.quota_mb = 5
        s.add(alice)
        s.commit()
    assert upload(client, f"/api/items/{item['id']}/photos", picture()).status_code == 201
    bob_room = other_client.post("/api/locations", json={"name": "Study"}).json()
    assert upload(other_client, f"/api/locations/{bob_room['id']}/photo", picture()).status_code == 413
    assert client.get("/api/auth/me").json()["storage_limit_bytes"] == 5 * 1024 * 1024


def test_one_accounts_photos_do_not_use_up_anothers_allowance(client, other_client, item, monkeypatch):
    upload(client, f"/api/items/{item['id']}/photos", picture((1500, 1000)))
    size = used(client)
    monkeypatch.setattr(settings, "user_quota_mb", 1)
    assert size < 1024 * 1024
    bob_room = other_client.post("/api/locations", json={"name": "Study"}).json()
    assert upload(other_client, f"/api/locations/{bob_room['id']}/photo", picture((1500, 1000))).status_code == 200
    assert used(other_client) == size


def test_upload_size_limit(client, room, monkeypatch):
    monkeypatch.setattr(photos, "MAX_UPLOAD_BYTES", 2000)
    res = upload(client, f"/api/locations/{room['id']}/photo", picture((900, 900), color=(1, 2, 3)) + b"0" * 5000)
    assert res.status_code == 413


def test_default_upload_limit_is_8_mb():
    assert settings.max_upload_mb == 8


def test_huge_pictures_are_refused_before_decoding(client, room, monkeypatch):
    monkeypatch.setattr(settings, "max_image_megapixels", 1)
    buf = io.BytesIO()
    Image.new("RGB", (1500, 1000), (5, 5, 5)).save(buf, format="PNG")  # 1.5 MP
    res = upload(client, f"/api/locations/{room['id']}/photo", buf.getvalue())
    assert res.status_code == 422 and "enormous" in res.json()["detail"]


def test_uploads_are_rate_limited_per_account(client, other_client, room, monkeypatch):
    from app.services import ratelimit

    monkeypatch.setattr(ratelimit.upload_user, "limit", 2)
    url = f"/api/locations/{room['id']}/photo"
    assert upload(client, url, picture()).status_code == 200
    assert upload(client, url, picture()).status_code == 200
    assert upload(client, url, picture()).status_code == 429
    bob_room = other_client.post("/api/locations", json={"name": "Study"}).json()
    assert upload(other_client, f"/api/locations/{bob_room['id']}/photo", picture()).status_code == 200


def test_server_disk_guard(client, room, monkeypatch):
    monkeypatch.setattr(settings, "min_free_disk_mb", 10**9)  # nobody has a petabyte free
    res = upload(client, f"/api/locations/{room['id']}/photo", picture())
    assert res.status_code == 507


def test_item_limit(client, room, monkeypatch):
    monkeypatch.setattr(settings, "max_items_per_user", 2)
    mk = lambda n: client.post("/api/items", json={"name": n, "location_id": room["id"]})  # noqa: E731
    assert mk("a").status_code == 201 and mk("b").status_code == 201
    assert mk("c").status_code == 409
    bulk = client.post("/api/items/bulk", json={"location_id": room["id"], "items": [{"name": "x"}]})
    assert bulk.status_code == 409
    client.delete(f"/api/items/{client.get('/api/items').json()[0]['id']}")
    assert mk("c").status_code == 201


def test_bulk_item_limit_counts_the_whole_batch(client, room, monkeypatch):
    monkeypatch.setattr(settings, "max_items_per_user", 3)
    rows = [{"name": f"i{n}"} for n in range(4)]
    assert client.post("/api/items/bulk", json={"location_id": room["id"], "items": rows}).status_code == 409
    assert client.get("/api/items").json() == []


def test_place_and_home_limits(client, monkeypatch):
    monkeypatch.setattr(settings, "max_places_per_user", 2)
    assert client.post("/api/locations", json={"name": "A"}).status_code == 201
    assert client.post("/api/locations", json={"name": "B"}).status_code == 201
    assert client.post("/api/locations", json={"name": "C"}).status_code == 409
    assert client.post("/api/locations/restore", json={"code": "ZZZ", "name": "C"}).status_code == 409
    monkeypatch.setattr(settings, "max_homes_per_user", 2)
    assert client.post("/api/homes", json={"name": "Beach"}).status_code == 201
    assert client.post("/api/homes", json={"name": "Cabin"}).status_code == 409


def test_limits_are_per_account(client, other_client, monkeypatch):
    monkeypatch.setattr(settings, "max_places_per_user", 1)
    assert client.post("/api/locations", json={"name": "A"}).status_code == 201
    assert other_client.post("/api/locations", json={"name": "A"}).status_code == 201
    assert client.post("/api/locations", json={"name": "B"}).status_code == 409


def test_photos_per_item_limit_comes_from_settings():
    from app.routers import items

    assert items.MAX_PHOTOS_PER_ITEM == settings.max_photos_per_item == 10
