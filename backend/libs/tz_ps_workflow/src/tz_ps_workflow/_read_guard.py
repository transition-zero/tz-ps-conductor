"""Judge what an edit did to the reads of the workflow, and report it."""

from __future__ import annotations

from collections.abc import Collection, Iterable, Iterator
from dataclasses import dataclass
from itertools import zip_longest
from typing import TypeAlias, cast

from tz_ps_workflow._bridges import build_reader_slot
from tz_ps_workflow._edit_operations import FinishCheckField, FinishCheckId, NodeSlot, SlotField
from tz_ps_workflow._finish_check_edits import MovedFinishCheck
from tz_ps_workflow._graph import WorkflowGraph, iterate_graph_steps
from tz_ps_workflow._graph_editor import EditNotes, Pin
from tz_ps_workflow._open_graph import build_bound_graph
from tz_ps_workflow._read_remedies import build_moved_read_remedy, build_removed_read_remedy
from tz_ps_workflow._read_sources import (
    OwnedSlot,
    Scope,
    Source,
    Sources,
    build_sources,
    build_value_sources,
)
from tz_ps_workflow._reader_pins import is_given_by_place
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
    *,
    moved_checks: Iterable[MovedFinishCheck],
    unchanged_checks: Collection[FinishCheckId],
) -> ReadChanges:
    """Both graphs are open, and ``after`` holds what the bridges gave. Refuses a read of a
    removed node, and a read whose node left it an input that it cannot hold, or none."""
    _validate_no_read_of_a_removed_node(after, notes)
    renamed = build_renamed_graph(before, notes.new_ids)
    was, now = build_sources(build_bound_graph(renamed)), build_sources(build_bound_graph(after))
    _validate_every_bridge_is_held(was, now, after, notes)
    changes = _build_changes(renamed, after, was, now, notes.added)
    _validate_every_change_is_explained(changes, after, notes, unchanged_checks)
    of_moved = _build_changes_of_moved_checks(was, now, moved_checks)
    rewired = dict.fromkeys([*_iterate_rewired(changes), *_iterate_rewired(of_moved)])
    return ReadChanges(tuple(rewired), _list_held_pins(now, after, notes))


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


def _validate_every_bridge_is_held(
    was: Sources, now: Sources, graph: WorkflowGraph, notes: EditNotes
) -> None:
    for slot in (build_reader_slot(graph, reader) for reader in notes.bridges):
        why = f"where it read {build_sources_text(was.get(slot, ()))}, and no operation names it"
        if slot.owner in notes.strayed:
            why = (
                "where the node that it copies reads what this place cannot give, and no "
                "operation says what it reads instead"
            )
        elif slot.owner in notes.named:
            why = "in place of a node that left, and no operation says what it reads instead"
        raise _build_moved_refusal(slot, now.get(slot, ()), why, graph)


def _validate_every_change_is_explained(
    changes: _Changes,
    graph: WorkflowGraph,
    notes: EditNotes,
    unchanged_checks: Collection[FinishCheckId],
) -> None:
    """A backstop for the bridges: what a node or a test reads changes only where an operation
    names it, where what it read left its place, or where what it reads now was put at one."""
    for slot, (was, now) in changes.items():
        is_named = _is_named(slot, notes, unchanged_checks)
        is_explained = any(source.step_id in notes.left for source in was) or any(
            source.step_id in notes.arrived for source in now
        )
        if not is_named and not is_explained:
            why = f"where it read {build_sources_text(was)}, and no operation names it"
            raise _build_moved_refusal(slot, now, why, graph)


def _is_named(
    slot: OwnedSlot, notes: EditNotes, unchanged_checks: Collection[FinishCheckId]
) -> bool:
    """An operation names a test apart from its loop. The result of a function can have the
    name of a node."""
    match slot.slot.field:
        case SlotField.RESULT:
            return False
        case SlotField.TEST:
            check = FinishCheckId(slot.owner, cast(int, slot.slot.index))
            return slot.owner in notes.named or check not in unchanged_checks
        case _:
            return slot.owner in notes.named


def _build_moved_refusal(
    slot: OwnedSlot, reads: tuple[Source, ...], why: str, graph: WorkflowGraph
) -> ReadMovedError:
    refusal = ReadMovedError(
        f"{_build_owner_text(slot)} would read {build_sources_text(reads)} as "
        f"{build_slot_text(slot.slot)} {why}; {build_moved_read_remedy(graph, slot)}, or leave "
        "the nodes that it reads in place"
    )
    return _locate(refusal, slot)


def _iterate_rewired(changes: _Changes) -> Iterator[RewiredRead]:
    for slot, (was, now) in changes.items():
        for old, new in zip_longest(was, now):
            if old != new:
                yield RewiredRead(slot.owner, slot.slot, old, new)


def _build_changes(
    before: WorkflowGraph, after: WorkflowGraph, was: Sources, now: Sources, added: set[str]
) -> _Changes:
    """Each read that changed of a node that stands both before and after the edit, also of one
    that read nothing on one side."""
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
    was: Sources, now: Sources, moved: Iterable[MovedFinishCheck]
) -> _Changes:
    """By the slot that each test has now. ``_build_changes`` compares that slot with the test
    that its loop held before, and leaves out a loop that the edit added."""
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


def _list_held_pins(now: Sources, graph: WorkflowGraph, notes: EditNotes) -> tuple[Pin, ...]:
    """The pins whose value the stored workflow writes out."""
    return tuple(
        pin
        for read, pin in notes.pins.items()
        if _is_pin_written(pin, now.get(OwnedSlot(*read), ()))
        and not is_given_by_place(graph, pin.step_id)
    )


def _is_pin_written(pin: Pin, sources: tuple[Source, ...]) -> bool:
    if isinstance(pin.to, Source):
        return sources == (pin.to,)
    written = build_value_sources(pin.to.value, Scope())
    return [source.reference for source in sources] == [source.reference for source in written]


def _build_owner_text(slot: OwnedSlot) -> str:
    kind = "function" if slot.slot.field is SlotField.RESULT else "node"
    return f"the {kind} {slot.owner!r}"


def _locate[E: RemovedNodeReadError | ReadMovedError](refusal: E, slot: OwnedSlot) -> E:
    if slot.slot.field is not SlotField.RESULT:
        refusal.step_id = slot.owner
        refusal.parameter = slot.slot.key
    return refusal
