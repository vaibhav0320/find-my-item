from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from sqlmodel import Session, col, func, or_, select

from ..database import get_session
from ..models import Item, Location, Photo
from ..schemas import ItemBulkCreate, ItemCreate, ItemMove, ItemOut, ItemUpdate
from ..services.photos import delete_files, get_photo_settings, save_upload
from ..services.serialize import item_out, join_tags

router = APIRouter(prefix="/api/items", tags=["items"])

MAX_PHOTOS_PER_ITEM = 10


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
    location_id: int | None = None,
    unplaced: bool = Query(default=False, description="Only items without an assigned place"),
    q: str | None = None,
    ids: str | None = Query(default=None, description="Comma separated item ids, e.g. 3,5,8"),
    sort: Literal["name", "recent"] = "name",
    limit: int | None = Query(default=None, ge=1, le=500, description="Return at most this many items"),
    session: Session = Depends(get_session),
):
    query = select(Item)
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
    if body.location_id is not None:
        _require_location(session, body.location_id)
    item = Item(
        name=body.name.strip(),
        description=body.description,
        quantity=body.quantity,
        tags=join_tags(body.tags),
        location_id=body.location_id,
    )
    session.add(item)
    session.commit()
    session.refresh(item)
    return item_out(session, item)


@router.post("/bulk", response_model=list[ItemOut], status_code=201)
def bulk_create_items(body: ItemBulkCreate, session: Session = Depends(get_session)):
    """Create many items in one place (or unplaced / adhoc) in a single transaction. Result order = request order."""
    if body.location_id is not None:
        _require_location(session, body.location_id)
    items = [
        Item(
            name=row.name,
            description=row.description,
            quantity=row.quantity,
            tags=join_tags(row.tags),
            location_id=body.location_id,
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
    if body.location_id is not None:
        _require_location(session, body.location_id)
    ids = list(dict.fromkeys(body.item_ids))  # drop duplicates, keep order
    found = {
        i.id: i for i in session.exec(select(Item).where(col(Item.id).in_(ids))).all()
    }
    if len(found) != len(ids):
        raise HTTPException(
            404, "Some of these items no longer exist. Please reload the page and try again."
        )
    now = datetime.now(timezone.utc)
    for item in found.values():
        item.location_id = body.location_id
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
    if "location_id" in changes and changes["location_id"] is not None:
        _require_location(session, changes["location_id"])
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
):
    item = _get_or_404(session, item_id)
    count = session.exec(
        select(func.count()).select_from(Photo).where(Photo.item_id == item.id)
    ).one()
    if count >= MAX_PHOTOS_PER_ITEM:
        raise HTTPException(409, f"An item can have up to {MAX_PHOTOS_PER_ITEM} photos.")
    max_px, quality = get_photo_settings(session)
    rel = save_upload(file, "items", str(item.id), max_px=max_px, quality=quality)
    session.add(Photo(item_id=item.id, file_path=rel))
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
