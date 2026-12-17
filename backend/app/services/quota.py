"""Per-account limits, so nobody can fill the server's disk or database.

All counting happens on the user-scoped session, so it only ever sees the signed-in user's rows.
"""

from __future__ import annotations

import shutil
from pathlib import Path

from fastapi import HTTPException
from sqlmodel import Session, func, select

from ..config import settings
from ..models import Home, Item, Location, Photo, User
from . import ratelimit

MB = 1024 * 1024


def limit_bytes(user: User) -> int:
    return (user.quota_mb if user.quota_mb is not None else settings.user_quota_mb) * MB


def storage_used(db: Session) -> int:
    photos = db.exec(select(func.coalesce(func.sum(Photo.bytes), 0))).one()
    places = db.exec(select(func.coalesce(func.sum(Location.photo_bytes), 0))).one()
    return int(photos) + int(places)


def count(db: Session, model) -> int:
    return int(db.exec(select(func.count()).select_from(model)).one())


def ensure_free_disk() -> None:
    """The whole server disk must keep some room, whoever is uploading."""
    if settings.min_free_disk_mb <= 0:
        return
    probe = Path(settings.media_dir)
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    if shutil.disk_usage(probe).free < settings.min_free_disk_mb * MB:
        raise HTTPException(
            507, "The server is almost out of space right now, so photos cannot be added. Please try again later."
        )


def check_upload_allowed(user: User) -> None:
    """Before reading an upload: rate limit and server disk."""
    ratelimit.upload_user.consume(f"user:{user.id}")
    ensure_free_disk()


def ensure_room_for(db: Session, user: User, new_bytes: int, freed_bytes: int = 0) -> None:
    """After resizing (so `new_bytes` is the real size): is there room in this account's allowance?"""
    used = storage_used(db) - max(0, freed_bytes)
    limit = limit_bytes(user)
    if used + new_bytes > limit:
        left = max(0, limit - used)
        raise HTTPException(
            413,
            f"Your photo storage is full ({used // MB} of {limit // MB} MB used, {left // MB} MB left). "
            "Please delete some photos or things you no longer need, then try again.",
        )


def ensure_count_room(db: Session, model, limit: int, adding: int, what: str) -> None:
    if count(db, model) + adding > limit:
        raise HTTPException(
            409, f"You have reached the limit of {limit} {what}. Please remove some before adding more."
        )


def ensure_items_room(db: Session, adding: int = 1) -> None:
    ensure_count_room(db, Item, settings.max_items_per_user, adding, "items")


def ensure_places_room(db: Session, adding: int = 1) -> None:
    ensure_count_room(db, Location, settings.max_places_per_user, adding, "places")


def ensure_homes_room(db: Session, adding: int = 1) -> None:
    ensure_count_room(db, Home, settings.max_homes_per_user, adding, "homes")
