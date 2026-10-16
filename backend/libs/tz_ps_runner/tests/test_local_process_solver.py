"""LocalProcessSolver against stand-in solves from
``tz_ps_testing.solve_process_stand_ins``, so no framework is needed."""

from __future__ import annotations

import dataclasses
import functools
import pickle
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path

import pytest
from tz_ps_models import FailureReason, LogLine, LogSource, ObjectKey, SolveOptions
from tz_ps_ports import (
    NetworkHandover,
    SolveCancelledError,
    SolveError,
    SolveRequest,
    TransientSolveError,
)
from tz_ps_runner import LocalProcessSolver, SolveProcessSettings, discard_left_solve_directories
from tz_ps_runner.local_process_solver import SolveProcessTarget
from tz_ps_testing import solve_process_stand_ins as stand_ins
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solve_process_parent import HEARTBEAT

_POLL_SECONDS = 0.01
_WAIT_SECONDS = 10.0
_TIMEOUT_SECONDS = 60.0
_QUIET_SECONDS = 1.0


class _Inner:
    framework = "pypsa"

    def __init__(self, *, is_provisioned: bool = True) -> None:
        self._is_provisioned = is_provisioned

    def is_provisioned(self) -> bool:
        return self._is_provisioned

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("the inner solver must not solve in this process")


_NARROWED = SolveOptions()


class _NarrowingInner(_Inner):
    def build_solve_options(self, declared: SolveOptions) -> SolveOptions:
        return _NARROWED


class _KeptLog:
    def __init__(self) -> None:
        self.lines: list[LogLine] = []
        self.received = threading.Event()

    def write(self, lines: Sequence[LogLine]) -> None:
        self.lines.extend(lines)
        self.received.set()


def _solver(
    tmp_path: Path, target: SolveProcessTarget, inner: _Inner | None = None
) -> LocalProcessSolver:
    return LocalProcessSolver(
        inner or _Inner(), SolveProcessSettings(target, tmp_path / "work", _POLL_SECONDS)
    )


def _handover(name: str) -> NetworkHandover:
    return NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
    )


def _request(log: _KeptLog | None = None) -> SolveRequest:
    return SolveRequest(
        solve_id="run-1",
        params={"time_limit": 60},
        input_handover=_handover("input"),
        output_handover=_handover("output"),
        log=log or _KeptLog(),
    )


def test_a_solved_process_answers_the_output_handover(tmp_path: Path) -> None:
    request = _request()

    handover = _solver(tmp_path, stand_ins.respond_solved).solve(request)

    assert handover is request.output_handover


def test_the_process_is_given_the_request_and_a_directory_of_its_own(tmp_path: Path) -> None:
    # Arrange
    kept = tmp_path / "kept.pickle"
    request = _request()

    # Act
    _solver(tmp_path, functools.partial(stand_ins.keep_the_request, kept)).solve(request)

    # Assert
    given, directory = pickle.loads(kept.read_bytes())
    assert given == request.build_record("pypsa")
    assert directory.parent == tmp_path / "work"


@pytest.mark.parametrize(
    ("reason", "detail"),
    [
        (FailureReason.INFEASIBLE, "pypsa solve warning: infeasible"),
        (FailureReason.OUT_OF_MEMORY, "the solve went over its memory limit of 3.5 GiB"),
    ],
)
def test_a_solve_error_in_the_process_is_raised_with_its_reason(
    tmp_path: Path, reason: FailureReason, detail: str
) -> None:
    target = functools.partial(stand_ins.respond_with_a_solve_error, reason, detail)

    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, target).solve(_request())

    assert (raised.value.reason, raised.value.detail) == (reason, detail)


def test_a_transient_solve_error_in_the_process_is_raised_as_transient(tmp_path: Path) -> None:
    target = functools.partial(
        stand_ins.respond_with_a_transient_solve_error, "the object store did not answer"
    )

    with pytest.raises(TransientSolveError, match="the object store did not answer"):
        _solver(tmp_path, target).solve(_request())


def test_a_process_that_sends_no_response_is_a_solver_error_naming_its_exit_code(
    tmp_path: Path,
) -> None:
    target = functools.partial(stand_ins.exit_without_a_response, 7)

    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, target).solve(_request())

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.SOLVER_ERROR,
        "the solve process exited with code 7 and sent no response",
    )


def test_the_log_is_passed_on_while_the_process_still_runs(tmp_path: Path) -> None:
    # Arrange: the process ends only once the line it wrote has reached the log.
    release = tmp_path / "release"
    log = _KeptLog()
    threading.Thread(target=_release_on_first_line, args=(log, release), daemon=True).start()
    target = functools.partial(stand_ins.write_a_line_then_wait_for, release)

    # Act
    _solver(tmp_path, target).solve(_request(log))

    # Assert
    assert [(line.source, line.text) for line in log.lines] == [(LogSource.SOLVER, "Running HiGHS")]


