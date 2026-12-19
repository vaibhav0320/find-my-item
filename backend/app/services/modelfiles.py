"""3D model storage: cheap safety checks, file storage, and how a place refers to a model.

The browser does all the heavy work (reading the .glb, drawing the sprite sheet). The server only:

* checks the .glb container (header, length, small JSON part, no outside links, no compression that
  needs WebAssembly) without ever reading the mesh itself,
* decodes the sprite sheet picture and saves it again as a fresh PNG (so nothing odd hides in it),
* stores both files, serves them, and removes them again.

Files live in `media/models/u<owner>/` (private) and `media/models/public/` (the public library).
"""

from __future__ import annotations

import io
import json
import shutil
import struct
import uuid
from pathlib import Path

from fastapi import HTTPException, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, UnidentifiedImageError
from pydantic import ValidationError
from sqlalchemy import func, update
from sqlmodel import Session, select

from ..config import settings
from ..models import Location, Model3D, PublicModel
from ..schemas import ModelMeta, ModelRefOut
from ..scope import UNSCOPED

MB = 1024 * 1024
GLB_MAGIC = b"glTF"
_JSON_CHUNK = 0x4E4F534A
_MAX_JSON_BYTES = 8 * MB
# Compressed files need WebAssembly in the browser, which the page security policy does not allow.
_UNSUPPORTED_EXTENSIONS = {
    "KHR_draco_mesh_compression": "Draco",
    "EXT_meshopt_compression": "Meshopt",
    "KHR_texture_basisu": "KTX2",
}
_PRIVATE_CACHE = {
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
}


# ---------- checking uploads ----------


def _bad(message: str) -> HTTPException:
    return HTTPException(422, message)


