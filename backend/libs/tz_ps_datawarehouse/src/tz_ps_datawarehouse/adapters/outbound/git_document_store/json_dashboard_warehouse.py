"""A network's dashboards as one ``dashboards.json`` beside its ``network.json``.

GIT and NON_VERSIONED both keep them here and nowhere else: a save makes no commit, so it
is no version of the network. The file is read and written under the network's record
lock, which the network's own rename and delete hold while they move or remove it.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Sequence
from pathlib import Path
from typing import Protocol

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


class NetworksOfTheRoot(Protocol):
    """What the dashboards need of the network warehouse over the same root. Under GIT a
    network is one its ref names, whatever files its directory holds, and a rename is
    pending while its intent ref is."""

    def exists(self, key: NetworkKey) -> bool: ...

    def is_a_rename_pending(self, key: NetworkKey) -> bool:
        """Must answer True while a stopped rename can still move or remove what sits
        under ``key``, and only for one ``rename_every_pending`` finishes."""
        ...

    def rename_every_pending(self, project: str) -> None:
        """Call with no lock held."""
        ...

    def publish_missing_record(self, key: NetworkKey) -> None:
        """Call with no lock held, before anything creates the network's directory. Must
        leave a network of ``key`` with the record its directory is read by, wherever a
        directory without one would be read as a deleted network."""
        ...


class JsonDashboardWarehouse(DashboardWarehouse):
    def __init__(self, root: Path, networks: NetworksOfTheRoot) -> None:
        self._root = root
        self._networks = networks

    def find(self, key: NetworkKey) -> Sequence[Dashboard] | None:
        record = build_network_record_path(self._root, key.project, key.name)
        while True:
            with record_lock_if_present(record):
                if not self._networks.is_a_rename_pending(key):
                    # A file whose network has gone is what a stopped delete left.
                    if not self._networks.exists(key):
                        return None
                    return _read(build_dashboards_path(record))
            self._networks.rename_every_pending(key.project)

    def save(
        self,
        key: NetworkKey,
        change: DashboardsChange,
        *,
        seed: Sequence[Dashboard],
        guard: DashboardGuard | None = None,
    ) -> Sequence[Dashboard]:
        record = build_network_record_path(self._root, key.project, key.name)
        networks = self._networks
        while True:
            # Before the lock, which would leave a lock file for a name never stored.
            if not networks.exists(key) and not networks.is_a_rename_pending(key):
                raise_logged(logger, NetworkNotFoundError(key))
            networks.publish_missing_record(key)
            with record_lock(record):
                # A save beside a stopped rename would be moved over, or left behind.
                if not networks.is_a_rename_pending(key):
                    if not networks.exists(key):
                        raise_logged(logger, NetworkNotFoundError(key))
                    path = build_dashboards_path(record)
                    dashboards = build_dashboards_to_store(key, _read(path), change, seed, guard)
                    text = json.dumps(serialize_dashboards(dashboards), indent=2) + "\n"
                    write_atomically_under_a_held_lock(path, text)
                    break
            networks.rename_every_pending(key.project)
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
