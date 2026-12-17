"""What supplies each read of a workflow, in a graph whose reads by position are bound."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, replace
from typing import TypeAlias

from tz_ps_workflow._arguments import find_input_name
from tz_ps_workflow._call_arguments import read_call_arguments
from tz_ps_workflow._changes import AttributeChange
from tz_ps_workflow._comparisons import Condition
from tz_ps_workflow._conditions import iterate_condition_sides
from tz_ps_workflow._edit_operations import FinishCheckField, NodeSlot, SlotField
from tz_ps_workflow._functions import find_call_input_parameter
from tz_ps_workflow._graph import (
    CallStep,
    ConditionStep,
    FinishCheck,
    ForEachStep,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
)
from tz_ps_workflow._graph_blocks import OTHERWISE, THEN
from tz_ps_workflow._reference_names import Names, build_renamed_value
from tz_ps_workflow._references import (
    LoopInput,
    LoopItem,
    Output,
    PassNumber,
    PassRead,
    Previous,
    Reference,
    Var,
)


@dataclass(frozen=True)
class Scope:
    """Where a read stands: the function whose steps hold it, or None in the workflow, and the
    innermost loop around it."""

    function_name: str | None = None
    loop_id: str | None = None


@dataclass(frozen=True)
class Source:
    """``loop_id`` names the loop whose pass supplies a loop input, an item, a pass number or a
    previous value, and ``function_name`` the function whose parameter a ``Var`` reads, because
    the reference itself names neither. A ``Var`` with no ``function_name`` reads an input of
    the workflow."""

    reference: Reference | PassRead
    loop_id: str | None = None
    function_name: str | None = None

    @property
    def step_id(self) -> str | None:
        reference = self.reference
        if isinstance(reference, Previous):
            return reference.reference.step_id
        return reference.step_id if isinstance(reference, Output) else None

    def build_renamed(self, names: Names) -> Source:
        function_name = self.function_name
        return Source(
            build_renamed_value(self.reference, names.build_function_scope(function_name)),
            None if self.loop_id is None else names.steps.get(self.loop_id, self.loop_id),
            None if function_name is None else names.functions.get(function_name) or function_name,
        )


@dataclass(frozen=True)
class PlainValue:
    """A value that a node holds as its input, where nothing supplies it. ``function_name`` is
    that of a ``Source``, for a ``Var`` inside the value."""

    value: object
    function_name: str | None = None

    def build_renamed(self, names: Names) -> PlainValue:
        """A change or a test held as a plain value can read a node inside it."""
        function_name = self.function_name
        return PlainValue(
            build_renamed_value(self.value, names.build_function_scope(function_name)),
            None if function_name is None else names.functions.get(function_name) or function_name,
        )


@dataclass(frozen=True)
class OwnedSlot:
    """``owner`` is the id of a node, or the name of the function whose result this is."""

    owner: str
    slot: NodeSlot


Sources: TypeAlias = dict[OwnedSlot, tuple[Source, ...]]


def build_sources(graph: WorkflowGraph) -> Sources:
    sources: Sources = {}
    for function in graph.functions:
        scope = Scope(function.name)
        sources.update(_iterate_block_sources(graph, function.steps, scope))
        result = OwnedSlot(function.name, NodeSlot(SlotField.RESULT))
        sources[result] = build_value_sources(function.result, scope)
    sources.update(_iterate_block_sources(graph, graph.steps, Scope()))
    return sources


def build_source(reference: Reference | PassRead, scope: Scope) -> Source:
    match reference:
        case LoopInput() | LoopItem() | PassNumber() | Previous():
            return Source(reference, loop_id=scope.loop_id)
        case Var():
            return Source(reference, function_name=scope.function_name)
        case _:
            return Source(reference)


def _iterate_block_sources(
    graph: WorkflowGraph, steps: tuple[Step, ...], scope: Scope
) -> Iterator[tuple[OwnedSlot, tuple[Source, ...]]]:
    for step in steps:
        for slot, value in _iterate_slot_values(graph, step):
            yield OwnedSlot(step.step_id, slot), build_value_sources(value, scope)
        match step:
            case ConditionStep():
                yield from _iterate_block_sources(graph, step.then, scope)
                yield from _iterate_block_sources(graph, step.otherwise, scope)
            case LoopStep() | ForEachStep():
                of_the_pass = replace(scope, loop_id=step.step_id)
                yield from _iterate_loop_sources(step, of_the_pass)
                yield from _iterate_block_sources(graph, step.steps, of_the_pass)
            case StepCall() | CallStep():
                pass


def _iterate_slot_values(graph: WorkflowGraph, step: Step) -> Iterator[tuple[NodeSlot, object]]:
    match step:
        case StepCall():
            yield from _iterate_call_values(step)
        case CallStep():
            yield from _iterate_function_call_values(graph, step)
        case ConditionStep():
            yield NodeSlot(SlotField.CONDITION), step.condition
            for branch, steps in ((THEN, step.then), (OTHERWISE, step.otherwise)):
                given = Output(steps[-1].step_id) if steps else step.branch_input
                yield NodeSlot(SlotField.BRANCH, branch), given
        case LoopStep():
            yield NodeSlot(SlotField.START), step.start
            yield NodeSlot(SlotField.MAX_PASSES), step.max_passes
        case ForEachStep():
            yield NodeSlot(SlotField.START), step.start
            yield NodeSlot(SlotField.ITEMS), step.items


def _iterate_call_values(call: StepCall) -> Iterator[tuple[NodeSlot, object]]:
    input_name = find_input_name(call.function)
    for name, value in read_call_arguments(call).items():
        if name == input_name:
            yield NodeSlot(SlotField.INPUT), value
        else:
            yield NodeSlot(SlotField.KEYWORD, name), value


def _iterate_function_call_values(
    graph: WorkflowGraph, call: CallStep
) -> Iterator[tuple[NodeSlot, object]]:
    function = graph.find_function(call.function_name)
    taken = None if function is None else find_call_input_parameter(function)
    given = dict(call.arguments)
    if taken is not None:
        yield NodeSlot(SlotField.INPUT), given.pop(taken.name, call.input)
    for name, value in given.items():
        yield NodeSlot(SlotField.ARGUMENT, name), value


def _iterate_loop_sources(
    loop: LoopStep | ForEachStep, scope: Scope
) -> Iterator[tuple[OwnedSlot, tuple[Source, ...]]]:
    carried = Output(loop.steps[-1].step_id) if loop.steps else LoopInput()
    carry = OwnedSlot(loop.step_id, NodeSlot(SlotField.CARRY))
    yield carry, (build_source(carried, scope),)
    checks: tuple[FinishCheck, ...] = loop.finish_checks if isinstance(loop, LoopStep) else ()
    for index, check in enumerate(checks):
        parts = (
            (FinishCheckField.CONDITION, check.condition),
            (FinishCheckField.VALUE, check.value),
        )
        for part, value in parts:
            slot = OwnedSlot(loop.step_id, NodeSlot(SlotField.TEST, part, index))
            yield slot, build_value_sources(value, scope)


def build_value_sources(value: object, scope: Scope) -> tuple[Source, ...]:
    return tuple(build_source(reference, scope) for reference in _iterate_references(value))


def _iterate_references(value: object) -> Iterator[Reference | PassRead]:
    if isinstance(value, Reference | PassNumber | Previous):
        yield value
    elif isinstance(value, AttributeChange):
        yield from _iterate_references(value.value)
    elif isinstance(value, tuple):
        for member in value:
            yield from _iterate_references(member)
    elif isinstance(value, Condition):
        for side in iterate_condition_sides(value):
            yield from _iterate_references(side)
