"""Persistence for NetworkModels, the projects they belong to, and the domain's
record of a run: the NetworkWarehouse, ProjectWarehouse and JobStore contracts
and the exceptions they raise. Value types (NetworkModel, ProjectModel, Job,
VersionInfo, NetworkDiff, ...) live in tz_ps_models."""

import logging

from tz_ps_datawarehouse.adapters.outbound.in_memory_job_store import InMemoryJobStore
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import JsonProjectWarehouse
from tz_ps_datawarehouse.config import WarehouseConfig
from tz_ps_datawarehouse.errors import (
    CorruptRecordError,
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
from tz_ps_datawarehouse.job_store import JobStore
from tz_ps_datawarehouse.warehouse import NetworkWarehouse, ProjectWarehouse

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "WarehouseConfig",
    "JobStore",
    "NetworkWarehouse",
    "ProjectWarehouse",
    "InMemoryJobStore",
    "JsonNetworkWarehouse",
    "JsonProjectWarehouse",
    "CorruptRecordError",
    "IdempotencyConflictError",
    "UnknownJobError",
    "NetworkAlreadyExistsError",
    "UnknownNetworkError",
    "UnknownVersionError",
    "ProjectAlreadyExistsError",
    "UnknownProjectError",
    "ProjectHasNetworksError",
    "VersionHasDerivedVersionsError",
    "LastVersionError",
]
