from __future__ import annotations

import errno
import json
import logging
import re
import threading
import time
from collections.abc import Callable, Generator, Mapping
from contextlib import ExitStack
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
import uvicorn
from fastapi.testclient import TestClient
from filelock import FileLock
from httpx import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import (
    NetworkWarehouse,
    RunRequest,
    SeriesChange,
    SolveResult,
    VersionConflictError,
    Warehouse,
)
from tz_ps_http.app import build_app
from tz_ps_http.routes import get_warehouse_dependency
from tz_ps_models import (
    OBJECTIVE,
    UNASSIGNED_PROJECT_TOKEN,
    ComponentModel,
    HandoverInput,
    HandoverTarget,
    NetworkKey,
    NetworkModel,
    NetworkStatus,
    NetworkVersion,
    VersionId,
    VersionInfo,
    WorkflowRunRequest,
)

from tests.steps.api_client import (
    FRAMEWORK,
    JSON_MEDIA_TYPE,
    NETWORK,
    PROJECT,
    build_client,
    build_client_on,
    build_config,
    build_handover_keys,
    components_url,
    create_network,
    create_project,
    delete,
    get,
    network_url,
    networks_url,
    patch,
    patch_bytes,
    poll_until_terminal,
    post,
    put,
    store_dispatch_network,
)
from tests.steps.workflow_run_reads import create_workflow_run
from tz_ps_composer import get_runner, get_warehouse
from tz_ps_composer.dependencies import ENV_VAR, clear_dependencies
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

_UNMAPPED = "an unmapped failure"
_TIMESTAMP = r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3}"
_SERVER_TIMEOUT_SECONDS = 60.0
# No object holds code under this hash, the SHA-256 of no text.
_GONE_CODE_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"


@dataclass
class ProblemContext:
    stack: ExitStack
    client: TestClient | None = None
    response: Response | None = None
    versions_before: int | None = None
    log_file: Path | None = None
    server: _ServedApi | None = None


@dataclass(frozen=True)
class _ServedApi:
    server: uvicorn.Server
    thread: threading.Thread

    @property
    def url(self) -> str:
        host, port = self.server.servers[0].sockets[0].getsockname()[:2]
        return f"http://{host}:{port}"

    def stop(self) -> None:
        self.server.should_exit = True
        self.thread.join(timeout=_SERVER_TIMEOUT_SECONDS)


@pytest.fixture
def problem_context() -> Generator[ProblemContext]:
    with ExitStack() as stack:
        yield ProblemContext(stack)


def _client(context: ProblemContext) -> TestClient:
    assert context.client is not None, "no API has been started"
    return context.client


def _body(context: ProblemContext) -> Any:
    assert context.response is not None, "no request has been sent"
    return context.response.json()


class _BrokenWarehouse:
    """Stands in for a dependency that fails in a way nothing maps to a status code."""

    def __getattr__(self, name: str) -> Any:
        raise RuntimeError("the connection string names a host that does not exist")


class _SupersededNetworks:
    """A network warehouse that answers every write the way a real one does when
    another request moved the network on first.

    Two concurrent writes cannot be staged over HTTP - the route reads and writes in
    one request - so the refusal is produced here and the adapters' own suites are
    what prove they detect it.
    """

    def __init__(self, networks: NetworkWarehouse) -> None:
        self._networks = networks

    def __getattr__(self, name: str) -> Any:
        return getattr(self._networks, name)

    def update(
        self,
        key: NetworkKey,
        content: NetworkModel | SolveResult | SeriesChange | None,
        title: str,
        *,
        status: NetworkStatus | None = None,
        description: str = "",
        parent_version_id: VersionId = VersionId.LATEST,
        expected_version_id: VersionId | None = None,
        restored_from: VersionId | None = None,
    ) -> VersionInfo:
        raise VersionConflictError(key, VersionId("the-version-read"), VersionId("the-version-now"))


def _superseding_warehouse() -> Warehouse:
    real = get_warehouse()
    return Warehouse(
        networks=cast(NetworkWarehouse, _SupersededNetworks(real.networks)),
        projects=real.projects,
        workflows=real.workflows,
    )


def _unknown_project(client: TestClient) -> Response:
    return get(client, networks_url("ghost"))


def _unknown_network(client: TestClient) -> Response:
    create_project(client)
    return get(client, network_url(PROJECT, "ghost"))


def _unknown_run(client: TestClient) -> Response:
    return get(client, "/api/runs/does-not-exist")


def _unknown_run_log(client: TestClient) -> Response:
    return get(client, "/api/runs/does-not-exist/log")


def _unknown_workflow_run(client: TestClient) -> Response:
    return get(client, "/api/workflow-runs/does-not-exist")


def _unknown_workflow_run_steps(client: TestClient) -> Response:
    return get(client, "/api/workflow-runs/does-not-exist/steps")


