from __future__ import annotations

import functools
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

import pytest
from pytest_bdd import given, parsers, then, when
from tz_ps_datawarehouse import StorageConfig, build_run_store
from tz_ps_models import JobStatus, NetworkStatus
from tz_ps_ports import NetworkHandover, SolveCancelledError, SolveRequest
from tz_ps_runner import LocalProcessSolver, PreparedSolveFactory, SolveProcessSettings, SolveRun
from tz_ps_testing import solve_process_stand_ins as stand_ins

from tests.conftest import StubFramework
from tests.steps.solve_preflight import (
    STUB_FRAMEWORK,
    StubRunContext,
    build_stub_network,
    get_runner_of,
    load_network,
    read_current_status,
    register,
    save_and_count,
    start_composer_with,
)
from tests.support.waits import stops_growing, wait_until
from tz_ps_composer import dependencies
from tz_ps_composer.dependencies import get_config

GRACE_SECONDS = 2.0
_CANCEL_POLL_SECONDS = 0.05
_QUIET_SECONDS = 0.5
_HEARTBEAT = "heartbeat"


class CancellableSolver:
    """Blocks until its request's cancellation answers true, then raises
    SolveCancelledError, as a solver that asks the cancellation does."""

    framework = STUB_FRAMEWORK

    def __init__(self) -> None:
        self.entered = threading.Event()
        self.saw_the_cancel = threading.Event()

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        self.entered.set()
        wait_until(request.cancellation.is_cancelled, "the cancel")
        self.saw_the_cancel.set()
        raise SolveCancelledError


class _SolvesInItsProcess:
    framework = STUB_FRAMEWORK

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("the solve runs in the solve process")


@dataclass
class CancellationContext:
    state: Path
    solver: CancellableSolver = field(default_factory=CancellableSolver)
    cancelled_at: float = 0.0


@pytest.fixture
def cancellation_context(tmp_path: Path) -> CancellationContext:
    state = tmp_path / "solve-state"
    state.mkdir()
    return CancellationContext(state=state)


class _Growth:
    def __init__(self, path: Path) -> None:
        self._path = path
        self._size = path.stat().st_size
        self.changed_at = time.monotonic()

    def has_stopped(self) -> bool:
        size = self._path.stat().st_size
        now = time.monotonic()
        if size != self._size:
            self._size = size
            self.changed_at = now
        return now - self.changed_at >= _QUIET_SECONDS


def _wait_until_still(path: Path) -> float:
    """When ``path`` last grew, once it has stopped growing."""
    growth = _Growth(path)
    wait_until(growth.has_stopped, f"{path.name} to stop growing")
    return growth.changed_at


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
        _CANCEL_POLL_SECONDS,
        grace_seconds=GRACE_SECONDS,
    )
    stub_run_context.solvers.add_solver(LocalProcessSolver(_SolvesInItsProcess(), settings))
    _start_a_run(stub_run_context, monkeypatch)
    wait_until((cancellation_context.state / _HEARTBEAT).exists)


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
    wait_until((cancellation_context.state / stand_ins.CHILD_HEARTBEAT).exists)


@given(
    "a stub solver that blocks in solve until its request's cancellation answers true, and "
    "then raises SolveCancelledError"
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
    wait_until(cancellation_context.solver.entered.is_set, "the solve to start")


# -- When --------------------------------------------------------------------


@when("the modeller cancels the run")
def _(stub_run_context: StubRunContext, cancellation_context: CancellationContext) -> None:
    cancellation_context.cancelled_at = time.monotonic()
    SolveRun(_get_run_id(stub_run_context), get_runner_of(stub_run_context)).cancel()


@when("the runner is stopped")
def _() -> None:
    dependencies.stop_runner()


# -- Then --------------------------------------------------------------------


@then("the stub solver sees the cancellation")
def _(cancellation_context: CancellationContext) -> None:
    wait_until(cancellation_context.solver.saw_the_cancel.is_set, "the solver to see the cancel")


@then('the run\'s status is "cancelled"')
def _(stub_run_context: StubRunContext) -> None:
    status = get_runner_of(stub_run_context).get_status(_get_run_id(stub_run_context))
    assert status is JobStatus.CANCELLED


@then(parsers.parse('the network\'s status is "{status}"'))
def _(status: str) -> None:
    assert read_current_status() is NetworkStatus(status)


@then("the solve process is no longer running within the grace period")
def _(cancellation_context: CancellationContext) -> None:
    stopped_at = _wait_until_still(cancellation_context.state / _HEARTBEAT)
    assert stopped_at - cancellation_context.cancelled_at < GRACE_SECONDS


@then("the solve's directory no longer exists")
def _(cancellation_context: CancellationContext) -> None:
    directory = Path((cancellation_context.state / stand_ins.SOLVE_DIRECTORY).read_text())
    assert directory.name
    wait_until(lambda: not directory.exists(), "the solve's directory to go")


@then("the solve process and its child are no longer running within the grace period")
def _(cancellation_context: CancellationContext) -> None:
    for heartbeat in (_HEARTBEAT, stand_ins.CHILD_HEARTBEAT):
        stopped_at = _wait_until_still(cancellation_context.state / heartbeat)
        assert stopped_at - cancellation_context.cancelled_at < GRACE_SECONDS, heartbeat


@then("the child process is no longer running once the grace period has passed")
def _(cancellation_context: CancellationContext) -> None:
    stopped_at = _wait_until_still(cancellation_context.state / stand_ins.CHILD_HEARTBEAT)
    # The child outlives SIGTERM, so the cancel waits out the grace before it kills.
    waited = stopped_at - cancellation_context.cancelled_at
    assert waited >= GRACE_SECONDS * 0.9, waited


@then("the solve process is no longer running when the stop returns")
def _(cancellation_context: CancellationContext) -> None:
    assert stops_growing(cancellation_context.state / _HEARTBEAT)


@then("the run has no recorded outcome")
def _(stub_run_context: StubRunContext) -> None:
    # Long enough for a step the stop left running to record, had it been able to.
    time.sleep(1.0)
    job = build_run_store(get_config(StorageConfig)).get_latest_job(_get_run_id(stub_run_context))
    assert job.outcome is None, job.outcome
