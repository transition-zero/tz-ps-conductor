"""A network's views, and the rules a write to them keeps.

A network that has saved none answers its framework's default views, built on each
read, so it follows a later change to that default. Its first write of any kind stores
them, with the write applied; from then on each is a view like any other.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from uuid import uuid4

from tz_ps_datawarehouse import (
    ViewGuard,
    ViewsChange,
    ViewWarehouse,
)
from tz_ps_models import NetworkKey, View, ViewContent
from tz_ps_models.framework import get_framework_or_fallback

from tz_ps_conductor.errors import (
    LastViewError,
    TooManyViewsError,
    ViewAlreadyExistsError,
    ViewNotFoundError,
    ViewOrderMismatchError,
)

MAXIMUM_VIEWS = 12
_UNSAVED = "unsaved"
"""The revision of a view a change adds, which the warehouse replaces as it stores."""


def build_default_views(framework_name: str) -> tuple[View, ...]:
    """Each revision is a digest of the view, so it moves only when the framework's
    default does, and a first save can be guarded on it."""
    return tuple(
        View(
            **default.model_dump(),
            is_default=True,
            revision=hashlib.sha256(
                json.dumps(default.model_dump(mode="json"), sort_keys=True).encode("utf-8")
            ).hexdigest(),
        )
        for default in get_framework_or_fallback(framework_name).default_views
    )


class NetworkViews:
    def __init__(self, warehouse: ViewWarehouse, key: NetworkKey, framework_name: str) -> None:
        """Internal: use ``Project.get_views``."""
        self._warehouse = warehouse
        self._key = key
        self._framework_name = framework_name

    def list(self) -> Sequence[View]:
        """In tab order. Writes nothing."""
        stored = self._warehouse.find(self._key)
        return build_default_views(self._framework_name) if stored is None else stored

    def get(self, view_id: str) -> View:
        return _get(self.list(), view_id)

    def add(self, content: ViewContent) -> View:
        """Placed last, under an id of its own. Raises ViewAlreadyExistsError for a
        name another view holds, ignoring case, and TooManyViewsError past
        ``MAXIMUM_VIEWS``."""
        view_id = uuid4().hex
        return _get(self._save(_build_addition(view_id, content)), view_id)

    def update(
        self, view_id: str, content: ViewContent, *, expected_revision: str | None = None
    ) -> View:
        """Replace the name and the panels, and ``needs_results`` where ``content`` sets it.
        The view stops being the default once its panels change, and stays so until
        ``restore_default``.

        Raises ViewNotFoundError, ViewAlreadyExistsError, and ViewChangedError
        when the view is not at ``expected_revision``. None saves over whatever is
        held."""
        guard = _build_guard(view_id, expected_revision)
        return _get(self._save(_build_update(view_id, content), guard), view_id)

    def delete(self, view_id: str, *, expected_revision: str | None = None) -> None:
        """Raises ViewNotFoundError, LastViewError for the network's only
        view, and ViewChangedError as ``update`` does."""
        self._save(_build_removal(view_id), _build_guard(view_id, expected_revision))

    def update_order(self, view_ids: Sequence[str]) -> Sequence[View]:
        """Raises ViewOrderMismatchError unless ``view_ids`` names every view
        once."""
        return self._save(_build_reorder(view_ids))

    def restore_default(self, view_id: str) -> View:
        """Put the panels of the framework's current default on the view, keeping its
        name. ``Framework.default_views`` says which default. Raises
        ViewNotFoundError."""
        defaults = build_default_views(self._framework_name)
        return _get(self._save(_build_default_restore(view_id, defaults)), view_id)

    def _save(self, change: ViewsChange, guard: ViewGuard | None = None) -> Sequence[View]:
        seed = build_default_views(self._framework_name)
        return self._warehouse.save(self._key, change, seed=seed, guard=guard)


def copy_views(warehouse: ViewWarehouse, source: NetworkKey, target: NetworkKey) -> None:
    """What ``source`` has saved, with the same ids. A source that has saved none writes
    nothing, so the copy follows its framework's default as the source does."""
    stored = warehouse.find(source)
    if stored is not None:
        warehouse.save(target, lambda held: held, seed=stored)


def _build_guard(view_id: str, expected_revision: str | None) -> ViewGuard | None:
    return None if expected_revision is None else ViewGuard(view_id, expected_revision)


def _get(views: Sequence[View], view_id: str) -> View:
    found = next((held for held in views if held.id == view_id), None)
    if found is None:
        raise ViewNotFoundError(view_id)
    return found


def _validate_name_is_free(views: Sequence[View], name: str, view_id: str | None) -> None:
    taken = {held.name.casefold() for held in views if held.id != view_id}
    if name.casefold() in taken:
        raise ViewAlreadyExistsError(name)


def _build_addition(view_id: str, content: ViewContent) -> ViewsChange:
    def add(held: Sequence[View]) -> Sequence[View]:
        if len(held) >= MAXIMUM_VIEWS:
            raise TooManyViewsError(MAXIMUM_VIEWS)
        _validate_name_is_free(held, content.name, None)
        added = View(
            id=view_id,
            name=content.name,
            is_default=False,
            revision=_UNSAVED,
            panels=content.panels,
            needs_results=content.needs_results,
        )
        return [*held, added]

    return add


def _build_update(view_id: str, content: ViewContent) -> ViewsChange:
    def update(held: Sequence[View]) -> Sequence[View]:
        current = _get(held, view_id)
        _validate_name_is_free(held, content.name, view_id)
        updated = current.model_copy(
            update={
                "name": content.name,
                "panels": content.panels,
                "is_default": current.is_default and content.panels == current.panels,
                "needs_results": content.needs_results
                if "needs_results" in content.model_fields_set
                else current.needs_results,
            }
        )
        return [updated if view.id == view_id else view for view in held]

    return update


def _build_removal(view_id: str) -> ViewsChange:
    def remove(held: Sequence[View]) -> Sequence[View]:
        _get(held, view_id)
        if len(held) == 1:
            raise LastViewError(view_id)
        return [view for view in held if view.id != view_id]

    return remove


def _build_reorder(view_ids: Sequence[str]) -> ViewsChange:
    def update_order(held: Sequence[View]) -> Sequence[View]:
        by_id = {view.id: view for view in held}
        if sorted(view_ids) != sorted(by_id):
            raise ViewOrderMismatchError(len(by_id))
        return [by_id[view_id] for view_id in view_ids]

    return update_order


def _build_default_restore(view_id: str, defaults: Sequence[View]) -> ViewsChange:
    def restore(held: Sequence[View]) -> Sequence[View]:
        current = _get(held, view_id)
        matching = next(
            (default for default in defaults if default.needs_results == current.needs_results),
            defaults[0],
        )
        restored = current.model_copy(update={"panels": matching.panels, "is_default": True})
        return [restored if view.id == view_id else view for view in held]

    return restore
