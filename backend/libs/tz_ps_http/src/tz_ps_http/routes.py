from __future__ import annotations

import asyncio
import dataclasses
import hashlib
import itertools
import json
import mimetypes
import re
from collections.abc import (
    AsyncIterator,
    Callable,
    Coroutine,
    Generator,
    Iterable,
    Iterator,
    Mapping,
    Sequence,
)
from contextlib import AbstractContextManager, ExitStack, contextmanager
from functools import partial
from operator import attrgetter
from typing import Annotated, Any, Final, NamedTuple, TypeVar, override
from urllib.parse import quote

import anyio
from fastapi import APIRouter, Depends, Header, Path, Query, Request, Response, status
from fastapi import Body as RequestBody
from fastapi.exceptions import RequestValidationError
from fastapi.responses import StreamingResponse
from fastapi.routing import APIRoute
from pydantic import AfterValidator, Field, ValidationError
from starlette.background import BackgroundTask
from starlette.convertors import PathConvertor, register_url_convertor
from starlette.datastructures import Headers
from starlette.routing import Match
from starlette.types import Receive, Scope, Send
from tz_ps_datawarehouse import (
    ComponentsChangeRefusedError,
    ImportStore,
    NetworkNotFoundError,
    ProjectNotFoundError,
    RunFilter,
    SeriesChangeRefusedError,
    UnknownResultError,
    VersionConflictError,
    VersionNotFoundError,
    Warehouse,
    WorkflowRunFilter,
    WorkflowRunStore,
)
from tz_ps_expressions import (
    list_built_ins,
    list_figure_component_types,
    list_framework_figures,
    list_run_level_built_ins,
)
from tz_ps_models import (
    RESULTS_RUN_ID,
    AuthoringStep,
    ComponentSelection,
    ComponentType,
    ConstraintCheck,
    ConstraintsNotSupportedError,
    CopiedFrom,
    CustomConstraint,
    DerivedValue,
    Dimension,
    FailureReason,
    Figure,
    Framework,
    HeldSeries,
    ImportOutcome,
    InvalidConstraintsError,
    InvalidNetworkValuesError,
    Job,
    JobAttempt,
    JobStatus,
    LocatedMessage,
    Measure,
    NetworkDimension,
    NetworkExport,
    NetworkFileWarning,
    NetworkImport,
    NetworkKey,
    NetworkNoSeries,
    NetworkOrder,
    NetworkRecord,
    NetworkRef,
    NetworkStatus,
    NetworkSummary,
    Outcome,
    PreviewTable,
    ProjectRecord,
    ReferenceStrength,
    Run,
    RunInput,
    SavedStepOutput,
    SeriesAggregate,
    SeriesIndex,
    StepPreview,
    StepRecord,
    StorableText,
    StoredVersionInput,
    TypeColumns,
    UnknownAttributeError,
    UnknownComponentTypeError,
    UnknownFrameworkError,
    ValueQuery,
    VersionId,
    VersionInfo,
    View,
    ViewContent,
    WorkflowRecord,
    WorkflowRunRecord,
    build_run_facts,
    validate_storable_text,
)
from tz_ps_models.attribute_names import find_member_name
from tz_ps_models.effective_values import validate_coordinates, validate_result_labels
from tz_ps_models.float_array import normalise_metadata_value
from tz_ps_models.framework import get_framework_or_fallback
from tz_ps_models.grouped_values import build_body_value_query, build_filter_conditions
from tz_ps_models.network import build_version_revision
from tz_ps_models.project import serialize_project_name
from tz_ps_models.values import MetadataValue
from tz_ps_ports import (
    ExportExecutor,
    ImportExecutor,
    LoadFailureReason,
    ObjectStore,
    SeekableBinaryStream,
)
from tz_ps_runner import Runner
from tz_ps_runner.fold import build_run_result
from tz_ps_workflow import (
    NotGeneratedCodeError,
    ProjectWorkflows,
    StepPackageBrokenError,
    StoredModuleChangedError,
    StoredModuleNotFoundError,
    WorkflowRunHandles,
    list_saved_versions_in,
)
from tz_ps_workflow.graph import (
    NodeState,
    PassState,
    RecordingRowFinder,
    WorkflowGraph,
    build_recording_row_finder,
    list_node_statuses,
    list_pass_statuses,
    read_run_code,
    read_run_graph,
)

from tz_ps_conductor import (
    ComponentNotFoundError,
    DuplicateComponentError,
    ImportStagingSpace,
    Network,
    NetworkExports,
    NetworkImports,
    Project,
    ProjectFactory,
    SeriesItem,
    SeriesStagingSpace,
    SeriesWriteSummary,
    TimestepsSliceSummary,
    get_config,
    get_import_executor,
    get_import_staging_space,
    get_import_store,
    get_runner,
    get_scheduled_job_submitter,
    get_series_staging_space,
    get_warehouse,
)
from tz_ps_conductor.capabilities import Capabilities
from tz_ps_conductor.component_columns import (
    ColumnsRequest,
    validate_labels,
    validate_request,
)
from tz_ps_conductor.component_edits import (
    ComponentEdit,
    ComponentEditKind,
    ComponentEditOutcome,
    ComponentEditsToWrite,
    ComponentEditWarning,
    ComponentEditWarningKind,
    build_default_title,
)
from tz_ps_conductor.component_type_spellings import ComponentTypeSpellings
from tz_ps_conductor.dependencies import (
    build_capabilities,
    build_network_exports,
    get_dimension_limits,
    get_export_executor,
    get_measures_retry_token,
    get_object_store,
    get_parsed_networks,
    get_planned_reads,
    get_read_budget,
    get_read_limits,
    get_workflow_run_store,
    read_takeover_seconds,
)
from tz_ps_conductor.dimension_edits import DimensionEdit, DimensionsEdit, LabelEdit
from tz_ps_conductor.dimension_limits import DimensionLimits
from tz_ps_conductor.errors import (
    ComponentEditRefusedError,
    MalformedSeriesChangeError,
    NetworkNotSolvedError,
)
from tz_ps_conductor.expression_checks import validate_constraints
from tz_ps_conductor.label_reads import (
    build_bodies_at_labels,
    build_result_at_labels,
    validate_series_read_labels,
)
from tz_ps_conductor.measures_backfill import read_measure_status
from tz_ps_conductor.network_without_series_values import NetworkWithoutSeriesValues
from tz_ps_conductor.parsed_networks import ParsedNetworks
from tz_ps_conductor.planned_reads import PlannedReads
from tz_ps_conductor.project import run_in_project
from tz_ps_conductor.read_limits import ReadBudget, ReadLimits
from tz_ps_conductor.release import get_release
from tz_ps_conductor.series_csv import WideSeriesCsv
from tz_ps_conductor.series_read import NetworkSeriesRead
from tz_ps_conductor.update_check import UpdatesConfig, find_newer_release
from tz_ps_conductor.value_queries import PlannedRead, PlannedValues
from tz_ps_conductor.version_comparison import (
    ComparedComponent,
    ComparedSeries,
    ConstraintComparison,
    DerivedValueComparison,
    FieldChange,
    SeriesComparison,
    SnapshotWeightingsComparison,
    VersionComparison,
    WeightingSummary,
)
from tz_ps_http import schemas
from tz_ps_http.column_bodies import build_columns_body
from tz_ps_http.component_checks import (
    get_held_component,
    list_numbers_json_cannot_carry,
    validate_component_name,
    validate_no_series,
)
from tz_ps_http.config import HttpServerConfig
from tz_ps_http.correlation import build_request_note, get_correlation_id
from tz_ps_http.derived_value_results import (
    LiveEvaluationLimits,
    build_derived_value_results,
    build_expression_preview,
)
from tz_ps_http.disconnects import CLIENT_CLOSED_REQUEST, run_until_disconnected
from tz_ps_http.errors import (
    BatchRefusedError,
    ComponentNameReservedError,
    ComponentTypeMismatchError,
    ComponentTypeNotFoundError,
    FrameworkNotFoundError,
    PreconditionFailedError,
    PreconditionRequiredError,
    UnconvertibleGraphError,
    UnsupportedMediaTypeError,
    WorkflowRunUnreadableError,
)
from tz_ps_http.framework_bodies import (
    build_component_type_description,
    build_component_type_summary_page,
    build_constraint_vocabulary,
    build_run_method_page,
    build_solve_option,
    build_standard_type_page,
)
from tz_ps_http.grouped_values_json import serialize_grouped_values
from tz_ps_http.measures import (
    build_network_measures,
    build_run_measures,
    build_run_values_query,
    build_unavailable_measures,
    validate_declared_measures,
)
from tz_ps_http.multipart import (
    FORM_MEDIA_TYPE,
    LeadingAndStreamedParts,
    open_file_part,
    open_leading_and_streamed_parts,
)
from tz_ps_http.problems import REMOVED_LABELS_LOCATION
from tz_ps_http.results import (
    build_component_outputs,
    build_constraint_results,
    build_global_constraint_results,
    build_outputs,
    find_objective,
)
from tz_ps_http.segments import (
    WorkflowNameSegment,
    parse_if_match,
    parse_project_segment,
    parse_version_query,
)
from tz_ps_http.workflow_forms import build_step_descriptions, build_workflow_form
from tz_ps_http.workflow_run_resources import (
    build_workflow_run_resource,
    serialize_run_project,
)


def get_runner_dependency() -> Runner:
    return get_runner()


def get_warehouse_dependency() -> Warehouse:
    return get_warehouse()


def get_series_staging_space_dependency() -> SeriesStagingSpace:
    return get_series_staging_space()


def get_import_store_dependency() -> ImportStore:
    return get_import_store()


def get_import_staging_space_dependency() -> ImportStagingSpace:
    return get_import_staging_space()


def get_import_executor_dependency() -> ImportExecutor:
    return get_import_executor()


def get_export_executor_dependency() -> ExportExecutor:
    return get_export_executor()


def get_workflow_run_store_dependency() -> WorkflowRunStore:
    return get_workflow_run_store()


def get_object_store_dependency() -> ObjectStore:
    return get_object_store()


def build_capabilities_dependency(request: Request) -> Capabilities:
    state = request.app.state
    return build_capabilities(
        serves_mcp=state.serves_mcp,
        mcp_own_port=state.mcp_own_port,
        mcp_failure=state.mcp_failure,
        mcp_allows_deletes=state.mcp_allows_deletes,
    )


def read_max_import_bytes() -> int:
    return get_config(HttpServerConfig).max_import_bytes


def read_live_evaluation_limits() -> LiveEvaluationLimits:
    config = get_config(HttpServerConfig)
    return LiveEvaluationLimits(
        max_values=config.live_evaluation_max_values,
        max_components=config.live_evaluation_max_components,
    )


def read_check_releases() -> bool:
    return get_config(UpdatesConfig).check_releases


RunnerDep = Annotated[Runner, Depends(get_runner_dependency)]
WarehouseDep = Annotated[Warehouse, Depends(get_warehouse_dependency)]
SeriesStagingSpaceDep = Annotated[SeriesStagingSpace, Depends(get_series_staging_space_dependency)]


def build_projects_dependency(
    warehouse: WarehouseDep,
    staging_space: SeriesStagingSpaceDep,
    parsed_networks: Annotated[ParsedNetworks, Depends(get_parsed_networks)],
    planned_reads: Annotated[PlannedReads[PlannedRead], Depends(get_planned_reads)],
    read_limits: Annotated[ReadLimits, Depends(get_read_limits)],
    dimension_limits: Annotated[DimensionLimits, Depends(get_dimension_limits)],
) -> ProjectFactory:
    return Project.build_factory(
        warehouse, staging_space, parsed_networks, planned_reads, read_limits, dimension_limits
    )


ProjectsDep = Annotated[ProjectFactory, Depends(build_projects_dependency)]
ReadBudgetDep = Annotated[ReadBudget, Depends(get_read_budget)]
ImportStoreDep = Annotated[ImportStore, Depends(get_import_store_dependency)]
ImportStagingSpaceDep = Annotated[ImportStagingSpace, Depends(get_import_staging_space_dependency)]
ImportExecutorDep = Annotated[ImportExecutor, Depends(get_import_executor_dependency)]
WorkflowRunStoreDep = Annotated[WorkflowRunStore, Depends(get_workflow_run_store_dependency)]
ObjectStoreDep = Annotated[ObjectStore, Depends(get_object_store_dependency)]


def build_workflow_run_handles_dependency(
    store: WorkflowRunStoreDep,
    object_store: ObjectStoreDep,
    projects: ProjectsDep,
) -> WorkflowRunHandles:
    return WorkflowRunHandles(store, object_store, projects, read_takeover_seconds())


WorkflowRunHandlesDep = Annotated[
    WorkflowRunHandles, Depends(build_workflow_run_handles_dependency)
]


def build_network_imports_dependency(
    projects: ProjectsDep,
    store: ImportStoreDep,
    staging: ImportStagingSpaceDep,
    executor: ImportExecutorDep,
) -> NetworkImports:
    return NetworkImports(projects, store, staging, executor, get_scheduled_job_submitter())


NetworkImportsDep = Annotated[NetworkImports, Depends(build_network_imports_dependency)]
ExportExecutorDep = Annotated[ExportExecutor, Depends(get_export_executor_dependency)]


def build_network_exports_dependency(executor: ExportExecutorDep) -> NetworkExports:
    return build_network_exports(executor)


NetworkExportsDep = Annotated[NetworkExports, Depends(build_network_exports_dependency)]
MaxImportBytes = Annotated[int, Depends(read_max_import_bytes)]
TakeoverSeconds = Annotated[float, Depends(read_takeover_seconds)]
LiveEvaluationLimitsDep = Annotated[LiveEvaluationLimits, Depends(read_live_evaluation_limits)]
MeasuresRetryTokenDep = Annotated[str, Depends(get_measures_retry_token)]
CheckReleases = Annotated[bool, Depends(read_check_releases)]
VersionQuery = Annotated[VersionId | None, Depends(parse_version_query)]
IfMatch = Annotated[VersionId | None, Depends(parse_if_match)]


def parse_revision_if_match(if_match: IfMatch = None) -> str | None:
    return None if if_match is None else str(if_match)


RevisionIfMatch = Annotated[str | None, Depends(parse_revision_if_match)]

# A dimension's name holds no `=`, so the first one ends it and a key may hold more.
COORDINATE_PATTERN = r"^[^=]+=.+$"


def parse_coordinate_query(
    coordinate: Annotated[
        list[Annotated[str, Field(pattern=COORDINATE_PATTERN)]] | None, Query()
    ] = None,
) -> dict[str, str]:
    """The key each ``dimension=key`` value names, by its dimension."""
    coordinates: dict[str, str] = {}
    for index, value in enumerate(coordinate or ()):
        dimension, _, key = value.partition("=")
        if dimension in coordinates:
            raise RequestValidationError(
                [
                    {
                        "type": "value_error",
                        "loc": ("query", "coordinate", index),
                        "msg": f"Value error, the dimension {dimension!r} is named twice",
                        "input": value,
                    }
                ]
            )
        coordinates[dimension] = key
    return coordinates


CoordinateQuery = Annotated[dict[str, str], Depends(parse_coordinate_query)]


def _validate_one_label_for_each_dimension(
    attributes: Iterable[str], coordinates: Mapping[str, str], location: tuple[str, ...]
) -> None:
    """Refuses an attribute that names a label of a dimension ``coordinates`` names too:
    the read would otherwise look for a member of that member and answer nothing."""
    for attribute in attributes:
        member = find_member_name(attribute)
        named = [] if member is None else [name for name, _ in member.coordinates]
        twice = next((name for name in named if name in coordinates), None)
        if twice is not None:
            raise RequestValidationError(
                [
                    {
                        "type": "value_error",
                        "loc": location,
                        "msg": (
                            f"Value error, {attribute!r} names a label of the dimension "
                            f"{twice!r}, which a coordinate names too"
                        ),
                        "input": attribute,
                    }
                ]
            )


ProjectSegment = Annotated[str, Depends(parse_project_segment)]

# A header rather than a field in the request body to follow convention - other REST
# APIs (Stripe, Square) take this approach, and there is an IETF draft for this header.
IdempotencyKey = Annotated[str | None, Header(min_length=1)]

IfNoneMatch = Annotated[str | None, Header()]

_NOT_MODIFIED: dict[int | str, dict[str, Any]] = {
    304: {"description": "The representation named by If-None-Match is still current."}
}

NetworkNameSegment = Annotated[str, Path(min_length=1)]
VersionIdSegment = Annotated[str, Path(min_length=1)]
FrameworkSegment = Annotated[str, Path(min_length=1)]
# The contract spells these path segments `type` and `id`; aliasing keeps that spelling
# without shadowing the builtins here.
ComponentTypeSegment = Annotated[str, Path(alias="type", min_length=1)]
ComponentNameSegment = Annotated[str, Path(min_length=1), AfterValidator(validate_storable_text)]
SeriesAttributeSegment = Annotated[str, Path(min_length=1), AfterValidator(validate_storable_text)]
ViewSegment = Annotated[str, Path(min_length=1)]
RunIdSegment = Annotated[str, Path(alias="id", min_length=1)]
ImportIdSegment = Annotated[str, Path(alias="id", min_length=1)]
ExportIdSegment = Annotated[str, Path(alias="id", min_length=1)]
WorkflowRunIdSegment = Annotated[str, Path(alias="id", min_length=1)]
StepKeyQuery = Annotated[schemas.StepKey, Query(alias="step")]
PageLimit = Annotated[int, Query(ge=1, le=schemas.MAX_PAGE_LIMIT)]
ComponentPageLimit = Annotated[int | None, Query(ge=1, le=schemas.MAX_PAGE_LIMIT)]
PageOffset = Annotated[int, Query(ge=0)]
RunFilterQuery = Annotated[str | None, Query(min_length=1)]
RunLogAfter = Annotated[int | None, Query(ge=0)]
RunLogLimit = Annotated[int, Query(ge=1, le=10_000)]
DescriptionsQuery = Annotated[bool, Query()]
# The query parameters every version write takes. A series patch needs them here rather
# than in the body, which the route streams unparsed: its top-level keys are url tokens,
# so a "title" member would read as one.
VersionTitleQuery = Annotated[schemas.VersionTitle | None, Query()]
VersionDescriptionQuery = Annotated[StorableText | None, Query()]
SearchQuery = Annotated[StorableText, Query()]


class _NamePathConvertor(PathConvertor):
    regex = ".+"


# Starlette's `path` also matches an empty name, which would take `…/components/buses/`
# from the trailing-slash redirect to the list.
register_url_convertor("name_path", _NamePathConvertor())

# The contract's server URL, the frontend's base URL and its dev proxy name the same prefix.
API_PREFIX = "/api"

router = APIRouter()


# -- projects ----------------------------------------------------------------


@router.post(
    "/projects",
    operation_id="create_project",
    status_code=status.HTTP_201_CREATED,
    response_model=schemas.Project,
    responses=schemas.build_problem_responses(409, 422, 503),
    tags=["projects"],
    description="Create a project. A network belongs to one, so this comes first.",
)
def create_project(
    body: schemas.ProjectCreate, response: Response, projects: ProjectsDep
) -> schemas.Project:
    project = projects.create(body.name, body.description)
    response.headers["Location"] = _build_path("projects", serialize_project_name(project.name))
    return _build_project_resource(project.record)


def _build_project_name_key(project: schemas.Project) -> tuple[str, str]:
    return project.name.casefold(), project.name


_PROJECT_ORDERS: Final[dict[schemas.ProjectSort, tuple[Callable[[schemas.Project], Any], bool]]] = {
    schemas.ProjectSort.NAME: (_build_project_name_key, False),
    schemas.ProjectSort.NAME_DESCENDING: (_build_project_name_key, True),
    schemas.ProjectSort.FEWEST_NETWORKS_FIRST: (attrgetter("network_count"), False),
    schemas.ProjectSort.MOST_NETWORKS_FIRST: (attrgetter("network_count"), True),
    schemas.ProjectSort.LAST_UPDATED_LAST: (attrgetter("last_updated_at"), False),
    schemas.ProjectSort.LAST_UPDATED_FIRST: (attrgetter("last_updated_at"), True),
}


@router.get(
    "/projects",
    operation_id="list_projects",
    response_model=schemas.ProjectPage,
    responses=schemas.build_problem_responses(422, 500, 503),
    tags=["projects"],
    description="List the projects in `sort` order, ties by name.",
)
def list_projects(
    projects: ProjectsDep,
    limit: PageLimit = 50,
    offset: PageOffset = 0,
    sort: schemas.ProjectSort = schemas.ProjectSort.NAME,
    search: str = "",
) -> schemas.ProjectPage:
    needle = search.strip().casefold()
    found = sorted(
        (
            project
            for project in map(_build_project_resource, projects.list_project_records())
            if needle in project.name.casefold()
        ),
        key=_build_project_name_key,
    )
    key, descending = _PROJECT_ORDERS[sort]
    found.sort(key=key, reverse=descending)
    return schemas.ProjectPage(
        items=found[offset : offset + limit],
        total=len(found),
        limit=limit,
        offset=offset,
    )


@router.get(
    "/projects/{project}",
    operation_id="get_project",
    response_model=schemas.Project,
    responses=schemas.build_problem_responses(404, 500, 503),
    tags=["projects"],
)
def get_project(project: ProjectSegment, projects: ProjectsDep) -> schemas.Project:
    return _build_project_resource(projects.get_project_record(project))


@router.patch(
    "/projects/{project}",
    operation_id="update_project",
    response_model=schemas.Project,
    responses=schemas.build_problem_responses(404, 409, 422, 500, 503),
    tags=["projects"],
    description=(
        "Rename a project, change its description, or both in one write. A rename moves "
        "its networks and their versions, and the old name then answers 404."
    ),
)
def update_project(
    project: ProjectSegment,
    body: schemas.ProjectUpdate,
    response: Response,
    projects: ProjectsDep,
) -> schemas.Project:
    found = projects.get(project)
    found.rename(body.name or found.name, description=body.description)
    if found.name != project:
        response.headers["Content-Location"] = _build_path(
            "projects", serialize_project_name(found.name)
        )
    return _build_project_resource(found.record)


@router.delete(
    "/projects/{project}",
    operation_id="delete_project",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=schemas.build_problem_responses(404, 409, 422, 503),
    tags=["projects"],
    description=(
        "Delete a project. Without cascade=true, refused while it still holds networks; "
        "delete each with DELETE /projects/{project}/networks/{name} first."
    ),
)
def delete_project(project: ProjectSegment, projects: ProjectsDep, cascade: bool = False) -> None:
    projects.get(project).delete(cascade=cascade)


def _build_project_resource(record: ProjectRecord) -> schemas.Project:
    return schemas.Project(
        name=serialize_project_name(record.project.name),
        description=record.project.description,
        created_at=record.created_at,
        updated_at=record.updated_at,
        network_count=record.network_count,
        last_updated_at=record.last_updated_at,
    )


# -- networks ----------------------------------------------------------------


@router.post(
    "/projects/{project}/networks",
    operation_id="create_network",
    status_code=status.HTTP_201_CREATED,
    response_model=schemas.Network,
    responses=schemas.build_problem_responses(404, 409, 422, 503),
    tags=["networks"],
    description="Create a network with no components at version 1, holding any constraints sent.",
)
def create_network(
    project: ProjectSegment,
    body: schemas.NetworkCreate,
    request: Request,
    response: Response,
    projects: ProjectsDep,
) -> schemas.Network:
    # An unregistered framework's component types could not be validated.
    Framework.validate_framework_name(body.framework)

    def save(owner: Project) -> Project:
        network = Network(name=body.name, framework=body.framework)
        network.timesteps = body.timesteps
        network.description = body.description
        network.constraints = [_build_custom_constraint(sent) for sent in body.constraints]
        validate_constraints(network.model)
        owner.save_network(network, title="create network", description=build_request_note(request))
        return owner

    owner = run_in_project(projects, project, save)
    response.headers["Location"] = _build_path(
        "projects", serialize_project_name(project), "networks", body.name
    )
    record = owner.get_network_record(body.name)
    _set_etag(response, record.version.version_id)
    return _build_network_resource(record)


@router.get(
    "/projects/{project}/networks",
    operation_id="list_networks",
    response_model=schemas.NetworkPage,
    responses=schemas.build_problem_responses(404, 500, 503),
    tags=["networks"],
    description="List the project's networks, newest first.",
)
def list_networks(project: ProjectSegment, projects: ProjectsDep) -> schemas.NetworkPage:
    records = projects.get(project).list_network_records()
    # By key first, so the newest-first sort below leaves ties in a defined order: git
    # dates a commit to the second, and two networks created together would otherwise
    # come back in whichever order the refs happened to be read.
    by_key = sorted(records, key=lambda record: record.key)
    newest_first = sorted(by_key, key=lambda record: record.created_at, reverse=True)
    return schemas.NetworkPage(items=[_build_network_resource(record) for record in newest_first])


