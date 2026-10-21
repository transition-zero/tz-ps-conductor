from __future__ import annotations

from collections.abc import Callable, Mapping
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from tz_ps_datawarehouse import DurableRunStore, StorageConfig, Warehouse
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_models import (
    OBJECTIVE,
    FailureReason,
    Job,
    NetworkRef,
    Outcome,
    Run,
    RunMeasurements,
    RunView,
    VersionId,
)
from tz_ps_ports import NetworkHandover, SolveError, SolverDependencies, SolveRequest
from tz_ps_runner import HandoverSpace, Runner, SolverRegistry
from tz_ps_testing.fixtures import BuildDurableRunner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solved_handover import write_solved_handover

from tz_ps_composer import Network, Project, get_series_staging_space

MakeClient = Callable[[Runner], TestClient]

_TIMEOUT_SECONDS = 60.0

_FRAMEWORK = "pypsa"
_PROJECT = "acme"
_NETWORK = "baseline"


class _StubSolver:
    framework = _FRAMEWORK

    def __init__(self, behaviour: str = "ok") -> None:
        self._behaviour = behaviour

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        if self._behaviour == "infeasible":
            raise SolveError(FailureReason.INFEASIBLE, detail="no feasible dispatch")
        if self._behaviour == "infeasible without a detail":
            raise SolveError(FailureReason.INFEASIBLE)
        return write_solved_handover(request.output_handover, metadata=self._metadata())

    def _metadata(self) -> dict[str, object]:
        if self._behaviour == "an unbounded objective":
            return {OBJECTIVE: "Infinity"}
        if self._behaviour == "no objective":
            return {}
        return {OBJECTIVE: 1.23}


class _NoopExecutor:
    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(self, job_id: str, network: NetworkRef, params: Mapping[str, object]) -> None:
        return None


def _build_solving_runner(build: BuildDurableRunner, behaviour: str = "ok") -> Runner:
    solvers = SolverRegistry(SolverDependencies(object_store=InMemoryObjectStore()))
    solvers.add_solver(_StubSolver(behaviour))
    return build(solvers)


def _settle(runner: Runner, run_id: str) -> str:
    """The solve runs on the durable queue, so nothing is terminal until it does."""
    runner.build_attempt_completion(run_id).future.result(timeout=_TIMEOUT_SECONDS)
    return run_id


@pytest.fixture
def solving_runner(build_durable_runner: BuildDurableRunner) -> Runner:
    return _build_solving_runner(build_durable_runner)


@pytest.fixture
def make_solving_runner(build_durable_runner: BuildDurableRunner) -> Callable[[str], Runner]:
    return lambda behaviour: _build_solving_runner(build_durable_runner, behaviour)


@pytest.fixture
def noop_runner(run_store: DurableRunStore, warehouse: Warehouse, tmp_path: Path) -> Runner:
    return Runner(
        run_store=run_store,
        networks=warehouse.networks,
        projects=warehouse.projects,
        executor=_NoopExecutor(),
        handover=HandoverSpace(InMemoryObjectStore()),
    )


def _store_network(warehouse: Warehouse, project: str = _PROJECT, name: str = _NETWORK) -> str:
    owner = Project.build_factory(warehouse, get_series_staging_space()).create(project)
    network = Network(name=name, framework=_FRAMEWORK)
    return str(owner.save_network(network, title="v1").version_id)


def _submit(client: TestClient) -> str:
    run_id: str = client.post(f"/api/projects/{_PROJECT}/networks/{_NETWORK}/runs").json()["id"]
    return run_id


def _submit_with_key(client: TestClient, key: str) -> Response:
    response: Response = client.post(
        f"/api/projects/{_PROJECT}/networks/{_NETWORK}/runs", headers={"Idempotency-Key": key}
    )
    return response


