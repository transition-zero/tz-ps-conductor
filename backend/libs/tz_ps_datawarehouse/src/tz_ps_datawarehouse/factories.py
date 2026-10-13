"""Adapters are imported inside these functions, not at module scope, so a
future driver-backed backend cannot leak into a contract import."""

from __future__ import annotations

from collections.abc import Callable

from tz_ps_datawarehouse.config import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.import_store import AsyncImportStore, ImportStore
from tz_ps_datawarehouse.log_cap import LogCap
from tz_ps_datawarehouse.run_store import AsyncDurableRunStore, DurableRunStore
from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse


def build_warehouse(storage: StorageConfig) -> Warehouse:
    return _WAREHOUSE_BUILDERS[storage.warehouse_kind](storage)


def build_async_warehouse(storage: StorageConfig) -> AsyncWarehouse:
    if storage.warehouse_kind is WarehouseKind.POSTGRESQL:
        return _build_async_postgresql_warehouse(storage)
    return _build_threaded_warehouse(storage)


def _build_threaded_warehouse(storage: StorageConfig) -> AsyncWarehouse:
    from tz_ps_datawarehouse.adapters.outbound.threaded_wrappers import (
        ThreadedNetworkWarehouse,
        ThreadedProjectWarehouse,
    )

    warehouse = build_warehouse(storage)
    return AsyncWarehouse(
        networks=ThreadedNetworkWarehouse(warehouse.networks),
        projects=ThreadedProjectWarehouse(warehouse.projects),
    )


def build_run_store(storage: StorageConfig, log_cap: LogCap | None = None) -> DurableRunStore:
    """A ``POSTGRESQL`` warehouse keeps its runs in its own database; every other kind keeps
    them in SQLite under the storage root."""
    cap = log_cap if log_cap is not None else LogCap()
    if storage.warehouse_kind is WarehouseKind.POSTGRESQL:
        return _build_postgresql_run_store(storage, cap)
    from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore

    return SqliteRunStore(storage.jobs_url, cap)


def build_import_store(storage: StorageConfig) -> ImportStore:
    """A ``POSTGRESQL`` warehouse keeps its imports in its own database, as it keeps its runs."""
    if storage.warehouse_kind is WarehouseKind.POSTGRESQL:
        return _build_postgresql_import_store(storage)
    from tz_ps_datawarehouse.adapters.outbound.sqlite.import_store import SqliteImportStore

    return SqliteImportStore(storage.jobs_url)


def build_async_import_store(storage: StorageConfig) -> AsyncImportStore:
    if storage.warehouse_kind is WarehouseKind.POSTGRESQL:
        return _build_async_postgresql_import_store(storage)
    from tz_ps_datawarehouse.adapters.outbound.threaded_wrappers import ThreadedImportStore

    return ThreadedImportStore(build_import_store(storage))


def build_async_run_store(
    storage: StorageConfig, log_cap: LogCap | None = None
) -> AsyncDurableRunStore:
    if storage.warehouse_kind is WarehouseKind.POSTGRESQL:
        cap = log_cap if log_cap is not None else LogCap()
        return _build_async_postgresql_run_store(storage, cap)
    from tz_ps_datawarehouse.adapters.outbound.threaded_wrappers import ThreadedDurableRunStore

    return ThreadedDurableRunStore(build_run_store(storage, log_cap))


def _build_postgresql_run_store(storage: StorageConfig, log_cap: LogCap) -> DurableRunStore:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.run_store import (
        build_postgresql_run_store,
    )

    return build_postgresql_run_store(_get_warehouse_url(storage), log_cap)


def _build_async_postgresql_run_store(
    storage: StorageConfig, log_cap: LogCap
) -> AsyncDurableRunStore:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.run_store import (
        build_async_postgresql_run_store,
    )

    return build_async_postgresql_run_store(_get_warehouse_url(storage), log_cap)


def _build_postgresql_import_store(storage: StorageConfig) -> ImportStore:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import (
        build_postgresql_import_store,
    )

    return build_postgresql_import_store(_get_warehouse_url(storage))


def _build_async_postgresql_import_store(storage: StorageConfig) -> AsyncImportStore:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import (
        build_async_postgresql_import_store,
    )

    return build_async_postgresql_import_store(_get_warehouse_url(storage))


def _build_git_warehouse(storage: StorageConfig) -> Warehouse:
    from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
        git_json_network_warehouse,
        git_json_project_warehouse,
    )

    root = storage.resolved_root_path
    networks = git_json_network_warehouse.GitJsonNetworkWarehouse(
        root, storage.max_inline_series_length, storage.duckdb_limits
    )
    projects = git_json_project_warehouse.GitJsonProjectWarehouse(root, networks)
    return Warehouse(networks=networks, projects=projects)


def _build_non_versioned_warehouse(storage: StorageConfig) -> Warehouse:
    from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (
        JsonNetworkWarehouse,
    )
    from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (
        JsonProjectWarehouse,
    )

    root = storage.resolved_root_path
    networks = JsonNetworkWarehouse(root, storage.max_inline_series_length, storage.duckdb_limits)
    return Warehouse(networks=networks, projects=JsonProjectWarehouse(root, networks))


def _build_postgresql_warehouse(storage: StorageConfig) -> Warehouse:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.warehouse import (
        build_postgresql_warehouse,
    )

    return build_postgresql_warehouse(
        _get_warehouse_url(storage), storage.duckdb_limits, storage.keyframe_interval
    )


def _build_async_postgresql_warehouse(storage: StorageConfig) -> AsyncWarehouse:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.warehouse import (
        build_async_postgresql_warehouse,
    )

    return build_async_postgresql_warehouse(
        _get_warehouse_url(storage), storage.duckdb_limits, storage.keyframe_interval
    )


def _get_warehouse_url(storage: StorageConfig) -> str:
    assert storage.warehouse_url is not None
    return storage.warehouse_url


_WAREHOUSE_BUILDERS: dict[WarehouseKind, Callable[[StorageConfig], Warehouse]] = {
    WarehouseKind.GIT: _build_git_warehouse,
    WarehouseKind.NON_VERSIONED: _build_non_versioned_warehouse,
    WarehouseKind.POSTGRESQL: _build_postgresql_warehouse,
}