def _release_on_first_line(log: _KeptLog, release: Path) -> None:
    if log.received.wait(_WAIT_SECONDS):
        release.touch()


def test_every_line_written_before_the_response_is_passed_on(tmp_path: Path) -> None:
    log = _KeptLog()

    _solver(tmp_path, functools.partial(stand_ins.write_lines, ("one", "two"))).solve(_request(log))

    assert [line.text for line in log.lines] == ["one", "two"]


def test_the_parent_watch_runs_before_the_solve_starts(tmp_path: Path) -> None:
    request = _request()

    handover = _solver(tmp_path, stand_ins.report_the_parent_watch).solve(request)

    assert handover is request.output_handover


def test_the_solve_directory_is_removed_when_the_solve_ends(tmp_path: Path) -> None:
    _solver(tmp_path, stand_ins.respond_solved).solve(_request())

    assert list((tmp_path / "work").iterdir()) == []


def test_the_solve_directory_is_removed_when_the_solve_fails(tmp_path: Path) -> None:
    with pytest.raises(SolveError):
        _solver(tmp_path, functools.partial(stand_ins.exit_without_a_response, 1)).solve(_request())

    assert list((tmp_path / "work").iterdir()) == []


def test_provisioning_is_the_inner_solvers(tmp_path: Path) -> None:
    solver = _solver(tmp_path, stand_ins.respond_solved, _Inner(is_provisioned=False))

    assert (solver.framework, solver.is_provisioned()) == ("pypsa", False)


def test_the_options_are_the_inner_solvers(tmp_path: Path) -> None:
    declared = SolveOptions()
    narrowing = _solver(tmp_path, stand_ins.respond_solved, _NarrowingInner())
    plain = _solver(tmp_path, stand_ins.respond_solved, _Inner())

    assert narrowing.build_solve_options(declared) is _NARROWED
    assert plain.build_solve_options(declared) is declared


def test_left_solve_directories_are_discarded(tmp_path: Path) -> None:
    left = tmp_path / "work" / "0123abcd"
    left.mkdir(parents=True)
    (left / "spilled.tmp").write_text("left by a solve")

    discard_left_solve_directories(tmp_path / "work")

    assert list((tmp_path / "work").iterdir()) == []


def test_discarding_from_a_directory_that_does_not_exist_does_nothing(tmp_path: Path) -> None:
    discard_left_solve_directories(tmp_path / "absent")

    assert not (tmp_path / "absent").exists()


def test_the_solve_process_exits_when_the_process_that_started_it_is_killed(
    tmp_path: Path,
) -> None:
    # Arrange
    heartbeat = tmp_path / HEARTBEAT
    parent = subprocess.Popen(
        [sys.executable, "-m", "tz_ps_testing.solve_process_parent", str(tmp_path)]
    )
    try:
        _wait_until(heartbeat.exists)

        # Act
        parent.kill()
        parent.wait(timeout=_TIMEOUT_SECONDS)

        # Assert
        _wait_until(lambda: _stops_growing(heartbeat))
    finally:
        parent.kill()


def _stops_growing(path: Path) -> bool:
    before = path.stat().st_size
    time.sleep(_QUIET_SECONDS)
    return path.stat().st_size == before


def _wait_until(condition: Callable[[], bool]) -> None:
    deadline = time.monotonic() + _TIMEOUT_SECONDS
    while not condition():
        assert time.monotonic() < deadline, "the condition never held"
        time.sleep(0.05)


class _CancelledOnceStarted:
    """Answers True once the process has written its first beat."""

    def __init__(self, heartbeat: Path) -> None:
        self._heartbeat = heartbeat

    def is_cancelled(self) -> bool:
        return self._heartbeat.exists()


def test_a_cancelled_solve_kills_its_process_and_raises(tmp_path: Path) -> None:
    # Arrange
    heartbeat = tmp_path / "heartbeat"
    request = dataclasses.replace(_request(), cancellation=_CancelledOnceStarted(heartbeat))

    # Act
    with pytest.raises(SolveCancelledError):
        _solver(tmp_path, functools.partial(stand_ins.beat_into, heartbeat)).solve(request)

    # Assert
    size = heartbeat.stat().st_size
    time.sleep(_QUIET_SECONDS)
    assert heartbeat.stat().st_size == size


def test_a_solve_nobody_cancels_runs_to_its_end(tmp_path: Path) -> None:
    request = _request()

    assert _solver(tmp_path, stand_ins.respond_solved).solve(request) is request.output_handover
