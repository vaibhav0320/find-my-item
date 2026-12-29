import json

from sqlmodel import Session, col, func, select

from ..models import Floor, Home, Item, Location, Photo
from .homes import item_effective_home_id, location_home_id, root_home_id
from ..schemas import ItemOut, LocationDetail, LocationOut, PhotoOut, RoomDoor
from .modelfiles import model_ref
from .photos import version
from .qr import scan_url
from .shapes import load_list
from .tree import descendant_ids, path_for


def parse_room_doors(loc: Location) -> list[RoomDoor]:
    if loc.doors_json:
        try:
            raw = json.loads(loc.doors_json)
            if isinstance(raw, list) and raw:
                return [
                    RoomDoor(
                        side=d["side"],
                        offset=int(d["offset"]),
                        width=(int(d["width"]) if d.get("width") is not None else None),
                        inset=int(d.get("inset") or 0),
                    )
                    for d in raw
                ]
        except Exception:
            pass
    if loc.door_side in ("N", "E", "S", "W") and loc.door_offset is not None:
        return [RoomDoor(side=loc.door_side, offset=loc.door_offset)]
    return []


def _home_name(session: Session, home_id: int | None) -> str | None:
    if home_id is None:
        return None
    home = session.get(Home, home_id)
    return home.name if home else None


def _location_home(session: Session, loc: Location) -> int | None:
    hid = location_home_id(loc)
    if hid is not None:
        return hid
    if loc.parent_id is not None:
        return root_home_id(session, loc.id)
    return None


def _location_fields(session: Session, loc: Location) -> dict:
    hid = _location_home(session, loc)
    child_count = session.exec(
        select(func.count()).select_from(Location).where(Location.parent_id == loc.id)
    ).one()
    item_count = session.exec(
        select(func.count()).select_from(Item).where(
            col(Item.location_id).in_(descendant_ids(session, loc.id))
        )
    ).one()
    return dict(
        id=loc.id,
        home_id=hid,
        home_name=_home_name(session, hid),
        name=loc.name,
        kind=loc.kind,
        parent_id=loc.parent_id,
        code=loc.code,
        type=loc.type,
        position=loc.position,
        hint=loc.hint,
        floor_id=loc.floor_id,
        plan_unplaced=bool(loc.plan_unplaced),
        plan_x=loc.plan_x,
        plan_y=loc.plan_y,
        plan_w=loc.plan_w,
        plan_h=loc.plan_h,
        plan_rot=(loc.plan_rot if loc.plan_rot in (0, 90, 180, 270) else 0),
        plan_height=loc.plan_height or 100,
        door_side=loc.door_side,
        door_offset=loc.door_offset,
        doors=parse_room_doors(loc),
        cuts=load_list(loc.cuts_json),
        walls=load_list(loc.walls_json),
        has_photo=bool(loc.photo_path),
        photo_url=(
            f"/api/locations/{loc.id}/photo?v={version(loc.photo_path)}" if loc.photo_path else None
        ),
        thumb_url=(
            f"/api/locations/{loc.id}/thumb?v={version(loc.photo_path)}" if loc.photo_path else None
        ),
        qr_url=f"/api/locations/{loc.id}/qr.png",
        scan_url=scan_url(loc),
        child_count=child_count,
        item_count=item_count,
        model=model_ref(session, loc),
        created_at=loc.created_at,
    )


def location_out(session: Session, loc: Location) -> LocationOut:
    return LocationOut(**_location_fields(session, loc))


def location_detail(session: Session, loc: Location) -> LocationDetail:
    return LocationDetail(**_location_fields(session, loc), path=path_for(session, loc.id))


def split_tags(raw: str) -> list[str]:
    return [t for t in (p.strip() for p in raw.split(",")) if t]


def join_tags(tags: list[str]) -> str:
    seen: list[str] = []
    for t in (t.strip() for t in tags):
        if t and t.lower() not in (s.lower() for s in seen):
            seen.append(t)
    return ",".join(seen)


def _floor_name_for_path(session: Session, path: list) -> str | None:
    if not path:
        return None
    root_loc = session.get(Location, path[0].id)
    if root_loc is None:
        return None
    root_hid = _location_home(session, root_loc)
    floors_q = select(Floor).order_by(Floor.level, Floor.id)
    if root_hid is not None:
        floors_q = floors_q.where(Floor.home_id == root_hid)
    floors = session.exec(floors_q).all()
    if not floors:
        return "Ground floor"
    if root_loc.floor_id is not None:
        matched = next((f for f in floors if f.id == root_loc.floor_id), None)
        if matched is not None:
            return matched.name
    default = next((f for f in floors if f.level == 0), floors[0])
    return default.name


def item_out(session: Session, item: Item) -> ItemOut:
    rows = session.exec(select(Photo).where(Photo.item_id == item.id).order_by(Photo.id)).all()
    photos = [
        PhotoOut(id=p.id, url=f"/api/photos/{p.id}", thumb_url=f"/api/photos/{p.id}/thumb")
        for p in rows
    ]
    path = path_for(session, item.location_id)
    eff_home = item_effective_home_id(session, item)
    return ItemOut(
        id=item.id,
        home_id=eff_home,
        home_name=_home_name(session, eff_home) or "My home",
        name=item.name,
        description=item.description,
        quantity=item.quantity,
        tags=split_tags(item.tags),
        location_id=item.location_id,
        floor_name=_floor_name_for_path(session, path),
        location_path=path,
        has_photo=bool(photos),
        thumb_url=photos[0].thumb_url if photos else None,
        photos=photos,
        created_at=item.created_at,
        updated_at=item.updated_at,
    )
