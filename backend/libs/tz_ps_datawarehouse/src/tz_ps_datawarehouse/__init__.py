"""Persistence for NetworkModels and the projects they belong to: the
NetworkWarehouse and ProjectWarehouse contracts and the exceptions they
raise. Value types (NetworkModel, ProjectModel, VersionInfo, NetworkDiff, ...)
live in tz_ps_models."""

import logging

from tz_ps_datawarehouse.adapters.outbound.json_network_warehouse import JsonNetworkWarehouse
from tz_ps_datawarehouse.adapters.outbound.json_project_warehouse import JsonProjectWarehouse
from tz_ps_datawarehouse.config import WarehouseConfig
from tz_ps_datawarehouse.errors import (
    LastVersionError,
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    UndecodableSegmentError,
    UnknownNetworkError,
    UnknownProjectError,
    UnknownVersionError,
    UnstorableNameError,
    VersionHasDerivedVersionsError,
)
from tz_ps_datawarehouse.warehouse import NetworkWarehouse, ProjectWarehouse

logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "WarehouseConfig",
    "NetworkWarehouse",
    "ProjectWarehouse",
    "JsonNetworkWarehouse",
    "JsonProjectWarehouse",
    "NetworkAlreadyExistsError",
    "UnknownNetworkError",
    "UnknownVersionError",
    "ProjectAlreadyExistsError",
    "UnknownProjectError",
    "ProjectHasNetworksError",
    "VersionHasDerivedVersionsError",
    "LastVersionError",
    "UnstorableNameError",
    "UndecodableSegmentError",
]
