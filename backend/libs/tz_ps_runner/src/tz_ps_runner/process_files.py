"""HiGHS writes from C to file descriptor 1, so no data may travel on stdout: the solve
process passes its request, response and log through files in the solve's directory.
"""

from __future__ import annotations

import logging
import os
import threading
from collections.abc import Sequence
from pathlib import Path
from typing import Annotated

from pydantic import Field, TypeAdapter, ValidationError
from tz_ps_models import LogLine
from tz_ps_ports import SolveRequestRecord, SolveResponse, SolverLog

REQUEST_FILE = "request.json"
RESPONSE_FILE = "response.json"
LOG_FILE = "log.jsonl"
_PARTIAL_SUFFIX = ".part"
_ENCODING = "utf-8"

logger = logging.getLogger(__name__)

_REQUEST = TypeAdapter(SolveRequestRecord)
_RESPONSE = TypeAdapter[SolveResponse](Annotated[SolveResponse, Field(discriminator="kind")])


def write_request(directory: Path, request: SolveRequestRecord) -> None:
    (directory / REQUEST_FILE).write_bytes(_REQUEST.dump_json(request))


def read_request(directory: Path) -> SolveRequestRecord:
    return _REQUEST.validate_json((directory / REQUEST_FILE).read_bytes())


def write_response(directory: Path, response: SolveResponse) -> None:
    """Replaces the file whole, so a reader never sees half a response."""
    partial = directory / f"{RESPONSE_FILE}{_PARTIAL_SUFFIX}"
    partial.write_bytes(_RESPONSE.dump_json(response))
    os.replace(partial, directory / RESPONSE_FILE)


def find_response(directory: Path) -> SolveResponse | None:
    try:
        return _RESPONSE.validate_json((directory / RESPONSE_FILE).read_bytes())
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
