from __future__ import annotations

import hashlib
from datetime import datetime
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
    ProjectRecord,
    Run,
    VersionId,
    VersionInfo,
)
from tz_ps_runner import Runner
from tz_ps_runner.fold import results_of

from tz_ps_composer import Network, Project, get_runner, get_warehouse
from tz_ps_composer.errors import NetworkNotSolvedError
from tz_ps_http import schemas
from tz_ps_http.correlation import correlation_id_of
from tz_ps_http.errors import ComponentTypeMismatchError
from tz_ps_http.results import objective_of, outputs_of
from tz_ps_http.vocabulary import Vocabulary, every_spelling


def runner_dependency() -> Runner:
    return get_runner()


def warehouse_dependency() -> Warehouse:
    return get_warehouse()


def version_asked_for(version: str | None = Query(default=None)) -> VersionId | None:
    return VersionId(version) if version else None


def project_named(project: str = Path()) -> str:
    """The stored name for a `{project}` path segment.

    `_unassigned` is the reserved project's HTTP identity; it is stored under the
    empty name, which no path segment can carry. ProjectModel refuses the token as a
    project name, so exactly one project answers to it.
    """
    return "" if project == UNASSIGNED_PROJECT_TOKEN else project


def project_token(name: str) -> str:
    """The path segment a project is addressed by: `project_named`'s inverse."""
    return UNASSIGNED_PROJECT_TOKEN if name == "" else name


RunnerDep = Annotated[Runner, Depends(runner_dependency)]
WarehouseDep = Annotated[Warehouse, Depends(warehouse_dependency)]
VersionQuery = Annotated[VersionId | None, Depends(version_asked_for)]
ProjectSegment = Annotated[str, Depends(project_named)]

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
    responses=schemas.problem_responses(409, 422, 503),
    tags=["projects"],
    description="Create a project. A network belongs to one, so this comes first.",
)
def create_project(
    body: schemas.ProjectCreate, response: Response, warehouse: WarehouseDep
) -> schemas.Project:
    project = Project.using(warehouse).create(body.name, body.description)
    response.headers["Location"] = _path_of("projects", body.name)
    return _project_resource(project)


