"""The solve process's preparation of one solve: ``build_prepared_solve`` is the
``PreparedSolveFactory`` the composition root gives ``tz_ps_runner.LocalProcessSolver``.
"""

from __future__ import annotations

import importlib.metadata
from pathlib import Path

from tz_ps_datawarehouse import StorageConfig
from tz_ps_durable_runner import DurableConfig
from tz_ps_models import NamedModel
from tz_ps_ports import SolverDependencies, SolveRequest, SolveRequestRecord, SolverLog
from tz_ps_runner import PreparedSolve, SolveProcessLog, SolverRegistry

from tz_ps_composer.compute_config import ComputeConfig
from tz_ps_composer.dependencies import (
    build_logging_config,
    build_memory_limits,
    build_object_store,
    discover_frameworks,
    get_config,
    read_solver_config,
)
from tz_ps_composer.logging_config import configure_forwarded_logging

SOLVE_RUNTIME_ENTRY_POINT_GROUP = "tz_ps_composer.solve_runtimes"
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


def _build_from_the_registry(
    storage: StorageConfig, request: SolveRequestRecord, directory: Path, log: SolverLog
) -> PreparedSolve:
    dependencies = _build_solver_dependencies(storage, directory)
    registry = SolverRegistry(dependencies, read_config=read_solver_config)
    registry.discover_framework(request.framework)
    solver = registry.get_solver(request.framework)
    _load_solve_runtime(request.framework)
    solve_request = SolveRequest.build_from_record(request, dependencies.object_store, log)
    return PreparedSolve(solver, solve_request)


def _load_solve_runtime(framework: str) -> None:
    # Before the memory limit: a library loaded under the limit can fail to reserve its memory,
    # and OpenBLAS then ends the process.
    name = NamedModel.normalise_name(framework, "framework name")
    for entry_point in importlib.metadata.entry_points(group=SOLVE_RUNTIME_ENTRY_POINT_GROUP):
        if NamedModel.normalise_name(entry_point.name) == name:
            entry_point.load()


def _build_solver_dependencies(storage: StorageConfig, directory: Path) -> SolverDependencies:
    """The solve's own directory is its spill directory, so a solver that clears its
    scratch space when it is created clears no other solve's."""
    memory = build_memory_limits()
    return SolverDependencies(
        build_object_store(storage),
        memory.build_limits_in(directory),
        get_config(DurableConfig).log_poll_seconds,
        get_config(ComputeConfig).build_runtime_allowances(memory),
        storage_root=storage.resolved_root_path,
    )
