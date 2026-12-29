import re
import unicodedata
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_serializer, model_validator

Position = Literal["Loft", "Wall", "Floor"]


_BIDI_AND_INVISIBLE = {
    *range(0x202A, 0x202F),  # bidi embeddings / overrides (text-direction tricks)
    *range(0x2066, 0x206A),  # bidi isolates
    0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF, 0x00AD,  # zero-width characters, soft hyphen
}


def strip_unsafe(value: str, *, multiline: bool = False) -> str:
    """Remove control characters and invisible direction tricks from user text.

    The browser always shows text with textContent (so it can never become HTML); this keeps the stored
    text itself clean for printing, search, email and logs. Newlines and tabs survive only when `multiline`.
    """
    keep = {"\n", "\t"} if multiline else set()
    value = value.replace("\r\n", "\n").replace("\r", "\n")
    return "".join(
        ch
        for ch in value
        if ch in keep or (unicodedata.category(ch) != "Cc" and ord(ch) not in _BIDI_AND_INVISIBLE)
    )


def clean_name(value: str | None, what: str = "name") -> str | None:
    """Trim a name; a name made only of spaces is not a name. None passes through (unset in PATCH)."""
    if value is None:
        return None
    value = strip_unsafe(value).strip()
    if not value:
        raise ValueError(f"The {what} cannot be empty.")
    return value


def blank_to_none(value: str | None) -> str | None:
    """Optional text: trim it, and treat 'nothing but spaces' as not filled in."""
    if value is None:
        return None
    value = strip_unsafe(value, multiline=True).strip()
    return value or None


MAX_TAGS = 30
MAX_TAG_LENGTH = 40


def clean_tags(values: list[str]) -> list[str]:
    """Trim tags, drop empty ones, keep them short and free of commas (tags are stored comma separated)."""
    out: list[str] = []
    for raw in values:
        tag = strip_unsafe(raw).replace(",", " ").strip()
        if tag:
            out.append(tag[:MAX_TAG_LENGTH])
    return out


# ---------- homes ----------


class HomeOut(BaseModel):
    id: int
    name: str
    created_at: datetime
    role: str = "admin"  # my role in this home: admin | editor | viewer
    is_owner: bool = True
    owner_email: str | None = None
    people: int = 1  # members plus waiting invitations
    people_limit: int = 4
    is_default: bool = False  # the home that opens first


class MemberOut(BaseModel):
    id: int
    email: str
    role: str
    pending: bool  # invited, but that address has not signed up yet
    status: str = "active"  # "invited" = has an account but has not answered yet
    is_owner: bool
    is_me: bool


class InvitationOut(BaseModel):
    """What the invited person may see before answering: who asked, which home it is called, and the role."""

    id: int
    home_name: str
    invited_by_email: str | None
    role: str


class InvitationAccepted(InvitationOut):
    home_id: int


class DefaultHomeIn(BaseModel):
    home_id: int


class MemberInvite(BaseModel):
    email: str = Field(max_length=254)
    role: Literal["editor", "viewer"] = "viewer"

    @field_validator("email")
    @classmethod
    def _email(cls, value: str) -> str:
        return clean_email(value)


class MemberRoleChange(BaseModel):
    role: Literal["admin", "editor", "viewer"]


class HomeCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        return clean_name(value, "home name")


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
    home_id: int | None = None  # required for new rooms when multiple homes exist
    type: str | None = Field(default=None, max_length=40)
    position: Position | None = None  # only used when the parent is a room
    hint: str | None = Field(default=None, max_length=200)
    code_prefix: str | None = Field(default=None, max_length=6)  # rooms only, e.g. "KIT"

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        return clean_name(value)

    @field_validator("type", "hint")
    @classmethod
    def _optional_text(cls, value: str | None) -> str | None:
        return blank_to_none(value)


class LocationRestore(BaseModel):
    """Re-create a place under the code already printed on its label."""

    code: str = Field(min_length=1, max_length=40)
    home_id: int | None = None  # which property to restore into (default: first home)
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
ItemRotation = Literal[0, 90, 180, 270]


class RoomDoor(BaseModel):
    side: DoorSide
    offset: int = Field(ge=0, le=40)
    width: int | None = Field(default=None, ge=1, le=8)
    inset: int = Field(default=0, ge=0, le=40)  # how far the wall sits in from that side (cut-out rooms)

    @model_serializer
    def _serialize(self) -> dict:
        out: dict = {"side": self.side, "offset": self.offset}
        if self.width is not None:
            out["width"] = self.width
        if self.inset:
            out["inset"] = self.inset
        return out


