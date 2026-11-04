"""A stand-in with the name and signature of the built-in ``solve`` step."""

from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, ConfigDict
from tz_ps_workflow import step

from tz_ps_composer import Network


class OnInfeasible(StrEnum):
    FAIL = "fail"
    CONTINUE = "continue"


class SolveResult(BaseModel):
    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    is_feasible: bool
    objective: float
    network: Network


@step(name="stand_in.solve", version=1)
def solve(net: Network, on_infeasible: OnInfeasible = OnInfeasible.FAIL) -> SolveResult:
    raise NotImplementedError("the generator tests read this signature and never call it")
