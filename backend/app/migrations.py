"""One-time upgrades for databases made by older versions (all safe to run again).

`SQLModel.create_all` only creates missing tables, so changes to existing tables live here:

* `user.is_admin` became `user.is_superadmin` (the site administrator).
* Homes can be shared: every home owner becomes that home's first administrator (`HomeMember`), every
  row inside a home carries its `home_id` (including photos), each home has a floor, and place codes
  are unique per home instead of across the whole account.
* Photo files moved from one folder per account (`u<id>/`) to one folder per home (`h<id>/`), so
  handing a home to someone else (or deleting an account) never touches another person's files.
"""

from __future__ import annotations

import logging
from pathlib import Path

from sqlalchemy import inspect, text
from sqlmodel import Session, select

from .config import settings
from .models import Floor, Home, HomeMember, Location, User
from .services.photos import move_files

log = logging.getLogger("fmi.migrations")


def _columns(bind, table: str) -> set[str]:
    inspector = inspect(bind)
    if table not in inspector.get_table_names():
        return set()
    return {col["name"] for col in inspector.get_columns(table)}


def ensure_user_columns(bind) -> None:
    """`user`: rename is_admin -> is_superadmin, and add columns newer versions expect."""
    have = _columns(bind, "user")
    if not have:
        return
    with bind.begin() as conn:
        if "is_admin" in have and "is_superadmin" not in have:
            conn.exec_driver_sql('ALTER TABLE "user" RENAME COLUMN is_admin TO is_superadmin')
            have = (have - {"is_admin"}) | {"is_superadmin"}
        for name, ddl in (
            ("is_superadmin", "BOOLEAN NOT NULL DEFAULT 0"),
            ("disabled", "BOOLEAN NOT NULL DEFAULT 0"),
            ("default_home_id", "INTEGER"),
        ):
            if name not in have:
                conn.exec_driver_sql(f'ALTER TABLE "user" ADD COLUMN {name} {ddl}')


def ensure_member_columns(bind) -> None:
    """`homemember`: invitations have a status; every row that already exists is an active member."""
    have = _columns(bind, "homemember")
    if have and "status" not in have:
        with bind.begin() as conn:
            conn.exec_driver_sql("ALTER TABLE homemember ADD COLUMN status VARCHAR NOT NULL DEFAULT 'active'")


def ensure_location_model_columns(bind) -> None:
    """`location`: the optional uploaded 3D look (`model_id` = private model, `public_model_id` = library model)."""
    have = _columns(bind, "location")
    if not have:
        return
    with bind.begin() as conn:
        for name in ("model_id", "public_model_id"):
            if name not in have:
                conn.exec_driver_sql(f"ALTER TABLE location ADD COLUMN {name} INTEGER")
                conn.exec_driver_sql(f"CREATE INDEX IF NOT EXISTS ix_location_{name} ON location ({name})")


def ensure_location_shape_columns(bind) -> None:
    """`location`: cut-out pieces and partition walls of a room (both empty for plain rectangles)."""
    have = _columns(bind, "location")
    if not have:
        return
    with bind.begin() as conn:
        for name in ("cuts_json", "walls_json"):
            if name not in have:
                conn.exec_driver_sql(f"ALTER TABLE location ADD COLUMN {name} VARCHAR")


def ensure_location_height_column(bind) -> None:
    """`location`: how tall furniture is drawn on the map (empty = normal height)."""
    have = _columns(bind, "location")
    if have and "plan_height" not in have:
        with bind.begin() as conn:
            conn.exec_driver_sql("ALTER TABLE location ADD COLUMN plan_height INTEGER")


def _ensure_photo_home_column(bind) -> None:
    have = _columns(bind, "photo")
    if have and "home_id" not in have:
        with bind.begin() as conn:
            conn.exec_driver_sql("ALTER TABLE photo ADD COLUMN home_id INTEGER REFERENCES home(id)")
            conn.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_photo_home_id ON photo (home_id)")


def _location_code_unique_per_account(bind) -> bool:
    """True while `location.code` is still unique on its own (the pre-sharing layout)."""
    inspector = inspect(bind)
    if "location" not in inspector.get_table_names():
        return False
    for index in inspector.get_indexes("location"):
        if index.get("unique") and index["column_names"] == ["code"]:
            return True
    for constraint in inspector.get_unique_constraints("location"):
        if constraint["column_names"] == ["code"]:
            return True
    return False


def _rebuild_location_table(bind) -> None:
    """Give `location` its (home_id, code) uniqueness. Rebuilt without renaming, so no foreign key is rewritten."""
    cols = sorted(_columns(bind, "location") & {c.name for c in Location.__table__.columns})
    names = ", ".join(f'"{c}"' for c in cols)
    with bind.begin() as conn:
        conn.exec_driver_sql(f"CREATE TABLE location_backup AS SELECT {names} FROM location")
        conn.exec_driver_sql("DROP TABLE location")
        Location.__table__.create(conn)
        conn.exec_driver_sql(f"INSERT INTO location ({names}) SELECT {names} FROM location_backup")
        conn.exec_driver_sql("DROP TABLE location_backup")


