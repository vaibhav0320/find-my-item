import json

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from sqlmodel import Session, col, func, select

from .. import scope
from ..services.auth import current_user, get_session
from ..models import Floor, Item, Location, Model3D, PublicModel, User
from ..schemas import (
    ItemOut,
    LocationCreate,
    LocationDetail,
    LocationMapTurn,
    LocationModelSet,
    LocationOut,
    LocationRestore,
    LocationUpdate,
    MapLayoutUpdate,
    NextCodeOut,
    Position,
)
from ..services.floors import (
    GRID_H, GRID_W, MIN_ROOM, default_floor, effective_door_len, rects_overlap,
)
from ..services.shapes import (
    any_door_spot, compatible, cuts_error, door_fits, load_list, rect_cells, room_cells, visible_cells,
    wall_crosses, wall_run_length, walls_error,
)
from ..services.homes import default_home, get_home_or_404, resolve_home_id, root_home_id
from ..services.codes import next_child_code, parse_code, room_code
from ..services.photos import delete_files, file_response, store_photo
from ..services.quota import ensure_places_room
from ..services.qr import make_qr_png, scan_url
from ..services.serialize import item_out, location_detail, location_out
from ..services.tree import descendant_ids, find_by_token_or_code

router = APIRouter(prefix="/api/locations", tags=["locations"])


def _get_or_404(session: Session, location_id: int) -> Location:
    loc = session.get(Location, location_id)
    if loc is None:
        raise HTTPException(404, "We could not find that place.")
    return loc


def _item_fits(room: dict, floor: set, x: int, y: int, w: int, h: int) -> bool:
    """An item (room-relative) must stand on the room's own floor and not have a partition through it."""
    if not rect_cells(room["plan_x"] + x, room["plan_y"] + y, w, h) <= floor:
        return False
    return not wall_crosses(load_list(room["walls_json"]), x, y, w, h)


def _room_floor(session: Session, room: Location) -> set | None:
    """The floor squares a placed room really has (minus cuts and the rooms inside it); None if auto-placed."""
    if room.plan_unplaced or None in (room.plan_x, room.plan_y, room.plan_w, room.plan_h):
        return None
    hid = root_home_id(session, room.id)
    default_id = default_floor(session, hid).id
    rooms = session.exec(
        select(Location).where(col(Location.parent_id).is_(None), Location.home_id == hid)
    ).all()
    cells = {
        r.id: room_cells(r.plan_w, r.plan_h, load_list(r.cuts_json), r.plan_x, r.plan_y)
        for r in rooms
        if not r.plan_unplaced
        and None not in (r.plan_x, r.plan_y, r.plan_w, r.plan_h)
        and (r.floor_id or default_id) == (room.floor_id or default_id)
    }
    return visible_cells(cells).get(room.id)


@router.get("", response_model=list[LocationOut])
def list_locations(
    parent_id: str | None = Query(
        default=None, description='A location id, or "null" for top-level rooms. Omit for all.'
    ),
    home_id: int | None = Query(default=None, description="Only places in this home"),
    session: Session = Depends(get_session),
):
    query = select(Location)
    if home_id is not None:
        get_home_or_404(session, home_id)
        query = query.where(Location.home_id == home_id)
    if parent_id == "null":
        query = query.where(col(Location.parent_id).is_(None))
    elif parent_id is not None:
        try:
            query = query.where(Location.parent_id == int(parent_id))
        except ValueError:
            raise HTTPException(422, 'parent_id must be a number or "null".')
    rows = session.exec(query.order_by(Location.id)).all()
    return [location_out(session, r) for r in rows]


# Must be declared before "/{location_id}" so "next-code" is not parsed as an id.
@router.get("/next-code", response_model=NextCodeOut)
def preview_next_code(
    parent_id: int,
    position: Position | None = None,
    session: Session = Depends(get_session),
):
    parent = _get_or_404(session, parent_id)
    return NextCodeOut(code=next_child_code(session, parent, position))


