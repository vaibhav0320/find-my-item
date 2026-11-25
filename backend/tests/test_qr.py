import pytest

from app.config import settings

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


@pytest.fixture(autouse=True)
def public_urls(monkeypatch):
    monkeypatch.setattr(settings, "public_api_url", "http://192.168.1.20:8000/")
    monkeypatch.setattr(settings, "public_frontend_url", "http://192.168.1.20:8080")


def make(client, name, parent_id=None, **extra):
    return client.post(
        "/api/locations", json={"name": name, "parent_id": parent_id, **extra}
    ).json()


def test_location_exposes_qr_and_scan_urls(client):
    bed = make(client, "Bedroom")
    assert bed["qr_url"] == f"/api/locations/{bed['id']}/qr.png"
    # The QR carries /l/<code> without an IP, so IP changes and data loss do not break printed labels.
    assert bed["scan_url"] == f"/l/{bed['code']}"
    assert "//l/" not in bed["scan_url"]


def test_qr_png_is_an_image(client):
    bed = make(client, "Bedroom")
    res = client.get(f"/api/locations/{bed['id']}/qr.png")
    assert res.status_code == 200
    assert res.headers["content-type"] == "image/png"
    assert res.content.startswith(PNG_MAGIC)


def test_qr_box_size_changes_image_and_is_validated(client):
    bed = make(client, "Bedroom")
    small = client.get(f"/api/locations/{bed['id']}/qr.png", params={"box_size": 5}).content
    big = client.get(f"/api/locations/{bed['id']}/qr.png", params={"box_size": 20}).content
    assert len(big) > len(small)
    assert client.get(f"/api/locations/{bed['id']}/qr.png", params={"box_size": 99}).status_code == 422


def test_qr_for_unknown_location_is_404(client):
    assert client.get("/api/locations/999/qr.png").status_code == 404


def test_scan_link_redirects_to_frontend_page(client):
    bed = make(client, "Bedroom")
    res = client.get(f"/l/{bed['code']}", follow_redirects=False)
    assert res.status_code == 302
    assert res.headers["location"] == f"http://192.168.1.20:8080/location.html?id={bed['id']}"


def test_old_token_labels_still_work(client):
    from sqlmodel import select

    from app.database import get_session
    from app.main import app
    from app.models import Location

    bed = make(client, "Bedroom")
    session = next(app.dependency_overrides[get_session]())
    token = session.exec(select(Location.qr_token).where(Location.id == bed["id"])).one()
    res = client.get(f"/l/{token}", follow_redirects=False)
    assert res.status_code == 302
    assert res.headers["location"].endswith(f"/location.html?id={bed['id']}")
    assert client.get(f"/api/locations/by-token/{token}").json()["id"] == bed["id"]


def test_code_lookup_is_case_insensitive_and_by_token_endpoint_takes_codes(client):
    bed = make(client, "Bedroom")
    assert client.get("/api/locations/by-token/bed").json()["id"] == bed["id"]
    assert client.get("/l/bed", follow_redirects=False).status_code == 302


def test_unknown_code_sends_phone_to_restore_page(client):
    res = client.get("/l/BED-1.1", follow_redirects=False)
    assert res.status_code == 302
    assert res.headers["location"] == "http://192.168.1.20:8080/restore.html?code=BED-1.1"
    # an unknown old-style token cannot be rebuilt: no restore page, just a 404
    assert client.get("/l/0123456789ab", follow_redirects=False).status_code == 404


def test_unknown_scan_token_is_404(client):
    assert client.get("/l/doesnotexist", follow_redirects=False).status_code == 404


def test_each_location_has_its_own_token(client):
    bed = make(client, "Bedroom")
    loft = make(client, "Loft", bed["id"], position="Loft")
    assert bed["scan_url"] != loft["scan_url"]
