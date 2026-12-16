from __future__ import annotations

import logging
import math
import multiprocessing
import multiprocessing.connection
import os
import shutil
import threading
import time
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Protocol

from tz_ps_models import FailureReason, LocatedMessage, LogLine, SolveOptions
from tz_ps_ports import (
    MeasuresRequest,
    MeasuresWriter,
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
    SolveStoppedError,
    TransientSolveError,
    TransientSolveErrorResponse,
    UnwritableNetworkError,
    build_log_context,
    set_log_context,
)

from tz_ps_runner.memory_limit import is_near_the_memory_limit, limit_memory, read_footprint
from tz_ps_runner.process_work import (
    ExportFileRecord,
    PreparedExport,
    PreparedExportFactory,
    PreparedMeasures,
    PreparedMeasuresFactory,
    PreparedSolve,
    PreparedSolveFactory,
    PreparedWork,
    ProcessRecord,
    SolveProcessLog,
)
from tz_ps_runner.solves_in_this_process import validate_the_solves_are_not_stopping

logger = logging.getLogger(__name__)

PARENT_GONE_EXIT_CODE = 3

# How multiprocessing reports a child that signal 9, SIGKILL, ended.
_KILLED_EXIT_CODE = -9

# The Windows exit statuses of a process that could not get memory under a Job Object limit:
# STATUS_STACK_OVERFLOW, when a thread's stack cannot commit, STATUS_NO_MEMORY and
# STATUS_COMMITMENT_LIMIT.
_WINDOWS_NO_MEMORY_EXIT_CODES = frozenset({0xC00000FD, 0xC0000017, 0xC000012D})

_NO_MEMORY_EXIT_CODES = _WINDOWS_NO_MEMORY_EXIT_CODES | {_KILLED_EXIT_CODE}

# STATUS_ILLEGAL_INSTRUCTION on Windows, and how multiprocessing reports signal 4, SIGILL.
_ILLEGAL_INSTRUCTION_EXIT_CODES = frozenset({0xC000001D, -4})

# How long a child that has sent its response may take to exit before it is killed.
_EXIT_GRACE_SECONDS = 5.0

# Not fork: the API process runs DBOS's threads, and a forked child keeps any lock they held.
_CONTEXT = multiprocessing.get_context("spawn")

_SOLVE_WORK_NAME = "solve"
_MEASURES_WORK_NAME = "measures job"

# At the few GiB a second a solve can write, it passes its limit by well under a GiB
# before it is killed.
_FOOTPRINT_POLL_SECONDS = 0.1

# How often a running solve asks whether its process stops. The stop of a server waits on
# the answer, so it is not ``SolveProcessSettings.poll_seconds``, which a config can raise.
_STOP_POLL_SECONDS = 0.2

_BYTES_PER_MIB = 1024**2
_BYTES_PER_GIB = 1024**3

# DuckDB reports out of memory both at its own query limit and when the process limit
# refuses it, so only nearness to the process limit tells the two apart.
_REASONS_THE_LIMIT_CAN_CAUSE = frozenset({FailureReason.SOLVER_ERROR, FailureReason.OUT_OF_MEMORY})


@dataclass(frozen=True)
class SolveProcessSettings:
    build_prepared_solve: PreparedSolveFactory

    work_directory: Path
    """Holds one directory for each solve that runs now, and nothing else."""

    memory_limit_bytes: int | None
    """Applies to the process once its work is prepared. ``None`` applies none."""

    poll_seconds: float
    """How often a running solve asks ``SolveRequest.cancellation``."""

    build_prepared_measures: PreparedMeasuresFactory | None = None
    """None where no measures are worked out in a process of their own."""

    build_prepared_export: PreparedExportFactory | None = None
    """None where no export file is written in a process of its own."""

    measures_memory_limit_bytes: int | None = None
    """Applies in place of ``memory_limit_bytes`` to a process that works out measures.
    ``None`` applies none, so a caller that works out measures sets it."""


class _ProcessRequest(Protocol):
    @property
    def solve_id(self) -> str: ...

    @property
    def log(self) -> SolverLog: ...

    @property
    def cancellation(self) -> SolveCancellation: ...


