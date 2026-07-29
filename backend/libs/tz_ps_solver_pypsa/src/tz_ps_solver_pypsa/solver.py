"""The PyPSA solver — pure compute, implementing the ``tz_ps_ports`` Solver contract."""

from __future__ import annotations

import importlib.util
from collections.abc import Mapping
from typing import TYPE_CHECKING

from tz_ps_models import FailureReason, NetworkModel
from tz_ps_ports import SolveFailure, Solver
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

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> object:
        from tz_ps_solver_pypsa.statics import export_pypsa_network, extract_solution

        pypsa_network = export_pypsa_network(model)
        self._optimize(pypsa_network)
        return extract_solution(model, pypsa_network)

    def _optimize(self, pypsa_network: pypsa.Network) -> None:
        # TODO(#39): let params select the solver and pass its options; defaults to HiGHS.
        status, condition = pypsa_network.optimize(include_objective_constant=False)
        if status != _OPTIMAL_STATUS:
            raise SolveFailure(
                _failure_reason(condition), detail=f"pypsa solve {status}: {condition}"
            )
