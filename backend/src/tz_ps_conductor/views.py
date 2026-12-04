"""A network's views, and the rules a write to them keeps."""

from __future__ import annotations

from collections.abc import Sequence
from uuid import uuid4

from tz_ps_datawarehouse import (
    ViewGuard,
    ViewsChange,
    ViewWarehouse,
)
from tz_ps_models import NetworkKey, View, ViewContent

from tz_ps_conductor.errors import (
    LastViewError,
    TooManyViewsError,
    ViewAlreadyExistsError,
    ViewNotFoundError,
    ViewOrderMismatchError,
    ViewTooLargeError,
)

MAXIMUM_VIEWS = 12
MAXIMUM_VIEW_BYTES = 256 * 1024
_UNSAVED = "0" * len(uuid4().hex)
"""The revision of a view a change adds, which the warehouse replaces as it stores. As
wide as a stored revision, so a new view is measured at the size it is stored at."""


class NetworkViews:
    def __init__(self, warehouse: ViewWarehouse, key: NetworkKey) -> None:
        """Internal: use ``Project.get_views``."""
        self._warehouse = warehouse
        self._key = key

    def list(self) -> Sequence[View]:
        """In tab order. Writes nothing."""
        return self._warehouse.find(self._key) or ()

    def get(self, view_id: str) -> View:
        return _get(self.list(), view_id)

    def add(self, content: ViewContent) -> View:
        """Placed last, under an id of its own. Raises ViewAlreadyExistsError for a
        name another view holds, ignoring case, TooManyViewsError past
        ``MAXIMUM_VIEWS``, and ViewTooLargeError past ``MAXIMUM_VIEW_BYTES``."""
        view_id = uuid4().hex
        return _get(self._save(_build_addition(view_id, content)), view_id)

    def update(
        self, view_id: str, content: ViewContent, *, expected_revision: str | None = None
    ) -> View:
        """Replace the name, the display and the panels.

        Raises ViewNotFoundError, ViewAlreadyExistsError, ViewTooLargeError, and
        ViewChangedError when the view is not at ``expected_revision``. None saves over whatever is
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

    def _save(self, change: ViewsChange, guard: ViewGuard | None = None) -> Sequence[View]:
        return self._warehouse.save(self._key, change, seed=(), guard=guard)


def copy_views(warehouse: ViewWarehouse, source: NetworkKey, target: NetworkKey) -> None:
    """What ``source`` has saved, with the same ids, ahead of any view saved to ``target``
    before they arrive. A source that has saved none writes nothing."""
    stored = warehouse.find(source)
    if stored is not None:
        copied = {view.id for view in stored}
        warehouse.save(
            target,
            lambda held: [*stored, *(view for view in held if view.id not in copied)],
            seed=stored,
        )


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


def _validate_size(view: View) -> View:
    """Measured as the view's compact JSON in UTF-8."""
    size = len(view.model_dump_json().encode("utf-8"))
    if size > MAXIMUM_VIEW_BYTES:
        raise ViewTooLargeError(size, MAXIMUM_VIEW_BYTES)
    return view


def _build_addition(view_id: str, content: ViewContent) -> ViewsChange:
    def add(held: Sequence[View]) -> Sequence[View]:
        if len(held) >= MAXIMUM_VIEWS:
            raise TooManyViewsError(MAXIMUM_VIEWS)
        _validate_name_is_free(held, content.name, None)
        added = _validate_size(View(id=view_id, revision=_UNSAVED, **dict(content)))
        return [*held, added]

    return add


def _build_update(view_id: str, content: ViewContent) -> ViewsChange:
    def update(held: Sequence[View]) -> Sequence[View]:
        current = _get(held, view_id)
        _validate_name_is_free(held, content.name, view_id)
        updated = _validate_size(current.model_copy(update=dict(content)))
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
