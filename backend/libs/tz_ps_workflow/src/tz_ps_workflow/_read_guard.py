"""Judge what an edit did to the reads of the nodes it does not name."""

from __future__ import annotations

from collections.abc import Collection, Iterable, Iterator
from dataclasses import dataclass
from itertools import zip_longest
from typing import TypeAlias

from tz_ps_workflow._edit_operations import NodeSlot, SlotField
from tz_ps_workflow._functions import find_call_input_parameter
from tz_ps_workflow._graph import CallStep, WorkflowGraph, iterate_graph_steps
from tz_ps_workflow._graph_editor import EditNotes, Pin
from tz_ps_workflow._open_graph import build_bound_graph
from tz_ps_workflow._read_sources import (
    OwnedSlot,
    Source,
    Sources,
    build_renamed_source,
    build_sources,
)
from tz_ps_workflow._reference_names import Names, build_renamed_graph
from tz_ps_workflow._references import Var
from tz_ps_workflow._source_text import (
    build_definition_text,
    build_owner_text,
    build_reader_remedy,
    build_slot_text,
    build_sources_text,
)
from tz_ps_workflow.errors import (
    ReadMovedError,
    RemovedNodeReadError,
    RemovedVariableReadError,
)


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


def build_read_changes(
    before: WorkflowGraph, after: WorkflowGraph, notes: EditNotes
) -> ReadChanges:
    """Both graphs are open. Refuses a read of a node, a variable or a parameter that the edit
    removes, and a read that the edit would move in a node it does not name."""
    read_after = build_sources(after)
    _validate_no_read_of_a_removed_node(read_after, notes)
    for slot, supplied in read_after.items():
        _validate_no_removed_variable(slot, supplied, notes)
    now = build_sources(build_bound_graph(after))
    names = notes.definitions.build_names(notes.new_ids)
    bound = build_bound_graph(before)
    renamed = build_renamed_graph(bound, names)
    was = build_sources(renamed)
    kept = _build_owners(renamed, notes.added) & _build_owners(after)
    _validate_unnamed_reads(_iterate_changes(was, now, kept), notes)
    given = _build_removed_arguments(bound, names)
    rewired = (
        *_iterate_rewired(_iterate_changes({**given, **was}, now, kept)),
        # Another parameter has taken the name, so the slot alone does not show what went.
        *(
            RewiredRead(slot.owner, slot.slot, source, None)
            for slot in given
            if slot in was and slot in now
            for source in given[slot]
        ),
    )
    return ReadChanges(rewired, _list_held_pins(now, notes))


def _build_removed_arguments(before: WorkflowGraph, names: Names) -> Sources:
    """What each call gave to a parameter that the edit removes, under the names of now."""
    sources = build_sources(before)
    removed: Sources = {}
    for call in iterate_graph_steps(before):
        function = before.find_function(call.function_name) if isinstance(call, CallStep) else None
        if function is None:
            continue
        parameters = names.parameters.get(function.name, {})
        taken = find_call_input_parameter(function)
        for name in (name for name, now in parameters.items() if now is None):
            is_input = taken is not None and taken.name == name
            slot = NodeSlot(SlotField.INPUT) if is_input else NodeSlot(SlotField.ARGUMENT, name)
            given = sources.get(OwnedSlot(call.step_id, slot), ())
            owner = names.steps.get(call.step_id, call.step_id)
            removed[OwnedSlot(owner, slot)] = tuple(
                build_renamed_source(source, names) for source in given
            )
    return removed


def _validate_no_read_of_a_removed_node(sources: Sources, notes: EditNotes) -> None:
    for slot, supplied in sources.items():
        for source in supplied:
            if source.step_id in notes.removed:
                refusal = RemovedNodeReadError(
                    f"{build_owner_text(slot)} reads {build_sources_text((source,))} by name "
                    f"as {build_slot_text(slot.slot)}, and this edit removes "
                    f"{source.step_id!r}; {_build_remedy(slot, 'node')}"
                )
                raise _locate(refusal, slot)


