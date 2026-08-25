from __future__ import annotations

import hashlib
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, Path, Request, Response, status
from tz_ps_datawarehouse import VersionNotFoundError
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    Job,
    JobStatus,
    NetworkKey,
    NetworkRecord,
    NetworkStatus,
    Outcome,
    Run,
    RunId,
    VersionId,
    VersionInfo,
)
from tz_ps_runner import Runner
from tz_ps_runner.fold import results_of

from tz_ps_composer import ComposerWarehouse, Network, Project, get_runner, get_warehouse
from tz_ps_http import schemas
from tz_ps_http.correlation import correlation_id_of
from tz_ps_http.errors import ComponentTypeMismatchError, NetworkNotSolvedError
from tz_ps_http.results import objective_of, outputs_of
from tz_ps_http.vocabulary import Vocabulary, every_spelling


def runner_dependency() -> Runner:
    return get_runner()


def warehouse_dependency() -> ComposerWarehouse:
    return get_warehouse()


RunnerDep = Annotated[Runner, Depends(runner_dependency)]
WarehouseDep = Annotated[ComposerWarehouse, Depends(warehouse_dependency)]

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
def create_project(body: schemas.ProjectCreate, warehouse: WarehouseDep) -> schemas.Project:
    project = Project.using(warehouse).create(body.name, body.description)
    return schemas.Project(name=project.name, description=project.description)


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
    project: str,
    body: schemas.NetworkCreate,
    request: Request,
    response: Response,
    warehouse: WarehouseDep,
) -> schemas.Network:
    # An unregistered framework's component types could not be validated.
    Framework.require_registered(body.framework)
    owner = Project.using(warehouse).get(project)
    network = Network(name=body.name, framework=body.framework)
    info = owner.save_network(network, title="create network", description=_note_of(request))
    response.headers["Location"] = _path_of("projects", project, "networks", body.name)
    return _network_resource(_created_record(network, info))


@router.get(
    "/projects/{project}/networks",
    operation_id="list_networks",
    response_model=schemas.NetworkPage,
    responses=schemas.problem_responses(404, 503),
    tags=["networks"],
    description="List the project's networks, newest first.",
)
def list_networks(project: str, warehouse: WarehouseDep) -> schemas.NetworkPage:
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
    responses=schemas.problem_responses(404, 503),
    tags=["networks"],
)
def get_network(
    project: str, name: str, warehouse: WarehouseDep, version: str | None = None
) -> schemas.Network:
    """``version`` reads one version rather than the latest; omit it and nothing changes."""
    holder = Project.using(warehouse).get(project)
    # Two reads, because the body mixes the two levels: created_at belongs to the record
    # and never moves, while the status and the metadata belong to the version asked for.
    record = holder.network_record(name)
    loaded = _network_in(project, name, warehouse, version)
    return schemas.Network(
        project=record.key.project,
        name=record.key.name,
        framework=record.framework_name,
        created_at=record.created_at,
        version_id=loaded.version,
        status=loaded.model.status,
        metadata=dict(loaded.model.metadata),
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
    project: str, name: str, warehouse: WarehouseDep
) -> schemas.NetworkVersionPage:
    """A version a run authored names that run, which is how a client finds the results
    of a solve without holding the run it came from."""
    key = NetworkKey(project=Project.using(warehouse).get(project).name, name=name)
    history = warehouse.networks.get_history(key)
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
    """The record-level facts alone. The status comes off the version rather than a
    model, which is what lets a listing report it without loading one.

    The metadata does not: it is the network's own values, and only a model holds them.
    """
    return schemas.Network(
        project=record.key.project,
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
    project: str,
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
        "projects", project, "networks", name, "components", component_type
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
    project: str,
    name: str,
    component_type: ComponentTypeSegment,
    warehouse: WarehouseDep,
    version: str | None = None,
) -> schemas.ComponentPage:
    """``version`` lists the components of one version, which is how a client reads the
    components a run solved rather than the ones the network holds now."""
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
    project: str, name: str, warehouse: WarehouseDep, version: str | None = None
) -> schemas.NetworkComponents:
    """One call rather than one per type. The network is loaded whole to serve any one
    type, so grouping every type costs no extra read."""
    network = _network_in(project, name, warehouse, version)
    vocabulary = Vocabulary.of(network.framework_name)
    grouped: schemas.ComponentsByType = {}
    for component in network.model.components:
        declared = vocabulary.declared_type_named(component.component_type)
        if declared is None:
            # A type this framework no longer declares: reported by neither spelling.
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
    project: str, name: str, warehouse: WarehouseDep, version: str | None = None
) -> schemas.NetworkResults:
    """Reached from the network rather than from the run.

    With no ``version`` this reports the most recently solved one, not the latest. A
    solve writes a version that deliberately does not become the latest, so the tip is
    the input a person last edited and asking it for results would almost always answer
    that there are none.
    """
    solved = _solved_version_of(project, name, warehouse, version)
    network = _network_in(project, name, warehouse, solved.version_id)
    if network.model.status is not NetworkStatus.SUCCEEDED:
        raise NetworkNotSolvedError(project, name, network.model.status.value)
    result = results_of(network.model)
    return schemas.NetworkResults(
        version_id=network.version,
        authoring_run_id=solved.authoring_run_id,
        objective=objective_of(result, name),
        snapshots=list(result.timesteps),
        outputs=outputs_of(result),
    )


