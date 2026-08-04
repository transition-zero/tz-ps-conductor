"""Persistence for NetworkModels, the projects they belong to, and the domain's job
records: the warehouse and job-store contracts, their adapters, and the exceptions
they raise. Value types (NetworkModel, ProjectModel, Job, ...) live in tz_ps_models."""

from __future__ import annotations

import logging
from importlib import import_module
from typing import TYPE_CHECKING, Any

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
    UnknownVersionError,
    VersionHasDerivedVersionsError,
)
from tz_ps_datawarehouse.job_store import DispatchLog, DurableJobStore, JobStore, PendingDispatch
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
    "StorageConfig",
    "JobStore",
    "DispatchLog",
    "DurableJobStore",
    "PendingDispatch",
    "NetworkWarehouse",
    "ProjectWarehouse",
    "JsonNetworkWarehouse",
    "JsonProjectWarehouse",
    "SqliteJobStore",
    "CorruptRecordError",
    "EmptyIdempotencyKeyError",
    "IdempotencyConflictError",
    "NetworkAlreadyExistsError",
    "PathlessSqliteUrlError",
    "UnknownJobError",
    "UnknownNetworkError",
    "UnknownVersionError",
    "ProjectAlreadyExistsError",
    "UnknownProjectError",
    "ProjectHasNetworksError",
    "VersionHasDerivedVersionsError",
    "LastVersionError",
]
