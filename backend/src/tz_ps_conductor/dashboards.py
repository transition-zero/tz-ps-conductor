"""A network's dashboards, and the rules a write to them keeps.

A network that has saved none answers one dashboard, built from its framework's default
cards on each read, so it follows a later change to that default. Its first write of any
kind stores that dashboard, under the id ``default``, with the write applied; from then on
it is a dashboard like any other.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from uuid import uuid4

from tz_ps_datawarehouse import (
    DashboardGuard,
    DashboardsChange,
    DashboardWarehouse,
)
from tz_ps_models import Card, Dashboard, DashboardContent, NetworkKey
from tz_ps_models.framework import get_framework_or_fallback

from tz_ps_conductor.errors import (
    DashboardAlreadyExistsError,
    DashboardNotFoundError,
    DashboardOrderMismatchError,
    LastDashboardError,
    TooManyDashboardsError,
)

MAXIMUM_DASHBOARDS = 12
DEFAULT_DASHBOARD_ID = "default"
_DEFAULT_DASHBOARD_NAME = "Overview"
_UNSAVED = "unsaved"
"""The revision of a dashboard a change adds, which the warehouse replaces as it stores."""


def build_default_dashboard(framework_name: str) -> Dashboard:
    """Its revision is a digest of its name and cards, so it moves only when the
    framework's default does, and a first save can be guarded on it."""
    cards = get_framework_or_fallback(framework_name).default_cards
    described = {
        "name": _DEFAULT_DASHBOARD_NAME,
        "cards": [card.model_dump(mode="json") for card in cards],
    }
    encoded = json.dumps(described, sort_keys=True, separators=(",", ":"))
    return Dashboard(
        id=DEFAULT_DASHBOARD_ID,
        name=_DEFAULT_DASHBOARD_NAME,
        is_default=True,
        revision=hashlib.sha256(encoded.encode("utf-8")).hexdigest(),
        cards=cards,
    )


class NetworkDashboards:
    def __init__(self, warehouse: DashboardWarehouse, key: NetworkKey, framework_name: str) -> None:
        """Internal: use ``Project.get_dashboards``."""
        self._warehouse = warehouse
        self._key = key
        self._framework_name = framework_name

    def list(self) -> Sequence[Dashboard]:
        """In tab order. Writes nothing."""
        stored = self._warehouse.find(self._key)
        return (build_default_dashboard(self._framework_name),) if stored is None else stored

    def get(self, dashboard_id: str) -> Dashboard:
        """Raises DashboardNotFoundError."""
        return _get(self.list(), dashboard_id)

    def add(self, content: DashboardContent) -> Dashboard:
        """Placed last, under an id of its own. Raises DashboardAlreadyExistsError for a
        name another dashboard holds, ignoring case, and TooManyDashboardsError past
        ``MAXIMUM_DASHBOARDS``."""
        dashboard_id = uuid4().hex
        return _get(self._save(_build_addition(dashboard_id, content)), dashboard_id)

    def update(
        self, dashboard_id: str, content: DashboardContent, *, expected_revision: str | None = None
    ) -> Dashboard:
        """Replace the name and the cards. The dashboard stops being the default once its
        cards change, and stays so until ``restore_default``.

        Raises DashboardNotFoundError, DashboardAlreadyExistsError, and DashboardChangedError
        when the dashboard is not at ``expected_revision``. None saves over whatever is
        held."""
        guard = _build_guard(dashboard_id, expected_revision)
        return _get(self._save(_build_update(dashboard_id, content), guard), dashboard_id)

    def delete(self, dashboard_id: str, *, expected_revision: str | None = None) -> None:
        """Raises DashboardNotFoundError, LastDashboardError for the network's only
        dashboard, and DashboardChangedError as ``update`` does."""
        self._save(_build_removal(dashboard_id), _build_guard(dashboard_id, expected_revision))

    def update_order(self, dashboard_ids: Sequence[str]) -> Sequence[Dashboard]:
        """Raises DashboardOrderMismatchError unless ``dashboard_ids`` names every dashboard
        once."""
        return self._save(_build_reorder(dashboard_ids))

    def restore_default(self, dashboard_id: str) -> Dashboard:
        """Put the framework's current default cards on the dashboard, keeping its name.
        Raises DashboardNotFoundError."""
        cards = build_default_dashboard(self._framework_name).cards
        return _get(self._save(_build_default_restore(dashboard_id, cards)), dashboard_id)

    def _save(
        self, change: DashboardsChange, guard: DashboardGuard | None = None
    ) -> Sequence[Dashboard]:
        seed = (build_default_dashboard(self._framework_name),)
        return self._warehouse.save(self._key, change, seed=seed, guard=guard)


