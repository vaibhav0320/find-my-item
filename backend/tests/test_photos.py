import io

import pytest
from PIL import Image


def picture(size=(300, 200), color=(200, 30, 30), fmt="PNG", orientation=None) -> bytes:
    image = Image.new("RGB", size, color)
    buffer = io.BytesIO()
    kwargs = {}
    if orientation:
        exif = Image.Exif()
        exif[0x0112] = orientation  # EXIF orientation tag
        kwargs["exif"] = exif
    image.save(buffer, format=fmt, **kwargs)
    return buffer.getvalue()


def upload(client, url, data, name="photo.png", mime="image/png"):
    return client.post(url, files={"file": (name, data, mime)})


def jpeg_size(content: bytes):
    image = Image.open(io.BytesIO(content))
    assert image.format == "JPEG"
    return image.size


def files_under(media_dir):
    return sorted(p.name for p in media_dir.rglob("*") if p.is_file())


@pytest.fixture
def bedroom(client):
    return client.post("/api/locations", json={"name": "Bedroom"}).json()


@pytest.fixture
def torch(client, bedroom):
    return client.post("/api/items", json={"name": "Torch", "location_id": bedroom["id"]}).json()


# ---------- locations ----------


def test_location_without_photo_has_no_urls(bedroom):
    assert bedroom["has_photo"] is False
    assert bedroom["photo_url"] is None and bedroom["thumb_url"] is None


def test_location_photo_upload_creates_full_and_thumb(client, bedroom, media_dir):
    res = upload(client, f"/api/locations/{bedroom['id']}/photo", picture((3000, 2000)))
    assert res.status_code == 200
    body = res.json()
    assert body["has_photo"] is True
    assert body["thumb_url"].startswith(f"/api/locations/{bedroom['id']}/thumb?v=")

    full = client.get(body["photo_url"])
    assert full.status_code == 200 and full.headers["content-type"] == "image/jpeg"
    assert max(jpeg_size(full.content)) == 1600  # big phone photos are shrunk
    thumb = client.get(body["thumb_url"])
    assert jpeg_size(thumb.content) == (160, 160)  # square crop
    assert "immutable" in full.headers["cache-control"]
    assert len(files_under(media_dir)) == 2


def test_replacing_location_photo_removes_old_files_and_changes_url(client, bedroom, media_dir):
    url = f"/api/locations/{bedroom['id']}/photo"
    first = upload(client, url, picture()).json()
    second = upload(client, url, picture(color=(0, 0, 255))).json()
    assert first["thumb_url"] != second["thumb_url"]
    assert len(files_under(media_dir)) == 2


def test_remove_location_photo(client, bedroom, media_dir):
    url = f"/api/locations/{bedroom['id']}/photo"
    upload(client, url, picture())
    res = client.delete(url)
    assert res.status_code == 200 and res.json()["has_photo"] is False
    assert files_under(media_dir) == []
    assert client.get(url).status_code == 404


def test_deleting_a_location_removes_its_photo_files(client, bedroom, media_dir):
    upload(client, f"/api/locations/{bedroom['id']}/photo", picture())
    assert client.delete(f"/api/locations/{bedroom['id']}").status_code == 204
    assert files_under(media_dir) == []


def test_photo_of_unknown_location_is_404(client):
    assert upload(client, "/api/locations/999/photo", picture()).status_code == 404
    assert client.get("/api/locations/999/thumb").status_code == 404


# ---------- validation / normalising ----------


def test_non_image_upload_is_rejected_with_plain_message(client, bedroom, media_dir):
    res = upload(client, f"/api/locations/{bedroom['id']}/photo", b"not a picture", "x.txt", "text/plain")
    assert res.status_code == 422
    assert "not a picture" in res.json()["detail"]
    assert files_under(media_dir) == []


def test_empty_upload_is_rejected(client, bedroom):
    assert upload(client, f"/api/locations/{bedroom['id']}/photo", b"").status_code == 422


def test_oversized_upload_is_rejected(client, bedroom, monkeypatch):
    from app.services import photos

    monkeypatch.setattr(photos, "MAX_UPLOAD_BYTES", 100)
    res = upload(client, f"/api/locations/{bedroom['id']}/photo", picture((400, 400)))
    assert res.status_code == 413


def test_exif_rotation_is_applied(client, bedroom):
    # Stored sideways (200x100) with "rotate 90" flag -> should come out upright (100x200).
    data = picture((200, 100), fmt="JPEG", orientation=6)
    body = upload(client, f"/api/locations/{bedroom['id']}/photo", data, "p.jpg", "image/jpeg").json()
    assert jpeg_size(client.get(body["photo_url"]).content) == (100, 200)


def test_png_with_transparency_is_accepted(client, bedroom):
    buffer = io.BytesIO()
    Image.new("RGBA", (50, 50), (0, 0, 0, 0)).save(buffer, format="PNG")
    assert upload(client, f"/api/locations/{bedroom['id']}/photo", buffer.getvalue()).status_code == 200


# ---------- items ----------


def test_item_photos_first_one_is_the_thumbnail(client, torch):
    assert torch["photos"] == [] and torch["thumb_url"] is None
    first = upload(client, f"/api/items/{torch['id']}/photos", picture()).json()
    second = upload(client, f"/api/items/{torch['id']}/photos", picture(color=(0, 0, 255))).json()
    assert len(second["photos"]) == 2
    assert second["has_photo"] is True
    assert second["thumb_url"] == first["photos"][0]["thumb_url"]
    photo = second["photos"][1]
    assert client.get(photo["url"]).status_code == 200
    assert jpeg_size(client.get(photo["thumb_url"]).content) == (160, 160)


def test_item_photos_show_up_in_lists_too(client, bedroom, torch):
    upload(client, f"/api/items/{torch['id']}/photos", picture())
    listed = client.get("/api/items").json()[0]
    assert listed["has_photo"] is True and listed["thumb_url"]
    in_place = client.get(f"/api/locations/{bedroom['id']}/items").json()[0]
    assert in_place["thumb_url"] == listed["thumb_url"]


def test_delete_single_item_photo(client, torch, media_dir):
    one = upload(client, f"/api/items/{torch['id']}/photos", picture()).json()
    two = upload(client, f"/api/items/{torch['id']}/photos", picture()).json()
    assert client.delete(f"/api/photos/{one['photos'][0]['id']}").status_code == 204
    left = client.get(f"/api/items/{torch['id']}").json()["photos"]
    assert [p["id"] for p in left] == [two["photos"][1]["id"]]
    assert len(files_under(media_dir)) == 2


def test_deleting_an_item_removes_photos_and_files(client, torch, media_dir):
    upload(client, f"/api/items/{torch['id']}/photos", picture())
    upload(client, f"/api/items/{torch['id']}/photos", picture())
    assert client.delete(f"/api/items/{torch['id']}").status_code == 204
    assert files_under(media_dir) == []


def test_item_photo_limit(client, torch, monkeypatch):
    from app.routers import items

    monkeypatch.setattr(items, "MAX_PHOTOS_PER_ITEM", 2)
    url = f"/api/items/{torch['id']}/photos"
    assert upload(client, url, picture()).status_code == 201
    assert upload(client, url, picture()).status_code == 201
    assert upload(client, url, picture()).status_code == 409


def test_unknown_photo_and_item_are_404(client):
    assert client.get("/api/photos/999").status_code == 404
    assert client.delete("/api/photos/999").status_code == 404
    assert upload(client, "/api/items/999/photos", picture()).status_code == 404