_NETWORK_ORDERS = {
    schemas.NetworkSort.NAME: NetworkOrder.NAME,
    schemas.NetworkSort.NAME_DESCENDING: NetworkOrder.NAME_DESCENDING,
    schemas.NetworkSort.PROJECT: NetworkOrder.PROJECT,
    schemas.NetworkSort.PROJECT_DESCENDING: NetworkOrder.PROJECT_DESCENDING,
    schemas.NetworkSort.LAST_UPDATED_LAST: NetworkOrder.LAST_UPDATED_LAST,
    schemas.NetworkSort.LAST_UPDATED_FIRST: NetworkOrder.LAST_UPDATED_FIRST,
}


@router.get(
    "/networks",
    operation_id="list_all_networks",
    response_model=schemas.NetworkSummaryPage,
    responses=schemas.build_problem_responses(422, 500, 503),
    tags=["networks"],
    description=(
        "List every project's networks in `sort` order, ties by project then name, only "
        "those whose name holds `search` in any case. A summary carries no time axis, "
        "metadata or constraints."
    ),
)
def list_all_networks(
    projects: ProjectsDep,
    runner: RunnerDep,
    limit: PageLimit = 50,
    offset: PageOffset = 0,
    sort: schemas.NetworkSort = schemas.NetworkSort.NAME,
    search: SearchQuery = "",
) -> schemas.NetworkSummaryPage:
    page = projects.list_network_summaries(
        _NETWORK_ORDERS[sort], search=search.strip(), limit=limit, offset=offset
    )
    unfinished = {
        key: _UNFINISHED_RUN_STATUS_BY_JOB_STATUS[status]
        for key, status in runner.read_unfinished_run_statuses(page.items).items()
    }
    return schemas.NetworkSummaryPage(
        items=[
            _build_network_summary(summary, unfinished.get(summary.key)) for summary in page.items
        ],
        total=page.total,
        limit=limit,
        offset=offset,
    )


@router.get(
    "/projects/{project}/networks/{name}",
    operation_id="get_network",
    response_model=schemas.Network,
    responses=schemas.build_problem_responses(404, 500, 503),
    tags=["networks"],
)
def get_network(
    project: ProjectSegment,
    name: NetworkNameSegment,
    response: Response,
    projects: ProjectsDep,
    version: VersionQuery = None,
) -> schemas.Network:
    record = projects.get(project).get_network_record(name, version_id=version)
    _set_etag(response, record.version.version_id)
    return _build_network_resource(record)


@router.patch(
    "/projects/{project}/networks/{name}",
    operation_id="update_network",
    response_model=schemas.Network,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 500, 501, 503),
    tags=["networks"],
    description=(
        "Rename the network within its project, change its description, or both in one "
        "write. A description change saves a new version, and the description it already "
        "holds writes nothing. A rename moves every version and its results, earlier runs "
        "are then listed under the new name, and the old name answers 404."
    ),
)
def update_network(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.NetworkUpdate,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
) -> schemas.Network:
    holder = projects.get(project)
    current, expected = name, if_match
    # The rename goes first: a refused one (taken name, PostgreSQL) leaves the
    # description unsaved too.
    if body.name is not None and body.name != name:
        with _validate_if_match(if_match):
            renamed = holder.rename_network(name, body.name, expected_version_id=if_match)
        current = renamed.key.name
        if if_match is not None:
            expected = renamed.version.version_id
        response.headers["Content-Location"] = _build_path(
            "projects", serialize_project_name(project), "networks", current
        )
    if body.description is not None:
        _update_network_description(holder, current, body.description, request, expected)
    record = holder.get_network_record(current)
    _set_etag(response, record.version.version_id)
    return _build_network_resource(record)


def _update_network_description(
    holder: Project, name: str, description: str, request: Request, if_match: VersionId | None
) -> None:
    if holder.get_network_record(name).description == description:
        return
    network = holder.get_network_without_series_values(name)
    # Another write may have set this description since the record was read.
    if network.description == description:
        return
    network.description = description
    with _validate_if_match(if_match):
        network.save(
            title="change description",
            description=build_request_note(request),
            expected_version_id=if_match,
        )


@router.put(
    "/projects/{project}/networks/{name}/timesteps",
    operation_id="write_network_timesteps",
    response_model=schemas.NetworkVersion,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 500, 503),
    tags=["networks"],
    description=(
        "Replace the network's time axis, saving a new version, while it holds no input "
        "series. While it holds any, every change is refused; an output a solve wrote does "
        "not count, and the results of the previous version are dropped, as they are for "
        "any other edit. The axis it already holds writes nothing. A new axis weighs each "
        "snapshot 1 unless `snapshot_weightings` names other values; with the axis already "
        "held, they replace its weightings. A custom constraint the new axis breaks, such "
        "as a calendar period over labels that are not dates, refuses the write as "
        "`/problems/invalid-constraints`, with one entry of `errors` for each."
    ),
)
def write_network_timesteps(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.NetworkTimesteps,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
) -> schemas.NetworkVersion:
    with _validate_if_match(if_match):
        info = projects.get(project).update_timesteps(
            name,
            body.timesteps,
            title=body.title or "replace timesteps",
            description=build_request_note(request),
            expected_version_id=if_match,
            snapshot_weightings=(
                None
                if body.snapshot_weightings is None
                else _build_weighting_values(body.snapshot_weightings)
            ),
        )
    _set_etag(response, info.version_id)
    return _build_version_resource(info)


@router.put(
    "/projects/{project}/networks/{name}/constraints",
    operation_id="write_network_constraints",
    response_model=schemas.NetworkVersion,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 500, 503),
    tags=["networks"],
    description=(
        "Replace the network's custom constraints with the list sent, saving a new "
        "version. The results of the previous version are dropped, as they are for any "
        "other edit. The list it already holds writes nothing."
    ),
)
def write_network_constraints(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.NetworkConstraints,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
) -> schemas.NetworkVersion:
    with _validate_if_match(if_match):
        info = projects.get(project).update_constraints(
            name,
            [_build_custom_constraint(sent) for sent in body.constraints],
            title=body.title or "replace constraints",
            description=build_request_note(request),
            expected_version_id=if_match,
        )
    _set_etag(response, info.version_id)
    return _build_version_resource(info)


@router.get(
    "/projects/{project}/networks/{name}/snapshot-weightings",
    operation_id="get_network_snapshot_weightings",
    response_model=schemas.NetworkSnapshotWeightings,
    responses=schemas.build_problem_responses(404, 500, 503),
    tags=["networks"],
    description=(
        "Every snapshot weighting the network's framework declares, with one value for "
        "each snapshot."
    ),
)
def get_network_snapshot_weightings(
    project: ProjectSegment,
    name: NetworkNameSegment,
    response: Response,
    projects: ProjectsDep,
    version: VersionQuery = None,
) -> schemas.NetworkSnapshotWeightings:
    found = projects.get(project).read_snapshot_weightings(name, version_id=version)
    _set_etag(response, found.version_id)
    return schemas.NetworkSnapshotWeightings(
        version_id=found.version_id,
        weightings={weighting: list(values) for weighting, values in found.weightings.items()},
    )


@router.put(
    "/projects/{project}/networks/{name}/snapshot-weightings",
    operation_id="write_network_snapshot_weightings",
    response_model=schemas.NetworkVersion,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 500, 503),
    tags=["networks"],
    description=(
        "Replace the network's snapshot weightings with the set sent, saving a new version. "
        "A weighting left out is 1 at every snapshot. The results of the previous version "
        "are dropped, as they are for any other edit. The weightings it already holds write "
        "nothing."
    ),
)
def write_network_snapshot_weightings(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.SnapshotWeightings,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
) -> schemas.NetworkVersion:
    with _validate_if_match(if_match):
        info = projects.get(project).update_snapshot_weightings(
            name,
            _build_weighting_values(body.weightings),
            title=body.title or "replace snapshot weightings",
            description=build_request_note(request),
            expected_version_id=if_match,
        )
    _set_etag(response, info.version_id)
    return _build_version_resource(info)


def _build_weighting_values(sent: schemas.WeightingValuesByName) -> dict[str, list[float]]:
    return {
        weighting: [normalise_metadata_value(value) for value in values]
        for weighting, values in sent.items()
    }


@router.put(
    "/projects/{project}/networks/{name}/dimensions",
    operation_id="write_network_dimensions",
    response_model=schemas.NetworkVersion,
    responses=schemas.build_problem_responses(404, 412, 422, 428, 500, 503),
    tags=["networks"],
    description=(
        "Replace the network's dimensions, such as its stochastic scenarios, with those "
        "sent, saving a new version. The results of the previous version are dropped, as "
        "they are for any other edit. A label sent with no key is new, and takes a key "
        "made from its name. A label the network holds and the body leaves out must be "
        "named in `removed_labels`, and its members are removed in the same version. The "
        "dimensions it already holds write nothing. `If-Match` is required."
    ),
)
def write_network_dimensions(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.NetworkDimensions,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
) -> schemas.NetworkVersion:
    if if_match is None:
        raise PreconditionRequiredError(f"the dimensions of the network {name!r}", "the network")
    with _validate_if_match(if_match):
        info = projects.get(project).update_dimensions_from_edit(
            name,
            _build_dimensions_edit(body),
            title=body.title or "replace dimensions",
            description=build_request_note(request),
            expected_version_id=if_match,
        )
    _set_etag(response, info.version_id)
    return _build_version_resource(info)


@router.post(
    "/projects/{project}/networks/{name}/dimensions:check",
    operation_id="check_network_dimensions",
    response_model=schemas.DimensionsCheck,
    responses=schemas.build_problem_responses(404, 422, 500, 503),
    tags=["networks"],
    description=(
        "Check the body of a `PUT …/dimensions` against the network's current version, "
        "and write nothing. Answers what that write would refuse about the dimensions, "
        "and how many members it would remove with each removed label."
    ),
)
def check_network_dimensions(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.NetworkDimensions,
    projects: ProjectsDep,
) -> schemas.DimensionsCheck:
    check = projects.get(project).build_dimensions_check(name, _build_dimensions_edit(body))
    return schemas.DimensionsCheck(
        version_id=check.version_id,
        problems=[
            *(
                schemas.DimensionProblem(location=REMOVED_LABELS_LOCATION, message=problem.message)
                for problem in check.removal_problems
            ),
            *(
                schemas.DimensionProblem(location=problem.location, message=problem.message)
                for problem in check.problems
            ),
        ],
        removed_labels=[
            schemas.RemovedLabel(
                dimension=removed.dimension, key=removed.key, member_count=removed.member_count
            )
            for removed in check.removed_labels
        ],
    )


def _build_dimensions_edit(body: schemas.NetworkDimensions) -> DimensionsEdit:
    return DimensionsEdit(
        dimensions=tuple(
            DimensionEdit(
                name=sent.name,
                labels=tuple(LabelEdit(name=label.name, key=label.key) for label in sent.labels),
                data=_build_weighting_values(sent.data),
            )
            for sent in body.dimensions
        ),
        removed_labels=frozenset(
            (dimension, key) for dimension, keys in body.removed_labels.items() for key in keys
        ),
    )


@router.put(
    "/projects/{project}/networks/{name}/derived-values",
    operation_id="write_network_derived_values",
    response_model=schemas.NetworkVersion,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 500, 503),
    tags=["networks"],
    description=(
        "Replace the network's derived values with the list sent, saving a new version. "
        "The inputs are unchanged, so the new version keeps the results of the previous "
        "one, and `GET …/results` with no `version` answers it. The list it already holds "
        "writes nothing."
    ),
)
def write_network_derived_values(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.NetworkDerivedValues,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
) -> schemas.NetworkVersion:
    with _validate_if_match(if_match):
        info = projects.get(project).update_derived_values(
            name,
            [DerivedValue.model_validate(sent.model_dump()) for sent in body.derived_values],
            title=body.title or "replace derived values",
            description=build_request_note(request),
            expected_version_id=if_match,
        )
    _set_etag(response, info.version_id)
    return _build_version_resource(info)


@router.post(
    "/projects/{project}/networks/{name}/constraints:check",
    operation_id="check_network_constraints",
    response_model=schemas.ConstraintCheck,
    responses=schemas.build_problem_responses(404, 409, 422, 500, 503),
    tags=["networks"],
    description=(
        "Check a list of custom constraints against the network's current version, as a "
        "save would, and write nothing. Each constraint answers its errors and warnings "
        "with their positions, and how many components each of its quantities matches. "
        "With a `draft`, the check reads its operations applied to the version it names, "
        "and a draft whose operations do not apply is refused as its batch would be."
    ),
)
def check_network_constraints(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.ConstraintCheckRequest,
    projects: ProjectsDep,
) -> schemas.ConstraintCheck:
    sent = [CustomConstraint.model_validate(each.model_dump()) for each in body.constraints]
    holder = projects.get(project)
    if body.draft is None:
        check = holder.check_constraints(name, sent)
    else:
        check = _build_draft_network(holder, name, body.draft).build_constraint_check(sent)
    return schemas.ConstraintCheck(
        constraints=[
            _build_checked_constraint(index, constraint.name, check)
            for index, constraint in enumerate(sent)
        ]
    )


def _build_checked_constraint(
    index: int, name: str, check: ConstraintCheck
) -> schemas.CheckedConstraint:
    return schemas.CheckedConstraint(
        name=name,
        problems=[
            schemas.ConstraintCheckProblem(
                severity=problem.severity,
                message=problem.message,
                position=problem.position,
                end=problem.end,
            )
            for problem in check.problems
            if problem.index == index
        ],
        quantities=[
            schemas.QuantityMatchCount(
                quantity=count.quantity,
                position=count.position,
                variables=count.variables,
                constants=count.constants,
            )
            for count in check.quantities
            if count.index == index
        ],
    )


@router.post(
    "/projects/{project}/networks/{name}/derived-values:check",
    operation_id="check_network_derived_values",
    response_model=schemas.DerivedValueCheck,
    responses=schemas.build_problem_responses(404, 422, 500, 503),
    tags=["networks"],
    description=(
        "Check a list of derived values against the network's current version, as a save "
        "would, and write nothing. Each derived value answers its errors and warnings with "
        "their positions, and the unit a values query of it would answer."
    ),
)
def check_network_derived_values(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.NetworkDerivedValues,
    projects: ProjectsDep,
) -> schemas.DerivedValueCheck:
    sent = [DerivedValue.model_validate(held.model_dump()) for held in body.derived_values]
    checked = projects.get(project).list_checked_derived_values(name, sent)
    return schemas.DerivedValueCheck(
        derived_values=[
            schemas.CheckedDerivedValue(
                name=held.name,
                problems=[
                    schemas.ConstraintCheckProblem(
                        severity=problem.severity,
                        message=problem.message,
                        position=problem.position,
                        end=problem.end,
                    )
                    for problem in problems
                ],
                unit=unit,
            )
            for held, (problems, unit) in zip(sent, checked, strict=True)
        ]
    )


@router.post(
    "/projects/{project}/networks/{name}/expressions:preview",
    operation_id="preview_network_expression",
    response_model=schemas.ExpressionPreview,
    responses=schemas.build_problem_responses(404, 409, 422, 500),
    tags=["networks"],
    description=(
        "What the first reference in `reference` reads on the network, as an editor shows "
        "it: the components it matches, and the first `limit` components' values over "
        "the first `limit` timesteps where its mode reads one. A constraint reads an "
        "input's values; a derived value also reads an output's, from the version holding "
        "the latest results. A reference the mode refuses answers its problem. Writes "
        "nothing. With a `draft`, the preview reads its operations applied to the version "
        "it names, with that version's saved series and no result, and a draft whose "
        "operations do not apply is refused as its batch would be."
    ),
)
def preview_network_expression(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.ExpressionPreviewRequest,
    projects: ProjectsDep,
) -> schemas.ExpressionPreview:
    holder = projects.get(project)
    preview = holder.read_reference_preview(
        name,
        body.reference,
        mode=body.mode,
        limit=body.limit,
        draft=None if body.draft is None else _build_draft_network(holder, name, body.draft),
    )
    return build_expression_preview(preview)


def _build_draft_network(
    holder: Project, name: str, draft: schemas.ComponentDraft
) -> NetworkWithoutSeriesValues:
    """Refused as the draft's batch would be refused, but for the custom constraints: a
    draft carries none, and its batch sends the ones the editor holds."""
    _validate_operation_bodies(draft.operations)
    version_id = VersionId(draft.version_id)
    spellings = ComponentTypeSpellings.build_for_framework(
        holder.get_network_record(name, version_id=version_id).framework_name
    )
    with _locate_the_batch_refusal(None, version_id):
        return holder.build_draft_network(
            name, _build_component_edits(draft.operations, spellings), version_id=version_id
        )


@router.post(
    "/projects/{project}/networks/{name}/values:query",
    operation_id="query_network_values",
    response_model=schemas.GroupedValues,
    responses=schemas.build_problem_responses(404, 409, 422, 500, 501),
    tags=["networks"],
    description=(
        "Works `expression` out on the version, combines the components of each group inside "
        "each time step by `aggregate`, then reduces the time steps of each bucket, or of the "
        "whole window, by `over_time`. Answers only the numbers that grouping leaves. A "
        "formula of inputs alone answers on any version. With `expressions`, works each "
        "formula out in turn and answers them as columns over one set of groups. Writes "
        "nothing."
    ),
)
async def query_network_values(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.ValueQuery,
    projects: ProjectsDep,
    read_budget: ReadBudgetDep,
    request: Request,
    version: VersionQuery = None,
) -> Response:
    query = _build_value_query(body)

    def read_plan() -> tuple[Project, PlannedValues]:
        owner = projects.get(project)
        return owner, owner.read_value_plan(name, query, version_id=version)

    owner, planned = await anyio.to_thread.run_sync(read_plan)
    # Async, so a read waits for its bytes holding no thread; a sync route would hold one.
    answered = await run_until_disconnected(
        request,
        lambda: read_budget.run_read(
            planned.reservation_bytes, lambda: _read_values_json(owner, planned)
        ),
    )
    if answered is None:
        return Response(status_code=CLIENT_CLOSED_REQUEST)
    return _build_values_response(*answered)


def _read_values_json(owner: Project, planned: PlannedValues) -> tuple[bytes, str]:
    """Under the bytes the read reserves, the stored answer as well as the worked out one:
    a stored answer holds up to ``MAX_STORED_ANSWER_NUMBERS`` numbers, and is parsed and
    serialised in this process."""
    stored = _find_stored_values_json(owner, planned)
    return _read_worked_out_values_json(owner, planned) if stored is None else stored


def _find_stored_values_json(owner: Project, planned: PlannedValues) -> tuple[bytes, str] | None:
    stored = owner.find_stored_values(planned)
    return None if stored is None else (serialize_grouped_values(stored), stored.version_id)


def _read_worked_out_values_json(owner: Project, planned: PlannedValues) -> tuple[bytes, str]:
    # Under the read's bytes, because the JSON holds every number again.
    grouped = owner.read_planned_values(planned)
    owner.write_stored_values(planned, grouped)
    return serialize_grouped_values(grouped), grouped.version_id


def _build_values_response(written_body: bytes, version_id: str) -> Response:
    written = Response(written_body, media_type="application/json")
    _set_etag(written, version_id)
    return written


def _build_value_query(body: schemas.ValueQuery) -> ValueQuery:
    return dataclasses.replace(
        build_body_value_query(body),
        page_conditions=build_filter_conditions(body.page_conditions),
    )


@router.post(
    "/projects/{project}/networks/{name}/timesteps:slice",
    operation_id="slice_network_timesteps",
    response_model=schemas.TimestepsSliceWrite,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 500, 503),
    tags=["networks"],
    description=(
        "Keep only the timesteps named, in axis order, and cut every series and snapshot "
        "weighting to them, saving one new version that holds no results. Keeping every "
        "label writes nothing. `warnings` names what the version answered holds that a "
        "solve may not expect: a `part-year-investment`, and a `constraint-warning` for "
        "each warning of a custom constraint on the kept timesteps, located by the "
        "constraint's name. A custom constraint the kept timesteps break refuses the "
        "slice as `/problems/invalid-constraints`, with one entry of `errors` for each."
    ),
)
def slice_network_timesteps(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.TimestepsSlice,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
) -> schemas.TimestepsSliceWrite:
    with _validate_if_match(if_match):
        sliced = projects.get(project).slice_timesteps(
            name,
            body.keep,
            title="slice timesteps",
            description=build_request_note(request),
            expected_version_id=if_match,
        )
    _set_etag(response, sliced.version.version_id)
    return schemas.TimestepsSliceWrite(
        **_build_version_resource(sliced.version).model_dump(),
        warnings=[
            *_list_slice_warnings(sliced),
            *(
                schemas.WriteWarning(
                    type="constraint-warning", location=found.name, message=found.message
                )
                for found in sliced.constraint_warnings
            ),
        ],
    )


def _list_slice_warnings(sliced: TimestepsSliceSummary) -> list[schemas.WriteWarning]:
    found_by_type = {
        "part-year-investment": sliced.part_year_investment,
        "unscaled-investment": sliced.unscaled_investment,
        "timestep-gaps": sliced.gaps,
    }
    return [
        schemas.WriteWarning(type=slug, location=found.location, message=found.message)
        for slug, found in found_by_type.items()
        if found is not None
    ]


@router.delete(
    "/projects/{project}/networks/{name}",
    operation_id="delete_network",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=schemas.build_problem_responses(404, 503),
    tags=["networks"],
    description=(
        "Delete a network and every version of it. Its runs are kept, and their results "
        "answer 409 results-expired."
    ),
)
def delete_network(
    project: ProjectSegment, name: NetworkNameSegment, projects: ProjectsDep
) -> None:
    projects.get(project).delete_network(name)


@router.post(
    "/projects/{project}/networks/{name}:copy",
    operation_id="copy_network",
    status_code=status.HTTP_201_CREATED,
    response_model=schemas.Network,
    responses=schemas.build_problem_responses(404, 409, 422, 500, 503),
    tags=["networks"],
    description=(
        "Copy one version of the network, the current one unless `version_id` names "
        "another, as the first version of a new network, in this project unless `project` "
        "names another. The copy holds no results, and its first version names its source "
        "as `copied_from`."
    ),
)
def copy_network(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.NetworkCopy,
    request: Request,
    response: Response,
    projects: ProjectsDep,
) -> schemas.Network:
    destination = project if body.project is None else parse_project_segment(body.project)
    given = body.description if body.description and body.description.strip() else None
    projects.get(project).copy_network(
        name,
        to_project=destination,
        to_name=body.name,
        version_id=None if body.version_id is None else VersionId(body.version_id),
        title=body.title,
        description=given or build_request_note(request),
        network_description=given,
    )
    response.headers["Location"] = _build_path(
        "projects", serialize_project_name(destination), "networks", body.name
    )
    record = projects.get(destination).get_network_record(body.name)
    _set_etag(response, record.version.version_id)
    return _build_network_resource(record)


@router.get(
    "/projects/{project}/networks/{name}/views",
    operation_id="list_network_views",
    response_model=schemas.ViewPage,
    responses=schemas.build_problem_responses(404, 500, 503),
    tags=["views"],
    description=(
        "The network's views in tab order, each whole. A network that has saved none "
        "answers none. Writes nothing."
    ),
)
def list_network_views(
    project: ProjectSegment, name: NetworkNameSegment, projects: ProjectsDep
) -> schemas.ViewPage:
    listed = projects.get(project).get_views(name).list()
    return schemas.ViewPage(items=[*listed], total=len(listed))


@router.post(
    "/projects/{project}/networks/{name}/views",
    operation_id="create_network_view",
    status_code=status.HTTP_201_CREATED,
    response_model=View,
    responses=schemas.build_problem_responses(404, 409, 413, 422, 500, 503),
    tags=["views"],
    description=(
        "Add a view after the network's last, under an id the server gives it. Saves "
        "no version of the network."
    ),
)
def create_network_view(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: ViewContent,
    response: Response,
    projects: ProjectsDep,
) -> View:
    created = projects.get(project).get_views(name).add(body)
    response.headers["Location"] = _build_path(
        "projects", serialize_project_name(project), "networks", name, "views", created.id
    )
    _set_etag(response, created.revision)
    return created


@router.post(
    "/projects/{project}/networks/{name}/views:reorder",
    operation_id="reorder_network_views",
    response_model=schemas.ViewPage,
    responses=schemas.build_problem_responses(404, 422, 500, 503),
    tags=["views"],
    description=(
        "Put the network's views in the order of `ids`, which names each of them "
        "once. No view's revision moves."
    ),
)
def reorder_network_views(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.ViewOrder,
    projects: ProjectsDep,
) -> schemas.ViewPage:
    reordered = projects.get(project).get_views(name).update_order(body.ids)
    return schemas.ViewPage(items=[*reordered], total=len(reordered))


@router.get(
    "/projects/{project}/networks/{name}/views/{view}",
    operation_id="get_network_view",
    response_model=View,
    responses=schemas.build_problem_responses(404, 500, 503),
    tags=["views"],
    description="One view of the network. Its `ETag` is its `revision`.",
)
def get_network_view(
    project: ProjectSegment,
    name: NetworkNameSegment,
    view: ViewSegment,
    response: Response,
    projects: ProjectsDep,
) -> View:
    found = projects.get(project).get_views(name).get(view)
    _set_etag(response, found.revision)
    return found