def _first_home_id(session: Session, owner_id: int) -> int:
    home_id = session.exec(select(Home.id).where(Home.owner_id == owner_id).order_by(Home.id)).first()
    if home_id is None:
        home = Home(owner_id=owner_id, name="My home")
        session.add(home)
        session.flush()
        home_id = home.id
    return home_id


def _backfill_homes(bind) -> None:
    with Session(bind) as session:
        # places: take the home of the nearest ancestor that has one, else the owner's first home
        rows = session.exec(text("SELECT id, owner_id, parent_id, home_id FROM location")).all()  # type: ignore[call-overload]
        by_id = {r[0]: r for r in rows}
        for loc_id, owner_id, _parent, home_id in rows:
            if home_id is not None or owner_id is None:
                continue
            seen, cur, found = set(), by_id[loc_id], None
            while cur is not None and cur[0] not in seen and found is None:
                seen.add(cur[0])
                found = cur[3]
                cur = by_id.get(cur[2])
            if found is None:
                found = _first_home_id(session, owner_id)
            session.exec(text("UPDATE location SET home_id = :h WHERE id = :i").bindparams(h=found, i=loc_id))  # type: ignore[call-overload]
        for table in ("item", "floor"):
            for row_id, owner_id in session.exec(  # type: ignore[call-overload]
                text(f'SELECT id, owner_id FROM "{table}" WHERE home_id IS NULL AND owner_id IS NOT NULL')
            ).all():
                if table == "item":
                    home_id = session.exec(  # type: ignore[call-overload]
                        text("SELECT l.home_id FROM location l JOIN item i ON i.location_id = l.id WHERE i.id = :i").bindparams(i=row_id)
                    ).first()
                    home_id = home_id[0] if home_id and home_id[0] else _first_home_id(session, owner_id)
                else:
                    home_id = _first_home_id(session, owner_id)
                session.exec(text(f'UPDATE "{table}" SET home_id = :h WHERE id = :i').bindparams(h=home_id, i=row_id))  # type: ignore[call-overload]
        session.exec(  # type: ignore[call-overload]
            text("UPDATE photo SET home_id = (SELECT home_id FROM item WHERE item.id = photo.item_id) WHERE home_id IS NULL")
        )
        session.commit()

        # every owner is the administrator of their home; every home has a floor
        for home in session.exec(select(Home)).all():
            if home.owner_id is None:
                continue
            owner = session.get(User, home.owner_id)
            has = session.exec(
                select(HomeMember.id).where(HomeMember.home_id == home.id, HomeMember.user_id == home.owner_id)
            ).first()
            if owner is not None and has is None:
                taken = session.exec(
                    select(HomeMember).where(HomeMember.home_id == home.id, HomeMember.email == owner.email)
                ).first()
                if taken is None:
                    session.add(HomeMember(home_id=home.id, user_id=owner.id, email=owner.email, role="admin"))
            floor = session.exec(select(Floor.id).where(Floor.home_id == home.id)).first()
            if floor is None:
                session.add(Floor(owner_id=home.owner_id, home_id=home.id, name="Ground floor", level=0))
        session.commit()


def _move_media_to_home_folders(bind) -> None:
    """u<owner>/... -> h<home>/... for photos and place photos (rows and files)."""
    media = Path(settings.media_dir)
    with Session(bind) as session:
        for table, path_col, home_col in (("photo", "file_path", "home_id"), ("location", "photo_path", "home_id")):
            rows = session.exec(  # type: ignore[call-overload]
                text(f'SELECT id, {path_col}, {home_col} FROM "{table}" WHERE {path_col} LIKE \'u%/%\' AND {home_col} IS NOT NULL')
            ).all()
            for row_id, rel, home_id in rows:
                new_rel = f"h{home_id}/" + rel.split("/", 1)[1]
                move_files(rel, new_rel)  # a missing file just keeps the row pointing at the new place
                session.exec(text(f'UPDATE "{table}" SET {path_col} = :p WHERE id = :i').bindparams(p=new_rel, i=row_id))  # type: ignore[call-overload]
        session.commit()
    for old in media.glob("u[0-9]*"):
        if old.is_dir():
            for leftover in sorted(old.rglob("*"), reverse=True):
                if leftover.is_dir():
                    try:
                        leftover.rmdir()
                    except OSError:
                        pass
            try:
                old.rmdir()
            except OSError:
                pass


def upgrade(bind) -> None:
    """Bring an older database up to the current layout. Does nothing on a fresh or current one."""
    ensure_user_columns(bind)
    ensure_member_columns(bind)
    ensure_location_model_columns(bind)
    ensure_location_shape_columns(bind)
    ensure_location_height_column(bind)
    _ensure_photo_home_column(bind)
    if "location" not in inspect(bind).get_table_names():
        return
    _backfill_homes(bind)
    if _location_code_unique_per_account(bind):
        log.info("rebuilding location table for per-home codes")
        _rebuild_location_table(bind)
    _move_media_to_home_folders(bind)
