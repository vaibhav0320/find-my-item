import io

from PIL import Image


def _patterned_png(size=(2400, 1800)) -> bytes:
    """Create a non-uniform RGB image so JPEG quality measurably changes byte size."""
    img = Image.effect_mandelbrot(size, (-2.0, -1.5, 1.0, 1.5), 32).convert("RGB")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_default_settings_and_update_map_zoom_and_photos(client):
    res = client.get("/api/settings")
    assert res.status_code == 200
    assert res.json() == {
        "map_max_zoom": 2.5,
        "photo_max_px": 1600,
        "photo_quality": 85,
    }

    # Partial update: max zoom to 3.25x leaves photo settings at defaults
    patched = client.patch("/api/settings", json={"map_max_zoom": 3.25})
    assert patched.status_code == 200
    assert patched.json() == {
        "map_max_zoom": 3.25,
        "photo_max_px": 1600,
        "photo_quality": 85,
    }

    # Partial update: photo_max_px & photo_quality leave map_max_zoom intact
    photo_cfg = client.patch(
        "/api/settings",
        json={"photo_max_px": 800, "photo_quality": 65},
    )
    assert photo_cfg.status_code == 200
    assert photo_cfg.json() == {
        "map_max_zoom": 3.25,
        "photo_max_px": 800,
        "photo_quality": 65,
    }

    # Persists across GET
    again = client.get("/api/settings")
    assert again.status_code == 200
    assert again.json() == {
        "map_max_zoom": 3.25,
        "photo_max_px": 800,
        "photo_quality": 65,
    }

    # Can set map_max_zoom to 1.0 (zoom off / fit-only)
    off = client.patch("/api/settings", json={"map_max_zoom": 1.0})
    assert off.status_code == 200
    assert off.json()["map_max_zoom"] == 1.0


def test_settings_rejects_invalid_values(client):
    assert client.patch("/api/settings", json={"map_max_zoom": 0.75}).status_code == 422
    assert client.patch("/api/settings", json={"map_max_zoom": 5.0}).status_code == 422
    assert client.patch("/api/settings", json={"map_max_zoom": None}).status_code == 422

    assert client.patch("/api/settings", json={"photo_max_px": 400}).status_code == 422
    assert client.patch("/api/settings", json={"photo_max_px": 3000}).status_code == 422
    assert client.patch("/api/settings", json={"photo_max_px": None}).status_code == 422

    assert client.patch("/api/settings", json={"photo_quality": 30}).status_code == 422
    assert client.patch("/api/settings", json={"photo_quality": 99}).status_code == 422
    assert client.patch("/api/settings", json={"photo_quality": None}).status_code == 422


def test_photo_settings_apply_to_location_and_item_uploads(client):
    room = client.post("/api/locations", json={"name": "Study"}).json()
    item = client.post(
        "/api/items",
        json={"name": "Camera lens", "location_id": room["id"]},
    ).json()
    raw_png = _patterned_png((2400, 1800))

    # Configure compact 800px size + high 92% quality
    assert (
        client.patch(
            "/api/settings",
            json={"photo_max_px": 800, "photo_quality": 92},
        ).status_code
        == 200
    )
    loc_res = client.post(
        f"/api/locations/{room['id']}/photo",
        files={"file": ("study.png", raw_png, "image/png")},
    )
    assert loc_res.status_code == 200
    high_q_bytes = client.get(loc_res.json()["photo_url"]).content
    with Image.open(io.BytesIO(high_q_bytes)) as img:
        assert img.size == (800, 600)
    thumb_bytes = client.get(loc_res.json()["thumb_url"]).content
    with Image.open(io.BytesIO(thumb_bytes)) as timg:
        assert timg.size == (160, 160)

    # Lower quality to 55% at the same 800px size -> item upload shrinks further in bytes
    assert (
        client.patch(
            "/api/settings",
            json={"photo_max_px": 800, "photo_quality": 55},
        ).status_code
        == 200
    )
    item_res = client.post(
        f"/api/items/{item['id']}/photos",
        files={"file": ("lens.png", raw_png, "image/png")},
    )
    assert item_res.status_code == 201
    low_q_bytes = client.get(item_res.json()["photos"][0]["url"]).content
    with Image.open(io.BytesIO(low_q_bytes)) as img:
        assert img.size == (800, 600)
    assert len(low_q_bytes) < len(high_q_bytes)
