"""Apply the operations of one edit to an open graph, in order, and note what each did to the
nodes around it, which ``_read_guard`` judges once the last is applied."""

from __future__ import annotations

from collections.abc import Container, Iterable, Mapping
from dataclasses import dataclass, field, replace
from typing import TypeAlias, cast

from tz_ps_workflow._bridges import (
    Bridge,
    Reader,
    TakenFlow,
    build_reader_slot,
    build_renamed_bridges,
    build_renamed_reader,
    find_flow,
    find_flow_above,
    find_reader_below,
    find_taken_flow,
    get_owner_id,
    is_from_above,
    iterate_reads_below,
    iterate_restored_readers,
)
from tz_ps_workflow._edit_operations import (
    AddFinishCheck,
    AddNode,
    After,
    Before,
    Block,
    DuplicateNode,
    EditOperation,
    End,
    FinishCheckId,
    FrameBlock,
    MoveNode,
    NodeSlot,
    Position,
    Readers,
    RemoveNode,
    SlotField,
    Start,
    UpdateNode,
)
from tz_ps_workflow._finish_check_edits import (
    FinishCheckEditor,
    MovedFinishCheck,
    NewFinishCheck,
)
from tz_ps_workflow._graph import LoopStep, Step, WorkflowGraph, iterate_graph_steps, iterate_steps
from tz_ps_workflow._graph_blocks import (
    Items,
    Place,
    build_graph_with_block,
    find_block_loop,
    find_input_above,
    find_step_index_from,
    get_block_function,
    get_place,
    get_position_place,
    get_step,
    read_blocks,
)
from tz_ps_workflow._kept_reads import (
    build_free_read_refusal,
    build_nothing_to_keep_refusal,
    build_unkept_end_refusal,
)
from tz_ps_workflow._node_values import build_step_with_values, normalise_slot
from tz_ps_workflow._open_graph import build_open_steps
from tz_ps_workflow._read_sources import PlainValue, Scope, Source, build_source
from tz_ps_workflow._reader_pins import (
    Flow,
    NodeRead,
    build_flow_sources,
    build_renamed_flow,
    build_step_with_flow,
    can_hold_flow,
    is_read_by_position,
)
from tz_ps_workflow._reference_names import (
    Names,
    build_renamed_graph,
    build_renamed_step,
)
from tz_ps_workflow._references import Output
from tz_ps_workflow._workflow_so_far import WorkflowSoFar
from tz_ps_workflow.errors import (
    DuplicateStepError,
    NodePositionError,
    locate_refusal,
)

Taken: TypeAlias = Source | PlainValue | None
"""What a node took as its input; None where it took nothing."""


@dataclass(frozen=True)
class Pin:
    """An input that the edit wrote out: a read, or the plain value that a node which left its
    place held."""

    step_id: str
    slot: NodeSlot
    to: Source | PlainValue


@dataclass(frozen=True)
class RemovedNode:
    """``flow`` is what the node took as its input, and ``sources`` what that reads in the
    block where the node stood."""

    flow: Flow | None
    sources: tuple[Source, ...]


@dataclass
class EditNotes:
    """Every id is the one the node has after the operations applied so far."""

    named: set[str] = field(default_factory=set)
    added: set[str] = field(default_factory=set)
    arrived: set[str] = field(default_factory=set)
    """Each node that an operation put at its place: one added, copied or moved."""

    left: set[str] = field(default_factory=set)
    """Each node that left a place: one removed or moved."""

    strayed: set[str] = field(default_factory=set)
    """Each copy that stands where what its original reads means another value, or where the
    place gives an input and its original reads none."""

    removed: dict[str, RemovedNode | None] = field(default_factory=dict)
    """None for a node that went with the frame around it."""

    new_ids: dict[str, str] = field(default_factory=dict)
    """The id a node had before the edit, to the one it has now, for each node renamed."""

    pins: dict[NodeRead, Pin] = field(default_factory=dict)
    bridges: dict[Reader, Bridge] = field(default_factory=dict)
    given: list[str | NewFinishCheck] = field(default_factory=list)

    def record_rename(self, old_id: str, new_id: str, originals: Iterable[str]) -> None:
        names = {old_id: new_id}
        original = next((was for was, now in self.new_ids.items() if now == old_id), None)
        if original is None and old_id in originals and old_id not in self.added:
            original = old_id
        if original is not None:
            self.new_ids[original] = new_id
        for ids in (self.named, self.added, self.arrived, self.left, self.strayed):
            if old_id in ids:
                ids.remove(old_id)
                ids.add(new_id)
        self.bridges = build_renamed_bridges(self.bridges, names)
        self.removed = {
            step_id: node
            and RemovedNode(
                build_renamed_flow(node.flow, names), _build_renamed_sources(node.sources, names)
            )
            for step_id, node in self.removed.items()
        }
        renamed = [
            Pin(names.get(pin.step_id, pin.step_id), pin.slot, pin.to.build_renamed(names))
            for pin in self.pins.values()
        ]
        self.pins = {(pin.step_id, pin.slot): pin for pin in renamed}
        self.given = [
            names.get(given, given) if isinstance(given, str) else given for given in self.given
        ]

    def discard_pins(self, reads: Iterable[NodeRead]) -> None:
        for read in reads:
            self.pins.pop(read, None)

    def discard_bridges(self, readers: Iterable[Reader]) -> None:
        for reader in readers:
            self.bridges.pop(reader, None)