def validate_glb(raw: bytes) -> None:
    """Raise a plain 422 unless `raw` looks like a self-contained, uncompressed binary glTF (.glb)."""
    if len(raw) < 28 or raw[:4] != GLB_MAGIC:
        raise _bad("That file is not a 3D model we can use. Please choose a .glb file.")
    version, total = struct.unpack_from("<II", raw, 4)
    if version != 2 or total != len(raw):
        raise _bad("That 3D model file looks damaged or is too old. Please export it again as .glb (glTF 2.0).")
    chunk_len, chunk_type = struct.unpack_from("<II", raw, 12)
    if chunk_type != _JSON_CHUNK or chunk_len > _MAX_JSON_BYTES or 20 + chunk_len > len(raw):
        raise _bad("That 3D model file looks damaged. Please export it again as .glb.")
    try:
        doc = json.loads(raw[20 : 20 + chunk_len].decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise _bad("That 3D model file looks damaged. Please export it again as .glb.")
    if not isinstance(doc, dict) or not str(doc.get("asset", {}).get("version", "")).startswith("2"):
        raise _bad("That 3D model file is not glTF version 2. Please export it again as .glb.")
    used = set(doc.get("extensionsRequired") or []) | set(doc.get("extensionsUsed") or [])
    for ext, label in _UNSUPPORTED_EXTENSIONS.items():
        if ext in used:
            raise _bad(
                f"This model uses {label} compression, which we cannot open yet. "
                "Please export it again without compression."
            )
    for kind in ("buffers", "images"):
        for entry in doc.get(kind) or []:
            uri = entry.get("uri") if isinstance(entry, dict) else None
            if uri is not None and not str(uri).startswith("data:"):
                raise _bad(
                    "This model needs other files next to it. Please save it as one single .glb file "
                    "with everything packed inside."
                )
    if not doc.get("meshes"):
        raise _bad("That file does not contain anything to show. Please choose another model.")


def parse_meta(text: str) -> ModelMeta:
    if len(text) > 4000:
        raise _bad("The model details are too large.")
    try:
        return ModelMeta.model_validate_json(text)
    except ValidationError:
        raise _bad("The model picture details are not valid. Please try adding the model again.")


def read_upload(upload: UploadFile, limit: int, too_big: str, empty: str) -> bytes:
    raw = upload.file.read(limit + 1)
    if not raw:
        raise _bad(empty)
    if len(raw) > limit:
        raise HTTPException(413, too_big)
    return raw


def read_glb_upload(upload: UploadFile) -> bytes:
    limit = settings.max_model_mb * MB
    raw = read_upload(
        upload,
        limit,
        f"That model is too big. Please choose one under {settings.max_model_mb} MB.",
        "The model file was empty. Please try again.",
    )
    validate_glb(raw)
    return raw


def read_sprite_upload(upload: UploadFile, meta: ModelMeta) -> bytes:
    """Decode the sprite sheet and return it re-encoded as PNG (with transparency)."""
    limit = settings.max_sprite_mb * MB
    raw = read_upload(
        upload,
        limit,
        "The model picture is too big. Please try again with a smaller model.",
        "The model picture was empty. Please try again.",
    )
    pixel_limit = min(settings.max_image_megapixels * 1_000_000, 4096 * 4096)
    try:
        with Image.open(io.BytesIO(raw)) as opened:
            if opened.width * opened.height > pixel_limit:
                raise _bad("The model picture is enormous. Please try again with a smaller model.")
            rows = -(-meta.frames // meta.cols)
            if opened.width < meta.cols * meta.frame_w or opened.height < rows * meta.frame_h:
                raise _bad("The model picture does not match its details. Please try adding the model again.")
            image = opened.convert("RGBA")
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise _bad("The model picture is not a picture we can use. Please try adding the model again.")
    out = io.BytesIO()
    image.save(out, "PNG", optimize=True)
    return out.getvalue()


# ---------- files on disk ----------


def private_dir(owner_id: int) -> str:
    return f"models/u{owner_id}"


PUBLIC_DIR = "models/public"


def write_files(subdir: str, glb: bytes, sprite_png: bytes) -> tuple[str, str]:
    """Save both files under a random name; returns their paths relative to media_dir."""
    token = uuid.uuid4().hex[:16]
    folder = settings.media_dir / subdir
    folder.mkdir(parents=True, exist_ok=True)
    glb_rel, sprite_rel = f"{subdir}/{token}.glb", f"{subdir}/{token}.png"
    (settings.media_dir / glb_rel).write_bytes(glb)
    (settings.media_dir / sprite_rel).write_bytes(sprite_png)
    return glb_rel, sprite_rel


def copy_files(subdir: str, glb_rel: str, sprite_rel: str) -> tuple[str, str]:
    """Copy an existing model's two files into `subdir` (publishing makes a copy, never a link)."""
    token = uuid.uuid4().hex[:16]
    folder = settings.media_dir / subdir
    folder.mkdir(parents=True, exist_ok=True)
    new_glb, new_sprite = f"{subdir}/{token}.glb", f"{subdir}/{token}.png"
    try:
        shutil.copyfile(settings.media_dir / glb_rel, settings.media_dir / new_glb)
        shutil.copyfile(settings.media_dir / sprite_rel, settings.media_dir / new_sprite)
    except OSError:
        delete_files(new_glb, new_sprite)
        raise HTTPException(404, "The model files are missing, so it cannot be shared.")
    return new_glb, new_sprite


def delete_files(*rels: str | None) -> None:
    for rel in rels:
        if rel:
            (settings.media_dir / rel).unlink(missing_ok=True)


def delete_private_folder(owner_id: int) -> None:
    shutil.rmtree(settings.media_dir / private_dir(owner_id), ignore_errors=True)


def version(rel: str) -> str:
    return Path(rel).stem


def file_response(rel: str, kind: str) -> FileResponse:
    path = settings.media_dir / rel
    if not path.is_file():
        raise HTTPException(404, "The model file is missing.")
    if kind == "glb":
        return FileResponse(path, media_type="model/gltf-binary", headers=_PRIVATE_CACHE)
    return FileResponse(path, media_type="image/png", headers=_PRIVATE_CACHE)


# ---------- usage, URLs and references ----------


def private_used_by(db: Session, model_id: int) -> int:
    """Places using a private model, across every home (an aggregate, so it ignores the home filter)."""
    return int(
        db.exec(
            select(func.count()).select_from(Location).where(Location.model_id == model_id).execution_options(**{UNSCOPED: True})
        ).one()
    )


def public_used_by(db: Session, model_id: int) -> int:
    return int(
        db.exec(
            select(func.count())
            .select_from(Location)
            .where(Location.public_model_id == model_id)
            .execution_options(**{UNSCOPED: True})
        ).one()
    )


def detach_private(db: Session, model_id: int) -> None:
    db.exec(update(Location).where(Location.model_id == model_id).values(model_id=None).execution_options(**{UNSCOPED: True}))


def detach_public(db: Session, model_id: int) -> None:
    db.exec(
        update(Location).where(Location.public_model_id == model_id).values(public_model_id=None).execution_options(**{UNSCOPED: True})
    )


def private_urls(model: Model3D) -> tuple[str, str]:
    v = version(model.sprite_path)
    return f"/api/models/{model.id}/sprite?v={v}", f"/api/models/{model.id}/file?v={version(model.glb_path)}"


def public_urls(model: PublicModel) -> tuple[str, str]:
    v = version(model.sprite_path)
    return f"/api/library/{model.id}/sprite?v={v}", f"/api/library/{model.id}/file?v={version(model.glb_path)}"


def meta_of(row: Model3D | PublicModel) -> ModelMeta:
    return ModelMeta.model_validate_json(row.meta_json)


def model_ref(db: Session, loc: Location) -> ModelRefOut | None:
    """The 3D look of a place for the map, or None for the plain box shape (also when a model went missing)."""
    if loc.model_id is not None:
        row = db.exec(select(Model3D).where(Model3D.id == loc.model_id).execution_options(**{UNSCOPED: True})).first()
        if row is not None:
            sprite, file = private_urls(row)
            return ModelRefOut(kind="private", id=row.id, name=row.name, sprite_url=sprite, file_url=file, meta=meta_of(row))
    elif loc.public_model_id is not None:
        row = db.get(PublicModel, loc.public_model_id)
        if row is not None and row.status == "public":
            sprite, file = public_urls(row)
            return ModelRefOut(kind="public", id=row.id, name=row.name, sprite_url=sprite, file_url=file, meta=meta_of(row))
    return None
