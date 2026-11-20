from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import ExitStack, contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from alembic import command
from fastapi.testclient import TestClient
from sqlalchemy import Connection, create_engine, text
from tz_ps_datawarehouse import (
    DurableRunStore,
    RunRequest,
    StorageConfig,
    build_solved_network_writer,
)
from tz_ps_datawarehouse.adapters.outbound.sqlite._engine import build_migration_config
from tz_ps_datawarehouse.adapters.outbound.sqlite.run_store import SqliteRunStore
from tz_ps_http.routes import get_runner_dependency
from tz_ps_models import (
    OBJECTIVE,
    SOLVE_TIME,
    ComponentModel,
    FailureReason,
    HandoverInput,
    HandoverTarget,
    Job,
    NetworkModel,
    Outcome,
    Parameter,
    Run,
    RunInput,
    RunMeasurements,
    RunTarget,
    RunView,
    SeriesIdentity,
    VersionId,
)
from tz_ps_ports import NetworkHandover, SolveError
from tz_ps_runner import HandoverSpace, Runner
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.input_handover import write_input_handover
from tz_ps_testing.solved_handover import write_solved_handover

from tests.support.api_client import (
    FRAMEWORK,
    SNAPSHOT,
    build_client,
    build_handover_keys,
    get,
    network_url,
    poll_until_terminal,
    post,
    store_dispatch_network,
)
from tests.support.stub_runner import (
    SolvedResult,
    build_configured_object_store,
    build_stub_runner,
)
from tz_ps_composer.dependencies import get_config, get_warehouse

_PROBLEM_JSON = "application/problem+json"
# The last revision before runs kept their times, so a row written at it is one that
# predates the change.
_REVISION_BEFORE_TIMES = "0003"
_RECORDED_AT = "2020-01-01T00:00:00+00:00"
_RECORDED_FINISHED_AT = "2020-01-01T00:05:00+00:00"


class _ExecutorThatNeverStarts:
    """A submitted run stays queued, because no worker ever claims it."""

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        return None


class _CompletingAfterTheNextRead(SqliteRunStore):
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


def _build_queueing_runner(run_store: DurableRunStore) -> Runner:
    warehouse = get_warehouse()
    return Runner(
        run_store=run_store,
        networks=warehouse.networks,
        projects=warehouse.projects,
        executor=_ExecutorThatNeverStarts(),
        handover=HandoverSpace(
            InMemoryObjectStore(), build_solved_network_writer(get_config(StorageConfig))
        ),
    )


class _ExecutorThatStopsPartWayThroughThePublish:
    """A submitted run starts at once and stops after it began to write its results."""

    def __init__(self, runs: DurableRunStore) -> None:
        self.runs = runs

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        self.runs.mark_running(job_id)
        self.runs.mark_publishing(job_id)


def _build_client_over(stack: ExitStack, runner: Runner) -> TestClient:
    return build_client(stack, {get_runner_dependency: lambda: runner})


def _submit(client: TestClient) -> str:
    response = post(client, f"{network_url()}/runs")
    assert response.status_code == 202, response.text
    run_id: str = response.json()["id"]
    return run_id


def _read_run(client: TestClient, run_id: str) -> dict[str, Any]:
    response = get(client, f"/api/runs/{run_id}")
    assert response.status_code == 200, response.text
    run: dict[str, Any] = response.json()
    return run


@contextmanager
def _solve_with(
    run_store: DurableRunStore, solved: SolvedResult, *, is_provisioned: bool = True
) -> Iterator[tuple[TestClient, dict[str, Any]]]:
    """The client, and the run of the dispatch network once it ended."""
    with ExitStack() as stack:
        runner = build_stub_runner(run_store, solved, is_provisioned=is_provisioned)
        client = _build_client_over(stack, runner)
        store_dispatch_network(client)
        run_id = _submit(client)
        yield client, poll_until_terminal(client, run_id).json()


def _reporting(metadata: Mapping[str, object]) -> SolvedResult:
    def write(handover: NetworkHandover) -> NetworkHandover:
        return write_solved_handover(
            handover,
            metadata=dict(metadata),
            timesteps=(SNAPSHOT,),
            series={SeriesIdentity("Generator", "gas", "p"): (30.0,)},
        )

    return write


