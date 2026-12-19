"""Per-account limits, so nobody can fill the server's disk or database.

Everything in a home is charged to the account that OWNS the home (`owner_id`), whoever added it. Counting
therefore looks across all of an owner's homes, including ones the signed-in person cannot see
(`fmi_unscoped`), and only reads totals, never content.
"""

from __future__ import annotations

import shutil
from pathlib import Path

from fastapi import HTTPException
from sqlmodel import Session, func, select

from ..config import settings
from ..models import Home, Item, Location, Model3D, Photo, User
from ..scope import UNSCOPED
from . import ratelimit

MB = 1024 * 1024


def limit_bytes(user: User) -> int:
    return (user.quota_mb if user.quota_mb is not None else settings.user_quota_mb) * MB


def storage_used(db: Session, owner_id: int) -> int:
    photos = db.exec(
        select(func.coalesce(func.sum(Photo.bytes), 0)).where(Photo.owner_id == owner_id).execution_options(**{UNSCOPED: True})
    ).one()
    places = db.exec(
        select(func.coalesce(func.sum(Location.photo_bytes), 0)).where(Location.owner_id == owner_id).execution_options(**{UNSCOPED: True})
    ).one()
    return int(photos) + int(places)


def count(db: Session, model, owner_id: int) -> int:
    """How many rows of `model` this account owns (across all its homes)."""
    return int(
        db.exec(
            select(func.count()).select_from(model).where(model.owner_id == owner_id).execution_options(**{UNSCOPED: True})
        ).one()
    )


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


def ensure_room_for(db: Session, owner: User, new_bytes: int, freed_bytes: int = 0) -> None:
    """After resizing (so `new_bytes` is the real size): is there room in the home owner's allowance?"""
    used = storage_used(db, owner.id) - max(0, freed_bytes)
    limit = limit_bytes(owner)
    if used + new_bytes > limit:
        left = max(0, limit - used)
        raise HTTPException(
            413,
            f"Your photo storage is full ({used // MB} of {limit // MB} MB used, {left // MB} MB left). "
            "Please delete some photos or things you no longer need, then try again.",
        )


def ensure_count_room(db: Session, model, owner_id: int, limit: int, adding: int, what: str) -> None:
    if count(db, model, owner_id) + adding > limit:
        raise HTTPException(
            409,
            f"This home's owner has reached the limit of {limit} {what}. "
            "Please remove some before adding more.",
        )


def ensure_items_room(db: Session, owner_id: int, adding: int = 1) -> None:
    ensure_count_room(db, Item, owner_id, settings.max_items_per_user, adding, "items")


def ensure_places_room(db: Session, owner_id: int, adding: int = 1) -> None:
    ensure_count_room(db, Location, owner_id, settings.max_places_per_user, adding, "places")


def ensure_homes_room(db: Session, owner_id: int, adding: int = 1) -> None:
    if count(db, Home, owner_id) + adding > settings.max_homes_per_user:
        raise HTTPException(
            409,
            f"You can own up to {settings.max_homes_per_user} homes. Please remove one before adding another.",
        )


def model_storage_used(db: Session, owner_id: int) -> int:
    """Bytes of this account's PRIVATE 3D models (.glb + sprite sheets). Kept apart from the photo allowance."""
    total = db.exec(
        select(func.coalesce(func.sum(Model3D.glb_bytes + Model3D.sprite_bytes), 0))
        .where(Model3D.owner_id == owner_id)
        .execution_options(**{UNSCOPED: True})
    ).one()
    return int(total)


def ensure_model_room(db: Session, owner_id: int, new_bytes: int) -> None:
    """Before saving a new private model: how many, and how much space (separate from photo storage)."""
    ensure_count_room(db, Model3D, owner_id, settings.max_models_per_user, 1, "3D models")
    limit = settings.model_quota_mb * MB
    used = model_storage_used(db, owner_id)
    if used + new_bytes > limit:
        left = max(0, limit - used)
        raise HTTPException(
            413,
            f"Your 3D model space is full ({used // MB} of {limit // MB} MB used, {left // MB} MB left). "
            "Please delete a model you no longer need, then try again.",
        )
