import logging

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from sqlmodel import Session, func, select

from ..config import settings
from ..database import get_db
from ..models import EmailCode, Home, Item, Location, User
from ..schemas import (
    AccountDelete,
    AuthLoginIn,
    AuthLoginOut,
    AuthPasswordUpdate,
    AuthStatusOut,
    CodeIn,
    EmailIn,
    MessageOut,
    ResetIn,
    SignupIn,
    UsageOut,
)
from ..scope import scope_session
from ..services import quota, ratelimit
from ..services.auth import (
    COOKIE_NAME,
    burn_password_check,
    consume_code,
    current_user,
    delete_user_data,
    effective_client_ip,
    get_session,
    get_user_by_email,
    hash_password,
    is_secure_request,
    issue_session_token,
    now_utc,
    optional_user,
    purge_expired_codes,
    start_code,
    validate_new_password,
    verify_password_hash,
)
from ..services.homes import create_home
from ..services.members import attach_pending_invites, owned_shared_homes
from ..services.mail import send_code

log = logging.getLogger("fmi.auth")

router = APIRouter(prefix="/api/auth", tags=["auth"])

WRONG_CODE = "That code is not right, or it has expired. Please check it, or ask for a new one."
WRONG_LOGIN = "That email or password did not match. Please try again."
SIGNUP_SENT = (
    "If this email can be used, we have sent a 6-digit code to it. "
    "Please check your inbox (and your spam folder)."
)


def _set_session_cookie(response: Response, request: Request, token: str, max_age: int) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=max_age,
        httponly=True,
        secure=is_secure_request(request),
        samesite="lax",
        path="/",
    )


def _user_count(db: Session) -> int:
    return int(db.exec(select(func.count()).select_from(User)).one())


def _signups_open(db: Session) -> bool:
    return _user_count(db) < settings.max_users


@router.get("/status", response_model=AuthStatusOut)
def auth_status(user: User | None = Depends(optional_user), db: Session = Depends(get_db)):
    return AuthStatusOut(
        authenticated=user is not None,
        email=user.email if user else None,
        signups_open=_signups_open(db),
        is_superadmin=bool(user and user.is_superadmin),
    )


@router.get("/me", response_model=UsageOut)
def me(session: Session = Depends(get_session), user: User = Depends(current_user)):
    return UsageOut(
        email=user.email,
        is_superadmin=user.is_superadmin,
        storage_used_bytes=quota.storage_used(session, user.id),
        storage_limit_bytes=quota.limit_bytes(user),
        photo_limit_bytes_per_upload=settings.max_upload_mb * quota.MB,
        items=quota.count(session, Item, user.id),
        items_limit=settings.max_items_per_user,
        places=quota.count(session, Location, user.id),
        places_limit=settings.max_places_per_user,
        homes=quota.count(session, Home, user.id),
        homes_limit=settings.max_homes_per_user,
    )


# ---------- sign up ----------


@router.post("/signup", response_model=MessageOut, status_code=202)
def signup(
    body: SignupIn,
    request: Request,
    tasks: BackgroundTasks,
    db: Session = Depends(get_db),
):
    """Step 1: nothing is created yet. We email a code; the account exists only after /verify.

    The answer is the same whether or not the email already has an account.
    """
    ip = effective_client_ip(request)
    ratelimit.signup_ip.consume(ip)
    validate_new_password(body.password, body.email)
    if not _signups_open(db):
        raise HTTPException(403, "New accounts are not being opened right now. Please try again later.")
    ratelimit.mail_email.consume(body.email)

    password_hash = hash_password(body.password)  # also spent when the email is taken, so timing matches
    if get_user_by_email(db, body.email) is None:
        purge_expired_codes(db)
        pending = db.exec(
            select(func.count()).select_from(EmailCode).where(EmailCode.purpose == "signup")
        ).one()
        if pending >= settings.max_pending_signups:
            raise HTTPException(503, "We are very busy right now. Please try again in a little while.")
        code = start_code(db, body.email, "signup", password_hash)
        if code:
            tasks.add_task(send_code, body.email, code, "signup")
    else:
        log.info("signup for an email that already has an account (ip=%s)", ip)
    return MessageOut(message=SIGNUP_SENT)


