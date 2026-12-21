"""Look after accounts from the server's command line (there is no admin web page).

    cd backend
    ../.venv/bin/python scripts/manage_users.py list
    ../.venv/bin/python scripts/manage_users.py create alice@example.com 'a good password'  # skips the email code
    ../.venv/bin/python scripts/manage_users.py make-superadmin alice@example.com     # may open Site administration
    ../.venv/bin/python scripts/manage_users.py remove-superadmin alice@example.com
    ../.venv/bin/python scripts/manage_users.py disable alice@example.com        # cannot sign in; signed out everywhere
    ../.venv/bin/python scripts/manage_users.py enable alice@example.com
    ../.venv/bin/python scripts/manage_users.py quota alice@example.com 500      # 500 MB of photos
    ../.venv/bin/python scripts/manage_users.py quota alice@example.com default  # back to FMI_USER_QUOTA_MB
    ../.venv/bin/python scripts/manage_users.py delete alice@example.com         # account + all data + photos
    ../.venv/bin/python scripts/manage_users.py delete alice@example.com --delete-shared   # also homes other people use
    ../.venv/bin/python scripts/manage_users.py signout alice@example.com        # sign out every device

It uses the same database as the server (FMI_DATABASE_URL / backend/.env). Stop nothing: SQLite handles it.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import HTTPException  # noqa: E402
from sqlmodel import Session, func, select  # noqa: E402

from app.config import settings  # noqa: E402
from app.database import engine, init_db  # noqa: E402
from app.models import Home, Item, Location, Photo, User  # noqa: E402
from app.scope import scope_session  # noqa: E402
from app.services.auth import delete_user_data, hash_password, validate_new_password  # noqa: E402
from app.services.homes import create_home  # noqa: E402
from app.services.members import owned_shared_homes  # noqa: E402

MB = 1024 * 1024


def _find(session: Session, email: str) -> User:
    user = session.exec(select(User).where(User.email == email.strip().lower())).first()
    if user is None:
        sys.exit(f"No account with the email {email!r}.")
    return user


def cmd_create(session: Session, email: str, password: str) -> None:
    """Make an account without the email step (for you, family, or the browser tests)."""
    email = email.strip().lower()
    if session.exec(select(User).where(User.email == email)).first() is not None:
        sys.exit(f"{email} already has an account.")
    try:
        validate_new_password(password)
    except HTTPException as exc:
        sys.exit(str(exc.detail))
    user = User(email=email, password_hash=hash_password(password))
    session.add(user)
    session.commit()
    session.refresh(user)
    scope_session(session, user.id)
    create_home(session, "My home")
    print(f"Created {email}.")


def _active_admins(session: Session) -> int:
    return int(session.exec(select(func.count()).select_from(User).where(User.is_superadmin == True, User.disabled == False)).one())  # noqa: E712


def cmd_flag(session: Session, email: str, *, admin: bool | None = None, disabled: bool | None = None) -> None:
    """Grant / remove admin, disable / enable an account. Never leaves the server without an active admin."""
    user = _find(session, email)
    new_admin = user.is_superadmin if admin is None else admin
    new_disabled = user.disabled if disabled is None else disabled
    if (user.is_superadmin and not user.disabled) and not (new_admin and not new_disabled) and _active_admins(session) <= 1:
        sys.exit("There must always be at least one active administrator. Make someone else an admin first.")
    user.is_superadmin, user.disabled = new_admin, new_disabled
    if disabled:
        user.token_version += 1
    session.add(user)
    session.commit()
    print(f"{user.email}: {'admin' if user.is_superadmin else 'normal account'}{', DISABLED' if user.disabled else ''}.")


def cmd_list(session: Session) -> None:
    users = session.exec(select(User).order_by(User.id)).all()
    if not users:
        print("No accounts yet.")
        return
    print(f"{'id':>4}  {'email':<34} {'photos MB':>9} {'limit MB':>8} {'items':>6} {'places':>6}  {'role':<9} last sign-in")
    for u in users:
        used = (
            session.exec(select(func.coalesce(func.sum(Photo.bytes), 0)).where(Photo.owner_id == u.id)).one()
            + session.exec(
                select(func.coalesce(func.sum(Location.photo_bytes), 0)).where(Location.owner_id == u.id)
            ).one()
        )
        items = session.exec(select(func.count()).select_from(Item).where(Item.owner_id == u.id)).one()
        places = session.exec(select(func.count()).select_from(Location).where(Location.owner_id == u.id)).one()
        limit = u.quota_mb if u.quota_mb is not None else settings.user_quota_mb
        role = ("admin " if u.is_superadmin else "") + ("DISABLED" if u.disabled else "")
        last = u.last_login.strftime("%Y-%m-%d %H:%M") if u.last_login else "never"
        print(f"{u.id:>4}  {u.email:<34} {used / MB:>9.1f} {limit:>8} {items:>6} {places:>6}  {role:<9} {last}")
    homes = session.exec(select(func.count()).select_from(Home)).one()
    print(f"\n{len(users)} account(s), {homes} home(s).")


def main(argv: list[str]) -> None:
    if not argv or argv[0] not in {"list", "create", "make-superadmin", "remove-superadmin", "disable", "enable", "quota", "delete", "signout"}:
        sys.exit(__doc__)
    init_db()
    with Session(engine) as session:
        cmd = argv[0]
        if cmd == "list":
            cmd_list(session)
        elif cmd == "create" and len(argv) == 3:
            cmd_create(session, argv[1], argv[2])
        elif cmd == "make-superadmin" and len(argv) == 2:
            cmd_flag(session, argv[1], admin=True)
        elif cmd == "remove-superadmin" and len(argv) == 2:
            cmd_flag(session, argv[1], admin=False)
        elif cmd == "disable" and len(argv) == 2:
            cmd_flag(session, argv[1], disabled=True)
        elif cmd == "enable" and len(argv) == 2:
            cmd_flag(session, argv[1], disabled=False)
        elif cmd == "quota" and len(argv) == 3:
            user = _find(session, argv[1])
            user.quota_mb = None if argv[2] == "default" else int(argv[2])
            session.add(user)
            session.commit()
            print(f"{user.email}: photo limit is now {user.quota_mb if user.quota_mb is not None else 'the default'}"
                  f"{' MB' if user.quota_mb is not None else ''}.")
        elif cmd == "signout" and len(argv) == 2:
            user = _find(session, argv[1])
            user.token_version += 1
            session.add(user)
            session.commit()
            print(f"{user.email}: signed out everywhere.")
        elif cmd == "delete" and len(argv) in (2, 3) and argv[2:] in ([], ["--delete-shared"]):
            user = _find(session, argv[1])
            shared = owned_shared_homes(session, user.id)
            if shared and "--delete-shared" not in argv:
                names = ", ".join(f"'{h.name}'" for h in shared)
                sys.exit(
                    f"{user.email} owns homes that other people use: {names}. They must hand them over first "
                    "(Sharing page), or run this command again with --delete-shared to delete them for everyone."
                )
            answer = input(f"Delete {user.email} and ALL their places, items and photos? Type the email to confirm: ")
            if answer.strip().lower() != user.email:
                sys.exit("Not confirmed. Nothing was deleted.")
            delete_user_data(session, user)
            print("Deleted.")
        else:
            sys.exit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
