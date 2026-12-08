from __future__ import annotations

from collections.abc import Mapping
from enum import StrEnum
from typing import Final

from pydantic import BaseModel, ConfigDict, Field

from tz_ps_models.run_result import build_fix_applied_key
from tz_ps_models.solve_options import SolveOptions
from tz_ps_models.values import MetadataValue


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


class MethodWarning(BaseModel):
    """What a run of a method may not do as a user expects on one version, though it can
    run there."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    type: str = Field(description="A fixed slug the framework declares, which a client matches on")
    detail: str = Field(description="A sentence a page may show")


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
    is_offered: bool = True
    """False keeps the method out of a client's list of methods to choose, while a run may
    still name it."""

    def find_precondition(self, name: str) -> MethodPrecondition | None:
        return next((held for held in self.preconditions if held.name == name), None)

    def list_applied_fixes(self, metadata: Mapping[str, MetadataValue]) -> tuple[str, ...]:
        """What each ``writes_inputs`` option fixed, as the solve's metadata records it, in
        the order the options are declared. A record under any other option counts for
        nothing."""
        return tuple(
            str(metadata[key])
            for option in self.options.options
            if option.writes_inputs and (key := build_fix_applied_key(option.name)) in metadata
        )


class MethodAvailability(BaseModel):
    """Whether a method can run on one version, the first of its preconditions that version
    does not meet, and what the framework warns of a run there."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    method: str
    reason: MethodPrecondition | None = None
    warnings: tuple[MethodWarning, ...] = ()

    @property
    def is_available(self) -> bool:
        return self.reason is None

    @property
    def detail(self) -> str:
        if self.reason is None:
            return "This method can run on this version."
        return self.reason.unmet_detail
