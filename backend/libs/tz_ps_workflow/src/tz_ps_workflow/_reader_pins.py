"""Write what a node reads by position into the field that holds its input."""

from __future__ import annotations

from dataclasses import dataclass, replace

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
from tz_ps_workflow._graph_blocks import OTHERWISE, THEN, find_input_above, get_place
from tz_ps_workflow._open_graph import is_by_position
from tz_ps_workflow._references import Reference


@dataclass(frozen=True)
class FreeRead:
    """A read by position of a node that holds no field for it: the start of a loop until, or
    what an If gives out of an empty branch."""

    step_id: str
    slot: NodeSlot


@dataclass(frozen=True)
class PinnedStep:
    """``pins`` names each node that now reads the reference by name. The nodes of an If are
    pinned in its place, so one step can hold more than one."""

    step: Step
    pins: tuple[tuple[str, NodeSlot], ...] = ()
    free_reads: tuple[FreeRead, ...] = ()


def build_pinned_step(graph: WorkflowGraph, step: Step, to: Reference) -> PinnedStep:
    """The step of an open graph, itself where it reads nothing by position."""
    match step:
        case StepCall():
            if not is_read_by_position(graph, step):
                return PinnedStep(step)
            pinned = replace(step, arguments=(to, *step.arguments[1:]))
            return PinnedStep(pinned, ((step.step_id, NodeSlot(SlotField.INPUT)),))
        case CallStep():
            if not is_read_by_position(graph, step):
                return PinnedStep(step)
            return PinnedStep(replace(step, input=to), ((step.step_id, NodeSlot(SlotField.INPUT)),))
        case ForEachStep():
            if not is_read_by_position(graph, step):
                return PinnedStep(step)
            return PinnedStep(replace(step, start=to), ((step.step_id, NodeSlot(SlotField.START)),))
        case LoopStep():
            start = FreeRead(step.step_id, NodeSlot(SlotField.START))
            return PinnedStep(step, free_reads=(start,))
        case ConditionStep():
            return _build_pinned_condition(graph, step, to)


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


def find_step_flow(graph: WorkflowGraph, step: Step) -> Reference | None:
    """What flows into a node of the graph: the input it names, or what stands above it."""
    named = _find_named_input(graph, step)
    if named is not None:
        return named
    return find_input_above(graph, get_place(graph, step.step_id))


def _find_named_input(graph: WorkflowGraph, step: Step) -> Reference | None:
    if is_read_by_position(graph, step):
        return None
    value: object = None
    match step:
        case StepCall():
            has_input = find_input_name(step.function) is not None
            value = step.arguments[0] if has_input and step.arguments else None
        case CallStep():
            function = graph.find_function(step.function_name)
            taken = None if function is None else find_call_input_parameter(function)
            value = None if taken is None else dict(step.arguments).get(taken.name, step.input)
        case ForEachStep():
            value = step.start
        case LoopStep() | ConditionStep():
            pass
    return value if isinstance(value, Reference) else None


def _build_pinned_condition(
    graph: WorkflowGraph, condition: ConditionStep, to: Reference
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
    pins: tuple[tuple[str, NodeSlot], ...] = ()
    free_reads: tuple[FreeRead, ...] = ()


def _build_pinned_branch(
    graph: WorkflowGraph, condition: ConditionStep, branch: str, to: Reference
) -> _PinnedBranch:
    steps = condition.then if branch == THEN else condition.otherwise
    if not steps:
        fall_through = FreeRead(condition.step_id, NodeSlot(SlotField.BRANCH, branch))
        return _PinnedBranch((), free_reads=(fall_through,))
    first = build_pinned_step(graph, steps[0], to)
    return _PinnedBranch((first.step, *steps[1:]), first.pins, first.free_reads)
