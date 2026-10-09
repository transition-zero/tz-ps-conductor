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
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    RefusedSeries,
    ReservedProjectError,
    RunNotFoundError,
    SeriesChangeRefusedError,
    StorageUnwritableError,
    UnknownJobError,
    UnknownResultError,
    VersionConflictError,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.factories import build_import_store, build_run_store, build_warehouse
from tz_ps_datawarehouse.import_store import ImportStore
from tz_ps_datawarehouse.log_cap import LogCap
from tz_ps_datawarehouse.run_store import (
    DurableRunStore,
    RunFilter,
    RunRequest,
    RunStore,
    RunSubmission,
)
from tz_ps_datawarehouse.warehouse import (
    NetworkWarehouse,
    ProjectWarehouse,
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
    "LogCap",
    # contracts
    "DurableRunStore",
    "ImportStore",
    "NetworkWarehouse",
    "ProjectWarehouse",
    "RunFilter",
    "RunRequest",
    "RunStore",
    "RunSubmission",
    "SeriesChange",
    "TimestepsChange",
    "SolveResult",
    "Warehouse",
    # errors
    "CorruptRecordError",
    "CurrentVersionCannotBeDeletedError",
    "EmptyIdempotencyKeyError",
    "IdempotencyConflictError",
    "ImportNotFoundError",
    "LastVersionError",
    "NetworkAlreadyExistsError",
    "ProjectAlreadyExistsError",
    "ProjectHasNetworksError",
    "RefusedSeries",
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
    "build_import_store",
    "build_run_store",
    "build_warehouse",
]