@router.put("/map-layout", response_model=list[LocationOut])
def save_map_layout(
    body: MapLayoutUpdate,
    home_id: int | None = Query(default=None, description="Which home's map is being saved"),
    session: Session = Depends(get_session),
):
    """Save (or reset) where rooms sit on their floor plan. All rooms are checked together."""
    hid = resolve_home_id(session, home_id)
    rooms = session.exec(
        select(Location).where(col(Location.parent_id).is_(None), Location.home_id == hid)
    ).all()
    by_id = {r.id: r for r in rooms}
    floor_ids = set(
        session.exec(select(Floor.id).where(Floor.home_id == hid)).all()
    )
    default_id = default_floor(session, hid).id
    state = {
        r.id: dict(
            floor_id=r.floor_id, plan_unplaced=bool(r.plan_unplaced),
            plan_x=r.plan_x, plan_y=r.plan_y, plan_w=r.plan_w, plan_h=r.plan_h,
            door_side=r.door_side, door_offset=r.door_offset,
            doors_json=r.doors_json, cuts_json=r.cuts_json, walls_json=r.walls_json,
        )
        for r in rooms
    }
    # what a room loses when it is taken off the map or handed back to automatic placement
    no_shape = dict(
        plan_x=None, plan_y=None, plan_w=None, plan_h=None,
        door_side=None, door_offset=None, doors_json=None, cuts_json=None, walls_json=None,
    )
    for entry in body.positions:
        if session.get(Location, entry.id) is None:
            raise HTTPException(404, "We could not find that place.")
        if entry.id not in by_id:
            raise HTTPException(422, "Only rooms can be placed on the floor plan.")
        if entry.floor_id is not None and entry.floor_id not in floor_ids:
            raise HTTPException(422, "That floor does not exist.")
        if entry.unplaced:
            state[entry.id] = dict(floor_id=None, plan_unplaced=True, **no_shape)
            continue
        box = (entry.x, entry.y, entry.w, entry.h)
        if all(v is None for v in box):
            state[entry.id] = dict(floor_id=entry.floor_id, plan_unplaced=False, **no_shape)
            continue
        if any(v is None for v in box):
            raise HTTPException(422, "A room needs x, y, w and h together (or none of them).")
        x, y, w, h = box
        if w < MIN_ROOM or h < MIN_ROOM:
            raise HTTPException(422, f"A room must be at least {MIN_ROOM} squares wide and tall.")
        if x < 0 or y < 0 or x + w > GRID_W or y + h > GRID_H:
            raise HTTPException(422, "That room does not fit on the floor plan.")

        # cut-out pieces and partition walls: what was sent, else what is saved (dropped if it no longer fits)
        saved = state[entry.id]
        if entry.cuts is not None:
            cuts = [c.model_dump() for c in entry.cuts]
            if (problem := cuts_error(w, h, cuts)) is not None:
                raise HTTPException(422, problem)
        else:
            cuts = load_list(saved["cuts_json"])
            cuts = [] if cuts_error(w, h, cuts) else cuts
        if entry.walls is not None:
            walls = [wall.model_dump(exclude_none=True) for wall in entry.walls]
            if (problem := walls_error(w, h, walls)) is not None:
                raise HTTPException(422, problem)
        else:
            walls = load_list(saved["walls_json"])
            walls = [] if walls_error(w, h, walls) else walls
        cells = room_cells(w, h, cuts)

        if entry.doors is not None:
            if len(entry.doors) == 0:
                raise HTTPException(422, "A room needs at least one door.")
            raw_doors = [(d.side, d.offset, d.width, d.inset) for d in entry.doors]
        else:
            side = entry.door_side or "S"
            length = w if side in ("N", "S") else h
            dlen = effective_door_len(length)
            offset = entry.door_offset if entry.door_offset is not None else (length - dlen) // 2
            raw_doors = [(side, offset, None, 0)]
            if entry.door_side is None and entry.door_offset is None and not door_fits(cells, w, h, side, 0, offset, dlen):
                spot_side, spot_inset, spot_offset, _ = any_door_spot(cells, w, h, dlen)
                raw_doors = [(spot_side, spot_offset, None, spot_inset)]

        wall_spans: dict[tuple[str, int], list[tuple[int, int]]] = {}
        normalized_doors: list[dict] = []
        for d_side, d_offset, d_width, d_inset in raw_doors:
            run = wall_run_length(cells, w, h, d_side, d_inset, d_offset)  # short on cut-out rooms
            dlen = min(d_width, max(1, run)) if d_width is not None else effective_door_len(run)
            if not run or not door_fits(cells, w, h, d_side, d_inset, d_offset, dlen):
                raise HTTPException(422, "The door does not fit on that wall.")
            span = (d_offset, d_offset + dlen)
            spans_here = wall_spans.setdefault((d_side, d_inset), [])
            if any(span[0] < other[1] and other[0] < span[1] for other in spans_here):
                raise HTTPException(422, "Two doors overlap on the same wall.")
            spans_here.append(span)
            door_obj: dict = {"side": d_side, "offset": d_offset}
            if d_width is not None:
                door_obj["width"] = dlen
            if d_inset:
                door_obj["inset"] = d_inset
            normalized_doors.append(door_obj)

        state[entry.id] = dict(
            floor_id=entry.floor_id, plan_unplaced=False, plan_x=x, plan_y=y, plan_w=w, plan_h=h,
            door_side=normalized_doors[0]["side"],
            door_offset=normalized_doors[0]["offset"],
            doors_json=json.dumps(normalized_doors),
            cuts_json=json.dumps(cuts) if cuts else None,
            walls_json=json.dumps(walls) if walls else None,
        )

    # rooms on one floor may not share squares, unless one lies completely inside the other
    placed: dict[int, dict[int, set]] = {}
    for room_id, s in state.items():
        if s["plan_unplaced"] or s["plan_x"] is None:
            continue
        cells = room_cells(s["plan_w"], s["plan_h"], load_list(s["cuts_json"]), s["plan_x"], s["plan_y"])
        on_floor = placed.setdefault(s["floor_id"] or default_id, {})
        if any(not compatible(cells, other) for other in on_floor.values()):
            raise HTTPException(422, "Two rooms overlap on the same floor.")
        on_floor[room_id] = cells

    floor_space: dict[int, set] = {}
    for on_floor in placed.values():
        floor_space.update(visible_cells(on_floor))
    if any(not cells for cells in floor_space.values()):
        raise HTTPException(422, "A room is completely covered by the rooms inside it.")

    # Validate direct room interior items (shelves, tables, sofas, beds, wardrobes)
    room_children = session.exec(
        select(Location).where(col(Location.parent_id).in_(list(by_id.keys())))
    ).all() if by_id else []
    child_by_id = {c.id: c for c in room_children}
    child_state = {
        c.id: dict(
            plan_unplaced=bool(c.plan_unplaced),
            plan_x=c.plan_x,
            plan_y=c.plan_y,
            plan_w=c.plan_w,
            plan_h=c.plan_h,
            plan_rot=(c.plan_rot if c.plan_rot in (0, 90, 180, 270) else 0),
        )
        for c in room_children
    }

    heights: dict[int, int | None] = {}  # only the items whose height was sent
    for centry in body.containers:
        loc = session.get(Location, centry.id)
        if loc is None:
            raise HTTPException(404, "We could not find that place.")
        if centry.id not in child_by_id:
            raise HTTPException(422, "Only items directly inside a room can be placed in the room layout.")
        if centry.height is not None:
            heights[centry.id] = None if centry.height == 100 else centry.height
        if centry.unplaced:
            child_state[centry.id] = dict(
                plan_unplaced=True, plan_x=None, plan_y=None, plan_w=None, plan_h=None, plan_rot=0,
            )
            continue
        cbox = (centry.x, centry.y, centry.w, centry.h)
        if all(v is None for v in cbox):
            child_state[centry.id] = dict(
                plan_unplaced=False, plan_x=None, plan_y=None, plan_w=None, plan_h=None, plan_rot=centry.rot,
            )
            continue
        if any(v is None for v in cbox):
            raise HTTPException(422, "An interior item needs x, y, w and h together (or none of them).")
        cx, cy, cw, ch = cbox
        if cw < 1 or ch < 1:
            raise HTTPException(422, "An interior item must be at least 1 square wide and tall.")
        parent_s = state[loc.parent_id]
        max_w = parent_s["plan_w"] if parent_s["plan_w"] is not None else (GRID_W if parent_s["plan_unplaced"] else 8)
        max_h = parent_s["plan_h"] if parent_s["plan_h"] is not None else (GRID_H if parent_s["plan_unplaced"] else 6)
        if cx < 0 or cy < 0 or cx + cw > max_w or cy + ch > max_h:
            raise HTTPException(422, "An item inside a room must fit within that room's walls.")
        child_state[centry.id] = dict(
            plan_unplaced=False, plan_x=cx, plan_y=cy, plan_w=cw, plan_h=ch, plan_rot=centry.rot,
        )

    # If a room was resized smaller without updating its placed children, clamp or auto-reset children only if explicitly passed;
    # check overlaps per (room_id, position_tier) among placed children when containers are being updated
    if body.containers:
        placed_children: dict[tuple[int, str], list[tuple[int, int, int, int]]] = {}
        for cid, cs in child_state.items():
            if cs["plan_unplaced"] or cs["plan_x"] is None:
                continue
            c_loc = child_by_id[cid]
            parent_s = state[c_loc.parent_id]
            if not parent_s["plan_unplaced"] and parent_s["plan_w"] is not None:
                if cs["plan_x"] + cs["plan_w"] > parent_s["plan_w"] or cs["plan_y"] + cs["plan_h"] > parent_s["plan_h"]:
                    raise HTTPException(422, "An item inside a room does not fit after resizing that room.")
            if c_loc.parent_id in floor_space:
                if not _item_fits(
                    parent_s, floor_space[c_loc.parent_id], cs["plan_x"], cs["plan_y"], cs["plan_w"], cs["plan_h"]
                ):
                    raise HTTPException(
                        422, "An item inside a room sits outside that room's floor or across a wall."
                    )
            tier = c_loc.position or "Floor"
            crect = (cs["plan_x"], cs["plan_y"], cs["plan_w"], cs["plan_h"])
            bucket = placed_children.setdefault((c_loc.parent_id, tier), [])
            if any(rects_overlap(crect, other) for other in bucket):
                raise HTTPException(422, "Two items overlap inside the same room.")
            bucket.append(crect)

    for room_id, fields in state.items():
        room = by_id[room_id]
        for name, value in fields.items():
            setattr(room, name, value)
        session.add(room)
    for cid, cfields in child_state.items():
        c_loc = child_by_id[cid]
        for name, value in cfields.items():
            setattr(c_loc, name, value)
        if cid in heights:
            c_loc.plan_height = heights[cid]
        session.add(c_loc)
    session.commit()
    ordered = sorted(rooms, key=lambda r: r.id)
    return [location_out(session, r) for r in ordered]


