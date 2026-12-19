"""Human-friendly location codes.

    Room                   BED
    Floor cabinet in room  BED-1, BED-2
    Loft cabinet           BED-L1
    Wall cabinet           BED-W1
    Shelf/drawer inside    BED-1.1, BED-L1.2

Codes are unique per home. Numbers use "highest existing + 1", so deleting BED-L1 never causes BED-L2 to be
handed out twice, and a printed label is never reused for a different cabinet.
"""

import re
from typing import NamedTuple

from sqlmodel import Session, select

from ..models import Location

POSITION_LETTER = {"Loft": "L", "Wall": "W", "Floor": ""}


_CODE_RE = re.compile(r"([A-Z]{1,6}[1-9]?\d*)(?:-([LW]?)([1-9]\d*)((?:\.[1-9]\d*)*))?")
_LETTER_POSITION = {"L": "Loft", "W": "Wall", "": "Floor"}


class ParsedCode(NamedTuple):
    parent_code: str | None  # None for a room
    position: str | None  # Loft | Wall | Floor, only for direct children of a room


def parse_code(code: str) -> ParsedCode | None:
    """Split a label code into its parent's code and position; None if it is not a valid code.

    BED -> room; BED-L1 -> child of BED (Loft); BED-1.2 -> child of BED-1 (inside a cabinet).
    """
    m = _CODE_RE.fullmatch(code)
    if not m:
        return None
    room, letter, _number, inner = m.groups()
    if letter is None:
        return ParsedCode(None, None)
    if not inner:
        return ParsedCode(room, _LETTER_POSITION[letter])
    return ParsedCode(code.rsplit(".", 1)[0], None)


def _code_exists(session: Session, code: str, home_id: int) -> bool:
    return (
        session.exec(select(Location.id).where(Location.code == code, Location.home_id == home_id)).first()
        is not None
    )


def _next_number(session: Session, prefix: str, home_id: int) -> int:
    codes = session.exec(
        select(Location.code).where(Location.code.startswith(prefix), Location.home_id == home_id)
    ).all()
    pattern = re.compile(re.escape(prefix) + r"(\d+)")
    numbers = [int(m.group(1)) for c in codes if (m := pattern.fullmatch(c))]
    return max(numbers, default=0) + 1


def room_code(session: Session, name: str, requested: str | None = None, *, home_id: int) -> str:
    """3-letter prefix from the room name (or the requested one), made unique."""
    letters = re.sub(r"[^A-Za-z]", "", requested or name).upper()
    base = (letters[:3] or "LOC") if not requested else (letters or "LOC")
    candidate, n = base, 2
    while _code_exists(session, candidate, home_id):
        candidate = f"{base}{n}"
        n += 1
    return candidate


def next_child_code(session: Session, parent: Location, position: str | None) -> str:
    if parent.kind == "container":
        prefix = f"{parent.code}."
    else:
        prefix = f"{parent.code}-{POSITION_LETTER[position or 'Floor']}"
    return f"{prefix}{_next_number(session, prefix, parent.home_id)}"
