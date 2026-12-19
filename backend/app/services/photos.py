"""Photo storage: validate, normalise, resize, make a thumbnail, serve.

Every upload becomes two JPEG files under settings.media_dir:
    u<owner>/<subdir>/<stem>-<token>.jpg          full photo (max 1600px, rotated upright)
    u<owner>/<subdir>/<stem>-<token>.thumb.jpg    160px square crop for lists
File names contain a random token, so a replaced photo gets a new URL and browsers can
cache photo URLs for the signed-in user (`private`, never shared caches).

Nothing the user uploads is ever served as it came in: the picture is decoded, rotated, resized and
re-encoded as a fresh JPEG, so scripts or odd formats hidden in a file cannot survive.
"""

import io
import uuid
from pathlib import Path

from fastapi import HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlmodel import Session, select

from .. import scope
from ..config import settings
from ..models import AppConfig, User
from ..schemas import (
    DEFAULT_PHOTO_MAX_PX,
    DEFAULT_PHOTO_QUALITY,
    MAX_PHOTO_MAX_PX,
    MAX_PHOTO_QUALITY,
    MIN_PHOTO_MAX_PX,
    MIN_PHOTO_QUALITY,
)
from . import quota

MAX_UPLOAD_BYTES = settings.max_upload_mb * 1024 * 1024
FULL_MAX_PX = DEFAULT_PHOTO_MAX_PX
FULL_QUALITY = DEFAULT_PHOTO_QUALITY
THUMB_PX = 160
_PRIVATE_CACHE = {
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": "inline",
}


def get_app_config(session: Session) -> AppConfig | None:
    """This account's settings row (the session only sees its own)."""
    return session.exec(select(AppConfig)).first()


def get_photo_settings(session: Session) -> tuple[int, int]:
    """Return active (photo_max_px, photo_quality) from AppConfig with safe clamping."""
    row = get_app_config(session)
    raw_px = row.photo_max_px if row and row.photo_max_px is not None else FULL_MAX_PX
    raw_q = row.photo_quality if row and row.photo_quality is not None else FULL_QUALITY
    max_px = max(MIN_PHOTO_MAX_PX, min(MAX_PHOTO_MAX_PX, int(raw_px)))
    quality = max(MIN_PHOTO_QUALITY, min(MAX_PHOTO_QUALITY, int(raw_q)))
    return max_px, quality


def thumb_rel(rel: str) -> str:
    return rel[: -len(".jpg")] + ".thumb.jpg"


def version(rel: str) -> str:
    """The random token in the file name; used as ?v= so replaced photos bypass caches."""
    return Path(rel).stem.rsplit("-", 1)[-1]


def stored_size(rel: str | None) -> int:
    """Bytes on disk for a stored photo plus its thumbnail."""
    if not rel:
        return 0
    total = 0
    for name in (rel, thumb_rel(rel)):
        try:
            total += (settings.media_dir / name).stat().st_size
        except OSError:
            pass
    return total


def save_upload(
    upload: UploadFile,
    subdir: str,
    stem: str,
    *,
    max_px: int = FULL_MAX_PX,
    quality: int = FULL_QUALITY,
) -> str:
    """Store an uploaded picture and return its path relative to media_dir."""
    raw = upload.file.read(MAX_UPLOAD_BYTES + 1)
    if not raw:
        raise HTTPException(422, "The photo was empty. Please try again.")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            413, f"That photo is too big. Please choose one under {MAX_UPLOAD_BYTES // (1024 * 1024)} MB."
        )
    pixel_limit = settings.max_image_megapixels * 1_000_000
    try:
        with Image.open(io.BytesIO(raw)) as opened:
            if opened.width * opened.height > pixel_limit:  # checked before decoding: "decompression bombs"
                raise HTTPException(
                    422, "That picture is enormous. Please choose a normal photo (under about 40 megapixels)."
                )
            image = ImageOps.exif_transpose(opened).convert("RGB")  # phones store rotation in EXIF
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise HTTPException(
            422, "That file is not a picture we can use. Please choose a photo (JPG or PNG)."
        )

    safe_px = max(MIN_PHOTO_MAX_PX, min(MAX_PHOTO_MAX_PX, int(max_px)))
    safe_quality = max(MIN_PHOTO_QUALITY, min(MAX_PHOTO_QUALITY, int(quality)))

    full = image.copy()
    full.thumbnail((safe_px, safe_px), Image.Resampling.LANCZOS)
    thumb = ImageOps.fit(image, (THUMB_PX, THUMB_PX), Image.Resampling.LANCZOS)

    rel = f"{subdir}/{stem}-{uuid.uuid4().hex[:8]}.jpg"
    (settings.media_dir / subdir).mkdir(parents=True, exist_ok=True)
    full.save(settings.media_dir / rel, "JPEG", quality=safe_quality, optimize=True)
    thumb.save(settings.media_dir / thumb_rel(rel), "JPEG", quality=80)
    return rel


def store_photo(
    db: Session,
    user: User,
    upload: UploadFile,
    kind: str,
    stem: str,
    home_id: int,
    *,
    freed_bytes: int = 0,
) -> tuple[str, int]:
    """Rate-limit, check disk, save, and check the home owner's allowance. Returns (path, bytes on disk).

    `user` is who is uploading (rate limit, photo size settings); the space is charged to the account that
    owns the home. `freed_bytes` is what a replaced photo gives back. If the owner would go over their
    allowance the new files are removed again and nothing is left behind.
    """
    quota.check_upload_allowed(user)
    owner = db.get(User, scope.home_owner_id(db, home_id))
    max_px, quality = get_photo_settings(db)
    rel = save_upload(upload, f"h{home_id}/{kind}", stem, max_px=max_px, quality=quality)
    size = stored_size(rel)
    try:
        quota.ensure_room_for(db, owner, size, freed_bytes)
    except HTTPException:
        delete_files(rel)
        raise
    return rel, size


def delete_files(rel: str | None) -> None:
    if not rel:
        return
    for name in (rel, thumb_rel(rel)):
        (settings.media_dir / name).unlink(missing_ok=True)


def move_files(old_rel: str, new_rel: str) -> bool:
    """Move a stored photo and its thumbnail to a new relative path. False if the original is missing."""
    moved = False
    for old, new in ((old_rel, new_rel), (thumb_rel(old_rel), thumb_rel(new_rel))):
        src, dst = settings.media_dir / old, settings.media_dir / new
        if src.is_file():
            dst.parent.mkdir(parents=True, exist_ok=True)
            src.replace(dst)
            moved = moved or old == old_rel
    return moved


def file_response(rel: str | None, thumb: bool = False) -> FileResponse:
    if not rel:
        raise HTTPException(404, "There is no photo here yet.")
    path = settings.media_dir / (thumb_rel(rel) if thumb else rel)
    if not path.is_file():
        raise HTTPException(404, "The photo file is missing.")
    return FileResponse(path, media_type="image/jpeg", headers=_PRIVATE_CACHE)
