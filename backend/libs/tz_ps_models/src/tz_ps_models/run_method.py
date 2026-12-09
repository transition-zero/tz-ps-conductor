from __future__ import annotations

from enum import StrEnum
from typing import Final

from pydantic import BaseModel, ConfigDict, Field

from tz_ps_models.solve_options import SolveOptions


class MethodPrecondition(BaseModel):
    """What a version must hold for a method to run on it. A framework declares its own, and
    answers each in ``Framework.is_precondition_met``."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str = Field(description="A fixed slug a client matches on")
    unmet_detail: str = Field(description="A sentence a page may show, chiefly as the remedy")


HAS_RESULTS: Final = MethodPrecondition(
    name="has_results",
    unmet_detail="This version holds no results. Run a method that writes results first.",
)
"""The one precondition every framework shares, which the version's metadata answers."""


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

    def find_precondition(self, name: str) -> MethodPrecondition | None:
        return next((held for held in self.preconditions if held.name == name), None)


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
