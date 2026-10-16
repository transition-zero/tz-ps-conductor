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
    SolveError,
    SolveOptionsBuilder,
    Solver,
    SolveRequest,
    TransientSolveError,
)

from tz_ps_runner.process_files import (
    LogFileReader,
    ProcessRequest,
    ProcessResult,
    Refused,
    Solved,
    find_result,
    write_request,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class SolveProcessSettings:
    command: tuple[str, ...]
    """Starts the solve process; the solve's directory is appended as the last argument.
    The process must exit when its stdin closes, which is how it learns that this
    process is gone."""

    memory_limit_bytes: int
    work_directory: Path
    """Holds one directory for each solve that runs now, and nothing else."""

    poll_seconds: float


class ProcessSolver(Solver, SolveOptionsBuilder):
    """Runs each solve of ``solver`` in a new process, so a solve that crashes or runs
    out of memory fails alone."""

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
            write_request(directory, self._build_process_request(request))
            exit_code = self._run_process(directory, request)
            result = find_result(directory)
        finally:
            shutil.rmtree(directory, ignore_errors=True)
        return _answer(result, exit_code, request)

    def _build_process_request(self, request: SolveRequest) -> ProcessRequest:
        return ProcessRequest(
            framework=self.framework,
            solve_id=request.solve_id,
            params=dict(request.params),
            input_handover=request.input_handover.as_record(),
            output_handover=request.output_handover.as_record(),
            memory_limit_bytes=self._settings.memory_limit_bytes,
        )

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


def _answer(result: ProcessResult | None, exit_code: int, request: SolveRequest) -> NetworkHandover:
    if isinstance(result, Solved):
        return request.output_handover
    if isinstance(result, Refused):
        raise SolveError(result.reason, result.detail)
    if result is not None:
        raise TransientSolveError(result.detail)
    raise SolveError(
        FailureReason.SOLVER_ERROR,
        f"the solve process exited with code {exit_code} and wrote no result",
    )


def discard_left_solve_directories(work_directory: Path) -> None:
    """Call it before any solve of this process starts: it deletes the directory of a
    running solve too."""
    if not work_directory.is_dir():
        return
    for left in work_directory.iterdir():
        shutil.rmtree(left, ignore_errors=True)