@router.put(
    "/projects/{project}/networks/{name}/views/{view}",
    operation_id="write_network_view",
    response_model=View,
    responses=schemas.build_problem_responses(404, 409, 412, 413, 422, 500, 503),
    tags=["views"],
    description=(
        "Replace the view's name, display and panels, saving no version of the network. A "
        "panel's query is checked for its types alone. With `If-Match`, "
        "refused unless the view is at that revision; without it, saved over whatever "
        "is held."
    ),
)
def write_network_view(
    project: ProjectSegment,
    name: NetworkNameSegment,
    view: ViewSegment,
    body: ViewContent,
    response: Response,
    projects: ProjectsDep,
    if_match: RevisionIfMatch = None,
) -> View:
    saved = projects.get(project).get_views(name).update(view, body, expected_revision=if_match)
    _set_etag(response, saved.revision)
    return saved


@router.delete(
    "/projects/{project}/networks/{name}/views/{view}",
    operation_id="delete_network_view",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=schemas.build_problem_responses(404, 412, 422, 500, 503),
    tags=["views"],
    description=(
        "Delete the view. Refused for the network's only one, and, with `If-Match`, "
        "unless the view is at that revision."
    ),
)
def delete_network_view(
    project: ProjectSegment,
    name: NetworkNameSegment,
    view: ViewSegment,
    projects: ProjectsDep,
    if_match: RevisionIfMatch = None,
) -> None:
    projects.get(project).get_views(name).delete(view, expected_revision=if_match)


JSON_MEDIA_TYPE = "application/json"


@router.get(
    "/projects/{project}/networks/{name}/series",
    operation_id="get_network_series",
    response_model=schemas.NetworkSeries,
    responses={**schemas.build_problem_responses(404, 422, 500, 503), **_NOT_MODIFIED},
    tags=["networks"],
    description=(
        "The network's input series, keyed as the PATCH takes them, with the timesteps "
        "they are aligned to. `type`, `attribute` and `component` each narrow the read and "
        "may be repeated; `offset` and `limit` take a window of the timesteps by index. "
        "The ETag is a digest of the version and of every narrowing parameter, so poll "
        "with `If-None-Match`, which answers 304 while the body would not change."
    ),
)
def get_network_series(
    project: ProjectSegment,
    name: NetworkNameSegment,
    request: Request,
    projects: ProjectsDep,
    coordinate: CoordinateQuery,
    version: VersionQuery = None,
    component_type: Annotated[list[str] | None, Query(alias="type")] = None,
    attribute: Annotated[list[str] | None, Query()] = None,
    component: Annotated[list[str] | None, Query()] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int | None, Query(ge=1)] = None,
    if_none_match: IfNoneMatch = None,
) -> Response:
    """Streamed: DuckDB writes the values as JSON text, so none becomes a Python float."""
    _validate_one_label_for_each_dimension(attribute or (), coordinate, ("query", "attribute"))
    holder = projects.get(project)
    wanted = _SeriesRequest.build(
        _INPUT_SERIES, component_type, attribute, component, offset, limit, coordinate
    )
    cache_control = _build_cache_control(holder, version)
    unchanged = _find_unchanged_series_response(
        partial(holder.get_network_record, name, version_id=version),
        wanted,
        if_none_match,
        cache_control,
    )
    if unchanged is not None:
        return unchanged
    read = holder.read_series(
        name,
        version_id=version,
        url_tokens=component_type or (),
        attributes=attribute or (),
        component_names=component or (),
        offset=offset,
        limit=limit,
        staging_id=get_correlation_id(request),
        coordinates=coordinate,
    )
    return _build_series_json_response(
        read,
        read.iterate_json(),
        _build_series_etag(read.record, wanted),
        if_none_match,
        cache_control=cache_control,
    )


_IMMUTABLE = "private, max-age=31536000, immutable"

_NO_CACHE = "no-cache"


def _build_cache_control(holder: Project, version: VersionId | None) -> str:
    """The policy a series read answers, on its 200 and on its 304 alike. A cache replaces
    the headers it stored with the 304's, so a 304 that said ``no-cache`` would take the
    immutable policy off every later read of a named version."""
    if holder.has_unique_version_ids and version not in (None, VersionId.LATEST):
        return _IMMUTABLE
    return _NO_CACHE


_INPUT_SERIES = "inputs"

_OUTPUT_SERIES = "outputs"

_INPUT_SERIES_INDEX = f"{_INPUT_SERIES}:index"

_INPUT_SERIES_ITEM = f"{_INPUT_SERIES}:item"

_OUTPUT_SERIES_INDEX = f"{_OUTPUT_SERIES}:index"

_OUTPUT_SERIES_ITEM = f"{_OUTPUT_SERIES}:item"


class _SeriesRequest(NamedTuple):
    """Every request value a series read's body moves with, so one object digests them
    all. ``kind`` names the shape of the body, so the six reads of one version, which
    answer values, lengths and one series, never digest the same."""

    kind: str
    url_tokens: tuple[str, ...] = ()
    attributes: tuple[str, ...] = ()
    component_names: tuple[str, ...] = ()
    offset: int = 0
    limit: int | None = None
    coordinates: tuple[tuple[str, str], ...] = ()

    @classmethod
    def build(
        cls,
        kind: str,
        url_tokens: Sequence[str] | None = None,
        attributes: Sequence[str] | None = None,
        component_names: Sequence[str] | None = None,
        offset: int = 0,
        limit: int | None = None,
        coordinates: Mapping[str, str] | None = None,
    ) -> _SeriesRequest:
        return cls(
            kind,
            tuple(url_tokens or ()),
            tuple(attributes or ()),
            tuple(component_names or ()),
            offset,
            limit,
            tuple(sorted((coordinates or {}).items())),
        )

    @property
    def are_outputs(self) -> bool:
        return self.kind.startswith(_OUTPUT_SERIES)

    @property
    def digest_parts(self) -> list[str]:
        return [
            self.kind,
            str(self.offset),
            str(self.limit),
            *_build_digest_parts(self.url_tokens),
            *_build_digest_parts(self.attributes),
            *_build_digest_parts(self.component_names),
            *_build_coordinate_parts(dict(self.coordinates)),
        ]


def _build_series_etag(record: NetworkRecord, wanted: _SeriesRequest) -> str:
    """The framework joins the version, because the body keys each series by the url token
    the framework gives its type, and leaves out a series of a type it does not declare."""
    revision = get_framework_or_fallback(record.framework_name).revision
    return _build_etag(
        _hash_revisions([build_version_revision(record), revision, *wanted.digest_parts])
    )


def _build_item_request(
    kind: str, item: SeriesItem, offset: int, limit: int | None, coordinates: Mapping[str, str]
) -> _SeriesRequest:
    return _SeriesRequest.build(
        kind,
        [item.url_token],
        [item.attribute],
        [item.component_name],
        offset,
        limit,
        coordinates,
    )


def _find_unchanged_series_response(
    read_record: Callable[[], NetworkRecord],
    wanted: _SeriesRequest,
    if_none_match: str | None,
    cache_control: str,
) -> Response | None:
    """The 304 a conditional series read answers, and None where the read must run. An
    unconditional read reads no record here, so it pays nothing for this.

    A ``*`` runs the read rather than answering here, because the checks that refuse an
    unsolved version and a series the version does not hold run inside it. The read that
    holds a representation answers 304 where it builds its body. A read of the outputs of
    a version that holds no result runs too, so it says that before anything else.

    Raises what ``validate_series_read_labels`` raises, before a 304, so a read the labels
    refuse is never answered as unchanged.
    """
    if if_none_match is None or _is_any_tag_offered(if_none_match):
        return None
    record = read_record()
    if wanted.are_outputs and record.version.status is not NetworkStatus.SUCCEEDED:
        return None
    etag = _build_series_etag(record, wanted)
    if not _is_unchanged(etag, if_none_match):
        return None
    validate_series_read_labels(
        record,
        wanted.url_tokens,
        wanted.attributes,
        dict(wanted.coordinates),
        are_outputs=wanted.are_outputs,
    )
    return _build_not_modified(etag, cache_control)


def _read_record_of_every_result(
    holder: Project, name: str, version: VersionId | None, coordinates: Mapping[str, str]
) -> NetworkRecord:
    """The record of the version a read of every output series answers, read before the
    series so that a read the labels refuse stages none of them. Raises what
    ``validate_result_labels`` raises. A version that holds no result is not checked: the
    read says that it is not solved."""
    record = holder.get_network_record(name, version_id=version)
    if record.version.status is NetworkStatus.SUCCEEDED:
        validate_result_labels(coordinates, record.dimensions)
    return record


def _build_series_json_response(
    read: NetworkSeriesRead,
    body: Generator[bytes],
    etag: str,
    if_none_match: str | None = None,
    *,
    cache_control: str = _NO_CACHE,
) -> Response:
    """The body, or the 304 a ``*`` asks for now that the read has shown a representation."""
    # Taken here, while a failing query can still answer its problem status: once the
    # StreamingResponse starts, it has sent 200. A ``*`` waits for it too, so a read that
    # cannot answer a body answers that problem rather than 304.
    first_chunk = next(body)
    if _is_any_tag_offered(if_none_match):
        # The body holds its DuckDB connection open over that first chunk, and the
        # connection holds the staged parquet, which Windows cannot remove while it is
        # open. Closing the body first ends the connection and runs the body's own discard.
        body.close()
        read.discard()
        return _build_not_modified(etag, cache_control)
    return StreamingResponse(
        itertools.chain((first_chunk,), body),
        media_type=JSON_MEDIA_TYPE,
        headers=_build_validators(etag, cache_control),
        # A response that never starts never runs the iterator's own discard.
        background=BackgroundTask(read.discard),
    )


@router.get(
    "/projects/{project}/networks/{name}/series:index",
    operation_id="get_network_series_index",
    response_model=schemas.NetworkSeriesIndex,
    responses={**schemas.build_problem_responses(404, 422, 500, 503), **_NOT_MODIFIED},
    tags=["networks"],
    description=(
        "Which input series the network holds and how long each is, keyed as the series "
        "read keys them, without reading any value. `type`, `attribute` and `component` "
        "narrow it as they narrow the read. The ETag is a digest of the version and of "
        "every narrowing parameter, so poll with `If-None-Match`."
    ),
)
def get_network_series_index(
    project: ProjectSegment,
    name: NetworkNameSegment,
    response: Response,
    projects: ProjectsDep,
    coordinate: CoordinateQuery,
    version: VersionQuery = None,
    component_type: Annotated[list[str] | None, Query(alias="type")] = None,
    attribute: Annotated[list[str] | None, Query()] = None,
    component: Annotated[list[str] | None, Query()] = None,
    if_none_match: IfNoneMatch = None,
) -> schemas.NetworkSeriesIndex | Response:
    _validate_one_label_for_each_dimension(attribute or (), coordinate, ("query", "attribute"))
    holder = projects.get(project)
    wanted = _SeriesRequest.build(
        _INPUT_SERIES_INDEX, component_type, attribute, component, coordinates=coordinate
    )
    cache_control = _build_cache_control(holder, version)
    unchanged = _find_unchanged_series_response(
        partial(holder.get_network_record, name, version_id=version),
        wanted,
        if_none_match,
        cache_control,
    )
    if unchanged is not None:
        return unchanged
    index = holder.get_series_index(
        name,
        version_id=version,
        url_tokens=component_type or (),
        attributes=attribute or (),
        component_names=component or (),
        coordinates=coordinate,
    )
    return _build_series_index_resource(
        index,
        response,
        _build_series_etag(index.record, wanted),
        if_none_match,
        cache_control=cache_control,
    )


def _build_series_index_resource(
    index: SeriesIndex,
    response: Response,
    etag: str,
    if_none_match: str | None = None,
    *,
    cache_control: str = _NO_CACHE,
) -> schemas.NetworkSeriesIndex | Response:
    """The body, or the 304 a ``*`` asks for now that the read has shown a representation."""
    if _is_any_tag_offered(if_none_match):
        return _build_not_modified(etag, cache_control)
    version_id = index.record.version.version_id
    response.headers.update(_build_validators(etag, cache_control))
    return schemas.NetworkSeriesIndex(
        version_id=version_id,
        series=_build_lengths_by_token(
            index.series, ComponentTypeSpellings.build_for_framework(index.record.framework_name)
        ),
    )


CSV_MEDIA_TYPE = "text/csv"


@router.post(
    "/projects/{project}/networks/{name}/series:csv",
    operation_id="get_network_series_csv",
    responses={
        200: {"content": {CSV_MEDIA_TYPE: {"schema": {"type": "string", "format": "binary"}}}},
        **schemas.build_problem_responses(404, 422, 500, 503),
    },
    response_class=StreamingResponse,
    tags=["networks"],
    description=(
        "One attribute's input series across the components named, at the version named, "
        "as a CSV attachment: a time column, then a column for each component, in the "
        "order named, empty where it holds no series. A POST because a set of names does "
        "not fit in a URL; nothing is written."
    ),
)
def get_network_series_csv(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.SeriesCsvSelection,
    request: Request,
    projects: ProjectsDep,
) -> StreamingResponse:
    """Streamed: DuckDB writes the values as text, a block of rows at a time."""
    _validate_one_label_for_each_dimension(
        [body.attribute], body.coordinates, ("body", "attribute")
    )
    written = projects.get(project).read_series_csv(
        name,
        url_token=body.type,
        attribute=body.attribute,
        component_names=body.components,
        version_id=VersionId(body.version),
        staging_id=get_correlation_id(request),
        coordinates=body.coordinates,
    )
    return _build_series_csv_response(written, body)


def _build_series_csv_response(
    written: WideSeriesCsv, body: schemas.SeriesCsvSelection
) -> StreamingResponse:
    chunks = written.iterate_csv()
    # Taken here, while a failing query can still answer its problem status: once the
    # StreamingResponse starts, it has sent 200.
    first_chunk = next(chunks)
    return StreamingResponse(
        itertools.chain((first_chunk,), chunks),
        media_type=CSV_MEDIA_TYPE,
        headers={
            "Content-Disposition": _build_attachment_disposition(
                f"{body.type}-{body.attribute}.csv"
            ),
            "ETag": f'"{written.version_id}"',
        },
        # A response that never starts never runs the iterator's own discard.
        background=BackgroundTask(written.discard),
    )


def _build_attachment_disposition(file_name: str) -> str:
    """As Starlette's ``FileResponse`` writes it: a name a header cannot carry as it is
    goes percent-encoded under ``filename*``."""
    quoted = quote(file_name)
    if quoted != file_name:
        return f"attachment; filename*=utf-8''{quoted}"
    return f'attachment; filename="{file_name}"'


def _build_lengths_by_token(
    held: Iterable[HeldSeries], spellings: ComponentTypeSpellings
) -> schemas.SeriesLengthsByType:
    """A component type the framework does not declare has no url token, so its series
    are left out, as the read leaves them out."""
    nested: schemas.SeriesLengthsByType = {}
    for (component_type, component_name, attribute), length in sorted(held):
        declared = spellings.find_declared_type(component_type)
        if declared is None:
            continue
        by_attribute = nested.setdefault(declared.url_token, {})
        by_attribute.setdefault(attribute, {})[component_name] = length
    return nested


@router.patch(
    "/projects/{project}/networks/{name}/series",
    operation_id="update_network_series",
    response_model=schemas.NetworkSeriesWrite,
    responses=schemas.build_problem_responses(404, 409, 412, 415, 422, 500, 503),
    tags=["networks"],
    description=(
        "Name only the series you want to change. A series the body does not name is "
        "carried forward unchanged, which is why this is PATCH and not PUT. An empty "
        "array or null removes that attribute's series from that component, and "
        "nothing else removes one. The results of the previous version are dropped, "
        "as they are for any other edit. Each named series is reported as changed or "
        "unchanged against the values held; a change where nothing changed saves no "
        "version and answers the current one with `created` false."
    ),
    # Stated here because the route reads the body as bytes rather than as a model, so
    # FastAPI has nothing to describe it from.
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {JSON_MEDIA_TYPE: {"schema": {"$ref": "#/components/schemas/SeriesPatch"}}},
        }
    },
)
async def update_network_series(
    project: ProjectSegment,
    name: NetworkNameSegment,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
    title: VersionTitleQuery = None,
    description: VersionDescriptionQuery = None,
) -> schemas.NetworkSeriesWrite:
    """The body is streamed as bytes and never parsed here: DuckDB is what reads it, so
    no number in it becomes a Python float on the way to storage, and the body is never
    held whole.

    The warehouse write blocks, so it goes to a thread rather than the event loop.
    """
    _validate_media_type(request)
    body = _iterate_chunks_on_the_loop(request.stream(), asyncio.get_running_loop())
    written = await asyncio.to_thread(
        _write_the_version,
        projects,
        project,
        name,
        body,
        request,
        if_match,
        title or "update series",
        _build_version_description(description, request),
    )
    _set_etag(response, written.version.version_id)
    return _build_series_write(written)


def _build_series_write(written: SeriesWriteSummary) -> schemas.NetworkSeriesWrite:
    return schemas.NetworkSeriesWrite(
        **_build_version_resource(written.version).model_dump(),
        created=written.created,
        changed=[_build_series_ref(item) for item in written.changed],
        unchanged=[_build_series_ref(item) for item in written.unchanged],
    )


def _build_series_ref(item: SeriesItem) -> schemas.SeriesRef:
    return schemas.SeriesRef(
        type=item.url_token, attribute=item.attribute, component=item.component_name
    )


SERIES_ITEM_PATH = (
    "/projects/{project}/networks/{name}/series/{type}/{attribute}/{component_name:name_path}"
)


@router.get(
    SERIES_ITEM_PATH,
    operation_id="get_network_series_item",
    response_model=schemas.NetworkSeriesItem,
    responses={**schemas.build_problem_responses(404, 422, 500, 503), **_NOT_MODIFIED},
    tags=["networks"],
    description=(
        "One input series, by the url token of its component's type, its attribute and "
        "its component's name, with the timesteps it is aligned to. The name is the rest "
        "of the path, so a name holding a slash is read with the slash left in. `offset` "
        "and `limit` take a window of the timesteps by index. The ETag is a digest of the "
        "version and of the window, so poll with `If-None-Match`."
    ),
)
def get_network_series_item(
    project: ProjectSegment,
    name: NetworkNameSegment,
    component_type: ComponentTypeSegment,
    attribute: SeriesAttributeSegment,
    component_name: ComponentNameSegment,
    request: Request,
    projects: ProjectsDep,
    coordinate: CoordinateQuery,
    version: VersionQuery = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int | None, Query(ge=1)] = None,
    if_none_match: IfNoneMatch = None,
) -> Response:
    _validate_one_label_for_each_dimension([attribute], coordinate, ("path", "attribute"))
    holder = projects.get(project)
    wanted = _build_item_request(
        _INPUT_SERIES_ITEM,
        SeriesItem(component_type, attribute, component_name),
        offset,
        limit,
        coordinate,
    )
    cache_control = _build_cache_control(holder, version)
    unchanged = _find_unchanged_series_response(
        partial(holder.get_network_record, name, version_id=version),
        wanted,
        if_none_match,
        cache_control,
    )
    if unchanged is not None:
        return unchanged
    with _name_a_missing_path_type():
        read = holder.read_series_item(
            name,
            SeriesItem(component_type, attribute, component_name),
            version_id=version,
            offset=offset,
            limit=limit,
            staging_id=get_correlation_id(request),
            coordinates=coordinate,
        )
        return _build_series_json_response(
            read,
            read.iterate_item_json(),
            _build_series_etag(read.record, wanted),
            if_none_match,
            cache_control=cache_control,
        )


@router.put(
    SERIES_ITEM_PATH,
    operation_id="write_network_series_item",
    response_model=schemas.NetworkSeriesWrite,
    responses=schemas.build_problem_responses(404, 409, 412, 415, 422, 500, 503),
    tags=["networks"],
    description=(
        "Replace one input series whole, or set it where the component holds none, saving "
        "a new version. A write of the values already held saves none, answers the "
        "current version and reports `created` false, with the series under `unchanged`. "
        "The results of the previous version are dropped, as they are "
        "for any other edit."
    ),
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {JSON_MEDIA_TYPE: {"schema": {"$ref": "#/components/schemas/SeriesValues"}}},
        }
    },
)
async def write_network_series_item(
    project: ProjectSegment,
    name: NetworkNameSegment,
    component_type: ComponentTypeSegment,
    attribute: SeriesAttributeSegment,
    component_name: ComponentNameSegment,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
    title: VersionTitleQuery = None,
    description: VersionDescriptionQuery = None,
) -> schemas.NetworkSeriesWrite:
    """Read as bytes, as ``update_network_series`` reads its body."""
    _validate_media_type(request)
    body = _iterate_chunks_on_the_loop(request.stream(), asyncio.get_running_loop())
    item = SeriesItem(component_type, attribute, component_name)
    with _name_a_missing_path_type():
        written = await asyncio.to_thread(
            _write_the_version,
            projects,
            project,
            name,
            body,
            request,
            if_match,
            title or f"update series {_describe_series_item(item)}",
            _build_version_description(description, request),
            item,
        )
    _set_etag(response, written.version.version_id)
    return _build_series_write(written)


@router.delete(
    SERIES_ITEM_PATH,
    operation_id="delete_network_series_item",
    response_model=schemas.NetworkVersion,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 500, 503),
    tags=["networks"],
    description=(
        "Remove one input series, saving a new version. The attribute is left unset, "
        "not back at a static value; set one with an update in a components batch."
    ),
)
def delete_network_series_item(
    project: ProjectSegment,
    name: NetworkNameSegment,
    component_type: ComponentTypeSegment,
    attribute: SeriesAttributeSegment,
    component_name: ComponentNameSegment,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
    title: VersionTitleQuery = None,
    description: VersionDescriptionQuery = None,
) -> schemas.NetworkVersion:
    item = SeriesItem(component_type, attribute, component_name)
    with _name_a_missing_path_type(), _validate_if_match(if_match):
        info = projects.get(project).delete_series_item(
            name,
            item,
            title=title or f"delete series {_describe_series_item(item)}",
            description=_build_version_description(description, request),
            staging_id=get_correlation_id(request),
            expected_version_id=if_match,
        )
    _set_etag(response, info.version_id)
    return _build_version_resource(info)


def _describe_series_item(item: SeriesItem) -> str:
    return f"{item.url_token} {item.component_name} {item.attribute}"


def _validate_media_type(request: Request, wanted: str = JSON_MEDIA_TYPE) -> None:
    given = request.headers.get("content-type", "")
    # A client may add parameters, as `application/json; charset=utf-8`.
    if given.split(";")[0].strip().lower() != wanted:
        raise UnsupportedMediaTypeError(given, wanted)


def _iterate_chunks_on_the_loop(
    chunks: AsyncIterator[bytes], loop: asyncio.AbstractEventLoop
) -> Iterator[bytes]:
    """Iterated on the worker thread; each chunk is awaited on ``loop``, which owns the
    request."""
    while True:
        chunk = asyncio.run_coroutine_threadsafe(_read_next(chunks), loop).result()
        if chunk is None:
            return
        if chunk:
            yield chunk


async def _read_next(chunks: AsyncIterator[bytes]) -> bytes | None:
    return await anext(chunks, None)


def _write_the_version(
    projects: ProjectFactory,
    project: str,
    name: str,
    body: Iterator[bytes],
    request: Request,
    if_match: VersionId | None,
    title: str,
    description: str,
    item: SeriesItem | None = None,
) -> SeriesWriteSummary:
    holder = projects.get(project)
    with _validate_if_match(if_match):
        return holder.write_series(
            name,
            body,
            item=item,
            title=title,
            description=description,
            staging_id=get_correlation_id(request),
            expected_version_id=if_match,
        )


@router.get(
    "/projects/{project}/networks/{name}/versions",
    operation_id="list_network_versions",
    response_model=schemas.NetworkVersionPage,
    responses=schemas.build_problem_responses(404, 422),
    tags=["networks"],
    description=(
        "The network's versions, oldest first, narrowed by whichever filters are given. "
        "The filters AND together."
    ),
)
def list_network_versions(
    project: ProjectSegment,
    name: NetworkNameSegment,
    projects: ProjectsDep,
    solved: bool | None = None,
    status_filter: Annotated[NetworkStatus | None, Query(alias="status")] = None,
    run_id: str | None = None,
    parent_version_id: str | None = None,
) -> schemas.NetworkVersionPage:
    history = projects.get(project).list_versions(
        name,
        solved=solved,
        status=status_filter,
        run_id=run_id,
        parent_version_id=None if parent_version_id is None else VersionId(parent_version_id),
    )
    return schemas.NetworkVersionPage(
        items=[_build_version_resource(version) for version in history],
    )


@router.get(
    "/projects/{project}/networks/{name}/versions/{version_id}",
    operation_id="get_network_version",
    response_model=schemas.NetworkVersion,
    responses=schemas.build_problem_responses(404, 500, 503),
    tags=["networks"],
)
def get_network_version(
    project: ProjectSegment,
    name: NetworkNameSegment,
    version_id: VersionIdSegment,
    projects: ProjectsDep,
) -> schemas.NetworkVersion:
    holder = projects.get(project)
    record = holder.get_network_record(name, version_id=VersionId(version_id))
    return _build_version_resource(record.version)


