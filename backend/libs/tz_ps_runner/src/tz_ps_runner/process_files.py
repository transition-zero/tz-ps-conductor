"""The files a solve process and the process that started it pass between them, all in
one directory that belongs to the one solve.

Not stdout: HiGHS writes from C to file descriptor 1.
"""

from __future__ import annotations

import logging
import os
import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError
from tz_ps_models import FailureReason, LogLine
from tz_ps_ports import NetworkHandoverRecord, SolverLog

REQUEST_FILE = "request.json"
RESULT_FILE = "result.json"
LOG_FILE = "log.jsonl"
_PARTIAL_SUFFIX = ".part"
_ENCODING = "utf-8"
_MEBIBYTE = 1024**2
_GIBIBYTE = 1024**3

logger = logging.getLogger(__name__)


class ProcessRequest(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    framework: str
    solve_id: str
    params: dict[str, object]
    input_handover: NetworkHandoverRecord
    output_handover: NetworkHandoverRecord
    memory_limit_bytes: int


class Solved(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: Literal["solved"] = "solved"


class Refused(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: Literal["refused"] = "refused"
    reason: FailureReason
    detail: str | None = None


class Transient(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    kind: Literal["transient"] = "transient"
    detail: str


def build_out_of_memory(limit_bytes: int) -> Refused:
    return Refused(
        reason=FailureReason.OUT_OF_MEMORY,
        detail=f"the solve went over its memory limit of {_describe_bytes(limit_bytes)}",
    )


def _describe_bytes(count: int) -> str:
    if count >= _GIBIBYTE:
        return f"{count / _GIBIBYTE:.1f} GiB"
    return f"{count / _MEBIBYTE:.1f} MiB"


ProcessResult = Annotated[Solved | Refused | Transient, Field(discriminator="kind")]
_RESULT = TypeAdapter[ProcessResult](ProcessResult)


def write_request(directory: Path, request: ProcessRequest) -> None:
    (directory / REQUEST_FILE).write_text(request.model_dump_json(), encoding=_ENCODING)


def read_request(directory: Path) -> ProcessRequest:
    return ProcessRequest.model_validate_json((directory / REQUEST_FILE).read_text(_ENCODING))


def write_result(directory: Path, result: ProcessResult) -> None:
    """Replaces the file whole, so a reader never sees half a result."""
    partial = directory / f"{RESULT_FILE}{_PARTIAL_SUFFIX}"
    partial.write_bytes(_RESULT.dump_json(result))
    os.replace(partial, directory / RESULT_FILE)


def find_result(directory: Path) -> ProcessResult | None:
    try:
        return _RESULT.validate_json((directory / RESULT_FILE).read_bytes())
    except FileNotFoundError:
        return None


class FileSolverLog(SolverLog):
    """Writes one JSON document per line, which ``LogFileReader`` reads back."""

    def __init__(self, directory: Path) -> None:
        self._path = directory / LOG_FILE
        self._lock = threading.Lock()

    def write(self, lines: Sequence[LogLine]) -> None:
        text = "".join(f"{line.model_dump_json()}\n" for line in lines)
        with self._lock, self._path.open("a", encoding=_ENCODING) as file:
            file.write(text)


class LogFileReader:
    """Passes on each whole line once; a line the writer has not finished waits for the
    next read. Raises nothing, because a solve does not fail for want of its log."""

    def __init__(self, directory: Path, log: SolverLog) -> None:
        self._path = directory / LOG_FILE
        self._log = log
        self._read_to = 0
        self._partial = b""

    def pass_on_new_lines(self) -> None:
        lines = [line for raw in self._read_whole_lines() if (line := self._parse(raw))]
        if lines:
            self._log.write(lines)

    def _read_whole_lines(self) -> list[bytes]:
        try:
            with self._path.open("rb") as file:
                file.seek(self._read_to)
                chunk = file.read()
        except FileNotFoundError:
            return []
        except OSError as error:
            logger.warning("could not read the solve process's log %s: %s", self._path, error)
            return []
        self._read_to += len(chunk)
        *complete, self._partial = (self._partial + chunk).split(b"\n")
        return complete

    def _parse(self, raw: bytes) -> LogLine | None:
        try:
            return LogLine.model_validate_json(raw)
        except ValidationError:
            logger.warning("skipping a line of the solve process's log that is not a log line")
            return None
