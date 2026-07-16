"""The PyPSA solver — pure compute, unaware of the runner.

Given a network, converts it to a ``pypsa.Network``, optimises, and returns the
results. It implements the ``Solver`` contract from ``tz_ps_ports`` (not the
runner) and declares the ``framework`` it handles so the registry can register it
on discovery.

v1 lands the seam (provisioning + the declared framework) but not the
convert+optimise itself, which needs pypsa as a runtime dependency and a
dedicated converter (tracked separately). A real implementation would raise
``SolveFailure(FailureReason.INFEASIBLE)`` for an infeasible model — both come
from ``tz_ps_ports``, so it can do that without depending on the runner.
"""

from __future__ import annotations

import importlib.util
from collections.abc import Mapping

from tz_ps_dw_models import NetworkModel
from tz_ps_ports import Solver
from tz_ps_pypsa import FRAMEWORK_NAME


def _pypsa_is_importable() -> bool:
    """Whether the pypsa runtime can be imported. Side-effect free."""
    return importlib.util.find_spec("pypsa") is not None


class PyPSASolver(Solver):
    framework = FRAMEWORK_NAME

    def is_provisioned(self) -> bool:
        return _pypsa_is_importable()

    def solve(self, model: NetworkModel, params: Mapping[str, object]) -> object:
        # Not implemented yet: needs the pypsa runtime and a NetworkModel ->
        # pypsa.Network converter + result extraction. Raising keeps the gap
        # honest rather than faking a solution (the runner records SOLVER_ERROR).
        raise NotImplementedError(
            "NetworkModel -> pypsa.Network conversion and optimize is not implemented yet"
        )
