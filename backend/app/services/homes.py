"""Homes: creating them, finding the default one, and keeping items and places tied to a home."""

from fastapi import HTTPException
from sqlmodel import Session, col, select

from .. import scope
from ..models import Floor, Home, HomeMember, Item, Location, User
from ..schemas import clean_name
from .quota import ensure_homes_room

DEFAULT_HOME_NAME = "My home"


def default_home_id(session: Session) -> int | None:
    """The home that opens first: the one the person chose, else the first they own, else the first they belong to.

    A chosen home that is no longer reachable (left, removed, deleted) is simply skipped.
    """
    user_id = session.info[scope.USER_KEY]
    owners = session.info.get(scope.OWNERS_KEY, {})
    chosen = session.get(User, user_id).default_home_id
    if chosen in owners:
        return chosen
    mine = sorted(hid for hid, owner in owners.items() if owner == user_id)
    if mine:
        return mine[0]
    return min(owners) if owners else None


def default_home(session: Session) -> Home:
    """The home used when none is named. Signing up always creates one, so a missing home only happens
    if the person deleted every home they own and belong to no other."""
    home_id = default_home_id(session)
    if home_id is not None:
        return session.get(Home, home_id)
    return create_home(session, DEFAULT_HOME_NAME)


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
    """A new home owned by the signed-in person, who becomes its administrator."""
    user_id = session.info[scope.USER_KEY]
    ensure_homes_room(session, user_id)
    clean = clean_name(name, "home name")
    assert clean is not None
    me = session.get(User, user_id)
    home = Home(name=clean, owner_id=user_id)
    session.add(home)
    session.flush()
    session.add(HomeMember(home_id=home.id, user_id=user_id, email=me.email, role="admin"))
    session.commit()
    scope.reload_scope(session)  # the new home now counts as one of mine
    session.add(Floor(name="Ground floor", level=0, home_id=home.id))
    session.commit()
    session.refresh(home)
    return home