def _solved_version_of(
    project: str, name: str, warehouse: ComposerWarehouse, version: str | None
) -> VersionInfo:
    """The version asked for, or the most recently solved one."""
    key = NetworkKey(project=Project.using(warehouse).get(project).name, name=name)
    history = warehouse.networks.get_history(key)
    if version is not None:
        return _named_in(history, VersionId(version), key)
    solved = [each for each in history if each.status is NetworkStatus.SUCCEEDED]
    if not solved:
        raise NetworkNotSolvedError(project, name, history[-1].status.value)
    return solved[-1]


def _named_in(history: list[VersionInfo], version: VersionId, key: NetworkKey) -> VersionInfo:
    found = next((each for each in history if each.version_id == version), None)
    if found is None:
        raise VersionNotFoundError(key, version)
    return found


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
    declared spelling (`Bus`), so a body that is read back can be written back
    unchanged - the write path compares the discriminator exactly."""
    declared = vocabulary.declared_type_for(component.component_type)
    return {**component.to_wire(), "component_type": declared.name}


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
    project: str,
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
    # Two reads, not one per run: a run's state is its most recent attempt's, and
    # the attempts arrive in creation order, so the last one written wins.
    attempts = {job.run_id: job for job in runner.list_jobs()}
    return [_to_run(run, attempts.get(run.run_id)) for run in runner.list_runs()]


@router.get(
    "/runs/{id}",
    operation_id="get_run",
    response_model=schemas.Run,
    responses=schemas.problem_responses(404),
    tags=["runs"],
)
def get_run(run_id: RunIdSegment, runner: RunnerDep) -> schemas.Run:
    return _to_run(runner.get_run(RunId(run_id)), runner.latest_attempt(RunId(run_id)))


@router.get(
    "/runs/{id}/results",
    operation_id="get_run_results",
    response_model=schemas.RunResults,
    responses=schemas.problem_responses(404, 409),
    tags=["runs"],
)
def get_run_results(run_id: RunIdSegment, runner: RunnerDep) -> schemas.RunResults:
    result = runner.result(RunId(run_id))
    return schemas.RunResults(
        run_id=run_id,
        objective=objective_of(result, run_id),
        snapshots=list(result.timesteps),
        outputs=outputs_of(result),
    )


_RUN_STATUS_BY_JOB_STATUS = {
    JobStatus.SUBMITTED: schemas.RunStatus.QUEUED,
    JobStatus.RUNNING: schemas.RunStatus.RUNNING,
    JobStatus.SUCCEEDED: schemas.RunStatus.SUCCEEDED,
    JobStatus.FAILED: schemas.RunStatus.FAILED,
}


def _to_run(run: Run, attempt: Job | None) -> schemas.Run:
    """``attempt`` is None only for a run nothing has been dispatched for yet, which
    reads the same as one still queued."""
    return schemas.Run(
        id=run.run_id,
        status=_run_status_of(attempt),
        error=_error_of(attempt) if attempt else None,
        network=run.network,
        output_version_id=run.output_version_id,
    )


def _run_status_of(attempt: Job | None) -> schemas.RunStatus:
    if attempt is None:
        return schemas.RunStatus.QUEUED
    return _RUN_STATUS_BY_JOB_STATUS[attempt.status]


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
    project: str, name: str, warehouse: ComposerWarehouse, version: str | None = None
) -> Network:
    """``version`` reads one version rather than the latest; omit it and nothing changes."""
    return (
        Project.using(warehouse)
        .get(project)
        .load_network(name, version_id=VersionId(version) if version else None)
    )


def _note_of(request: Request) -> str:
    """Ties a saved version back to the log line for the request that wrote it."""
    return f"request urn:uuid:{correlation_id_of(request)}"


def _path_of(*segments: str) -> str:
    """A URL path built from names, each percent-encoded. A name still admits a space
    and a percent sign, which an f-string would put on the wire raw."""
    return "/" + "/".join(quote(segment, safe="") for segment in segments)
