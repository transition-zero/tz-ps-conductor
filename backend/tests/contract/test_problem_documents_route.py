from __future__ import annotations

import errno
import json
import logging
import re
import threading
import time
from collections.abc import Callable, Iterator, Mapping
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
from tz_ps_datawarehouse import (
    NetworkWarehouse,
    RunRequest,
    SeriesChange,
    SolveResult,
    StorageConfig,
    VersionConflictError,
    Warehouse,
)
from tz_ps_http.app import build_app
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
from tz_ps_ports import NetworkHandover, ObjectStore, SolveRequest
from tz_ps_runner import SolverRegistry
from tz_ps_solver_pypsa import PyPSASolver

from tests.support.api_client import (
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
    set_warehouse,
    store_dispatch_network,
)
from tests.support.waits import TIMEOUT_SECONDS
from tests.support.workflow_run_records import create_workflow_run
from tz_ps_conductor import dependencies, get_runner, get_warehouse
from tz_ps_conductor.dependencies import ENV_VAR, clear_dependencies
from tz_ps_conductor.network import Network
from tz_ps_conductor.project import Project

_UNMAPPED = "an unmapped failure"
_TIMESTAMP = r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3}"
_SERVER_TIMEOUT_SECONDS = 60.0
# No object holds code under this hash, the SHA-256 of no text.
_GONE_CODE_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"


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


def _build_superseding_warehouse() -> Warehouse:
    real = get_warehouse()
    return Warehouse(
        networks=cast(NetworkWarehouse, _SupersededNetworks(real.networks)),
        projects=real.projects,
    )


def _run_unknown_project(client: TestClient) -> Response:
    return get(client, networks_url("ghost"))


def _run_unknown_network(client: TestClient) -> Response:
    create_project(client)
    return get(client, network_url(PROJECT, "ghost"))


def _run_unknown_run(client: TestClient) -> Response:
    return get(client, "/api/runs/does-not-exist")


def _run_unknown_run_log(client: TestClient) -> Response:
    return get(client, "/api/runs/does-not-exist/log")


def _run_unknown_workflow_run(client: TestClient) -> Response:
    return get(client, "/api/workflow-runs/does-not-exist")


def _run_unknown_workflow_run_steps(client: TestClient) -> Response:
    return get(client, "/api/workflow-runs/does-not-exist/steps")


def _run_unknown_workflow_run_graph(client: TestClient) -> Response:
    return get(client, "/api/workflow-runs/does-not-exist/graph")


def _run_unknown_workflow_run_nodes(client: TestClient) -> Response:
    return get(client, "/api/workflow-runs/does-not-exist/nodes")


def _run_graph_of_a_run_whose_code_is_gone(client: TestClient) -> Response:
    request = WorkflowRunRequest(
        project="Demo", workflow_name="gone", code_hash=_GONE_CODE_HASH, values={}
    )
    return get(client, f"/api/workflow-runs/{create_workflow_run(request)}/graph")


def _run_unregistered_framework(client: TestClient) -> Response:
    create_project(client)
    return create_network(client, framework="acme-fw")


def _run_undeclared_component_type(client: TestClient) -> Response:
    store_dispatch_network(client)
    return post(client, components_url("widgets"), {"component_type": "widgets", "name": "thing"})


def _run_mismatched_discriminator(client: TestClient) -> Response:
    store_dispatch_network(client)
    return post(client, components_url("buses"), {"component_type": "Generator", "name": "zone_2"})


def _add_generator(client: TestClient, **attributes: Any) -> Response:
    store_dispatch_network(client)
    body = {"component_type": "Generator", "name": "coal", **attributes}
    return post(client, components_url("generators"), body)


def _run_an_attribute_nothing_declares(client: TestClient) -> Response:
    return _add_generator(client, bus="zone_1", nonsense=1)


def _run_an_attribute_of_the_wrong_type(client: TestClient) -> Response:
    return _add_generator(client, bus="zone_1", p_nom="abc")


def _run_a_missing_required_attribute(client: TestClient) -> Response:
    return _add_generator(client)


def _run_a_curve_the_framework_cannot_build(client: TestClient) -> Response:
    # The body itself is well formed, so the refusal comes from saving the
    # network rather than from reading the component: a curve along a fraction
    # of p_nom has to reach 1, and one ending at 0.5 caps the generator at half
    # its capacity without saying so.
    return _add_generator(client, bus="zone_1", p_nom=100, marginal_cost={"0": 0.0, "0.5": 50.0})


def _run_a_component_write(client: TestClient) -> Response:
    # The project and the network are created, not updated, so only the component
    # write reaches the warehouse method the superseding scenario refuses.
    create_project(client)
    create_network(client)
    return post(client, components_url("buses"), {"component_type": "Bus", "name": "zone_1"})


def _run_a_write_with_a_stale_if_match(client: TestClient) -> Response:
    create_project(client)
    read = create_network(client).json()["version_id"]
    if_match = {"If-Match": f'"{read}"'}
    buses = components_url("buses")
    first = client.post(buses, json={"component_type": "Bus", "name": "zone_1"}, headers=if_match)
    assert first.status_code == 201, first.text
    response: Response = client.post(
        buses, json={"component_type": "Bus", "name": "zone_2"}, headers=if_match
    )
    return response


def _run_two_undeclared_port_attributes(client: TestClient) -> Response:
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


def _run_duplicate_component(client: TestClient) -> Response:
    store_dispatch_network(client)
    return post(client, components_url("buses"), {"component_type": "Bus", "name": "zone_1"})