@router.get(
    "/projects/{project}/networks/{name}/versions:compare",
    operation_id="compare_network_versions",
    response_model=schemas.NetworkVersionComparison,
    responses=schemas.build_problem_responses(404, 422, 500, 503),
    tags=["networks"],
    description=(
        "What differs between two versions of the network, whichever derives from which: "
        "components added, removed and changed field by field, the time axis, the "
        "description, the custom constraints by name, and the input series by identity "
        "and length. No series' values are read."
    ),
)
def compare_network_versions(
    project: ProjectSegment,
    name: NetworkNameSegment,
    projects: ProjectsDep,
    from_version: Annotated[str, Query(alias="from", min_length=1)],
    to_version: Annotated[str, Query(alias="to", min_length=1)],
) -> schemas.NetworkVersionComparison:
    comparison = projects.get(project).compare_versions(
        name, VersionId(from_version), VersionId(to_version)
    )
    return _build_comparison_resource(comparison)


@router.post(
    "/projects/{project}/networks/{name}/versions/{version_id}:restore",
    operation_id="restore_network_version",
    response_model=schemas.NetworkVersion,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 500, 503),
    tags=["networks"],
    description=(
        "Save the version's content as a new version on top of the current one, with its "
        "results dropped, so the network reports not_run. History is kept. Restoring the "
        "current version writes nothing and answers it, whatever If-Match says."
    ),
)
def restore_network_version(
    project: ProjectSegment,
    name: NetworkNameSegment,
    version_id: VersionIdSegment,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    body: Annotated[schemas.VersionRestore | None, RequestBody()] = None,
    if_match: IfMatch = None,
) -> schemas.NetworkVersion:
    restore = body or schemas.VersionRestore()
    with _validate_if_match(if_match):
        info = projects.get(project).restore_version(
            name,
            VersionId(version_id),
            title=restore.title,
            description=_build_version_description(restore.description, request),
            expected_version_id=if_match,
        )
    _set_etag(response, info.version_id)
    return _build_version_resource(info)


def _build_comparison_resource(comparison: VersionComparison) -> schemas.NetworkVersionComparison:
    components = {
        token: schemas.ComponentTypeComparison(
            added=[_build_compared_component(component) for component in compared.added],
            removed=[_build_compared_component(component) for component in compared.removed],
            changed=[
                schemas.ChangedComponent(
                    name=component.name,
                    fields=[_build_field_change(change) for change in component.fields],
                )
                for component in compared.changed
            ],
        )
        for token, compared in comparison.components.items()
    }
    return schemas.NetworkVersionComparison(
        from_version=_build_version_resource(comparison.from_record.version),
        to_version=_build_version_resource(comparison.to_record.version),
        timesteps=schemas.TimestepsComparison(
            changed=comparison.has_changed_timesteps,
            from_timesteps=_build_timesteps_summary(comparison.from_record.timesteps),
            to_timesteps=_build_timesteps_summary(comparison.to_record.timesteps),
        ),
        description=schemas.DescriptionComparison(
            changed=comparison.has_changed_description,
            from_description=comparison.from_record.description,
            to_description=comparison.to_record.description,
        ),
        components=components,
        series=_build_series_comparison(comparison.series),
        constraints=_build_constraint_comparison(comparison.constraints),
        derived_values=_build_derived_value_comparison(comparison.derived_values),
        snapshot_weightings=_build_snapshot_weightings_comparison(comparison.snapshot_weightings),
        summary=schemas.ComparisonSummary(
            added=sum(len(compared.added) for compared in components.values()),
            removed=sum(len(compared.removed) for compared in components.values()),
            changed=sum(len(compared.changed) for compared in components.values()),
        ),
    )


def _build_field_change(change: FieldChange) -> schemas.FieldChange:
    return schemas.FieldChange(
        field=change.field, from_value=change.from_value, to_value=change.to_value
    )


def _build_constraint_comparison(compared: ConstraintComparison) -> schemas.ConstraintComparison:
    return schemas.ConstraintComparison(
        added=[_build_constraint_resource(constraint) for constraint in compared.added],
        removed=[_build_constraint_resource(constraint) for constraint in compared.removed],
        changed=[
            schemas.ChangedConstraint(
                name=changed.name,
                fields=[_build_field_change(change) for change in changed.fields],
            )
            for changed in compared.changed
        ],
    )


def _build_derived_value_comparison(
    compared: DerivedValueComparison,
) -> schemas.DerivedValueComparison:
    return schemas.DerivedValueComparison(
        added=[_build_derived_value_resource(held) for held in compared.added],
        removed=[_build_derived_value_resource(held) for held in compared.removed],
        changed=[
            schemas.ChangedDerivedValue(
                name=changed.name,
                fields=[_build_field_change(change) for change in changed.fields],
            )
            for changed in compared.changed
        ],
    )


def _build_snapshot_weightings_comparison(
    compared: SnapshotWeightingsComparison,
) -> schemas.SnapshotWeightingsComparison:
    return schemas.SnapshotWeightingsComparison(
        changed=compared.changed,
        weightings=[
            schemas.ComparedWeighting(
                name=weighting.name,
                changed=weighting.changed,
                from_summary=_build_weighting_summary(weighting.from_summary),
                to_summary=_build_weighting_summary(weighting.to_summary),
            )
            for weighting in compared.weightings
        ],
    )


def _build_weighting_summary(summary: WeightingSummary) -> schemas.WeightingSummary:
    return schemas.WeightingSummary(
        values=[
            schemas.WeightingValue(value=held.value, snapshots=held.snapshots)
            for held in summary.values
        ],
        other_snapshots=summary.other_snapshots,
    )


def _build_compared_component(component: ComparedComponent) -> schemas.ComparedComponent:
    return schemas.ComparedComponent(name=component.name, body=dict(component.body))


def _build_timesteps_summary(timesteps: tuple[str, ...]) -> schemas.TimestepsSummary:
    return schemas.TimestepsSummary(
        count=len(timesteps),
        first=timesteps[0] if timesteps else None,
        last=timesteps[-1] if timesteps else None,
    )


def _build_series_comparison(series: SeriesComparison) -> schemas.SeriesComparison:
    return schemas.SeriesComparison(
        added=[_build_compared_series(compared) for compared in series.added],
        removed=[_build_compared_series(compared) for compared in series.removed],
        changed=[
            schemas.ChangedSeries(
                type=changed.item.url_token,
                attribute=changed.item.attribute,
                component=changed.item.component_name,
                from_length=changed.from_length,
                to_length=changed.to_length,
            )
            for changed in series.changed
        ],
    )


def _build_compared_series(compared: ComparedSeries) -> schemas.ComparedSeries:
    return schemas.ComparedSeries(
        type=compared.item.url_token,
        attribute=compared.item.attribute,
        component=compared.item.component_name,
        length=compared.length,
    )


def _build_authoring_step(step: AuthoringStep | None) -> schemas.AuthoringStep | None:
    if step is None:
        return None
    return schemas.AuthoringStep(workflow_run_id=step.workflow_run_id, step_key=step.step_key)


def _build_version_resource(info: VersionInfo) -> schemas.NetworkVersion:
    return schemas.NetworkVersion(
        version_id=info.version_id,
        version_number=info.version_number,
        title=info.title,
        description=info.description,
        created_at=info.created_at,
        parent_version_id=info.parent_version_id,
        authoring_run_id=info.authoring_run_id,
        restored_from=info.restored_from,
        status=info.status,
        copied_from=None if info.copied_from is None else _build_copied_from(info.copied_from),
        authoring_step=_build_authoring_step(info.authoring_step),
    )


def _build_copied_from(source: CopiedFrom) -> schemas.CopiedFrom:
    return schemas.CopiedFrom(
        project=serialize_project_name(source.project),
        network=source.network,
        version_id=source.version_id,
    )


def _find_results_run_id(metadata: Mapping[str, MetadataValue]) -> str | None:
    held = metadata.get(RESULTS_RUN_ID)
    return held if isinstance(held, str) else None


def _build_network_resource(record: NetworkRecord) -> schemas.Network:
    return schemas.Network(
        project=serialize_project_name(record.key.project),
        name=record.key.name,
        framework=record.framework_name,
        created_at=record.created_at,
        updated_at=record.version.created_at,
        version_id=record.version.version_id,
        status=record.version.status,
        metadata=dict(record.metadata),
        results_run_id=_find_results_run_id(record.metadata),
        timesteps=list(record.timesteps),
        description=record.description,
        constraints=[_build_constraint_resource(held) for held in record.constraints],
        derived_values=[_build_derived_value_resource(held) for held in record.derived_values],
        component_counts=_count_components_by_url_token(
            record.framework_name, record.component_counts
        ),
        dimensions=[
            schemas.NetworkDimension.model_validate(held, from_attributes=True)
            for held in record.dimensions
        ],
    )


_UNFINISHED_RUN_STATUS_BY_JOB_STATUS = {
    JobStatus.SUBMITTED: schemas.UnfinishedRunStatus.QUEUED,
    JobStatus.RUNNING: schemas.UnfinishedRunStatus.RUNNING,
}


def _build_network_summary(
    summary: NetworkSummary, unfinished_run_status: schemas.UnfinishedRunStatus | None
) -> schemas.NetworkSummary:
    return schemas.NetworkSummary(
        project=serialize_project_name(summary.key.project),
        name=summary.key.name,
        framework=summary.framework_name,
        created_at=summary.created_at,
        updated_at=summary.updated_at,
        version_id=summary.version_id,
        status=summary.status,
        unfinished_run_status=unfinished_run_status,
        component_counts=_count_components_by_url_token(
            summary.framework_name, summary.component_counts
        ),
        snapshot_count=summary.snapshot_count,
    )


def _build_custom_constraint(sent: schemas.Constraint) -> CustomConstraint:
    return CustomConstraint.model_validate(sent.model_dump())


def _build_constraint_resource(constraint: CustomConstraint) -> schemas.Constraint:
    return schemas.Constraint.model_validate(constraint.model_dump())


def _build_derived_value_resource(held: DerivedValue) -> schemas.DerivedValue:
    return schemas.DerivedValue.model_validate(held.model_dump())


def _count_components_by_url_token(
    framework_name: str, component_counts: dict[str, int]
) -> dict[str, int]:
    spellings = ComponentTypeSpellings.find_for_framework(framework_name)
    if spellings is None:
        return {}
    return spellings.count_by_url_token(component_counts)


# -- components --------------------------------------------------------------


class _JsonBodyRoute(APIRoute):
    """Refuses a body that is not JSON before FastAPI decodes it, which it does ahead of
    any dependency."""

    @override
    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def run_validated_handler(request: Request) -> Response:
            _validate_media_type(request)
            return await handler(request)

        return run_validated_handler


def create_component(
    project: ProjectSegment,
    name: NetworkNameSegment,
    component_type: ComponentTypeSegment,
    body: schemas.ComponentCreate,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
) -> schemas.ComponentWrite:
    validate_component_name(body.name)
    validate_no_series(body.attributes, f"{body.component_type} {body.name!r}")
    holder = projects.get(project)
    read = _get_batch_read(holder, name)
    declared = _get_path_component_type(read.spellings, component_type)
    _validate_component_type_matches(declared, body.component_type)
    with _validate_if_match(if_match), _locate_the_item_refusal(if_match):
        outcome = holder.update_components_from_edits(
            name,
            [
                ComponentEdit(
                    kind=ComponentEditKind.CREATE,
                    component_type=declared.name,
                    name=body.name,
                    attributes=dict(body.attributes),
                    refused_attributes=tuple(list_numbers_json_cannot_carry(body.attributes)),
                )
            ],
            title=f"add {component_type} {body.name}",
            description=build_request_note(request),
            expected_version_id=if_match,
        )
    _set_etag(response, outcome.version_id)
    response.headers["Location"] = _build_path(
        "projects",
        serialize_project_name(project),
        "networks",
        name,
        "components",
        component_type,
        body.name,
    )
    return _build_component_write(outcome, read.spellings)


router.add_api_route(
    "/projects/{project}/networks/{name}/components/{type}",
    create_component,
    methods=["POST"],
    operation_id="create_component",
    status_code=status.HTTP_201_CREATED,
    response_model=schemas.ComponentWrite,
    responses=schemas.build_problem_responses(404, 409, 412, 415, 422, 503),
    tags=["components"],
    description="Append one component to the network and save a new version.",
    route_class_override=_JsonBodyRoute,
)


@router.delete(
    "/projects/{project}/networks/{name}/components/{type}/{component_name:name_path}",
    operation_id="delete_component",
    response_model=schemas.ComponentWrite,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 503),
    tags=["components"],
    description=(
        "Delete one component, saving a new version. Without cascade=true, refused while a "
        "required reference names it; with it, every component that requires it, directly "
        "or through another, is deleted in the same version. An advisory reference that "
        "would name nothing is reported as a warning."
    ),
)
def delete_component(
    project: ProjectSegment,
    name: NetworkNameSegment,
    component_type: ComponentTypeSegment,
    component_name: ComponentNameSegment,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
    cascade: bool = False,
) -> schemas.ComponentWrite:
    holder = projects.get(project)
    read = _get_batch_read(holder, name)
    declared = _get_path_component_type(read.spellings, component_type)
    # Before any refusal that depends on the network's content: a client that read an older
    # version may no longer see that refusal after re-reading.
    _validate_the_if_match_is_current(read.version_id, if_match)
    with _validate_if_match(if_match), _locate_the_item_refusal(if_match):
        applied = holder.build_components_change_from_edits(
            name,
            [
                ComponentEdit(
                    kind=ComponentEditKind.DELETE,
                    component_type=declared.name,
                    name=component_name,
                    removes_dependents=cascade,
                )
            ],
        )
        info = holder.update_components(
            name,
            applied.change,
            title=_build_delete_title(component_type, component_name, len(applied.removed) - 1),
            description=build_request_note(request),
            parent_version_id=applied.read_version_id,
            expected_version_id=if_match,
        )
    _set_etag(response, info.version_id)
    return _build_write_of_the_removed(applied, info.version_id, read.spellings)


def _build_component_write(
    outcome: ComponentEditOutcome, spellings: ComponentTypeSpellings
) -> schemas.ComponentWrite:
    written = next((body for body in outcome.components if body is not None), None)
    return schemas.ComponentWrite(
        version_id=outcome.version_id,
        component=None if written is None else _build_written_body(written, spellings),
        warnings=[_build_write_warning(warning) for warning in outcome.warnings],
        removed=[
            schemas.RemovedComponent(
                type=spellings.get_declared_type(key.component_type).url_token, name=key.name
            )
            for key in outcome.removed
        ],
    )


def _build_write_of_the_removed(
    applied: ComponentEditsToWrite, version_id: str, spellings: ComponentTypeSpellings
) -> schemas.ComponentWrite:
    return schemas.ComponentWrite(
        version_id=version_id,
        component=None,
        warnings=[_build_write_warning(warning) for warning in applied.warnings],
        removed=[
            schemas.RemovedComponent(
                type=spellings.get_declared_type(key.component_type).url_token, name=key.name
            )
            for key in applied.removed
        ],
    )


def _build_removed_component(
    component_type: str, component_name: str, spellings: ComponentTypeSpellings
) -> schemas.RemovedComponent:
    return schemas.RemovedComponent(
        type=spellings.get_declared_type(component_type).url_token, name=component_name
    )


def _build_delete_title(url_token: str, component_name: str, referrers: int) -> str:
    title = f"delete {url_token} {component_name}"
    if not referrers:
        return title
    return f"{title} and {referrers} referrer{'' if referrers == 1 else 's'}"


@router.get(
    "/projects/{project}/networks/{name}/components:referrers",
    operation_id="get_component_referrers",
    response_model=schemas.ComponentReferrers,
    responses=schemas.build_problem_responses(404, 422, 503),
    tags=["components"],
    description=(
        "What refers to one component: each required reference, the components a delete "
        "with cascade=true removes with it, and each reference that does not require it. "
        "A verb on the network rather than on the component's path, because a component "
        "name may hold a colon."
    ),
)
def get_component_referrers(
    project: ProjectSegment,
    name: NetworkNameSegment,
    component_type: Annotated[str, Query(alias="type", min_length=1)],
    component_name: Annotated[str, Query(alias="name", min_length=1)],
    response: Response,
    projects: ProjectsDep,
    version: VersionQuery = None,
) -> schemas.ComponentReferrers:
    no_series = _get_network_no_series(project, name, projects, version)
    spellings = ComponentTypeSpellings.build_for_framework(no_series.record.framework_name)
    held = get_held_component(
        no_series, spellings.get_component_type_by_url_token(component_type), component_name
    )
    referrers = [
        (
            referrer.strength is ReferenceStrength.REQUIRED,
            schemas.ComponentReferrer(
                type=spellings.get_declared_type(referrer.component_type).url_token,
                name=referrer.name,
                attribute=referrer.attribute,
            ),
        )
        for referrer in no_series.list_referrers(held.component_type, held.name)
    ]
    version_id = no_series.record.version.version_id
    _set_etag(response, version_id)
    return schemas.ComponentReferrers(
        version_id=version_id,
        required=[referrer for required, referrer in referrers if required],
        cascade=[
            _build_removed_component(dependent.component_type, dependent.name, spellings)
            for dependent in no_series.list_dependents(held.component_type, held.name)
        ],
        advisory=[referrer for required, referrer in referrers if not required],
    )


COMPONENT_BATCH_PATH = "/projects/{project}/networks/{name}/components:batch"
BATCH_FORM_PART = "batch"
SERIES_FORM_PART = "series"


class _FormBodyRoute(APIRoute):
    """Reached only by a request whose body is a form, so every other request at its path
    and method goes on to the route registered after it."""

    @override
    def matches(self, scope: Scope) -> tuple[Match, Scope]:
        match, child_scope = super().matches(scope)
        if match is Match.FULL and not _holds_form(scope):
            return Match.NONE, {}
        return match, child_scope


def _holds_form(scope: Scope) -> bool:
    given = Headers(scope=scope).get("content-type", "")
    return given.split(";")[0].strip().lower() == FORM_MEDIA_TYPE


async def write_components_and_series(
    project: ProjectSegment,
    name: NetworkNameSegment,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
) -> schemas.ComponentBatchWrite:
    """The form behind `edit_components`, which the contract describes. The series part is
    streamed as `update_network_series` streams its body, so no number in it becomes a
    Python float."""
    body = _iterate_chunks_on_the_loop(request.stream(), asyncio.get_running_loop())
    content_type = request.headers["content-type"]

    def write() -> tuple[str, schemas.ComponentBatchWrite]:
        parts = open_leading_and_streamed_parts(
            body, content_type, BATCH_FORM_PART, SERIES_FORM_PART
        )
        return _write_batch_form(project, name, parts, request, projects, if_match)

    version_id, written = await asyncio.to_thread(write)
    _set_etag(response, version_id)
    return written


# Ahead of `edit_components`, which takes every request this route does not.
router.add_api_route(
    COMPONENT_BATCH_PATH,
    write_components_and_series,
    methods=["POST"],
    response_model=schemas.ComponentBatchWrite,
    include_in_schema=False,
    route_class_override=_FormBodyRoute,
)


@router.post(
    COMPONENT_BATCH_PATH,
    operation_id="edit_components",
    response_model=schemas.ComponentBatchWrite,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 503),
    tags=["components"],
    description=(
        "Apply create, update and delete operations in order, and save them as one "
        "version: all of them or none. The references are checked once, after the last "
        "operation. As a form, a `batch` part holds the batch and an optional `series` "
        "part, after it, holds a series change as `PATCH …/series` takes it, naming each "
        "component as the batch leaves it; both are saved as one version."
    ),
    openapi_extra={
        "requestBody": {
            "content": {
                FORM_MEDIA_TYPE: {
                    "schema": {"$ref": "#/components/schemas/ComponentBatchWithSeries"},
                    "encoding": {
                        BATCH_FORM_PART: {"contentType": JSON_MEDIA_TYPE},
                        SERIES_FORM_PART: {"contentType": JSON_MEDIA_TYPE},
                    },
                }
            }
        }
    },
)
def edit_components(
    project: ProjectSegment,
    name: NetworkNameSegment,
    batch: schemas.ComponentBatch,
    request: Request,
    response: Response,
    projects: ProjectsDep,
    if_match: IfMatch = None,
) -> schemas.ComponentBatchWrite:
    _validate_operation_bodies(batch.operations)
    holder = projects.get(project)
    read = _get_batch_read(holder, name)
    with (
        _validate_if_match(if_match),
        _locate_the_batch_refusal(
            if_match, read.version_id, replaces_constraints=batch.constraints is not None
        ),
    ):
        outcome = holder.update_components_from_edits(
            name,
            _build_component_edits(batch.operations, read.spellings),
            title=batch.title,
            description=_build_version_description(batch.description, request),
            constraints=_build_sent_constraints(batch),
            expected_version_id=if_match,
        )
    _set_etag(response, outcome.version_id)
    return _build_batch_write(outcome, read.spellings, outcome.version_id)


def _write_batch_form(
    project: str,
    name: str,
    parts: LeadingAndStreamedParts,
    request: Request,
    projects: ProjectFactory,
    if_match: VersionId | None,
) -> tuple[str, schemas.ComponentBatchWrite]:
    batch = _parse_batch_part(parts.leading)
    _validate_operation_bodies(batch.operations)
    holder = projects.get(project)
    read = _get_batch_read(holder, name)
    if parts.streamed is None:
        # A form with no series is the batch route's write, so it writes as that route does.
        with (
            _validate_if_match(if_match),
            _locate_the_batch_refusal(
                if_match, read.version_id, replaces_constraints=batch.constraints is not None
            ),
        ):
            outcome = holder.update_components_from_edits(
                name,
                _build_component_edits(batch.operations, read.spellings),
                title=batch.title,
                description=_build_version_description(batch.description, request),
                constraints=_build_sent_constraints(batch),
                expected_version_id=if_match,
            )
        return outcome.version_id, _build_batch_write(outcome, read.spellings, outcome.version_id)
    with (
        _validate_if_match(if_match),
        _locate_the_batch_refusal(
            if_match,
            read.version_id,
            replaces_constraints=batch.constraints is not None,
            stale_wins_over=() if batch.constraints is not None else _A_VALUES_PROBLEM,
        ),
    ):
        edits = _build_component_edits(batch.operations, read.spellings)
        applied = holder.build_components_change_from_edits(
            name, edits, constraints=_build_sent_constraints(batch), defers_held_series=True
        )
    base = applied.read_version_id if batch.constraints is not None else None
    with ExitStack() as guards:
        for guard in _list_form_write_guards(holder, name, batch, applied, base, if_match):
            guards.enter_context(guard)
        written = holder.write_series(
            name,
            parts.streamed,
            title=_build_batch_title(
                batch, edits, changes_constraints=applied.is_constraints_changed
            ),
            description=_build_version_description(batch.description, request),
            staging_id=get_correlation_id(request),
            expected_version_id=_build_form_write_guard(applied, batch, if_match),
            base_version_id=base,
            components_change=applied.change,
            prepare_change=applied.prepare_series_change,
        )
        _validate_no_change_at_read_version(holder, name, applied, batch, written)
    return written.version.version_id, _build_batch_write(
        applied, read.spellings, written.version.version_id
    )


def _list_form_write_guards(
    holder: Project,
    name: str,
    batch: schemas.ComponentBatch,
    applied: ComponentEditsToWrite,
    read: VersionId | None,
    if_match: VersionId | None,
) -> list[AbstractContextManager[None]]:
    """The refusals the series write itself meets. The edits applied before this, so what
    passes through here is what ``write_series`` raises, and the check of a value the edits
    set over a series the change keeps, which runs as the change is prepared.

    That check is located against the edit that set the value, and a stale If-Match wins
    over it, as it wins over any other refusal of a form.
    """
    locate_the_deferred_refusal = _locate_the_batch_refusal(None, applied.read_version_id)
    if batch.constraints is None:
        return [
            _validate_if_match(if_match),
            _refuse_a_stale_read_before_a_refusal(applied.read_version_id, if_match),
            _validate_base_version_after_a_write_refusal(
                holder,
                name,
                if_match,
                (ComponentsChangeRefusedError, SeriesChangeRefusedError, BatchRefusedError),
            ),
            locate_the_deferred_refusal,
        ]
    return [
        _validate_if_match(if_match),
        _refuse_a_stale_read_before_a_refusal(
            applied.read_version_id,
            if_match,
            (
                BatchRefusedError,
                SeriesChangeRefusedError,
                InvalidConstraintsError,
                ConstraintsNotSupportedError,
            ),
        ),
        _validate_base_version_after_a_write_refusal(
            holder,
            name,
            read,
            (
                ComponentsChangeRefusedError,
                SeriesChangeRefusedError,
                MalformedSeriesChangeError,
                BatchRefusedError,
            ),
        ),
        locate_the_deferred_refusal,
    ]


