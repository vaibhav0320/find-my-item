"""Automatic per-user data isolation.

A request session is "scoped" to one user by setting `session.info["owner_id"]`
(see `services.auth.get_session`). From then on, no matter how a query is written
(`session.get`, `select(...)`, `select(func.count()).select_from(...)`, relationship loads):

* every SELECT / UPDATE / DELETE on an owned table gets `AND owner_id = <that user>` added, and
* every new row is stamped with that owner when it is flushed.

So a route can never read or change another user's data by forgetting a filter: a row that belongs to
someone else simply does not exist for the request (-> 404). Sessions without an owner (sign-up, login,
the user-management script) are not filtered and must set `owner_id` themselves on new rows.
"""

from sqlalchemy import event
from sqlalchemy.orm import Session as SASession
from sqlalchemy.orm import with_loader_criteria

from .models import OWNED_MODELS

OWNER_KEY = "owner_id"


def scope_session(session, user_id: int) -> None:
    session.info[OWNER_KEY] = user_id


@event.listens_for(SASession, "do_orm_execute")
def _filter_by_owner(state) -> None:
    owner = state.session.info.get(OWNER_KEY)
    if owner is None:
        return
    if not (state.is_select or state.is_update or state.is_delete):
        return
    if state.is_column_load or state.is_relationship_load:
        return
    options = [
        with_loader_criteria(model, model.owner_id == owner, include_aliases=True)
        for model in OWNED_MODELS
    ]
    state.statement = state.statement.options(*options)


@event.listens_for(SASession, "before_flush")
def _stamp_owner(session, flush_context, instances) -> None:
    owner = session.info.get(OWNER_KEY)
    for obj in session.new:
        if not isinstance(obj, OWNED_MODELS):
            continue
        if obj.owner_id is None:
            if owner is None:
                raise RuntimeError(f"{type(obj).__name__} saved without an owner.")
            obj.owner_id = owner
        elif owner is not None and obj.owner_id != owner:
            raise RuntimeError(f"{type(obj).__name__} saved for a different user.")