class LocalProcessSolver(Solver, SolveOptionsBuilder, MeasuresWriter):
    def __init__(self, solver: Solver, settings: SolveProcessSettings) -> None:
        self.framework = solver.framework
        self._solver = solver
        self._settings = settings

    @property
    def measures_revision(self) -> str:
        """Empty for a wrapped solver that cannot work out measures."""
        return self._solver.measures_revision if isinstance(self._solver, MeasuresWriter) else ""

    def is_provisioned(self) -> bool:
        return self._solver.is_provisioned()

    def build_solve_options(self, declared: SolveOptions) -> SolveOptions:
        if isinstance(self._solver, SolveOptionsBuilder):
            return self._solver.build_solve_options(declared)
        return declared

    def solve(self, request: SolveRequest) -> NetworkHandover:
        """Raises ``SolveStoppedError`` once ``stop_solves_in_this_process`` is called,
        having killed the process."""
        validate_the_solves_are_not_stopping()
        self._run_in_a_process(request, self._settings, validate_the_solves_are_not_stopping)
        return request.output_handover

    def write_measures(self, request: MeasuresRequest) -> None:
        """Raises ``SolveError`` at once when the solver this wraps cannot work out
        measures, so no process starts for it."""
        if self._settings.build_prepared_measures is None or not isinstance(
            self._solver, MeasuresWriter
        ):
            raise SolveError(
                FailureReason.SOLVER_ERROR,
                f"the {self.framework} solver cannot work out the measures of a solved network",
            )
        self._run_in_a_process(request, self._build_measures_settings(), _validate_nothing)

    def _build_measures_settings(self) -> SolveProcessSettings:
        """The measures limit replaces the process limit, which the child applies and the
        failure's detail names."""
        return replace(
            self._settings, memory_limit_bytes=self._settings.measures_memory_limit_bytes
        )

    def _run_in_a_process(
        self,
        request: SolveRequest | MeasuresRequest,
        settings: SolveProcessSettings,
        validate_not_stopping: Callable[[], None],
    ) -> None:
        _ProcessRun(settings, validate_not_stopping).run(
            request, request.build_record(self.framework)
        )


class LocalProcessExporter:
    def __init__(self, settings: SolveProcessSettings) -> None:
        self._settings = settings

    def write_file(self, record: ExportFileRecord, cancellation: SolveCancellation) -> None:
        """Raises ``UnwritableNetworkError`` with the problems the format's writer
        located, ``SolveError`` with the reason the process gave or ``OUT_OF_MEMORY``,
        and ``SolveCancelledError`` once ``cancellation`` answers True, having killed the
        process."""
        _ProcessRun(self._settings).run(
            _ExportProcessRequest(record, cancellation=cancellation), record
        )


class _DiscardedLog:
    def write(self, lines: Sequence[LogLine]) -> None:
        return None


class _NeverCancelled:
    def is_cancelled(self) -> bool:
        return False


@dataclass(frozen=True)
class _ExportProcessRequest:
    record: ExportFileRecord
    log: SolverLog = _DiscardedLog()
    cancellation: SolveCancellation = _NeverCancelled()

    @property
    def solve_id(self) -> str:
        return self.record.solve_id


def _validate_nothing() -> None:
    return None


