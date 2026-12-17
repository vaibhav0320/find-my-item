from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session

from ..services.photos import get_app_config

from ..services.auth import get_session
from ..models import AppConfig
from ..schemas import (
    DEFAULT_MAP_MAX_ZOOM,
    DEFAULT_PHOTO_MAX_PX,
    DEFAULT_PHOTO_QUALITY,
    MAX_PHOTO_MAX_PX,
    MAX_PHOTO_QUALITY,
    MIN_PHOTO_MAX_PX,
    MIN_PHOTO_QUALITY,
    AppSettingsOut,
    AppSettingsUpdate,
)

router = APIRouter(prefix="/api/settings", tags=["settings"])


def _to_out(row: AppConfig | None) -> AppSettingsOut:
    zoom = row.map_max_zoom if row and row.map_max_zoom is not None else DEFAULT_MAP_MAX_ZOOM
    zoom = max(1.0, min(4.0, round(float(zoom), 2)))
    max_px = row.photo_max_px if row and row.photo_max_px is not None else DEFAULT_PHOTO_MAX_PX
    max_px = max(MIN_PHOTO_MAX_PX, min(MAX_PHOTO_MAX_PX, int(max_px)))
    quality = row.photo_quality if row and row.photo_quality is not None else DEFAULT_PHOTO_QUALITY
    quality = max(MIN_PHOTO_QUALITY, min(MAX_PHOTO_QUALITY, int(quality)))
    return AppSettingsOut(
        map_max_zoom=zoom,
        photo_max_px=max_px,
        photo_quality=quality,
    )


@router.get("", response_model=AppSettingsOut)
def get_settings(session: Session = Depends(get_session)) -> AppSettingsOut:
    return _to_out(get_app_config(session))


@router.patch("", response_model=AppSettingsOut)
def update_settings(
    body: AppSettingsUpdate,
    session: Session = Depends(get_session),
) -> AppSettingsOut:
    fields = body.model_fields_set
    if "map_max_zoom" in fields and body.map_max_zoom is None:
        raise HTTPException(status_code=422, detail="map_max_zoom cannot be null.")
    if "photo_max_px" in fields and body.photo_max_px is None:
        raise HTTPException(status_code=422, detail="photo_max_px cannot be null.")
    if "photo_quality" in fields and body.photo_quality is None:
        raise HTTPException(status_code=422, detail="photo_quality cannot be null.")

    row = get_app_config(session)
    if row is None:
        row = AppConfig(
            map_max_zoom=DEFAULT_MAP_MAX_ZOOM,
            photo_max_px=DEFAULT_PHOTO_MAX_PX,
            photo_quality=DEFAULT_PHOTO_QUALITY,
        )

    if body.map_max_zoom is not None:
        row.map_max_zoom = body.map_max_zoom
    if body.photo_max_px is not None:
        row.photo_max_px = body.photo_max_px
    if body.photo_quality is not None:
        row.photo_quality = body.photo_quality

    row.updated_at = datetime.now(timezone.utc)
    session.add(row)
    session.commit()
    session.refresh(row)
    return _to_out(row)
