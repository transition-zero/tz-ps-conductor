"""The PyPSA solver — pure compute, implementing the ``tz_ps_ports`` Solver contract."""

from __future__ import annotations

import importlib.util
import time
from typing import TYPE_CHECKING

from tz_ps_models import (
    OBJECTIVE,
    SOLVE_TIME,
    FailureReason,
    RunAttribute,
    RunResult,
)
from tz_ps_ports import SolveFailure, Solver, SolveRequest
from tz_ps_pypsa import FRAMEWORK_NAME

if TYPE_CHECKING:
    import pypsa

_OPTIMAL_STATUS = "ok"


def _pypsa_is_importable() -> bool:
    """Whether the pypsa runtime can be imported. Side-effect free."""
    return importlib.util.find_spec("pypsa") is not None


def _failure_reason(condition: str) -> FailureReason:
    # Covers "infeasible_or_unbounded": HiGHS presolve cannot always split the two.
    if condition.startswith("infeasible"):
        return FailureReason.INFEASIBLE
    return FailureReason.SOLVER_ERROR


class PyPSASolver(Solver):
    framework = FRAMEWORK_NAME

    def is_provisioned(self) -> bool:
        return _pypsa_is_importable()

    def solve(self, request: SolveRequest) -> RunResult:
        from tz_ps_solver_pypsa.statics import export_pypsa_network, extract_results

        model = request.model
        pypsa_network = export_pypsa_network(model)
        seconds = self._optimize(pypsa_network)
        solved = extract_results(model, pypsa_network, request.destination)
        return RunResult(
            framework_name=model.framework_name,
            timesteps=solved.timesteps,
            attributes=(
                RunAttribute(name=OBJECTIVE, value=self._objective_of(pypsa_network)),
                RunAttribute(name=SOLVE_TIME, value=seconds),
            ),
            result_parameters=solved.parameters,
            series=solved.series,
        )

    def _objective_of(self, pypsa_network: pypsa.Network) -> float:
        """pypsa types the objective optional, so an absent one is a fault."""
        objective = pypsa_network.objective
        if objective is None:
            raise SolveFailure(
                FailureReason.SOLVER_ERROR, detail="pypsa solved but reported no objective"
            )
        return float(objective)

    def _optimize(self, pypsa_network: pypsa.Network) -> float:
        """Returns the wall-clock seconds the solve took, which nothing else reports."""
        # TODO(#39): let params select the solver and pass its options; defaults to HiGHS.
        started = time.monotonic()
        status, condition = pypsa_network.optimize(include_objective_constant=False)
        if status != _OPTIMAL_STATUS:
            raise SolveFailure(
                _failure_reason(condition), detail=f"pypsa solve {status}: {condition}"
            )
        return time.monotonic() - started
