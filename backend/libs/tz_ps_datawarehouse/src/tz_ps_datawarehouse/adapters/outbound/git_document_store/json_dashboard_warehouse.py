"""A network's dashboards as one ``dashboards.json`` beside its ``network.json``.

GIT and NON_VERSIONED both keep them here and nowhere else: a save makes no commit, so it
is no version of the network. The file is read and written under the network's record
lock, which the network's own rename and delete hold while they move or remove it.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable, Sequence
from pathlib import Path

from tz_ps_models import Dashboard, NetworkKey

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.adapters.outbound._dashboards import (
    build_dashboards_to_store,
    parse_dashboards,
    serialize_dashboards,
)
from tz_ps_datawarehouse.adapters.outbound.git_document_store._paths import (
    build_dashboards_path,
    build_network_record_path,
    record_lock,
    record_lock_if_present,
    write_atomically_under_a_held_lock,
)
from tz_ps_datawarehouse.dashboard_warehouse import (
    DashboardGuard,
    DashboardsChange,
    DashboardWarehouse,
)
from tz_ps_datawarehouse.errors import CorruptRecordError, NetworkNotFoundError

logger = logging.getLogger(__name__)


class JsonDashboardWarehouse(DashboardWarehouse):
    def __init__(self, root: Path, has_network: Callable[[NetworkKey], bool]) -> None:
        """``has_network`` is the network warehouse's own ``exists``: under GIT a network
        is one its ref names, whatever files its directory holds."""
        self._root = root
        self._has_network = has_network

    def find(self, key: NetworkKey) -> Sequence[Dashboard] | None:
        record = build_network_record_path(self._root, key.project, key.name)
        with record_lock_if_present(record):
            return _read(build_dashboards_path(record))

    def save(
        self,
        key: NetworkKey,
        change: DashboardsChange,
        *,
        seed: Sequence[Dashboard],
        guard: DashboardGuard | None = None,
    ) -> Sequence[Dashboard]:
        record = build_network_record_path(self._root, key.project, key.name)
        if not self._has_network(key):
            raise_logged(logger, NetworkNotFoundError(key))
        with record_lock(record):
            if not self._has_network(key):
                raise_logged(logger, NetworkNotFoundError(key))
            path = build_dashboards_path(record)
            dashboards = build_dashboards_to_store(key, _read(path), change, seed, guard)
            text = json.dumps(serialize_dashboards(dashboards), indent=2) + "\n"
            write_atomically_under_a_held_lock(path, text)
        logger.info(
            "saved %d dashboard(s) of network %r (project %r)",
            len(dashboards),
            key.name,
            key.project,
        )
        return dashboards


def _read(path: Path) -> tuple[Dashboard, ...] | None:
    if not path.exists():
        return None
    try:
        return parse_dashboards(json.loads(path.read_text(encoding="utf-8")))
    except (ValueError, OSError) as unreadable:
        raise CorruptRecordError(path) from unreadable