class GraphEditor:
    def __init__(self, graph: WorkflowGraph) -> None:
        self.graph = graph
        self.notes = EditNotes()
        self._checks = FinishCheckEditor(graph)
        self._original = graph
        self._original_ids = frozenset(step.step_id for step in iterate_graph_steps(graph))

    def read_so_far(self) -> WorkflowSoFar:
        """Its graph holds what each bridge gives, so a for each carries the type that it will
        have once the edit ends."""
        graph = self.graph
        for step_id, flow in self._list_held_flows().items():
            step = build_step_with_flow(get_step(graph, step_id), flow)
            graph = _build_graph_with_step(graph, step_id, step)
        return WorkflowSoFar(graph, frozenset(self.notes.removed))

    def run(self, operation: EditOperation) -> None:
        """An operation finds each reader with what its place gives, where that is again what it
        read before the edit. Where the operation takes away the node that gives it, the reader
        keeps its bridge, which says what it falls back to."""
        leaving = operation.step_id if isinstance(operation, MoveNode | RemoveNode) else None
        self._clear_restored_bridges(
            {
                reader
                for reader in self.notes.bridges
                if leaving is None or find_flow_above(self.graph, reader) != Output(leaving)
            }
        )
        match operation:
            case AddNode():
                self._add(operation)
            case UpdateNode():
                self._update(operation)
            case MoveNode():
                self._update_place(operation)
            case DuplicateNode():
                self._add_copy(operation)
            case RemoveNode():
                self._remove(operation.step_id)
            case _:
                new = NewFinishCheck()
                self.graph = self._checks.build_graph(self.graph, operation, new)
                if isinstance(operation, AddFinishCheck):
                    self.notes.given.append(new)
        self._clear_restored_bridges(
            {reader for reader, bridge in self.notes.bridges.items() if bridge.flow is None}
        )

    def list_given_ids(self) -> list[str | FinishCheckId]:
        """The id of each node and each test that an operation put in and a later one left."""
        step_ids = {step.step_id for step in iterate_graph_steps(self.graph)}
        ids = (
            self._checks.find_id(given, step_ids)
            if isinstance(given, NewFinishCheck)
            else (given if given in step_ids else None)
            for given in self.notes.given
        )
        return [given for given in ids if given is not None]

    def list_moved_checks(self) -> list[MovedFinishCheck]:
        return self._checks.list_moved({step.step_id for step in iterate_graph_steps(self.graph)})

    def list_unchanged_checks(self) -> list[FinishCheckId]:
        step_ids = {step.step_id for step in iterate_graph_steps(self.graph)}
        return self._checks.list_unchanged(step_ids)

    def set_bridged_inputs(self) -> None:
        """Called once the last operation is applied. Writes out what each bridge gives, and
        leaves the bridges of the readers that cannot hold it, which the guard refuses."""
        self._clear_restored_bridges(set(self.notes.bridges))
        self._clear_needless_bridges()
        for step_id, flow in self._list_held_flows().items():
            self._set_pin(get_step(self.graph, step_id), flow)
        # An update can give a call a function that takes no input.
        self.notes.discard_bridges(
            [
                reader
                for reader in self.notes.bridges
                if not isinstance(reader, FrameBlock)
                and not is_read_by_position(self.graph, get_step(self.graph, reader))
            ]
        )

    def _list_held_flows(self) -> dict[str, Flow]:
        """What each bridge gives to a node that has a field to hold it in."""
        flows: dict[str, Flow] = {}
        for reader, bridge in self.notes.bridges.items():
            if isinstance(reader, FrameBlock) or bridge.flow is None:
                continue
            step = get_step(self.graph, reader)
            if is_read_by_position(self.graph, step) and can_hold_flow(step, bridge.flow):
                flows[reader] = bridge.flow
        return flows

    def _add(self, operation: AddNode) -> None:
        steps = build_open_steps(operation.node._list_steps(), operation.node._ids_by_position)
        if len(steps) != 1:
            raise NodePositionError(f"an AddNode adds one node, and its node holds {len(steps)}")
        self._add_new(steps[0], operation.position, operation.readers)

    def _add_new(self, step: Step, position: Position, readers: Readers) -> None:
        self._validate_free_ids(step)
        place = get_position_place(self.graph, position)
        self._add_at(step, place, readers)
        held = {held.step_id for held in iterate_steps((step,))}
        self.notes.added |= held
        self.notes.named |= held
        self.notes.arrived.add(step.step_id)
        self.notes.given.append(step.step_id)
        for loop in iterate_steps((step,)):
            if isinstance(loop, LoopStep):
                self.notes.given.extend(self._checks.record_loop(loop))

    def _validate_free_ids(self, step: Step) -> None:
        taken = {held.step_id for held in iterate_graph_steps(self.graph)}
        for new in iterate_steps((step,)):
            self._validate_free_id(new.step_id, taken)

    def _validate_free_id(self, step_id: str, taken: set[str]) -> None:
        with locate_refusal(step_id):
            if step_id in taken:
                raise DuplicateStepError(
                    f"the workflow {self.graph.name!r} already has a step {step_id!r} in it or "
                    "in one of its functions"
                )
            if step_id in self.notes.removed:
                raise DuplicateStepError(
                    f"this edit removes a node {step_id!r}, and each node that read it would "
                    "read the new node of that id instead; give the new node another id, or "
                    "update the old one"
                )

    def _add_at(self, step: Step, place: Place, readers: Readers) -> None:
        if readers is Readers.KEEP:
            self._set_pins_below(step, place)
        else:
            self._set_bridges_to(step.step_id, place)
        self._set_at(step, place)

    def _set_at(self, step: Step, place: Place) -> None:
        items = read_blocks(self.graph)[place.block]
        self._set_items(place, (*items[: place.index], step, *items[place.index :]))

    def _set_bridges_to(self, step_id: str, place: Place) -> None:
        """Each read below the place that has a bridge now reads the node. It keeps a bridge, to
        that node, which says that the place did not give what it read before."""
        below = find_reader_below(self.graph, place)
        if below is None:
            return
        for reader in self._list_reads_from_above(below):
            if reader in self.notes.bridges:
                self.notes.bridges[reader] = Bridge(Output(step_id), below)

    def _list_reads_from_above(self, below: Reader) -> list[Reader]:
        """Each read that takes what stands above ``below``, or that needs an input. What a node
        left to a reader inside an If did not come from above the If, so it stays."""
        bridges = self.notes.bridges
        return [
            reader
            for reader in iterate_reads_below(self.graph, below)
            if find_flow(self.graph, bridges, reader) is None
            or is_from_above(self.graph, bridges.get(reader), below)
        ]

    def _set_pins_below(self, new: Step, place: Place) -> None:
        """Pins the node that stands below the place to what it reads now."""
        below = find_reader_below(self.graph, place)
        if below is None:
            return
        scope = self._build_scope(place.block)
        flows = {
            reader: find_flow(self.graph, self.notes.bridges, reader)
            for reader in self._list_reads_from_above(below)
        }
        arriving = Output(new.step_id)
        # A reader with no field to pin keeps its read where the arriving node is that read.
        kept = [
            reader
            for reader, flow in flows.items()
            if flow == arriving and not self._can_pin(reader, arriving)
        ]
        flows = {reader: flow for reader, flow in flows.items() if reader not in kept}
        if isinstance(below, FrameBlock):
            if below in kept:
                return
            held = _build_taken(flows[below], scope)
            raise build_unkept_end_refusal(self.graph, below, held, new.step_id)
        if None in flows.values():
            raise build_nothing_to_keep_refusal(
                get_step(self.graph, below),
                new.step_id,
                is_first=find_input_above(self.graph, place) is None,
            )
        for reader, flow in flows.items():
            if flow is None or isinstance(reader, FrameBlock) or not self._can_pin(reader, flow):
                raise build_free_read_refusal(
                    self.graph, reader, _build_taken(flow, scope), new.step_id
                )
            self._set_pin(get_step(self.graph, reader), flow)

    def _can_pin(self, reader: Reader, flow: Flow) -> bool:
        if isinstance(reader, FrameBlock):
            return False
        return can_hold_flow(get_step(self.graph, reader), flow)

    def _set_pin(self, step: Step, flow: Flow) -> None:
        """Writes the flow into the input of the node, where it is no longer by position."""
        slot = build_reader_slot(self.graph, step.step_id).slot
        scope = self._build_reader_scope(step.step_id)
        to = cast("Source | PlainValue", _build_taken(flow, scope))
        self.notes.pins[step.step_id, slot] = Pin(step.step_id, slot, to)
        self.notes.discard_bridges([step.step_id])
        self._set_step(step.step_id, build_step_with_flow(step, flow))

    def _build_scope(self, block: Block) -> Scope:
        function = get_block_function(self.graph, block)
        name = None if function is None else function.name
        return Scope(name, find_block_loop(self.graph, block))

    def _build_reader_scope(self, reader: Reader) -> Scope:
        if isinstance(reader, FrameBlock):
            return self._build_scope(reader)
        return self._build_scope(get_place(self.graph, reader).block)

    def _update(self, operation: UpdateNode) -> None:
        step = build_step_with_values(
            self.graph, get_step(self.graph, operation.step_id), operation.set, operation.clear
        )
        self._set_step(operation.step_id, step)
        slots = [
            normalise_slot(self.graph, step, slot) for slot in (*operation.set, *operation.clear)
        ]
        self.notes.discard_pins((operation.step_id, slot) for slot in slots)
        if any(slot.field in (SlotField.INPUT, SlotField.START) for slot in slots):
            self.notes.discard_bridges([operation.step_id])
        if slots:
            self.notes.named.add(operation.step_id)
        if operation.new_id is not None and operation.new_id != operation.step_id:
            self._rename(operation.step_id, operation.new_id)

    def _rename(self, old_id: str, new_id: str) -> None:
        self._validate_free_id(new_id, {step.step_id for step in iterate_graph_steps(self.graph)})
        self.graph = build_renamed_graph(self.graph, {old_id: new_id})
        self.notes.record_rename(old_id, new_id, self._original_ids)
        self._checks.record_rename(old_id, new_id)

    def _update_place(self, operation: MoveNode) -> None:
        step = get_step(self.graph, operation.step_id)
        moved = {held.step_id for held in iterate_steps((step,))}
        if _find_anchor(operation.position) in moved:
            raise NodePositionError(
                f"the node {operation.step_id!r} cannot move beside itself or into itself; name "
                "a node or a block outside it"
            )
        place = get_place(self.graph, operation.step_id)
        self.notes.named |= moved
        before = self.graph
        taken = self._find_flow_to_hand_on(step, place)
        own_reads = [
            reader
            for reader in self._list_reads_from_above(step.step_id)
            if not self._is_strayed(reader)
        ]
        handed = self._read_bridge_sources(moved)
        self._set_items(place, self._list_items_without(place))
        target = get_position_place(self.graph, operation.position)
        if target == place:
            self.graph = before
            if operation.readers is Readers.FOLLOW:
                self._set_bridges_to(step.step_id, replace(place, index=place.index + 1))
            self._clear_strayed_flows(handed)
            self.notes.discard_bridges(own_reads)
        elif _has_same_neighbours(read_blocks(self.graph)[place.block], place, target):
            # Only tests lie between the two places, so the node keeps its place in the chain
            # and every bridge stays as it is.
            self._set_at(step, target)
        else:
            self.notes.left.add(step.step_id)
            self._set_bridges_below(step.step_id, taken, place)
            self._add_at(step, target, operation.readers)
            self.notes.arrived.add(step.step_id)
            self._clear_strayed_flows(handed)
            self.notes.discard_bridges(own_reads)

    def _is_strayed(self, reader: Reader) -> bool:
        bridge = self.notes.bridges.get(reader)
        return (
            bridge is not None
            and bridge.flow is None
            and get_owner_id(reader) in self.notes.strayed
        )

    def _add_copy(self, operation: DuplicateNode) -> None:
        original = get_step(self.graph, operation.step_id)
        so_far = self.read_so_far()
        names: dict[str, str] = {}
        for held in iterate_steps((original,)):
            names[held.step_id] = so_far.build_free_id(held.step_id, names.values())
        flows = {
            reader: find_flow(self.graph, self.notes.bridges, reader)
            for reader in iterate_reads_below(self.graph, original.step_id)
        }
        bridges = {
            reader: bridge
            if get_owner_id(bridge.below) in names
            else replace(bridge, below=original.step_id)
            for reader, bridge in self.notes.bridges.items()
            if get_owner_id(reader) in names
        }
        handed = self._read_bridge_sources(names)
        scope = self._build_reader_scope(operation.step_id)
        self.notes.named.add(operation.step_id)
        self._add_new(
            build_renamed_step(original, names),
            operation.position or After(operation.step_id),
            operation.readers,
        )
        self.notes.arrived |= {names[held] for held in self.notes.arrived & names.keys()}
        self.notes.bridges |= build_renamed_bridges(bridges, names)
        strayed = self._clear_strayed_flows(
            {
                build_renamed_reader(reader, names): _build_renamed_sources(sources, names)
                for reader, sources in handed.items()
            }
        )
        self.notes.strayed |= {get_owner_id(reader) for reader in strayed}
        for reader, flow in flows.items():
            self._set_copied_flow(build_renamed_reader(reader, names), flow, scope)

    def _set_copied_flow(self, reader: Reader, flow: Flow | None, scope: Scope) -> None:
        """The copy names what the original reads by position in its scope, and needs an input
        where that means another value, or where the original reads nothing and the place gives
        an input. A loop until and an empty branch have no field to name it in, so each takes
        what stands above the copy."""
        bridges = self.notes.bridges
        step = None if isinstance(reader, FrameBlock) else get_step(self.graph, reader)
        if step is None or isinstance(step, LoopStep):
            self.notes.discard_bridges([reader])
            return
        is_filled = flow is None and find_flow_above(self.graph, reader) is not None
        if not self._is_same_read(reader, flow, build_flow_sources(flow, scope)) or (
            is_filled and reader not in bridges
        ):
            bridges[reader] = Bridge(None, reader)
            self.notes.strayed.add(step.step_id)
        elif flow is not None and can_hold_flow(step, flow):
            self.notes.discard_bridges([reader])
            self._set_step(step.step_id, build_step_with_flow(step, flow))

    def _read_bridge_sources(self, step_ids: Container[str]) -> dict[Reader, tuple[Source, ...]]:
        """What each bridge of these nodes reads where its reader stands."""
        return {
            reader: build_flow_sources(bridge.flow, self._build_reader_scope(reader))
            for reader, bridge in self.notes.bridges.items()
            if get_owner_id(reader) in step_ids
        }

    def _clear_strayed_flows(self, handed: Mapping[Reader, tuple[Source, ...]]) -> list[Reader]:
        """Empties each bridge whose flow no longer reads what it read, as a loop's input does
        in another loop, and answers their readers."""
        bridges = self.notes.bridges
        strayed = [
            reader
            for reader, sources in handed.items()
            if not self._is_same_read(reader, bridges[reader].flow, sources)
        ]
        for reader in strayed:
            bridges[reader] = replace(bridges[reader], flow=None, is_undecided=True)
        return strayed

    def _remove(self, step_id: str) -> None:
        step = get_step(self.graph, step_id)
        place = get_place(self.graph, step_id)
        taken = self._find_flow_to_hand_on(step, place)
        scope = self._build_scope(place.block)
        left = RemovedNode(taken.flow, build_flow_sources(taken.flow, scope))
        self._set_items(place, self._list_items_without(place))
        held = {held.step_id for held in iterate_steps((step,))}
        self.notes.discard_pins([read for read in self.notes.pins if read[0] in held])
        self.notes.discard_bridges(
            [reader for reader in self.notes.bridges if get_owner_id(reader) in held]
        )
        self.notes.removed |= dict.fromkeys(held) | {step_id: left}
        self.notes.left.add(step_id)
        self._set_bridges_below(step_id, taken, place)
        self._update_bridges_to(step_id, left)

    def _find_flow_to_hand_on(self, step: Step, place: Place) -> TakenFlow:
        """Called while the node stands at the place. What it reads by name from a node that
        the edit removed is what that node read, where it means the same here. A node that an
        update made to read itself, also through another, took nothing."""
        taken = find_taken_flow(self.graph, self.notes.bridges, step)
        scope = self._build_scope(place.block)
        seen = {step.step_id}
        while isinstance(taken.flow, Output) and not taken.flow.attributes:
            if taken.flow.step_id in seen:
                return TakenFlow(None)
            seen.add(taken.flow.step_id)
            removed = self.notes.removed.get(taken.flow.step_id)
            if removed is None or build_flow_sources(removed.flow, scope) != removed.sources:
                break
            taken = replace(taken, flow=removed.flow)
        return taken

    def _set_bridges_below(self, step_id: str, taken: TakenFlow, place: Place) -> None:
        """What read the node that left the place by position takes what that node took, and
        needs no bridge where the place alone gave the node that. Where the edit itself put the
        node there, what its reader read before it came may be lost: a bridge to the node says
        that it is, and an input of the node's own can hide it. The node then hands on
        nothing."""
        below = find_reader_below(self.graph, place)
        if below is None:
            return
        is_given = taken.flow is not None and taken.is_by_position
        has_arrived = step_id in self.notes.arrived
        if has_arrived:
            taken = TakenFlow(None, is_undecided=True)
        entry = below if taken.below is None else taken.below
        bridges = self.notes.bridges
        for reader in self._list_reads_from_above(below):
            is_bridged = reader in bridges
            if is_bridged and bridges[reader].flow != Output(step_id):
                continue
            if is_given and not (is_bridged and has_arrived):
                self.notes.discard_bridges([reader])
            else:
                bridges[reader] = Bridge(taken.flow, entry, taken.is_undecided)

    def _update_bridges_to(self, step_id: str, left: RemovedNode) -> None:
        """A bridge to the node that the edit now removes gives what that node took."""
        for reader, bridge in self.notes.bridges.items():
            is_to_the_node = bridge.flow == Output(step_id)
            if is_to_the_node and self._is_same_read(reader, left.flow, left.sources):
                self.notes.bridges[reader] = replace(bridge, flow=left.flow)

    def _is_same_read(self, reader: Reader, flow: Flow | None, sources: tuple[Source, ...]) -> bool:
        """Whether the flow reads ``sources`` where the reader stands, since a loop's input and
        a function's parameter name neither the loop nor the function."""
        return build_flow_sources(flow, self._build_reader_scope(reader)) == sources

    def _clear_needless_bridges(self) -> None:
        """Forgets a bridge where the place of its reader gives the same."""
        self.notes.discard_bridges(
            [
                reader
                for reader, bridge in self.notes.bridges.items()
                if bridge.flow is not None and bridge.flow == find_flow_above(self.graph, reader)
            ]
        )

    def _clear_restored_bridges(self, readers: set[Reader]) -> None:
        """Forgets the bridge of each of these readers whose place gives again what the reader
        read before the edit. A node that the edit moved has given up that read."""
        if not readers:
            return
        before = build_renamed_graph(self._original, self.notes.new_ids)
        standing = {step.step_id for step in iterate_graph_steps(self.graph)}
        moved = {
            reader
            for step_id in self.notes.arrived & standing
            for reader in iterate_reads_below(self.graph, step_id)
        }
        self.notes.discard_bridges(
            list(iterate_restored_readers(before, self.graph, readers - moved))
        )

    def _set_step(self, step_id: str, step: Step) -> None:
        self.graph = _build_graph_with_step(self.graph, step_id, step)

    def _list_items_without(self, place: Place) -> Items:
        items = read_blocks(self.graph)[place.block]
        return (*items[: place.index], *items[place.index + 1 :])

    def _set_items(self, place: Place, items: Items) -> None:
        self.graph = build_graph_with_block(self.graph, place.block, items)


def _build_graph_with_step(graph: WorkflowGraph, step_id: str, step: Step) -> WorkflowGraph:
    place = get_place(graph, step_id)
    items = read_blocks(graph)[place.block]
    return build_graph_with_block(
        graph, place.block, (*items[: place.index], step, *items[place.index + 1 :])
    )


def _has_same_neighbours(items: Items, place: Place, target: Place) -> bool:
    """Whether a node put at either place of these items has the same steps beside it, as where
    only a finished-when test stands between the two."""
    is_in_block = target.block == place.block
    return is_in_block and find_step_index_from(items, place.index) == find_step_index_from(
        items, target.index
    )


def _find_anchor(position: Position) -> str | None:
    match position:
        case After() | Before():
            return position.step_id
        case Start() | End():
            block = position.block
            return block.frame_id if isinstance(block, FrameBlock) else None


def _build_taken(flow: Flow | None, scope: Scope) -> Taken:
    if isinstance(flow, PlainValue):
        return replace(flow, function_name=scope.function_name)
    return None if flow is None else build_source(flow, scope)


def _build_renamed_sources(sources: tuple[Source, ...], names: Names) -> tuple[Source, ...]:
    return tuple(source.build_renamed(names) for source in sources)
