from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import FileResponse
from sqlmodel import Session

from ..services.auth import get_session
from ..models import Photo
from ..services.photos import delete_files, file_response

router = APIRouter(prefix="/api/photos", tags=["photos"])


def _get_or_404(session: Session, photo_id: int) -> Photo:
    photo = session.get(Photo, photo_id)
    if photo is None:
        raise HTTPException(404, "We could not find that photo.")
    return photo


@router.get("/{photo_id}", response_class=FileResponse)
def get_photo(photo_id: int, session: Session = Depends(get_session)):
    return file_response(_get_or_404(session, photo_id).file_path)


@router.get("/{photo_id}/thumb", response_class=FileResponse)
def get_photo_thumb(photo_id: int, session: Session = Depends(get_session)):
    return file_response(_get_or_404(session, photo_id).file_path, thumb=True)


@router.delete("/{photo_id}", status_code=204)
def delete_photo(photo_id: int, session: Session = Depends(get_session)):
    photo = _get_or_404(session, photo_id)
    path = photo.file_path
    session.delete(photo)
    session.commit()
    delete_files(path)
    return Response(status_code=204)
