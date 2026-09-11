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
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    RunNotFoundError,
    StorageUnwritableError,
    UnknownJobError,
    UnknownResultError,
    VersionConflictError,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
)
from tz_ps_datawarehouse.factories import build_run_store, build_warehouse
from tz_ps_datawarehouse.run_store import (
    DurableRunStore,
    RunRequest,
    RunStore,
    RunSubmission,
)
from tz_ps_datawarehouse.warehouse import (
    NetworkWarehouse,
    ProjectWarehouse,
    Warehouse,
)

# No adapter is exported here. A contract must be importable without its driver, and
# a caller choosing a backend by name is the coupling this package exists to prevent:
# build one with build_warehouse/build_run_store, or reach it at its full path
# (`tz_ps_datawarehouse.adapters.outbound.sqlite_run_store`) when the backend itself
# is the subject.

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    # config
    "StorageConfig",
    "WarehouseKind",
    "DuckdbLimits",
    # contracts
    "DurableRunStore",
    "NetworkWarehouse",
    "ProjectWarehouse",
    "RunRequest",
    "RunStore",
    "RunSubmission",
    "Warehouse",
    # errors
    "CorruptRecordError",
    "CurrentVersionCannotBeDeletedError",
    "EmptyIdempotencyKeyError",
    "IdempotencyConflictError",
    "LastVersionError",
    "NetworkAlreadyExistsError",
    "ProjectAlreadyExistsError",
    "ProjectHasNetworksError",
    "StorageUnwritableError",
    "UnknownJobError",
    "NetworkNotFoundError",
    "ProjectNotFoundError",
    "UnknownResultError",
    "RunNotFoundError",
    "VersionNotFoundError",
    "VersionConflictError",
    "VersionHasDerivedVersionsError",
    # factories
    "build_run_store",
    "build_warehouse",
]