def _run_duplicate_network(client: TestClient) -> Response:
    create_project(client)
    create_network(client)
    return create_network(client)


def _run_duplicate_project(client: TestClient) -> Response:
    create_project(client)
    return create_project(client)


def _update_project(client: TestClient, project: str, body: dict[str, Any]) -> Response:
    return patch(client, f"/api/projects/{project}", body)


def _run_rename_to_a_taken_name(client: TestClient) -> Response:
    create_project(client)
    create_project(client, "zenith")
    return _update_project(client, PROJECT, {"name": "zenith"})


def _run_rename_an_absent_project(client: TestClient) -> Response:
    return _update_project(client, "ghost", {"name": "zenith"})


def _run_rename_to_the_unassigned_token(client: TestClient) -> Response:
    create_project(client)
    return _update_project(client, PROJECT, {"name": UNASSIGNED_PROJECT_TOKEN})


def _run_a_project_change_holding_only_a_null(client: TestClient) -> Response:
    create_project(client)
    return _update_project(client, PROJECT, {"name": None})


def _run_results_before_the_end(client: TestClient) -> Response:
    store_dispatch_network(client)
    run_id = post(client, f"{network_url()}/runs").json()["id"]
    return get(client, f"/api/runs/{run_id}/results")


def _run_results_that_cannot_be_read(client: TestClient) -> Response:
    """Results are the version the run authored, so deleting the network is what a run
    whose results have gone missing looks like: the run says it succeeded, and there is
    nothing left to read."""
    store_dispatch_network(client)
    run_id = post(client, f"{network_url()}/runs").json()["id"]
    poll_until_terminal(client, run_id)
    get_warehouse().networks.delete(NetworkKey(project=PROJECT, name=NETWORK))
    return get(client, f"/api/runs/{run_id}/results")


def _run_results_of_a_run_that_writes_a_handover(client: TestClient) -> Response:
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


def _run_an_objective_no_number_can_hold(client: TestClient) -> Response:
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


def _run_a_version_saved_not_solved(client: TestClient) -> Response:
    """The version addressed here was saved by a person and never solved, so the route
    refuses it — reporting the status that stands in place of results, and nothing a
    caller over HTTP could not act on."""
    store_dispatch_network(client)
    version_id = get(client, network_url()).json()["version_id"]
    return get(client, f"{network_url()}/results?version={version_id}")


def _run_unparseable_body(client: TestClient) -> Response:
    return post(client, "/api/projects", {"description": "no name here"})


def _run_blank_project_name(client: TestClient) -> Response:
    return post(client, "/api/projects", {"name": " "})


def _run_padded_project_name(client: TestClient) -> Response:
    return post(client, "/api/projects", {"name": "acme "})


def _run_network_name_holding_a_slash(client: TestClient) -> Response:
    create_project(client)
    return create_network(client, network="north/south")


def _run_blank_framework(client: TestClient) -> Response:
    create_project(client)
    return create_network(client, framework=" ")


def _run_no_such_route(client: TestClient) -> Response:
    return get(client, "/nothing-serves-this")


def _run_wrong_method(client: TestClient) -> Response:
    return put(client, network_url(PROJECT, NETWORK), {})


def _run_read_one_component(client: TestClient) -> Response:
    store_dispatch_network(client)
    return get(client, components_url("generators/gas"))


def _run_merge_patch_one_component(client: TestClient) -> Response:
    store_dispatch_network(client)
    url = components_url("generators/gas")
    return patch_bytes(client, url, b'{"marginal_cost": 40.0}', "application/merge-patch+json")


def _run_read_every_component(client: TestClient) -> Response:
    store_dispatch_network(client)
    return get(client, f"{network_url()}/components")


def _run_delete_one_version(client: TestClient) -> Response:
    store_dispatch_network(client)
    first = get(client, f"{network_url()}/versions").json()["items"][0]["version_id"]
    return delete(client, f"{network_url()}/versions/{first}")


def _run_storage_refusing_its_lock_file(client: TestClient) -> Response:
    """Every record access opens a lock file, so a storage root the process cannot write
    refuses a read as readily as a write. A read-only mount gives EROFS, which Python
    leaves as a plain OSError rather than a PermissionError."""
    create_project(client)

    def refuse(self: FileLock, *args: object, **kwargs: object) -> None:
        raise OSError(errno.EROFS, "Read-only file system")

    with pytest.MonkeyPatch.context() as monkeypatch:
        monkeypatch.setattr(FileLock, "acquire", refuse)
        return get(client, networks_url(PROJECT))


def _run_unmapped(client: TestClient) -> Response:
    return get(client, networks_url())


def _run_a_body_naming_the_import_only_field(client: TestClient) -> Response:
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


def _run_create_project_described_with_nul(client: TestClient) -> Response:
    return post(client, "/api/projects", {"name": PROJECT, "description": _HOLDING_NUL})


def _run_describe_project_with_nul(client: TestClient) -> Response:
    create_project(client)
    return _update_project(client, PROJECT, {"description": _HOLDING_NUL})


def _run_create_network_described_with_nul(client: TestClient) -> Response:
    create_project(client)
    body = {"name": NETWORK, "framework": "pypsa", "description": _HOLDING_NUL}
    return post(client, networks_url(), body)


def _run_describe_network_with_nul(client: TestClient) -> Response:
    create_project(client)
    create_network(client)
    return patch(client, network_url(), {"description": _HOLDING_NUL})


