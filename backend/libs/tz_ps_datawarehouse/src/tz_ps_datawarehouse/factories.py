"""Each factory asks the backend that declares ``storage.warehouse_kind``, so no adapter is
named here and an installed package can add a kind."""

from __future__ import annotations

from typing import TYPE_CHECKING

from tz_ps_datawarehouse.backends import WarehouseBackend, get_backend
from tz_ps_datawarehouse.config import StorageConfig
from tz_ps_datawarehouse.export_store import AsyncExportStore, ExportStore
from tz_ps_datawarehouse.heartbeat_store import ExecutorHeartbeatStore
from tz_ps_datawarehouse.import_store import AsyncImportStore, ImportStore
from tz_ps_datawarehouse.log_cap import LogCap
from tz_ps_datawarehouse.persistence import Persistence
from tz_ps_datawarehouse.run_store import AsyncDurableRunStore, DurableRunStore
from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse
from tz_ps_datawarehouse.warehouse_dependencies import WarehouseDependencies
from tz_ps_datawarehouse.workflow_run_store import WorkflowRunStore

if TYPE_CHECKING:
    from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter


def build_persistence(dependencies: WarehouseDependencies) -> Persistence:
    return _get_backend(dependencies).build_persistence(dependencies)


def build_warehouse(dependencies: WarehouseDependencies) -> Warehouse:
    return _get_backend(dependencies).build_warehouse(dependencies)


def build_async_warehouse(dependencies: WarehouseDependencies) -> AsyncWarehouse:
    return _get_backend(dependencies).build_async_warehouse(dependencies)


def build_solved_network_writer(storage: StorageConfig) -> SolvedNetworkWriter:
    from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter

    return SolvedNetworkWriter(storage.duckdb_limits)


def build_run_store(storage: StorageConfig, log_cap: LogCap | None = None) -> DurableRunStore:
    return get_backend(storage.warehouse_kind).build_run_store(storage, _build_log_cap(log_cap))


def build_async_run_store(
    storage: StorageConfig, log_cap: LogCap | None = None
) -> AsyncDurableRunStore:
    backend = get_backend(storage.warehouse_kind)
    return backend.build_async_run_store(storage, _build_log_cap(log_cap))


def build_import_store(storage: StorageConfig) -> ImportStore:
    return get_backend(storage.warehouse_kind).build_import_store(storage)


def build_async_import_store(storage: StorageConfig) -> AsyncImportStore:
    return get_backend(storage.warehouse_kind).build_async_import_store(storage)


def build_export_store(storage: StorageConfig) -> ExportStore:
    return get_backend(storage.warehouse_kind).build_export_store(storage)


def build_async_export_store(storage: StorageConfig) -> AsyncExportStore:
    return get_backend(storage.warehouse_kind).build_async_export_store(storage)


def build_workflow_run_store(storage: StorageConfig) -> WorkflowRunStore:
    return get_backend(storage.warehouse_kind).build_workflow_run_store(storage)


def build_heartbeat_store(storage: StorageConfig) -> ExecutorHeartbeatStore:
    return get_backend(storage.warehouse_kind).build_heartbeat_store(storage)


def build_log_location(storage: StorageConfig) -> str:
    return get_backend(storage.warehouse_kind).build_log_location(storage)


def find_workflows_url(storage: StorageConfig) -> str | None:
    return get_backend(storage.warehouse_kind).find_workflows_url(storage)


def _get_backend(dependencies: WarehouseDependencies) -> WarehouseBackend:
    return get_backend(dependencies.storage.warehouse_kind)


def _build_log_cap(log_cap: LogCap | None) -> LogCap:
    return log_cap if log_cap is not None else LogCap()
