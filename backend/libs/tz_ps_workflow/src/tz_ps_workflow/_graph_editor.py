"""Apply the operations of one edit to an open graph, in order, and note what each did to the
nodes around it, which ``_read_guard`` judges once the last is applied."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from typing import cast

from tz_ps_workflow._edit_operations import (
    AddFinishCheck,
    AddNode,
    After,
    Before,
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
    Start,
    UpdateNode,
)
from tz_ps_workflow._finish_check_edits import FinishCheckEditor, NewFinishCheck
from tz_ps_workflow._graph import Step, WorkflowGraph, iterate_graph_steps, iterate_steps
from tz_ps_workflow._graph_blocks import (
    Items,
    Place,
    build_graph_with_block,
    find_block_loop,
    find_input_above,
    find_step_index_from,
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
from tz_ps_workflow._node_values import build_step_with_values
from tz_ps_workflow._open_graph import build_open_steps
from tz_ps_workflow._read_sources import Source, build_source
from tz_ps_workflow._reader_pins import build_pinned_step, find_step_flow, is_read_by_position
from tz_ps_workflow._reference_names import (
    Names,
    build_renamed_graph,
    build_renamed_step,
    build_renamed_value,
)
from tz_ps_workflow._references import Reference
from tz_ps_workflow._workflow_so_far import WorkflowSoFar
from tz_ps_workflow.errors import (
    DuplicateStepError,
    NodePositionError,
    locate_refusal,
)


@dataclass(frozen=True)
class Pin:
    step_id: str
    slot: NodeSlot
    to: Source


@dataclass
class EditNotes:
    """Every id is the one the node has after the operations applied so far."""

    named: set[str] = field(default_factory=set)
    added: set[str] = field(default_factory=set)
    arrived: set[str] = field(default_factory=set)
    """The nodes added, and those that a move put in another place."""

    removed: set[str] = field(default_factory=set)
    departures: dict[str, Source | None] = field(default_factory=dict)
    """What each node read as its input when it left its place, which its readers now read."""

    new_ids: dict[str, str] = field(default_factory=dict)
    """The id a node had before the edit, to the one it has now, for each node renamed."""

    pins: list[Pin] = field(default_factory=list)
    given: list[str | NewFinishCheck] = field(default_factory=list)

    def record_rename(self, old_id: str, new_id: str, originals: Iterable[str]) -> None:
        names = {old_id: new_id}
        original = next((was for was, now in self.new_ids.items() if now == old_id), None)
        if original is None and old_id in originals and old_id not in self.added:
            original = old_id
        if original is not None:
            self.new_ids[original] = new_id
        for ids in (self.named, self.added, self.arrived):
            if old_id in ids:
                ids.remove(old_id)
                ids.add(new_id)
        self.departures = {
            names.get(left, left): None if flow is None else _rename(flow, names)
            for left, flow in self.departures.items()
        }
        self.pins = [
            Pin(names.get(pin.step_id, pin.step_id), pin.slot, _rename(pin.to, names))
            for pin in self.pins
        ]
        self.given = [
            names.get(given, given) if isinstance(given, str) else given for given in self.given
        ]


def _rename(source: Source, names: Names) -> Source:
    return replace(
        source,
        reference=build_renamed_value(source.reference, names),
        loop_id=None if source.loop_id is None else names.get(source.loop_id, source.loop_id),
    )


class GraphEditor:
    def __init__(self, graph: WorkflowGraph) -> None:
        self.graph = graph
        self.notes = EditNotes()
        self._checks = FinishCheckEditor()
        self._original_ids = frozenset(step.step_id for step in iterate_graph_steps(graph))

    def read_so_far(self) -> WorkflowSoFar:
        return WorkflowSoFar(self.graph, frozenset(self.notes.removed))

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

    def _add(self, operation: AddNode) -> None:
        steps = build_open_steps(operation.node._list_steps())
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
        items = read_blocks(self.graph)[place.block]
        if readers is Readers.KEEP:
            items = self._build_kept_items(step, items, place)
        self._set_items(place, (*items[: place.index], step, *items[place.index :]))
        self.notes.arrived.add(step.step_id)

    def _build_kept_items(self, new: Step, items: Items, place: Place) -> Items:
        """The items with the node that stands below the place pinned to what it reads now."""
        above = find_input_above(self.graph, place)
        source = self._build_source(above, place)
        index = find_step_index_from(items, place.index)
        if index is None:
            if isinstance(place.block, FrameBlock):
                raise build_unkept_end_refusal(self.graph, place.block, source, new.step_id)
            return items
        below = cast(Step, items[index])
        if above is None or source is None:
            if is_read_by_position(self.graph, below):
                raise build_nothing_to_keep_refusal(below, new.step_id)
            return items
        pinned = build_pinned_step(self.graph, below, above)
        if pinned.free_reads:
            raise build_free_read_refusal(self.graph, pinned.free_reads[0], source, new.step_id)
        self._record_pins(pinned.pins, source)
        return (*items[:index], pinned.step, *items[index + 1 :])

    def _build_source(self, reference: Reference | None, place: Place) -> Source | None:
        if reference is None:
            return None
        return build_source(reference, find_block_loop(self.graph, place.block))

    def _record_pins(self, pins: Iterable[tuple[str, NodeSlot]], to: Source) -> None:
        self.notes.pins.extend(Pin(step_id, slot, to) for step_id, slot in pins)

    def _update(self, operation: UpdateNode) -> None:
        place = get_place(self.graph, operation.step_id)
        step = build_step_with_values(
            self.graph, get_step(self.graph, operation.step_id), operation.set, operation.clear
        )
        items = read_blocks(self.graph)[place.block]
        self._set_items(place, (*items[: place.index], step, *items[place.index + 1 :]))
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
        before, flow = self.graph, find_step_flow(self.graph, step)
        self._set_items(place, self._list_items_without(place))
        target = get_position_place(self.graph, operation.position)
        if target == place:
            self.graph = before
            return
        source = self._build_source(flow, place)
        self._update_readers_left(place, flow)
        self._add_at(step, target, operation.readers)
        self.notes.departures[step.step_id] = source

    def _add_copy(self, operation: DuplicateNode) -> None:
        original = get_step(self.graph, operation.step_id)
        so_far = self.read_so_far()
        names: dict[str, str] = {}
        for held in iterate_steps((original,)):
            names[held.step_id] = so_far.build_free_id(held.step_id, names.values())
        copy = build_renamed_step(original, names)
        flow = find_step_flow(self.graph, original)
        if flow is not None:
            copy = build_pinned_step(self.graph, copy, flow).step
        self.notes.named.add(operation.step_id)
        self._add_new(copy, operation.position or After(operation.step_id), operation.readers)

    def _remove(self, step_id: str) -> None:
        step = get_step(self.graph, step_id)
        place = get_place(self.graph, step_id)
        flow = find_step_flow(self.graph, step)
        source = self._build_source(flow, place)
        self._set_items(place, self._list_items_without(place))
        self._update_readers_left(place, flow)
        self.notes.departures[step_id] = source
        self.notes.removed |= {held.step_id for held in iterate_steps((step,))}

    def _update_readers_left(self, place: Place, flow: Reference | None) -> None:
        """What read the node that left the place by position reads what that node read. Nothing
        is written where the place gives that already, and a read with no field to write it in
        is left for the guard."""
        if flow is None or flow == find_input_above(self.graph, place):
            return
        items = read_blocks(self.graph)[place.block]
        index = find_step_index_from(items, place.index)
        if index is None:
            return
        pinned = build_pinned_step(self.graph, cast(Step, items[index]), flow)
        source = build_source(flow, find_block_loop(self.graph, place.block))
        self._record_pins(pinned.pins, source)
        self._set_items(place, (*items[:index], pinned.step, *items[index + 1 :]))

    def _list_items_without(self, place: Place) -> Items:
        items = read_blocks(self.graph)[place.block]
        return (*items[: place.index], *items[place.index + 1 :])

    def _set_items(self, place: Place, items: Items) -> None:
        self.graph = build_graph_with_block(self.graph, place.block, items)


def _find_anchor(position: Position) -> str | None:
    match position:
        case After() | Before():
            return position.step_id
        case Start() | End():
            block = position.block
            return block.frame_id if isinstance(block, FrameBlock) else None
