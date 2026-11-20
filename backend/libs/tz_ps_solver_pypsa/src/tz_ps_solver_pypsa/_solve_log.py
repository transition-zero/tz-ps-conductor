"""Collects one solve's output for ``SolveRequest.log``: the lines HiGHS writes to the
file linopy's ``log_fn`` names, and the records the pypsa and linopy loggers emit.

HiGHS writes to the file from C, so the file is read, never redirected: redirecting a
file descriptor would take every concurrent solve's output and the server's own.
"""

from __future__ import annotations

import contextvars
import logging
import os
import tempfile
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, override

from tz_ps_models import LogLine, LogSource
from tz_ps_ports import SolverLog

logger = logging.getLogger(__name__)

_LOGGER_SOURCES = {"pypsa": LogSource.PYPSA, "linopy": LogSource.LINOPY}
_SCRATCH_DIRECTORY = "solver-logs"
_UNACTIONABLE = (
    "have carriers which are not defined. Run n.sanitize()",
    "have zero r, which could break the linear load flow",
    "were not assigned to the network",
    "we didn't reach the required tolerance within",
)
"""Fragments of PyPSA messages that tell a UI user to run a Python call or read PyPSA's
documentation, that the Results show to be untrue, or that a conductor line states better.
Such a record is dropped, not reworded. Each is specific
enough to leave PyPSA's undefined-bus and zero-reactance warnings, which a user can act on."""


def _now() -> datetime:
    return datetime.now(UTC)


class _SolveOutput:
    def __init__(self, log: SolverLog, path: Path) -> None:
        self._log = log
        self._path = path
        self._lock = threading.Lock()
        self._pending: list[LogLine] = []
        self._read_to = 0
        self._partial = b""

    def add_record(self, source: LogSource, message: str) -> None:
        with self._lock:
            # The file first, so the solver's lines written before this record stay before it.
            self._read_the_file()
            at = _now()
            self._pending.extend(
                LogLine(at=at, source=source, text=text) for text in message.splitlines()
            )

    def flush(self, *, is_final: bool = False) -> None:
        with self._lock:
            self._read_the_file()
            if is_final and self._partial:
                self._add_solver_lines([self._partial])
                self._partial = b""
            lines, self._pending = self._pending, []
        if lines:
            self._log.write(lines)

    def _read_the_file(self) -> None:
        try:
            with self._path.open("rb") as file:
                file.seek(self._read_to)
                chunk = file.read()
        except FileNotFoundError:
            return
        except OSError as error:
            logger.warning("Could not read the solver's scratch file %s: %s", self._path, error)
            return
        self._read_to += len(chunk)
        *complete, self._partial = (self._partial + chunk).split(b"\n")
        self._add_solver_lines(complete)

    def _add_solver_lines(self, raw: list[bytes]) -> None:
        at = _now()
        self._pending.extend(
            LogLine(
                at=at,
                source=LogSource.SOLVER,
                text=line.decode("utf-8", errors="replace").rstrip("\r"),
            )
            for line in raw
        )


_current: contextvars.ContextVar[_SolveOutput | None] = contextvars.ContextVar(
    "tz_ps_solver_pypsa_output", default=None
)
"""The solve running on this thread. pypsa and linopy log on the thread that called
``optimize``, so a record goes to its own solve and never to a concurrent one's."""


def _normalise_sub_network_args(record: logging.LogRecord) -> logging.LogRecord:
    """PyPSA passes a sub-network as a record argument, which prints as an object repr.
    Matched by class name because this module does not import pypsa."""
    if not isinstance(record.args, tuple):
        return record
    arguments: tuple[Any, ...] = record.args
    named = tuple(
        argument.name if type(argument).__name__ == "SubNetwork" else argument
        for argument in arguments
    )
    return logging.makeLogRecord({**record.__dict__, "args": named})


class _RecordRouter(logging.Handler):
    @override
    def emit(self, record: logging.LogRecord) -> None:
        output = _current.get()
        if output is None:
            return
        try:
            message = _normalise_sub_network_args(record).getMessage()
            if any(fragment in message for fragment in _UNACTIONABLE):
                return
            source = _LOGGER_SOURCES[record.name.partition(".")[0]]
            output.add_record(source, message)
        except Exception:
            self.handleError(record)


class _Routing:
    """Attaches one router to the pypsa and linopy loggers while any solve runs.

    Each logger is lowered to INFO while attached, because a logger left at the process
    default of WARNING never creates the records that frame the solver's output. Those
    records then also reach whatever handlers the process has.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._users = 0
        self._router = _RecordRouter(logging.INFO)
        self._levels: dict[str, int] = {}

    @contextmanager
    def attached(self) -> Iterator[None]:
        self._attach()
        try:
            yield
        finally:
            self._detach()

    def _attach(self) -> None:
        with self._lock:
            self._users += 1
            if self._users > 1:
                return
            for name in _LOGGER_SOURCES:
                logger = logging.getLogger(name)
                self._levels[name] = logger.level
                if not logger.isEnabledFor(logging.INFO):
                    logger.setLevel(logging.INFO)
                logger.addHandler(self._router)

    def _detach(self) -> None:
        with self._lock:
            self._users -= 1
            if self._users > 0:
                return
            for name, level in self._levels.items():
                logger = logging.getLogger(name)
                logger.removeHandler(self._router)
                logger.setLevel(level)
            self._levels.clear()


_routing = _Routing()


def _build_scratch_file(scratch: Path | None) -> Path:
    directory = (scratch or Path(tempfile.gettempdir())) / _SCRATCH_DIRECTORY
    directory.mkdir(parents=True, exist_ok=True)
    handle, name = tempfile.mkstemp(suffix=".log", dir=directory)
    os.close(handle)
    return Path(name)


class _Tail:
    def __init__(self, output: _SolveOutput, poll_seconds: float) -> None:
        self._output = output
        self._poll_seconds = poll_seconds
        self._stopped = threading.Event()
        self._thread = threading.Thread(target=self._run, name="solver-log-tail", daemon=True)

    def __enter__(self) -> None:
        self._thread.start()

    def __exit__(self, *exc: object) -> None:
        self._stopped.set()
        self._thread.join()

    def _run(self) -> None:
        while not self._stopped.wait(self._poll_seconds):
            self._output.flush()


@contextmanager
def collect_solve_output(
    log: SolverLog, scratch: Path | None, poll_seconds: float
) -> Iterator[Path]:
    """Answers the file to pass as ``log_fn``, and removes it when the block exits. The
    block must have closed the solver's handle on it by then, or Windows keeps the file.

    New lines reach ``log`` every ``poll_seconds``, and the rest when the block exits,
    whether or not it raised.
    """
    path = _build_scratch_file(scratch)
    output = _SolveOutput(log, path)
    token = _current.set(output)
    try:
        with _routing.attached(), _Tail(output, poll_seconds):
            yield path
    finally:
        _current.reset(token)
        output.flush(is_final=True)
        _discard_scratch_file(path)


def discard_left_scratch_files(scratch: Path) -> None:
    """Deletes every file in ``scratch``'s log directory, a running solve's included, so
    it must run before any solve using that directory starts."""
    try:
        paths = list((scratch / _SCRATCH_DIRECTORY).iterdir())
    except FileNotFoundError:
        return
    for path in paths:
        if path.is_file():
            _discard_scratch_file(path)


def _discard_scratch_file(path: Path) -> None:
    """Windows refuses to delete a file a solver still holds open, and the solve's
    outcome must not depend on that."""
    try:
        path.unlink(missing_ok=True)
    except OSError as error:
        logger.warning("Left the solver's scratch file %s: %s", path, error)
