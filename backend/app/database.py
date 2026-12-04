from collections.abc import Iterator

from sqlalchemy import inspect, text
from sqlmodel import Session, SQLModel, create_engine

from .config import DATA_DIR, MEDIA_DIR, settings

DATA_DIR.mkdir(parents=True, exist_ok=True)
MEDIA_DIR.mkdir(parents=True, exist_ok=True)

_connect_args = (
    {"check_same_thread": False} if settings.database_url.startswith("sqlite") else {}
)
engine = create_engine(settings.database_url, connect_args=_connect_args)


def ensure_location_columns(target_engine) -> None:
    """Add newer optional columns to an existing SQLite database without losing data."""
    inspector = inspect(target_engine)
    if "location" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("location")}
    wanted = {
        "map_row": "INTEGER",
        "map_col": "INTEGER",
        "floor_id": "INTEGER",
        "plan_unplaced": "INTEGER DEFAULT 0",
        "plan_x": "INTEGER",
        "plan_y": "INTEGER",
        "plan_w": "INTEGER",
        "plan_h": "INTEGER",
        "plan_rot": "INTEGER",
        "door_side": "VARCHAR",
        "door_offset": "INTEGER",
        "doors_json": "TEXT",
    }
    with target_engine.begin() as conn:
        for col_name, col_type in wanted.items():
            if col_name not in existing:
                conn.execute(text(f"ALTER TABLE location ADD COLUMN {col_name} {col_type}"))


def ensure_floor_columns(target_engine) -> None:
    """Add newer optional columns to an existing Floor table without losing data."""
    inspector = inspect(target_engine)
    if "floor" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("floor")}
    wanted = {
        "stairs_json": "TEXT",
    }
    with target_engine.begin() as conn:
        for col_name, col_type in wanted.items():
            if col_name not in existing:
                conn.execute(text(f"ALTER TABLE floor ADD COLUMN {col_name} {col_type}"))


def ensure_appconfig_columns(target_engine) -> None:
    """Add newer optional columns to an existing AppConfig table without losing data."""
    inspector = inspect(target_engine)
    if "appconfig" not in inspector.get_table_names():
        return
    existing = {col["name"] for col in inspector.get_columns("appconfig")}
    wanted = {
        "map_max_zoom": "REAL DEFAULT 2.5",
        "photo_max_px": "INTEGER DEFAULT 1600",
        "photo_quality": "INTEGER DEFAULT 85",
    }
    with target_engine.begin() as conn:
        for col_name, col_type in wanted.items():
            if col_name not in existing:
                conn.execute(text(f"ALTER TABLE appconfig ADD COLUMN {col_name} {col_type}"))


def ensure_item_nullable_location(target_engine) -> None:
    """Allow adhoc items without a place (`location_id IS NULL`) on older SQLite databases."""
    inspector = inspect(target_engine)
    if "item" not in inspector.get_table_names():
        return
    loc_col = next((c for c in inspector.get_columns("item") if c["name"] == "location_id"), None)
    if loc_col is None or loc_col.get("nullable", True):
        return
    if not str(target_engine.url).startswith("sqlite"):
        with target_engine.begin() as conn:
            conn.execute(text("ALTER TABLE item ALTER COLUMN location_id DROP NOT NULL"))
        return

    item_cols = {c["name"] for c in inspector.get_columns("item")}
    has_home_id = "home_id" in item_cols
    raw_conn = target_engine.raw_connection()
    try:
        cur = raw_conn.cursor()
        fk_row = cur.execute("PRAGMA foreign_keys").fetchone()
        fk_was_on = bool(fk_row and fk_row[0])
        if fk_was_on:
            cur.execute("PRAGMA foreign_keys=OFF")
        cur.execute("BEGIN")
        cur.execute(
            """
            CREATE TABLE item__new (
                id INTEGER NOT NULL PRIMARY KEY,
                home_id INTEGER,
                name VARCHAR NOT NULL,
                description VARCHAR,
                quantity INTEGER NOT NULL,
                tags VARCHAR NOT NULL,
                location_id INTEGER REFERENCES location (id),
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL
            )
            """
        )
        home_select = "home_id" if has_home_id else "NULL"
        cur.execute(
            f"""
            INSERT INTO item__new (id, home_id, name, description, quantity, tags, location_id, created_at, updated_at)
            SELECT id, {home_select}, name, description, quantity, tags, location_id, created_at, updated_at FROM item
            """
        )
        cur.execute("DROP TABLE item")
        cur.execute("ALTER TABLE item__new RENAME TO item")
        cur.execute("CREATE INDEX IF NOT EXISTS ix_item_name ON item (name)")
        cur.execute("CREATE INDEX IF NOT EXISTS ix_item_location_id ON item (location_id)")
        raw_conn.commit()
        if fk_was_on:
            cur.execute("PRAGMA foreign_keys=ON")
    except Exception:
        raw_conn.rollback()
        raise
    finally:
        raw_conn.close()


def ensure_home_columns(target_engine) -> None:
    """Add Home table and home_id columns; backfill existing rows into default home id=1."""
    inspector = inspect(target_engine)
    names = set(inspector.get_table_names())
    with target_engine.begin() as conn:
        if "home" not in names:
            conn.execute(
                text(
                    """
                    CREATE TABLE home (
                        id INTEGER NOT NULL PRIMARY KEY,
                        name VARCHAR NOT NULL,
                        created_at DATETIME NOT NULL
                    )
                    """
                )
            )
            conn.execute(
                text("INSERT INTO home (id, name, created_at) VALUES (1, 'My home', datetime('now'))")
            )
        else:
            row = conn.execute(text("SELECT COUNT(*) FROM home")).scalar()
            if row == 0:
                conn.execute(
                    text("INSERT INTO home (id, name, created_at) VALUES (1, 'My home', datetime('now'))")
                )
        if "location" in names:
            existing = {col["name"] for col in inspector.get_columns("location")}
            if "home_id" not in existing:
                conn.execute(text("ALTER TABLE location ADD COLUMN home_id INTEGER"))
                conn.execute(text("UPDATE location SET home_id = 1 WHERE home_id IS NULL"))
        if "floor" in names:
            existing = {col["name"] for col in inspector.get_columns("floor")}
            if "home_id" not in existing:
                conn.execute(text("ALTER TABLE floor ADD COLUMN home_id INTEGER"))
                conn.execute(text("UPDATE floor SET home_id = 1 WHERE home_id IS NULL"))
        if "item" in names:
            existing = {col["name"] for col in inspector.get_columns("item")}
            if "home_id" not in existing:
                conn.execute(text("ALTER TABLE item ADD COLUMN home_id INTEGER"))
                conn.execute(
                    text(
                        """
                        UPDATE item SET home_id = 1
                        WHERE home_id IS NULL
                        """
                    )
                )


def init_db() -> None:
    from . import models  # noqa: F401  (registers tables)

    SQLModel.metadata.create_all(engine)
    ensure_location_columns(engine)
    ensure_floor_columns(engine)
    ensure_appconfig_columns(engine)
    ensure_item_nullable_location(engine)
    ensure_home_columns(engine)


def get_session() -> Iterator[Session]:
    with Session(engine) as session:
        yield session
