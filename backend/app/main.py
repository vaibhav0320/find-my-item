from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import settings
from .database import init_db
from .routers import backup, floors, items, links, locations, photos, search


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    yield


app = FastAPI(title="Find My Item API", version="0.1.0", lifespan=lifespan)

origins = (
    ["*"]
    if settings.cors_origins.strip() == "*"
    else [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(locations.router)
app.include_router(floors.router)
app.include_router(items.router)
app.include_router(photos.router)
app.include_router(search.router)
app.include_router(links.router)
app.include_router(backup.router)


@app.get("/api/health", tags=["meta"])
def health():
    return {"status": "ok"}