# The two lookups below serve the in-page scanner. They are declared before "/{location_id}"
# routes on purpose, so a code such as "items" can never be mistaken for an id route.
@router.get("/by-token/{token}", response_model=LocationDetail)
def find_by_token(token: str, session: Session = Depends(get_session)):
    loc = find_by_token_or_code(session, token)  # new labels hold the code, old ones a token
    if loc is None:
        raise HTTPException(404, "That label does not match any place.")
    return location_detail(session, loc)


@router.get("/by-code/{code}", response_model=LocationDetail)
def find_by_code(code: str, session: Session = Depends(get_session)):
    loc = session.exec(
        select(Location).where(Location.code == code.strip().upper())
    ).first()
    if loc is None:
        raise HTTPException(404, f'We could not find a place with the code "{code.strip()}".')
    return location_detail(session, loc)


@router.post("", response_model=LocationDetail, status_code=201)
def create_location(body: LocationCreate, session: Session = Depends(get_session)):
    if body.parent_id is None:
        hid = resolve_home_id(session, body.home_id)
        ensure_places_room(session, scope.home_owner_id(session, hid))
        loc = Location(
            name=body.name.strip(),
            kind="room",
            home_id=hid,
            code=room_code(session, body.name, body.code_prefix, home_id=hid),
            type=body.type,
            hint=body.hint,
        )
    else:
        parent = _get_or_404(session, body.parent_id)
        phid = parent.home_id or root_home_id(session, parent.id)
        if phid is None:
            raise HTTPException(422, "That parent place is not linked to a home.")
        ensure_places_room(session, scope.home_owner_id(session, phid))
        position = (body.position or "Floor") if parent.kind == "room" else None
        loc = Location(
            name=body.name.strip(),
            kind="container",
            parent_id=parent.id,
            home_id=phid,
            code=next_child_code(session, parent, position),
            type=body.type,
            position=position,
            hint=body.hint,
        )
    session.add(loc)
    session.commit()
    session.refresh(loc)
    return location_detail(session, loc)


