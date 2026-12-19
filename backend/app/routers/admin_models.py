"""Administration of 3D models (site administrators only).

This is the one place where administrators may look at content that belongs to an account: the 3D models
(preview, download, delete). Places, items, photos and homes stay hidden from them (see `routers/admin.py`).
Everything an administrator does here is written to `ModelAdminLog`.

Layout of the library:
* "private": a person's own models (`Model3D`) - view, download and delete only.
* "public" / "pending" / "rejected": the shared library (`PublicModel`) - upload, rename, approve, reject,
  unpublish and delete.
"""

from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse
from sqlmodel import Session, select

from ..database import get_db
from ..models import Model3D, ModelAdminLog, PublicModel, User
from ..schemas import (
    AdminModelOut,
    AdminModelPatch,
    AdminModelReject,
    ModelLogOut,
    clean_name,
)
from ..services import modelfiles as mf
from ..services import quota
from ..services.auth import require_admin

router = APIRouter(prefix="/api/admin/models", tags=["admin"])


def _log(db: Session, admin: User, action: str, kind: str, row, owner_email: str | None = None) -> None:
    db.add(
        ModelAdminLog(
            admin_id=admin.id,
            admin_email=admin.email,
            action=action,
            target_kind=kind,
            target_id=row.id,
            target_name=row.name,
            owner_email=owner_email,
        )
    )


def _email(db: Session, user_id: int | None) -> str | None:
    if user_id is None:
        return None
    user = db.get(User, user_id)
    return user.email if user else None


def _private_out(db: Session, row: Model3D) -> AdminModelOut:
    return AdminModelOut(
        scope="private",
        id=row.id,
        name=row.name,
        owner_email=_email(db, row.owner_id),
        sprite_url=f"/api/admin/models/private/{row.id}/sprite?v={mf.version(row.sprite_path)}",
        file_url=f"/api/admin/models/private/{row.id}/file?v={mf.version(row.glb_path)}",
        meta=mf.meta_of(row),
        glb_bytes=row.glb_bytes,
        sprite_bytes=row.sprite_bytes,
        used_by=mf.private_used_by(db, row.id),
        created_at=row.created_at,
    )


def _public_out(db: Session, row: PublicModel) -> AdminModelOut:
    return AdminModelOut(
        scope=row.status,  # type: ignore[arg-type]
        id=row.id,
        name=row.name,
        category=row.category,
        owner_email=_email(db, row.submitted_by_user_id),
        sprite_url=f"/api/admin/models/public/{row.id}/sprite?v={mf.version(row.sprite_path)}",
        file_url=f"/api/admin/models/public/{row.id}/file?v={mf.version(row.glb_path)}",
        meta=mf.meta_of(row),
        glb_bytes=row.glb_bytes,
        sprite_bytes=row.sprite_bytes,
        used_by=mf.public_used_by(db, row.id),
        reject_reason=row.reject_reason,
        created_at=row.created_at,
    )


def _private_or_404(db: Session, model_id: int) -> Model3D:
    row = db.get(Model3D, model_id)  # this session is not scoped to a person on purpose
    if row is None:
        raise HTTPException(404, "We could not find that model.")
    return row


def _public_or_404(db: Session, model_id: int) -> PublicModel:
    row = db.get(PublicModel, model_id)
    if row is None:
        raise HTTPException(404, "We could not find that model.")
    return row


# ---------- listing and previews ----------