def _validate_no_change_at_read_version(
    holder: Project,
    name: str,
    applied: ComponentEditsToWrite,
    batch: schemas.ComponentBatch,
    written: SeriesWriteSummary,
) -> None:
    """A write that changes nothing answers the current version whatever it is guarded on,
    so a form that sends constraints checks here that nothing moved since its read."""
    read = applied.read_version_id
    found = written.version.version_id
    if batch.constraints is not None and not written.created and found != read:
        key = NetworkKey(project=holder.name, name=name)
        raise VersionConflictError(key, read, VersionId(found))


def _parse_batch_part(content: bytes) -> schemas.ComponentBatch:
    location = ("body", BATCH_FORM_PART)
    try:
        parsed = json.loads(content)
    except ValueError as malformed:
        raise RequestValidationError(
            [{"loc": location, "msg": f"the batch part is not JSON: {malformed}"}]
        ) from malformed
    try:
        return schemas.ComponentBatch.model_validate(parsed)
    except ValidationError as invalid:
        raise RequestValidationError(
            [{**error, "loc": (*location, *error["loc"])} for error in invalid.errors()]
        ) from invalid


def _validate_operation_bodies(operations: Sequence[schemas.ComponentOperation]) -> None:
    for index, operation in enumerate(operations):
        with _locate_operation(index):
            _validate_operation_body(operation)


class _BatchRead(NamedTuple):
    """What a component write reads before it names its edits: the version it is about to
    change, and how that network's framework spells its component types."""

    version_id: VersionId
    spellings: ComponentTypeSpellings


def _get_batch_read(holder: Project, name: str) -> _BatchRead:
    record = holder.get_network_record(name)
    return _BatchRead(
        VersionId(record.version.version_id),
        ComponentTypeSpellings.build_for_framework(record.framework_name),
    )


_EDIT_KIND_BY_OPERATION: Final = {
    schemas.ComponentOperationKind.CREATE: ComponentEditKind.CREATE,
    schemas.ComponentOperationKind.UPDATE: ComponentEditKind.UPDATE,
    schemas.ComponentOperationKind.DELETE: ComponentEditKind.DELETE,
}


def _build_component_edits(
    operations: Sequence[schemas.ComponentOperation], spellings: ComponentTypeSpellings
) -> list[ComponentEdit]:
    edits = []
    for index, operation in enumerate(operations):
        with _locate_operation(index):
            edits.append(_build_component_edit(operation, spellings))
    return edits


def _build_component_edit(
    operation: schemas.ComponentOperation, spellings: ComponentTypeSpellings
) -> ComponentEdit:
    declared = spellings.get_component_type_by_url_token(operation.type)
    body = operation.body or schemas.ComponentUpdate()
    if "component_type" in body.model_fields_set:
        _validate_component_type_matches(declared, body.component_type)
    return ComponentEdit(
        kind=_EDIT_KIND_BY_OPERATION[operation.op],
        component_type=declared.name,
        name=operation.name,
        attributes=_build_edit_attributes(body),
        new_name=body.name if "name" in body.model_fields_set else None,
        removes_dependents=operation.cascade,
        refused_attributes=tuple(list_numbers_json_cannot_carry(body.attributes)),
    )


def _build_edit_attributes(body: schemas.ComponentUpdate) -> dict[str, Any]:
    """A ``name`` sent as ``null`` stays in the attributes, so the write refuses it as it
    refuses any cleared name. ``new_name`` carries a rename and cannot carry that."""
    attributes = dict(body.attributes)
    if "name" in body.model_fields_set and body.name is None:
        attributes["name"] = None
    return attributes


def _build_sent_constraints(batch: schemas.ComponentBatch) -> list[CustomConstraint] | None:
    """``None`` leaves the version's own constraints, and an empty list removes every one."""
    if batch.constraints is None:
        return None
    return [_build_custom_constraint(sent) for sent in batch.constraints]


# A guard naming no stored version, which no write passes and a write that changes nothing
# ignores.
_NO_WRITE = VersionId("@no-write")


def _build_form_write_guard(
    applied: ComponentEditsToWrite, batch: schemas.ComponentBatch, if_match: VersionId | None
) -> VersionId | None:
    """A form whose If-Match names another version than its read may only change nothing,
    which answers the version it read; a write is refused with 412."""
    if batch.constraints is None:
        return if_match
    read = applied.read_version_id
    if if_match is None or if_match == read:
        return read
    return _NO_WRITE


def _build_batch_write(
    written: ComponentEditOutcome | ComponentEditsToWrite,
    spellings: ComponentTypeSpellings,
    version_id: str,
) -> schemas.ComponentBatchWrite:
    return schemas.ComponentBatchWrite(
        version_id=version_id,
        components=[
            None if body is None else _build_written_body(body, spellings)
            for body in written.components
        ],
        warnings=[_build_write_warning(warning) for warning in written.warnings],
        removed=[
            schemas.RemovedComponent(
                type=spellings.get_declared_type(key.component_type).url_token, name=key.name
            )
            for key in written.removed
        ],
    )


_WARNING_TYPE_BY_KIND: Final = {
    ComponentEditWarningKind.ADVISORY_REFERENCE: "unresolved-advisory-reference",
    ComponentEditWarningKind.NEGATIVE_CAPACITY: "negative-capacity",
}


def _build_write_warning(warning: ComponentEditWarning) -> schemas.WriteWarning:
    return schemas.WriteWarning(
        type=_WARNING_TYPE_BY_KIND[warning.kind],
        location=warning.location,
        message=warning.message,
    )


def _build_batch_title(
    batch: schemas.ComponentBatch, edits: Sequence[ComponentEdit], *, changes_constraints: bool
) -> str:
    """A form writes series as well as components, so a form that changed neither a
    component nor a constraint names what is left."""
    if batch.title is not None:
        return batch.title
    if not edits and not changes_constraints:
        return "update series"
    return build_default_title(edits, changes_constraints=changes_constraints)


def _build_version_description(description: str | None, request: Request) -> str:
    if description and description.strip():
        return description
    return build_request_note(request)


def _validate_operation_body(operation: schemas.ComponentOperation) -> None:
    """The checks an item route makes before it reads the network."""
    if operation.op is schemas.ComponentOperationKind.CREATE:
        validate_component_name(operation.name)
    body = operation.body
    if body is None:
        return
    if body.name is not None:
        validate_component_name(body.name)
    validate_no_series(body.attributes, f"{operation.type} {operation.name!r}")


_FIELD_BY_ERROR: tuple[tuple[type[Exception], str], ...] = (
    (ComponentNotFoundError, "name"),
    (DuplicateComponentError, "name"),
    (ComponentNameReservedError, "name"),
    (UnknownComponentTypeError, "type"),
    (ComponentTypeMismatchError, "component_type"),
)


@contextmanager
def _locate_operation(index: int) -> Iterator[None]:
    try:
        yield
    except ValueError as cause:
        field = next(
            (field for error_type, field in _FIELD_BY_ERROR if isinstance(cause, error_type)), None
        )
        raise BatchRefusedError(cause, operation=f"operations[{index}]", field=field) from cause


@contextmanager
def _refuse_a_stale_read_before_a_refusal(
    read: VersionId,
    if_match: VersionId | None,
    refusals: tuple[type[Exception], ...] = (BatchRefusedError, SeriesChangeRefusedError),
) -> Iterator[None]:
    """Only on a refusal: a batch that changes nothing answers 200 whatever If-Match says."""
    try:
        yield
    except refusals as refusal:
        if if_match is not None and if_match != read:
            raise PreconditionFailedError(if_match, read) from refusal
        raise


@contextmanager
def _validate_base_version_after_a_write_refusal(
    holder: Project,
    name: str,
    base: VersionId | None,
    refusals: tuple[type[Exception], ...] = (
        ComponentsChangeRefusedError,
        SeriesChangeRefusedError,
    ),
) -> Iterator[None]:
    """``write_series`` checks its change against the current version before
    ``expected_version_id``, and a form checks its deferred values against the version it
    read, so a change that lost a race to another writer arrives as a refusal, not as a
    VersionConflictError."""
    try:
        yield
    except refusals as refusal:
        if base is None:
            raise
        current = VersionId(holder.get_network_record(name).version.version_id)
        if current != base:
            key = NetworkKey(project=holder.name, name=name)
            raise VersionConflictError(key, base, current) from refusal
        raise


_A_VALUES_PROBLEM: Final = (InvalidNetworkValuesError,)
"""A refusal a stale If-Match wins over in the series form, which keeps the order it had
before it could send constraints."""


@contextmanager
def _locate_the_batch_refusal(
    if_match: VersionId | None,
    read_version_id: VersionId,
    *,
    replaces_constraints: bool = False,
    stale_wins_over: tuple[type[Exception], ...] = (),
) -> Iterator[None]:
    """Answers each refusal of a batch as the contract publishes it. A version conflict
    passes through to ``_validate_if_match``, as it does from any other write.

    ``component_batches.feature`` and ``component_batch_constraints.feature`` pin the
    order: a stale If-Match wins over an operation's own refusal; a value problem of the
    network wins over a stale If-Match, except in a series form that sends no constraints;
    and a batch that changes nothing answers its version whatever If-Match says.
    """
    try:
        yield
    except ComponentEditRefusedError as refused:
        raise _build_batch_refusal(
            refused,
            if_match,
            replaces_constraints=replaces_constraints,
            stale_wins_over=stale_wins_over,
        ) from refused.cause
    except BatchRefusedError as refusal:
        # Raised while the edits are built, before anything is read.
        if if_match is not None and if_match != read_version_id:
            raise PreconditionFailedError(if_match, read_version_id) from refusal
        raise


def _build_batch_refusal(
    refused: ComponentEditRefusedError,
    if_match: VersionId | None,
    *,
    replaces_constraints: bool,
    stale_wins_over: tuple[type[Exception], ...],
) -> Exception:
    cause = refused.cause
    read = refused.read_version_id
    stale = _find_the_stale_version(
        refused,
        if_match,
        replaces_constraints=replaces_constraints,
        stale_wins_over=stale_wins_over,
    )
    if stale is not None:
        return PreconditionFailedError(stale, str(read))
    if isinstance(cause, InvalidNetworkValuesError):
        return BatchRefusedError(
            cause, relocated=_build_relocated_problems(cause, refused.written_by)
        )
    if isinstance(cause, (InvalidConstraintsError, ConstraintsNotSupportedError)):
        return cause
    if refused.edit_index is None:
        return cause
    field = next(
        (field for error_type, field in _FIELD_BY_ERROR if isinstance(cause, error_type)), None
    )
    return BatchRefusedError(cause, operation=f"operations[{refused.edit_index}]", field=field)


def _build_relocated_problems(
    refused: InvalidNetworkValuesError, written_by: Mapping[tuple[str, str], int]
) -> dict[str, str]:
    """A problem held by a component no operation wrote keeps its own location.

    Reads the three fields of each problem: a component name may hold a ``.``, so the
    location cannot be split back into its parts."""
    return {
        problem.location: f"operations[{index}].{problem.attribute}"
        for problem in refused.problems
        if (index := written_by.get((problem.component_type, problem.name))) is not None
    }


def _find_the_stale_version(
    refused: ComponentEditRefusedError,
    if_match: VersionId | None,
    *,
    replaces_constraints: bool,
    stale_wins_over: tuple[type[Exception], ...],
) -> VersionId | None:
    """The client's version when a stale ``If-Match`` wins over this refusal, and None when
    the refusal itself is the answer.

    A refusal of the write's own edit loses to a stale version, and a refusal the version
    carries wins: a value problem of the network, and the version's own constraints, which
    a write that replaces them has read. ``stale_wins_over`` names the value problems the
    form keeps the older order for.
    """
    read = refused.read_version_id
    if read is None or if_match is None or if_match == read:
        return None
    cause = refused.cause
    if isinstance(cause, InvalidNetworkValuesError):
        return if_match if isinstance(cause, stale_wins_over) else None
    if isinstance(cause, (InvalidConstraintsError, ConstraintsNotSupportedError)):
        # A write that does not send constraints reads the version's own and refuses them as
        # it always has, whatever If-Match says.
        return if_match if replaces_constraints else None
    return if_match if refused.edit_index is not None else None


@contextmanager
def _locate_the_item_refusal(if_match: VersionId | None) -> Iterator[None]:
    """An item route answers the refusal of its one edit as it answers any other error.

    A refusal of this write's own edit belongs to the version the conductor read, which
    another writer may have replaced since this route compared ``If-Match``. The client's
    version is then the stale one, and that is what it is told, so its retry reads the
    version that refused it. The refusal carries that version, as a batch's does, so no
    second read of the record decides this, and the two routes read one rule.
    """
    try:
        yield
    except ComponentEditRefusedError as refused:
        stale = _find_the_stale_version(
            refused, if_match, replaces_constraints=False, stale_wins_over=()
        )
        if stale is not None:
            raise PreconditionFailedError(stale, str(refused.read_version_id)) from refused
        raise refused.cause from refused


@router.get(
    "/projects/{project}/networks/{name}/components:columns",
    operation_id="get_component_columns",
    response_model=schemas.ComponentColumns,
    responses={**schemas.build_problem_responses(404, 422, 503), **_NOT_MODIFIED},
    tags=["components"],
    description=(
        "The attributes `attribute` names, of each component type `type` names, each as a "
        "column holding one entry per component, in the order of that type's `name`. One "
        "read answers every type a caller draws, so the stored document is parsed once "
        "for all of them, and `aggregate` reads the version once more. "
        "`attribute` and `port_family` each name their type, as `{type}.{attribute}` and "
        "`{type}.{family}`, and the type must be one `type` names. A `port_family` must "
        "be one the type declares, and adds each member a component of the page holds as a "
        "column of its own, named as the member is.\n\n"
        "Each entry is the component's own value, read as the attribute's own value type. "
        "A component holding a shape a column cannot carry answers a sentinel instead: "
        "`Series` where it holds the attribute as a series, `Curve` where it holds a "
        "curve, and `Infinity`, `-Infinity` or `NaN` for a number JSON cannot carry, as "
        "an `ExtendedFloat` spells it. So null says that the component holds no value of "
        "the attribute, or holds one whose type is not the attribute's.\n\n"
        "`aggregate` answers a number worked out from every value of each series among "
        "the attributes read, beside the columns, keyed aggregate, then url token, then "
        "attribute, then component name; without it the body carries no `aggregates`. "
        "`GET …/series:index` says which series the version holds, and "
        "`GET …/components` answers a curve's own breakpoints.\n\n"
        "An attribute a solve writes reads as any other: its column answers `Series` once "
        "a solve has written one, and `aggregate` answers that series' number. Before a "
        "solve writes one, the column answers null, as it does for any attribute the "
        "component holds no value of. On a network that holds a dimension, a solve writes "
        "such an attribute once for each label, so naming it with no label answers 422 "
        "`label-required`; name the member in full, as `{attribute}[{dimension}={key}]`.\n\n"
        "A type the network holds none of answers empty columns. A url token the framework "
        "does not declare, and a qualified name that names no type the request reads, "
        "answer 422 `unknown-component-type`; an attribute a type has not got, and a port "
        "family it does not declare, answer 422 `unknown-attribute`."
    ),
)
def get_component_columns(
    project: ProjectSegment,
    name: NetworkNameSegment,
    projects: ProjectsDep,
    coordinate: CoordinateQuery,
    response: Response,
    component_type: Annotated[list[str], Query(alias="type", min_length=1)],
    attribute: Annotated[list[str] | None, Query()] = None,
    port_family: Annotated[list[str] | None, Query()] = None,
    aggregate: Annotated[list[SeriesAggregate] | None, Query()] = None,
    version: VersionQuery = None,
    limit: ComponentPageLimit = None,
    offset: PageOffset = 0,
    if_none_match: IfNoneMatch = None,
) -> schemas.ComponentColumns | Response:
    _validate_one_label_for_each_dimension(
        [qualified.partition(".")[2] for qualified in attribute or ()],
        coordinate,
        ("query", "attribute"),
    )
    holder = projects.get(project)
    record = holder.get_network_record(name, version_id=version)
    spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
    request = ColumnsRequest(
        _build_type_columns(component_type, attribute or [], port_family or [], spellings),
        aggregates=tuple(dict.fromkeys(aggregate or [])),
        limit=limit,
        offset=offset,
        coordinates=coordinate,
    )
    # Before the validator, so a conditional request cannot answer 304 for a selection
    # this read would refuse.
    validate_request(request, spellings)
    validate_labels(request, spellings, record.dimensions)
    etag = _build_columns_etag(
        record, get_framework_or_fallback(record.framework_name).revision, request
    )
    if _is_unchanged(etag, if_none_match):
        return _build_not_modified(etag)
    columns = holder.read_component_columns(name, request, version_id=record.version.version_id)
    # No `immutable` header, although the client names a version: the framework also shapes
    # the body, and its revision moves while the stored version stays.
    response.headers.update(_build_validators(etag))
    return build_columns_body(columns, request, spellings)


def _build_type_columns(
    tokens: Sequence[str],
    attributes: Sequence[str],
    families: Sequence[str],
    spellings: ComponentTypeSpellings,
) -> tuple[TypeColumns, ...]:
    """One ``TypeColumns`` for each url token, holding the qualified names that name it.
    A family is kept as the ``pattern`` its type declares for it, so one member test
    serves every framework."""
    declared = {token: spellings.get_component_type_by_url_token(token) for token in tokens}
    named_attributes = {token: set[str]() for token in tokens}
    named_patterns = {token: set[str]() for token in tokens}
    for value in attributes:
        token, field = _parse_qualified_name(value, declared)
        named_attributes[token].add(field)
    for value in families:
        token, field = _parse_qualified_name(value, declared)
        named_patterns[token].add(_get_port_pattern(declared[token], field))
    return tuple(
        TypeColumns(
            declared[token].name,
            frozenset(named_attributes[token]),
            frozenset(named_patterns[token]),
        )
        for token in declared
    )


def _parse_qualified_name(value: str, declared: Mapping[str, ComponentType]) -> tuple[str, str]:
    token, _, field = value.partition(".")
    if not field or token not in declared:
        raise UnknownComponentTypeError(
            f"{value!r} must name a type this read answers and a field of it, as 'type.field'"
        )
    return token, field


def _get_port_pattern(component_type: ComponentType, family: str) -> str:
    found = next(
        (declared for declared in component_type.port_families if declared.name == family),
        None,
    )
    if found is None:
        raise UnknownAttributeError(f"{component_type.name} has no port family {family!r}")
    return found.pattern


def _build_digest_parts(values: Sequence[str]) -> list[str]:
    """The count before the values, and each value behind its own length, so no two
    selections digest the same. A value may hold the newline the parts are joined with,
    which would otherwise read as the end of that value."""
    return [str(len(values)), *(f"{len(value)}:{value}" for value in sorted(values))]


def _build_coordinate_parts(coordinates: Mapping[str, str]) -> list[str]:
    """Nothing for a read that names no label, so its tag is the one it carried before a
    read could name one."""
    if not coordinates:
        return []
    pairs = [f"{dimension}={key}" for dimension, key in coordinates.items()]
    return ["coordinates", *_build_digest_parts(pairs)]


def _build_columns_etag(record: NetworkRecord, revision: str, request: ColumnsRequest) -> str:
    """The body moves with the whole selection, and with the framework that spells each
    section and declares each attribute's type, so the validator digests both."""
    selection = [
        *_build_digest_parts([aggregate.value for aggregate in request.aggregates]),
        str(request.limit),
        str(request.offset),
        *_build_digest_parts([columns.component_type for columns in request.types]),
    ]
    for columns in sorted(request.types, key=lambda held: held.component_type):
        selection += _build_digest_parts(sorted(columns.attributes))
        selection += _build_digest_parts(sorted(columns.port_patterns))
    selection += _build_coordinate_parts(request.coordinates)
    return _build_etag(_hash_revisions([build_version_revision(record), revision, *selection]))


@router.get(
    "/projects/{project}/networks/{name}/components/{type}",
    operation_id="list_components",
    response_model=schemas.ComponentPage,
    responses={**schemas.build_problem_responses(404, 422, 503), **_NOT_MODIFIED},
    tags=["components"],
    description=(
        "One page of the components of one type, by name. `name_prefix` keeps the "
        "components whose name starts with it, ignoring case and full- or half-width "
        "forms (NFKC, then casefold), before paging. Without `limit`, the page holds every "
        "component it keeps. With `outputs=true` the page also answers `outputs`: the "
        "version's status and, for the components on the page, each output constant and "
        "series of one value by component name, and the length of each longer series. A "
        "version no solve wrote answers its status and empty maps."
    ),
)
def list_components(
    project: ProjectSegment,
    name: NetworkNameSegment,
    component_type: ComponentTypeSegment,
    projects: ProjectsDep,
    coordinate: CoordinateQuery,
    response: Response,
    version: VersionQuery = None,
    limit: ComponentPageLimit = None,
    offset: PageOffset = 0,
    name_prefix: str = "",
    outputs: Annotated[bool, Query()] = False,
    if_none_match: IfNoneMatch = None,
) -> schemas.ComponentPage | Response:
    holder = projects.get(project)
    # The framework names the declared type, which the warehouse needs before it reads.
    record = holder.get_network_record(name, version_id=version)
    spellings = ComponentTypeSpellings.build_for_framework(record.framework_name)
    declared = _get_path_component_type(spellings, component_type)
    selection = ComponentSelection(declared.name, name_prefix, limit, offset)
    # Before the validator, so a conditional request cannot answer 304 for a label this
    # read would refuse.
    validate_coordinates(coordinate, record.dimensions)
    etag = _build_component_page_etag(record, outputs, selection, coordinate)
    if _is_unchanged(etag, if_none_match):
        return _build_not_modified(etag)
    # The version whose labels were checked: with no version named, a write between the
    # two reads would otherwise answer a later version, whose labels nothing checked.
    page = holder.get_network_no_series(
        name, version_id=record.version.version_id, components=selection
    )
    assert page.component_total is not None  # a selected read always counts its matches
    version_id = page.record.version.version_id
    bodies, members = list(page.bodies), None
    if coordinate:
        bodies, members = build_bodies_at_labels(page, declared, coordinate)
    page_outputs = (
        _build_page_outputs(holder, name, page, declared, coordinate) if outputs else None
    )
    response.headers.update(
        _build_validators(_build_component_page_etag(page.record, outputs, selection, coordinate))
    )
    return schemas.ComponentPage(
        version_id=version_id,
        items=[_build_declared_body(body, declared) for body in bodies],
        total=page.component_total,
        limit=limit,
        offset=offset,
        outputs=page_outputs,
        members=members,
    )


def _build_component_page_etag(
    record: NetworkRecord,
    outputs: bool,
    selection: ComponentSelection,
    coordinates: Mapping[str, str],
) -> str:
    """The page moves with the component type it lists, with the name prefix that narrows
    it, with the page's own bounds, with the labels it is read at and with the framework,
    which declares the attributes each component is answered under, so the tag digests
    each of them."""
    marker = "outputs" if outputs else "no-outputs"
    revision = get_framework_or_fallback(record.framework_name).revision
    return _build_etag(
        _hash_revisions(
            [
                build_version_revision(record),
                revision,
                marker,
                selection.component_type,
                *_build_digest_parts([selection.name_prefix]),
                str(selection.limit),
                str(selection.offset),
                *_build_coordinate_parts(coordinates),
            ]
        )
    )


def _build_page_outputs(
    holder: Project,
    name: str,
    page: NetworkNoSeries,
    declared: ComponentType,
    coordinates: Mapping[str, str],
) -> schemas.ComponentOutputs:
    status = page.record.version.status
    names = [body["name"] for body in page.bodies]
    if status is not NetworkStatus.SUCCEEDED or not names:
        return build_component_outputs(status, {}, {}, {})
    version_id = page.record.version.version_id
    token = declared.url_token
    result = build_result_at_labels(
        build_run_result(page.results_model), coordinates, page.record.dimensions
    )
    held = build_outputs(result).get(token, {})
    index = holder.get_output_series_index(
        name,
        version_id=version_id,
        url_tokens=(token,),
        component_names=names,
        coordinates=coordinates,
    )
    single_values = holder.read_single_value_outputs(index, coordinates=coordinates).get(token, {})
    longer_lengths: dict[str, dict[str, int]] = {}
    for series in index.series:
        if series.length > 1:
            identity = series.identity
            longer_lengths.setdefault(identity.attribute, {})[identity.component_name] = (
                series.length
            )
    return build_component_outputs(status, held, single_values, longer_lengths)


