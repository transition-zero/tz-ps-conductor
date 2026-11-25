"""``tz_ps_workflow.graph`` publishes these types, so a change of a field changes a contract
that other packages read."""

from __future__ import annotations

from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from inspect import Parameter
from typing import TypeAlias

from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._conditions import has_pass_read, iterate_condition_sides
from tz_ps_workflow._loops import OnLimit
from tz_ps_workflow._references import Reference, Var
from tz_ps_workflow.errors import VariableNotFoundError


@dataclass(frozen=True)
class Variable:
    """``framework`` names the framework of a network variable, and is None for every other
    variable."""

    name: str
    value_type: type
    default: object = Parameter.empty
    framework: str | None = None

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


@dataclass(frozen=True)
class LoopStep:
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
    """A loop over a list: ``items`` reads a tuple, and each pass takes one item of it, in
    order. ``steps`` holds one step or more."""

    step_id: str
    start: Reference
    items: Reference
    steps: tuple[Step, ...]


@dataclass(frozen=True)
class CallStep:
    """A use of a function of the workflow. ``input`` goes to the function's first parameter
    when that parameter holds a ``Network`` and ``arguments`` does not name it, and is the
    output of the step before the call when the call names no input. ``arguments`` holds each
    other argument the call gives, by the name of its parameter."""

    step_id: str
    function_name: str
    input: Reference | None
    arguments: tuple[tuple[str, object], ...]


Step: TypeAlias = StepCall | ConditionStep | LoopStep | ForEachStep | CallStep

Loop: TypeAlias = LoopStep | ForEachStep


@dataclass(frozen=True)
class FunctionDefinition:
    """Steps that run once at each call. Its parameters are its variables: a step in it reads one
    with ``Var``, and reads nothing of the workflow."""

    name: str
    parameters: tuple[Variable, ...]
    steps: tuple[Step, ...]
    result: Reference

    def build_graph(self) -> WorkflowGraph:
        return WorkflowGraph(self.name, self.parameters, self.steps)


@dataclass(frozen=True)
class WorkflowGraph:
    """``functions`` holds each function before any function that calls it."""

    name: str
    variables: tuple[Variable, ...] = ()
    steps: tuple[Step, ...] = ()
    functions: tuple[FunctionDefinition, ...] = ()

    def find_function(self, name: str) -> FunctionDefinition | None:
        return next((function for function in self.functions if function.name == name), None)

    def find_variable(self, name: str) -> Variable | None:
        return next((variable for variable in self.variables if variable.name == name), None)

    def get_variable(self, name: str) -> Variable:
        variable = self.find_variable(name)
        if variable is None:
            raise VariableNotFoundError(f"the workflow {self.name!r} has no variable {name!r}")
        return variable

    def list_loop_variables(self, loop: Loop) -> list[Variable]:
        """The variables that the loop's pass reads, also through a loop inside it, in the order
        of ``add_variable``."""
        values = (
            *iterate_finish_check_values(loop),
            *(value for step in iterate_steps(loop.steps) for value in iterate_step_values(step)),
        )
        names = {value.name for value in values if isinstance(value, Var)}
        return [variable for variable in self.variables if variable.name in names]


def iterate_graph_steps(graph: WorkflowGraph) -> Iterator[Step]:
    """``iterate_steps`` of the workflow, then of each function."""
    yield from iterate_steps(graph.steps)
    for function in graph.functions:
        yield from iterate_steps(function.steps)


def has_loop_pass_read(loop: LoopStep) -> bool:
    return any(has_pass_read(check.condition) for check in loop.finish_checks)


def iterate_steps(steps: Iterable[Step]) -> Iterator[Step]:
    """Every step at every level, each before the steps inside it."""
    for step in steps:
        yield step
        if isinstance(step, ConditionStep):
            yield from iterate_steps((*step.then, *step.otherwise))
        elif isinstance(step, LoopStep | ForEachStep):
            yield from iterate_steps(step.steps)


def iterate_loops(steps: Iterable[Step]) -> Iterator[Loop]:
    return (step for step in iterate_steps(steps) if isinstance(step, LoopStep | ForEachStep))


def iterate_steps_in_pass(steps: Iterable[Step]) -> Iterator[Step]:
    """Every step of one pass, also in the paths of a condition, each before the steps inside
    it. Not a step inside a loop, which runs in a pass of its own."""
    pending = list(reversed(tuple(steps)))
    while pending:
        step = pending.pop()
        yield step
        if isinstance(step, ConditionStep):
            pending.extend(reversed((*step.then, *step.otherwise)))


def iterate_loops_in_pass(steps: Iterable[Step]) -> Iterator[Loop]:
    return (
        step for step in iterate_steps_in_pass(steps) if isinstance(step, LoopStep | ForEachStep)
    )


def iterate_step_values(step: Step) -> Iterator[object]:
    """Each reference and plain value that the step names at its own level."""
    if isinstance(step, StepCall):
        yield from step.list_values()
    elif isinstance(step, ConditionStep):
        yield from iterate_condition_sides(step.condition)
    elif isinstance(step, ForEachStep):
        yield from (step.start, step.items)
    elif isinstance(step, CallStep):
        yield from (step.input, *(value for _, value in step.arguments))
    else:
        yield from (step.start, step.max_passes, *iterate_finish_check_values(step))


def iterate_finish_check_values(loop: Loop) -> Iterator[object]:
    checks = loop.finish_checks if isinstance(loop, LoopStep) else ()
    for check in checks:
        yield from (*iterate_condition_sides(check.condition), check.value)
