"""Adapters are imported inside these functions, not at module scope, so a
future driver-backed backend cannot leak into a contract import."""

from __future__ import annotations

from tz_ps_datawarehouse.config import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.import_store import ImportStore
from tz_ps_datawarehouse.log_cap import LogCap
from tz_ps_datawarehouse.run_store import DurableRunStore
from tz_ps_datawarehouse.warehouse import Warehouse


def build_warehouse(storage: StorageConfig) -> Warehouse:
    if storage.warehouse_kind is WarehouseKind.GIT:
        return _build_git_warehouse(storage)
    return _build_non_versioned_warehouse(storage)


def build_run_store(storage: StorageConfig, log_cap: LogCap | None = None) -> DurableRunStore:
    from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore

    return SqliteRunStore(storage.jobs_url, log_cap if log_cap is not None else LogCap())


def build_import_store(storage: StorageConfig) -> ImportStore:
    from tz_ps_datawarehouse.adapters.outbound.sqlite_import_store import SqliteImportStore

    return SqliteImportStore(storage.jobs_url)


def _build_git_warehouse(storage: StorageConfig) -> Warehouse:
    from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
        GitJsonNetworkWarehouse,
    )
    from tz_ps_datawarehouse.adapters.outbound.git_json_project_warehouse import (
        GitJsonProjectWarehouse,
    )

    root = storage.resolved_root_path
    networks = GitJsonNetworkWarehouse(
        root, storage.max_inline_series_length, storage.duckdb_limits
    )
    return Warehouse(networks=networks, projects=GitJsonProjectWarehouse(root, networks))


def _build_non_versioned_warehouse(storage: StorageConfig) -> Warehouse:
    from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import (
        JsonNetworkWarehouse,
    )
    from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import (
        JsonProjectWarehouse,
    )

    root = storage.resolved_root_path
    networks = JsonNetworkWarehouse(root, storage.max_inline_series_length, storage.duckdb_limits)
    return Warehouse(networks=networks, projects=JsonProjectWarehouse(root, networks))
