"""What the operations of an edit, taken one by one, leave each read of a workflow to read."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import TypeAlias, cast

from tz_ps_workflow._edit_operations import NodeSlot, SlotField
from tz_ps_workflow._functions import find_call_input_parameter
from tz_ps_workflow._graph import CallStep, FunctionDefinition, WorkflowGraph, iterate_graph_steps
from tz_ps_workflow._name_history import NameHistory, build_names_with_removed_marked
from tz_ps_workflow._read_sources import OwnedSlot, PlainValue, Source, Sources, build_sources
from tz_ps_workflow._reference_names import Names
from tz_ps_workflow._references import Output

Taken = Source | PlainValue | None
"""What a node took as its input; None where nothing stood above it."""


@dataclass(frozen=True)
class SlotNow:
    """Where a read from before the edit stands now. ``is_gone`` is for what a call gave to a
    parameter that the edit removed, and ``slot`` is then the one it had."""

    slot: OwnedSlot
    is_gone: bool = False


SlotsNow: TypeAlias = Mapping[OwnedSlot, SlotNow]


class ExpectedReads:
    """A node that leaves its place leaves its readers what it took, and one that arrives is
    read by the node below it. Any other change of a read is one that the guard refuses. Each
    step is followed as it happens, because a node can leave several places, each with another
    input, and only the one that a read stood below excuses that read."""

    def __init__(self, sources: Sources) -> None:
        self._expected: dict[OwnedSlot, tuple[Taken, ...]] = dict(sources)
        """By the slot from before the edit, as ``_slots`` is."""

        self._slots: SlotsNow = {slot: SlotNow(slot) for slot in sources}

    def record_departure(self, step_id: str, taken: Taken, now: Sources) -> None:
        """``now`` holds the sources with the node gone, where a read by name still holds it."""
        gone = Source(Output(step_id))
        for slot, expected in self._expected.items():
            if gone in expected and gone not in now.get(self._slots[slot].slot, ()):
                self._expected[slot] = tuple(taken if held == gone else held for held in expected)

    def record_arrival(self, step_id: str, now: Sources) -> None:
        arrived = Source(Output(step_id))
        for slot in self._expected:
            sources = now.get(self._slots[slot].slot, ())
            if arrived in sources:
                self._expected[slot] = sources

    def record_names(self, names: Names, slots: SlotsNow) -> None:
        """``names`` leads from the names before the last operation to those after it."""
        self._slots = slots
        marked = build_names_with_removed_marked(names)
        self._expected = {
            slot: tuple(build_renamed_source(held, marked) for held in expected)
            for slot, expected in self._expected.items()
        }

    def is_met(
        self, slot: OwnedSlot, now: tuple[Source, ...], written: Source | PlainValue | None
    ) -> bool:
        """``written`` is what the edit wrote into the slot, if anything. No source shows a
        plain value, so one is met only where the edit wrote it."""
        expected = tuple(held for held in self._find_expected(slot) if held is not None)
        if any(isinstance(held, PlainValue) for held in expected):
            return (written,) == expected
        return now == expected

    def _find_expected(self, slot: OwnedSlot) -> tuple[Taken, ...]:
        return next(
            (
                self._expected[original]
                for original, now in self._slots.items()
                if now == SlotNow(slot)
            ),
            (),
        )


def build_renamed_source[T: Taken](source: T, names: Names) -> T:
    return cast(T, source.build_renamed(names)) if isinstance(source, Source) else source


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
