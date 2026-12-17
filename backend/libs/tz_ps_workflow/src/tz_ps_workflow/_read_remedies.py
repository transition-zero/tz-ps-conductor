"""What an edit can do about a read that the guard refuses. Only some slots can be set."""

from __future__ import annotations

from tz_ps_workflow._edit_operations import SlotField
from tz_ps_workflow._graph import LoopStep, WorkflowGraph
from tz_ps_workflow._graph_blocks import get_step
from tz_ps_workflow._read_sources import OwnedSlot


def build_moved_read_remedy(graph: WorkflowGraph, slot: OwnedSlot) -> str:
    field = slot.slot.field
    put = "in the same edit, add or move the node that it should"
    if field is SlotField.CARRY:
        return f"{put} pass on to the end of its body"
    if field is SlotField.BRANCH:
        return f"{put} give to the end of that branch"
    if field is SlotField.START and isinstance(get_step(graph, slot.owner), LoopStep):
        return f"{put} start from to directly above it"
    return f"update {slot.owner!r} in the same edit to name what it reads"


def build_removed_read_remedy(slot: OwnedSlot, removed_id: str) -> str:
    match slot.slot.field:
        case SlotField.RESULT:
            return f"leave {removed_id!r} in place, where an update can change what it does"
        case SlotField.TEST:
            return (
                f"update test {slot.slot.index} of {slot.owner!r} to read another node, or "
                f"remove {slot.owner!r} too, in the same edit"
            )
        case _:
            return f"update {slot.owner!r} to read another node, or remove it too, in the same edit"
