"""The kinds of warehouse, which packages announce under ``WAREHOUSE_ENTRY_POINT_GROUP``.
Each entry point names a class that takes no argument; its instance declares the kind."""

from __future__ import annotations

import functools
import logging
from dataclasses import dataclass
from importlib.metadata import EntryPoint, entry_points
from typing import TYPE_CHECKING, Protocol

from tz_ps_datawarehouse._logging import raise_logged
from tz_ps_datawarehouse.errors import DuplicateWarehouseKindError, UnknownWarehouseKindError

if TYPE_CHECKING:
    from collections.abc import Mapping

    from tz_ps_datawarehouse.config import StorageConfig
    from tz_ps_datawarehouse.export_store import AsyncExportStore, ExportStore
    from tz_ps_datawarehouse.heartbeat_store import ExecutorHeartbeatStore
    from tz_ps_datawarehouse.import_store import AsyncImportStore, ImportStore
    from tz_ps_datawarehouse.log_cap import LogCap
    from tz_ps_datawarehouse.persistence import Persistence
    from tz_ps_datawarehouse.run_store import AsyncDurableRunStore, DurableRunStore
    from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse
    from tz_ps_datawarehouse.warehouse_dependencies import WarehouseDependencies
    from tz_ps_datawarehouse.warehouse_settings import WarehouseSettings
    from tz_ps_datawarehouse.workflow_run_store import WorkflowRunStore

logger = logging.getLogger(__name__)

WAREHOUSE_ENTRY_POINT_GROUP = "tz_ps_datawarehouse.warehouses"


class WarehouseBackend(Protocol):
    """An implementer imports its adapters inside each method, so discovery imports no
    driver that an install may lack."""

    kind: str
    """The value of ``storage.warehouse_kind`` that chooses this backend."""

    settings_type: type[WarehouseSettings]
    """Parses ``storage.warehouse_settings``, so a key it does not declare is refused."""

    retired_keys: Mapping[str, str]
    """Each key this kind once read under ``storage``, to its name under
    ``storage.warehouse_settings``."""

    def build_log_location(self, storage: StorageConfig) -> str:
        """Where the warehouse is, with nothing that can carry a password."""
        ...

    def find_workflows_url(self, storage: StorageConfig) -> str | None:
        """A database DBOS can keep its checkpoints in, as psycopg reads it, or None for
        SQLite under the storage root."""
        ...

    def build_warehouse(self, dependencies: WarehouseDependencies) -> Warehouse:
        """The bundle, not the storage config alone: a backend that keeps no file of its
        own holds a stored workflow version's module in the object store."""
        ...

    def build_async_warehouse(self, dependencies: WarehouseDependencies) -> AsyncWarehouse: ...

    def build_persistence(self, dependencies: WarehouseDependencies) -> Persistence: ...

    def build_run_store(self, storage: StorageConfig, log_cap: LogCap) -> DurableRunStore: ...

    def build_async_run_store(
        self, storage: StorageConfig, log_cap: LogCap
    ) -> AsyncDurableRunStore: ...

    def build_import_store(self, storage: StorageConfig) -> ImportStore: ...

    def build_async_import_store(self, storage: StorageConfig) -> AsyncImportStore: ...

    def build_export_store(self, storage: StorageConfig) -> ExportStore: ...

    def build_async_export_store(self, storage: StorageConfig) -> AsyncExportStore: ...

    def build_workflow_run_store(self, storage: StorageConfig) -> WorkflowRunStore: ...

    def build_heartbeat_store(self, storage: StorageConfig) -> ExecutorHeartbeatStore: ...


def get_backend(kind: str) -> WarehouseBackend:
    discovered = discover_backends()
    if kind in discovered.duplicates:
        raise_logged(logger, DuplicateWarehouseKindError(kind, discovered.duplicates[kind]))
    if kind not in discovered.backends:
        raise_logged(logger, UnknownWarehouseKindError(kind, sorted(discovered.backends)))
    return discovered.backends[kind]


def list_backends() -> list[WarehouseBackend]:
    return list(discover_backends().backends.values())


@dataclass(frozen=True)
class DiscoveredBackends:
    backends: dict[str, WarehouseBackend]
    duplicates: dict[str, list[str]]


@functools.cache
def discover_backends() -> DiscoveredBackends:
    """A backend that fails to load is logged and left out, so it stops only a config that
    names its kind."""
    sources: dict[str, list[str]] = {}
    backends: dict[str, WarehouseBackend] = {}
    for entry_point in entry_points(group=WAREHOUSE_ENTRY_POINT_GROUP):
        backend = _load_backend(entry_point)
        if backend is not None:
            sources.setdefault(backend.kind, []).append(entry_point.value)
            backends.setdefault(backend.kind, backend)
    duplicates = {kind: found for kind, found in sources.items() if len(found) > 1}
    usable = {kind: backend for kind, backend in backends.items() if kind not in duplicates}
    return DiscoveredBackends(usable, duplicates)


def _load_backend(entry_point: EntryPoint) -> WarehouseBackend | None:
    try:
        backend: WarehouseBackend = entry_point.load()()
    except Exception:
        logger.exception("skipping the warehouse announced as %r", entry_point.name)
        return None
    return backend
