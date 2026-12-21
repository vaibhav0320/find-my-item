"""Who is in a home: counting people, finding them, and attaching waiting invitations."""

from sqlalchemy import update
from sqlmodel import Session, func, select

from ..models import Home, HomeMember, User


def people_count(session: Session, home_id: int) -> int:
    """Members plus invitations that are still waiting for someone to sign up."""
    return int(session.exec(select(func.count()).select_from(HomeMember).where(HomeMember.home_id == home_id)).one())


def attach_pending_invites(db: Session, user: User) -> int:
    """Hand a new account the invitations sent to its address before it existed (still to be accepted)."""
    result = db.exec(
        update(HomeMember)
        .where(HomeMember.email == user.email, HomeMember.user_id.is_(None))  # type: ignore[union-attr]
        .values(user_id=user.id)
    )
    db.commit()
    return result.rowcount or 0


def owned_shared_homes(db: Session, user_id: int) -> list[Home]:
    """Homes this account owns that somebody else belongs to (or is invited to)."""
    owned = db.exec(select(Home).where(Home.owner_id == user_id)).all()
    shared = []
    for home in owned:
        others = db.exec(
            select(func.count()).select_from(HomeMember).where(
                HomeMember.home_id == home.id,
                (HomeMember.user_id.is_(None)) | (HomeMember.user_id != user_id),  # type: ignore[union-attr]
            )
        ).one()
        if others:
            shared.append(home)
    return shared
