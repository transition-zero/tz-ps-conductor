"""Adapters are imported inside these functions, not at module scope, so a
future driver-backed backend cannot leak into a contract import."""

from __future__ import annotations

from datetime import timedelta
from typing import TYPE_CHECKING

from tz_ps_ports import ObjectStore

from tz_ps_datawarehouse.config import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.run_store import AsyncDurableRunStore, DurableRunStore
from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse

if TYPE_CHECKING:
    from tz_ps_datawarehouse.adapters.outbound._postgresql_settings import PostgresqlSettings


def build_warehouse(
    storage: StorageConfig, *, object_store: ObjectStore | None = None
) -> Warehouse:
    """A ``POSTGRESQL`` warehouse keeps its archive in ``object_store``, so it needs one;
    every other kind takes none."""
    if storage.warehouse_kind is WarehouseKind.GIT:
        return _build_git_warehouse(storage)
    if storage.warehouse_kind is WarehouseKind.POSTGRESQL:
        return _build_postgresql_warehouse(storage, _get_archive_store(object_store))
    return _build_non_versioned_warehouse(storage)


def build_async_warehouse(
    storage: StorageConfig, *, object_store: ObjectStore | None = None
) -> AsyncWarehouse:
    if storage.warehouse_kind is WarehouseKind.POSTGRESQL:
        return _build_async_postgresql_warehouse(storage, _get_archive_store(object_store))
    return _build_threaded_warehouse(storage)


def _get_archive_store(object_store: ObjectStore | None) -> ObjectStore:
    if object_store is None:
        raise TypeError("a POSTGRESQL warehouse needs an object store, for its archive")
    return object_store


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


def build_run_store(storage: StorageConfig) -> DurableRunStore:
    from tz_ps_datawarehouse.adapters.outbound.sqlite_run_store import SqliteRunStore

    return SqliteRunStore(storage.jobs_url)


def build_async_run_store(storage: StorageConfig) -> AsyncDurableRunStore:
    from tz_ps_datawarehouse.adapters.outbound.threaded_wrappers import ThreadedDurableRunStore

    return ThreadedDurableRunStore(build_run_store(storage))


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


def _build_postgresql_warehouse(storage: StorageConfig, object_store: ObjectStore) -> Warehouse:
    from tz_ps_datawarehouse.adapters.outbound.postgresql_warehouse import (
        build_postgresql_warehouse,
    )

    return build_postgresql_warehouse(_build_postgresql_settings(storage, object_store))


def _build_async_postgresql_warehouse(
    storage: StorageConfig, object_store: ObjectStore
) -> AsyncWarehouse:
    from tz_ps_datawarehouse.adapters.outbound.postgresql_warehouse import (
        build_async_postgresql_warehouse,
    )

    return build_async_postgresql_warehouse(_build_postgresql_settings(storage, object_store))


def _build_postgresql_settings(
    storage: StorageConfig, object_store: ObjectStore
) -> PostgresqlSettings:
    from tz_ps_datawarehouse.adapters.outbound._postgresql_settings import PostgresqlSettings

    assert storage.warehouse_url is not None
    return PostgresqlSettings(
        url=storage.warehouse_url,
        limits=storage.duckdb_limits,
        keyframe_interval=storage.keyframe_interval,
        archive_after=timedelta(days=storage.archive_after_days),
        object_store=object_store,
    )
