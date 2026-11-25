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

from ..config import settings

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
FULL_MAX_PX = 1600
THUMB_PX = 160
_CACHE_FOREVER = {"Cache-Control": "public, max-age=31536000, immutable"}


def thumb_rel(rel: str) -> str:
    return rel[: -len(".jpg")] + ".thumb.jpg"


def version(rel: str) -> str:
    """The random token in the file name; used as ?v= so replaced photos bypass caches."""
    return Path(rel).stem.rsplit("-", 1)[-1]


def save_upload(upload: UploadFile, subdir: str, stem: str) -> str:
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

    full = image.copy()
    full.thumbnail((FULL_MAX_PX, FULL_MAX_PX))
    thumb = ImageOps.fit(image, (THUMB_PX, THUMB_PX), Image.Resampling.LANCZOS)

    rel = f"{subdir}/{stem}-{uuid.uuid4().hex[:8]}.jpg"
    (settings.media_dir / subdir).mkdir(parents=True, exist_ok=True)
    full.save(settings.media_dir / rel, "JPEG", quality=85, optimize=True)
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