def _run_create_network_with_a_nul_timestep(client: TestClient) -> Response:
    create_project(client)
    return create_network(client, timesteps=["t0", _HOLDING_NUL])


def _run_replace_timesteps_with_a_nul_timestep(client: TestClient) -> Response:
    create_project(client)
    create_network(client)
    return put(client, f"{network_url()}/timesteps", {"timesteps": ["t0", _HOLDING_NUL]})


def _run_name_a_bus_with_nul(client: TestClient) -> Response:
    store_dispatch_network(client)
    return post(client, components_url("buses"), {"component_type": "Bus", "name": _HOLDING_NUL})


def _update_components_with_text(client: TestClient, text: Mapping[str, str]) -> Response:
    store_dispatch_network(client)
    operation = {"op": "create", "type": "buses", "name": "zone_9", "body": {}}
    return post(client, f"{network_url()}/components:batch", {"operations": [operation], **text})


def _run_title_a_batch_with_nul(client: TestClient) -> Response:
    return _update_components_with_text(client, {"title": _HOLDING_NUL})


def _run_describe_a_batch_with_nul(client: TestClient) -> Response:
    return _update_components_with_text(client, {"description": _HOLDING_NUL})


def _run_restore_with_text(client: TestClient, text: Mapping[str, str]) -> Response:
    store_dispatch_network(client)
    first = get(client, f"{network_url()}/versions").json()["items"][0]["version_id"]
    return post(client, f"{network_url()}/versions/{first}:restore", text)


def _run_title_a_restore_with_nul(client: TestClient) -> Response:
    return _run_restore_with_text(client, {"title": _HOLDING_NUL})


def _run_describe_a_restore_with_nul(client: TestClient) -> Response:
    return _run_restore_with_text(client, {"description": _HOLDING_NUL})


def _copy_with_text(client: TestClient, text: Mapping[str, str]) -> Response:
    store_dispatch_network(client)
    return post(client, f"{network_url()}:copy", {"name": "scenario-a", **text})


def _run_title_a_copy_with_nul(client: TestClient) -> Response:
    return _copy_with_text(client, {"title": _HOLDING_NUL})


def _run_describe_a_copy_with_nul(client: TestClient) -> Response:
    return _copy_with_text(client, {"description": _HOLDING_NUL})


def _run_describe_a_series_write_with_nul(client: TestClient) -> Response:
    store_dispatch_network(client)
    url = f"{network_url()}/series?description=2030%00pathways"
    return patch_bytes(client, url, b"{}", JSON_MEDIA_TYPE)


def _import_with_text(client: TestClient, text: Mapping[str, str]) -> Response:
    create_project(client)
    response: Response = client.post(
        f"{networks_url()}:import",
        params={"name": "imported", "format": "pypsa-netcdf", **text},
        files={"file": ("network.nc", b"not a network")},
    )
    return response


def _run_title_an_import_with_nul(client: TestClient) -> Response:
    return _import_with_text(client, {"title": _HOLDING_NUL})


def _run_describe_an_import_with_nul(client: TestClient) -> Response:
    return _import_with_text(client, {"description": _HOLDING_NUL})


_REQUEST_BY_CASE: dict[str, Callable[[TestClient], Response]] = {
    "an unknown project": _run_unknown_project,
    "an unknown network": _run_unknown_network,
    "an unknown run": _run_unknown_run,
    "the log of an unknown run": _run_unknown_run_log,
    "an unknown workflow run": _run_unknown_workflow_run,
    "the steps of an unknown workflow run": _run_unknown_workflow_run_steps,
    "the graph of an unknown workflow run": _run_unknown_workflow_run_graph,
    "the nodes of an unknown workflow run": _run_unknown_workflow_run_nodes,
    "the graph of a run whose code is gone": _run_graph_of_a_run_whose_code_is_gone,
    "a framework this deployment lacks": _run_unregistered_framework,
    "a component type nothing declares": _run_undeclared_component_type,
    "a body naming a different type": _run_mismatched_discriminator,
    "an attribute nothing declares": _run_an_attribute_nothing_declares,
    "an attribute of the wrong type": _run_an_attribute_of_the_wrong_type,
    "a component missing a required attribute": _run_a_missing_required_attribute,
    "a curve the framework cannot build": _run_a_curve_the_framework_cannot_build,
    "two undeclared port attributes": _run_two_undeclared_port_attributes,
    "a body naming the import-only field": _run_a_body_naming_the_import_only_field,
    "a component already in the network": _run_duplicate_component,
    "a component write": _run_a_component_write,
    "a write with a stale If-Match": _run_a_write_with_a_stale_if_match,
    "a network name already in the project": _run_duplicate_network,
    "a project name already in the warehouse": _run_duplicate_project,
    "a rename to a name already taken": _run_rename_to_a_taken_name,
    "a rename of a project that is absent": _run_rename_an_absent_project,
    "a rename to _unassigned": _run_rename_to_the_unassigned_token,
    "a project change holding only a null": _run_a_project_change_holding_only_a_null,
    "results asked for before the run ends": _run_results_before_the_end,
    "results that cannot be read": _run_results_that_cannot_be_read,
    "results of a run that writes a handover": _run_results_of_a_run_that_writes_a_handover,
    "an objective no number can hold": _run_an_objective_no_number_can_hold,
    "a body that does not parse": _run_unparseable_body,
    "a project name of only spaces": _run_blank_project_name,
    "a project name padded with a space": _run_padded_project_name,
    "a network name holding a slash": _run_network_name_holding_a_slash,
    "a framework name of only spaces": _run_blank_framework,
    "a path with no route": _run_no_such_route,
    "a method the path does not serve": _run_wrong_method,
    "a read of one component": _run_read_one_component,
    "a merge patch of one component": _run_merge_patch_one_component,
    "a read of every component": _run_read_every_component,
    "a delete of one version": _run_delete_one_version,
    "storage that refuses its lock file": _run_storage_refusing_its_lock_file,
    "a version that was saved, not solved": _run_a_version_saved_not_solved,
    "a project description holding NUL": _run_create_project_described_with_nul,
    "a project change holding NUL": _run_describe_project_with_nul,
    "a network description holding NUL": _run_create_network_described_with_nul,
    "a network description change holding NUL": _run_describe_network_with_nul,
    "a timestep label holding NUL": _run_create_network_with_a_nul_timestep,
    "a replaced timestep label holding NUL": _run_replace_timesteps_with_a_nul_timestep,
    "a component name holding NUL": _run_name_a_bus_with_nul,
    "a batch title holding NUL": _run_title_a_batch_with_nul,
    "a batch description holding NUL": _run_describe_a_batch_with_nul,
    "a restore title holding NUL": _run_title_a_restore_with_nul,
    "a restore description holding NUL": _run_describe_a_restore_with_nul,
    "a copy title holding NUL": _run_title_a_copy_with_nul,
    "a copy description holding NUL": _run_describe_a_copy_with_nul,
    "a series write description holding NUL": _run_describe_a_series_write_with_nul,
    "an import title holding NUL": _run_title_an_import_with_nul,
    "an import description holding NUL": _run_describe_an_import_with_nul,
    _UNMAPPED: _run_unmapped,
}


