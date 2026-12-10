from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import Mapping
from functools import partial
from types import MappingProxyType
from typing import TYPE_CHECKING

from tz_ps_datawarehouse.adapters.outbound.git_document_store.settings import (
    GitSettings,
    NonVersionedSettings,
)
from tz_ps_datawarehouse.config import WarehouseKind
from tz_ps_datawarehouse.persistence import Persistence
from tz_ps_datawarehouse.warehouse import AsyncWarehouse, Warehouse

if TYPE_CHECKING:
    from tz_ps_ports import ScheduledJobs

    from tz_ps_datawarehouse.config import StorageConfig
    from tz_ps_datawarehouse.export_store import AsyncExportStore, ExportStore
    from tz_ps_datawarehouse.heartbeat_store import ExecutorHeartbeatStore
    from tz_ps_datawarehouse.import_store import AsyncImportStore, ImportStore
    from tz_ps_datawarehouse.log_cap import LogCap
    from tz_ps_datawarehouse.run_store import AsyncDurableRunStore, DurableRunStore
    from tz_ps_datawarehouse.warehouse_dependencies import WarehouseDependencies
    from tz_ps_datawarehouse.warehouse_settings import WarehouseSettings
    from tz_ps_datawarehouse.workflow_run_store import WorkflowRunStore


class _FileWarehouseBackend(ABC):
    """A kind that keeps its records in files under the storage root, and its runs, imports,
    workflow runs and heartbeats in SQLite beside them."""

    kind: str

    @abstractmethod
    def build_warehouse(self, dependencies: WarehouseDependencies) -> Warehouse: ...

    def build_log_location(self, storage: StorageConfig) -> str:
        return str(storage.resolved_root_path)

    def find_workflows_url(self, storage: StorageConfig) -> str | None:
        return None

    def build_async_warehouse(self, dependencies: WarehouseDependencies) -> AsyncWarehouse:
        from tz_ps_datawarehouse.adapters.outbound.threaded_wrappers import (
            ThreadedNetworkWarehouse,
            ThreadedProjectWarehouse,
            ThreadedViewWarehouse,
            ThreadedWorkflowWarehouse,
        )

        warehouse = self.build_warehouse(dependencies)

        async def stop() -> None:
            warehouse.stop()

        return AsyncWarehouse(
            networks=ThreadedNetworkWarehouse(warehouse.networks),
            projects=ThreadedProjectWarehouse(warehouse.projects),
            workflows=ThreadedWorkflowWarehouse(warehouse.workflows),
            views=ThreadedViewWarehouse(warehouse.views),
            stop=stop,
        )

    def build_persistence(self, dependencies: WarehouseDependencies) -> Persistence:
        storage, log_cap = dependencies.storage, dependencies.log_cap
        warehouse = self.build_warehouse(dependencies)
        return Persistence(
            warehouse=warehouse,
            run_store=self.build_run_store(storage, log_cap),
            import_store=self.build_import_store(storage),
            export_store=self.build_export_store(storage),
            workflow_run_store=self.build_workflow_run_store(storage),
            heartbeat_store=self.build_heartbeat_store(storage),
            stop=warehouse.stop,
            scheduled_jobs=self.build_scheduled_jobs(warehouse),
        )

    def build_scheduled_jobs(self, warehouse: Warehouse) -> ScheduledJobs | None:
        return None

    def build_run_store(self, storage: StorageConfig, log_cap: LogCap) -> DurableRunStore:
        from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore

        return SqliteRunStore(storage.jobs_url, log_cap)

    def build_async_run_store(
        self, storage: StorageConfig, log_cap: LogCap
    ) -> AsyncDurableRunStore:
        from tz_ps_datawarehouse.adapters.outbound.threaded_wrappers import (
            ThreadedDurableRunStore,
        )

        return ThreadedDurableRunStore(self.build_run_store(storage, log_cap))

    def build_import_store(self, storage: StorageConfig) -> ImportStore:
        from tz_ps_datawarehouse.adapters.outbound.sqlite.import_store import SqliteImportStore

        return SqliteImportStore(storage.jobs_url)

    def build_async_import_store(self, storage: StorageConfig) -> AsyncImportStore:
        from tz_ps_datawarehouse.adapters.outbound.threaded_wrappers import ThreadedImportStore

        return ThreadedImportStore(self.build_import_store(storage))

    def build_export_store(self, storage: StorageConfig) -> ExportStore:
        from tz_ps_datawarehouse.adapters.outbound.sqlite.export_store import SqliteExportStore

        return SqliteExportStore(storage.jobs_url)

    def build_async_export_store(self, storage: StorageConfig) -> AsyncExportStore:
        from tz_ps_datawarehouse.adapters.outbound.threaded_wrappers import ThreadedExportStore

        return ThreadedExportStore(self.build_export_store(storage))

    def build_workflow_run_store(self, storage: StorageConfig) -> WorkflowRunStore:
        from tz_ps_datawarehouse.adapters.outbound.sqlite.workflow_run_store import (
            SqliteWorkflowRunStore,
        )

        return SqliteWorkflowRunStore(storage.jobs_url)

    def build_heartbeat_store(self, storage: StorageConfig) -> ExecutorHeartbeatStore:
        from tz_ps_datawarehouse.adapters.outbound.sqlite.heartbeat_store import (
            SqliteExecutorHeartbeatStore,
        )

        return SqliteExecutorHeartbeatStore(storage.jobs_url)