def _unknown_workflow_run_graph(client: TestClient) -> Response:
    return get(client, "/api/workflow-runs/does-not-exist/graph")


def _unknown_workflow_run_nodes(client: TestClient) -> Response:
    return get(client, "/api/workflow-runs/does-not-exist/nodes")


def _graph_of_a_run_whose_code_is_gone(client: TestClient) -> Response:
    request = WorkflowRunRequest(
        project="Demo", workflow_name="gone", code_hash=_GONE_CODE_HASH, values={}
    )
    return get(client, f"/api/workflow-runs/{create_workflow_run(request)}/graph")


def _unregistered_framework(client: TestClient) -> Response:
    create_project(client)
    return create_network(client, framework="acme-fw")


def _undeclared_component_type(client: TestClient) -> Response:
    store_dispatch_network(client)
    return post(client, components_url("widgets"), {"component_type": "widgets", "name": "thing"})


def _mismatched_discriminator(client: TestClient) -> Response:
    store_dispatch_network(client)
    return post(client, components_url("buses"), {"component_type": "Generator", "name": "zone_2"})


def _add_generator(client: TestClient, **attributes: Any) -> Response:
    store_dispatch_network(client)
    body = {"component_type": "Generator", "name": "coal", **attributes}
    return post(client, components_url("generators"), body)


def _an_attribute_nothing_declares(client: TestClient) -> Response:
    return _add_generator(client, bus="zone_1", nonsense=1)


def _an_attribute_of_the_wrong_type(client: TestClient) -> Response:
    return _add_generator(client, bus="zone_1", p_nom="abc")


def _a_missing_required_attribute(client: TestClient) -> Response:
    return _add_generator(client)


def _a_curve_the_framework_cannot_build(client: TestClient) -> Response:
    # The body itself is well formed, so the refusal comes from saving the
    # network rather than from reading the component: a curve along a fraction
    # of p_nom has to reach 1, and one ending at 0.5 caps the generator at half
    # its capacity without saying so.
    return _add_generator(client, bus="zone_1", p_nom=100, marginal_cost={"0": 0.0, "0.5": 50.0})


def _a_component_write(client: TestClient) -> Response:
    # The project and the network are created, not updated, so only the component
    # write reaches the warehouse method the superseding scenario refuses.
    create_project(client)
    create_network(client)
    return post(client, components_url("buses"), {"component_type": "Bus", "name": "zone_1"})


def _a_write_with_a_stale_if_match(client: TestClient) -> Response:
    create_project(client)
    read = create_network(client).json()["version_id"]
    if_match = {"If-Match": f'"{read}"'}
    buses = components_url("buses")
    client.post(buses, json={"component_type": "Bus", "name": "zone_1"}, headers=if_match)
    response: Response = client.post(
        buses, json={"component_type": "Bus", "name": "zone_2"}, headers=if_match
    )
    return response


def _two_undeclared_port_attributes(client: TestClient) -> Response:
    """A multi-port component refuses through its own validator rather than through
    pydantic's extra check, so it is the other way a per-field failure is reported."""
    store_dispatch_network(client)
    return post(
        client,
        components_url("links"),
        {
            "component_type": "Link",
            "name": "electrolyser",
            "bus0": "zone_1",
            "bus1": "zone_1",
            "bus02": "zone_1",
            "nonsense": 1,
        },
    )


def _duplicate_component(client: TestClient) -> Response:
    store_dispatch_network(client)
    return post(client, components_url("buses"), {"component_type": "Bus", "name": "zone_1"})


def _duplicate_network(client: TestClient) -> Response:
    create_project(client)
    create_network(client)
    return create_network(client)


def _duplicate_project(client: TestClient) -> Response:
    create_project(client)
    return create_project(client)


def _patch_project(client: TestClient, project: str, body: dict[str, Any]) -> Response:
    return patch(client, f"/api/projects/{project}", body)


def _rename_to_a_taken_name(client: TestClient) -> Response:
    create_project(client)
    create_project(client, "zenith")
    return _patch_project(client, PROJECT, {"name": "zenith"})


def _rename_the_unassigned_project(client: TestClient) -> Response:
    return _patch_project(client, UNASSIGNED_PROJECT_TOKEN, {"name": "zenith"})


def _rename_an_absent_project(client: TestClient) -> Response:
    return _patch_project(client, "ghost", {"name": "zenith"})


def _rename_to_the_unassigned_token(client: TestClient) -> Response:
    create_project(client)
    return _patch_project(client, PROJECT, {"name": UNASSIGNED_PROJECT_TOKEN})


def _a_project_change_holding_only_a_null(client: TestClient) -> Response:
    create_project(client)
    return _patch_project(client, PROJECT, {"name": None})