def _validate_no_removed_variable(
    slot: OwnedSlot, supplied: tuple[Source, ...], notes: EditNotes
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
            f"{_build_remedy(slot, 'value')}"
        )
        raise _locate(refusal, slot)


def _build_remedy(slot: OwnedSlot, supplier: str) -> str:
    remedy = build_reader_remedy(slot, supplier)
    is_result = slot.slot.field is SlotField.RESULT
    return f"{remedy}{'' if is_result else ', or remove it too,'} in the same edit"


def _validate_unnamed_reads(changes: Iterable[_Change], notes: EditNotes) -> None:
    for slot, before, after in changes:
        # Only an operation that names a finished-when test changes what it reads.
        named = notes.given_results if slot.slot.field is SlotField.RESULT else notes.named
        is_named = slot.slot.field is SlotField.TEST or slot.owner in named
        if is_named or _is_allowed(before, after, notes):
            continue
        _validate_no_removed_variable(slot, before, notes)
        refusal = ReadMovedError(
            f"{build_owner_text(slot)} would read {build_sources_text(after)} as "
            f"{build_slot_text(slot.slot)} where it read {build_sources_text(before)}, and no "
            f"operation names it; update {slot.owner!r} in the same edit to name what it reads, "
            "or leave the nodes that it reads in place"
        )
        raise _locate(refusal, slot)


def _is_allowed(before: tuple[Source, ...], after: tuple[Source, ...], notes: EditNotes) -> bool:
    return all(
        was == now
        or (now is not None and now.step_id in notes.arrived)
        or _is_bridged(was, now, notes)
        for was, now in zip_longest(before, after)
    )


def _is_bridged(was: Source | None, now: Source | None, notes: EditNotes) -> bool:
    followed: set[str] = set()
    while was is not None and was.step_id in notes.departures:
        left = was.step_id
        if left in followed:
            return False
        followed.add(left)
        was = notes.departures[left]
        if was == now:
            return True
    return False


def _iterate_rewired(changes: Iterable[_Change]) -> Iterator[RewiredRead]:
    for slot, before, after in changes:
        for old, new in zip_longest(before, after):
            if old != new:
                yield RewiredRead(slot.owner, slot.slot, old, new)


_Change: TypeAlias = tuple[OwnedSlot, tuple[Source, ...], tuple[Source, ...]]

_Owner: TypeAlias = tuple[bool, str]
"""Whether it is a function, because a node can have the name of one, and its name."""


def _build_owners(graph: WorkflowGraph, added: Collection[str] = ()) -> set[_Owner]:
    """Every node but those ``added``, and every function. A call can read nothing."""
    nodes = {step.step_id for step in iterate_graph_steps(graph)} - set(added)
    functions = {(True, function.name) for function in graph.functions}
    return functions | {(False, step_id) for step_id in nodes}


def _iterate_changes(was: Sources, now: Sources, kept: Collection[_Owner]) -> Iterator[_Change]:
    """Each read that changed of a node or a function of ``kept``, which stands both before and
    after the edit."""
    for slot in (*now, *(slot for slot in was if slot not in now)):
        before, after = was.get(slot, ()), now.get(slot, ())
        if before != after and (slot.slot.field is SlotField.RESULT, slot.owner) in kept:
            yield slot, before, after


def _list_held_pins(now: Sources, notes: EditNotes) -> tuple[Pin, ...]:
    held = {
        (pin.step_id, pin.slot): pin
        for pin in notes.pins
        if now.get(OwnedSlot(pin.step_id, pin.slot)) == (pin.to,)
    }
    return tuple(held.values())


def _locate[E: RemovedNodeReadError | RemovedVariableReadError | ReadMovedError](
    refusal: E, slot: OwnedSlot
) -> E:
    if slot.slot.field is not SlotField.RESULT:
        refusal.step_id = slot.owner
        refusal.parameter = slot.slot.key
    return refusal