@router.get(
    "/projects/{project}/networks/{name}/results",
    operation_id="get_network_results",
    response_model=schemas.NetworkResults,
    responses=schemas.build_problem_responses(404, 409, 422),
    tags=["networks"],
    description=(
        "What the solve that wrote this version produced. With `series=false` an output "
        "series of more than one value is left out and none is read: the outputs are the "
        "constants, the curves and each series of one value as a constant. A network that "
        "holds a dimension holds its results once for each label, so the read names one "
        "label of each dimension with `coordinate`."
    ),
)
def get_network_results(
    project: ProjectSegment,
    name: NetworkNameSegment,
    projects: ProjectsDep,
    coordinate: CoordinateQuery,
    version: VersionQuery = None,
    series: Annotated[bool, Query()] = True,
) -> schemas.NetworkResults:
    """With no ``version`` this reports the most recently solved version, which is the
    current one when nothing was saved after the solve, and nothing once the axis has
    changed since it (``Project.get_results``).
    """
    holder = projects.get(project)
    if series:
        network = (
            holder.get_results(name)
            if version is None
            else holder.get_network(name, version_id=version)
        )
        info, model = network.version_info, network.model
        assert info is not None  # loaded from storage, so it was read at a version
    else:
        slim = holder.get_results_no_series(name, version_id=version)
        info, model = slim.record.version, slim.results_model
    if info.status is not NetworkStatus.SUCCEEDED:
        raise NetworkNotSolvedError(holder.name, name, info.status.value)
    validate_result_labels(coordinate, model.dimensions)
    result = build_run_result(
        model,
        lambda query: holder.read_run_values(name, query, version_id=info.version_id),
    )
    outputs = build_outputs(build_result_at_labels(result, coordinate, model.dimensions))
    if not series:
        index = holder.get_output_series_index(
            name, version_id=info.version_id, coordinates=coordinate
        )
        single_values = holder.read_single_value_outputs(index, coordinates=coordinate)
        for token, by_attribute in single_values.items():
            for attribute, by_component in by_attribute.items():
                outputs.setdefault(token, {}).setdefault(attribute, {}).update(by_component)
    return schemas.NetworkResults(
        version_id=info.version_id,
        authoring_run_id=info.authoring_run_id,
        objective=find_objective(result, f"network {name!r} in project {holder.name!r}"),
        snapshots=list(result.timesteps),
        outputs=outputs,
        constraints=build_constraint_results(result),
        global_constraints=build_global_constraint_results(result),
    )


OUTPUT_SERIES_PATH = "/projects/{project}/networks/{name}/results/series"


@router.get(
    OUTPUT_SERIES_PATH,
    operation_id="get_network_output_series",
    response_model=schemas.NetworkSeries,
    responses={**schemas.build_problem_responses(404, 409, 422, 500, 503), **_NOT_MODIFIED},
    tags=["networks"],
    description=(
        "The output series a solve wrote, read as `GET …/series` reads the input series. "
        "With no `version` this reads the current version, which answers 409 "
        "`network-not-solved` once an edit follows the solve. The ETag is a digest of the "
        "version, its status and every narrowing parameter, so poll with `If-None-Match`."
    ),
)
def get_network_output_series(
    project: ProjectSegment,
    name: NetworkNameSegment,
    request: Request,
    projects: ProjectsDep,
    coordinate: CoordinateQuery,
    version: VersionQuery = None,
    component_type: Annotated[list[str] | None, Query(alias="type")] = None,
    attribute: Annotated[list[str] | None, Query()] = None,
    component: Annotated[list[str] | None, Query()] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int | None, Query(ge=1)] = None,
    if_none_match: IfNoneMatch = None,
) -> Response:
    _validate_one_label_for_each_dimension(attribute or (), coordinate, ("query", "attribute"))
    holder = projects.get(project)
    wanted = _SeriesRequest.build(
        _OUTPUT_SERIES, component_type, attribute, component, offset, limit, coordinate
    )
    cache_control = _build_cache_control(holder, version)
    read_record: Callable[[], NetworkRecord] = partial(
        holder.get_network_record, name, version_id=version
    )
    read_version = version
    if not attribute:
        record = _read_record_of_every_result(holder, name, version, coordinate)
        read_record, read_version = lambda: record, record.version.version_id
    unchanged = _find_unchanged_series_response(read_record, wanted, if_none_match, cache_control)
    if unchanged is not None:
        return unchanged
    read = holder.read_output_series(
        name,
        version_id=read_version,
        url_tokens=component_type or (),
        attributes=attribute or (),
        component_names=component or (),
        offset=offset,
        limit=limit,
        staging_id=get_correlation_id(request),
        coordinates=coordinate,
    )
    return _build_series_json_response(
        read,
        read.iterate_json(),
        _build_series_etag(read.record, wanted),
        if_none_match,
        cache_control=cache_control,
    )


@router.get(
    f"{OUTPUT_SERIES_PATH}:index",
    operation_id="get_network_output_series_index",
    response_model=schemas.NetworkSeriesIndex,
    responses={**schemas.build_problem_responses(404, 409, 422, 500, 503), **_NOT_MODIFIED},
    tags=["networks"],
    description=(
        "Which output series the version holds and how long each is, without reading any "
        "value, narrowed as the output read narrows. The ETag is a digest of the version, "
        "its status and every narrowing parameter, so poll with `If-None-Match`."
    ),
)
def get_network_output_series_index(
    project: ProjectSegment,
    name: NetworkNameSegment,
    response: Response,
    projects: ProjectsDep,
    coordinate: CoordinateQuery,
    version: VersionQuery = None,
    component_type: Annotated[list[str] | None, Query(alias="type")] = None,
    attribute: Annotated[list[str] | None, Query()] = None,
    component: Annotated[list[str] | None, Query()] = None,
    if_none_match: IfNoneMatch = None,
) -> schemas.NetworkSeriesIndex | Response:
    _validate_one_label_for_each_dimension(attribute or (), coordinate, ("query", "attribute"))
    holder = projects.get(project)
    wanted = _SeriesRequest.build(
        _OUTPUT_SERIES_INDEX, component_type, attribute, component, coordinates=coordinate
    )
    cache_control = _build_cache_control(holder, version)
    unchanged = _find_unchanged_series_response(
        partial(holder.get_network_record, name, version_id=version),
        wanted,
        if_none_match,
        cache_control,
    )
    if unchanged is not None:
        return unchanged
    index = holder.get_output_series_index(
        name,
        version_id=version,
        url_tokens=component_type or (),
        attributes=attribute or (),
        component_names=component or (),
        coordinates=coordinate,
    )
    if not attribute:
        validate_result_labels(coordinate, index.record.dimensions)
    return _build_series_index_resource(
        index,
        response,
        _build_series_etag(index.record, wanted),
        if_none_match,
        cache_control=cache_control,
    )


@router.post(
    f"{OUTPUT_SERIES_PATH}:csv",
    operation_id="get_network_output_series_csv",
    responses={
        200: {"content": {CSV_MEDIA_TYPE: {"schema": {"type": "string", "format": "binary"}}}},
        **schemas.build_problem_responses(404, 409, 422, 500, 503),
    },
    response_class=StreamingResponse,
    tags=["networks"],
    description=(
        "One attribute's output series across the components named, at the version named, "
        "as `POST …/series:csv` writes the input series, with no column for a component "
        "that holds none."
    ),
)
def get_network_output_series_csv(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.SeriesCsvSelection,
    request: Request,
    projects: ProjectsDep,
) -> StreamingResponse:
    _validate_one_label_for_each_dimension(
        [body.attribute], body.coordinates, ("body", "attribute")
    )
    written = projects.get(project).read_output_series_csv(
        name,
        url_token=body.type,
        attribute=body.attribute,
        component_names=body.components,
        version_id=VersionId(body.version),
        staging_id=get_correlation_id(request),
        coordinates=body.coordinates,
    )
    return _build_series_csv_response(written, body)


@router.get(
    f"{OUTPUT_SERIES_PATH}/{{type}}/{{attribute}}/{{component_name:name_path}}",
    operation_id="get_network_output_series_item",
    response_model=schemas.NetworkSeriesItem,
    responses={**schemas.build_problem_responses(404, 409, 422, 500, 503), **_NOT_MODIFIED},
    tags=["networks"],
    description=(
        "One output series, by the url token of its component's type, its attribute and "
        "its component's name, read as `GET …/series/{type}/{attribute}/{component_name}` "
        "reads an input series. The ETag is a digest of the version, its status and the "
        "window, so poll with `If-None-Match`."
    ),
)
def get_network_output_series_item(
    project: ProjectSegment,
    name: NetworkNameSegment,
    component_type: ComponentTypeSegment,
    attribute: SeriesAttributeSegment,
    component_name: ComponentNameSegment,
    request: Request,
    projects: ProjectsDep,
    coordinate: CoordinateQuery,
    version: VersionQuery = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    limit: Annotated[int | None, Query(ge=1)] = None,
    if_none_match: IfNoneMatch = None,
) -> Response:
    _validate_one_label_for_each_dimension([attribute], coordinate, ("path", "attribute"))
    holder = projects.get(project)
    wanted = _build_item_request(
        _OUTPUT_SERIES_ITEM,
        SeriesItem(component_type, attribute, component_name),
        offset,
        limit,
        coordinate,
    )
    cache_control = _build_cache_control(holder, version)
    unchanged = _find_unchanged_series_response(
        partial(holder.get_network_record, name, version_id=version),
        wanted,
        if_none_match,
        cache_control,
    )
    if unchanged is not None:
        return unchanged
    with _name_a_missing_path_type():
        read = holder.read_output_series_item(
            name,
            SeriesItem(component_type, attribute, component_name),
            version_id=version,
            offset=offset,
            limit=limit,
            staging_id=get_correlation_id(request),
            coordinates=coordinate,
        )
        return _build_series_json_response(
            read,
            read.iterate_item_json(),
            _build_series_etag(read.record, wanted),
            if_none_match,
            cache_control=cache_control,
        )


@router.get(
    "/projects/{project}/networks/{name}/results/derived-values",
    operation_id="get_network_derived_value_results",
    response_model=schemas.DerivedValueResults,
    responses=schemas.build_problem_responses(404, 409, 422, 500),
    tags=["networks"],
    description=(
        "The version's own derived values, worked out from the results of the solve "
        "that wrote it. With no `version`, the version `GET …/results` answers. A derived "
        "value that cannot be worked out answers its problem in place of a value."
    ),
)
def get_network_derived_value_results(
    project: ProjectSegment,
    name: NetworkNameSegment,
    projects: ProjectsDep,
    runner: RunnerDep,
    live_limits: LiveEvaluationLimitsDep,
    retry_token: MeasuresRetryTokenDep,
    coordinate: CoordinateQuery,
    version: VersionQuery = None,
) -> schemas.DerivedValueResults:
    return _calculate_network_derived_values(
        project, name, version, projects, runner, live_limits, retry_token, coordinate
    )


@router.post(
    "/projects/{project}/networks/{name}/results/derived-values:calculate",
    operation_id="calculate_network_derived_values",
    response_model=schemas.DerivedValueResults,
    responses=schemas.build_problem_responses(404, 409, 422, 500),
    tags=["networks"],
    description=(
        "The derived values sent, worked out from the results of the version as "
        "`GET …/results/derived-values` works out the version's own, and saved nowhere. "
        "A derived value that cannot be worked out answers its problem in place of a "
        "value, as `…/derived-values:check` words it. `is_live` says whether the network "
        "is small enough to work out on each pause in typing."
    ),
)
def calculate_network_derived_values(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.NetworkDerivedValues,
    projects: ProjectsDep,
    runner: RunnerDep,
    live_limits: LiveEvaluationLimitsDep,
    retry_token: MeasuresRetryTokenDep,
    coordinate: CoordinateQuery,
    version: VersionQuery = None,
) -> schemas.DerivedValueResults:
    sent = [DerivedValue.model_validate(held.model_dump()) for held in body.derived_values]
    return _calculate_network_derived_values(
        project, name, version, projects, runner, live_limits, retry_token, coordinate, sent
    )


def _calculate_network_derived_values(
    project: str,
    name: str,
    version: VersionId | None,
    projects: ProjectFactory,
    runner: Runner,
    live_limits: LiveEvaluationLimits,
    retry_token: str,
    coordinates: Mapping[str, str],
    derived_values: Sequence[DerivedValue] | None = None,
) -> schemas.DerivedValueResults:
    holder = projects.get(project)
    record = _read_solved_record(holder, name, version)
    validate_result_labels(coordinates, record.dimensions)
    held = record.version.version_id
    # The status is read first, so a measure the job adds while the values are worked out
    # is still reported as being computed.
    status = read_measure_status(
        runner.networks,
        record.key,
        held,
        runner.solvers,
        retry_token=retry_token,
        framework=record.framework_name,
    )
    results = holder.calculate_derived_values(
        name, version_id=held, derived_values=derived_values, coordinates=coordinates
    )
    return build_derived_value_results(
        results,
        status.computing,
        build_unavailable_measures(status.failed),
        live_limits=live_limits,
    )


@router.post(
    "/projects/{project}/networks/{name}/results/measures:query",
    operation_id="query_network_measures",
    response_model=schemas.NetworkMeasures,
    responses=schemas.build_problem_responses(404, 409, 422, 501),
    tags=["networks"],
    description=(
        "Sums the measures the version holds per component into the groups the body "
        "names, keeping the components its filters match, and answers each measure with "
        "its unit. With no `version`, the version `GET …/results` answers. A version "
        "holding none of a measure answers it with no rows, and a measure the measures "
        "job is still to work out is named in `measures_computing`, or in "
        "`measures_unavailable`, with why, when the job could not work it out. The "
        "version a file import wrote is read as one a solve wrote."
    ),
)
def query_network_measures(
    project: ProjectSegment,
    name: NetworkNameSegment,
    body: schemas.MeasureQuery,
    projects: ProjectsDep,
    runner: RunnerDep,
    retry_token: MeasuresRetryTokenDep,
    version: VersionQuery = None,
) -> schemas.NetworkMeasures:
    holder = projects.get(project)
    record = _read_solved_record(holder, name, version)
    framework = get_framework_or_fallback(record.framework_name)
    validate_declared_measures(body.measures, [framework])
    held = record.version.version_id
    status = read_measure_status(
        runner.networks,
        record.key,
        held,
        runner.solvers,
        retry_token=retry_token,
        framework=record.framework_name,
    )
    validate_result_labels(body.coordinates, record.dimensions)
    table = holder.read_run_values(name, build_run_values_query(body), version_id=held)
    return build_network_measures(
        held, body, table, framework, status.computing, build_unavailable_measures(status.failed)
    )


def _read_solved_record(holder: Project, name: str, version: VersionId | None) -> NetworkRecord:
    """The record of the version to read results from, refusing one that holds none."""
    record = (
        holder.get_results_record(name)
        if version is None
        else holder.get_network_record(name, version_id=version)
    )
    if record.version.status is not NetworkStatus.SUCCEEDED:
        raise NetworkNotSolvedError(holder.name, name, record.version.status.value)
    return record


@router.get(
    "/frameworks",
    operation_id="list_frameworks",
    response_model=schemas.FrameworkPage,
    responses=_NOT_MODIFIED,
    tags=["registry"],
    description="The frameworks this deployment has installed, by name.",
)
def list_frameworks(
    response: Response, if_none_match: IfNoneMatch = None
) -> schemas.FrameworkPage | Response:
    installed = sorted(Framework.list_frameworks(), key=lambda framework: framework.normalised_name)
    items = [_build_framework_resource(framework) for framework in installed]
    etag = _build_etag(_hash_revisions([item.revision for item in items]))
    return _respond_unless_unchanged(
        schemas.FrameworkPage(items=items), etag, if_none_match, response
    )


@router.get(
    "/frameworks/{framework}",
    operation_id="get_framework",
    response_model=schemas.Framework,
    responses={**schemas.build_problem_responses(404), **_NOT_MODIFIED},
    tags=["registry"],
)
def get_framework(
    framework: FrameworkSegment, response: Response, if_none_match: IfNoneMatch = None
) -> schemas.Framework | Response:
    body = _build_framework_resource(_get_installed_framework(framework))
    return _respond_unless_unchanged(body, _build_etag(body.revision), if_none_match, response)


@router.get(
    "/capabilities",
    operation_id="get_capabilities",
    response_model=schemas.Capabilities,
    responses=_NOT_MODIFIED,
    tags=["capabilities"],
    description=(
        "What a user can do on this server. A capability is named for what the user can do, "
        "and `reason` is a fixed slug to match on."
    ),
)
def get_capabilities(
    response: Response,
    capabilities: Annotated[Capabilities, Depends(build_capabilities_dependency)],
    if_none_match: IfNoneMatch = None,
) -> schemas.Capabilities | Response:
    body = schemas.Capabilities.model_validate(capabilities, from_attributes=True)
    etag = _build_etag(_hash_revisions([body.model_dump_json()]))
    return _respond_unless_unchanged(body, etag, if_none_match, response)


@router.get(
    "/version",
    operation_id="get_version",
    response_model=schemas.AppVersion,
    tags=["capabilities"],
    description=(
        "The version of this server, the release channel it was built for, and the newest "
        "release on that channel when it is newer than this one."
    ),
)
def get_version(check_releases: CheckReleases) -> schemas.AppVersion:
    release = get_release()
    newer = find_newer_release(release, enabled=check_releases)
    return schemas.AppVersion(
        version=release.version,
        channel=release.channel,
        newer_release=(
            None
            if newer is None
            else schemas.NewerRelease(version=newer.version, tag=newer.tag, url=newer.url)
        ),
    )


def _get_installed_framework(name: str) -> Framework:
    try:
        return Framework.get(name)
    except UnknownFrameworkError as error:
        raise FrameworkNotFoundError(str(error)) from error


def _get_declared_component_type(framework: Framework, url_token: str) -> ComponentType:
    return _get_path_component_type(ComponentTypeSpellings(framework.component_types), url_token)


def _get_path_component_type(spellings: ComponentTypeSpellings, url_token: str) -> ComponentType:
    with _name_a_missing_path_type():
        return spellings.get_component_type_by_url_token(url_token)


@contextmanager
def _name_a_missing_path_type() -> Iterator[None]:
    try:
        yield
    except UnknownComponentTypeError as error:
        raise ComponentTypeNotFoundError(str(error)) from error


def _build_framework_resource(framework: Framework) -> schemas.Framework:
    return schemas.Framework(
        name=framework.name,
        version=framework.version,
        revision=framework.revision,
        component_type_count=len(framework.component_types),
        supports_constraints=framework.supports_constraints,
    )


def _hash_revisions(revisions: list[str]) -> str:
    return "sha256:" + hashlib.sha256("\n".join(revisions).encode("utf-8")).hexdigest()


def _build_etag(revision: str) -> str:
    return f'"{revision}"'


def _build_described_etag(revision: str, descriptions: bool) -> str:
    marker = "descriptions" if descriptions else "no-descriptions"
    return _build_etag(_hash_revisions([revision, marker]))


Body = TypeVar("Body")


def _respond_unless_unchanged(
    body: Body, etag: str, if_none_match: str | None, response: Response
) -> Body | Response:
    if _is_unchanged(etag, if_none_match):
        return _build_not_modified(etag)
    response.headers.update(_build_validators(etag))
    return body


def _build_not_modified(etag: str, cache_control: str = _NO_CACHE) -> Response:
    # GZipMiddleware adds this Vary to the 200 but sends an empty 304 as it is.
    headers = {**_build_validators(etag, cache_control), "Vary": "Accept-Encoding"}
    return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)


def _build_validators(etag: str, cache_control: str = _NO_CACHE) -> dict[str, str]:
    return {"ETag": etag, "Cache-Control": cache_control}


def _is_unchanged(etag: str, if_none_match: str | None) -> bool:
    """Compared weakly, as RFC 9110 has If-None-Match compared: a proxy that compresses
    the body hands the client back a ``W/`` form of the tag."""
    if if_none_match is None:
        return False
    offered = _parse_offered_tags(if_none_match)
    return _ANY_TAG in offered or etag in offered


_ANY_TAG = "*"

_OFFERED_TAG = re.compile(r'(?:W/)?"[^"]*"')
"""One entity-tag of an ``If-None-Match``: a quoted tag, weak or strong. A tag may hold the
comma that separates two of them, so the list is read tag by tag rather than split on every
comma."""

_OFFERED_TAG_LIST = re.compile(rf"\s*{_OFFERED_TAG.pattern}(?:\s*,\s*{_OFFERED_TAG.pattern})*\s*")
"""A whole ``If-None-Match`` field of entity-tags."""


def _parse_offered_tags(if_none_match: str) -> set[str]:
    """RFC 9110 has ``*`` as the whole field, and otherwise a complete list of entity-tags.
    A malformed field offers nothing: reading the tags out of what is left of it would let
    ``junk"a-digest"`` answer 304."""
    if if_none_match.strip() == _ANY_TAG:
        return {_ANY_TAG}
    if _OFFERED_TAG_LIST.fullmatch(if_none_match) is None:
        return set()
    return {tag.removeprefix("W/") for tag in _OFFERED_TAG.findall(if_none_match)}


def _is_any_tag_offered(if_none_match: str | None) -> bool:
    """Whether the request offers ``*``, which RFC 9110 has match every representation the
    server holds."""
    return if_none_match is not None and _ANY_TAG in _parse_offered_tags(if_none_match)


@router.get(
    "/frameworks/{framework}/component-types",
    operation_id="list_framework_component_types",
    response_model=schemas.ComponentTypeSummaryPage,
    responses={**schemas.build_problem_responses(404), **_NOT_MODIFIED},
    tags=["registry"],
    description=(
        "The component types the framework defines, by url token. Each type's description "
        "is left out unless `descriptions=true`."
    ),
)
def list_framework_component_types(
    framework: FrameworkSegment,
    response: Response,
    if_none_match: IfNoneMatch = None,
    descriptions: DescriptionsQuery = False,
) -> schemas.ComponentTypeSummaryPage | Response:
    found = _get_installed_framework(framework)
    body = build_component_type_summary_page(found, descriptions)
    etag = _build_described_etag(found.revision, descriptions)
    return _respond_unless_unchanged(body, etag, if_none_match, response)


@router.get(
    "/frameworks/{framework}/component-types/{type}",
    operation_id="get_framework_component_type",
    response_model=schemas.ComponentTypeDescription,
    responses={**schemas.build_problem_responses(404), **_NOT_MODIFIED},
    tags=["registry"],
    description=(
        "One component type the framework defines, with its fields in declared order. The "
        "type's and each field's description are left out unless `descriptions=true`."
    ),
)
def get_framework_component_type(
    framework: FrameworkSegment,
    component_type: ComponentTypeSegment,
    response: Response,
    if_none_match: IfNoneMatch = None,
    descriptions: DescriptionsQuery = False,
) -> schemas.ComponentTypeDescription | Response:
    found = _get_installed_framework(framework)
    declared = _get_declared_component_type(found, component_type)
    body = build_component_type_description(declared, found.component_types, descriptions)
    etag = _build_described_etag(found.revision, descriptions)
    return _respond_unless_unchanged(body, etag, if_none_match, response)


@router.get(
    "/frameworks/{framework}/component-types/{type}/standard-types",
    operation_id="list_framework_standard_types",
    response_model=schemas.StandardTypePage,
    responses={**schemas.build_problem_responses(404), **_NOT_MODIFIED},
    tags=["registry"],
    description=(
        "The catalogue the framework ships for one component type, by name, which a field "
        "whose reference is also_catalogue may name in place of a component."
    ),
)
def list_framework_standard_types(
    framework: FrameworkSegment,
    component_type: ComponentTypeSegment,
    response: Response,
    if_none_match: IfNoneMatch = None,
) -> schemas.StandardTypePage | Response:
    found = _get_installed_framework(framework)
    declared = _get_declared_component_type(found, component_type)
    body = build_standard_type_page(found, declared)
    return _respond_unless_unchanged(body, _build_etag(found.revision), if_none_match, response)


@router.get(
    "/frameworks/{framework}/view-presets",
    operation_id="list_framework_view_presets",
    response_model=schemas.ViewPresetPage,
    responses={**schemas.build_problem_responses(404), **_NOT_MODIFIED},
    tags=["registry"],
    description=(
        "The quantities the framework offers a view of its networks, each a title and a "
        "query, in the order it declares them."
    ),
)
def list_framework_view_presets(
    framework: FrameworkSegment, response: Response, if_none_match: IfNoneMatch = None
) -> schemas.ViewPresetPage | Response:
    found = _get_installed_framework(framework)
    body = schemas.ViewPresetPage(items=[*found.view_presets])
    return _respond_unless_unchanged(body, _build_etag(found.revision), if_none_match, response)


@router.get(
    "/frameworks/{framework}/starting-views",
    operation_id="list_framework_starting_views",
    response_model=schemas.StartingViewPage,
    responses={**schemas.build_problem_responses(404), **_NOT_MODIFIED},
    tags=["registry"],
    description=(
        "The views a network of the framework shows before anybody saves one, in the "
        "order the tabs open, so the first is the view a page opens on. A starting view "
        "carries no id and no revision, because the server stores none of it until a "
        "client saves one."
    ),
)
def list_framework_starting_views(
    framework: FrameworkSegment, response: Response, if_none_match: IfNoneMatch = None
) -> schemas.StartingViewPage | Response:
    found = _get_installed_framework(framework)
    body = schemas.StartingViewPage(items=[*found.starting_views.views])
    return _respond_unless_unchanged(body, _build_etag(found.revision), if_none_match, response)


