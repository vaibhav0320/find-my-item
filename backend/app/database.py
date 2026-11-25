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


def init_db() -> None:
    from . import models  # noqa: F401  (registers tables)

    SQLModel.metadata.create_all(engine)
    ensure_location_columns(engine)
    ensure_floor_columns(engine)


def get_session() -> Iterator[Session]:
    with Session(engine) as session:
        yield session
