"""Follow the slots of a graph through the changes that an edit makes to its parameters."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import TypeAlias, cast

from tz_ps_workflow._edit_operations import NodeSlot, SlotField
from tz_ps_workflow._functions import find_call_input_parameter
from tz_ps_workflow._graph import CallStep, FunctionDefinition, WorkflowGraph, iterate_graph_steps
from tz_ps_workflow._name_history import NameHistory
from tz_ps_workflow._open_graph import build_bound_graph
from tz_ps_workflow._read_sources import OwnedSlot, Sources, build_sources
from tz_ps_workflow._reader_pins import find_held_input
from tz_ps_workflow._reference_names import Names


@dataclass(frozen=True)
class SlotNow:
    """Where a read from before the edit stands now. ``is_gone`` is for what a call gave to a
    parameter that the edit removed, and ``slot`` is then the one it had."""

    slot: OwnedSlot
    is_gone: bool = False


SlotsNow: TypeAlias = Mapping[OwnedSlot, SlotNow]


def build_slots_now(
    before: WorkflowGraph, after: WorkflowGraph, history: NameHistory, names: Names
) -> SlotsNow:
    """Each slot of ``before``, to where it stands in ``after``. ``names`` leads from the one
    to the other."""
    called = _list_called(before)
    called_now = _list_called(after)
    slots: dict[OwnedSlot, SlotNow] = {}
    for slot in build_sources(before):
        if slot.slot.field is SlotField.RESULT:
            owner = names.functions.get(slot.owner) or slot.owner
            slots[slot] = SlotNow(OwnedSlot(owner, slot.slot))
            continue
        owner, function = names.steps.get(slot.owner, slot.owner), called.get(slot.owner)
        now = called_now.get(owner)
        # A call that an operation points at another function keeps the slots it had.
        if function is None or now is None or names.functions.get(function.name) != now.name:
            slots[slot] = SlotNow(OwnedSlot(owner, slot.slot))
            continue
        name = history.find_parameter(function.name, get_parameter_name(function, slot.slot))
        slots[slot] = (
            SlotNow(OwnedSlot(owner, slot.slot), is_gone=True)
            if name is None
            else SlotNow(OwnedSlot(owner, build_call_slot(now, name)))
        )
    return slots


@dataclass(frozen=True)
class ReadsBefore:
    """What each slot of the graph before the edit read, under the names and in the slots of the
    graph now. ``gone`` is for what a call gave to a parameter that the edit removed, and
    ``by_position`` holds the nodes that read by position."""

    was: Sources
    gone: Sources
    by_position: frozenset[str]


def build_reads_before(
    before: WorkflowGraph, after: WorkflowGraph, history: NameHistory, names: Names
) -> ReadsBefore:
    """Both graphs are open."""
    bound = build_bound_graph(before)
    was: Sources = {}
    gone: Sources = {}
    slots = build_slots_now(bound, after, history, names)
    for slot, supplied in build_sources(bound).items():
        held = gone if slots[slot].is_gone else was
        held[slots[slot].slot] = tuple(source.build_renamed(names) for source in supplied)
    by_position = frozenset(
        names.steps.get(step.step_id, step.step_id)
        for step in iterate_graph_steps(before)
        if find_held_input(before, step) is None
    )
    return ReadsBefore(was, gone, by_position)


def _list_called(graph: WorkflowGraph) -> dict[str, FunctionDefinition | None]:
    """The function of each call, by the id of the call."""
    return {
        step.step_id: graph.find_function(step.function_name)
        for step in iterate_graph_steps(graph)
        if isinstance(step, CallStep)
    }


def get_parameter_name(function: FunctionDefinition, slot: NodeSlot) -> str:
    """Only a call of a function that takes a network first has an input."""
    if slot.field is SlotField.INPUT:
        return function.parameters[0].name
    return cast(str, slot.key)


def build_call_slot(function: FunctionDefinition, name: str) -> NodeSlot:
    taken = find_call_input_parameter(function)
    is_input = taken is not None and taken.name == name
    return NodeSlot(SlotField.INPUT) if is_input else NodeSlot(SlotField.ARGUMENT, name)
