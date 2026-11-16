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
    get_run_retention,
    get_runner,
    get_series_staging_space,
    get_warehouse,
    is_run_history_sweep_running,
    run_measures_backfill,
    start_root_lock,
    start_run_history_sweep,
    stop_persistence,
    stop_root_lock,
    stop_run_history_sweep,
    stop_runner,
)
from tz_ps_composer.errors import (
    ComponentHasReferrersError,
    ComponentNotFoundError,
    ComposerError,
    DerivedValuesNotSupportedError,
    DuplicateComponentError,
    FileTooLargeError,
    InvalidComponentAttributesError,
    InvalidConfigError,
    MalformedSeriesChangeError,
    NetworkNotSolvedError,
    NetworkSaveRefusedError,
    ProjectMismatchError,
    RefusedTimestep,
    RunValuesNotHeldError,
    SeriesNotFoundError,
    StorageRootInUseError,
    TimestepsHaveSeriesError,
    TimestepsSliceRefusedError,
    UnsupportedImportFileError,
)
from tz_ps_composer.import_staging import ImportStagingSpace
from tz_ps_composer.network import Network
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
    "get_run_retention",
    "is_run_history_sweep_running",
    "start_root_lock",
    "start_run_history_sweep",
    "stop_run_history_sweep",
    "stop_root_lock",
    "stop_persistence",
    "stop_runner",
    "ComponentKey",
    "ComponentModel",
    "ComponentType",
    "Framework",
    "ComposerError",
    "DerivedValuesNotSupportedError",
    "DuplicateComponentError",
    "FileTooLargeError",
    "UnsupportedImportFileError",
    "Inconsistency",
    "InvalidComponentAttributesError",
    "InvalidConfigError",
    "InvalidNetworkValuesError",
    "MalformedSeriesChangeError",
    "NetworkNotSolvedError",
    "NetworkSaveRefusedError",
    "ProjectMismatchError",
    "RunValuesNotHeldError",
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
