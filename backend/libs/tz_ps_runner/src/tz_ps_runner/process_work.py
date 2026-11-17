"""One unit of work a child process runs: the record that reaches it, and what it builds
to carry the work out. A new kind of work joins both ``ProcessRecord`` and
``PreparedWork``, which ``local_process_solver`` dispatches on."""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

from tz_ps_models import HandoverKeys, ObjectKey
from tz_ps_ports import (
    MeasuresRequest,
    MeasuresRequestRecord,
    MeasuresWriter,
    Solver,
    SolveRequest,
    SolveRequestRecord,
    SolverLog,
)


@dataclass(frozen=True)
class PreparedSolve:
    solver: Solver
    request: SolveRequest


@dataclass(frozen=True)
class PreparedMeasures:
    writer: MeasuresWriter
    request: MeasuresRequest


@dataclass(frozen=True)
class ExportFileRecord:
    """One export's write: the version as an input handover, and the key its file goes to."""

    export_id: str
    file_format: str
    framework: str
    handover: HandoverKeys
    file_key: ObjectKey
    log_context: dict[str, str] = field(default_factory=dict)

    @property
    def solve_id(self) -> str:
        """Names the work as ``SolveRequest.solve_id`` does."""
        return self.export_id


@dataclass(frozen=True)
class PreparedExport:
    write: Callable[[], None]
    request: ExportFileRecord


class SolveProcessLog(SolverLog, Protocol):
    def write_log_record(self, record: logging.LogRecord) -> None:
        """Hand ``record`` to the process that started this one, which handles it on the
        logger it names without checking that logger's level, so the level a record is
        made at here is the only level filter it passes. Raises when the pipe is closed."""
        ...


PreparedSolveFactory = Callable[[SolveRequestRecord, Path, SolveProcessLog], PreparedSolve]
"""Builds the solver and the request in the solve process, and loads every library the
solve needs, because a library loaded under the memory limit can fail to reserve its
memory. The solve process imports it by name, so it must be a module-level function or a
``functools.partial`` of one. The directory is the solve's own, and is removed when the
solve ends."""

PreparedMeasuresFactory = Callable[[MeasuresRequestRecord, Path, SolveProcessLog], PreparedMeasures]
"""``PreparedSolveFactory``'s counterpart for working out the measures of a network solved
before, under the same rules."""

PreparedExportFactory = Callable[[ExportFileRecord, Path, SolveProcessLog], PreparedExport]
"""``PreparedSolveFactory``'s counterpart for writing an export's file, under the same
rules."""

ProcessRecord = SolveRequestRecord | MeasuresRequestRecord | ExportFileRecord
"""What reaches the child process. Each member carries a ``solve_id`` that names the work."""

PreparedWork = PreparedSolve | PreparedMeasures | PreparedExport
"""What a factory builds in the child process, for one ``ProcessRecord``."""
