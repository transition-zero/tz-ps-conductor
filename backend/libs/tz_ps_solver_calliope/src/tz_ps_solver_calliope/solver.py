"""The Calliope solver: pure compute, implementing the ``tz_ps_ports`` Solver contract."""

from __future__ import annotations

import importlib.util

from tz_ps_calliope import FRAMEWORK_NAME
from tz_ps_calliope.solve_options import FIX_OPTIMAL_CAPACITIES
from tz_ps_ports import (
    MeasuresRequest,
    MeasuresWriter,
    NetworkHandover,
    Solver,
    SolverDependencies,
    SolveRequest,
)


def _is_calliope_importable() -> bool:
    return importlib.util.find_spec("calliope") is not None


class CalliopeSolver(Solver, MeasuresWriter):
    framework = FRAMEWORK_NAME
    measures_revision = "1"

    def __init__(self, dependencies: SolverDependencies) -> None:
        self._limits = dependencies.limits

    def is_provisioned(self) -> bool:
        return _is_calliope_importable()

    def solve(self, request: SolveRequest) -> NetworkHandover:
        # Imported here so that discovering the entry point and asking whether the solver
        # is provisioned import neither Calliope nor DuckDB.
        from tz_ps_solver_calliope._fix_capacities import solve_fix
        from tz_ps_solver_calliope.solve import solve_handover

        if request.method == FIX_OPTIMAL_CAPACITIES:
            solve_fix(request, self._limits)
        else:
            solve_handover(request, self._limits)
        return request.output_handover

    def write_measures(self, request: MeasuresRequest) -> None:
        from tz_ps_solver_calliope.solve import write_measures_of_solved

        write_measures_of_solved(request, self._limits)
