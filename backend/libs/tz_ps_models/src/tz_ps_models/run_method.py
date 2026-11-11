from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, ConfigDict

from tz_ps_models.solve_options import SolveOptions


class MethodPrecondition(StrEnum):
    HAS_RESULTS = "has_results"
    FIXED_CAPACITIES = "fixed_capacities"
    NO_CYCLIC_STORAGE = "no_cyclic_storage"

    @property
    def unmet_detail(self) -> str:
        return _UNMET_DETAIL[self]


_UNMET_DETAIL = {
    MethodPrecondition.HAS_RESULTS: (
        "This version holds no results. Run a method that writes results first."
    ),
    MethodPrecondition.FIXED_CAPACITIES: (
        "This version leaves some capacities free. Fix its capacities first."
    ),
    MethodPrecondition.NO_CYCLIC_STORAGE: (
        "This version holds cyclic storage. Turn cyclic storage off first."
    ),
}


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


class MethodAvailability(BaseModel):
    """Whether a method can run on one version, and the first of its preconditions that
    version does not meet."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    method: str
    reason: MethodPrecondition | None = None

    @property
    def is_available(self) -> bool:
        return self.reason is None

    @property
    def detail(self) -> str:
        if self.reason is None:
            return "This method can run on this version."
        return self.reason.unmet_detail