def _results_before_the_end(client: TestClient) -> Response:
    store_dispatch_network(client)
    run_id = post(client, f"{network_url()}/runs").json()["id"]
    return get(client, f"/api/runs/{run_id}/results")


def _results_that_cannot_be_read(client: TestClient) -> Response:
    """Results are the version the run authored, so deleting the network is what a run
    whose results have gone missing looks like: the run says it succeeded, and there is
    nothing left to read."""
    store_dispatch_network(client)
    run_id = post(client, f"{network_url()}/runs").json()["id"]
    poll_until_terminal(client, run_id)
    get_warehouse().networks.delete(NetworkKey(project=PROJECT, name=NETWORK))
    return get(client, f"/api/runs/{run_id}/results")


def _results_of_a_run_that_writes_a_handover(client: TestClient) -> Response:
    """Recorded without a dispatch: no result of such a run is ever stored, so the read
    is refused whatever state the run is in."""
    run_id = (
        get_runner()
        .runs.submit(
            RunRequest(
                method="optimize",
                input=HandoverInput(
                    framework=FRAMEWORK, keys=build_handover_keys("workflow-run/run-7/load")
                ),
                target=HandoverTarget(keys=build_handover_keys("workflow-run/run-7/solve")),
            )
        )
        .run_id
    )
    return get(client, f"/api/runs/{run_id}/results")


def _an_objective_no_number_can_hold(client: TestClient) -> Response:
    """An unbounded solve reports an infinite objective, which the results body types
    as a number and the JSON encoder refuses. It reaches the reader as the sentinel the
    authored version carries."""
    store_dispatch_network(client)
    run_id = post(client, f"{network_url()}/runs").json()["id"]
    poll_until_terminal(client, run_id)
    get_runner().networks = _ReportingAnUnboundedObjective(get_warehouse().networks)
    return get(client, f"/api/runs/{run_id}/results")


class _ReportingAnUnboundedObjective:
    """The stored version as it is, with the objective a solver reports when nothing
    bounds it. Wrapping the read is what keeps the run's pointer valid — rewriting the
    version in place would give it a new id the run does not name."""

    def __init__(self, real: NetworkWarehouse) -> None:
        self._real = real

    def __getattr__(self, name: str) -> Any:
        return getattr(self._real, name)

    def get_version(
        self, key: NetworkKey, *, version_id: VersionId | None = None
    ) -> NetworkVersion:
        read = self._real.get_version(key, version_id=version_id)
        read.network.metadata = {**read.network.metadata, OBJECTIVE: "Infinity"}
        return read


def _a_version_saved_not_solved(client: TestClient) -> Response:
    """The version addressed here was saved by a person and never solved, so the route
    refuses it — reporting the status that stands in place of results, and nothing a
    caller over HTTP could not act on."""
    store_dispatch_network(client)
    version_id = get(client, network_url()).json()["version_id"]
    return get(client, f"{network_url()}/results?version={version_id}")


def _unparseable_body(client: TestClient) -> Response:
    return post(client, "/api/projects", {"description": "no name here"})


def _blank_project_name(client: TestClient) -> Response:
    return post(client, "/api/projects", {"name": " "})


def _padded_project_name(client: TestClient) -> Response:
    return post(client, "/api/projects", {"name": "acme "})


def _network_name_holding_a_slash(client: TestClient) -> Response:
    create_project(client)
    return create_network(client, network="north/south")


def _blank_framework(client: TestClient) -> Response:
    create_project(client)
    return create_network(client, framework=" ")


def _no_such_route(client: TestClient) -> Response:
    return get(client, "/nothing-serves-this")


def _wrong_method(client: TestClient) -> Response:
    return put(client, network_url(PROJECT, NETWORK), {})


def _read_one_component(client: TestClient) -> Response:
    store_dispatch_network(client)
    return get(client, components_url("generators/gas"))


def _merge_patch_one_component(client: TestClient) -> Response:
    store_dispatch_network(client)
    url = components_url("generators/gas")
    return patch_bytes(client, url, b'{"marginal_cost": 40.0}', "application/merge-patch+json")


def _read_every_component(client: TestClient) -> Response:
    store_dispatch_network(client)
    return get(client, f"{network_url()}/components")


def _delete_one_version(client: TestClient) -> Response:
    store_dispatch_network(client)
    first = get(client, f"{network_url()}/versions").json()["items"][0]["version_id"]
    return delete(client, f"{network_url()}/versions/{first}")


def _storage_refusing_its_lock_file(client: TestClient) -> Response:
    """Every record access opens a lock file, so a storage root the process cannot write
    refuses a read as readily as a write. A read-only mount gives EROFS, which Python
    leaves as a plain OSError rather than a PermissionError."""
    create_project(client)

    def refuse(self: FileLock, *args: object, **kwargs: object) -> None:
        raise OSError(errno.EROFS, "Read-only file system")

    with pytest.MonkeyPatch.context() as monkeypatch:
        monkeypatch.setattr(FileLock, "acquire", refuse)
        return get(client, networks_url(PROJECT))