class RoomCut(BaseModel):
    """A piece cut out of a room's rectangle (room-relative), to make L, U and other shapes."""

    x: int = Field(ge=0, le=39)
    y: int = Field(ge=0, le=39)
    w: int = Field(ge=1, le=40)
    h: int = Field(ge=1, le=40)


class WallGap(BaseModel):
    offset: int = Field(ge=0, le=39)
    width: int = Field(ge=1, le=8)
    door: bool = True  # False = a plain open gap


class RoomWall(BaseModel):
    """A straight partition inside a room, on a grid line: `h` runs left-right from (x, y), `v` top-bottom."""

    x: int = Field(ge=0, le=40)
    y: int = Field(ge=0, le=40)
    dir: Literal["h", "v"]
    len: int = Field(ge=1, le=40)
    gap: WallGap | None = None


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
    cuts: list[RoomCut] | None = Field(default=None, max_length=12)  # None = keep what is saved
    walls: list[RoomWall] | None = Field(default=None, max_length=12)  # None = keep what is saved


class ContainerSlotIn(BaseModel):
    """Room-relative placement (0..room.w x 0..room.h) of a direct room item (shelf, table, sofa, wardrobe)."""

    id: int
    unplaced: bool = False
    x: int | None = None
    y: int | None = None
    w: int | None = None
    h: int | None = None
    rot: ItemRotation = 0
    height: int | None = Field(default=None, ge=50, le=200)  # percent of normal; None = keep what is saved


class MapLayoutUpdate(BaseModel):
    """Save (or reset) the floor-plan rectangles of rooms and room interior items. Applied atomically."""

    positions: list[PlanSlotIn] = Field(default_factory=list, max_length=100)
    containers: list[ContainerSlotIn] = Field(default_factory=list, max_length=500)


# ---------- floors ----------


class FloorStair(BaseModel):
    x: int = Field(ge=0, le=37)
    y: int = Field(ge=0, le=25)
    direction: StairDirection = "up"
    rot: ItemRotation = 0

    @model_serializer
    def _serialize(self) -> dict:
        out: dict = {"x": self.x, "y": self.y, "direction": self.direction}
        if self.rot:
            out["rot"] = self.rot
        return out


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


# ---------- 3D models (private library, public library, and how a place uses one) ----------


class ModelMeta(BaseModel):
    """How the browser laid out the sprite sheet. The map uses it to draw the right frame at the right size.

    The model is normalised in the browser so its footprint is about 1 unit wide: `bw` x `bd` x `bh` is its
    bounding box in those units. `ppu` = sprite pixels per unit along the screen's horizontal axis. Frame `k`
    shows the model with the camera turned `k * 360 / frames` degrees. `anchor_*` is where the middle of the
    model's floor footprint sits inside a frame (pixels).
    """

    model_config = ConfigDict(extra="forbid")

    v: Literal[1] = 1
    frames: int = Field(ge=4, le=64)
    cols: int = Field(ge=1, le=16)
    frame_w: int = Field(ge=16, le=1024)
    frame_h: int = Field(ge=16, le=1024)
    anchor_x: float = Field(ge=0, le=1024)
    anchor_y: float = Field(ge=0, le=1024)
    ppu: float = Field(gt=0, le=8192)
    bw: float = Field(gt=0, le=1000)
    bd: float = Field(gt=0, le=1000)
    bh: float = Field(gt=0, le=1000)
    tris: int = Field(default=0, ge=0, le=100_000_000)

    @model_validator(mode="after")
    def _fits(self):
        if self.cols * self.frame_w > 4096 or -(-self.frames // self.cols) * self.frame_h > 4096:
            raise ValueError("The sprite sheet is too large.")
        if self.anchor_x > self.frame_w or self.anchor_y > self.frame_h:
            raise ValueError("The model anchor is outside its frame.")
        return self


class ModelRefOut(BaseModel):
    """The 3D look a place uses (inside LocationOut)."""

    kind: Literal["private", "public"]
    id: int
    name: str
    sprite_url: str
    file_url: str  # the original .glb (for the interactive viewer)
    meta: ModelMeta


class LocationOut(BaseModel):
    id: int
    home_id: int | None = None
    home_name: str | None = None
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
    plan_rot: int = 0
    plan_height: int = 100
    door_side: str | None = None
    door_offset: int | None = None
    doors: list[RoomDoor] = Field(default_factory=list)
    cuts: list[RoomCut] = Field(default_factory=list)
    walls: list[RoomWall] = Field(default_factory=list)
    has_photo: bool
    photo_url: str | None
    thumb_url: str | None
    qr_url: str  # API path of the QR image, e.g. /api/locations/7/qr.png
    scan_url: str  # the address inside the QR code (what a phone opens)
    child_count: int  # direct children
    item_count: int  # items here and in everything below
    model: ModelRefOut | None = None  # uploaded 3D look (None = the plain box shape)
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
    tags: list[str] = Field(default_factory=list, max_length=MAX_TAGS)
    location_id: int | None = None
    home_id: int | None = None  # unplaced items only

    @field_validator("tags")
    @classmethod
    def _tags(cls, value: list[str]) -> list[str]:
        return clean_tags(value)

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
    tags: list[str] = Field(default_factory=list, max_length=MAX_TAGS)

    @field_validator("tags")
    @classmethod
    def _tags(cls, value: list[str]) -> list[str]:
        return clean_tags(value)

    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, value: str) -> str:
        value = clean_name(value, "item name") or ""
        if not value:
            raise ValueError("Item names cannot be empty.")
        return value


