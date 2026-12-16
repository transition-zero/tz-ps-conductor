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
class Source:
    """``loop_id`` names the loop whose pass supplies a loop input, an item or a pass number,
    because the reference itself names none, and ``function_name`` the function whose
    parameter a ``Var`` reads. A ``Var`` that reads a variable of the workflow has None."""

    reference: Reference | PassRead
    loop_id: str | None = None
    function_name: str | None = None

    @property
    def step_id(self) -> str | None:
        reference = self.reference
        if isinstance(reference, Previous):
            return reference.reference.step_id
        return reference.step_id if isinstance(reference, Output) else None


@dataclass(frozen=True)
class OwnedSlot:
    """``owner`` is the id of a node, or the name of the function whose result this is."""

    owner: str
    slot: NodeSlot


Sources: TypeAlias = dict[OwnedSlot, tuple[Source, ...]]


def build_sources(graph: WorkflowGraph) -> Sources:
    sources: Sources = {}
    for function in graph.functions:
        held: Sources = dict(_iterate_block_sources(graph, function.steps, None))
        result = OwnedSlot(function.name, NodeSlot(SlotField.RESULT))
        held[result] = _build_sources_of(function.result, None)
        for slot, supplied in held.items():
            sources[slot] = tuple(_build_scoped(source, function.name) for source in supplied)
    sources.update(_iterate_block_sources(graph, graph.steps, None))
    return sources


def build_source(
    reference: Reference | PassRead, loop_id: str | None, function_name: str | None = None
) -> Source:
    """``loop_id`` is the innermost loop around the read, and ``function_name`` the function
    that holds it."""
    is_of_the_pass = isinstance(reference, LoopInput | LoopItem | PassNumber)
    return _build_scoped(Source(reference, loop_id if is_of_the_pass else None), function_name)


def build_renamed_source(source: Source, names: Names) -> Source:
    function_name = source.function_name
    scope = names if function_name is None else names.build_function_scope(function_name)
    return Source(
        build_renamed_value(source.reference, scope),
        None if source.loop_id is None else names.steps.get(source.loop_id, source.loop_id),
        None if function_name is None else names.functions.get(function_name) or function_name,
    )


def _build_scoped(source: Source, function_name: str | None) -> Source:
    return replace(
        source, function_name=function_name if isinstance(source.reference, Var) else None
    )


def _iterate_block_sources(
    graph: WorkflowGraph, steps: tuple[Step, ...], loop_id: str | None
) -> Iterator[tuple[OwnedSlot, tuple[Source, ...]]]:
    for step in steps:
        for slot, value in _iterate_slot_values(graph, step):
            yield OwnedSlot(step.step_id, slot), _build_sources_of(value, loop_id)
        match step:
            case ConditionStep():
                yield from _iterate_block_sources(graph, step.then, loop_id)
                yield from _iterate_block_sources(graph, step.otherwise, loop_id)
            case LoopStep() | ForEachStep():
                yield from _iterate_loop_sources(step)
                yield from _iterate_block_sources(graph, step.steps, step.step_id)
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
    loop: LoopStep | ForEachStep,
) -> Iterator[tuple[OwnedSlot, tuple[Source, ...]]]:
    carried = Output(loop.steps[-1].step_id) if loop.steps else LoopInput()
    carry = OwnedSlot(loop.step_id, NodeSlot(SlotField.CARRY))
    yield carry, (build_source(carried, loop.step_id),)
    checks: tuple[FinishCheck, ...] = loop.finish_checks if isinstance(loop, LoopStep) else ()
    for index, check in enumerate(checks):
        parts = (
            (FinishCheckField.CONDITION, check.condition),
            (FinishCheckField.VALUE, check.value),
        )
        for part, value in parts:
            slot = OwnedSlot(loop.step_id, NodeSlot(SlotField.TEST, part, index))
            yield slot, _build_sources_of(value, loop.step_id)


def _build_sources_of(value: object, loop_id: str | None) -> tuple[Source, ...]:
    return tuple(build_source(reference, loop_id) for reference in _iterate_references(value))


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
