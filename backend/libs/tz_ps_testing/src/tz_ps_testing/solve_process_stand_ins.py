"""Stand-ins for the solve a solve process runs, so a LocalProcessSolver test needs no
framework.

A solve process imports its target by name, so each is a module-level function; a test
binds its leading arguments with ``functools.partial``.
"""

from __future__ import annotations

import os
import pickle
import threading
import time
from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

from tz_ps_models import FailureReason, LogLine, LogSource
from tz_ps_ports import (
    SolvedResponse,
    SolveErrorResponse,
    SolveRequestRecord,
    SolveResponse,
    SolverLog,
    TransientSolveErrorResponse,
)

HEARTBEATS = "heartbeats"
ATTEMPTS = "attempts"
_WAIT_SECONDS = 10.0
_BEAT_SECONDS = 0.02


def respond_solved(request: SolveRequestRecord, directory: Path, log: SolverLog) -> SolveResponse:
    return SolvedResponse()


def keep_the_request(
    kept: Path, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> SolveResponse:
    kept.write_bytes(pickle.dumps((request, directory)))
    return SolvedResponse()


def respond_with_a_solve_error(
    reason: FailureReason,
    detail: str,
    request: SolveRequestRecord,
    directory: Path,
    log: SolverLog,
) -> SolveResponse:
    return SolveErrorResponse(reason=reason, detail=detail)


def respond_with_a_transient_solve_error(
    detail: str, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> SolveResponse:
    return TransientSolveErrorResponse(detail=detail)


def exit_without_a_response(
    exit_code: int, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> SolveResponse:
    os._exit(exit_code)


def write_lines(
    texts: Sequence[str], request: SolveRequestRecord, directory: Path, log: SolverLog
) -> SolveResponse:
    log.write([_build_line(text) for text in texts])
    return SolvedResponse()


def write_a_line_then_wait_for(
    release: Path, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> SolveResponse:
    log.write([_build_line("Running HiGHS")])
    deadline = time.monotonic() + _WAIT_SECONDS
    while not release.exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    return (
        SolvedResponse() if release.exists() else TransientSolveErrorResponse(detail="no release")
    )


def report_the_parent_watch(
    request: SolveRequestRecord, directory: Path, log: SolverLog
) -> SolveResponse:
    if any(thread.name == "parent-watch" for thread in threading.enumerate()):
        return SolvedResponse()
    return SolveErrorResponse(reason=FailureReason.SOLVER_ERROR, detail="no parent watch")


def beat_into(
    heartbeat: Path, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> SolveResponse:
    while True:
        with heartbeat.open("a") as file:
            file.write(".")
        time.sleep(_BEAT_SECONDS)


def _build_line(text: str) -> LogLine:
    return LogLine(at=datetime.now(UTC), source=LogSource.SOLVER, text=text)


def beat_under_the_storage_root(
    request: SolveRequestRecord, directory: Path, log: SolverLog
) -> SolveResponse:
    """Beats into ``<root>/heartbeats/<solve id>``; the storage root is two levels above the
    solve directory."""
    return beat_into(
        _build_path_under_the_storage_root(HEARTBEATS, request, directory), request, directory, log
    )


def fail_once_under_the_storage_root(
    request: SolveRequestRecord, directory: Path, log: SolverLog
) -> SolveResponse:
    """Adds a line to ``<root>/attempts/<solve id>``, then responds with a transient error."""
    path = _build_path_under_the_storage_root(ATTEMPTS, request, directory)
    with path.open("a") as attempts:
        attempts.write("attempt\n")
    return TransientSolveErrorResponse(detail="the stand-in fails every attempt")


def _build_path_under_the_storage_root(
    folder: str, request: SolveRequestRecord, directory: Path
) -> Path:
    path = directory.parent.parent / folder / request.solve_id
    path.parent.mkdir(parents=True, exist_ok=True)
    return path
