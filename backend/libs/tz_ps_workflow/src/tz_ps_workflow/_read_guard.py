"""Judge what an edit did to the reads of the nodes it does not name."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass
from itertools import zip_longest

from tz_ps_workflow._edit_operations import NodeSlot, SlotField
from tz_ps_workflow._graph import WorkflowGraph
from tz_ps_workflow._graph_editor import EditNotes, Pin
from tz_ps_workflow._open_graph import build_bound_graph
from tz_ps_workflow._read_sources import OwnedSlot, Source, Sources, build_sources
from tz_ps_workflow._reference_names import build_renamed_graph
from tz_ps_workflow._source_text import build_slot_text, build_sources_text
from tz_ps_workflow.errors import ReadMovedError, RemovedNodeReadError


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
    """Both graphs are open. Refuses a read of a removed node, and a read that the edit would
    move in a node it does not name."""
    read_after = build_sources(after)
    _validate_no_read_of_a_removed_node(read_after, notes)
    now = build_sources(build_bound_graph(after))
    was = build_sources(build_renamed_graph(build_bound_graph(before), notes.new_ids))
    _validate_unnamed_reads(was, now, notes)
    return ReadChanges(tuple(_iterate_rewired(was, now, notes)), _list_held_pins(now, notes))


def _validate_no_read_of_a_removed_node(sources: Sources, notes: EditNotes) -> None:
    for slot, supplied in sources.items():
        for source in supplied:
            if source.step_id in notes.removed:
                refusal = RemovedNodeReadError(
                    f"{_build_owner_text(slot)} reads {build_sources_text((source,))} by name "
                    f"as {build_slot_text(slot.slot)}, and this edit removes "
                    f"{source.step_id!r}; update {_build_holder_text(slot)} to read another "
                    "node, or remove it too, in the same edit"
                )
                raise _locate(refusal, slot)


def _validate_unnamed_reads(was: Sources, now: Sources, notes: EditNotes) -> None:
    for slot, (before, after) in _iterate_changes(was, now, notes):
        # Only an operation that names a finished-when test changes what it reads.
        is_named = slot.slot.field is SlotField.TEST or (
            slot.owner in notes.named and slot.slot.field is not SlotField.RESULT
        )
        if is_named or _is_allowed(before, after, notes):
            continue
        refusal = ReadMovedError(
            f"{_build_owner_text(slot)} would read {build_sources_text(after)} as "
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


def _iterate_rewired(was: Sources, now: Sources, notes: EditNotes) -> Iterator[RewiredRead]:
    for slot, (before, after) in _iterate_changes(was, now, notes):
        for old, new in zip_longest(before, after):
            if old != new:
                yield RewiredRead(slot.owner, slot.slot, old, new)


def _iterate_changes(
    was: Sources, now: Sources, notes: EditNotes
) -> Iterator[tuple[OwnedSlot, tuple[tuple[Source, ...], tuple[Source, ...]]]]:
    """Each read that changed of a node that stands both before and after the edit."""
    owners = {slot.owner for slot in was} - notes.added
    for slot, after in now.items():
        if slot.owner in owners and was.get(slot, ()) != after:
            yield slot, (was.get(slot, ()), after)
    kept = {slot.owner for slot in now}
    for slot, before in was.items():
        if slot not in now and slot.owner in kept and slot.owner in owners and before:
            yield slot, (before, ())


def _list_held_pins(now: Sources, notes: EditNotes) -> tuple[Pin, ...]:
    held = {
        (pin.step_id, pin.slot): pin
        for pin in notes.pins
        if now.get(OwnedSlot(pin.step_id, pin.slot)) == (pin.to,)
    }
    return tuple(held.values())


def _build_owner_text(slot: OwnedSlot) -> str:
    kind = "function" if slot.slot.field is SlotField.RESULT else "node"
    return f"the {kind} {slot.owner!r}"


def _build_holder_text(slot: OwnedSlot) -> str:
    if slot.slot.field is SlotField.TEST:
        return f"test {slot.slot.index} of {slot.owner!r}"
    return repr(slot.owner)


def _locate[E: RemovedNodeReadError | ReadMovedError](refusal: E, slot: OwnedSlot) -> E:
    if slot.slot.field is not SlotField.RESULT:
        refusal.step_id = slot.owner
        refusal.parameter = slot.slot.key
    return refusal
