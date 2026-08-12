from __future__ import annotations

import hashlib
from collections.abc import Iterator
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Path, Request, Response, status
from tz_ps_models import (
    ComponentModel,
    ComponentType,
    Framework,
    Job,
    JobId,
    JobStatus,
    NetworkModel,
    Outcome,
    UnknownComponentTypeError,
    VersionInfo,
)
from tz_ps_runner import Runner

from tz_ps_composer import ComposerWarehouse, Network, Project, get_runner, get_warehouse
from tz_ps_http import schemas
from tz_ps_http.correlation import correlation_id_of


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
    responses=schemas.problem_responses(409, 422),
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
    responses=schemas.problem_responses(404, 409, 422),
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
    # Rejects an unregistered framework, whose component types could not be validated.
    Framework.get(body.framework)
    network = Network(name=body.name, framework=body.framework)
    owner = Project.using(warehouse).get(project)
    version = owner.save_network(network, title="create network", description=_note_of(request))
    response.headers["Location"] = f"/projects/{project}/networks/{body.name}"
    return _network_resource(network, created_at=version, current=version)


@router.get(
    "/projects/{project}/networks",
    operation_id="list_networks",
    response_model=schemas.NetworkPage,
    responses=schemas.problem_responses(404),
    tags=["networks"],
    description="List the project's networks, newest first.",
)
def list_networks(project: str, warehouse: WarehouseDep) -> schemas.NetworkPage:
    owner = Project.using(warehouse).get(project)
    items = [_stored_network(owner, key.name) for key in owner.list_networks()]
    return schemas.NetworkPage(items=sorted(items, key=lambda item: item.created_at, reverse=True))


@router.get(
    "/projects/{project}/networks/{name}",
    operation_id="get_network",
    response_model=schemas.Network,
    responses=schemas.problem_responses(404),
    tags=["networks"],
)
def get_network(project: str, name: str, warehouse: WarehouseDep) -> schemas.Network:
    return _stored_network(Project.using(warehouse).get(project), name)


def _stored_network(owner: Project, name: str) -> schemas.Network:
    history = owner.network_history(name)
    return _network_resource(owner.load_network(name), created_at=history[0], current=history[-1])


def _network_resource(
    network: Network, *, created_at: VersionInfo, current: VersionInfo
) -> schemas.Network:
    return schemas.Network(
        project=network.project_name,
        name=network.name,
        framework=network.framework_name,
        created_at=created_at.created_at,
        version_id=current.version_id,
    )


# -- components --------------------------------------------------------------


@router.post(
    "/projects/{project}/networks/{name}/components/{type}",
    operation_id="create_component",
    status_code=status.HTTP_201_CREATED,
    responses=schemas.problem_responses(404, 409, 422),
    tags=["components"],
    description="Append one component to the network and save a new version.",
)
def create_component(
    project: str,
    name: str,
    type: ComponentTypeSegment,
    body: schemas.ComponentCreate,
    request: Request,
    response: Response,
    warehouse: WarehouseDep,
) -> schemas.ComponentBody:
    _require_matching_type(type, body.component_type)
    network = Project.using(warehouse).get(project).load_network(name)
    component = network.add(_type_name_of(type), body.name, **body.attributes())
    network.save(title=f"add {type} {body.name}", description=_note_of(request))
    response.headers["Location"] = f"/projects/{project}/networks/{name}/components/{type}"
    return _component_body(component, type)


@router.get(
    "/projects/{project}/networks/{name}/components/{type}",
    operation_id="list_components",
    response_model=schemas.ComponentPage,
    responses=schemas.problem_responses(404),
    tags=["components"],
)
def list_components(
    project: str, name: str, type: ComponentTypeSegment, warehouse: WarehouseDep
) -> schemas.ComponentPage:
    network = Project.using(warehouse).get(project).load_network(name)
    components = network.of_type(_type_name_of(type))
    return schemas.ComponentPage(items=[_component_body(each, type) for each in components])


@router.get(
    "/component-types",
    operation_id="list_component_types",
    response_model=schemas.ComponentTypesResponse,
    tags=["registry"],
    description="The component types this deployment accepts. Cache on registry_revision.",
)
def list_component_types() -> schemas.ComponentTypesResponse:
    names = sorted(_type_name_by_segment())
    return schemas.ComponentTypesResponse(
        registry_revision=_revision_of(names), component_types=names
    )


def _revision_of(segments: list[str]) -> str:
    """Changes only when the component-type catalogue does, so it is a cache key."""
    return "sha256:" + hashlib.sha256("\n".join(segments).encode("utf-8")).hexdigest()


def _require_matching_type(segment: str, discriminator: str) -> None:
    if segment != discriminator:
        raise UnknownComponentTypeError(
            f"component_type {discriminator!r} does not match the path segment {segment!r}"
        )