class ItemBulkCreate(BaseModel):
    """Many new items for one place (or unplaced / adhoc when location_id is null). Saved all together or not at all."""

    location_id: int | None = None
    home_id: int | None = None
    items: list[BulkItemIn] = Field(min_length=1, max_length=100)


class ItemMove(BaseModel):
    """Move several existing items to one place (or clear their place when location_id is null). All move or none do."""

    item_ids: list[int] = Field(min_length=1, max_length=500)
    location_id: int | None = None
    home_id: int | None = None  # destination home for unplaced cross-home moves


class ItemUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    quantity: int | None = Field(default=None, ge=1, le=100000)
    tags: list[str] | None = Field(default=None, max_length=MAX_TAGS)
    location_id: int | None = None
    home_id: int | None = None

    @field_validator("tags")
    @classmethod
    def _tags(cls, value: list[str] | None) -> list[str] | None:
        return None if value is None else clean_tags(value)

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
    home_id: int
    home_name: str
    name: str
    description: str | None
    quantity: int
    tags: list[str]
    location_id: int | None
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


# ---------- accounts ----------

EMAIL_RE = re.compile(r"[^@\s]{1,64}@[^@\s.]+(?:\.[^@\s.]+)*\.[^@\s.]{2,}")
MIN_PASSWORD = 8
MAX_PASSWORD = 128


def clean_email(value: str) -> str:
    value = strip_unsafe(value).strip().lower()
    if len(value) > 254 or not EMAIL_RE.fullmatch(value):
        raise ValueError("Please type a real email address, like name@example.com.")
    return value


class EmailIn(BaseModel):
    email: str = Field(max_length=254)

    @field_validator("email")
    @classmethod
    def _email(cls, value: str) -> str:
        return clean_email(value)


class SignupIn(EmailIn):
    password: str = Field(max_length=MAX_PASSWORD)


class CodeIn(EmailIn):
    code: str = Field(max_length=12)

    @field_validator("code")
    @classmethod
    def _code(cls, value: str) -> str:
        digits = re.sub(r"\s+", "", value)
        if not re.fullmatch(r"\d{6}", digits):
            raise ValueError("The code is 6 numbers.")
        return digits


class ResetIn(CodeIn):
    new_password: str = Field(max_length=MAX_PASSWORD)