@router.get(
    "/projects",
    operation_id="list_projects",
    response_model=schemas.ProjectPage,
    responses=schemas.problem_responses(422, 503),
    tags=["projects"],
    description="List the projects, by name.",
)
def list_projects(
    warehouse: WarehouseDep,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> schemas.ProjectPage:
    # Sorted by the HTTP token rather than the stored name, so the reserved project -
    # stored under "" - lands where "_unassigned" sorts, not first.
    records = sorted(
        Project.using(warehouse).list(), key=lambda record: project_token(record.project.name)
    )
    return schemas.ProjectPage(
        items=[_project_body(each) for each in records[offset : offset + limit]],
        total=len(records),
        limit=limit,
        offset=offset,
    )


@router.get(
    "/projects/{project}",
    operation_id="get_project",
    response_model=schemas.Project,
    responses=schemas.problem_responses(404, 503),
    tags=["projects"],
)
def get_project(project: ProjectSegment, warehouse: WarehouseDep) -> schemas.Project:
    return _project_resource(Project.using(warehouse).get(project))


@router.patch(
    "/projects/{project}",
    operation_id="update_project",
    response_model=schemas.Project,
    responses=schemas.problem_responses(404, 409, 422, 503),
    tags=["projects"],
    description="Change a project's description. The name is its identity and cannot change.",
)
def update_project(
    project: ProjectSegment, body: schemas.ProjectUpdate, warehouse: WarehouseDep
) -> schemas.Project:
    found = Project.using(warehouse).get(project)
    found.update_description(body.description)
    return _project_resource(found)


@router.delete(
    "/projects/{project}",
    operation_id="delete_project",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=schemas.problem_responses(404, 409, 503),
    tags=["projects"],
    description="Delete a project. Refused while it still holds networks.",
)
def delete_project(project: ProjectSegment, warehouse: WarehouseDep) -> None:
    Project.using(warehouse).get(project).delete()


def _project_schema(
    name: str, description: str, created_at: datetime, updated_at: datetime
) -> schemas.Project:
    return schemas.Project(
        name=project_token(name),
        description=description,
        created_at=created_at,
        updated_at=updated_at,
    )


def _project_resource(project: Project) -> schemas.Project:
    return _project_schema(
        project.name, project.description, project.created_at, project.updated_at
    )


def _project_body(record: ProjectRecord) -> schemas.Project:
    return _project_schema(
        record.project.name, record.project.description, record.created_at, record.updated_at
    )


# -- networks ----------------------------------------------------------------


@router.post(
    "/projects/{project}/networks",
    operation_id="create_network",
    status_code=status.HTTP_201_CREATED,
    response_model=schemas.Network,
    responses=schemas.problem_responses(404, 409, 422, 503),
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
    owner = Project.using(warehouse).get(project)
    network = Network(name=body.name, framework=body.framework)
    info = owner.save_network(network, title="create network", description=_note_of(request))
    response.headers["Location"] = _path_of(
        "projects", project_token(project), "networks", body.name
    )
    return _network_resource(_created_record(network, info))


@router.get(
    "/projects/{project}/networks",
    operation_id="list_networks",
    response_model=schemas.NetworkPage,
    responses=schemas.problem_responses(404, 500, 503),
    tags=["networks"],
    description="List the project's networks, newest first.",
)
def list_networks(project: ProjectSegment, warehouse: WarehouseDep) -> schemas.NetworkPage:
    records = Project.using(warehouse).get(project).network_records()
    # By key first, so the newest-first sort below leaves ties in a defined order: git
    # dates a commit to the second, and two networks created together would otherwise
    # come back in whichever order the refs happened to be read.
    by_key = sorted(records, key=lambda record: record.key)
    newest_first = sorted(by_key, key=lambda record: record.created_at, reverse=True)
    return schemas.NetworkPage(items=[_network_resource(each) for each in newest_first])


@router.get(
    "/projects/{project}/networks/{name}",
    operation_id="get_network",
    response_model=schemas.Network,
    responses=schemas.problem_responses(404, 500, 503),
    tags=["networks"],
)
def get_network(
    project: ProjectSegment, name: str, warehouse: WarehouseDep, version: VersionQuery = None
) -> schemas.Network:
    holder = Project.using(warehouse).get(project)
    # Two reads, because the body mixes the two levels: created_at belongs to the record
    # and never moves, while the status and the metadata belong to the version asked for.
    record = holder.network_record(name)
    summary = holder.network_summary(name, version_id=version)
    return schemas.Network(
        project=project_token(record.key.project),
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
    responses=schemas.problem_responses(404),
    tags=["networks"],
    description="The network's versions, oldest first.",
)
def list_network_versions(
    project: ProjectSegment, name: str, warehouse: WarehouseDep
) -> schemas.NetworkVersionPage:
    history = Project.using(warehouse).get(project).list_versions(name)
    return schemas.NetworkVersionPage(items=[_version_resource(each) for each in history])


def _version_resource(info: VersionInfo) -> schemas.NetworkVersion:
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


def _network_resource(record: NetworkRecord) -> schemas.Network:
    return schemas.Network(
        project=project_token(record.key.project),
        name=record.key.name,
        framework=record.framework_name,
        created_at=record.created_at,
        version_id=record.current_version.version_id,
        status=record.current_version.status,
    )


def _created_record(network: Network, info: VersionInfo) -> NetworkRecord:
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
    responses=schemas.problem_responses(404, 409, 422, 503),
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
    network = _network_in(project, name, warehouse)
    vocabulary = Vocabulary.of(network.framework_name)
    declared = vocabulary.component_type_for(component_type)
    _require_matching_type(declared, body.component_type)
    component = network.add(declared.name, body.name, **body.attributes())
    network.save(title=f"add {component_type} {body.name}", description=_note_of(request))
    response.headers["Location"] = _path_of(
        "projects", project_token(project), "networks", name, "components", component_type
    )
    return _component_body(component, vocabulary)


@router.get(
    "/projects/{project}/networks/{name}/components/{type}",
    operation_id="list_components",
    response_model=schemas.ComponentPage,
    responses=schemas.problem_responses(404, 422, 503),
    tags=["components"],
)
def list_components(
    project: ProjectSegment,
    name: str,
    component_type: ComponentTypeSegment,
    warehouse: WarehouseDep,
    version: VersionQuery = None,
) -> schemas.ComponentPage:
    network = _network_in(project, name, warehouse, version)
    vocabulary = Vocabulary.of(network.framework_name)
    components = network.of_type(vocabulary.component_type_for(component_type).name)
    return schemas.ComponentPage(items=[_component_body(each, vocabulary) for each in components])


@router.get(
    "/projects/{project}/networks/{name}/components",
    operation_id="list_all_components",
    response_model=schemas.NetworkComponents,
    responses=schemas.problem_responses(404),
    tags=["components"],
    description="Every component of the network, grouped by the type that addresses it.",
)
def list_all_components(
    project: ProjectSegment, name: str, warehouse: WarehouseDep, version: VersionQuery = None
) -> schemas.NetworkComponents:
    network = _network_in(project, name, warehouse, version)
    vocabulary = Vocabulary.of(network.framework_name)
    grouped: schemas.ComponentsByType = {}
    for component in network.model.components:
        declared = vocabulary.declared_type_named(component.component_type)
        if declared is None:
            continue
        grouped.setdefault(declared.list_name, []).append(_component_body(component, vocabulary))
    return schemas.NetworkComponents(version_id=network.version, components=grouped)


@router.get(
    "/projects/{project}/networks/{name}/results",
    operation_id="get_network_results",
    response_model=schemas.NetworkResults,
    responses=schemas.problem_responses(404, 409),
    tags=["networks"],
    description="What the solve that wrote this version produced.",
)
def get_network_results(
    project: ProjectSegment, name: str, warehouse: WarehouseDep, version: VersionQuery = None
) -> schemas.NetworkResults:
    """With no ``version`` this reports the most recently solved version, which is the
    current one when nothing was saved after the solve.
    """
    holder = Project.using(warehouse).get(project)
    if version is None:
        network = holder.get_results(name)
        info = network.version_info
        assert info is not None  # loaded from storage, so it was read at a version
        model = network.model
    else:
        stored = holder.network_version(name, version_id=version)
        if stored.version.status is not NetworkStatus.SUCCEEDED:
            raise NetworkNotSolvedError(holder.name, name, stored.version.status.value)
        info, model = stored.version, stored.network
    result = results_of(model)
    return schemas.NetworkResults(
        version_id=info.version_id,
        authoring_run_id=info.authoring_run_id,
        objective=objective_of(result, f"network {name!r} in project {holder.name!r}"),
        snapshots=list(result.timesteps),
        outputs=outputs_of(result),
    )


@router.get(
    "/component-types",
    operation_id="list_component_types",
    response_model=schemas.ComponentTypesResponse,
    tags=["registry"],
    description="The component types this deployment accepts. Cache on registry_revision.",
)
def list_component_types() -> schemas.ComponentTypesResponse:
    spellings = every_spelling()
    return schemas.ComponentTypesResponse(
        registry_revision=_revision_of(spellings),
        component_types=[
            schemas.ComponentTypeSpelling(url_token=token, component_type=name)
            for token, name in spellings
        ],
    )


def _revision_of(spellings: list[tuple[str, str]]) -> str:
    """Changes only when the component-type catalogue does, so it is a cache key."""
    catalogue = "\n".join(f"{token}={name}" for token, name in spellings)
    return "sha256:" + hashlib.sha256(catalogue.encode("utf-8")).hexdigest()


def _require_matching_type(declared: ComponentType, discriminator: str) -> None:
    """``declared`` is the type the path segment already resolved to, so the body's
    discriminator is compared against its singular name exactly - a body spelling the
    plural, or a different casing, is a mismatch."""
    if discriminator != declared.name:
        raise ComponentTypeMismatchError(
            f"component_type {discriminator!r} is not the type the path segment "
            f"{declared.list_name!r} addresses, which is {declared.name!r}"
        )


def _component_body(component: ComponentModel, vocabulary: Vocabulary) -> schemas.ComponentBody:
    """A component stored under a different casing (`bus`) still goes out under the
    declared spelling (`Bus`), because the write path compares the discriminator
    exactly."""
    declared = vocabulary.declared_type_for(component.component_type)
    return {**component.serialize_write_body(), "component_type": declared.name}


# -- runs --------------------------------------------------------------------


@router.post(
    "/projects/{project}/networks/{name}/runs",
    operation_id="create_run",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=schemas.Run,
    responses=schemas.problem_responses(404, 409, 422, 503),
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
    network = _network_in(project, name, warehouse)
    submitted = network.solve(runner=runner, idempotency_key=idempotency_key)
    response.headers["Location"] = _path_of("runs", submitted.run_id)
    return _to_run(runner.get_run(submitted.run_id), runner.latest_attempt(submitted.run_id))


@router.get("/runs", operation_id="list_runs", response_model=list[schemas.Run], tags=["runs"])
def list_runs(runner: RunnerDep) -> list[schemas.Run]:
    return [_to_run(view.run, view.latest_attempt) for view in runner.list_runs()]


@router.get(
    "/runs/{id}",
    operation_id="get_run",
    response_model=schemas.Run,
    responses=schemas.problem_responses(404),
    tags=["runs"],
)
def get_run(run_id: RunIdSegment, runner: RunnerDep) -> schemas.Run:
    return _to_run(runner.get_run(run_id), runner.latest_attempt(run_id))


@router.get(
    "/runs/{id}/results",
    operation_id="get_run_results",
    response_model=schemas.RunResults,
    responses=schemas.problem_responses(404, 409),
    tags=["runs"],
)
def get_run_results(run_id: RunIdSegment, runner: RunnerDep) -> schemas.RunResults:
    result = runner.result(run_id)
    return schemas.RunResults(
        run_id=run_id,
        objective=objective_of(result, f"run {run_id!r}"),
        snapshots=list(result.timesteps),
        outputs=outputs_of(result),
    )


_RUN_STATUS_BY_JOB_STATUS = {
    JobStatus.SUBMITTED: schemas.RunStatus.QUEUED,
    JobStatus.RUNNING: schemas.RunStatus.RUNNING,
    JobStatus.SUCCEEDED: schemas.RunStatus.SUCCEEDED,
    JobStatus.FAILED: schemas.RunStatus.FAILED,
}


def _to_run(run: Run, attempt: Job) -> schemas.Run:
    return schemas.Run(
        id=run.run_id,
        status=_RUN_STATUS_BY_JOB_STATUS[attempt.status],
        error=_error_of(attempt),
        network=_translated_network_ref(run.network),
        output_version_id=run.output_version_id,
    )


def _translated_network_ref(ref: NetworkRef | None) -> NetworkRef | None:
    return None if ref is None else ref.model_copy(update={"project": project_token(ref.project)})


def _error_of(job: Job) -> str | None:
    outcome = job.outcome
    if outcome is None or outcome.is_success:
        return None
    return outcome.detail or _reason_of(outcome)


def _reason_of(outcome: Outcome) -> str:
    # A solver is allowed to fail without saying why in words, so fall back to the name
    # of the failure category. Without this a failed run would report no error at all.
    return "unknown error" if outcome.failure_reason is None else outcome.failure_reason.value


# -- shared ------------------------------------------------------------------


def _network_in(
    project: str, name: str, warehouse: Warehouse, version_id: VersionId | None = None
) -> Network:
    return Project.using(warehouse).get(project).load_network(name, version_id=version_id)


def _note_of(request: Request) -> str:
    """Ties a saved version back to the log line for the request that wrote it."""
    return f"request urn:uuid:{correlation_id_of(request)}"


def _path_of(*segments: str) -> str:
    """A URL path built from names, each percent-encoded. A name still admits a space
    and a percent sign, which an f-string would put on the wire raw."""
    return "/" + "/".join(quote(segment, safe="") for segment in segments)
