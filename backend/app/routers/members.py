"""Sharing a home: invite people, change their role, remove them, leave.

Roles: `admin` (everything, including who is in the home), `editor` (add / change / move / delete things)
and `viewer` (look and search only). The person who created the home is its owner: they are always an
administrator, are charged for its storage, and cannot be removed or demoted.

`HomeMember` is not filtered by the automatic scope, so every route here checks the caller's own role first.
"""

import logging

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from sqlmodel import Session, select

from .. import scope
from ..config import settings
from ..models import ROLES, Home, HomeMember, User
from ..schemas import MemberInvite, MemberOut, MemberRoleChange, MessageOut, TransferIn
from ..services import ratelimit
from ..services.auth import current_user, get_session, get_user_by_email, verify_password_hash
from ..services.mail import send_invite, send_transfer_notice
from ..services.transfer import ensure_new_owner_can_afford, restamp_owner
from ..services.members import people_count

log = logging.getLogger("fmi.sharing")

router = APIRouter(prefix="/api/homes/{home_id}/members", tags=["sharing"])

owner_router = APIRouter(prefix="/api/homes/{home_id}", tags=["sharing"])  # things only the owner may do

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
        status=row.status,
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
    """Invite someone by email. They see nothing until they accept (on the Home page); if the address has
    no account yet, the invitation waits and shows up for them after they sign up."""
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
            status="invited",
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
        raise HTTPException(409, "You own this home, so hand it over to someone else first (Transfer ownership), then you can leave.")
    row = session.exec(
        select(HomeMember).where(
            HomeMember.home_id == home_id, HomeMember.user_id == user.id, HomeMember.status == "active"
        )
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


@owner_router.post("/transfer", response_model=MessageOut)
def transfer_ownership(
    home_id: int,
    body: TransferIn,
    tasks: BackgroundTasks,
    session: Session = Depends(get_session),
    user: User = Depends(current_user),
):
    """The owner hands the home to another member (who must have an account and have accepted).

    The new owner is charged for the home from now on and becomes its administrator; the old owner stays an
    administrator (or leaves, with `leave`). Needs the owner's password; refused if the new owner could not
    afford the home. All or nothing.
    """
    home = _home(session, home_id, *ROLES)
    if home.owner_id != user.id:
        raise HTTPException(403, "Only the owner of a home can hand it over.")
    key = f"user:{user.id}"
    ratelimit.password_user.check(key)
    if not verify_password_hash(body.password, user.password_hash):
        ratelimit.password_user.hit(key)
        raise HTTPException(401, "That password did not match.")

    target = _member_or_404(session, home_id, body.member_id)
    if target.user_id is None or target.status != "active":
        raise HTTPException(409, "You can only hand a home to someone who has an account and has joined it.")
    if target.user_id == user.id:
        raise HTTPException(409, "You already own this home.")
    new_owner = session.get(User, target.user_id)
    if new_owner is None or new_owner.disabled:
        raise HTTPException(409, "That person cannot take over a home right now.")
    ensure_new_owner_can_afford(session, home, new_owner)

    previous_owner_email = user.email
    home_name = home.name
    home.owner_id = new_owner.id
    session.add(home)
    restamp_owner(session, home_id, new_owner.id)
    target.role = "admin"
    session.add(target)
    if body.leave:
        mine = session.exec(
            select(HomeMember).where(HomeMember.home_id == home_id, HomeMember.user_id == user.id)
        ).first()
        if mine is not None:
            session.delete(mine)
    session.commit()
    scope.reload_scope(session)
    log.info("home %s handed over: owner %s -> %s (left=%s)", home_id, user.id, new_owner.id, body.leave)
    tasks.add_task(send_transfer_notice, new_owner.email, previous_owner_email, home_name)
    return MessageOut(message="The home now belongs to " + new_owner.email + ".")
