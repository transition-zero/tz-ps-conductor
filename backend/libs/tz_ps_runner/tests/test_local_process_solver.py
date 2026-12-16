"""LocalProcessSolver against stand-in solves from
``tz_ps_testing.solve_process_stand_ins``, so no framework is needed."""

from __future__ import annotations

import contextlib
import dataclasses
import functools
import logging
import multiprocessing
import multiprocessing.connection
import os
import pickle
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator, Sequence
from pathlib import Path
from typing import cast

import pytest
from tz_ps_models import FailureReason, LogLine, LogSource, ObjectKey
from tz_ps_models.network_export import build_unresolved_constraint_problem
from tz_ps_ports import (
    NetworkHandover,
    SolveCancelledError,
    SolveError,
    SolveErrorResponse,
    SolveRequest,
    SolveRequestRecord,
    SolverLog,
    SolveStoppedError,
    TransientSolveError,
    TransientSolveErrorResponse,
    UnwritableNetworkError,
)
from tz_ps_runner import (
    LocalProcessSolver,
    PreparedSolve,
    PreparedSolveFactory,
    SolveProcessSettings,
    discard_left_solve_directories,
    local_process_solver,
    start_solves_in_this_process,
    stop_solves_in_this_process,
)
from tz_ps_runner.local_process_solver import ProcessResponse, UnwritableNetworkResponse
from tz_ps_testing import solve_process_stand_ins as stand_ins
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore
from tz_ps_testing.solve_process_parent import HEARTBEAT

_POLL_SECONDS = 0.01
_WAIT_SECONDS = 10.0
_TIMEOUT_SECONDS = 60.0
_QUIET_SECONDS = 1.0
# Well inside the grace a child that answered gets, so only an immediate kill meets it.
_KILL_DEADLINE_SECONDS = local_process_solver._EXIT_GRACE_SECONDS / 2
_LIMIT_BYTES = 4 * 1024**3
_DUCKDB_OUT_OF_MEMORY = "DuckDB ran out of memory: Out of Memory Error: Allocation failure"


class _Inner:
    framework = "pypsa"

    def __init__(self, *, is_provisioned: bool = True) -> None:
        self._is_provisioned = is_provisioned

    def is_provisioned(self) -> bool:
        return self._is_provisioned

    def solve(self, request: SolveRequest) -> NetworkHandover:
        raise AssertionError("the inner solver must not solve in this process")


class _KeptLog:
    def __init__(self) -> None:
        self.lines: list[LogLine] = []
        self.received = threading.Event()

    def write(self, lines: Sequence[LogLine]) -> None:
        self.lines.extend(lines)
        self.received.set()

    def write_log_record(self, record: logging.LogRecord) -> None:
        pass

    def write_footprint_ceiling(self, ceiling_bytes: int) -> None:
        pass


def _solver(
    tmp_path: Path, build_prepared_solve: PreparedSolveFactory, inner: _Inner | None = None
) -> LocalProcessSolver:
    settings = SolveProcessSettings(
        build_prepared_solve, tmp_path / "work", stand_ins.ROOMY_MEMORY_LIMIT_BYTES, _POLL_SECONDS
    )
    return LocalProcessSolver(inner or _Inner(), settings)


def _handover(name: str) -> NetworkHandover:
    return NetworkHandover(
        InMemoryObjectStore(),
        topology=ObjectKey(f"{name}/topology.json"),
        series=ObjectKey(f"{name}/series.parquet"),
    )


def _request(log: _KeptLog | None = None) -> SolveRequest:
    return SolveRequest(
        method="optimize",
        solve_id="run-1",
        params={"time_limit": 60},
        input_handover=_handover("input"),
        output_handover=_handover("output"),
        log=log or _KeptLog(),
    )


def test_a_solved_process_answers_the_output_handover(tmp_path: Path) -> None:
    request = _request()

    handover = _solver(tmp_path, stand_ins.build_a_success).solve(request)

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


