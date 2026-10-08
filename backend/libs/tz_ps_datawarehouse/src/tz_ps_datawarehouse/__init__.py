"""Persistence for networks, projects, jobs and results.

The value types that are stored (NetworkModel, ProjectModel, Job, VersionInfo,
NetworkDiff, ...) live in tz_ps_models, not here.
"""

from __future__ import annotations

import logging

from tz_ps_datawarehouse.config import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.duckdb_limits import DuckdbLimits
from tz_ps_datawarehouse.errors import (
    ArchiveNotSupportedError,
    CorruptRecordError,
    CurrentVersionCannotBeDeletedError,
    EmptyIdempotencyKeyError,
    IdempotencyConflictError,
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    RefusedSeries,
    ReservedProjectError,
    RunNotFoundError,
    SearchNotSupportedError,
    SeriesChangeRefusedError,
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
    build_run_store,
    build_warehouse,
)
from tz_ps_datawarehouse.run_store import (
    AsyncDurableRunStore,
    AsyncRunStore,
    DurableRunStore,
    RunFilter,
    RunRequest,
    RunStore,
    RunSubmission,
)
from tz_ps_datawarehouse.warehouse import (
    AsyncNetworkSearch,
    AsyncNetworkWarehouse,
    AsyncProjectWarehouse,
    AsyncSeriesArchive,
    AsyncWarehouse,
    NetworkSearch,
    NetworkWarehouse,
    ProjectWarehouse,
    SeriesArchive,
    SeriesChange,
    SolveResult,
    TimestepsChange,
    Warehouse,
)

# No adapter is exported here: build one with build_warehouse/build_run_store, or
# reach it at its full path (`tz_ps_datawarehouse.adapters.outbound.sqlite_run_store`)
# when the backend itself is the subject.

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    # config
    "StorageConfig",
    "WarehouseKind",
    "DuckdbLimits",
    # contracts
    "AsyncDurableRunStore",
    "AsyncNetworkSearch",
    "AsyncNetworkWarehouse",
    "AsyncProjectWarehouse",
    "AsyncRunStore",
    "AsyncSeriesArchive",
    "AsyncWarehouse",
    "DurableRunStore",
    "NetworkSearch",
    "NetworkWarehouse",
    "ProjectWarehouse",
    "RunFilter",
    "RunRequest",
    "RunStore",
    "RunSubmission",
    "SeriesArchive",
    "SeriesChange",
    "TimestepsChange",
    "SolveResult",
    "Warehouse",
    # errors
    "ArchiveNotSupportedError",
    "CorruptRecordError",
    "CurrentVersionCannotBeDeletedError",
    "EmptyIdempotencyKeyError",
    "IdempotencyConflictError",
    "LastVersionError",
    "NetworkAlreadyExistsError",
    "ProjectAlreadyExistsError",
    "ProjectHasNetworksError",
    "RefusedSeries",
    "SearchNotSupportedError",
    "SeriesChangeRefusedError",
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
    "build_run_store",
    "build_warehouse",
]