@router.get(
    "/frameworks/{framework}/solve-options",
    operation_id="list_framework_solve_options",
    response_model=schemas.SolveOptionPage,
    responses={**schemas.build_problem_responses(404), **_NOT_MODIFIED},
    tags=["registry"],
    description=(
        "The options a run of a network on this framework may choose in `solve_params`, "
        "in the order the framework declares them. Some frameworks narrow a choice that "
        "depends on the machine, such as the solver, to what this deployment can solve "
        "with. Each option's description is left out unless `descriptions=true`."
    ),
)
def list_framework_solve_options(
    framework: FrameworkSegment,
    response: Response,
    runner: RunnerDep,
    if_none_match: IfNoneMatch = None,
    descriptions: DescriptionsQuery = False,
) -> schemas.SolveOptionPage | Response:
    found = _get_installed_framework(framework)
    options = runner.build_solve_options(found.name)
    body = schemas.SolveOptionPage(
        items=[build_solve_option(option, descriptions) for option in options.options]
    )
    revision = _hash_revisions([found.revision, options.revision])
    etag = _build_described_etag(revision, descriptions)
    return _respond_unless_unchanged(body, etag, if_none_match, response)


@router.get(
    "/frameworks/{framework}/methods",
    operation_id="list_framework_methods",
    response_model=schemas.RunMethodPage,
    responses={**schemas.build_problem_responses(404), **_NOT_MODIFIED},
    tags=["registry"],
    description=(
        "The methods a run of a network on this framework may name in `method`, the "
        "default method first, each with what it needs, what the version it writes holds, "
        "and the options it takes in `solve_params`. A choice that depends on the machine "
        "offers only what this deployment can solve with, as `solve-options` does. Each "
        "method's and each option's description is left out unless `descriptions=true`."
    ),
)
def list_framework_methods(
    framework: FrameworkSegment,
    response: Response,
    runner: RunnerDep,
    if_none_match: IfNoneMatch = None,
    descriptions: DescriptionsQuery = False,
) -> schemas.RunMethodPage | Response:
    found = _get_installed_framework(framework)
    methods = runner.list_methods(found.name)
    body = build_run_method_page(methods, descriptions)
    revision = _hash_revisions([found.revision, *(method.options.revision for method in methods)])
    etag = _build_described_etag(revision, descriptions)
    return _respond_unless_unchanged(body, etag, if_none_match, response)


@router.get(
    "/frameworks/{framework}/constraint-vocabulary",
    operation_id="get_framework_constraint_vocabulary",
    response_model=schemas.ConstraintVocabulary,
    responses={**schemas.build_problem_responses(404), **_NOT_MODIFIED},
    tags=["registry"],
    description=(
        "The quantities a custom constraint of a network on this framework may name, each "
        "with the filter keys it takes, and the keys a run's measures may be grouped and "
        "filtered by. Empty for a framework that publishes none."
    ),
)
def get_framework_constraint_vocabulary(
    framework: FrameworkSegment, response: Response, if_none_match: IfNoneMatch = None
) -> schemas.ConstraintVocabulary | Response:
    found = _get_installed_framework(framework)
    body = build_constraint_vocabulary(found)
    return _respond_unless_unchanged(body, _build_etag(found.revision), if_none_match, response)


@router.get(
    "/frameworks/{framework}/measures",
    operation_id="get_framework_measures",
    response_model=schemas.FrameworkMeasures,
    responses={**schemas.build_problem_responses(404), **_NOT_MODIFIED},
    tags=["registry"],
    description=(
        "The measures and built-ins a derived value on a network of this framework may "
        "call, each with its arguments, a description, the base unit its values are in "
        "and its dimensions."
    ),
)
def get_framework_measures(
    framework: FrameworkSegment, response: Response, if_none_match: IfNoneMatch = None
) -> schemas.FrameworkMeasures | Response:
    found = _get_installed_framework(framework)
    body = schemas.FrameworkMeasures(
        measures=[_build_measure_description(held) for held in found.measures],
        built_ins=[_build_measure_description(held) for held in _list_built_ins(found)],
    )
    etag = _build_etag(_hash_revisions([found.revision, body.model_dump_json()]))
    return _respond_unless_unchanged(body, etag, if_none_match, response)


@router.get(
    "/frameworks/{framework}/figures",
    operation_id="get_framework_figures",
    response_model=schemas.FrameworkFigures,
    responses={**schemas.build_problem_responses(404), **_NOT_MODIFIED},
    tags=["registry"],
    description=(
        "The headline figures a network of this framework carries, each with the formula "
        "that works it out, the unit its value is in, whether a solve's results are needed "
        "to work it out, the key it is grouped by, and how it reduces each group."
    ),
)
def get_framework_figures(
    framework: FrameworkSegment, response: Response, if_none_match: IfNoneMatch = None
) -> schemas.FrameworkFigures | Response:
    found = _get_installed_framework(framework)
    body = schemas.FrameworkFigures(
        figures=[
            _build_figure_description(figure, found)
            for figure in list_framework_figures(found.name)
        ]
    )
    etag = _build_etag(_hash_revisions([found.revision, body.model_dump_json()]))
    return _respond_unless_unchanged(body, etag, if_none_match, response)


def _build_figure_description(figure: Figure, framework: Framework) -> schemas.FigureDescription:
    return schemas.FigureDescription(
        name=figure.name,
        expression=figure.expression,
        unit=figure.unit,
        is_result_figure=figure.is_result_figure,
        group_by=figure.group_by,
        aggregate=figure.aggregate,
        hash=figure.hash_definition(),
        component_tokens=_list_component_tokens(figure, framework),
    )


def _list_component_tokens(figure: Figure, framework: Framework) -> list[str]:
    """The url token of each component type the figure names, as a network's
    ``component_counts`` keys them, so a client knows whether the network holds any."""
    found = (
        framework.find_component_type(component_type)
        for component_type in list_figure_component_types(figure)
    )
    return sorted(declared.url_token for declared in found if declared is not None)


def _list_built_ins(framework: Framework) -> list[Measure]:
    return [*list_built_ins(framework), *list_run_level_built_ins(framework.money_unit)]


def _build_measure_description(measure: Measure) -> schemas.MeasureDescription:
    return schemas.MeasureDescription(
        name=measure.name,
        arguments=list(measure.arguments),
        description=measure.description,
        unit=measure.unit,
        dimensions=[Dimension(held) for held in measure.dimensions],
        component_types=(
            None if measure.component_types is None else sorted(measure.component_types)
        ),
    )


def _validate_component_type_matches(declared: ComponentType, discriminator: str | None) -> None:
    """``declared`` is the type the path segment already resolved to, so the body's
    discriminator is compared against its singular name exactly - a body spelling the
    plural, or a different casing, is a mismatch."""
    if discriminator != declared.name:
        raise ComponentTypeMismatchError(
            f"component_type {discriminator!r} is not the type the path segment "
            f"{declared.url_token!r} addresses, which is {declared.name!r}"
        )


_HELD_SERIES_REMEDY_IN_A_FORM = "remove the series in the same request or leave out the value"


def _validate_the_if_match_is_current(read: VersionId, if_match: VersionId | None) -> None:
    """Raise 412 when `If-Match` names another version than ``read``. Call this before any
    refusal that depends on the network's content: a client that read an older version may
    no longer see that refusal after re-reading."""
    if if_match is not None and if_match != read:
        raise PreconditionFailedError(if_match, read)


def _get_version_id(network: Network) -> str:
    version_id = network.version
    assert version_id is not None  # loaded from storage, so it was read at a version
    return version_id


def _build_declared_body(body: dict[str, Any], declared: ComponentType) -> schemas.ComponentBody:
    return {**body, "component_type": declared.name}


def _build_written_body(
    body: Mapping[str, Any], spellings: ComponentTypeSpellings
) -> schemas.ComponentBody:
    """A component stored under a different casing (`bus`) still goes out under the declared
    spelling (`Bus`), because the write path compares the discriminator exactly."""
    declared = spellings.get_declared_type(str(body["component_type"]))
    return _build_declared_body(dict(body), declared)


# -- imports -----------------------------------------------------------------

IMPORT_FILE_PART = "file"


@router.post(
    "/projects/{project}/networks:import",
    operation_id="import_network",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=schemas.NetworkImport,
    responses=schemas.build_problem_responses(404, 409, 413, 415, 422, 503),
    tags=["imports"],
    description=(
        "Upload a network file to import as version 1 of a new network. The file is the "
        "form's one part; the network's name, file format, title and description travel in "
        "the query. The import is queued and runs as a job: poll the Location until it "
        "ends. A missing project, a name the project holds and a format this deployment "
        "cannot import are refused before the file is kept, as is a file over the "
        "server's size limit."
    ),
    # Stated here because the route reads the form as it streams rather than through
    # FastAPI, which would leave nothing to describe it from.
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                FORM_MEDIA_TYPE: {
                    "schema": {
                        "type": "object",
                        "required": [IMPORT_FILE_PART],
                        "properties": {
                            IMPORT_FILE_PART: {"type": "string", "format": "binary"},
                        },
                    }
                }
            },
        }
    },
)
async def import_network(
    project: ProjectSegment,
    name: Annotated[schemas.AddressableName, Query()],
    file_format: Annotated[schemas.TrimmedName, Query(alias="format")],
    request: Request,
    response: Response,
    imports: NetworkImportsDep,
    max_bytes: MaxImportBytes,
    title: VersionTitleQuery = None,
    description: VersionDescriptionQuery = None,
) -> schemas.NetworkImport:
    _validate_media_type(request, FORM_MEDIA_TYPE)
    body = _iterate_chunks_on_the_loop(request.stream(), asyncio.get_running_loop())
    given = description if description and description.strip() else None

    def submit() -> NetworkImport:
        part = open_file_part(body, request.headers["content-type"], IMPORT_FILE_PART)
        return imports.submit(
            project,
            name,
            part.chunks,
            file_format=file_format,
            file_name=part.file_name,
            max_bytes=max_bytes,
            title=title,
            description=given or build_request_note(request),
            network_description=given,
        )

    submitted = await asyncio.to_thread(submit)
    response.headers["Location"] = _build_path("imports", submitted.import_id)
    return _build_import_resource(submitted, imports.projects)


@router.get(
    "/imports/{id}",
    operation_id="get_import",
    response_model=schemas.NetworkImport,
    responses=schemas.build_problem_responses(404),
    tags=["imports"],
)
def get_import(import_id: ImportIdSegment, imports: NetworkImportsDep) -> schemas.NetworkImport:
    return _build_import_resource(imports.get(import_id), imports.projects)


@router.post(
    "/imports/{id}:cancel",
    operation_id="cancel_import",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=schemas.NetworkImport,
    responses=schemas.build_problem_responses(404, 409),
    tags=["imports"],
    description=(
        "Cancel a queued or running import. The import reads as `cancelled` at once; a "
        "running one stops before its next step and deletes any network it saved, which is "
        "why the answer is 202. Cancelling a cancelled import changes nothing. An import "
        "that succeeded or failed, or whose saved network holds a version another write "
        "added, is refused with 409 `import-finished`."
    ),
)
def cancel_import(import_id: ImportIdSegment, imports: NetworkImportsDep) -> schemas.NetworkImport:
    return _build_import_resource(imports.cancel(import_id), imports.projects)


# -- exports -----------------------------------------------------------------

OCTET_STREAM_MEDIA_TYPE = "application/octet-stream"
_EXPORT_CHUNK_BYTES = 1024 * 1024


@router.post(
    "/projects/{project}/networks/{name}:export",
    operation_id="export_network",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=schemas.NetworkExport,
    responses=schemas.build_problem_responses(404, 422, 503),
    tags=["exports"],
    description=(
        "Export one version of the network to one file, in a format of the network's own "
        "framework. The export is queued and runs as a job: poll the Location until it "
        "ends, then download its file. A missing network or version, and a format this "
        "deployment cannot export for the network's framework, are refused."
    ),
)
def export_network(
    project: ProjectSegment,
    name: NetworkNameSegment,
    file_format: Annotated[schemas.TrimmedName, Query(alias="format")],
    response: Response,
    exports: NetworkExportsDep,
    version: VersionQuery = None,
) -> schemas.NetworkExport:
    submitted = exports.submit(project, name, file_format=file_format, version_id=version)
    response.headers["Location"] = _build_path("exports", submitted.export_id)
    return _build_export_resource(submitted, exports)


@router.get(
    "/exports/{id}",
    operation_id="get_export",
    response_model=schemas.NetworkExport,
    responses=schemas.build_problem_responses(404),
    tags=["exports"],
)
def get_export(export_id: ExportIdSegment, exports: NetworkExportsDep) -> schemas.NetworkExport:
    return _build_export_resource(exports.get(export_id), exports)


@router.post(
    "/exports/{id}:cancel",
    operation_id="cancel_export",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=schemas.NetworkExport,
    responses=schemas.build_problem_responses(404, 409),
    tags=["exports"],
    description=(
        "Cancel a queued or running export. The export reads as `cancelled` at once; a "
        "running one stops the write of its file, which is why the answer is 202. Every "
        "object the export left, its file included, is deleted. Cancelling a cancelled "
        "export changes nothing. An export that succeeded or failed is refused with 409 "
        "`export-finished`."
    ),
)
def cancel_export(export_id: ExportIdSegment, exports: NetworkExportsDep) -> schemas.NetworkExport:
    return _build_export_resource(exports.cancel(export_id), exports)


@router.get(
    "/exports/{id}/file",
    operation_id="get_export_file",
    responses={
        # The file format names the extension, and so the type.
        200: {"content": {"*/*": {"schema": {"type": "string", "format": "binary"}}}},
        **schemas.build_problem_responses(404, 409, 410),
    },
    response_class=StreamingResponse,
    tags=["exports"],
    description=(
        "The export's file, as an attachment named for the network and the format's file "
        "extension. A full download deletes the file, and so does a restart of the server; "
        "a download that breaks keeps it."
    ),
)
def get_export_file(export_id: ExportIdSegment, exports: NetworkExportsDep) -> StreamingResponse:
    exported, stream = exports.open_file(export_id)
    file_name = exported.request.file_name
    return _DeleteWhenSentResponse(
        _iterate_export_file(stream),
        on_sent=partial(exports.discard_file, export_id),
        # guess_file_type, not guess_type: the latter reads its argument as a URL, and a
        # network name may hold ':' and ',', which would let the name choose the media type.
        media_type=mimetypes.guess_file_type(file_name)[0] or OCTET_STREAM_MEDIA_TYPE,
        headers={"Content-Disposition": _build_attachment_disposition(file_name)},
    )


class _DeleteWhenSentResponse(StreamingResponse):
    """Not a ``BackgroundTask``: under ASGI 2.3, which uvicorn speaks, Starlette runs one
    after a disconnect too. Not inside ``stream_response``: the server's ``http.disconnect``
    that follows the last frame cancels it."""

    def __init__(
        self,
        content: Iterator[bytes],
        *,
        on_sent: Callable[[], None],
        media_type: str,
        headers: Mapping[str, str],
    ) -> None:
        super().__init__(content, media_type=media_type, headers=headers)
        self._on_sent = on_sent
        self._is_sent = False

    @override
    async def stream_response(self, send: Send) -> None:
        await super().stream_response(send)
        self._is_sent = True

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        await super().__call__(scope, receive, send)
        if self._is_sent:
            await asyncio.to_thread(self._on_sent)


def _iterate_export_file(stream: SeekableBinaryStream) -> Iterator[bytes]:
    with stream:
        while chunk := stream.read(_EXPORT_CHUNK_BYTES):
            yield chunk


def _build_export_resource(
    exported: NetworkExport, exports: NetworkExports
) -> schemas.NetworkExport:
    request = exported.request
    outcome = exported.outcome
    return schemas.NetworkExport(
        id=exported.export_id,
        status=exported.status,
        project=serialize_project_name(request.project),
        name=request.name,
        version_id=request.version_id,
        framework=request.framework,
        format=request.format,
        file_name=request.file_name,
        has_file=exports.has_file(exported),
        submitted_at=exported.created_at,
        started_at=exported.started_at,
        finished_at=exported.finished_at,
        error=outcome.detail if outcome else None,
        failure_reason=outcome.failure_reason if outcome else None,
        problems=[_build_problem(problem) for problem in (outcome.problems if outcome else ())],
    )


_NETWORK_FILE_WARNING = "network-file-warning"
_NETWORK_FILE_VALUE_LEFT_OUT = "network-file-value-left-out"


def _build_import_resource(
    imported: NetworkImport, projects: ProjectFactory
) -> schemas.NetworkImport:
    request = imported.request
    outcome = imported.outcome
    return schemas.NetworkImport(
        id=imported.import_id,
        status=imported.status,
        phase=imported.phase,
        project=serialize_project_name(request.project),
        name=request.name,
        framework=request.framework,
        format=request.format,
        file_name=request.file_name,
        submitted_at=imported.created_at,
        started_at=imported.started_at,
        finished_at=imported.finished_at,
        error=outcome.detail if outcome else None,
        failure_reason=outcome.failure_reason if outcome else None,
        load_failure_reason=_parse_load_failure_reason(outcome),
        network=_find_imported_network(imported, projects),
        problems=[_build_problem(problem) for problem in (outcome.problems if outcome else ())],
        warnings=[
            _build_import_warning(warning) for warning in (outcome.warnings if outcome else ())
        ],
        dropped_warnings=outcome.dropped_warnings if outcome else 0,
    )


def _build_problem(problem: LocatedMessage) -> schemas.LocatedMessage:
    return schemas.LocatedMessage(
        type=problem.type,
        component_type=problem.component_type,
        name=problem.name,
        attribute=problem.attribute,
        message=problem.message,
    )


def _build_import_warning(warning: NetworkFileWarning) -> schemas.LocatedMessage:
    return schemas.LocatedMessage(
        type=_NETWORK_FILE_VALUE_LEFT_OUT if warning.value_left_out else _NETWORK_FILE_WARNING,
        component_type=warning.component_type,
        name=warning.name,
        attribute=warning.attribute,
        message=warning.message,
    )


def _parse_load_failure_reason(outcome: ImportOutcome | None) -> LoadFailureReason | None:
    if outcome is None or outcome.load_failure_reason is None:
        return None
    return LoadFailureReason(outcome.load_failure_reason)


def _find_imported_network(
    imported: NetworkImport, projects: ProjectFactory
) -> schemas.Network | None:
    """``None`` until the import succeeds, and once the version it wrote is gone."""
    if imported.outcome is None or imported.outcome.version_id is None:
        return None
    request = imported.request
    try:
        record = projects.get(request.project).get_network_record(
            request.name, version_id=imported.outcome.version_id
        )
    except (ProjectNotFoundError, NetworkNotFoundError, VersionNotFoundError):
        return None
    return _build_network_resource(record)


# -- runs --------------------------------------------------------------------


@router.get(
    "/projects/{project}/networks/{name}/methods",
    operation_id="list_network_methods",
    response_model=schemas.NetworkMethodPage,
    responses=schemas.build_problem_responses(404),
    tags=["runs"],
    description=(
        "Whether each method the network's framework declares can run on the network's "
        "latest version, in the order list_framework_methods lists them. A method that "
        "cannot names the first of its preconditions the version does not meet as its "
        "`reason`, the slug a run submitted with it is refused with. `warnings` names what "
        "a run of the method on the version may not do as a user expects, though it can run."
    ),
)
def list_network_methods(
    project: ProjectSegment,
    name: NetworkNameSegment,
    response: Response,
    projects: ProjectsDep,
) -> schemas.NetworkMethodPage:
    network = _get_network_without_series_values(project, name, projects)
    version_id = network.version
    assert version_id is not None
    _set_etag(response, version_id)
    return schemas.NetworkMethodPage(
        version_id=version_id,
        items=[
            schemas.NetworkMethod(
                name=availability.method,
                is_available=availability.is_available,
                reason=None if availability.reason is None else availability.reason.name,
                detail=availability.detail,
                warnings=list(availability.warnings),
            )
            for availability in network.list_method_availability()
        ],
    )


@router.post(
    "/projects/{project}/networks/{name}/runs",
    operation_id="create_run",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=schemas.Run,
    responses=schemas.build_problem_responses(404, 409, 412, 422, 503),
    tags=["runs"],
    description=(
        "Submit a run for the stored network's latest version, or, with `If-Match`, for "
        "the version it names while that is still the latest. `method` names one of the "
        "framework's methods; left out, the run takes the framework's default method. "
        "`solve_params` chooses how it is solved, from that method's options; left out, "
        "the run is solved with the method's defaults."
    ),
)
def create_run(
    project: ProjectSegment,
    name: NetworkNameSegment,
    response: Response,
    runner: RunnerDep,
    projects: ProjectsDep,
    body: Annotated[schemas.RunCreate | None, RequestBody()] = None,
    idempotency_key: IdempotencyKey = None,
    if_match: IfMatch = None,
) -> schemas.Run:
    network = _get_network_without_series_values(project, name, projects)
    _validate_the_if_match_is_current(VersionId(_get_version_id(network)), if_match)
    asked = body or schemas.RunCreate()
    submitted = network.solve(
        method=asked.method,
        params=asked.solve_params,
        runner=runner,
        idempotency_key=idempotency_key,
    )
    response.headers["Location"] = _build_path("runs", submitted.run_id)
    view = runner.get_run_view(submitted.run_id)
    return _build_run_resource(view.run, view.latest_attempt)


@router.get(
    "/runs",
    operation_id="list_runs",
    response_model=schemas.RunPage,
    responses=schemas.build_problem_responses(422),
    tags=["runs"],
    description=(
        "One page of the runs, newest first. `project` keeps one project's runs, and "
        "`network` beside it one network's; `network` without `project` is refused."
    ),
)
def list_runs(
    runner: RunnerDep,
    project: RunFilterQuery = None,
    network: RunFilterQuery = None,
    limit: PageLimit = 50,
    offset: PageOffset = 0,
) -> schemas.RunPage:
    run_filter = _build_run_filter(project, network)
    views = runner.list_runs(run_filter, offset=offset, limit=limit)
    return schemas.RunPage(
        items=[_build_run_resource(view.run, view.latest_attempt) for view in views],
        total=runner.read_run_count(run_filter),
        limit=limit,
        offset=offset,
    )


def _build_run_filter(project: str | None, network: str | None) -> RunFilter:
    if network is not None and project is None:
        raise RequestValidationError(
            [
                {
                    "loc": ("query", "network"),
                    "msg": "a network is named within its project, so `project` is required",
                    "type": "missing",
                }
            ]
        )
    return RunFilter(
        project=None if project is None else parse_project_segment(project), network=network
    )


@router.get(
    "/runs/{id}",
    operation_id="get_run",
    response_model=schemas.Run,
    responses=schemas.build_problem_responses(404),
    tags=["runs"],
)
def get_run(run_id: RunIdSegment, runner: RunnerDep) -> schemas.Run:
    view = runner.get_run_view(run_id)
    return _build_run_resource(view.run, view.latest_attempt)


@router.post(
    "/runs/{id}/cancel",
    operation_id="cancel_run",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=schemas.Run,
    responses=schemas.build_problem_responses(404, 409),
    tags=["runs"],
    description=(
        "Cancel a queued or running run. The run reads as `cancelled` at once; a solve "
        "that runs now stops within a second or so, which is why the answer is 202. "
        "Cancelling a cancelled run changes nothing. A run that succeeded or failed is "
        "refused with 409 `run-finished`, and a run that began to write its results with "
        "409 `run-writing-results`."
    ),
)
def cancel_run(run_id: RunIdSegment, runner: RunnerDep) -> schemas.Run:
    runner.cancel(run_id)
    view = runner.get_run_view(run_id)
    return _build_run_resource(view.run, view.latest_attempt)


@router.get(
    "/runs/{id}/log",
    operation_id="get_run_log",
    response_model=schemas.RunLogPage,
    responses=schemas.build_problem_responses(404, 422),
    tags=["runs"],
)
def get_run_log(
    run_id: RunIdSegment,
    runner: RunnerDep,
    after: RunLogAfter = None,
    limit: RunLogLimit = 1000,
) -> schemas.RunLogPage:
    # Read before the log: an attempt writes its last line before it ends, so a run that
    # had ended by now has nothing left to write. Read after, a line could slip between.
    has_ended = runner.get_latest_job(run_id).status.is_terminal
    log = runner.runs.read_log(run_id, after=after, limit=limit)
    return schemas.RunLogPage(
        lines=log.lines,
        next_after=log.lines[-1].seq if log.lines else after,
        complete=has_ended and (after is None or len(log.lines) < limit),
        attempt=_build_log_attempt(log.attempt),
    )


def _build_log_attempt(attempt: JobAttempt | None) -> schemas.RunLogAttempt | None:
    if attempt is None:
        return None
    return schemas.RunLogAttempt(
        job_id=attempt.job_id, attempt=attempt.attempt, restart=attempt.restart
    )