def test_a_solve_error_in_the_process_is_raised_with_its_reason(tmp_path: Path) -> None:
    build_prepared_solve = functools.partial(
        stand_ins.build_a_refusal, FailureReason.INFEASIBLE, "pypsa solve warning: infeasible"
    )

    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, build_prepared_solve).solve(_request())

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.INFEASIBLE,
        "pypsa solve warning: infeasible",
    )


def test_a_transient_solve_error_in_the_process_is_raised_as_transient(tmp_path: Path) -> None:
    build_prepared_solve = functools.partial(
        stand_ins.build_a_transient_failure, "the object store did not answer"
    )

    with pytest.raises(TransientSolveError, match="the object store did not answer"):
        _solver(tmp_path, build_prepared_solve).solve(_request())


def test_running_out_of_memory_in_the_process_is_raised_against_its_limit(tmp_path: Path) -> None:
    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, stand_ins.build_a_memory_error).solve(_request())

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.OUT_OF_MEMORY,
        "the solve went over its memory limit of 16.0 GiB",
    )


_SMALL_LIMIT_BYTES = 256 * 1024**2


def _solver_under_a_small_limit(
    tmp_path: Path, build_prepared_solve: PreparedSolveFactory
) -> LocalProcessSolver:
    settings = SolveProcessSettings(
        build_prepared_solve, tmp_path / "work", _SMALL_LIMIT_BYTES, _POLL_SECONDS
    )
    return LocalProcessSolver(_Inner(), settings)


@pytest.mark.skipif(sys.platform == "win32", reason="Windows counts committed memory")
def test_memory_a_solve_reserves_and_never_touches_is_not_counted_against_its_limit(
    tmp_path: Path,
) -> None:
    request = _request()
    build_prepared_solve = functools.partial(
        stand_ins.build_an_untouched_reservation, 3 * _SMALL_LIMIT_BYTES // 2
    )

    handover = _solver_under_a_small_limit(tmp_path, build_prepared_solve).solve(request)

    assert handover is request.output_handover


@pytest.mark.skipif(sys.platform == "win32", reason="Windows counts committed memory")
def test_a_solve_that_uses_more_than_its_limit_is_out_of_memory_against_the_limit(
    tmp_path: Path,
) -> None:
    build_prepared_solve = functools.partial(
        stand_ins.build_a_held_footprint, 3 * _SMALL_LIMIT_BYTES // 2, _TIMEOUT_SECONDS / 4
    )

    with pytest.raises(SolveError) as raised:
        _solver_under_a_small_limit(tmp_path, build_prepared_solve).solve(_request())

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.OUT_OF_MEMORY,
        "the solve went over its memory limit of 256.0 MiB",
    )


class _BusyOnTheFirstLine(_KeptLog):
    """Holds the parent on the first line until the solve has sent its last, so that line is
    still in the pipe when the memory watch next looks."""

    def __init__(self, last_line_sent: Path) -> None:
        super().__init__()
        self._last_line_sent = last_line_sent

    def write(self, lines: Sequence[LogLine]) -> None:
        if not self.lines:
            _wait_until(self._last_line_sent.exists)
        super().write(lines)


