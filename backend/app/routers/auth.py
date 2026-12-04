from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlmodel import Session

from ..config import settings
from ..database import get_session
from ..schemas import AuthLoginIn, AuthLoginOut, AuthPasswordUpdate, AuthStatusOut
from ..services.auth import (
    COOKIE_NAME,
    check_login_rate_limit,
    clear_login_failures,
    extract_request_token,
    get_password_source,
    is_home_request,
    is_password_configured,
    is_secure_request,
    issue_session_token,
    record_login_failure,
    save_db_password,
    verify_password,
    verify_session_token,
)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _set_session_cookie(
    response: Response, request: Request, token: str, max_age: int
) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=max_age,
        httponly=True,
        secure=is_secure_request(request),
        samesite="lax",
        path="/",
    )


@router.get("/status", response_model=AuthStatusOut)
def auth_status(request: Request, session: Session = Depends(get_session)):
    home = is_home_request(request)
    source = get_password_source(session)
    has_token = verify_session_token(session, extract_request_token(request))
    return AuthStatusOut(
        home_network=home,
        auth_required=not home,
        authenticated=home or has_token,
        password_configured=source != "none",
        password_source=source,
        auth_mode=settings.auth_mode,
    )


@router.post("/login", response_model=AuthLoginOut)
def login(
    body: AuthLoginIn,
    request: Request,
    response: Response,
    session: Session = Depends(get_session),
):
    if not is_password_configured(session):
        raise HTTPException(
            403,
            "No home password has been set yet. Connect to your home Wi-Fi (or set FMI_AUTH_PASSWORD on the server) first.",
        )
    check_login_rate_limit(request)
    if not verify_password(session, body.password):
        record_login_failure(request)
        raise HTTPException(401, "That password did not match. Please try again.")

    clear_login_failures(request)
    token, expires_at, max_age = issue_session_token(session, remember=body.remember)
    _set_session_cookie(response, request, token, max_age)
    return AuthLoginOut(authenticated=True, token=token, expires_at=expires_at)


@router.post("/logout", status_code=204)
def logout(request: Request):
    res = Response(status_code=204)
    res.delete_cookie(
        key=COOKIE_NAME,
        path="/",
        secure=is_secure_request(request),
        samesite="lax",
    )
    return res


@router.put("/password", response_model=AuthLoginOut)
def update_password(
    body: AuthPasswordUpdate,
    request: Request,
    response: Response,
    session: Session = Depends(get_session),
):
    source = get_password_source(session)
    if source == "env":
        raise HTTPException(
            409,
            "The password is set in the server configuration (FMI_AUTH_PASSWORD). Change it there and restart the server.",
        )

    home = is_home_request(request)
    signed_in = verify_session_token(session, extract_request_token(request))
    if not home and not signed_in:
        raise HTTPException(
            401,
            "You can only set or change the password while on your home Wi-Fi or already signed in.",
        )

    if source == "db":
        if not body.current_password:
            raise HTTPException(422, "Please type your current password first.")
        check_login_rate_limit(request)
        if not verify_password(session, body.current_password):
            record_login_failure(request)
            raise HTTPException(401, "The current password did not match.")
        clear_login_failures(request)

    save_db_password(session, body.new_password)
    token, expires_at, max_age = issue_session_token(session, remember=True)
    _set_session_cookie(response, request, token, max_age)
    return AuthLoginOut(authenticated=True, token=token, expires_at=expires_at)
