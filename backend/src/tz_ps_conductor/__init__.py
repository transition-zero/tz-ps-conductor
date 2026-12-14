"""Conductor backend."""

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

from tz_ps_conductor.component_handle import ComponentHandle
from tz_ps_conductor.dependencies import (
    get_config,
    get_import_executor,
    get_import_staging_space,
    get_import_store,
    get_object_store,
    get_persistence,
    get_runner,
    get_scheduled_job_submitter,
    get_series_staging_space,
    get_warehouse,
    start_root_lock,
    stop_persistence,
    stop_root_lock,
    stop_runner,
)
from tz_ps_conductor.errors import (
    ComponentHasReferrersError,
    ComponentNotFoundError,
    ConductorError,
    DerivedValuesNotSupportedError,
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
    RunValuesNotHeldError,
    SeriesNotFoundError,
    SourceNameRefusedError,
    StorageRootInUseError,
    TimestepsHaveSeriesError,
    TimestepsSliceRefusedError,
    UnknownExportFormatError,
    UnknownFileFormatError,
    UnsupportedImportFileError,
)
from tz_ps_conductor.import_staging import ImportStagingSpace
from tz_ps_conductor.network import Network
from tz_ps_conductor.network_exports import NetworkExports
from tz_ps_conductor.network_imports import NetworkImports
from tz_ps_conductor.project import Project, ProjectFactory, TimestepsSliceSummary
from tz_ps_conductor.release import get_release
from tz_ps_conductor.seed import (
    DemoProject,
    SeedConfig,
    SeedResult,
    write_demo_project,
    write_demo_project_at_first_start,
)
from tz_ps_conductor.series_patch import (
    InlineSeriesPatch,
    SeriesChangeTable,
    SeriesItem,
    SeriesSource,
    SeriesStagingSpace,
    SeriesWriteSummary,
)
from tz_ps_conductor.timestep_slices import TimestepGaps, TimestepGapsWarning

__version__ = get_release().version

# clear_dependencies is absent on purpose: it drops the process-wide runner.
logging.getLogger(__name__).addHandler(logging.NullHandler())

__all__ = [
    "Network",
    "ComponentHandle",
    "Project",
    "ProjectFactory",
    "SeriesItem",
    "SeriesSource",
    "SeriesChangeTable",
    "InlineSeriesPatch",
    "SeriesWriteSummary",
    "TimestepGaps",
    "TimestepGapsWarning",
    "TimestepsSliceSummary",
    "SeriesStagingSpace",
    "ImportStagingSpace",
    "NetworkExports",
    "DemoProject",
    "SeedConfig",
    "SeedResult",
    "write_demo_project",
    "write_demo_project_at_first_start",
    "NetworkImports",
    "get_import_executor",
    "get_import_staging_space",
    "get_import_store",
    "get_object_store",
    "get_persistence",
    "get_runner",
    "get_scheduled_job_submitter",
    "get_series_staging_space",
    "get_warehouse",
    "get_config",
    "start_root_lock",
    "stop_root_lock",
    "stop_persistence",
    "stop_runner",
    "ComponentKey",
    "ComponentModel",
    "ComponentType",
    "Framework",
    "ConductorError",
    "DerivedValuesNotSupportedError",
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
    "RunValuesNotHeldError",
    "ComponentHasReferrersError",
    "ComponentNotFoundError",
    "SeriesNotFoundError",
    "SourceNameRefusedError",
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
