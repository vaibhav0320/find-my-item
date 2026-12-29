from datetime import datetime, timezone
from uuid import uuid4

from sqlalchemy import UniqueConstraint
from sqlmodel import Field, SQLModel


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _token() -> str:
    return uuid4().hex[:12]


class User(SQLModel, table=True):
    """One account. Homes are owned by one account (`Home.owner_id`) and can be shared (`HomeMember`)."""

    id: int | None = Field(default=None, primary_key=True)
    email: str = Field(index=True, unique=True)  # lower-case; this is the sign-in id
    password_hash: str  # "scrypt$n$r$p$salt$hash"
    token_version: int = 0  # bump to sign out every device (password change / reset)
    quota_mb: int | None = None  # per-user override of FMI_USER_QUOTA_MB (set with scripts/manage_users.py)
    is_superadmin: bool = False  # site administrator: /api/admin/* (accounts, quotas, caps), never anyone's content
    disabled: bool = False  # cannot sign in and existing sessions stop working
    default_home_id: int | None = None  # the home that opens first (no foreign key: it may be left or deleted later)
    created_at: datetime = Field(default_factory=_now)
    last_login: datetime | None = None


class EmailCode(SQLModel, table=True):
    """A 6-digit code waiting to be typed in. A sign-up lives here until the email is proven."""

    id: int | None = Field(default=None, primary_key=True)
    purpose: str = Field(index=True)  # "signup" | "reset"
    email: str = Field(index=True)
    password_hash: str | None = None  # signup: the chosen password, kept hashed until verified
    code_hash: str
    attempts: int = 0
    expires_at: datetime
    last_sent_at: datetime = Field(default_factory=_now)
    created_at: datetime = Field(default_factory=_now)

    __table_args__ = (UniqueConstraint("purpose", "email"),)


class ServerSecret(SQLModel, table=True):
    """Single row holding the key that signs session tokens (unless FMI_SECRET_KEY is set)."""

    id: int | None = Field(default=1, primary_key=True)
    secret_key: str


class Home(SQLModel, table=True):
    """A property (city flat, beach house, ...). Floors, places, and items belong to one home.

    `owner_id` is the account that owns the home: its storage and counts are charged to that account,
    and every row inside the home carries the same `owner_id`. People are let in through `HomeMember`.
    """

    id: int | None = Field(default=None, primary_key=True)
    owner_id: int | None = Field(default=None, foreign_key="user.id", index=True)
    name: str
    created_at: datetime = Field(default_factory=_now)


ROLES = ("admin", "editor", "viewer")


class HomeMember(SQLModel, table=True):
    """Who may use a home, and how.

    `status` is "invited" until the person accepts (an invited person sees nothing of the home) and then
    "active". `user_id` is empty while an invitation waits for that address to sign up.
    """

    id: int | None = Field(default=None, primary_key=True)
    home_id: int = Field(foreign_key="home.id", index=True)
    user_id: int | None = Field(default=None, foreign_key="user.id", index=True)
    email: str = Field(index=True)  # lower-case
    role: str = "viewer"  # "admin" | "editor" | "viewer"
    status: str = "active"  # "invited" (not answered yet) | "active"
    invited_by: int | None = Field(default=None, foreign_key="user.id")
    created_at: datetime = Field(default_factory=_now)

    __table_args__ = (UniqueConstraint("home_id", "email"),)


class Location(SQLModel, table=True):
    """A room (kind="room") or anything inside a room (kind="container").

    Containers can nest to any depth: room -> cabinet -> shelf -> box ...
    """

    __table_args__ = (UniqueConstraint("home_id", "code"),)

    id: int | None = Field(default=None, primary_key=True)
    owner_id: int | None = Field(default=None, foreign_key="user.id", index=True)
    home_id: int | None = Field(default=None, foreign_key="home.id", index=True)
    name: str
    kind: str = Field(index=True)  # "room" | "container"
    parent_id: int | None = Field(default=None, foreign_key="location.id", index=True)
    code: str = Field(index=True)  # e.g. BED, BED-1, BED-L1, BED-1.1 (unique per home)
    type: str | None = None  # Wardrobe, Cupboard, Drawer, ...
    position: str | None = None  # Loft | Wall | Floor (only for direct children of a room)
    hint: str | None = None  # "Above the bed, use the step-stool"
    photo_path: str | None = None
    photo_bytes: int = 0  # disk used by the photo + thumbnail (counts toward the owner's quota)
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
    plan_height: int | None = None  # how tall furniture is drawn on the 3D map, in percent; None = normal
    door_side: str | None = None  # N | E | S | W (first door, synced with doors_json)
    door_offset: int | None = None  # grid units along that wall, where the door starts
    doors_json: str | None = None  # JSON list of {"side": "N"|"E"|"S"|"W", "offset": int, "width"?: int, "inset"?: int}
    cuts_json: str | None = None  # rooms: pieces cut out of the rectangle, [{"x","y","w","h"}] room-relative
    walls_json: str | None = None  # rooms: partition walls, [{"x","y","dir": "h"|"v","len","gap"?}] room-relative
    # Optional uploaded 3D look for the mini map (at most one of the two is set). No foreign keys on purpose:
    # a deleted / unpublished model just leaves the place on its plain box shape (see services/modelfiles.py).
    model_id: int | None = Field(default=None, index=True)  # a Model3D in somebody's private library
    public_model_id: int | None = Field(default=None, index=True)  # an approved PublicModel
    qr_token: str = Field(default_factory=_token, unique=True)
    created_at: datetime = Field(default_factory=_now)


