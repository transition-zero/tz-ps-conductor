"""The solver here runs on its own thread and does only what the test tells it, so a run's
log can be read while the run is still running."""

from __future__ import annotations

import queue
import threading
from collections.abc import Callable, Iterator, Mapping
from contextlib import ExitStack
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from tz_ps_datawarehouse import DurableRunStore, StorageConfig, build_solved_network_writer
from tz_ps_models import LogLine, LogSource, RunInput, RunTarget
from tz_ps_ports import NetworkHandover, SolveAttempt, SolverDependencies, SolveRequest, SolveTask
from tz_ps_runner import HandoverSpace, LocalSolveWorker, Runner, SolverRegistry

from tests.support.api_client import (
    FRAMEWORK,
    build_client,
    get,
    network_url,
    post,
    set_runner,
    store_dispatch_network,
)
from tests.support.stub_runner import build_configured_object_store, build_output_result
from tests.support.waits import TIMEOUT_SECONDS
from tz_ps_conductor.dependencies import get_config, get_warehouse

Order = Callable[[SolveRequest], NetworkHandover | None]


def _finish(request: SolveRequest) -> NetworkHandover:
    return build_output_result("gas", "30")(request.output_handover)


class _Crash(BaseException):
    """Leaves the worker the way a killed process does, recording nothing."""


class _ScriptedSolver:
    """Does one order at a time, and answers each only once it is carried out, so a test
    reads the log knowing what has been written."""

    framework = FRAMEWORK

    def __init__(self) -> None:
        self._orders: queue.Queue[Order] = queue.Queue()
        self._done: queue.Queue[None] = queue.Queue()

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        while True:
            order = self._orders.get(timeout=TIMEOUT_SECONDS)
            try:
                solved = order(request)
            finally:
                self._done.put(None)
            if solved is not None:
                return solved

    def tell(self, order: Order) -> None:
        self._orders.put(order)
        self._done.get(timeout=TIMEOUT_SECONDS)

    def write(self, *texts: str) -> None:
        lines = [
            LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text=text) for text in texts
        ]

        def write_lines(request: SolveRequest) -> None:
            request.log.write(lines)

        self.tell(write_lines)

    def crash(self) -> None:
        def crash(request: SolveRequest) -> None:
            raise _Crash

        self.tell(crash)

    def release(self) -> None:
        self._orders.put(_finish)


class _ThreadedExecutor:
    def __init__(self) -> None:
        self._worker: LocalSolveWorker | None = None
        self._threads: list[threading.Thread] = []

    def bind(self, worker: LocalSolveWorker) -> None:
        self._worker = worker

    def cancel_solve(self, job_id: str) -> None:
        return None

    def submit_solve(
        self, job_id: str, input: RunInput, target: RunTarget, params: Mapping[str, object]
    ) -> None:
        task = SolveTask(job_id, input, target, params, 1)
        thread = threading.Thread(target=self._run, args=(task,), daemon=True)
        self._threads.append(thread)
        thread.start()

    def _run(self, task: SolveTask) -> None:
        assert self._worker is not None, "no worker bound"
        attempt = self._solve(self._worker, task)
        self._worker.record_outcome(task.job_id, self._worker.publish(task.job_id, attempt))

    def _solve(self, worker: LocalSolveWorker, task: SolveTask) -> SolveAttempt:
        """A crashed step runs again at the same attempt, as a durable recovery does."""
        while True:
            try:
                return worker.solve(task)
            except _Crash:
                continue

    def join(self) -> None:
        for thread in self._threads:
            thread.join(timeout=TIMEOUT_SECONDS)
        running = [thread.name for thread in self._threads if thread.is_alive()]
        if running:
            raise AssertionError(f"the solve threads {running} were still running at teardown")


