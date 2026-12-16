from __future__ import annotations

import json
import re
import time
from collections.abc import Callable, Generator, Mapping
from contextlib import ExitStack
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import DurableRunStore, StorageConfig, build_solved_network_writer
from tz_ps_expressions import (
    build_figure_key,
    find_stored_figure,
    is_a_figure_key,
    list_framework_figures,
)
from tz_ps_http.routes import get_runner_dependency
from tz_ps_models import OBJECTIVE as RUN_OBJECTIVE
from tz_ps_models import OBJECTIVE_CONSTANT as RUN_OBJECTIVE_CONSTANT
from tz_ps_models import FailureReason, RunInput, RunTarget, SeriesIdentity
from tz_ps_ports import (
    NetworkHandover,
    ObjectStore,
    SolveError,
    SolverDependencies,
    SolveRequest,
    SolveTask,
)
from tz_ps_runner import HandoverSpace, LocalSolveWorker, Runner, SolverRegistry
from tz_ps_testing.solved_handover import write_solved_handover

from tests.acceptance.dsl.templates import (
    SINGLE_SNAPSHOT_COUPLED,
    SINGLE_SNAPSHOT_EXPANSION,
    SINGLE_SNAPSHOT_EXPANSION_FROM_EXISTING,
)
from tests.steps.api_client import (
    DISPATCH_PER_SNAPSHOT,
    FRAMEWORK,
    OBJECTIVE,
    SNAPSHOT,
    SNAPSHOTS,
    add_components,
    add_dispatch_components,
    build_client,
    build_client_on,
    build_component_bodies,
    components_url,
    create_network,
    create_project,
    delete,
    get,
    network_url,
    networks_url,
    patch,
    poll_until_terminal,
    post,
    store_dispatch_network,
    use_storage,
)
from tz_ps_conductor.dependencies import (
    build_object_store,
    get_config,
    get_persistence,
    get_warehouse,
)


@dataclass
class LifecycleContext:
    stack: ExitStack
    client: TestClient | None = None
    runner: Runner | None = None
    response: Response | None = None
    component_responses: list[Response] = field(default_factory=list)
    run_id: str = ""
    run_ids: list[str] = field(default_factory=list)
    run_result_responses: list[Response] = field(default_factory=list)
    created_at: str = ""
    version_id: str = ""
    version_count: int = 0
    listed_names: list[str] = field(default_factory=list)
    project_created_at: str = ""
    project_updated_at: str = ""
    recorded: list[Response] = field(default_factory=list)


@pytest.fixture
def lifecycle_context() -> Generator[LifecycleContext]:
    with ExitStack() as stack:
        yield LifecycleContext(stack)


def _client(context: LifecycleContext) -> TestClient:
    assert context.client is not None, "no API has been started"
    return context.client


def _body(context: LifecycleContext) -> Any:
    assert context.response is not None, "no request has been sent"
    return context.response.json()


SolvedResult = Callable[[NetworkHandover], NetworkHandover]
"""Writes the output handover a scenario's solver reports."""


class _StubSolver:
    """Reports whatever result the scenario asks for, so the results endpoint can be
    shown values a real single-snapshot dispatch does not produce."""

    framework = FRAMEWORK

    def __init__(self, solved: SolvedResult, *, is_provisioned: bool = True) -> None:
        self._solved = solved
        self._is_provisioned = is_provisioned

    def is_provisioned(self) -> bool:
        return self._is_provisioned

    def solve(self, request: SolveRequest) -> NetworkHandover:
        return self._solved(request.output_handover)


class _InlineExecutor:
    """Solves on the caller's thread. The app's lifespan owns the process's one DBOS
    runtime and registers the real solvers with it, so a stub solver is only reachable
    off the durable path."""

    def __init__(self) -> None:
        self._worker: LocalSolveWorker | None = None

    def bind(self, worker: LocalSolveWorker) -> None:
        # After construction, because a Runner builds its worker and needs the executor to.
        self._worker = worker

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        assert self._worker is not None, "no worker bound"
        attempt = self._worker.solve(SolveTask(job_id, input, target, params, 1))
        self._worker.record_outcome(job_id, self._worker.publish(job_id, attempt))


def _stub_runner(
    run_store: DurableRunStore, solved: SolvedResult, *, is_provisioned: bool = True
) -> Runner:
    store = _object_store()
    solvers = SolverRegistry(SolverDependencies(store))
    solvers.add_solver(_StubSolver(solved, is_provisioned=is_provisioned))
    executor = _InlineExecutor()
    runner = Runner(
        run_store=run_store,
        # The same warehouse the app reads, so the version the solve authors is one a
        # scenario can then fetch back over HTTP.
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        solvers=solvers,
        executor=executor,
        handover=HandoverSpace(store, build_solved_network_writer(get_config(StorageConfig))),
    )
    executor.bind(runner.worker)
    return runner


def _object_store() -> ObjectStore:
    return build_object_store(get_config(StorageConfig))


Dispatch = Mapping[SeriesIdentity, tuple[float, ...]]
"""One solved series each, keyed by component type, component name and attribute."""


