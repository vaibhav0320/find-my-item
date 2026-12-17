from fastapi import APIRouter, Depends
from sqlmodel import Session, select

from ..services.auth import get_session
from ..models import Home
from ..schemas import HomeCreate, HomeOut
from ..services.homes import create_home, default_home

router = APIRouter(prefix="/api/homes", tags=["homes"])


def _out(home: Home) -> HomeOut:
    return HomeOut(id=home.id, name=home.name, created_at=home.created_at)


@router.get("", response_model=list[HomeOut])
def list_homes(session: Session = Depends(get_session)):
    default_home(session)
    rows = session.exec(select(Home).order_by(Home.id)).all()
    return [_out(h) for h in rows]


@router.post("", response_model=HomeOut, status_code=201)
def add_home(body: HomeCreate, session: Session = Depends(get_session)):
    return _out(create_home(session, body.name))