def _unmapped(client: TestClient) -> Response:
    return get(client, networks_url())


def _a_body_naming_the_import_only_field(client: TestClient) -> Response:
    """`unmapped` is filled by an import, never by a client. Nesting values inside it
    would otherwise be a way past the refusal an undeclared attribute already gets."""
    store_dispatch_network(client)
    return post(
        client,
        components_url("buses"),
        {
            "component_type": "Bus",
            "name": "zone_9",
            "unmapped": {"country": "DE"},
        },
    )


_HOLDING_NUL = "2030\x00pathways"


def _create_project_described_with_nul(client: TestClient) -> Response:
    return post(client, "/api/projects", {"name": PROJECT, "description": _HOLDING_NUL})


def _describe_project_with_nul(client: TestClient) -> Response:
    create_project(client)
    return _patch_project(client, PROJECT, {"description": _HOLDING_NUL})


def _create_network_described_with_nul(client: TestClient) -> Response:
    create_project(client)
    body = {"name": NETWORK, "framework": "pypsa", "description": _HOLDING_NUL}
    return post(client, networks_url(), body)


def _describe_network_with_nul(client: TestClient) -> Response:
    create_project(client)
    create_network(client)
    return patch(client, network_url(), {"description": _HOLDING_NUL})


def _create_network_with_a_nul_timestep(client: TestClient) -> Response:
    create_project(client)
    return create_network(client, timesteps=["t0", _HOLDING_NUL])


def _replace_timesteps_with_a_nul_timestep(client: TestClient) -> Response:
    create_project(client)
    create_network(client)
    return put(client, f"{network_url()}/timesteps", {"timesteps": ["t0", _HOLDING_NUL]})


def _name_a_bus_with_nul(client: TestClient) -> Response:
    store_dispatch_network(client)
    return post(client, components_url("buses"), {"component_type": "Bus", "name": _HOLDING_NUL})


def _edit_components_with_text(client: TestClient, text: Mapping[str, str]) -> Response:
    store_dispatch_network(client)
    operation = {"op": "create", "type": "buses", "name": "zone_9", "body": {}}
    return post(client, f"{network_url()}/components:batch", {"operations": [operation], **text})


def _title_a_batch_with_nul(client: TestClient) -> Response:
    return _edit_components_with_text(client, {"title": _HOLDING_NUL})


def _describe_a_batch_with_nul(client: TestClient) -> Response:
    return _edit_components_with_text(client, {"description": _HOLDING_NUL})


def _restore_with_text(client: TestClient, text: Mapping[str, str]) -> Response:
    store_dispatch_network(client)
    first = get(client, f"{network_url()}/versions").json()["items"][0]["version_id"]
    return post(client, f"{network_url()}/versions/{first}:restore", text)


def _title_a_restore_with_nul(client: TestClient) -> Response:
    return _restore_with_text(client, {"title": _HOLDING_NUL})


def _describe_a_restore_with_nul(client: TestClient) -> Response:
    return _restore_with_text(client, {"description": _HOLDING_NUL})


def _copy_with_text(client: TestClient, text: Mapping[str, str]) -> Response:
    store_dispatch_network(client)
    return post(client, f"{network_url()}:copy", {"name": "scenario-a", **text})


def _title_a_copy_with_nul(client: TestClient) -> Response:
    return _copy_with_text(client, {"title": _HOLDING_NUL})


def _describe_a_copy_with_nul(client: TestClient) -> Response:
    return _copy_with_text(client, {"description": _HOLDING_NUL})


def _describe_a_series_write_with_nul(client: TestClient) -> Response:
    store_dispatch_network(client)
    url = f"{network_url()}/series?description=2030%00pathways"
    return patch_bytes(client, url, b"{}", JSON_MEDIA_TYPE)


def _import_with_text(client: TestClient, text: Mapping[str, str]) -> Response:
    create_project(client)
    response: Response = client.post(
        f"{networks_url()}:import",
        params={"name": "imported", "framework": "pypsa", **text},
        files={"file": ("network.nc", b"not a network")},
    )
    return response


def _title_an_import_with_nul(client: TestClient) -> Response:
    return _import_with_text(client, {"title": _HOLDING_NUL})


def _describe_an_import_with_nul(client: TestClient) -> Response:
    return _import_with_text(client, {"description": _HOLDING_NUL})


