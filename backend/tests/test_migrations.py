"""Databases made before shared homes get upgraded in place."""

from pathlib import Path

from sqlalchemy import create_engine, inspect, text
from sqlmodel import SQLModel

from app import migrations
from app.config import settings


def old_database(media: Path):
    eng = create_engine("sqlite://", poolclass=__import__("sqlalchemy").pool.StaticPool)
    with eng.begin() as c:
        c.execute(text('CREATE TABLE "user" (id INTEGER PRIMARY KEY, email TEXT, password_hash TEXT, token_version INTEGER DEFAULT 0, quota_mb INTEGER, is_admin BOOLEAN DEFAULT 0, disabled BOOLEAN DEFAULT 0, created_at TEXT, last_login TEXT)'))
        c.execute(text("INSERT INTO \"user\" (id, email, password_hash, is_admin, disabled) VALUES (1, 'a@b.c', 'x', 1, 0), (2, 'd@e.f', 'x', 0, 0)"))
        c.execute(text("CREATE TABLE home (id INTEGER PRIMARY KEY, owner_id INTEGER, name TEXT, created_at TEXT)"))
        c.execute(text("INSERT INTO home VALUES (1, 1, 'My home', '2026-01-01'), (2, 2, 'Flat', '2026-01-01')"))
        c.execute(text("CREATE TABLE floor (id INTEGER PRIMARY KEY, owner_id INTEGER, home_id INTEGER, name TEXT, level INTEGER, stairs_x INTEGER, stairs_y INTEGER, stairs_json TEXT)"))
        c.execute(text(
            "CREATE TABLE location (id INTEGER PRIMARY KEY, owner_id INTEGER, home_id INTEGER, name TEXT, kind TEXT, parent_id INTEGER,"
            " code TEXT, type TEXT, position TEXT, hint TEXT, photo_path TEXT, photo_bytes INTEGER DEFAULT 0, plan_unplaced BOOLEAN NOT NULL DEFAULT 0, qr_token TEXT, created_at TEXT NOT NULL DEFAULT '2026-01-01', model_id INTEGER, public_model_id INTEGER)"
        ))
        c.execute(text("CREATE UNIQUE INDEX ix_location_code ON location (code)"))
        c.execute(text("CREATE UNIQUE INDEX ix_location_qr_token ON location (qr_token)"))
        c.execute(text(
            "INSERT INTO location (id, owner_id, home_id, name, kind, parent_id, code, photo_path, qr_token) VALUES"
            " (1, 1, 1, 'Bedroom', 'room', NULL, 'BED', 'u1/locations/1-x.jpg', 't1'),"
            " (2, 1, NULL, 'Wardrobe', 'container', 1, 'BED-1', NULL, 't2'),"
            " (3, 2, NULL, 'Hall', 'room', NULL, 'HAL', NULL, 't3')"
        ))
        c.execute(text("CREATE TABLE item (id INTEGER PRIMARY KEY, owner_id INTEGER, home_id INTEGER, name TEXT, description TEXT, quantity INTEGER, tags TEXT, location_id INTEGER, created_at TEXT, updated_at TEXT)"))
        c.execute(text("INSERT INTO item (id, owner_id, home_id, name, location_id) VALUES (1, 1, NULL, 'Passport', 2)"))
        c.execute(text("CREATE TABLE photo (id INTEGER PRIMARY KEY, owner_id INTEGER, item_id INTEGER, file_path TEXT, bytes INTEGER, created_at TEXT)"))
        c.execute(text("INSERT INTO photo (id, owner_id, item_id, file_path, bytes) VALUES (1, 1, 1, 'u1/items/1-x.jpg', 10)"))
    for rel in ("u1/items/1-x.jpg", "u1/items/1-x.thumb.jpg", "u1/locations/1-x.jpg"):
        path = media / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"jpg")
    return eng


def test_old_layout_is_upgraded(media_dir):
    eng = old_database(media_dir)
    SQLModel.metadata.create_all(eng)  # what start-up does first
    migrations.upgrade(eng)
    with eng.connect() as c:
        q = lambda sql: c.execute(text(sql)).all()  # noqa: E731
        assert q('SELECT email, is_superadmin FROM "user" ORDER BY id') == [("a@b.c", 1), ("d@e.f", 0)]
        assert q("SELECT home_id, user_id, role FROM homemember ORDER BY home_id") == [(1, 1, "admin"), (2, 2, "admin")]
        assert q("SELECT id, home_id FROM location ORDER BY id") == [(1, 1), (2, 1), (3, 2)]
        assert q("SELECT home_id FROM item") == [(1,)]
        assert q("SELECT home_id, file_path FROM photo") == [(1, "h1/items/1-x.jpg")]
        assert q("SELECT photo_path FROM location WHERE id = 1") == [("h1/locations/1-x.jpg",)]
        assert q("SELECT home_id, name FROM floor ORDER BY home_id") == [(1, "Ground floor"), (2, "Ground floor")]
        # the same code may now exist in two homes
        c.close()
    with eng.begin() as c:
        c.execute(text("INSERT INTO location (owner_id, home_id, name, kind, code, qr_token, photo_bytes, plan_unplaced, created_at) VALUES (2, 2, 'Bed', 'room', 'BED', 'zz', 0, 0, '2026-01-01')"))
    assert (media_dir / "h1/items/1-x.jpg").is_file()
    assert (media_dir / "h1/items/1-x.thumb.jpg").is_file()
    assert not (media_dir / "u1").exists()


def test_old_places_get_a_height_column(media_dir):
    eng = old_database(media_dir)
    SQLModel.metadata.create_all(eng)
    migrations.upgrade(eng)
    with eng.connect() as c:
        assert c.execute(text("SELECT plan_height FROM location")).all() == [(None,), (None,), (None,)]


def test_upgrade_twice_changes_nothing(media_dir):
    eng = old_database(media_dir)
    SQLModel.metadata.create_all(eng)
    migrations.upgrade(eng)
    migrations.upgrade(eng)
    with eng.connect() as c:
        assert c.execute(text("SELECT count(*) FROM homemember")).scalar() == 2
        assert c.execute(text("SELECT count(*) FROM floor")).scalar() == 2
    assert "is_admin" not in {col["name"] for col in inspect(eng).get_columns("user")}


def test_members_and_users_from_before_invitations_get_their_new_columns():
    eng = create_engine("sqlite://")
    with eng.begin() as c:
        c.execute(text('CREATE TABLE "user" (id INTEGER PRIMARY KEY, email TEXT)'))
        c.execute(text("CREATE TABLE homemember (id INTEGER PRIMARY KEY, home_id INTEGER, user_id INTEGER, email TEXT, role TEXT)"))
        c.execute(text("INSERT INTO homemember (home_id, user_id, email, role) VALUES (1, 1, 'a@b.c', 'admin')"))
    migrations.ensure_user_columns(eng)
    migrations.ensure_member_columns(eng)
    migrations.ensure_member_columns(eng)  # harmless the second time
    assert "default_home_id" in {c["name"] for c in inspect(eng).get_columns("user")}
    with eng.connect() as c:
        assert c.execute(text("SELECT status FROM homemember")).all() == [("active",)]
