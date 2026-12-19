"""Administration: an overview of the accounts. Administrators never see anyone's places, items or photos.

Everything here reads rows of the `user` table and COUNTS / SUMS of the owned tables. The routes use the
unscoped `get_db` on purpose (they look across accounts) but only ever select aggregates, never content.
"""

import logging
import shutil
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func
from sqlmodel import Session, select

from ..config import settings
from ..database import get_db
from ..models import EmailCode, Home, Item, Location, Photo, User
from ..schemas import AdminOverviewOut, AdminUserOut, AdminUserPatch
from ..services import quota
from ..services.auth import require_admin

log = logging.getLogger("fmi.admin")

router = APIRouter(prefix="/api/admin", tags=["admin"])


def _per_owner(db: Session, column, model, where=None) -> dict[int, int]:
    stmt = select(model.owner_id, func.coalesce(func.sum(column), 0) if column is not None else func.count())
    if where is not None:
        stmt = stmt.where(where)
    return {int(owner): int(value) for owner, value in db.exec(stmt.group_by(model.owner_id)).all()}


def _rows(db: Session, users: list[User]) -> list[AdminUserOut]:
    photo_bytes = _per_owner(db, Photo.bytes, Photo)
    place_bytes = _per_owner(db, Location.photo_bytes, Location)
    items = _per_owner(db, None, Item)
    places = _per_owner(db, None, Location)
    homes = _per_owner(db, None, Home)
    return [
        AdminUserOut(
            id=u.id,
            email=u.email,
            is_superadmin=u.is_superadmin,
            disabled=u.disabled,
            created_at=u.created_at,
            last_login=u.last_login,
            storage_used_bytes=photo_bytes.get(u.id, 0) + place_bytes.get(u.id, 0),
            storage_limit_bytes=quota.limit_bytes(u),
            quota_mb=u.quota_mb,
            items=items.get(u.id, 0),
            places=places.get(u.id, 0),
            homes=homes.get(u.id, 0),
        )
        for u in users
    ]


def _active_admins(db: Session) -> int:
    return int(
        db.exec(
            select(func.count()).select_from(User).where(User.is_superadmin == True, User.disabled == False)  # noqa: E712
        ).one()
    )


def _user_or_404(db: Session, user_id: int) -> User:
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(404, "We could not find that account.")
    return user


@router.get("/overview", response_model=AdminOverviewOut)
def overview(db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    count = lambda *where: int(db.exec(select(func.count()).select_from(User).where(*where)).one())  # noqa: E731
    probe = Path(settings.media_dir)
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    total = sum(_per_owner(db, Photo.bytes, Photo).values()) + sum(_per_owner(db, Location.photo_bytes, Location).values())
    return AdminOverviewOut(
        users=count(),
        admins=count(User.is_superadmin == True),  # noqa: E712
        disabled=count(User.disabled == True),  # noqa: E712
        pending_signups=int(
            db.exec(select(func.count()).select_from(EmailCode).where(EmailCode.purpose == "signup")).one()
        ),
        max_users=settings.max_users,
        storage_used_bytes=total,
        default_quota_mb=settings.user_quota_mb,
        free_disk_bytes=shutil.disk_usage(probe).free,
    )


@router.get("/users", response_model=list[AdminUserOut])
def list_users(db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    users = db.exec(select(User).order_by(User.id)).all()
    return _rows(db, list(users))


@router.patch("/users/{user_id}", response_model=AdminUserOut)
def update_user(
    user_id: int,
    body: AdminUserPatch,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
):
    user = _user_or_404(db, user_id)
    changes: list[str] = []

    new_admin = user.is_superadmin if body.is_superadmin is None else body.is_superadmin
    new_disabled = user.disabled if body.disabled is None else body.disabled
    if user.id == admin.id and new_disabled:
        raise HTTPException(400, "You cannot disable your own account.")
    # Whatever happens, at least one active administrator must remain (otherwise nobody could grant admin again).
    was_active_admin = user.is_superadmin and not user.disabled
    will_be_active_admin = new_admin and not new_disabled
    if was_active_admin and not will_be_active_admin and _active_admins(db) <= 1:
        raise HTTPException(400, "There must always be at least one active administrator.")

    if body.is_superadmin is not None and body.is_superadmin != user.is_superadmin:
        user.is_superadmin = body.is_superadmin
        changes.append("admin" if body.is_superadmin else "not-admin")
    if body.disabled is not None and body.disabled != user.disabled:
        user.disabled = body.disabled
        if user.disabled:
            user.token_version += 1  # every device is signed out right away
        changes.append("disabled" if user.disabled else "enabled")
    if body.use_default_quota:
        if user.quota_mb is not None:
            user.quota_mb = None
            changes.append("quota=default")
    elif body.quota_mb is not None and body.quota_mb != user.quota_mb:
        user.quota_mb = body.quota_mb
        changes.append(f"quota={body.quota_mb}MB")

    if changes:
        db.add(user)
        db.commit()
        db.refresh(user)
        log.info("admin id=%s changed account id=%s: %s", admin.id, user.id, ", ".join(changes))
    return _rows(db, [user])[0]


@router.post("/users/{user_id}/signout", status_code=204)
def sign_out_everywhere(user_id: int, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    user = _user_or_404(db, user_id)
    user.token_version += 1
    db.add(user)
    db.commit()
    log.info("admin id=%s signed out account id=%s everywhere", admin.id, user.id)