def _reporting(series: Dispatch, timesteps: tuple[str, ...] = (SNAPSHOT,)) -> SolvedResult:
    def _write(handover: NetworkHandover) -> NetworkHandover:
        return write_solved_handover(
            handover,
            metadata={RUN_OBJECTIVE: OBJECTIVE},
            timesteps=timesteps,
            series=series,
        )

    return _write


def _generator(name: str, attribute: str = "p") -> SeriesIdentity:
    return SeriesIdentity("Generator", name, attribute)


def _with_output(name: str, value: str) -> SolvedResult:
    return _reporting({_generator(name): (float(value),)})


def _with_series(name: str, values: tuple[float, ...] = DISPATCH_PER_SNAPSHOT) -> SolvedResult:
    """A solver reporting a value per snapshot, which the statics path cannot produce."""
    return _reporting({_generator(name): values}, SNAPSHOTS)


def _with_an_input_reported(name: str) -> SolvedResult:
    """A solver reads its results off frames that carry the inputs as well, so one can
    report p_max_pu beside the p it solved for."""
    return _reporting({_generator(name): (30.0,), _generator(name, "p_max_pu"): (0.9,)})


def _with_an_undeclared_type(type_name: str) -> SolvedResult:
    return _reporting({_generator("gas"): (30.0,), SeriesIdentity(type_name, "thing", "p"): (1.0,)})


def _refusing(reason: FailureReason) -> SolvedResult:
    def _refuse(handover: NetworkHandover) -> NetworkHandover:
        raise SolveError(reason, detail="no feasible dispatch")

    return _refuse


@given("a running API against an empty warehouse")
def _(lifecycle_context: LifecycleContext) -> None:
    _start(lifecycle_context, build_client(lifecycle_context.stack))


@given(
    parsers.parse(
        'a running API whose warehouse holds network "{network}" in project "{project}" '
        'on framework "{framework}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    register_stub_framework: Callable[[str], object],
    network: str,
    project: str,
    framework: str,
) -> None:
    register_stub_framework(framework)
    _start(lifecycle_context, build_client(lifecycle_context.stack))
    client = _client(lifecycle_context)
    assert create_project(client, project).status_code == 201
    assert create_network(client, project, network, framework).status_code == 201


@given(parsers.parse('framework "{name}" is not registered in this deployment'))
def _(unregister_framework: Callable[[str], None], name: str) -> None:
    unregister_framework(name)


@given(parsers.parse("a running API against an empty {backend} warehouse"))
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    backend: str,
) -> None:
    client = build_client_on(lifecycle_context.stack, monkeypatch, storage_by_backend[backend])
    _start(lifecycle_context, client)


def _start(context: LifecycleContext, client: TestClient) -> None:
    client.event_hooks = {"response": [lambda response: _record(context, response)]}
    context.client = client


def _record(context: LifecycleContext, response: Response) -> None:
    response.read()
    context.recorded.append(response)


def _start_with_solver(
    context: LifecycleContext,
    run_store: DurableRunStore,
    solved: SolvedResult,
    *,
    is_provisioned: bool = True,
) -> None:
    runner = _stub_runner(run_store, solved, is_provisioned=is_provisioned)
    context.runner = runner
    context.client = build_client(context.stack, {get_runner_dependency: lambda: runner})


@given(parsers.parse('a running API whose solver reports generator "{name}" with a p of "{value}"'))
def _(
    lifecycle_context: LifecycleContext,
    run_store: DurableRunStore,
    name: str,
    value: str,
) -> None:
    _start_with_solver(lifecycle_context, run_store, _with_output(name, value))


@given(parsers.parse('a running API whose solver reports a p per snapshot for generator "{name}"'))
def _(
    lifecycle_context: LifecycleContext,
    run_store: DurableRunStore,
    name: str,
) -> None:
    _start_with_solver(lifecycle_context, run_store, _with_series(name))


@given(
    parsers.parse('a running API whose solver reports a p series with a gap for generator "{name}"')
)
def _(
    lifecycle_context: LifecycleContext,
    run_store: DurableRunStore,
    name: str,
) -> None:
    gapped = (DISPATCH_PER_SNAPSHOT[0], float("nan"))
    _start_with_solver(lifecycle_context, run_store, _with_series(name, gapped))


