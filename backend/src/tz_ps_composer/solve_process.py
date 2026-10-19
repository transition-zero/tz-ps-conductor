"""One solve, in the process ``tz_ps_runner.LocalProcessSolver`` starts for it: ``solve``
is the target the composition root gives it.
"""

from __future__ import annotations

import importlib.metadata
import logging
from dataclasses import dataclass
from pathlib import Path

from tz_ps_datawarehouse import StorageConfig
from tz_ps_durable_runner import DurableConfig
from tz_ps_models import FailureReason, NamedModel
from tz_ps_ports import (
    SolvedResponse,
    SolveError,
    SolveErrorResponse,
    Solver,
    SolverDependencies,
    SolveRequest,
    SolveRequestRecord,
    SolveResponse,
    SolverLog,
    TransientSolveError,
    TransientSolveErrorResponse,
)
from tz_ps_runner import SolverRegistry

from tz_ps_composer.compute_config import ComputeConfig
from tz_ps_composer.dependencies import build_object_store, discover_frameworks, get_config
from tz_ps_composer.logging_config import LoggingConfig, configure_logging
from tz_ps_composer.memory_limit import limit_memory

SOLVE_RUNTIME_ENTRY_POINT_GROUP = "tz_ps_composer.solve_runtimes"
"""Each solver names, under its framework's name in any case, the module whose import loads
every library its solve needs, so this process can import it before the memory limit."""
_BYTES_PER_MIB = 1024**2
_BYTES_PER_GIB = 1024**3

logger = logging.getLogger(__name__)


def solve(request: SolveRequestRecord, directory: Path, log: SolverLog) -> SolveResponse:
    """Do not narrow the guard: an escape sends no response, and the starting process
    then reports a fault with no cause."""
    # The file handler rotates, and two processes must not rotate one file.
    configure_logging(get_config(LoggingConfig).model_copy(update={"file": None}))
    # Discovered here, so the lazy discovery never configures logging again.
    discover_frameworks()
    limit_bytes = get_config(ComputeConfig).solve_memory_limit_bytes
    try:
        return _solve_under_the_limit(_prepare(request, directory, log), limit_bytes)
    except TransientSolveError as failure:
        return TransientSolveErrorResponse(detail=failure.detail)
    except SolveError as failure:
        return SolveErrorResponse(reason=failure.reason, detail=failure.detail)
    except Exception as failure:
        logger.exception("the solve process failed for solve %r", request.solve_id)
        return SolveErrorResponse(
            reason=FailureReason.SOLVER_ERROR, detail=f"{type(failure).__name__}: {failure}"
        )


@dataclass(frozen=True)
class _PreparedSolve:
    solver: Solver
    request: SolveRequest


def _prepare(request: SolveRequestRecord, directory: Path, log: SolverLog) -> _PreparedSolve:
    dependencies = _build_solver_dependencies(directory)
    solver = SolverRegistry(dependencies).get_solver(request.framework)
    _load_solve_runtime(request.framework)
    solve_request = SolveRequest.build_from_record(request, dependencies.object_store, log)
    return _PreparedSolve(solver, solve_request)


def _load_solve_runtime(framework: str) -> None:
    # Before limit_memory: a library loaded under the limit can fail to reserve its memory,
    # and OpenBLAS then ends the process.
    name = NamedModel.normalise_name(framework, "framework name")
    for entry_point in importlib.metadata.entry_points(group=SOLVE_RUNTIME_ENTRY_POINT_GROUP):
        if NamedModel.normalise_name(entry_point.name) == name:
            entry_point.load()


def _build_solver_dependencies(directory: Path) -> SolverDependencies:
    """The solve's own directory is its spill directory, so a solver that clears its
    scratch space when it is created clears no other solve's."""
    return SolverDependencies(
        build_object_store(get_config(StorageConfig)),
        get_config(ComputeConfig).build_limits_in(directory),
        get_config(DurableConfig).log_poll_seconds,
    )


def _solve_under_the_limit(prepared: _PreparedSolve, limit_bytes: int) -> SolveResponse:
    limit_memory(limit_bytes)
    try:
        prepared.solver.solve(prepared.request)
    except MemoryError:
        return _build_out_of_memory(limit_bytes)
    return SolvedResponse()


def _build_out_of_memory(limit_bytes: int) -> SolveErrorResponse:
    return SolveErrorResponse(
        reason=FailureReason.OUT_OF_MEMORY,
        detail=f"the solve went over its memory limit of {_describe_bytes(limit_bytes)}",
    )


def _describe_bytes(count: int) -> str:
    if count >= _BYTES_PER_GIB:
        return f"{count / _BYTES_PER_GIB:.1f} GiB"
    return f"{count / _BYTES_PER_MIB:.1f} MiB"
