"""Multiple homes under one household."""

from sqlalchemy import text
from sqlmodel import create_engine

from app.database import ensure_home_columns


def test_list_and_create_home(client):
    rows = client.get("/api/homes").json()
    assert len(rows) >= 1
    assert rows[0]["name"] == "My home"

    created = client.post("/api/homes", json={"name": "Beach house"}).json()
    assert created["name"] == "Beach house"
    names = [h["name"] for h in client.get("/api/homes").json()]
    assert "Beach house" in names


def test_locations_scoped_by_home(client):
    beach = client.post("/api/homes", json={"name": "Mountain"}).json()
    hid = beach["id"]
    room = client.post("/api/locations", json={"name": "Shed", "home_id": hid}).json()
    assert room["home_id"] == hid

    all_in_beach = client.get("/api/locations", params={"home_id": hid}).json()
    assert any(l["id"] == room["id"] for l in all_in_beach)
    default_only = client.get("/api/locations", params={"home_id": 1}).json()
    assert all(l["home_id"] == 1 for l in default_only if l["kind"] == "room")


def test_cross_home_move_unplaced(client):
    beach = client.post("/api/homes", json={"name": "City flat"}).json()
    room = client.post("/api/locations", json={"name": "Hall", "home_id": 1}).json()
    item = client.post(
        "/api/items",
        json={"name": "Passport", "location_id": room["id"], "home_id": 1},
    ).json()

    moved = client.post(
        "/api/items/move",
        json={"item_ids": [item["id"]], "location_id": None, "home_id": beach["id"]},
    ).json()
    assert moved[0]["home_id"] == beach["id"]
    assert moved[0]["location_id"] is None


def test_search_filter_by_home(client):
    client.post("/api/homes", json={"name": "Filter home"})
    r1 = client.post("/api/locations", json={"name": "Alpha Room", "home_id": 1}).json()
    client.post("/api/items", json={"name": "Alpha mug", "location_id": r1["id"], "home_id": 1})

    all_hits = client.get("/api/search", params={"q": "alpha"}).json()
    assert all_hits["item_total"] >= 1

    scoped = client.get("/api/search", params={"q": "alpha", "home_id": 1}).json()
    assert scoped["item_total"] >= 1
    assert all(i["home_id"] == 1 for i in scoped["items"])


def test_legacy_db_gets_default_home(tmp_path):
    from app.database import ensure_item_nullable_location

    db_file = tmp_path / "legacy.db"
    eng = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    with eng.begin() as conn:
        conn.execute(
            text(
                """
                CREATE TABLE location (
                    id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, kind VARCHAR NOT NULL,
                    parent_id INTEGER, code VARCHAR NOT NULL UNIQUE, qr_token VARCHAR NOT NULL UNIQUE,
                    created_at DATETIME NOT NULL
                )
                """
            )
        )
        conn.execute(
            text(
                "INSERT INTO location (id, name, kind, code, qr_token, created_at) "
                "VALUES (1, 'Bed', 'room', 'BED', 'tok123', '2026-01-01')"
            )
        )
        conn.execute(
            text(
                """
                CREATE TABLE floor (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, level INTEGER NOT NULL)
                """
            )
        )
        conn.execute(text("INSERT INTO floor (id, name, level) VALUES (1, 'Ground', 0)"))
        conn.execute(
            text(
                """
                CREATE TABLE item (
                    id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, description VARCHAR,
                    quantity INTEGER NOT NULL, tags VARCHAR NOT NULL,
                    location_id INTEGER, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL
                )
                """
            )
        )

    ensure_home_columns(eng)
    ensure_item_nullable_location(eng)
    with eng.begin() as conn:
        assert conn.execute(text("SELECT name FROM home WHERE id = 1")).scalar() == "My home"
        assert conn.execute(text("SELECT home_id FROM location WHERE id = 1")).scalar() == 1
        assert conn.execute(text("SELECT home_id FROM floor WHERE id = 1")).scalar() == 1