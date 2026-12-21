"""Who is in a home: counting people, finding them, and attaching waiting invitations."""

from sqlalchemy import update
from sqlmodel import Session, func, select

from ..models import HomeMember, User


def people_count(session: Session, home_id: int) -> int:
    """Members plus invitations that are still waiting for someone to sign up."""
    return int(session.exec(select(func.count()).select_from(HomeMember).where(HomeMember.home_id == home_id)).one())


def attach_pending_invites(db: Session, user: User) -> int:
    """Give a new account every home it was invited to before it existed. Returns how many."""
    result = db.exec(
        update(HomeMember)
        .where(HomeMember.email == user.email, HomeMember.user_id.is_(None))  # type: ignore[union-attr]
        .values(user_id=user.id)
    )
    db.commit()
    return result.rowcount or 0
