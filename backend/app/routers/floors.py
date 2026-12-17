import json

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlmodel import Session, func, select

from ..services.auth import get_session
from ..models import Floor
from ..schemas import FloorCreate, FloorOut, FloorStair, FloorUpdate
from ..services.floors import GRID_H, GRID_W, default_floor, rects_overlap, rooms_on_floor, stair_dims
from ..services.homes import get_home_or_404, resolve_home_id

router = APIRouter(prefix="/api/floors", tags=["floors"])


def parse_floor_stairs(floor: Floor) -> list[FloorStair]:
    if floor.stairs_json is not None:
        try:
            raw = json.loads(floor.stairs_json)
            if isinstance(raw, list):
                return [
                    FloorStair(
                        x=int(s["x"]),
                        y=int(s["y"]),
                        direction="down" if s.get("direction") == "down" else "up",
                        rot=int(s["rot"]) if s.get("rot") in (0, 90, 180, 270) else 0,
                    )
                    for s in raw
                ]
        except Exception:
            pass
    if floor.stairs_x is not None and floor.stairs_y is not None:
        return [FloorStair(x=floor.stairs_x, y=floor.stairs_y, direction="up")]
    return []


def _out(floor: Floor) -> FloorOut:
    return FloorOut(
        id=floor.id, name=floor.name, level=floor.level,
        stairs_x=floor.stairs_x, stairs_y=floor.stairs_y,
        stairs=parse_floor_stairs(floor),
    )


def _get_or_404(session: Session, floor_id: int) -> Floor:
    floor = session.get(Floor, floor_id)
    if floor is None:
        raise HTTPException(404, "We could not find that floor.")
    return floor


@router.get("", response_model=list[FloorOut])
def list_floors(
    home_id: int | None = Query(default=None, description="Floors for this home"),
    session: Session = Depends(get_session),
):
    hid = resolve_home_id(session, home_id)
    default_floor(session, hid)
    return [
        _out(f)
        for f in session.exec(
            select(Floor).where(Floor.home_id == hid).order_by(Floor.level, Floor.id)
        ).all()
    ]


@router.post("", response_model=FloorOut, status_code=201)
def create_floor(
    body: FloorCreate,
    home_id: int | None = Query(default=None),
    session: Session = Depends(get_session),
):
    hid = resolve_home_id(session, home_id)
    floor = Floor(name=body.name, level=body.level, home_id=hid)
    session.add(floor)
    session.commit()
    session.refresh(floor)
    return _out(floor)


@router.patch("/{floor_id}", response_model=FloorOut)
def update_floor(floor_id: int, body: FloorUpdate, session: Session = Depends(get_session)):
    floor = _get_or_404(session, floor_id)
    changes = body.model_dump(exclude_unset=True)
    for required in ("name", "level"):
        if required in changes and changes[required] is None:
            raise HTTPException(422, f"A floor must have a {required}.")

    if "stairs" in changes:
        changes.pop("stairs_x", None)
        changes.pop("stairs_y", None)
        raw_stairs = body.stairs or []
        placed_rects: list[tuple[int, int, int, int]] = []
        for s in raw_stairs:
            sw, sh = stair_dims(s.rot)
            if s.x + sw > GRID_W or s.y + sh > GRID_H:
                raise HTTPException(422, "Those stairs do not fit on the floor plan.")
            rect = (s.x, s.y, sw, sh)
            if any(rects_overlap(rect, other) for other in placed_rects):
                raise HTTPException(422, "Two staircases overlap on this floor.")
            placed_rects.append(rect)
        changes.pop("stairs")
        if raw_stairs:
            floor.stairs_x = raw_stairs[0].x
            floor.stairs_y = raw_stairs[0].y
            floor.stairs_json = json.dumps([s.model_dump() for s in raw_stairs])
        else:
            floor.stairs_x = None
            floor.stairs_y = None
            floor.stairs_json = None
    elif "stairs_x" in changes or "stairs_y" in changes:
        sx = changes.pop("stairs_x", floor.stairs_x)
        sy = changes.pop("stairs_y", floor.stairs_y)
        if sx is None or sy is None:
            floor.stairs_x = None
            floor.stairs_y = None
            floor.stairs_json = None
        else:
            floor.stairs_x = sx
            floor.stairs_y = sy
            floor.stairs_json = json.dumps([{"x": sx, "y": sy, "direction": "up"}])

    for field, value in changes.items():
        setattr(floor, field, value)
    session.add(floor)
    session.commit()
    session.refresh(floor)
    return _out(floor)


@router.delete("/{floor_id}", status_code=204)
def delete_floor(floor_id: int, session: Session = Depends(get_session)):
    floor = _get_or_404(session, floor_id)
    hid = floor.home_id
    remaining = session.exec(
        select(func.count()).select_from(Floor).where(Floor.home_id == hid)
    ).one()
    if remaining <= 1:
        raise HTTPException(409, "A home needs at least one floor.")
    if rooms_on_floor(session, floor):
        raise HTTPException(409, "This floor still has rooms. Move them to another floor first.")
    session.delete(floor)
    session.commit()
    return Response(status_code=204)
