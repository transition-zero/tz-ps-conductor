"""What a node that leaves its place, or a parameter that is no longer first, leaves to the
reads by position that stood below it.

The graph of an edit holds such a read by position as any other, and a ``Bridge`` beside it
says what it takes in place of what stands above it. So a bridge follows its reader through
the operations after it, and is written into the workflow once, when the last is applied. It
stays until then also where the place of its reader gives the same, because a later operation
can change what the place gives."""

from __future__ import annotations

from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass, field, replace
from typing import TypeAlias, cast

from tz_ps_workflow._edit_operations import FrameBlock, NodeSlot, SlotField
from tz_ps_workflow._graph import (
    ConditionStep,
    Step,
    WorkflowGraph,
    iterate_steps,
)
from tz_ps_workflow._graph_blocks import (
    BODY,
    OTHERWISE,
    THEN,
    Place,
    build_graph_with_step,
    find_input_above,
    find_step_index_from,
    get_block_function,
    get_place,
    get_step,
    read_blocks,
)
from tz_ps_workflow._open_graph import build_bound_graph
from tz_ps_workflow._read_sources import OwnedSlot, build_sources
from tz_ps_workflow._reader_pins import (
    Flow,
    build_renamed_flow,
    build_step_with_flow,
    can_hold_flow,
    find_held_input,
    get_input_slot,
    has_input,
    is_read_by_position,
)
from tz_ps_workflow._reference_names import Names
from tz_ps_workflow._slots_now import ReadsBefore

Reader: TypeAlias = str | FrameBlock
"""What can read by position: a node, by its id, or the end of a block of a frame, which is
what a branch gives or a loop's body passes on."""


@dataclass(frozen=True)
class Bridge:
    flow: Flow | None
    """None where the node that left took nothing, or where a parameter is gone, so the reader
    needs an input."""

    below: Reader
    """What stood directly below what left: the reader, or an If around it. It says where the
    flow entered the chain, so it stays as it is when that reader, or an If around it, leaves
    too and hands the flow on."""

    is_undecided: bool = False
    """With no flow: the edit cannot tell what the reader took, so an If around it hands on
    nothing, rather than what its other branch took."""


Bridges: TypeAlias = Mapping[Reader, Bridge]


@dataclass(frozen=True)
class TakenFlow:
    """``below`` is that of the bridge that gave the node its flow from outside its own place;
    None where the place, or the node itself, gave it."""

    flow: Flow | None
    below: Reader | None = None
    is_undecided: bool = False
    is_by_position: bool = field(default=False, compare=False)
    """Whether the place alone gave it, with no bridge."""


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
        return TakenFlow(find_flow_above(graph, step.step_id), is_by_position=True)
    below = None if bridge.below == step.step_id else bridge.below
    return TakenFlow(bridge.flow, below, bridge.is_undecided)


def _find_condition_flow(
    graph: WorkflowGraph, bridges: Bridges, condition: ConditionStep
) -> TakenFlow:
    """An If takes what its branches read from above it. It takes nothing where they read
    nothing there, and hands on nothing where they read two things, or one thing that entered
    the chain at two places, because an If around both could take one of them alone."""
    taken: list[TakenFlow] = []
    for reader in iterate_reads_below(graph, condition.step_id):
        bridge = bridges.get(reader)
        flow = find_flow(graph, bridges, reader)
        if bridge is not None and bridge.is_undecided:
            return TakenFlow(None, is_undecided=True)
        if flow is None or not is_from_above(graph, bridge, condition.step_id):
            continue
        below = None if bridge is None else bridge.below
        below = None if below == condition.step_id else below
        taken.append(TakenFlow(flow, below, is_by_position=bridge is None))
    if any(other != taken[0] for other in taken):
        return TakenFlow(None, is_undecided=True)
    if not taken:
        return TakenFlow(None)
    return replace(taken[0], is_by_position=all(other.is_by_position for other in taken))


def is_from_above(graph: WorkflowGraph, bridge: Bridge | None, below: Reader) -> bool:
    """Whether a read of ``iterate_reads_below`` takes what came to ``below`` from above it.
    False where a node that left from inside an If handed the flow over there."""
    if bridge is None or isinstance(below, FrameBlock) or bridge.below == below:
        return True
    held = {step.step_id for step in iterate_steps((get_step(graph, below),))}
    return get_owner_id(bridge.below) not in held


def iterate_restored_readers(
    before: ReadsBefore, graph: WorkflowGraph, readers: Iterable[Reader]
) -> Iterator[Reader]:
    """Each of the readers whose place gives what the reader read before the edit, as after a
    node that came above it and left again. ``graph`` is open."""
    now = build_sources(build_bound_graph(graph))
    for reader in readers:
        slot = build_reader_slot(graph, reader)
        read = before.was.get(slot, ())
        # A node that held a plain value read nothing either.
        if read == now.get(slot, ()) and (read or slot.owner in before.by_position):
            yield reader


def get_owner_id(reader: Reader) -> str:
    return reader.frame_id if isinstance(reader, FrameBlock) else reader


def build_reader_slot(graph: WorkflowGraph, reader: Reader) -> OwnedSlot:
    if isinstance(reader, FrameBlock):
        is_body = reader.branch == BODY
        end = NodeSlot(SlotField.CARRY) if is_body else NodeSlot(SlotField.BRANCH, reader.branch)
        return OwnedSlot(reader.frame_id, end)
    return OwnedSlot(reader, get_input_slot(get_step(graph, reader)))


def list_held_flows(graph: WorkflowGraph, bridges: Bridges) -> dict[str, Flow]:
    """What each bridge gives to a node that has a field to hold it in."""
    flows: dict[str, Flow] = {}
    for reader, bridge in bridges.items():
        if isinstance(reader, FrameBlock) or bridge.flow is None:
            continue
        step = get_step(graph, reader)
        if is_read_by_position(graph, step) and can_hold_flow(step, bridge.flow):
            flows[reader] = bridge.flow
    return flows


def build_bridged_graph(graph: WorkflowGraph, bridges: Bridges) -> WorkflowGraph:
    """The graph with what each bridge gives written into its reader."""
    for step_id, flow in list_held_flows(graph, bridges).items():
        step = build_step_with_flow(get_step(graph, step_id), flow)
        graph = build_graph_with_step(graph, step_id, step)
    return graph


def build_renamed_bridges(
    bridges: Bridges, names: Names, graph: WorkflowGraph
) -> dict[Reader, Bridge]:
    """``graph`` holds the readers under the names before."""
    return {
        build_renamed_reader(reader, names): replace(
            bridge,
            flow=build_renamed_flow(
                bridge.flow, names.build_function_scope(_find_function_name(graph, reader))
            ),
            below=build_renamed_reader(bridge.below, names),
        )
        for reader, bridge in bridges.items()
    }


def build_renamed_reader(reader: Reader, names: Names) -> Reader:
    if isinstance(reader, FrameBlock):
        return replace(reader, frame_id=names.steps.get(reader.frame_id, reader.frame_id))
    return names.steps.get(reader, reader)


def _find_function_name(graph: WorkflowGraph, reader: Reader) -> str | None:
    function = get_block_function(graph, get_place(graph, get_owner_id(reader)).block)
    return None if function is None else function.name