@router.post("/restore", response_model=LocationDetail, status_code=201)
def restore_location(body: LocationRestore, session: Session = Depends(get_session)):
    """Bring back a place whose label is already stuck on a cabinet, keeping the printed code.

    Parents must come back first (BED, then BED-1, then BED-1.1). New places still get
    "highest + 1" codes, so a restored code is never handed out twice.
    """
    parsed = parse_code(body.code)
    if parsed is None:
        raise HTTPException(422, "That is not one of our label codes.")
    hid = resolve_home_id(session, body.home_id)
    ensure_places_room(session, scope.home_owner_id(session, hid))
    if session.exec(select(Location.id).where(Location.code == body.code, Location.home_id == hid)).first() is not None:
        raise HTTPException(409, "A place with this label code already exists.")
    fields = dict(name=body.name, type=body.type, hint=body.hint, code=body.code)
    if parsed.parent_code is None:
        loc = Location(kind="room", home_id=hid, **fields)
    else:
        parent = session.exec(
            select(Location).where(Location.code == parsed.parent_code, Location.home_id == hid)
        ).first()
        if parent is None:
            raise HTTPException(
                409, f"Please bring back {parsed.parent_code} first, then this one."
            )
        phid = parent.home_id or root_home_id(session, parent.id) or hid
        loc = Location(
            kind="container",
            parent_id=parent.id,
            home_id=phid,
            position=parsed.position,
            **fields,
        )
    session.add(loc)
    session.commit()
    session.refresh(loc)
    return location_detail(session, loc)