def _type_name_of(segment: str) -> str:
    """The data model's singular class name for a plural URI segment."""
    type_name = _type_name_by_segment().get(segment)
    if type_name is None:
        raise UnknownComponentTypeError(f"no component type {segment!r}")
    return type_name


def _type_name_by_segment() -> dict[str, str]:
    """The public vocabulary is the registry's plural `list_name`; the data model uses
    the singular class name."""
    return {
        component_type.list_name: component_type.name
        for framework in Framework.get_all()
        for component_type in framework.component_types
    }


def _component_body(component: ComponentModel, segment: str) -> schemas.ComponentBody:
    return {**component.to_wire(), "component_type": segment}


# -- runs --------------------------------------------------------------------


@router.post(
    "/projects/{project}/networks/{name}/runs",
    operation_id="create_run",
    status_code=status.HTTP_202_ACCEPTED,
    response_model=schemas.Run,
    responses=schemas.problem_responses(404, 409, 422),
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
    network = Project.using(warehouse).get(project).load_network(name)
    job = network.solve(runner=runner, idempotency_key=idempotency_key)
    response.headers["Location"] = f"/runs/{job.job_id}"

    return _to_run(runner.get_job(job.job_id))


@router.get("/runs", operation_id="list_runs", response_model=list[schemas.Run], tags=["runs"])
def list_runs(runner: RunnerDep) -> list[schemas.Run]:
    return [_to_run(job) for job in runner.list_jobs()]


@router.get(
    "/runs/{id}",
    operation_id="get_run",
    response_model=schemas.Run,
    responses=schemas.problem_responses(404),
    tags=["runs"],
)
def get_run(run_id: RunIdSegment, runner: RunnerDep) -> schemas.Run:
    return _to_run(runner.get_job(JobId(run_id)))


@router.get(
    "/runs/{id}/results",
    operation_id="get_run_results",
    response_model=schemas.RunResults,
    responses=schemas.problem_responses(404, 409),
    tags=["runs"],
)
def get_run_results(run_id: RunIdSegment, runner: RunnerDep) -> schemas.RunResults:
    result = runner.result(JobId(run_id))
    return schemas.RunResults(
        run_id=run_id,
        objective=result.objective,
        snapshots=list(result.network.timesteps),
        outputs=_outputs_of(result.network),
    )


def _outputs_of(network: NetworkModel) -> dict[str, dict[str, dict[str, list[float]]]]:
    """Project the solved values onto component_type -> field -> component -> series."""
    outputs: dict[str, dict[str, dict[str, list[float]]]] = {}
    declared = _declared_types_of(network.framework_name)
    for component in network.components:
        component_type = declared.get(component.component_type)
        if component_type is not None:
            _record_solved_values(outputs, component, component_type)
    return outputs


def _record_solved_values(
    outputs: dict[str, dict[str, dict[str, list[float]]]],
    component: ComponentModel,
    component_type: ComponentType,
) -> None:
    for field, value in _solved_values(component, component_type):
        by_field = outputs.setdefault(component_type.list_name, {})
        by_field.setdefault(field, {})[component.name] = [value]


def _declared_types_of(framework_name: str) -> dict[str, ComponentType]:
    if not Framework.is_registered(framework_name):
        return {}
    return {each.name: each for each in Framework.get(framework_name).component_types}


def _solved_values(
    component: ComponentModel, component_type: ComponentType
) -> Iterator[tuple[str, float]]:
    """A non-finite value arrives as its sentinel string and is left out rather than
    widening the contract's numeric series."""
    fields = {
        each.name
        for each in component_type.parameter_types
        if each.is_output_field and each.supports_series
    }
    for field, value in component.metadata.items():
        if field in fields and isinstance(value, (int, float)) and not isinstance(value, bool):
            yield field, float(value)


def _note_of(request: Request) -> str:
    """Ties a saved version back to the log line for the request that wrote it."""
    return f"request urn:uuid:{correlation_id_of(request)}"


_RUN_STATUS_BY_JOB_STATUS = {
    JobStatus.SUBMITTED: schemas.RunStatus.QUEUED,
    JobStatus.RUNNING: schemas.RunStatus.RUNNING,
    JobStatus.SUCCEEDED: schemas.RunStatus.SUCCEEDED,
    JobStatus.FAILED: schemas.RunStatus.FAILED,
}


def _to_run(job: Job) -> schemas.Run:
    return schemas.Run(
        id=job.job_id,
        status=_RUN_STATUS_BY_JOB_STATUS[job.status],
        error=_error_of(job),
        network=job.network,
    )


def _error_of(job: Job) -> str | None:
    outcome = job.outcome
    if outcome is None or outcome.is_success:
        return None
    return outcome.detail or _reason_of(outcome)


def _reason_of(outcome: Outcome) -> str:
    # A solver is allowed to fail without saying why in words, so fall back to the name
    # of the failure category. Without this a failed run would report no error at all.
    return "unknown error" if outcome.failure_reason is None else outcome.failure_reason.value