class _ProcessRun:
    def __init__(
        self,
        settings: SolveProcessSettings,
        validate_not_stopping: Callable[[], None] = _validate_nothing,
    ) -> None:
        self._settings = settings
        self._validate_not_stopping = validate_not_stopping

    def run(self, request: _ProcessRequest, record: ProcessRecord) -> None:
        directory = self._settings.work_directory / uuid.uuid4().hex
        directory.mkdir(parents=True)
        try:
            exit_code, response = self._run_process(directory, request, record)
        finally:
            shutil.rmtree(directory, ignore_errors=True)
        _validate_response(response, exit_code, self._build_named_limit(request))

    def _run_process(
        self, directory: Path, request: _ProcessRequest, record: ProcessRecord
    ) -> tuple[int | None, ProcessResponse | None]:
        receiver, sender = _CONTEXT.Pipe(duplex=False)
        with receiver:
            # Closed once started, so the child's copy is the only sender and the pipe
            # ends when the child does.
            with sender:
                process = self._start_process(directory, record, sender)
            try:
                response = self._read_the_response(receiver, request, process)
            except (SolveCancelledError, SolveStoppedError):
                # A cancelled or stopped child is still solving, so it gets no grace to exit.
                process.kill()
                raise
            finally:
                _stop(process)
        return process.exitcode, response

    def _start_process(
        self,
        directory: Path,
        record: ProcessRecord,
        sender: multiprocessing.connection.Connection,
    ) -> multiprocessing.process.BaseProcess:
        process = _CONTEXT.Process(
            target=_serve_one_solve, args=(self._settings, record, directory, sender)
        )
        process.start()
        return process

    def _read_the_response(
        self,
        receiver: multiprocessing.connection.Connection,
        request: _ProcessRequest,
        process: multiprocessing.process.BaseProcess,
    ) -> ProcessResponse | None:
        """Do not read on to the pipe's end: a thread a library leaves running keeps the child,
        and its end of the pipe, open after it has answered."""
        checks = _CancelChecks(request.cancellation, self._settings.poll_seconds)
        watch = _FootprintWatch(process)
        while True:
            try:
                # On Windows, poll raises rather than answers once the child's end has closed.
                is_ready = receiver.poll(
                    min(
                        checks.calculate_seconds_to_next(),
                        watch.calculate_seconds_to_next(),
                        _STOP_POLL_SECONDS,
                    )
                )
                message = receiver.recv() if is_ready else None
            except (EOFError, OSError):
                return None
            if isinstance(message, _LogLines | _LogRecordFields):
                _write_to_the_log(message, request.log)
            elif isinstance(message, _FootprintCeiling):
                watch.set_ceiling(message.ceiling_bytes)
            elif message is not None:
                response: ProcessResponse = message
                return response
            if watch.is_over_the_ceiling():
                return self._stop_over_the_ceiling(process, receiver, request)
            checks.validate_not_cancelled()
            self._validate_not_stopping()

    def _stop_over_the_ceiling(
        self,
        process: multiprocessing.process.BaseProcess,
        receiver: multiprocessing.connection.Connection,
        request: _ProcessRequest,
    ) -> ProcessResponse:
        """A response the child had already sent wins, as it does in the read above: the
        kill below is then a race the child won. A child killed before it answered is out
        of memory."""
        process.kill()
        process.join()
        answered = _read_the_rest_of_the_log(receiver, request.log)
        if answered is not None:
            return answered
        limit = self._build_named_limit(request)
        logger.warning("%s %r ran out of memory", limit.work_name, request.solve_id)
        return _build_out_of_memory(limit)

    def _build_named_limit(self, request: _ProcessRequest) -> _NamedLimit:
        return _NamedLimit(_build_work_name(request), self._settings.memory_limit_bytes)


@dataclass(frozen=True)
class UnwritableNetworkResponse:
    """How a refused write answers the process that asked for it."""

    problems: tuple[LocatedMessage, ...] = ()
    detail: str = ""


ProcessResponse = SolveResponse | UnwritableNetworkResponse
"""What a child process answers: a solve's own response, or a write's refusal."""


@dataclass(frozen=True)
class _LogLines:
    lines: tuple[LogLine, ...]


@dataclass(frozen=True)
class _LogRecordFields:
    fields: dict[str, object]

    def write(self) -> None:
        record = logging.makeLogRecord(self.fields)
        logging.getLogger(record.name).handle(record)


def _write_to_the_log(message: _LogLines | _LogRecordFields, log: SolverLog) -> None:
    if isinstance(message, _LogLines):
        log.write(message.lines)
    else:
        message.write()


def _read_the_rest_of_the_log(
    receiver: multiprocessing.connection.Connection, log: SolverLog
) -> ProcessResponse | None:
    """Writes the log the pipe already holds, and answers the response it holds behind it.
    Reads only what is there: a descendant the child forked may still hold its end open,
    so waiting for the pipe's end could wait for that descendant."""
    answered: ProcessResponse | None = None
    while True:
        try:
            if not receiver.poll():
                return answered
            message = receiver.recv()
        except (EOFError, OSError):
            return answered
        if isinstance(message, _LogLines | _LogRecordFields):
            _write_to_the_log(message, log)
        elif not isinstance(message, _FootprintCeiling):
            answered = message


@dataclass(frozen=True)
class _FootprintCeiling:
    ceiling_bytes: int


