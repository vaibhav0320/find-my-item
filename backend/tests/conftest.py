import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine
from sqlmodel.pool import StaticPool

from app import models  # noqa: F401  (registers tables)
from app.config import settings
from app.database import get_session
from app.main import app


@pytest.fixture(autouse=True)
def media_dir(tmp_path, monkeypatch):
    """Tests must never write photos into the real backend/media folder."""
    path = tmp_path / "media"
    monkeypatch.setattr(settings, "media_dir", path)
    return path


@pytest.fixture
def client():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    SQLModel.metadata.create_all(engine)

    def override():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_session] = override
    # No `with` block: we do not want the lifespan to touch the real database file.
    yield TestClient(app)
    app.dependency_overrides.clear()
