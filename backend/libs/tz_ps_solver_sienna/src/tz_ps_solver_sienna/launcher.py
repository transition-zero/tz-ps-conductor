"""Starts the Sienna solver runtime and watches it until it exits.

The runtime starts inside this process's group, or its job object on Windows, with no
session or group of its own, so the solve process's cancel and stop end it too. Do not
give it ``start_new_session`` or ``CREATE_NEW_PROCESS_GROUP``: it would then outlive a
cancel. Its output goes to files in the run directory, which one loop reads every poll.

A container's CLI client starts the same way, but ending the client does not end the
container, which the container daemon owns: ``container.py`` ends it.
"""

from __future__ import annotations

import subprocess
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

from tz_ps_models import LogLine, LogSource
from tz_ps_ports import SolverLog

from tz_ps_solver_sienna.phases import PhaseWatch

STDOUT: Final = "runtime.out"
STDERR: Final = "runtime.err"
_TAIL_LINES: Final = 20


@dataclass(frozen=True)
class RuntimeExit:
    code: int
    tail: tuple[str, ...]
    """The last lines the runtime wrote: its output's, then its error stream's."""


@dataclass(frozen=True)
class Launch:
    command: Sequence[str]
    environment: Mapping[str, str]
    run_directory: Path
    poll_seconds: float
    grace_seconds: float


class _Tail:
    """The new complete lines of one file, read from where the last read stopped."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._read_to = 0
        self._partial = b""
        self.kept: list[str] = []

    def read(self, *, is_final: bool) -> list[str]:
        with self._path.open("rb") as file:
            file.seek(self._read_to)
            chunk = file.read()
        self._read_to += len(chunk)
        *complete, self._partial = (self._partial + chunk).split(b"\n")
        if is_final and self._partial:
            complete.append(self._partial)
            self._partial = b""
        lines = [raw.decode("utf-8", errors="replace").rstrip("\r") for raw in complete]
        self.kept = [*self.kept, *lines][-_TAIL_LINES:]
        return lines


def run_runtime(launch: Launch, watch: PhaseWatch, log: SolverLog) -> RuntimeExit:
    """Raises the overrun's ``SolveError`` once the runtime has been ended for it."""
    out = _Tail(launch.run_directory / STDOUT)
    err = _Tail(launch.run_directory / STDERR)
    process = _start(launch)
    try:
        while True:
            code = _find_exit_status(process, launch.poll_seconds)
            _write_new_output(out, err, watch, log, is_final=code is not None)
            if code is not None:
                return RuntimeExit(code, tuple([*out.kept, *err.kept][-_TAIL_LINES:]))
            overrun = watch.find_overrun()
            if overrun is not None:
                raise overrun
    finally:
        _end_runtime(process, launch.grace_seconds)


def _start(launch: Launch) -> subprocess.Popen[bytes]:
    directory = launch.run_directory
    with (directory / STDOUT).open("wb") as out, (directory / STDERR).open("wb") as err:
        return subprocess.Popen(
            list(launch.command),
            env=dict(launch.environment),
            cwd=directory,
            stdin=subprocess.DEVNULL,
            stdout=out,
            stderr=err,
        )


def _find_exit_status(process: subprocess.Popen[bytes], seconds: float) -> int | None:
    try:
        return process.wait(timeout=seconds)
    except subprocess.TimeoutExpired:
        return None


def _write_new_output(
    out: _Tail, err: _Tail, watch: PhaseWatch, log: SolverLog, *, is_final: bool
) -> None:
    printed = out.read(is_final=is_final)
    watch.set_phase_from_lines(printed)
    lines = [*printed, *err.read(is_final=is_final)]
    if lines:
        at = datetime.now(UTC)
        log.write([LogLine(at=at, source=LogSource.SOLVER, text=text) for text in lines])


def _end_runtime(process: subprocess.Popen[bytes], grace_seconds: float) -> None:
    """SIGTERM, then SIGKILL once the grace has passed; on Windows both terminate it."""
    if process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=grace_seconds)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