def _refusing(detail: str | None) -> SolvedResult:
    def refuse(handover: NetworkHandover) -> NetworkHandover:
        raise SolveError(FailureReason.INFEASIBLE, detail=detail)

    return refuse


@pytest.fixture
def queueing_client(run_store: DurableRunStore) -> Iterator[TestClient]:
    with ExitStack() as stack:
        client = _build_client_over(stack, _build_queueing_runner(run_store))
        store_dispatch_network(client)
        yield client


def test_a_submitted_run_is_queued_before_it_executes(queueing_client: TestClient) -> None:
    # Act
    run_id = _submit(queueing_client)

    # Assert
    assert _read_run(queueing_client, run_id)["status"] == "queued"


def test_the_results_of_a_queued_run_are_409_run_unfinished_saying_it_has_no_results(
    queueing_client: TestClient,
) -> None:
    # Arrange
    run_id = _submit(queueing_client)

    # Act
    response = get(queueing_client, f"/api/runs/{run_id}/results")

    # Assert
    assert response.status_code == 409, response.text
    assert response.headers["content-type"] == _PROBLEM_JSON
    problem = response.json()
    assert problem["type"] == "/problems/run-unfinished"
    assert problem["detail"] == f"run '{run_id}' has no results"


def test_a_run_read_as_its_attempt_completes_reads_one_side_of_the_completion(
    tmp_path: Path,
) -> None:
    with ExitStack() as stack:
        # Arrange
        store = _CompletingAfterTheNextRead(StorageConfig(root_path=str(tmp_path)).jobs_url)
        client = _build_client_over(stack, _build_queueing_runner(store))
        store_dispatch_network(client)
        run_id = _submit(client)
        store.is_armed = True
        fields = ("status", "output_version_id", "objective", "solve_seconds")

        # Act
        first, second = _read_run(client, run_id), _read_run(client, run_id)

        # Assert
        assert [first[name] for name in fields] == ["queued", None, None, None]
        assert [second[name] for name in fields] == ["succeeded", "authored", 1.23, 0.5]


def test_a_run_attempted_again_is_listed_once_at_its_latest_attempt(
    run_store: DurableRunStore,
) -> None:
    with ExitStack() as stack:
        # Arrange
        runner = build_stub_runner(run_store, _reporting({OBJECTIVE: 1500.0}))
        client = _build_client_over(stack, runner)
        store_dispatch_network(client)
        run_id = _submit(client)
        poll_until_terminal(client, run_id)

        # Act
        runner.runs.create_job(run_id)
        listing = get(client, "/api/runs")

        # Assert
        assert listing.status_code == 200, listing.text
        body = listing.json()
        assert [(run["id"], run["status"]) for run in body["items"]] == [(run_id, "queued")]
        assert body["total"] == 1
        assert _read_run(client, run_id)["status"] == "queued"


@pytest.mark.parametrize(
    ("detail", "error"),
    [("no feasible dispatch", "no feasible dispatch"), (None, "infeasible")],
    ids=["with a detail", "without a detail"],
)
def test_a_failed_run_reports_its_reason_and_its_detail_or_else_its_reason_as_the_error(
    run_store: DurableRunStore, detail: str | None, error: str
) -> None:
    # Act
    with _solve_with(run_store, _refusing(detail)) as (_, run):
        # Assert
        assert run["status"] == "failed", run
        assert (run["failure_reason"], run["error"]) == ("infeasible", error), run


def test_the_results_of_a_run_that_reported_only_an_objective_hold_nothing_else(
    run_store: DurableRunStore,
) -> None:
    def write(handover: NetworkHandover) -> NetworkHandover:
        return write_solved_handover(handover, metadata={OBJECTIVE: 1.23})

    with _solve_with(run_store, write) as (client, run):
        # Act
        response = get(client, f"/api/runs/{run['id']}/results")

        # Assert
        assert response.status_code == 200, response.text
        assert response.headers["content-type"] == "application/json"
        assert response.json() == {
            "run_id": run["id"],
            "objective": 1.23,
            "snapshots": [],
            "outputs": {},
            "constraints": [],
            "global_constraints": [],
        }


