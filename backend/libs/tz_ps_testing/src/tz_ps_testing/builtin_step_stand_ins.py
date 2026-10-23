"""Stand-ins with the names and signatures of the built-in steps of ``tz_ps_workflow.steps``,
so a test can check the modules of the design's samples before those steps exist."""

from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, ConfigDict
from tz_ps_models import NetworkRef
from tz_ps_workflow import step

from tz_ps_composer import Network, Project


class OnInfeasible(StrEnum):
    FAIL = "fail"
    CONTINUE = "continue"


class SolveResult(BaseModel):
    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    is_feasible: bool
    objective: float
    network: Network


@step(name="stand_in.load", version=1)
def load(version: NetworkRef) -> Network:
    project = Project.get(version.project)
    return project.get_network(version.name, version_id=version.version_id)


@step(name="stand_in.solve", version=1)
def solve(net: Network, on_infeasible: OnInfeasible = OnInfeasible.FAIL) -> SolveResult:
    raise NotImplementedError("the generator tests read this signature and never call it")
