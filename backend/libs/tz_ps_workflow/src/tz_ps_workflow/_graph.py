from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from inspect import Parameter
from typing import TypeAlias

from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._references import Reference
from tz_ps_workflow.errors import VariableNotFoundError


@dataclass(frozen=True)
class Variable:
    name: str
    value_type: type
    default: object = Parameter.empty

    @property
    def has_default(self) -> bool:
        return self.default is not Parameter.empty


@dataclass(frozen=True)
class StepCall:
    """``arguments`` holds the input a step reads from the step before it, as an ``Output``."""

    step_id: str
    function: Callable[..., object]
    arguments: tuple[object, ...]
    keywords: tuple[tuple[str, object], ...]

    def list_values(self) -> list[object]:
        return [*self.arguments, *(value for _, value in self.keywords)]


@dataclass(frozen=True)
class ConditionStep:
    """``branch_input`` is what an empty branch gives, and is ``None`` when no step comes before
    the condition."""

    step_id: str
    condition: Condition | Reference
    branch_input: Reference | None
    then: tuple[Step, ...]
    otherwise: tuple[Step, ...]


Step: TypeAlias = StepCall | ConditionStep


@dataclass(frozen=True)
class WorkflowGraph:
    name: str
    variables: tuple[Variable, ...] = ()
    steps: tuple[Step, ...] = ()

    def find_variable(self, name: str) -> Variable | None:
        return next((variable for variable in self.variables if variable.name == name), None)

    def get_variable(self, name: str) -> Variable:
        variable = self.find_variable(name)
        if variable is None:
            raise VariableNotFoundError(f"the workflow {self.name!r} has no variable {name!r}")
        return variable


def iterate_steps(steps: Iterable[Step]) -> Iterator[Step]:
    """Every step at every level, each before the steps inside it."""
    for step in steps:
        yield step
        if isinstance(step, ConditionStep):
            yield from iterate_steps((*step.then, *step.otherwise))
