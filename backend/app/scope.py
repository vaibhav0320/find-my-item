"""Automatic access control for homes.

A request session is "scoped" to one signed-in person (`scope_session`). The scope remembers which homes
that person belongs to and their role in each (`admin`, `editor` or `viewer`). From then on, no matter how a
query is written (`session.get`, `select(...)`, counts, relationship loads):

* every SELECT / UPDATE / DELETE on a home table gets `AND home_id IN (my homes)` added, so a place, item,
  floor or photo of a home you are not in simply does not exist for the request (-> 404);
* every new row is stamped with the OWNER of its home (the account charged for its storage), and
* every INSERT / UPDATE / DELETE is refused (403) unless you are an admin or editor of that home.
  Renaming a home needs admin. Viewers can look but never change anything.

Settings (`AppConfig`) belong to the person, not to a home. Sessions without a person (sign-up, login, the
user-management script) are not filtered and must set `owner_id` themselves on new rows. Code that must see
across homes on purpose (quota totals, the site administrator's counts) says so with
`.execution_options(fmi_unscoped=True)`.
"""

from fastapi import HTTPException
from sqlalchemy import event, select
from sqlalchemy.orm import Session as SASession
from sqlalchemy.orm import attributes, with_loader_criteria

from .models import HOME_BOUND, AppConfig, Home, HomeMember, Model3D

USER_KEY = "user_id"
ROLES_KEY = "home_roles"  # {home_id: "admin" | "editor" | "viewer"}
OWNERS_KEY = "home_owners"  # {home_id: owner user id}
UNSCOPED = "fmi_unscoped"

WRITE_ROLES = ("admin", "editor")


def scope_session(session, user_id: int) -> None:
    """Scope this session to one person and load the homes they belong to."""
    session.info[USER_KEY] = user_id
    reload_scope(session)


def reload_scope(session) -> None:
    """Re-read memberships (after a home is created, or someone is added / removed)."""
    user_id = session.info[USER_KEY]
    rows = session.execute(
        select(HomeMember.home_id, HomeMember.role, Home.owner_id)
        .join(Home, Home.id == HomeMember.home_id)
        .where(HomeMember.user_id == user_id, HomeMember.status == "active")  # invited people see nothing yet
        .execution_options(**{UNSCOPED: True})
    ).all()
    session.info[ROLES_KEY] = {home_id: role for home_id, role, _ in rows}
    session.info[OWNERS_KEY] = {home_id: owner for home_id, _, owner in rows}


def current_user_id(session) -> int | None:
    return session.info.get(USER_KEY)


def home_role(session, home_id: int | None) -> str | None:
    return session.info.get(ROLES_KEY, {}).get(home_id)


def home_owner_id(session, home_id: int) -> int:
    owner = session.info.get(OWNERS_KEY, {}).get(home_id)
    if owner is None:
        raise HTTPException(404, "We could not find that home.")
    return owner


def require_home_role(session, home_id: int | None, *roles: str) -> str:
    """The person's role in this home, or 404 (not a member) / 403 (member without enough rights)."""
    role = home_role(session, home_id)
    if role is None:
        raise HTTPException(404, "We could not find that home.")
    if role not in roles:
        if roles == ("admin",):
            raise HTTPException(403, "Only a home administrator can do this.")
        raise HTTPException(403, "You can look at this home but not change it.")
    return role


@event.listens_for(SASession, "do_orm_execute")
def _filter_by_home(state) -> None:
    user = state.session.info.get(USER_KEY)
    if user is None or state.execution_options.get(UNSCOPED):
        return
    if not (state.is_select or state.is_update or state.is_delete):
        return
    if state.is_column_load or state.is_relationship_load:
        return
    homes = list(state.session.info.get(ROLES_KEY, {}))
    options = [with_loader_criteria(Home, Home.id.in_(homes), include_aliases=True)]
    options += [with_loader_criteria(m, m.home_id.in_(homes), include_aliases=True) for m in HOME_BOUND]
    options.append(with_loader_criteria(AppConfig, AppConfig.owner_id == user, include_aliases=True))
    # the private 3D library belongs to the person (not to a home)
    options.append(with_loader_criteria(Model3D, Model3D.owner_id == user, include_aliases=True))
    state.statement = state.statement.options(*options)


def _old_home_id(obj) -> int | None:
    """The home this row belonged to before it was changed in this request (None if it was not changed)."""
    history = attributes.get_history(obj, "home_id")
    return history.deleted[0] if history.deleted else None


@event.listens_for(SASession, "before_flush")
def _guard_and_stamp(session, flush_context, instances) -> None:
    user = session.info.get(USER_KEY)
    owners = session.info.get(OWNERS_KEY, {})

    if user is None:  # not tied to a person (sign-up, scripts): rows must already say whose they are
        for obj in session.new:
            if isinstance(obj, (*HOME_BOUND, Home, AppConfig, Model3D)) and obj.owner_id is None:
                raise RuntimeError(f"{type(obj).__name__} saved without an owner.")
        return

    for obj in session.new:
        if isinstance(obj, Home):
            if obj.owner_id is None:
                obj.owner_id = user
            elif obj.owner_id != user:
                raise RuntimeError("Home saved for a different user.")
        elif isinstance(obj, (AppConfig, Model3D)):
            if obj.owner_id is None:
                obj.owner_id = user
            elif obj.owner_id != user:
                raise RuntimeError(f"{type(obj).__name__} saved for a different user.")
        elif isinstance(obj, HOME_BOUND):
            if obj.home_id is None:
                raise RuntimeError(f"{type(obj).__name__} saved without a home.")
            require_home_role(session, obj.home_id, *WRITE_ROLES)
            obj.owner_id = owners[obj.home_id]

    for obj in session.dirty:
        if not session.is_modified(obj):
            continue
        if isinstance(obj, HOME_BOUND):
            require_home_role(session, obj.home_id, *WRITE_ROLES)
            old = _old_home_id(obj)  # moved out of another home: needs rights there too
            if old is not None and old != obj.home_id:
                require_home_role(session, old, *WRITE_ROLES)
            if obj.home_id in owners:
                obj.owner_id = owners[obj.home_id]
        elif isinstance(obj, Home):
            require_home_role(session, obj.id, "admin")

    for obj in session.deleted:
        if isinstance(obj, HOME_BOUND):
            require_home_role(session, obj.home_id, *WRITE_ROLES)
        elif isinstance(obj, Home):
            if owners.get(obj.id) != user:
                raise HTTPException(403, "Only the owner of a home can delete it.")