class _FootprintWatch:
    """Watches from this process, not from a thread in the solve process: a native call
    that holds the GIL there would stall the watch while it allocates."""

    def __init__(self, process: multiprocessing.process.BaseProcess) -> None:
        self._process = process
        self._ceiling_bytes: int | None = None
        self._next = math.inf

    def set_ceiling(self, ceiling_bytes: int) -> None:
        self._ceiling_bytes = ceiling_bytes
        self._next = time.monotonic()

    def calculate_seconds_to_next(self) -> float:
        return max(0.0, self._next - time.monotonic())

    def is_over_the_ceiling(self) -> bool:
        if self._ceiling_bytes is None or time.monotonic() < self._next:
            return False
        self._next = time.monotonic() + _FOOTPRINT_POLL_SECONDS
        pid = self._process.pid
        if pid is None:
            return False
        try:
            footprint = read_footprint(pid)
        except OSError:
            # The process has ended, and the pipe says how.
            return False
        return footprint > self._ceiling_bytes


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
    process.join(_EXIT_GRACE_SECONDS)
    if process.is_alive():
        process.kill()
        process.join()


def _validate_response(
    response: ProcessResponse | None, exit_code: int | None, limit: _NamedLimit
) -> None:
    if isinstance(response, SolvedResponse):
        return
    if isinstance(response, UnwritableNetworkResponse):
        raise UnwritableNetworkError(response.problems, response.detail)
    if isinstance(response, SolveErrorResponse):
        raise SolveError(response.reason, response.detail)
    if response is not None:
        raise TransientSolveError(response.detail)
    if limit.limit_bytes is not None and exit_code in _NO_MEMORY_EXIT_CODES:
        out_of_memory = _build_out_of_memory(limit)
        raise SolveError(out_of_memory.reason, out_of_memory.detail)
    raise SolveError(
        FailureReason.SOLVER_ERROR, _build_no_response_detail(exit_code, limit.work_name)
    )


def _build_no_response_detail(exit_code: int | None, work_name: str) -> str:
    if exit_code == _KILLED_EXIT_CODE:
        return (
            f"the {work_name} process was killed with SIGKILL and sent no response; the "
            "operating system sends SIGKILL when the machine runs out of memory"
        )
    detail = f"the {work_name} process exited with code {exit_code} and sent no response"
    if exit_code in _ILLEGAL_INSTRUCTION_EXIT_CODES:
        return f"{detail}: it ran a processor instruction this machine does not support"
    return detail


def discard_left_solve_directories(work_directory: Path) -> None:
    """Call it before any solve of this process starts: it deletes the directory of a
    running solve too."""
    if not work_directory.is_dir():
        return
    for left in work_directory.iterdir():
        shutil.rmtree(left, ignore_errors=True)


def _serve_one_solve(
    settings: SolveProcessSettings,
    request: ProcessRecord,
    directory: Path,
    sender: multiprocessing.connection.Connection,
) -> None:
    _exit_when_the_parent_ends()
    channel = _PipeChannel(sender)
    with set_log_context(**request.log_context):
        channel.send(_answer_one_solve(settings, request, directory, channel))


class _SolveProcessChannel(SolveProcessLog, Protocol):
    def write_footprint_ceiling(self, ceiling_bytes: int) -> None: ...


def _answer_one_solve(
    settings: SolveProcessSettings,
    request: ProcessRecord,
    directory: Path,
    log: _SolveProcessChannel,
) -> ProcessResponse:
    """Do not narrow the guard: an escape sends no response, and the starting process
    then reports a fault with no cause."""
    try:
        prepared = _build_prepared(settings, request, directory, log)
        return _solve_under_the_limit(prepared, settings.memory_limit_bytes, log)
    except TransientSolveError as failure:
        return TransientSolveErrorResponse(detail=failure.detail)
    except UnwritableNetworkError as failure:
        return UnwritableNetworkResponse(problems=failure.problems, detail=failure.detail)
    except SolveError as failure:
        return SolveErrorResponse(reason=failure.reason, detail=failure.detail)
    except Exception as failure:
        logger.exception("the solve process failed for solve %r", request.solve_id)
        return SolveErrorResponse(
            reason=FailureReason.SOLVER_ERROR, detail=f"{type(failure).__name__}: {failure}"
        )


def _build_prepared(
    settings: SolveProcessSettings,
    request: ProcessRecord,
    directory: Path,
    log: _SolveProcessChannel,
) -> PreparedWork:
    if isinstance(request, SolveRequestRecord):
        return settings.build_prepared_solve(request, directory, log)
    if isinstance(request, ExportFileRecord):
        return _build_prepared_export(settings, request, directory, log)
    if settings.build_prepared_measures is None:
        raise SolveError(FailureReason.SOLVER_ERROR, "this process works out no measures")
    return settings.build_prepared_measures(request, directory, log)


