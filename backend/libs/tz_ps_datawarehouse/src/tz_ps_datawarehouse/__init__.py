"""Persistence for networks, projects, jobs and results.

The value types that are stored (NetworkModel, ProjectModel, Job, VersionInfo,
NetworkDiff, ...) live in tz_ps_models, not here.
"""

from __future__ import annotations

import logging

from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
    GitJSONNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_json_project_warehouse import (
    GitJSONProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.in_memory_result_warehouse import InMemoryResultWarehouse
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import JsonProjectWarehouse
from tz_ps_datawarehouse.config import StorageConfig, WarehouseKind
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    CurrentVersionCannotBeDeletedError,
    EmptyIdempotencyKeyError,
    GitCommandError,
    GitNotInstalledError,
    IdempotencyConflictError,
    LastVersionError,
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    StorageUnwritableError,
    UnknownJobError,
    UnknownNetworkError,
    UnknownProjectError,
    UnknownResultError,
    UnknownRunError,
    UnknownVersionError,
    VersionConflictError,
    VersionHasDerivedVersionsError,
)
from tz_ps_datawarehouse.job_store import DurableJobStore, JobStore, PendingDispatch
from tz_ps_datawarehouse.result_warehouse import ResultParameterQuery, ResultWarehouse
from tz_ps_datawarehouse.run_store import RunRequest, RunStore, RunSubmission
from tz_ps_datawarehouse.warehouse import NetworkWarehouse, ProjectWarehouse

# The SQLite adapter is deliberately absent: it is behind the `sqlite` extra, so
# importing it here would put sqlalchemy in every consumer of a contract. Reach it at
# `tz_ps_datawarehouse.adapters.outbound.sqlite_job_store`.

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    # config
    "StorageConfig",
    "WarehouseKind",
    # contracts
    "DurableJobStore",
    "JobStore",
    "NetworkWarehouse",
    "PendingDispatch",
    "ProjectWarehouse",
    "ResultParameterQuery",
    "ResultWarehouse",
    "RunRequest",
    "RunStore",
    "RunSubmission",
    # adapters
    "GitJSONNetworkWarehouse",
    "GitJSONProjectWarehouse",
    "InMemoryResultWarehouse",
    "JsonNetworkWarehouse",
    "JsonProjectWarehouse",
    # errors
    "CorruptRecordError",
    "CurrentVersionCannotBeDeletedError",
    "EmptyIdempotencyKeyError",
    "GitCommandError",
    "GitNotInstalledError",
    "IdempotencyConflictError",
    "LastVersionError",
    "NetworkAlreadyExistsError",
    "ProjectAlreadyExistsError",
    "ProjectHasNetworksError",
    "StorageUnwritableError",
    "UnknownJobError",
    "UnknownNetworkError",
    "UnknownProjectError",
    "UnknownResultError",
    "UnknownRunError",
    "UnknownVersionError",
    "VersionConflictError",
    "VersionHasDerivedVersionsError",
]