@dataclass(frozen=True)
class _Scripted:
    client: TestClient
    solver: _ScriptedSolver
    run_store: DurableRunStore

    def submit(self) -> str:
        response = post(self.client, f"{network_url()}/runs")
        assert response.status_code == 202, response.text
        run_id: str = response.json()["id"]
        return run_id

    def read_log(self, run_id: str) -> dict[str, Any]:
        response = get(self.client, f"/api/runs/{run_id}/log")
        assert response.status_code == 200, response.text
        page: dict[str, Any] = response.json()
        return page


@pytest.fixture
def scripted(run_store: DurableRunStore) -> Iterator[_Scripted]:
    solver = _ScriptedSolver()
    executor = _ThreadedExecutor()
    store = build_configured_object_store()
    solvers = SolverRegistry(SolverDependencies(store))
    solvers.add_solver(solver)
    runner = Runner(
        run_store=run_store,
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        solvers=solvers,
        executor=executor,
        handover=HandoverSpace(store, build_solved_network_writer(get_config(StorageConfig))),
    )
    executor.bind(runner.worker)
    with ExitStack() as stack:
        set_runner(stack.enter_context(pytest.MonkeyPatch.context()), runner)
        client = build_client(stack)
        # Registered after the client, so the solve ends before the app shuts down.
        stack.callback(executor.join)
        stack.callback(solver.release)
        store_dispatch_network(client)
        yield _Scripted(client, solver, run_store)


def _list_lines(page: dict[str, Any]) -> list[tuple[str, str]]:
    sequence = [line["seq"] for line in page["lines"]]
    assert sequence == sorted(set(sequence)), page
    return [(line["source"], line["text"]) for line in page["lines"]]


def test_the_lines_are_served_while_the_run_is_running(scripted: _Scripted) -> None:
    # Arrange
    run_id = scripted.submit()
    scripted.solver.write("Running HiGHS", "Coefficient ranges", "Presolving model")

    # Act
    page = scripted.read_log(run_id)

    # Assert
    assert get(scripted.client, f"/api/runs/{run_id}").json()["status"] == "running"
    assert _list_lines(page) == [
        ("solver", "Running HiGHS"),
        ("solver", "Coefficient ranges"),
        ("solver", "Presolving model"),
    ]
    assert page["complete"] is False, page
    job_id = scripted.run_store.get_latest_job(run_id).job_id
    assert (page["attempt"]["job_id"], page["attempt"]["attempt"]) == (job_id, 1), page


def test_before_the_solver_writes_the_log_is_empty_and_names_no_attempt_and_no_cursor(
    scripted: _Scripted,
) -> None:
    # Arrange
    run_id = scripted.submit()

    # Act
    page = scripted.read_log(run_id)

    # Assert
    assert page["lines"] == [], page
    assert (page["attempt"], page["next_after"], page["complete"]) == (None, None, False), page


def test_a_line_the_solver_writes_after_its_run_is_cancelled_is_not_kept(
    scripted: _Scripted,
) -> None:
    # Arrange
    run_id = scripted.submit()
    scripted.solver.write("Running HiGHS")
    cancelled = post(scripted.client, f"/api/runs/{run_id}/cancel")
    scripted.solver.write("Iteration 1")

    # Act
    page = scripted.read_log(run_id)

    # Assert
    assert cancelled.status_code == 202, cancelled.text
    assert _list_lines(page) == [("solver", "Running HiGHS")]
    assert page["complete"] is True, page


def test_a_recovered_attempt_starts_its_log_again(scripted: _Scripted) -> None:
    # Arrange
    run_id = scripted.submit()
    scripted.solver.write("first try")
    scripted.solver.crash()
    scripted.solver.write("second try")

    # Act
    page = scripted.read_log(run_id)

    # Assert
    lines = _list_lines(page)
    assert [source for source, _ in lines] == ["conductor", "solver"], page
    assert lines[1] == ("solver", "second try"), page
    job_id = scripted.run_store.get_latest_job(run_id).job_id
    assert page["attempt"] == {"job_id": job_id, "attempt": 1, "restart": 1}, page