def test_submit_returns_202_with_a_location_header(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    _store_network(warehouse)

    response = client.post(f"/api/projects/{_PROJECT}/networks/{_NETWORK}/runs")

    assert response.status_code == 202
    assert response.headers["location"] == f"/api/runs/{response.json()['id']}"


def test_a_run_records_the_network_and_version_it_ran(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    version_id = _store_network(warehouse)

    run = client.post(f"/api/projects/{_PROJECT}/networks/{_NETWORK}/runs").json()

    assert run["network"] == {
        "project": _PROJECT,
        "name": _NETWORK,
        "version_id": version_id,
    }


def test_the_recorded_network_survives_a_later_read(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    _store_network(warehouse)

    run_id = _submit(client)

    assert client.get(f"/api/runs/{run_id}").json()["network"]["name"] == _NETWORK


def test_submitting_for_an_unknown_project_is_404(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)

    response = client.post("/api/projects/ghost/networks/baseline/runs")

    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/problem+json")
    assert response.json()["title"] == "Project not found"


def test_a_warehouse_error_reads_as_plain_prose(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)

    response = client.post("/api/projects/ghost/networks/baseline/runs")

    assert response.json()["detail"] == "no project 'ghost'"


def test_submitting_for_an_unknown_network_is_404(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    Project.build_factory(warehouse, get_series_staging_space()).create(_PROJECT)

    response = client.post(f"/api/projects/{_PROJECT}/networks/absent/runs")

    assert response.status_code == 404
    assert response.json()["title"] == "Network not found"


def test_a_submitted_run_is_queued_before_execution(
    make_client: MakeClient, warehouse: Warehouse, noop_runner: Runner
) -> None:
    client = make_client(noop_runner)
    _store_network(warehouse)

    run_id = _submit(client)

    assert client.get(f"/api/runs/{run_id}").json()["status"] == "queued"


def test_submit_and_poll_reaches_succeeded(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    _store_network(warehouse)

    run_id = _settle(solving_runner, _submit(client))

    assert client.get(f"/api/runs/{run_id}").json()["status"] == "succeeded"


class _CompletingAfterTheFirstRead(SqliteRunStore):
    """Once armed, records the latest attempt's success just after the next read of a run
    returns: the window a worker's completion lands in while a poll is answering."""

    def __init__(self, url: str) -> None:
        super().__init__(url)
        self.is_armed = False

    def get(self, run_id: str) -> Run:
        run = super().get(run_id)
        self._complete(run_id)
        return run

    def get_latest_job(self, run_id: str) -> Job:
        attempt = super().get_latest_job(run_id)
        self._complete(run_id)
        return attempt

    def get_view(self, run_id: str) -> RunView:
        view = super().get_view(run_id)
        self._complete(run_id)
        return view

    def _complete(self, run_id: str) -> None:
        if not self.is_armed:
            return
        self.is_armed = False
        super().record_outcome(
            super().get_latest_job(run_id).job_id,
            Outcome.build_success(),
            output_version_id=VersionId("authored"),
            measurements=RunMeasurements(objective=1.23, solve_seconds=0.5),
        )


def test_a_run_read_as_its_attempt_completes_reads_one_side_of_the_completion(
    make_client: MakeClient, warehouse: Warehouse, tmp_path: Path
) -> None:
    # Arrange
    store = _CompletingAfterTheFirstRead(StorageConfig(root_path=str(tmp_path)).jobs_url)
    runner = Runner(
        run_store=store,
        networks=warehouse.networks,
        projects=warehouse.projects,
        executor=_NoopExecutor(),
        handover=HandoverSpace(InMemoryObjectStore()),
    )
    client = make_client(runner)
    _store_network(warehouse)
    run_id = _submit(client)
    store.is_armed = True

    # Act
    during = client.get(f"/api/runs/{run_id}").json()
    after = client.get(f"/api/runs/{run_id}").json()

    # Assert
    fields = ("status", "output_version_id", "objective", "solve_seconds")
    assert [during[field] for field in fields] == ["queued", None, None, None]
    assert [after[field] for field in fields] == ["succeeded", "authored", 1.23, 0.5]


def test_results_of_a_succeeded_run(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    _store_network(warehouse)

    run_id = _settle(solving_runner, _submit(client))

    assert client.get(f"/api/runs/{run_id}/results").json() == {
        "run_id": run_id,
        "objective": 1.23,
        "snapshots": [],
        "outputs": {},
        "constraints": [],
    }


def test_list_runs_returns_every_submitted_run(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    _store_network(warehouse)
    _settle(solving_runner, _submit(client))
    _settle(solving_runner, _submit(client))

    runs = client.get("/api/runs").json()["items"]

    assert len(runs) == 2
    assert all(run["status"] == "succeeded" for run in runs)


def test_a_retried_run_is_listed_once(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    """The reason a run is not a job: a second attempt at one solve is still one
    entry, so a caller never has to guess which row to read."""
    client = make_client(solving_runner)
    _store_network(warehouse)
    run_id = _settle(solving_runner, _submit(client))
    solving_runner.runs.create_job(run_id)

    runs = client.get("/api/runs").json()["items"]

    assert [run["id"] for run in runs] == [run_id]


def test_a_listed_run_reports_its_latest_attempt(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    _store_network(warehouse)
    run_id = _settle(solving_runner, _submit(client))
    solving_runner.runs.create_job(run_id)

    assert [run["status"] for run in client.get("/api/runs").json()["items"]] == ["queued"]


def test_a_retried_run_reports_its_latest_attempt(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    _store_network(warehouse)
    run_id = _settle(solving_runner, _submit(client))
    solving_runner.runs.create_job(run_id)

    assert client.get(f"/api/runs/{run_id}").json()["status"] == "queued"


def test_a_failed_run_reports_its_error(
    make_client: MakeClient,
    warehouse: Warehouse,
    make_solving_runner: Callable[[str], Runner],
) -> None:
    runner = make_solving_runner("infeasible")
    client = make_client(runner)
    _store_network(warehouse)

    run_id = _settle(runner, _submit(client))

    run = client.get(f"/api/runs/{run_id}").json()
    assert run["status"] == "failed"
    assert run["error"] == "no feasible dispatch"


def test_a_failure_without_a_detail_falls_back_to_its_reason(
    make_client: MakeClient,
    warehouse: Warehouse,
    make_solving_runner: Callable[[str], Runner],
) -> None:
    runner = make_solving_runner("infeasible without a detail")
    client = make_client(runner)
    _store_network(warehouse)

    run_id = _settle(runner, _submit(client))

    assert client.get(f"/api/runs/{run_id}").json()["error"] == "infeasible"


def test_results_before_a_terminal_state_is_409(
    make_client: MakeClient, warehouse: Warehouse, noop_runner: Runner
) -> None:
    client = make_client(noop_runner)
    _store_network(warehouse)

    run_id = _submit(client)

    response = client.get(f"/api/runs/{run_id}/results")
    assert response.status_code == 409
    assert response.headers["content-type"].startswith("application/problem+json")
    body = response.json()
    assert body["detail"] == f"run '{run_id}' has no results"
    assert body["type"] == "/problems/run-unfinished"


def test_results_of_a_failed_run_is_409(
    make_client: MakeClient,
    warehouse: Warehouse,
    make_solving_runner: Callable[[str], Runner],
) -> None:
    runner = make_solving_runner("infeasible")
    client = make_client(runner)
    _store_network(warehouse)

    run_id = _settle(runner, _submit(client))

    assert client.get(f"/api/runs/{run_id}/results").status_code == 409


def test_results_whose_objective_is_not_finite_is_409(
    make_client: MakeClient,
    warehouse: Warehouse,
    make_solving_runner: Callable[[str], Runner],
) -> None:
    """The contract types the objective as a number, and the encoder refuses infinity,
    so the failure is a problem document rather than a 500."""
    runner = make_solving_runner("an unbounded objective")
    client = make_client(runner)
    _store_network(warehouse)

    run_id = _settle(runner, _submit(client))

    response = client.get(f"/api/runs/{run_id}/results")
    assert response.status_code == 409
    assert response.headers["content-type"].startswith("application/problem+json")
    assert response.json()["type"] == "/problems/objective-unreportable"


def test_results_of_a_run_that_produced_no_objective_is_409(
    make_client: MakeClient,
    warehouse: Warehouse,
    make_solving_runner: Callable[[str], Runner],
) -> None:
    runner = make_solving_runner("no objective")
    client = make_client(runner)
    _store_network(warehouse)

    run_id = _settle(runner, _submit(client))

    response = client.get(f"/api/runs/{run_id}/results")
    assert response.status_code == 409
    assert response.json()["type"] == "/problems/objective-unreportable"


def test_an_unknown_run_is_404(make_client: MakeClient, noop_runner: Runner) -> None:
    client = make_client(noop_runner)

    response = client.get("/api/runs/does-not-exist")

    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/problem+json")
    body = response.json()
    assert body["detail"] == "no run with id 'does-not-exist'"
    assert body["type"] == "/problems/run-not-found"


def test_unknown_run_results_is_404(make_client: MakeClient, noop_runner: Runner) -> None:
    client = make_client(noop_runner)

    assert client.get("/api/runs/does-not-exist/results").status_code == 404


def test_a_replayed_idempotency_key_returns_the_original_run(
    make_client: MakeClient, warehouse: Warehouse, noop_runner: Runner
) -> None:
    # Replaying the key returns the same run, but the response is built fresh each time
    # rather than being a saved copy of the first one. `status` will therefore have moved
    # on if the run progressed in between. Only the id, the network and the Location
    # header are promised to match, so do not tighten this into comparing whole bodies:
    # it would pass here only because this runner never advances the job.
    client = make_client(noop_runner)
    _store_network(warehouse)

    first = _submit_with_key(client, "retry-me")
    second = _submit_with_key(client, "retry-me")

    assert second.status_code == 202
    assert second.json()["id"] == first.json()["id"]
    assert second.json()["network"] == first.json()["network"]
    assert second.headers["location"] == first.headers["location"]


def test_a_replayed_idempotency_key_does_not_queue_a_second_run(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    _store_network(warehouse)

    _submit_with_key(client, "retry-me")
    _submit_with_key(client, "retry-me")

    assert len(client.get("/api/runs").json()["items"]) == 1


def test_submissions_without_an_idempotency_key_are_never_deduplicated(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    _store_network(warehouse)

    _submit(client)
    _submit(client)

    assert len(client.get("/api/runs").json()["items"]) == 2


def test_an_idempotency_key_reused_for_another_network_is_409(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    _store_network(warehouse)
    owner = Project.build_factory(warehouse, get_series_staging_space()).get(_PROJECT)
    owner.save_network(Network(name="expansion", framework=_FRAMEWORK), title="v1")

    _submit_with_key(client, "retry-me")
    response = client.post(
        f"/api/projects/{_PROJECT}/networks/expansion/runs", headers={"Idempotency-Key": "retry-me"}
    )

    assert response.status_code == 409
    assert response.headers["content-type"].startswith("application/problem+json")


def test_a_blank_idempotency_key_is_rejected(
    make_client: MakeClient, warehouse: Warehouse, solving_runner: Runner
) -> None:
    client = make_client(solving_runner)
    _store_network(warehouse)

    # An empty key is refused rather than ignored. Ignoring it would leave a client that
    # sent one believing its retries were deduplicated when they were not.
    assert _submit_with_key(client, "").status_code == 422