@pytest.mark.skipif(sys.platform == "win32", reason="Windows counts committed memory")
def test_a_solve_stopped_for_its_memory_keeps_the_log_lines_still_in_the_pipe(
    tmp_path: Path,
) -> None:
    last_line_sent = tmp_path / "last-line-sent"
    log = _BusyOnTheFirstLine(last_line_sent)
    build_prepared_solve = functools.partial(
        stand_ins.build_a_solve_that_logs_its_last_line_over_its_limit,
        3 * _SMALL_LIMIT_BYTES // 2,
        last_line_sent,
        _TIMEOUT_SECONDS / 4,
    )

    with pytest.raises(SolveError) as raised:
        _solver_under_a_small_limit(tmp_path, build_prepared_solve).solve(_request(log))

    assert raised.value.reason is FailureReason.OUT_OF_MEMORY
    assert [line.text for line in log.lines] == ["first", "last"]


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no fork")
def test_a_solve_stopped_for_its_memory_answers_while_a_descendant_holds_the_pipe(
    tmp_path: Path,
) -> None:
    descendant_pid = tmp_path / "descendant-pid"
    build_prepared_solve = functools.partial(
        stand_ins.build_a_solve_that_forks_then_goes_over_its_limit,
        3 * _SMALL_LIMIT_BYTES // 2,
        descendant_pid,
        _TIMEOUT_SECONDS,
    )
    started = time.monotonic()

    try:
        with pytest.raises(SolveError) as raised:
            _solver_under_a_small_limit(tmp_path, build_prepared_solve).solve(_request())
        elapsed = time.monotonic() - started
    finally:
        if descendant_pid.exists():
            with contextlib.suppress(ProcessLookupError):
                os.kill(int(descendant_pid.read_text()), signal.SIGKILL)

    assert raised.value.reason is FailureReason.OUT_OF_MEMORY
    assert elapsed < _TIMEOUT_SECONDS / 2


class _StubProcess:
    """Stands in for the child: the footprint is read off this process, and the kill and
    the join of a stand-in do nothing."""

    pid = os.getpid()

    def kill(self) -> None:
        return None

    def join(self, timeout: float | None = None) -> None:
        return None


class _NeverCancelled:
    def is_cancelled(self) -> bool:
        return False


@dataclasses.dataclass(frozen=True)
class _StubRequest:
    log: SolverLog
    solve_id: str = "export-1"
    cancellation: _NeverCancelled = dataclasses.field(default_factory=_NeverCancelled)


def _read_over_the_ceiling(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, *messages: object
) -> ProcessResponse | None:
    """What the parent answers when the footprint is over the ceiling and the pipe holds
    ``messages``, the ceiling among them."""
    monkeypatch.setattr(local_process_solver, "read_footprint", lambda _: 2)
    receiver, sender = multiprocessing.get_context("spawn").Pipe(duplex=False)
    with receiver, sender:
        for message in messages:
            sender.send(message)
        run = local_process_solver._ProcessRun(
            SolveProcessSettings(
                stand_ins.build_a_success, tmp_path / "work", _LIMIT_BYTES, _POLL_SECONDS
            )
        )
        return run._read_the_response(
            receiver,
            _StubRequest(log=_KeptLog()),
            cast("multiprocessing.process.BaseProcess", _StubProcess()),
        )


def test_a_refusal_already_in_the_pipe_wins_over_the_footprint_breach(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    problem = build_unresolved_constraint_problem(
        "ghost", "the constraint does not resolve on Calliope"
    )
    refused = UnwritableNetworkResponse(problems=(problem,))

    # Act
    answered = _read_over_the_ceiling(
        monkeypatch, tmp_path, local_process_solver._FootprintCeiling(1), refused
    )

    # Assert
    assert answered == refused


def test_a_breach_with_no_response_behind_it_is_running_out_of_memory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Act
    answered = _read_over_the_ceiling(
        monkeypatch, tmp_path, local_process_solver._FootprintCeiling(1)
    )

    # Assert
    assert answered == SolveErrorResponse(
        reason=FailureReason.OUT_OF_MEMORY,
        detail="the solve went over its memory limit of 4.0 GiB",
    )


def test_a_process_that_sends_no_response_is_a_solver_error_naming_its_exit_code(
    tmp_path: Path,
) -> None:
    build_prepared_solve = functools.partial(stand_ins.exit_without_a_response, 7)

    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, build_prepared_solve).solve(_request())

    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.SOLVER_ERROR,
        "the solve process exited with code 7 and sent no response",
    )


class _EndedOnPollReceiver:
    """Polls as a Windows pipe does once the child's end has closed."""

    def __init__(self, receiver: multiprocessing.connection.Connection) -> None:
        self._receiver = receiver

    def __enter__(self) -> _EndedOnPollReceiver:
        return self

    def __exit__(self, *exc_info: object) -> None:
        self._receiver.close()

    def poll(self, timeout: float) -> bool:
        raise BrokenPipeError(109, "The pipe has been ended")


