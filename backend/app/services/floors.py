from sqlmodel import Session, col, func, select

from ..models import Floor, Location
from .homes import default_home, resolve_home_id

GRID_W = 40  # floor plan snap grid, in units
GRID_H = 28
MIN_ROOM = 2  # smallest room side
DOOR_LEN = 3  # standard door width (clamped to wall length on 2-unit walls)
STAIRS_W = 3
STAIRS_H = 4


def stair_dims(rot: int = 0) -> tuple[int, int]:
    """Staircase footprint is 3x4 when oriented N/S (0°/180°) and 4x3 when oriented E/W (90°/270°)."""
    return (STAIRS_H, STAIRS_W) if rot in (90, 270) else (STAIRS_W, STAIRS_H)


def effective_door_len(wall_length: int) -> int:
    """Standard doors are 3 units wide so they stand out clearly, or 2 units on a 2-unit wall."""
    return min(DOOR_LEN, max(1, wall_length))


def default_floor(session: Session, home_id: int | None = None) -> Floor:
    """The floor rooms belong to when they name none: level 0, else the lowest. Created on first use."""
    hid = resolve_home_id(session, home_id)
    floors = session.exec(
        select(Floor).where(Floor.home_id == hid).order_by(Floor.level, Floor.id)
    ).all()
    if not floors:
        floor = Floor(name="Ground floor", level=0, home_id=hid)
        session.add(floor)
        session.commit()
        session.refresh(floor)
        return floor
    return next((f for f in floors if f.level == 0), floors[0])


def rooms_on_floor(session: Session, floor: Floor) -> int:
    """How many placed rooms are on this floor (rooms without a floor count for the default floor)."""
    is_placed = (col(Location.plan_unplaced).is_(None)) | (Location.plan_unplaced == False)  # noqa: E712
    home_filter = Location.home_id == floor.home_id
    query = select(func.count()).select_from(Location).where(
        Location.floor_id == floor.id, is_placed, home_filter
    )
    count = session.exec(query).one()
    if default_floor(session, floor.home_id).id == floor.id:
        count += session.exec(
            select(func.count()).select_from(Location).where(
                col(Location.parent_id).is_(None),
                col(Location.floor_id).is_(None),
                is_placed,
                home_filter,
            )
        ).one()
    return count


def rects_overlap(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> bool:
    """Rectangles (x, y, w, h) overlap when they share floor area. Sharing only a wall is fine."""
    return a[0] < b[0] + b[2] and a[0] + a[2] > b[0] and a[1] < b[1] + b[3] and a[1] + a[3] > b[1]