@router.get("/{location_id}", response_model=LocationDetail)
def get_location(location_id: int, session: Session = Depends(get_session)):
    return location_detail(session, _get_or_404(session, location_id))


@router.get(
    "/{location_id}/qr.png",
    response_class=Response,
    responses={200: {"content": {"image/png": {}}}},
)
def location_qr(
    location_id: int,
    box_size: int = Query(default=10, ge=4, le=30, description="Pixels per QR square"),
    session: Session = Depends(get_session),
):
    loc = _get_or_404(session, location_id)
    return Response(
        content=make_qr_png(scan_url(loc), box_size),
        media_type="image/png",
        headers={"Cache-Control": "private, max-age=3600"},
    )


@router.post("/{location_id}/photo", response_model=LocationDetail)
def set_location_photo(
    location_id: int,
    file: UploadFile = File(...),
    session: Session = Depends(get_session),
    user: User = Depends(current_user),
):
    """Add or replace the single photo of a room / cabinet."""
    loc = _get_or_404(session, location_id)
    new_path, size = store_photo(
        session, user, file, "locations", str(loc.id), loc.home_id, freed_bytes=loc.photo_bytes
    )
    old_path, loc.photo_path, loc.photo_bytes = loc.photo_path, new_path, size
    session.add(loc)
    session.commit()
    session.refresh(loc)
    delete_files(old_path)
    return location_detail(session, loc)


@router.delete("/{location_id}/photo", response_model=LocationDetail)
def remove_location_photo(location_id: int, session: Session = Depends(get_session)):
    loc = _get_or_404(session, location_id)
    old_path, loc.photo_path, loc.photo_bytes = loc.photo_path, None, 0
    session.add(loc)
    session.commit()
    session.refresh(loc)
    delete_files(old_path)
    return location_detail(session, loc)


@router.get("/{location_id}/photo", response_class=FileResponse)
def get_location_photo(location_id: int, session: Session = Depends(get_session)):
    return file_response(_get_or_404(session, location_id).photo_path)


@router.get("/{location_id}/thumb", response_class=FileResponse)
def get_location_thumb(location_id: int, session: Session = Depends(get_session)):
    return file_response(_get_or_404(session, location_id).photo_path, thumb=True)


@router.patch("/{location_id}", response_model=LocationDetail)
def update_location(
    location_id: int, body: LocationUpdate, session: Session = Depends(get_session)
):
    loc = _get_or_404(session, location_id)
    changes = body.model_dump(exclude_unset=True)
    if "name" in changes and changes["name"] is None:
        raise HTTPException(422, "A place must have a name.")
    for field, value in changes.items():
        setattr(loc, field, value)
    session.add(loc)
    session.commit()
    session.refresh(loc)
    return location_detail(session, loc)