def _pipe_ended_on_poll(
    duplex: bool,
) -> tuple[_EndedOnPollReceiver, multiprocessing.connection.Connection]:
    receiver, sender = multiprocessing.connection.Pipe(duplex=duplex)
    return _EndedOnPollReceiver(receiver), sender


def test_a_pipe_that_ends_while_polled_is_a_solver_error_naming_its_exit_code(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setattr(local_process_solver._CONTEXT, "Pipe", _pipe_ended_on_poll)
    build_prepared_solve = functools.partial(stand_ins.exit_without_a_response, 7)

    # Act
    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, build_prepared_solve).solve(_request())

    # Assert
    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.SOLVER_ERROR,
        "the solve process exited with code 7 and sent no response",
    )


class _ReportsExitCode:
    """A POSIX process exits with eight bits, so it cannot exit with a Windows status."""

    def __init__(self, process: object, exit_code: int) -> None:
        self._process = process
        self.exitcode = exit_code

    def __getattr__(self, name: str) -> object:
        return getattr(self._process, name)


def _report_exit_code(monkeypatch: pytest.MonkeyPatch, exit_code: int) -> None:
    real_process = local_process_solver._CONTEXT.Process
    monkeypatch.setattr(
        local_process_solver._CONTEXT,
        "Process",
        lambda *args, **kwargs: _ReportsExitCode(real_process(*args, **kwargs), exit_code),
    )


_WINDOWS_NO_MEMORY_STATUSES = [0xC00000FD, 0xC0000017, 0xC000012D]


@pytest.mark.parametrize("status", _WINDOWS_NO_MEMORY_STATUSES)
def test_a_process_that_exits_without_memory_under_a_limit_is_out_of_memory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, status: int
) -> None:
    # Arrange
    _report_exit_code(monkeypatch, status)
    build_prepared_solve = functools.partial(stand_ins.exit_without_a_response, 7)

    # Act
    with pytest.raises(SolveError) as raised:
        _solver_under_a_small_limit(tmp_path, build_prepared_solve).solve(_request())

    # Assert
    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.OUT_OF_MEMORY,
        "the solve went over its memory limit of 256.0 MiB",
    )


@pytest.mark.parametrize("status", _WINDOWS_NO_MEMORY_STATUSES)
def test_a_process_that_exits_without_memory_and_no_limit_is_a_solver_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, status: int
) -> None:
    # Arrange
    _report_exit_code(monkeypatch, status)
    settings = SolveProcessSettings(
        functools.partial(stand_ins.exit_without_a_response, 7),
        tmp_path / "work",
        None,
        _POLL_SECONDS,
    )

    # Act
    with pytest.raises(SolveError) as raised:
        LocalProcessSolver(_Inner(), settings).solve(_request())

    # Assert
    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.SOLVER_ERROR,
        f"the solve process exited with code {status} and sent no response",
    )


# STATUS_ILLEGAL_INSTRUCTION on Windows, and SIGILL as multiprocessing reports it elsewhere.
@pytest.mark.parametrize("exit_code", [0xC000001D, -4])
def test_a_process_that_runs_an_instruction_its_processor_lacks_is_a_solver_error_naming_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, exit_code: int
) -> None:
    # Arrange
    _report_exit_code(monkeypatch, exit_code)
    build_prepared_solve = functools.partial(stand_ins.exit_without_a_response, 7)

    # Act
    with pytest.raises(SolveError) as raised:
        _solver(tmp_path, build_prepared_solve).solve(_request())

    # Assert
    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.SOLVER_ERROR,
        f"the solve process exited with code {exit_code} and sent no response: it ran a "
        "processor instruction this machine does not support",
    )


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no SIGKILL")
def test_a_process_killed_with_sigkill_under_a_limit_is_out_of_memory(tmp_path: Path) -> None:
    # Act
    with pytest.raises(SolveError) as raised:
        _solver_under_a_small_limit(tmp_path, stand_ins.kill_this_process).solve(_request())

    # Assert
    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.OUT_OF_MEMORY,
        "the solve went over its memory limit of 256.0 MiB",
    )


