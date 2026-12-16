"""What an edit can do about a read that it is refused for. Only some slots can be set."""

from __future__ import annotations

from typing import Literal, TypeAlias

from tz_ps_workflow._edit_operations import SlotField
from tz_ps_workflow._graph import LoopStep, WorkflowGraph
from tz_ps_workflow._graph_blocks import get_step
from tz_ps_workflow._read_sources import OwnedSlot

Supplier: TypeAlias = Literal["node", "value"]


def build_moved_read_remedy(graph: WorkflowGraph, slot: OwnedSlot) -> str:
    put = _find_put_remedy(graph, slot)
    if put is not None:
        return f"in the same edit, {put}"
    if slot.slot.field is SlotField.RESULT:
        return f"{_build_result_remedy(slot)} in the same edit"
    return f"update {slot.owner!r} in the same edit to name what it reads"


def build_removed_read_remedy(graph: WorkflowGraph, slot: OwnedSlot, supplier: Supplier) -> str:
    put = _find_put_remedy(graph, slot)
    if put is not None:
        return f"in the same edit, {put}"
    remedy = build_reader_remedy(graph, slot, supplier)
    match slot.slot.field:
        case SlotField.RESULT:
            return f"{remedy} in the same edit"
        case SlotField.TEST:
            return f"{remedy}, or remove {slot.owner!r} too, in the same edit"
        case _:
            return f"{remedy}, or remove it too, in the same edit"


def build_reader_remedy(graph: WorkflowGraph, slot: OwnedSlot, supplier: Supplier) -> str:
    """What makes the slot read another ``supplier``."""
    match slot.slot.field:
        case SlotField.RESULT:
            return _build_result_remedy(slot)
        case SlotField.TEST:
            return f"update test {slot.slot.index} of {slot.owner!r} to read another {supplier}"
        case _:
            put = _find_put_remedy(graph, slot)
            return put or f"update {slot.owner!r} to read another {supplier}"


def _build_result_remedy(slot: OwnedSlot) -> str:
    return f"give the function {slot.owner!r} another result with update_function"


def _find_put_remedy(graph: WorkflowGraph, slot: OwnedSlot) -> str | None:
    """None for a slot that an update can set."""
    field = slot.slot.field
    put = "add or move the node that it should"
    if field is SlotField.CARRY:
        return f"{put} pass on to the end of its body"
    if field is SlotField.BRANCH:
        return f"{put} give to the end of that branch"
    if field is SlotField.START and isinstance(get_step(graph, slot.owner), LoopStep):
        return f"{put} start from to directly above it"
    return None
