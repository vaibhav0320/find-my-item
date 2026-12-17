"""Multiple properties under one household password."""

from fastapi import HTTPException
from sqlmodel import Session, col, select

from ..models import Floor, Home, Item, Location
from ..schemas import clean_name
from .quota import ensure_homes_room

DEFAULT_HOME_NAME = "My home"


def default_home(session: Session) -> Home:
    """This account's first home (made on first use; sign-up already creates one)."""
    home = session.exec(select(Home).order_by(Home.id)).first()
    if home is not None:
        return home
    home = Home(name=DEFAULT_HOME_NAME)
    session.add(home)
    session.commit()
    session.refresh(home)
    return home


def get_home_or_404(session: Session, home_id: int) -> Home:
    home = session.get(Home, home_id)
    if home is None:
        raise HTTPException(404, "We could not find that home.")
    return home


def resolve_home_id(session: Session, home_id: int | None) -> int:
    if home_id is None:
        return default_home(session).id
    get_home_or_404(session, home_id)
    return home_id


def location_home_id(loc: Location) -> int | None:
    return getattr(loc, "home_id", None)


def root_home_id(session: Session, location_id: int) -> int | None:
    """Walk up to the room and return its home_id."""
    seen: set[int] = set()
    cur = session.get(Location, location_id)
    while cur is not None and cur.id not in seen:
        seen.add(cur.id)
        hid = location_home_id(cur)
        if hid is not None:
            return hid
        if cur.parent_id is None:
            break
        cur = session.get(Location, cur.parent_id)
    return None


def item_effective_home_id(session: Session, item: Item) -> int:
    if item.home_id is not None:
        return item.home_id
    if item.location_id is not None:
        hid = root_home_id(session, item.location_id)
        if hid is not None:
            return hid
    return default_home(session).id


def apply_item_destination(
    session: Session,
    item: Item,
    *,
    location_id: int | None,
    home_id: int | None,
) -> None:
    """Set item location and home together (cross-home moves)."""
    if location_id is not None:
        loc = session.get(Location, location_id)
        if loc is None:
            raise HTTPException(404, "We could not find that place.")
        hid = location_home_id(loc) or root_home_id(session, loc.id)
        if hid is None:
            raise HTTPException(422, "That place is not linked to a home.")
        item.location_id = location_id
        item.home_id = hid
        return
    if home_id is not None:
        resolved = resolve_home_id(session, home_id)
        item.location_id = None
        item.home_id = resolved
        return
    item.location_id = None
    # clearing place only — keep current home_id


def assert_location_in_home(session: Session, location_id: int, home_id: int) -> Location:
    loc = session.get(Location, location_id)
    if loc is None:
        raise HTTPException(404, "We could not find that place.")
    hid = location_home_id(loc)
    if loc.parent_id is not None and hid is None:
        hid = root_home_id(session, loc.id)
    if hid != home_id:
        raise HTTPException(422, "That place belongs to a different home.")
    return loc


def create_home(session: Session, name: str) -> Home:
    ensure_homes_room(session)
    clean = clean_name(name, "home name")
    assert clean is not None
    home = Home(name=clean)
    session.add(home)
    session.commit()
    session.refresh(home)
    floor = Floor(name="Ground floor", level=0, home_id=home.id)
    session.add(floor)
    session.commit()
    return home