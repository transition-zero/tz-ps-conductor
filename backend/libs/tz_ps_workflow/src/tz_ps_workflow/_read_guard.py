"""Judge what an edit did to the reads of the nodes it does not name."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from itertools import zip_longest
from typing import TypeAlias

from tz_ps_workflow._edit_operations import NodeSlot, SlotField
from tz_ps_workflow._graph import CallStep, WorkflowGraph, iterate_graph_steps
from tz_ps_workflow._graph_blocks import (
    find_input_above,
    get_function_named,
    get_place,
    get_step,
)
from tz_ps_workflow._graph_editor import EditNotes, Pin
from tz_ps_workflow._open_graph import build_bound_graph
from tz_ps_workflow._read_remedies import build_moved_read_remedy, build_removed_read_remedy
from tz_ps_workflow._read_sources import OwnedSlot, PlainValue, Source, Sources, build_sources
from tz_ps_workflow._reader_pins import find_step_flow, is_read_by_position
from tz_ps_workflow._reference_names import Names
from tz_ps_workflow._references import Var
from tz_ps_workflow._source_text import (
    build_definition_text,
    build_owner_text,
    build_slot_text,
    build_sources_text,
)
from tz_ps_workflow.errors import (
    ReadMovedError,
    RemovedNodeReadError,
    RemovedVariableReadError,
)

_Change: TypeAlias = tuple[tuple[Source, ...], tuple[Source, ...]]
_Changes: TypeAlias = dict[OwnedSlot, _Change]


@dataclass(frozen=True)
class RewiredRead:
    """``owner`` is the id of a node, or the name of a function whose result this is. ``was``
    or ``now`` is None where nothing supplied the read, or supplies it."""

    owner: str
    slot: NodeSlot
    was: Source | None
    now: Source | None


@dataclass(frozen=True)
class ReadChanges:
    rewired: tuple[RewiredRead, ...]
    pinned: tuple[Pin, ...]


def build_read_changes(after: WorkflowGraph, notes: EditNotes) -> ReadChanges:
    """``after`` is open. Refuses a read of a node, a variable or a parameter that the edit
    removes, and a read that the edit would move in a node it does not name."""
    named = build_sources(after)
    _validate_no_read_of_a_removed_node(named, after, notes)
    for slot, supplied in named.items():
        _validate_no_removed_variable(slot, supplied, after, notes)
    names, now = notes.build_names(after), build_sources(build_bound_graph(after))
    was: Sources = {}
    gone: Sources = {}
    slots = notes.build_slots_now(after)
    for slot, supplied in build_sources(notes.before).items():
        held = gone if slots[slot].is_gone else was
        held[slots[slot].slot] = tuple(source.build_renamed(names) for source in supplied)
    owners = _Owners.build(notes, names, after)
    changes = _build_changes(was, now, owners)
    _validate_unnamed_reads(changes, after, notes)
    rewired = (
        # Another parameter can have the slot now, and what it reads is a read of its own.
        *(
            RewiredRead(slot.owner, slot.slot, source, None)
            for slot, supplied in gone.items()
            if owners.has(slot)
            for source in supplied
        ),
        *_iterate_rewired(changes),
    )
    return ReadChanges(rewired, _list_held_pins(after, notes))


def _validate_no_read_of_a_removed_node(
    sources: Sources, graph: WorkflowGraph, notes: EditNotes
) -> None:
    for slot, supplied in sources.items():
        for source in supplied:
            if source.step_id in notes.removed:
                refusal = RemovedNodeReadError(
                    f"{build_owner_text(slot)} reads {build_sources_text((source,))} by name "
                    f"as {build_slot_text(slot.slot)}, and this edit removes "
                    f"{source.step_id!r}; {build_removed_read_remedy(graph, slot, 'node')}"
                )
                raise _locate(refusal, slot)


def _validate_no_removed_variable(
    slot: OwnedSlot, supplied: tuple[Source, ...], graph: WorkflowGraph, notes: EditNotes
) -> None:
    for source in supplied:
        reference = source.reference
        if not isinstance(reference, Var) or not notes.definitions.is_removed(
            reference.name, source.function_name
        ):
            continue
        refusal = RemovedVariableReadError(
            f"{build_owner_text(slot)} reads {reference.name!r} as {build_slot_text(slot.slot)}, "
            f"and this edit removes {build_definition_text(reference.name, source.function_name)}; "
            f"{build_removed_read_remedy(graph, slot, 'value')}; or, if it was renamed, send its "
            f"old name {reference.name!r} as renamed_from beside its new name"
        )
        raise _locate(refusal, slot)


def _validate_no_input_taken_unasked(
    slot: OwnedSlot, reads: _Change, graph: WorkflowGraph, notes: EditNotes
) -> None:
    """Another parameter can take what flows into a call, also into one that an operation names
    for something else."""
    was, now = reads
    if slot.slot.field is not SlotField.INPUT or was or slot.owner in notes.given_inputs:
        return
    step = get_step(graph, slot.owner)
    is_flowing = is_read_by_position(graph, step) or (slot.owner, slot.slot) in notes.pins
    if not isinstance(step, CallStep) or not is_flowing:
        return
    function = get_function_named(graph, step.function_name)
    refusal = ReadMovedError(
        f"{build_owner_text(slot)} would give {build_sources_text(now)} to "
        f"{build_definition_text(function.parameters[0].name, function.name)}, which took no "
        "network from it before, and no operation states that input; set or clear the input of "
        f"{slot.owner!r} in an operation after the one that changes its function"
    )
    raise _locate(refusal, slot)


def _validate_unnamed_reads(changes: _Changes, graph: WorkflowGraph, notes: EditNotes) -> None:
    for slot, (was, now) in changes.items():
        _validate_no_input_taken_unasked(slot, (was, now), graph, notes)
        # Only an operation that names a finished-when test changes what it reads.
        named = notes.given_results if slot.slot.field is SlotField.RESULT else notes.named
        is_named = slot.slot.field is SlotField.TEST or slot.owner in named
        pin = notes.pins.get((slot.owner, slot.slot))
        if is_named or notes.expected.is_met(slot, now, None if pin is None else pin.to):
            continue
        _validate_no_removed_variable(slot, was, graph, notes)
        refusal = ReadMovedError(
            f"{build_owner_text(slot)} would read {build_sources_text(now)} as "
            f"{build_slot_text(slot.slot)} where it read {build_sources_text(was)}, and no "
            f"operation names it; {build_moved_read_remedy(graph, slot)}, or leave the nodes "
            "that it reads in place"
        )
        raise _locate(refusal, slot)


def _iterate_rewired(changes: _Changes) -> Iterator[RewiredRead]:
    for slot, (was, now) in changes.items():
        for old, new in zip_longest(was, now):
            if old != new:
                yield RewiredRead(slot.owner, slot.slot, old, new)


@dataclass(frozen=True)
class _Owners:
    """The nodes and the functions that stand both before and after the edit, apart because a
    node can take the name of a function as its id."""

    nodes: set[str]
    functions: set[str]

    @classmethod
    def build(cls, notes: EditNotes, names: Names, after: WorkflowGraph) -> _Owners:
        before = notes.before
        nodes = {names.steps.get(step_id, step_id) for step_id in _list_ids(before)}
        functions = {names.functions[function.name] for function in before.functions}
        return cls(
            (nodes & _list_ids(after)) - notes.added,
            {function.name for function in after.functions if function.name in functions},
        )

    def has(self, slot: OwnedSlot) -> bool:
        is_result = slot.slot.field is SlotField.RESULT
        return slot.owner in (self.functions if is_result else self.nodes)


def _build_changes(was: Sources, now: Sources, owners: _Owners) -> _Changes:
    """Each read that changed, also one that read nothing on one side."""
    return {
        slot: (was.get(slot, ()), now.get(slot, ()))
        for slot in {**now, **was}
        if owners.has(slot) and was.get(slot, ()) != now.get(slot, ())
    }


def _list_ids(graph: WorkflowGraph) -> set[str]:
    return {step.step_id for step in iterate_graph_steps(graph)}


def _list_held_pins(graph: WorkflowGraph, notes: EditNotes) -> tuple[Pin, ...]:
    """The pins whose value the stored workflow writes out."""
    sources = build_sources(build_bound_graph(graph))
    return tuple(
        pin
        for read, pin in notes.pins.items()
        if sources.get(OwnedSlot(*read)) == (() if isinstance(pin.to, PlainValue) else (pin.to,))
        and (
            pin.slot.field is SlotField.ARGUMENT
            or find_step_flow(graph, get_step(graph, pin.step_id))
            != find_input_above(graph, get_place(graph, pin.step_id))
        )
    )


def _locate[E: RemovedNodeReadError | RemovedVariableReadError | ReadMovedError](
    refusal: E, slot: OwnedSlot
) -> E:
    if slot.slot.field is not SlotField.RESULT:
        refusal.step_id = slot.owner
        refusal.parameter = slot.slot.key
    return refusal
