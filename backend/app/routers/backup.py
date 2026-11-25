import os
import sqlite3
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from sqlmodel import Session
from starlette.background import BackgroundTask

from ..config import settings
from ..database import get_session

router = APIRouter(prefix="/api/backup", tags=["backup"])


@router.get("")
def download_backup(session: Session = Depends(get_session)):
    """One zip with a consistent copy of the database plus every photo."""
    raw = session.connection().connection.driver_connection
    if not isinstance(raw, sqlite3.Connection):
        raise HTTPException(501, "Backups are only supported for the built-in database.")

    workdir = Path(tempfile.mkdtemp(prefix="fmi-backup-"))
    db_copy = workdir / "app.db"
    zip_path = workdir / "backup.zip"

    # sqlite's own backup API gives a consistent copy even while the app is in use.
    target = sqlite3.connect(db_copy)
    try:
        raw.backup(target)
    finally:
        target.close()

    media = Path(settings.media_dir)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(db_copy, "app.db")
        if media.is_dir():
            for path in sorted(media.rglob("*")):
                if path.is_file():
                    zf.write(path, Path("media") / path.relative_to(media))

    def cleanup() -> None:
        for p in (db_copy, zip_path):
            p.unlink(missing_ok=True)
        os.rmdir(workdir)

    name = f"find-my-item-backup-{datetime.now():%Y-%m-%d-%H%M}.zip"
    return FileResponse(
        zip_path,
        media_type="application/zip",
        filename=name,
        background=BackgroundTask(cleanup),
    )
