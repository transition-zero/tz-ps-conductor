"""The PyPSA solver — pure compute, implementing the ``tz_ps_ports`` Solver contract."""

from __future__ import annotations

import importlib.util
import time
from typing import TYPE_CHECKING

from tz_ps_models import FailureReason
from tz_ps_ports import (
    NetworkHandover,
    SolveFailure,
    Solver,
    SolverDependencies,
    SolveRequest,
)
from tz_ps_pypsa import FRAMEWORK_NAME

if TYPE_CHECKING:
    import pypsa

    from tz_ps_solver_pypsa.statics import SolvedNetwork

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

    def __init__(self, dependencies: SolverDependencies) -> None:
        # The runner gives this solver both handovers and a handover holds its own store,
        # so `dependencies.object_store` has nothing to do here.
        self._limits = dependencies.limits

    def is_provisioned(self) -> bool:
        return _pypsa_is_importable()

    def solve(self, request: SolveRequest) -> NetworkHandover:
        from tz_ps_solver_pypsa._input_handover import read_input_handover
        from tz_ps_solver_pypsa.statics import SolveOutcome, extract_results

        read = read_input_handover(request.input_handover, self._limits)
        seconds = self._optimize(read.network)
        outcome = SolveOutcome(self._objective_of(read.network), seconds)
        return self._written(request, extract_results(read.model, read.network, outcome))

    def _written(self, request: SolveRequest, solved: SolvedNetwork) -> NetworkHandover:
        from tz_ps_solver_pypsa._output_handover import write_output_handover

        try:
            write_output_handover(request.output_handover, solved, self._limits)
        except Exception:
            # A write through a handover commits when its stream closes, so a half
            # written object outlives the failure unless this takes it back out.
            request.output_handover.discard()
            raise
        return request.output_handover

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
