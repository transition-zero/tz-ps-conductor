"""TZ Power System Composer backend."""

import logging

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

from tz_ps_composer.component_handle import ComponentHandle
from tz_ps_composer.dependencies import (
    get_config,
    get_import_executor,
    get_import_staging_space,
    get_import_store,
    get_object_store,
    get_persistence,
    get_runner,
    get_series_staging_space,
    get_warehouse,
    run_measures_backfill,
    start_root_lock,
    stop_persistence,
    stop_root_lock,
    stop_runner,
)
from tz_ps_composer.errors import (
    ComponentHasReferrersError,
    ComponentNotFoundError,
    ComposerError,
    DuplicateComponentError,
    FileTooLargeError,
    ImportFinishedError,
    InvalidComponentAttributesError,
    InvalidConfigError,
    MalformedSeriesChangeError,
    NetworkNotSavedError,
    NetworkNotSolvedError,
    ProjectMismatchError,
    RefusedTimestep,
    SeriesNotFoundError,
    StorageRootInUseError,
    TimestepsHaveSeriesError,
    TimestepsSliceRefusedError,
    UnknownExportFormatError,
    UnknownFileFormatError,
    UnsupportedImportFileError,
)
from tz_ps_composer.import_staging import ImportStagingSpace
from tz_ps_composer.network import Network
from tz_ps_composer.network_exports import NetworkExports
from tz_ps_composer.network_imports import NetworkImports
from tz_ps_composer.project import Project, ProjectFactory, TimestepsSliceSummary
from tz_ps_composer.release import get_release
from tz_ps_composer.series_patch import SeriesItem, SeriesStagingSpace, SeriesWriteSummary

__version__ = get_release().version

# clear_dependencies is absent on purpose: it drops the process-wide runner.
logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "Network",
    "ComponentHandle",
    "Project",
    "ProjectFactory",
    "SeriesItem",
    "SeriesWriteSummary",
    "TimestepsSliceSummary",
    "SeriesStagingSpace",
    "ImportStagingSpace",
    "NetworkExports",
    "NetworkImports",
    "get_import_executor",
    "get_import_staging_space",
    "get_import_store",
    "get_object_store",
    "get_persistence",
    "get_runner",
    "get_series_staging_space",
    "get_warehouse",
    "get_config",
    "run_measures_backfill",
    "start_root_lock",
    "stop_root_lock",
    "stop_persistence",
    "stop_runner",
    "ComponentKey",
    "ComponentModel",
    "ComponentType",
    "Framework",
    "ComposerError",
    "DuplicateComponentError",
    "FileTooLargeError",
    "ImportFinishedError",
    "UnknownExportFormatError",
    "UnknownFileFormatError",
    "UnsupportedImportFileError",
    "Inconsistency",
    "InvalidComponentAttributesError",
    "InvalidConfigError",
    "InvalidNetworkValuesError",
    "MalformedSeriesChangeError",
    "NetworkNotSavedError",
    "NetworkNotSolvedError",
    "ProjectMismatchError",
    "ComponentHasReferrersError",
    "ComponentNotFoundError",
    "SeriesNotFoundError",
    "StorageRootInUseError",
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
