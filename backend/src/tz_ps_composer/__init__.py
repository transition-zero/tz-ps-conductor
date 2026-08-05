"""TZ Power System Composer backend."""

from tz_ps_datawarehouse import (
    LastVersionError,
    NetworkAlreadyExistsError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    UnknownNetworkError,
    UnknownProjectError,
    UnknownVersionError,
    VersionHasDerivedVersionsError,
)
from tz_ps_models import ComponentKey, ComponentModel, ComponentType, Framework

from tz_ps_composer.dependencies import (
    ComposerWarehouse,
    get_config,
    get_runner,
    get_warehouse,
    stop_runner,
)
from tz_ps_composer.errors import (
    ComposerError,
    DuplicateComponentError,
    InvalidComponentAttributesError,
    InvalidConfigError,
    ProjectMismatchError,
    UnknownComponentError,
)
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project, ProjectFactory

__version__ = "0.1.0"

# reset_dependencies is absent on purpose: it drops the process-wide runner without
# tearing down what building it started. Shutting down goes through stop_runner.
__all__ = [
    "Network",
    "Project",
    "ProjectFactory",
    "get_runner",
    "get_warehouse",
    "get_config",
    "stop_runner",
    "ComposerWarehouse",
    "ComponentKey",
    "ComponentModel",
    "ComponentType",
    "Framework",
    "ComposerError",
    "DuplicateComponentError",
    "InvalidComponentAttributesError",
    "InvalidConfigError",
    "ProjectMismatchError",
    "UnknownComponentError",
    "LastVersionError",
    "NetworkAlreadyExistsError",
    "ProjectAlreadyExistsError",
    "ProjectHasNetworksError",
    "UnknownNetworkError",
    "UnknownProjectError",
    "UnknownVersionError",
    "VersionHasDerivedVersionsError",
]
