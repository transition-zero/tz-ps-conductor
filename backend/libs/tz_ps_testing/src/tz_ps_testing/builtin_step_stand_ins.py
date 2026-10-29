"""Stand-ins with the names and signatures of the built-in steps of ``tz_ps_workflow.steps``."""

from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, ConfigDict
from tz_ps_models import NetworkRef
from tz_ps_workflow import Recovery, step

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


@step(name="stand_in.check", version=1, recovery=Recovery.RECOMPUTE)
def check_predicate(net: Network, has_component: tuple[str, str]) -> Network:
    component_type, name = has_component
    if net.find_component(component_type, name) is None:
        raise LookupError(f"the network has no {component_type} {name!r}")
    return net


@step(name="stand_in.change", version=1, recovery=Recovery.RECOMPUTE)
def update_component(net: Network, component_type: str, name: str, **attributes: float) -> Network:
    net.update_component(component_type, name, set=attributes)
    return net


@step(name="stand_in.save", version=1)
def save(net: Network, as_new_version_of: NetworkRef) -> None:
    net.save(title=f"a new version of {as_new_version_of.name}")
