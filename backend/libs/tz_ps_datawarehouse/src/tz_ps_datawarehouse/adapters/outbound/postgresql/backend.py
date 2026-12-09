"""Every part of a PostgreSQL warehouse keeps its rows in the warehouse's own database, and
those built by ``build_persistence`` share one engine, so one pool."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import replace
from types import MappingProxyType
from typing import TYPE_CHECKING

from tz_ps_datawarehouse.adapters.outbound.postgresql.settings import PostgresqlSettings
from tz_ps_datawarehouse.config import WarehouseKind

if TYPE_CHECKING:
    from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import LoopBoundEngine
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


class PostgresqlBackend:
    kind: str = WarehouseKind.POSTGRESQL
    settings_type: type[WarehouseSettings] = PostgresqlSettings
    retired_keys: Mapping[str, str] = MappingProxyType(
        {
            "warehouse_url": "url",
            "keyframe_interval": "keyframe_interval",
            "postgresql_limits": "limits",
        }
    )

    def build_log_location(self, storage: StorageConfig) -> str:
        return _get_settings(storage).location

    def find_workflows_url(self, storage: StorageConfig) -> str | None:
        return _get_settings(storage).libpq_url

    def build_warehouse(self, dependencies: WarehouseDependencies) -> Warehouse:
        started = _start_engine(dependencies.storage)
        return replace(_build_warehouse_on(started, dependencies), stop=started.stop)

    def build_async_warehouse(self, dependencies: WarehouseDependencies) -> AsyncWarehouse:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.warehouse import (
            build_async_postgresql_warehouse,
        )

        storage = dependencies.storage
        settings = _get_settings(storage)
        return build_async_postgresql_warehouse(
            settings.url,
            storage.duckdb_limits,
            settings.keyframe_interval,
            settings.limits,
            object_store=dependencies.object_store,
        )

    def build_persistence(self, dependencies: WarehouseDependencies) -> Persistence:
        started = _start_engine(dependencies.storage)
        try:
            return _build_persistence_on(started, dependencies)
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

        settings = _get_settings(storage)
        return build_async_postgresql_run_store(settings.url, settings.limits, log_cap)

    def build_import_store(self, storage: StorageConfig) -> ImportStore:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import (
            build_postgresql_import_store,
        )

        return build_postgresql_import_store(_start_engine(storage))

    def build_async_import_store(self, storage: StorageConfig) -> AsyncImportStore:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.import_store import (
            build_async_postgresql_import_store,
        )

        settings = _get_settings(storage)
        return build_async_postgresql_import_store(settings.url, settings.limits)

    def build_export_store(self, storage: StorageConfig) -> ExportStore:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.export_store import (
            build_postgresql_export_store,
        )

        return build_postgresql_export_store(_start_engine(storage))

    def build_async_export_store(self, storage: StorageConfig) -> AsyncExportStore:
        from tz_ps_datawarehouse.adapters.outbound.postgresql.export_store import (
            build_async_postgresql_export_store,
        )

        settings = _get_settings(storage)
        return build_async_postgresql_export_store(settings.url, settings.limits)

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
    started: LoopBoundEngine, dependencies: WarehouseDependencies
) -> Persistence:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.export_store import (
        build_postgresql_export_store,
    )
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
    from tz_ps_datawarehouse.adapters.outbound.postgresql.workflow_run_store import (
        build_postgresql_workflow_run_store,
    )
    from tz_ps_datawarehouse.persistence import Persistence

    storage = dependencies.storage
    settings = _get_settings(storage)
    return Persistence(
        warehouse=_build_warehouse_on(started, dependencies),
        run_store=build_postgresql_run_store(started, dependencies.log_cap),
        import_store=build_postgresql_import_store(started),
        export_store=build_postgresql_export_store(started),
        workflow_run_store=build_postgresql_workflow_run_store(started),
        heartbeat_store=build_postgresql_heartbeat_store(started),
        stop=started.stop,
        scheduled_jobs=PostgresqlScheduledJobs(started, settings.deleted_networks_cron),
    )


def _build_warehouse_on(started: LoopBoundEngine, dependencies: WarehouseDependencies) -> Warehouse:
    from tz_ps_datawarehouse.adapters.outbound.postgresql.warehouse import (
        build_postgresql_warehouse,
    )

    storage = dependencies.storage
    keyframe_interval = _get_settings(storage).keyframe_interval
    return build_postgresql_warehouse(
        started,
        storage.duckdb_limits,
        keyframe_interval,
        object_store=dependencies.object_store,
    )


def _start_engine(storage: StorageConfig) -> LoopBoundEngine:
    from tz_ps_datawarehouse.adapters.outbound.postgresql._engine import start_migrated_engine

    settings = _get_settings(storage)
    return start_migrated_engine(settings.url, settings.limits)


def _get_settings(storage: StorageConfig) -> PostgresqlSettings:
    return storage.get_warehouse_settings(PostgresqlSettings)