_PROBLEM_JSON = "application/problem+json"
_SERVER_LOG_LINE = re.compile(
    rf"{_TIMESTAMP} (?P<level>[A-Z]+) (?P<name>\S+)(?: \[(?P<context>[^\]]*)\])? (?P<message>.*)"
)


@pytest.fixture
def stack() -> Iterator[ExitStack]:
    with ExitStack() as held:
        yield held


@pytest.fixture
def client(stack: ExitStack) -> TestClient:
    return build_client(stack)


@pytest.fixture
def client_with_a_held_solve(stack: ExitStack, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    released = threading.Event()

    class _HeldSolver(PyPSASolver):
        def solve(self, request: SolveRequest) -> NetworkHandover:
            released.wait(TIMEOUT_SECONDS)
            return super().solve(request)

    def build(storage: StorageConfig, object_store: ObjectStore) -> SolverRegistry:
        solver_dependencies = dependencies.build_solver_dependencies(storage, object_store)
        solvers = SolverRegistry(solver_dependencies)
        solvers.add_solver(_HeldSolver(solver_dependencies))
        return solvers

    monkeypatch.setattr(dependencies, "build_solvers", build)
    client = build_client(stack)
    # After the client, so the solve ends before the app stops.
    stack.callback(released.set)
    return client


@pytest.fixture
def client_with_bus(client: TestClient) -> TestClient:
    """A stored network holding bus "zone_1"."""
    create_project(client)
    create_network(client)
    post(client, components_url("buses"), {"component_type": "Bus", "name": "zone_1"})
    return client


@pytest.fixture
def log_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, default_storage: dict[str, object]
) -> Path:
    path = tmp_path / "server.log"
    logging_section = {"file": {"path": str(path), "level": "DEBUG"}}
    monkeypatch.setenv(
        ENV_VAR, json.dumps(build_config(default_storage, {"logging": logging_section}))
    )
    clear_dependencies()
    return path


def _capture(
    caplog: pytest.LogCaptureFixture, names: tuple[str, ...], level: int
) -> Iterator[None]:
    # configure_logging stops its packages' records reaching the root logger, where
    # caplog listens, so the handler goes on the logger that writes the line.
    loggers = [logging.getLogger(name) for name in names]
    levels = [logger.level for logger in loggers]
    for logger in loggers:
        logger.addHandler(caplog.handler)
        logger.setLevel(level)
    yield
    for logger, earlier in zip(loggers, levels, strict=True):
        logger.removeHandler(caplog.handler)
        logger.setLevel(earlier)


@pytest.fixture
def info_log(caplog: pytest.LogCaptureFixture) -> Iterator[pytest.LogCaptureFixture]:
    for _ in _capture(caplog, ("tz_ps_http.app",), logging.INFO):
        yield caplog


@pytest.fixture
def debug_log(caplog: pytest.LogCaptureFixture) -> Iterator[pytest.LogCaptureFixture]:
    for _ in _capture(caplog, ("tz_ps_http", "tz_ps_datawarehouse"), logging.DEBUG):
        yield caplog


def _read_problem(response: Response, status: int, slug: str) -> Any:
    assert response.status_code == status, response.text
    body = response.json()
    assert body["type"] == f"/problems/{slug}", body
    return body


def _confirm_problem_document(response: Response, status: int, slug: str) -> None:
    body = _read_problem(response, status, slug)
    assert response.headers["content-type"].startswith(_PROBLEM_JSON), response.headers
    assert {"type", "title", "status", "detail"} <= set(body), body
    assert body["status"] == status, body
    assert body["instance"].startswith("urn:uuid:"), body


