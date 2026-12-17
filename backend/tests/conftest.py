import json

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine
from sqlmodel.pool import StaticPool

from app import models  # noqa: F401  (registers tables)
from app.config import settings
from app.database import get_db
from app.main import app
from app.models import User
from app.scope import scope_session
from app.services import auth as auth_service
from app.services import ratelimit
from app.services.homes import create_home

PASSWORD = "correct-horse-1"


@pytest.fixture(autouse=True)
def isolated_environment(tmp_path, monkeypatch):
    """Tests must never touch the real media folder, send real mail, or wait on slow password hashing."""
    monkeypatch.setattr(settings, "media_dir", tmp_path / "media")
    monkeypatch.setattr(settings, "mail_backend", "file")
    monkeypatch.setattr(settings, "mail_file", tmp_path / "outbox.jsonl")
    monkeypatch.setattr(settings, "min_free_disk_mb", 0)
    monkeypatch.setattr(auth_service, "SCRYPT_N", 2**10)
    auth_service._dummy_hash.cache_clear()
    ratelimit.reset_all()
    yield
    ratelimit.reset_all()


@pytest.fixture
def media_dir(isolated_environment):
    return settings.media_dir


@pytest.fixture
def engine():
    eng = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    SQLModel.metadata.create_all(eng)

    def override():
        with Session(eng) as session:
            yield session

    app.dependency_overrides[get_db] = override
    yield eng
    app.dependency_overrides.clear()


def create_user(engine, email: str, password: str = PASSWORD) -> tuple[int, str]:
    """Make an account the way sign-up does (with its first home). Returns (user id, session token)."""
    with Session(engine) as session:
        user = User(email=email, password_hash=auth_service.hash_password(password))
        session.add(user)
        session.commit()
        session.refresh(user)
        scope_session(session, user.id)
        create_home(session, "My home")
        token, _, _ = auth_service.issue_session_token(session, user)
        return user.id, token


@pytest.fixture
def make_client(engine):
    """Factory: a TestClient signed in as a brand-new user with the given email."""

    def build(email: str) -> TestClient:
        _, token = create_user(engine, email)
        # No `with` block: we do not want the lifespan to touch the real database file.
        client = TestClient(app)
        client.headers["Authorization"] = f"Bearer {token}"
        return client

    return build


@pytest.fixture
def client(make_client):
    return make_client("alice@example.com")


@pytest.fixture
def other_client(make_client, client):
    """A second, different signed-in user (created after `client`)."""
    return make_client("bob@example.com")


@pytest.fixture
def anon(engine):
    """A client that is not signed in."""
    return TestClient(app)


@pytest.fixture
def outbox(isolated_environment):
    """Read the messages the app 'sent' (file mail backend)."""

    def read() -> list[dict]:
        path = settings.mail_file
        if not path.exists():
            return []
        return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]

    return read
