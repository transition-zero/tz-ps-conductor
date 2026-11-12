from __future__ import annotations

from dataclasses import dataclass
from typing import TypeAlias

from tz_ps_workflow._comparisons import Comparable


@dataclass(frozen=True)
class Var(Comparable):
    name: str


@dataclass(frozen=True)
class Output(Comparable):
    """``Output("solve").is_feasible`` reads a field of the step's output."""

    step_id: str
    attributes: tuple[str, ...] = ()

    def __getattr__(self, name: str) -> Output:
        # copy and pickle look names up on an instance that may not hold its fields yet.
        if name.startswith("_") or "step_id" not in vars(self):
            raise AttributeError(name)
        return Output(self.step_id, (*self.attributes, name))


@dataclass(frozen=True)
class LoopInput(Comparable):
    """The input of a pass: the loop's start in the first pass, then the last pass's output."""


@dataclass(frozen=True)
class LoopItem(Comparable):
    """The item of a pass of a loop over a list."""


Reference: TypeAlias = Var | Output | LoopInput | LoopItem
