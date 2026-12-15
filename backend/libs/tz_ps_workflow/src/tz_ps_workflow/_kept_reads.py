"""Refuse ``readers=keep`` where what would change has no field to write the old read in."""

from __future__ import annotations

from tz_ps_workflow._edit_operations import FrameBlock, SlotField
from tz_ps_workflow._graph import Step, WorkflowGraph
from tz_ps_workflow._graph_blocks import BODY, find_step_before, get_step, read_blocks
from tz_ps_workflow._read_sources import Source
from tz_ps_workflow._reader_pins import FreeRead
from tz_ps_workflow._source_text import build_kind_text, build_source_text
from tz_ps_workflow.errors import ReadNotKeptError


def build_free_read_refusal(
    graph: WorkflowGraph, read: FreeRead, source: Source, new_id: str
) -> ReadNotKeptError:
    frame = get_step(graph, read.step_id)
    held, new = build_source_text(source), repr(new_id)
    if read.slot.field is SlotField.START:
        return _build_refusal(
            frame,
            f"starts from what flows into it, and has no input to keep it reading {held}",
            f"let it start from {new}, or put the new node below the loop",
        )
    return _build_refusal(
        frame,
        f"gives what flows into it when it takes its empty branch {read.slot.key!r}, and has "
        f"no input to keep it giving {held}",
        f"let it give {new}, or put the new node below the {build_kind_text(frame)}",
    )


def build_unkept_end_refusal(
    graph: WorkflowGraph, block: FrameBlock, above: Source | None, new_id: str
) -> ReadNotKeptError:
    frame = get_step(graph, block.frame_id)
    items = read_blocks(graph)[block]
    last = find_step_before(items, len(items))
    held = "nothing" if above is None else build_source_text(above)
    if block.branch == BODY:
        return _build_refusal(
            frame,
            "passes on what the last node of its body gives, and has no input to keep it "
            f"passing on {held}",
            f"let it pass on {new_id!r}, or put the new node above the last node of the body",
        )
    what = "what flows into it" if last is None else "what the last node of the branch gives"
    return _build_refusal(
        frame,
        f"gives {what} when it takes its branch {block.branch!r}, and has no input to keep it "
        f"giving {held}",
        f"let it give {new_id!r}, or put the new node elsewhere",
    )


def build_nothing_to_keep_refusal(below: Step, new_id: str) -> ReadNotKeptError:
    return _build_refusal(
        below,
        "has no node above it, so it reads nothing that it could keep",
        f"let it read {new_id!r}, or put the new node below it",
    )


def _build_refusal(node: Step, reason: str, remedy: str) -> ReadNotKeptError:
    refusal = ReadNotKeptError(
        f'the {build_kind_text(node)} {node.step_id!r} {reason}; send readers "follow" to {remedy}'
    )
    refusal.step_id = node.step_id
    return refusal
