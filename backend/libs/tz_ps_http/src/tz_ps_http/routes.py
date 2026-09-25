from __future__ import annotations

import hashlib
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, Path, Query, Request, Response, status
from tz_ps_datawarehouse import Warehouse
from tz_ps_models import (
    UNASSIGNED_PROJECT_TOKEN,
    ComponentModel,
    ComponentType,
    Framework,
    Job,
    JobStatus,
    NetworkRecord,
    NetworkRef,
    NetworkStatus,
    Outcome,
    Run,
    VersionId,
    VersionInfo,
)
from tz_ps_runner import Runner
from tz_ps_runner.fold import build_run_result

from tz_ps_composer import Network, Project, get_runner, get_warehouse
from tz_ps_composer.errors import NetworkNotSolvedError
from tz_ps_http import schemas
from tz_ps_http.correlation import get_correlation_id
from tz_ps_http.errors import ComponentTypeMismatchError
from tz_ps_http.results import build_outputs, get_objective
from tz_ps_http.vocabulary import Vocabulary, list_spellings


def get_runner_dependency() -> Runner:
    return get_runner()


def get_warehouse_dependency() -> Warehouse:
    return get_warehouse()


def parse_version_query(version: str | None = Query(default=None)) -> VersionId | None:
    return VersionId(version) if version else None


def parse_project_segment(project: str) -> str:
    return "" if project == UNASSIGNED_PROJECT_TOKEN else project


def serialize_project_name(name: str) -> str:
    return UNASSIGNED_PROJECT_TOKEN if name == "" else name


RunnerDep = Annotated[Runner, Depends(get_runner_dependency)]
WarehouseDep = Annotated[Warehouse, Depends(get_warehouse_dependency)]
VersionQuery = Annotated[VersionId | None, Depends(parse_version_query)]
ProjectSegment = Annotated[str, Depends(parse_project_segment)]

# A header rather than a field in the request body to follow convention - other REST
# APIs (Stripe, Square) take this approach, and there is an IETF draft for this header.
IdempotencyKey = Annotated[str | None, Header(min_length=1)]

# The contract spells these path segments `type` and `id`; aliasing keeps that spelling
# without shadowing the builtins here.
ComponentTypeSegment = Annotated[str, Path(alias="type")]
RunIdSegment = Annotated[str, Path(alias="id")]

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
    body: schemas.ProjectCreate, response: Response, warehouse: WarehouseDep
) -> schemas.Project:
    project = Project.build_factory(warehouse).create_project(body.name, body.description)
    response.headers["Location"] = _build_path("projects", serialize_project_name(project.name))
    return _build_project_resource(project)


