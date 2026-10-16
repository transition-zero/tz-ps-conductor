from __future__ import annotations

import logging
import multiprocessing
import multiprocessing.connection
import os
import shutil
import threading
import time
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

from tz_ps_models import FailureReason, LogLine, SolveOptions
from tz_ps_ports import (
    NetworkHandover,
    SolveCancellation,
    SolveCancelledError,
    SolvedResponse,
    SolveError,
    SolveErrorResponse,
    SolveOptionsBuilder,
    Solver,
    SolveRequest,
    SolveRequestRecord,
    SolveResponse,
    SolverLog,
    TransientSolveError,
)

logger = logging.getLogger(__name__)

PARENT_GONE_EXIT_CODE = 3

# Not fork: the API process runs DBOS's threads, and a forked child keeps any lock they held.
_CONTEXT = multiprocessing.get_context("spawn")

SolveProcessTarget = Callable[[SolveRequestRecord, Path, SolverLog], SolveResponse]
"""Solves one request in the solve process and answers how it ended. The solve process
imports it by name, so it must be a module-level function or a ``functools.partial`` of
one. The directory is the solve's own, and is removed when the solve ends."""


@dataclass(frozen=True)
class SolveProcessSettings:
    target: SolveProcessTarget

    work_directory: Path
    """Holds one directory for each solve that runs now, and nothing else."""

    poll_seconds: float
    """How often a running solve asks ``SolveRequest.cancellation``."""


class LocalProcessSolver(Solver, SolveOptionsBuilder):
    def __init__(self, solver: Solver, settings: SolveProcessSettings) -> None:
        self.framework = solver.framework
        self._solver = solver
        self._settings = settings

    def is_provisioned(self) -> bool:
        return self._solver.is_provisioned()

    def build_solve_options(self, declared: SolveOptions) -> SolveOptions:
        if isinstance(self._solver, SolveOptionsBuilder):
            return self._solver.build_solve_options(declared)
        return declared

    def solve(self, request: SolveRequest) -> NetworkHandover:
        directory = self._settings.work_directory / uuid.uuid4().hex
        directory.mkdir(parents=True)
        try:
            exit_code, response = self._run_process(directory, request)
        finally:
            shutil.rmtree(directory, ignore_errors=True)
        return _take_response(response, exit_code, request)

    def _run_process(
        self, directory: Path, request: SolveRequest
    ) -> tuple[int | None, SolveResponse | None]:
        receiver, sender = _CONTEXT.Pipe(duplex=False)
        record = request.build_record(self.framework)
        process = _CONTEXT.Process(
            target=_serve_one_solve, args=(self._settings.target, record, directory, sender)
        )
        process.start()
        # The child's copy is then the only sender, so the pipe ends when the child does.
        sender.close()
        try:
            response = self._receive_until_the_pipe_ends(receiver, request)
        finally:
            _stop(process)
            receiver.close()
        return process.exitcode, response

    def _receive_until_the_pipe_ends(
        self, receiver: multiprocessing.connection.Connection, request: SolveRequest
    ) -> SolveResponse | None:
        """Leaves the child running when it raises; the caller stops it."""
        response: SolveResponse | None = None
        checks = _CancelChecks(request.cancellation, self._settings.poll_seconds)
        while True:
            if receiver.poll(checks.calculate_seconds_to_next()):
                try:
                    message = receiver.recv()
                except (EOFError, OSError):
                    return response
                if isinstance(message, _LogLines):
                    request.log.write(message.lines)
                else:
                    response = message
            checks.validate_not_cancelled()


@dataclass(frozen=True)
class _LogLines:
    lines: tuple[LogLine, ...]


class _CancelChecks:
    """Asks at least every ``poll_seconds``, so a child that logs without a pause is still
    stopped."""

    def __init__(self, cancellation: SolveCancellation, poll_seconds: float) -> None:
        self._cancellation = cancellation
        self._poll_seconds = poll_seconds
        self._next = time.monotonic() + poll_seconds

    def calculate_seconds_to_next(self) -> float:
        return max(0.0, self._next - time.monotonic())

    def validate_not_cancelled(self) -> None:
        if time.monotonic() < self._next:
            return
        if self._cancellation.is_cancelled():
            raise SolveCancelledError
        self._next = time.monotonic() + self._poll_seconds


def _stop(process: multiprocessing.process.BaseProcess) -> None:
    if process.is_alive():
        process.kill()
    process.join()


def _take_response(
    response: SolveResponse | None, exit_code: int | None, request: SolveRequest
) -> NetworkHandover:
    if isinstance(response, SolvedResponse):
        return request.output_handover
    if isinstance(response, SolveErrorResponse):
        raise SolveError(response.reason, response.detail)
    if response is not None:
        raise TransientSolveError(response.detail)
    raise SolveError(
        FailureReason.SOLVER_ERROR,
        f"the solve process exited with code {exit_code} and sent no response",
    )


def discard_left_solve_directories(work_directory: Path) -> None:
    """Call it before any solve of this process starts: it deletes the directory of a
    running solve too."""
    if not work_directory.is_dir():
        return
    for left in work_directory.iterdir():
        shutil.rmtree(left, ignore_errors=True)


def _serve_one_solve(
    target: SolveProcessTarget,
    request: SolveRequestRecord,
    directory: Path,
    sender: multiprocessing.connection.Connection,
) -> None:
    _exit_when_the_parent_ends()
    channel = _PipeChannel(sender)
    channel.send(target(request, directory, channel))


def _exit_when_the_parent_ends() -> None:
    """A solve left running after the parent has gone would write to the objects that the
    recovered attempt writes."""
    parent = multiprocessing.parent_process()
    if parent is not None:
        threading.Thread(
            target=_exit_once_ended, args=(parent.sentinel,), name="parent-watch", daemon=True
        ).start()


def _exit_once_ended(sentinel: int) -> None:
    multiprocessing.connection.wait([sentinel])
    os._exit(PARENT_GONE_EXIT_CODE)


class _PipeChannel(SolverLog):
    def __init__(self, sender: multiprocessing.connection.Connection) -> None:
        self._sender = sender
        # A solver may write its log from a thread of its own while the solve runs.
        self._lock = threading.Lock()

    def write(self, lines: Sequence[LogLine]) -> None:
        try:
            self.send(_LogLines(tuple(lines)))
        except OSError:
            logger.warning(
                "could not pass %d log lines to the process that started this one", len(lines)
            )

    def send(self, message: _LogLines | SolveResponse) -> None:
        with self._lock:
            self._sender.send(message)
