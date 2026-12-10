"""Stand-ins for the prepared solve a solve process builds, so a LocalProcessSolver test needs
no framework.

A solve process imports its prepared solve factory by name, so each is a module-level
function; a test binds its leading arguments with ``functools.partial``.
"""

from __future__ import annotations

import functools
import logging
import mmap
import os
import pickle
import signal
import threading
import time
from collections.abc import Callable, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import override

from tz_ps_models import FailureReason, LogLine, LogSource
from tz_ps_ports import (
    MeasuresRequest,
    MeasuresRequestRecord,
    NetworkHandover,
    SolveError,
    SolveRequest,
    SolveRequestRecord,
    SolverLog,
    TransientSolveError,
)
from tz_ps_runner import (
    ExportFileRecord,
    PreparedExport,
    PreparedMeasures,
    PreparedSolve,
    PreparedSolveFactory,
    SolveProcessLog,
)
from tz_ps_testing.in_memory_object_store import InMemoryObjectStore

ROOMY_MEMORY_LIMIT_BYTES = 16 * 1024**3
"""A solve process limit that no stand-in comes near."""
HEARTBEATS = "heartbeats"
ATTEMPTS = "attempts"
_WAIT_SECONDS = 10.0
_BEAT_SECONDS = 0.02
_TOUCH_BLOCK_BYTES = 16 * 1024**2

# Named, not __name__: a test package is not one that configure_logging sets up.
logger = logging.getLogger("stand-in-solve")

StandInSolve = Callable[[SolveRequest], NetworkHandover]


class StandInSolver:
    framework = "pypsa"

    def __init__(self, solve: StandInSolve) -> None:
        self._solve = solve

    def is_provisioned(self) -> bool:
        return True

    def solve(self, request: SolveRequest) -> NetworkHandover:
        return self._solve(request)


def build_prepared_solve_with(
    solve: StandInSolve, request: SolveRequestRecord, log: SolverLog
) -> PreparedSolve:
    return PreparedSolve(
        StandInSolver(solve), SolveRequest.build_from_record(request, InMemoryObjectStore(), log)
    )


def build_a_success(request: SolveRequestRecord, directory: Path, log: SolverLog) -> PreparedSolve:
    return build_prepared_solve_with(_answer_the_output, request, log)