class GitBackend(_FileWarehouseBackend):
    kind: str = WarehouseKind.GIT
    settings_type: type[WarehouseSettings] = GitSettings
    retired_keys: Mapping[str, str] = MappingProxyType({"git_path": "git_path"})

    def build_warehouse(self, dependencies: WarehouseDependencies) -> Warehouse:
        from tz_ps_datawarehouse.adapters.outbound._unassigned_project import (
            create_the_unassigned_project_if_it_holds_networks,
            discard_an_empty_unassigned_project,
        )
        from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
            _git,
            _network_index,
            _project_gate,
            git_json_network_warehouse,
            git_json_project_warehouse,
            git_json_workflow_warehouse,
            json_view_warehouse,
        )

        storage = dependencies.storage
        settings = storage.get_warehouse_settings(GitSettings)
        _git.configure_git(settings.git_path)
        root = storage.resolved_root_path
        networks = git_json_network_warehouse.GitJsonNetworkWarehouse(
            root,
            storage.max_inline_series_length,
            storage.duckdb_limits,
            index_path=storage.state_path / _network_index.INDEX_FILE_NAME,
            parsed_document_bytes=settings.parsed_document_bytes,
            hash_process_count=settings.hash_process_count,
            long_lived_reader=settings.long_lived_reader,
            in_process_writes=settings.in_process_writes,
        )
        workflows = git_json_workflow_warehouse.GitJsonWorkflowWarehouse(
            root,
            partial(_project_gate.has_git_project_record, root),
            networks.rename_every_pending_project,
        )
        projects = git_json_project_warehouse.GitJsonProjectWarehouse(root, networks, workflows)
        warehouse = Warehouse(
            networks=networks,
            projects=projects,
            workflows=workflows,
            views=json_view_warehouse.JsonViewWarehouse(root, networks),
            stop=networks.stop,
            write_missing_version_aggregates=networks.write_missing_commit_aggregates,
        )
        networks.write_missing_series_aggregates()
        create_the_unassigned_project_if_it_holds_networks(warehouse)
        discard_an_empty_unassigned_project(warehouse.projects)
        return warehouse

    def build_scheduled_jobs(self, warehouse: Warehouse) -> ScheduledJobs | None:
        from tz_ps_datawarehouse.adapters.outbound.git_document_store import (
            git_json_network_warehouse,
            scheduled_jobs,
        )

        networks = warehouse.networks
        assert isinstance(networks, git_json_network_warehouse.GitJsonNetworkWarehouse)
        return scheduled_jobs.GitScheduledJobs(networks)


class NonVersionedBackend(_FileWarehouseBackend):
    kind: str = WarehouseKind.NON_VERSIONED
    settings_type: type[WarehouseSettings] = NonVersionedSettings
    retired_keys: Mapping[str, str] = MappingProxyType({})

    def build_warehouse(self, dependencies: WarehouseDependencies) -> Warehouse:
        from tz_ps_datawarehouse.adapters.outbound._unassigned_project import (
            create_the_unassigned_project_if_it_holds_networks,
            discard_an_empty_unassigned_project,
        )
        from tz_ps_datawarehouse.adapters.outbound.git_document_store import _project_gate
        from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_network_warehouse import (  # noqa: E501
            JsonNetworkWarehouse,
        )
        from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_project_warehouse import (  # noqa: E501
            JsonProjectWarehouse,
        )
        from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_view_warehouse import (  # noqa: E501
            JsonViewWarehouse,
        )
        from tz_ps_datawarehouse.adapters.outbound.git_document_store.json_workflow_warehouse import (  # noqa: E501
            JsonWorkflowWarehouse,
        )

        storage = dependencies.storage
        root = storage.resolved_root_path
        networks = JsonNetworkWarehouse(
            root, storage.max_inline_series_length, storage.duckdb_limits
        )
        workflows = JsonWorkflowWarehouse(
            root,
            partial(_project_gate.has_json_project, root),
            networks.rename_every_pending_project,
        )
        warehouse = Warehouse(
            networks=networks,
            projects=JsonProjectWarehouse(root, networks, workflows),
            workflows=workflows,
            views=JsonViewWarehouse(root, networks),
        )
        networks.write_missing_series_aggregates()
        create_the_unassigned_project_if_it_holds_networks(warehouse)
        discard_an_empty_unassigned_project(warehouse.projects)
        return warehouse
