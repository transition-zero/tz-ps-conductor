"""Write what a node reads by position into the field that holds its input."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, replace
from typing import TypeAlias, assert_never, cast

from tz_ps_workflow._arguments import find_input_name
from tz_ps_workflow._edit_operations import NodeSlot, SlotField
from tz_ps_workflow._functions import find_call_input_parameter
from tz_ps_workflow._graph import (
    CallStep,
    ConditionStep,
    ForEachStep,
    LoopStep,
    Step,
    StepCall,
    WorkflowGraph,
)
from tz_ps_workflow._graph_blocks import (
    OTHERWISE,
    THEN,
    find_input_above,
    get_place,
    get_step,
)
from tz_ps_workflow._open_graph import BY_POSITION, is_by_position
from tz_ps_workflow._read_sources import PlainValue
from tz_ps_workflow._references import Reference

NodeRead: TypeAlias = tuple[str, NodeSlot]
"""The id of a node, and the slot of it that reads."""


@dataclass(frozen=True)
class FreeRead:
    """A read by position that cannot be written out: the start of a loop until and what an If
    gives out of an empty branch, which hold no field for it, and a read of a plain value in a
    field that holds a reference alone."""

    step_id: str
    slot: NodeSlot


@dataclass(frozen=True)
class PinnedStep:
    """``pins`` names each node that now holds the input itself. The nodes of an If are
    pinned in its place, so one step can hold more than one."""

    step: Step
    pins: tuple[NodeRead, ...] = ()
    free_reads: tuple[FreeRead, ...] = ()


def build_pinned_step(graph: WorkflowGraph, step: Step, to: Reference | PlainValue) -> PinnedStep:
    """The step of an open graph, itself where it reads nothing by position."""
    if isinstance(step, ConditionStep):
        return _build_pinned_condition(graph, step, to)
    if not is_read_by_position(graph, step):
        return PinnedStep(step)
    read = (step.step_id, _get_input_slot(step))
    if isinstance(step, LoopStep) or (
        isinstance(to, PlainValue) and not isinstance(step, StepCall)
    ):
        return PinnedStep(step, free_reads=(FreeRead(*read),))
    value = to.value if isinstance(to, PlainValue) else to
    return PinnedStep(_build_step_with_input(step, value), (read,))


def build_unpinned_step(step: Step, reads: frozenset[NodeRead]) -> Step:
    """Each of ``reads`` that takes what flows into the step reads by position again."""
    if isinstance(step, ConditionStep):
        return replace(
            step,
            then=_build_unpinned_branch(step.then, reads),
            otherwise=_build_unpinned_branch(step.otherwise, reads),
        )
    if (step.step_id, _get_input_slot(step)) not in reads:
        return step
    return _build_step_with_input(step, BY_POSITION)


def _build_unpinned_branch(steps: tuple[Step, ...], reads: frozenset[NodeRead]) -> tuple[Step, ...]:
    return (build_unpinned_step(steps[0], reads), *steps[1:]) if steps else ()


def iterate_first_reads(step: Step) -> Iterator[NodeRead]:
    """Each input that takes what flows into the step when it names nothing."""
    if isinstance(step, ConditionStep):
        for branch in (step.then, step.otherwise):
            if branch:
                yield from iterate_first_reads(branch[0])
    else:
        yield step.step_id, _get_input_slot(step)


def has_read_from_above(graph: WorkflowGraph, step: Step) -> bool:
    """Whether a node put above the step would change what the step, or a node in it, reads."""
    if isinstance(step, ConditionStep):
        return any(
            not branch or has_read_from_above(graph, branch[0])
            for branch in (step.then, step.otherwise)
        )
    return is_read_by_position(graph, step)


def is_read_by_position(graph: WorkflowGraph, step: Step) -> bool:
    match step:
        case StepCall():
            has_input = find_input_name(step.function) is not None
            return has_input and is_by_position(step.arguments[0] if step.arguments else None)
        case CallStep():
            function = graph.find_function(step.function_name)
            taken = None if function is None else find_call_input_parameter(function)
            is_named = taken is None or any(name == taken.name for name, _ in step.arguments)
            return not is_named and is_by_position(step.input)
        case ForEachStep():
            return is_by_position(step.start)
        case LoopStep() | ConditionStep():
            return True


def find_step_flow(graph: WorkflowGraph, step: Step) -> Reference | PlainValue | None:
    """What flows into a node of the graph: the input it holds, or what stands above it. None
    for a node that takes no input, which read nothing there."""
    if not _has_input(graph, step):
        return None
    held = _find_held_input(graph, step)
    if held is not None:
        return held
    return find_input_above(graph, get_place(graph, step.step_id))


def get_input_value(step: Step) -> object:
    """What the field that ``iterate_first_reads`` names holds."""
    match step:
        case StepCall():
            return step.arguments[0]
        case CallStep():
            return step.input
        case ForEachStep() | LoopStep():
            return step.start
        case ConditionStep():
            return step.branch_input


def iterate_flow_reads(graph: WorkflowGraph, step: Step) -> Iterator[NodeRead]:
    """Each read that what flows into the step supplies, the empty branch of an If included."""
    if isinstance(step, ConditionStep):
        for branch, steps in ((THEN, step.then), (OTHERWISE, step.otherwise)):
            if steps:
                yield from iterate_flow_reads(graph, steps[0])
            else:
                yield step.step_id, NodeSlot(SlotField.BRANCH, branch)
    elif is_read_by_position(graph, step):
        yield step.step_id, _get_input_slot(step)


def is_given_by_place(graph: WorkflowGraph, step_id: str) -> bool:
    """Whether the node's place gives it the input it holds. A place with nothing above it
    gives nothing, so a null held there is not the same."""
    above = find_input_above(graph, get_place(graph, step_id))
    return above is not None and get_input_value(get_step(graph, step_id)) == above


def _has_input(graph: WorkflowGraph, step: Step) -> bool:
    match step:
        case StepCall():
            return find_input_name(step.function) is not None
        case CallStep():
            function = graph.find_function(step.function_name)
            return function is not None and find_call_input_parameter(function) is not None
        case ForEachStep() | LoopStep() | ConditionStep():
            return True


def _find_held_input(graph: WorkflowGraph, step: Step) -> Reference | PlainValue | None:
    """None where the node reads by position."""
    if is_read_by_position(graph, step):
        return None
    if isinstance(step, StepCall):
        if not step.arguments:
            return None
        value = step.arguments[0]
        return value if isinstance(value, Reference) else PlainValue(value)
    value = None
    if isinstance(step, CallStep):
        function = graph.find_function(step.function_name)
        taken = None if function is None else find_call_input_parameter(function)
        value = None if taken is None else dict(step.arguments).get(taken.name, step.input)
    elif isinstance(step, ForEachStep):
        value = step.start
    return value if isinstance(value, Reference) else None


def _get_input_slot(step: StepCall | CallStep | LoopStep | ForEachStep) -> NodeSlot:
    is_loop = isinstance(step, LoopStep | ForEachStep)
    return NodeSlot(SlotField.START if is_loop else SlotField.INPUT)


def _build_step_with_input(step: Step, value: object) -> Step:
    match step:
        case StepCall():
            return replace(step, arguments=(value, *step.arguments[1:]))
        case CallStep():
            return replace(step, input=cast(Reference, value))
        case ForEachStep():
            return replace(step, start=cast(Reference, value))
        case LoopStep() | ConditionStep():
            return step
        case _:
            assert_never(step)


def _build_pinned_condition(
    graph: WorkflowGraph, condition: ConditionStep, to: Reference | PlainValue
) -> PinnedStep:
    then = _build_pinned_branch(graph, condition, THEN, to)
    otherwise = _build_pinned_branch(graph, condition, OTHERWISE, to)
    return PinnedStep(
        replace(condition, then=then.steps, otherwise=otherwise.steps),
        (*then.pins, *otherwise.pins),
        (*then.free_reads, *otherwise.free_reads),
    )


@dataclass(frozen=True)
class _PinnedBranch:
    steps: tuple[Step, ...]
    pins: tuple[NodeRead, ...] = ()
    free_reads: tuple[FreeRead, ...] = ()


def _build_pinned_branch(
    graph: WorkflowGraph, condition: ConditionStep, branch: str, to: Reference | PlainValue
) -> _PinnedBranch:
    steps = condition.then if branch == THEN else condition.otherwise
    if not steps:
        fall_through = FreeRead(condition.step_id, NodeSlot(SlotField.BRANCH, branch))
        return _PinnedBranch((), free_reads=(fall_through,))
    first = build_pinned_step(graph, steps[0], to)
    return _PinnedBranch((first.step, *steps[1:]), first.pins, first.free_reads)
