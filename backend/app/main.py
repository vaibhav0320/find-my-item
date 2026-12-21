from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from .config import FRONTEND_DIR, settings
from .database import init_db
from .routers import admin, admin_models, auth, backup, floors, homes, invitations, items, links, locations, members, models3d, photos, search
from .routers import settings as app_settings
from .security import (
    BodyLimitMiddleware,
    OriginCheckMiddleware,
    SecurityHeadersMiddleware,
    cors_settings,
)
from .services.auth import current_user
from .services.ratelimit import configure_invite_limit, configure_upload_limit


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


def create_app(*, serve_frontend: bool | None = None) -> FastAPI:
    docs = "/docs" if settings.enable_docs else None
    application = FastAPI(
        title="Find My Item API",
        version="0.2.0",
        lifespan=lifespan,
        docs_url=docs,
        redoc_url=None,
        openapi_url="/openapi.json" if settings.enable_docs else None,
    )
    configure_upload_limit(settings.uploads_per_minute)
    configure_invite_limit(settings.invites_per_hour)

    # Added last = runs first. Order: headers -> host check -> CORS -> cross-site check -> body size -> app.
    # Body limit is innermost so early 413 responses still pass through CORS (two-server setup).
    application.add_middleware(BodyLimitMiddleware)
    application.add_middleware(OriginCheckMiddleware)
    origins, origin_regex = cors_settings()
    if origins or origin_regex:
        application.add_middleware(
            CORSMiddleware,
            allow_origins=origins,
            allow_origin_regex=origin_regex,
            allow_credentials=True,
            allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
            allow_headers=["Authorization", "Content-Type"],
        )
    hosts = [h.strip() for h in settings.allowed_hosts.split(",") if h.strip()]
    if hosts:
        application.add_middleware(TrustedHostMiddleware, allowed_hosts=hosts)
    application.add_middleware(SecurityHeadersMiddleware)

    protected = [Depends(current_user)]
    application.include_router(auth.router)  # sign-up / sign-in routes manage their own access
    application.include_router(app_settings.router, dependencies=protected)
    application.include_router(homes.router, dependencies=protected)
    application.include_router(members.router, dependencies=protected)
    application.include_router(members.owner_router, dependencies=protected)
    application.include_router(invitations.router, dependencies=protected)
    application.include_router(locations.router, dependencies=protected)
    application.include_router(floors.router, dependencies=protected)
    application.include_router(items.router, dependencies=protected)
    application.include_router(photos.router, dependencies=protected)
    application.include_router(search.router, dependencies=protected)
    application.include_router(backup.router, dependencies=protected)
    application.include_router(models3d.router, dependencies=protected)
    application.include_router(models3d.library, dependencies=protected)
    application.include_router(admin.router)  # every route in it depends on require_admin
    application.include_router(admin_models.router)  # same: require_admin on every route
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