def _list_locations(response: Response) -> list[str]:
    errors = response.json()["errors"]
    assert all(error["message"] for error in errors), errors
    return [error["location"] for error in errors]


def _count_versions(client: TestClient) -> int:
    return len(get(client, f"{network_url(PROJECT, NETWORK)}/versions").json()["items"])


def _post_generator(client: TestClient, **attributes: Any) -> Response:
    body = {"component_type": "Generator", "name": "gas", "bus": "zone_1", **attributes}
    return post(client, components_url("generators"), body)


def _post_raw_generator(client: TestClient, body: str) -> Response:
    response: Response = client.post(
        components_url("generators"),
        content=body.encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    return response


def _list_server_log_lines(path: Path) -> list[re.Match[str]]:
    lines = path.read_text(encoding="utf-8").splitlines()
    return [match for match in map(_SERVER_LOG_LINE.fullmatch, lines) if match is not None]


def _read_request_id(response: Response) -> str:
    request_id: str = response.json()["instance"].removeprefix("urn:uuid:")
    return request_id


def _is_logged_with_request(path: Path, level: str, name: str, request_id: str) -> bool:
    return any(
        f"request={request_id}" in (match["context"] or "").split()
        for match in _list_server_log_lines(path)
        if match["level"] == level and match["name"].startswith(name)
    )


@pytest.mark.parametrize(
    ("case", "status", "slug"),
    [
        (_run_unknown_project, 404, "project-not-found"),
        (_run_unknown_network, 404, "network-not-found"),
        (_run_unknown_run, 404, "run-not-found"),
        (_run_unknown_run_log, 404, "run-not-found"),
        (_run_unknown_workflow_run, 404, "workflow-run-not-found"),
        (_run_unknown_workflow_run_steps, 404, "workflow-run-not-found"),
        (_run_unknown_workflow_run_graph, 404, "workflow-run-not-found"),
        (_run_unknown_workflow_run_nodes, 404, "workflow-run-not-found"),
        (_run_graph_of_a_run_whose_code_is_gone, 409, "workflow-run-unreadable"),
        (_run_unregistered_framework, 422, "unknown-framework"),
        (_run_undeclared_component_type, 404, "component-type-not-found"),
        (_run_mismatched_discriminator, 422, "component-type-mismatch"),
        (_run_an_attribute_nothing_declares, 422, "invalid-component-attributes"),
        (_run_an_attribute_of_the_wrong_type, 422, "invalid-component-attributes"),
        (_run_a_missing_required_attribute, 422, "invalid-component-attributes"),
        (_run_a_curve_the_framework_cannot_build, 422, "invalid-network-values"),
        (_run_duplicate_component, 409, "component-exists"),
        (_run_a_write_with_a_stale_if_match, 412, "precondition-failed"),
        (_run_duplicate_network, 409, "network-exists"),
        (_run_duplicate_project, 409, "project-exists"),
        (_run_results_that_cannot_be_read, 409, "results-expired"),
        (_run_results_of_a_run_that_writes_a_handover, 409, "result-not-stored"),
        (_run_an_objective_no_number_can_hold, 409, "objective-unreportable"),
        (_run_unparseable_body, 422, "validation-failed"),
        (_run_blank_project_name, 422, "validation-failed"),
        (_run_padded_project_name, 422, "validation-failed"),
        (_run_network_name_holding_a_slash, 422, "validation-failed"),
        (_run_blank_framework, 422, "validation-failed"),
        (_run_no_such_route, 404, "not-found"),
        (_run_wrong_method, 405, "method-not-allowed"),
        (_run_read_one_component, 405, "method-not-allowed"),
        (_run_merge_patch_one_component, 405, "method-not-allowed"),
        (_run_read_every_component, 404, "not-found"),
        (_run_delete_one_version, 405, "method-not-allowed"),
        (_run_a_version_saved_not_solved, 409, "network-not-solved"),
    ],
    ids=lambda value: value.__name__.removeprefix("_run_") if callable(value) else None,
)
def test_each_failure_is_a_problem_document(
    client: TestClient, case: Callable[[TestClient], Response], status: int, slug: str
) -> None:
    # Act
    response = case(client)

    # Assert
    _confirm_problem_document(response, status, slug)


def test_results_asked_for_before_the_run_ends_are_409_run_unfinished(
    client_with_a_held_solve: TestClient,
) -> None:
    # Act
    response = _run_results_before_the_end(client_with_a_held_solve)

    # Assert
    _confirm_problem_document(response, 409, "run-unfinished")


def test_storage_that_refuses_its_lock_file_is_reported_as_503_storage_unavailable(
    stack: ExitStack,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
) -> None:
    # Arrange
    # The record lock is the JSON adapter's, and a versioned warehouse opens no lock file.
    client = build_client_on(stack, monkeypatch, storage_by_backend["unversioned"])

    # Act
    response = _run_storage_refusing_its_lock_file(client)

    # Assert
    _confirm_problem_document(response, 503, "storage-unavailable")


@pytest.mark.parametrize(
    ("case", "backend", "status", "slug"),
    [
        (_run_duplicate_network, "versioned", 409, "network-exists"),
        (_run_duplicate_project, "versioned", 409, "project-exists"),
        (_run_rename_to_a_taken_name, "versioned", 409, "project-exists"),
        (_run_rename_to_a_taken_name, "unversioned", 409, "project-exists"),
        (_run_rename_an_absent_project, "versioned", 404, "project-not-found"),
        (_run_rename_an_absent_project, "unversioned", 404, "project-not-found"),
        (_run_rename_to_the_unassigned_token, "versioned", 422, "validation-failed"),
        (_run_rename_to_the_unassigned_token, "unversioned", 422, "validation-failed"),
        (_run_a_project_change_holding_only_a_null, "versioned", 422, "validation-failed"),
        (_run_a_project_change_holding_only_a_null, "unversioned", 422, "validation-failed"),
    ],
    ids=lambda value: value.__name__.removeprefix("_run_") if callable(value) else None,
)
def test_a_refusal_reads_the_same_on_each_warehouse(
    stack: ExitStack,
    monkeypatch: pytest.MonkeyPatch,
    storage_by_backend: dict[str, dict[str, object]],
    case: Callable[[TestClient], Response],
    backend: str,
    status: int,
    slug: str,
) -> None:
    # Arrange
    client = build_client_on(stack, monkeypatch, storage_by_backend[backend])

    # Act
    response = case(client)

    # Assert
    _confirm_problem_document(response, status, slug)


@pytest.mark.parametrize(
    ("case", "location"),
    [
        (_run_create_project_described_with_nul, "body.description"),
        (_run_describe_project_with_nul, "body.description"),
        (_run_create_network_described_with_nul, "body.description"),
        (_run_describe_network_with_nul, "body.description"),
        (_run_create_network_with_a_nul_timestep, "body.timesteps.1"),
        (_run_replace_timesteps_with_a_nul_timestep, "body.timesteps.1"),
        (_run_name_a_bus_with_nul, "body.name"),
        (_run_title_a_batch_with_nul, "body.title"),
        (_run_describe_a_batch_with_nul, "body.description"),
        (_run_title_a_restore_with_nul, "body.title"),
        (_run_describe_a_restore_with_nul, "body.description"),
        (_run_title_a_copy_with_nul, "body.title"),
        (_run_describe_a_copy_with_nul, "body.description"),
        (_run_describe_a_series_write_with_nul, "query.description"),
        (_run_title_an_import_with_nul, "query.title"),
        (_run_describe_an_import_with_nul, "query.description"),
    ],
    ids=lambda value: value.__name__.removeprefix("_run_") if callable(value) else None,
)
def test_a_text_holding_nul_is_refused_as_validation_failed_at_its_location(
    client: TestClient, case: Callable[[TestClient], Response], location: str
) -> None:
    # Act
    response = case(client)

    # Assert
    _read_problem(response, 422, "validation-failed")
    assert _list_locations(response) == [location]


def test_a_component_attribute_value_holding_nul_is_refused_as_invalid_component_attributes(
    client_with_bus: TestClient,
) -> None:
    # Arrange
    before = _count_versions(client_with_bus)

    # Act
    response = _post_generator(client_with_bus, carrier="gas\x00")

    # Assert
    _read_problem(response, 422, "invalid-component-attributes")
    assert _list_locations(response) == ["body.carrier"]
    assert _count_versions(client_with_bus) == before


def test_the_http_refusal_of_an_unknown_framework_does_not_name_the_python_opt_in(
    client: TestClient,
) -> None:
    # Arrange
    create_project(client)

    # Act
    response = create_network(client, framework="my-pypsa")

    # Assert
    body = _read_problem(response, 422, "unknown-framework")
    assert "register_unsupported" not in body["detail"], body


def test_the_read_of_a_stored_network_with_an_undeclared_part_answers_200(
    stack: ExitStack, monkeypatch: pytest.MonkeyPatch, versioned_storage: dict[str, object]
) -> None:
    # Arrange
    client = build_client_on(stack, monkeypatch, versioned_storage)
    network = Network(name=NETWORK, framework="pypsa")
    network.add_component("Bus", "a")
    network.components = [
        *network.components,
        ComponentModel.model_validate({"component_type": "DataCentre", "name": "dc", "bus": "a"}),
    ]
    Project.create(PROJECT).save_network(network, title="with an undeclared part")

    # Act
    response = get(client, components_url("buses"))

    # Assert
    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    ("case", "locations"),
    [
        (_run_unparseable_body, ["body.name"]),
        (_run_an_attribute_of_the_wrong_type, ["body.p_nom"]),
        (_run_a_body_naming_the_import_only_field, ["body.unmapped"]),
    ],
    ids=["schema", "framework", "import-only-field"],
)
def test_a_refused_body_reports_each_field_separately(
    client: TestClient, case: Callable[[TestClient], Response], locations: list[str]
) -> None:
    # Act
    response = case(client)

    # Assert
    assert response.status_code == 422, response.text
    assert _list_locations(response) == locations


