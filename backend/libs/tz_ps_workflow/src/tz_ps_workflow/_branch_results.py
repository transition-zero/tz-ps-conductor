from __future__ import annotations

from pydantic import BaseModel, ConfigDict
from tz_ps_models import StepStatus


class BranchOutcome[T](BaseModel):
    """One branch of a branches step. ``values`` holds its branch values by name, ``reason`` is
    why it did not succeed, and ``output`` is the output of its last step, or None when the
    branch did not reach it."""

    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    branch_key: str
    values: dict[str, bool | int | float | str | None]
    """The branch values by name. Each is a scalar, and never a JsonValue, because a step
    output holds no collection of a type that the output check cannot see through."""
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
