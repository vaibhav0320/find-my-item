from datetime import datetime, timezone
from uuid import uuid4

from sqlmodel import Field, SQLModel


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _token() -> str:
    return uuid4().hex[:12]


class Home(SQLModel, table=True):
    """A property (city flat, beach house, ...). Floors, places, and unplaced items belong to one home."""

    id: int | None = Field(default=None, primary_key=True)
    name: str
    created_at: datetime = Field(default_factory=_now)


class Location(SQLModel, table=True):
    """A room (kind="room") or anything inside a room (kind="container").

    Containers can nest to any depth: room -> cabinet -> shelf -> box ...
    """

    id: int | None = Field(default=None, primary_key=True)
    home_id: int | None = Field(default=None, foreign_key="home.id", index=True)
    name: str
    kind: str = Field(index=True)  # "room" | "container"
    parent_id: int | None = Field(default=None, foreign_key="location.id", index=True)
    code: str = Field(index=True, unique=True)  # e.g. BED, BED-1, BED-L1, BED-1.1
    type: str | None = None  # Wardrobe, Cupboard, Drawer, ...
    position: str | None = None  # Loft | Wall | Floor (only for direct children of a room)
    hint: str | None = None  # "Above the bed, use the step-stool"
    photo_path: str | None = None
    map_row: int | None = None  # legacy (first minimap); no longer used, column kept so old databases still open
    map_col: int | None = None  # legacy, see map_row
    # Floor plan (rooms only). Rectangle on a 40 x 28 snap grid; NULL = "place automatically" unless plan_unplaced.
    floor_id: int | None = Field(default=None, index=True)  # NULL = the default (ground) floor
    plan_unplaced: bool = Field(default=False)  # True = cleared off the map until placed again
    plan_x: int | None = None
    plan_y: int | None = None
    plan_w: int | None = None
    plan_h: int | None = None
    plan_rot: int | None = None  # 0 | 90 | 180 | 270 (orientation for room interior items)
    door_side: str | None = None  # N | E | S | W (first door, synced with doors_json)
    door_offset: int | None = None  # grid units along that wall, where the door starts
    doors_json: str | None = None  # JSON list of {"side": "N"|"E"|"S"|"W", "offset": int, "width"?: int}
    qr_token: str = Field(default_factory=_token, unique=True)
    created_at: datetime = Field(default_factory=_now)


class Floor(SQLModel, table=True):
    """A level of the home (Ground floor, First floor, Terrace ...). Rooms live on one floor."""

    id: int | None = Field(default=None, primary_key=True)
    home_id: int | None = Field(default=None, foreign_key="home.id", index=True)
    name: str
    level: int = Field(default=0, index=True)  # sort order: -1 basement, 0 ground, 1 first ...
    stairs_x: int | None = None  # optional stairs symbol on this floor's plan (first stair, synced)
    stairs_y: int | None = None
    stairs_json: str | None = None  # JSON list of {"x": int, "y": int, "direction": "up"|"down"}


class Item(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    home_id: int | None = Field(default=None, foreign_key="home.id", index=True)  # when location_id is null (adhoc)
    name: str = Field(index=True)
    description: str | None = None
    quantity: int = 1
    tags: str = ""  # comma separated
    location_id: int | None = Field(default=None, foreign_key="location.id", index=True)
    created_at: datetime = Field(default_factory=_now)
    updated_at: datetime = Field(default_factory=_now)


class Photo(SQLModel, table=True):
    """Extra photos for an item (upload endpoint arrives in Phase 3)."""

    id: int | None = Field(default=None, primary_key=True)
    item_id: int = Field(foreign_key="item.id", index=True)
    file_path: str
    created_at: datetime = Field(default_factory=_now)


class AuthConfig(SQLModel, table=True):
    """Single-row household auth store (salted scrypt password hash + signing secret)."""

    id: int | None = Field(default=1, primary_key=True)
    password_salt: str | None = None
    password_hash: str | None = None
    secret_key: str
    updated_at: datetime = Field(default_factory=_now)


class AppConfig(SQLModel, table=True):
    """Single-row household app settings store managed via the Admin panel."""

    id: int | None = Field(default=1, primary_key=True)
    map_max_zoom: float = Field(default=2.5)
    photo_max_px: int = Field(default=1600)
    photo_quality: int = Field(default=85)
    updated_at: datetime = Field(default_factory=_now)


