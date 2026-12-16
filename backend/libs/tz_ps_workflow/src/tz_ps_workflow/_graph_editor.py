"""Apply the operations of one edit to an open graph, in order, and note what each did to the
nodes around it, which ``_read_guard`` judges once the last is applied."""

from __future__ import annotations

from collections.abc import Iterable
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
    iterate_reads_below,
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
    build_step_with_flow,
    can_hold_flow,
    is_read_by_position,
)
from tz_ps_workflow._reference_names import (
    Names,
    build_renamed_graph,
    build_renamed_step,
    build_renamed_value,
)
from tz_ps_workflow._references import Output, Reference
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
    """``flow`` is what the node took as its input, and ``source`` what that is in the block
    where the node stood."""

    flow: Flow | None
    source: Taken


@dataclass
class EditNotes:
    """Every id is the one the node has after the operations applied so far."""

    named: set[str] = field(default_factory=set)
    added: set[str] = field(default_factory=set)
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
        for ids in (self.named, self.added):
            if old_id in ids:
                ids.remove(old_id)
                ids.add(new_id)
        self.bridges = build_renamed_bridges(self.bridges, names)
        self.removed = {
            step_id: node
            and RemovedNode(
                build_renamed_value(node.flow, names), _build_renamed_taken(node.source, names)
            )
            for step_id, node in self.removed.items()
        }
        renamed = [
            Pin(names.get(pin.step_id, pin.step_id), pin.slot, _build_renamed_taken(pin.to, names))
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
        self._clear_needless_bridges()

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

    def set_bridged_inputs(self) -> None:
        """Called once the last operation is applied. Writes out what each bridge gives, and
        leaves the bridges of the readers that cannot hold it, which the guard refuses."""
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
            self._clear_bridges_below(place)
        items = read_blocks(self.graph)[place.block]
        self._set_items(place, (*items[: place.index], step, *items[place.index :]))

    def _clear_bridges_below(self, place: Place) -> None:
        below = find_reader_below(self.graph, place)
        if below is not None:
            self.notes.discard_bridges(list(iterate_reads_below(self.graph, below)))

    def _set_pins_below(self, new: Step, place: Place) -> None:
        """Pins the node that stands below the place to what it reads now."""
        below = find_reader_below(self.graph, place)
        if below is None:
            return
        scope = self._build_scope(place.block)
        flows = {
            reader: find_flow(self.graph, self.notes.bridges, reader)
            for reader in iterate_reads_below(self.graph, below)
        }
        if isinstance(below, FrameBlock):
            held = _build_taken(flows[below], scope)
            raise build_unkept_end_refusal(self.graph, below, held, new.step_id)
        if None in flows.values():
            raise build_nothing_to_keep_refusal(
                get_step(self.graph, below),
                new.step_id,
                is_first=find_input_above(self.graph, place) is None,
            )
        for reader, flow in flows.items():
            step = None if isinstance(reader, FrameBlock) else get_step(self.graph, reader)
            if flow is None or step is None or not can_hold_flow(step, flow):
                raise build_free_read_refusal(
                    self.graph, reader, _build_taken(flow, scope), new.step_id
                )
            self._set_pin(step, flow)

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
        before, taken = self.graph, self._find_taken_flow(step, place)
        own_reads = list(iterate_reads_below(self.graph, step.step_id))
        self._set_items(place, self._list_items_without(place))
        target = get_position_place(self.graph, operation.position)
        if target == place:
            self.graph = before
            if operation.readers is Readers.FOLLOW:
                self._clear_bridges_below(replace(place, index=place.index + 1))
        else:
            self._set_bridges_below(taken, place)
            self._add_at(step, target, operation.readers)
        self.notes.discard_bridges(own_reads)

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
        self.notes.named.add(operation.step_id)
        self._add_new(
            build_renamed_step(original, names),
            operation.position or After(operation.step_id),
            operation.readers,
        )
        self.notes.bridges |= build_renamed_bridges(bridges, names)
        for reader, flow in flows.items():
            self._set_copied_flow(build_renamed_reader(reader, names), flow)

    def _set_copied_flow(self, reader: Reader, flow: Flow | None) -> None:
        """The copy names what the original reads by position. A loop until and an empty
        branch have no field to name it in, so each takes what stands above the copy."""
        step = None if isinstance(reader, FrameBlock) else get_step(self.graph, reader)
        if step is None or isinstance(step, LoopStep):
            self.notes.discard_bridges([reader])
        elif flow is not None and can_hold_flow(step, flow):
            self.notes.discard_bridges([reader])
            self._set_step(step.step_id, build_step_with_flow(step, flow))

    def _remove(self, step_id: str) -> None:
        step = get_step(self.graph, step_id)
        place = get_place(self.graph, step_id)
        taken = self._find_taken_flow(step, place)
        self._set_items(place, self._list_items_without(place))
        held = {held.step_id for held in iterate_steps((step,))}
        self.notes.discard_pins([read for read in self.notes.pins if read[0] in held])
        self.notes.discard_bridges(
            [reader for reader in self.notes.bridges if get_owner_id(reader) in held]
        )
        left = RemovedNode(taken.flow, _build_taken(taken.flow, self._build_scope(place.block)))
        self.notes.removed |= dict.fromkeys(held) | {step_id: left}
        self._update_bridges_to(step_id, left)
        self._set_bridges_below(taken, place)

    def _find_taken_flow(self, step: Step, place: Place) -> TakenFlow:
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
            if removed is None or _build_taken(removed.flow, scope) != removed.source:
                break
            taken = replace(taken, flow=removed.flow)
        return taken

    def _set_bridges_below(self, taken: TakenFlow, place: Place) -> None:
        """What read the node that left the place by position takes what that node took. A read
        that has a bridge did not read that node, and a place that gives the same needs none."""
        below = find_reader_below(self.graph, place)
        if below is None:
            return
        if taken.flow is not None and taken.flow == find_input_above(self.graph, place):
            return
        bridge = Bridge(taken.flow, below if taken.below is None else taken.below)
        for reader in iterate_reads_below(self.graph, below):
            self.notes.bridges.setdefault(reader, bridge)

    def _update_bridges_to(self, step_id: str, left: RemovedNode) -> None:
        """A bridge to the node that the edit now removes gives what that node took."""
        for reader, bridge in self.notes.bridges.items():
            taken = _build_taken(left.flow, self._build_reader_scope(reader))
            if bridge.flow == Output(step_id) and taken == left.source:
                self.notes.bridges[reader] = replace(bridge, flow=left.flow)

    def _clear_needless_bridges(self) -> None:
        """Forgets a bridge where the place of its reader gives the same."""
        self.notes.discard_bridges(
            [
                reader
                for reader, bridge in self.notes.bridges.items()
                if bridge.flow is not None and bridge.flow == find_flow_above(self.graph, reader)
            ]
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


def _find_anchor(position: Position) -> str | None:
    match position:
        case After() | Before():
            return position.step_id
        case Start() | End():
            block = position.block
            return block.frame_id if isinstance(block, FrameBlock) else None


def _build_taken(flow: Flow | None, scope: Scope) -> Taken:
    return build_source(flow, scope) if isinstance(flow, Reference) else flow


def _build_renamed_taken[T: Taken](taken: T, names: Names) -> T:
    return cast(T, taken.build_renamed(names)) if isinstance(taken, Source) else taken
