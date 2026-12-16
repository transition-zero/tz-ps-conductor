"""What a node that leaves its place leaves to the reads by position that stood below it.

The graph of an edit holds such a read by position as any other, and a ``Bridge`` beside it
says what it takes in place of what stands above it. So a bridge follows its reader through
the operations after it, and is written into the workflow once, when the last is applied."""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from typing import TypeAlias, cast

from tz_ps_workflow._edit_operations import FrameBlock, NodeSlot, SlotField
from tz_ps_workflow._graph import ConditionStep, Step, WorkflowGraph, iterate_steps
from tz_ps_workflow._graph_blocks import (
    BODY,
    OTHERWISE,
    THEN,
    Place,
    find_input_above,
    find_step_index_from,
    get_place,
    get_step,
    read_blocks,
)
from tz_ps_workflow._read_sources import OwnedSlot
from tz_ps_workflow._reader_pins import (
    Flow,
    find_held_input,
    get_input_slot,
    has_input,
    is_read_by_position,
)
from tz_ps_workflow._reference_names import Names, build_renamed_value

Reader: TypeAlias = str | FrameBlock
"""What can read by position: a node, by its id, or the end of a block of a frame, which is
what a branch gives or a loop's body passes on."""


@dataclass(frozen=True)
class Bridge:
    flow: Flow | None
    """None where the node that left took nothing, so its reader needs an input."""

    below: Reader
    """What stood directly below the node that left: the reader, or an If around it."""


Bridges: TypeAlias = Mapping[Reader, Bridge]


@dataclass(frozen=True)
class TakenFlow:
    """``below`` is that of the bridge that gave the node its flow from outside its own place;
    None where the place, or the node itself, gave it."""

    flow: Flow | None
    below: Reader | None = None


def find_reader_below(graph: WorkflowGraph, place: Place) -> Reader | None:
    """None at the end of the workflow or of a function, whose result reads by name."""
    items = read_blocks(graph)[place.block]
    index = find_step_index_from(items, place.index)
    if index is not None:
        return cast(Step, items[index]).step_id
    return place.block if isinstance(place.block, FrameBlock) else None


def iterate_reads_below(graph: WorkflowGraph, below: Reader) -> Iterator[Reader]:
    """Each read that takes what stands above ``below`` when it has no bridge: that of the node
    itself, or, for an If, of the first node of each branch and of each empty branch."""
    if isinstance(below, FrameBlock):
        yield below
        return
    step = get_step(graph, below)
    if isinstance(step, ConditionStep):
        for branch, steps in ((THEN, step.then), (OTHERWISE, step.otherwise)):
            first = steps[0].step_id if steps else FrameBlock(step.step_id, branch)
            yield from iterate_reads_below(graph, first)
    elif is_read_by_position(graph, step):
        yield below


def find_flow_above(graph: WorkflowGraph, reader: Reader) -> Flow | None:
    """What the place of the reader gives it."""
    if isinstance(reader, FrameBlock):
        return find_input_above(graph, Place(reader, len(read_blocks(graph)[reader])))
    return find_input_above(graph, get_place(graph, reader))


def find_flow(graph: WorkflowGraph, bridges: Bridges, reader: Reader) -> Flow | None:
    bridge = bridges.get(reader)
    return find_flow_above(graph, reader) if bridge is None else bridge.flow


def find_taken_flow(graph: WorkflowGraph, bridges: Bridges, step: Step) -> TakenFlow:
    """What the node takes as its input: the one it names, or what it reads by position."""
    if isinstance(step, ConditionStep):
        return _find_condition_flow(graph, bridges, step)
    if not has_input(graph, step):
        return TakenFlow(None)
    if not is_read_by_position(graph, step):
        return TakenFlow(find_held_input(graph, step))
    bridge = bridges.get(step.step_id)
    if bridge is None:
        return TakenFlow(find_flow_above(graph, step.step_id))
    return TakenFlow(bridge.flow, None if bridge.below == step.step_id else bridge.below)


def _find_condition_flow(
    graph: WorkflowGraph, bridges: Bridges, condition: ConditionStep
) -> TakenFlow:
    """An If takes what its branches read from above it. It takes nothing where they read
    nothing there, and hands on nothing where they read two things."""
    held = {step.step_id for step in iterate_steps((condition,))}
    taken: list[TakenFlow] = []
    for reader in iterate_reads_below(graph, condition.step_id):
        bridge = bridges.get(reader)
        below = condition.step_id if bridge is None else bridge.below
        flow = find_flow(graph, bridges, reader)
        # A node that left from inside a branch does not say what flows into the If.
        is_from_above = below == condition.step_id or get_owner_id(below) not in held
        if is_from_above and flow is not None:
            taken.append(TakenFlow(flow, None if below == condition.step_id else below))
    if not taken or any(other.flow != taken[0].flow for other in taken):
        return TakenFlow(None)
    return taken[0]


def get_owner_id(reader: Reader) -> str:
    return reader.frame_id if isinstance(reader, FrameBlock) else reader


def build_reader_slot(graph: WorkflowGraph, reader: Reader) -> OwnedSlot:
    if isinstance(reader, FrameBlock):
        is_body = reader.branch == BODY
        end = NodeSlot(SlotField.CARRY) if is_body else NodeSlot(SlotField.BRANCH, reader.branch)
        return OwnedSlot(reader.frame_id, end)
    return OwnedSlot(reader, get_input_slot(get_step(graph, reader)))


def build_renamed_bridges(bridges: Bridges, names: Names) -> dict[Reader, Bridge]:
    return {
        build_renamed_reader(reader, names): Bridge(
            build_renamed_value(bridge.flow, names), build_renamed_reader(bridge.below, names)
        )
        for reader, bridge in bridges.items()
    }


def build_renamed_reader(reader: Reader, names: Names) -> Reader:
    if isinstance(reader, FrameBlock):
        return FrameBlock(names.get(reader.frame_id, reader.frame_id), reader.branch)
    return names.get(reader, reader)
