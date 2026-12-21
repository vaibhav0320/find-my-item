"""Answering an invitation to join someone's home.

An invited person sees nothing of the home until they accept. Before that they may only learn what the
invitation itself says: the home's name, who asked, and the role offered.
"""

from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, select

from .. import scope
from ..models import Home, HomeMember, User
from ..schemas import InvitationAccepted, InvitationOut
from ..services.auth import current_user, get_session

router = APIRouter(prefix="/api/invitations", tags=["sharing"])


def _mine_or_404(session: Session, invitation_id: int, user: User) -> HomeMember:
    row = session.get(HomeMember, invitation_id)
    if row is None or row.user_id != user.id or row.status != "invited":
        raise HTTPException(404, "We could not find that invitation.")
    return row


@router.get("", response_model=list[InvitationOut])
def list_invitations(session: Session = Depends(get_session), user: User = Depends(current_user)):
    rows = session.exec(
        select(HomeMember).where(HomeMember.user_id == user.id, HomeMember.status == "invited").order_by(HomeMember.id)
    ).all()
    out = []
    for row in rows:
        home = session.exec(
            select(Home).where(Home.id == row.home_id).execution_options(**{scope.UNSCOPED: True})
        ).first()
        inviter = session.get(User, row.invited_by) if row.invited_by else None
        if home is not None:
            out.append(
                InvitationOut(
                    id=row.id, home_name=home.name, invited_by_email=inviter.email if inviter else None, role=row.role
                )
            )
    return out


@router.post("/{invitation_id}/accept", response_model=InvitationAccepted)
def accept(invitation_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)):
    row = _mine_or_404(session, invitation_id, user)
    row.status = "active"
    session.add(row)
    session.commit()
    scope.reload_scope(session)  # the home now counts as one of mine
    home = session.get(Home, row.home_id)
    inviter = session.get(User, row.invited_by) if row.invited_by else None
    return InvitationAccepted(
        id=row.id,
        home_id=row.home_id,
        home_name=home.name,
        invited_by_email=inviter.email if inviter else None,
        role=row.role,
    )


@router.delete("/{invitation_id}", status_code=204)
def decline(invitation_id: int, session: Session = Depends(get_session), user: User = Depends(current_user)):
    row = _mine_or_404(session, invitation_id, user)
    session.delete(row)
    session.commit()
