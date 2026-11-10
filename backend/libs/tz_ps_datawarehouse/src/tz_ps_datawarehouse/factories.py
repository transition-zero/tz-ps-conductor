"""Adapters are imported inside these functions, not at module scope, so a
future driver-backed backend cannot leak into a contract import."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import TYPE_CHECKING

from tz_ps_datawarehouse.config import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.heartbeat_store import ExecutorHeartbeatStore
from tz_ps_datawarehouse.import_store import AsyncImportStore, ImportStore
from tz_ps_datawarehouse.log_cap import LogCap
from tz_ps_datawarehouse.persistence import Persistence
from tz_ps_datawarehouse.run_store import AsyncDurableRunStore, DurableRunStore
from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse
from tz_ps_datawarehouse.workflow_run_store import WorkflowRunStore

if TYPE_CHECKING:
    from tz_ps_ports import ScheduledJobs

    from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import LoopBoundEngine
    from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter


def build_persistence(storage: StorageConfig, log_cap: LogCap | None = None) -> Persistence:
    """The stores of a ``POSTGRESQL`` warehouse share one engine, so one pool."""
    cap = log_cap if log_cap is not None else LogCap()
    if storage.warehouse_kind is WarehouseKind.POSTGRESQL:
        return _build_postgresql_persistence(storage, cap)
    warehouse = build_warehouse(storage)
    return Persistence(
        warehouse=warehouse,
        run_store=build_run_store(storage, cap),
        import_store=build_import_store(storage),
        workflow_run_store=build_workflow_run_store(storage),
        heartbeat_store=build_heartbeat_store(storage),
        stop=warehouse.stop,
        scheduled_jobs=_build_scheduled_jobs(storage, warehouse),
    )


def _build_scheduled_jobs(storage: StorageConfig, warehouse: Warehouse) -> ScheduledJobs | None:
    if storage.warehouse_kind is not WarehouseKind.GIT:
        return None
    from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
        git_json_network_warehouse,
        scheduled_jobs,
    )

    networks = warehouse.networks
    assert isinstance(networks, git_json_network_warehouse.GitJsonNetworkWarehouse)
    return scheduled_jobs.GitScheduledJobs(networks)


def _build_postgresql_persistence(storage: StorageConfig, log_cap: LogCap) -> Persistence:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.heartbeat_store import (
        build_postgresql_heartbeat_store,
    )
    from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import (
        build_postgresql_import_store,
    )
    from tz_ps_datawarehouse.adapters.outbound.postgresql.run_store import (
        build_postgresql_run_store,
    )
    from tz_ps_datawarehouse.adapters.outbound.postgresql.warehouse import (
        build_postgresql_warehouse,
    )
    from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_run_store import (
        build_postgresql_workflow_run_store,
    )

    started = _start_postgresql_engine(storage)
    try:
        return Persistence(
            warehouse=build_postgresql_warehouse(
                started, storage.duckdb_limits, storage.keyframe_interval
            ),
            run_store=build_postgresql_run_store(started, log_cap),
            import_store=build_postgresql_import_store(started),
            workflow_run_store=build_postgresql_workflow_run_store(started),
            heartbeat_store=build_postgresql_heartbeat_store(started),
            stop=started.stop,
        )
    except BaseException:
        started.stop()
        raise


def _start_postgresql_engine(storage: StorageConfig) -> LoopBoundEngine:
    from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import start_migrated_engine

    return start_migrated_engine(_get_warehouse_url(storage), storage.postgresql_limits)


def build_warehouse(storage: StorageConfig) -> Warehouse:
    return _WAREHOUSE_BUILDERS[storage.warehouse_kind](storage)


def build_solved_network_writer(storage: StorageConfig) -> SolvedNetworkWriter:
    from tz_ps_datawarehouse.solved_network import SolvedNetworkWriter

    return SolvedNetworkWriter(storage.duckdb_limits)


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


def build_workflow_run_store(storage: StorageConfig) -> WorkflowRunStore:
    if storage.warehouse_kind is WarehouseKind.POSTGRESQL:
        return _build_postgresql_workflow_run_store(storage)
    from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
        SqliteWorkflowRunStore,
    )

    return SqliteWorkflowRunStore(storage.jobs_url)


def build_heartbeat_store(storage: StorageConfig) -> ExecutorHeartbeatStore:
    if storage.warehouse_kind is WarehouseKind.POSTGRESQL:
        return _build_postgresql_heartbeat_store(storage)
    from tz_ps_datawarehouse.adapters.outbound.sqlite.heartbeat_store import (
        SqliteExecutorHeartbeatStore,
    )

    return SqliteExecutorHeartbeatStore(storage.jobs_url)


def _build_postgresql_workflow_run_store(storage: StorageConfig) -> WorkflowRunStore:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_run_store import (
        build_postgresql_workflow_run_store,
    )

    return build_postgresql_workflow_run_store(_start_postgresql_engine(storage))


def _build_postgresql_heartbeat_store(storage: StorageConfig) -> ExecutorHeartbeatStore:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.heartbeat_store import (
        build_postgresql_heartbeat_store,
    )

    return build_postgresql_heartbeat_store(_start_postgresql_engine(storage))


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

    return build_postgresql_run_store(_start_postgresql_engine(storage), log_cap)


def _build_async_postgresql_run_store(
    storage: StorageConfig, log_cap: LogCap
) -> AsyncDurableRunStore:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.run_store import (
        build_async_postgresql_run_store,
    )

    return build_async_postgresql_run_store(
        _get_warehouse_url(storage), storage.postgresql_limits, log_cap
    )


def _build_postgresql_import_store(storage: StorageConfig) -> ImportStore:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import (
        build_postgresql_import_store,
    )

    return build_postgresql_import_store(_start_postgresql_engine(storage))


def _build_async_postgresql_import_store(storage: StorageConfig) -> AsyncImportStore:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import (
        build_async_postgresql_import_store,
    )

    return build_async_postgresql_import_store(
        _get_warehouse_url(storage), storage.postgresql_limits
    )


def _build_git_warehouse(storage: StorageConfig) -> Warehouse:
    from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
        _git,
        _network_index,
        git_json_network_warehouse,
        git_json_project_warehouse,
    )

    _git.configure_git(storage.git_path)
    root = storage.resolved_root_path
    networks = git_json_network_warehouse.GitJsonNetworkWarehouse(
        root,
        storage.max_inline_series_length,
        storage.duckdb_limits,
        index_path=storage.state_path / _network_index.INDEX_FILE_NAME,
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

    started = _start_postgresql_engine(storage)
    warehouse = build_postgresql_warehouse(
        started, storage.duckdb_limits, storage.keyframe_interval
    )
    return replace(warehouse, stop=started.stop)


def _build_async_postgresql_warehouse(storage: StorageConfig) -> AsyncWarehouse:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.warehouse import (
        build_async_postgresql_warehouse,
    )

    return build_async_postgresql_warehouse(
        _get_warehouse_url(storage),
        storage.duckdb_limits,
        storage.keyframe_interval,
        storage.postgresql_limits,
    )


def _get_warehouse_url(storage: StorageConfig) -> str:
    assert storage.warehouse_url is not None
    return storage.warehouse_url


_WAREHOUSE_BUILDERS: dict[WarehouseKind, Callable[[StorageConfig], Warehouse]] = {
    WarehouseKind.GIT: _build_git_warehouse,
    WarehouseKind.NON_VERSIONED: _build_non_versioned_warehouse,
    WarehouseKind.POSTGRESQL: _build_postgresql_warehouse,
}