@router.post("/{location_id}/turn-on-map", response_model=LocationDetail)
def turn_on_map(location_id: int, body: LocationMapTurn, session: Session = Depends(get_session)):
    """Turn one item inside a room by 90° so its 3D look faces the right way on the home map."""
    loc = _get_or_404(session, location_id)
    if loc.kind != "container" or loc.parent_id is None:
        raise HTTPException(422, "Only shelves and furniture inside a room can be turned on the map.")
    parent = session.get(Location, loc.parent_id)
    if parent is None or parent.kind != "room":
        raise HTTPException(422, "Only shelves and furniture inside a room can be turned on the map.")
    if loc.plan_unplaced:
        raise HTTPException(422, "This is hidden from the map. Open Edit map, show it on the map, then turn it.")

    delta = 90 if body.direction == "right" else -90
    cur_rot = loc.plan_rot if loc.plan_rot in (0, 90, 180, 270) else 0
    loc.plan_rot = (cur_rot + delta) % 360

    has_box = (
        loc.plan_x is not None
        and loc.plan_y is not None
        and loc.plan_w is not None
        and loc.plan_h is not None
        and loc.plan_w >= 1
        and loc.plan_h >= 1
    )
    if has_box:
        rw = parent.plan_w if parent.plan_w is not None else 8
        rh = parent.plan_h if parent.plan_h is not None else 6
        cw, ch = loc.plan_w, loc.plan_h
        can_swap = cw != ch and ch <= rw and cw <= rh
        nw = ch if can_swap else cw
        nh = cw if can_swap else ch
        nx = max(0, min(loc.plan_x, rw - nw))
        ny = max(0, min(loc.plan_y, rh - nh))
        floor = _room_floor(session, parent)
        shape = dict(plan_x=parent.plan_x, plan_y=parent.plan_y, walls_json=parent.walls_json)
        # in an odd-shaped room, keep the footprint where it is if turning it would leave the floor
        if floor is None or _item_fits(shape, floor, nx, ny, nw, nh):
            loc.plan_x, loc.plan_y, loc.plan_w, loc.plan_h = nx, ny, nw, nh

    session.add(loc)
    session.commit()
    session.refresh(loc)
    return location_detail(session, loc)


@router.put("/{location_id}/model", response_model=LocationDetail)
def set_location_model(location_id: int, body: LocationModelSet, session: Session = Depends(get_session)):
    """Give a place an uploaded 3D look: one of MY models or an approved library model. Both null = plain box."""
    loc = _get_or_404(session, location_id)
    if body.model_id is not None and session.get(Model3D, body.model_id) is None:
        raise HTTPException(404, "We could not find that model in your list.")
    if body.public_model_id is not None:
        shared = session.get(PublicModel, body.public_model_id)
        if shared is None or shared.status != "public":
            raise HTTPException(404, "We could not find that model in the library.")
    loc.model_id = body.model_id
    loc.public_model_id = body.public_model_id
    session.add(loc)
    session.commit()
    session.refresh(loc)
    return location_detail(session, loc)


@router.delete("/{location_id}", status_code=204)
def delete_location(location_id: int, session: Session = Depends(get_session)):
    loc = _get_or_404(session, location_id)
    has_children = session.exec(
        select(func.count()).select_from(Location).where(Location.parent_id == loc.id)
    ).one()
    has_items = session.exec(
        select(func.count()).select_from(Item).where(Item.location_id == loc.id)
    ).one()
    if has_children or has_items:
        raise HTTPException(
            409,
            "This place is not empty. Move or remove what is inside it first.",
        )
    photo_path = loc.photo_path
    session.delete(loc)
    session.commit()
    delete_files(photo_path)
    return Response(status_code=204)


@router.get("/{location_id}/items", response_model=list[ItemOut])
def items_in_location(
    location_id: int,
    recursive: bool = False,
    session: Session = Depends(get_session),
):
    _get_or_404(session, location_id)
    ids = descendant_ids(session, location_id) if recursive else [location_id]
    items = session.exec(
        select(Item).where(col(Item.location_id).in_(ids)).order_by(Item.name)
    ).all()
    return [item_out(session, i) for i in items]
