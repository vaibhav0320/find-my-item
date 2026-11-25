from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

Position = Literal["Loft", "Wall", "Floor"]


def clean_name(value: str | None, what: str = "name") -> str | None:
    """Trim a name; a name made only of spaces is not a name. None passes through (unset in PATCH)."""
    if value is None:
        return None
    value = value.strip()
    if not value:
        raise ValueError(f"The {what} cannot be empty.")
    return value


def blank_to_none(value: str | None) -> str | None:
    """Optional text: trim it, and treat 'nothing but spaces' as not filled in."""
    if value is None:
        return None
    value = value.strip()
    return value or None


class BreadcrumbEntry(BaseModel):
    id: int
    name: str
    code: str


class PhotoOut(BaseModel):
    id: int
    url: str  # full photo, API path
    thumb_url: str  # small square thumbnail, API path


# ---------- locations ----------


class LocationCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    parent_id: int | None = None  # None -> a new room
    type: str | None = Field(default=None, max_length=40)
    position: Position | None = None  # only used when the parent is a room
    hint: str | None = Field(default=None, max_length=200)
    code_prefix: str | None = Field(default=None, max_length=6)  # rooms only, e.g. "KIT"

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        return clean_name(value)


class LocationRestore(BaseModel):
    """Re-create a place under the code already printed on its label."""

    code: str = Field(min_length=1, max_length=40)
    name: str = Field(min_length=1, max_length=80)
    type: str | None = Field(default=None, max_length=40)
    hint: str | None = Field(default=None, max_length=200)

    @field_validator("code")
    @classmethod
    def _code(cls, value: str) -> str:
        return value.strip().upper()

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        return clean_name(value)

    @field_validator("type", "hint")
    @classmethod
    def _optional_text(cls, value: str | None) -> str | None:
        return blank_to_none(value)


class LocationUpdate(BaseModel):
    """Position is deliberately not editable: it is baked into the code (BED-L1)."""

    name: str | None = Field(default=None, min_length=1, max_length=80)
    type: str | None = Field(default=None, max_length=40)
    hint: str | None = Field(default=None, max_length=200)

    @field_validator("name")
    @classmethod
    def _name(cls, value: str | None) -> str | None:
        return clean_name(value)

    @field_validator("type", "hint")
    @classmethod
    def _optional_text(cls, value: str | None) -> str | None:
        return blank_to_none(value)


DoorSide = Literal["N", "E", "S", "W"]
StairDirection = Literal["up", "down"]


class RoomDoor(BaseModel):
    side: DoorSide
    offset: int = Field(ge=0, le=40)


class PlanSlotIn(BaseModel):
    """Where one room sits on its floor plan. x, y, w, h all empty = place it automatically (unless unplaced)."""

    id: int
    unplaced: bool = False
    floor_id: int | None = None
    x: int | None = None
    y: int | None = None
    w: int | None = None
    h: int | None = None
    door_side: DoorSide | None = None
    door_offset: int | None = Field(default=None, ge=0, le=40)
    doors: list[RoomDoor] | None = Field(default=None, max_length=16)


class MapLayoutUpdate(BaseModel):
    """Save (or reset) the floor-plan rectangles of rooms. Applied all together or not at all."""

    positions: list[PlanSlotIn] = Field(default_factory=list, max_length=100)


# ---------- floors ----------


class FloorStair(BaseModel):
    x: int = Field(ge=0, le=37)
    y: int = Field(ge=0, le=24)
    direction: StairDirection = "up"


class FloorOut(BaseModel):
    id: int
    name: str
    level: int
    stairs_x: int | None
    stairs_y: int | None
    stairs: list[FloorStair] = Field(default_factory=list)


class FloorCreate(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    level: int = Field(default=1, ge=-5, le=20)

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        return clean_name(value, "floor name")


class FloorUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=40)
    level: int | None = Field(default=None, ge=-5, le=20)
    stairs_x: int | None = Field(default=None, ge=0, le=37)  # null clears the stairs
    stairs_y: int | None = Field(default=None, ge=0, le=24)
    stairs: list[FloorStair] | None = Field(default=None, max_length=12)

    @field_validator("name")
    @classmethod
    def _name(cls, value: str | None) -> str | None:
        return clean_name(value, "floor name")


class LocationOut(BaseModel):
    id: int
    name: str
    kind: str
    parent_id: int | None
    code: str
    type: str | None
    position: str | None
    hint: str | None
    floor_id: int | None = None  # rooms only; None = the default floor
    plan_unplaced: bool = False  # True when cleared off the map
    plan_x: int | None = None
    plan_y: int | None = None
    plan_w: int | None = None
    plan_h: int | None = None
    door_side: str | None = None
    door_offset: int | None = None
    doors: list[RoomDoor] = Field(default_factory=list)
    has_photo: bool
    photo_url: str | None
    thumb_url: str | None
    qr_url: str  # API path of the QR image, e.g. /api/locations/7/qr.png
    scan_url: str  # the address inside the QR code (what a phone opens)
    child_count: int  # direct children
    item_count: int  # items here and in everything below
    created_at: datetime


class LocationDetail(LocationOut):
    path: list[BreadcrumbEntry]  # root ... this location (inclusive)


class NextCodeOut(BaseModel):
    code: str


# ---------- items ----------


class ItemCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    quantity: int = Field(default=1, ge=1, le=100000)
    tags: list[str] = Field(default_factory=list)
    location_id: int

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        return clean_name(value, "item name")

    @field_validator("description")
    @classmethod
    def _notes(cls, value: str | None) -> str | None:
        return blank_to_none(value)


class BulkItemIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    quantity: int = Field(default=1, ge=1, le=100000)
    tags: list[str] = Field(default_factory=list)

    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Item names cannot be empty.")
        return value


class ItemBulkCreate(BaseModel):
    """Many new items for one place. Saved all together or not at all."""

    location_id: int
    items: list[BulkItemIn] = Field(min_length=1, max_length=100)


class ItemMove(BaseModel):
    """Move several existing items to one place. All move or none do."""

    item_ids: list[int] = Field(min_length=1, max_length=500)
    location_id: int


class ItemUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    quantity: int | None = Field(default=None, ge=1, le=100000)
    tags: list[str] | None = None
    location_id: int | None = None

    @field_validator("name")
    @classmethod
    def _name(cls, value: str | None) -> str | None:
        return clean_name(value, "item name")

    @field_validator("description")
    @classmethod
    def _notes(cls, value: str | None) -> str | None:
        return blank_to_none(value)


class ItemOut(BaseModel):
    id: int
    name: str
    description: str | None
    quantity: int
    tags: list[str]
    location_id: int
    floor_name: str | None = None
    location_path: list[BreadcrumbEntry]
    has_photo: bool
    thumb_url: str | None  # thumbnail of the first photo
    photos: list[PhotoOut]
    created_at: datetime
    updated_at: datetime


# ---------- search ----------


class SearchOut(BaseModel):
    query: str
    items: list[ItemOut]  # best matches first (capped)
    places: list[LocationOut]  # best matches first (capped)
    item_total: int  # matches before the cap
    place_total: int
