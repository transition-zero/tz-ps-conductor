"""TZ Power System Composer backend."""

from tz_ps_datawarehouse import (
    CurrentVersionCannotBeDeletedError,
    LastVersionError,
    NetworkAlreadyExistsError,
    NetworkNotFoundError,
    ProjectAlreadyExistsError,
    ProjectHasNetworksError,
    ProjectNotFoundError,
    VersionHasDerivedVersionsError,
    VersionNotFoundError,
)
from tz_ps_models import (
    ComponentKey,
    ComponentModel,
    ComponentType,
    Framework,
    Inconsistency,
    InvalidNetworkValuesError,
)

from tz_ps_composer.component_edits import (
    ComponentAddition,
    ComponentChange,
    ComponentEdit,
    ComponentEditsOutcome,
    ComponentRemoval,
    edit_components,
)
from tz_ps_composer.component_handle import ComponentHandle
from tz_ps_composer.dependencies import (
    clear_runner,
    get_config,
    get_import_executor,
    get_import_staging_space,
    get_import_store,
    get_object_store,
    get_runner,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_composer.errors import (
    ComponentEditRefusedError,
    ComponentHasReferrersError,
    ComponentNotFoundError,
    ComposerError,
    DuplicateComponentError,
    FileTooLargeError,
    InvalidComponentAttributesError,
    InvalidConfigError,
    MalformedSeriesChangeError,
    NetworkNotSolvedError,
    ProjectMismatchError,
    RefusedTimestep,
    SeriesNotFoundError,
    TimestepsHaveSeriesError,
    TimestepsSliceRefusedError,
)
from tz_ps_composer.import_staging import ImportStagingSpace
from tz_ps_composer.network import Network
from tz_ps_composer.network_imports import NetworkImports
from tz_ps_composer.project import Project, ProjectFactory
from tz_ps_composer.series_patch import SeriesItem, SeriesStagingSpace

__version__ = "0.1.0"

# clear_dependencies is absent on purpose: it drops the process-wide runner.
__all__ = [
    "Network",
    "ComponentHandle",
    "ComponentAddition",
    "ComponentChange",
    "ComponentEdit",
    "ComponentEditsOutcome",
    "ComponentRemoval",
    "edit_components",
    "Project",
    "ProjectFactory",
    "SeriesItem",
    "SeriesStagingSpace",
    "ImportStagingSpace",
    "NetworkImports",
    "get_import_executor",
    "get_import_staging_space",
    "get_import_store",
    "get_object_store",
    "get_runner",
    "get_series_staging_space",
    "get_warehouse",
    "get_config",
    "clear_runner",
    "ComponentKey",
    "ComponentModel",
    "ComponentType",
    "Framework",
    "ComposerError",
    "DuplicateComponentError",
    "FileTooLargeError",
    "Inconsistency",
    "InvalidComponentAttributesError",
    "InvalidConfigError",
    "InvalidNetworkValuesError",
    "MalformedSeriesChangeError",
    "NetworkNotSolvedError",
    "ProjectMismatchError",
    "ComponentEditRefusedError",
    "ComponentHasReferrersError",
    "ComponentNotFoundError",
    "SeriesNotFoundError",
    "TimestepsHaveSeriesError",
    "TimestepsSliceRefusedError",
    "RefusedTimestep",
    "CurrentVersionCannotBeDeletedError",
    "LastVersionError",
    "NetworkAlreadyExistsError",
    "ProjectAlreadyExistsError",
    "ProjectHasNetworksError",
    "NetworkNotFoundError",
    "ProjectNotFoundError",
    "VersionNotFoundError",
    "VersionHasDerivedVersionsError",
]
