from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from inspect import Parameter

from tz_ps_workflow.errors import StepNotFoundError, VariableNotFoundError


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
class WorkflowGraph:
    name: str
    variables: tuple[Variable, ...] = ()
    steps: tuple[StepCall, ...] = ()

    def find_variable(self, name: str) -> Variable | None:
        return next((variable for variable in self.variables if variable.name == name), None)

    def get_variable(self, name: str) -> Variable:
        variable = self.find_variable(name)
        if variable is None:
            raise VariableNotFoundError(f"the workflow {self.name!r} has no variable {name!r}")
        return variable

    def find_step(self, step_id: str) -> StepCall | None:
        return next((call for call in self.steps if call.step_id == step_id), None)

    def get_step(self, step_id: str) -> StepCall:
        call = self.find_step(step_id)
        if call is None:
            raise StepNotFoundError(f"the workflow {self.name!r} has no step {step_id!r}")
        return call
