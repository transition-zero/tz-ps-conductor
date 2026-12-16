"""The solve process's preparation of one solve: ``build_prepared_solve`` is the
``PreparedSolveFactory`` the composition root gives ``tz_ps_runner.LocalProcessSolver``.
"""

from __future__ import annotations

import importlib.metadata
import os
import sys
from pathlib import Path

from tz_ps_datawarehouse import StorageConfig
from tz_ps_durable_runner import DurableConfig
from tz_ps_models import FailureReason, NamedModel
from tz_ps_ports import (
    MeasuresRequest,
    MeasuresRequestRecord,
    MeasuresWriter,
    SolveError,
    SolveLimits,
    Solver,
    SolverDependencies,
    SolveRequest,
    SolveRequestRecord,
    SolverLog,
)
from tz_ps_runner import PreparedMeasures, PreparedSolve, SolveProcessLog, SolverRegistry

from tz_ps_conductor.dependencies import (
    build_logging_config,
    build_memory_limits,
    build_object_store,
    discover_frameworks,
    get_config,
)
from tz_ps_conductor.gurobi_config import GurobiConfig
from tz_ps_conductor.logging_config import configure_forwarded_logging

MEASURES_NICENESS = 19
"""The lowest priority Linux gives a task, so a request the API serves takes the core
first."""

SOLVE_RUNTIME_ENTRY_POINT_GROUP = "tz_ps_conductor.solve_runtimes"
"""Each solver names, under its framework's name in any case, the module whose import loads
every library its solve needs, so this process can import it before the memory limit."""


def build_prepared_solve(
    storage: StorageConfig, request: SolveRequestRecord, directory: Path, log: SolveProcessLog
) -> PreparedSolve:
    """The composition root binds ``storage``, the API's own, so the solve reaches the
    handovers through the store the API wrote them with."""
    configure_forwarded_logging(build_logging_config(), log.write_log_record)
    # Discovered here, so the lazy discovery never configures logging again.
    discover_frameworks()
    return _build_from_the_registry(storage, request, directory, log)


def build_prepared_measures(
    storage: StorageConfig, request: MeasuresRequestRecord, directory: Path, log: SolveProcessLog
) -> PreparedMeasures:
    """``build_prepared_solve``'s counterpart for the measures of a network solved before."""
    set_low_process_priority()
    configure_forwarded_logging(build_logging_config(), log.write_log_record)
    discover_frameworks()
    dependencies = _build_solver_dependencies(
        storage, build_memory_limits().build_measures_limits_in(directory)
    )
    solver = _get_solver(dependencies, request.framework)
    if not isinstance(solver, MeasuresWriter):
        raise SolveError(
            FailureReason.SOLVER_ERROR,
            f"the {request.framework} solver cannot work out the measures of a solved network",
        )
    return PreparedMeasures(
        solver, MeasuresRequest.build_from_record(request, dependencies.object_store, log)
    )


def set_low_process_priority() -> None:
    """Linux alone counts a thread as a task, and Windows has no ``setpriority``, so a
    process elsewhere keeps the priority it was started with."""
    if sys.platform == "linux":
        os.setpriority(os.PRIO_PROCESS, 0, MEASURES_NICENESS)


def _build_from_the_registry(
    storage: StorageConfig, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    dependencies = _build_solver_dependencies(
        storage, build_memory_limits().build_limits_in(directory)
    )
    solver = _get_solver(dependencies, request.framework)
    solve_request = SolveRequest.build_from_record(request, dependencies.object_store, log)
    return PreparedSolve(solver, solve_request)


def _get_solver(dependencies: SolverDependencies, framework: str) -> Solver:
    registry = SolverRegistry(dependencies)
    registry.discover_framework(framework)
    solver = registry.get_solver(framework)
    load_solve_runtime(framework)
    return solver


def load_solve_runtime(framework: str) -> None:
    # Before the memory limit: a library loaded under the limit can fail to reserve its memory,
    # and OpenBLAS then ends the process.
    name = NamedModel.normalise_name(framework, "framework name")
    for entry_point in importlib.metadata.entry_points(group=SOLVE_RUNTIME_ENTRY_POINT_GROUP):
        if NamedModel.normalise_name(entry_point.name) == name:
            entry_point.load()


def _build_solver_dependencies(storage: StorageConfig, limits: SolveLimits) -> SolverDependencies:
    """Each caller spills into the work's own directory, so a solver that clears its
    scratch space when it is created clears no other work's."""
    return SolverDependencies(
        build_object_store(storage),
        limits,
        get_config(DurableConfig).log_poll_seconds,
        get_config(GurobiConfig).licence_file,
    )