@pytest.mark.skipif(sys.platform == "win32", reason="Windows has no SIGKILL")
def test_a_process_killed_with_sigkill_and_no_limit_is_a_solver_error_that_names_memory(
    tmp_path: Path,
) -> None:
    # Arrange
    settings = SolveProcessSettings(
        stand_ins.kill_this_process, tmp_path / "work", None, _POLL_SECONDS
    )

    # Act
    with pytest.raises(SolveError) as raised:
        LocalProcessSolver(_Inner(), settings).solve(_request())

    # Assert
    assert (raised.value.reason, raised.value.detail) == (
        FailureReason.SOLVER_ERROR,
        "the solve process was killed with SIGKILL and sent no response; the operating "
        "system sends SIGKILL when the machine runs out of memory",
    )


def test_a_thread_left_running_does_not_hold_the_solve_open(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    monkeypatch.setattr(local_process_solver, "_EXIT_GRACE_SECONDS", _QUIET_SECONDS)
    build_prepared_solve = functools.partial(stand_ins.leave_a_thread_running, _TIMEOUT_SECONDS)
    request = _request()
    started = time.monotonic()

    # Act
    handover = _solver(tmp_path, build_prepared_solve).solve(request)

    # Assert
    assert handover is request.output_handover
    assert time.monotonic() - started < _TIMEOUT_SECONDS / 2


def test_a_record_the_solve_logs_is_handled_in_the_process_that_started_it(
    caplog: pytest.LogCaptureFixture, tmp_path: Path
) -> None:
    build_prepared_solve = functools.partial(stand_ins.log_a_warning, "the model is large")

    _solver(tmp_path, build_prepared_solve).solve(_request())

    (record,) = [found for found in caplog.records if found.name == stand_ins.logger.name]
    assert (record.levelno, record.getMessage()) == (logging.WARNING, "the model is large")
    assert record.process != os.getpid()


def test_a_failed_build_is_logged_with_its_traceback_in_the_process_that_started_it(
    caplog: pytest.LogCaptureFixture, tmp_path: Path
) -> None:
    with pytest.raises(SolveError):
        _solver(tmp_path, stand_ins.raise_while_building).solve(_request())

    (record,) = [found for found in caplog.records if found.name == local_process_solver.__name__]
    assert "Traceback" in record.getMessage()
    assert "RuntimeError: no solver here" in record.getMessage()


class _UnstartableProcess:
    def start(self) -> None:
        raise OSError("no process can start")


class _UnstartableContext:
    def __init__(self) -> None:
        self.ends: list[multiprocessing.connection.Connection] = []

    def Pipe(
        self, duplex: bool
    ) -> tuple[multiprocessing.connection.Connection, multiprocessing.connection.Connection]:  # noqa: N802
        ends = multiprocessing.get_context("spawn").Pipe(duplex=duplex)
        self.ends.extend(ends)
        return ends

    def Process(self, target: object, args: object) -> _UnstartableProcess:  # noqa: N802
        return _UnstartableProcess()


def test_a_process_that_cannot_start_leaves_no_end_of_the_pipe_open(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # Arrange
    context = _UnstartableContext()
    monkeypatch.setattr(local_process_solver, "_CONTEXT", context)

    # Act
    with pytest.raises(OSError, match="no process can start"):
        _solver(tmp_path, stand_ins.build_a_success).solve(_request())

    # Assert
    assert [end.closed for end in context.ends] == [True, True]


def test_the_log_is_passed_on_while_the_process_still_runs(tmp_path: Path) -> None:
    # Arrange: the process ends only once the line it wrote has reached the log.
    release = tmp_path / "release"
    log = _KeptLog()
    threading.Thread(target=_release_on_first_line, args=(log, release), daemon=True).start()
    build_prepared_solve = functools.partial(stand_ins.write_a_line_then_wait_for, release)

    # Act
    _solver(tmp_path, build_prepared_solve).solve(_request(log))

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
    _solver(tmp_path, stand_ins.build_a_success).solve(_request())

    assert list((tmp_path / "work").iterdir()) == []


def test_the_solve_directory_is_removed_when_the_solve_fails(tmp_path: Path) -> None:
    with pytest.raises(SolveError):
        _solver(tmp_path, functools.partial(stand_ins.exit_without_a_response, 1)).solve(_request())

    assert list((tmp_path / "work").iterdir()) == []


def test_provisioning_is_the_inner_solvers(tmp_path: Path) -> None:
    solver = _solver(tmp_path, stand_ins.build_a_success, _Inner(is_provisioned=False))

    assert (solver.framework, solver.is_provisioned()) == ("pypsa", False)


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
    def __init__(self, heartbeat: Path) -> None:
        self._heartbeat = heartbeat
        self.cancelled_at: float | None = None

    def is_cancelled(self) -> bool:
        if self.cancelled_at is None and self._heartbeat.exists():
            self.cancelled_at = time.monotonic()
        return self.cancelled_at is not None


def test_a_cancelled_solve_kills_its_process_and_raises(tmp_path: Path) -> None:
    # Arrange
    heartbeat = tmp_path / "heartbeat"
    cancellation = _CancelledOnceStarted(heartbeat)
    request = dataclasses.replace(_request(), cancellation=cancellation)

    # Act
    with pytest.raises(SolveCancelledError):
        _solver(tmp_path, functools.partial(stand_ins.beat_into, heartbeat)).solve(request)

    # Assert
    assert cancellation.cancelled_at is not None
    assert time.monotonic() - cancellation.cancelled_at < _KILL_DEADLINE_SECONDS
    size = heartbeat.stat().st_size
    time.sleep(_QUIET_SECONDS)
    assert heartbeat.stat().st_size == size


class _SolveInAThread:
    def __init__(self, solver: LocalProcessSolver) -> None:
        self.raised: list[BaseException] = []
        self._thread = threading.Thread(target=self._solve, args=(solver,), daemon=True)
        self._thread.start()

    def _solve(self, solver: LocalProcessSolver) -> None:
        try:
            solver.solve(_request())
        except BaseException as raised:
            self.raised.append(raised)

    def wait(self) -> None:
        self._thread.join(_TIMEOUT_SECONDS)
        assert not self._thread.is_alive()


@pytest.fixture
def solves_started_again() -> Iterator[None]:
    yield
    start_solves_in_this_process()


@pytest.mark.usefixtures("solves_started_again")
def test_a_stop_of_this_process_kills_the_solve_process_and_raises(tmp_path: Path) -> None:
    # Arrange
    heartbeat = tmp_path / "heartbeat"
    solve = _SolveInAThread(_solver(tmp_path, functools.partial(stand_ins.beat_into, heartbeat)))
    _wait_until(heartbeat.exists)

    # Act
    stopped_at = time.monotonic()
    stop_solves_in_this_process(0.0)
    solve.wait()

    # Assert
    assert time.monotonic() - stopped_at < _KILL_DEADLINE_SECONDS
    assert [type(raised) for raised in solve.raised] == [SolveStoppedError]
    assert _stops_growing(heartbeat)


@pytest.mark.usefixtures("solves_started_again")
def test_a_solve_starts_no_process_while_this_process_stops(tmp_path: Path) -> None:
    # Arrange
    heartbeat = tmp_path / "heartbeat"
    stop_solves_in_this_process(0.0)

    # Act
    with pytest.raises(SolveStoppedError):
        _solver(tmp_path, functools.partial(stand_ins.beat_into, heartbeat)).solve(_request())

    # Assert
    assert not (tmp_path / "work").exists()


def test_a_solve_runs_once_the_solves_start_again(tmp_path: Path) -> None:
    # Arrange
    stop_solves_in_this_process(0.0)

    # Act
    start_solves_in_this_process()

    # Assert
    request = _request()
    assert _solver(tmp_path, stand_ins.build_a_success).solve(request) is request.output_handover


class _Steps:
    """The memory limit is recorded, never applied: applying it would limit the test run."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch, *, is_near_the_limit: bool = False) -> None:
        self.events: list[str] = []
        monkeypatch.setattr(local_process_solver, "limit_memory", self._record_the_limit)
        monkeypatch.setattr(
            local_process_solver, "is_near_the_memory_limit", lambda: is_near_the_limit
        )

    def answer(
        self, solve: stand_ins.StandInSolve, limit_bytes: int | None = _LIMIT_BYTES
    ) -> ProcessResponse:
        return self.answer_built_by(self._build_factory_for(solve), limit_bytes)

    def answer_built_by(
        self, build_prepared_solve: PreparedSolveFactory, limit_bytes: int | None = _LIMIT_BYTES
    ) -> ProcessResponse:
        settings = SolveProcessSettings(
            build_prepared_solve, Path("unused"), limit_bytes, _POLL_SECONDS
        )
        record = _request().build_record("pypsa")
        return local_process_solver._answer_one_solve(settings, record, Path("unused"), _KeptLog())

    def _record_the_limit(self, limit_bytes: int) -> None:
        self.events.append(f"limit {limit_bytes}")

    def _build_factory_for(self, solve: stand_ins.StandInSolve) -> PreparedSolveFactory:
        def _build(request: SolveRequestRecord, directory: Path, log: SolverLog) -> PreparedSolve:
            self.events.append("build")
            return stand_ins.build_prepared_solve_with(self._record_the_solve(solve), request, log)

        return _build

    def _record_the_solve(self, solve: stand_ins.StandInSolve) -> stand_ins.StandInSolve:
        def _solve(request: SolveRequest) -> NetworkHandover:
            self.events.append("solve")
            return solve(request)

        return _solve


def _raise(error: BaseException) -> stand_ins.StandInSolve:
    def _solve(request: SolveRequest) -> NetworkHandover:
        raise error

    return _solve


def _answer_the_output(request: SolveRequest) -> NetworkHandover:
    return request.output_handover


class TestOneSolveInTheProcess:
    def test_the_limit_applies_after_the_build_and_before_the_solve(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        steps = _Steps(monkeypatch)

        steps.answer(_answer_the_output)

        assert steps.events == ["build", f"limit {_LIMIT_BYTES}", "solve"]

    def test_running_out_of_memory_is_reported_against_the_limit(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        response = _Steps(monkeypatch).answer(_raise(MemoryError()))

        assert response == SolveErrorResponse(
            reason=FailureReason.OUT_OF_MEMORY,
            detail="the solve went over its memory limit of 4.0 GiB",
        )

    def test_with_no_limit_none_applies_before_the_solve(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        steps = _Steps(monkeypatch)

        steps.answer(_answer_the_output, limit_bytes=None)

        assert steps.events == ["build", "solve"]

    def test_running_out_of_memory_with_no_limit_names_no_limit(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        response = _Steps(monkeypatch).answer(_raise(MemoryError()), limit_bytes=None)

        assert response == SolveErrorResponse(
            reason=FailureReason.OUT_OF_MEMORY,
            detail="the solve ran out of memory, with no memory limit set",
        )

    def test_a_limit_below_a_gibibyte_is_described_in_mebibytes(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        response = _Steps(monkeypatch).answer(_raise(MemoryError()), limit_bytes=256 * 1024**2)

        assert isinstance(response, SolveErrorResponse)
        assert response.detail == "the solve went over its memory limit of 256.0 MiB"

    def test_a_transient_failure_stays_transient(self, monkeypatch: pytest.MonkeyPatch) -> None:
        failure = TransientSolveError("the object store did not answer")

        response = _Steps(monkeypatch).answer(_raise(failure))

        assert response == TransientSolveErrorResponse(detail="the object store did not answer")

    def test_any_other_failure_is_a_solver_error(self, monkeypatch: pytest.MonkeyPatch) -> None:
        response = _Steps(monkeypatch).answer(_raise(RuntimeError("boom")))

        assert response == SolveErrorResponse(
            reason=FailureReason.SOLVER_ERROR, detail="RuntimeError: boom"
        )

    def test_any_other_failure_near_the_limit_is_running_out_of_memory(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        steps = _Steps(monkeypatch, is_near_the_limit=True)

        response = steps.answer(_raise(RuntimeError("can't start new thread")))

        assert response == SolveErrorResponse(
            reason=FailureReason.OUT_OF_MEMORY,
            detail="the solve went over its memory limit of 4.0 GiB",
        )

    def test_a_solver_error_near_the_limit_is_running_out_of_memory(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        refusal = SolveError(FailureReason.SOLVER_ERROR, "calliope refused the model: no thread")

        response = _Steps(monkeypatch, is_near_the_limit=True).answer(_raise(refusal))

        assert isinstance(response, SolveErrorResponse)
        assert response.reason is FailureReason.OUT_OF_MEMORY

    def test_duckdb_out_of_memory_near_the_limit_is_reported_against_the_limit(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        failure = SolveError(FailureReason.OUT_OF_MEMORY, _DUCKDB_OUT_OF_MEMORY)

        response = _Steps(monkeypatch, is_near_the_limit=True).answer(_raise(failure))

        assert response == SolveErrorResponse(
            reason=FailureReason.OUT_OF_MEMORY,
            detail="the solve went over its memory limit of 4.0 GiB",
        )

    def test_duckdb_out_of_memory_away_from_the_limit_keeps_its_detail(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        failure = SolveError(FailureReason.OUT_OF_MEMORY, _DUCKDB_OUT_OF_MEMORY)

        response = _Steps(monkeypatch, is_near_the_limit=False).answer(_raise(failure))

        assert response == SolveErrorResponse(
            reason=FailureReason.OUT_OF_MEMORY, detail=_DUCKDB_OUT_OF_MEMORY
        )

    def test_a_refusal_near_the_limit_keeps_its_reason(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        refusal = SolveError(FailureReason.INFEASIBLE, "pypsa solve warning: infeasible")

        response = _Steps(monkeypatch, is_near_the_limit=True).answer(_raise(refusal))

        assert response == SolveErrorResponse(
            reason=FailureReason.INFEASIBLE, detail="pypsa solve warning: infeasible"
        )

    def test_a_refused_write_near_the_limit_keeps_its_problems(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        problem = build_unresolved_constraint_problem(
            "ghost", "the constraint does not resolve on Calliope"
        )
        refusal = UnwritableNetworkError((problem,))

        response = _Steps(monkeypatch, is_near_the_limit=True).answer(_raise(refusal))

        assert response == UnwritableNetworkResponse(problems=(problem,), detail="")

    def test_a_transient_failure_near_the_limit_stays_transient(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        failure = TransientSolveError("the object store did not answer")

        response = _Steps(monkeypatch, is_near_the_limit=True).answer(_raise(failure))

        assert response == TransientSolveErrorResponse(detail="the object store did not answer")

    def test_a_build_that_fails_is_a_solver_error_and_applies_no_limit(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        # Arrange
        steps = _Steps(monkeypatch)

        def _fail(request: SolveRequestRecord, directory: Path, log: SolverLog) -> PreparedSolve:
            raise RuntimeError("no such framework")

        # Act
        response = steps.answer_built_by(_fail)

        # Assert
        assert response == SolveErrorResponse(
            reason=FailureReason.SOLVER_ERROR, detail="RuntimeError: no such framework"
        )
        assert steps.events == []
