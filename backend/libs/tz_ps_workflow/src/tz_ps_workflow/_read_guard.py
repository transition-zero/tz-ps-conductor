"""Judge what an edit did to the reads of the nodes it does not name."""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from itertools import zip_longest
from typing import TypeAlias

from tz_ps_workflow._edit_operations import FinishCheckField, FinishCheckId, NodeSlot, SlotField
from tz_ps_workflow._finish_check_edits import MovedFinishCheck
from tz_ps_workflow._graph import WorkflowGraph, iterate_graph_steps
from tz_ps_workflow._graph_blocks import find_input_above, get_place, get_step
from tz_ps_workflow._graph_editor import EditNotes, Pin
from tz_ps_workflow._open_graph import build_bound_graph
from tz_ps_workflow._read_remedies import build_moved_read_remedy, build_removed_read_remedy
from tz_ps_workflow._read_sources import OwnedSlot, PlainValue, Source, build_sources
from tz_ps_workflow._reader_pins import get_input_value
from tz_ps_workflow._reference_names import build_renamed_graph
from tz_ps_workflow._source_text import build_slot_text, build_sources_text
from tz_ps_workflow.errors import ReadMovedError, RemovedNodeReadError

_Changes: TypeAlias = dict[OwnedSlot, tuple[tuple[Source, ...], tuple[Source, ...]]]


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
    before: WorkflowGraph,
    after: WorkflowGraph,
    notes: EditNotes,
    moved_checks: Iterable[MovedFinishCheck],
) -> ReadChanges:
    """Both graphs are open. Refuses a read of a removed node, and a read that the edit would
    move in a node it does not name."""
    _validate_no_read_of_a_removed_node(after, notes)
    renamed = build_renamed_graph(before, notes.new_ids)
    changes = _build_changes(renamed, after, notes.added)
    _validate_unnamed_reads(changes, after, notes)
    of_moved = _build_changes_of_moved_checks(renamed, after, moved_checks)
    rewired = dict.fromkeys([*_iterate_rewired(changes), *_iterate_rewired(of_moved)])
    return ReadChanges(tuple(rewired), _list_held_pins(after, notes))


def _validate_no_read_of_a_removed_node(graph: WorkflowGraph, notes: EditNotes) -> None:
    for slot, supplied in build_sources(graph).items():
        for source in supplied:
            if source.step_id in notes.removed:
                refusal = RemovedNodeReadError(
                    f"{_build_owner_text(slot)} reads {build_sources_text((source,))} by name "
                    f"as {build_slot_text(slot.slot)}, and this edit removes "
                    f"{source.step_id!r}; {build_removed_read_remedy(slot, source.step_id)}"
                )
                raise _locate(refusal, slot)


def _validate_unnamed_reads(changes: _Changes, graph: WorkflowGraph, notes: EditNotes) -> None:
    for slot, (was, now) in changes.items():
        # Only an operation that names a finished-when test changes what it reads.
        is_named = slot.slot.field is SlotField.TEST or (
            slot.owner in notes.named and slot.slot.field is not SlotField.RESULT
        )
        pin = notes.pins.get((slot.owner, slot.slot))
        if is_named or notes.expected.is_met(slot, now, None if pin is None else pin.to):
            continue
        refusal = ReadMovedError(
            f"{_build_owner_text(slot)} would read {build_sources_text(now)} as "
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


def _build_changes(before: WorkflowGraph, after: WorkflowGraph, added: set[str]) -> _Changes:
    """Each read that changed of a node that stands both before and after the edit, also of one
    that read nothing on one side."""
    was, now = build_sources(build_bound_graph(before)), build_sources(build_bound_graph(after))
    nodes = (_list_ids(before) & _list_ids(after)) - added
    functions = {held.name for held in before.functions} & {held.name for held in after.functions}
    return {
        slot: (was.get(slot, ()), now.get(slot, ()))
        for slot in {**now, **was}
        # A call can take its function's name as its id.
        if slot.owner in (functions if slot.slot.field is SlotField.RESULT else nodes)
        and was.get(slot, ()) != now.get(slot, ())
    }


def _build_changes_of_moved_checks(
    before: WorkflowGraph, after: WorkflowGraph, moved: Iterable[MovedFinishCheck]
) -> _Changes:
    """By the slot that each test has now. ``_build_changes`` compares that slot with the test
    that its loop held before, and leaves out a loop that the edit added."""
    was, now = build_sources(build_bound_graph(before)), build_sources(build_bound_graph(after))
    return {
        _build_check_slot(check.now, part): (
            was[_build_check_slot(check.was, part)],
            now[_build_check_slot(check.now, part)],
        )
        for check in moved
        for part in FinishCheckField
    }


def _build_check_slot(check: FinishCheckId, part: FinishCheckField) -> OwnedSlot:
    return OwnedSlot(check.loop_id, NodeSlot(SlotField.TEST, part, check.index))


def _list_ids(graph: WorkflowGraph) -> set[str]:
    return {step.step_id for step in iterate_graph_steps(graph)}


def _list_held_pins(graph: WorkflowGraph, notes: EditNotes) -> tuple[Pin, ...]:
    """The pins whose value the stored workflow writes out."""
    sources = build_sources(build_bound_graph(graph))
    return tuple(
        pin
        for read, pin in notes.pins.items()
        if sources.get(OwnedSlot(*read)) == (() if isinstance(pin.to, PlainValue) else (pin.to,))
        and get_input_value(get_step(graph, pin.step_id))
        != find_input_above(graph, get_place(graph, pin.step_id))
    )


def _build_owner_text(slot: OwnedSlot) -> str:
    kind = "function" if slot.slot.field is SlotField.RESULT else "node"
    return f"the {kind} {slot.owner!r}"


def _locate[E: RemovedNodeReadError | ReadMovedError](refusal: E, slot: OwnedSlot) -> E:
    if slot.slot.field is not SlotField.RESULT:
        refusal.step_id = slot.owner
        refusal.parameter = slot.slot.key
    return refusal
