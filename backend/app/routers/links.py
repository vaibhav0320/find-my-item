import re

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlmodel import Session

from ..database import get_db
from ..models import User
from ..scope import scope_session
from ..services.auth import optional_user
from ..services.codes import parse_code
from ..services.qr import frontend_location_url, frontend_login_scan_url, frontend_restore_url
from ..services.tree import find_by_token_or_code

router = APIRouter(tags=["links"])

_OLD_TOKEN = re.compile(r"[0-9a-f]{12}")  # labels printed before codes went into the QR


@router.get("/l/{token}", include_in_schema=False)
def open_location(
    token: str,
    request: Request,
    db: Session = Depends(get_db),
    user: User | None = Depends(optional_user),
):
    """What a scanned QR code opens: send the phone to the location page.

    The address holds the label code (BED-1.1). Codes belong to an account, so the place is looked up
    among the signed-in person's own places only. If nobody is signed in, the phone goes to the sign-in
    screen first (without revealing whether the code exists) and opens the place right after signing in.
    If the code is not in the account (for example after data was lost, or it is someone else's label)
    the phone is sent to a page that can bring it back.
    """
    if user is None:
        return RedirectResponse(frontend_login_scan_url(token), status_code=302)
    scope_session(db, user.id)
    loc = find_by_token_or_code(db, token)
    if loc is not None:
        return RedirectResponse(frontend_location_url(loc), status_code=302)
    code = token.strip().upper()
    if not _OLD_TOKEN.fullmatch(token) and parse_code(code) is not None:
        return RedirectResponse(frontend_restore_url(code), status_code=302)
    raise HTTPException(404, "This label does not match any place any more.")