def test_two_attributes_a_multi_port_component_refuses_are_reported_one_each(
    client: TestClient,
) -> None:
    # Act
    response = _run_two_undeclared_port_attributes(client)

    # Assert
    _read_problem(response, 422, "invalid-component-attributes")
    assert sorted(_list_locations(response)) == ["body.bus02", "body.nonsense"]


@pytest.mark.parametrize(
    ("attributes", "slug", "locations"),
    [
        (
            {"p_max_pu": {"0": 0.0, "1": 1.0}},
            "invalid-component-attributes",
            ["body.p_max_pu"],
        ),
        (
            {"capital_cost": {"0": 0.0, "0.0": 9.0, "500": 4.0}},
            "invalid-component-attributes",
            ["body.capital_cost"],
        ),
        ({"capital_cost": {"zero": 0.0}}, "invalid-component-attributes", ["body.capital_cost"]),
        (
            {"p_nom": "abc", "capital_cost": {"0": "x", "1": 1.0}},
            "invalid-component-attributes",
            ["body.capital_cost", "body.p_nom"],
        ),
        ({"bus": None, "capital_cost": {"0": "x", "1": 1.0}}, None, ["body.bus"]),
        (
            {"p_nom": 100, "marginal_cost": {"0": 0.0, "0.5": 50.0}},
            "invalid-network-values",
            ["Generator.gas.marginal_cost"],
        ),
    ],
    ids=[
        "curve-on-an-attribute-that-takes-none",
        "breakpoint-written-twice",
        "breakpoint-not-a-number",
        "bad-value-and-bad-curve",
        "required-attribute-alone",
        "curve-the-framework-cannot-solve",
    ],
)
def test_a_refused_component_body_is_located_and_stores_nothing(
    client_with_bus: TestClient,
    attributes: dict[str, Any],
    slug: str | None,
    locations: list[str],
) -> None:
    # Arrange
    before = _count_versions(client_with_bus)

    # Act
    response = _post_generator(client_with_bus, **attributes)

    # Assert
    assert response.status_code == 422, response.text
    if slug is not None:
        _read_problem(response, 422, slug)
    assert sorted(_list_locations(response)) == locations
    assert _count_versions(client_with_bus) == before


