from collections.abc import Iterator
from datetime import datetime
from pathlib import Path

from sqlalchemy import inspect
from sqlmodel import Session, SQLModel, create_engine

from . import migrations
from . import scope  # noqa: F401  (registers the per-user query filter on every Session)
from .config import DATA_DIR, MEDIA_DIR, settings

DATA_DIR.mkdir(parents=True, exist_ok=True)
MEDIA_DIR.mkdir(parents=True, exist_ok=True)

_connect_args = (
    {"check_same_thread": False} if settings.database_url.startswith("sqlite") else {}
)
engine = create_engine(settings.database_url, connect_args=_connect_args)


def archive_legacy_sqlite(db_path: Path, media_dir: Path) -> Path | None:
    """Move a pre-accounts database (and its photos) aside so the app can start fresh.

    Databases made before user accounts existed have a `location` table but no `user` table. Their
    rows have no owner, so they cannot be shown to anyone. Nothing is deleted: the files are renamed
    to `<name>.legacy-<date>` (kept next to the originals) and a new empty database is created.
    Returns the archived database path, or None when there was nothing to archive.
    """
    if not db_path.is_file():
        return None
    probe = create_engine(f"sqlite:///{db_path}")
    try:
        tables = set(inspect(probe).get_table_names())
    finally:
        probe.dispose()
    if "location" not in tables or "user" in tables:
        return None
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    archived = db_path.with_name(f"{db_path.name}.legacy-{stamp}")
    db_path.rename(archived)
    for suffix in ("-wal", "-shm"):
        side = db_path.with_name(db_path.name + suffix)
        if side.exists():
            side.rename(archived.with_name(archived.name + suffix))
    if media_dir.is_dir() and any(media_dir.iterdir()):
        media_dir.rename(media_dir.with_name(f"{media_dir.name}.legacy-{stamp}"))
    media_dir.mkdir(parents=True, exist_ok=True)
    return archived


def _sqlite_file() -> Path | None:
    url = engine.url
    if url.get_backend_name() != "sqlite" or not url.database or url.database == ":memory:":
        return None
    return Path(url.database)


def init_db() -> None:
    from . import models  # noqa: F401  (registers tables)

    db_file = _sqlite_file()
    if db_file is not None:
        engine.dispose()
        archive_legacy_sqlite(db_file, Path(settings.media_dir))
    SQLModel.metadata.create_all(engine)
    migrations.upgrade(engine)


def get_db() -> Iterator[Session]:
    """A plain database session with NO user filter (sign-up, login, and other pre-login routes)."""
    with Session(engine) as session:
        yield session
