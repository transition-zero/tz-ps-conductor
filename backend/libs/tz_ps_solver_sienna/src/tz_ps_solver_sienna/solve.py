"""One solve. The ``tz_ps_composer.solve_runtimes`` entry point names this module, so a
solve process imports it, and every library a solve needs, before its memory limit applies.
"""

from __future__ import annotations

import os
from datetime import UTC, datetime
from pathlib import Path

from tz_ps_models import FailureReason, LogLine, LogSource
from tz_ps_ports import SolveError, SolverDependencies, SolveRequest
from tz_ps_solver_support import SolvedNetwork, write_output_handover

from tz_ps_solver_sienna.exit_status import raise_for_exit, read_result, validate_memory_limit
from tz_ps_solver_sienna.input_model import InputModel, read_input_model
from tz_ps_solver_sienna.launcher import Launch, run_runtime
from tz_ps_solver_sienna.parameters import RunParameters, read_run_parameters
from tz_ps_solver_sienna.phases import PhaseWatch
from tz_ps_solver_sienna.results import (
    build_result_metadata,
    build_solved_frames,
    build_solved_network,
    read_rows,
)
from tz_ps_solver_sienna.run_directory import open_run_directory, write_inputs
from tz_ps_solver_sienna.runtime import Runtime


def solve_handover(
    request: SolveRequest, dependencies: SolverDependencies, runtime: Runtime | None, remedy: str
) -> None:
    validate_memory_limit(dependencies.runtime_allowances)
    parameters = read_run_parameters(request.params)
    if runtime is None:
        raise SolveError(FailureReason.SOLVER_NOT_PROVISIONED, remedy)
    limits = dependencies.limits
    read = read_input_model(request.input_handover, limits)
    with open_run_directory(None if limits is None else limits.spill_directory) as directory:
        write_inputs(directory, read.model, parameters)
        _solve_in_a_run_directory(request, dependencies, runtime, directory, parameters)
        solved = _read_solved(request, dependencies, directory, read)
    write_output_handover(request.output_handover, solved, limits)


def _solve_in_a_run_directory(
    request: SolveRequest,
    dependencies: SolverDependencies,
    runtime: Runtime,
    directory: Path,
    parameters: RunParameters,
) -> None:
    limits = dependencies.limits
    allowances = dependencies.runtime_allowances
    command = runtime.build_command(
        directory, heap_size_hint_bytes=None if limits is None else limits.memory_limit_bytes
    )
    request.log.write(
        [LogLine(at=datetime.now(UTC), source=LogSource.COMPOSER, text=" ".join(command))]
    )
    launch = Launch(
        command,
        runtime.build_environment(dict(os.environ)),
        directory,
        dependencies.log_poll_seconds,
        allowances.grace_seconds,
    )
    exited = run_runtime(launch, PhaseWatch(allowances, parameters.time_limit), request.log)
    raise_for_exit(exited, directory, allowances)


def _read_solved(
    request: SolveRequest, dependencies: SolverDependencies, directory: Path, read: InputModel
) -> SolvedNetwork:
    rows = read_rows(directory, request.input_handover, dependencies.limits)
    frames = build_solved_frames(rows, read.model, read.timesteps)
    metadata = build_result_metadata(read_result(directory))
    return build_solved_network(read.model, read.timesteps, metadata, frames)
