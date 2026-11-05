"""Every part of a PostgreSQL warehouse keeps its rows in the warehouse's own database, and
those built by ``build_persistence`` share one engine, so one pool."""

from __future__ import annotations

from dataclasses import replace
from typing import TYPE_CHECKING
from urllib.parse import urlsplit

from tz_ps_datawarehouse.config import POSTGRESQL_SCHEME, WarehouseKind

if TYPE_CHECKING:
    from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import LoopBoundEngine
    from tz_ps_datawarehouse.config import StorageConfig
    from tz_ps_datawarehouse.heartbeat_store import ExecutorHeartbeatStore
    from tz_ps_datawarehouse.import_store import AsyncImportStore, ImportStore
    from tz_ps_datawarehouse.log_cap import LogCap
    from tz_ps_datawarehouse.persistence import Persistence
    from tz_ps_datawarehouse.run_store import AsyncDurableRunStore, DurableRunStore
    from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse
    from tz_ps_datawarehouse.workflow_run_store import WorkflowRunStore


class PostgresqlBackend:
    kind: str = WarehouseKind.POSTGRESQL
    storage_keys = frozenset(
        {"warehouse_url", "keyframe_interval", "postgresql_limits", "deleted_networks_cron"}
    )

    def validate_storage(self, storage: StorageConfig) -> None:
        if storage.warehouse_url is None:
            raise ValueError("a POSTGRESQL warehouse needs a warehouse_url")
        _validate_postgresql_url(storage.warehouse_url)

    def build_warehouse(self, storage: StorageConfig) -> Warehouse:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.warehouse import (
            build_postgresql_warehouse,
        )

        started = _start_engine(storage)
        warehouse = build_postgresql_warehouse(
            started, storage.duckdb_limits, storage.keyframe_interval
        )
        return replace(warehouse, stop=started.stop)

    def build_async_warehouse(self, storage: StorageConfig) -> AsyncWarehouse:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.warehouse import (
            build_async_postgresql_warehouse,
        )

        return build_async_postgresql_warehouse(
            _get_url(storage),
            storage.duckdb_limits,
            storage.keyframe_interval,
            storage.postgresql_limits,
        )

    def build_persistence(self, storage: StorageConfig, log_cap: LogCap) -> Persistence:
        started = _start_engine(storage)
        try:
            return _build_persistence_on(started, storage, log_cap)
        except BaseException:
            started.stop()
            raise

    def build_run_store(self, storage: StorageConfig, log_cap: LogCap) -> DurableRunStore:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.run_store import (
            build_postgresql_run_store,
        )

        return build_postgresql_run_store(_start_engine(storage), log_cap)

    def build_async_run_store(
        self, storage: StorageConfig, log_cap: LogCap
    ) -> AsyncDurableRunStore:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.run_store import (
            build_async_postgresql_run_store,
        )

        return build_async_postgresql_run_store(
            _get_url(storage), storage.postgresql_limits, log_cap
        )

    def build_import_store(self, storage: StorageConfig) -> ImportStore:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import (
            build_postgresql_import_store,
        )

        return build_postgresql_import_store(_start_engine(storage))

    def build_async_import_store(self, storage: StorageConfig) -> AsyncImportStore:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import (
            build_async_postgresql_import_store,
        )

        return build_async_postgresql_import_store(_get_url(storage), storage.postgresql_limits)

    def build_workflow_run_store(self, storage: StorageConfig) -> WorkflowRunStore:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_run_store import (
            build_postgresql_workflow_run_store,
        )

        return build_postgresql_workflow_run_store(_start_engine(storage))

    def build_heartbeat_store(self, storage: StorageConfig) -> ExecutorHeartbeatStore:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.heartbeat_store import (
            build_postgresql_heartbeat_store,
        )

        return build_postgresql_heartbeat_store(_start_engine(storage))


def _build_persistence_on(
    started: LoopBoundEngine, storage: StorageConfig, log_cap: LogCap
) -> Persistence:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.heartbeat_store import (
        build_postgresql_heartbeat_store,
    )
    from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import (
        build_postgresql_import_store,
    )
    from tz_ps_datawarehouse.adapters.outbound.postgresql.run_store import (
        build_postgresql_run_store,
    )
    from tz_ps_datawarehouse.adapters.outbound.postgresql.scheduled_jobs import (
        PostgresqlScheduledJobs,
    )
    from tz_ps_datawarehouse.adapters.outbound.postgresql.warehouse import (
        build_postgresql_warehouse,
    )
    from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_run_store import (
        build_postgresql_workflow_run_store,
    )
    from tz_ps_datawarehouse.persistence import Persistence

    return Persistence(
        warehouse=build_postgresql_warehouse(
            started, storage.duckdb_limits, storage.keyframe_interval
        ),
        run_store=build_postgresql_run_store(started, log_cap),
        import_store=build_postgresql_import_store(started),
        workflow_run_store=build_postgresql_workflow_run_store(started),
        heartbeat_store=build_postgresql_heartbeat_store(started),
        stop=started.stop,
        scheduled_jobs=PostgresqlScheduledJobs(started, storage.deleted_networks_cron),
    )


def _start_engine(storage: StorageConfig) -> LoopBoundEngine:
    from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import start_migrated_engine

    return start_migrated_engine(_get_url(storage), storage.postgresql_limits)


def _get_url(storage: StorageConfig) -> str:
    assert storage.warehouse_url is not None
    return storage.warehouse_url


def _validate_postgresql_url(url: str) -> None:
    parts = urlsplit(url)
    if parts.scheme != POSTGRESQL_SCHEME:
        raise ValueError(f"warehouse_url must start {POSTGRESQL_SCHEME}://, not {parts.scheme}://")
    if parts.password:
        raise ValueError("warehouse_url must carry no password; set PGPASSWORD instead")
    if not parts.path.lstrip("/"):
        raise ValueError(
            f"warehouse_url must name its database, as {POSTGRESQL_SCHEME}://host/name"
        )