@pytest.mark.parametrize(
    "results", ["run", "network"], ids=["the run's results", "the network's results"]
)
def test_the_results_of_a_run_that_reported_no_objective_are_read_with_none(
    run_store: DurableRunStore, results: str
) -> None:
    with _solve_with(run_store, _reporting({})) as (client, run):
        # Act
        url = (
            f"/api/runs/{run['id']}/results"
            if results == "run"
            else f"{network_url()}/results?series=false"
        )
        response = get(client, url)

        # Assert
        assert response.status_code == 200, response.text
        assert response.json()["objective"] is None


@pytest.mark.parametrize("objective", ["Infinity", "NaN"])
def test_an_objective_no_number_can_hold_is_reported_as_its_sentinel(
    run_store: DurableRunStore, objective: str
) -> None:
    with _solve_with(run_store, _reporting({OBJECTIVE: objective, SOLVE_TIME: 2.5})) as (_, run):
        # Assert
        assert run["status"] == "succeeded", run
        assert run["objective"] == objective, run


def test_a_solve_time_no_number_can_hold_costs_the_measurements_not_the_outcome(
    run_store: DurableRunStore,
) -> None:
    with _solve_with(run_store, _reporting({OBJECTIVE: 1500.0, SOLVE_TIME: 10**400})) as (_, run):
        # Assert
        assert run["status"] == "succeeded", run
        assert (run["objective"], run["solve_seconds"]) == (None, None), run


def test_a_run_whose_solver_is_not_installed_reports_why_and_never_started(
    run_store: DurableRunStore,
) -> None:
    solved = _reporting({OBJECTIVE: 1500.0, SOLVE_TIME: 1.0})
    with _solve_with(run_store, solved, is_provisioned=False) as (_, run):
        # Assert
        assert run["status"] == "failed", run
        assert (run["failure_reason"], run["error"]) == (
            "solver_not_provisioned",
            "the pypsa solver runtime is not installed",
        ), run
        submitted, finished = (
            datetime.fromisoformat(run[name]) for name in ("submitted_at", "finished_at")
        )
        assert submitted <= finished, run
        assert run["started_at"] is None, run
        assert (run["objective"], run["solve_seconds"]) == (None, None), run


def _build_gas_network() -> NetworkModel:
    network = NetworkModel(
        project_name="acme", name="baseline", framework_name=FRAMEWORK, timesteps=(SNAPSHOT,)
    )
    generator = ComponentModel(name="gas", component_type="Generator")
    network.add_or_replace(generator)
    generator.set_parameter(
        Parameter(attribute="p_max_pu", values=(0.9,)), capable=frozenset({"p_max_pu"})
    )
    return network


def test_a_run_from_a_handover_into_a_handover_reports_what_it_found_and_stores_no_result(
    run_store: DurableRunStore,
) -> None:
    with ExitStack() as stack:
        # Arrange
        runner = build_stub_runner(run_store, _reporting({OBJECTIVE: 1500.0, SOLVE_TIME: 2.5}))
        client = _build_client_over(stack, runner)
        input_keys = build_handover_keys("workflow-run/run-7/load")
        write_input_handover(
            NetworkHandover.build_from_record(input_keys, build_configured_object_store()),
            _build_gas_network(),
        )
        request = RunRequest(
            method="optimize",
            input=HandoverInput(framework=FRAMEWORK, keys=input_keys),
            target=HandoverTarget(keys=build_handover_keys("workflow-run/run-7/solve")),
        )

        # Act
        run_id = runner.solve(request)
        run = poll_until_terminal(client, run_id).json()
        results = get(client, f"/api/runs/{run_id}/results")

        # Assert
        assert run["status"] == "succeeded", run
        assert (run["objective"], run["solve_seconds"]) == (1500.0, 2.5), run
        assert (run["network"], run["output_version_id"]) == (None, None), run
        assert results.status_code == 409, results.text
        assert results.json()["type"] == "/problems/result-not-stored"


