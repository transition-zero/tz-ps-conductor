"""Persistence for networks, projects, jobs and results.

The value types that are stored (NetworkModel, ProjectModel, Job, VersionInfo,
NetworkDiff, ...) live in tz_ps_models, not here.
"""

import logging

from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
    GitJSONNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_json_project_warehouse import (
    GitJSONProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.in_memory_job_store import InMemoryJobStore
from tz_ps_datawarehouse.adapters.outbound.in_memory_result_store import InMemoryResultStore
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import JsonProjectWarehouse
from tz_ps_datawarehouse.config import WarehouseConfig
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    CurrentVersionCannotBeDeletedError,
    GitCommandError,
    GitNotInstalledError,
    IdempotencyConflictError,
    LastVersionError,
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    UnknownJobError,
    UnknownNetworkError,
    UnknownProjectError,
    UnknownResultError,
    UnknownVersionError,
    VersionHasDerivedVersionsError,
)
from tz_ps_datawarehouse.job_store import JobStore
from tz_ps_datawarehouse.result_store import ResultStore
from tz_ps_datawarehouse.warehouse import NetworkWarehouse, ProjectWarehouse

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "WarehouseConfig",
    "JobStore",
    "ResultStore",
    "NetworkWarehouse",
    "ProjectWarehouse",
    "InMemoryJobStore",
    "InMemoryResultStore",
    "JsonNetworkWarehouse",
    "GitJSONNetworkWarehouse",
    "JsonProjectWarehouse",
    "GitJSONProjectWarehouse",
    "CorruptRecordError",
    "IdempotencyConflictError",
    "UnknownJobError",
    "UnknownResultError",
    "NetworkAlreadyExistsError",
    "UnknownNetworkError",
    "UnknownVersionError",
    "ProjectAlreadyExistsError",
    "UnknownProjectError",
    "ProjectHasNetworksError",
    "VersionHasDerivedVersionsError",
    "CurrentVersionCannotBeDeletedError",
    "LastVersionError",
    "GitNotInstalledError",
    "GitCommandError",
]
