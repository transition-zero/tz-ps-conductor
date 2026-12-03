from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from uuid import uuid4

from pydantic import TypeAdapter
from tz_ps_models import Dashboard, NetworkKey

from tz_ps_datawarehouse.dashboard_warehouse import DashboardGuard, DashboardsChange
from tz_ps_datawarehouse.errors import DashboardChangedError

_DASHBOARDS = TypeAdapter(tuple[Dashboard, ...])
_DASHBOARDS_KEY = "dashboards"


def build_dashboards_to_store(
    key: NetworkKey,
    stored: Sequence[Dashboard] | None,
    change: DashboardsChange,
    seed: Sequence[Dashboard],
    guard: DashboardGuard | None,
) -> tuple[Dashboard, ...]:
    """Call with ``stored`` read inside the step that writes the answer."""
    held = {dashboard.id: dashboard for dashboard in (seed if stored is None else stored)}
    guarded = None if guard is None else held.get(guard.dashboard_id)
    if guard is not None and guarded is not None and guarded.revision != guard.revision:
        raise DashboardChangedError(key, guard.dashboard_id, guard.revision, guarded.revision)
    return tuple(
        dashboard
        if dashboard == held.get(dashboard.id)
        else dashboard.model_copy(update={"revision": uuid4().hex})
        for dashboard in change(tuple(held.values()))
    )


def serialize_dashboards(dashboards: Sequence[Dashboard]) -> dict[str, Any]:
    return {_DASHBOARDS_KEY: _DASHBOARDS.dump_python(tuple(dashboards), mode="json")}


def parse_dashboards(document: Any) -> tuple[Dashboard, ...]:
    """Raises pydantic's ValidationError for a document that holds no list of dashboards.
    A dashboard stored before ``needs_results`` existed reads it as false."""
    held = document.get(_DASHBOARDS_KEY) if isinstance(document, dict) else None
    if isinstance(held, list):
        held = [
            {"needs_results": False, **stored} if isinstance(stored, dict) else stored
            for stored in held
        ]
    return _DASHBOARDS.validate_python(held)
