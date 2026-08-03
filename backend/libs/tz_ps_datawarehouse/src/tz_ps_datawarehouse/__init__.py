"""Persistence for NetworkModels and the projects they belong to: the
NetworkWarehouse and ProjectWarehouse contracts and the exceptions they
raise. Value types (NetworkModel, ProjectModel, VersionInfo, NetworkDiff, ...)
live in tz_ps_models."""

import logging

from tz_ps_datawarehouse.adapters.outbound.git_json_network_warehouse import (
    GitJSONNetworkWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.git_json_project_warehouse import (
    GitJSONProjectWarehouse,
)
from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import JsonProjectWarehouse
from tz_ps_datawarehouse.config import WarehouseConfig
from tz_ps_datawarehouse.errors import (
<<<<<<< HEAD
    CurrentVersionCannotBeDeletedError,
    GitCommandError,
    GitNotInstalledError,
=======
    CorruptRecordError,
>>>>>>> origin/main
    LastVersionError,
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    UnknownNetworkError,
    UnknownProjectError,
    UnknownVersionError,
    VersionHasDerivedVersionsError,
)
from tz_ps_datawarehouse.warehouse import NetworkWarehouse, ProjectWarehouse

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "WarehouseConfig",
    "NetworkWarehouse",
    "ProjectWarehouse",
    "JsonNetworkWarehouse",
    "GitJSONNetworkWarehouse",
    "JsonProjectWarehouse",
<<<<<<< HEAD
    "GitJSONProjectWarehouse",
=======
    "CorruptRecordError",
>>>>>>> origin/main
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
