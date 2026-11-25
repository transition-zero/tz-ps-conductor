from __future__ import annotations

import queue
import re
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import DurableRunStore, StorageConfig, build_solved_network_writer
from tz_ps_http.routes import get_runner_dependency
from tz_ps_models import FailureReason, LogLine, LogSource, RunInput, RunTarget
from tz_ps_ports import (
    NetworkHandover,
    SolveAttempt,
    SolveError,
    SolverDependencies,
    SolveRequest,
    SolveTask,
)
from tz_ps_runner import HandoverSpace, LocalSolveWorker, Runner, SolverRegistry

from tests.steps.api_client import FRAMEWORK, build_client, get
from tests.steps.api_lifecycle import (
    LifecycleContext,
    _body,
    _client,
    _object_store,
    _with_output,
)
from tz_ps_conductor.dependencies import get_config, get_warehouse

_WAIT_SECONDS = 10

Order = Callable[[SolveRequest], NetworkHandover | None]


def _finish(request: SolveRequest) -> NetworkHandover:
    return _with_output("gas", "30")(request.output_handover)


class _Crash(BaseException):
    """Leaves the worker the way a killed process does, recording nothing."""


class _ScriptedSolver:
    """Does one order at a time, and answers each only once it is carried out, so a
    scenario reads the log knowing what has been written."""

    framework = FRAMEWORK

    def __init__(self) -> None:
        self._orders: queue.Queue[Order] = queue.Queue()
        self._done: queue.Queue[None] = queue.Queue()

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        while True:
            order = self._orders.get(timeout=_WAIT_SECONDS)
            try:
                solved = order(request)
            finally:
                self._done.put(None)
            if solved is not None:
                return solved

    def tell(self, order: Order) -> None:
        self._orders.put(order)
        self._done.get(timeout=_WAIT_SECONDS)

    def release(self) -> None:
        self._orders.put(_finish)


class _ThreadedExecutor:
    def __init__(self) -> None:
        self._worker: LocalSolveWorker | None = None
        self._threads: list[threading.Thread] = []

    def bind(self, worker: LocalSolveWorker) -> None:
        self._worker = worker

    def discard_solve(self, job_id: str) -> None:
        pass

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
        while True:
            try:
                return worker.solve(task)
            except _Crash:
                continue

    def join(self) -> None:
        for thread in self._threads:
            thread.join(timeout=_WAIT_SECONDS)


@dataclass
class RunLogContext:
    solver: _ScriptedSolver = field(default_factory=_ScriptedSolver)
    cursor: int | None = None
    previous_cursor: int | None = None


@pytest.fixture
def run_log_context() -> RunLogContext:
    return RunLogContext()


def _build_runner(
    run_store: DurableRunStore, solver: _ScriptedSolver, executor: _ThreadedExecutor
) -> Runner:
    store = _object_store()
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
    return runner


def _texts(quoted: str) -> list[str]:
    return re.findall(r'"([^"]*)"', quoted)


def _page(context: LifecycleContext) -> dict[str, Any]:
    page: dict[str, Any] = _body(context)
    return page


@given("a running API whose solver waits to be told what to write")
def _(
    lifecycle_context: LifecycleContext,
    run_log_context: RunLogContext,
    run_store: DurableRunStore,
) -> None:
    executor = _ThreadedExecutor()
    runner = _build_runner(run_store, run_log_context.solver, executor)
    lifecycle_context.client = build_client(
        lifecycle_context.stack, {get_runner_dependency: lambda: runner}
    )
    # Registered after the client, so the solve ends before the app shuts down.
    lifecycle_context.stack.callback(executor.join)
    lifecycle_context.stack.callback(run_log_context.solver.release)


@when(parsers.re(r"the solver writes (?P<quoted>\".*\")"))
def _(run_log_context: RunLogContext, quoted: str) -> None:
    lines = [
        LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text=text) for text in _texts(quoted)
    ]

    def _write(request: SolveRequest) -> None:
        request.log.write(lines)

    run_log_context.solver.tell(_write)


@when("the solver finishes")
def _(run_log_context: RunLogContext) -> None:
    run_log_context.solver.tell(_finish)


@when(parsers.parse('the solver refuses the model as "{reason}"'))
def _(run_log_context: RunLogContext, reason: str) -> None:
    def _refuse(request: SolveRequest) -> None:
        raise SolveError(FailureReason(reason), detail="no feasible dispatch")

    run_log_context.solver.tell(_refuse)


@when("the solver crashes")
def _(run_log_context: RunLogContext) -> None:
    def _crash(request: SolveRequest) -> None:
        raise _Crash

    run_log_context.solver.tell(_crash)


def _read(lifecycle_context: LifecycleContext, run_log_context: RunLogContext, query: str) -> None:
    url = f"/api/runs/{lifecycle_context.run_id}/log"
    lifecycle_context.response = get(_client(lifecycle_context), f"{url}?{query}" if query else url)
    if lifecycle_context.response.status_code == 200:
        run_log_context.previous_cursor = run_log_context.cursor
        run_log_context.cursor = _page(lifecycle_context)["next_after"]