_REQUEST_BY_CASE: dict[str, Callable[[TestClient], Response]] = {
    "an unknown project": _unknown_project,
    "an unknown network": _unknown_network,
    "an unknown run": _unknown_run,
    "the log of an unknown run": _unknown_run_log,
    "an unknown workflow run": _unknown_workflow_run,
    "the steps of an unknown workflow run": _unknown_workflow_run_steps,
    "the graph of an unknown workflow run": _unknown_workflow_run_graph,
    "the nodes of an unknown workflow run": _unknown_workflow_run_nodes,
    "the graph of a run whose code is gone": _graph_of_a_run_whose_code_is_gone,
    "a framework this deployment lacks": _unregistered_framework,
    "a component type nothing declares": _undeclared_component_type,
    "a body naming a different type": _mismatched_discriminator,
    "an attribute nothing declares": _an_attribute_nothing_declares,
    "an attribute of the wrong type": _an_attribute_of_the_wrong_type,
    "a component missing a required attribute": _a_missing_required_attribute,
    "a curve the framework cannot build": _a_curve_the_framework_cannot_build,
    "two undeclared port attributes": _two_undeclared_port_attributes,
    "a body naming the import-only field": _a_body_naming_the_import_only_field,
    "a component already in the network": _duplicate_component,
    "a component write": _a_component_write,
    "a write with a stale If-Match": _a_write_with_a_stale_if_match,
    "a network name already in the project": _duplicate_network,
    "a project name already in the warehouse": _duplicate_project,
    "a rename to a name already taken": _rename_to_a_taken_name,
    "a rename of the unassigned project": _rename_the_unassigned_project,
    "a rename of a project that is absent": _rename_an_absent_project,
    "a rename to _unassigned": _rename_to_the_unassigned_token,
    "a project change holding only a null": _a_project_change_holding_only_a_null,
    "results asked for before the run ends": _results_before_the_end,
    "results that cannot be read": _results_that_cannot_be_read,
    "results of a run that writes a handover": _results_of_a_run_that_writes_a_handover,
    "an objective no number can hold": _an_objective_no_number_can_hold,
    "a body that does not parse": _unparseable_body,
    "a project name of only spaces": _blank_project_name,
    "a project name padded with a space": _padded_project_name,
    "a network name holding a slash": _network_name_holding_a_slash,
    "a framework name of only spaces": _blank_framework,
    "a path with no route": _no_such_route,
    "a method the path does not serve": _wrong_method,
    "a read of one component": _read_one_component,
    "a merge patch of one component": _merge_patch_one_component,
    "a read of every component": _read_every_component,
    "a delete of one version": _delete_one_version,
    "storage that refuses its lock file": _storage_refusing_its_lock_file,
    "a version that was saved, not solved": _a_version_saved_not_solved,
    "a project description holding NUL": _create_project_described_with_nul,
    "a project change holding NUL": _describe_project_with_nul,
    "a network description holding NUL": _create_network_described_with_nul,
    "a network description change holding NUL": _describe_network_with_nul,
    "a timestep label holding NUL": _create_network_with_a_nul_timestep,
    "a replaced timestep label holding NUL": _replace_timesteps_with_a_nul_timestep,
    "a component name holding NUL": _name_a_bus_with_nul,
    "a batch title holding NUL": _title_a_batch_with_nul,
    "a batch description holding NUL": _describe_a_batch_with_nul,
    "a restore title holding NUL": _title_a_restore_with_nul,
    "a restore description holding NUL": _describe_a_restore_with_nul,
    "a copy title holding NUL": _title_a_copy_with_nul,
    "a copy description holding NUL": _describe_a_copy_with_nul,
    "a series write description holding NUL": _describe_a_series_write_with_nul,
    "an import title holding NUL": _title_an_import_with_nul,
    "an import description holding NUL": _describe_an_import_with_nul,
    _UNMAPPED: _unmapped,
}


@given("an API to send failing requests to")
def _(problem_context: ProblemContext) -> None:
    problem_context.client = build_client(problem_context.stack)


@given(parsers.parse("an API whose warehouse is {backend}"))
def _(
    problem_context: ProblemContext,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    backend: str,
) -> None:
    storage = storage_by_backend[backend]
    problem_context.client = build_client_on(problem_context.stack, monkeypatch, storage)


@given("an API whose warehouse reports every write as superseded")
def _(problem_context: ProblemContext) -> None:
    problem_context.client = build_client(
        problem_context.stack, {get_warehouse_dependency: _superseding_warehouse}
    )


@given("an API whose warehouse raises an error nobody mapped")
def _(problem_context: ProblemContext) -> None:
    problem_context.client = build_client(
        problem_context.stack, {get_warehouse_dependency: _BrokenWarehouse}
    )


@given("an API served by uvicorn whose warehouse raises an error nobody mapped")
def _(problem_context: ProblemContext) -> None:
    app = build_app()
    app.dependency_overrides[get_warehouse_dependency] = _BrokenWarehouse
    # log_config=None, as tz_ps_app serves it, so uvicorn's records reach our handlers.
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_config=None))
    served = _ServedApi(server, threading.Thread(target=server.run, daemon=True))
    served.thread.start()
    problem_context.stack.callback(served.stop)
    deadline = time.monotonic() + _SERVER_TIMEOUT_SECONDS
    while not server.started:
        assert served.thread.is_alive() and time.monotonic() < deadline, "uvicorn did not start"
        time.sleep(0.01)
    problem_context.server = served


