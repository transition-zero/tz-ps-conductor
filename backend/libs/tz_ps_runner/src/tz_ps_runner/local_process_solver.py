from __future__ import annotations

import logging
import multiprocessing
import multiprocessing.connection
import os
import shutil
import threading
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

from tz_ps_models import FailureReason, LogLine, SolveOptions
from tz_ps_ports import (
    NetworkHandover,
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
    TransientSolveErrorResponse,
)

from tz_ps_runner.memory_limit import limit_memory

logger = logging.getLogger(__name__)

PARENT_GONE_EXIT_CODE = 3

# Not fork: the API process runs DBOS's threads, and a forked child keeps any lock they held.
_CONTEXT = multiprocessing.get_context("spawn")

_BYTES_PER_MIB = 1024**2
_BYTES_PER_GIB = 1024**3


@dataclass(frozen=True)
class PreparedSolve:
    solver: Solver
    request: SolveRequest


PreparedSolveFactory = Callable[[SolveRequestRecord, Path, SolverLog], PreparedSolve]
"""Builds the solver and the request in the solve process, and loads every library the
solve needs, because a library loaded under the memory limit can fail to reserve its
memory. The solve process imports it by name, so it must be a module-level function or a
``functools.partial`` of one. The directory is the solve's own, and is removed when the
solve ends."""


@dataclass(frozen=True)
class SolveProcessSettings:
    build_prepared_solve: PreparedSolveFactory

    work_directory: Path
    """Holds one directory for each solve that runs now, and nothing else."""

    memory_limit_bytes: int
    """Applies to the solve process once the solve is prepared."""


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
            target=_serve_one_solve, args=(self._settings, record, directory, sender)
        )
        process.start()
        # The child's copy is then the only sender, so the pipe ends when the child does.
        sender.close()
        try:
            response = _receive_until_the_pipe_ends(receiver, request.log)
        finally:
            _stop(process)
            receiver.close()
        return process.exitcode, response


@dataclass(frozen=True)
class _LogLines:
    lines: tuple[LogLine, ...]


def _receive_until_the_pipe_ends(
    receiver: multiprocessing.connection.Connection, log: SolverLog
) -> SolveResponse | None:
    response: SolveResponse | None = None
    while True:
        try:
            message = receiver.recv()
        except (EOFError, OSError):
            return response
        if isinstance(message, _LogLines):
            log.write(message.lines)
        else:
            response = message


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
    settings: SolveProcessSettings,
    request: SolveRequestRecord,
    directory: Path,
    sender: multiprocessing.connection.Connection,
) -> None:
    _exit_when_the_parent_ends()
    channel = _PipeChannel(sender)
    channel.send(_answer_one_solve(settings, request, directory, channel))


def _answer_one_solve(
    settings: SolveProcessSettings, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> SolveResponse:
    """Do not narrow the guard: an escape sends no response, and the starting process
    then reports a fault with no cause."""
    try:
        prepared = settings.build_prepared_solve(request, directory, log)
        return _solve_under_the_limit(prepared, settings.memory_limit_bytes)
    except TransientSolveError as failure:
        return TransientSolveErrorResponse(detail=failure.detail)
    except SolveError as failure:
        return SolveErrorResponse(reason=failure.reason, detail=failure.detail)
    except Exception as failure:
        logger.exception("the solve process failed for solve %r", request.solve_id)
        return SolveErrorResponse(
            reason=FailureReason.SOLVER_ERROR, detail=f"{type(failure).__name__}: {failure}"
        )


def _solve_under_the_limit(prepared: PreparedSolve, limit_bytes: int) -> SolveResponse:
    limit_memory(limit_bytes)
    try:
        prepared.solver.solve(prepared.request)
    except MemoryError:
        return _build_out_of_memory(limit_bytes)
    return SolvedResponse()


def _build_out_of_memory(limit_bytes: int) -> SolveErrorResponse:
    return SolveErrorResponse(
        reason=FailureReason.OUT_OF_MEMORY,
        detail=f"the solve went over its memory limit of {_describe_bytes(limit_bytes)}",
    )


def _describe_bytes(count: int) -> str:
    if count >= _BYTES_PER_GIB:
        return f"{count / _BYTES_PER_GIB:.1f} GiB"
    return f"{count / _BYTES_PER_MIB:.1f} MiB"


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
