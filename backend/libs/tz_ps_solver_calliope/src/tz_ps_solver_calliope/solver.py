"""The Calliope solver: pure compute, implementing the ``tz_ps_ports`` Solver contract."""

from __future__ import annotations

import importlib
import importlib.util

from tz_ps_calliope import FRAMEWORK_NAME
from tz_ps_ports import (
    NetworkHandover,
    Solver,
    SolverDependencies,
    SolveRequest,
    SolveRuntimeLoader,
)

_SOLVE_MODULES = ("duckdb", "calliope.model", "tz_ps_solver_calliope._solve")


def _is_calliope_importable() -> bool:
    return importlib.util.find_spec("calliope") is not None


class CalliopeSolver(Solver, SolveRuntimeLoader):
    framework = FRAMEWORK_NAME

    def __init__(self, dependencies: SolverDependencies) -> None:
        self._limits = dependencies.limits

    def is_provisioned(self) -> bool:
        return _is_calliope_importable()

    def load_solve_runtime(self) -> None:
        for module in _SOLVE_MODULES:
            importlib.import_module(module)

    def solve(self, request: SolveRequest) -> NetworkHandover:
        # Imported here so that discovering the entry point and asking whether the solver
        # is provisioned import neither Calliope nor DuckDB.
        from tz_ps_solver_calliope._solve import solve_handover

        solve_handover(request, self._limits)
        return request.output_handover