def test_a_reference_to_a_component_that_does_not_exist_is_refused(
    client_with_bus: TestClient,
) -> None:
    # Arrange
    before = _count_versions(client_with_bus)

    # Act
    response = post(
        client_with_bus,
        components_url("generators"),
        {"component_type": "Generator", "name": "wind", "bus": "ghost"},
    )

    # Assert
    body = _read_problem(response, 422, "invalid-network-values")
    assert response.headers["content-type"].startswith(_PROBLEM_JSON)
    assert _list_locations(response) == ["Generator.wind.bus"]
    assert "ghost" in body["errors"][0]["message"], body
    assert body["detail"] == "the network holds 1 problem", body
    assert _count_versions(client_with_bus) == before


def test_the_server_log_names_each_problem_of_an_invalid_network(
    client_with_bus: TestClient, info_log: pytest.LogCaptureFixture
) -> None:
    # Act
    response = post(
        client_with_bus,
        components_url("generators"),
        {"component_type": "Generator", "name": "wind", "bus": "ghost"},
    )

    # Assert
    assert response.status_code == 422, response.text
    assert any("ghost" in record.getMessage() for record in info_log.records)


def test_an_absent_network_makes_one_record_above_debug(
    client: TestClient, debug_log: pytest.LogCaptureFixture
) -> None:
    # Arrange
    create_project(client)
    debug_log.clear()

    # Act
    response = get(client, network_url(PROJECT, "ghost"))

    # Assert
    assert response.status_code == 404, response.text
    above = [
        record
        for record in debug_log.records
        if record.levelno > logging.DEBUG and record.name.startswith("tz_ps_")
    ]
    assert [(record.name, record.levelno) for record in above] == [("tz_ps_http.app", logging.INFO)]
    assert any(
        record.levelno == logging.DEBUG and record.name.startswith("tz_ps_datawarehouse")
        for record in debug_log.records
    )


def test_each_record_a_request_makes_names_the_request(log_file: Path, stack: ExitStack) -> None:
    # Arrange
    client = build_client(stack)

    # Act
    response = _run_unknown_project(client)

    # Assert
    assert response.status_code == 404, response.text
    request_id = _read_request_id(response)
    assert _is_logged_with_request(log_file, "INFO", "tz_ps_http.app", request_id)
    assert _is_logged_with_request(log_file, "DEBUG", "tz_ps_datawarehouse", request_id)
    assert [line for line in log_file.read_text().splitlines() if "urn:uuid:" in line] == []


def test_an_unmapped_failure_s_record_names_the_request(
    log_file: Path, stack: ExitStack, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    # The unmapped failure is answered outside the middleware that names the request.
    client = build_client(stack)
    set_warehouse(monkeypatch, _BrokenWarehouse())

    # Act
    response = _run_unmapped(client)

    # Assert
    assert response.status_code == 500, response.text
    assert _is_logged_with_request(log_file, "ERROR", "tz_ps_http.app", _read_request_id(response))
    assert [line for line in log_file.read_text().splitlines() if "urn:uuid:" in line] == []


def test_an_unmapped_failure_under_uvicorn_is_logged_once(
    log_file: Path, stack: ExitStack, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    app = build_app()
    # log_config=None, as tz_ps_app serves it, so uvicorn's records reach our handlers.
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_config=None))
    served = _ServedApi(server, threading.Thread(target=server.run, daemon=True))
    served.thread.start()
    stack.callback(served.stop)
    deadline = time.monotonic() + _SERVER_TIMEOUT_SECONDS
    while not server.started:
        assert served.thread.is_alive() and time.monotonic() < deadline, "uvicorn did not start"
        time.sleep(0.01)
    set_warehouse(monkeypatch, _BrokenWarehouse())

    # Act
    with httpx.Client(base_url=served.url) as client:
        response = _run_unmapped(cast(TestClient, client))
    # uvicorn logs an escaped exception after it has answered, and stops once it has.
    served.stop()

    # Assert
    assert response.status_code == 500, response.text
    lines = _list_server_log_lines(log_file)
    errors = [
        (match["name"], (match["context"] or "").split())
        for match in lines
        if match["level"] == "ERROR"
    ]
    assert errors == [("tz_ps_http.app", [f"request={_read_request_id(response)}"])]
    assert any(match["level"] == "INFO" and match["name"] == "uvicorn.error" for match in lines)