@router.get(
    "/runs/{id}/results",
    operation_id="get_run_results",
    response_model=schemas.RunResults,
    responses=schemas.build_problem_responses(404, 409, 422),
    tags=["runs"],
)
def get_run_results(
    run_id: RunIdSegment, runner: RunnerDep, coordinate: CoordinateQuery
) -> schemas.RunResults:
    result = runner.get_result(run_id)
    validate_result_labels(coordinate, result.dimensions)
    return schemas.RunResults(
        run_id=run_id,
        objective=find_objective(result, f"run {run_id!r}"),
        snapshots=list(result.timesteps),
        outputs=build_outputs(build_result_at_labels(result, coordinate, result.dimensions)),
        constraints=build_constraint_results(result),
        global_constraints=build_global_constraint_results(result),
    )


@router.post(
    "/runs/{id}/measures:query",
    operation_id="query_run_measures",
    response_model=schemas.RunMeasures,
    responses=schemas.build_problem_responses(404, 409, 422, 501),
    tags=["runs"],
    description=(
        "Sums the measures the run's solve computed per component into the groups the "
        "body names, keeping the components its filters match, and answers each "
        "measure with its unit. A run whose solve computed no measures answers each "
        "measure with no rows, and a measure the measures backfill is still to compute "
        "is named in `measures_computing`, or in `measures_unavailable`, with why, when "
        "the backfill could not work it out."
    ),
)
def query_run_measures(
    run_id: RunIdSegment,
    body: schemas.MeasureQuery,
    runner: RunnerDep,
    retry_token: MeasuresRetryTokenDep,
) -> schemas.RunMeasures:
    authored = _read_authored_network(run_id, runner)
    validate_declared_measures(body.measures, [authored.framework])
    return _read_run_measures(run_id, body, runner, authored, retry_token)


class _AuthoredNetwork(NamedTuple):
    key: NetworkKey
    version: VersionId
    framework_name: str
    """As the network spells it."""
    framework: Framework
    dimensions: tuple[NetworkDimension, ...]


def _read_authored_network(run_id: str, runner: Runner) -> _AuthoredNetwork:
    key, version = runner.get_authored_version(run_id)
    try:
        record = runner.networks.get_record(key, version_id=version)
    except (NetworkNotFoundError, VersionNotFoundError) as gone:
        raise UnknownResultError(run_id) from gone
    name = record.framework_name
    return _AuthoredNetwork(key, version, name, get_framework_or_fallback(name), record.dimensions)


def _read_run_measures(
    run_id: str,
    body: schemas.MeasureQuery,
    runner: Runner,
    authored: _AuthoredNetwork,
    retry_token: str,
) -> schemas.RunMeasures:
    """Each measure ``body`` names that the run's framework declares, or each it declares
    where the body names none."""
    try:
        status = read_measure_status(
            runner.networks,
            authored.key,
            authored.version,
            runner.solvers,
            retry_token=retry_token,
            framework=authored.framework_name,
        )
    except (NetworkNotFoundError, VersionNotFoundError) as gone:
        raise UnknownResultError(run_id) from gone
    validate_result_labels(body.coordinates, authored.dimensions)
    table = runner.read_run_values(run_id, build_run_values_query(body))
    return build_run_measures(
        run_id,
        body,
        table,
        authored.framework,
        status.computing,
        build_unavailable_measures(status.failed),
    )


@router.get(
    "/runs/{id}/derived-values",
    operation_id="get_run_derived_values",
    response_model=schemas.DerivedValueResults,
    responses=schemas.build_problem_responses(404, 409, 422, 500),
    tags=["runs"],
    description=(
        "The network's current derived values, worked out from the results of the run, "
        "so a formula edited since shows on every past run. A derived value that cannot "
        "be worked out on the run's version answers its problem in place of a value."
    ),
)
def get_run_derived_values(
    run_id: RunIdSegment,
    runner: RunnerDep,
    projects: ProjectsDep,
    live_limits: LiveEvaluationLimitsDep,
    retry_token: MeasuresRetryTokenDep,
    coordinate: CoordinateQuery,
) -> schemas.DerivedValueResults:
    return _calculate_run_derived_values(
        run_id, runner, projects, live_limits, retry_token, coordinate
    )


@router.post(
    "/runs/{id}/derived-values:calculate",
    operation_id="calculate_run_derived_values",
    response_model=schemas.DerivedValueResults,
    responses=schemas.build_problem_responses(404, 409, 422, 500),
    tags=["runs"],
    description=(
        "The derived values sent, worked out from the results of the run as "
        "`GET /runs/{id}/derived-values` works out the network's own, and saved nowhere. "
        "A derived value that cannot be worked out answers its problem in place of a "
        "value, as `…/derived-values:check` words it. `is_live` says whether the network "
        "is small enough to work out on each pause in typing."
    ),
)
def calculate_run_derived_values(
    run_id: RunIdSegment,
    body: schemas.NetworkDerivedValues,
    runner: RunnerDep,
    projects: ProjectsDep,
    live_limits: LiveEvaluationLimitsDep,
    retry_token: MeasuresRetryTokenDep,
    coordinate: CoordinateQuery,
) -> schemas.DerivedValueResults:
    sent = [DerivedValue.model_validate(held.model_dump()) for held in body.derived_values]
    return _calculate_run_derived_values(
        run_id, runner, projects, live_limits, retry_token, coordinate, sent
    )


def _calculate_run_derived_values(
    run_id: str,
    runner: Runner,
    projects: ProjectFactory,
    live_limits: LiveEvaluationLimits,
    retry_token: str,
    coordinates: Mapping[str, str],
    derived_values: Sequence[DerivedValue] | None = None,
) -> schemas.DerivedValueResults:
    key, version = runner.get_authored_version(run_id)
    holder = projects.get(key.project)
    held = (
        holder.get_network_record(key.name).derived_values
        if derived_values is None
        else derived_values
    )
    try:
        status = read_measure_status(
            runner.networks, key, version, runner.solvers, retry_token=retry_token
        )
        results = holder.calculate_derived_values(
            key.name, version_id=version, derived_values=held, coordinates=coordinates
        )
    except (NetworkNotFoundError, VersionNotFoundError) as gone:
        raise UnknownResultError(run_id) from gone
    return build_derived_value_results(
        results,
        status.computing,
        build_unavailable_measures(status.failed),
        live_limits=live_limits,
    )


_RUN_STATUS_BY_JOB_STATUS = {
    JobStatus.SUBMITTED: schemas.RunStatus.QUEUED,
    JobStatus.RUNNING: schemas.RunStatus.RUNNING,
    JobStatus.SUCCEEDED: schemas.RunStatus.SUCCEEDED,
    JobStatus.FAILED: schemas.RunStatus.FAILED,
    JobStatus.CANCELLED: schemas.RunStatus.CANCELLED,
}


def _build_run_resource(run: Run, attempt: Job) -> schemas.Run:
    return schemas.Run(
        id=run.run_id,
        status=_RUN_STATUS_BY_JOB_STATUS[attempt.status],
        error=_build_error_message(attempt),
        failure_reason=_find_failure_reason(attempt),
        network=_build_run_network(run.input),
        output_version_id=run.output_version_id,
        submitted_at=run.created_at,
        started_at=attempt.started_at,
        finished_at=attempt.finished_at,
        objective=run.objective,
        solve_seconds=run.solve_seconds,
        method=run.method,
        solve_params=dict(run.solve_params),
        warnings=list(run.warnings),
        facts=[*build_run_facts(attempt.status, run.objective, run.solve_seconds)],
    )


def _build_run_network(input: RunInput) -> NetworkRef | None:
    if not isinstance(input, StoredVersionInput):
        return None
    network = input.network
    return network.model_copy(update={"project": serialize_project_name(network.project)})


def _build_error_message(job: Job) -> str | None:
    outcome = job.outcome
    if outcome is None or not outcome.is_failure:
        return None
    return outcome.detail or _build_failure_reason(outcome)


def _find_failure_reason(job: Job) -> FailureReason | None:
    outcome = job.outcome
    if outcome is None or not outcome.is_failure:
        return None
    return outcome.failure_reason


def _build_failure_reason(outcome: Outcome) -> str:
    # A solver is allowed to fail without saying why in words, so fall back to the name
    # of the failure category. Without this a failed run would report no error at all.
    return "unknown error" if outcome.failure_reason is None else outcome.failure_reason.value


# -- workflow runs -----------------------------------------------------------


@router.get(
    "/projects/{project}/workflow-runs",
    operation_id="list_workflow_runs",
    response_model=schemas.WorkflowRunPage,
    responses=schemas.build_problem_responses(422),
    tags=["workflow-runs"],
    description=(
        "One page of the workflow runs that name the project, newest first. A run keeps the "
        "project name that it started with, so a name that the warehouse does not hold lists "
        "the runs that name it, and a run that names no project is in no list. `workflow` "
        "keeps the runs of one workflow of that project."
    ),
)
def list_workflow_runs(
    project: ProjectSegment,
    store: WorkflowRunStoreDep,
    workflow: RunFilterQuery = None,
    limit: PageLimit = 50,
    offset: PageOffset = 0,
) -> schemas.WorkflowRunPage:
    project_filter = WorkflowRunFilter(project=project, workflow_name=workflow)
    records = store.list(project_filter, offset=offset, limit=limit)
    return schemas.WorkflowRunPage(
        items=[build_workflow_run_resource(record) for record in records],
        total=store.read_count(project_filter),
        limit=limit,
        offset=offset,
    )


@router.get(
    "/projects/{project}/workflows",
    operation_id="list_workflows",
    response_model=schemas.WorkflowPage,
    tags=["workflow-runs"],
    description=(
        "Each workflow of the project: the ones the server stores and the ones a run names. "
        "A workflow that a run names comes first, newest run first, and the stored "
        "workflows that no run names follow by name. `version` is the current stored "
        "version and is null for a workflow the server stores nothing of; `latest_run` is "
        "null for a stored workflow that no run has started."
    ),
)
def list_workflows(project: ProjectSegment, store: WorkflowRunStoreDep) -> schemas.WorkflowPage:
    latest_runs = store.list(WorkflowRunFilter(project=project, is_latest_of_each_workflow=True))
    return schemas.WorkflowPage(
        items=_build_workflow_list(_read_stored_workflows(project), latest_runs)
    )


@router.get(
    "/workflow-runs/{id}",
    operation_id="get_workflow_run",
    response_model=schemas.WorkflowRun,
    responses=schemas.build_problem_responses(404),
    tags=["workflow-runs"],
)
def get_workflow_run(
    run_id: WorkflowRunIdSegment, store: WorkflowRunStoreDep
) -> schemas.WorkflowRun:
    return build_workflow_run_resource(store.get(run_id))


@router.post(
    "/workflow-runs/{id}/cancel",
    operation_id="cancel_workflow_run",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=schemas.WorkflowRun,
    responses=schemas.build_problem_responses(404),
    tags=["workflow-runs"],
    description=(
        "Cancels a queued or running workflow run. The run stops before its next step, and "
        "a solve it runs now is asked to stop: the step reads the mark about once a second, "
        "and the solver stops when it next reads the request. A step that is not a solve "
        "runs to its end and keeps its output. A solve that began to write its results runs "
        "to its end and keeps its result. The run waits for that solve, and then stops "
        "before its next step. A run that no live process holds reads `cancelled` at once, "
        "so a run waiting for a process with its step package does not hold its workflow "
        "for good. No process is then left to ask its solve to stop, so a solve that "
        "another process still runs ends on its own. Cancelling a run that has ended "
        "changes nothing, and answers the run as it ended."
    ),
)
def cancel_workflow_run(
    run_id: WorkflowRunIdSegment,
    store: WorkflowRunStoreDep,
    handles: WorkflowRunHandlesDep,
) -> schemas.WorkflowRun:
    handles.get(run_id).cancel()
    return build_workflow_run_resource(store.get(run_id))


@router.get(
    "/workflow-runs/{id}/steps",
    operation_id="list_workflow_run_steps",
    response_model=schemas.WorkflowRunStepPage,
    responses={**schemas.build_problem_responses(404, 422), **_NOT_MODIFIED},
    tags=["workflow-runs"],
    description=(
        "One page of the steps, the loops and the passes that the run started, in the order "
        "that the run first recorded each. The ETag is a digest of the page, so a poll with "
        "`If-None-Match` answers 304 while nothing on the page changed."
    ),
)
def list_workflow_run_steps(
    run_id: WorkflowRunIdSegment,
    store: WorkflowRunStoreDep,
    response: Response,
    limit: PageLimit = 50,
    offset: PageOffset = 0,
    if_none_match: IfNoneMatch = None,
) -> schemas.WorkflowRunStepPage | Response:
    steps = store.list_steps(run_id)
    body = schemas.WorkflowRunStepPage(
        items=[_build_workflow_run_step(step) for step in steps[offset : offset + limit]],
        total=len(steps),
        limit=limit,
        offset=offset,
    )
    etag = _build_etag(_hash_revisions([body.model_dump_json()]))
    return _respond_unless_unchanged(body, etag, if_none_match, response)


@router.get(
    "/workflow-runs/{id}/graph",
    operation_id="get_workflow_run_graph",
    response_model=schemas.WorkflowRunGraph,
    responses=schemas.build_problem_responses(404, 409),
    tags=["workflow-runs"],
    description=(
        "The workflow of the run in its JSON form, read from the code that the run stored, with "
        "that code, the description of each step that it calls, and the value of each variable. "
        "A run whose code this server cannot read, or whose graph the JSON form cannot hold, "
        "answers 409 with the reason."
    ),
)
def get_workflow_run_graph(
    run_id: WorkflowRunIdSegment, store: WorkflowRunStoreDep, object_store: ObjectStoreDep
) -> schemas.WorkflowRunGraph:
    record = store.get(run_id)
    with _validate_readable_run():
        graph = read_run_graph(record, object_store)
        return _build_workflow_run_graph(record, graph, read_run_code(record, object_store))


@router.get(
    "/workflow-runs/{id}/nodes",
    operation_id="list_workflow_run_nodes",
    response_model=schemas.WorkflowRunNodes,
    responses={**schemas.build_problem_responses(404, 409), **_NOT_MODIFIED},
    tags=["workflow-runs"],
    description=(
        "The status of each step, loop and condition of the run's graph, for each pass of the "
        "loops around it, and the status of each pass. A finished-when test has no status. The "
        "ETag is a digest of the body, so a poll with `If-None-Match` answers 304 while nothing "
        "changed."
    ),
)
def list_workflow_run_nodes(
    run_id: WorkflowRunIdSegment,
    store: WorkflowRunStoreDep,
    object_store: ObjectStoreDep,
    response: Response,
    if_none_match: IfNoneMatch = None,
) -> schemas.WorkflowRunNodes | Response:
    # The record before the steps: the engine writes its last steps before the run's end.
    record = store.get(run_id)
    with _validate_readable_run():
        graph = read_run_graph(record, object_store)
    steps = store.list_steps(run_id)
    find_recording_row = build_recording_row_finder(record, lambda: steps, store)
    body = _build_workflow_run_nodes(record, graph, steps, find_recording_row)
    etag = _build_etag(_hash_revisions([body.model_dump_json()]))
    return _respond_unless_unchanged(body, etag, if_none_match, response)


@router.get(
    "/workflow-runs/{id}/preview",
    operation_id="get_workflow_run_step_preview",
    response_model=schemas.StepPreview,
    responses=schemas.build_problem_responses(404, 409, 410, 422),
    tags=["workflow-runs"],
    description=(
        "The first rows of the output of one step of the run. Every step that ended with an "
        "output has a preview, a step that the engine recomputes on a replay included. The "
        "step key goes in the query, because it holds a `/` for each loop around the step. A "
        "step that did not end with an output answers 404 (`step-preview-not-found`), and a "
        "run whose outputs the cache has deleted answers 410 (`step-output-expired`); a "
        "retry cannot bring either back. A read keeps the run's outputs another cache time. A "
        "run whose stored code this server cannot read answers 409 "
        "(`workflow-run-unreadable`), and a malformed step key answers 422."
    ),
)
def get_workflow_run_step_preview(
    run_id: WorkflowRunIdSegment,
    handles: WorkflowRunHandlesDep,
    step: StepKeyQuery,
) -> schemas.StepPreview:
    run = handles.get(run_id)
    with _validate_readable_run():
        return _build_step_preview(run.get_step_preview(step))


@router.post(
    "/workflow-runs/{id}:save-step-output",
    operation_id="save_workflow_run_step_output",
    response_model=schemas.NetworkReference,
    status_code=201,
    responses=schemas.build_problem_responses(404, 409, 410, 422),
    tags=["workflow-runs"],
    description=(
        "Saves the network of one step's output to the warehouse, as a new network or as a "
        "new version of one, and answers the version it saved. The version records this run "
        "and this step, as a version that the run's own save step writes does. An "
        "`as_new_version_of` with no `version_id` takes the version that is current when the "
        "save starts. A second save of one output to one name answers the first version. An "
        "output that holds no network, or more than one, answers 422 "
        "(`network-not-in-output`); a step of an older run, which kept the network of a "
        "solve alone, answers 409 (`step-output-not-kept`); a run whose outputs the cache "
        "has deleted answers 410 "
        "(`step-output-expired`). The Location header points at the network it saved."
    ),
)
def save_workflow_run_step_output(
    run_id: WorkflowRunIdSegment,
    handles: WorkflowRunHandlesDep,
    response: Response,
    body: schemas.SaveStepOutputRequest,
) -> schemas.NetworkReference:
    run = handles.get(run_id)
    with _validate_readable_run():
        saved = run.save_step_output(
            body.step_key,
            as_new_version_of=_build_network_ref(body.as_new_version_of),
            as_new_network=_build_network_ref(body.as_new_network),
            title=body.title,
        )
    reference = _build_network_reference(saved)
    response.headers["Location"] = _build_path(
        "projects", reference.project, "networks", reference.name
    )
    if reference.version_id is not None:
        _set_etag(response, reference.version_id)
    return reference


@router.get(
    "/projects/{project}/workflows/{name}/saved-versions",
    operation_id="list_saved_step_outputs",
    response_model=schemas.SavedStepOutputPage,
    responses=schemas.build_problem_responses(422),
    tags=["workflow-runs"],
    description=(
        "One page of the network versions that the runs of the workflow saved, oldest first, "
        "with the run and the step that made each one. A network renamed since the save, or "
        "one whose project was renamed, reads under the name it has now. A save stays in the "
        "list after its run record is gone, and a workflow that saved nothing answers an "
        "empty page."
    ),
)
def list_saved_step_outputs(
    project: ProjectSegment,
    name: WorkflowNameSegment,
    store: WorkflowRunStoreDep,
    warehouse: WarehouseDep,
    limit: PageLimit = 50,
    offset: PageOffset = 0,
) -> schemas.SavedStepOutputPage:
    saves = list_saved_versions_in(store, warehouse, project=project, workflow_name=name)
    return schemas.SavedStepOutputPage(
        items=[_build_saved_step_output(saved) for saved in saves[offset : offset + limit]],
        total=len(saves),
        limit=limit,
        offset=offset,
    )


def _build_step_preview(preview: StepPreview) -> schemas.StepPreview:
    return schemas.StepPreview(
        step_key=preview.step_key,
        value=preview.value,
        is_cut=preview.is_cut,
        tables=[_build_preview_table(table) for table in preview.tables],
    )


def _build_preview_table(table: PreviewTable) -> schemas.PreviewTable:
    return schemas.PreviewTable(
        name=table.name,
        columns=list(table.columns),
        rows=[list(row) for row in table.rows],
        row_count=table.row_count,
    )


def _build_network_ref(given: schemas.NetworkReference | None) -> NetworkRef | None:
    """The project is read as a path segment is, because the reference that the API wrote
    holds the reserved token for the unassigned project."""
    if given is None:
        return None
    version_id = None if given.version_id is None else VersionId(given.version_id)
    project = parse_project_segment(given.project)
    return NetworkRef(project=project, name=given.name, version_id=version_id)


def _build_network_reference(saved: NetworkRef) -> schemas.NetworkReference:
    return schemas.NetworkReference(
        project=serialize_project_name(saved.project), name=saved.name, version_id=saved.version_id
    )


def _build_saved_step_output(saved: SavedStepOutput) -> schemas.SavedStepOutput:
    return schemas.SavedStepOutput(
        workflow_run_id=saved.workflow_run_id,
        step_key=saved.step_key,
        network=_build_network_reference(saved.network),
        saved_at=saved.saved_at,
    )


_UNREADABLE_RUN_ERRORS: Final = (
    StoredModuleNotFoundError,
    StoredModuleChangedError,
    NotGeneratedCodeError,
    StepPackageBrokenError,
    UnconvertibleGraphError,
)


@contextmanager
def _validate_readable_run() -> Iterator[None]:
    try:
        yield
    except _UNREADABLE_RUN_ERRORS as error:
        raise WorkflowRunUnreadableError(str(error)) from error


def _build_workflow_run_graph(
    record: WorkflowRunRecord, graph: WorkflowGraph, code: str
) -> schemas.WorkflowRunGraph:
    return schemas.WorkflowRunGraph(
        id=record.run_id,
        name=record.request.workflow_name,
        project=serialize_run_project(record),
        code=code,
        workflow=build_workflow_form(graph),
        step_descriptions=build_step_descriptions(graph),
        values=dict(record.request.values),
    )


def _build_workflow_run_nodes(
    record: WorkflowRunRecord,
    graph: WorkflowGraph,
    steps: list[StepRecord],
    find_recording_row: RecordingRowFinder | None,
) -> schemas.WorkflowRunNodes:
    return schemas.WorkflowRunNodes(
        status=record.status,
        nodes=[
            _build_workflow_run_node(node)
            for node in list_node_statuses(graph, steps, record.status, find_recording_row)
        ],
        passes=[
            _build_workflow_run_pass(loop_pass)
            for loop_pass in list_pass_statuses(graph, steps, record.status, find_recording_row)
        ],
    )


def _build_workflow_run_node(node: NodeState) -> schemas.WorkflowRunNode:
    return schemas.WorkflowRunNode(
        step_key=node.step_key,
        step_id=node.step_id,
        passes=list(node.passes),
        status=node.status,
        detail=node.detail,
    )


def _build_workflow_run_pass(loop_pass: PassState) -> schemas.WorkflowRunPass:
    return schemas.WorkflowRunPass(
        loop_key=loop_pass.loop_key,
        passes=list(loop_pass.passes),
        status=loop_pass.status,
        detail=loop_pass.detail,
        item=loop_pass.item,
    )


def _read_stored_workflows(project: str) -> dict[str, WorkflowRecord]:
    """The stored workflows by name, or none at all for a project the warehouse does not
    hold: a run keeps the project name it started with, so this listing answers the runs of
    a project that is gone."""
    try:
        return {record.key.name: record for record in ProjectWorkflows.get(project).list()}
    except ProjectNotFoundError:
        return {}


def _build_workflow_list(
    stored: dict[str, WorkflowRecord], latest_runs: Sequence[WorkflowRunRecord]
) -> list[schemas.Workflow]:
    """The run order first, so a client reading this listing before the server stored any
    workflow still sees its items where they were."""
    run_by_name = {_read_run_workflow_name(run): run for run in latest_runs}
    listed = [_build_workflow(name, stored.get(name), run) for name, run in run_by_name.items()]
    return listed + [
        _build_workflow(name, stored[name], None)
        for name in sorted(stored)
        if name not in run_by_name
    ]


def _read_run_workflow_name(latest_run: WorkflowRunRecord) -> str:
    name = latest_run.request.workflow_name
    assert name is not None  # the filter keeps no run that names no workflow
    return name


def _build_workflow(
    name: str, stored: WorkflowRecord | None, latest_run: WorkflowRunRecord | None
) -> schemas.Workflow:
    return schemas.Workflow(
        name=name,
        version=None if stored is None else schemas.build_stored_workflow_version(stored.version),
        latest_run=None if latest_run is None else build_workflow_run_resource(latest_run),
    )


def _build_workflow_run_step(step: StepRecord) -> schemas.WorkflowRunStep:
    return schemas.WorkflowRunStep(
        step_key=step.step_key,
        status=step.status,
        started_at=step.started_at,
        finished_at=step.finished_at,
        detail=step.reason,
        item=step.item,
        reused_from_run_id=step.reused_from_run_id,
    )


# -- shared ------------------------------------------------------------------


def _get_network_without_series_values(
    project: str, name: str, projects: ProjectFactory, version_id: VersionId | None = None
) -> Network:
    return projects.get(project).get_network_without_series_values(name, version_id=version_id)


def _get_network_no_series(
    project: str, name: str, projects: ProjectFactory, version_id: VersionId | None = None
) -> NetworkNoSeries:
    return projects.get(project).get_network_no_series(name, version_id=version_id)


@contextmanager
def _validate_if_match(if_match: VersionId | None) -> Iterator[None]:
    """A write carrying an If-Match that loses to another write answers 412, not 409."""
    try:
        yield
    except VersionConflictError as conflict:
        if if_match is None:
            raise
        raise PreconditionFailedError(if_match, conflict.found) from conflict


def _set_etag(response: Response, version_id: str) -> None:
    response.headers["ETag"] = f'"{version_id}"'


def _build_path(*segments: str) -> str:
    """A URL path built from names, each percent-encoded. A name still admits a space
    and a percent sign, which an f-string would put on the wire raw."""
    return API_PREFIX + "/" + "/".join(quote(segment, safe="") for segment in segments)
