"""Persistence for networks, projects, jobs and results.

The value types that are stored (NetworkModel, ProjectModel, Job, VersionInfo,
NetworkDiff, ...) live in tz_ps_models, not here.
"""

from __future__ import annotations

import logging
from importlib import import_module
from typing import TYPE_CHECKING, Any

from tz_ps_datawarehouse.adapters.outbound.in_memory_result_store import InMemoryResultStore
from tz_ps_datawarehouse.config import StorageConfig
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
    EmptyIdempotencyKeyError,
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
from tz_ps_datawarehouse.job_store import DispatchLog, DurableJobStore, JobStore, PendingDispatch
from tz_ps_datawarehouse.result_store import ResultStore
from tz_ps_datawarehouse.warehouse import NetworkWarehouse, ProjectWarehouse

if TYPE_CHECKING:
    from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
    from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import JsonProjectWarehouse
    from tz_ps_datawarehouse.adapters.outbound.sqlite_job_store import (
        PathlessSqliteUrlError,
        SqliteJobStore,
    )

logging.getLogger(__name__).addHandler(logging.NullHandler())

_ADAPTERS = "tz_ps_datawarehouse.adapters.outbound"
_ADAPTER_MODULES = {
    "JsonNetworkWarehouse": f"{_ADAPTERS}.json_network_warehouse",
    "JsonProjectWarehouse": f"{_ADAPTERS}.json_project_warehouse",
    "PathlessSqliteUrlError": f"{_ADAPTERS}.sqlite_job_store",
    "SqliteJobStore": f"{_ADAPTERS}.sqlite_job_store",
}


def __getattr__(name: str) -> Any:
    """Adapters resolve on first access so importing a contract never loads a
    database driver. The consumer that needs this is tz_ps_runner, which declares a
    bare tz-ps-datawarehouse dependency and so installs without sqlalchemy."""
    module = _ADAPTER_MODULES.get(name)
    if module is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    return getattr(import_module(module), name)


__all__ = [
    # config
    "StorageConfig",
    # contracts
    "DispatchLog",
    "DurableJobStore",
    "JobStore",
    "NetworkWarehouse",
    "PendingDispatch",
    "ProjectWarehouse",
    "ResultStore",
    # adapters
    "InMemoryResultStore",
    "JsonNetworkWarehouse",
    "JsonProjectWarehouse",
    "SqliteJobStore",
    # errors
    "CorruptRecordError",
    "EmptyIdempotencyKeyError",
    "IdempotencyConflictError",
    "LastVersionError",
    "NetworkAlreadyExistsError",
    "PathlessSqliteUrlError",
    "ProjectAlreadyExistsError",
    "ProjectHasNetworksError",
    "UnknownJobError",
    "UnknownResultError",
    "UnknownNetworkError",
    "UnknownProjectError",
    "UnknownVersionError",
    "VersionHasDerivedVersionsError",
]