@when("the run's log is read")
def _(lifecycle_context: LifecycleContext, run_log_context: RunLogContext) -> None:
    _read(lifecycle_context, run_log_context, "")


@when(parsers.parse("the run's log is read {limit:d} lines at a time"))
def _(lifecycle_context: LifecycleContext, run_log_context: RunLogContext, limit: int) -> None:
    _read(lifecycle_context, run_log_context, f"limit={limit}")


@when(parsers.parse("the run's log is read from the start {limit:d} lines at a time"))
def _(lifecycle_context: LifecycleContext, run_log_context: RunLogContext, limit: int) -> None:
    _read(lifecycle_context, run_log_context, f"after=0&limit={limit}")


@when("the run's log is read from its cursor")
def _(lifecycle_context: LifecycleContext, run_log_context: RunLogContext) -> None:
    assert run_log_context.cursor is not None, "no page has given a cursor"
    _read(lifecycle_context, run_log_context, f"after={run_log_context.cursor}")


@when(parsers.parse("the run's log is read from its cursor {limit:d} lines at a time"))
def _(lifecycle_context: LifecycleContext, run_log_context: RunLogContext, limit: int) -> None:
    assert run_log_context.cursor is not None, "no page has given a cursor"
    _read(lifecycle_context, run_log_context, f"after={run_log_context.cursor}&limit={limit}")


@when(parsers.parse('the run\'s log is read with "{query}"'))
def _(lifecycle_context: LifecycleContext, run_log_context: RunLogContext, query: str) -> None:
    _read(lifecycle_context, run_log_context, query)


@when(parsers.parse('the log of run "{run_id}" is read'))
def _(lifecycle_context: LifecycleContext, run_id: str) -> None:
    lifecycle_context.response = get(_client(lifecycle_context), f"/api/runs/{run_id}/log")


@then("the run still reads as running")
def _(lifecycle_context: LifecycleContext) -> None:
    run = get(_client(lifecycle_context), f"/api/runs/{lifecycle_context.run_id}").json()
    assert run["status"] == "running", run


def _assert_lines(page: dict[str, Any], expected: list[tuple[str, str]]) -> None:
    lines = page["lines"]
    assert [(line["source"], line["text"]) for line in lines] == expected, page
    sequence = [line["seq"] for line in lines]
    assert sequence == sorted(set(sequence)), page


@then(parsers.re(r"the log holds (?P<quoted>\".*\") from the solver"))
def _(lifecycle_context: LifecycleContext, quoted: str) -> None:
    _assert_lines(_page(lifecycle_context), [("solver", text) for text in _texts(quoted)])


@then(parsers.parse('the log holds a restart note from conductor, then "{text}" from the solver'))
def _(lifecycle_context: LifecycleContext, text: str) -> None:
    page = _page(lifecycle_context)
    _assert_lines(page, [("conductor", page["lines"][0]["text"]), ("solver", text)])


@then("the log holds no line")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _page(lifecycle_context)["lines"] == [], _page(lifecycle_context)


@then("the log names no attempt and no cursor")
def _(lifecycle_context: LifecycleContext) -> None:
    page = _page(lifecycle_context)
    assert (page["attempt"], page["next_after"]) == (None, None), page


@then("the log is complete")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _page(lifecycle_context)["complete"] is True, _page(lifecycle_context)


@then("the log is not complete")
def _(lifecycle_context: LifecycleContext) -> None:
    assert _page(lifecycle_context)["complete"] is False, _page(lifecycle_context)


@then(parsers.parse("the log shows attempt {attempt:d} of the run's job"))
def _(lifecycle_context: LifecycleContext, run_store: DurableRunStore, attempt: int) -> None:
    job_id = run_store.get_latest_job(lifecycle_context.run_id).job_id
    page = _page(lifecycle_context)
    assert page["attempt"] is not None, page
    assert (page["attempt"]["job_id"], page["attempt"]["attempt"]) == (job_id, attempt), page


@then(parsers.parse("the log counts the attempt's restarts as {restart:d}"))
def _(lifecycle_context: LifecycleContext, restart: int) -> None:
    page = _page(lifecycle_context)
    assert page["attempt"] is not None, page
    assert page["attempt"]["restart"] == restart, page


@then("the log's cursor is its last line")
def _(lifecycle_context: LifecycleContext) -> None:
    page = _page(lifecycle_context)
    assert page["lines"], page
    assert page["next_after"] == page["lines"][-1]["seq"], page


@then("the log's cursor has not moved")
def _(lifecycle_context: LifecycleContext, run_log_context: RunLogContext) -> None:
    page = _page(lifecycle_context)
    assert run_log_context.previous_cursor is not None, page
    assert page["next_after"] == run_log_context.previous_cursor, page