class Floor(SQLModel, table=True):
    """A level of the home (Ground floor, First floor, Terrace ...). Rooms live on one floor."""

    id: int | None = Field(default=None, primary_key=True)
    owner_id: int | None = Field(default=None, foreign_key="user.id", index=True)
    home_id: int | None = Field(default=None, foreign_key="home.id", index=True)
    name: str
    level: int = Field(default=0, index=True)  # sort order: -1 basement, 0 ground, 1 first ...
    stairs_x: int | None = None  # optional stairs symbol on this floor's plan (first stair, synced)
    stairs_y: int | None = None
    stairs_json: str | None = None  # JSON list of {"x": int, "y": int, "direction": "up"|"down"}


class Item(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    owner_id: int | None = Field(default=None, foreign_key="user.id", index=True)
    home_id: int | None = Field(default=None, foreign_key="home.id", index=True)  # always set
    name: str = Field(index=True)
    description: str | None = None
    quantity: int = 1
    tags: str = ""  # comma separated
    location_id: int | None = Field(default=None, foreign_key="location.id", index=True)
    created_at: datetime = Field(default_factory=_now)
    updated_at: datetime = Field(default_factory=_now)


class Photo(SQLModel, table=True):
    """Extra photos for an item."""

    id: int | None = Field(default=None, primary_key=True)
    owner_id: int | None = Field(default=None, foreign_key="user.id", index=True)
    home_id: int | None = Field(default=None, foreign_key="home.id", index=True)
    item_id: int = Field(foreign_key="item.id", index=True)
    file_path: str
    bytes: int = 0  # disk used by the photo + thumbnail (counts toward the owner's quota)
    created_at: datetime = Field(default_factory=_now)


class AppConfig(SQLModel, table=True):
    """Per-account app settings (map zoom, photo size / quality), one row per owner."""

    id: int | None = Field(default=None, primary_key=True)
    owner_id: int | None = Field(default=None, foreign_key="user.id", index=True, unique=True)
    map_max_zoom: float = Field(default=2.5)
    photo_max_px: int = Field(default=1600)
    photo_quality: int = Field(default=85)
    updated_at: datetime = Field(default_factory=_now)


class Model3D(SQLModel, table=True):
    """A person's PRIVATE 3D model (a .glb the browser turned into a map sprite sheet).

    Belongs to the account, not to a home: `app/scope.py` only shows it to its owner. People in a shared home see
    it through the places that use it (`routers/models3d.py`). The server never parses the mesh.
    """

    id: int | None = Field(default=None, primary_key=True)
    owner_id: int | None = Field(default=None, foreign_key="user.id", index=True)
    name: str
    glb_path: str  # relative to media_dir
    sprite_path: str  # PNG sprite sheet
    meta_json: str  # validated by schemas.ModelMeta
    glb_bytes: int = 0
    sprite_bytes: int = 0
    created_at: datetime = Field(default_factory=_now)


class PublicModel(SQLModel, table=True):
    """The PUBLIC library, shared by every account. It is NOT owned (no `owner_id`) and not scoped.

    A user's "Share with everyone" makes a COPY here with status `pending`; an administrator approves it
    (`public`) or rejects it. Only `public` rows are visible to ordinary users.
    """

    id: int | None = Field(default=None, primary_key=True)
    name: str
    category: str | None = None
    status: str = Field(default="pending", index=True)  # "pending" | "public" | "rejected"
    glb_path: str
    sprite_path: str
    meta_json: str
    glb_bytes: int = 0
    sprite_bytes: int = 0
    submitted_by_user_id: int | None = Field(default=None, foreign_key="user.id", index=True)
    source_model_id: int | None = Field(default=None, index=True)  # the private Model3D it was copied from
    reject_reason: str | None = None
    reviewed_by: int | None = None
    reviewed_at: datetime | None = None
    created_at: datetime = Field(default_factory=_now)


class ModelAdminLog(SQLModel, table=True):
    """What administrators did to models (names only, never file contents)."""

    id: int | None = Field(default=None, primary_key=True)
    admin_id: int | None = Field(default=None, foreign_key="user.id")
    admin_email: str = ""
    action: str  # "approve" | "reject" | "unpublish" | "delete" | "upload" | "rename" ...
    target_kind: str  # "public" | "private"
    target_id: int | None = None
    target_name: str = ""
    owner_email: str | None = None
    created_at: datetime = Field(default_factory=_now)


# Rows that live inside a home. `app/scope.py` shows a signed-in person only the homes they belong to
# and only lets editors / admins of a home change these rows.
HOME_BOUND = (Location, Floor, Item, Photo)
# Every table with an `owner_id` (the account charged for it).
OWNED_MODELS = (Home, *HOME_BOUND, AppConfig, Model3D)
