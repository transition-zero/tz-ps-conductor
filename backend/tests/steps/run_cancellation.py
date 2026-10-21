from __future__ import annotations

import functools
import sys
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path

import pytest
from httpx import Response
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import StorageConfig, build_run_store
from tz_ps_models import OBJECTIVE, FailureReason, JobStatus, NetworkRef, NetworkStatus
from tz_ps_ports import NetworkHandover, SolveError, SolveRequest, SolveTask
from tz_ps_runner import (
    HandoverSpace,
    LocalProcessSolver,
    PreparedSolveFactory,
    Runner,
    SolveProcessSettings,
    SolveRun,
)
from tz_ps_testing import solve_process_stand_ins as stand_ins
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

from tests.conftest import StubFramework
from tests.steps.api_client import build_client, poll_until_terminal, post
from tests.steps.api_lifecycle import LifecycleContext
from tests.steps.attachments import AttachmentsContext
from tests.steps.solve_preflight import (
    STUB_FRAMEWORK,
    TIMEOUT_SECONDS,
    StubRunContext,
    build_stub_network,
    get_outcome,
    get_runner_of,
    load_network,
    read_current_status,
    register,
    save_and_count,
    start_composer_with,
    submit_and_wait,
)
from tz_ps_composer import dependencies
from tz_ps_composer.dependencies import get_config, get_warehouse
from tz_ps_composer.network import Network
from tz_ps_composer.project import Project

GRACE_SECONDS = 2.0
_QUIET_SECONDS = 0.5
_HEARTBEAT = "heartbeat"


class CancellableSolver:
    """Blocks until its request's cancelled event is set, then raises a cancelled
    SolveError, as a solver that watches the event does."""

    framework = STUB_FRAMEWORK

    def __init__(self) -> None:
        self.entered = threading.Event()
        self.saw_the_cancel = threading.Event()

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.entered.set()
        if not request.cancelled.wait(TIMEOUT_SECONDS):
            raise SolveError(FailureReason.SOLVER_ERROR, "the run was never cancelled")
        self.saw_the_cancel.set()
        raise SolveError(FailureReason.CANCELLED, "the run was cancelled")


class _SolvesInItsProcess:
    framework = STUB_FRAMEWORK

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("the solve runs in the solve process")


class HoldingExecutor:
    """Holds every job it is given until ``release`` runs its steps in the order the
    durable workflow runs them, so a test can act while a job is queued."""

    def __init__(self) -> None:
        self.held: list[tuple[str, NetworkRef, Mapping[str, object]]] = []
        self.runner: Runner | None = None

    def submit_solve(self, job_id: str, network: NetworkRef, params: Mapping[str, object]) -> None:
        self.held.append((job_id, network, params))

    def cancel_solve(self, job_id: str) -> None:
        assert self.runner is not None
        self.runner.worker.cancel(job_id)

    def release(self) -> None:
        assert self.runner is not None
        worker = self.runner.worker
        for job_id, network, params in self.held:
            attempt = worker.solve(SolveTask(job_id, network, params, 1))
            worker.record_outcome(job_id, worker.publish(job_id, attempt))
        self.held.clear()


@dataclass
class CancellationContext:
    state: Path
    solver: CancellableSolver = field(default_factory=CancellableSolver)
    held: HoldingExecutor | None = None
    cancelled_at: float = 0.0
    outcome_at: float = 0.0
    published: Network | None = None
    response: Response | None = None


@pytest.fixture
def cancellation_context(tmp_path: Path) -> CancellationContext:
    state = tmp_path / "solve-state"
    state.mkdir()
    return CancellationContext(state=state)


