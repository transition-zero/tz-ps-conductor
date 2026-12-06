"""Persistence for networks, projects, jobs and results.

The value types that are stored (NetworkModel, ProjectModel, Job, VersionInfo,
NetworkDiff, ...) live in tz_ps_models, not here.
"""

from __future__ import annotations

import logging

from tz_ps_datawarehouse.backends import WAREHOUSE_ENTRY_POINT_GROUP, WarehouseBackend
from tz_ps_datawarehouse.config import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    AggregateOutOfMemoryError,
    ComponentsChangeRefusedError,
    CorruptRecordError,
    CurrentVersionCannotBeDeletedError,
    DuplicateWarehouseKindError,
    EmptyIdempotencyKeyError,
    ExportNotFoundError,
    IdempotencyConflictError,
    IdempotencyKeyTooLongError,
    ImportNotFoundError,
    LastVersionError,
    MisindexedMeasureError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    NetworkRenameNotSupportedError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectHasWorkflowsError,
    ProjectNotFoundError,
    RefusedSeries,
    RunNotFoundError,
    RunValuesNotKeptError,
    SeriesChangeRefusedError,
    StorageTimeoutError,
    StorageUnwritableError,
    UnknownJobError,
    UnknownResultError,
    UnknownWarehouseKindError,
    VersionConflictError,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
    ViewChangedError,
    WorkflowAlreadyExistsError,
    WorkflowChangedError,
    WorkflowNotFoundError,
    WorkflowRunAlreadyExistsError,
    WorkflowRunInProgressError,
    WorkflowRunNotFoundError,
)
from tz_ps_datawarehouse.export_store import AsyncExportStore, ExportStore
from tz_ps_datawarehouse.expression_cells import (
    ReadCells,
    calculate_grid_shape,
    read_expression_cells,
)
from tz_ps_datawarehouse.factories import (
    build_async_export_store,
    build_async_import_store,
    build_async_run_store,
    build_async_warehouse,
    build_export_store,
    build_heartbeat_store,
    build_import_store,
    build_log_location,
    build_persistence,
    build_run_store,
    build_solved_network_writer,
    build_warehouse,
    build_workflow_run_store,
    find_workflows_url,
)
from tz_ps_datawarehouse.figure_metadata import build_document_with_figures, build_figure_metadata
from tz_ps_datawarehouse.git_installed import is_git_installed
from tz_ps_datawarehouse.heartbeat_store import AsyncExecutorHeartbeatStore, ExecutorHeartbeatStore
from tz_ps_datawarehouse.held_expressions import build_held_aggregate_reader
from tz_ps_datawarehouse.import_store import AsyncImportStore, ImportStore
from tz_ps_datawarehouse.log_cap import LogCap
from tz_ps_datawarehouse.persistence import Persistence
from tz_ps_datawarehouse.postgresql_limits import PostgresqlLimits
from tz_ps_datawarehouse.run_store import (
    AsyncDurableRunStore,
    AsyncRunStore,
    DurableRunStore,
    RunFilter,
    RunNameSpan,
    RunRequest,
    RunStore,
    RunSubmission,
)
from tz_ps_datawarehouse.view_warehouse import (
    AsyncViewWarehouse,
    ViewGuard,
    ViewsChange,
    ViewWarehouse,
)
from tz_ps_datawarehouse.warehouse import (
    AggregateCell,
    AggregateCells,
    AsyncNetworkWarehouse,
    AsyncProjectWarehouse,
    AsyncWarehouse,
    ComponentsChange,
    ConstraintsChange,
    DerivedValuesChange,
    ExpressionAggregate,
    InputsChange,
    NetworkWarehouse,
    ProjectWarehouse,
    PutComponent,
    SeriesChange,
    SeriesWriteResult,
    SnapshotWeightingsChange,
    SolveResult,
    StepSave,
    TimestepsChange,
    Warehouse,
)
from tz_ps_datawarehouse.warehouse_dependencies import WarehouseDependencies
from tz_ps_datawarehouse.warehouse_settings import WarehouseSettings
from tz_ps_datawarehouse.workflow_run_store import (
    AsyncWorkflowRunStore,
    SavedProjectSpan,
    SavedStepOutputFilter,
    WorkflowRunFilter,
    WorkflowRunStore,
)
from tz_ps_datawarehouse.workflow_warehouse import AsyncWorkflowWarehouse, WorkflowWarehouse