def keep_the_request(
    kept: Path, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    kept.write_bytes(pickle.dumps((request, directory)))
    return build_prepared_solve_with(_answer_the_output, request, log)


def build_a_refusal(
    reason: FailureReason,
    detail: str,
    request: SolveRequestRecord,
    directory: Path,
    log: SolverLog,
) -> PreparedSolve:
    return build_prepared_solve_with(_raise(SolveError(reason, detail)), request, log)


def build_a_transient_failure(
    detail: str, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    return build_prepared_solve_with(_raise(TransientSolveError(detail)), request, log)


def build_a_memory_error(
    request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    return build_prepared_solve_with(_raise(MemoryError()), request, log)


def raise_while_building(
    request: SolveRequestRecord, directory: Path, log: SolveProcessLog
) -> PreparedSolve:
    _configure_forwarding(log)
    raise RuntimeError("no solver here")


def kill_this_process(
    request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    # POSIX only: Windows has no SIGKILL.
    os.kill(os.getpid(), signal.SIGKILL)
    raise AssertionError("the process was killed")


def log_a_warning(
    text: str, request: SolveRequestRecord, directory: Path, log: SolveProcessLog
) -> PreparedSolve:
    _configure_forwarding(log)

    def _solve(given: SolveRequest) -> NetworkHandover:
        logger.warning(text)
        return given.output_handover

    return build_prepared_solve_with(_solve, request, log)


def build_a_solve_that_logs(
    build_prepared_solve: PreparedSolveFactory,
    lowered_to_info: Sequence[str],
    records: Sequence[tuple[str, int, str]],
    request: SolveRequestRecord,
    directory: Path,
    log: SolveProcessLog,
    *,
    first: Callable[[], object] | None = None,
) -> PreparedSolve:
    """Prepares the solve with ``build_prepared_solve``, then solves with a stand-in that
    calls ``first``, if given, and logs each ``(logger name, level, text)``. Each logger in
    ``lowered_to_info`` is set to INFO first, as the PyPSA solver's run log capture sets
    ``pypsa``'s."""
    prepared = build_prepared_solve(request, directory, log)

    def _solve(given: SolveRequest) -> NetworkHandover:
        if first is not None:
            first()
        for name in lowered_to_info:
            logging.getLogger(name).setLevel(logging.INFO)
        for name, level, text in records:
            logging.getLogger(name).log(level, text)
        return given.output_handover

    return PreparedSolve(StandInSolver(_solve), prepared.request)


def leave_a_thread_running(
    seconds: float, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    """The thread is not a daemon, so Python waits for it before the process exits."""

    def _solve(given: SolveRequest) -> NetworkHandover:
        threading.Thread(target=time.sleep, args=(seconds,), daemon=False).start()
        return given.output_handover

    return build_prepared_solve_with(_solve, request, log)


def build_an_untouched_reservation(
    reserved_bytes: int, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    """POSIX only. Private, so ``RLIMIT_DATA`` counts it on Linux too."""

    def _solve(given: SolveRequest) -> NetworkHandover:
        reserved = mmap.mmap(-1, reserved_bytes, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)
        reserved.close()
        return given.output_handover

    return build_prepared_solve_with(_solve, request, log)


def build_a_held_footprint(
    touched_bytes: int,
    hold_seconds: float,
    request: SolveRequestRecord,
    directory: Path,
    log: SolverLog,
) -> PreparedSolve:
    def _solve(given: SolveRequest) -> NetworkHandover:
        held = [b"\x01" * _TOUCH_BLOCK_BYTES for _ in range(touched_bytes // _TOUCH_BLOCK_BYTES)]
        time.sleep(hold_seconds)
        del held
        return given.output_handover

    return build_prepared_solve_with(_solve, request, log)


def build_a_solve_that_logs_its_last_line_over_its_limit(
    touched_bytes: int,
    last_line_sent: Path,
    hold_seconds: float,
    request: SolveRequestRecord,
    directory: Path,
    log: SolverLog,
) -> PreparedSolve:
    """Writes a line, goes over its limit, writes ``last`` and creates ``last_line_sent``,
    then holds."""

    def _solve(given: SolveRequest) -> NetworkHandover:
        given.log.write([_build_line("first")])
        held = [b"\x01" * _TOUCH_BLOCK_BYTES for _ in range(touched_bytes // _TOUCH_BLOCK_BYTES)]
        given.log.write([_build_line("last")])
        last_line_sent.touch()
        time.sleep(hold_seconds)
        del held
        return given.output_handover

    return build_prepared_solve_with(_solve, request, log)


def build_a_solve_that_forks_then_goes_over_its_limit(
    touched_bytes: int,
    descendant_pid: Path,
    hold_seconds: float,
    request: SolveRequestRecord,
    directory: Path,
    log: SolverLog,
) -> PreparedSolve:
    """Forks a descendant that holds the inherited pipe for ``hold_seconds``, writes its pid to
    ``descendant_pid``, then goes over its limit and holds."""

    def _solve(given: SolveRequest) -> NetworkHandover:
        pid = os.fork()
        if pid == 0:
            time.sleep(hold_seconds)
            os._exit(0)
        descendant_pid.write_text(str(pid))
        held = [b"\x01" * _TOUCH_BLOCK_BYTES for _ in range(touched_bytes // _TOUCH_BLOCK_BYTES)]
        time.sleep(hold_seconds)
        del held
        return given.output_handover

    return build_prepared_solve_with(_solve, request, log)


def exit_without_a_response(
    exit_code: int, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    os._exit(exit_code)


def write_lines(
    texts: Sequence[str], request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    def _solve(given: SolveRequest) -> NetworkHandover:
        given.log.write([_build_line(text) for text in texts])
        return given.output_handover

    return build_prepared_solve_with(_solve, request, log)


def write_a_line_then_wait_for(
    release: Path, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    def _solve(given: SolveRequest) -> NetworkHandover:
        given.log.write([_build_line("Running HiGHS")])
        deadline = time.monotonic() + _WAIT_SECONDS
        while not release.exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        if not release.exists():
            raise TransientSolveError("no release")
        return given.output_handover

    return build_prepared_solve_with(_solve, request, log)


def report_the_parent_watch(
    request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    def _solve(given: SolveRequest) -> NetworkHandover:
        if not any(thread.name == "parent-watch" for thread in threading.enumerate()):
            raise SolveError(FailureReason.SOLVER_ERROR, "no parent watch")
        return given.output_handover

    return build_prepared_solve_with(_solve, request, log)


def beat_into(
    heartbeat: Path, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    def _solve(given: SolveRequest) -> NetworkHandover:
        while True:
            with heartbeat.open("a") as file:
                file.write(".")
            time.sleep(_BEAT_SECONDS)

    return build_prepared_solve_with(_solve, request, log)


class _Forwarder(logging.Handler):
    def __init__(self, log: SolveProcessLog) -> None:
        super().__init__()
        self._log = log

    @override
    def emit(self, record: logging.LogRecord) -> None:
        self._log.write_log_record(record)


def _configure_forwarding(log: SolveProcessLog) -> None:
    """What the conductor's ``configure_forwarded_logging`` does in a real solve process."""
    logging.getLogger().addHandler(_Forwarder(log))


def _answer_the_output(request: SolveRequest) -> NetworkHandover:
    return request.output_handover


def _raise(error: BaseException) -> StandInSolve:
    def _solve(request: SolveRequest) -> NetworkHandover:
        raise error

    return _solve


def _build_line(text: str) -> LogLine:
    return LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text=text)


def build_endless_solve_under_the_storage_root(
    request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    """Beats into ``<root>/heartbeats/<solve id>``; the storage root is two levels above the
    solve directory."""
    return beat_into(
        _build_path_under_the_storage_root(HEARTBEATS, request, directory), request, directory, log
    )


def build_failing_solve_under_the_storage_root(
    request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    """Adds a line to ``<root>/attempts/<solve id>``, then raises a transient error."""
    path = _build_path_under_the_storage_root(ATTEMPTS, request, directory)

    def _solve(given: SolveRequest) -> NetworkHandover:
        with path.open("a") as attempts:
            attempts.write("attempt\n")
        raise TransientSolveError("the stand-in fails every attempt")

    return build_prepared_solve_with(_solve, request, log)


def _build_path_under_the_storage_root(
    folder: str, request: SolveRequestRecord, directory: Path
) -> Path:
    path = directory.parent.parent / folder / request.solve_id
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


class _KeepingMeasuresWriter:
    """Writes where it ran and what it was asked, in place of any measure."""

    measures_revision = "stand-in"

    def __init__(self, kept: Path) -> None:
        self._kept = kept

    def write_measures(self, request: MeasuresRequest) -> None:
        self._kept.write_bytes(pickle.dumps((os.getpid(), request.solve_id, request.measures)))


class _HoldingMeasuresWriter:
    """Touches ``touched_bytes`` and holds it, in place of any measure."""

    measures_revision = "stand-in"

    def __init__(self, touched_bytes: int, hold_seconds: float) -> None:
        self._touched_bytes = touched_bytes
        self._hold_seconds = hold_seconds

    def write_measures(self, request: MeasuresRequest) -> None:
        held = [
            b"\x01" * _TOUCH_BLOCK_BYTES for _ in range(self._touched_bytes // _TOUCH_BLOCK_BYTES)
        ]
        time.sleep(self._hold_seconds)
        del held


class _RefusingMeasuresWriter:
    measures_revision = "stand-in"

    def __init__(self, failure: Exception) -> None:
        self._failure = failure

    def write_measures(self, request: MeasuresRequest) -> None:
        raise self._failure


def build_measures_that_keep_their_request(
    kept: Path, request: MeasuresRequestRecord, directory: Path, log: SolverLog
) -> PreparedMeasures:
    return PreparedMeasures(
        _KeepingMeasuresWriter(kept),
        MeasuresRequest.build_from_record(request, InMemoryObjectStore(), log),
    )


def build_measures_that_hold_a_footprint(
    touched_bytes: int,
    hold_seconds: float,
    request: MeasuresRequestRecord,
    directory: Path,
    log: SolverLog,
) -> PreparedMeasures:
    return PreparedMeasures(
        _HoldingMeasuresWriter(touched_bytes, hold_seconds),
        MeasuresRequest.build_from_record(request, InMemoryObjectStore(), log),
    )


def build_a_measures_refusal(
    reason: FailureReason,
    detail: str,
    request: MeasuresRequestRecord,
    directory: Path,
    log: SolverLog,
) -> PreparedMeasures:
    return PreparedMeasures(
        _RefusingMeasuresWriter(SolveError(reason, detail)),
        MeasuresRequest.build_from_record(request, InMemoryObjectStore(), log),
    )


def _write_the_kept_record(kept: Path, record: ExportFileRecord, directory: Path) -> None:
    kept.write_bytes(
        pickle.dumps((os.getpid(), record.export_id, record.file_format, directory.is_dir()))
    )


def build_an_export_that_keeps_its_record(
    kept: Path, record: ExportFileRecord, directory: Path, log: SolverLog
) -> PreparedExport:
    """Writes where it ran, what it was asked and whether its directory exists, in place of
    any file."""
    return PreparedExport(
        functools.partial(_write_the_kept_record, kept, record, directory), record
    )


def _raise_now(failure: BaseException) -> None:
    raise failure


def build_an_export_that_raises(
    failure: BaseException, record: ExportFileRecord, directory: Path, log: SolverLog
) -> PreparedExport:
    return PreparedExport(functools.partial(_raise_now, failure), record)


def _write_until_killed(heartbeat: Path) -> None:
    while True:
        with heartbeat.open("a") as file:
            file.write(".")
        time.sleep(_BEAT_SECONDS)


def build_an_export_that_beats_into(
    heartbeat: Path, record: ExportFileRecord, directory: Path, log: SolverLog
) -> PreparedExport:
    """Writes to ``heartbeat`` until something kills the process."""
    return PreparedExport(functools.partial(_write_until_killed, heartbeat), record)
