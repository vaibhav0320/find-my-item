import re

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import RedirectResponse
from sqlmodel import Session

from ..database import get_session
from ..services.codes import parse_code
from ..services.qr import frontend_location_url, frontend_restore_url
from ..services.tree import find_by_token_or_code

router = APIRouter(tags=["links"])

_OLD_TOKEN = re.compile(r"[0-9a-f]{12}")  # labels printed before codes went into the QR


@router.get("/l/{token}", include_in_schema=False)
def open_location(token: str, session: Session = Depends(get_session)):
    """What a scanned QR code opens: send the phone to the location page.

    The address holds the label code (BED-1.1). If that place is not in the app (for example
    after data was lost) the phone is sent to a page that brings it back.
    """
    loc = find_by_token_or_code(session, token)
    if loc is not None:
        return RedirectResponse(frontend_location_url(loc), status_code=302)
    code = token.strip().upper()
    if not _OLD_TOKEN.fullmatch(token) and parse_code(code) is not None:
        return RedirectResponse(frontend_restore_url(code), status_code=302)
    raise HTTPException(404, "This label does not match any place any more.")
