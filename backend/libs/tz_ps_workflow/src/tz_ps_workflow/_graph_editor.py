"""Apply the operations of one edit to an open graph, in order, and note what each did to the
nodes around it, which ``_read_guard`` judges once the last is applied."""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, field, replace
from typing import cast

from tz_ps_workflow._definition_edits import (
    DefinitionChange,
    DroppedValue,
    build_function_change,
    build_function_removal,
    build_variables_change,
)
from tz_ps_workflow._edit_operations import (
    AddFinishCheck,
    AddFunction,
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
    RemoveFunction,
    RemoveNode,
    SetVariables,
    SlotField,
    Start,
    UpdateFunction,
    UpdateNode,
)
from tz_ps_workflow._expected_reads import (
    ExpectedReads,
    SlotsNow,
    Taken,
    build_call_slot,
    build_renamed_source,
    build_slots_now,
    get_parameter_name,
)
from tz_ps_workflow._finish_check_edits import FinishCheckEditor, NewFinishCheck
from tz_ps_workflow._functions import build_function_graph, find_call_input_parameter
from tz_ps_workflow._graph import (
    CallStep,
    FunctionDefinition,
    LoopStep,
    Step,
    WorkflowGraph,
    iterate_graph_steps,
    iterate_steps,
)
from tz_ps_workflow._graph_blocks import (
    Items,
    Place,
    build_graph_with_block,
    build_graph_with_step,
    find_block_loop,
    find_input_above,
    find_step_index_from,
    get_block_function,
    get_function_named,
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
from tz_ps_workflow._name_history import NameHistory
from tz_ps_workflow._node_values import build_step_with_values, normalise_slot
from tz_ps_workflow._open_graph import build_bound_graph, build_open_steps
from tz_ps_workflow._read_sources import (
    PlainValue,
    Scope,
    Source,
    Sources,
    build_source,
    build_sources,
)
from tz_ps_workflow._reader_pins import (
    NodeRead,
    build_pinned_step,
    build_unpinned_step,
    find_step_flow,
    get_input_value,
    has_read_from_above,
    iterate_first_reads,
)
from tz_ps_workflow._reference_names import (
    Names,
    build_renamed_graph,
    build_renamed_step,
)
from tz_ps_workflow._references import Output, Reference
from tz_ps_workflow._workflow_so_far import WorkflowSoFar
from tz_ps_workflow.errors import (
    DuplicateStepError,
    NodePositionError,
    locate_refusal,
)


@dataclass(frozen=True)
class Pin:
    """An input that the edit wrote out: a read, or the plain value that a node which left its
    place held."""

    step_id: str
    slot: NodeSlot
    to: Source | PlainValue


@dataclass(frozen=True)
class RemovedNode:
    """``source`` is what the node took as its input, in the block where it stood."""

    source: Taken

    @property
    def flow(self) -> Reference | PlainValue | None:
        """The same as a node holds it."""
        if isinstance(self.source, Source):
            return cast(Reference, self.source.reference)
        return self.source


@dataclass
class EditNotes:
    """Every id, and every name of a function, is the one of now, after the operations applied
    so far."""

    before: WorkflowGraph
    """The bound graph that the edit started from."""

    definitions: NameHistory
    expected: ExpectedReads
    named: set[str] = field(default_factory=set)
    """The nodes whose reads an operation states, which the guard does not judge."""

    given_inputs: set[str] = field(default_factory=set)
    """The calls whose input, or whose function, an operation states for the function as it is
    now."""

    given_results: set[str] = field(default_factory=set)
    """The functions whose result an operation states."""

    added: set[str] = field(default_factory=set)
    removed: dict[str, RemovedNode | None] = field(default_factory=dict)
    """None for a node that went with the frame or the function around it."""

    new_ids: dict[str, str] = field(default_factory=dict)
    """The id a node had before the edit, to the one it has now, for each node renamed."""

    pins: dict[NodeRead, Pin] = field(default_factory=dict)
    bridged: set[NodeRead] = field(default_factory=set)
    """The pins that a node which left its place caused. Each was a read by position and is one
    again when a node is put directly above it."""

    given: list[str | NewFinishCheck] = field(default_factory=list)
    dropped: list[DroppedValue] = field(default_factory=list)

    @classmethod
    def build(cls, graph: WorkflowGraph) -> EditNotes:
        before = build_bound_graph(graph)
        return cls(before, NameHistory.build(before), ExpectedReads(build_sources(before)))

    def record_rename(self, old_id: str, new_id: str, graph: WorkflowGraph) -> None:
        """``graph`` holds the node under its new id, as ``record_definitions`` takes the one
        that its names led to."""
        names = {old_id: new_id}
        original = next((was for was, now in self.new_ids.items() if now == old_id), None)
        originals = {step.step_id for step in iterate_graph_steps(self.before)}
        if original is None and old_id in originals and old_id not in self.added:
            original = old_id
        if original is not None:
            self.new_ids[original] = new_id
        for ids in (self.named, self.added, self.given_inputs):
            if old_id in ids:
                ids.remove(old_id)
                ids.add(new_id)
        self.bridged = {(names.get(step_id, step_id), slot) for step_id, slot in self.bridged}
        self.given = [
            names.get(given, given) if isinstance(given, str) else given for given in self.given
        ]
        self.dropped = [
            replace(value, step_id=names.get(value.step_id, value.step_id))
            for value in self.dropped
        ]
        self._update_names(Names(names), graph)

    def record_definitions(self, names: Names, graph: WorkflowGraph) -> None:
        self.definitions.record(names, graph)
        self.given_results = {names.functions.get(name) or name for name in self.given_results}
        self._update_names(names, graph)

    def _update_names(self, names: Names, graph: WorkflowGraph) -> None:
        self.expected.record_names(names, self.build_slots_now(graph))
        self.removed = {
            step_id: node and RemovedNode(build_renamed_source(node.source, names))
            for step_id, node in self.removed.items()
        }
        renamed = [
            Pin(
                names.steps.get(pin.step_id, pin.step_id),
                pin.slot,
                build_renamed_source(pin.to, names),
            )
            for pin in self.pins.values()
        ]
        self.pins = {(pin.step_id, pin.slot): pin for pin in renamed}

    def build_names(self, graph: WorkflowGraph) -> Names:
        """From the names before the edit to those of ``graph``."""
        return self.definitions.build_names(self.new_ids, graph)

    def build_slots_now(self, graph: WorkflowGraph) -> SlotsNow:
        return build_slots_now(self.before, graph, self.definitions, self.build_names(graph))

    def update_pin_slots(
        self, names: Names, before: FunctionDefinition, graph: WorkflowGraph
    ) -> None:
        """Once an operation has led ``before`` to the function that ``graph`` holds. A pin goes
        with the parameter that it feeds, and one in an argument is no read by position."""
        after = get_function_named(graph, names.functions.get(before.name) or before.name)
        renames = names.parameters.get(before.name, {})
        pins: dict[NodeRead, Pin] = {}
        for read, pin in self.pins.items():
            slot = _find_slot_now(pin, before, after, renames, graph)
            if slot != pin.slot:
                self.bridged.discard(read)
            if slot is not None:
                pins[pin.step_id, slot] = replace(pin, slot=slot)
        self.pins = pins

    def discard_pins(self, reads: Iterable[NodeRead]) -> None:
        for read in reads:
            self.pins.pop(read, None)
            self.bridged.discard(read)


class GraphEditor:
    def __init__(self, graph: WorkflowGraph) -> None:
        self.graph = graph
        self.notes = EditNotes.build(graph)
        self._checks = FinishCheckEditor()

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
            case SetVariables():
                self._update_definitions(
                    build_variables_change(self.graph, operation, self.notes.definitions)
                )
            case AddFunction():
                self._add_function(operation)
            case UpdateFunction():
                self._update_function(operation)
            case RemoveFunction():
                self._remove_function(operation)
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

    def list_dropped_values(self) -> list[DroppedValue]:
        """Those of each call that the edit leaves."""
        step_ids = {step.step_id for step in iterate_graph_steps(self.graph)}
        return [value for value in self.notes.dropped if value.step_id in step_ids]

    def _update_definitions(self, change: DefinitionChange) -> None:
        self.graph = change.graph
        self.notes.record_definitions(change.names, change.graph)

    def _add_function(self, operation: AddFunction) -> None:
        definition = operation.body.build_definition(operation.name)
        steps = build_open_steps(definition.steps, operation.body._ids_by_position)
        graph = build_function_graph(self.graph, replace(definition, steps=steps))
        for step in steps:
            self._validate_free_ids(step)
        self._update_definitions(DefinitionChange(graph, Names()))
        self._record_new_nodes(steps)

    def _update_function(self, operation: UpdateFunction) -> None:
        before = get_function_named(self.graph, operation.name)
        change = build_function_change(self.graph, operation, self.notes.definitions)
        self._update_definitions(change)
        self.notes.update_pin_slots(change.names, before, change.graph)
        self.notes.dropped.extend(change.dropped)
        for call_id, written in change.moved_inputs.items():
            self.notes.given_inputs.discard(call_id)
            if written is not None:
                parameter, reference = written
                scope = self._build_scope(get_place(self.graph, call_id).block)
                read = (call_id, NodeSlot(SlotField.ARGUMENT, parameter))
                self._record_pins((read,), build_source(reference, scope))
        if operation.result is not None:
            self.notes.given_results.add(operation.new_name or operation.name)

    def _remove_function(self, operation: RemoveFunction) -> None:
        function = get_function_named(self.graph, operation.name)
        self._update_definitions(build_function_removal(self.graph, operation))
        held = {step.step_id for step in iterate_steps(function.steps)}
        self._discard_pins_of(held)
        self.notes.removed |= dict.fromkeys(held)

    def _add(self, operation: AddNode) -> None:
        steps = build_open_steps(operation.node._list_steps(), operation.node._ids_by_position)
        if len(steps) != 1:
            raise NodePositionError(f"an AddNode adds one node, and its node holds {len(steps)}")
        self._add_new(steps[0], operation.position, operation.readers)

    def _add_new(self, step: Step, position: Position, readers: Readers) -> None:
        self._validate_free_ids(step)
        place = get_position_place(self.graph, position)
        self._add_at(step, place, readers)
        self.notes.given.append(step.step_id)
        self._record_new_nodes((step,))

    def _record_new_nodes(self, steps: tuple[Step, ...]) -> None:
        held = {held.step_id for held in iterate_steps(steps)}
        self.notes.added |= held
        self.notes.named |= held
        for loop in iterate_steps(steps):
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
        self._record_arrival(step)

    def _record_arrival(self, step: Step) -> None:
        self.notes.expected.record_arrival(step.step_id, self._build_sources())

    def _clear_bridges_below(self, place: Place) -> None:
        below = self._find_step_below(place)
        if below is not None:
            self._set_step(below.step_id, self._build_unbridged_step(below))

    def _build_unbridged_step(self, step: Step) -> Step:
        bridged = frozenset(self.notes.bridged.intersection(iterate_first_reads(step)))
        self.notes.discard_pins(bridged)
        return build_unpinned_step(step, bridged)

    def _set_pins_below(self, new: Step, place: Place) -> None:
        """Pins the node that stands below the place to what it reads now."""
        above = find_input_above(self.graph, place)
        source = None if above is None else build_source(above, self._build_scope(place.block))
        below = self._find_step_below(place)
        if below is None:
            if isinstance(place.block, FrameBlock):
                raise build_unkept_end_refusal(self.graph, place.block, source, new.step_id)
            return
        self.notes.bridged.difference_update(iterate_first_reads(below))
        if not has_read_from_above(self.graph, below):
            return
        if above is None or source is None:
            raise build_nothing_to_keep_refusal(below, new.step_id)
        pinned = build_pinned_step(self.graph, below, above)
        if pinned.free_reads:
            raise build_free_read_refusal(self.graph, pinned.free_reads[0], source, new.step_id)
        self._record_pins(pinned.pins, source)
        self._set_step(below.step_id, pinned.step)

    def _find_step_below(self, place: Place) -> Step | None:
        items = read_blocks(self.graph)[place.block]
        index = find_step_index_from(items, place.index)
        return None if index is None else cast(Step, items[index])

    def _build_scope(self, block: Block) -> Scope:
        function = get_block_function(self.graph, block)
        name = None if function is None else function.name
        return Scope(name, find_block_loop(self.graph, block))

    def _build_sources(self) -> Sources:
        return build_sources(build_bound_graph(self.graph))

    def _record_pins(self, reads: Iterable[NodeRead], to: Source | PlainValue) -> None:
        self.notes.pins.update({read: Pin(*read, to) for read in reads})

    def _update(self, operation: UpdateNode) -> None:
        step = build_step_with_values(
            self.graph, get_step(self.graph, operation.step_id), operation.set, operation.clear
        )
        self._set_step(operation.step_id, step)
        slots = [
            normalise_slot(self.graph, step, slot) for slot in (*operation.set, *operation.clear)
        ]
        self.notes.discard_pins((operation.step_id, slot) for slot in slots)
        if slots:
            self.notes.named.add(operation.step_id)
        if any(slot.field in (SlotField.INPUT, SlotField.FUNCTION) for slot in slots):
            self.notes.given_inputs.add(operation.step_id)
        if operation.new_id is not None and operation.new_id != operation.step_id:
            self._rename(operation.step_id, operation.new_id)

    def _rename(self, old_id: str, new_id: str) -> None:
        self._validate_free_id(new_id, {step.step_id for step in iterate_graph_steps(self.graph)})
        self.graph = build_renamed_graph(self.graph, Names({old_id: new_id}))
        self.notes.record_rename(old_id, new_id, self.graph)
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
        before, left = self.graph, self._build_left_node(step, place)
        self._set_items(place, self._list_items_without(place))
        target = get_position_place(self.graph, operation.position)
        if target == place:
            self.graph = before
            if operation.readers is Readers.FOLLOW:
                self._clear_bridges_below(replace(place, index=place.index + 1))
                self._record_arrival(step)
            return
        self._set_bridge_below(step.step_id, left, place)
        self._add_at(self._build_unbridged_step(step), target, operation.readers)

    def _add_copy(self, operation: DuplicateNode) -> None:
        original = get_step(self.graph, operation.step_id)
        so_far = self.read_so_far()
        names: dict[str, str] = {}
        for held in iterate_steps((original,)):
            names[held.step_id] = so_far.build_free_id(held.step_id, names.values())
        copy = build_renamed_step(original, Names(names))
        flow = find_step_flow(self.graph, original)
        if isinstance(flow, Reference):
            copy = build_pinned_step(self.graph, copy, flow).step
        self.notes.named.add(operation.step_id)
        self._add_new(copy, operation.position or After(operation.step_id), operation.readers)

    def _remove(self, step_id: str) -> None:
        step = get_step(self.graph, step_id)
        place = get_place(self.graph, step_id)
        left = self._build_left_node(step, place)
        self._set_items(place, self._list_items_without(place))
        held = {held.step_id for held in iterate_steps((step,))}
        self._discard_pins_of(held)
        self.notes.removed |= dict.fromkeys(held) | {step_id: left}
        self._update_bridges_to(step_id, left)
        self._set_bridge_below(step_id, left, place)

    def _discard_pins_of(self, step_ids: Collection[str]) -> None:
        self.notes.discard_pins([read for read in self.notes.pins if read[0] in step_ids])

    def _build_left_node(self, step: Step, place: Place) -> RemovedNode:
        """Called while the node stands at the place. What it reads from a node that the edit
        removed is what that node read, where it means the same here."""
        flow, scope = find_step_flow(self.graph, step), self._build_scope(place.block)
        while isinstance(flow, Output) and not flow.attributes:
            removed = self.notes.removed.get(flow.step_id)
            if removed is None or _build_taken(removed.flow, scope) != removed.source:
                break
            flow = removed.flow
        return RemovedNode(_build_taken(flow, scope))

    def _set_bridge_below(self, step_id: str, left: RemovedNode, place: Place) -> None:
        """What read the node that left the place by position reads what that node read. Nothing
        is written where the place gives that already, and a read with no field to write it in
        is left for the guard."""
        below = self._find_step_below(place)
        if (
            below is not None
            and left.flow is not None
            and left.flow != find_input_above(self.graph, place)
        ):
            self._set_bridge(below, left)
        self.notes.expected.record_departure(step_id, left.source, self._build_sources())

    def _set_bridge(self, reader: Step, left: RemovedNode) -> None:
        if left.flow is None or left.source is None:
            return
        pinned = build_pinned_step(self.graph, reader, left.flow)
        self._record_pins(pinned.pins, left.source)
        self.notes.bridged.update(pinned.pins)
        self._set_step(reader.step_id, pinned.step)

    def _update_bridges_to(self, step_id: str, left: RemovedNode) -> None:
        """A read that this edit pinned to the node it now removes takes what that node read."""
        for read in sorted(self.notes.bridged):
            reader_id, _ = read
            scope = self._build_scope(get_place(self.graph, reader_id).block)
            if (
                self.notes.pins[read].to == Source(Output(step_id))
                and _build_taken(left.flow, scope) == left.source
            ):
                reader = self._build_unbridged_step(get_step(self.graph, reader_id))
                self._set_step(reader_id, reader)
                self._set_bridge(reader, left)

    def _clear_needless_bridges(self) -> None:
        """Forgets a pin where the place of its node gives the same."""
        for step_id, _slot in sorted(self.notes.bridged):
            step, place = get_step(self.graph, step_id), get_place(self.graph, step_id)
            if get_input_value(step) == find_input_above(self.graph, place):
                self._set_step(step_id, self._build_unbridged_step(step))

    def _set_step(self, step_id: str, step: Step) -> None:
        self.graph = build_graph_with_step(self.graph, step_id, step)

    def _list_items_without(self, place: Place) -> Items:
        items = read_blocks(self.graph)[place.block]
        return (*items[: place.index], *items[place.index + 1 :])

    def _set_items(self, place: Place, items: Items) -> None:
        self.graph = build_graph_with_block(self.graph, place.block, items)


def _find_slot_now(
    pin: Pin,
    before: FunctionDefinition,
    after: FunctionDefinition,
    renames: Mapping[str, str | None],
    graph: WorkflowGraph,
) -> NodeSlot | None:
    """None for a pin in a parameter that is gone."""
    call = get_step(graph, pin.step_id)
    is_input = pin.slot.field is SlotField.INPUT
    if (
        not isinstance(call, CallStep)
        or call.function_name != after.name
        or (is_input and find_call_input_parameter(before) is None)
    ):
        return pin.slot
    old_name = get_parameter_name(before, pin.slot)
    name = renames.get(old_name, old_name)
    return None if name is None else build_call_slot(after, name)


def _find_anchor(position: Position) -> str | None:
    match position:
        case After() | Before():
            return position.step_id
        case Start() | End():
            block = position.block
            return block.frame_id if isinstance(block, FrameBlock) else None


def _build_taken(flow: Reference | PlainValue | None, scope: Scope) -> Taken:
    return build_source(flow, scope) if isinstance(flow, Reference) else flow
