"""Persistence for networks, projects, jobs and results.

The value types that are stored (NetworkModel, ProjectModel, Job, VersionInfo,
NetworkDiff, ...) live in tz_ps_models, not here.
"""

from __future__ import annotations

import logging

from tz_ps_datawarehouse.config import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    CurrentVersionCannotBeDeletedError,
    EmptyIdempotencyKeyError,
    IdempotencyConflictError,
    ImportNotFoundError,
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    NetworkRenameNotSupportedError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    RefusedSeries,
    ReservedProjectError,
    RunNotFoundError,
    SearchNotSupportedError,
    SeriesChangeRefusedError,
    StorageTimeoutError,
    StorageUnwritableError,
    UnknownJobError,
    UnknownResultError,
    VersionConflictError,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.factories import (
    build_async_run_store,
    build_async_warehouse,
    build_import_store,
    build_persistence,
    build_run_store,
    build_warehouse,
)
from tz_ps_datawarehouse.git_installed import is_git_installed
from tz_ps_datawarehouse.import_store import ImportStore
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
from tz_ps_datawarehouse.warehouse import (
    AsyncNetworkSearch,
    AsyncNetworkWarehouse,
    AsyncProjectWarehouse,
    AsyncWarehouse,
    ConstraintsChange,
    NetworkSearch,
    NetworkWarehouse,
    ProjectWarehouse,
    SeriesChange,
    SolveResult,
    TimestepsChange,
    Warehouse,
)

# No adapter is exported here: build one with build_warehouse/build_run_store, or
# reach it at its full path (`tz_ps_datawarehouse.adapters.outbound.sqlite.run_store`)
# when the backend itself is the subject.

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    # config
    "StorageConfig",
    "WarehouseKind",
    "DuckdbLimits",
    "PostgresqlLimits",
    "LogCap",
    # contracts
    "AsyncDurableRunStore",
    "AsyncNetworkSearch",
    "AsyncNetworkWarehouse",
    "AsyncProjectWarehouse",
    "AsyncRunStore",
    "AsyncWarehouse",
    "DurableRunStore",
    "ImportStore",
    "NetworkSearch",
    "NetworkWarehouse",
    "ProjectWarehouse",
    "RunFilter",
    "RunNameSpan",
    "RunRequest",
    "RunStore",
    "RunSubmission",
    "SeriesChange",
    "TimestepsChange",
    "ConstraintsChange",
    "SolveResult",
    "Persistence",
    "Warehouse",
    # errors
    "CorruptRecordError",
    "CurrentVersionCannotBeDeletedError",
    "EmptyIdempotencyKeyError",
    "IdempotencyConflictError",
    "ImportNotFoundError",
    "LastVersionError",
    "NetworkAlreadyExistsError",
    "NetworkRenameNotSupportedError",
    "ProjectAlreadyExistsError",
    "ProjectHasNetworksError",
    "RefusedSeries",
    "SearchNotSupportedError",
    "SeriesChangeRefusedError",
    "StorageTimeoutError",
    "StorageUnwritableError",
    "UnknownJobError",
    "NetworkNotFoundError",
    "ProjectNotFoundError",
    "ReservedProjectError",
    "UnknownResultError",
    "RunNotFoundError",
    "VersionNotFoundError",
    "VersionConflictError",
    "VersionHasDerivedVersionsError",
    # factories
    "build_async_run_store",
    "build_async_warehouse",
    "build_import_store",
    "build_persistence",
    "build_run_store",
    "build_warehouse",
    "is_git_installed",
]
