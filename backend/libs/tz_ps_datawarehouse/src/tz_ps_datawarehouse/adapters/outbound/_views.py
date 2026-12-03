from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from uuid import uuid4

from pydantic import TypeAdapter
from tz_ps_models import NetworkKey, View

from tz_ps_datawarehouse.errors import ViewChangedError
from tz_ps_datawarehouse.view_warehouse import ViewGuard, ViewsChange

_VIEWS = TypeAdapter(tuple[View, ...])
_VIEWS_KEY = "views"


def build_views_to_store(
    key: NetworkKey,
    stored: Sequence[View] | None,
    change: ViewsChange,
    seed: Sequence[View],
    guard: ViewGuard | None,
) -> tuple[View, ...]:
    """Call with ``stored`` read inside the step that writes the answer."""
    held = {view.id: view for view in (seed if stored is None else stored)}
    guarded = None if guard is None else held.get(guard.view_id)
    if guard is not None and guarded is not None and guarded.revision != guard.revision:
        raise ViewChangedError(key, guard.view_id, guard.revision, guarded.revision)
    return tuple(
        view if view == held.get(view.id) else view.model_copy(update={"revision": uuid4().hex})
        for view in change(tuple(held.values()))
    )


def serialize_views(views: Sequence[View]) -> dict[str, Any]:
    return {_VIEWS_KEY: _VIEWS.dump_python(tuple(views), mode="json")}


def parse_views(document: Any) -> tuple[View, ...]:
    """Raises pydantic's ValidationError for a document that holds no list of views.
    A view stored before ``needs_results`` existed reads it as false."""
    held = document.get(_VIEWS_KEY) if isinstance(document, dict) else None
    if isinstance(held, list):
        held = [
            {"needs_results": False, **stored} if isinstance(stored, dict) else stored
            for stored in held
        ]
    return _VIEWS.validate_python(held)
