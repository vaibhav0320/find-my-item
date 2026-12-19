from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from sqlmodel import Session, col, func, or_, select

from .. import scope
from ..services.auth import current_user, get_session
from ..config import settings
from ..models import Item, Location, Photo, User
from ..schemas import ItemBulkCreate, ItemCreate, ItemMove, ItemOut, ItemUpdate
from ..services.photos import delete_files, store_photo
from ..services.quota import ensure_items_room
from ..services.homes import apply_item_destination, item_effective_home_id, resolve_home_id, root_home_id
from ..services.serialize import item_out, join_tags

router = APIRouter(prefix="/api/items", tags=["items"])

MAX_PHOTOS_PER_ITEM = settings.max_photos_per_item


def _get_or_404(session: Session, item_id: int) -> Item:
    item = session.get(Item, item_id)
    if item is None:
        raise HTTPException(404, "We could not find that item.")
    return item


def _require_location(session: Session, location_id: int) -> None:
    if session.get(Location, location_id) is None:
        raise HTTPException(404, "We could not find that place.")


@router.get("", response_model=list[ItemOut])
def list_items(
    home_id: int | None = Query(default=None, description="Only items in this home"),
    location_id: int | None = None,
    unplaced: bool = Query(default=False, description="Only items without an assigned place"),
    q: str | None = None,
    ids: str | None = Query(default=None, description="Comma separated item ids, e.g. 3,5,8"),
    sort: Literal["name", "recent"] = "name",
    limit: int | None = Query(default=None, ge=1, le=500, description="Return at most this many items"),
    session: Session = Depends(get_session),
):
    query = select(Item)
    if home_id is not None:
        hid = resolve_home_id(session, home_id)
        query = query.where(Item.home_id == hid)
    if unplaced:
        query = query.where(col(Item.location_id).is_(None))
    elif location_id is not None:
        query = query.where(Item.location_id == location_id)
    if ids is not None:
        try:
            wanted = [int(p) for p in ids.split(",") if p.strip()]
        except ValueError:
            raise HTTPException(422, "ids must be numbers separated by commas.")
        query = query.where(col(Item.id).in_(wanted))
    if q:
        like = f"%{q.strip()}%"
        query = query.where(
            or_(
                col(Item.name).ilike(like),
                col(Item.description).ilike(like),
                col(Item.tags).ilike(like),
            )
        )
    if sort == "recent":
        query = query.order_by(col(Item.created_at).desc(), col(Item.id).desc())
    else:
        query = query.order_by(Item.name)
    if limit is not None:
        query = query.limit(limit)
    items = session.exec(query).all()
    return [item_out(session, i) for i in items]


@router.post("", response_model=ItemOut, status_code=201)
def create_item(body: ItemCreate, session: Session = Depends(get_session)):
    hid = resolve_home_id(session, body.home_id)
    loc_id = body.location_id
    if loc_id is not None:
        loc = session.get(Location, loc_id)
        if loc is None:
            raise HTTPException(404, "We could not find that place.")
        hid = loc.home_id or root_home_id(session, loc.id) or hid
    ensure_items_room(session, scope.home_owner_id(session, hid))
    item = Item(
        name=body.name.strip(),
        description=body.description,
        quantity=body.quantity,
        tags=join_tags(body.tags),
        location_id=loc_id,
        home_id=hid,
    )
    session.add(item)
    session.commit()
    session.refresh(item)
    return item_out(session, item)


@router.post("/bulk", response_model=list[ItemOut], status_code=201)
def bulk_create_items(body: ItemBulkCreate, session: Session = Depends(get_session)):
    """Create many items in one place (or unplaced / adhoc) in a single transaction. Result order = request order."""
    hid = resolve_home_id(session, body.home_id)
    loc_id = body.location_id
    if loc_id is not None:
        loc = session.get(Location, loc_id)
        if loc is None:
            raise HTTPException(404, "We could not find that place.")
        hid = loc.home_id or root_home_id(session, loc.id) or hid
    ensure_items_room(session, scope.home_owner_id(session, hid), len(body.items))
    items = [
        Item(
            name=row.name,
            description=row.description,
            quantity=row.quantity,
            tags=join_tags(row.tags),
            location_id=loc_id,
            home_id=hid,
        )
        for row in body.items
    ]
    session.add_all(items)
    session.commit()
    for item in items:
        session.refresh(item)
    return [item_out(session, i) for i in items]


@router.post("/move", response_model=list[ItemOut])
def move_items(body: ItemMove, session: Session = Depends(get_session)):
    """Move many items to one place (or clear their place). If any item is missing, nothing moves."""
    ids = list(dict.fromkeys(body.item_ids))
    found = {
        i.id: i for i in session.exec(select(Item).where(col(Item.id).in_(ids))).all()
    }
    if len(found) != len(ids):
        raise HTTPException(
            404, "Some of these items no longer exist. Please reload the page and try again."
        )
    now = datetime.now(timezone.utc)
    for item in found.values():
        apply_item_destination(
            session,
            item,
            location_id=body.location_id,
            home_id=body.home_id,
        )
        item.updated_at = now
        session.add(item)
    session.commit()
    return [item_out(session, found[i]) for i in ids]


@router.get("/{item_id}", response_model=ItemOut)
def get_item(item_id: int, session: Session = Depends(get_session)):
    return item_out(session, _get_or_404(session, item_id))


@router.patch("/{item_id}", response_model=ItemOut)
def update_item(item_id: int, body: ItemUpdate, session: Session = Depends(get_session)):
    item = _get_or_404(session, item_id)
    changes = body.model_dump(exclude_unset=True)
    for required in ("name", "quantity"):  # these can be changed but never emptied
        if required in changes and changes[required] is None:
            raise HTTPException(422, f"An item must have its {required} filled in.")
    if "location_id" in changes or "home_id" in changes:
        loc_id = changes.pop("location_id", item.location_id)
        hid = changes.pop("home_id", None) if "home_id" in body.model_dump(exclude_unset=True) else None
        apply_item_destination(session, item, location_id=loc_id, home_id=hid)
    if "tags" in changes:
        changes["tags"] = join_tags(changes["tags"] or [])
    for field, value in changes.items():
        setattr(item, field, value)
    item.updated_at = datetime.now(timezone.utc)
    session.add(item)
    session.commit()
    session.refresh(item)
    return item_out(session, item)


@router.post("/{item_id}/photos", response_model=ItemOut, status_code=201)
def add_item_photo(
    item_id: int,
    file: UploadFile = File(...),
    session: Session = Depends(get_session),
    user: User = Depends(current_user),
):
    item = _get_or_404(session, item_id)
    count = session.exec(
        select(func.count()).select_from(Photo).where(Photo.item_id == item.id)
    ).one()
    if count >= MAX_PHOTOS_PER_ITEM:
        raise HTTPException(409, f"An item can have up to {MAX_PHOTOS_PER_ITEM} photos.")
    rel, size = store_photo(session, user, file, "items", str(item.id), item.home_id)
    session.add(Photo(item_id=item.id, home_id=item.home_id, file_path=rel, bytes=size))
    session.commit()
    return item_out(session, item)


@router.delete("/{item_id}", status_code=204)
def delete_item(item_id: int, session: Session = Depends(get_session)):
    item = _get_or_404(session, item_id)
    photos = session.exec(select(Photo).where(Photo.item_id == item.id)).all()
    paths = [p.file_path for p in photos]
    for photo in photos:
        session.delete(photo)
    session.delete(item)
    session.commit()
    for path in paths:
        delete_files(path)
    return Response(status_code=204)