def test_every_problem_of_one_http_body_is_listed(client_with_bus: TestClient) -> None:
    # Act
    response = post(
        client_with_bus,
        components_url("links"),
        {"component_type": "Link", "name": "l", "bus0": "ghost0", "bus1": "ghost1"},
    )

    # Assert
    assert response.status_code == 422, response.text
    assert _list_locations(response) == ["Link.l.bus0", "Link.l.bus1"]
    assert response.json()["detail"] == "the network holds 2 problems"


_FINITE = "a number is finite; NaN and the infinities are sent as strings"
_BOOLEAN = "a boolean is not a number"


@pytest.mark.parametrize(
    ("attribute", "value", "reason"),
    [
        ("marginal_cost", "true", _BOOLEAN),
        ("p_nom", "false", _BOOLEAN),
        ("p_nom", "NaN", _FINITE),
        ("p_nom", "Infinity", _FINITE),
        ("marginal_cost", "-Infinity", _FINITE),
        ("capital_cost", '{"0": true, "1": 2.0}', f"breakpoint 0: {_BOOLEAN}"),
    ],
    ids=["boolean-cost", "boolean-capacity", "nan", "infinity", "minus-infinity", "boolean-curve"],
)
def test_a_create_with_a_value_that_is_not_a_finite_number_is_refused(
    client_with_bus: TestClient, attribute: str, value: str, reason: str
) -> None:
    # Arrange
    before = _count_versions(client_with_bus)
    body = (
        f'{{"component_type": "Generator", "name": "gas", "bus": "zone_1", "{attribute}": {value}}}'
    )

    # Act
    response = _post_raw_generator(client_with_bus, body)

    # Assert
    problem = _read_problem(response, 422, "invalid-component-attributes")
    assert _list_locations(response) == [f"body.{attribute}"]
    assert problem["detail"] == f"invalid attributes for Generator 'gas': {attribute} - {reason}"
    assert _count_versions(client_with_bus) == before


def test_a_boolean_on_a_numbered_port_attribute_is_refused_as_on_its_base(
    client_with_bus: TestClient,
) -> None:
    # Arrange
    # efficiency2 is a member of the efficiency family, so it is numeric as efficiency is.
    body = {"component_type": "Link", "name": "l", "bus0": "x", "bus1": "y", "efficiency2": True}

    # Act
    response = post(client_with_bus, components_url("links"), body)

    # Assert
    _read_problem(response, 422, "invalid-component-attributes")
    assert _list_locations(response) == ["body.efficiency2"]


def test_a_create_reports_a_refused_number_together_with_the_model_s_refusals(
    client_with_bus: TestClient,
) -> None:
    # Arrange
    before = _count_versions(client_with_bus)
    body = '{"component_type": "Generator", "name": "gas", "foo": 1, "capital_cost": true}'

    # Act
    response = _post_raw_generator(client_with_bus, body)

    # Assert
    problem = _read_problem(response, 422, "invalid-component-attributes")
    # The model's refusals come first, in its order, then the numbers refused before it.
    assert _list_locations(response) == ["body.bus", "body.foo", "body.capital_cost"]
    assert problem["detail"] == (
        "invalid attributes for Generator 'gas': bus - Field required, foo - Extra inputs are "
        "not permitted, capital_cost - a boolean is not a number"
    )
    assert _count_versions(client_with_bus) == before


def test_a_curve_the_model_refuses_for_another_reason_keeps_one_entry_for_a_boolean_in_it(
    client_with_bus: TestClient,
) -> None:
    # Arrange
    before = _count_versions(client_with_bus)
    body = (
        '{"component_type": "Generator", "name": "gas", "bus": "zone_1", '
        '"capital_cost": {"0": true, "0.0": 1.0}}'
    )

    # Act
    response = _post_raw_generator(client_with_bus, body)

    # Assert
    problem = _read_problem(response, 422, "invalid-component-attributes")
    assert _list_locations(response) == ["body.capital_cost"]
    assert problem["detail"] == (
        "invalid attributes for Generator 'gas': capital_cost - 'capital_cost' is a curve "
        "whose x coordinate 0.0 is written twice, as '0' and '0.0'."
    )
    assert _count_versions(client_with_bus) == before


def test_a_write_against_a_superseded_version_is_409_version_conflict(
    stack: ExitStack, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    client = build_client(stack)
    set_warehouse(monkeypatch, _build_superseding_warehouse())

    # Act
    response = _run_a_component_write(client)

    # Assert
    _confirm_problem_document(response, 409, "version-conflict")


def test_an_error_the_app_does_not_map_says_nothing_about_itself(
    stack: ExitStack, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Arrange
    client = build_client(stack)
    set_warehouse(monkeypatch, _BrokenWarehouse())

    # Act
    response = _run_unmapped(client)

    # Assert
    body = _read_problem(response, 500, "internal-error")
    assert "host that does not exist" not in body["detail"], body


def test_an_explicit_version_that_was_saved_not_solved_names_no_python_argument(
    client: TestClient,
) -> None:
    # Act
    response = _run_a_version_saved_not_solved(client)

    # Assert
    # "parent_version_id" is a conductor argument with no equivalent on this route.
    body = _read_problem(response, 409, "network-not-solved")
    assert "parent_version_id" not in body["detail"], body
