from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .config import FRONTEND_DIR, settings
from .database import init_db
from .routers import auth, backup, floors, homes, items, links, locations, photos, search
from .routers import settings as app_settings
from .services.auth import require_auth


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


def create_app(*, serve_frontend: bool | None = None) -> FastAPI:
    application = FastAPI(title="Find My Item API", version="0.1.0", lifespan=lifespan)

    wildcard_cors = settings.cors_origins.strip() == "*"
    origins = (
        []
        if wildcard_cors
        else [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
    )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=origins,
        allow_origin_regex=r"https?://.*" if wildcard_cors else None,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    protected = [Depends(require_auth)]
    application.include_router(auth.router)
    application.include_router(app_settings.router, dependencies=protected)
    application.include_router(homes.router, dependencies=protected)
    application.include_router(locations.router, dependencies=protected)
    application.include_router(floors.router, dependencies=protected)
    application.include_router(items.router, dependencies=protected)
    application.include_router(photos.router, dependencies=protected)
    application.include_router(search.router, dependencies=protected)
    application.include_router(backup.router, dependencies=protected)
    application.include_router(links.router)

    @application.get("/api/health", tags=["meta"])
    def health():
        return {"status": "ok"}

    use_static = settings.serve_frontend if serve_frontend is None else serve_frontend
    if use_static and FRONTEND_DIR.is_dir():
        application.mount(
            "/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend"
        )

    return application


app = create_app()