@when(parsers.parse("the request that provokes {case} is sent to uvicorn, which then stops"))
def _(problem_context: ProblemContext, case: str) -> None:
    served = problem_context.server
    assert served is not None, "no API is served by uvicorn"
    with httpx.Client(base_url=served.url) as client:
        problem_context.response = _REQUEST_BY_CASE[case](cast(TestClient, client))
    # uvicorn logs an escaped exception after it has answered, and stops once it has.
    served.stop()


@when(parsers.parse("the request that provokes {case} is sent"))
def _(problem_context: ProblemContext, case: str) -> None:
    problem_context.response = _REQUEST_BY_CASE[case](_client(problem_context))


@given(
    parsers.parse(
        "a running API against a warehouse holding a PyPSA network whose stored document "
        'holds component "{name}" of type "{component_type}"'
    )
)
def _(
    problem_context: ProblemContext,
    monkeypatch: pytest.MonkeyPatch,
    versioned_storage: dict[str, object],
    name: str,
    component_type: str,
) -> None:
    problem_context.client = build_client_on(problem_context.stack, monkeypatch, versioned_storage)
    network = Network(name=NETWORK, framework="pypsa")
    network.add_component("Bus", "a")
    network.components = [
        *network.components,
        ComponentModel.model_validate({"component_type": component_type, "name": name, "bus": "a"}),
    ]
    Project.create(PROJECT).save_network(network, title="with an undeclared part")


@when("the components of the network holding the undeclared part are read")
def _(problem_context: ProblemContext) -> None:
    problem_context.response = get(_client(problem_context), components_url("buses"))


@then(parsers.parse("the read of the stored network answers {status:d}"))
def _(problem_context: ProblemContext, status: int) -> None:
    assert problem_context.response is not None
    assert problem_context.response.status_code == status, _body(problem_context)


@when(parsers.parse('a network on framework "{framework}" is created'))
def _(problem_context: ProblemContext, framework: str) -> None:
    client = _client(problem_context)
    create_project(client)
    problem_context.response = create_network(client, framework=framework)


@then(parsers.parse("the failure is {status:d}"))
def _(problem_context: ProblemContext, status: int) -> None:
    assert problem_context.response is not None
    assert problem_context.response.status_code == status, _body(problem_context)


@then("the failure is served as application/problem+json")
def _(problem_context: ProblemContext) -> None:
    assert problem_context.response is not None
    assert problem_context.response.headers["content-type"].startswith("application/problem+json")


@then("the failure carries a type, title, status and detail")
def _(problem_context: ProblemContext) -> None:
    assert {"type", "title", "status", "detail"} <= set(_body(problem_context))


@then(parsers.parse('the failure type reads "{problem_type}"'))
def _(problem_context: ProblemContext, problem_type: str) -> None:
    assert _body(problem_context)["type"] == problem_type


@then(parsers.parse("the failure status in the body is {status:d}"))
def _(problem_context: ProblemContext, status: int) -> None:
    assert problem_context.response is not None
    assert _body(problem_context)["status"] == problem_context.response.status_code == status


@then("the failure instance is a urn:uuid")
def _(problem_context: ProblemContext) -> None:
    assert _body(problem_context)["instance"].startswith("urn:uuid:")


@then("the failure lists the field that failed")
def _(problem_context: ProblemContext) -> None:
    errors = _body(problem_context)["errors"]
    assert [error["location"] for error in errors] == ["body.name"]
    assert errors[0]["message"]


@then(parsers.parse('the failure lists "{location}" as the field that failed'))
def _(problem_context: ProblemContext, location: str) -> None:
    errors = _body(problem_context)["errors"]
    assert [error["location"] for error in errors] == [location]
    assert errors[0]["message"]


@then(parsers.parse("the failure lists {locations} as the fields that failed"))
def _(problem_context: ProblemContext, locations: str) -> None:
    expected = [location.strip().strip('"') for location in locations.split(",")]
    errors = _body(problem_context)["errors"]
    assert sorted(error["location"] for error in errors) == sorted(expected)
    assert all(error["message"] for error in errors)


@then(parsers.parse("the failure lists {locations} in that order"))
def _(problem_context: ProblemContext, locations: str) -> None:
    expected = [location.strip().strip('"') for location in locations.split(",")]
    errors = _body(problem_context)["errors"]
    assert [error["location"] for error in errors] == expected, errors
    assert all(error["message"] for error in errors)


