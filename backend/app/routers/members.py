"""Sharing a home: invite people, change their role, remove them, leave.

Roles: `admin` (everything, including who is in the home), `editor` (add / change / move / delete things)
and `viewer` (look and search only). The person who created the home is its owner: they are always an
administrator, are charged for its storage, and cannot be removed or demoted.

`HomeMember` is not filtered by the automatic scope, so every route here checks the caller's own role first.
"""

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from sqlmodel import Session, select

from .. import scope
from ..config import settings
from ..models import ROLES, Home, HomeMember, User
from ..schemas import MemberInvite, MemberOut, MemberRoleChange, MessageOut
from ..services import ratelimit
from ..services.auth import current_user, get_session, get_user_by_email
from ..services.mail import send_invite
from ..services.members import people_count

router = APIRouter(prefix="/api/homes/{home_id}/members", tags=["sharing"])

INVITE_SENT = "Invitation sent."


def _home(session: Session, home_id: int, *roles: str) -> Home:
    scope.require_home_role(session, home_id, *roles)
    home = session.get(Home, home_id)
    if home is None:
        raise HTTPException(404, "We could not find that home.")
    return home


def _out(row: HomeMember, home: Home, me: int) -> MemberOut:
    return MemberOut(
        id=row.id,
        email=row.email,
        role=row.role,
        pending=row.user_id is None,
        is_owner=row.user_id is not None and row.user_id == home.owner_id,
        is_me=row.user_id == me,
    )


def _member_or_404(session: Session, home_id: int, member_id: int) -> HomeMember:
    row = session.get(HomeMember, member_id)
    if row is None or row.home_id != home_id:
        raise HTTPException(404, "We could not find that person.")
    return row


@router.get("", response_model=list[MemberOut])
def list_members(home_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)):
    home = _home(session, home_id, *ROLES)
    rows = session.exec(select(HomeMember).where(HomeMember.home_id == home_id).order_by(HomeMember.id)).all()
    return [_out(r, home, user.id) for r in rows]


@router.post("", response_model=MessageOut, status_code=201)
def invite(
    home_id: int,
    body: MemberInvite,
    tasks: BackgroundTasks,
    session: Session = Depends(get_session),
    user: User = Depends(current_user),
):
    """Add someone by email. If they have an account the home appears for them at once; otherwise the
    invitation waits and attaches itself when that address finishes signing up."""
    home = _home(session, home_id, "admin")
    ratelimit.invite_user.consume(str(user.id))
    if session.exec(
        select(HomeMember.id).where(HomeMember.home_id == home_id, HomeMember.email == body.email)
    ).first() is not None:
        raise HTTPException(409, "That person is already in this home.")
    if people_count(session, home_id) >= settings.max_members_per_home:
        raise HTTPException(
            409,
            f"This home already has {settings.max_members_per_home} people. "
            "Remove someone before inviting another.",
        )
    account = get_user_by_email(session, body.email)
    session.add(
        HomeMember(
            home_id=home_id,
            user_id=account.id if account else None,
            email=body.email,
            role=body.role,
            invited_by=user.id,
        )
    )
    session.commit()
    tasks.add_task(send_invite, body.email, user.email, home.name, body.role, account is not None)
    return MessageOut(message=INVITE_SENT)


@router.delete("/me", status_code=204)
def leave(home_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)):
    home = _home(session, home_id, *ROLES)
    if home.owner_id == user.id:
        raise HTTPException(409, "You own this home, so you cannot leave it. You can delete it instead.")
    row = session.exec(
        select(HomeMember).where(HomeMember.home_id == home_id, HomeMember.user_id == user.id)
    ).first()
    if row is not None:
        session.delete(row)
        session.commit()
        scope.reload_scope(session)


@router.patch("/{member_id}", response_model=MemberOut)
def change_role(
    home_id: int,
    member_id: int,
    body: MemberRoleChange,
    session: Session = Depends(get_session),
    user: User = Depends(current_user),
):
    home = _home(session, home_id, "admin")
    row = _member_or_404(session, home_id, member_id)
    if row.user_id is not None and row.user_id == home.owner_id:
        raise HTTPException(409, "The owner of a home is always an administrator.")
    row.role = body.role
    session.add(row)
    session.commit()
    session.refresh(row)
    return _out(row, home, user.id)


@router.delete("/{member_id}", status_code=204)
def remove_member(
    home_id: int, member_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)
):
    home = _home(session, home_id, "admin")
    row = _member_or_404(session, home_id, member_id)
    if row.user_id is not None and row.user_id == home.owner_id:
        raise HTTPException(409, "The owner of a home cannot be removed.")
    session.delete(row)
    session.commit()
    scope.reload_scope(session)
