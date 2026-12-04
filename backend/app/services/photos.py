"""Photo storage: validate, normalise, resize, make a thumbnail, serve.

Every upload becomes two JPEG files under settings.media_dir:
    <subdir>/<stem>-<token>.jpg          full photo (max 1600px, rotated upright)
    <subdir>/<stem>-<token>.thumb.jpg    160px square crop for lists
File names contain a random token, so a replaced photo gets a new URL and browsers can
cache photo URLs forever.
"""

import io
import uuid
from pathlib import Path

from fastapi import HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlmodel import Session

from ..config import settings
from ..models import AppConfig
from ..schemas import (
    DEFAULT_PHOTO_MAX_PX,
    DEFAULT_PHOTO_QUALITY,
    MAX_PHOTO_MAX_PX,
    MAX_PHOTO_QUALITY,
    MIN_PHOTO_MAX_PX,
    MIN_PHOTO_QUALITY,
)

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
FULL_MAX_PX = DEFAULT_PHOTO_MAX_PX
FULL_QUALITY = DEFAULT_PHOTO_QUALITY
THUMB_PX = 160
_CACHE_FOREVER = {"Cache-Control": "public, max-age=31536000, immutable"}


def get_photo_settings(session: Session) -> tuple[int, int]:
    """Return active (photo_max_px, photo_quality) from AppConfig with safe clamping."""
    row = session.get(AppConfig, 1)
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
        raise HTTPException(413, "That photo is too big. Please choose one under 20 MB.")
    try:
        with Image.open(io.BytesIO(raw)) as opened:
            image = ImageOps.exif_transpose(opened).convert("RGB")  # phones store rotation in EXIF
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError):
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


def delete_files(rel: str | None) -> None:
    if not rel:
        return
    for name in (rel, thumb_rel(rel)):
        (settings.media_dir / name).unlink(missing_ok=True)


def file_response(rel: str | None, thumb: bool = False) -> FileResponse:
    if not rel:
        raise HTTPException(404, "There is no photo here yet.")
    path = settings.media_dir / (thumb_rel(rel) if thumb else rel)
    if not path.is_file():
        raise HTTPException(404, "The photo file is missing.")
    return FileResponse(path, media_type="image/jpeg", headers=_CACHE_FOREVER)