# No adapter is exported here: build one with build_warehouse/build_run_store, or
# reach it at its full path (`tz_ps_datawarehouse.adapters.outbound.sqlite.run_store`)
# when the backend itself is the subject.

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "AsyncViewWarehouse",
    "ViewChangedError",
    "ViewGuard",
    "ViewWarehouse",
    "ViewsChange",
    # config
    "StorageConfig",
    "WarehouseKind",
    "WarehouseBackend",
    "WarehouseSettings",
    "WAREHOUSE_ENTRY_POINT_GROUP",
    "DuckdbLimits",
    "ReadCells",
    "PostgresqlLimits",
    "LogCap",
    "WarehouseDependencies",
    # contracts
    "AsyncDurableRunStore",
    "AsyncExecutorHeartbeatStore",
    "AsyncExportStore",
    "AsyncImportStore",
    "AsyncNetworkWarehouse",
    "AsyncProjectWarehouse",
    "AsyncRunStore",
    "AsyncWarehouse",
    "AsyncWorkflowRunStore",
    "DurableRunStore",
    "ExportStore",
    "ImportStore",
    "ExecutorHeartbeatStore",
    "NetworkWarehouse",
    "ProjectWarehouse",
    "RunFilter",
    "RunNameSpan",
    "RunRequest",
    "RunStore",
    "RunSubmission",
    "SeriesChange",
    "SeriesWriteResult",
    "TimestepsChange",
    "SnapshotWeightingsChange",
    "ComponentsChange",
    "ConstraintsChange",
    "DerivedValuesChange",
    "AggregateCell",
    "AggregateCells",
    "ExpressionAggregate",
    "InputsChange",
    "PutComponent",
    "SolveResult",
    "Persistence",
    "StepSave",
    "Warehouse",
    "SavedProjectSpan",
    "SavedStepOutputFilter",
    "WorkflowRunFilter",
    "WorkflowRunStore",
    # errors
    "CorruptRecordError",
    "CurrentVersionCannotBeDeletedError",
    "EmptyIdempotencyKeyError",
    "IdempotencyKeyTooLongError",
    "IdempotencyConflictError",
    "ExportNotFoundError",
    "ImportNotFoundError",
    "LastVersionError",
    "NetworkAlreadyExistsError",
    "NetworkRenameNotSupportedError",
    "AggregateOutOfMemoryError",
    "MisindexedMeasureError",
    "RunValuesNotKeptError",
    "ProjectAlreadyExistsError",
    "ProjectHasNetworksError",
    "ProjectHasWorkflowsError",
    "RefusedSeries",
    "ComponentsChangeRefusedError",
    "SeriesChangeRefusedError",
    "StorageTimeoutError",
    "StorageUnwritableError",
    "UnknownJobError",
    "NetworkNotFoundError",
    "ProjectNotFoundError",
    "DuplicateWarehouseKindError",
    "UnknownWarehouseKindError",
    "UnknownResultError",
    "RunNotFoundError",
    "VersionNotFoundError",
    "VersionConflictError",
    "VersionHasDerivedVersionsError",
    "AsyncWorkflowWarehouse",
    "WorkflowAlreadyExistsError",
    "WorkflowChangedError",
    "WorkflowNotFoundError",
    "WorkflowWarehouse",
    "WorkflowRunAlreadyExistsError",
    "WorkflowRunInProgressError",
    "WorkflowRunNotFoundError",
    # factories
    "build_async_export_store",
    "build_async_import_store",
    "build_async_run_store",
    "build_async_warehouse",
    "build_export_store",
    "build_import_store",
    "build_log_location",
    "build_persistence",
    "build_run_store",
    "build_solved_network_writer",
    "build_warehouse",
    "build_heartbeat_store",
    "build_workflow_run_store",
    "find_workflows_url",
    "is_git_installed",
    "build_document_with_figures",
    "build_figure_metadata",
    "build_held_aggregate_reader",
    "calculate_grid_shape",
    "read_expression_cells",
]