def _wait_until(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + TIMEOUT_SECONDS
    while not condition():
        assert time.monotonic() < deadline, "the condition never held"
        time.sleep(0.02)


def _is_still(path: Path) -> bool:
    before = path.stat().st_size
    time.sleep(_QUIET_SECONDS)
    return path.stat().st_size == before


def _start_a_run_in_a_solve_process(
    stub_run_context: StubRunContext,
    cancellation_context: CancellationContext,
    monkeypatch: pytest.MonkeyPatch,
    build_prepared_solve: PreparedSolveFactory,
) -> None:
    settings = SolveProcessSettings(
        build_prepared_solve,
        cancellation_context.state / "solve-processes",
        stand_ins.ROOMY_MEMORY_LIMIT_BYTES,
        grace_seconds=GRACE_SECONDS,
    )
    stub_run_context.solvers.add_solver(LocalProcessSolver(_SolvesInItsProcess(), settings))
    _start_a_run(stub_run_context, monkeypatch)
    _wait_until((cancellation_context.state / _HEARTBEAT).exists)


def _start_a_run(stub_run_context: StubRunContext, monkeypatch: pytest.MonkeyPatch) -> None:
    start_composer_with(stub_run_context.solvers, monkeypatch)
    register(StubFramework(STUB_FRAMEWORK), monkeypatch)
    build_stub_network(stub_run_context)
    save_and_count(stub_run_context)
    stub_run_context.run_id = load_network().solve().run_id


def _get_run_id(stub_run_context: StubRunContext) -> str:
    assert stub_run_context.run_id is not None
    return stub_run_context.run_id


# -- Given -------------------------------------------------------------------


@given("a run of a network in progress in a solve process that does not end on its own")
def _(
    stub_run_context: StubRunContext,
    cancellation_context: CancellationContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _start_a_run_in_a_solve_process(
        stub_run_context,
        cancellation_context,
        monkeypatch,
        functools.partial(stand_ins.record_a_beat_and_the_directory, cancellation_context.state),
    )


@given(
    parsers.re(
        r"a run in progress in a solve process that has started a child process "
        r"(?P<child>of its own|which ignores SIGTERM)$"
    )
)
def _(
    stub_run_context: StubRunContext,
    cancellation_context: CancellationContext,
    monkeypatch: pytest.MonkeyPatch,
    child: str,
) -> None:
    on_sigterm = "end"
    if child == "which ignores SIGTERM":
        if sys.platform == "win32":
            pytest.skip("Windows terminates the job at once, with no SIGTERM to ignore")
        on_sigterm = "ignore"
    _start_a_run_in_a_solve_process(
        stub_run_context,
        cancellation_context,
        monkeypatch,
        functools.partial(
            stand_ins.start_a_child_then_beat, cancellation_context.state, on_sigterm
        ),
    )
    _wait_until((cancellation_context.state / stand_ins.CHILD_HEARTBEAT).exists)


@given(
    "a stub solver that blocks in solve until its request's cancelled event is set, and then "
    "raises a cancelled SolveError"
)
def _(stub_run_context: StubRunContext, cancellation_context: CancellationContext) -> None:
    stub_run_context.solvers.add_solver(cancellation_context.solver)


@given("a run of a network in progress on that solver")
def _(
    stub_run_context: StubRunContext,
    cancellation_context: CancellationContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _start_a_run(stub_run_context, monkeypatch)
    assert cancellation_context.solver.entered.wait(TIMEOUT_SECONDS)


@given(
    "a run of it in progress on a stub solver that ends when its request's cancelled event is set"
)
def _(
    stub_run_context: StubRunContext,
    cancellation_context: CancellationContext,
    attachments_context: AttachmentsContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    network = attachments_context.network
    assert network is not None
    stub_run_context.solvers.add_solver(cancellation_context.solver)
    start_composer_with(stub_run_context.solvers, monkeypatch)
    stored = Project.get(network.project_name).get_network(network.name)
    stub_run_context.run_id = stored.solve().run_id
    assert cancellation_context.solver.entered.wait(TIMEOUT_SECONDS)


@given("a run of a network on a stub solver that has succeeded")
def _(stub_run_context: StubRunContext, monkeypatch: pytest.MonkeyPatch) -> None:
    stub_run_context.solvers.add_solver(stub_run_context.solver)
    start_composer_with(stub_run_context.solvers, monkeypatch)
    register(StubFramework(STUB_FRAMEWORK), monkeypatch)
    build_stub_network(stub_run_context)
    save_and_count(stub_run_context)
    submit_and_wait(stub_run_context)
    assert get_outcome(stub_run_context).is_success


@given("a run of a network on a stub solver, submitted and not yet started")
def _(
    stub_run_context: StubRunContext,
    cancellation_context: CancellationContext,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stub_run_context.solvers.add_solver(stub_run_context.solver)
    start_composer_with(stub_run_context.solvers, monkeypatch)
    register(StubFramework(STUB_FRAMEWORK), monkeypatch)
    build_stub_network(stub_run_context)
    save_and_count(stub_run_context)
    held = HoldingExecutor()
    runner = Runner(
        run_store=build_run_store(get_config(StorageConfig)),
        networks=get_warehouse().networks,
        projects=get_warehouse().projects,
        executor=held,
        handover=HandoverSpace(InMemoryObjectStore()),
        solvers=stub_run_context.solvers,
    )
    held.runner = runner
    cancellation_context.held = held
    stub_run_context.runner = runner
    stub_run_context.run_id = load_network().solve(runner=runner).run_id
    assert runner.get_status(stub_run_context.run_id) is JobStatus.SUBMITTED


# -- When --------------------------------------------------------------------


@when("the modeller cancels the run")
def _(
    stub_run_context: StubRunContext,
    cancellation_context: CancellationContext,
    attachments_context: AttachmentsContext,
) -> None:
    runner = get_runner_of(stub_run_context)
    run_id = _get_run_id(stub_run_context)
    cancellation_context.cancelled_at = time.monotonic()
    SolveRun(run_id, runner).cancel()
    if cancellation_context.held is not None:
        cancellation_context.held.release()
    runner.build_attempt_completion(run_id).future.result(timeout=TIMEOUT_SECONDS)
    cancellation_context.outcome_at = time.monotonic()
    output = runner.runs.get(run_id).output_version_id
    network = attachments_context.network or stub_run_context.network
    if output is not None and network is not None:
        cancellation_context.published = Project.get(network.project_name).get_network(
            network.name, version_id=output
        )
        attachments_context.result = cancellation_context.published


@when("the runner is stopped")
def _() -> None:
    dependencies.stop_runner()


# -- Then --------------------------------------------------------------------


@then("the stub solver sees the cancelled event set")
def _(cancellation_context: CancellationContext) -> None:
    assert cancellation_context.solver.saw_the_cancel.is_set()


@then(parsers.parse('the run\'s status is "cancelled" and its failure reason is "cancelled"'))
def _(stub_run_context: StubRunContext) -> None:
    outcome = get_outcome(stub_run_context)
    assert outcome.failure_reason is FailureReason.CANCELLED, outcome
    status = get_runner_of(stub_run_context).get_status(_get_run_id(stub_run_context))
    assert status is JobStatus.FAILED


@then('the run\'s status is "cancelled"')
def _(stub_run_context: StubRunContext) -> None:
    assert get_outcome(stub_run_context).failure_reason is FailureReason.CANCELLED


@then(parsers.parse('the network\'s status is "{status}"'))
def _(status: str) -> None:
    assert read_current_status() is NetworkStatus(status)


@then('the run\'s status is still "succeeded"')
def _(stub_run_context: StubRunContext) -> None:
    runner = get_runner_of(stub_run_context)
    assert runner.get_status(_get_run_id(stub_run_context)) is JobStatus.SUCCEEDED
    assert get_outcome(stub_run_context).is_success


@then("the version published from the run still reads back its results")
def _(stub_run_context: StubRunContext) -> None:
    result = get_runner_of(stub_run_context).get_result(_get_run_id(stub_run_context))
    assert result.attribute(OBJECTIVE) == 1.0


@then("the solve process is no longer running within the grace period")
def _(cancellation_context: CancellationContext) -> None:
    assert cancellation_context.outcome_at - cancellation_context.cancelled_at < GRACE_SECONDS
    assert _is_still(cancellation_context.state / _HEARTBEAT)


@then("the solve's directory no longer exists")
def _(cancellation_context: CancellationContext) -> None:
    directory = Path((cancellation_context.state / stand_ins.SOLVE_DIRECTORY).read_text())
    assert directory.name
    assert not directory.exists()


@then("the solve process and its child are no longer running within the grace period")
def _(cancellation_context: CancellationContext) -> None:
    assert cancellation_context.outcome_at - cancellation_context.cancelled_at < GRACE_SECONDS
    assert _is_still(cancellation_context.state / _HEARTBEAT)
    assert _is_still(cancellation_context.state / stand_ins.CHILD_HEARTBEAT)


@then("the child process is no longer running once the grace period has passed")
def _(cancellation_context: CancellationContext) -> None:
    waited = cancellation_context.outcome_at - cancellation_context.cancelled_at
    # The child outlives SIGTERM, so the cancel waits out the grace before it kills.
    assert waited >= GRACE_SECONDS * 0.9, waited
    assert _is_still(cancellation_context.state / stand_ins.CHILD_HEARTBEAT)


@then("the solve process is no longer running when the stop returns")
def _(cancellation_context: CancellationContext) -> None:
    assert _is_still(cancellation_context.state / _HEARTBEAT)


@then("the run has no recorded outcome")
def _(stub_run_context: StubRunContext) -> None:
    # Long enough for a step the stop left running to record, had it been able to.
    time.sleep(1.0)
    job = build_run_store(get_config(StorageConfig)).get_latest_job(_get_run_id(stub_run_context))
    assert job.outcome is None, job.outcome


# -- Over HTTP ---------------------------------------------------------------


@when("a client sends POST /runs/{id}:cancel for the run")
def _(
    stub_run_context: StubRunContext,
    cancellation_context: CancellationContext,
    lifecycle_context: LifecycleContext,
) -> None:
    client = build_client(lifecycle_context.stack)
    lifecycle_context.client = client
    cancellation_context.response = post(
        client, f"/api/runs/{_get_run_id(stub_run_context)}:cancel"
    )


@then("the response has a 2xx status")
def _(cancellation_context: CancellationContext) -> None:
    response = cancellation_context.response
    assert response is not None
    assert 200 <= response.status_code < 300, response.text


@then(
    parsers.parse(
        'GET /runs/{{id}} answers the status "{status}" and the failure reason "{reason}"'
    )
)
def _(
    stub_run_context: StubRunContext,
    lifecycle_context: LifecycleContext,
    status: str,
    reason: str,
) -> None:
    assert lifecycle_context.client is not None
    body = poll_until_terminal(lifecycle_context.client, _get_run_id(stub_run_context)).json()
    assert body["status"] == status, body
    assert body["failure_reason"] == reason, body
