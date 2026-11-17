from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Self, TypeAlias

from tz_ps_workflow._comparisons import Comparable
from tz_ps_workflow.errors import UnsupportedConditionError


@dataclass(frozen=True)
class Var(Comparable):
    name: str


class ReadsFields:
    """A reference whose fields a workflow can read, as ``Output("solve").network``. Each
    read gives another reference of the same kind, holding one more field name."""

    attributes: tuple[str, ...]

    def __getattr__(self, name: str) -> Self:
        # copy and pickle look names up on an instance that may not hold its fields yet.
        if name.startswith("_") or "attributes" not in vars(self):
            raise AttributeError(name)
        return self._build_field_read(name)

    def _build_field_read(self, name: str) -> Self:
        # Every reference that reads fields is a frozen dataclass, which replace() needs.
        return replace(self, attributes=(*self.attributes, name))  # type: ignore[type-var]


@dataclass(frozen=True)
class Output(Comparable, ReadsFields):
    """``Output("solve").is_feasible`` reads a field of the step's output."""

    step_id: str
    attributes: tuple[str, ...] = ()


@dataclass(frozen=True)
class LoopInput(Comparable):
    """The input of a pass: the loop's start in the first pass, then the last pass's output."""


@dataclass(frozen=True)
class LoopItem(Comparable):
    """One member of the items of a loop over a list: each pass takes the next member."""


@dataclass(frozen=True)
class BranchStart(Comparable, ReadsFields):
    """The network that every branch of a branches step starts from, which is the output of
    the step before the branches. Every branch reads the same network, so this is not the
    input of one branch in the way ``LoopInput()`` is the input of one pass.
    ``BranchStart().network`` reads one field of that output."""

    attributes: tuple[str, ...] = ()


@dataclass(frozen=True)
class BranchValue(Comparable):
    """One named value of one branch, as ``BranchValue("price")``. ``name`` must be a name of
    the branches step's ``over``."""

    name: str


@dataclass(frozen=True)
class PassNumber(Comparable):
    """Counts from 1."""


@dataclass(frozen=True)
class Previous(Comparable):
    """What ``reference`` gave in the pass before, read from its record. A loop test reads it,
    and in pass 1 it gives no value, so a comparison with it does not hold."""

    reference: Output

    def __post_init__(self) -> None:
        if not isinstance(self.reference, Output):
            raise UnsupportedConditionError(
                f"Previous(...) holds {self.reference!r}; it reads the output of a step, or a "
                "field of one, such as Previous(Output('wind-mw'))"
            )


Reference: TypeAlias = Var | Output | LoopInput | LoopItem | BranchStart | BranchValue

PassRead: TypeAlias = PassNumber | Previous