@given(
    parsers.parse(
        "a running API against an empty {backend} warehouse whose solver reports a p series "
        'with a gap for generator "{name}"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    backend: str,
    name: str,
) -> None:
    gapped = (DISPATCH_PER_SNAPSHOT[0], float("nan"))
    use_storage(monkeypatch, storage_by_backend[backend])
    runner = _stub_runner(get_persistence().run_store, _with_series(name, gapped))
    lifecycle_context.client = build_client(
        lifecycle_context.stack, {get_runner_dependency: lambda: runner}
    )


@given(parsers.parse('a running API whose solver refuses the model as "{reason}"'))
def _(
    lifecycle_context: LifecycleContext,
    run_store: DurableRunStore,
    reason: str,
) -> None:
    _start_with_solver(lifecycle_context, run_store, _refusing(FailureReason(reason)))


@given(parsers.parse('a running API whose solver also reports p_max_pu for generator "{name}"'))
def _(
    lifecycle_context: LifecycleContext,
    run_store: DurableRunStore,
    name: str,
) -> None:
    _start_with_solver(lifecycle_context, run_store, _with_an_input_reported(name))


@given(parsers.parse('a running API whose solver reports a component of type "{type_name}"'))
def _(
    lifecycle_context: LifecycleContext,
    run_store: DurableRunStore,
    type_name: str,
) -> None:
    _start_with_solver(lifecycle_context, run_store, _with_an_undeclared_type(type_name))


@given(parsers.parse('project "{project}" holds network "{network}" with the dispatch components'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    store_dispatch_network(_client(lifecycle_context))


@when(parsers.parse('project "{name}" is created'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    lifecycle_context.response = create_project(_client(lifecycle_context), name)


@when(parsers.parse('project "{name}" is fetched'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/projects/{name}")


@when(parsers.parse('project "{name}" is described as "{description}"'))
def _(lifecycle_context: LifecycleContext, name: str, description: str) -> None:
    lifecycle_context.response = patch(
        _client(lifecycle_context), f"/api/projects/{name}", {"description": description}
    )


@when(parsers.parse('project "{name}" is described as "{description}" under the name "{other}"'))
def _(lifecycle_context: LifecycleContext, name: str, description: str, other: str) -> None:
    lifecycle_context.response = patch(
        _client(lifecycle_context),
        f"/api/projects/{name}",
        {"name": other, "description": description},
    )


@when(parsers.parse('project "{name}" is described as "{description}" with a null name'))
def _(lifecycle_context: LifecycleContext, name: str, description: str) -> None:
    lifecycle_context.response = patch(
        _client(lifecycle_context),
        f"/api/projects/{name}",
        {"name": None, "description": description},
    )


_PROJECT_RENAMED = parsers.parse('project "{name}" is renamed to "{new}"')


@given(_PROJECT_RENAMED)
@when(_PROJECT_RENAMED)
def _(lifecycle_context: LifecycleContext, name: str, new: str) -> None:
    lifecycle_context.response = patch(
        _client(lifecycle_context), f"/api/projects/{name}", {"name": new}
    )


@then(parsers.parse('the Content-Location header reads "{location}"'))
def _(lifecycle_context: LifecycleContext, location: str) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.headers.get("Content-Location") == location


@then("the response carries no Content-Location")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    assert "Content-Location" not in lifecycle_context.response.headers


@then("the response carries no ETag")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    assert "ETag" not in lifecycle_context.response.headers


@when(parsers.parse('project "{name}" is changed with an empty body'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    lifecycle_context.response = patch(_client(lifecycle_context), f"/api/projects/{name}", {})


@when(parsers.parse('project "{name}" is deleted'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    lifecycle_context.response = delete(_client(lifecycle_context), f"/api/projects/{name}")


@when(parsers.parse('project "{name}" is deleted with its networks'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    lifecycle_context.response = delete(
        _client(lifecycle_context), f"/api/projects/{name}?cascade=true"
    )


@when(parsers.parse('project "{name}" is deleted with cascade "{cascade}"'))
def _(lifecycle_context: LifecycleContext, name: str, cascade: str) -> None:
    lifecycle_context.response = delete(
        _client(lifecycle_context), f"/api/projects/{name}?cascade={cascade}"
    )


@when(parsers.parse("the first {limit:d} projects are listed"))
def _(lifecycle_context: LifecycleContext, limit: int) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), f"/api/projects?limit={limit}&offset=0"
    )


@when(parsers.parse('the projects are listed with "{query}"'))
def _(lifecycle_context: LifecycleContext, query: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/projects?{query}")


@then(parsers.parse('the project reports description "{description}"'))
def _(lifecycle_context: LifecycleContext, description: str) -> None:
    assert _body(lifecycle_context)["description"] == description


@then("the project reports equal creation and update times")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert body["created_at"] == body["updated_at"], body


@when("the project's times are remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    lifecycle_context.project_created_at = body["created_at"]
    lifecycle_context.project_updated_at = body["updated_at"]


@given("the clock passes a whole second")
@when("the clock passes a whole second")
def _() -> None:
    time.sleep(1.0 - time.time() % 1.0 + 0.01)


@then("the project reports the creation time it was created with")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.project_created_at, "no creation time was remembered"
    assert _body(lifecycle_context)["created_at"] == lifecycle_context.project_created_at


@then("the project reports an update time later than the one remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.project_updated_at, "no update time was remembered"
    updated_at = datetime.fromisoformat(_body(lifecycle_context)["updated_at"])
    assert updated_at > datetime.fromisoformat(lifecycle_context.project_updated_at)


@then("every listed project reports its creation and update times")
def _(lifecycle_context: LifecycleContext) -> None:
    items = _body(lifecycle_context)["items"]
    assert items, "an empty listing would make the check below prove nothing"
    for item in items:
        assert datetime.fromisoformat(item["created_at"]) <= datetime.fromisoformat(
            item["updated_at"]
        ), item


@when("the projects are listed")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), "/api/projects")


@then(parsers.parse("the project listing reads {names}"))
def _(lifecycle_context: LifecycleContext, names: str) -> None:
    expected = [name.strip().strip('"') for name in names.split(",")]
    listed = [item["name"] for item in _body(lifecycle_context)["items"]]
    assert listed == expected, listed


@then("the project listing is empty")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert (body["items"], body["total"]) == ([], 0), body


@when(parsers.parse('the times of listed project "{name}" are remembered'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    items = _body(lifecycle_context)["items"]
    [listed] = [item for item in items if item["name"] == name]
    lifecycle_context.project_created_at = listed["created_at"]
    lifecycle_context.project_updated_at = listed["updated_at"]


@then("the project reports the times remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    assert lifecycle_context.project_created_at, "no times were remembered"
    assert (body["created_at"], body["updated_at"]) == (
        lifecycle_context.project_created_at,
        lifecycle_context.project_updated_at,
    ), body


@then(parsers.parse('the project body names "{name}"'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    assert _body(lifecycle_context)["name"] == name, _body(lifecycle_context)


@then(parsers.parse('every listed network names project "{project}"'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    items = _body(lifecycle_context)["items"]
    assert items, "an empty listing would make the check below prove nothing"
    assert {item["project"] for item in items} == {project}, items


@then(parsers.parse('the run names project "{project}"'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    assert _body(lifecycle_context)["network"]["project"] == project, _body(lifecycle_context)


def _list_empty_names(value: Any) -> list[str]:
    if isinstance(value, dict):
        found = [key for key in ("project", "name") if value.get(key) == ""]
        return found + [name for child in value.values() for name in _list_empty_names(child)]
    if isinstance(value, list):
        return [name for child in value for name in _list_empty_names(child)]
    return []


@then("no response named the project by its stored empty name")
def _(lifecycle_context: LifecycleContext) -> None:
    recorded = lifecycle_context.recorded
    assert recorded, "no response was recorded, so the check below proves nothing"
    for response in recorded:
        location = response.headers.get("Location", "")
        assert "//" not in location and not location.endswith("/api/projects/"), location
        if response.content:
            assert not _list_empty_names(response.json()), (response.url, response.json())


@then(parsers.parse("the listing reports {total:d} projects in total"))
def _(lifecycle_context: LifecycleContext, total: int) -> None:
    assert _body(lifecycle_context)["total"] == total


@then(parsers.parse("the listing holds {count:d} projects"))
def _(lifecycle_context: LifecycleContext, count: int) -> None:
    assert len(_body(lifecycle_context)["items"]) == count


@when(parsers.parse('network "{network}" is created in "{project}" on the "{framework}" framework'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, framework: str) -> None:
    lifecycle_context.response = create_network(
        _client(lifecycle_context), project, network, framework
    )


@when(
    parsers.parse(
        'network "{network}" is created in "{project}" on the "{framework}" framework'
        ' with timesteps "{labels}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, network: str, project: str, framework: str, labels: str
) -> None:
    lifecycle_context.response = create_network(
        _client(lifecycle_context),
        project,
        network,
        framework,
        [label.strip() for label in labels.split(",")],
    )


@when(parsers.parse('the dispatch components are added to "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    lifecycle_context.component_responses = add_dispatch_components(
        _client(lifecycle_context), project, network
    )


@when(parsers.parse('the expansion components are added to "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    lifecycle_context.component_responses = add_components(
        _client(lifecycle_context),
        build_component_bodies(SINGLE_SNAPSHOT_EXPANSION),
        project,
        network,
    )


@when(
    parsers.parse(
        'the expansion components with capacity already built are added to "{project}"/"{network}"'
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    lifecycle_context.component_responses = add_components(
        _client(lifecycle_context),
        build_component_bodies(SINGLE_SNAPSHOT_EXPANSION_FROM_EXISTING),
        project,
        network,
    )


@when(parsers.parse('the sector-coupling components are added to "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    lifecycle_context.component_responses = add_components(
        _client(lifecycle_context),
        build_component_bodies(SINGLE_SNAPSHOT_COUPLED),
        project,
        network,
    )


@when(parsers.parse('a run is submitted for "{project}"/"{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    response = post(_client(lifecycle_context), f"{network_url(project, network)}/runs")
    lifecycle_context.response = response
    lifecycle_context.run_id = response.json()["id"]
    lifecycle_context.run_ids.append(lifecycle_context.run_id)


@when("the Location header is followed")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    location = lifecycle_context.response.headers["Location"]
    lifecycle_context.response = get(_client(lifecycle_context), location)


@when("the run is polled until it reaches a terminal state")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = poll_until_terminal(
        _client(lifecycle_context), lifecycle_context.run_id
    )


@when("the run's results are read")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), f"/api/runs/{lifecycle_context.run_id}/results"
    )


@when("the results of every run submitted are read")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.run_ids, "no run was submitted"
    lifecycle_context.run_result_responses = [
        get(_client(lifecycle_context), f"/api/runs/{run_id}/results")
        for run_id in lifecycle_context.run_ids
    ]


@then(parsers.parse('each answers {status:d} with a "{slug}"'))
def _(lifecycle_context: LifecycleContext, status: int, slug: str) -> None:
    answered = [
        (response.status_code, response.json().get("type"))
        for response in lifecycle_context.run_result_responses
    ]
    assert answered == [(status, f"/problems/{slug}")] * len(lifecycle_context.run_ids), answered


@when(parsers.parse('the "{segment}" of "{project}"/"{network}" are listed'))
def _(lifecycle_context: LifecycleContext, segment: str, project: str, network: str) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), components_url(segment, project, network)
    )


@when(parsers.parse('the networks of "{project}" are listed'))
def _(lifecycle_context: LifecycleContext, project: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), networks_url(project))


@when("the network's creation time is remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.created_at = _body(lifecycle_context)["created_at"]


@when(parsers.parse('network "{network}" of "{project}" is fetched'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), network_url(project, network))


@given(parsers.parse('network "{network}" of "{project}" is deleted'))
@when(parsers.parse('network "{network}" of "{project}" is deleted'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    lifecycle_context.response = delete(_client(lifecycle_context), network_url(project, network))


@when(parsers.parse('version "{version}" of network "{network}" of "{project}" is fetched by id'))
def _(lifecycle_context: LifecycleContext, version: str, network: str, project: str) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{network_url(project, network)}?version={version}"
    )


@then("the network body is the version the run authored")
def _(lifecycle_context: LifecycleContext) -> None:
    """Fetched without a ``version``, so this is the current version. It is the one the
    run wrote only because a successful solve moves current forward."""
    fetched = _body(lifecycle_context)["version_id"]
    run = get(_client(lifecycle_context), f"/api/runs/{lifecycle_context.run_id}").json()
    assert run["output_version_id"], run
    assert fetched == run["output_version_id"], (fetched, run)


@then(parsers.parse('the network reports status "{status}" and no metadata from a solve'))
def _(lifecycle_context: LifecycleContext, status: str) -> None:
    """A write stores each figure it works out under a metadata key of its own, whatever
    the network's status, so only the keys a solve wrote say whether results are held. A
    result figure reads what only a solve gives, so this version must hold no number for
    one; an input figure may hold its own."""
    body = _body(lifecycle_context)
    assert body["status"] == status, body
    metadata = body["metadata"]
    from_a_solve = {name: value for name, value in metadata.items() if not is_a_figure_key(name)}
    assert from_a_solve == {}, body
    for figure in list_framework_figures(body["framework"]):
        if not figure.is_result_figure:
            continue
        held = find_stored_figure(
            metadata.get(build_figure_key(figure.name), ""), is_grouped=figure.is_grouped
        )
        assert held is None or held.value is None, (figure.name, metadata)


@when(parsers.parse('the versions of network "{network}" of "{project}" are listed'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    lifecycle_context.version_id = _body(lifecycle_context)["version_id"]
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{network_url(project, network)}/versions"
    )


@then("the version listing ends at the version just fetched")
def _(lifecycle_context: LifecycleContext) -> None:
    listed = _body(lifecycle_context)["items"]
    assert listed, "the history is empty"
    assert listed[-1]["version_id"] == lifecycle_context.version_id, listed


@then("no version names a run that authored it")
def _(lifecycle_context: LifecycleContext) -> None:
    """Every version here was saved by a request, not written by a solve."""
    authors = [version["authoring_run_id"] for version in _body(lifecycle_context)["items"]]
    assert authors == [None] * len(authors), authors


@when("the generators of that same version are listed by id")
def _(lifecycle_context: LifecycleContext) -> None:
    version = _body(lifecycle_context)["version_id"]
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{components_url('generators')}?version={version}"
    )


@then(parsers.parse('the listing reports network "{network}" with status "{status}"'))
def _(lifecycle_context: LifecycleContext, network: str, status: str) -> None:
    """A listing loads no model, so this only works because the status is on the
    version the record already carries."""
    by_name = {
        resource["name"]: resource["status"] for resource in _body(lifecycle_context)["items"]
    }
    assert by_name[network] == status, by_name


@then(
    parsers.parse(
        'the listing reports network "{network}" with an objective of {objective:f} in its metadata'
    )
)
def _(lifecycle_context: LifecycleContext, network: str, objective: float) -> None:
    by_name = {
        resource["name"]: resource["metadata"] for resource in _body(lifecycle_context)["items"]
    }
    assert by_name[network].get(RUN_OBJECTIVE) == objective, by_name


@then(parsers.parse("the network reports an objective of {objective:f} in its metadata"))
def _(lifecycle_context: LifecycleContext, objective: float) -> None:
    body = _body(lifecycle_context)
    assert body["metadata"].get(RUN_OBJECTIVE) == objective, body


@then(parsers.parse("the network reports an objective constant of {constant:f} in its metadata"))
def _(lifecycle_context: LifecycleContext, constant: float) -> None:
    body = _body(lifecycle_context)
    assert body["metadata"].get(RUN_OBJECTIVE_CONSTANT) == constant, body


@then("the listing order is remembered")
def _(lifecycle_context: LifecycleContext) -> None:
    lifecycle_context.listed_names = [
        network["name"] for network in _body(lifecycle_context)["items"]
    ]


@then("the listing is in the order it was remembered in")
def _(lifecycle_context: LifecycleContext) -> None:
    listed = [network["name"] for network in _body(lifecycle_context)["items"]]
    assert listed == lifecycle_context.listed_names, listed


@when(parsers.parse('the results of network "{network}" of "{project}" are fetched'))
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{network_url(project, network)}/results"
    )


@when(
    parsers.parse(
        'the results of the version the run authored of network "{network}" of "{project}"'
        " are fetched"
    )
)
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    version = _body(lifecycle_context)["output_version_id"]
    assert version, _body(lifecycle_context)
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{network_url(project, network)}/results?version={version}"
    )


@then(parsers.parse('the problem is a "{slug}"'))
def _(lifecycle_context: LifecycleContext, slug: str) -> None:
    assert _body(lifecycle_context)["type"] == f"/problems/{slug}", _body(lifecycle_context)
    assert lifecycle_context.response is not None
    media_type = lifecycle_context.response.headers["content-type"]
    assert media_type.startswith("application/problem+json"), media_type


@then("the results name the run that wrote them")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["authoring_run_id"] == lifecycle_context.run_id


@then(parsers.parse("the API answers {status:d}"))
def _(lifecycle_context: LifecycleContext, status: int) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.status_code == status, _body(lifecycle_context)


@then(parsers.parse('the Location header reads "{location}"'))
def _(lifecycle_context: LifecycleContext, location: str) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.headers["Location"] == location


@then("the Location header points at the run")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.headers["Location"] == f"/api/runs/{lifecycle_context.run_id}"


@then(parsers.parse('the body names framework "{framework}"'))
def _(lifecycle_context: LifecycleContext, framework: str) -> None:
    assert _body(lifecycle_context)["framework"] == framework


@then(parsers.parse('the network body names project "{project}" and framework "{framework}"'))
def _(lifecycle_context: LifecycleContext, project: str, framework: str) -> None:
    body = _body(lifecycle_context)
    assert (body["project"], body["framework"]) == (project, framework)
    assert body["created_at"] and body["version_id"]


@then("every component was created")
def _(lifecycle_context: LifecycleContext) -> None:
    responses = lifecycle_context.component_responses
    assert responses, "no components were posted"
    assert [response.status_code for response in responses] == [201] * len(responses), [
        response.json() for response in responses
    ]


@then("the run succeeded")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["status"] == "succeeded", _body(lifecycle_context)


@then("the run failed")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["status"] == "failed", _body(lifecycle_context)


@when(
    parsers.parse('the version the run authored of network "{network}" of "{project}" is fetched')
)
def _(lifecycle_context: LifecycleContext, network: str, project: str) -> None:
    version = _body(lifecycle_context)["output_version_id"]
    assert version, _body(lifecycle_context)
    lifecycle_context.response = get(
        _client(lifecycle_context), f"{network_url(project, network)}?version={version}"
    )


@then(parsers.parse('the outputs report a "{attribute}" for generator "{name}"'))
def _(lifecycle_context: LifecycleContext, attribute: str, name: str) -> None:
    generators = _body(lifecycle_context)["outputs"].get("generators", {})
    assert name in generators.get(attribute, {}), generators


@then(parsers.parse('the outputs report no "{attribute}" for any generator'))
def _(lifecycle_context: LifecycleContext, attribute: str) -> None:
    generators = _body(lifecycle_context)["outputs"].get("generators", {})
    assert attribute not in generators, generators


@then(parsers.parse("the objective is {objective:f}"))
def _(lifecycle_context: LifecycleContext, objective: float) -> None:
    assert _body(lifecycle_context)["objective"] == objective


@then("the results report no objective")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["objective"] is None


@then(parsers.parse("the snapshots are {labels}"))
def _(lifecycle_context: LifecycleContext, labels: str) -> None:
    expected = [label.strip().strip('"') for label in labels.split(",")]
    assert _body(lifecycle_context)["snapshots"] == expected


@then(parsers.parse('generator "{name}" reports a p of {value:f}'))
def _(lifecycle_context: LifecycleContext, name: str, value: float) -> None:
    assert _body(lifecycle_context)["outputs"]["generators"]["p"][name] == [value]


@then(parsers.parse('link "{name}" reports a p{port:d} of {value:f}'))
def _(lifecycle_context: LifecycleContext, name: str, port: int, value: float) -> None:
    assert _body(lifecycle_context)["outputs"]["links"][f"p{port}"][name] == [value]


@then(parsers.parse('generator "{name}" reports a p_nom_opt of {value:f}'))
def _(lifecycle_context: LifecycleContext, name: str, value: float) -> None:
    assert _body(lifecycle_context)["outputs"]["generators"]["p_nom_opt"][name] == value


@then(parsers.parse('the listing names "{name}" with component_type "{segment}"'))
def _(lifecycle_context: LifecycleContext, name: str, segment: str) -> None:
    items = _body(lifecycle_context)["items"]
    assert [(item["name"], item["component_type"]) for item in items] == [(name, segment)]


@then(parsers.parse('the listing names network "{network}"'))
def _(lifecycle_context: LifecycleContext, network: str) -> None:
    assert [item["name"] for item in _body(lifecycle_context)["items"]] == [network]


@then("the listing names no network")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _body(lifecycle_context)["items"] == []


@then("the network reports the creation time it was created with")
def _(lifecycle_context: LifecycleContext) -> None:
    assert lifecycle_context.created_at, "no creation time was remembered"
    assert _body(lifecycle_context)["created_at"] == lifecycle_context.created_at


@then(parsers.parse('generator "{name}" reports a p of {first:f} then {second:f}'))
def _(lifecycle_context: LifecycleContext, name: str, first: float, second: float) -> None:
    assert _body(lifecycle_context)["outputs"]["generators"]["p"][name] == [first, second]


@then(parsers.parse('generator "{name}" reports a p of {first:f}, {second:f} then {third:f}'))
def _(
    lifecycle_context: LifecycleContext, name: str, first: float, second: float, third: float
) -> None:
    assert _body(lifecycle_context)["outputs"]["generators"]["p"][name] == [first, second, third]


@then("every output is one number or one value per snapshot")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)
    series = [
        values
        for by_field in body["outputs"].values()
        for by_component in by_field.values()
        for values in by_component.values()
        if isinstance(values, list)
    ]
    assert series, "nothing was reported, so an alignment check proves nothing"
    assert {len(values) for values in series} == {len(body["snapshots"])}


@then(parsers.parse('the outputs hold no p for generator "{name}"'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    generators = _body(lifecycle_context)["outputs"].get("generators", {})
    assert name not in generators.get("p", {})


@then("the outputs name only types the framework declares")
def _(lifecycle_context: LifecycleContext) -> None:
    outputs = _body(lifecycle_context)["outputs"]
    declared = get(_client(lifecycle_context), "/api/frameworks/pypsa/component-types").json()
    # outputs are keyed by the plural, the spelling that addresses the collection.
    assert outputs, "nothing was reported, so naming only declared types proves nothing"
    assert set(outputs) <= {entry["url_token"] for entry in declared["items"]}


@given(parsers.parse('project "{project}" holds network "{network}"'))
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    create_network(client, project, network)


@when(parsers.parse('a bus named "{name}" is posted naming component_type "{declared}"'))
def _(lifecycle_context: LifecycleContext, name: str, declared: str) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context),
        "/api/projects/acme/networks/baseline/components/buses",
        {"component_type": declared, "name": name},
    )


def _post_bus_body(lifecycle_context: LifecycleContext, body: bytes, media_type: str) -> None:
    lifecycle_context.response = _client(lifecycle_context).post(
        "/api/projects/acme/networks/baseline/components/buses",
        content=body,
        headers={"Content-Type": media_type},
    )


@when(parsers.parse('a bus named "{name}" is posted in "{media_type}"'))
def _(lifecycle_context: LifecycleContext, name: str, media_type: str) -> None:
    body = json.dumps({"component_type": "Bus", "name": name})
    _post_bus_body(lifecycle_context, body.encode("utf-8"), media_type)


@when(parsers.parse('a malformed body is posted in "{media_type}"'))
def _(lifecycle_context: LifecycleContext, media_type: str) -> None:
    _post_bus_body(lifecycle_context, b"{", media_type)


@then(parsers.parse("the response is served as {media_type}"))
def _(lifecycle_context: LifecycleContext, media_type: str) -> None:
    assert lifecycle_context.response is not None
    assert lifecycle_context.response.headers["content-type"].startswith(media_type)


@given(parsers.parse('network "{network}" of project "{project}" holds bus "{bus}"'))
def _(lifecycle_context: LifecycleContext, network: str, project: str, bus: str) -> None:
    client = _client(lifecycle_context)
    create_project(client, project)
    create_network(client, project, network)
    post(
        client,
        f"{network_url(project, network)}/components/buses",
        {"component_type": "Bus", "name": bus},
    )


@when(
    parsers.parse(
        'a generator "{name}" on bus "{bus}" with a p_nom of {p_nom:d} '
        'is created in "{project}"/"{network}"'
    )
)
def _(
    lifecycle_context: LifecycleContext, name: str, bus: str, p_nom: int, project: str, network: str
) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context),
        f"{network_url(project, network)}/components/generators",
        {"component_type": "Generator", "name": name, "bus": bus, "p_nom": p_nom},
    )


@then(
    parsers.parse(
        'the body names "{name}" with component_type "{component_type}", '
        'bus "{bus}" and p_nom {p_nom:d}'
    )
)
def _(
    lifecycle_context: LifecycleContext, name: str, component_type: str, bus: str, p_nom: int
) -> None:
    body = _body(lifecycle_context)["component"]
    assert (body["name"], body["component_type"]) == (name, component_type)
    assert (body["bus"], body["p_nom"]) == (bus, p_nom)


@then(parsers.parse('the created body names its type "{name}"'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    assert _body(lifecycle_context)["component"]["component_type"] == name


@then(parsers.parse('the refusal names "{name}" as the type the path addresses'))
def _(lifecycle_context: LifecycleContext, name: str) -> None:
    assert f"{name!r}" in _body(lifecycle_context)["detail"], _body(lifecycle_context)


_CAPITAL_COST_CURVE = {"0": 0.0, "500": 400000.0}


@when(
    parsers.parse('a generator carrying a capital_cost curve is added to "{project}"/"{network}"')
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    client = _client(lifecycle_context)
    post(client, components_url("buses", project, network), {"component_type": "Bus", "name": "b"})
    lifecycle_context.response = post(
        client,
        components_url("generators", project, network),
        {
            "component_type": "Generator",
            "name": "g",
            "bus": "b",
            "capital_cost": _CAPITAL_COST_CURVE,
        },
    )


_MAINTENANCE = {
    "maintainable": True,
    "maintenance_duration": 48.0,
    "maintenance_events": 2,
    "maintenance_pu": 0.25,
}


@when(
    parsers.parse(
        'a generator carrying the maintenance attributes is added to "{project}"/"{network}"'
    )
)
def _(lifecycle_context: LifecycleContext, project: str, network: str) -> None:
    client = _client(lifecycle_context)
    post(client, components_url("buses", project, network), {"component_type": "Bus", "name": "b"})
    lifecycle_context.response = post(
        client,
        components_url("generators", project, network),
        {"component_type": "Generator", "name": "g", "bus": "b", **_MAINTENANCE},
    )


@then("the created body carries the maintenance attributes")
def _(lifecycle_context: LifecycleContext) -> None:
    body = _body(lifecycle_context)["component"]

    assert {key: body[key] for key in _MAINTENANCE} == _MAINTENANCE


@then("the listed generator carries the same maintenance attributes")
def _(lifecycle_context: LifecycleContext) -> None:
    listed = _body(lifecycle_context)["items"]

    assert [{key: item[key] for key in _MAINTENANCE} for item in listed] == [_MAINTENANCE]


def _as_numbers(curve: dict[str, float]) -> dict[float, float]:
    """A JSON object has string keys, so "0" and "0.0" are the same breakpoint."""
    return {float(x): y for x, y in curve.items()}


@then("the created body carries the capital_cost curve")
def _(lifecycle_context: LifecycleContext) -> None:
    written = _as_numbers(_body(lifecycle_context)["component"]["capital_cost"])

    assert written == _as_numbers(_CAPITAL_COST_CURVE)


@then("the listed generator carries the same capital_cost curve")
def _(lifecycle_context: LifecycleContext) -> None:
    listed = _body(lifecycle_context)["items"]

    assert [_as_numbers(item["capital_cost"]) for item in listed] == [
        _as_numbers(_CAPITAL_COST_CURVE)
    ]


@when(
    parsers.re(
        r'a generator "(?P<name>[^"]+)" on bus "(?P<bus>[^"]+)" with a p_nom of (?P<p_nom>\d+) '
        r"and a capital_cost of (?P<curve>\{.+\}) "
        r'is created in "(?P<project>[^"]+)"/"(?P<network>[^"]+)"'
    )
)
def _(
    lifecycle_context: LifecycleContext,
    name: str,
    bus: str,
    p_nom: str,
    curve: str,
    project: str,
    network: str,
) -> None:
    lifecycle_context.response = post(
        _client(lifecycle_context),
        f"{network_url(project, network)}/components/generators",
        {
            "component_type": "Generator",
            "name": name,
            "bus": bus,
            "p_nom": int(p_nom),
            "capital_cost": json.loads(curve),
        },
    )


@then(parsers.re(r'the body names "(?P<name>[^"]+)" with a capital_cost of (?P<curve>\{.+\})'))
def _(lifecycle_context: LifecycleContext, name: str, curve: str) -> None:
    body = _body(lifecycle_context)["component"]

    assert body["name"] == name
    assert body["capital_cost"] == json.loads(curve)


@then(
    parsers.re(
        r'network "(?P<network>[^"]+)" of project "(?P<project>[^"]+)" holds a capital_cost curve '
        r'on generator "(?P<name>[^"]+)" through (?P<points>.+)'
    )
)
def _(
    lifecycle_context: LifecycleContext, network: str, project: str, name: str, points: str
) -> None:
    listed = get(
        _client(lifecycle_context), f"{network_url(project, network)}/components/generators"
    ).json()["items"]

    expected = {float(x): float(y) for x, y in re.findall(r"\(([-\d.]+), ([-\d.]+)\)", points)}
    assert [_as_numbers(item["capital_cost"]) for item in listed if item["name"] == name] == [
        expected
    ]
