"""Building a storage backend from config, so no caller above this package names
an adapter. The adapters are imported inside the functions, not at module scope:
the SQLite and git backends sit behind optional extras, and importing a contract
must not pull their drivers in."""

from __future__ import annotations

from tz_ps_datawarehouse.config import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.run_store import DurableRunStore
from tz_ps_datawarehouse.warehouse import Warehouse


def build_warehouse(storage: StorageConfig) -> Warehouse:
    if storage.warehouse_kind is WarehouseKind.GIT:
        return _git_warehouse(storage)
    return _non_versioned_warehouse(storage)


def build_run_store(storage: StorageConfig) -> DurableRunStore:
    from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore

    return SqliteRunStore(storage.jobs_url())


def _git_warehouse(storage: StorageConfig) -> Warehouse:
    from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
        GitJSONNetworkWarehouse,
    )
    from tz_ps_datawarehouse.adapters.outbound.git_json_project_warehouse import (
        GitJSONProjectWarehouse,
    )

    root = storage.resolved_root_path()
    networks = GitJSONNetworkWarehouse(
        root, storage.max_inline_series_length, storage.duckdb_limits()
    )
    return Warehouse(networks=networks, projects=GitJSONProjectWarehouse(root, networks))


def _non_versioned_warehouse(storage: StorageConfig) -> Warehouse:
    from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import (
        JsonNetworkWarehouse,
    )
    from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import (
        JsonProjectWarehouse,
    )

    root = storage.resolved_root_path()
    networks = JsonNetworkWarehouse(root, storage.max_inline_series_length, storage.duckdb_limits())
    return Warehouse(networks=networks, projects=JsonProjectWarehouse(root, networks))