def copy_dashboards(warehouse: DashboardWarehouse, source: NetworkKey, target: NetworkKey) -> None:
    """What ``source`` has saved, with the same ids. A source that has saved none writes
    nothing, so the copy follows its framework's default as the source does."""
    stored = warehouse.find(source)
    if stored is not None:
        warehouse.save(target, lambda held: held, seed=stored)


def _build_guard(dashboard_id: str, expected_revision: str | None) -> DashboardGuard | None:
    return None if expected_revision is None else DashboardGuard(dashboard_id, expected_revision)


def _get(dashboards: Sequence[Dashboard], dashboard_id: str) -> Dashboard:
    found = next((held for held in dashboards if held.id == dashboard_id), None)
    if found is None:
        raise DashboardNotFoundError(dashboard_id)
    return found


def _validate_name_is_free(
    dashboards: Sequence[Dashboard], name: str, dashboard_id: str | None
) -> None:
    taken = {held.name.casefold() for held in dashboards if held.id != dashboard_id}
    if name.casefold() in taken:
        raise DashboardAlreadyExistsError(name)


def _build_addition(dashboard_id: str, content: DashboardContent) -> DashboardsChange:
    def add(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
        if len(held) >= MAXIMUM_DASHBOARDS:
            raise TooManyDashboardsError(MAXIMUM_DASHBOARDS)
        _validate_name_is_free(held, content.name, None)
        added = Dashboard(
            id=dashboard_id,
            name=content.name,
            is_default=False,
            revision=_UNSAVED,
            cards=content.cards,
        )
        return [*held, added]

    return add


def _build_update(dashboard_id: str, content: DashboardContent) -> DashboardsChange:
    def update(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
        current = _get(held, dashboard_id)
        _validate_name_is_free(held, content.name, dashboard_id)
        updated = current.model_copy(
            update={
                "name": content.name,
                "cards": content.cards,
                "is_default": current.is_default and content.cards == current.cards,
            }
        )
        return [updated if dashboard.id == dashboard_id else dashboard for dashboard in held]

    return update


def _build_removal(dashboard_id: str) -> DashboardsChange:
    def remove(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
        _get(held, dashboard_id)
        if len(held) == 1:
            raise LastDashboardError(dashboard_id)
        return [dashboard for dashboard in held if dashboard.id != dashboard_id]

    return remove


def _build_reorder(dashboard_ids: Sequence[str]) -> DashboardsChange:
    def update_order(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
        by_id = {dashboard.id: dashboard for dashboard in held}
        if sorted(dashboard_ids) != sorted(by_id):
            raise DashboardOrderMismatchError(len(by_id))
        return [by_id[dashboard_id] for dashboard_id in dashboard_ids]

    return update_order


def _build_default_restore(dashboard_id: str, cards: tuple[Card, ...]) -> DashboardsChange:
    def restore(held: Sequence[Dashboard]) -> Sequence[Dashboard]:
        restored = _get(held, dashboard_id).model_copy(update={"cards": cards, "is_default": True})
        return [restored if dashboard.id == dashboard_id else dashboard for dashboard in held]

    return restore
