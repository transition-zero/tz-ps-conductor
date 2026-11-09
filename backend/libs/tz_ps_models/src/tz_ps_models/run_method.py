from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, ConfigDict

from tz_ps_models.solve_options import SolveOptions


class MethodPrecondition(StrEnum):
    HAS_RESULTS = "has_results"
    FIXED_CAPACITIES = "fixed_capacities"
    NO_CYCLIC_STORAGE = "no_cyclic_storage"


class MethodWrites(StrEnum):
    """What the version a run of the method writes holds beside its parent's inputs."""

    RESULTS = "results"
    INPUTS = "inputs"


class RunMethod(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    label: str
    description: str
    preconditions: tuple[MethodPrecondition, ...] = ()
    writes: MethodWrites = MethodWrites.RESULTS
    has_objective: bool = True
    options: SolveOptions = SolveOptions()
