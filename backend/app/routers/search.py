import re

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, select

from ..services.auth import get_session
from ..models import Item, Location
from ..services.homes import get_home_or_404, item_effective_home_id, location_home_id, root_home_id
from ..schemas import SearchOut
from ..services.serialize import item_out, location_out

router = APIRouter(prefix="/api/search", tags=["search"])

MAX_ITEMS = 100
MAX_PLACES = 30


def _terms(q: str) -> list[str]:
    return [t for t in re.split(r"\s+", q.strip().lower()) if t]


def _loc_home(session: Session, loc: Location, by_id: dict[int, Location]) -> int | None:
    hid = location_home_id(loc)
    if hid is not None:
        return hid
    if loc.parent_id and loc.parent_id in by_id:
        return _loc_home(session, by_id[loc.parent_id], by_id)
    return root_home_id(session, loc.id)


@router.get("", response_model=SearchOut)
def search(
    q: str = "",
    home_id: int | None = Query(default=None, description="Limit results to one home"),
    session: Session = Depends(get_session),
):
    """Find items and places.

    Every word typed must match (so "blanket loft" finds blankets in a loft). Words are matched
    anywhere in:  item name / notes / tags  or  place name / type / hint / code  -- and also in the
    names and codes of the places an item sits in ("loft" finds everything stored in loft cabinets).
    """
    terms = _terms(q)
    query = q.strip()
    if not terms:
        return SearchOut(query=query, items=[], places=[], item_total=0, place_total=0)
    if home_id is not None:
        get_home_or_404(session, home_id)
    phrase = " ".join(terms)

    places = session.exec(select(Location)).all()
    by_id = {p.id: p for p in places}

    path_cache: dict[int, str] = {}

    def path_text(location_id: int | None) -> str:
        """Lower-case names + codes of a place and everything above it."""
        if location_id is None:
            return "adhoc unassigned"
        if location_id not in path_cache:
            parts, seen, cur = [], set(), by_id.get(location_id)
            while cur is not None and cur.id not in seen:
                seen.add(cur.id)
                parts.append(f"{cur.name} {cur.code}")
                cur = by_id.get(cur.parent_id) if cur.parent_id else None
            path_cache[location_id] = " ".join(parts).lower()
        return path_cache[location_id]

    def has_all(text: str) -> bool:
        return all(t in text for t in terms)

    # ---- places ----
    place_hits: list[tuple[int, str, Location]] = []
    for loc in places:
        if home_id is not None and _loc_home(session, loc, by_id) != home_id:
            continue
        own = " ".join(filter(None, [loc.name, loc.type, loc.hint, loc.code])).lower()
        if not has_all(own + " " + path_text(loc.id)):
            continue
        name = loc.name.lower()
        if loc.code.lower() == phrase:
            rank = 0  # typed the exact label code
        elif name.startswith(phrase):
            rank = 1
        elif has_all(own):
            rank = 2
        else:
            rank = 3  # only matches because it sits inside a matching place
        place_hits.append((rank, name, loc))
    place_hits.sort(key=lambda h: (h[0], h[1]))

    # ---- items ----
    item_hits: list[tuple[int, str, Item]] = []
    for item in session.exec(select(Item)).all():
        if home_id is not None and item_effective_home_id(session, item) != home_id:
            continue
        own = " ".join(filter(None, [item.name, item.description, item.tags.replace(",", " ")])).lower()
        if not has_all(own + " " + path_text(item.location_id)):
            continue
        name = item.name.lower()
        if name.startswith(phrase):
            rank = 0
        elif has_all(name):
            rank = 1
        elif has_all(own):
            rank = 2  # found in notes or tags
        else:
            rank = 3  # only matches because of where it is stored
        item_hits.append((rank, name, item))
    item_hits.sort(key=lambda h: (h[0], h[1]))

    return SearchOut(
        query=query,
        items=[item_out(session, i) for _, _, i in item_hits[:MAX_ITEMS]],
        places=[location_out(session, p) for _, _, p in place_hits[:MAX_PLACES]],
        item_total=len(item_hits),
        place_total=len(place_hits),
    )