class AuthLoginIn(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(min_length=1, max_length=MAX_PASSWORD)
    remember: bool = True

    @field_validator("email")
    @classmethod
    def _email(cls, value: str) -> str:
        return strip_unsafe(value).strip().lower()


class AuthPasswordUpdate(BaseModel):
    current_password: str = Field(min_length=1, max_length=MAX_PASSWORD)
    new_password: str = Field(max_length=MAX_PASSWORD)


class AccountDelete(BaseModel):
    password: str = Field(min_length=1, max_length=MAX_PASSWORD)
    delete_shared: bool = False  # also delete homes I own that other people use (otherwise they must be handed over)


class TransferIn(BaseModel):
    member_id: int
    password: str = Field(min_length=1, max_length=MAX_PASSWORD)
    leave: bool = False  # also leave the home once it has been handed over


class MessageOut(BaseModel):
    message: str


class AuthStatusOut(BaseModel):
    authenticated: bool
    email: str | None = None
    signups_open: bool = True
    is_superadmin: bool = False


class AuthLoginOut(BaseModel):
    authenticated: bool = True
    token: str
    expires_at: datetime
    email: str


class UsageOut(BaseModel):
    email: str
    is_superadmin: bool = False
    storage_used_bytes: int
    storage_limit_bytes: int
    photo_limit_bytes_per_upload: int
    items: int
    items_limit: int
    places: int
    places_limit: int
    homes: int
    homes_limit: int


# ---------- admin app settings ----------


DEFAULT_MAP_MAX_ZOOM = 2.5
DEFAULT_PHOTO_MAX_PX = 1600
MIN_PHOTO_MAX_PX = 600
MAX_PHOTO_MAX_PX = 2400
DEFAULT_PHOTO_QUALITY = 85
MIN_PHOTO_QUALITY = 50
MAX_PHOTO_QUALITY = 95


class AppSettingsOut(BaseModel):
    map_max_zoom: float = DEFAULT_MAP_MAX_ZOOM
    photo_max_px: int = DEFAULT_PHOTO_MAX_PX
    photo_quality: int = DEFAULT_PHOTO_QUALITY


class AppSettingsUpdate(BaseModel):
    map_max_zoom: float | None = Field(default=None, ge=1.0, le=4.0)
    photo_max_px: int | None = Field(default=None, ge=MIN_PHOTO_MAX_PX, le=MAX_PHOTO_MAX_PX)
    photo_quality: int | None = Field(default=None, ge=MIN_PHOTO_QUALITY, le=MAX_PHOTO_QUALITY)

    @field_validator("map_max_zoom")
    @classmethod
    def _round_zoom(cls, value: float | None) -> float | None:
        if value is None:
            return None
        return round(float(value), 2)




# ---------- administration ----------


class AdminUserOut(BaseModel):
    id: int
    email: str
    is_superadmin: bool
    disabled: bool
    created_at: datetime
    last_login: datetime | None = None
    storage_used_bytes: int
    storage_limit_bytes: int
    quota_mb: int | None = None  # this account's own limit, or None for the server default
    items: int
    places: int
    homes: int


class AdminUserPatch(BaseModel):
    quota_mb: int | None = Field(default=None, ge=0, le=100_000)
    use_default_quota: bool = False  # true = go back to the server default (quota_mb is ignored)
    disabled: bool | None = None
    is_superadmin: bool | None = None


class AdminOverviewOut(BaseModel):
    users: int
    admins: int
    disabled: int
    pending_signups: int
    max_users: int
    storage_used_bytes: int
    default_quota_mb: int
    free_disk_bytes: int


# ---------- 3D model library routes ----------

ShareStatus = Literal["private", "pending", "public", "rejected"]


class ModelOut(BaseModel):
    """One of MY private models."""

    id: int
    name: str
    sprite_url: str
    file_url: str
    meta: ModelMeta
    glb_bytes: int
    sprite_bytes: int
    used_by: int  # places using it (that I can see)
    share_status: ShareStatus = "private"
    reject_reason: str | None = None
    created_at: datetime


class ModelRename(BaseModel):
    name: str = Field(min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        return clean_name(value, "model name")


class PublicModelOut(BaseModel):
    """A model in the public library as ordinary people see it."""

    id: int
    name: str
    category: str | None = None
    sprite_url: str
    file_url: str
    meta: ModelMeta
    glb_bytes: int
    used_by: int


class LocationMapTurn(BaseModel):
    """Turn a shelf or piece of furniture 90° on the room map (same as Rotate in the map editor)."""

    direction: Literal["left", "right"] = "right"


class LocationModelSet(BaseModel):
    """Choose the 3D look of a place. Send both as null to go back to the plain box shape."""

    model_id: int | None = None
    public_model_id: int | None = None

    @model_validator(mode="after")
    def _one(self):
        if self.model_id is not None and self.public_model_id is not None:
            raise ValueError("Choose either one of your models or one from the library, not both.")
        return self


class AdminModelOut(BaseModel):
    scope: Literal["public", "pending", "rejected", "private"]
    id: int
    name: str
    category: str | None = None
    owner_email: str | None = None  # private models: whose; shared ones: who submitted it
    sprite_url: str  # admin routes, e.g. /api/admin/models/private/3/sprite
    file_url: str
    meta: ModelMeta
    glb_bytes: int
    sprite_bytes: int
    used_by: int
    reject_reason: str | None = None
    created_at: datetime


class AdminModelPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    category: str | None = Field(default=None, max_length=40)

    @field_validator("name")
    @classmethod
    def _name(cls, value: str | None) -> str | None:
        return clean_name(value, "model name")

    @field_validator("category")
    @classmethod
    def _category(cls, value: str | None) -> str | None:
        return blank_to_none(value)


class AdminModelReject(BaseModel):
    reason: str | None = Field(default=None, max_length=200)

    @field_validator("reason")
    @classmethod
    def _reason(cls, value: str | None) -> str | None:
        return blank_to_none(value)


class ModelLogOut(BaseModel):
    id: int
    admin_email: str
    action: str
    target_kind: str
    target_name: str
    owner_email: str | None = None
    created_at: datetime