def _insert_old_run(
    connection: Connection, status: str, finished_at: str | None, outcome: Outcome
) -> None:
    run_id = f"before-{status}"
    connection.execute(
        text(
            "INSERT INTO runs (run_id, network_project, network_name, network_version_id, "
            "solve_params_json, created_at, finished_at) "
            "VALUES (:run_id, 'acme', 'baseline', 'v1', '{}', :created_at, :finished_at)"
        ),
        {"run_id": run_id, "created_at": _RECORDED_AT, "finished_at": finished_at},
    )
    connection.execute(
        text(
            "INSERT INTO jobs (job_id, run_id, status, outcome_json, created_at, workflow_id) "
            "VALUES (:job_id, :run_id, :status, :outcome_json, :created_at, 'workflow')"
        ),
        {
            "job_id": f"job-{status}",
            "run_id": run_id,
            "status": status,
            "outcome_json": outcome.model_dump_json(),
            "created_at": _RECORDED_AT,
        },
    )


@pytest.fixture
def client_on_runs_from_before_times(tmp_path: Path) -> Iterator[TestClient]:
    database_url = f"sqlite:///{tmp_path / 'before-times.sqlite'}"
    configuration = build_migration_config()
    configuration.set_main_option("sqlalchemy.url", database_url)
    command.upgrade(configuration, _REVISION_BEFORE_TIMES)
    with create_engine(database_url).begin() as connection:
        _insert_old_run(connection, "succeeded", _RECORDED_FINISHED_AT, Outcome.build_success())
        _insert_old_run(
            connection,
            "failed",
            None,
            Outcome.build_failure(FailureReason.INFEASIBLE, "no feasible dispatch"),
        )
    with ExitStack() as stack:
        runner = build_stub_runner(SqliteRunStore(database_url), _refusing("no feasible dispatch"))
        yield _build_client_over(stack, runner)


def test_a_run_that_succeeded_before_runs_kept_their_times_still_reads(
    client_on_runs_from_before_times: TestClient,
) -> None:
    # Act
    run = _read_run(client_on_runs_from_before_times, "before-succeeded")

    # Assert
    assert run["status"] == "succeeded", run
    assert datetime.fromisoformat(run["submitted_at"]) == datetime.fromisoformat(_RECORDED_AT)
    assert datetime.fromisoformat(run["finished_at"]) == datetime.fromisoformat(
        _RECORDED_FINISHED_AT
    )
    assert run["started_at"] is None, run
    assert (run["objective"], run["solve_seconds"]) == (None, None), run
    assert (run["failure_reason"], run["error"]) == (None, None), run


def test_a_run_that_failed_before_runs_kept_their_times_still_reads(
    client_on_runs_from_before_times: TestClient,
) -> None:
    # Act
    run = _read_run(client_on_runs_from_before_times, "before-failed")

    # Assert
    assert run["status"] == "failed", run
    assert datetime.fromisoformat(run["submitted_at"]) == datetime.fromisoformat(_RECORDED_AT)
    assert (run["started_at"], run["finished_at"]) == (None, None), run
    assert (run["failure_reason"], run["error"]) == ("infeasible", "no feasible dispatch"), run
    assert (run["objective"], run["solve_seconds"]) == (None, None), run


def test_a_run_that_began_to_write_its_results_is_409_run_writing_results_and_reads_running(
    run_store: DurableRunStore,
) -> None:
    # Arrange
    warehouse = get_warehouse()
    runner = Runner(
        run_store=run_store,
        networks=warehouse.networks,
        projects=warehouse.projects,
        executor=_ExecutorThatStopsPartWayThroughThePublish(run_store),
        handover=HandoverSpace(
            InMemoryObjectStore(), build_solved_network_writer(get_config(StorageConfig))
        ),
    )
    with ExitStack() as stack:
        client = _build_client_over(stack, runner)
        store_dispatch_network(client)
        run_id = _submit(client)

        # Act
        response = post(client, f"/api/runs/{run_id}/cancel")

        # Assert
        assert response.status_code == 409, response.text
        assert response.headers["content-type"] == _PROBLEM_JSON
        assert response.json()["type"] == "/problems/run-writing-results"
        assert _read_run(client, run_id)["status"] == "running"
