from __future__ import annotations

from collections.abc import Mapping

from pydantic import BaseModel, ConfigDict, JsonValue
from tz_ps_models import StepStatus


class BranchOutcome[T](BaseModel):
    """One branch of a branches step. ``values`` holds its branch values by name, ``reason`` is
    why it did not succeed, and ``output`` is the output of its last step, or None when the
    branch did not reach it."""

    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    branch_key: str
    values: Mapping[str, JsonValue]
    status: StepStatus
    reason: str | None = None
    output: T | None = None

    @property
    def is_succeeded(self) -> bool:
        return self.status is StepStatus.SUCCEEDED


class BranchResults[T](BaseModel):
    """What a branches step gives: one outcome for each branch, in the order of the values."""

    model_config = ConfigDict(frozen=True)

    outcomes: tuple[BranchOutcome[T], ...]

    def list_succeeded(self) -> list[BranchOutcome[T]]:
        return [outcome for outcome in self.outcomes if outcome.is_succeeded]