@router.get(
    "/projects",
    operation_id="list_projects",
    response_model=schemas.ProjectPage,
    responses=schemas.build_problem_responses(422, 503),
    tags=["projects"],
    description="List the projects, by name.",
)
def list_projects(
    warehouse: WarehouseDep,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> schemas.ProjectPage:
    projects = sorted(
        Project.build_factory(warehouse).list_projects(),
        key=lambda record: serialize_project_name(record.project.name),
    )
    return schemas.ProjectPage(
        items=[
            schemas.Project(
                name=serialize_project_name(each.project.name),
                description=each.project.description,
                created_at=each.created_at,
                updated_at=each.updated_at,
            )
            for each in projects[offset : offset + limit]
        ],
        total=len(projects),
        limit=limit,
        offset=offset,
    )


@router.get(
    "/projects/{project}",
    operation_id="get_project",
    response_model=schemas.Project,
    responses=schemas.build_problem_responses(404, 503),
    tags=["projects"],
)
def get_project(project: ProjectSegment, warehouse: WarehouseDep) -> schemas.Project:
    return _build_project_resource(Project.build_factory(warehouse).get_project(project))


@router.patch(
    "/projects/{project}",
    operation_id="update_project",
    response_model=schemas.Project,
    responses=schemas.build_problem_responses(404, 409, 422, 503),
    tags=["projects"],
    description="Change a project's description. The name is its identity and cannot change.",
)
def update_project(
    project: ProjectSegment, body: schemas.ProjectUpdate, warehouse: WarehouseDep
) -> schemas.Project:
    found = Project.build_factory(warehouse).get_project(project)
    found.update_description(body.description)
    return _build_project_resource(found)


@router.delete(
    "/projects/{project}",
    operation_id="delete_project",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=schemas.build_problem_responses(404, 409, 503),
    tags=["projects"],
    description="Delete a project. Refused while it still holds networks.",
)
def delete_project(project: ProjectSegment, warehouse: WarehouseDep) -> None:
    Project.build_factory(warehouse).get_project(project).delete()


def _build_project_resource(project: Project) -> schemas.Project:
    return schemas.Project(
        name=serialize_project_name(project.name),
        description=project.description,
        created_at=project.created_at,
        updated_at=project.updated_at,
    )


# -- networks ----------------------------------------------------------------


@router.post(
    "/projects/{project}/networks",
    operation_id="create_network",
    status_code=status.HTTP_201_CREATED,
    response_model=schemas.Network,
    responses=schemas.build_problem_responses(404, 409, 422, 503),
    tags=["networks"],
    description="Create an empty network at version 1.",
)
def create_network(
    project: ProjectSegment,
    body: schemas.NetworkCreate,
    request: Request,
    response: Response,
    warehouse: WarehouseDep,
) -> schemas.Network:
    # An unregistered framework's component types could not be validated.
    Framework.validate_framework_name(body.framework)
    owner = Project.build_factory(warehouse).get_project(project)
    network = Network(name=body.name, framework=body.framework)
    info = owner.save_network(
        network, title="create network", description=_build_request_note(request)
    )
    response.headers["Location"] = _build_path(
        "projects", serialize_project_name(project), "networks", body.name
    )
    return _build_network_resource(_build_created_record(network, info))


@router.get(
    "/projects/{project}/networks",
    operation_id="list_networks",
    response_model=schemas.NetworkPage,
    responses=schemas.build_problem_responses(404, 500, 503),
    tags=["networks"],
    description="List the project's networks, newest first.",
)
def list_networks(project: ProjectSegment, warehouse: WarehouseDep) -> schemas.NetworkPage:
    records = Project.build_factory(warehouse).get_project(project).list_network_records()
    # By key first, so the newest-first sort below leaves ties in a defined order: git
    # dates a commit to the second, and two networks created together would otherwise
    # come back in whichever order the refs happened to be read.
    by_key = sorted(records, key=lambda record: record.key)
    newest_first = sorted(by_key, key=lambda record: record.created_at, reverse=True)
    return schemas.NetworkPage(items=[_build_network_resource(each) for each in newest_first])


@router.get(
    "/projects/{project}/networks/{name}",
    operation_id="get_network",
    response_model=schemas.Network,
    responses=schemas.build_problem_responses(404, 500, 503),
    tags=["networks"],
)
def get_network(
    project: ProjectSegment, name: str, warehouse: WarehouseDep, version: VersionQuery = None
) -> schemas.Network:
    holder = Project.build_factory(warehouse).get_project(project)
    # Two reads, because the body mixes the two levels: created_at belongs to the record
    # and never moves, while the status and the metadata belong to the version asked for.
    record = holder.get_network_record(name)
    summary = holder.get_network_summary(name, version_id=version)
    return schemas.Network(
        project=serialize_project_name(record.key.project),
        name=record.key.name,
        framework=record.framework_name,
        created_at=record.created_at,
        version_id=summary.version.version_id,
        status=summary.status,
        metadata=dict(summary.metadata),
    )


@router.get(
    "/projects/{project}/networks/{name}/versions",
    operation_id="list_network_versions",
    response_model=schemas.NetworkVersionPage,
    responses=schemas.build_problem_responses(404),
    tags=["networks"],
    description="The network's versions, oldest first.",
)
def list_network_versions(
    project: ProjectSegment, name: str, warehouse: WarehouseDep
) -> schemas.NetworkVersionPage:
    history = Project.build_factory(warehouse).get_project(project).list_versions(name)
    return schemas.NetworkVersionPage(items=[_build_version_resource(each) for each in history])


def _build_version_resource(info: VersionInfo) -> schemas.NetworkVersion:
    return schemas.NetworkVersion(
        version_id=info.version_id,
        version_number=info.version_number,
        title=info.title,
        description=info.description,
        created_at=info.created_at,
        parent_version_id=info.parent_version_id,
        authoring_run_id=info.authoring_run_id,
        status=info.status,
    )


def _build_network_resource(record: NetworkRecord) -> schemas.Network:
    return schemas.Network(
        project=serialize_project_name(record.key.project),
        name=record.key.name,
        framework=record.framework_name,
        created_at=record.created_at,
        version_id=record.current_version.version_id,
        status=record.current_version.status,
    )


def _build_created_record(network: Network, info: VersionInfo) -> NetworkRecord:
    """Only sound for a first version, where the write created the record and so the
    version's timestamp is the record's; on any later version the two part company."""
    return NetworkRecord(
        key=network.model.network_key,
        framework_name=network.model.framework_name,
        created_at=info.created_at,
        current_version=info,
    )


# -- components --------------------------------------------------------------


@router.post(
    "/projects/{project}/networks/{name}/components/{type}",
    operation_id="create_component",
    status_code=status.HTTP_201_CREATED,
    responses=schemas.build_problem_responses(404, 409, 422, 503),
    tags=["components"],
    description="Append one component to the network and save a new version.",
)
def create_component(
    project: ProjectSegment,
    name: str,
    component_type: ComponentTypeSegment,
    body: schemas.ComponentCreate,
    request: Request,
    response: Response,
    warehouse: WarehouseDep,
) -> schemas.ComponentBody:
    network = _load_network(project, name, warehouse)
    vocabulary = Vocabulary.build_for_framework(network.framework_name)
    declared = vocabulary.get_component_type_by_segment(component_type)
    _validate_component_type_matches(declared, body.component_type)
    component = network.add_component_by_name(declared.name, body.name, **body.attributes)
    network.save(
        title=f"add {component_type} {body.name}", description=_build_request_note(request)
    )
    response.headers["Location"] = _build_path(
        "projects", serialize_project_name(project), "networks", name, "components", component_type
    )
    return _build_component_body(component, vocabulary)


@router.get(
    "/projects/{project}/networks/{name}/components/{type}",
    operation_id="list_components",
    response_model=schemas.ComponentPage,
    responses=schemas.build_problem_responses(404, 422, 503),
    tags=["components"],
)
def list_components(
    project: ProjectSegment,
    name: str,
    component_type: ComponentTypeSegment,
    warehouse: WarehouseDep,
    version: VersionQuery = None,
) -> schemas.ComponentPage:
    network = _load_network(project, name, warehouse, version)
    vocabulary = Vocabulary.build_for_framework(network.framework_name)
    components = network.list_components_of_type(
        vocabulary.get_component_type_by_segment(component_type).name
    )
    return schemas.ComponentPage(
        items=[_build_component_body(each, vocabulary) for each in components]
    )


@router.get(
    "/projects/{project}/networks/{name}/components",
    operation_id="list_all_components",
    response_model=schemas.NetworkComponents,
    responses=schemas.build_problem_responses(404),
    tags=["components"],
    description="Every component of the network, grouped by the type that addresses it.",
)
def list_all_components(
    project: ProjectSegment, name: str, warehouse: WarehouseDep, version: VersionQuery = None
) -> schemas.NetworkComponents:
    network = _load_network(project, name, warehouse, version)
    vocabulary = Vocabulary.build_for_framework(network.framework_name)
    grouped: schemas.ComponentsByType = {}
    for component in network.model.components:
        declared = vocabulary.find_declared_type(component.component_type)
        if declared is None:
            continue
        grouped.setdefault(declared.list_name, []).append(
            _build_component_body(component, vocabulary)
        )
    return schemas.NetworkComponents(version_id=network.version, components=grouped)


@router.get(
    "/projects/{project}/networks/{name}/results",
    operation_id="get_network_results",
    response_model=schemas.NetworkResults,
    responses=schemas.build_problem_responses(404, 409),
    tags=["networks"],
    description="What the solve that wrote this version produced.",
)
def get_network_results(
    project: ProjectSegment, name: str, warehouse: WarehouseDep, version: VersionQuery = None
) -> schemas.NetworkResults:
    """With no ``version`` this reports the most recently solved version, which is the
    current one when nothing was saved after the solve.
    """
    holder = Project.build_factory(warehouse).get_project(project)
    if version is None:
        network = holder.get_results(name)
        info = network.version_info
        assert info is not None  # loaded from storage, so it was read at a version
        model = network.model
    else:
        stored = holder.get_network_version(name, version_id=version)
        if stored.version.status is not NetworkStatus.SUCCEEDED:
            raise NetworkNotSolvedError(holder.name, name, stored.version.status.value)
        info, model = stored.version, stored.network
    result = build_run_result(model)
    return schemas.NetworkResults(
        version_id=info.version_id,
        authoring_run_id=info.authoring_run_id,
        objective=get_objective(result, f"network {name!r} in project {holder.name!r}"),
        snapshots=list(result.timesteps),
        outputs=build_outputs(result),
    )


@router.get(
    "/component-types",
    operation_id="list_component_types",
    response_model=schemas.ComponentTypesResponse,
    tags=["registry"],
    description="The component types this deployment accepts. Cache on registry_revision.",
)
def list_component_types() -> schemas.ComponentTypesResponse:
    spellings = list_spellings()
    return schemas.ComponentTypesResponse(
        registry_revision=_hash_catalogue(spellings),
        component_types=[
            schemas.ComponentTypeSpelling(url_token=token, component_type=name)
            for token, name in spellings
        ],
    )


def _hash_catalogue(spellings: list[tuple[str, str]]) -> str:
    """Changes only when the component-type catalogue does, so it is a cache key."""
    catalogue = "\n".join(f"{token}={name}" for token, name in spellings)
    return "sha256:" + hashlib.sha256(catalogue.encode("utf-8")).hexdigest()


def _validate_component_type_matches(declared: ComponentType, discriminator: str) -> None:
    """``declared`` is the type the path segment already resolved to, so the body's
    discriminator is compared against its singular name exactly - a body spelling the
    plural, or a different casing, is a mismatch."""
    if discriminator != declared.name:
        raise ComponentTypeMismatchError(
            f"component_type {discriminator!r} is not the type the path segment "
            f"{declared.list_name!r} addresses, which is {declared.name!r}"
        )


def _build_component_body(
    component: ComponentModel, vocabulary: Vocabulary
) -> schemas.ComponentBody:
    """A component stored under a different casing (`bus`) still goes out under the
    declared spelling (`Bus`), because the write path compares the discriminator
    exactly."""
    declared = vocabulary.get_declared_type(component.component_type)
    return {**component.serialize_write_body(), "component_type": declared.name}


# -- runs --------------------------------------------------------------------


@router.post(
    "/projects/{project}/networks/{name}/runs",
    operation_id="create_run",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=schemas.Run,
    responses=schemas.build_problem_responses(404, 409, 422, 503),
    tags=["runs"],
    description="Submit a run for the stored network's latest version.",
)
def create_run(
    project: ProjectSegment,
    name: str,
    response: Response,
    runner: RunnerDep,
    warehouse: WarehouseDep,
    idempotency_key: IdempotencyKey = None,
) -> schemas.Run:
    network = _load_network(project, name, warehouse)
    submitted = network.solve(runner=runner, idempotency_key=idempotency_key)
    response.headers["Location"] = _build_path("runs", submitted.run_id)
    return _build_run_resource(
        runner.get_run(submitted.run_id), runner.get_latest_job(submitted.run_id)
    )


@router.get("/runs", operation_id="list_runs", response_model=list[schemas.Run], tags=["runs"])
def list_runs(runner: RunnerDep) -> list[schemas.Run]:
    return [_build_run_resource(view.run, view.latest_attempt) for view in runner.list_runs()]


@router.get(
    "/runs/{id}",
    operation_id="get_run",
    response_model=schemas.Run,
    responses=schemas.build_problem_responses(404),
    tags=["runs"],
)
def get_run(run_id: RunIdSegment, runner: RunnerDep) -> schemas.Run:
    return _build_run_resource(runner.get_run(run_id), runner.get_latest_job(run_id))


@router.get(
    "/runs/{id}/results",
    operation_id="get_run_results",
    response_model=schemas.RunResults,
    responses=schemas.build_problem_responses(404, 409),
    tags=["runs"],
)
def get_run_results(run_id: RunIdSegment, runner: RunnerDep) -> schemas.RunResults:
    result = runner.get_result(run_id)
    return schemas.RunResults(
        run_id=run_id,
        objective=get_objective(result, f"run {run_id!r}"),
        snapshots=list(result.timesteps),
        outputs=build_outputs(result),
    )


_RUN_STATUS_BY_JOB_STATUS = {
    JobStatus.SUBMITTED: schemas.RunStatus.QUEUED,
    JobStatus.RUNNING: schemas.RunStatus.RUNNING,
    JobStatus.SUCCEEDED: schemas.RunStatus.SUCCEEDED,
    JobStatus.FAILED: schemas.RunStatus.FAILED,
}


def _build_run_resource(run: Run, attempt: Job) -> schemas.Run:
    return schemas.Run(
        id=run.run_id,
        status=_RUN_STATUS_BY_JOB_STATUS[attempt.status],
        error=_build_error_message(attempt),
        network=_build_run_network(run.network),
        output_version_id=run.output_version_id,
    )


def _build_run_network(network: NetworkRef | None) -> NetworkRef | None:
    if network is None:
        return None
    return network.model_copy(update={"project": serialize_project_name(network.project)})


def _build_error_message(job: Job) -> str | None:
    outcome = job.outcome
    if outcome is None or outcome.is_success:
        return None
    return outcome.detail or _build_failure_reason(outcome)


def _build_failure_reason(outcome: Outcome) -> str:
    # A solver is allowed to fail without saying why in words, so fall back to the name
    # of the failure category. Without this a failed run would report no error at all.
    return "unknown error" if outcome.failure_reason is None else outcome.failure_reason.value


# -- shared ------------------------------------------------------------------


def _load_network(
    project: str, name: str, warehouse: Warehouse, version_id: VersionId | None = None
) -> Network:
    return (
        Project.build_factory(warehouse)
        .get_project(project)
        .load_network(name, version_id=version_id)
    )


def _build_request_note(request: Request) -> str:
    """Ties a saved version back to the log line for the request that wrote it."""
    return f"request urn:uuid:{get_correlation_id(request)}"


def _build_path(*segments: str) -> str:
    """A URL path built from names, each percent-encoded. A name still admits a space
    and a percent sign, which an f-string would put on the wire raw."""
    return "/" + "/".join(quote(segment, safe="") for segment in segments)
