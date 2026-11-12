"""``tz_ps_workflow.graph`` publishes these types, so a change of a field changes a contract
that other packages read."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from enum import StrEnum
from inspect import Parameter
from typing import TypeAlias

from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._conditions import iterate_condition_sides
from tz_ps_workflow._loops import OnLimit
from tz_ps_workflow._references import Reference, Var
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
    """``arguments`` and ``keywords`` keep the form that the fluent call gave them, and
    ``bind_arguments`` gives one form for every form of a call. A call that names no input
    gets the reference that it reads, such as the output of the step before it, first in
    ``arguments``."""

    step_id: str
    function: Callable[..., object]
    arguments: tuple[object, ...]
    keywords: tuple[tuple[str, object], ...]

    def list_values(self) -> list[object]:
        """A change's own value follows the change, so a reference it holds is read."""
        values = [*self.arguments, *(value for _, value in self.keywords)]
        return [
            read
            for value in values
            for read in ((value, value.value) if isinstance(value, AttributeChange) else (value,))
        ]

    def build_argument_place(self, name: str) -> str:
        return f"step {self.step_id!r}, argument {name!r},"


@dataclass(frozen=True)
class ConditionStep:
    """``branch_input`` is what an empty branch gives, and is ``None`` when no step comes before
    the condition."""

    step_id: str
    condition: Condition | Reference
    branch_input: Reference | None
    then: tuple[Step, ...]
    otherwise: tuple[Step, ...]


@dataclass(frozen=True)
class FinishCheck:
    condition: Condition | Reference
    value: object


class LoopKind(StrEnum):
    """The call that a generated module makes for each kind of loop."""

    LOOP_UNTIL = "loop_until"
    FOR_EACH = "for_each"


@dataclass(frozen=True)
class LoopUntilStep:
    """``max_passes`` is an int or a reference. ``body`` holds one ``FinishCheck`` among its
    steps, at the place where the pass tests it."""

    step_id: str
    start: Reference
    max_passes: object
    on_limit: OnLimit
    body: tuple[Step | FinishCheck, ...]

    @property
    def steps(self) -> tuple[Step, ...]:
        return tuple(item for item in self.body if not isinstance(item, FinishCheck))

    @property
    def finish_checks(self) -> tuple[FinishCheck, ...]:
        return tuple(item for item in self.body if isinstance(item, FinishCheck))


@dataclass(frozen=True)
class ForEachStep:
    """``items`` reads the output of a step, which holds one item for each pass. ``body`` holds
    one step or more, and no ``FinishCheck``."""

    step_id: str
    start: Reference
    items: Reference
    body: tuple[Step, ...]

    @property
    def steps(self) -> tuple[Step, ...]:
        return self.body


LoopStep: TypeAlias = LoopUntilStep | ForEachStep
Step: TypeAlias = StepCall | ConditionStep | LoopUntilStep | ForEachStep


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

    def list_loop_variables(self, loop: LoopStep) -> list[Variable]:
        """The variables that the loop's pass reads, also through a loop inside it, in the order
        of ``add_variable``."""
        checked = iterate_finish_check_values(loop) if isinstance(loop, LoopUntilStep) else ()
        values = (
            *checked,
            *(value for step in iterate_steps(loop.steps) for value in iterate_step_values(step)),
        )
        names = {value.name for value in values if isinstance(value, Var)}
        return [variable for variable in self.variables if variable.name in names]


def iterate_steps(steps: Iterable[Step]) -> Iterator[Step]:
    """Every step at every level, each before the steps inside it."""
    for step in steps:
        yield step
        if isinstance(step, ConditionStep):
            yield from iterate_steps((*step.then, *step.otherwise))
        elif isinstance(step, LoopUntilStep | ForEachStep):
            yield from iterate_steps(step.steps)


def build_loop_kind(loop: LoopStep) -> LoopKind:
    return LoopKind.LOOP_UNTIL if isinstance(loop, LoopUntilStep) else LoopKind.FOR_EACH


def iterate_loops(steps: Iterable[Step]) -> Iterator[LoopStep]:
    return (step for step in iterate_steps(steps) if isinstance(step, LoopUntilStep | ForEachStep))


def iterate_steps_in_pass(steps: Iterable[Step]) -> Iterator[Step]:
    """Every step of one pass, also in the paths of a condition, each before the steps inside
    it. Not a step inside a loop, which runs in a pass of its own."""
    pending = list(reversed(tuple(steps)))
    while pending:
        step = pending.pop()
        yield step
        if isinstance(step, ConditionStep):
            pending.extend(reversed((*step.then, *step.otherwise)))


def iterate_loops_in_pass(steps: Iterable[Step]) -> Iterator[LoopStep]:
    loops_or_not = iterate_steps_in_pass(steps)
    return (step for step in loops_or_not if isinstance(step, LoopUntilStep | ForEachStep))


def iterate_step_values(step: Step) -> Iterator[object]:
    """Each reference and plain value that the step names at its own level."""
    if isinstance(step, StepCall):
        yield from step.list_values()
    elif isinstance(step, ConditionStep):
        yield from iterate_condition_sides(step.condition)
    elif isinstance(step, ForEachStep):
        yield from (step.start, step.items)
    else:
        yield from (step.start, step.max_passes, *iterate_finish_check_values(step))


def iterate_finish_check_values(loop: LoopUntilStep) -> Iterator[object]:
    for check in loop.finish_checks:
        yield from (*iterate_condition_sides(check.condition), check.value)
