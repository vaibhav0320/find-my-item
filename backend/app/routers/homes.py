from fastapi import APIRouter, Depends
from sqlmodel import Session, select

from .. import scope
from ..config import settings
from ..models import ROLES, Home, User
from ..schemas import DefaultHomeIn, HomeCreate, HomeOut
from ..services.auth import current_user, get_session
from ..services.homes import create_home, default_home, default_home_id
from ..services.members import people_count

router = APIRouter(prefix="/api/homes", tags=["homes"])


def home_out(session: Session, home: Home, default_id: int | None = None) -> HomeOut:
    owner = session.get(User, home.owner_id)
    return HomeOut(
        id=home.id,
        name=home.name,
        created_at=home.created_at,
        role=scope.home_role(session, home.id) or "viewer",
        is_owner=home.owner_id == session.info[scope.USER_KEY],
        owner_email=owner.email if owner else None,
        people=people_count(session, home.id),
        people_limit=settings.max_members_per_home,
        is_default=home.id == (default_id if default_id is not None else default_home_id(session)),
    )


@router.get("", response_model=list[HomeOut])
def list_homes(session: Session = Depends(get_session), user: User = Depends(current_user)):
    if not session.info[scope.ROLES_KEY]:  # only a person with no home at all gets a new one
        default_home(session)
    rows = session.exec(select(Home).order_by(Home.id)).all()
    default_id = default_home_id(session)
    return [home_out(session, h, default_id) for h in rows]


@router.put("/default", response_model=list[HomeOut])
def set_default_home(body: DefaultHomeIn, session: Session = Depends(get_session), user: User = Depends(current_user)):
    """Choose the home that opens first on every device."""
    scope.require_home_role(session, body.home_id, *ROLES)
    me = session.get(User, user.id)
    me.default_home_id = body.home_id
    session.add(me)
    session.commit()
    return list_homes(session, user)


@router.post("", response_model=HomeOut, status_code=201)
def add_home(body: HomeCreate, session: Session = Depends(get_session)):
    return home_out(session, create_home(session, body.name))
