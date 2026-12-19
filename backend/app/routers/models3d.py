"""3D models: my PRIVATE library (`/api/models`) and the PUBLIC library (`/api/library`).

Private models are owner-scoped (`scope.py` filters `Model3D` to the signed-in account). People in a shared home
can still see a model that a place of that home uses (file and sprite only), and nothing else about it.
The public library is global: everybody signed in can read approved models, only administrators change it
(`routers/admin_models.py`). Sharing a private model makes a COPY with status `pending`.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import update
from sqlmodel import Session, col, func, select

from ..config import settings
from ..database import get_db
from ..models import Location, Model3D, PublicModel, User
from ..schemas import ModelOut, ModelRename, PublicModelOut, ShareStatus, clean_name
from ..scope import UNSCOPED
from ..services import modelfiles as mf
from ..services import quota
from ..services.auth import current_user, get_session

router = APIRouter(prefix="/api/models", tags=["models"])
library = APIRouter(prefix="/api/library", tags=["models"])


# ---------- helpers ----------


def _own_or_404(session: Session, model_id: int) -> Model3D:
    row = session.get(Model3D, model_id)
    if row is None:
        raise HTTPException(404, "We could not find that model.")
    return row


def _visible_or_404(session: Session, model_id: int) -> Model3D:
    """Mine, or one used by a place in a home I belong to (the home filter on `Location` decides)."""
    row = session.get(Model3D, model_id)
    if row is not None:
        return row
    used = session.exec(select(Location.id).where(Location.model_id == model_id).limit(1)).first()
    if used is not None:
        row = session.exec(select(Model3D).where(Model3D.id == model_id).execution_options(**{UNSCOPED: True})).first()
        if row is not None:
            return row
    raise HTTPException(404, "We could not find that model.")


def share_state(db: Session, user_id: int, model_id: int) -> tuple[ShareStatus, str | None]:
    row = db.exec(
        select(PublicModel)
        .where(PublicModel.source_model_id == model_id, PublicModel.submitted_by_user_id == user_id)
        .order_by(PublicModel.id.desc())
    ).first()
    if row is None:
        return "private", None
    return row.status, row.reject_reason  # type: ignore[return-value]


def _out(session: Session, user: User, row: Model3D) -> ModelOut:
    sprite, file = mf.private_urls(row)
    status, reason = share_state(session, user.id, row.id)
    return ModelOut(
        id=row.id,
        name=row.name,
        sprite_url=sprite,
        file_url=file,
        meta=mf.meta_of(row),
        glb_bytes=row.glb_bytes,
        sprite_bytes=row.sprite_bytes,
        used_by=mf.private_used_by(session, row.id),
        share_status=status,
        reject_reason=reason,
        created_at=row.created_at,
    )


# ---------- my private models ----------


@router.get("", response_model=list[ModelOut])
def list_models(session: Session = Depends(get_session), user: User = Depends(current_user)):
    rows = session.exec(select(Model3D).order_by(Model3D.id.desc())).all()
    return [_out(session, user, r) for r in rows]


@router.post("", response_model=ModelOut, status_code=201)
def add_model(
    name: str = Form(...),
    meta: str = Form(...),
    glb: UploadFile = File(...),
    sprite: UploadFile = File(...),
    session: Session = Depends(get_session),
    user: User = Depends(current_user),
):
    """Save a new private model. The browser already made the sprite sheet from the .glb."""
    try:
        clean = clean_name(name, "model name")
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    if not clean or len(clean) > 80:
        raise HTTPException(422, "Please give the model a name of up to 80 letters.")
    quota.check_upload_allowed(user)
    parsed = mf.parse_meta(meta)
    glb_raw = mf.read_glb_upload(glb)
    sprite_png = mf.read_sprite_upload(sprite, parsed)
    quota.ensure_model_room(session, user.id, len(glb_raw) + len(sprite_png))
    glb_rel, sprite_rel = mf.write_files(mf.private_dir(user.id), glb_raw, sprite_png)
    row = Model3D(
        name=clean,
        glb_path=glb_rel,
        sprite_path=sprite_rel,
        meta_json=parsed.model_dump_json(),
        glb_bytes=len(glb_raw),
        sprite_bytes=len(sprite_png),
    )
    try:
        session.add(row)
        session.commit()
    except Exception:
        session.rollback()
        mf.delete_files(glb_rel, sprite_rel)
        raise
    session.refresh(row)
    return _out(session, user, row)


@router.get("/{model_id}", response_model=ModelOut)
def get_model(model_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)):
    return _out(session, user, _own_or_404(session, model_id))


@router.patch("/{model_id}", response_model=ModelOut)
def rename_model(
    model_id: int,
    body: ModelRename,
    session: Session = Depends(get_session),
    user: User = Depends(current_user),
):
    row = _own_or_404(session, model_id)
    row.name = body.name
    session.add(row)
    session.commit()
    session.refresh(row)
    return _out(session, user, row)


@router.delete("/{model_id}", status_code=204)
def delete_model(model_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)):
    """Delete my model. Places that used it go back to the plain box shape. A copy already approved for the
    public library stays there (it is a separate copy); one still waiting is withdrawn."""
    row = _own_or_404(session, model_id)
    mf.detach_private(session, row.id)
    waiting = session.exec(
        select(PublicModel).where(
            PublicModel.source_model_id == row.id,
            PublicModel.submitted_by_user_id == user.id,
            PublicModel.status == "pending",
        )
    ).all()
    leftovers: list[str | None] = [row.glb_path, row.sprite_path]
    for copy in waiting:
        leftovers += [copy.glb_path, copy.sprite_path]
        session.delete(copy)
    # approved copies stay in the library but no longer point at a deleted model
    session.exec(update(PublicModel).where(PublicModel.source_model_id == row.id).values(source_model_id=None))
    session.delete(row)
    session.commit()
    mf.delete_files(*leftovers)
    return Response(status_code=204)


@router.get("/{model_id}/file", response_class=FileResponse)
def model_file(model_id: int, session: Session = Depends(get_session)):
    return mf.file_response(_visible_or_404(session, model_id).glb_path, "glb")


@router.get("/{model_id}/sprite", response_class=FileResponse)
def model_sprite(model_id: int, session: Session = Depends(get_session)):
    return mf.file_response(_visible_or_404(session, model_id).sprite_path, "png")


# ---------- "Share with everyone" ----------


@router.post("/{model_id}/publish", response_model=ModelOut)
def request_share(model_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)):
    """Ask for the model to go in the public library. It stays hidden until an administrator approves it."""
    row = _own_or_404(session, model_id)
    status, _ = share_state(session, user.id, row.id)
    if status == "pending":
        raise HTTPException(409, "This model is already waiting for approval.")
    if status == "public":
        raise HTTPException(409, "This model is already shared with everyone.")
    waiting = int(
        session.exec(
            select(func.count())
            .select_from(PublicModel)
            .where(PublicModel.submitted_by_user_id == user.id, PublicModel.status == "pending")
        ).one()
    )
    if waiting >= settings.max_pending_shares_per_user:
        raise HTTPException(
            409, "You already have several models waiting for approval. Please wait until they are checked."
        )
    quota.check_upload_allowed(user)
    # a rejected earlier request is replaced by this new one
    for old in session.exec(
        select(PublicModel).where(
            PublicModel.source_model_id == row.id,
            PublicModel.submitted_by_user_id == user.id,
            PublicModel.status == "rejected",
        )
    ).all():
        mf.delete_files(old.glb_path, old.sprite_path)
        session.delete(old)
    glb_rel, sprite_rel = mf.copy_files(mf.PUBLIC_DIR, row.glb_path, row.sprite_path)
    session.add(
        PublicModel(
            name=row.name,
            status="pending",
            glb_path=glb_rel,
            sprite_path=sprite_rel,
            meta_json=row.meta_json,
            glb_bytes=row.glb_bytes,
            sprite_bytes=row.sprite_bytes,
            submitted_by_user_id=user.id,
            source_model_id=row.id,
        )
    )
    session.commit()
    return _out(session, user, row)


@router.delete("/{model_id}/publish", response_model=ModelOut)
def withdraw_share(model_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)):
    """Withdraw a request that is still waiting (or clear a "not accepted" notice)."""
    row = _own_or_404(session, model_id)
    for copy in session.exec(
        select(PublicModel).where(
            PublicModel.source_model_id == row.id,
            PublicModel.submitted_by_user_id == user.id,
            col(PublicModel.status).in_(("pending", "rejected")),
        )
    ).all():
        mf.delete_files(copy.glb_path, copy.sprite_path)
        session.delete(copy)
    session.commit()
    return _out(session, user, row)


# ---------- the public library ----------


def _public_or_404(db: Session, model_id: int) -> PublicModel:
    row = db.get(PublicModel, model_id)
    if row is None or row.status != "public":
        raise HTTPException(404, "We could not find that model.")
    return row


@library.get("", response_model=list[PublicModelOut])
def list_library(db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.exec(select(PublicModel).where(PublicModel.status == "public").order_by(PublicModel.name, PublicModel.id)).all()
    out = []
    for r in rows:
        sprite, file = mf.public_urls(r)
        out.append(
            PublicModelOut(
                id=r.id,
                name=r.name,
                category=r.category,
                sprite_url=sprite,
                file_url=file,
                meta=mf.meta_of(r),
                glb_bytes=r.glb_bytes,
                used_by=mf.public_used_by(db, r.id),
            )
        )
    return out


@library.get("/{model_id}/file", response_class=FileResponse)
def library_file(model_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    return mf.file_response(_public_or_404(db, model_id).glb_path, "glb")


@library.get("/{model_id}/sprite", response_class=FileResponse)
def library_sprite(model_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    return mf.file_response(_public_or_404(db, model_id).sprite_path, "png")