@router.get("", response_model=list[AdminModelOut])
def list_all_models(db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    """Public library, waiting and rejected shares, and every account's private models."""
    shared = db.exec(select(PublicModel).order_by(PublicModel.id.desc())).all()
    private = db.exec(select(Model3D).order_by(Model3D.owner_id, Model3D.id.desc())).all()
    return [_public_out(db, r) for r in shared] + [_private_out(db, r) for r in private]


@router.get("/log", response_model=list[ModelLogOut])
def model_log(db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    return db.exec(select(ModelAdminLog).order_by(ModelAdminLog.id.desc()).limit(50)).all()


@router.get("/private/{model_id}/sprite", response_class=FileResponse)
def private_sprite(model_id: int, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    return mf.file_response(_private_or_404(db, model_id).sprite_path, "png")


@router.get("/private/{model_id}/file", response_class=FileResponse)
def private_file(model_id: int, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    return mf.file_response(_private_or_404(db, model_id).glb_path, "glb")


@router.get("/public/{model_id}/sprite", response_class=FileResponse)
def public_sprite(model_id: int, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    return mf.file_response(_public_or_404(db, model_id).sprite_path, "png")


@router.get("/public/{model_id}/file", response_class=FileResponse)
def public_file(model_id: int, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    return mf.file_response(_public_or_404(db, model_id).glb_path, "glb")


# ---------- the public library ----------


@router.post("", response_model=AdminModelOut, status_code=201)
def upload_public(
    name: str = Form(...),
    meta: str = Form(...),
    category: str | None = Form(default=None),
    glb: UploadFile = File(...),
    sprite: UploadFile = File(...),
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    """Add a model straight to the public library (no account allowance is used)."""
    try:
        clean = clean_name(name, "model name")
        cat = AdminModelPatch(category=category).category
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    if not clean or len(clean) > 80:
        raise HTTPException(422, "Please give the model a name of up to 80 letters.")
    quota.check_upload_allowed(admin)
    parsed = mf.parse_meta(meta)
    glb_raw = mf.read_glb_upload(glb)
    sprite_png = mf.read_sprite_upload(sprite, parsed)
    glb_rel, sprite_rel = mf.write_files(mf.PUBLIC_DIR, glb_raw, sprite_png)
    row = PublicModel(
        name=clean,
        category=cat,
        status="public",
        glb_path=glb_rel,
        sprite_path=sprite_rel,
        meta_json=parsed.model_dump_json(),
        glb_bytes=len(glb_raw),
        sprite_bytes=len(sprite_png),
        reviewed_by=admin.id,
        reviewed_at=datetime.now(timezone.utc),
    )
    try:
        db.add(row)
        db.flush()
        _log(db, admin, "upload", "public", row)
        db.commit()
    except Exception:
        db.rollback()
        mf.delete_files(glb_rel, sprite_rel)
        raise
    db.refresh(row)
    return _public_out(db, row)


@router.patch("/public/{model_id}", response_model=AdminModelOut)
def edit_public(
    model_id: int,
    body: AdminModelPatch,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    row = _public_or_404(db, model_id)
    changes = body.model_dump(exclude_unset=True)
    if "name" in changes and changes["name"] is None:
        raise HTTPException(422, "A model must have a name.")
    for field, value in changes.items():
        setattr(row, field, value)
    db.add(row)
    _log(db, admin, "edit", "public", row)
    db.commit()
    db.refresh(row)
    return _public_out(db, row)


@router.post("/public/{model_id}/approve", response_model=AdminModelOut)
def approve(model_id: int, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    row = _public_or_404(db, model_id)
    row.status = "public"
    row.reject_reason = None
    row.reviewed_by = admin.id
    row.reviewed_at = datetime.now(timezone.utc)
    db.add(row)
    _log(db, admin, "approve", "public", row, _email(db, row.submitted_by_user_id))
    db.commit()
    db.refresh(row)
    return _public_out(db, row)


def _take_down(db: Session, admin: User, model_id: int, reason: str | None, action: str) -> PublicModel:
    row = _public_or_404(db, model_id)
    row.status = "rejected"
    row.reject_reason = reason
    row.reviewed_by = admin.id
    row.reviewed_at = datetime.now(timezone.utc)
    mf.detach_public(db, row.id)  # places using it return to the plain box shape
    db.add(row)
    _log(db, admin, action, "public", row, _email(db, row.submitted_by_user_id))
    db.commit()
    db.refresh(row)
    return row


@router.post("/public/{model_id}/reject", response_model=AdminModelOut)
def reject(
    model_id: int,
    body: AdminModelReject,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    return _public_out(db, _take_down(db, admin, model_id, body.reason, "reject"))


@router.post("/public/{model_id}/unpublish", response_model=AdminModelOut)
def unpublish(
    model_id: int,
    body: AdminModelReject,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    return _public_out(db, _take_down(db, admin, model_id, body.reason or "Removed from the library.", "unpublish"))


@router.delete("/public/{model_id}", status_code=204)
def delete_public(model_id: int, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    row = _public_or_404(db, model_id)
    mf.detach_public(db, row.id)
    _log(db, admin, "delete", "public", row, _email(db, row.submitted_by_user_id))
    paths = (row.glb_path, row.sprite_path)
    db.delete(row)
    db.commit()
    mf.delete_files(*paths)
    return Response(status_code=204)


# ---------- someone's private model (view / download / delete only) ----------


@router.delete("/private/{model_id}", status_code=204)
def delete_private(model_id: int, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    row = _private_or_404(db, model_id)
    mf.detach_private(db, row.id)
    _log(db, admin, "delete", "private", row, _email(db, row.owner_id))
    paths = [row.glb_path, row.sprite_path]
    for waiting in db.exec(
        select(PublicModel).where(PublicModel.source_model_id == row.id, PublicModel.status == "pending")
    ).all():
        paths += [waiting.glb_path, waiting.sprite_path]
        db.delete(waiting)
    db.delete(row)
    db.commit()
    mf.delete_files(*paths)
    return Response(status_code=204)