@then(parsers.parse('the failure detail reads "{detail}"'))
def _(problem_context: ProblemContext, detail: str) -> None:
    assert _body(problem_context)["detail"] == detail, _body(problem_context)["detail"]


@then("the failure detail names no exception")
def _(problem_context: ProblemContext) -> None:
    assert "host that does not exist" not in _body(problem_context)["detail"]


@then(parsers.parse('the failure detail does not mention "{text}"'))
def _(problem_context: ProblemContext, text: str) -> None:
    assert text not in _body(problem_context)["detail"]


def _count_versions(client: TestClient) -> int:
    return len(get(client, f"{network_url(PROJECT, NETWORK)}/versions").json()["items"])


@given("a stored project holding no network")
def _(problem_context: ProblemContext) -> None:
    create_project(_client(problem_context))


@when("a network that is not stored is read")
def _(problem_context: ProblemContext) -> None:
    problem_context.response = get(_client(problem_context), network_url(PROJECT, "ghost"))


@given(parsers.parse('a stored network holding bus "{bus}"'))
def _(problem_context: ProblemContext, bus: str) -> None:
    client = _client(problem_context)
    create_project(client)
    create_network(client)
    post(client, components_url("buses"), {"component_type": "Bus", "name": bus})
    problem_context.versions_before = _count_versions(client)


@when(
    parsers.re(
        r'a generator "(?P<name>[^"]+)" on bus "(?P<bus>[^"]+)" '
        r"with (?P<attribute>\w+) of (?P<value>\{.+\}) is posted"
    )
)
def _(problem_context: ProblemContext, name: str, bus: str, attribute: str, value: str) -> None:
    problem_context.response = post(
        _client(problem_context),
        components_url("generators"),
        {"component_type": "Generator", "name": name, "bus": bus, attribute: json.loads(value)},
    )


@when(
    parsers.re(
        r'a generator "(?P<name>[^"]+)" on bus "(?P<bus>[^"]+)" '
        r"with the attributes (?P<attributes>\{.+\}) is posted"
    )
)
def _(problem_context: ProblemContext, name: str, bus: str, attributes: str) -> None:
    problem_context.response = post(
        _client(problem_context),
        components_url("generators"),
        {"component_type": "Generator", "name": name, "bus": bus, **json.loads(attributes)},
    )


@when(
    parsers.re(
        r'a generator "(?P<name>[^"]+)" on bus "(?P<bus>[^"]+)" '
        r"with the raw attributes (?P<attributes>\{.+\}) is posted"
    )
)
def _(problem_context: ProblemContext, name: str, bus: str, attributes: str) -> None:
    body = f'{{"component_type": "Generator", "name": "{name}", "bus": "{bus}", {attributes[1:]}'
    problem_context.response = _client(problem_context).post(
        components_url("generators"),
        content=body.encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )


@when(parsers.re(r"the generator body (?P<body>\{.+\}) is posted"))
def _(problem_context: ProblemContext, body: str) -> None:
    problem_context.response = _client(problem_context).post(
        components_url("generators"),
        content=body.encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )


@then("the network still has its earlier number of versions")
def _(problem_context: ProblemContext) -> None:
    assert _count_versions(_client(problem_context)) == problem_context.versions_before


@when(parsers.parse('a generator "{name}" on bus "{bus}" is created'))
def _(problem_context: ProblemContext, name: str, bus: str) -> None:
    problem_context.response = post(
        _client(problem_context),
        components_url("generators"),
        {"component_type": "Generator", "name": name, "bus": bus},
    )


@when(parsers.parse('a link "{name}" on buses "{bus0}" and "{bus1}" is created'))
def _(problem_context: ProblemContext, name: str, bus0: str, bus1: str) -> None:
    problem_context.response = post(
        _client(problem_context),
        components_url("links"),
        {"component_type": "Link", "name": name, "bus0": bus0, "bus1": bus1},
    )


@when(
    parsers.re(
        r'a generator "(?P<name>[^"]+)" on bus "(?P<bus>[^"]+)" with a p_nom of (?P<p_nom>\d+) '
        r"and a marginal_cost curve of (?P<curve>\{.+\}) is created$"
    )
)
def _(problem_context: ProblemContext, name: str, bus: str, p_nom: str, curve: str) -> None:
    problem_context.response = post(
        _client(problem_context),
        components_url("generators"),
        {
            "component_type": "Generator",
            "name": name,
            "bus": bus,
            "p_nom": int(p_nom),
            "marginal_cost": json.loads(curve),
        },
    )


@given("the server log is captured at INFO")
def _(caplog: pytest.LogCaptureFixture, request: pytest.FixtureRequest) -> None:
    # configure_logging stops its packages' records reaching the root logger, where
    # caplog listens, so the handler goes on the logger that writes the line.
    logger = logging.getLogger("tz_ps_http.app")
    level = logger.level
    logger.addHandler(caplog.handler)
    logger.setLevel(logging.INFO)

    def restore() -> None:
        logger.removeHandler(caplog.handler)
        logger.setLevel(level)

    request.addfinalizer(restore)


