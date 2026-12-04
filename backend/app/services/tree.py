from sqlmodel import Session, col, select

from ..models import Location
from ..schemas import BreadcrumbEntry


def path_for(session: Session, location_id: int | None) -> list[BreadcrumbEntry]:
    """Root-first breadcrumb for a location (the location itself is last)."""
    if location_id is None:
        return []
    chain: list[BreadcrumbEntry] = []
    current = session.get(Location, location_id)
    seen: set[int] = set()
    while current is not None and current.id not in seen:
        seen.add(current.id)
        chain.append(BreadcrumbEntry(id=current.id, name=current.name, code=current.code))
        current = session.get(Location, current.parent_id) if current.parent_id else None
    chain.reverse()
    return chain


def descendant_ids(session: Session, location_id: int) -> list[int]:
    """The location's id plus the ids of everything nested below it."""
    found = [location_id]
    frontier = [location_id]
    while frontier:
        children = session.exec(
            select(Location.id).where(col(Location.parent_id).in_(frontier))
        ).all()
        found.extend(children)
        frontier = list(children)
    return found


def find_by_token_or_code(session: Session, text: str) -> Location | None:
    """What a scanned label points at: an old random token, or the label code (BED-1.1)."""
    text = text.strip()
    loc = session.exec(select(Location).where(Location.qr_token == text)).first()
    if loc is None:
        loc = session.exec(select(Location).where(Location.code == text.upper())).first()
    return loc
