"""Handing a home to someone else: who pays for it changes, nothing else does.

Everything inside a home carries the owner's account id (`owner_id`) because that account is charged for its
photos and counts. Moving the home therefore re-stamps those rows. Photo files live in the home's own folder
(`media/h<id>/`), so no file moves. Callers do this in one transaction: either everything changes or nothing.
"""

from fastapi import HTTPException
from sqlalchemy import update
from sqlmodel import Session, func, select

from ..config import settings
from ..models import Floor, Home, Item, Location, Photo, User
from ..scope import UNSCOPED
from . import quota

MB = quota.MB


def home_footprint(db: Session, home_id: int) -> dict[str, int]:
    """What this home costs its owner: photo bytes, items and places."""

    def total(stmt):
        return int(db.exec(stmt.execution_options(**{UNSCOPED: True})).one())

    return {
        "bytes": total(select(func.coalesce(func.sum(Photo.bytes), 0)).where(Photo.home_id == home_id))
        + total(select(func.coalesce(func.sum(Location.photo_bytes), 0)).where(Location.home_id == home_id)),
        "items": total(select(func.count()).select_from(Item).where(Item.home_id == home_id)),
        "places": total(select(func.count()).select_from(Location).where(Location.home_id == home_id)),
    }


def ensure_new_owner_can_afford(db: Session, home: Home, new_owner: User) -> None:
    """Refuse (409, naming the limit) if taking the home over would push the new owner past one of their limits."""
    cost = home_footprint(db, home.id)
    name = new_owner.email
    if quota.storage_used(db, new_owner.id) + cost["bytes"] > quota.limit_bytes(new_owner):
        raise HTTPException(
            409,
            f"{name} cannot take over this home: its photos would go over their storage limit of "
            f"{quota.limit_bytes(new_owner) // MB} MB.",
        )
    if quota.count(db, Item, new_owner.id) + cost["items"] > settings.max_items_per_user:
        raise HTTPException(
            409, f"{name} cannot take over this home: it would go over the limit of {settings.max_items_per_user} items."
        )
    if quota.count(db, Location, new_owner.id) + cost["places"] > settings.max_places_per_user:
        raise HTTPException(
            409, f"{name} cannot take over this home: it would go over the limit of {settings.max_places_per_user} places."
        )
    if quota.count(db, Home, new_owner.id) + 1 > settings.max_homes_per_user:
        raise HTTPException(
            409,
            f"{name} cannot take over this home: they already own {settings.max_homes_per_user} homes, which is the limit.",
        )


def restamp_owner(db: Session, home_id: int, new_owner_id: int) -> None:
    """Every row inside the home now belongs to (is charged to) the new owner. Does not commit."""
    for model in (Location, Floor, Item, Photo):
        db.exec(
            update(model).where(model.home_id == home_id).values(owner_id=new_owner_id).execution_options(**{UNSCOPED: True})
        )