@router.post("/resend", response_model=MessageOut, status_code=202)
def resend(body: EmailIn, request: Request, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """Send the sign-up code again (at most once a minute)."""
    ratelimit.signup_ip.consume(effective_client_ip(request))
    ratelimit.mail_email.consume(body.email)
    row = db.exec(
        select(EmailCode).where(EmailCode.email == body.email, EmailCode.purpose == "signup")
    ).first()
    if row is not None and get_user_by_email(db, body.email) is None:
        code = start_code(db, body.email, "signup", row.password_hash)
        if code:
            tasks.add_task(send_code, body.email, code, "signup")
    return MessageOut(message=SIGNUP_SENT)


@router.post("/verify", response_model=AuthLoginOut, status_code=201)
def verify(body: CodeIn, request: Request, response: Response, db: Session = Depends(get_db)):
    """Step 2: the right code creates the account (with a first home) and signs the person in."""
    ip = effective_client_ip(request)
    ratelimit.code_ip.check(ip)
    row = consume_code(db, body.email, "signup", body.code)
    if row is None or not row.password_hash:
        ratelimit.code_ip.hit(ip)
        raise HTTPException(400, WRONG_CODE)
    if get_user_by_email(db, body.email) is not None:
        db.delete(row)
        db.commit()
        raise HTTPException(400, WRONG_CODE)
    if not _signups_open(db):
        raise HTTPException(403, "New accounts are not being opened right now. Please try again later.")

    user = User(email=body.email, password_hash=row.password_hash, last_login=now_utc())
    db.add(user)
    db.delete(row)
    db.commit()
    db.refresh(user)
    scope_session(db, user.id)
    create_home(db, "My home")
    attach_pending_invites(db, user)
    log.info("account created id=%s", user.id)

    token, expires_at, max_age = issue_session_token(db, user, remember=True)
    _set_session_cookie(response, request, token, max_age)
    return AuthLoginOut(token=token, expires_at=expires_at, email=user.email)


# ---------- sign in / out ----------


@router.post("/login", response_model=AuthLoginOut)
def login(body: AuthLoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    ip = effective_client_ip(request)
    ratelimit.login_ip.check(ip)
    ratelimit.login_email.check(body.email)

    user = get_user_by_email(db, body.email)
    if user is not None and verify_password_hash(body.password, user.password_hash) and not user.disabled:
        ratelimit.login_email.clear(body.email)
        user.last_login = now_utc()
        db.add(user)
        db.commit()
        token, expires_at, max_age = issue_session_token(db, user, remember=body.remember)
        _set_session_cookie(response, request, token, max_age)
        return AuthLoginOut(token=token, expires_at=expires_at, email=user.email)

    if user is None:
        burn_password_check(body.password)
    ratelimit.login_ip.hit(ip)
    ratelimit.login_email.hit(body.email)
    log.warning("failed sign-in (ip=%s)", ip)
    raise HTTPException(401, WRONG_LOGIN)


@router.post("/logout", status_code=204)
def logout(request: Request):
    res = Response(status_code=204)
    res.delete_cookie(key=COOKIE_NAME, path="/", secure=is_secure_request(request), samesite="lax")
    return res


# ---------- password ----------


@router.post("/password", response_model=AuthLoginOut)
def change_password(
    body: AuthPasswordUpdate,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    """Change the password. Every other device is signed out; this one stays signed in."""
    key = f"user:{user.id}"
    ratelimit.password_user.check(key)
    if not verify_password_hash(body.current_password, user.password_hash):
        ratelimit.password_user.hit(key)
        raise HTTPException(401, "The current password did not match.")
    validate_new_password(body.new_password, user.email)
    user.password_hash = hash_password(body.new_password)
    user.token_version += 1
    db.add(user)
    db.commit()
    db.refresh(user)
    token, expires_at, max_age = issue_session_token(db, user, remember=True)
    _set_session_cookie(response, request, token, max_age)
    return AuthLoginOut(token=token, expires_at=expires_at, email=user.email)


@router.post("/forgot", response_model=MessageOut, status_code=202)
def forgot(body: EmailIn, request: Request, tasks: BackgroundTasks, db: Session = Depends(get_db)):
    """Email a reset code. The answer is the same whether or not the email has an account."""
    ratelimit.forgot_ip.consume(effective_client_ip(request))
    ratelimit.mail_email.consume(body.email)
    user = get_user_by_email(db, body.email)
    if user is not None and not user.disabled:
        code = start_code(db, body.email, "reset")
        if code:
            tasks.add_task(send_code, body.email, code, "reset")
    return MessageOut(
        message="If that email has an account, we have sent a 6-digit code to it. "
        "Please check your inbox (and your spam folder)."
    )


@router.post("/reset", response_model=MessageOut)
def reset_password(body: ResetIn, request: Request, db: Session = Depends(get_db)):
    ip = effective_client_ip(request)
    ratelimit.code_ip.check(ip)
    validate_new_password(body.new_password, body.email)  # before the code is used up
    row = consume_code(db, body.email, "reset", body.code)
    user = get_user_by_email(db, body.email)
    if row is None or user is None or user.disabled:
        ratelimit.code_ip.hit(ip)
        raise HTTPException(400, WRONG_CODE)
    user.password_hash = hash_password(body.new_password)
    user.token_version += 1  # signs out every device
    db.add(user)
    db.delete(row)
    db.commit()
    ratelimit.login_email.clear(body.email)
    log.info("password reset id=%s", user.id)
    return MessageOut(message="Your password has been changed. Please sign in with it.")


# ---------- delete account ----------


@router.delete("/account", status_code=204)
def delete_account(
    body: AccountDelete,
    request: Request,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    """Remove the account, everything in it, and its photos for good."""
    key = f"user:{user.id}"
    ratelimit.password_user.check(key)
    if not verify_password_hash(body.password, user.password_hash):
        ratelimit.password_user.hit(key)
        raise HTTPException(401, "That password did not match.")
    shared = owned_shared_homes(db, user.id)
    if shared and not body.delete_shared:
        names = ", ".join(f"\u201c{h.name}\u201d" for h in shared)
        raise HTTPException(
            409,
            f"You own homes that other people use: {names}. Hand each one over to someone else first "
            "(Sharing, then Transfer ownership), or choose to delete them for everyone too.",
        )
    log.info("account deleted id=%s (shared homes deleted: %s)", user.id, len(shared))
    delete_user_data(db, user)
    res = Response(status_code=204)
    res.delete_cookie(key=COOKIE_NAME, path="/", secure=is_secure_request(request), samesite="lax")
    return res