def _build_prepared_export(
    settings: SolveProcessSettings,
    request: ExportFileRecord,
    directory: Path,
    log: _SolveProcessChannel,
) -> PreparedExport:
    if settings.build_prepared_export is None:
        raise SolveError(FailureReason.SOLVER_ERROR, "this process writes no export files")
    return settings.build_prepared_export(request, directory, log)


def _solve_under_the_limit(
    prepared: PreparedWork,
    limit_bytes: int | None,
    channel: _SolveProcessChannel,
) -> ProcessResponse:
    if limit_bytes is not None:
        footprint_ceiling = limit_memory(limit_bytes)
        if footprint_ceiling is not None:
            channel.write_footprint_ceiling(footprint_ceiling)
    try:
        _run_prepared(prepared)
    except Exception as failure:
        if not _is_a_failure_to_get_memory(failure):
            raise
        work_name = _build_work_name(prepared)
        logger.warning(
            "%s %r ran out of memory", work_name, prepared.request.solve_id, exc_info=True
        )
        return _build_out_of_memory(_NamedLimit(work_name, limit_bytes))
    return SolvedResponse()


def _run_prepared(prepared: PreparedWork) -> None:
    if isinstance(prepared, PreparedSolve):
        prepared.solver.solve(prepared.request)
    elif isinstance(prepared, PreparedMeasures):
        prepared.writer.write_measures(prepared.request)
    else:
        prepared.write()


def _is_a_failure_to_get_memory(failure: Exception) -> bool:
    if isinstance(failure, MemoryError):
        return True
    # A refused write is a fault of the network, whatever the footprint then was.
    if isinstance(failure, TransientSolveError | UnwritableNetworkError):
        return False
    if isinstance(failure, SolveError) and failure.reason not in _REASONS_THE_LIMIT_CAN_CAUSE:
        return False
    return is_near_the_memory_limit()


def _build_work_name(work: _ProcessRequest | PreparedWork) -> str:
    return (
        _MEASURES_WORK_NAME
        if isinstance(work, MeasuresRequest | PreparedMeasures)
        else _SOLVE_WORK_NAME
    )


@dataclass(frozen=True)
class _NamedLimit:
    work_name: str
    limit_bytes: int | None


def _build_out_of_memory(limit: _NamedLimit) -> SolveErrorResponse:
    if limit.limit_bytes is None:
        return SolveErrorResponse(
            reason=FailureReason.OUT_OF_MEMORY,
            detail=f"the {limit.work_name} ran out of memory, with no memory limit set",
        )
    return SolveErrorResponse(
        reason=FailureReason.OUT_OF_MEMORY,
        detail=(
            f"the {limit.work_name} went over its memory limit of "
            f"{_describe_bytes(limit.limit_bytes)}"
        ),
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


class _PipeChannel(_SolveProcessChannel):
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

    def write_log_record(self, record: logging.LogRecord) -> None:
        self.send(_LogRecordFields(_build_record_fields(record)))

    def write_footprint_ceiling(self, ceiling_bytes: int) -> None:
        self.send(_FootprintCeiling(ceiling_bytes))

    def send(
        self, message: _LogLines | _LogRecordFields | _FootprintCeiling | ProcessResponse
    ) -> None:
        with self._lock:
            self._sender.send(message)


_SENT_RECORD_FIELDS = (
    "name",
    "levelno",
    "levelname",
    "pathname",
    "filename",
    "module",
    "lineno",
    "funcName",
    "created",
    "msecs",
    "relativeCreated",
    "thread",
    "threadName",
    "process",
    "processName",
)

_MESSAGE_AND_TRACEBACK = logging.Formatter()


def _build_record_fields(record: logging.LogRecord) -> dict[str, object]:
    """Plain values only: an ``extra`` or the arguments may not pickle, so the message
    goes as text with its traceback in it.

    ``context`` and ``log_context`` always go, empty when this process holds no ids, so
    the process that started this one never puts its own ids on this process's record."""
    fields = {name: getattr(record, name) for name in _SENT_RECORD_FIELDS}
    fields["msg"] = _MESSAGE_AND_TRACEBACK.format(record)
    fields["context"] = getattr(record, "context", "")
    fields["log_context"] = build_log_context()
    return fields