@given("the server log is captured at DEBUG")
def _(caplog: pytest.LogCaptureFixture, request: pytest.FixtureRequest) -> None:
    # See the INFO step above: the packages' loggers do not propagate to caplog's.
    loggers = [logging.getLogger(name) for name in ("tz_ps_http", "tz_ps_datawarehouse")]
    levels = [logger.level for logger in loggers]
    for logger in loggers:
        logger.addHandler(caplog.handler)
        logger.setLevel(logging.DEBUG)

    def restore() -> None:
        for logger, level in zip(loggers, levels, strict=True):
            logger.removeHandler(caplog.handler)
            logger.setLevel(level)

    request.addfinalizer(restore)


@then(parsers.parse('the server log holds one record above DEBUG, an INFO from "{name}"'))
def _(caplog: pytest.LogCaptureFixture, name: str) -> None:
    above = [
        record
        for record in caplog.records
        if record.levelno > logging.DEBUG and record.name.startswith("tz_ps_")
    ]
    assert [(record.name, record.levelno) for record in above] == [(name, logging.INFO)]


@then(parsers.parse('the server log holds a DEBUG record from "{name}"'))
def _(caplog: pytest.LogCaptureFixture, name: str) -> None:
    assert any(
        record.levelno == logging.DEBUG and record.name.startswith(name)
        for record in caplog.records
    )


@then(parsers.parse('the server log names "{text}"'))
def _(caplog: pytest.LogCaptureFixture, text: str) -> None:
    assert any(text in record.getMessage() for record in caplog.records)


@given("the server log is written to a file at DEBUG")
def _(
    problem_context: ProblemContext,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    default_storage: dict[str, object],
) -> None:
    log_file = tmp_path / "server.log"
    logging_section = {"file": {"path": str(log_file), "level": "DEBUG"}}
    monkeypatch.setenv(
        ENV_VAR, json.dumps(build_config(default_storage, {"logging": logging_section}))
    )
    clear_dependencies()
    problem_context.log_file = log_file


_SERVER_LOG_LINE = re.compile(
    rf"{_TIMESTAMP} (?P<level>[A-Z]+) (?P<name>\S+)(?: \[(?P<context>[^\]]*)\])? (?P<message>.*)"
)


def _list_server_log_lines(context: ProblemContext) -> list[str]:
    assert context.log_file is not None, "the server log is not written to a file"
    return context.log_file.read_text(encoding="utf-8").splitlines()


@then(
    parsers.parse(
        'the server log file holds {article} {level} from "{name}" naming the failure\'s request'
    )
)
def _(problem_context: ProblemContext, article: str, level: str, name: str) -> None:
    request_id = _body(problem_context)["instance"].removeprefix("urn:uuid:")
    contexts = [
        match["context"]
        for match in map(_SERVER_LOG_LINE.fullmatch, _list_server_log_lines(problem_context))
        if match is not None and match["level"] == level and match["name"].startswith(name)
    ]
    assert any(f"request={request_id}" in (context or "").split() for context in contexts)


@then(
    parsers.parse(
        'the only ERROR in the server log file is from "{name}" and names the failure\'s request'
    )
)
def _(problem_context: ProblemContext, name: str) -> None:
    request_id = _body(problem_context)["instance"].removeprefix("urn:uuid:")
    errors = [
        (match["name"], (match["context"] or "").split())
        for match in map(_SERVER_LOG_LINE.fullmatch, _list_server_log_lines(problem_context))
        if match is not None and match["level"] == "ERROR"
    ]
    assert errors == [(name, [f"request={request_id}"])]


@then(parsers.parse('the server log file holds {article} {level} from "{name}"'))
def _(problem_context: ProblemContext, article: str, level: str, name: str) -> None:
    assert any(
        match is not None and match["level"] == level and match["name"] == name
        for match in map(_SERVER_LOG_LINE.fullmatch, _list_server_log_lines(problem_context))
    )


@then(parsers.parse('no server log line holds "{text}"'))
def _(problem_context: ProblemContext, text: str) -> None:
    assert [line for line in _list_server_log_lines(problem_context) if text in line] == []


@then(parsers.parse('the failure message for "{location}" names "{text}"'))
def _(problem_context: ProblemContext, location: str, text: str) -> None:
    (error,) = [e for e in _body(problem_context)["errors"] if e["location"] == location]
    assert text in error["message"]


@then(parsers.re(r"the failure detail gives (?P<count>\d+) problems?$"))
def _(problem_context: ProblemContext, count: str) -> None:
    noun = "problem" if count == "1" else "problems"
    assert _body(problem_context)["detail"] == f"the network holds {count} {noun}"
