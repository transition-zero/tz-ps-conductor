from __future__ import annotations

import logging
import shutil
import subprocess
import uuid
from dataclasses import dataclass
from pathlib import Path

from tz_ps_models import FailureReason, SolveOptions
from tz_ps_ports import (
    NetworkHandover,
    SolvedResponse,
    SolveError,
    SolveErrorResponse,
    SolveOptionsBuilder,
    Solver,
    SolveRequest,
    SolveResponse,
    TransientSolveError,
)

from tz_ps_runner.process_files import LogFileReader, find_response, write_request

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class SolveProcessSettings:
    command: tuple[str, ...]
    """Starts the solve process; the solve's directory is appended as the last argument.
    The process must exit when its stdin closes, which is how it learns that this
    process is gone."""

    work_directory: Path
    """Holds one directory for each solve that runs now, and nothing else."""

    poll_seconds: float


class ProcessSolver(Solver, SolveOptionsBuilder):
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
            write_request(directory, request.build_record(self.framework))
            exit_code = self._run_process(directory, request)
            response = find_response(directory)
        finally:
            shutil.rmtree(directory, ignore_errors=True)
        return _take_response(response, exit_code, request)

    def _run_process(self, directory: Path, request: SolveRequest) -> int:
        log = LogFileReader(directory, request.log)
        # The stdin pipe stays open, unwritten, until the process ends; leaving the block
        # by any route closes it, which stops the process.
        with subprocess.Popen(
            [*self._settings.command, str(directory)], stdin=subprocess.PIPE
        ) as process:
            exit_code = self._wait_for_exit(process, log)
        log.pass_on_new_lines()
        return exit_code

    def _wait_for_exit(self, process: subprocess.Popen[bytes], log: LogFileReader) -> int:
        while True:
            try:
                return process.wait(timeout=self._settings.poll_seconds)
            except subprocess.TimeoutExpired:
                log.pass_on_new_lines()


def _take_response(
    response: SolveResponse | None, exit_code: int, request: SolveRequest
) -> NetworkHandover:
    if isinstance(response, SolvedResponse):
        return request.output_handover
    if isinstance(response, SolveErrorResponse):
        raise SolveError(response.reason, response.detail)
    if response is not None:
        raise TransientSolveError(response.detail)
    raise SolveError(
        FailureReason.SOLVER_ERROR,
        f"the solve process exited with code {exit_code} and wrote no response",
    )


def discard_left_solve_directories(work_directory: Path) -> None:
    """Call it before any solve of this process starts: it deletes the directory of a
    running solve too."""
    if not work_directory.is_dir():
        return
    for left in work_directory.iterdir():
        shutil.rmtree(left, ignore_errors=True)
