"""Room geometry on the floor-plan grid: cut-out pieces, rooms inside rooms and partition walls.

A room is its rectangle (plan_x/y/w/h) minus its cuts. A room lying completely inside another takes that
floor space away from it. Cuts and walls are stored relative to the room, so they move with it.
Keep the rules in step with frontend/js/shapes.js.
"""

import json

Cell = tuple[int, int]


def load_list(raw: str | None) -> list[dict]:
    """A stored JSON list (cuts_json / walls_json); anything unreadable counts as empty."""
    try:
        value = json.loads(raw) if raw else []
    except ValueError:
        return []
    return [v for v in value if isinstance(v, dict)] if isinstance(value, list) else []


def rect_cells(x: int, y: int, w: int, h: int) -> set[Cell]:
    return {(x + i, y + j) for i in range(w) for j in range(h)}


def room_cells(w: int, h: int, cuts: list[dict], x: int = 0, y: int = 0) -> set[Cell]:
    """Floor squares of a room's own shape (before rooms inside it take their share)."""
    cells = rect_cells(x, y, w, h)
    for c in cuts:
        cells -= rect_cells(x + c["x"], y + c["y"], c["w"], c["h"])
    return cells


def is_one_piece(cells: set[Cell]) -> bool:
    if not cells:
        return False
    start = next(iter(cells))
    seen, todo = {start}, [start]
    while todo:
        cx, cy = todo.pop()
        for near in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
            if near in cells and near not in seen:
                seen.add(near)
                todo.append(near)
    return len(seen) == len(cells)


def cuts_error(w: int, h: int, cuts: list[dict]) -> str | None:
    for c in cuts:
        if c["x"] < 0 or c["y"] < 0 or c["w"] < 1 or c["h"] < 1 or c["x"] + c["w"] > w or c["y"] + c["h"] > h:
            return "A cut-out piece does not fit inside its room."
    cells = room_cells(w, h, cuts)
    if not cells:
        return "The cut-out pieces would remove the whole room."
    if not is_one_piece(cells):
        return "The cut-out pieces split a room in two. A room must stay in one piece."
    return None


def walls_error(w: int, h: int, walls: list[dict]) -> str | None:
    for wall in walls:
        along, across = (w, h) if wall["dir"] == "h" else (h, w)
        start, line = (wall["x"], wall["y"]) if wall["dir"] == "h" else (wall["y"], wall["x"])
        if start < 0 or wall["len"] < 1 or start + wall["len"] > along or not 0 < line < across:
            return "A wall does not fit inside its room."
        gap = wall.get("gap")
        if gap and gap["offset"] + gap["width"] > wall["len"]:
            return "A door or opening is longer than its wall."
    return None


def door_fits(cells: set[Cell], w: int, h: int, side: str, inset: int, offset: int, length: int) -> bool:
    """Every square of the door has floor on the room side and none behind it (a real wall of this room).

    `cells` are room-relative. `inset` is how far the wall sits in from that side of the room's rectangle.
    """
    for i in range(offset, offset + length):
        if side == "N":
            inside, outside = (i, inset), (i, inset - 1)
        elif side == "S":
            inside, outside = (i, h - inset - 1), (i, h - inset)
        elif side == "W":
            inside, outside = (inset, i), (inset - 1, i)
        else:
            inside, outside = (w - inset - 1, i), (w - inset, i)
        if inside not in cells or outside in cells:
            return False
    return True


def wall_run_length(cells: set[Cell], w: int, h: int, side: str, inset: int, offset: int) -> int:
    """Length of the unbroken piece of wall that passes through `offset` (0 when there is no wall there)."""
    if not door_fits(cells, w, h, side, inset, offset, 1):
        return 0
    start, end = offset, offset + 1
    while start > 0 and door_fits(cells, w, h, side, inset, start - 1, 1):
        start -= 1
    limit = w if side in ("N", "S") else h
    while end < limit and door_fits(cells, w, h, side, inset, end, 1):
        end += 1
    return end - start


def any_door_spot(cells: set[Cell], w: int, h: int, length: int) -> tuple[str, int, int, int] | None:
    """Some wall that can take a door, as (side, inset, offset, length), trying the bottom wall first."""
    for size in range(length, 0, -1):
        for side in ("S", "E", "N", "W"):
            depth, along = (h, w) if side in ("N", "S") else (w, h)
            for inset in range(depth):
                for offset in range(along - size + 1):
                    if door_fits(cells, w, h, side, inset, offset, size):
                        return side, inset, offset, size
    return None


def compatible(a: set[Cell], b: set[Cell]) -> bool:
    """Two rooms may share a floor when they share no square, or one lies completely inside the other."""
    return not (a & b) or a < b or b < a


def visible_cells(rooms: dict[int, set[Cell]]) -> dict[int, set[Cell]]:
    """Each room's floor after the rooms inside it have taken their share."""
    out: dict[int, set[Cell]] = {}
    for room_id, cells in rooms.items():
        left = set(cells)
        for other in rooms.values():
            if other < cells:
                left -= other
        out[room_id] = left
    return out


def wall_crosses(walls: list[dict], x: int, y: int, w: int, h: int) -> bool:
    """True when a partition runs through the middle of the rectangle (room-relative)."""
    for wall in walls:
        if wall["dir"] == "h":
            if y < wall["y"] < y + h and wall["x"] < x + w and wall["x"] + wall["len"] > x:
                return True
        elif x < wall["x"] < x + w and wall["y"] < y + h and wall["y"] + wall["len"] > y:
            return True
    return False
