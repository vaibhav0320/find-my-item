import json
import shutil
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse
from sqlmodel import Session, select
from starlette.background import BackgroundTask

from ..config import settings
from ..models import Floor, Home, Item, Location, Photo, User
from ..services.auth import current_user, get_session
from ..services.photos import thumb_rel

router = APIRouter(prefix="/api/backup", tags=["backup"])

_TABLES = (("homes", Home), ("floors", Floor), ("places", Location), ("items", Item), ("photos", Photo))


@router.get("")
def download_export(session: Session = Depends(get_session), user: User = Depends(current_user)):
    """A zip with this account's data (`data.json`) and its photos. Other accounts are never included."""
    data: dict = {
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "account": user.email,
    }
    media_files: list[str] = []
    for key, model in _TABLES:
        rows = session.exec(select(model).order_by(model.id)).all()
        data[key] = [r.model_dump(mode="json", exclude={"owner_id"}) for r in rows]
        for row in rows:
            rel = getattr(row, "photo_path", None) or getattr(row, "file_path", None)
            if rel:
                media_files.extend([rel, thumb_rel(rel)])

    workdir = Path(tempfile.mkdtemp(prefix="fmi-export-"))
    zip_path = workdir / "export.zip"
    media = Path(settings.media_dir)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("data.json", json.dumps(data, indent=2))
        for rel in media_files:
            path = media / rel
            if path.is_file():
                zf.write(path, Path("media") / rel)

    name = f"find-my-item-export-{datetime.now():%Y-%m-%d-%H%M}.zip"
    return FileResponse(
        zip_path,
        media_type="application/zip",
        filename=name,
        background=BackgroundTask(shutil.rmtree, workdir, True),
    )
