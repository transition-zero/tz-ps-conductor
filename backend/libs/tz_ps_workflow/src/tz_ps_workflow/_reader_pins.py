"""Tell what a node holds in the field of its input, and write what it read by position
there."""

from __future__ import annotations

from dataclasses import replace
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
from tz_ps_workflow._graph_blocks import find_input_above, get_place, get_step
from tz_ps_workflow._open_graph import is_by_position
from tz_ps_workflow._read_sources import PlainValue, Scope, Source, build_value_sources
from tz_ps_workflow._reference_names import Names, build_renamed_value
from tz_ps_workflow._references import Reference, Var

NodeRead: TypeAlias = tuple[str, NodeSlot]
"""The id of a node, and the slot of it that reads."""

Flow: TypeAlias = Reference | PlainValue
"""What a node takes as its input, as a field of a node holds it."""


def build_renamed_flow(flow: Flow | None, names: Names) -> Flow | None:
    """``names`` is in the scope of the flow. None where the variable or the parameter that it
    reads is gone, so it never passes for a read of a later one of that name."""
    if isinstance(flow, Var) and names.variables.get(flow.name, flow.name) is None:
        return None
    if isinstance(flow, PlainValue):
        return flow.build_renamed(names)
    return build_renamed_value(flow, names)


def build_flow_sources(flow: Flow | None, scope: Scope) -> tuple[Source, ...]:
    """What the flow reads where it stands in the scope; empty for a value that reads nothing."""
    return build_value_sources(flow.value if isinstance(flow, PlainValue) else flow, scope)


def can_hold_flow(step: Step, flow: Flow) -> bool:
    """Whether the node has a field that holds this input. A loop until and an If have none,
    and a call and a for each hold a reference alone."""
    if isinstance(step, LoopStep | ConditionStep):
        return False
    return isinstance(step, StepCall) or not isinstance(flow, PlainValue)


def build_step_with_flow(step: Step, flow: Flow) -> Step:
    """The node itself where ``can_hold_flow`` is False."""
    value = flow.value if isinstance(flow, PlainValue) else flow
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


def is_read_by_position(graph: WorkflowGraph, step: Step) -> bool:
    match step:
        case StepCall():
            return has_input(graph, step) and is_by_position(
                step.arguments[0] if step.arguments else None
            )
        case CallStep():
            function = graph.find_function(step.function_name)
            taken = None if function is None else find_call_input_parameter(function)
            is_named = taken is None or any(name == taken.name for name, _ in step.arguments)
            return not is_named and is_by_position(step.input)
        case ForEachStep():
            return is_by_position(step.start)
        case LoopStep() | ConditionStep():
            return True


def has_input(graph: WorkflowGraph, step: Step) -> bool:
    match step:
        case StepCall():
            return find_input_name(step.function) is not None
        case CallStep():
            function = graph.find_function(step.function_name)
            return function is not None and find_call_input_parameter(function) is not None
        case ForEachStep() | LoopStep() | ConditionStep():
            return True


def find_held_input(graph: WorkflowGraph, step: Step) -> Flow | None:
    """The input that a node names. None where the node reads by position."""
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


def get_input_value(step: Step) -> object:
    """What the field that ``get_input_slot`` names holds."""
    match step:
        case StepCall():
            return step.arguments[0]
        case CallStep():
            return step.input
        case ForEachStep() | LoopStep():
            return step.start
        case ConditionStep():
            return step.branch_input


def get_input_slot(step: Step) -> NodeSlot:
    is_loop = isinstance(step, LoopStep | ForEachStep)
    return NodeSlot(SlotField.START if is_loop else SlotField.INPUT)


def is_given_by_place(graph: WorkflowGraph, step_id: str) -> bool:
    """Whether the node's place gives it the input it holds. A place with nothing above it
    gives nothing, so a null held there is not the same."""
    above = find_input_above(graph, get_place(graph, step_id))
    return above is not None and find_held_input(graph, get_step(graph, step_id)) == above
