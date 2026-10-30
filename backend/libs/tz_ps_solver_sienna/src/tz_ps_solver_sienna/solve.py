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

from tz_ps_solver_sienna.container import ContainerRuntime
from tz_ps_solver_sienna.exit_status import (
    build_out_of_memory_detail,
    raise_for_exit,
    read_result,
    validate_memory_limit,
)
from tz_ps_solver_sienna.input_model import InputModel, read_input_model
from tz_ps_solver_sienna.launcher import Launch, RuntimeExit, run_runtime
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
    request: SolveRequest,
    dependencies: SolverDependencies,
    runtime: Runtime | ContainerRuntime | None,
    remedy: str,
) -> None:
    """A container's memory limit is its own, so only a runtime that runs as a subprocess,
    and inherits the solve process's limit, is refused for that limit."""
    if not isinstance(runtime, ContainerRuntime):
        validate_memory_limit(dependencies.runtime_allowances)
    parameters = read_run_parameters(request.params)
    if runtime is None:
        raise SolveError(FailureReason.SOLVER_NOT_PROVISIONED, remedy)
    limits = dependencies.limits
    read = read_input_model(request.input_handover, limits)
    with open_run_directory(None if limits is None else limits.spill_directory) as directory:
        write_inputs(directory, read.model, parameters)
        if isinstance(runtime, ContainerRuntime):
            _solve_in_a_container(request, dependencies, runtime, directory, parameters)
        else:
            _solve_in_a_subprocess(request, dependencies, runtime, directory, parameters)
        solved = _read_solved(request, dependencies, directory, read)
    write_output_handover(request.output_handover, solved, limits)


def _solve_in_a_subprocess(
    request: SolveRequest,
    dependencies: SolverDependencies,
    runtime: Runtime,
    directory: Path,
    parameters: RunParameters,
) -> None:
    limits = dependencies.limits
    command = runtime.build_command(
        directory, heap_size_hint_bytes=None if limits is None else limits.memory_limit_bytes
    )
    exited = _run(request, dependencies, command, directory, parameters)
    raise_for_exit(exited, directory, dependencies.runtime_allowances.solve_memory_limit_bytes)


def _solve_in_a_container(
    request: SolveRequest,
    dependencies: SolverDependencies,
    runtime: ContainerRuntime,
    directory: Path,
    parameters: RunParameters,
) -> None:
    """The container is removed whatever the outcome: it has no ``--rm``, so that its state
    can be read once it exits."""
    name = runtime.build_name(request.solve_id, directory)
    command = runtime.build_command(directory, name=name, solve_id=request.solve_id)
    limit = runtime.memory_limit_bytes
    try:
        exited = _run(request, dependencies, command, directory, parameters)
        if exited.code != 0 and runtime.is_oom_killed(name):
            raise SolveError(FailureReason.OUT_OF_MEMORY, build_out_of_memory_detail(limit))
    finally:
        runtime.discard(name)
    raise_for_exit(exited, directory, limit)


def _run(
    request: SolveRequest,
    dependencies: SolverDependencies,
    command: list[str],
    directory: Path,
    parameters: RunParameters,
) -> RuntimeExit:
    allowances = dependencies.runtime_allowances
    request.log.write(
        [LogLine(at=datetime.now(UTC), source=LogSource.COMPOSER, text=" ".join(command))]
    )
    launch = Launch(
        command,
        dict(os.environ),
        directory,
        dependencies.log_poll_seconds,
        allowances.grace_seconds,
    )
    return run_runtime(launch, PhaseWatch(allowances, parameters.time_limit), request.log)


def _read_solved(
    request: SolveRequest, dependencies: SolverDependencies, directory: Path, read: InputModel
) -> SolvedNetwork:
    rows = read_rows(directory, request.input_handover, dependencies.limits)
    frames = build_solved_frames(rows, read.model, read.timesteps)
    metadata = build_result_metadata(read_result(directory))
    return build_solved_network(read.model, read.timesteps, metadata, frames)
